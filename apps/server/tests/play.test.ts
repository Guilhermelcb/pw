import type { AddressInfo } from 'node:net';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Scenario } from '../../../packages/domain/model.js';
import { demoAccounts, multiplayerScenario, multiplayerSetup } from '../../../packages/shared-campaign/demo.js';
import type { OrderPayload, Submission } from '../../../packages/shared-campaign/play.js';
import type { SharedChange, SharedSnapshot, SharedUpdates } from '../../../packages/shared-campaign/protocol.js';
import { applyPlayChange, applySharedChange } from '../../../packages/shared-campaign/records.js';
import { migrate, type Database } from '../src/db.js';
import { testDatabase } from './database.js';
import { frontendOrigin, serverFor, signIn } from './helpers.js';

type Account = { id: string; name: string };
const { umpire, assistant, kestrelGround, kestrelAir, kestrelNaval, corvidGround, corvidAir, liaison } = demoAccounts;
const outsider = { id: '59999999999999999', name: 'Fictional outsider' };
let scenario: Scenario;
let db: Database;
let app: ReturnType<typeof serverFor>;
let campaignId: string;
const cookies = new Map<string, string>();

beforeAll(() => { scenario = multiplayerScenario(); });

async function call<T = unknown>(user: Account, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) {
  const response = await app.inject({ method, url: '/api/v1' + url, payload: payload as object,
    headers: { cookie: cookies.get(user.id) ?? '', origin: frontendOrigin } });
  return { status: response.statusCode, body: (response.body ? response.json() : undefined) as T, raw: response.body };
}
const base = () => '/campaigns/' + campaignId;
const snapshot = async (user: Account) => (await call<SharedSnapshot>(user, 'GET', base())).body;
const admin = (op: unknown, user: Account = umpire) => call<SharedChange & { code?: string; message?: string }>(user, 'POST', base() + '/operations', op);
const player = (user: Account, op: unknown) => call<{ revision: number; submissionId?: string; submissionRevision?: string; code?: string; message?: string }>(
  user, 'POST', base() + '/player', op);

const hiddenFromKestrel = ['corvid-1-div', 'Corvid 1st Division', 'corvid-guard', 'Corvid Guard Regiment', 'corvid-flotilla', 'Corvid Flotilla',
  'corvid-strike', 'Corvid Strike Squadron', 'lark-company', 'Lark Company', 'True position is about 7 km'];

function movement(subjectId: string, name: string, to: [number, number], departureAt = '1941-12-08T01:00:00.000Z', kind: 'ground-movement' | 'naval-movement' = 'ground-movement'): OrderPayload {
  const from = scenario.military.records.find((item) => item.id === subjectId) as { position: { coordinates: [number, number] } };
  return { kind, movement: { subjectId, name, waypoints: [from.position.coordinates, to], modes: [kind === 'ground-movement' ? 'off-road' : 'open-water'], departureAt } } as OrderPayload;
}

beforeEach(async () => {
  db = testDatabase();
  await migrate(db);
  app = serverFor(db);
  await app.ready();
  for (const user of [...Object.values(demoAccounts), outsider]) cookies.set(user.id, await signIn(db, user));
  const created = await call<SharedSnapshot>(umpire, 'POST', '/campaigns', { scenario, visibility: 'restricted' });
  expect(created.status).toBe(201);
  campaignId = created.body.id;
  for (const op of multiplayerSetup(scenario)) {
    const result = await admin(op);
    expect(result.status, JSON.stringify(result.body)).toBe(200);
  }
});

afterEach(async () => {
  await app.close();
  await db.close();
});

describe('Player participation and restricted read models', () => {
  it('applies command inheritance, explicit exceptions and organizational independence from attachment', async () => {
    const control = (view: SharedSnapshot) => new Map(view.play.control.map((item) => [item.id, item]));
    const ground = control(await snapshot(kestrelGround));
    expect([...ground.keys()].sort()).toEqual(['ash-regiment', 'brass-motor', 'fern-regiment', 'heron-division', 'kestrel-army', 'kestrel-division']);
    // The Copper Motor Brigade is operationally attached to the Kestrel Division but administratively outside the army group.
    expect(ground.has('copper-brigade')).toBe(false);
    const naval = control(await snapshot(kestrelNaval));
    expect(naval.get('tern-force')).toMatchObject({ order: true });
    expect(naval.get('puffin-flight')).toMatchObject({ view: true, order: false, edit: false });
    expect(control(await snapshot(kestrelAir)).get('puffin-flight')).toMatchObject({ order: true });
    const corvid = control(await snapshot(corvidGround));
    expect(corvid.get('corvid-1-div')).toMatchObject({ order: true });
    expect(corvid.get('corvid-strike')).toMatchObject({ view: true, edit: false, order: false });
    expect(control(await snapshot(liaison)).get('kestrel-command')).toEqual({ id: 'kestrel-command', view: true, edit: false, order: false });
  });

  it('never sends hidden records, fields or references in snapshots, exports or search data', async () => {
    const view = await call<SharedSnapshot>(kestrelGround, 'GET', base());
    expect(view.body.restricted).toBe(true);
    for (const text of hiddenFromKestrel) expect(view.raw).not.toContain(text);
    const records = new Map(view.body.scenario.military.records.map((item) => [item.id, item]));
    // Allied Wren information is partially disclosed: identity, position and the strength rule, but not inventories.
    expect(records.get('wren-garrison')).toMatchObject({ strength: { present: 850 }, readiness: 70 });
    // Own-faction records outside the player's command show identity and position only.
    const copper = records.get('copper-brigade') as Record<string, unknown>;
    expect(copper.inventories).toEqual([]);
    expect(copper.resourceProfile).toBeUndefined();
    expect(copper.source).toBeUndefined();
    expect(copper.operationalId).toBe('kestrel-division');
    // A controlled formation is complete.
    expect((records.get('fern-regiment') as { inventories: { quantity: number }[] }).inventories[0]?.quantity).toBe(30);
    // Every reference in the view resolves inside the view, so hierarchy counts and stacks cannot reveal hidden records.
    for (const record of records.values()) {
      for (const key of ['parentId', 'operationalId', 'commandId'] as const) {
        const parent = (record as Record<string, unknown>)[key] as string | undefined;
        if (parent) expect(records.has(parent), record.id + '.' + key).toBe(true);
      }
    }
    // Intelligence arrives without the administrator's link and notes.
    const intel = view.body.play.intelligence;
    expect(intel.map((item) => item.title).sort()).toEqual(['Airfield activity near Rook Field', 'Enemy division west of the Kestrel River']);
    expect(intel[0]).not.toHaveProperty('linkedRecordId');
    expect(intel[0]).not.toHaveProperty('adminNotes');
    expect(view.body.play.rules).toEqual([]);
    expect(view.body.play.members.map((item) => item.id)).toEqual([kestrelGround.id]);
    const exported = await call(kestrelGround, 'GET', base() + '/export');
    expect(exported.status).toBe(200);
    for (const text of hiddenFromKestrel) expect(exported.raw).not.toContain(text);
    // Corvid players never see Kestrel's secret detachment or the Kestrel intelligence.
    const corvid = await call<SharedSnapshot>(corvidGround, 'GET', base());
    for (const text of ['lark-company', 'Lark Company', 'Enemy division west', 'heron-division']) expect(corvid.raw).not.toContain(text);
    expect(corvid.body.play.intelligence.map((item) => item.title)).toEqual(['Naval force east of the sea sector']);
    // Different players receive different information from the same campaign revision.
    const sizes = await Promise.all([kestrelGround, kestrelAir, corvidGround, umpire].map(async (user) => JSON.stringify((await snapshot(user)).scenario.military.records)));
    expect(new Set(sizes).size).toBe(4);
  });

  it('rejects unauthorized endpoint calls on the server, whatever the interface shows', async () => {
    expect((await call(outsider, 'GET', base())).status).toBe(404);
    expect((await call(kestrelGround, 'GET', base() + '/view?as=' + corvidGround.id)).status).toBe(403);
    expect((await call(kestrelGround, 'GET', base() + '/export/administration')).status).toBe(403);
    expect((await call(kestrelGround, 'POST', base() + '/advance/preview', { regionIds: ['campaign-wide'], durationSeconds: 3600 })).status).toBe(403);
    expect((await call(kestrelGround, 'POST', base() + '/review/batch', { items: [{ kind: 'submission.review', id: 'x', expected: 'x', action: 'Approved' }] })).status).toBe(403);
    const heron = scenario.military.records.find((item) => item.id === 'heron-division')!;
    expect((await admin({ kind: 'military.save', record: { ...heron, notes: 'Player edit' }, expected: heron.revision }, kestrelGround)).status).toBe(403);
    expect((await admin({ kind: 'intel.withdraw', id: 'x', expected: 'x' }, kestrelGround)).status).toBe(403);
    // Unauthorized orders: attached but uncontrolled, enemy, excepted and observer.
    expect((await player(kestrelGround, { kind: 'submission.save', payload: movement('copper-brigade', 'Copper', [124.3, 16.8]), submit: true, expected: null })).status).toBe(403);
    const enemy = await player(kestrelGround, { kind: 'submission.save', payload: movement('corvid-1-div', 'Probe', [124.5, 17.0]), submit: true, expected: null });
    expect(enemy.status).toBe(404);
    expect(JSON.stringify(enemy.body)).not.toContain('Corvid');
    expect((await player(corvidGround, { kind: 'submission.save', submit: true, expected: null, payload: { kind: 'air-mission', mission: { name: 'Strike', type: 'Strike',
      allocations: [{ unitId: 'corvid-strike', templateId: 'demo-scout', quantity: 2 }], originId: 'rook-field', recoveryId: 'rook-field',
      departureAt: '1941-12-08T04:00:00.000Z', waypoints: [[124.2, 16.9]] } } })).status).toBe(403);
    expect((await player(liaison, { kind: 'submission.save', payload: movement('heron-division', 'Observer', [124.2, 16.95]), submit: true, expected: null })).status).toBe(403);
    // Players may edit only permitted attributes of records they may edit.
    expect((await player(kestrelGround, { kind: 'record.edit', recordId: 'heron-division', expected: heron.revision, patch: { mapVisibility: 'Hidden' } })).status).toBe(403);
    const edited = await player(kestrelGround, { kind: 'record.edit', recordId: 'heron-division', expected: heron.revision, patch: { shortName: 'Heron' } });
    expect(edited.status).toBe(200);
    expect((await player(kestrelGround, { kind: 'record.edit', recordId: 'copper-brigade', expected: 'x', patch: { shortName: 'Copper' } })).status).toBe(403);
    // Feasibility checks are authorized and scrubbed in the same way.
    expect((await call(kestrelGround, 'POST', base() + '/player/assess', { payload: movement('corvid-1-div', 'Probe', [124.5, 17.0]) })).status).toBe(404);
  });

  it('filters synchronization, replay and reconnection, and invalidates clients when permissions change', async () => {
    await app.listen({ host: '127.0.0.1', port: 0 });
    const origin = 'http://127.0.0.1:' + (app.server.address() as AddressInfo).port;
    const first = await call<SharedSnapshot>(kestrelGround, 'GET', base());
    const received: string[] = [];
    const controller = new AbortController();
    const response = await fetch(origin + '/api/v1' + base() + '/events?after=' + first.body.revision, { headers: { cookie: cookies.get(kestrelGround.id)! }, signal: controller.signal });
    const reader = response.body!.getReader(), decoder = new TextDecoder();
    let buffer = '';
    async function next(): Promise<SharedUpdates> {
      while (!/\ndata: .*\n\n/.test(buffer)) {
        const { value, done } = await reader.read();
        if (done) throw Error('stream closed');
        const text = decoder.decode(value);
        received.push(text);
        buffer += text;
      }
      const start = buffer.indexOf('data: ') + 6, end = buffer.indexOf('\n\n', start);
      const data = buffer.slice(start, end);
      buffer = buffer.slice(end + 2);
      return JSON.parse(data);
    }
    // An edit of a hidden enemy record produces no event for the player; an edit of a controlled record does.
    const admins = await snapshot(umpire);
    const enemy = admins.scenario.military.records.find((item) => item.id === 'corvid-1-div')!;
    expect((await admin({ kind: 'military.save', record: { ...enemy, notes: 'Secret Corvid plan' }, expected: enemy.revision })).status).toBe(200);
    const heron = admins.scenario.military.records.find((item) => item.id === 'heron-division')!;
    expect((await admin({ kind: 'military.save', record: { ...heron, readiness: 64 }, expected: heron.revision })).status).toBe(200);
    const update = await next();
    expect(update.changes).toHaveLength(1);
    expect(update.changes[0].base).toBe(first.body.revision);
    expect(update.changes[0].rows.map((row) => row.id)).toEqual([JSON.stringify(['heron-division', 0])]);
    const applied = applySharedChange(first.body.scenario, update.changes[0]);
    expect((applied.military.records.find((item) => item.id === 'heron-division') as { readiness?: number }).readiness).toBe(64);
    // Reconnection with the last revision replays only the filtered difference.
    const latest = await snapshot(umpire);
    const fern = latest.scenario.military.records.find((item) => item.id === 'fern-regiment')!;
    await admin({ kind: 'military.save', record: { ...fern, readiness: 55 }, expected: fern.revision });
    await admin({ kind: 'military.save', record: { ...enemy, notes: 'Second secret', revision: (latest.scenario.military.records.find((item) => item.id === 'corvid-1-div')!).revision },
      expected: latest.scenario.military.records.find((item) => item.id === 'corvid-1-div')!.revision });
    const nextUpdate = await next();
    const replay = await call<SharedUpdates>(kestrelGround, 'GET', base() + '/updates?after=' + update.revision);
    // Either the stream or the replay delivers the Fern change; neither contains Corvid data.
    expect([...nextUpdate.changes, ...replay.body.changes].flatMap((change) => change.rows.map((row) => row.id))).toContain(JSON.stringify(['fern-regiment', 0]));
    expect((await call<SharedUpdates>(kestrelGround, 'GET', base() + '/updates?after=1')).body.reset).toBe(true);
    // Revoking the command assignment invalidates the client's view.
    const grant = (await snapshot(umpire)).play.grants.find((item) => item.userId === kestrelGround.id)!;
    await admin({ kind: 'grant.remove', id: grant.id });
    let reset = await next();
    while (!reset.reset) reset = await next();
    const reduced = await snapshot(kestrelGround);
    expect(reduced.play.control).toEqual([]);
    expect((reduced.scenario.military.records.find((item) => item.id === 'heron-division') as Record<string, unknown>).source).toBeUndefined();
    controller.abort();
    for (const text of ['Secret Corvid plan', 'Second secret', ...hiddenFromKestrel]) expect(received.join('')).not.toContain(text);
    // Removing the membership revokes access entirely.
    await admin({ kind: 'member.remove', userId: kestrelGround.id });
    expect((await call(kestrelGround, 'GET', base())).status).toBe(404);
    expect((await call(kestrelGround, 'GET', base() + '/updates?after=1')).status).toBe(404);
    expect((await call(kestrelGround, 'GET', base() + '/export')).status).toBe(404);
  });

  it('runs submissions through review, approval, scheduling and execution, with immutable revisions', async () => {
    const draft = await player(kestrelGround, { kind: 'submission.save', payload: movement('fern-regiment', 'Fern advance', [124.16, 17.33]), submit: false, expected: null });
    expect(draft.status, JSON.stringify(draft.body)).toBe(200);
    let mine = (await snapshot(kestrelGround)).play.submissions[0];
    expect(mine.status).toBe('Draft');
    // A stale revision is rejected.
    expect((await player(kestrelGround, { kind: 'submission.save', id: mine.id, payload: movement('fern-regiment', 'Fern advance', [124.17, 17.33]), submit: true,
      expected: 'stale' })).status).toBe(409);
    const submitted = await player(kestrelGround, { kind: 'submission.save', id: mine.id, payload: movement('fern-regiment', 'Fern advance', [124.17, 17.33]),
      submit: true, expected: mine.revision });
    expect(submitted.status).toBe(200);
    mine = (await snapshot(kestrelGround)).play.submissions[0];
    expect(mine).toMatchObject({ status: 'Submitted', revisions: [{ number: 1 }, { number: 2 }] });
    // Feasibility is available to the player before approval.
    const feasibility = await call<{ feasibility: string; totalMeters: number }>(kestrelGround, 'POST', base() + '/player/assess', { payload: mine.revisions[1].payload });
    expect(feasibility.status).toBe(200);
    expect(feasibility.body.totalMeters).toBeGreaterThan(1000);
    // Two administrators review at once: only one decision commits.
    const reviews = await Promise.all([umpire, assistant].map((user) => admin({ kind: 'submission.review', id: mine.id, expected: mine.revision, action: 'Approved' }, user)));
    expect(reviews.map((item) => item.status).sort()).toEqual([200, 409]);
    const approved = (await snapshot(umpire)).play.submissions.find((item) => item.id === mine.id)!;
    expect(approved.status).toBe('Scheduled');
    expect(approved.revisions).toEqual(mine.revisions);
    const authoritative = (await snapshot(umpire)).scenario;
    const order = authoritative.orders.find((item) => item.id === approved.linked.orderId)!;
    expect(order).toMatchObject({ status: 'Ready', subjectId: 'fern-regiment' });
    expect(authoritative.campaign.schedules.some((item) => item.orderId === order.id && item.status === 'Scheduled')).toBe(true);
    // Withdrawal is no longer possible after scheduling; the player sees the approved plan and notifications.
    expect((await player(kestrelGround, { kind: 'submission.withdraw', id: approved.id, expected: approved.revision })).status).toBe(409);
    const view = await snapshot(kestrelGround);
    expect(view.scenario.orders.map((item) => item.id)).toContain(order.id);
    expect(view.play.notifications.map((item) => item.kind)).toEqual(expect.arrayContaining(['Order submitted', 'Order approved', 'Departure scheduled']));
    // Regional advancement executes the approved order through the existing engine.
    const preview = await call<{ previewId: string }>(umpire, 'POST', base() + '/advance/preview', { regionIds: authoritative.campaign.regions.map((item) => item.id), durationSeconds: 6 * 3600 });
    expect(preview.status).toBe(200);
    const confirmed = await call(umpire, 'POST', base() + '/advance/confirm', { previewId: preview.body.previewId });
    expect(confirmed.status).toBe(200);
    const after = await snapshot(kestrelGround);
    const status = after.play.submissions.find((item) => item.id === mine.id)!.status;
    expect(['Executing', 'Completed']).toContain(status);
    // Advancement notices never mention enemy formations or their movements.
    for (const item of after.play.notifications) for (const text of hiddenFromKestrel) expect(item.text).not.toContain(text);
    expect((await snapshot(umpire)).play.notifications.some((item) => item.kind === 'Campaign advanced')).toBe(true);
    expect(after.play.notifications.some((item) => item.kind === 'Campaign advanced')).toBe(false);
  });

  it('handles revision requests, rejections, withdrawals, administrator modifications and batch review', async () => {
    const save = async (user: Account, payload: OrderPayload) => {
      const result = await player(user, { kind: 'submission.save', payload, submit: true, expected: null });
      expect(result.status, JSON.stringify(result.body)).toBe(200);
      return (await snapshot(umpire)).play.submissions.find((item) => item.id === result.body.submissionId)!;
    };
    const first = await save(kestrelGround, movement('fern-regiment', 'Fern probe', [124.15, 17.32]));
    expect((await admin({ kind: 'submission.review', id: first.id, expected: first.revision, action: 'Revision requested' })).status).toBe(422);
    expect((await admin({ kind: 'submission.review', id: first.id, expected: first.revision, action: 'Revision requested', response: 'Depart later.' })).status).toBe(200);
    let current = (await snapshot(kestrelGround)).play.submissions.find((item) => item.id === first.id)!;
    expect(current).toMatchObject({ status: 'Revision requested', response: 'Depart later.' });
    await player(kestrelGround, { kind: 'submission.save', id: current.id, payload: movement('fern-regiment', 'Fern probe', [124.15, 17.32], '1941-12-08T03:00:00.000Z'),
      submit: true, expected: current.revision });
    current = (await snapshot(umpire)).play.submissions.find((item) => item.id === first.id)!;
    expect(current.revisions).toHaveLength(2);
    // The administrator modifies the destination while approving; the modification is a new revision.
    const modified = movement('fern-regiment', 'Fern probe (modified)', [124.14, 17.31], '1941-12-08T03:00:00.000Z');
    expect((await admin({ kind: 'submission.review', id: current.id, expected: current.revision, action: 'Approved', payload: modified, response: 'Shortened.' })).status).toBe(200);
    current = (await snapshot(umpire)).play.submissions.find((item) => item.id === first.id)!;
    expect(current.revisions.map((item) => item.as)).toEqual(['player', 'player', 'administrator']);
    expect(current.history.map((item) => item.action)).toEqual(expect.arrayContaining(['Submitted', 'Revision requested', 'Revised', 'Modified', 'Approved', 'Scheduled']));
    // Withdrawal and rejection.
    const second = await save(kestrelGround, movement('heron-division', 'Heron feint', [124.1, 16.85]));
    const withdrawn = await player(kestrelGround, { kind: 'submission.withdraw', id: second.id, expected: second.revision, reason: 'No longer needed.' });
    expect(withdrawn.status).toBe(200);
    const third = await save(corvidGround, movement('corvid-1-div', 'Corvid advance', [124.38, 17.0]));
    expect((await admin({ kind: 'submission.review', id: third.id, expected: third.revision, action: 'Rejected', response: 'Bridge out.' })).status).toBe(200);
    // Batch review: preview then confirm against the previewed revision.
    const a = await save(corvidGround, movement('corvid-guard', 'Guard screen', [124.55, 17.14]));
    const b = await save(kestrelAir, { kind: 'air-mission', mission: { name: 'Merlin river reconnaissance', type: 'Reconnaissance',
      allocations: [{ unitId: 'merlin-squadron', templateId: 'demo-patrol-boat', quantity: 2 }], originId: 'kite-field', recoveryId: 'kite-field',
      departureAt: '1941-12-08T09:00:00.000Z', waypoints: [[124.45, 17.1]], timeOnStationMinutes: 30, areaRadiusKm: 20 } });
    const items = [a, b].map((item) => ({ kind: 'submission.review', id: item.id, expected: item.revision, action: 'Approved' }));
    const preview = await call<{ revision: number; results: { ok: boolean; message: string }[] }>(umpire, 'POST', base() + '/review/batch', { items });
    expect(preview.status).toBe(200);
    expect(preview.body.results.map((item) => item.ok), JSON.stringify(preview.body.results)).toEqual([true, true]);
    expect((await call(umpire, 'POST', base() + '/review/batch', { items, confirm: preview.body.revision - 1 })).status).toBe(409);
    const confirmed = await call(umpire, 'POST', base() + '/review/batch', { items, confirm: preview.body.revision });
    expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(200);
    const all = (await snapshot(umpire)).play.submissions;
    const statuses = Object.fromEntries(all.map((item) => [item.revisions.at(-1)!.payload.kind === 'air-mission' ? 'air' : (item.revisions.at(-1)!.payload as { movement: { name: string } }).movement.name, item.status]));
    expect(statuses).toMatchObject({ 'Heron feint': 'Cancelled', 'Corvid advance': 'Rejected', 'Guard screen': 'Scheduled', air: 'Scheduled' });
    // Each player sees only their own submissions.
    expect((await snapshot(corvidGround)).play.submissions.map((item: Submission) => item.playerId)).toEqual([corvidGround.id, corvidGround.id]);
  });

  it('marks an approved order Reversed when its approval is reversed, and lets an administrator resolve it', async () => {
    const saved = await player(kestrelGround, { kind: 'submission.save', payload: movement('fern-regiment', 'Fern advance', [124.17, 17.33]), submit: true, expected: null });
    let mine = (await snapshot(umpire)).play.submissions.find((item) => item.id === saved.body.submissionId)!;
    const approval = await admin({ kind: 'submission.review', id: mine.id, expected: mine.revision, action: 'Approved' });
    expect(approval.status, JSON.stringify(approval.body)).toBe(200);
    mine = (await snapshot(umpire)).play.submissions.find((item) => item.id === mine.id)!;
    expect(mine.status).toBe('Scheduled');
    const history = mine.history.length;
    const reverted = await call(umpire, 'POST', base() + '/revert', { revision: approval.body.revision, reason: 'Approved by mistake' });
    expect(reverted.status, JSON.stringify(reverted.body)).toBe(200);
    const s = await snapshot(umpire);
    expect(s.scenario.orders.some((item) => item.id === mine.linked.orderId)).toBe(false);
    const reversed = s.play.submissions.find((item) => item.id === mine.id)!;
    // The submission no longer claims an approved operation; earlier history and revisions are unchanged.
    expect(reversed.status).toBe('Reversed');
    expect(reversed.history.slice(0, history)).toEqual(mine.history);
    expect(reversed.revisions).toEqual(mine.revisions);
    const notice = (await snapshot(kestrelGround)).play.notifications.at(-1)!;
    expect(notice).toMatchObject({ kind: 'Operational interruption' });
    expect(notice.text).toMatch(/reversed/);
    // The player cannot withdraw an order that still claims an operation; the administrator approves it again.
    const again = await admin({ kind: 'submission.review', id: reversed.id, expected: reversed.revision, action: 'Approved', response: 'Approved again.' });
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    const final = (await snapshot(umpire)).play.submissions.find((item) => item.id === mine.id)!;
    expect(final.status).toBe('Scheduled');
    expect(final.linked.orderId).not.toBe(mine.linked.orderId);
    expect((await player(kestrelGround, { kind: 'submission.withdraw', id: final.id, expected: final.revision })).status).toBe(409);
  });

  it('marks an applied replenishment Reversed when its approval is reversed', async () => {
    const saved = await player(kestrelGround, { kind: 'submission.save', submit: true, expected: null, payload: { kind: 'replenishment',
      replenishment: { entityId: 'fern-regiment', resourceId: 'general-supplies', quantity: 5, reason: 'Resupply' } } });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const mine = (await snapshot(umpire)).play.submissions.find((item) => item.id === saved.body.submissionId)!;
    const approval = await admin({ kind: 'submission.review', id: mine.id, expected: mine.revision, action: 'Approved' });
    expect(approval.status, JSON.stringify(approval.body)).toBe(200);
    expect((await snapshot(umpire)).play.submissions.find((item) => item.id === mine.id)!.status).toBe('Completed');
    expect((await call(umpire, 'POST', base() + '/revert', { revision: approval.body.revision, reason: 'Supplies were never sent' })).status).toBe(200);
    const after = await snapshot(umpire);
    const fern = after.scenario.military.records.find((item) => item.id === 'fern-regiment') as { inventories: { quantity?: number }[] };
    expect(fern.inventories[0].quantity).toBe(30);
    const reversed = after.play.submissions.find((item) => item.id === mine.id)!;
    expect(reversed).toMatchObject({ status: 'Reversed' });
    expect(reversed.history.at(-1)!.note).toMatch(/Supplies were never sent/);
    expect((await admin({ kind: 'submission.review', id: reversed.id, expected: reversed.revision, action: 'Rejected', response: 'Not available.' })).status).toBe(200);
  });

  it('explains to administrators that a submitting player lost authority before approval', async () => {
    const saved = await player(kestrelGround, { kind: 'submission.save', payload: movement('fern-regiment', 'Fern advance', [124.17, 17.33]), submit: true, expected: null });
    const grant = (await snapshot(umpire)).play.grants.find((item) => item.userId === kestrelGround.id)!;
    expect((await admin({ kind: 'grant.remove', id: grant.id })).status).toBe(200);
    const mine = (await snapshot(umpire)).play.submissions.find((item) => item.id === saved.body.submissionId)!;
    const refused = await admin({ kind: 'submission.review', id: mine.id, expected: mine.revision, action: 'Approved' });
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('player_lacks_authority');
    expect((await admin({ kind: 'submission.review', id: mine.id, expected: mine.revision, action: 'Rejected', response: 'Command reassigned.' })).status).toBe(200);
    // The player can no longer act on the formation either, through any endpoint.
    expect((await player(kestrelGround, { kind: 'submission.save', payload: movement('fern-regiment', 'Again', [124.17, 17.33]), submit: true, expected: null })).status).toBe(403);
    expect((await call(kestrelGround, 'POST', base() + '/player/assess', { payload: movement('fern-regiment', 'Again', [124.17, 17.33]) })).status).toBe(403);
  });

  it('answers probes of hidden records exactly as probes of records that do not exist', async () => {
    const corvidSubmission = await player(corvidGround, { kind: 'submission.save', payload: movement('corvid-1-div', 'Corvid advance', [124.38, 17.0]), submit: false, expected: null });
    const strip = (response: { status: number; body: unknown }) => ({ status: response.status, body: response.body });
    const at = '1941-12-08T04:00:00.000Z';
    const probes: [string, (target: string) => Promise<{ status: number; body: unknown }>][] = [
      ['movement subject', (target) => player(kestrelGround, { kind: 'submission.save', payload: movement('fern-regiment', 'Probe', [124.17, 17.33]).kind === 'ground-movement'
        ? { kind: 'ground-movement', movement: { subjectId: target, name: 'Probe', waypoints: [[124.2, 17.0], [124.3, 17.1]], modes: ['off-road'], departureAt: at } } : undefined,
      submit: true, expected: null })],
      ['air origin', (target) => player(kestrelAir, { kind: 'submission.save', submit: true, expected: null, payload: { kind: 'air-mission', mission: { name: 'Probe',
        type: 'Reconnaissance', allocations: [{ unitId: 'merlin-squadron', templateId: 'demo-patrol-boat', quantity: 1 }], originId: target, recoveryId: 'kite-field',
        departureAt: at, waypoints: [[124.4, 17.0]] } } })],
      ['air recovery', (target) => player(kestrelAir, { kind: 'submission.save', submit: true, expected: null, payload: { kind: 'air-mission', mission: { name: 'Probe',
        type: 'Reconnaissance', allocations: [{ unitId: 'merlin-squadron', templateId: 'demo-patrol-boat', quantity: 1 }], originId: 'kite-field', recoveryId: target,
        departureAt: at, waypoints: [[124.4, 17.0]] } } })],
      ['air unit', (target) => player(kestrelAir, { kind: 'submission.save', submit: true, expected: null, payload: { kind: 'air-mission', mission: { name: 'Probe',
        type: 'Reconnaissance', allocations: [{ unitId: target, templateId: 'demo-scout', quantity: 1 }], originId: 'kite-field', recoveryId: 'kite-field',
        departureAt: at, waypoints: [[124.4, 17.0]] } } })],
      ['organization parent', (target) => player(kestrelGround, { kind: 'submission.save', submit: true, expected: null, payload: { kind: 'organization',
        organization: { recordId: 'fern-regiment', parentId: target, reason: 'Probe' } } })],
      ['replenishment', (target) => player(kestrelGround, { kind: 'submission.save', submit: true, expected: null, payload: { kind: 'replenishment',
        replenishment: { entityId: target, resourceId: 'general-supplies', quantity: 1, reason: 'Probe' } } })],
      ['record edit', (target) => player(kestrelGround, { kind: 'record.edit', recordId: target, expected: 'x', patch: { shortName: 'Probe' } })],
      ['feasibility', (target) => call(kestrelGround, 'POST', base() + '/player/assess', { payload: { kind: 'ground-movement',
        movement: { subjectId: target, name: 'Probe', waypoints: [[124.2, 17.0], [124.3, 17.1]], modes: ['off-road'], departureAt: at } } })],
      ['air check', (target) => call(kestrelAir, 'POST', base() + '/player/air-check', { payload: { kind: 'air-mission', mission: { name: 'Probe',
        type: 'Reconnaissance', allocations: [{ unitId: 'merlin-squadron', templateId: 'demo-patrol-boat', quantity: 1 }], originId: target, recoveryId: 'kite-field',
        departureAt: at, waypoints: [[124.4, 17.0]] } } })],
    ];
    const hidden: Record<string, string> = { 'movement subject': 'corvid-1-div', 'air origin': 'rook-field', 'air recovery': 'rook-field', 'air unit': 'corvid-strike',
      'organization parent': 'corvid-command', replenishment: 'corvid-guard', 'record edit': 'lark-company', feasibility: 'corvid-flotilla', 'air check': 'rook-field' };
    for (const [name, probe] of probes) {
      const existing = strip(await probe(hidden[name]));
      const missing = strip(await probe('zz-no-such-record'));
      expect(existing, name).toEqual(missing);
      expect(existing.status, name).toBe(404);
    }
    // Another player's submission is indistinguishable from a missing one.
    const cancel = (targetId: string) => player(kestrelGround, { kind: 'submission.save', submit: true, expected: null, payload: { kind: 'cancellation',
      cancellation: { target: 'submission', targetId, reason: 'Probe' } } });
    expect(strip(await cancel(corvidSubmission.body.submissionId!))).toEqual(strip(await cancel('zz-no-such-submission')));
    const withdraw = (id: string) => player(kestrelGround, { kind: 'submission.withdraw', id, expected: 'x' });
    expect(strip(await withdraw(corvidSubmission.body.submissionId!))).toEqual(strip(await withdraw('zz-no-such-submission')));
  });

  it('records manual adjudication with authoritative results and different disclosures per faction', async () => {
    const admins = await snapshot(umpire);
    const revisionOf = (id: string) => admins.scenario.military.records.find((item) => item.id === id)!.revision;
    const result = await admin({ kind: 'adjudication.record', adjudication: {
      kind: 'Ground engagement', title: 'Engagement at the Kestrel River crossing', outcome: 'Corvid lost 900 personnel; Heron lost 400 and is disordered.',
      recordIds: ['heron-division', 'corvid-1-div'],
      effects: [
        { type: 'record', recordId: 'corvid-1-div', expected: revisionOf('corvid-1-div'), patch: { personnelPresent: 9500, readiness: 60 } },
        { type: 'record', recordId: 'heron-division', expected: revisionOf('heron-division'), patch: { casualties: 400, readiness: 50, status: 'Limited' } },
      ],
      disclosures: [
        { audience: [{ type: 'faction', id: 'kestrel' }], title: 'Heron Division engaged at the river', description: 'Heavy fighting; enemy losses unknown.', recordIds: ['heron-division', 'corvid-1-div'] },
        { audience: [{ type: 'faction', id: 'corvid' }], title: 'Corvid 1st Division repelled an attack', description: 'The enemy withdrew after losses.', recordIds: ['corvid-1-div'] },
      ] } });
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    const truth = await snapshot(umpire);
    expect(truth.play.adjudications[0].outcome).toContain('900 personnel');
    expect((truth.scenario.military.records.find((item) => item.id === 'corvid-1-div') as { strength: { present: number } }).strength.present).toBe(9500);
    expect(truth.scenario.journal.some((event) => event.summary.includes('Adjudication · Engagement at the Kestrel River crossing'))).toBe(true);
    const kestrel = await call<SharedSnapshot>(kestrelGround, 'GET', base());
    expect(kestrel.body.play.reports).toEqual([expect.objectContaining({ title: 'Heron Division engaged at the river', recordIds: ['heron-division'] })]);
    expect(kestrel.raw).not.toContain('900 personnel');
    expect(kestrel.raw).not.toContain('corvid-1-div');
    const corvid = await snapshot(corvidGround);
    expect(corvid.play.reports.map((item) => item.title)).toEqual(['Corvid 1st Division repelled an attack']);
    expect(corvid.play.notifications.some((item) => item.kind === 'Adjudication')).toBe(true);
    // A stale effect is rejected without partial changes.
    const stale = await admin({ kind: 'adjudication.record', adjudication: { kind: 'Resource loss', title: 'Stale', outcome: 'Stale outcome.',
      effects: [{ type: 'inventory', entityId: 'heron-division', resourceId: 'general-supplies', quantity: 1, expected: revisionOf('heron-division') }] } });
    expect(stale.status).toBe(409);
  });

  it('manages intelligence that does not track true positions and can be corrected or withdrawn', async () => {
    const admins = await snapshot(umpire);
    const contact = admins.play.intelligence.find((item) => item.linkedRecordId === 'corvid-1-div')!;
    const enemy = admins.scenario.military.records.find((item) => item.id === 'corvid-1-div')!;
    await admin({ kind: 'military.save', record: { ...enemy, position: { mode: 'independent', coordinates: [124.6, 17.2] } }, expected: enemy.revision });
    const view = await snapshot(kestrelGround);
    expect(view.play.intelligence.find((item) => item.id === contact.id)!.reportedPosition).toEqual([124.4, 17.0]);
    const { history, createdAt, updatedAt, revision, status, ...input } = contact;
    void history; void createdAt; void updatedAt; void status;
    expect((await admin({ kind: 'intel.save', action: 'Corrected', expected: revision, contact: { ...input, reportedPosition: [124.58, 17.18], confidence: 'Confirmed' } })).status).toBe(200);
    const corrected = (await snapshot(kestrelGround)).play.intelligence.find((item) => item.id === contact.id)!;
    expect(corrected).toMatchObject({ reportedPosition: [124.58, 17.18], confidence: 'Confirmed' });
    expect(corrected.history.map((item) => item.action)).toEqual(['Reported', 'Corrected']);
    const latest = (await snapshot(umpire)).play.intelligence.find((item) => item.id === contact.id)!;
    expect((await admin({ kind: 'intel.withdraw', id: contact.id, expected: latest.revision, note: 'Superseded.' })).status).toBe(200);
    expect((await snapshot(kestrelGround)).play.intelligence.some((item) => item.id === contact.id)).toBe(false);
    // The administrator previews a player's perspective through the same restricted read model.
    const preview = await call<SharedSnapshot>(umpire, 'GET', base() + '/view?as=' + kestrelGround.id);
    expect(preview.status).toBe(200);
    expect(preview.body.restricted).toBe(true);
    expect(preview.body.scenario).toEqual((await snapshot(kestrelGround)).scenario);
    expect((await call(umpire, 'GET', base() + '/view?as=' + assistant.id)).status).toBe(404);
  });

  it('keeps owner and administrator authority separate from player assignments', async () => {
    expect((await admin({ kind: 'member.save', member: { id: kestrelGround.id, role: 'admin', factionIds: [] } }, assistant)).status).toBe(403);
    expect((await admin({ kind: 'member.remove', userId: umpire.id }, assistant)).status).toBe(409);
    expect((await admin({ kind: 'grant.save', expected: null, grant: { userId: liaison.id, targetId: 'heron-division', scope: 'record', hierarchies: ['administrative'],
      effect: 'allow', rights: { view: true, edit: false, order: true } } })).status).toBe(422);
    expect((await admin({ kind: 'member.save', member: { id: outsider.id, role: 'player', factionIds: ['kestrel'] } })).status).toBe(200);
    const journal = (await snapshot(umpire)).scenario.journal.filter((event) => event.summary.startsWith('Campaign membership') || event.summary.startsWith('Command assignment'));
    expect(journal.length).toBeGreaterThan(8);
    const administration = await call<{ play: { members: unknown[] } }>(umpire, 'GET', base() + '/export/administration');
    expect(administration.status).toBe(200);
    expect(administration.raw).not.toMatch(/pa_session|digest|secret/i);
    // The portable export is unchanged by participation data.
    const portable = await call(umpire, 'GET', base() + '/export');
    expect(portable.raw).not.toContain('play.');
    expect(portable.raw).not.toContain('linkedRecordId');
    // A change applies identically on administrator clients through the unrestricted history.
    const before = await snapshot(umpire);
    const change = await admin({ kind: 'settings.save', settings: { ...before.play.settings[0], editableAttributes: ['shortName'] } });
    expect(applyPlayChange(before.play, change.body).settings[0].editableAttributes).toEqual(['shortName']);
  });
});
