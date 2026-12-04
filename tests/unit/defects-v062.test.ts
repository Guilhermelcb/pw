import { beforeAll, expect, test } from 'vitest';
import { newFeature, newLayer, newScenario, type Feature, type Scenario } from '../../packages/domain/model.js';
import type { Location } from '../../packages/domain/military/positions.js';
import { discoverCrossings } from '../../packages/domain/movement/crossings.js';
import { cancelExecution, commitAdvance, previewAdvance, startExecution } from '../../packages/domain/movement/execution.js';
import { getComponent, infrastructureIndex } from '../../packages/domain/movement/infrastructure.js';
import { captureTrace, editWaypoints, newOrder, saveOrder } from '../../packages/domain/movement/orders.js';
import type { InfrastructureReference, MovementOrder } from '../../packages/domain/movement/schema.js';
import { terrainSandbox } from '../../packages/domain/movement/terrain-sandbox.js';
import { assessRoute } from '../../packages/domain/terrain/analysis.js';
import { datasetManifestSchema } from '../../packages/domain/terrain/schema.js';
import { fixtureProvider } from '../../packages/terrain-data/fixture.js';
import { VectorSurfaceProvider } from '../../packages/terrain-data/vector.js';

const startAt = '1941-12-08T00:00:00.000Z';
const line = (layer: string, name: string, coordinates: Location[]) => newFeature(layer, name, { type: 'LineString', coordinates }, {});
const box = (w: number, s: number, e: number, n: number): Location[] => [[w, s], [e, s], [e, n], [w, n], [w, s]];
const provider = fixtureProvider();
const env = { sources: [provider] };
beforeAll(async () => { await provider.ensure(provider.manifest.bounds); });

test('A river met where two connected roads or railways join is detected once', () => {
  const s = newScenario('Joined roads'), roads = newLayer('Roads', 'Roads'), rail = newLayer('Rail', 'Railways'), rivers = newLayer('Rivers', 'Rivers');
  const west = line(roads.id, 'West road', [[-0.02, 0], [0, 0]]);
  const east = line(roads.id, 'East road', [[0, 0], [0.02, 0]]);
  const deadEnd = line(roads.id, 'Dead end', [[-0.02, 0.01], [0, 0.01]]);
  const railA = line(rail.id, 'Rail A', [[-0.02, -0.01], [0, -0.01]]), railB = line(rail.id, 'Rail B', [[0.02, -0.01], [0, -0.01]]);
  const river = line(rivers.id, 'River', [[0, -0.05], [0, 0.05]]);
  const scenario = { ...s, layers: [roads, rail, rivers], features: [west, east, deadEnd, railA, railB, river] };
  const found = discoverCrossings(scenario, [], startAt);
  expect(found.map((item) => item.kind).sort()).toEqual(['Railways', 'Roads']);
  expect(found.some((item) => item.binding.transportId === deadEnd.id)).toBe(false);
  const owner = [west.id, east.id].sort()[0];
  expect(found.find((item) => item.kind === 'Roads')!.binding.transportId).toBe(owner);
  // Roads meeting inside a mapped river area.
  const area = newFeature(rivers.id, 'River area', { type: 'Polygon', coordinates: [box(-0.0003, -0.05, 0.0003, 0.05)] }, {});
  const inArea = discoverCrossings({ ...scenario, features: [west, east, area] }, [], startAt);
  expect(inArea).toHaveLength(1);
  expect(inArea[0].width).toBeCloseTo(66.8, 0);
});

test('Authored and imported hydrography of the same river yield one inferred bridge', () => {
  const s = newScenario('Duplicate hydrography'), roads = newLayer('Roads', 'Roads'), rivers = newLayer('Rivers', 'Rivers');
  const road = line(roads.id, 'Road', [[-0.02, 0], [0.02, 0]]);
  const authored = line(rivers.id, 'Authored river', [[0, -0.05], [0, 0.05]]);
  const manifest = datasetManifestSchema.parse({ id: 'imported-hydrography', name: 'Imported hydrography fixture', revision: '1', kind: 'vector',
    evidence: 'Modern baseline', bounds: [-1, -1, 1, 1], provides: ['surface'], resolutionMeters: 30 });
  const source = new VectorSurfaceProvider(manifest, { features: [
    { properties: { name: 'Imported river' }, geometry: { type: 'LineString', coordinates: [[0.0001, -0.05], [0.0001, 0.05]] } },
    { properties: { name: 'Distant imported river' }, geometry: { type: 'LineString', coordinates: [[0.01, -0.05], [0.01, 0.05]] } }] });
  const both = discoverCrossings({ ...s, layers: [roads, rivers], features: [road, authored] }, [source], startAt);
  expect(both.map((item) => item.waterName)).toEqual(['Authored river', 'Distant imported river']);
  const imported = discoverCrossings({ ...s, layers: [roads, rivers], features: [road] }, [source], startAt);
  expect(imported.map((item) => item.waterName)).toEqual(['Imported river', 'Distant imported river']);
});

function snappedOrder(s: Scenario, subject: string, name: string, feature: Feature, from: [number, number], to: [number, number], start: Location, end: Location) {
  const index = infrastructureIndex(s.features, s.layers);
  const ref = (segment: number, fraction: number): InfrastructureReference => {
    const position = { featureId: feature.id, component: 0, segment, fraction, revision: '' };
    return { ...position, revision: getComponent(index, position)!.revision };
  };
  const draft = newOrder(s, subject);
  let order: MovementOrder = editWaypoints({ ...draft, name }, [{ ...draft.waypoints[0], coordinates: start, infrastructure: ref(...from) },
    { id: crypto.randomUUID(), coordinates: end, infrastructure: ref(...to) }], 'railway');
  order = captureTrace(s, order, order.legs[0].id);
  return saveOrder(s, order, 'Draft');
}
function run(s: Scenario, order: MovementOrder) {
  const assessed = { ...s, orders: [...s.orders.filter((item) => item.id !== order.id), order],
    assessments: [...s.assessments.filter((item) => item.orderId !== order.id), assessRoute({ ...s, orders: [...s.orders, order] }, order, env)] };
  const { execution } = startExecution(assessed, order.id, env);
  return { s: { ...assessed, executions: [...assessed.executions, execution] }, id: execution.id };
}
function advance(s: Scenario, id: string, seconds: number) {
  const preview = previewAdvance(s, id, seconds, env);
  const result = commitAdvance(s, preview, env);
  return { preview, s: { ...s, executions: result.executions, military: { ...s.military, records: result.records } } };
}

test('Rail transportation continues aboard onto a connected railway component and an interrupted loading keeps its remaining time', () => {
  const base = terrainSandbox();
  const railLayer = base.layers.find((item) => item.kind === 'Railways')!;
  const branch = line(railLayer.id, 'Fictional Kestrel East Branch', [[124.45, 16.85], [124.55, 16.8]]);
  const s = { ...base, features: [...base.features, { ...branch, properties: { condition: 'Operational', classification: 'Metre gauge' } }] };
  const first = run(s, s.orders.find((item) => item.name === 'Lark railway leg 1')!);
  const arrived = advance(first.s, first.id, 30000);
  expect(arrived.preview.next).toMatchObject({ status: 'Completed', railState: { phase: 'Aboard' } });
  const onward = snappedOrder(arrived.s, 'lark-company', 'Lark east branch', branch, [0, 0], [0, 1], [124.45, 16.85], [124.55, 16.8]);
  const assessment = assessRoute({ ...arrived.s, orders: [...arrived.s.orders, onward] }, onward, env);
  expect(assessment.transitions.map((item) => [item.action, item.at])).toEqual([['Unload rail', expect.any(Number)]]);
  expect(assessment.transitions[0].at).toBeGreaterThan(0);

  // Interrupted loading: 30 minutes of a two-hour load, then cancellation. The repeated order needs only the rest.
  const again = run(s, s.orders.find((item) => item.name === 'Lark railway leg 1')!);
  const loading = advance(again.s, again.id, 1800);
  const cancelled = { ...loading.s, executions: cancelExecution(loading.s, again.id, 'Fictional interruption').executions };
  expect(cancelled.executions[0]).toMatchObject({ status: 'Cancelled', railState: { phase: 'Loading' }, transition: { remainingSeconds: 5400 } });
  const original = cancelled.orders.find((item) => item.name === 'Lark railway leg 1')!;
  const retry = saveOrder(cancelled, { ...original, id: crypto.randomUUID(), name: 'Lark railway leg 1 (resumed)', snapshot: undefined }, 'Draft');
  const resumed = assessRoute({ ...cancelled, orders: [...cancelled.orders, retry] }, retry, env);
  expect(resumed.transitions[0]).toMatchObject({ action: 'Load rail', at: 0, seconds: 5400 });
});
