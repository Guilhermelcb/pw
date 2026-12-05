import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { ZodError } from 'zod';
import { checkTopology, inspectScenarioTopology } from '../../../packages/domain/gis.js';
import { parseScenario, type Feature, type Scenario } from '../../../packages/domain/model.js';
import { joinScenario, splitScenario } from '../../../packages/shared-campaign/records.js';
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
const visibleMembership = "m.role = 'admin' OR c.visibility = 'unrestricted-testing'";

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

async function adminCampaign(sql: Sql, userId: string, id: string): Promise<CampaignRow> {
  const campaign = await campaignRow(sql, userId, id, true);
  if (!campaign) throw notFound();
  if (campaign.role !== 'admin')
    throw new CampaignRepositoryError(403, 'administrator-required', 'Only campaign administrators can make changes.');
  return campaign;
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

async function recordMembership(sql: Sql, campaignId: string, actorId: string, memberId: string, role: CampaignRole) {
  const changed = await sql.query(`INSERT INTO pa_memberships (campaign_id, user_id, role) VALUES ($1, $2, $3)
    ON CONFLICT (campaign_id, user_id) DO UPDATE SET role = EXCLUDED.role
    WHERE pa_memberships.role <> EXCLUDED.role RETURNING user_id`, [campaignId, memberId, role]);
  if (changed.length) await sql.query(`INSERT INTO pa_membership_events (campaign_id, actor_id, member_id, role)
    VALUES ($1, $2, $3, $4)`, [campaignId, actorId, memberId, role]);
}

type Inverse = { metadata?: Record<string, unknown>; rows: SharedRow[] };
export type ChangeSummary = { revision: number; actor: string; summary: string; at: string; revertedBy?: number; reversible: boolean };

/** Write the rows that differ, bump the revision and append the change with its inverse, in the caller's transaction. */
async function commitRows(sql: Sql, userId: string, id: string, row: CampaignRow, currentRows: SharedRow[], next: Scenario): Promise<SharedChange> {
  const current = joinScenario(row.metadata, currentRows);
  if (next.id !== current.id)
    throw new CampaignRepositoryError(409, 'scenario-id-changed', 'A shared campaign must keep its portable scenario ID.');
  const { metadata, rows } = splitScenario(next);
  const changes = changedRows(currentRows, rows);
  const change: SharedChange = { revision: row.revision + 1, rows: changes };
  if (!isDeepStrictEqual(row.metadata, metadata)) change.metadata = metadata;
  if (!changes.length && !change.metadata) return { revision: row.revision, rows: [] };
  // Inverse of every value change. Ordinal-only moves are recomputed on reversal and journal rows are never removed.
  const prior = new Map(currentRows.map((item) => [keyOf(item), item]));
  const altered = changes.filter((item) => item.collection !== 'journal' && !isDeepStrictEqual(prior.get(keyOf(item))?.value ?? null, item.value));
  const inverse: Inverse = { rows: altered.map((item) => prior.get(keyOf(item)) ?? { ...item, value: null }) };
  // Scenario-level fields are tracked per top-level key. updatedAt changes with every edit and is never restored.
  const metadataKeys = change.metadata ? [...new Set([...Object.keys(row.metadata), ...Object.keys(metadata)])]
    .filter((key) => key !== 'updatedAt' && !isDeepStrictEqual((row.metadata as Record<string, unknown>)[key], (metadata as Record<string, unknown>)[key])) : [];
  if (metadataKeys.length) inverse.metadata = Object.fromEntries(metadataKeys.map((key) => [key, (row.metadata as Record<string, unknown>)[key] ?? null]));
  const touched = [...altered.map(keyOf), ...metadataKeys.map((key) => 'metadata:' + key)];
  const summaryText = changes.filter((item) => item.collection === 'journal' && item.value && !prior.has(keyOf(item)))
    .map((item) => String((item.value as { summary?: unknown }).summary ?? '')).filter(Boolean).join(' · ').slice(0, 2000);
  await saveRows(sql, id, changes);
  await sql.query(`UPDATE pa_campaigns SET revision = $2, metadata = COALESCE($3::json, metadata), updated_at = now()
    WHERE id = $1`, [id, change.revision, change.metadata ? JSON.stringify(change.metadata) : null]);
  await sql.query(`INSERT INTO pa_campaign_changes (campaign_id, revision, actor_id, change, inverse, touched, summary)
    VALUES ($1, $2, $3, $4::json, $5::json, $6::json, $7)`, [id, change.revision, userId, JSON.stringify(change), JSON.stringify(inverse),
    JSON.stringify(touched), summaryText || null]);
  return change;
}

/** The SQL repository preserves portable JSON, including user properties, as scenario rows. */
function validatedScenario(raw: unknown): Scenario {
  const parsed = validateScenarioData(() => parseScenario(raw));
  // The portable format omits optional undefined properties. Compare the same representation that SQL stores.
  return JSON.parse(JSON.stringify(parsed)) as Scenario;
}

export class CampaignRepository {
  /** Serialized scenario of the latest revision per campaign, for snapshot loads. Bounded to a few campaigns. */
  private readonly snapshots = new Map<string, { revision: number; json: string }>();
  constructor(private readonly db: Database) {}

  /**
   * The snapshot as JSON text. Membership and visibility are checked on every call; the scenario text is rebuilt
   * only when the revision changed, so many clients opening one campaign do not each rebuild a multi-megabyte document.
   */
  async snapshotJSON(userId: string, id: string): Promise<string | undefined> {
    return this.db.transaction(async (sql) => {
      const row = await campaignRow(sql, userId, id);
      if (!row) return undefined;
      let cached = this.snapshots.get(id);
      if (cached?.revision !== row.revision) {
        cached = { revision: row.revision, json: JSON.stringify(joinScenario(row.metadata, await rowsFor(sql, id))) };
        this.snapshots.delete(id);
        this.snapshots.set(id, cached);
        if (this.snapshots.size > 4) this.snapshots.delete(this.snapshots.keys().next().value!);
      }
      return JSON.stringify(summary(row)).slice(0, -1) + ',"scenario":' + cached.json + '}';
    }, 'repeatable read');
  }

  async list(userId: string): Promise<CampaignSummary[]> {
    const rows = await this.db.query<CampaignRow>(`SELECT ${campaignFields} FROM pa_campaigns c
      JOIN pa_memberships m ON m.campaign_id = c.id
      WHERE m.user_id = $1 AND (${visibleMembership})
      ORDER BY c.updated_at DESC, c.id`, [userId]);
    return rows.map(summary);
  }

  async create(userId: string, raw: unknown, visibility: CampaignVisibility = 'administrator-only'): Promise<SharedSnapshot> {
    const id = randomUUID();
    const scenario = validatedScenario(raw);
    validateScenarioData(() => inspectScenarioTopology(scenario));
    const { metadata, rows } = splitScenario(scenario);
    await this.db.transaction(async (sql) => {
      await sql.query('INSERT INTO pa_campaigns (id, visibility, revision, metadata) VALUES ($1, $2, 1, $3::json)',
        [id, visibility, JSON.stringify(metadata)]);
      await recordMembership(sql, id, userId, userId, 'admin');
      await saveRows(sql, id, rows);
    });
    return { id, name: scenario.name, role: 'admin', visibility, revision: 1, scenario };
  }

  async load(userId: string, id: string): Promise<SharedSnapshot | undefined> {
    return this.db.transaction(async (sql) => {
      const row = await campaignRow(sql, userId, id);
      if (!row) return undefined;
      return { ...summary(row), scenario: joinScenario(row.metadata, await rowsFor(sql, id)) };
    }, 'repeatable read');
  }

  async mutate(userId: string, id: string, run: (snapshot: SharedSnapshot) => Scenario | Promise<Scenario>): Promise<SharedChange> {
    return this.db.transaction(async (sql) => {
      const row = await adminCampaign(sql, userId, id);
      const currentRows = await rowsFor(sql, id);
      const current = joinScenario(row.metadata, currentRows);
      const next = validatedScenario(await run({ ...summary(row), scenario: structuredClone(current) }));
      return commitRows(sql, userId, id, row, currentRows, next);
    });
  }

  /**
   * Reverse a committed change on the server. The change's stored inverse is applied to the current rows, the result is
   * validated and journalled like any edit, and it becomes a new revision. A later change to any of the same records
   * makes the reversal a conflict: those later changes must be reversed first. The journal is never rewritten.
   */
  async revert(userId: string, id: string, target: number, finalize: (before: Scenario, proposed: Scenario, summary: string) => Scenario): Promise<SharedChange> {
    return this.db.transaction(async (sql) => {
      const row = await adminCampaign(sql, userId, id);
      const [entry] = await sql.query<{ inverse: Inverse | null; touched: string[] | null; summary: string | null; reverted_by: number | null }>(
        `SELECT inverse, touched, summary, reverted_by FROM pa_campaign_changes WHERE campaign_id = $1 AND revision = $2`, [id, target]);
      if (!entry) throw new CampaignRepositoryError(404, 'change-not-found', 'This revision is not in the campaign history.');
      if (!entry.inverse || !entry.touched) throw new CampaignRepositoryError(409, 'not-reversible', 'This revision was recorded before reversal was available and cannot be reversed.');
      if (entry.reverted_by) throw new CampaignRepositoryError(409, 'already-reverted', 'Revision ' + target + ' was already reversed by revision ' + entry.reverted_by + '.');
      const keys = new Set(entry.touched);
      const later = await sql.query<{ revision: number; touched: string[] | null; change: SharedChange }>(
        `SELECT revision, touched, change FROM pa_campaign_changes WHERE campaign_id = $1 AND revision > $2 ORDER BY revision`, [id, target]);
      const conflicts = later.filter((item) => (item.touched ?? item.change.rows.filter((r) => r.collection !== 'journal').map(keyOf))
        .some((key) => keys.has(key)) || (!item.touched && !!entry.inverse!.metadata && !!item.change.metadata)).map((item) => item.revision);
      if (conflicts.length) throw new CampaignRepositoryError(409, 'conflicting-change', 'Revision ' + target + ' cannot be reversed: revision' +
        (conflicts.length > 1 ? 's ' : ' ') + conflicts.join(', ') + ' changed the same records afterwards. Reverse ' + (conflicts.length > 1 ? 'those' : 'that') + ' first.');
      const currentRows = await rowsFor(sql, id);
      const restored = new Map(currentRows.map((item) => [keyOf(item), item]));
      for (const prior of entry.inverse.rows) {
        if (prior.value === null) restored.delete(keyOf(prior));
        else restored.set(keyOf(prior), prior);
      }
      const current = joinScenario(row.metadata, currentRows);
      const proposed = validatedScenario(joinScenario(entry.inverse.metadata ? Object.fromEntries(Object.entries({ ...row.metadata, ...entry.inverse.metadata })
        .filter(([, value]) => value !== null)) as typeof row.metadata : row.metadata, [...restored.values()]));
      const next = validatedScenario(finalize(current, proposed, entry.summary ?? 'revision ' + target));
      const change = await commitRows(sql, userId, id, row, currentRows, next);
      if (change.revision === row.revision) throw new CampaignRepositoryError(409, 'nothing-to-revert', 'Revision ' + target + ' no longer changes anything.');
      await sql.query('UPDATE pa_campaign_changes SET reverted_by = $3 WHERE campaign_id = $1 AND revision = $2', [id, target, change.revision]);
      return change;
    });
  }

  /** Recent committed changes, newest first, for the shared change history. */
  async history(userId: string, id: string, limit = 50): Promise<ChangeSummary[]> {
    return this.db.transaction(async (sql) => {
      const row = await campaignRow(sql, userId, id);
      if (!row) throw notFound();
      const rows = await sql.query<{ revision: number; actor: string | null; summary: string | null; created_at: Date | string;
        reverted_by: number | null; reversible: boolean }>(`SELECT c.revision, u.name AS actor, c.summary, c.created_at, c.reverted_by,
        (c.inverse IS NOT NULL) AS reversible FROM pa_campaign_changes c LEFT JOIN pa_users u ON u.id = c.actor_id
        WHERE c.campaign_id = $1 ORDER BY c.revision DESC LIMIT $2`, [id, limit]);
      return rows.map((item) => ({ revision: item.revision, actor: item.actor ?? 'Unknown', summary: item.summary ?? '',
        at: new Date(item.created_at).toISOString(), revertedBy: item.reverted_by ?? undefined, reversible: item.reversible && !item.reverted_by }));
    }, 'repeatable read');
  }

  async updates(userId: string, id: string, after: number): Promise<SharedUpdates> {
    return this.db.transaction(async (sql) => {
      const [row] = await sql.query<{ revision: number }>(`SELECT c.revision FROM pa_campaigns c
        JOIN pa_memberships m ON m.campaign_id = c.id WHERE c.id = $1 AND m.user_id = $2 AND (${visibleMembership})`,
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

  async grant(userId: string, id: string, memberId: string, role: CampaignRole): Promise<void> {
    await this.db.transaction(async (sql) => {
      const campaign = await adminCampaign(sql, userId, id);
      if (role === 'member' && (campaign.visibility === 'administrator-only' || memberId === userId))
        throw new CampaignRepositoryError(409, 'invalid-membership',
          'Member access requires an unrestricted testing campaign and cannot replace your active administrator role.');
      if (!(await sql.query('SELECT id FROM pa_users WHERE id = $1', [memberId])).length)
        throw new CampaignRepositoryError(404, 'user-not-found', 'Ask this person to sign in once before granting them access.');
      await recordMembership(sql, id, userId, memberId, role);
    });
  }
}
