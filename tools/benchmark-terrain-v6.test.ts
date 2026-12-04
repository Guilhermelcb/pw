import { readFile, writeFile } from 'node:fs/promises';
import { cpus, platform } from 'node:os';
import { test, expect } from 'vitest';
import { terrainSandbox } from '../packages/domain/movement/terrain-sandbox.js';
import { assessmentDependencies, assessRoute, assessRouteStreamed } from '../packages/domain/terrain/analysis.js';
import { featureIndex } from '../packages/domain/terrain/route-spatial.js';
import { latestAssessment, previewAdvance, startExecution } from '../packages/domain/movement/execution.js';
import { editWaypoints, newOrder } from '../packages/domain/movement/orders.js';
import { reposition } from '../packages/domain/military/operations.js';
import { newFeature, newLayer, type Scenario } from '../packages/domain/model.js';
import { fixtureManifest, fixtureTiles } from '../packages/terrain-data/fixture.js';
import { RasterTileProvider, VectorSurfaceProvider } from '../packages/terrain-data/provider.js';
import type { DatasetManifest } from '../packages/domain/terrain/schema.js';
import type { VectorCollection } from '../packages/terrain-data/vector.js';
import type { Location } from '../packages/domain/military/positions.js';

const root = new URL('../apps/web/public', import.meta.url);
const read = async <T>(path: string) => JSON.parse(await readFile(new URL(root.href + path), 'utf8')) as T;
const time = async <T>(f: () => T | Promise<T>) => {
  const start = performance.now(), value = await f();
  return { value, ms: Number((performance.now() - start).toFixed(2)) };
};
const bytes = (input: Buffer) => input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength) as ArrayBuffer;
const mb = (number: number) => Math.round(number / 1048576 * 10) / 10;

test('Indexed geometry, bounded route streaming and fictional parallel execution benchmark', async () => {
  const manifest = await read<DatasetManifest>('/terrain/luzon-surface/manifest.json');
  const land = await read<VectorCollection>('/terrain/luzon-surface/data.geojson');
  const vector = await time(() => new VectorSurfaceProvider(manifest, land));
  const layer = newLayer('Synthetic short rivers', 'Rivers');
  const rivers = Array.from({ length: 15000 }, (_, i) => {
    const x = 119.5 + i % 200 / 60, y = 13.5 + Math.floor(i / 200) / 40;
    return newFeature(layer.id, 'Synthetic waterway ' + i, { type: 'LineString', coordinates: [[x, y], [x + .004, y + .01]] });
  });
  const sandbox = terrainSandbox();
  const edges = { ...sandbox, layers: [...sandbox.layers, layer], features: [...sandbox.features, ...rivers] };
  const network = await time(() => featureIndex(edges));
  const orderFor = (scenario: Scenario, id: string, end: Location, mode: string) => {
    const first = newOrder(scenario, id);
    return editWaypoints(first, [...first.waypoints, { id: 'destination', coordinates: end }], mode);
  };
  const naval = { ...edges, military: reposition(edges.military, 'tern-force', [116, 12]) };
  const long = orderFor(naval, 'tern-force', [151, 21], 'open-water');
  const coastal = { ...edges, military: reposition(edges.military, 'tern-force', [119.65, 14.1]) };
  const local = orderFor(coastal, 'tern-force', [122.46, 14.8], 'open-water');
  const ground = { ...edges, military: reposition(edges.military, 'fern-regiment', [121.0, 14.19]) };
  const lake = orderFor(ground, 'fern-regiment', [121.54, 14.19], 'off-road');
  const reports = [];
  for (const [name, scenario, order] of [['long geodesic', naval, long], ['regional coastal', coastal, local], ['ground water', ground, lake]] as const) {
    const measured = await time(() => assessRoute(scenario, order, { sources: [vector.value] }));
    reports.push({ name, metres: measured.value.summary.totalMeters, milliseconds: measured.ms, intervals: measured.value.intervals.length,
      diagnostics: measured.value.diagnostics.length });
  }
  const tiles = fixtureTiles(), order = sandbox.orders.find((item) => item.name.startsWith('Kestrel road'))!;
  let issued = 0;
  const limit = 2;
  const provider = new RasterTileProvider(fixtureManifest, async (url) => { issued++; return tiles.get(url); }, limit);
  const cold = await time(() => assessRouteStreamed(sandbox, order, { sources: [provider] }));
  const coldReads = issued;
  const warm = await time(() => assessRouteStreamed(sandbox, order, { sources: [provider] }));
  expect(warm.value.summary.terrainMeters).toEqual(cold.value.summary.terrainMeters);
  const raster = await read<DatasetManifest>('/terrain/laguna-elevation/manifest.json');
  let fileReads = 0;
  const real = new RasterTileProvider(raster, async (url) => { fileReads++; return bytes(await readFile(new URL(root.href + url))); }, 2);
  const realAssessment = await time(() => assessRouteStreamed(ground, lake, { sources: [real, vector.value] }));
  const prepared = sandbox.orders.filter((item) => ['Kestrel road', 'Tern'].some((name) => item.name.startsWith(name)));
  const largeCache = new RasterTileProvider(fixtureManifest, async (url) => tiles.get(url));
  await largeCache.ensure(fixtureManifest.bounds);
  const env = { sources: [largeCache] };
  const assessing = await time(() => prepared.map((item) => assessRoute(sandbox, item, env)));
  const scenario = { ...sandbox, assessments: assessing.value };
  const moving = { ...scenario, executions: prepared.map((item) => startExecution(scenario, item.id, env).execution) };
  const previews = await time(() => moving.executions.map((item) => previewAdvance(moving, item.id, 3600, env)));
  const result = {
    hardware: { platform: platform(), node: process.version, cpu: cpus()[0]?.model },
    regionalPolygonCount: vector.value.stats().cached, regionalVectorIndexMs: vector.ms, syntheticRiverFeatures: rivers.length, syntheticRiverIndexMs: network.ms,
    vectorRoutes: reports, boundedRaster: { limit, coldMs: cold.ms, warmMs: warm.ms, coldTileLoads: coldReads, warmTileLoads: issued - coldReads },
    realRaster: { limit: 2, fileReads, assessmentMsWithDisk: realAssessment.ms }, twoFormations: {
      assessmentMs: assessing.ms, previewMs: previews.ms, positiveDistance: previews.value.every((item) => item.travelledMeters > 0),
      activeAssessments: prepared.filter((item) => latestAssessment(scenario, item.id)?.dependencies.rules === assessmentDependencies(scenario, item, env).rules).length },
    processPeakRssMiB: mb(process.resourceUsage().maxRSS * 1024),
  };
  console.log(JSON.stringify(result, null, 2));
  if (process.env.BENCH_OUT) await writeFile(process.env.BENCH_OUT, JSON.stringify(result, null, 2));
}, 90000);
