import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { newFeature, newScenario, parseScenario, type Scenario } from '../../../packages/domain/model.js';
import { recordMetadata, type MilitaryRecord } from '../../../packages/domain/military/schema.js';
import { applySharedChange } from '../../../packages/shared-campaign/records.js';
import type { SharedChange, SharedSnapshot, SharedUpdates } from '../../../packages/shared-campaign/protocol.js';
import { buildServer } from '../src/app.js';
import { migrate, type Database } from '../src/db.js';
import { testDatabase } from './database.js';

export const frontendOrigin = 'http://127.0.0.1:5173';
const admin = { id: '20000000000000001', name: 'Fictional administrator' };
const second = { id: '20000000000000002', name: 'Fictional second administrator' };
const member = { id: '20000000000000003', name: 'Fictional member' };
const outsider = { id: '20000000000000004', name: 'Fictional outsider' };
const japan = new URL('../../../scenarios/japan-oob/japan-1941-12-08.scenario.json', import.meta.url);

let db: Database;
let app: ReturnType<typeof buildServer>;
const cookies = new Map<string, string>();

/** Store a session directly, as the Discord callback would, and return its cookie. */
export async function signIn(database: Database, user: { id: string; name: string }) {
  const token = randomBytes(32).toString('base64url');
  await database.query('INSERT INTO pa_users (id, name) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING', [user.id, user.name]);
  await database.query("INSERT INTO pa_sessions (digest, user_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')",
    [createHash('sha256').update(token).digest('base64url'), user.id]);
  return 'pa_session=' + token;
}

export function serverFor(database: Database, pollIntervalMs = 50) {
  return buildServer({ db: database, environment: async (s) => ({ at: s.campaignDate, sources: [] }), pollIntervalMs,
    auth: { clientId: '1', clientSecret: 'test-only', frontendOrigin, redirectUri: 'http://127.0.0.1:8787/api/v1/auth/discord/callback', secureCookies: false } });
}

async function call<T = unknown>(user: { id: string }, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) {
  const response = await app.inject({ method, url: '/api/v1' + url, payload: payload as object,
    headers: { cookie: cookies.get(user.id) ?? '', origin: frontendOrigin } });
  return { status: response.statusCode, body: (response.body ? response.json() : undefined) as T };
}

function fictional() {
  const s = newScenario('Fictional shared test campaign');
  s.features.push(newFeature(s.layers[0].id, 'Fictional harbour', { type: 'Point', coordinates: [150, 10] }));
  const record = (id: string, coordinates: [number, number]) => ({ ...recordMetadata('create'), id, kind: 'ground', name: 'Fictional ' + id,
    position: { mode: 'independent', coordinates }, inventories: [{ resource: 'General supplies', resourceId: 'general-supplies', unit: 't', quantity: 20 }],
    resourceProfile: { rules: [{ resourceId: 'general-supplies', activity: 'Stationary', perHour: 1 }] } });
  s.military.records = [record('alpha', [150.1, 10.1]), record('bravo', [150.2, 10.2])] as MilitaryRecord[];
  return parseScenario(JSON.parse(JSON.stringify(s)));
}

async function create(scenario: unknown = fictional(), visibility = 'unrestricted-testing') {
  const created = await call<SharedSnapshot>(admin, 'POST', '/campaigns', { scenario, visibility });
  expect(created.status).toBe(201);
  return created.body;
}

const edit = (record: MilitaryRecord, notes: string) => ({ kind: 'military.save', record: { ...record, notes }, expected: record.revision });

beforeEach(async () => {
  db = testDatabase();
  await migrate(db);
  app = serverFor(db);
  await app.ready();
  for (const user of [admin, second, member, outsider]) cookies.set(user.id, await signIn(db, user));
});

afterEach(async () => {
  await app.close();
  await db.close();
});

describe('Shared campaign API', () => {
  it('requires a session, a matching origin and membership', async () => {
    const campaign = await create();
    expect((await app.inject({ url: '/api/v1/campaigns' })).statusCode).toBe(401);
    const foreign = await app.inject({ method: 'POST', url: '/api/v1/campaigns/' + campaign.id + '/operations',
      headers: { cookie: cookies.get(admin.id)!, origin: 'https://elsewhere.example' }, payload: {} });
    expect(foreign.statusCode).toBe(403);
    expect((await call(outsider, 'GET', '/campaigns/' + campaign.id)).status).toBe(404);
    expect((await call(admin, 'PUT', '/campaigns/' + campaign.id + '/members/' + member.id, { role: 'member' })).status).toBe(204);
    const read = await call<SharedSnapshot>(member, 'GET', '/campaigns/' + campaign.id);
    expect(read.status).toBe(200);
    const record = read.body.scenario.military.records[0];
    const write = await call(member, 'POST', '/campaigns/' + campaign.id + '/operations', edit(record, 'Member edit'));
    expect(write.status).toBe(403);
  });

  it('keeps administrator-only campaigns away from members', async () => {
    const campaign = await create(fictional(), 'administrator-only');
    const grant = await call(admin, 'PUT', '/campaigns/' + campaign.id + '/members/' + member.id, { role: 'member' });
    expect(grant.status).toBe(409);
    expect((await call(member, 'GET', '/campaigns/' + campaign.id)).status).toBe(404);
  });

  it('validates operations, rejects stale revisions and keeps unrelated records independent', async () => {
    const campaign = await create();
    const [alpha, bravo] = campaign.scenario.military.records;
    const path = '/campaigns/' + campaign.id + '/operations';
    const invalid = await call<{ code: string }>(admin, 'POST', path, { kind: 'military.save', record: { ...alpha, kind: 'unknown' }, expected: alpha.revision });
    expect(invalid.status).toBe(422);
    const [first, other] = await Promise.all([call<SharedChange>(admin, 'POST', path, edit(alpha, 'First edit')),
      call<SharedChange>(second, 'POST', path, edit(bravo, 'Unrelated edit'))]);
    // The second administrator has no membership yet, so only the first edit is accepted.
    expect(first.status).toBe(200);
    expect(other.status).toBe(404);
    await call(admin, 'PUT', '/campaigns/' + campaign.id + '/members/' + second.id, { role: 'admin' });
    const [unrelated, stale] = await Promise.all([call<SharedChange>(second, 'POST', path, edit(bravo, 'Unrelated edit')),
      call<{ code: string; message: string }>(second, 'POST', path, edit(alpha, 'Stale edit'))]);
    expect(unrelated.status).toBe(200);
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('stale_record');
    const current = (await call<SharedSnapshot>(admin, 'GET', '/campaigns/' + campaign.id)).body;
    expect(current.revision).toBe(3);
    expect(current.scenario.military.records.map((item) => item.notes)).toEqual(['First edit', 'Unrelated edit']);
    expect(current.scenario.journal.at(-1)?.actor).toContain(second.name);
  });

  it('accepts only the first of two simultaneous edits to one record', async () => {
    const campaign = await create();
    await call(admin, 'PUT', '/campaigns/' + campaign.id + '/members/' + second.id, { role: 'admin' });
    const alpha = campaign.scenario.military.records[0];
    const path = '/campaigns/' + campaign.id + '/operations';
    const results = await Promise.all([call(admin, 'POST', path, edit(alpha, 'From the first')), call(second, 'POST', path, edit(alpha, 'From the second'))]);
    expect(results.map((item) => item.status).sort()).toEqual([200, 409]);
    const current = (await call<SharedSnapshot>(admin, 'GET', '/campaigns/' + campaign.id)).body;
    expect(current.revision).toBe(2);
  });

  it('commits a previewed advancement atomically and rejects a second preview from the same revision', async () => {
    const campaign = await create();
    await call(admin, 'PUT', '/campaigns/' + campaign.id + '/members/' + second.id, { role: 'admin' });
    const regionIds = campaign.scenario.campaign.regions.map((item) => item.id);
    const base = '/campaigns/' + campaign.id + '/advance/';
    const mine = await call<{ previewId: string; revision: number; summary: { resources: { entries: unknown[] } } }>(admin, 'POST', base + 'preview', { regionIds, durationSeconds: 4 * 3600 });
    const theirs = await call<{ previewId: string }>(second, 'POST', base + 'preview', { regionIds, durationSeconds: 2 * 3600 });
    expect(mine.status).toBe(200);
    expect(mine.body.summary.resources.entries).toHaveLength(2);
    // A preview never changes committed state.
    expect((await call<SharedSnapshot>(admin, 'GET', '/campaigns/' + campaign.id)).body.revision).toBe(1);
    const [a, b] = await Promise.all([call<SharedChange>(admin, 'POST', base + 'confirm', { previewId: mine.body.previewId }),
      call<{ code: string }>(second, 'POST', base + 'confirm', { previewId: theirs.body.previewId })]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const current = (await call<SharedSnapshot>(admin, 'GET', '/campaigns/' + campaign.id)).body;
    expect(current.revision).toBe(2);
    const supplies = current.scenario.military.records.map((item) => 'inventories' in item ? item.inventories[0].quantity : undefined);
    expect(supplies).toEqual(a.status === 200 ? [16, 16] : [18, 18]);
    expect((await call(admin, 'POST', base + 'confirm', { previewId: mine.body.previewId })).status).toBe(409);
  });

  it('replays missed changes in order and asks for a full refresh when history is unavailable', async () => {
    const campaign = await create();
    const path = '/campaigns/' + campaign.id + '/operations';
    let records = campaign.scenario.military.records;
    for (let i = 0; i < 3; i++) {
      const change = await call<SharedChange>(admin, 'POST', path, edit(records[0], 'Revision ' + i));
      records = applySharedChange({ ...campaign.scenario, military: { ...campaign.scenario.military, records } }, change.body).military.records;
    }
    const missed = await call<SharedUpdates>(admin, 'GET', '/campaigns/' + campaign.id + '/updates?after=1');
    expect(missed.body.changes.map((item) => item.revision)).toEqual([2, 3, 4]);
    const replayed = missed.body.changes.reduce((s, change) => applySharedChange(s, change), campaign.scenario as Scenario);
    const current = (await call<SharedSnapshot>(admin, 'GET', '/campaigns/' + campaign.id)).body;
    expect(replayed).toEqual(current.scenario);
    expect((await call<SharedUpdates>(admin, 'GET', '/campaigns/' + campaign.id + '/updates?after=9')).body.reset).toBe(true);
    expect((await call<SharedUpdates>(admin, 'GET', '/campaigns/' + campaign.id + '/updates?after=4')).body).toEqual({ revision: 4, changes: [], reset: false });
  });

  it('streams committed changes and resumes from Last-Event-ID after a disconnect', async () => {
    const campaign = await create();
    await app.listen({ host: '127.0.0.1', port: 0 });
    const origin = 'http://127.0.0.1:' + (app.server.address() as AddressInfo).port;
    async function listen(after: number, lastEventId?: string) {
      const controller = new AbortController();
      const response = await fetch(origin + '/api/v1/campaigns/' + campaign.id + '/events?after=' + after,
        { headers: { cookie: cookies.get(admin.id)!, ...(lastEventId ? { 'last-event-id': lastEventId } : {}) }, signal: controller.signal });
      const reader = response.body!.getReader(), decoder = new TextDecoder();
      let buffer = '';
      return {
        async next(): Promise<SharedUpdates> {
          while (!buffer.includes('\ndata: ') || !buffer.slice(buffer.indexOf('\ndata: ')).includes('\n\n')) {
            const { value, done } = await reader.read();
            if (done) throw Error('stream closed');
            buffer += decoder.decode(value);
          }
          const start = buffer.indexOf('data: ') + 6, end = buffer.indexOf('\n\n', start);
          const data = buffer.slice(start, end);
          buffer = buffer.slice(end + 2);
          return JSON.parse(data);
        },
        close: () => controller.abort(),
      };
    }
    const stream = await listen(1);
    const record = campaign.scenario.military.records[0];
    await call(admin, 'POST', '/campaigns/' + campaign.id + '/operations', edit(record, 'Live edit'));
    expect((await stream.next()).changes.map((item) => item.revision)).toEqual([2]);
    stream.close();
    const latest = (await call<SharedSnapshot>(admin, 'GET', '/campaigns/' + campaign.id)).body.scenario.military.records[0];
    await call(admin, 'POST', '/campaigns/' + campaign.id + '/operations', edit(latest, 'Missed edit'));
    const resumed = await listen(1, '2');
    expect((await resumed.next()).changes.map((item) => item.revision)).toEqual([3]);
    resumed.close();
  });

  it('imports the Japan scenario and exports a file that local mode accepts unchanged', async () => {
    const source = parseScenario(JSON.parse(readFileSync(japan, 'utf8')));
    const campaign = await create(source, 'administrator-only');
    expect(campaign.scenario.military.records).toHaveLength(832);
    const exported = await app.inject({ url: '/api/v1/campaigns/' + campaign.id + '/export', headers: { cookie: cookies.get(admin.id)! } });
    expect(exported.headers['content-disposition']).toContain('.scenario.json');
    const local = parseScenario(exported.json());
    expect(local.military.records).toEqual(JSON.parse(JSON.stringify(source.military.records)));
    expect(local.provenance.type).toBe('Imported');
    expect((await app.inject('/health')).json()).toEqual({ status: 'ok' });
  });
});
