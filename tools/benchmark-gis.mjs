import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { createContext, Script } from 'node:vm';
import { arch, cpus, platform } from 'node:os';

// Run the same embedded domain code used by the standalone editor.
const html = readFileSync(new URL('../dist/Pacific-Atlas.html', import.meta.url), 'utf8');
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]);
const context = createContext({ crypto: globalThis.crypto, structuredClone });
context.window = context;
new Script(scripts[4]).runInContext(context);
new Script(scripts.at(-1).replace("load('apps/web/src/main');", 'globalThis.loadDomain = load;')).runInContext(context);
const { readGeoJSON, toGeoJSON } = context.loadDomain('packages/domain/gis');
const { newScenario, parseScenario } = context.loadDomain('packages/domain/model');

function measure(run) {
  const start = performance.now();
  const value = run();
  return [value, Math.round((performance.now() - start) * 10) / 10];
}

function feature(index) {
  const x = 122 + (index % 350) * 0.025;
  const y = 12 + Math.floor(index / 350) * 0.025;
  const geometry = index % 5 === 0 ? { type: 'Point', coordinates: [x, y] }
    : index % 5 === 1 ? { type: 'Polygon', coordinates: [[[x, y], [x + 0.01, y], [x + 0.01, y + 0.01], [x, y]]] }
      : { type: 'LineString', coordinates: [[x, y], [x + 0.005, y + 0.005], [x + 0.01, y]] };
  return { type: 'Feature', id: `fixture-${index}`, properties: { name: `Fictional survey ${index}` }, geometry };
}

function sample(label, input) {
  const s = newScenario(label);
  globalThis.gc?.();
  const startHeap = process.memoryUsage().heapUsed;
  const [parsed, importMs] = measure(() => readGeoJSON(input, s.layers[0].id));
  s.features = parsed.features;
  const [json, scenarioExportMs] = measure(() => JSON.stringify(s));
  const [, loadMs] = measure(() => parseScenario(JSON.parse(json)));
  const [, legacyEditMs] = measure(() => parseScenario(structuredClone(s)));
  const [, geojsonExportMs] = measure(() => JSON.stringify(toGeoJSON(s.features)));
  const coordinateCount = (value) => typeof value[0] === 'number' ? 1 : value.reduce((sum, part) => sum + coordinateCount(part), 0);
  console.log(JSON.stringify({ label, features: s.features.length, skipped: parsed.errors.length, reviews: parsed.warnings.length,
    types: [...new Set(s.features.map((item) => item.geometry.type))],
    coordinates: s.features.reduce((sum, item) => sum + coordinateCount(item.geometry.coordinates), 0), bytes: Buffer.byteLength(json),
    importMs, loadMs, legacyEditMs, geojsonExportMs, scenarioExportMs,
    heapDeltaMiB: Math.round((process.memoryUsage().heapUsed - startHeap) / 1048576) }));
}

console.log(JSON.stringify({ node: process.version, platform: platform(), arch: arch(), processor: cpus()[0]?.model }));
for (const count of [1000, 10000, 50000]) sample(`${count} fictional features`, { type: 'FeatureCollection', features: Array.from({ length: count }, (_, i) => feature(i)) });
const coordinates = Array.from({ length: 5000 }, (_, index) => [130 + index / 10000, 17 + Math.sin(index / 40) / 100]);
sample('Complex fictional route', { ...feature(0), geometry: { type: 'LineString', coordinates } });
for (const file of process.argv.slice(2)) sample(file, JSON.parse(readFileSync(file, 'utf8')));
