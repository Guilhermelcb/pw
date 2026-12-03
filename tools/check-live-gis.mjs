import { chromium, expect } from '@playwright/test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';

const baseUrl = process.env.PW4_GIS_URL ?? 'http://127.0.0.1:5174/';
const dir = resolve(process.argv[2] ?? '.openai/local/gis-validation');
const profile = await mkdtemp(join(tmpdir(), 'pw4-real-gis-'));
const options = { viewport: { width: 1400, height: 900 }, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] };
let browser = await chromium.launchPersistentContext(profile, options);
const report = { chromium: '', provider: {}, layers: {}, browserErrors: [] };

async function reopen() {
  browser.on('weberror', (entry) => report.browserErrors.push(entry.error().message));
  const page = await browser.newPage();
  page.on('console', (message) => {
    if (['error', 'warning'].includes(message.type())) console.error(message.text());
  });
  await page.goto(baseUrl);
  return page;
}

async function exportData(page, scope) {
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await page.getByLabel('Export scope').selectOption(scope);
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download', exact: true }).click();
  const chunks = [];
  for await (const chunk of await (await download).createReadStream()) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString());
}

try {
  const page = await browser.newPage();
  report.chromium = await page.evaluate(() => navigator.userAgent);
  browser.on('weberror', (entry) => report.browserErrors.push(entry.error().message));
  page.on('console', (message) => {
    if (['error', 'warning'].includes(message.type())) console.error(message.text());
  });
  const vector = page.waitForResponse((r) => /tiles\.openfreemap\.org.*\.pbf/.test(r.url()) && r.ok(), { timeout: 15000 }).catch(() => null);
  await page.goto(baseUrl);
  report.provider.openFreeMap = (await vector)?.url() ?? 'No successful vector response';
  report.provider.campaignMode = await page.getByLabel('Interactive Pacific map').getAttribute('data-basemap');
  await page.getByLabel('Basemap mode').selectOption('modern');
  await expect(page.getByLabel('Interactive Pacific map')).toHaveAttribute('data-basemap', 'modern', { timeout: 10000 }).catch((error) => console.error(error.message));
  report.provider.modernMode = await page.getByLabel('Interactive Pacific map').getAttribute('data-basemap');
  await page.getByText('Topography', { exact: true }).click();
  const elevation = page.waitForResponse((r) => /tiles\.mapterhorn\.com.*\.webp/.test(r.url()) && r.ok(), { timeout: 15000 }).catch(() => null);
  await page.getByLabel('Hillshade', { exact: true }).check();
  report.provider.mapterhorn = (await elevation)?.url() ?? 'No successful elevation response';
  await page.screenshot({ path: join(dir, 'live-reference.png') });
  await page.getByLabel('Hillshade', { exact: true }).uncheck();
  await page.getByLabel('Basemap mode').selectOption('offline');

  for (const [file, category] of Object.entries({ roads: 'Roads', railways: 'Railways', waterways: 'Rivers', areas: 'Regions', islands: 'Custom' })) {
    const path = join(dir, `${file}.geojson`);
    const bytes = await readFile(path);
    const input = JSON.parse(bytes);
    if (!input.features.length) continue;
    await page.getByRole('button', { name: 'Import', exact: true }).click();
    const dialog = page.getByRole('dialog');
    const start = performance.now();
    await dialog.getByLabel('Import file').setInputFiles(path);
    const preview = dialog.getByText(/\d+ supported features/);
    await expect(preview).toBeVisible();
    const supported = Number((await preview.textContent()).match(/(\d+) supported features/)[1]);
    const previewMs = Math.round(performance.now() - start);
    await dialog.getByLabel('Destination layer').selectOption('new');
    await dialog.getByLabel('New layer name').fill(`GIS ${file}`);
    await dialog.getByRole('combobox', { name: /Layer category/ }).selectOption(category);
    const saveStart = performance.now();
    await dialog.getByRole('button', { name: 'Import', exact: true }).click();
    await expect(page.getByRole('button', { name: `Hide GIS ${file}`, exact: true })).toBeVisible();
    await expect(page.getByText('Saved locally', { exact: true })).toBeVisible();
    report.layers[file] = { input: input.features.length, supported, bytes: bytes.length,
      previewMs, importAndSaveMs: Math.round(performance.now() - saveStart) };
  }

  await page.getByRole('button', { name: /^GIS roads/ }).click();
  await page.getByRole('button', { name: 'Show inspector', exact: true }).click();
  const firstRoad = page.locator('.right .entry').first();
  const selectStart = performance.now();
  await firstRoad.click();
  await expect(page.getByRole('button', { name: 'Edit details', exact: true })).toBeVisible();
  report.selectMs = Math.round(performance.now() - selectStart);
  await page.getByRole('button', { name: 'Edit vertices', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Vertex 1', exact: true })).toBeAttached();
  const vertexStart = performance.now();
  await page.locator('.midpoint').first().press('Enter');
  await expect(page.getByText('Saved locally', { exact: true })).toBeVisible();
  report.vertexInsertionMs = Math.round(performance.now() - vertexStart);
  await page.getByRole('button', { name: 'Finish vertices', exact: true }).click();
  await page.getByRole('button', { name: 'Edit details', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name', { exact: true }).fill('Reviewed Manila road');
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Saved locally', { exact: true })).toBeVisible();
  const before = await exportData(page, 'scenario');
  const edited = before.features.find((feature) => feature.name === 'Reviewed Manila road');
  const roads = JSON.parse(await readFile(join(dir, 'roads.geojson'), 'utf8'));
  const original = roads.features.find((feature) => feature.id === edited.id);
  expect(edited.geometry.coordinates.length).toBe(original.geometry.coordinates.length + 1);
  expect(edited.properties).toEqual(original.properties);

  await browser.close();
  browser = await chromium.launchPersistentContext(profile, options);
  const restored = await reopen();
  expect(await exportData(restored, 'scenario')).toEqual(before);
  const atlas = await exportData(restored, 'atlas');
  const path = join(dir, 'manila-atlas-export.geojson');
  await writeFile(path, JSON.stringify(atlas));
  await restored.getByRole('button', { name: 'Import', exact: true }).click();
  const importDialog = restored.getByRole('dialog');
  await importDialog.getByLabel('Import file').setInputFiles(path);
  await importDialog.getByLabel('Destination layer').selectOption('restore');
  await importDialog.getByRole('button', { name: 'Import', exact: true }).click();
  const reimported = await exportData(restored, 'scenario');
  expect(reimported.features.filter((feature) => feature.name === 'Reviewed Manila road')).toHaveLength(2);
  expect(reimported.layers.filter((layer) => layer.name === 'GIS roads').map((layer) => layer.kind)).toEqual(['Roads', 'Roads']);
  expect(report.browserErrors).toEqual([]);
  report.restartedAndReimported = true;
  await writeFile(join(dir, 'browser-results.json'), JSON.stringify(report, null, 2));
} finally {
  console.log(JSON.stringify(report, null, 2));
  await browser.close();
  await rm(profile, { recursive: true, force: true });
}
