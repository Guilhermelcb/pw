import cors from '@fastify/cors';
import type { OutgoingHttpHeaders } from 'node:http';
import Fastify, { type FastifyRequest } from 'fastify';
import { z } from 'zod';
import { commitCampaignAdvance, previewCampaignAdvance, type CampaignPreview } from '../../../packages/domain/campaign/advance.js';
import { newScenario, parseScenario } from '../../../packages/domain/model.js';
import { branchScenario } from '../../../packages/domain/movement/history.js';
import type { AssessmentEnvironment } from '../../../packages/domain/terrain/analysis.js';
import { fingerprint } from '../../../packages/domain/hash.js';
import type { Scenario } from '../../../packages/domain/model.js';
import { accessFingerprint, isAdministrator } from '../../../packages/shared-campaign/access.js';
import { administrativeRoles, discordId, memberRoles, orderPayloadSchema, type PlayState } from '../../../packages/shared-campaign/play.js';
import { visibilityModes, type CampaignRole, type SharedAdvanceSummary, type SharedChange, type SharedSnapshot,
  type SharedUpdates } from '../../../packages/shared-campaign/protocol.js';
import { diffRows, splitCampaign } from '../../../packages/shared-campaign/records.js';
import { campaignView } from '../../../packages/shared-campaign/view.js';
import { registerAuth } from './auth.js';
import type { Database } from './db.js';
import { finalizeChange, OperationError, operationSchema, runOperation } from './operations.js';
import { actorLabel, advancementNotices, airFeasibility, movementFeasibility, playerOperationSchema, playOperationKinds, playOperationSchema,
  previewBatch, reverseApprovals, reviewOperationSchema, runPlayerOperation, runPlayOperation, syncSubmissions, viewerOf, type CampaignState } from './play.js';
import { CampaignRepository, type Membership, type MutationContext } from './repository.js';
import { administrativeEvent } from '../../../packages/domain/military/journal.js';
import { checkDatasets } from './terrain.js';

type AuthOptions = Omit<Parameters<typeof registerAuth>[1], 'db'>;
type Environment = (scenario: ReturnType<typeof parseScenario>) => Promise<AssessmentEnvironment>;
export type ServerOptions = {
  db: Database;
  auth: AuthOptions;
  environment: Environment;
  logger?: boolean;
  /**
   * Fallback check of each open stream for session expiry. Every commit, reversal and sign-out on this process wakes
   * the affected streams at once, so the interval only bounds how long an expired session keeps a stream open. Each
   * check costs two queries per stream: at 2 s, forty idle streams used about a tenth of a CPU core.
   */
  pollIntervalMs?: number;
};
const defaultPollIntervalMs = 15_000;
const bodyLimit = 16 * 1024 * 1024;
const revision = z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const campaignId = z.string().uuid();
const previewRequest = z.object({
  regionIds: z.array(z.string().min(1).max(240)).min(1).max(256),
  durationSeconds: z.number().positive().finite().optional(),
  targetAt: z.string().datetime().optional(),
}).strict().refine((value) => (value.durationSeconds === undefined) !== (value.targetAt === undefined),
  'Provide a duration or a target time.');
const createRequest = z.union([
  z.object({ scenario: z.record(z.unknown()), visibility: z.enum(visibilityModes) }).strict(),
  z.object({ name: z.string().trim().min(1).max(240), visibility: z.enum(visibilityModes) }).strict(),
]);
const notFound = () => new OperationError(404, 'campaign_unavailable', 'This campaign is unavailable.');
const forbidden = () => new OperationError(403, 'administrator_required', 'Only a campaign administrator may make this change.');
const id = (membership: Membership) => membership.id;
const stalePreview = () => new OperationError(409, 'stale_preview', 'This preview expired or the campaign changed. Request another preview.');

async function validate<T>(run: () => T | Promise<T>): Promise<T> {
  try { return await run(); }
  catch (error) {
    if (error instanceof OperationError || error instanceof z.ZodError) throw error;
    throw new OperationError(422, 'invalid_operation', error instanceof Error ? error.message : 'The operation was rejected.');
  }
}

export function buildServer(options: ServerOptions) {
  // Event streams are long-lived: on shutdown, close every connection instead of waiting for clients to leave.
  const app = Fastify({ logger: options.logger ?? false, disableRequestLogging: true, bodyLimit, forceCloseConnections: true });
  const repository = new CampaignRepository(options.db);
  const previews = new Map<string, { campaignId: string; userId: string; revision: number; expires: number; preview: CampaignPreview }>();
  const subscribers = new Map<string, Set<() => void>>();
  const closeStreams = new Set<() => void>();
  const notify = (id: string) => subscribers.get(id)?.forEach((wake) => wake());
  /**
   * Writes to one campaign run one at a time in this process. PostgreSQL serializes them anyway (the campaign row is
   * locked for update), but a burst of writes would otherwise hold every pooled connection while waiting for that lock,
   * starving reads and timing out on a small instance. Queued here, a write holds a connection only while it runs.
   */
  const writeQueues = new Map<string, Promise<unknown>>();
  function serialized<T>(id: string, run: () => Promise<T>): Promise<T> {
    const previous = writeQueues.get(id) ?? Promise.resolve();
    const next = previous.then(run, run);
    const tail = next.catch(() => undefined);
    writeQueues.set(id, tail);
    void tail.then(() => { if (writeQueues.get(id) === tail) writeQueues.delete(id); });
    return next;
  }
  const frontendOrigin = new URL(options.auth.frontendOrigin).origin;
  app.register(cors, { origin: frontendOrigin, credentials: true, methods: ['GET', 'POST', 'PUT', 'OPTIONS'] });
  app.addHook('preClose', async () => { closeStreams.forEach((close) => close()); });
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof z.ZodError) {
      const issues = error.issues.map((issue) => ({ field: issue.path.join('.'), message: issue.message }));
      return reply.code(422).send({ code: 'invalid_input', message: issues[0]?.message ?? 'Check the supplied data.', issues });
    }
    const details = error instanceof Error ? error as Error & { statusCode?: number; code?: string } : undefined;
    const status = details?.statusCode ?? 500;
    if (Number.isInteger(status) && status >= 400 && status < 500) {
      return reply.code(status).send({ code: details?.code ?? 'request_rejected', message: details?.message ?? 'The request was rejected.' });
    }
    // The connection pool timed out: the process is saturated (typically CPU on a small instance). Ask the client to retry.
    if (details?.message === 'timeout exceeded when trying to connect')
      return reply.code(503).send({ code: 'temporarily_unavailable', message: 'The server is busy. Try again in a moment.' });
    if (status === 503) return reply.code(503).send({ code: 'temporarily_unavailable', message: details?.message ?? 'The server is temporarily unavailable.' });
    // Database messages, OAuth parameters, cookies and scenario payloads do not belong in API responses or logs.
    app.log.error({ code: details?.code, errorType: details?.name }, 'Server request failed');
    return reply.code(500).send({ code: 'server_error', message: 'The server could not complete the request.' });
  });
  app.get('/health', async (_request, reply) => {
    try { await options.db.query('SELECT 1 FROM pa_schema_migrations LIMIT 1'); }
    catch { return reply.code(503).send({ status: 'unavailable' }); }
    return { status: 'ok' };
  });

  app.register(async (api) => {
    api.addHook('onRequest', async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method) && request.headers.origin !== frontendOrigin) {
        throw new OperationError(403, 'invalid_origin', 'Open the campaign from the configured frontend to make changes.');
      }
    });
    const { readSession } = registerAuth(api, { ...options.auth, db: options.db });
    // A signed-out session closes its streams now instead of at the next fallback check.
    api.addHook('onResponse', async (request) => {
      if (request.method === 'POST' && request.routeOptions.url?.endsWith('/auth/logout')) subscribers.forEach((wakes) => wakes.forEach((wake) => wake()));
    });
    const user = async (request: FastifyRequest) => {
      const identity = await readSession(request);
      if (!identity) throw new OperationError(401, 'sign_in_required', 'Sign in with Discord to open a shared campaign.');
      return identity;
    };
    const idOf = (params: unknown) => z.object({ id: campaignId }).parse(params).id;
    const member = async (request: FastifyRequest) => {
      const identity = await user(request), id = idOf(request.params);
      const membership = await repository.membership(identity.id, id);
      if (!membership) throw notFound();
      return { identity, id, membership };
    };
    const requireAdmin = (membership: Membership) => {
      if (!isAdministrator(membership)) throw forbidden();
    };

    /** Authoritative state per campaign, loaded once per revision and shared by every request and stream. */
    const states = new Map<string, Promise<CampaignState & { revision: number }>>();
    async function stateAt(id: string, revision: number) {
      const cached = states.get(id);
      if (cached) {
        const value = await cached.catch(() => undefined);
        if (value && value.revision >= revision) return value;
      }
      const loading = repository.state(id);
      states.delete(id);
      states.set(id, loading);
      if (states.size > 8) states.delete(states.keys().next().value!);
      try { return await loading; } catch (error) { states.delete(id); throw error; }
    }

    async function present(membership: Membership, viewerUser: { id: string; name: string }, role: CampaignRole, preview = false) {
      const loaded = await stateAt(membership.id, membership.revision);
      const administrator = !preview && administrativeRoles.has(role);
      let play = loaded.play;
      if (administrator) {
        // Membership roles live in PostgreSQL; member records add faction affiliation.
        const roster = await repository.roster(membership.id);
        const details = new Map(play.members.map((item) => [item.id, item]));
        play = { ...play, members: roster.map((item) => ({ factionIds: [], updatedAt: new Date(0).toISOString(), ...details.get(item.id), ...item })) };
      }
      const viewer = viewerOf(loaded.play, viewerUser.id, role);
      const view = administrator ? { scenario: loaded.scenario, play: { ...play, control: [], reports: [] } }
        : campaignView(loaded.scenario, loaded.play, viewer, { unrestricted: membership.visibility === 'unrestricted-testing' });
      const fingerprint = accessFingerprint(loaded.play, viewer) + membership.visibility;
      return { loaded, view, viewer, fingerprint };
    }
    const snapshotOf = (membership: Membership, view: { scenario: Scenario; play: PlayState }, viewer: { id: string; name: string; role: CampaignRole },
      restricted: boolean, revision: number): SharedSnapshot => ({ id: membership.id, name: view.scenario.name, revision, role: membership.role,
      visibility: membership.visibility, scenario: view.scenario, play: view.play, restricted, viewer });

    /** Last restricted view sent to each member, so a reconnecting client can receive only what changed. */
    type ViewState = { revision: number; fingerprint: string; hashes: Map<string, string>; metadata: string };
    const viewCache = new Map<string, ViewState>();
    const remember = (key: string, value: ViewState) => {
      viewCache.delete(key);
      viewCache.set(key, value);
      if (viewCache.size > 2000) viewCache.delete(viewCache.keys().next().value!);
    };
    function viewState(view: { scenario: Scenario; play: PlayState }, revision: number, accessKey: string, previous?: ViewState) {
      const { metadata, rows } = splitCampaign(view.scenario, view.play);
      const diff = diffRows(previous?.hashes ?? new Map(), rows);
      const metadataHash = fingerprint(metadata);
      const next: ViewState = { revision, fingerprint: accessKey, hashes: diff.hashes, metadata: metadataHash };
      const change: SharedChange = { revision, base: previous?.revision, rows: diff.rows };
      if (previous && previous.metadata !== metadataHash) change.metadata = metadata;
      return { next, change, empty: !diff.rows.length && !change.metadata };
    }
    /** Restricted updates after a client's revision, computed from the current view, never from the unrestricted history. */
    async function restrictedUpdates(identity: { id: string; name: string }, membership: Membership, previous: ViewState | undefined): Promise<{ updates: SharedUpdates; next?: ViewState }> {
      const { view, fingerprint: accessKey, loaded } = await present(membership, identity, membership.role);
      if (!previous || previous.fingerprint !== accessKey) return { updates: { revision: loaded.revision, changes: [], reset: true } };
      if (loaded.revision === previous.revision) return { updates: { revision: loaded.revision, changes: [], reset: false }, next: previous };
      const { next, change, empty } = viewState(view, loaded.revision, accessKey, previous);
      // Revisions that change nothing visible are skipped; the next change still applies on the client's last revision.
      return { updates: { revision: loaded.revision, changes: empty ? [] : [change], reset: false }, next: empty ? previous : next };
    }

    const commit = async (identity: { id: string; name: string }, id: string,
      run: (context: MutationContext, actor: { id: string; name: string }) => Promise<CampaignState | Scenario> | CampaignState | Scenario,
      allow?: (role: CampaignRole) => boolean) => {
      const change = await serialized(id, () => repository.mutate(identity.id, id, (context) => validate(() => run(context, identity)), allow));
      notify(id);
      return change;
    };
    const settle = (before: CampaignState, after: CampaignState, actor: { id: string; name: string }): CampaignState =>
      syncSubmissions({ scenario: finalizeChange(before.scenario, after.scenario, actorLabel(actor)), play: after.play });
    const contextFor = (context: MutationContext, actor: { id: string; name: string }) => ({ actor, role: context.role, visibility: context.visibility, environment: options.environment,
      userExists: context.userName });

    api.get('/campaigns', async (request) => ({ campaigns: await repository.list((await user(request)).id) }));
    api.post('/campaigns', async (request, reply) => {
      const identity = await user(request), input = createRequest.parse(request.body);
      const scenario = await validate(() => {
        if ('name' in input) return newScenario(input.name);
        const original = parseScenario(input.scenario);
        checkDatasets(original);
        const imported = branchScenario(original, original.name, 'Imported');
        const last = imported.journal.at(-1);
        if (last) last.actor = actorLabel(identity);
        return imported;
      });
      const snapshot = await repository.create(identity, scenario, input.visibility);
      return reply.code(201).send(snapshot);
    });
    api.get('/campaigns/:id', async (request) => {
      const { identity, membership } = await member(request);
      const { view, fingerprint: accessKey, loaded } = await present(membership, identity, membership.role);
      const restricted = !isAdministrator(membership);
      if (restricted) remember(membership.id + ':' + identity.id, viewState(view, loaded.revision, accessKey).next);
      return snapshotOf(membership, view, { id: identity.id, name: identity.name, role: membership.role }, restricted, loaded.revision);
    });
    api.get('/campaigns/:id/view', async (request) => {
      const { membership } = await member(request);
      requireAdmin(membership);
      const { as } = z.object({ as: discordId }).parse(request.query);
      const target = (await repository.roster(membership.id)).find((item) => item.id === as);
      if (!target || administrativeRoles.has(target.role)) throw new OperationError(404, 'member-not-found', 'Choose a player or observer of this campaign.');
      const { view, loaded } = await present({ ...membership, role: target.role }, target, target.role, true);
      return snapshotOf(membership, view, target, true, loaded.revision);
    });
    api.get('/campaigns/:id/export', async (request, reply) => {
      const { identity, membership } = await member(request);
      const { view, loaded } = await present(membership, identity, membership.role);
      if (isAdministrator(membership)) {
        reply.header('Content-Disposition', 'attachment; filename="campaign-' + membership.id + '.scenario.json"');
        return view.scenario;
      }
      // A player export holds only the player's read model. It is a record of what the player may see, not an importable scenario.
      reply.header('Content-Disposition', 'attachment; filename="campaign-' + membership.id + '.player-view.json"');
      return { format: 'pacific-atlas-player-view', version: 1, campaign: membership.id, revision: loaded.revision, exportedAt: new Date().toISOString(),
        scenario: view.scenario, intelligence: view.play.intelligence, submissions: view.play.submissions, reports: view.play.reports,
        notifications: view.play.notifications };
    });
    api.get('/campaigns/:id/export/administration', async (request, reply) => {
      const { membership } = await member(request);
      requireAdmin(membership);
      const loaded = await stateAt(membership.id, membership.revision);
      reply.header('Content-Disposition', 'attachment; filename="campaign-' + membership.id + '.administration.json"');
      // Account names and numeric IDs only: sessions, OAuth data and secrets are never part of campaign state.
      return { format: 'pacific-atlas-campaign-administration', version: 1, campaign: membership.id, scenarioId: loaded.scenario.id,
        revision: loaded.revision, exportedAt: new Date().toISOString(), roster: await repository.roster(membership.id), play: loaded.play };
    });
    api.post('/campaigns/:id/operations', async (request) => {
      const identity = await user(request), id = idOf(request.params);
      const kind = (request.body as { kind?: unknown } | undefined)?.kind;
      if (typeof kind === 'string' && playOperationKinds.has(kind)) {
        const op = playOperationSchema.parse(request.body);
        return commit(identity, id, async (context, actor) =>
          settle(context, await runPlayOperation(context, op, contextFor(context, actor)), actor));
      }
      const op = operationSchema.parse(request.body);
      return commit(identity, id, async (context, actor) =>
        settle(context, { scenario: await runOperation(context.scenario, op, actorLabel(actor), options.environment), play: context.play }, actor));
    });
    api.post('/campaigns/:id/player', async (request) => {
      const identity = await user(request), id = idOf(request.params), op = playerOperationSchema.parse(request.body);
      const change = await commit(identity, id, (context, actor) =>
        settle(context, runPlayerOperation(context, op, actor, viewerOf(context.play, actor.id, context.role)), actor), () => true);
      // The unrestricted change is never returned to a player: the filtered view arrives through synchronization.
      const submission = change.rows.find((row) => row.collection === 'play.submissions' && row.value)?.value as { id: string; revision: string } | undefined;
      return { revision: change.revision, submissionId: submission?.id, submissionRevision: submission?.revision };
    });
    api.post('/campaigns/:id/player/assess', async (request) => {
      const { identity, membership } = await member(request);
      const payload = z.object({ payload: orderPayloadSchema }).parse(request.body).payload;
      if (payload.kind !== 'ground-movement' && payload.kind !== 'naval-movement') throw new OperationError(422, 'invalid_input', 'Assess a movement order.');
      const loaded = await stateAt(id(membership), membership.revision);
      return validate(() => movementFeasibility(loaded, viewerOf(loaded.play, identity.id, membership.role), payload, options.environment));
    });
    api.post('/campaigns/:id/player/air-check', async (request) => {
      const { identity, membership } = await member(request);
      const payload = z.object({ payload: orderPayloadSchema }).parse(request.body).payload;
      if (payload.kind !== 'air-mission') throw new OperationError(422, 'invalid_input', 'Check an air mission.');
      const loaded = await stateAt(id(membership), membership.revision);
      return validate(() => airFeasibility(loaded, viewerOf(loaded.play, identity.id, membership.role), payload));
    });
    api.post('/campaigns/:id/review/batch', async (request) => {
      const { identity, membership } = await member(request);
      requireAdmin(membership);
      const input = z.object({ items: z.array(reviewOperationSchema).min(1).max(100), confirm: z.number().int().optional() }).strict().parse(request.body);
      if (new Set(input.items.map((item) => item.id)).size !== input.items.length) throw new OperationError(422, 'invalid_input', 'Review each order once per batch.');
      if (input.confirm === undefined) {
        const loaded = await stateAt(membership.id, membership.revision);
        const context = { actor: identity, role: membership.role, environment: options.environment, userExists: async () => undefined };
        const { results } = await previewBatch(structuredClone({ scenario: loaded.scenario, play: loaded.play }), input.items, context);
        return { revision: loaded.revision, results };
      }
      return commit(identity, membership.id, async (context, actor) => {
        if (context.revision !== input.confirm) throw stalePreview();
        const { state, results } = await previewBatch(context, input.items, contextFor(context, actor));
        const failed = results.find((item) => !item.ok);
        if (failed) throw new OperationError(409, 'batch_rejected', 'The batch was not applied: ' + failed.message);
        return settle(context, state, actor);
      });
    });
    // Server-authoritative reversal: the stored inverse of one committed change is applied as a new, journalled revision.
    api.post('/campaigns/:id/revert', async (request) => {
      const identity = await user(request), id = idOf(request.params);
      const input = z.object({ revision, reason: z.string().trim().min(1).max(2000) }).strict().parse(request.body);
      const change = await serialized(id, () => repository.revert(identity.id, id, input.revision, (before, proposed, summary, reverted) => {
        const event = administrativeEvent({ scenarioId: before.scenario.id, campaignDate: before.scenario.campaignDate }, 'Undo',
          ('Reversed revision ' + input.revision + ' · ' + summary).slice(0, 500), [], input.reason);
        const scenario = finalizeChange(before.scenario, { ...proposed, journal: [...before.scenario.journal, event] }, actorLabel(identity));
        return reverseApprovals({ scenario, play: before.play }, reverted, input.reason);
      }));
      notify(id);
      return change;
    });
    api.get('/campaigns/:id/history', async (request) => {
      const identity = await user(request), id = idOf(request.params);
      const { limit } = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) }).parse(request.query);
      return { changes: await repository.history(identity.id, id, limit) };
    });
    api.put('/campaigns/:id/members/:userId', async (request, reply) => {
      const identity = await user(request), id = idOf(request.params);
      const params = z.object({ userId: discordId }).parse(request.params);
      const body = z.object({ role: z.enum([...memberRoles, 'member']), factionIds: z.array(z.string().min(1).max(240)).max(64).optional() }).parse(request.body);
      // v0.8.0 clients grant 'member', which is now an observer.
      const role = body.role === 'member' ? 'observer' : body.role;
      await commit(identity, id, async (context, actor) => {
        const existing = context.play.members.find((item) => item.id === params.userId);
        return settle(context, await runPlayOperation(context, { kind: 'member.save', member: { id: params.userId, role,
          factionIds: body.factionIds ?? existing?.factionIds ?? [] } }, contextFor(context, actor)), actor);
      });
      return reply.code(204).send();
    });
    api.post('/campaigns/:id/advance/preview', async (request) => {
      const { identity, membership } = await member(request);
      requireAdmin(membership);
      const input = previewRequest.parse(request.body);
      const loaded = await stateAt(membership.id, membership.revision);
      const scenario = structuredClone(loaded.scenario);
      const preview = await validate(async () => previewCampaignAdvance(scenario, input, await options.environment(scenario)));
      const previewId = crypto.randomUUID();
      const time = Date.now();
      for (const [key, item] of previews) {
        if (item.expires <= time || (item.userId === identity.id && item.campaignId === membership.id)) previews.delete(key);
      }
      if (previews.size >= 48) previews.delete(previews.keys().next().value!);
      previews.set(previewId, { campaignId: membership.id, userId: identity.id, revision: loaded.revision, expires: time + 5 * 60_000, preview });
      const { regions, subjects, airMissions, resources, schedules, conditionChanges, pendingTransfers } = preview;
      const summary: SharedAdvanceSummary = { regions, subjects, airMissions, resources, schedules, conditionChanges, pendingTransfers };
      return { revision: loaded.revision, previewId, summary };
    });
    api.post('/campaigns/:id/advance/confirm', async (request) => {
      const identity = await user(request), id = idOf(request.params);
      const { previewId } = z.object({ previewId: z.string().uuid() }).strict().parse(request.body);
      const saved = previews.get(previewId);
      if (!saved || saved.expires <= Date.now() || saved.campaignId !== id || saved.userId !== identity.id) throw stalePreview();
      const change = await commit(identity, id, async (context, actor) => {
        if (context.revision !== saved.revision) throw stalePreview();
        const env = await options.environment(context.scenario);
        const committed = await commitCampaignAdvance(context.scenario, saved.preview, env);
        const play = advancementNotices({ scenario: committed.scenario, play: context.play }, saved.preview);
        return settle(context, { scenario: committed.scenario, play }, actor);
      });
      previews.delete(previewId);
      return change;
    });
    api.get('/campaigns/:id/updates', async (request) => {
      const { identity, membership } = await member(request);
      const { after } = z.object({ after: revision.default(0) }).parse(request.query);
      if (isAdministrator(membership)) return repository.updates(identity.id, membership.id, after);
      const key = membership.id + ':' + identity.id;
      const cached = viewCache.get(key);
      const { updates, next } = await restrictedUpdates(identity, membership, cached?.revision === after ? cached : undefined);
      if (next) remember(key, next);
      return updates;
    });
    api.get('/campaigns/:id/events', async (request, reply) => {
      const { identity, id, membership: opened } = await member(request);
      const { after } = z.object({ after: revision.default(0) }).parse(request.query);
      let cursor = request.headers['last-event-id'] === undefined ? after : revision.parse(request.headers['last-event-id']);
      const administrator = isAdministrator(opened);
      const key = id + ':' + identity.id;
      let view: ViewState | undefined = administrator ? undefined : viewCache.get(key);
      if (view && view.revision !== cursor) view = undefined;
      let pending: SharedUpdates;
      if (administrator) pending = await repository.updates(identity.id, id, cursor);
      else {
        const result = await restrictedUpdates(identity, opened, view);
        pending = result.updates;
        view = result.next;
        if (view) remember(key, view);
      }
      if (closeStreams.size >= 96) throw new OperationError(503, 'stream_capacity', 'The server is at its shared connection limit. Try again shortly.');
      reply.hijack();
      const stream = reply.raw;
      for (const [header, value] of Object.entries(reply.getHeaders())) {
        if (value !== undefined) stream.setHeader(header, value);
      }
      stream.setHeader('content-type', 'text/event-stream; charset=utf-8');
      stream.setHeader('cache-control', 'no-store, no-transform');
      stream.setHeader('x-accel-buffering', 'no');
      stream.writeHead(200);
      stream.write('retry: 1200\n\n');
      const callbacks = subscribers.get(id) ?? new Set<() => void>();
      subscribers.set(id, callbacks);
      let timer: ReturnType<typeof setTimeout> | undefined;
      let running = false;
      let closed = false;
      let seen = cursor;
      let nextHeartbeat = Date.now() + 15_000;
      function close() {
        if (closed) return;
        closed = true;
        clearTimeout(timer);
        clearTimeout(draining);
        callbacks.delete(wake);
        if (!callbacks.size) subscribers.delete(id);
        closeStreams.delete(close);
        stream.end();
      }
      // A large change fills the socket buffer: wait for it to drain instead of dropping the stream. A client that does
      // not read for a minute is disconnected and resumes from Last-Event-ID when it reconnects.
      let draining: ReturnType<typeof setTimeout> | undefined;
      function backpressure() {
        draining = setTimeout(close, 60_000);
        stream.once('drain', () => { clearTimeout(draining); draining = undefined; void wake(); });
      }
      function send(updates: SharedUpdates) {
        seen = Math.max(seen, updates.revision);
        if (!updates.changes.length && !updates.reset && !updates.revoked) return;
        if (!updates.reset) cursor = updates.revision;
        const written = stream.write('id: ' + cursor + '\ndata: ' + JSON.stringify(updates) + '\n\n');
        // After a reset or revocation the client reloads its snapshot and opens a new stream.
        if (updates.reset || updates.revoked) close();
        else if (!written) backpressure();
      }
      // The next check comes at the poll interval or the heartbeat, whichever is first.
      const schedule = () => { timer = setTimeout(wake, Math.max(0, Math.min(options.pollIntervalMs ?? defaultPollIntervalMs, nextHeartbeat - Date.now()))); };
      async function wake() {
        if (closed || running || draining) return;
        clearTimeout(timer);
        running = true;
        try {
          if (!(await readSession(request))) { close(); return; }
          const current = await repository.membership(identity.id, id);
          if (!current) { send({ revision: cursor, changes: [], reset: true, revoked: true }); return; }
          if (isAdministrator(current) !== administrator) { send({ revision: current.revision, changes: [], reset: true }); return; }
          if (current.revision !== seen) {
            if (administrator) send(await repository.updates(identity.id, id, cursor));
            else {
              const result = await restrictedUpdates(identity, current, view);
              view = result.next;
              if (view) remember(key, view);
              send(result.updates);
            }
          }
          if (closed) return;
          if (!draining && Date.now() >= nextHeartbeat) {
            if (!stream.write(': connected\n\n')) backpressure();
            nextHeartbeat = Date.now() + 15_000;
          }
        } catch { close(); }
        finally {
          running = false;
          if (!closed) schedule();
        }
      }
      stream.on('close', close);
      closeStreams.add(close);
      callbacks.add(wake);
      send(pending);
      if (!closed) schedule();
      return reply;
    });
  }, { prefix: '/api/v1' });
  return app;
}
