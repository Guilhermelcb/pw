import { newFeature, newLayer, newScenario, type Scenario } from '../packages/domain/model.js';
import { discoverCrossings, discoverCrossingsInView } from '../packages/domain/movement/crossings.js';
import { executionReservations } from '../packages/domain/movement/reservations.js';
import { editWaypoints, newOrder } from '../packages/domain/movement/orders.js';
import { terrainSandbox } from '../packages/domain/movement/terrain-sandbox.js';
import { reposition } from '../packages/domain/military/operations.js';
import type { Location } from '../packages/domain/military/positions.js';
import { assessRoute, assessmentState } from '../packages/domain/terrain/analysis.js';
import { datasetManifestSchema } from '../packages/domain/terrain/schema.js';
import { VectorSurfaceProvider, type VectorCollection } from '../packages/terrain-data/vector.js';
import type { Bounds, TerrainSource } from '../packages/terrain-data/provider.js';

const measure = async <T>(task: () => T | Promise<T>) => {
  const start = performance.now(), result = await task();
  return { result, ms: Math.round((performance.now() - start) * 100) / 100 };
};
const median = async (task: () => unknown, repeats = 5) => {
  const samples = [];
  for (let i = 0; i < repeats; i++) samples.push((await measure(task)).ms);
  return samples.sort((a, b) => a - b)[Math.floor(samples.length / 2)];
};

export async function movementV061Benchmark(asset: (path: string) => Promise<unknown>, persist?: (scenario: Scenario) => Promise<unknown>) {
  const demonstration = terrainSandbox(), date = demonstration.campaignDate;
  const roads = newLayer('Benchmark roads', 'Roads'), rivers = newLayer('Benchmark rivers', 'Rivers');
  const count = 3600;
  const coordinates = Array.from({ length: count }, (_, i) => [5 + i % 120 * 0.01, 5 + Math.floor(i / 120) * 0.01]);
  const roadFeatures = coordinates.map(([x, y], index) => newFeature(roads.id, 'Road ' + index,
    { type: 'LineString', coordinates: [[x - 0.003, y], [x + 0.003, y]] }, { condition: 'Operational' }));
  const riverFeatures = coordinates.map(([x, y], index) => newFeature(rivers.id, 'River ' + index,
    { type: 'LineString', coordinates: [[x, y - 0.003], [x, y + 0.003]] }));
  const network = { ...newScenario('Crossing benchmark'), layers: [roads, rivers], features: [...roadFeatures, ...riverFeatures] };
  const whole: Bounds = [4.9, 4.9, 6.3, 5.4], slice: Bounds = [4.99, 4.99, 5.21, 5.07];
  const indexing = await measure(() => discoverCrossings(network, [], date, [0, 0, 0.1, 0.1]));
  const cold = await measure(() => discoverCrossings(network, [], date, whole));
  const warmMs = await median(() => discoverCrossings(network, [], date, whole));
  const query = await measure(() => discoverCrossings(network, [], date, slice));
  const [east, north] = coordinates[0], changed = { ...roadFeatures[0], geometry: {
    type: 'LineString' as const, coordinates: [[east - .003, north + .0001], [east + .003, north + .0001]],
  } };
  const edited = { ...network, features: [changed, ...network.features.slice(1)] };
  const incremental = await measure(() => discoverCrossings(edited, [], date, slice));
  const recalc = await measure(() => discoverCrossings(edited, [], date, whole));
  const persistenceMs = persist ? (await measure(() => persist(network))).ms : undefined;

  const newNetwork = { ...network, id: crypto.randomUUID(), features: structuredClone(network.features) };
  let last = performance.now(), maxDelayMs = 0, yields = 0;
  const tick = setInterval(() => {
    const time = performance.now();
    maxDelayMs = Math.max(time - last, maxDelayMs); last = time; yields++;
  }, 4);
  let responsive;
  try { responsive = await measure(() => discoverCrossingsInView(newNetwork, [], date, whole)); }
  finally { clearInterval(tick); }

  const order = demonstration.orders.find((item) => item.name.startsWith('Kestrel road'))!;
  const env = { sources: [] as TerrainSource[] };
  const assessed = await measure(() => assessRoute(demonstration, order, env));
  const bridge = assessed.result.summary.crossings[0].structureId!;
  const closed = { ...demonstration, infrastructureConditions: [...demonstration.infrastructureConditions, {
    id: 'bench-destroyed', featureId: bridge, condition: 'Destroyed' as const, effectiveFrom: date, reason: 'Benchmark',
    actor: 'Benchmark', createdAt: date, updatedAt: date, revision: 'bench-destroyed', enabled: true, priority: 0,
  }] };
  const invalidation = await measure(() => assessmentState(closed, order, assessed.result, env));
  const reassessment = await measure(() => assessRoute(closed, order, env));

  const regional = '/terrain/singapore-johor-gshhg/';
  const manifest = datasetManifestSchema.parse(await asset(regional + 'manifest.json'));
  const vectors = await asset(regional + 'data.geojson') as VectorCollection;
  const shoreline = await measure(() => new VectorSurfaceProvider(manifest, vectors));
  const naval = (start: Location, end: Location) => {
    const s = { ...demonstration, military: reposition(demonstration.military, 'tern-force', start) };
    const draft = newOrder(s, 'tern-force'), plot = editWaypoints(draft, [...draft.waypoints, { id: 'target', coordinates: end }], 'open-water');
    return { s, plot };
  };
  const routeResults = [];
  for (const [name, start, end] of [
    ['Long geodesic through the regional footprint', [100, 1.32], [109, 1.42]],
    ['Dense island region', [103.46, 1.16], [104.14, 1.41]],
  ] as [string, Location, Location][]) {
    const { s, plot } = naval(start, end);
    const route = await measure(() => assessRoute(s, plot, { sources: [shoreline.result] }));
    routeResults.push({ name, distanceKm: Math.round(route.result.summary.totalMeters / 1000), ms: route.ms,
      impassableMeters: Math.round(route.result.summary.impassableMeters), diagnostics: route.result.diagnostics.length });
  }

  const record = demonstration.military.records.find((item) => item.id === 'lark-company')!;
  const roots = Array.from({ length: 64 }, (_, i) => ({ ...record, id: 'benchmark-root-' + i, name: 'Benchmark root ' + i }));
  const military = { ...demonstration.military, records: [...demonstration.military.records, ...roots] };
  const reservations = roots.map((item) => ({ id: item.id, orderId: item.id, subjectId: item.id, participantIds: [item.id], status: 'Active' as const }));
  const reservationMs = await median(() => executionReservations(military, reservations));
  return {
    network: { roads: count, rivers: count, entries: cold.result.length, indexingMs: indexing.ms, coldMs: cold.ms, warmMedianMs: warmMs,
      queryEntries: query.result.length, indexedQueryMs: query.ms, localEditAndQueryMs: incremental.ms, fullQueryAfterLocalEditMs: recalc.ms, persistenceMs,
      cooperativeDiscovery: { entries: responsive.result.length, ms: responsive.ms, ticks: yields, maxTimerGapMs: Math.round(maxDelayMs * 100) / 100 } },
    dependencies: { routeAssessmentMs: assessed.ms, destroyedBridgeInvalidationMs: invalidation.ms, changed: invalidation.result.changed,
      reassessmentMs: reassessment.ms, feasibility: reassessment.result.summary.feasibility },
    coastline: { polygonCount: shoreline.result.stats().cached, indexMs: shoreline.ms, routes: routeResults },
    reservations: { executions: roots.length, medianMs: reservationMs },
  };
}
