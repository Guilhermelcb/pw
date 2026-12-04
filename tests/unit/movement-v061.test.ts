import { readFile } from 'node:fs/promises';
import { expect, test } from 'vitest';
import { newFeature, newLayer, newScenario, parseScenario, type Scenario } from '../../packages/domain/model.js';
import type { Location } from '../../packages/domain/military/positions.js';
import { reposition } from '../../packages/domain/military/operations.js';
import { crossingState, discoverCrossings } from '../../packages/domain/movement/crossings.js';
import { assertExecutionConsistency } from '../../packages/domain/movement/reservations.js';
import { commitAdvance, pauseExecution, previewAdvance, reconcileExecution, resumeExecution, startExecution } from '../../packages/domain/movement/execution.js';
import { editWaypoints, newOrder, saveOrder } from '../../packages/domain/movement/orders.js';
import { routeMetrics } from '../../packages/domain/movement/geometry.js';
import { terrainSandbox } from '../../packages/domain/movement/terrain-sandbox.js';
import type { MovementOrder } from '../../packages/domain/movement/schema.js';
import { assessmentState, assessRoute, assessRouteStreamed, nextEffectiveBoundary } from '../../packages/domain/terrain/analysis.js';
import { correctionKey } from '../../packages/domain/terrain/overrides.js';
import { datasetManifestSchema } from '../../packages/domain/terrain/schema.js';
import { fixtureProvider } from '../../packages/terrain-data/fixture.js';
import { RegionalVectorProvider, VectorSurfaceProvider } from '../../packages/terrain-data/vector.js';

const startAt = '1941-12-08T00:00:00.000Z';
const time = (hours: number) => new Date(Date.parse(startAt) + hours * 3_600_000).toISOString();
const rectangle = (w: number, s: number, e: number, n: number): Location[] => [[w, s], [e, s], [e, n], [w, n], [w, s]];
const centerline = (layer: string, name: string, coordinates: Location[], properties = {}) =>
  newFeature(layer, name, { type: 'LineString', coordinates }, properties);
const condition = (featureId: string, condition: 'Destroyed' | 'Operational', effectiveFrom: string) => ({
  id: featureId + ':' + condition, featureId, condition, effectiveFrom, enabled: true, priority: 0, revision: condition,
  reason: 'Fictional example', actor: 'Local administrator', createdAt: startAt, updatedAt: startAt,
});
const byName = (s: Scenario, prefix: string) => s.orders.find((item) => item.name.startsWith(prefix))!;
const fixture = async () => {
  const source = fixtureProvider();
  await source.ensure(source.manifest.bounds);
  return { sources: [source] };
};

test('Discovery distinguishes road, rail, repeated intersections, tangencies, endpoints and inactive sources', () => {
  const s = newScenario('Geometry examples');
  const roads = newLayer('Roads', 'Roads'), rail = newLayer('Rail', 'Railways'), rivers = newLayer('Rivers', 'Rivers');
  const a = centerline(roads.id, 'Road with two crossings', [[-0.02, -0.01], [0.02, -0.01], [0.02, 0.01], [-0.02, 0.01]]);
  const b = centerline(rail.id, 'Rail crossing', [[-0.02, 0], [0.02, 0]]);
  const river = centerline(rivers.id, 'River', [[0, -0.05], [0, 0.05]]);
  const ignored = [
    centerline(roads.id, 'Inactive', [[-0.02, 0.02], [0.02, 0.02]], { effectiveDate: '1942-01-01' }),
    centerline(roads.id, 'Reference', [[-0.02, 0.025], [0.02, 0.025]], { referenceOnly: true }),
    centerline(roads.id, 'Parallel', [[0.001, -0.02], [0.001, 0.02]]),
    centerline(roads.id, 'Bank endpoint', [[-0.02, 0.03], [0, 0.03]]),
    centerline(roads.id, 'Touches and turns', [[-0.02, 0.037], [0, 0.04], [-0.02, 0.043]]),
    centerline(roads.id, 'Overlaps a river segment', [[0, 0.041], [0, 0.047]]),
  ];
  const scenario = { ...s, layers: [roads, rail, rivers], features: [a, b, river, ...ignored] };
  const result = discoverCrossings(scenario, [], startAt);
  expect(result.map((item) => item.binding.transportId)).toEqual([a.id, a.id, b.id]);
  expect(new Set(result.map((item) => item.id)).size).toBe(3);
  expect(discoverCrossings(parseScenario(scenario), [], time(2)).map((item) => item.id)).toEqual(result.map((item) => item.id));

  const channel = newFeature(rivers.id, 'Narrow river area', { type: 'Polygon', coordinates: [rectangle(-0.00035, -0.02, 0.00035, 0.02)] });
  const throughArea = discoverCrossings({ ...scenario, features: [a, channel] }, [], startAt);
  expect(throughArea).toHaveLength(2);
  expect(throughArea[0].width).toBeCloseTo(77.8, 0);
});

test('Explicit classifications and shared bindings survive small geometry corrections and scenario serialization', () => {
  const s = newScenario('Two nearby fictional roads');
  const roads = newLayer('Roads', 'Roads'), rivers = newLayer('Rivers', 'Rivers');
  const a = centerline(roads.id, 'First road', [[-0.01, 0], [0.01, 0]]);
  const b = centerline(roads.id, 'Other road', [[-0.01, 0.0001], [0.01, 0.0001]]);
  const river = centerline(rivers.id, 'River', [[0, -0.05], [0, 0.05]]);
  const scenario = { ...s, layers: [roads, rivers], features: [a, b, river] };
  const [first, neighbor] = discoverCrossings(scenario, [], startAt);
  const marker = newFeature(roads.id, 'Named crossing', { type: 'Point', coordinates: first.point }, { crossing: 'bridge', condition: 'Operational' });
  const classify = (crossing: string, bindings = [first.binding]) =>
    ({ ...marker, properties: { ...marker.properties, crossing, crossingRecord: { discovery: 'Documented', bindings } } });
  for (const crossing of ['ford', 'ferry', 'causeway', 'none']) {
    const scoped = { ...scenario, features: [...scenario.features, classify(crossing)] };
    const [x, y] = discoverCrossings(scoped, [], startAt);
    expect(x.id).toBe(marker.id);
    expect(crossingState(scoped, x, startAt)).toMatchObject({ crossing, status: crossing === 'none' ? 'Impassable' : 'Passable' });
    expect(y.id).toBe(neighbor.id);
  }
  const shifted = { ...river, geometry: { type: 'LineString' as const, coordinates: [[0.0001, -0.05], [0.0001, 0.05]] } };
  const saved = parseScenario(JSON.parse(JSON.stringify({ ...scenario, features: [a, b, shifted, classify('ferry', [first.binding, neighbor.binding])],
    infrastructureConditions: [condition(marker.id, 'Destroyed', time(10)), condition(marker.id, 'Operational', time(18))] })));
  const candidates = discoverCrossings(saved, [], time(11));
  expect(candidates.map((item) => item.id)).toEqual([marker.id, marker.id]);
  expect(crossingState(saved, candidates[1], time(11)).status).toBe('Impassable');
  expect(crossingState(saved, candidates[1], time(18)).status).toBe('Passable');

  const historical = newLayer('Historical corrections', 'Terrain corrections');
  const excluded = newFeature(historical.id, 'Removed modern river', { type: 'Polygon', coordinates: [rectangle(-0.006, -0.006, 0.006, 0.006)] },
    { [correctionKey]: { evidence: 'Documented', excludedHydrology: [river.id] } });
  expect(discoverCrossings({ ...saved, features: [...saved.features, excluded], layers: [...saved.layers, historical] }, [], time(11))).toHaveLength(0);
});

test('Dated bridge changes bind the relevant route, respect a repair and preserve already crossed progress', async () => {
  const base = terrainSandbox(), order = byName(base, 'Kestrel road'), env = await fixture();
  const original = assessRoute(base, order, env);
  const bridge = original.summary.crossings[0].structureId!;
  const isolated = base.infrastructureConditions.find((item) => item.id === 'orchard-destruction')!.featureId;
  const neighbor = { ...base, infrastructureConditions: [...base.infrastructureConditions, condition(isolated, 'Operational', startAt)] };
  expect(assessmentState(neighbor, order, original, env).state).toBe('Current');
  const s = { ...base, infrastructureConditions: [...base.infrastructureConditions, condition(bridge, 'Destroyed', time(1)),
    condition(bridge, 'Operational', time(18))] };
  expect(assessmentState(s, order, original, { ...env, at: time(0.5) }).state).toBe('Current');
  expect(nextEffectiveBoundary(s, order, startAt, env.sources)).toBe(time(1));
  expect(assessmentState(s, order, original, { ...env, at: time(1) }).changed).toContain('crossings');
  expect(assessRoute(s, order, { ...env, at: time(1) }).summary.feasibility).toBe('Blocked');
  expect(assessRoute(s, order, { ...env, at: time(18) }).summary.crossings[0].status).toBe('Passable');
  const active = run(s, order, env);
  const stopped = previewAdvance(active.s, active.id, 20 * 3600, env);
  expect(stopped).toMatchObject({ consumedSeconds: 3600, blocked: expect.stringContaining('Reassess') });
  const pastCrossing = run(base, order, env);
  const progressed = advance(pastCrossing.s, pastCrossing.id, 12 * 3600, env);
  expect(progressed.preview.toDistance).toBeGreaterThan(original.summary.crossings[0].at);
  const changedBehind = { ...progressed.s, infrastructureConditions: [...progressed.s.infrastructureConditions, condition(bridge, 'Destroyed', startAt)] };
  expect(() => previewAdvance(changedBehind, pastCrossing.id, 15, env)).not.toThrow();
});

function run(s: Scenario, order: MovementOrder, env: Parameters<typeof assessRoute>[2]) {
  const assessed = { ...s, assessments: [...s.assessments.filter((item) => item.orderId !== order.id), assessRoute(s, order, env)] };
  const { execution } = startExecution(assessed, order.id, env);
  return { s: { ...assessed, executions: [...s.executions, execution] }, id: execution.id };
}

function advance(s: Scenario, id: string, seconds: number, env: Parameters<typeof assessRoute>[2]) {
  const preview = previewAdvance(s, id, seconds, env);
  const result = commitAdvance(s, preview, env);
  return { preview, s: { ...s, executions: result.executions, military: { ...s.military, records: result.records } } };
}

test('Rail endpoint delays persist through pause and reload, then carry into the next order on the same corridor', async () => {
  const base = terrainSandbox(), order = byName(base, 'Lark railway leg 1'), env = await fixture();
  const first = run(base, order, env);
  const loading = advance(first.s, first.id, 1800, env);
  expect(loading.preview.next.railState?.phase).toBe('Loading');
  expect(loading.preview.toDistance).toBe(0);
  const paused = pauseExecution(loading.s, first.id);
  let restored = parseScenario(JSON.parse(JSON.stringify({ ...loading.s, executions: paused.executions })));
  expect(restored.executions[0].transition?.remainingSeconds).toBe(5400);
  restored = { ...restored, executions: resumeExecution(restored, first.id, env).executions };
  const arrived = advance(restored, first.id, 20000, env);
  expect(arrived.preview.next).toMatchObject({ status: 'Completed', railState: { phase: 'Aboard' } });
  expect(arrived.preview.next.waitingSeconds).toBe(7200);

  const previous = arrived.preview.next;
  const draft = byName(arrived.s, 'Lark railway leg 2');
  const second = saveOrder(arrived.s, { ...draft, origin: { type: 'Current position', coordinates: previous.lastCommittedPosition },
    plannedFrom: previous.lastCommittedPosition, snapshot: undefined }, 'Ready');
  const next = run({ ...arrived.s, orders: arrived.s.orders.map((item) => item.id === second.id ? second : item) }, second, env);
  const assessment = next.s.assessments.find((item) => item.orderId === second.id)!;
  expect(Date.parse(assessment.effectiveAt!)).toBeGreaterThan(Date.parse(startAt));
  expect(assessment.transitions).toEqual([expect.objectContaining({ action: 'Unload rail', seconds: 3600 })]);
  const travelTime = routeMetrics(second).metres / 30000 * 3600;
  const unloading = advance(next.s, next.id, travelTime + 900, env);
  expect(unloading.preview.next).toMatchObject({ status: 'Active', railState: { phase: 'Unloading' }, transition: { remainingSeconds: 2700 } });
  const reloaded = parseScenario(JSON.parse(JSON.stringify(unloading.s)));
  const finished = advance(reloaded, next.id, 3600, env);
  expect(finished.preview.arrived).toBe(true);
  expect(finished.preview.next.railState).toBeUndefined();
});

test('Sticky and hosted participant reservations reject incompatible transfers, reconciliation, previews and imports', async () => {
  const env = await fixture(), base = terrainSandbox();
  const first = run(base, byName(base, 'Kestrel road'), env);
  const second = run(first.s, byName(first.s, 'Heron'), env);
  const a = second.s.executions[0], b = second.s.executions[1];
  const changed = { ...second.s, military: { ...second.s.military, records: second.s.military.records.map((item) => item.id === 'ash-regiment' && item.kind === 'ground' ?
    { ...item, position: { mode: 'formation-relative' as const, formationId: 'heron-division', frame: 'geographic' as const, offsetMeters: { east: 0, north: 0 } } } : item) } };
  expect(() => assertExecutionConsistency(changed.military, changed.executions)).toThrow(/reservation/);
  expect(() => reconcileExecution(changed, b.id, 'accept', env, 'Example transfer')).toThrow(/reserved/);
  expect(() => previewAdvance(changed, a.id, 60, env)).toThrow(/reserved/);
  expect(() => parseScenario(changed)).toThrow(/reservation/);
  const preview = previewAdvance(second.s, a.id, 60, env);
  expect(() => commitAdvance(changed, preview, env)).toThrow(/reservation/);

  const navy = run(base, byName(base, 'Tern'), env);
  const patrol = run(navy.s, byName(navy.s, 'Gannet'), env);
  const military = { ...patrol.s.military, records: patrol.s.military.records.map((item) => item.id === 'puffin-flight' && item.kind === 'air' ?
    { ...item, position: { mode: 'hosted' as const, hostId: 'gannet' } } : item) };
  expect(() => assertExecutionConsistency(military, patrol.s.executions)).toThrow(/Puffin Flight/);
});

test('Detailed modern shoreline enforces spans and honors scoped exceptions, historical channels and collinear contact', () => {
  const base = terrainSandbox(), s = { ...base, military: reposition(base.military, 'tern-force', [0, 0]), features: [], orders: [] };
  const orderFrom = (scenario: Scenario, end: Location) => {
    const order = newOrder(scenario, 'tern-force');
    return editWaypoints(order, [...order.waypoints, { id: 'destination', coordinates: end }], 'open-water');
  };
  const order = orderFrom(s, [0.05, 0]);
  const manifest = datasetManifestSchema.parse({ id: 'detailed', name: 'Modern shoreline fixture', revision: '1', kind: 'vector',
    detailedCoastline: true, evidence: 'Modern baseline', bounds: [-1, -1, 1, 1], provides: ['surface', 'landFraction'], resolutionMeters: 20 });
  const island = (w: number, e: number, south = -0.002) => ({ geometry: { type: 'Polygon', coordinates: [rectangle(w, south, e, 0.002)] } });
  const land = { features: [island(0.021, 0.0212), island(0.031, 0.0313)] };
  const source = new VectorSurfaceProvider(manifest, land);
  const env = { sources: [source] };
  const result = assessRoute(s, order, env);
  const blocked = result.diagnostics.filter((item) => item.code === 'naval-detailed-land');
  expect(blocked).toHaveLength(2);
  expect(result.summary.impassableMeters).toBeGreaterThan(50);
  const excepted = { ...order, acknowledgements: [{ at: startAt, actor: 'Local administrator', reason: 'Fixture correction', id: 'exception',
    fingerprint: blocked[0].fingerprint!, code: blocked[0].code, target: { featureId: source.manifest.id, entityId: order.subjectId, legId: order.legs[0].id } }] };
  expect(assessRoute(s, excepted, env).diagnostics.filter((item) => item.severity === 'error')).toHaveLength(1);
  expect(assessRoute(s, excepted, { sources: [new VectorSurfaceProvider({ ...manifest, revision: '2' }, land)] }).diagnostics
    .filter((item) => item.severity === 'error')).toHaveLength(2);
  const review = { ...s, mobility: { ...s.mobility, rules: { ...s.mobility.rules, detailedCoastTreatment: 'Review' as const } } };
  expect(assessRoute(review, order, env).summary.impassableMeters).toBe(0);
  const layer = newLayer('Historical shoreline', 'Terrain corrections');
  const correction = newFeature(layer.id, 'Documented channel', { type: 'Polygon', coordinates: [rectangle(0.015, -0.001, 0.04, 0.001)] },
    { [correctionKey]: { evidence: 'Documented', terrain: { surface: 'sea' } } });
  expect(assessRoute({ ...s, features: [correction], layers: [layer] }, order, env).summary.impassableMeters).toBe(0);
  const coast = new VectorSurfaceProvider(manifest, { features: [island(0.01, 0.04, 0)] });
  expect(assessRoute(s, order, { sources: [coast] }).summary.impassableMeters).toBe(0);
  expect(assessRoute(s, order, { sources: [coast] }).diagnostics.some((item) => item.code === 'naval-land-uncertain')).toBe(true);
});

test('The real GSHHG regional asset checks its checksum and resolves the Johor Strait and Pulau Ubin', async () => {
  const root = new URL('../../apps/web/public/terrain/singapore-johor-gshhg/', import.meta.url);
  const manifest = datasetManifestSchema.parse(JSON.parse(await readFile(new URL('manifest.json', root), 'utf8')));
  const provider = new RegionalVectorProvider(manifest, async () => {
    const bytes = await readFile(new URL('data.geojson', root));
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  });
  expect((await provider.ensure(manifest.bounds)).failed).toEqual([]);
  expect(provider.sample([103.76, 1.452])?.values.surface).toBe('sea');
  expect(provider.sample([103.76, 1.44])?.values.surface).toBe('land');
  expect(provider.sample([103.76, 1.465])?.values.surface).toBe('land');
  expect(provider.sample([103.96745, 1.41829])?.values.surface).toBe('land');
  const base = terrainSandbox();
  const first: Location = [103.74, 1.452];
  const s = { ...base, military: reposition(base.military, 'tern-force', first) };
  const draft = newOrder(s, 'tern-force');
  const plot = (coordinates: Location) => editWaypoints(draft, [...draft.waypoints, { id: 'target', coordinates }], 'open-water');
  const along = await assessRouteStreamed(s, plot([103.76, 1.452]), { sources: [provider] });
  const across = await assessRouteStreamed(s, plot([103.76, 1.465]), { sources: [provider] });
  expect(along.summary.impassableMeters).toBe(0);
  expect(across.diagnostics.some((item) => item.code === 'naval-detailed-land')).toBe(true);
});

test('Damage applies only configured load and delay rules, and simultaneous limits use campaign instants', () => {
  const s = terrainSandbox();
  const structure = discoverCrossings(s, [], startAt).find((item) => item.name.startsWith('Kestrel Meadow'))!;
  const layer = s.layers.find((item) => item.kind === 'Crossings')!;
  const feature = { ...newFeature(layer.id, structure.name, { type: 'Point', coordinates: structure.point }, {
    condition: 'Operational', crossing: 'bridge', crossingRecord: { bindings: [structure.binding], discovery: 'Documented',
      maximumLoadTonnes: 30, damagedMaximumLoadTonnes: 15, delaySeconds: 90, damagedDelaySeconds: 180 },
  }), id: structure.id };
  const damage = { ...condition(feature.id, 'Operational', time(10)), condition: 'Damaged' as const,
    effectiveFrom: time(10).replace('.000Z', 'Z') };
  const prepared = { ...s, features: [...s.features, feature], infrastructureConditions: [...s.infrastructureConditions, damage] };
  const candidate = discoverCrossings(prepared, [], startAt).find((item) => item.id === structure.id)!;
  expect(crossingState(prepared, candidate, time(9), [{ crossingLoadTonnes: 20 }])).toMatchObject({ status: 'Passable', delaySeconds: 90 });
  expect(crossingState(prepared, candidate, time(10), [{ crossingLoadTonnes: 10 }])).toMatchObject({ status: 'Passable', delaySeconds: 180 });
  expect(crossingState(prepared, candidate, time(10), [{ crossingLoadTonnes: 20 }]).status).toBe('Impassable');
  expect(crossingState(prepared, candidate, time(10), [{}]).reason).toMatch(/must be specified/);
});

test('An inferred crossing at the antimeridian stays on its transportation component', () => {
  const s = newScenario('Date Line crossing'), roads = newLayer('Road', 'Roads'), rivers = newLayer('River', 'Rivers');
  const road = centerline(roads.id, 'Date Line road', [[179.99, 0], [-179.99, 0]]);
  const river = centerline(rivers.id, 'Date Line river', [[180, -0.01], [180, 0.01]]);
  const crossings = discoverCrossings({ ...s, layers: [roads, rivers], features: [road, river] }, [], startAt, [179.98, -0.02, -179.98, 0.02]);
  expect(crossings).toHaveLength(1);
  expect(crossings[0].binding.transportId).toBe(road.id);
  expect(Math.abs(crossings[0].point[0])).toBeCloseTo(180, 6);
});
