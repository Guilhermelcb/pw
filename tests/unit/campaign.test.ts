import 'fake-indexeddb/auto';
import { beforeAll, expect, test } from 'vitest';
import { fixtureProvider } from '../../packages/terrain-data/fixture.js';
import { terrainSandbox } from '../../packages/domain/movement/terrain-sandbox.js';
import { campaignSandbox, withSandboxRegions } from '../../packages/domain/campaign/sandbox.js';
import { commitCampaignAdvance, commitTransferOverride, holdTransfer, previewCampaignAdvance, previewTransferOverride,
  type AdvanceRequest } from '../../packages/domain/campaign/advance.js';
import { modifyDeparture, scheduleDeparture } from '../../packages/domain/campaign/admin.js';
import { clockFor, governingRegion, subjectTime, syncSubjectClocks } from '../../packages/domain/campaign/clocks.js';
import { startExecution, previewAdvance, commitAdvance } from '../../packages/domain/movement/execution.js';
import { assessRoute } from '../../packages/domain/terrain/analysis.js';
import { metresBetween, pointAt, routeMetrics } from '../../packages/domain/movement/geometry.js';
import { resolvePoses } from '../../packages/domain/military/positions.js';
import { parseScenario, type Scenario } from '../../packages/domain/model.js';
import { branchScenario } from '../../packages/domain/movement/history.js';
import { LocalRepository } from '../../packages/persistence/repository.js';

const provider = fixtureProvider();
const env = { sources: [provider] };
beforeAll(async () => { await provider.ensure(provider.manifest.bounds); });
const start = Date.parse('1941-12-08T00:00:00.000Z');
const at = (hours: number) => new Date(start + hours * 3_600_000).toISOString();
const orderOf = (s: Scenario, name: string) => s.orders.find((order) => order.name.startsWith(name))!;
const region = (s: Scenario, prefix: string) => s.campaign.regions.find((item) => item.name.includes(prefix))!;
const pose = (s: Scenario, id: string) => resolvePoses(s.military.records).get(id)!;
const execOf = (s: Scenario, orderName: string) => s.executions.find((item) => item.orderId === orderOf(s, orderName).id);
const condition = (featureId: string, condition: 'Destroyed' | 'Operational', effectiveFrom: string) => ({
  id: featureId + ':' + condition + effectiveFrom, featureId, condition, effectiveFrom, enabled: true, priority: 0, revision: condition,
  reason: 'Fictional example', actor: 'Local administrator', createdAt: at(0), updatedAt: at(0),
});

/** The regional sandbox without its seeded schedules, so each test controls its own departures. */
function regional(keys: ('west' | 'river' | 'sea')[] = ['west', 'river', 'sea']) {
  return withSandboxRegions(terrainSandbox(), keys);
}
async function advance(s: Scenario, request: AdvanceRequest) {
  const preview = await previewCampaignAdvance(s, request, env);
  return { preview, s: (await commitCampaignAdvance(s, preview, env)).scenario };
}
function started(s: Scenario, name: string) {
  const order = orderOf(s, name);
  const assessed = { ...s, assessments: [...s.assessments, assessRoute(s, order, env)] };
  const { execution } = startExecution(assessed, order.id, { ...env, at: subjectTime(assessed, order.subjectId) });
  return { ...assessed, executions: [...assessed.executions, execution] };
}
const ids = (s: Scenario, ...names: string[]) => names.map((name) => region(s, name).id);

test('Regional clocks are independent and only selected regions advance', async () => {
  let s = regional();
  expect(s.campaign.regions.map((item) => item.at)).toEqual([at(0), at(0), at(0), at(0)]);
  s = (await advance(s, { regionIds: ids(s, 'West'), durationSeconds: 2 * 3600 })).s;
  expect(region(s, 'West').at).toBe(at(2));
  expect(region(s, 'River').at).toBe(at(0));
  expect(s.campaignDate).toBe(at(0));
  const all = await advance(s, { regionIds: s.campaign.regions.map((item) => item.id), targetAt: at(3) });
  expect(all.s.campaign.regions.map((item) => item.at)).toEqual([at(3), at(3), at(3), at(3)]);
  expect(all.s.campaignDate).toBe(at(3));
  expect(all.s.journal.at(-1)).toMatchObject({ type: 'Campaign advanced' });
  await expect(previewCampaignAdvance(all.s, { regionIds: ids(all.s, 'West'), targetAt: at(1) }, env)).rejects.toThrow(/already/);
});

test('A moving formation receives the advanced time, stops on arrival and units without orders stay put', async () => {
  let s = started(regional([]), 'Kestrel road');
  const heron = pose(s, 'heron-division');
  const first = await advance(s, { regionIds: [s.campaign.regions[0].id], durationSeconds: 6 * 3600 });
  const kestrel = first.preview.subjects.find((item) => item.subjectId === 'kestrel-division')!;
  expect(kestrel.travelledMeters).toBeCloseTo(6 * 4500, 2);
  expect(kestrel.campaignSeconds).toBe(6 * 3600);
  expect(first.preview.subjects.some((item) => item.subjectId === 'heron-division')).toBe(false);
  s = first.s;
  expect(pose(s, 'heron-division')).toEqual(heron);
  expect(clockFor(s.campaign, 'kestrel-division')!.lastSimulatedAt).toBe(at(6));
  const rest = await advance(s, { regionIds: [s.campaign.regions[0].id], durationSeconds: 100 * 3600 });
  const done = rest.preview.subjects[0];
  expect(done.arrivals).toHaveLength(1);
  expect(Date.parse(done.arrivals[0].at)).toBeLessThan(start + 106 * 3_600_000);
  expect(done.campaignSeconds - done.movingSeconds - done.waitingSeconds).toBeGreaterThan(3600);
  expect(execOf(rest.s, 'Kestrel road')!.status).toBe('Completed');
});

test('A scheduled departure receives no movement before its departure time', async () => {
  let s = regional([]);
  s = scheduleDeparture(s, orderOf(s, 'Kestrel road').id, at(2));
  const result = await advance(s, { regionIds: [s.campaign.regions[0].id], durationSeconds: 6 * 3600 });
  const kestrel = result.preview.subjects.find((item) => item.subjectId === 'kestrel-division')!;
  expect(kestrel.departures).toEqual([expect.objectContaining({ at: at(2) })]);
  expect(kestrel.travelledMeters).toBeCloseTo(4 * 4500, 3);
  expect(result.s.campaign.schedules[0]).toMatchObject({ status: 'Started', executionId: execOf(result.s, 'Kestrel road')!.id });
  const fresh = regional([]);
  const paused = scheduleDeparture(fresh, orderOf(fresh, 'Kestrel road').id, at(2));
  const held = modifyDeparture(paused, paused.campaign.schedules[0].id, { status: 'Paused' });
  const none = await advance(held, { regionIds: [held.campaign.regions[0].id], durationSeconds: 6 * 3600 });
  expect(none.s.executions).toHaveLength(0);
  expect(() => scheduleDeparture(result.s, orderOf(result.s, 'Heron').id, at(1))).toThrow(/precedes/);
});

test('Invalid scheduled orders stay pending with a diagnostic while the clock advances', async () => {
  let s = regional([]);
  s = scheduleDeparture(s, orderOf(s, 'Kestrel road').id, at(1));
  s = { ...s, orders: s.orders.map((item) => item.name.startsWith('Kestrel road') ? { ...item, status: 'Draft' as const } : item) };
  const result = await advance(s, { regionIds: [s.campaign.regions[0].id], durationSeconds: 3 * 3600 });
  expect(result.s.campaign.regions[0].at).toBe(at(3));
  expect(result.s.campaign.schedules[0]).toMatchObject({ status: 'Scheduled', diagnostic: expect.stringMatching(/pending/i) });
  expect(result.preview.schedules).toHaveLength(1);
});

test('Cross-region movement waits for a region that is behind and completes without duplicate time', async () => {
  let s = started(regional(['west', 'river']), 'Kestrel road');
  const [west, river] = ids(s, 'West', 'River');
  const first = await advance(s, { regionIds: [west], durationSeconds: 6 * 3600 });
  const kestrel = first.preview.subjects[0];
  expect(kestrel.transfers).toEqual([expect.objectContaining({ toRegionId: river, status: 'Pending' })]);
  s = first.s;
  const transfer = s.campaign.transfers[0];
  const arrival = (Date.parse(transfer.arrivalAt) - start) / 1000;
  expect(transfer.distanceMeters).toBeCloseTo(arrival * 4500 / 3600, 2);
  expect(pose(s, 'kestrel-division').coordinates[0]).toBeCloseTo(124.2, 6);
  expect(governingRegion(s, 'kestrel-division').id).toBe(west);
  expect(clockFor(s.campaign, 'kestrel-division')!.lastSimulatedAt).toBe(transfer.arrivalAt);
  // Advancing the origin again does not move the held formation.
  s = (await advance(s, { regionIds: [west], durationSeconds: 3600 })).s;
  expect(s.campaign.transfers).toHaveLength(1);
  // The destination catches up past the arrival: the transfer completes and movement continues from the arrival time.
  const caught = await advance(s, { regionIds: [river], targetAt: at(6) });
  expect(caught.preview.subjects[0].transfers[0]).toMatchObject({ status: 'Completed', toRegionId: river });
  s = caught.s;
  expect(s.campaign.transfers).toHaveLength(0);
  expect(governingRegion(s, 'kestrel-division').id).toBe(river);
  expect(execOf(s, 'Kestrel road')!.distanceMeters).toBeCloseTo(6 * 4500, 2);
  expect(execOf(s, 'Kestrel road')!.movingSeconds).toBeCloseTo(6 * 3600, 2);
  // Region B advancing again within the same hours gives nothing twice.
  const again = await advance(s, { regionIds: [west], targetAt: at(8) });
  expect(execOf(again.s, 'Kestrel road')!.distanceMeters).toBeCloseTo(6 * 4500, 2);
});

test('Regions advancing together transfer within the shared operation across several boundaries', async () => {
  const s = started(regional(['west', 'river']), 'Kestrel road');
  const result = await advance(s, { regionIds: s.campaign.regions.map((item) => item.id), durationSeconds: 12 * 3600 });
  const kestrel = result.preview.subjects[0];
  expect(kestrel.transfers.map((item) => item.status)).toEqual(['Completed', 'Completed']);
  expect(kestrel.regionId).toBe(result.s.campaign.regions.find((item) => item.isDefault)!.id);
  expect(kestrel.travelledMeters).toBeCloseTo(12 * 4500, 2);
  expect(result.s.campaign.transfers).toHaveLength(0);
});

test('A synchronization override records its reason and keeps the formation clock consistent', async () => {
  let s = started(regional(['west', 'river']), 'Kestrel road');
  const [west, river] = ids(s, 'West', 'River');
  s = (await advance(s, { regionIds: [west], durationSeconds: 6 * 3600 })).s;
  const transfer = s.campaign.transfers[0];
  expect(() => holdTransfer(s, transfer.id, '')).toThrow(/reason/);
  const held = holdTransfer(s, transfer.id, 'Hold at the river for orders');
  expect(held.campaign.transfers).toHaveLength(0);
  expect(execOf(held, 'Kestrel road')!.status).toBe('Paused');
  const preview = await previewTransferOverride(s, transfer.id, 'Exceptional: river sector clock paused for review', env);
  const result = await commitTransferOverride(s, preview, env);
  const clock = clockFor(result.scenario.campaign, 'kestrel-division')!;
  expect(clock).toMatchObject({ regionId: river, lastSimulatedAt: at(6), override: { fromRegionId: west } });
  expect(execOf(result.scenario, 'Kestrel road')!.distanceMeters).toBeCloseTo(6 * 4500, 2);
  expect(result.scenario.journal.at(-1)).toMatchObject({ type: 'Synchronization override', reason: expect.stringContaining('Exceptional') });
  // The river region reaching 06:00 does not move the formation again.
  const caught = await advance(result.scenario, { regionIds: [river], targetAt: at(6) });
  expect(execOf(caught.s, 'Kestrel road')!.distanceMeters).toBeCloseTo(6 * 4500, 2);
});

test('Manual advances, resumes and membership changes never repeat simulated time', async () => {
  let s = started(regional([]), 'Kestrel road');
  const execution = s.executions[0];
  const manual = previewAdvance(s, execution.id, 2 * 3600, { ...env, at: at(0) });
  const committed = commitAdvance(s, manual, env);
  s = { ...s, executions: committed.executions, military: { ...s.military, records: committed.records } };
  // Migration and manual-advance reconciliation: the clock of the manual progress is kept.
  const legacy = JSON.parse(JSON.stringify({ ...s, schemaVersion: 5, campaign: undefined }));
  s = parseScenario(legacy);
  expect(clockFor(s.campaign, 'kestrel-division')!.lastSimulatedAt).toBe(at(2));
  const result = await advance(s, { regionIds: [s.campaign.regions[0].id], durationSeconds: 3 * 3600 });
  expect(execOf(result.s, 'Kestrel road')!.distanceMeters).toBeCloseTo(3 * 4500, 3);
  // A paused execution receives no movement time and does not catch up after resuming.
  const paused = { ...result.s, executions: result.s.executions.map((item) => ({ ...item, status: 'Paused' as const })) };
  const idle = await advance(paused, { regionIds: [paused.campaign.regions[0].id], durationSeconds: 2 * 3600 });
  expect(idle.preview.subjects[0].travelledMeters).toBe(0);
  const resumed = { ...idle.s, executions: idle.s.executions.map((item) => ({ ...item, status: 'Active' as const })) };
  const after = await advance(resumed, { regionIds: [resumed.campaign.regions[0].id], durationSeconds: 3600 });
  expect(execOf(after.s, 'Kestrel road')!.distanceMeters).toBeCloseTo(4 * 4500, 3);
  // Physically attached regiments have no clock of their own; a detached regiment inherits its root's clock.
  expect(clockFor(after.s.campaign, 'ash-regiment')).toBeUndefined();
  const completed = { ...after.s, executions: after.s.executions.map((item) => ({ ...item, status: 'Cancelled' as const })) };
  const detached = { ...completed, military: { ...completed.military, records: completed.military.records.map((item) => item.id === 'ash-regiment' && item.kind === 'ground'
    ? { ...item, position: { mode: 'independent' as const, coordinates: pose(completed, 'ash-regiment').coordinates } } : item) } };
  const campaign = syncSubjectClocks(completed, detached);
  expect(clockFor(campaign, 'ash-regiment')!.lastSimulatedAt).toBe(at(6));
});

test('Naval formations carry attached ships and hosted aircraft without clocks of their own', async () => {
  const s = started(regional([]), 'Tern Task Force');
  const albatross = pose(s, 'albatross'), puffin = pose(s, 'puffin-flight');
  const result = await advance(s, { regionIds: [s.campaign.regions[0].id], durationSeconds: 2 * 3600 });
  const tern = result.preview.subjects.find((item) => item.subjectId === 'tern-force')!;
  expect(tern.travelledMeters).toBeGreaterThan(1000);
  expect(metresBetween(pose(result.s, 'albatross').coordinates, albatross.coordinates)).toBeGreaterThan(1000);
  expect(metresBetween(pose(result.s, 'albatross').coordinates, pose(result.s, 'tern-force').coordinates)).toBeLessThan(1);
  expect(pose(result.s, 'puffin-flight').coordinates).toEqual(pose(result.s, 'albatross').coordinates);
  expect(puffin.coordinates).toEqual(albatross.coordinates);
  expect(result.s.campaign.subjects.map((item) => item.subjectId)).toEqual(['tern-force']);
});

test('A dated bridge destruction during the advancement stops the formation at the bridge while the clock advances', async () => {
  const base = regional([]);
  const order = orderOf(base, 'Kestrel road');
  const bridge = assessRoute(base, order, env).summary.crossings[0];
  let s = started({ ...base, infrastructureConditions: [...base.infrastructureConditions, condition(bridge.structureId!, 'Destroyed', at(3))] }, 'Kestrel road');
  const result = await advance(s, { regionIds: [s.campaign.regions[0].id], durationSeconds: 20 * 3600 });
  const kestrel = result.preview.subjects[0];
  expect(kestrel.blocked).toMatch(/destroyed/i);
  expect(execOf(result.s, 'Kestrel road')!.distanceMeters).toBeCloseTo(bridge.at, 3);
  expect(kestrel.conditions.length).toBeGreaterThan(0);
  expect(result.s.campaign.regions[0].at).toBe(at(20));
  expect(result.preview.conditionChanges).toContainEqual(expect.objectContaining({ at: at(3) }));
  s = result.s;
  expect(clockFor(s.campaign, 'kestrel-division')!.lastSimulatedAt).toBe(at(20));
});

test('Railway loading and unloading count as waiting time during an advancement', async () => {
  const s = started(regional([]), 'Copper road and rail');
  const result = await advance(s, { regionIds: [s.campaign.regions[0].id], durationSeconds: 24 * 3600 });
  const copper = result.preview.subjects.find((item) => item.subjectId === 'copper-brigade')!;
  expect(copper.waitingSeconds).toBeGreaterThanOrEqual(14400 + 7200 - 1);
  expect(copper.arrivals).toHaveLength(1);
  expect(execOf(result.s, 'Copper road and rail')!.distanceMeters).toBeCloseTo(routeMetrics(orderOf(s, 'Copper road and rail')).metres, 3);
});

test('Stale previews are rejected and a discarded preview changes nothing', async () => {
  const s = started(regional([]), 'Kestrel road');
  const snapshot = JSON.stringify(s);
  const preview = await previewCampaignAdvance(s, { regionIds: [s.campaign.regions[0].id], durationSeconds: 3600 }, env);
  expect(JSON.stringify(s)).toBe(snapshot);
  const changed = scheduleDeparture(s, orderOf(s, 'Heron').id, at(1));
  await expect(commitCampaignAdvance(changed, preview, env)).rejects.toThrow(/changed/);
  const moved = { ...s, infrastructureConditions: [...s.infrastructureConditions, condition('x', 'Destroyed', at(1))] };
  await expect(commitCampaignAdvance(moved, preview, env)).rejects.toThrow(/changed/);
});

test('A committed advancement persists atomically and survives reload, export, import and branching', async () => {
  const repo = new LocalRepository(crypto.randomUUID());
  try {
    const s = campaignSandbox();
    await repo.save(s, null);
    const { scenario } = await commitCampaignAdvance(s, await previewCampaignAdvance(s, { regionIds: s.campaign.regions.map((item) => item.id), durationSeconds: 4 * 3600 }, env), env);
    const next = { ...scenario, updatedAt: new Date(Date.parse(s.updatedAt) + 1000).toISOString() };
    repo.failNextWrite = true;
    await expect(repo.save(next, s.updatedAt, s)).rejects.toThrow(/Simulated/);
    const unchanged = (await repo.get(s.id))!;
    expect(unchanged.campaign).toEqual(s.campaign);
    expect(unchanged.executions).toHaveLength(0);
    await repo.save(next, s.updatedAt, s);
    const reloaded = (await repo.get(s.id))!;
    expect(reloaded.campaign).toEqual(next.campaign);
    expect(reloaded.executions.map((item) => item.distanceMeters)).toEqual(next.executions.map((item) => item.distanceMeters));
    expect(reloaded.campaign.schedules.filter((item) => item.status === 'Started')).toHaveLength(4);
    const imported = parseScenario(JSON.parse(JSON.stringify(reloaded)));
    expect(imported.campaign).toEqual(reloaded.campaign);
    const branch = branchScenario(reloaded, 'Branch', 'Duplicated');
    expect(branch.campaign).toEqual(reloaded.campaign);
    expect(pointAt(orderOf(branch, 'Kestrel road'), branch.executions.find((item) => item.subjectId === 'kestrel-division')!.distanceMeters)).toBeDefined();
  } finally { await repo.delete(); }
});
