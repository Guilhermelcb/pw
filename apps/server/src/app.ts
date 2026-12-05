import cors from '@fastify/cors';
import type { OutgoingHttpHeaders } from 'node:http';
import Fastify, { type FastifyRequest } from 'fastify';
import { z } from 'zod';
import { commitCampaignAdvance, previewCampaignAdvance, type CampaignPreview } from '../../../packages/domain/campaign/advance.js';
import { newScenario, parseScenario } from '../../../packages/domain/model.js';
import { branchScenario } from '../../../packages/domain/movement/history.js';
import type { AssessmentEnvironment } from '../../../packages/domain/terrain/analysis.js';
import { campaignRoles, visibilityModes, type SharedAdvanceSummary } from '../../../packages/shared-campaign/protocol.js';
import { registerAuth } from './auth.js';
import type { Database } from './db.js';
import { finalizeChange, OperationError, operationSchema, runOperation } from './operations.js';
import { CampaignRepository } from './repository.js';
import { administrativeEvent } from '../../../packages/domain/military/journal.js';
import { checkDatasets } from './terrain.js';

type AuthOptions = Omit<Parameters<typeof registerAuth>[1], 'db'>;
type Environment = (scenario: ReturnType<typeof parseScenario>) => Promise<AssessmentEnvironment>;
export type ServerOptions = {
  db: Database;
  auth: AuthOptions;
  environment: Environment;
  logger?: boolean;
  pollIntervalMs?: number;
};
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
const stalePreview = () => new OperationError(409, 'stale_preview', 'This preview expired or the campaign changed. Request another preview.');

async function validate<T>(run: () => T | Promise<T>): Promise<T> {
  try { return await run(); }
  catch (error) {
    if (error instanceof OperationError || error instanceof z.ZodError) throw error;
    throw new OperationError(422, 'invalid_operation', error instanceof Error ? error.message : 'The operation was rejected.');
  }
}

export function buildServer(options: ServerOptions) {
  const app = Fastify({ logger: options.logger ?? false, disableRequestLogging: true, bodyLimit });
  const repository = new CampaignRepository(options.db);
  const previews = new Map<string, { campaignId: string; userId: string; revision: number; expires: number; preview: CampaignPreview }>();
  const subscribers = new Map<string, Set<() => void>>();
  const closeStreams = new Set<() => void>();
  const notify = (id: string) => subscribers.get(id)?.forEach((wake) => wake());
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
    const user = async (request: FastifyRequest) => {
      const identity = await readSession(request);
      if (!identity) throw new OperationError(401, 'sign_in_required', 'Sign in with Discord to open a shared campaign.');
      return identity;
    };
    const actor = (identity: { id: string; name: string }) => identity.name + ' (Discord ' + identity.id + ')';
    const idOf = (params: unknown) => z.object({ id: campaignId }).parse(params).id;
    const load = async (request: FastifyRequest, requireAdmin = false) => {
      const identity = await user(request);
      const snapshot = await repository.load(identity.id, idOf(request.params));
      if (!snapshot) throw notFound();
      if (requireAdmin && snapshot.role !== 'admin') throw forbidden();
      return { identity, snapshot };
    };
    api.get('/campaigns', async (request) => ({ campaigns: await repository.list((await user(request)).id) }));
    api.post('/campaigns', async (request, reply) => {
      const identity = await user(request), input = createRequest.parse(request.body);
      const scenario = await validate(() => {
        if ('name' in input) return newScenario(input.name);
        const original = parseScenario(input.scenario);
        checkDatasets(original);
        const imported = branchScenario(original, original.name, 'Imported');
        const last = imported.journal.at(-1);
        if (last) last.actor = actor(identity);
        return imported;
      });
      const snapshot = await repository.create(identity.id, scenario, input.visibility);
      return reply.code(201).send(snapshot);
    });
    api.get('/campaigns/:id', async (request, reply) => {
      const json = await repository.snapshotJSON((await user(request)).id, idOf(request.params));
      if (!json) throw notFound();
      return reply.type('application/json; charset=utf-8').send(json);
    });
    api.get('/campaigns/:id/export', async (request, reply) => {
      const { snapshot } = await load(request);
      reply.header('Content-Disposition', 'attachment; filename="campaign-' + snapshot.id + '.scenario.json"');
      return snapshot.scenario;
    });
    api.post('/campaigns/:id/operations', async (request) => {
      const identity = await user(request), id = idOf(request.params), op = operationSchema.parse(request.body);
      const change = await repository.mutate(identity.id, id, (snapshot) => validate(() => runOperation(snapshot.scenario, op, actor(identity), options.environment)));
      notify(id);
      return change;
    });
    // Server-authoritative reversal: the stored inverse of one committed change is applied as a new, journalled revision.
    api.post('/campaigns/:id/revert', async (request) => {
      const identity = await user(request), id = idOf(request.params);
      const input = z.object({ revision, reason: z.string().trim().min(1).max(2000) }).strict().parse(request.body);
      const change = await repository.revert(identity.id, id, input.revision, (before, proposed, summary) => {
        const event = administrativeEvent({ scenarioId: before.id, campaignDate: before.campaignDate }, 'Undo',
          ('Reversed revision ' + input.revision + ' · ' + summary).slice(0, 500), [], input.reason);
        return finalizeChange(before, { ...proposed, journal: [...before.journal, event] }, actor(identity));
      });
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
      const params = z.object({ userId: z.string().regex(/^\d{1,24}$/) }).parse(request.params);
      const { role } = z.object({ role: z.enum(campaignRoles) }).parse(request.body);
      await repository.grant(identity.id, id, params.userId, role);
      notify(id);
      return reply.code(204).send();
    });
    api.post('/campaigns/:id/advance/preview', async (request) => {
      const { identity, snapshot } = await load(request, true), input = previewRequest.parse(request.body);
      const preview = await validate(async () => previewCampaignAdvance(snapshot.scenario, input, await options.environment(snapshot.scenario)));
      const previewId = crypto.randomUUID();
      const time = Date.now();
      for (const [key, item] of previews) {
        if (item.expires <= time || (item.userId === identity.id && item.campaignId === snapshot.id)) previews.delete(key);
      }
      if (previews.size >= 48) previews.delete(previews.keys().next().value!);
      previews.set(previewId, { campaignId: snapshot.id, userId: identity.id, revision: snapshot.revision, expires: time + 5 * 60_000, preview });
      const { regions, subjects, airMissions, resources, schedules, conditionChanges, pendingTransfers } = preview;
      const summary: SharedAdvanceSummary = { regions, subjects, airMissions, resources, schedules, conditionChanges, pendingTransfers };
      return { revision: snapshot.revision, previewId, summary };
    });
    api.post('/campaigns/:id/advance/confirm', async (request) => {
      const identity = await user(request), id = idOf(request.params);
      const { previewId } = z.object({ previewId: z.string().uuid() }).strict().parse(request.body);
      const saved = previews.get(previewId);
      if (!saved || saved.expires <= Date.now() || saved.campaignId !== id || saved.userId !== identity.id) throw stalePreview();
      const change = await repository.mutate(identity.id, id, async (snapshot) => {
        if (snapshot.revision !== saved.revision) throw stalePreview();
        const env = await options.environment(snapshot.scenario);
        const committed = await validate(() => commitCampaignAdvance(snapshot.scenario, saved.preview, env));
        return finalizeChange(snapshot.scenario, committed.scenario, actor(identity));
      });
      previews.delete(previewId);
      notify(id);
      return change;
    });
    api.get('/campaigns/:id/updates', async (request) => {
      const identity = await user(request), id = idOf(request.params);
      const { after } = z.object({ after: revision.default(0) }).parse(request.query);
      return repository.updates(identity.id, id, after);
    });
    api.get('/campaigns/:id/events', async (request, reply) => {
      const identity = await user(request), id = idOf(request.params);
      const { after } = z.object({ after: revision.default(0) }).parse(request.query);
      let cursor = request.headers['last-event-id'] === undefined ? after : revision.parse(request.headers['last-event-id']);
      const pending = await repository.updates(identity.id, id, cursor);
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
      function send(updates: Awaited<ReturnType<CampaignRepository['updates']>>) {
        if (!updates.changes.length && !updates.reset) return;
        cursor = updates.revision;
        if (!stream.write('id: ' + cursor + '\ndata: ' + JSON.stringify(updates) + '\n\n')) backpressure();
      }
      async function wake() {
        if (closed || running || draining) return;
        clearTimeout(timer);
        running = true;
        try {
          if (!(await readSession(request))) { close(); return; }
          const updates = await repository.updates(identity.id, id, cursor);
          if (closed) return;
          send(updates);
          if (!draining && Date.now() >= nextHeartbeat) {
            if (!stream.write(': connected\n\n')) backpressure();
            nextHeartbeat = Date.now() + 15_000;
          }
        } catch { close(); }
        finally {
          running = false;
          if (!closed) timer = setTimeout(wake, options.pollIntervalMs ?? 2000);
        }
      }
      stream.on('close', close);
      closeStreams.add(close);
      callbacks.add(wake);
      send(pending);
      if (!closed) timer = setTimeout(wake, options.pollIntervalMs ?? 2000);
      return reply;
    });
  }, { prefix: '/api/v1' });
  return app;
}
