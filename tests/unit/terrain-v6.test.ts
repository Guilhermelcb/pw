import { expect, test } from 'vitest';
import { newFeature, newLayer, type Scenario } from '../../packages/domain/model.js';
import { terrainSandbox } from '../../packages/domain/movement/terrain-sandbox.js';
import { editWaypoints, newOrder } from '../../packages/domain/movement/orders.js';
import { pointAt, routeMetrics } from '../../packages/domain/movement/geometry.js';
import { assessRoute, assessRouteStreamed, assessmentState } from '../../packages/domain/terrain/analysis.js';
import type { DatasetManifest } from '../../packages/domain/terrain/schema.js';
import { correctionKey } from '../../packages/domain/terrain/overrides.js';
import { fixtureManifest, fixtureProvider, fixtureTiles } from '../../packages/terrain-data/fixture.js';
import { RasterTileProvider, VectorSurfaceProvider } from '../../packages/terrain-data/provider.js';
import { decodeTile } from '../../packages/terrain-data/raster.js';
import { reposition } from '../../packages/domain/military/operations.js';
import type { Location } from '../../packages/domain/military/positions.js';
import { commitAdvance, executionEnvironment, previewAdvance, startExecution } from '../../packages/domain/movement/execution.js';

const rect = (w: number, s: number, e: number, n: number): Location[] => [[w, s], [e, s], [e, n], [w, n], [w, s]];
const collection = (...geometries: { type: string; coordinates: unknown }[]) => ({ features: geometries.map((geometry) => ({ geometry })) });
const surface = (evidence: DatasetManifest['evidence'], land: ReturnType<typeof collection>, lakes?: ReturnType<typeof collection>, detailedCoastline?: boolean) =>
  new VectorSurfaceProvider({ id: 'review-surface', name: 'Surface fixture', revision: 'v1', kind: 'vector', evidence, detailedCoastline,
    bounds: [-180, -90, 180, 90], provides: ['surface', 'landFraction'], resolutionMeters: 30, sources: [], limitations: [] }, land, lakes);
const polygon = (rings: number[][][]) => ({ type: 'Polygon', coordinates: rings });
function route(start: Location, end: Location, naval = true) {
  const draft = terrainSandbox(), id = naval ? 'tern-force' : 'fern-regiment';
  const s = { ...draft, military: reposition(draft.military, id, start), features: [], layers: [], orders: [] };
  const first = newOrder(s, id);
  const order = editWaypoints(first, [...first.waypoints, { id: 'target', coordinates: end }], naval ? 'open-water' : 'off-road');
  return { s: { ...s, orders: [order] }, order };
}

test('A thin island gets exact interval limits and provisional land only warns', () => {
  const { s, order } = route([0, 0], [0.05, 0]);
  const ridge = collection(polygon([rect(0.021, -0.002, 0.0212, 0.002)]));
  const assessment = assessRoute(s, order, { sources: [surface('Documented', ridge)] });
  const blocks = assessment.diagnostics.filter((row) => row.code === 'naval-land');
  expect(blocks).toHaveLength(1);
  expect(pointAt(order, blocks[0].from!)![0]).toBeCloseTo(0.021, 7);
  expect(pointAt(order, blocks[0].to!)![0]).toBeCloseTo(0.0212, 7);
  expect(assessment.summary.impassableMeters).toBeCloseTo(22.24, 1);
  const modern = assessRoute(s, order, { sources: [surface('Modern baseline', ridge)] });
  expect(modern.diagnostics.filter((row) => row.code === 'naval-land-uncertain')).toHaveLength(1);
  expect(modern.summary.impassableMeters).toBe(0);
});

test('Date Line multipolygons, holes and great-circle bows are checked continuously', () => {
  const seam = route([179.95, 0], [-179.95, 0]);
  const coast = collection({ type: 'MultiPolygon', coordinates: [
    [rect(179.98, -1, -179.98, 1), rect(179.995, -0.1, -179.995, 0.1)],
    [rect(-179.97, -0.1, -179.965, 0.1)],
  ] });
  const ash = assessRoute(seam.s, seam.order, { sources: [surface('Documented', coast)] });
  expect(ash.diagnostics.filter((row) => row.code === 'naval-land')).toHaveLength(3);
  expect(ash.summary.impassableMeters).toBeCloseTo(3891.83, 0);

  const arc = route([-10, 55], [10, 55]);
  const highest = pointAt(arc.order, routeMetrics(arc.order).metres / 2)!;
  expect(highest[1]).toBeGreaterThan(55.3);
  const crossing = collection(polygon([rect(-0.005, highest[1] - 0.004, 0.005, highest[1] + 0.004)]));
  expect(assessRoute(arc.s, arc.order, { sources: [surface('Documented', crossing)] }).summary.impassableMeters).toBeGreaterThan(300);
});

test('Property-specific corrections split thin intervals and can restore a historical channel', () => {
  const { s, order } = route([0, 0], [0.05, 0]);
  const layer = newLayer('Coast correction', 'Terrain corrections');
  const block = surface('Documented', collection(polygon([rect(0.02, -0.1, 0.023, 0.1)])));
  const correction = newFeature(layer.id, 'Documented canal', polygon([rect(0.019, -0.002, 0.024, 0.002)]) as Scenario['features'][number]['geometry'],
    { [correctionKey]: { terrain: { surface: 'inland-water' }, evidence: 'Documented' } });
  const wet = newFeature(layer.id, 'Thin wet area', { type: 'Polygon', coordinates: [rect(0.028, -0.002, 0.0282, 0.002)] },
    { [correctionKey]: { terrain: { landCover: { swamp: 1 }, wetness: 1 }, evidence: 'Documented' } });
  const result = assessRoute({ ...s, layers: [layer], features: [correction, wet] }, order, { sources: [block] });
  expect(result.summary.impassableMeters).toBe(0);
  expect(result.summary.terrainMeters.swamp).toBeCloseTo(22.24, 1);
  expect(result.intervals.some((item) => item.overrides.includes(correction.id))).toBe(true);
});

test('Narrow water polygons flag land routes and a closed documented crossing remains blocked', () => {
  const { s, order } = route([124.1, 17], [124.2, 17], false);
  const lake = collection(polygon([rect(124.137, 16.99, 124.1372, 17.01)]));
  const source = surface('Documented', collection(polygon([rect(124, 16, 125, 18)])), lake);
  expect(assessRoute(s, order, { sources: [source] }).summary.impassableMeters).toBeGreaterThan(20);
  const layer = newLayer('Fictional bridge log', 'Roads');
  const crossings = ['bridge', 'ford', 'ferry', 'causeway'] as const;
  for (const crossing of crossings) {
    const feature = newFeature(layer.id, crossing, { type: 'Point', coordinates: [124.1371, 17] },
      { crossing, condition: 'Destroyed', confidence: 'Documented' });
    const context = { ...s, layers: [layer], features: [feature] };
    const incidental = assessRoute(context, order, { sources: [source] });
    expect(incidental.summary.crossings).toHaveLength(0);
    const explicit = editWaypoints(order, [order.waypoints[0], { id: 'crossing', coordinates: [124.1371, 17], crossingId: feature.id },
      order.waypoints.at(-1)!], 'off-road');
    const assessment = assessRoute(context, explicit, { sources: [source] });
    expect(assessment.summary.crossings).toEqual([expect.objectContaining({ structureId: feature.id, crossing, status: 'Impassable' })]);
    expect(assessment.diagnostics.find((row) => row.code === 'ground-water')?.message).toContain('closed or destroyed');
  }
});

test('Streamed route assessment reads more tiles than the cache can retain', async () => {
  const { s, order } = route([124.03, 16.82], [125.16, 16.82], false);
  const map = fixtureTiles();
  const streamed = new RasterTileProvider(fixtureManifest, async (url) => map.get(url), 1);
  const full = fixtureProvider();
  await full.ensure(fixtureManifest.bounds);
  const result = await assessRouteStreamed(s, order, { sources: [streamed] });
  const warm = assessRoute(s, order, { sources: [full] });
  expect(result.summary.terrainMeters).toEqual(warm.summary.terrainMeters);
  expect(result.summary.unknownMeters).toBe(warm.summary.unknownMeters);
  expect(result.summary.availability).toEqual(warm.summary.availability);
  expect(streamed.stats().cached).toBe(1);
  expect(streamed.sample([124.03, 16.82])?.state).toBe('unloaded');
});

test('PAAT reports corrupt, unsupported, unloaded and retried assets separately', async () => {
  const points: Location[] = [[124.2, 16.6]];
  const map = fixtureTiles();
  let failure: 'corrupt' | 'unsupported' | undefined = 'corrupt';
  const source = new RasterTileProvider(fixtureManifest, async (url) => {
    const contents = map.get(url)!;
    if (failure === 'corrupt') return contents.slice(0, -4);
    const copy = contents.slice(0);
    if (failure === 'unsupported') {
      const bytes = new Uint8Array(copy);
      const at = new TextDecoder().decode(bytes).indexOf('"version":1') + 10;
      bytes[at] = 50;
    }
    return copy;
  }, 2);
  expect(source.sample(points[0])?.state).toBe('unloaded');
  expect((await source.samples(points))[0]?.state).toBe('corrupt');
  failure = 'unsupported';
  expect((await source.samples(points))[0]?.state).toBe('unsupported');
  failure = undefined;
  expect((await source.samples(points))[0]?.state).toBe('available');
  expect(source.availabilityRevision(fixtureManifest.bounds)).toBe('1');
  const raw = [...map.values()][0];
  expect(() => decodeTile(raw.slice(0, -1))).toThrow(/Truncated/);
});

test('Campaign time invalidates only effective conditions and stops a preview at a future boundary', async () => {
  const base = terrainSandbox(), order = base.orders.find((item) => item.name.startsWith('Kestrel road'))!;
  const closedAt = new Date(Date.parse(base.campaignDate) + 3600_000).toISOString();
  const featureId = order.legs[0].trace!.start.featureId;
  const { id } = order;
  const s = { ...base, infrastructureConditions: [...base.infrastructureConditions, {
    id: 'future-closure', featureId, condition: 'Closed' as const, effectiveFrom: closedAt, enabled: true, priority: 0,
    reason: 'Fictional schedule', actor: 'Local', createdAt: base.updatedAt, updatedAt: base.updatedAt, revision: 'test',
  }] };
  const provider = fixtureProvider();
  await provider.ensure(fixtureManifest.bounds);
  const env = { sources: [provider] };
  const assessment = assessRoute(s, order, env);
  expect(assessment.nextEffectiveAt).toBe(closedAt);
  expect(assessmentState(s, order, assessment, { ...env, at: new Date(Date.parse(base.campaignDate) + 1800_000).toISOString() }).state).toBe('Current');
  expect(assessmentState(s, order, assessment, { ...env, at: closedAt }).changed).toContain('conditions');
  const started = { ...s, assessments: [assessment] };
  const { execution } = startExecution(started, id, env);
  const running = { ...started, executions: [execution] };
  const preview = previewAdvance(running, execution.id, 7200, env);
  expect(preview).toMatchObject({ consumedSeconds: 3600, unusedSeconds: 3600 });
  expect(preview.blocked).toContain('Reassess');
  const result = commitAdvance(running, preview, env);
  expect(result.execution.distanceMeters).toBeGreaterThan(0);
  expect(executionEnvironment(result.execution, env, running.campaignDate).at).toBe(closedAt);
  expect(() => previewAdvance({ ...running, military: { ...running.military, records: result.records }, executions: result.executions },
    execution.id, 5, env)).toThrow(/conditions/);
});
