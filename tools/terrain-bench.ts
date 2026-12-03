// Shared terrain and execution benchmark (FICTIONAL formation and route; real pilot tiles) used by tools/benchmark-terrain.test.ts and tools/benchmark-terrain-browser.mjs.
import { terrainSandbox } from '../packages/domain/movement/terrain-sandbox.js';
import { editWaypoints, newOrder, refreshOrder, saveOrder } from '../packages/domain/movement/orders.js';
import { recordMetadata } from '../packages/domain/military/schema.js';
import { parseScenario, type Scenario } from '../packages/domain/model.js';
import { RasterTileProvider } from '../packages/terrain-data/provider.js';
import { fixtureProvider } from '../packages/terrain-data/fixture.js';
import { datasetManifestSchema } from '../packages/domain/terrain/schema.js';
import { sampleMany, sampleTerrain } from '../packages/domain/terrain/sampling.js';
import { overrideIndex, overridesAt } from '../packages/domain/terrain/overrides.js';
import { assessRoute } from '../packages/domain/terrain/analysis.js';
import { commitAdvance, previewAdvance, startExecution } from '../packages/domain/movement/execution.js';
import { LocalRepository } from '../packages/persistence/repository.js';
import type { Location } from '../packages/domain/military/positions.js';

/** The sandbox plus a large fictional formation attached to Kestrel Division and a long fictional off-road route. */
export function largeScenario(attached: number) {
  const base = terrainSandbox();
  const extra = Array.from({ length: attached }, (_, i) => ({ ...recordMetadata('create'), kind: 'ground', id: 'bench-' + i, name: 'Bench company ' + i,
    factionId: 'kestrel', parentId: 'kestrel-division', echelon: 'Company', mobilityProfileId: 'demo-foot',
    position: { mode: 'formation-relative', formationId: 'kestrel-division', frame: 'geographic', offsetMeters: { east: (i % 40) * 150 - 3000, north: Math.floor(i / 40) * 150 - 1500 } } }));
  // The long route replaces Heron's sandbox order so the two Ready orders do not overlap.
  const grown = { ...parseScenario({ ...base, military: { ...base.military, records: [...base.military.records, ...extra] } }), orders: [] } as Scenario;
  // Refresh participant snapshots after adding the fictional companies, as a planner would.
  const kept = base.orders.filter((order) => order.subjectId !== 'heron-division')
    .map((order) => order.status === 'Ready' ? saveOrder(grown, refreshOrder(grown, order), 'Ready') : order);
  const s = { ...grown, orders: kept } as Scenario;
  const draft = newOrder(s, 'heron-division');
  const points: Location[] = Array.from({ length: 60 }, (_, i) => [124.12 + i * 0.019, 16.9 + 0.12 * Math.sin(i / 3)]);
  const long = saveOrder(s, editWaypoints({ ...draft, name: 'Benchmark long off-road route' },
    [draft.waypoints[0], ...points.slice(1).map((coordinates) => ({ id: crypto.randomUUID(), coordinates }))], 'off-road'), 'Ready');
  return { ...s, orders: [...kept, long], journal: base.journal } as Scenario;
}

const ms = (value: number) => Math.round(value * 1000) / 1000;
function median(values: number[]) { const s = [...values].sort((a, b) => a - b); return ms(s[Math.floor(s.length / 2)]); }
function repeat(n: number, fn: () => unknown) {
  const times: number[] = [];
  for (let i = 0; i < n; i++) { const start = performance.now(); fn(); times.push(performance.now() - start); }
  return { medianMs: median(times), runs: n };
}
async function repeatAsync(n: number, fn: () => Promise<unknown>) {
  const times: number[] = [];
  for (let i = 0; i < n; i++) { const start = performance.now(); await fn(); times.push(performance.now() - start); }
  return { medianMs: median(times), runs: n };
}
const grid = (bounds: [number, number, number, number], columns: number, rows: number): Location[] =>
  Array.from({ length: columns * rows }, (_, i) => [bounds[0] + (bounds[2] - bounds[0]) * ((i % columns) + 0.5) / columns,
    bounds[1] + (bounds[3] - bounds[1]) * (Math.floor(i / columns) + 0.5) / rows]);

export type BenchIO = { readJson: (path: string) => Promise<unknown>; readTile: (url: string) => Promise<ArrayBuffer | undefined> };
/** Runs every measurement with the same code in Node (fake IndexedDB) and in a real browser (IndexedDB, fetch). */
export async function measure({ readJson, readTile }: BenchIO) {
  const result: Record<string, unknown> = {};
  // Real pilot dataset: initialization, cold tile loading, warm (cached) ensure, sampling.
  const manifestJson = await readJson('/terrain/singapore-johor-pilot/manifest.json');
  let start = performance.now();
  const manifest = datasetManifestSchema.parse(manifestJson);
  let reads = 0;
  const loader = async (url: string) => { reads++; return readTile(url); };
  const pilot = new RasterTileProvider(manifest, loader);
  const init = ms(performance.now() - start);
  start = performance.now();
  const cold = await pilot.ensure(manifest.bounds);
  const coldMs = ms(performance.now() - start);
  const readsAfterCold = reads;
  const warm = await repeatAsync(20, () => pilot.ensure(manifest.bounds));
  const pilotPoints = grid(manifest.bounds, 100, 100);
  const pilotContext = { sources: [pilot] };
  const before = pilot.stats();
  const point = repeat(2000, () => sampleTerrain([103.776, 1.355], pilotContext));
  const batch = repeat(10, () => sampleMany(pilotPoints, pilotContext));
  const after = pilot.stats();
  result.pilotDataset = { initializationMs: init, tiles: cold.requested, coldLoadAllTilesMs: coldMs, tileReadsCold: readsAfterCold,
    warmEnsureAllTiles: warm, tileReadsWarm: reads - readsAfterCold, pointSample: point, batchSample10000Points: batch,
    cacheDuringSampling: { hits: after.hits - before.hits, misses: after.misses - before.misses } };

  // Small cache: eviction behaviour under a cache limit smaller than the dataset (cold misses each time).
  const small = new RasterTileProvider(manifest, loader, 4);
  start = performance.now();
  await small.ensure(manifest.bounds);
  const ensureSmall = ms(performance.now() - start);
  sampleMany(pilotPoints, { sources: [small] });
  // Points outside the four retained tiles report notLoaded (a miss) rather than reading files synchronously.
  result.pilotSmallCache = { limit: 4, ensureAllTilesMs: ensureSmall, afterBatchSample10000Points: small.stats() };

  // Fictional fixture with overrides.
  const fixture = fixtureProvider();
  start = performance.now();
  await fixture.ensure(fixture.manifest.bounds);
  const fixtureLoadMs = ms(performance.now() - start);
  const sandbox = largeScenario(500);
  start = performance.now();
  const index = overrideIndex(sandbox.features, sandbox.layers);
  const indexMs = ms(performance.now() - start);
  const fixturePoints = grid(fixture.manifest.bounds, 100, 100);
  const context = { sources: [fixture], overrides: index, at: sandbox.campaignDate };
  result.fixture = { generateAndLoadAllTilesMs: fixtureLoadMs, overrideIndexBuildMs: indexMs, overrides: index.all.length,
    overrideLookup10000Points: repeat(10, () => { for (const p of fixturePoints) overridesAt(index, p, sandbox.campaignDate); }),
    batchSampleWithOverrides10000Points: repeat(10, () => sampleMany(fixturePoints, context)) };

  // Route assessment.
  const env = { sources: [fixture] };
  const long = sandbox.orders.find((order) => order.name === 'Benchmark long off-road route')!;
  const kestrel = sandbox.orders.find((order) => order.name.startsWith('Kestrel road'))!;
  const assessment = assessRoute(sandbox, long, env);
  result.assessment = {
    longRoute: { waypoints: long.waypoints.length, kilometres: Math.round(assessment.summary.totalMeters / 10) / 100, feasibility: assessment.summary.feasibility, intervals: assessment.intervals.length,
      ...repeat(10, () => assessRoute(sandbox, long, env)) },
    kestrelRoadRouteWith518Records: repeat(20, () => assessRoute(sandbox, kestrel, env)),
    kestrelRoadRouteSandboxOnly: (() => { const plain = terrainSandbox(), order = plain.orders.find((item) => item.name.startsWith('Kestrel road'))!;
      return repeat(20, () => assessRoute(plain, order, env)); })(),
  };

  // Execution with a large formation (Kestrel Division plus 500 fictional attached companies).
  const assessed = { ...sandbox, assessments: [assessRoute(sandbox, kestrel, env)] };
  const started = startExecution(assessed, kestrel.id, env);
  let s: Scenario = { ...assessed, executions: [started.execution], journal: [...assessed.journal, started.event] };
  const executionId = started.execution.id;
  const preview = repeat(20, () => previewAdvance(s, executionId, 1800, env));
  const commit = repeat(20, () => commitAdvance(s, previewAdvance(s, executionId, 1800, env), env));
  const advances: number[] = [];
  for (let i = 0; i < 20; i++) {
    const t = performance.now();
    const next = commitAdvance(s, previewAdvance(s, executionId, 900, env), env);
    s = { ...s, executions: next.executions, military: { ...s.military, records: next.records }, journal: [...s.journal, next.event] };
    advances.push(performance.now() - t);
  }
  const single = terrainSandbox(), gannet = single.orders.find((order) => order.name === 'Gannet patrol')!;
  const navalEnv = { sources: [fixture], requestedKnots: 14 };
  const singleAssessed = { ...single, assessments: [assessRoute(single, gannet, navalEnv)] };
  const singleStart = startExecution(singleAssessed, gannet.id, navalEnv);
  const singleScenario = { ...singleAssessed, executions: [singleStart.execution] };
  result.execution = {
    formationRecords: s.military.records.length,
    largeFormationPreview: preview, largeFormationPreviewAndCommit: commit,
    repeatedAdvances: { count: advances.length, medianMs: median(advances), totalMs: ms(advances.reduce((a, b) => a + b, 0)) },
    singleUnitPreview: repeat(50, () => previewAdvance(singleScenario, singleStart.execution.id, 1800, navalEnv)),
    journalEvents: s.journal.length,
  };

  // Persistence and portability.
  const repo = new LocalRepository('bench-' + crypto.randomUUID());
  try {
    start = performance.now();
    await repo.save(s, null);
    const firstSave = ms(performance.now() - start);
    const next = commitAdvance(s, previewAdvance(s, executionId, 900, env), env);
    const after = { ...s, executions: next.executions, military: { ...s.military, records: next.records }, journal: [...s.journal, next.event],
      updatedAt: new Date(Date.parse(s.updatedAt) + 1).toISOString() };
    start = performance.now();
    await repo.save(after, s.updatedAt, s);
    const commitSave = ms(performance.now() - start);
    start = performance.now();
    await repo.get(s.id);
    const load = ms(performance.now() - start);
    const json = JSON.stringify(after);
    result.persistence = { firstSaveMs: firstSave, granularAdvanceSaveMs: commitSave, loadMs: load, exportBytes: json.length,
      export: repeat(10, () => JSON.stringify(after)), importParse: repeat(10, () => parseScenario(JSON.parse(json))) };
  } finally { await repo.delete(); }

  return result;
}
