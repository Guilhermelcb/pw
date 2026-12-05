import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { ZodError } from 'zod';
import { checkTopology, inspectScenarioTopology } from '../../../packages/domain/gis.js';
import { parseScenario, type Feature, type Scenario } from '../../../packages/domain/model.js';
import { joinCampaign, splitCampaign } from '../../../packages/shared-campaign/records.js';
import { administrativeRoles, defaultSettings, emptyPlay, type Member, type PlayState } from '../../../packages/shared-campaign/play.js';
import { parsePlay } from '../../../packages/shared-campaign/validate.js';
import type {
  CampaignRole, CampaignSummary, CampaignVisibility, SharedChange, SharedRow, SharedSnapshot, SharedUpdates,
} from '../../../packages/shared-campaign/protocol.js';
import type { Database, Sql } from './db.js';

export class CampaignRepositoryError extends Error {
  constructor(readonly statusCode: number, readonly code: string, message: string) {
    super(message);
  }
}

const replayLimit = 100;
const replayByteLimit = 4 * 1024 * 1024;

type CampaignRow = Omit<CampaignSummary, 'name'> & { metadata: Record<string, unknown> };

const campaignFields = 'c.id, c.revision, c.visibility, c.metadata, m.role';
const visibleMembership = "m.role IN ('owner', 'admin') OR c.visibility <> 'administrator-only'";
const unrestrictedMembership = "m.role IN ('owner', 'admin')";

function summary({ metadata, ...row }: CampaignRow): CampaignSummary {
  return { ...row, name: metadata.name as string };
}

function notFound(): CampaignRepositoryError {
  return new CampaignRepositoryError(404, 'campaign-not-found', 'This campaign is unavailable to your account.');
}

async function campaignRow(sql: Sql, userId: string, id: string, lock = false): Promise<CampaignRow | undefined> {
  const [row] = await sql.query<CampaignRow>(`SELECT ${campaignFields} FROM pa_campaigns c
    JOIN pa_memberships m ON m.campaign_id = c.id
    WHERE c.id = $1 AND m.user_id = $2 AND (${visibleMembership})
    ${lock ? 'FOR UPDATE OF c, m' : ''}`, [id, userId]);
  return row;
}

function rowsFor(sql: Sql, id: string): Promise<SharedRow[]> {
  return sql.query<SharedRow & Record<string, unknown>>(`SELECT collection, row_id AS id, ordinal, value
    FROM pa_campaign_rows WHERE campaign_id = $1`, [id]);
}

function keyOf(row: SharedRow): string {
  return JSON.stringify([row.collection, row.id]);
}

function validateScenarioData<T>(validate: () => T): T {
  try {
    return validate();
  } catch (error) {
    if (error instanceof ZodError) throw error;
    throw new CampaignRepositoryError(422, 'invalid-scenario', error instanceof Error ? error.message : 'The scenario is invalid.');
  }
}

function changedRows(before: SharedRow[], after: SharedRow[]): SharedRow[] {
  const remaining = new Map(before.map((row) => [keyOf(row), row]));
  const changes: SharedRow[] = [];
  for (const row of after) {
    const key = keyOf(row);
    const previous = remaining.get(key);
    if (row.collection === 'features' && !isDeepStrictEqual(previous?.value, row.value))
      validateScenarioData(() => checkTopology((row.value as Feature).geometry));
    if (!isDeepStrictEqual(previous, row)) changes.push(row);
    remaining.delete(key);
  }
  for (const row of remaining.values()) changes.push({ ...row, value: null });
  return changes;
}

async function saveRows(sql: Sql, id: string, rows: SharedRow[]): Promise<void> {
  const deletes = rows.filter((row) => row.value === null);
  const writes = rows.filter((row) => row.value !== null)
    .map((row) => ({ ...row, value: JSON.stringify(row.value) }));
  if (deletes.length) await sql.query(`DELETE FROM pa_campaign_rows target
    USING json_to_recordset($2::json) AS removed(collection text, id text)
    WHERE target.campaign_id = $1 AND target.collection = removed.collection AND target.row_id = removed.id`,
  [id, JSON.stringify(deletes)]);
  if (writes.length) await sql.query(`INSERT INTO pa_campaign_rows (campaign_id, collection, row_id, ordinal, value)
    SELECT $1, edit.collection, edit.id, edit.ordinal, edit.value::json
    FROM json_to_recordset($2::json) AS edit(collection text, id text, ordinal integer, value text)
    ON CONFLICT (campaign_id, collection, row_id)
    DO UPDATE SET ordinal = EXCLUDED.ordinal, value = EXCLUDED.value`,
  [id, JSON.stringify(writes)]);
}

async function recordMembership(sql: Sql, campaignId: string, actorId: string, memberId: string, role: CampaignRole | null) {
  const changed = role === null
    ? await sql.query('DELETE FROM pa_memberships WHERE campaign_id = $1 AND user_id = $2 RETURNING user_id', [campaignId, memberId])
    : await sql.query(`INSERT INTO pa_memberships (campaign_id, user_id, role) VALUES ($1, $2, $3)
    ON CONFLICT (campaign_id, user_id) DO UPDATE SET role = EXCLUDED.role
    WHERE pa_memberships.role <> EXCLUDED.role RETURNING user_id`, [campaignId, memberId, role]);
  if (changed.length) await sql.query(`INSERT INTO pa_membership_events (campaign_id, actor_id, member_id, role)
    VALUES ($1, $2, $3, $4)`, [campaignId, actorId, memberId, role ?? 'removed']);
}

/** The SQL repository preserves portable JSON, including user properties, as scenario rows. */
function validatedScenario(raw: unknown): Scenario {
  const parsed = validateScenarioData(() => parseScenario(raw));
  // The portable format omits optional undefined properties. Compare the same representation that SQL stores.
  return JSON.parse(JSON.stringify(parsed)) as Scenario;
}

function validatedPlay(play: PlayState): PlayState {
  const parsed = validateScenarioData(() => parsePlay(play));
  return JSON.parse(JSON.stringify(parsed)) as PlayState;
}

export type CampaignState = { scenario: Scenario; play: PlayState };
export type Membership = CampaignSummary & { metadata: Record<string, unknown> };
export interface MutationContext extends CampaignSummary {
  scenario: Scenario;
  play: PlayState;
  /** Name of a signed-in Atlas account, or undefined. */
  userName(userId: string): Promise<string | undefined>;
}
const adminOnly = (role: CampaignRole) => administrativeRoles.has(role);

export class CampaignRepository {
  constructor(private readonly db: Database) {}

  async list(userId: string): Promise<CampaignSummary[]> {
    const rows = await this.db.query<CampaignRow>(`SELECT ${campaignFields} FROM pa_campaigns c
      JOIN pa_memberships m ON m.campaign_id = c.id
      WHERE m.user_id = $1 AND (${visibleMembership})
      ORDER BY c.updated_at DESC, c.id`, [userId]);
    return rows.map(summary);
  }

  async create(user: { id: string; name: string }, raw: unknown, visibility: CampaignVisibility = 'administrator-only'): Promise<SharedSnapshot> {
    const id = randomUUID();
    const scenario = validatedScenario(raw);
    validateScenarioData(() => inspectScenarioTopology(scenario));
    const play = validatedPlay({ ...emptyPlay(), members: [{ id: user.id, name: user.name, role: 'owner', factionIds: [], updatedAt: new Date().toISOString() }],
      settings: [defaultSettings()] });
    const { metadata, rows } = splitCampaign(scenario, play);
    await this.db.transaction(async (sql) => {
      await sql.query('INSERT INTO pa_campaigns (id, visibility, revision, metadata) VALUES ($1, $2, 1, $3::json)',
        [id, visibility, JSON.stringify(metadata)]);
      await recordMembership(sql, id, user.id, user.id, 'owner');
      await saveRows(sql, id, rows);
    });
    return { id, name: scenario.name, role: 'owner', visibility, revision: 1, scenario, play, restricted: false, viewer: { ...user, role: 'owner' } };
  }

  /** Membership of one user in one campaign, without loading campaign rows. */
  async membership(userId: string, id: string): Promise<Membership | undefined> {
    const row = await campaignRow(this.db, userId, id);
    return row && { ...summary(row), metadata: row.metadata };
  }

  /** The authoritative campaign at its current revision. Callers authorize access first. */
  async state(id: string): Promise<CampaignState & { revision: number }> {
    return this.db.transaction(async (sql) => {
      const [row] = await sql.query<{ revision: number; metadata: Record<string, unknown> }>('SELECT revision, metadata FROM pa_campaigns WHERE id = $1', [id]);
      if (!row) throw notFound();
      return { revision: row.revision, ...joinCampaign(row.metadata, await rowsFor(sql, id)) };
    }, 'repeatable read');
  }

  /** Membership and authoritative state together, for tools and tests. */
  async load(userId: string, id: string): Promise<(CampaignSummary & CampaignState) | undefined> {
    const membership = await this.membership(userId, id);
    if (!membership) return undefined;
    const { metadata: _metadata, ...rest } = membership;
    const state = await this.state(id);
    return { ...rest, revision: state.revision, scenario: state.scenario, play: state.play };
  }

  /** Account names and authoritative roles of a campaign's members. */
  async roster(id: string): Promise<{ id: string; name: string; role: CampaignRole }[]> {
    return this.db.query<{ id: string; name: string; role: CampaignRole }>(`SELECT u.id, u.name, m.role FROM pa_memberships m
      JOIN pa_users u ON u.id = m.user_id WHERE m.campaign_id = $1 ORDER BY u.name, u.id`, [id]);
  }

  /**
   * Commit one change. `allow` decides which membership roles may run it; the operation itself enforces finer
   * permissions. Membership roles follow the campaign's member records in the same transaction.
   */
  async mutate(userId: string, id: string, run: (context: MutationContext) => Scenario | CampaignState | Promise<Scenario | CampaignState>,
    allow: (role: CampaignRole) => boolean = adminOnly): Promise<SharedChange> {
    return this.db.transaction(async (sql) => {
      const row = await campaignRow(sql, userId, id, true);
      if (!row) throw notFound();
      if (!allow(row.role))
        throw new CampaignRepositoryError(403, 'administrator-required', 'Only campaign administrators can make changes.');
      const currentRows = await rowsFor(sql, id);
      const current = joinCampaign(row.metadata, currentRows);
      const userName = async (member: string) => (await sql.query<{ name: string }>('SELECT name FROM pa_users WHERE id = $1', [member]))[0]?.name;
      const result = await run({ ...summary(row), scenario: structuredClone(current.scenario), play: structuredClone(current.play), userName });
      const proposed = 'schemaVersion' in result ? { scenario: result, play: current.play } : result;
      const next = { scenario: validatedScenario(proposed.scenario), play: validatedPlay(proposed.play) };
      if (next.scenario.id !== current.scenario.id)
        throw new CampaignRepositoryError(409, 'scenario-id-changed', 'A shared campaign must keep its portable scenario ID.');
      for (const before of current.play.submissions) {
        const after = next.play.submissions.find((item) => item.id === before.id);
        if (!after || !isDeepStrictEqual(after.revisions.slice(0, before.revisions.length), before.revisions))
          throw new CampaignRepositoryError(409, 'immutable-revision', 'Submitted order revisions cannot be changed or removed.');
      }
      const { metadata, rows } = splitCampaign(next.scenario, next.play);
      const changes = changedRows(currentRows, rows);
      const change: SharedChange = { revision: row.revision + 1, rows: changes };
      if (!isDeepStrictEqual(row.metadata, metadata)) change.metadata = metadata;
      if (!changes.length && !change.metadata) return { revision: row.revision, rows: [] };
      for (const member of changes.filter((item) => item.collection === 'play.members')) {
        const value = member.value as Member | null;
        const memberId = value?.id ?? current.play.members.find((item) => item.id === member.id)?.id ?? member.id;
        await recordMembership(sql, id, userId, memberId, value ? value.role : null);
      }
      await saveRows(sql, id, changes);
      await sql.query(`UPDATE pa_campaigns SET revision = $2, metadata = COALESCE($3::json, metadata), updated_at = now()
        WHERE id = $1`, [id, change.revision, change.metadata ? JSON.stringify(change.metadata) : null]);
      await sql.query(`INSERT INTO pa_campaign_changes (campaign_id, revision, actor_id, change) VALUES ($1, $2, $3, $4::json)`,
        [id, change.revision, userId, JSON.stringify(change)]);
      return change;
    });
  }

  /** Unrestricted change history. Only administrators may replay it; other members receive filtered views. */
  async updates(userId: string, id: string, after: number): Promise<SharedUpdates> {
    return this.db.transaction(async (sql) => {
      const [row] = await sql.query<{ revision: number }>(`SELECT c.revision FROM pa_campaigns c
        JOIN pa_memberships m ON m.campaign_id = c.id WHERE c.id = $1 AND m.user_id = $2 AND (${unrestrictedMembership})`,
      [id, userId]);
      if (!row) throw notFound();
      const { revision } = row;
      if (!Number.isInteger(after) || after < 1 || after > revision || revision - after > replayLimit)
        return { revision, changes: [], reset: true };
      if (after === revision) return { revision, changes: [], reset: false };
      const rows = await sql.query<{ change: SharedChange | null }>(`SELECT
        CASE WHEN sum(octet_length(change::text)) OVER () <= $3 THEN change END AS change
        FROM pa_campaign_changes WHERE campaign_id = $1 AND revision > $2 ORDER BY revision`, [id, after, replayByteLimit]);
      if (rows.length !== revision - after || rows.some((item, index) => item.change?.revision !== after + index + 1))
        return { revision, changes: [], reset: true };
      return { revision, changes: rows.map((item) => item.change!), reset: false };
    }, 'repeatable read');
  }
}
