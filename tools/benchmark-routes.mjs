import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { readFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { performance } from 'node:perf_hooks';
import { Script, createContext } from 'node:vm';

const standalone = new URL('../dist/Pacific-Atlas.html', import.meta.url);
const scripts = [...readFileSync(standalone, 'utf8').matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]);
const vm = createContext({ crypto: globalThis.crypto, structuredClone, Dexie });
vm.window = vm;
new Script(scripts[4]).runInContext(vm);
new Script(scripts.at(-1).replace("load('apps/web/src/main');", 'globalThis.loadModule=load;')).runInContext(vm);
const { movementSandbox } = vm.loadModule('packages/domain/movement/sandbox');
const { parseScenario, newFeature } = vm.loadModule('packages/domain/model');
const { LocalRepository } = vm.loadModule('packages/persistence/repository');
const { describeSubject } = vm.loadModule('packages/domain/movement/subjects');
const { infrastructureIndex, snapCandidates, getComponent, traceBetween } = vm.loadModule('packages/domain/movement/infrastructure');
const { routeMetrics, atDistance } = vm.loadModule('packages/domain/movement/geometry');
const { editWaypoints, validateOrder } = vm.loadModule('packages/domain/movement/orders');
const { orderEvent } = vm.loadModule('packages/domain/movement/history');
const elapsed = (start) => Math.round((performance.now() - start) * 100) / 100;
const timed = (metrics, key, fn) => {
  const start = performance.now(), value = fn();
  metrics[key] = elapsed(start);
  return value;
};
function fixture(entities, count) {
  const demo = movementSandbox(), template = demo.military.records.find((item) => item.id === 'juniper-regiment');
  const records = Array.from({ length: entities }, (_, i) => ({
    ...template, id: 'bench-ground-' + String(i).padStart(5, '0'), name: 'Bench unit ' + i, parentId: i % 10 ? undefined : 'sundial',
    position: i % 10 ? { mode: 'independent', coordinates: [120 + i % 150 / 15, 15 + i % 91 / 17] } :
      { mode: 'formation-relative', formationId: 'sundial', offsetMeters: { east: i + 100, north: i } },
  }));
  const roads = demo.layers.find((item) => item.name === 'Fictional survey roads');
  const source = newFeature(roads.id, 'Benchmark continuous road', { type: 'LineString', coordinates:
    Array.from({ length: 501 }, (_, i) => [124 + i * 0.001, 17 + (i % 8 - (i % 8 > 4 ? 8 : 0)) * 0.0003]) });
  const features = Array.from({ length: count }, (_, i) => {
    const x = 119 + (i % 250) * 0.032, y = 14 + Math.floor(i / 250) * 0.026;
    return newFeature(roads.id, 'Fictional road ' + i,
      { type: 'LineString', coordinates: [[x, y], [x + 0.009, y + 0.01], [x + 0.014, y + 0.012]] });
  });
  return { scenario: parseScenario({ ...demo, name: 'Movement bench ' + entities, features: [...demo.features, ...features, source],
    military: { ...demo.military, records: [...demo.military.records, ...records] } }), source };
}

async function browserTiming(browser, scenario, json) {
  const context = await browser.newContext({ offline: true, viewport: { width: 1400, height: 900 } });
  try {
    const page = await context.newPage();
    await page.goto(standalone.href);
    await page.getByText('Saved locally', { exact: true }).waitFor();
    const dialog = page.getByRole('dialog');
    await page.getByRole('button', { name: 'Import', exact: true }).click();
    let start = performance.now();
    await dialog.getByLabel('Import file').setInputFiles({ name: 'movement-bench.json', mimeType: 'application/json', buffer: Buffer.from(json) });
    await dialog.getByText(/Scenario file/).waitFor({ timeout: 60000 });
    const preview = elapsed(start);
    start = performance.now();
    await dialog.getByRole('button', { name: 'Import', exact: true }).click();
    await page.getByRole('button', { name: scenario.name, exact: true }).waitFor({ timeout: 60000 });
    await page.getByText('Saved locally', { exact: true }).waitFor({ timeout: 60000 });
    const importAndSave = elapsed(start);
    await page.getByRole('button', { name: 'Movement orders', exact: true }).click();
    await dialog.getByLabel('Search movement orders').fill('Benchmark route');
    start = performance.now();
    await dialog.getByRole('button', { name: /^Benchmark route/ }).click();
    const panel = page.getByRole('region', { name: 'Movement order inspector' });
    await panel.getByRole('button', { name: 'Edit route', exact: true }).click();
    const canvas = page.locator('canvas.maplibregl-canvas');
    await canvas.screenshot({ timeout: 20000 });
    const routeEditorAndCanvas = elapsed(start);
    start = performance.now();
    await panel.getByRole('button', { name: 'Plot on map', exact: true }).click();
    const box = await canvas.boundingBox();
    await page.mouse.move(box.x + box.width * 0.62, box.y + box.height * 0.46, { steps: 6 });
    await canvas.screenshot({ timeout: 20000 });
    const pointerPreviewAndCanvas = elapsed(start);
    await panel.getByRole('button', { name: 'Pause map plotting', exact: true }).click();
    await panel.getByRole('button', { name: /^2 · / }).click();
    const longitude = panel.getByLabel('Waypoint longitude', { exact: true });
    const previous = await longitude.inputValue();
    await page.waitForTimeout(650); // Wait for the map's camera animation before timing the drag.
    const center = await canvas.boundingBox();
    const x = center.x + center.width / 2, y = center.y + center.height / 2;
    start = performance.now();
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 30, y + 20, { steps: 8 });
    await page.mouse.up();
    await canvas.screenshot({ timeout: 20000 });
    if (await longitude.inputValue() === previous) throw Error('The benchmark drag did not move the selected waypoint.');
    return { preview, importAndSave, routeEditorAndCanvas, pointerPreviewAndCanvas, dragAndCanvas: elapsed(start) };
  } finally { await context.close(); }
}

const browser = process.argv.includes('--browser') ? await (await import('@playwright/test')).chromium.launch({
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
}) : undefined;
console.log(JSON.stringify({ cpu: cpus()[0]?.model, node: process.version, platform: process.platform,
  arch: process.arch, chromium: browser?.version(), browserConditions: '1400x900, headless software WebGL, offline' }));
try {
  for (const [entities, features] of [[100, 1000], [1000, 10000], [5000, 50000]]) {
    const { scenario, source } = fixture(entities, features);
    const metrics = {};
    const index = timed(metrics, 'index', () => infrastructureIndex(scenario.features, scenario.layers));
    const from = { featureId: source.id, component: 0, segment: 0, fraction: 0, revision: '' };
    from.revision = getComponent(index, from).revision;
    const end = { ...from, segment: 499, fraction: 1 };
    const vertices = timed(metrics, 'trace', () => traceBetween(index, from, end));
    timed(metrics, 'snap100', () => {
      const project = ([x, y]) => ({ x: (x - 124.25) * 2000, y: (y - 17) * 2000 });
      for (let i = 0; i < 100; i++) snapCandidates(index, { x: i - 50, y: 0 }, project, { tolerance: 12, kinds: new Set(['Roads']),
        bounds: { west: 124.17, east: 124.33, south: 16.98, north: 17.02 }, origin: [124.25, 17] });
    });
    timed(metrics, 'subject', () => describeSubject(scenario.military.records, 'sundial'));
    const base = scenario.orders[2];
    const order = editWaypoints({ ...base, id: crypto.randomUUID(), name: 'Benchmark route', snapshot: undefined },
      [base.waypoints[0], ...vertices.filter((_, i) => i > 0 && i % 10 === 0).map((coordinates) => ({ id: crypto.randomUUID(), coordinates }))], 'off-road');
    order.legs[0] = { ...order.legs[0], mode: 'road', vertices: vertices.slice(0, 11), trace: { start: from, end: { ...from, segment: 9, fraction: 1 } } };
    scenario.orders = [...scenario.orders, order];
    const length = timed(metrics, 'distance', () => routeMetrics(order).metres);
    timed(metrics, 'interpolate1000', () => { for (let i = 0; i < 1000; i++) atDistance(order, i * length / 1000); });
    timed(metrics, 'validate', () => validateOrder(scenario, order));
    const json = timed(metrics, 'export', () => JSON.stringify(scenario));
    timed(metrics, 'import', () => parseScenario(JSON.parse(json)));
    const repo = new LocalRepository('routes-' + crypto.randomUUID());
    const fakeIndexedDb = {};
    try {
      let start = performance.now();
      await repo.save(scenario, null);
      fakeIndexedDb.initial = elapsed(start);
      const after = { ...order, notes: 'Revised route notes' };
      const saved = { ...scenario, orders: [...scenario.orders.slice(0, -1), after],
        journal: [...scenario.journal, orderEvent(scenario, order, after)],
        updatedAt: new Date(Date.parse(scenario.updatedAt) + 1).toISOString() };
      start = performance.now();
      await repo.save(saved, scenario.updatedAt, scenario);
      fakeIndexedDb.orderAndJournal = elapsed(start);
    } finally { await repo.delete(); }
    const browserMs = browser ? await browserTiming(browser, scenario, json) : undefined;
    console.log(JSON.stringify({ records: scenario.military.records.length, geographicalFeatures: scenario.features.length,
      orders: scenario.orders.length, waypoints: order.waypoints.length, extractedVertices: vertices.length,
      bytes: Buffer.byteLength(json), domainMs: metrics, fakeIndexedDbMs: fakeIndexedDb, browserMs }));
  }
} finally { await browser?.close(); }
