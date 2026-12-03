import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { readFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { performance } from 'node:perf_hooks';
import { Script, createContext } from 'node:vm';

const standalone = new URL('../dist/Pacific-Atlas.html', import.meta.url);
const html = readFileSync(standalone, 'utf8');
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]);
const vm = createContext({ crypto: globalThis.crypto, structuredClone, Dexie });
vm.window = vm;
new Script(scripts[4]).runInContext(vm);
new Script(scripts.at(-1).replace("load('apps/web/src/main');", 'globalThis.loadModule=load;')).runInContext(vm);
const { militarySandbox, formationSandbox } = vm.loadModule('packages/domain/military/sandbox');
const { parseScenario, newFeature } = vm.loadModule('packages/domain/model');
const { resolvePositions, reposition, effectiveShip } = vm.loadModule('packages/domain/military/operations');
const { prepareMilitaryImport } = vm.loadModule('packages/domain/military/interchange');
const { LocalRepository } = vm.loadModule('packages/persistence/repository');
const { organizationIndex, descendants, assignMany } = vm.loadModule('packages/domain/military/organization');
const { representation } = vm.loadModule('packages/domain/military/representation');
const { rotateFormation } = vm.loadModule('packages/domain/military/arrangements');
const { aggregateFormation } = vm.loadModule('packages/domain/military/statistics');
const { describeTransaction } = vm.loadModule('packages/domain/military/journal');
const formations = process.argv.includes('--formations');
const time = (start) => Math.round((performance.now() - start) * 10) / 10;

function fixture(count, geographicPoints = 0) {
  const demo = formations ? formationSandbox() : militarySandbox();
  const prototypes = ['morning', 'survey-group', 'kelp', 'tanager-one', 'signal-field']
    .map((id) => demo.military.records.find((record) => record.id === id));
  const samples = Array.from({ length: count }, (_, index) => {
    const item = prototypes[index % prototypes.length];
    const id = 'fixture-' + String(index).padStart(5, '0');
    const location = { mode: 'independent', coordinates: [122 + (index % 180) * 0.09, 11 + Math.floor(index / 180) * 0.24] };
    const priorId = (delta) => 'fixture-' + String(index - delta).padStart(5, '0');
    const nested = formations && item.kind === 'naval' && index >= 6 && index % 50 !== 1;
    const position = nested
      ? { mode: 'formation-relative', frame: 'formation-local', formationId: priorId(5), offsetMeters: { forward: 300, starboard: 100 } }
      : formations && item.kind === 'air'
      ? { mode: 'hosted', hostId: priorId(1) }
      : item.kind === 'ship' && index % 2 === 0
      ? { mode: 'formation-relative', formationId: 'survey-group', offsetMeters: { east: index * 5, north: 300 } }
      : location;
    const parentId = item.kind === 'installation' ? undefined : formations && item.kind === 'ground' && index >= 5 && index % 100 !== 0
      ? priorId(5) : nested ? priorId(5) : 'island-command';
    return { ...item, id, revision: id, name: 'Survey ' + id, position, parentId };
  });
  const geo = Array.from({ length: geographicPoints }, (_, index) => {
    const x = 120 + (index % 200) / 20, y = 15 + Math.floor(index / 200) / 20;
    return formations ? newFeature(demo.layers.find((layer) => layer.kind === 'Roads').id, 'Fixture road ' + index,
      { type: 'LineString', coordinates: [[x, y], [x + 0.03, y + 0.02]] })
      : newFeature(demo.layers[0].id, 'Fixture point ' + index, { type: 'Point', coordinates: [x, y] });
  });
  return { demo: { ...demo, name: 'Fictional benchmark ' + count, features: [...demo.features, ...geo] }, samples };
}

async function browserTiming(browser, data) {
  const context = await browser.newContext({ offline: true, viewport: { width: 1400, height: 900 } });
  try {
    const page = await context.newPage();
    const start = performance.now();
    await page.goto(standalone.href);
    await page.getByText('Saved locally', { exact: true }).waitFor();
    const opening = time(start);
    await page.getByRole('button', { name: 'Import', exact: true }).click();
    const dialog = page.getByRole('dialog');
    const previewStart = performance.now();
    await dialog.getByLabel('Import file').setInputFiles({ name: 'benchmark.pw4.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)) });
    await dialog.getByText(/Scenario file/).waitFor();
    const preview = time(previewStart);
    const saveStart = performance.now();
    await dialog.getByRole('button', { name: 'Import', exact: true }).click();
    await page.getByRole('button', { name: data.name, exact: true }).waitFor();
    await page.getByText('Saved locally', { exact: true }).waitFor();
    await page.locator('canvas.maplibregl-canvas').screenshot({ timeout: 15000 });
    const saveAndCanvas = time(saveStart);
    const reloadStart = performance.now();
    await page.reload();
    await page.getByRole('button', { name: data.name, exact: true }).waitFor();
    const reload = time(reloadStart);
    await page.getByRole('button', { name: 'Military', exact: true }).click();
    const treeStart = performance.now();
    await dialog.getByRole('button', { name: 'Expand Island Command', exact: true }).click();
    const row = dialog.getByRole('button', { name: /^Survey fixture-00000\b/ });
    await row.waitFor();
    const expand = time(treeStart);
    const selectStart = performance.now();
    await dialog.getByLabel('Search records').fill('Survey fixture-00000');
    await row.click();
    await dialog.getByRole('heading', { name: 'Survey fixture-00000', exact: true }).waitFor();
    const searchAndInspect = time(selectStart);
    let zoomAndCanvas;
    if (formations) {
      await dialog.getByRole('button', { name: 'Close military workspace', exact: true }).click();
      const previous = await page.getByText(/^Zoom \d/).textContent();
      const zoomStart = performance.now();
      await page.getByRole('button', { name: 'Zoom in', exact: true }).click();
      await page.waitForFunction((old) => [...document.querySelectorAll('.status span')].some((item) =>
        item.textContent?.startsWith('Zoom ') && item.textContent !== old), previous);
      await page.locator('canvas.maplibregl-canvas').screenshot({ timeout: 15000 });
      zoomAndCanvas = time(zoomStart);
    }
    return { opening, preview, saveAndCanvas, reload, expand, searchAndInspect, zoomAndCanvas };
  } finally { await context.close(); }
}

console.log(JSON.stringify({ processor: cpus()[0]?.model, node: process.version, platform: process.platform, architecture: process.arch }));
const browser = process.argv.includes('--browser') ? await (await import('@playwright/test')).chromium.launch({
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
}) : undefined;
if (browser) console.log(JSON.stringify({ chromium: browser.version(), viewport: '1400x900, network disabled' }));
try {
  for (const capacity of [100, 1000, 5000]) {
    const { demo, samples } = fixture(capacity, capacity === 5000 ? 10000 : 0);
    const repo = new LocalRepository('bench-' + crypto.randomUUID());
    try {
      let start = performance.now();
      const { state: military } = prepareMilitaryImport(demo.military, samples, false);
      const importMs = time(start);
      const scenario = parseScenario({ ...demo, military });
      start = performance.now();
      await repo.save(scenario, null);
      const initialSave = time(start);
      start = performance.now();
      const loaded = await repo.get(scenario.id);
      const load = time(start);
      start = performance.now();
      resolvePositions(loaded.military.records);
      const resolve = time(start);
      const templates = new Map(loaded.military.records.filter((record) => record.kind === 'ship-class').map((record) => [record.id, record]));
      start = performance.now();
      for (const ship of loaded.military.records.filter((item) => item.kind === 'ship')) effectiveShip(ship, templates.get(ship.templateId));
      const templateLookup = time(start);
      start = performance.now();
      const updated = { ...loaded, military: reposition(loaded.military, 'survey-group', [132.2, 18.5]),
        updatedAt: new Date(Date.parse(loaded.updatedAt) + 1).toISOString() };
      const repositionMs = time(start);
      start = performance.now();
      await repo.save(updated, loaded.updatedAt, loaded);
      const singleRecordSave = time(start);
      start = performance.now();
      const bytes = Buffer.byteLength(JSON.stringify(updated));
      const exportMs = time(start);
      const profile = { fixture: capacity, military: updated.military.records.length, features: updated.features.length, bytes,
        domainMs: { importMs, load, resolve, templateLookup, repositionMs, exportMs },
        fakeIndexedDbMs: { initialSave, singleRecordSave } };
      if (formations) {
        const records = loaded.military.records;
        start = performance.now();
        const index = organizationIndex(records);
        const tree = index.children('Administrative');
        const indexMs = time(start);
        start = performance.now();
        const members = descendants('island-command', tree);
        const descendantsMs = time(start);
        start = performance.now();
        aggregateFormation(members, loaded.military.settings);
        const aggregateMs = time(start);
        start = performance.now();
        const strategic = representation(records, { zoom: 4 });
        const zoomMs = time(start);
        start = performance.now();
        representation(records, { zoom: 4, overrides: new Map([['survey-group', 'all']]) });
        const expand = time(start);
        start = performance.now();
        rotateFormation(loaded.military, 'survey-group', 90);
        const rotation = time(start);
        const ids = records.filter((record) => record.id.startsWith('fixture-') && record.kind !== 'installation').slice(0, 50).map((record) => record.id);
        start = performance.now();
        const assigned = assignMany(updated.military, ids, 'Command', 'coast-command');
        const reassign = time(start);
        const event = describeTransaction(updated.military, assigned, { campaignDate: updated.campaignDate, scenarioId: updated.id });
        start = performance.now();
        await repo.save({ ...updated, military: assigned, journal: [...updated.journal, event],
          updatedAt: new Date(Date.parse(updated.updatedAt) + 1).toISOString() }, updated.updatedAt, updated);
        const journalAndBulkSave = time(start);
        start = performance.now();
        parseScenario({ ...JSON.parse(JSON.stringify(updated)), schemaVersion: 2 });
        const migration = time(start);
        Object.assign(profile.domainMs, { indexMs, descendantsMs, aggregateMs, zoomMs, expand, rotation, reassign, migration });
        Object.assign(profile.fakeIndexedDbMs, { journalAndBulkSave });
        profile.strategicMarkers = strategic.markers.size;
      }
      if (browser) profile.browserMs = await browserTiming(browser, updated);
      console.log(JSON.stringify(profile));
    } finally { await repo.delete(); }
  }
} finally { await browser?.close(); }
