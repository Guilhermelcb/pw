import 'fake-indexeddb/auto';
import { beforeAll, expect, test } from 'vitest';
import { fixtureProvider } from '../../packages/terrain-data/fixture.js';
import { terrainSandbox } from '../../packages/domain/movement/terrain-sandbox.js';
import { campaignSandbox, sandboxRegions, withSandboxRegions } from '../../packages/domain/campaign/sandbox.js';
import { commitCampaignAdvance, holdTransfer, previewCampaignAdvance, type AdvanceRequest } from '../../packages/domain/campaign/advance.js';
import { reassignRegions, scheduleDeparture } from '../../packages/domain/campaign/admin.js';
import { refreshOrder } from '../../packages/domain/movement/orders.js';
import { clockFor, governingRegion, subjectTime, syncSubjectClocks } from '../../packages/domain/campaign/clocks.js';
import { commitAdvance, previewAdvance, startExecution } from '../../packages/domain/movement/execution.js';
import { assessRoute } from '../../packages/domain/terrain/analysis.js';
import { resolvePoses } from '../../packages/domain/military/positions.js';
import { isEntity, militaryRecordSchema } from '../../packages/domain/military/schema.js';
import { parseScenario, type Scenario } from '../../packages/domain/model.js';
import { LocalRepository } from '../../packages/persistence/repository.js';
import { entityIndex, resourceState } from '../../packages/domain/resources/catalog.js';
import { interpolateFuel } from '../../packages/domain/resources/consumption.js';
import { adjustInventory, knots, resourceOutlook } from '../../packages/domain/resources/admin.js';
import { validateMilitary } from '../../packages/domain/military/operations.js';

const provider = fixtureProvider();
const env = { sources: [provider] };
beforeAll(async () => { await provider.ensure(provider.manifest.bounds); });
const start = Date.parse('1941-12-08T00:00:00.000Z');
const at = (hours: number) => new Date(start + hours * 3_600_000).toISOString();
const orderOf = (s: Scenario, name: string) => s.orders.find((order) => order.name.startsWith(name))!;
const execOf = (s: Scenario, name: string) => s.executions.find((item) => item.orderId === orderOf(s, name).id)!;
const region = (s: Scenario, prefix: string) => s.campaign.regions.find((item) => item.name.includes(prefix))!;
const pose = (s: Scenario, id: string) => resolvePoses(s.military.records).get(id)!;
const all = (s: Scenario) => s.campaign.regions.map((item) => item.id);

/** Fictional demonstration consumption values. They are test data, not historical figures. */
const escortProfile = [{ knots: 10, tonnesPerHour: 1 }, { knots: 20, tonnesPerHour: 3 }];
const carrierProfile = [{ knots: 10, tonnesPerHour: 4 }, { knots: 14, tonnesPerHour: 6 }, { knots: 20, tonnesPerHour: 9 }];
const fuel = (quantity: number | undefined, extra: object = {}) => ({ resource: 'Ship fuel', resourceId: 'ship-fuel', unit: 't', quantity, ...extra });
const groundFuel = (quantity: number | undefined, extra: object = {}) => ({ resource: 'Ground fuel', resourceId: 'ground-fuel', unit: 'L', quantity, ...extra });
const supplies = (quantity: number | undefined) => ({ resource: 'General supplies', resourceId: 'general-supplies', unit: 't', quantity });

function patch(s: Scenario, id: string, fields: (record: Record<string, unknown>) => Record<string, unknown>): Scenario {
  const records = s.military.records.map((record) => record.id === id ? militaryRecordSchema.parse({ ...record, ...fields(record as Record<string, unknown>) }) : record);
  return { ...s, military: { ...s.military, records } };
}
const quantity = (s: Scenario, id: string, resourceId: string) => {
  const index = entityIndex(s.military.records), entity = index.get(id)!;
  return isEntity(entity) ? resourceState(entity, resourceId, index, s.military.settings)?.quantity : undefined;
};

/** The regional sandbox with fictional ship fuel profiles and inventories. */
function fuelled(keys: ('west' | 'river' | 'sea')[] = []) {
  let s = withSandboxRegions(terrainSandbox(), keys);
  s = patch(s, 'demo-escort-class', (r) => ({ specs: { ...(r.specs as object), fuelProfile: escortProfile, fuelCapacityTonnes: 100 } }));
  s = patch(s, 'demo-carrier-class', (r) => ({ specs: { ...(r.specs as object), fuelProfile: carrierProfile, fuelCapacityTonnes: 500 } }));
  for (const [id, tonnes] of [['albatross', 400], ['skua', 80], ['shearwater', 80], ['gannet', 90]] as const) s = patch(s, id, () => ({ inventories: [fuel(tonnes)] }));
  // Motorized regiment attached to Kestrel Division, infantry regiment consuming supplies, an independent subordinate.
  s = patch(s, 'brass-motor', () => ({ inventories: [groundFuel(1000)], resourceProfile: { capacities: [{ resourceId: 'ground-fuel', capacity: 2000 }],
    rules: [{ resourceId: 'ground-fuel', activity: 'Moving', perKm: 2, status: 'Demonstration' }] } }));
  s = patch(s, 'demo-rifle-regiment', () => ({ resourceProfile: { capacities: [{ resourceId: 'general-supplies', capacity: 40 }],
    rules: [{ resourceId: 'general-supplies', activity: 'Moving', perHour: 0.5 }, { resourceId: 'general-supplies', activity: 'Stationary', perHour: 0.25 }] } }));
  s = patch(s, 'ash-regiment', () => ({ inventories: [supplies(30)] }));
  s = patch(s, 'fern-regiment', () => ({ inventories: [groundFuel(500), supplies(20)],
    resourceProfile: { rules: [{ resourceId: 'ground-fuel', activity: 'Moving', perKm: 2 }] } }));
  s = patch(s, 'puffin-flight', () => ({ inventories: [{ resource: 'Aviation fuel', resourceId: 'aviation-fuel', unit: 'L', quantity: 5000 }],
    resourceProfile: { rules: [{ resourceId: 'aviation-fuel', activity: 'Moving', perHour: 100 }] } }));
  validateMilitary(s.military);
  // Changed ship class characteristics are part of each order's subject snapshot: refresh the prepared orders.
  return { ...s, orders: s.orders.map((order) => order.status === 'Ready' ? { ...refreshOrder(s, order), status: 'Ready' as const } : order) };
}
function started(s: Scenario, name: string) {
  const order = orderOf(s, name);
  const assessed = { ...s, assessments: [...s.assessments, assessRoute(s, order, env)] };
  const { execution } = startExecution(assessed, order.id, { ...env, at: subjectTime(assessed, order.subjectId) });
  return { ...assessed, executions: [...assessed.executions, execution] };
}
async function advance(s: Scenario, request: AdvanceRequest) {
  const preview = await previewCampaignAdvance(s, request, env);
  return { preview, s: (await commitCampaignAdvance(s, preview, env)).scenario };
}

test('Naval fuel curves interpolate between configured values and never extrapolate', () => {
  expect(interpolateFuel(carrierProfile, 14)).toBe(6);
  expect(interpolateFuel(carrierProfile, 12)).toBeCloseTo(5, 9);
  expect(interpolateFuel(escortProfile, 14)).toBeCloseTo(1.8, 9);
  expect(interpolateFuel([...carrierProfile].reverse(), 17)).toBeCloseTo(7.5, 9);
  expect(interpolateFuel(carrierProfile, 9.9)).toBeUndefined();
  expect(interpolateFuel(carrierProfile, 20.5)).toBeUndefined();
  expect(interpolateFuel([{ knots: 12, tonnesPerHour: 2 }], 12)).toBe(2);
  expect(interpolateFuel(undefined, 12)).toBeUndefined();
});

test('Each ship consumes its own fuel at the formation speed; controllers and hosted aircraft do not', async () => {
  const s = started(fuelled(), 'Tern Task Force');
  const result = await advance(s, { regionIds: all(s), durationSeconds: 2 * 3600 });
  const tern = result.preview.subjects.find((item) => item.subjectId === 'tern-force')!;
  expect(tern.movingSeconds).toBeCloseTo(7200, 3);
  expect(quantity(result.s, 'albatross', 'ship-fuel')).toBeCloseTo(400 - 12, 6);
  expect(quantity(result.s, 'skua', 'ship-fuel')).toBeCloseTo(80 - 3.6, 6);
  expect(quantity(result.s, 'shearwater', 'ship-fuel')).toBeCloseTo(80 - 3.6, 6);
  expect(quantity(result.s, 'puffin-flight', 'aviation-fuel')).toBe(5000);
  expect(tern.resources.entries.map((item) => item.entityId).sort()).toEqual(['albatross', 'shearwater', 'skua']);
  const event = result.s.journal.at(-1)!;
  expect(event.codes).toContain('Resource consumption');
  expect(event.changes.find((item) => item.recordId === 'skua')!.fields['inventory:ship-fuel']).toEqual({ before: 80, after: expect.closeTo(76.4, 6) });
});

test('A naval formation stops where its most limited ship reaches its reserve and the ship stays attached', async () => {
  let s = fuelled();
  s = patch(s, 'skua', () => ({ inventories: [fuel(2, { reserve: 0.2 })] }));
  s = started(s, 'Tern Task Force');
  const result = await advance(s, { regionIds: all(s), durationSeconds: 3 * 3600 });
  const tern = result.preview.subjects.find((item) => item.subjectId === 'tern-force')!;
  expect(tern.blocked).toMatch(/Resources exhausted: Skua · Ship fuel reached its reserve/);
  expect(tern.resources.limit).toMatchObject({ entityId: 'skua', resourceId: 'ship-fuel' });
  expect(tern.travelledMeters).toBeCloseTo(25928, 3);
  expect(quantity(result.s, 'skua', 'ship-fuel')).toBeCloseTo(0.2, 6);
  expect(quantity(result.s, 'albatross', 'ship-fuel')).toBeCloseTo(394, 6);
  expect(result.s.military.records.find((item) => item.id === 'skua')).toMatchObject({ position: { mode: 'formation-relative', formationId: 'tern-force' } });
  expect(result.s.campaign.regions[0].at).toBe(at(3));
  expect(result.s.journal.at(-1)!.codes).toContain('Resource exhaustion');
  // Completed movement is kept; a later advance gives no movement until the ship is replenished.
  const again = await advance(result.s, { regionIds: all(result.s), durationSeconds: 3600 });
  expect(execOf(again.s, 'Tern Task Force').distanceMeters).toBeCloseTo(25928, 3);
  const refuelled = { ...again.s, military: adjustInventory(again.s.military, 'skua', 'ship-fuel', { mode: 'fill' }) };
  expect(quantity(refuelled, 'skua', 'ship-fuel')).toBe(100);
  const resumed = await advance(refuelled, { regionIds: all(refuelled), durationSeconds: 3600 });
  expect(execOf(resumed.s, 'Tern Task Force').distanceMeters).toBeCloseTo(2 * 25928, 3);
});

test('Fuel use outside the configured profile blocks a tracked ship instead of extrapolating', async () => {
  let s = patch(fuelled(), 'demo-escort-class', (r) => ({ specs: { ...(r.specs as object), fuelProfile: [{ knots: 10, tonnesPerHour: 1 }, { knots: 12, tonnesPerHour: 1.5 }] } }));
  s = { ...s, orders: s.orders.map((order) => order.status === 'Ready' ? { ...refreshOrder(s, order), status: 'Ready' as const } : order) };
  s = started(s, 'Gannet patrol');
  const result = await advance(s, { regionIds: all(s), durationSeconds: 3600 });
  const gannet = result.preview.subjects.find((item) => item.subjectId === 'gannet')!;
  expect(gannet.blocked).toMatch(/16\.0 kn is outside the configured fuel profile \(10\.0–12\.0 kn\)/);
  expect(gannet.travelledMeters).toBe(0);
  expect(quantity(result.s, 'gannet', 'ship-fuel')).toBe(90);
});

test('Attached regiments consume their own inventories; independent subordinates and controllers do not', async () => {
  const s = started(fuelled(), 'Kestrel road');
  const result = await advance(s, { regionIds: all(s), durationSeconds: 2 * 3600 });
  const kestrel = result.preview.subjects.find((item) => item.subjectId === 'kestrel-division')!;
  expect(kestrel.travelledMeters).toBeCloseTo(9000, 3);
  expect(quantity(result.s, 'brass-motor', 'ground-fuel')).toBeCloseTo(1000 - 18, 6);
  expect(quantity(result.s, 'ash-regiment', 'general-supplies')).toBeCloseTo(30 - 1, 6);
  expect(quantity(result.s, 'fern-regiment', 'ground-fuel')).toBe(500);
  expect(kestrel.resources.entries.map((item) => item.entityId).sort()).toEqual(['ash-regiment', 'brass-motor']);
  // The outlook separates authoritative rows from derived totals and names the limiting regiment.
  const outlook = resourceOutlook(result.s.military, 'kestrel-division', { metersPerHour: 4500, modeId: 'road' });
  const brass = outlook.rows.find((item) => item.entityId === 'brass-motor')!;
  expect(brass).toMatchObject({ capacity: 2000, movingPerKm: 2 });
  expect(brass.rangeKm).toBeCloseTo(491, 6);
  expect(brass.percent).toBeCloseTo(49.1, 6);
  expect(outlook.limiting!.entityId).toBe('ash-regiment');
  expect(outlook.derived.find((item) => item.resourceId === 'ground-fuel')!.quantity).toBeCloseTo(982, 6);
});

test('Ground fuel follows transportation mode and terrain; railway movement and nonmotorized units use no ordinary fuel', async () => {
  let s = patch(fuelled(), 'copper-brigade', () => ({ inventories: [groundFuel(5000)],
    resourceProfile: { rules: [{ resourceId: 'ground-fuel', activity: 'Moving', perKm: 1 }, { resourceId: 'ground-fuel', activity: 'Stationary', perHour: 10 }] } }));
  s = started(s, 'Copper road and rail');
  const assessment = s.assessments.at(-1)!;
  const modes = new Map((s.movementModes ?? []).map((item) => [item.id, item]));
  void modes;
  const ordinaryKm = assessment.intervals.filter((item) => item.mode !== 'railway').reduce((sum, item) => sum + item.to - item.from, 0) / 1000;
  const result = await advance(s, { regionIds: all(s), durationSeconds: 24 * 3600 });
  const copper = result.preview.subjects.find((item) => item.subjectId === 'copper-brigade')!;
  expect(copper.arrivals).toHaveLength(1);
  const entry = copper.resources.entries.find((item) => item.entityId === 'copper-brigade')!;
  expect(entry.byActivity.Moving).toBeCloseTo(ordinaryKm, 6);
  expect((entry.byActivity.Loading ?? 0) + (entry.byActivity.Unloading ?? 0)).toBeCloseTo(10 * copper.waitingSeconds / 3600, 6);
  expect(entry.byActivity.Stationary).toBeCloseTo(10 * (copper.campaignSeconds - copper.activeSeconds) / 3600, 6);
  // Explicitly configured railway consumption applies only to the listed mode.
  let rail = patch(fuelled(), 'copper-brigade', () => ({ inventories: [groundFuel(5000)],
    resourceProfile: { rules: [{ resourceId: 'ground-fuel', activity: 'Moving', perKm: 1, modes: ['railway'] }] } }));
  rail = started(rail, 'Copper road and rail');
  const railKm = assessment.intervals.filter((item) => item.mode === 'railway').reduce((sum, item) => sum + item.to - item.from, 0) / 1000;
  const railed = await advance(rail, { regionIds: all(rail), durationSeconds: 24 * 3600 });
  expect(5000 - quantity(railed.s, 'copper-brigade', 'ground-fuel')!).toBeCloseTo(railKm, 6);
  // A terrain modifier scales distance-based use on matching intervals.
  const terrain = patch(fuelled(), 'brass-motor', () => ({ inventories: [groundFuel(1000)],
    resourceProfile: { rules: [{ resourceId: 'ground-fuel', activity: 'Moving', perKm: 2, terrainModifiers: { agricultural: 3, grassland: 3 } }] } }));
  const terrainResult = await advance(started(terrain, 'Kestrel road'), { regionIds: all(terrain), durationSeconds: 2 * 3600 });
  expect(quantity(terrainResult.s, 'brass-motor', 'ground-fuel')).toBeCloseTo(1000 - 54, 6);
});

test('Stationary consumption charges campaign time once and records a shortage without going negative', async () => {
  let s = patch(fuelled(), 'lark-company', () => ({ inventories: [supplies(10)], resourceProfile: { rules: [{ resourceId: 'general-supplies', activity: 'Stationary', perHour: 1 }] } }));
  s = (await advance(s, { regionIds: all(s), durationSeconds: 4 * 3600 })).s;
  expect(quantity(s, 'lark-company', 'general-supplies')).toBeCloseTo(6, 6);
  expect(quantity(s, 'ash-regiment', 'general-supplies')).toBeCloseTo(29, 6);
  const later = await advance(s, { regionIds: all(s), durationSeconds: 8 * 3600 });
  expect(quantity(later.s, 'lark-company', 'general-supplies')).toBe(0);
  expect(later.preview.resources.shortages).toContainEqual(expect.objectContaining({ entityId: 'lark-company', at: at(10) }));
  expect(later.s.journal.at(-1)!.codes).toContain('Resource exhaustion');
  // Hosted aircraft and independent ships without stationary rules are untouched.
  expect(quantity(later.s, 'puffin-flight', 'aviation-fuel')).toBe(5000);
});

test('An installation keeps its simulated time when a revised boundary moves it to a slower region', async () => {
  const fresh = fuelled(['west']);
  const field = militaryRecordSchema.parse({ id: 'fictional-coast-depot', kind: 'installation', name: 'Fictional Coast Depot',
    createdAt: at(0), updatedAt: at(0), revision: 'initial-depot', position: { mode: 'independent', coordinates: [124.1, 17.2] },
    inventories: [supplies(10)], resourceProfile: { rules: [{ resourceId: 'general-supplies', activity: 'Stationary', perHour: 1 }] } });
  fresh.military = { ...fresh.military, records: [...fresh.military.records, field] };
  const west = region(fresh, 'West'), outside = fresh.campaign.regions[0];
  const first = (await advance(fresh, { regionIds: [west.id], targetAt: at(4) })).s;
  expect(quantity(first, field.id, 'general-supplies')).toBe(6);

  const revised: Scenario = { ...first, features: first.features.map((feature) => feature.id === west.boundaryFeatureId
    ? { ...feature, geometry: { type: 'Polygon', coordinates: [sandboxRegions.river.ring] } } : feature) };
  revised.campaign = reassignRegions(first, revised, first.campaign);
  const reopened = parseScenario(JSON.parse(JSON.stringify(revised)));
  expect(governingRegion(reopened, field.id).id).toBe(outside.id);
  expect(subjectTime(reopened, field.id)).toBe(at(4));

  const partial = await advance(reopened, { regionIds: [outside.id], targetAt: at(2) });
  expect(partial.preview.resources.entries.some((entry) => entry.entityId === field.id)).toBe(false);
  expect(quantity(partial.s, field.id, 'general-supplies')).toBe(6);
  const end = await advance(partial.s, { regionIds: [outside.id], targetAt: at(7) });
  const combined = await advance(reopened, { regionIds: [outside.id], targetAt: at(7) });
  expect(quantity(end.s, field.id, 'general-supplies')).toBe(3);
  expect(quantity(end.s, field.id, 'general-supplies')).toBe(quantity(combined.s, field.id, 'general-supplies'));
  expect(end.s.campaign.transfers.some((item) => item.subjectId === field.id)).toBe(false);
});

test('Partial, manual and regional advances charge the same consumption without duplicates', async () => {
  const s = started(fuelled(), 'Kestrel road');
  const once = (await advance(s, { regionIds: all(s), durationSeconds: 6 * 3600 })).s;
  let twice = (await advance(s, { regionIds: all(s), durationSeconds: 3 * 3600 })).s;
  twice = (await advance(twice, { regionIds: all(twice), durationSeconds: 3 * 3600 })).s;
  for (const [id, resource] of [['brass-motor', 'ground-fuel'], ['ash-regiment', 'general-supplies']] as const)
    expect(quantity(twice, id, resource)).toBeCloseTo(quantity(once, id, resource)!, 6);
  // A manual advance followed by a regional advance covers each hour once.
  const manual = commitAdvance(s, previewAdvance(s, s.executions[0].id, 2 * 3600, { ...env, at: at(0) }), env);
  let m: Scenario = { ...s, executions: manual.executions, military: { ...s.military, records: manual.records },
    campaign: { ...s.campaign, subjects: [{ subjectId: 'kestrel-division', regionId: s.campaign.regions[0].id, lastSimulatedAt: at(2), position: pose({ ...s, military: { ...s.military, records: manual.records } }, 'kestrel-division').coordinates }] } };
  expect(manual.event.codes).toContain('Resource consumption');
  m = (await advance(m, { regionIds: all(m), durationSeconds: 6 * 3600 })).s;
  expect(quantity(m, 'brass-motor', 'ground-fuel')).toBeCloseTo(quantity(once, 'brass-motor', 'ground-fuel')!, 6);
});

test('Regional transfers neither duplicate nor charge consumption for synchronization delays', async () => {
  let s = started(fuelled(['west', 'river']), 'Kestrel road');
  const [west, river] = [region(s, 'West').id, region(s, 'River').id];
  s = (await advance(s, { regionIds: [west], durationSeconds: 6 * 3600 })).s;
  const transfer = s.campaign.transfers[0];
  const hours = (Date.parse(transfer.arrivalAt) - start) / 3_600_000;
  expect(quantity(s, 'ash-regiment', 'general-supplies')).toBeCloseTo(30 - 0.5 * hours, 6);
  s = (await advance(s, { regionIds: [west], durationSeconds: 3600 })).s;
  expect(quantity(s, 'ash-regiment', 'general-supplies')).toBeCloseTo(30 - 0.5 * hours, 6);
  s = (await advance(s, { regionIds: [river], targetAt: at(6) })).s;
  expect(execOf(s, 'Kestrel road').distanceMeters).toBeCloseTo(27000, 2);
  expect(quantity(s, 'brass-motor', 'ground-fuel')).toBeCloseTo(1000 - 54, 4);
  expect(quantity(s, 'ash-regiment', 'general-supplies')).toBeCloseTo(27, 4);
});

test('Missing quantities are untracked while zero quantities stop movement', async () => {
  const missing = started(patch(fuelled(), 'brass-motor', (r) => ({ inventories: [groundFuel(undefined)], resourceProfile: r.resourceProfile })), 'Kestrel road');
  const moved = await advance(missing, { regionIds: all(missing), durationSeconds: 3600 });
  const kestrel = moved.preview.subjects[0];
  expect(kestrel.travelledMeters).toBeCloseTo(4500, 3);
  expect(kestrel.resources.untracked).toContain('Brass Motor Regiment · Ground fuel');
  expect(quantity(moved.s, 'brass-motor', 'ground-fuel')).toBeUndefined();
  const empty = started(patch(fuelled(), 'brass-motor', (r) => ({ inventories: [groundFuel(0)], resourceProfile: r.resourceProfile })), 'Kestrel road');
  const stopped = await advance(empty, { regionIds: all(empty), durationSeconds: 3600 });
  expect(stopped.preview.subjects[0].travelledMeters).toBe(0);
  expect(stopped.preview.subjects[0].blocked).toMatch(/Brass Motor Regiment · Ground fuel reached zero/);
});

test('Manual replenishment respects capacity, unknown quantities and the administrative journal', () => {
  const s = fuelled();
  const filled = adjustInventory(s.military, 'brass-motor', 'ground-fuel', { mode: 'fill' });
  const brass = filled.records.find((item) => item.id === 'brass-motor')!;
  expect(brass).toMatchObject({ lastAction: 'inventory', lastInventoryAdjustment: { previous: 1000, current: 2000 } });
  expect(() => adjustInventory(s.military, 'brass-motor', 'ground-fuel', { mode: 'add', quantity: 1500 })).toThrow(/exceeds the capacity/);
  expect(() => adjustInventory(s.military, 'lark-company', 'general-supplies', { mode: 'fill' })).toThrow(/capacity .* is unknown/);
  const unknown = adjustInventory(s.military, 'gannet', 'ship-fuel', { mode: 'unknown' });
  expect(quantity({ ...s, military: unknown }, 'gannet', 'ship-fuel')).toBeUndefined();
  expect(() => adjustInventory(unknown, 'gannet', 'ship-fuel', { mode: 'add', quantity: 1 })).toThrow(/unknown/);
  const set = adjustInventory(unknown, 'gannet', 'ship-fuel', { mode: 'set', quantity: 50 });
  expect(quantity({ ...s, military: set }, 'gannet', 'ship-fuel')).toBe(50);
  // Ship fuel capacity inherits from the class.
  expect(resourceState(set.records.find((item) => item.id === 'gannet') as never, 'ship-fuel', entityIndex(set.records))).toMatchObject({ capacity: 100, capacitySource: 'Ship class' });
  expect(knots(14)).toBe(25928);
});

test('Resource profiles, unknown quantities and reserves survive persistence, export and version 6 import', async () => {
  const s = started(fuelled(), 'Tern Task Force');
  const { s: advanced } = await advance(s, { regionIds: all(s), durationSeconds: 3600 });
  const withUnknown = { ...advanced, military: adjustInventory(advanced.military, 'gannet', 'ship-fuel', { mode: 'unknown' }) };
  const exported = JSON.parse(JSON.stringify(withUnknown));
  expect(exported.schemaVersion).toBe(7);
  const imported = parseScenario(exported);
  expect(imported.military.records.find((item) => item.id === 'brass-motor')).toMatchObject({ resourceProfile: { rules: [expect.objectContaining({ perKm: 2 })] } });
  expect(quantity(imported, 'gannet', 'ship-fuel')).toBeUndefined();
  expect(quantity(imported, 'skua', 'ship-fuel')).toBeCloseTo(78.2, 6);
  const legacy = parseScenario({ ...JSON.parse(JSON.stringify(terrainSandbox())), schemaVersion: 6 });
  expect(legacy.schemaVersion).toBe(7);
  const repo = new LocalRepository(crypto.randomUUID());
  try {
    await repo.save(withUnknown, null);
    const reloaded = (await repo.get(withUnknown.id))!;
    expect(quantity(reloaded, 'skua', 'ship-fuel')).toBeCloseTo(78.2, 6);
    expect(quantity(reloaded, 'gannet', 'ship-fuel')).toBeUndefined();
  } finally { await repo.delete(); }
});

// v0.6.2 corrections

test('Reaching the simulation step limit produces an explicit diagnostic while the clock advances', async () => {
  let s = withSandboxRegions(terrainSandbox(), []);
  s = scheduleDeparture(s, orderOf(s, 'Kestrel road').id, at(1));
  const result = await advance(s, { regionIds: all(s), durationSeconds: 4 * 3600, stepLimit: 1 });
  const kestrel = result.preview.subjects.find((item) => item.subjectId === 'kestrel-division')!;
  expect(kestrel.blocked).toMatch(/step limit reached \(1 steps\) at 1941-12-08 01:00/);
  expect(kestrel.diagnostics.some((item) => /step limit/.test(item))).toBe(true);
  expect(result.s.campaign.regions[0].at).toBe(at(4));
});

test('A departure scheduled exactly at the advancement target starts at the target without movement', async () => {
  let s = withSandboxRegions(terrainSandbox(), []);
  s = scheduleDeparture(s, orderOf(s, 'Kestrel road').id, at(3));
  const first = await advance(s, { regionIds: all(s), targetAt: at(3) });
  const kestrel = first.preview.subjects.find((item) => item.subjectId === 'kestrel-division')!;
  expect(kestrel.departures).toEqual([expect.objectContaining({ at: at(3) })]);
  expect(first.s.campaign.schedules[0].status).toBe('Started');
  expect(execOf(first.s, 'Kestrel road').distanceMeters).toBe(0);
  const next = await advance(first.s, { regionIds: all(first.s), durationSeconds: 3600 });
  expect(execOf(next.s, 'Kestrel road').distanceMeters).toBeCloseTo(4500, 3);
});

test('A formation standing on a regional boundary synchronizes before moving into the next region', async () => {
  let s = started(withSandboxRegions(terrainSandbox(), ['west', 'river']), 'Kestrel road');
  const west = region(s, 'West').id;
  s = (await advance(s, { regionIds: [west], durationSeconds: 6 * 3600 })).s;
  const distance = execOf(s, 'Kestrel road').distanceMeters;
  s = holdTransfer(s, s.campaign.transfers[0].id, 'Hold for orders');
  s = { ...s, executions: s.executions.map((item) => ({ ...item, status: 'Active' as const })) };
  const resumed = await advance(s, { regionIds: [west], durationSeconds: 2 * 3600 });
  expect(execOf(resumed.s, 'Kestrel road').distanceMeters).toBeCloseTo(distance, 6);
  expect(resumed.s.campaign.transfers).toEqual([expect.objectContaining({ subjectId: 'kestrel-division', toRegionId: region(s, 'River').id })]);
});

test('Region boundary edits keep subject times and boundary positions', async () => {
  let s = started(withSandboxRegions(terrainSandbox(), ['west', 'river']), 'Kestrel road');
  const river = region(s, 'River');
  // A subject without its own clock keeps its simulated time when an edit moves it into a region with another clock.
  s = (await advance(s, { regionIds: [river.id], durationSeconds: 4 * 3600 })).s;
  expect(subjectTime(s, 'lark-company')).toBe(at(4));
  const ring: [number, number][] = [[124.2, 16.8], [124.4, 16.8], [124.4, 17.5], [124.2, 17.5], [124.2, 16.8]];
  const shrunk: Scenario = { ...s, features: s.features.map((item) => item.id === river.boundaryFeatureId
    ? { ...item, geometry: { type: 'Polygon', coordinates: [ring] }, updatedAt: at(5) } : item) };
  const campaign = reassignRegions(s, shrunk, shrunk.campaign);
  expect(governingRegion({ ...shrunk, campaign }, 'lark-company').isDefault).toBe(true);
  expect(subjectTime({ ...shrunk, campaign }, 'lark-company')).toBe(at(4));
  // A formation that completed a transfer onto the boundary keeps its destination region after unrelated edits.
  let t = started(withSandboxRegions(terrainSandbox(), ['west', 'river']), 'Kestrel road');
  t = (await advance(t, { regionIds: [region(t, 'West').id], durationSeconds: 6 * 3600 })).s;
  const arrival = t.campaign.transfers[0].arrivalAt, riverId = region(t, 'River').id;
  t = (await advance(t, { regionIds: [riverId], targetAt: arrival })).s;
  expect(clockFor(t.campaign, 'kestrel-division')).toMatchObject({ regionId: riverId, lastSimulatedAt: arrival });
  const unrelated = reassignRegions(t, t, t.campaign);
  expect(clockFor(unrelated, 'kestrel-division')!.regionId).toBe(riverId);
});

test('Attaching a formation that was simulated further advances its new root instead of repeating time', async () => {
  const base = started(withSandboxRegions(terrainSandbox(), []), 'Kestrel road');
  const manual = commitAdvance(base, previewAdvance(base, base.executions[0].id, 2 * 3600, { ...env, at: at(0) }), env);
  let s: Scenario = { ...base, executions: manual.executions.map((item) => ({ ...item, status: 'Cancelled' as const })), military: { ...base.military, records: manual.records } };
  s = { ...s, campaign: { ...s.campaign, subjects: [{ subjectId: 'kestrel-division', regionId: s.campaign.regions[0].id, lastSimulatedAt: at(2), position: pose(s, 'kestrel-division').coordinates }] } };
  const attached = patch(s, 'kestrel-division', () => ({ position: { mode: 'formation-relative', formationId: 'heron-division' } }));
  const campaign = syncSubjectClocks(s, attached);
  expect(clockFor(campaign, 'kestrel-division')).toBeUndefined();
  expect(clockFor(campaign, 'heron-division')!.lastSimulatedAt).toBe(at(2));
  // Attaching a formation that is behind its new root does not move the root's clock backwards.
  const behind = patch(s, 'fern-regiment', () => ({ position: { mode: 'formation-relative', formationId: 'kestrel-division' } }));
  expect(clockFor(syncSubjectClocks(s, behind), 'kestrel-division')!.lastSimulatedAt).toBe(at(2));
});

test('The campaign sandbox demonstrates fuel-limited naval movement, motorized fuel and infantry supplies', async () => {
  const s = campaignSandbox();
  const result = await advance(s, { regionIds: all(s), durationSeconds: 6 * 3600 });
  const tern = result.preview.subjects.find((item) => item.subjectId === 'tern-force')!;
  expect(tern.departures).toHaveLength(1);
  expect(tern.resources.limit).toMatchObject({ entityId: 'skua' });
  expect(quantity(result.s, 'skua', 'ship-fuel')).toBeCloseTo(4, 6);
  const kestrel = result.preview.subjects.find((item) => item.subjectId === 'kestrel-division')!;
  expect(kestrel.resources.entries.map((item) => item.entityId).sort()).toEqual(['ash-regiment', 'brass-motor']);
  expect(quantity(result.s, 'lark-company', 'general-supplies')).toBeCloseTo(2.4, 6);
  expect(result.preview.resources.entries.some((item) => item.entityId === 'fern-regiment' && item.byActivity.Stationary > 0)).toBe(true);
  expect(result.s.military.records.find((item) => item.id === 'brass-motor')).toMatchObject({ resourceProfile: { rules: [expect.objectContaining({ status: 'Demonstration' })] } });
});
