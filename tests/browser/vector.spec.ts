import { test, expect, chromium, type Page } from '@playwright/test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const fixture = new URL('../fixtures/fictional-survey.geojson', import.meta.url);
const editedGeometry = { type: 'LineString', coordinates: [[179.5, 17], [-179, 18], [-178, 19]] };

async function exportData(page: Page, scope = 'scenario') {
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await page.getByLabel('Export scope').selectOption(scope);
  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download', exact: true }).click();
  const stream = await (await pending).createReadStream();
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString());
}

test('Vector import warnings, edited geometry, browser restart and interchange', async () => {
  test.setTimeout(60000);
  const profile = await mkdtemp(join(tmpdir(), 'pw4-vector-'));
  const options = { viewport: { width: 1400, height: 900 }, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] };
  let context = await chromium.launchPersistentContext(profile, options);
  try {
    let page = await context.newPage();
    const errors: string[] = [];
    context.on('weberror', e => errors.push(e.error().message));
    await page.goto('http://127.0.0.1:5173');
    await page.getByRole('button', { name: 'Import', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await page.getByLabel('Import file').setInputFiles({ name: 'fictional-survey.geojson', mimeType: 'application/json', buffer: await readFile(fixture) });
    await expect(dialog.getByText(/5 supported features/)).toBeVisible();
    await expect(dialog.getByText('2 skipped features')).toBeVisible();
    await dialog.getByLabel('Destination layer').selectOption('new');
    await dialog.getByLabel('New layer name').fill('Fictional vector survey');
    await dialog.getByRole('button', { name: 'Import', exact: true }).click();
    await page.getByRole('button', { name: 'Show inspector', exact: true }).click();
    await page.getByRole('button', { name: 'Date Line route', exact: true }).click();
    await page.getByRole('button', { name: 'Edit details', exact: true }).click();
    await page.getByLabel('Name', { exact: true }).fill('Edited Date Line route');
    await page.getByLabel('Geometry (GeoJSON)').fill(JSON.stringify(editedGeometry));
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Date Line route', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Redo', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Edited Date Line route', exact: true })).toBeVisible();
    await expect(page.getByText('Saved locally', { exact: true })).toBeVisible();
    const before = await exportData(page);
    const imported = before.features.filter((f: {layerId: string}) => f.layerId === before.layers[0].id);
    expect(imported).toHaveLength(5);
    expect(imported.find((f: {id: string}) => f.id === 'route-a').geometry).toEqual(editedGeometry);
    const input = JSON.parse(await readFile(fixture, 'utf8'));
    for (const original of input.features.slice(0, 5)) {
      const actual = imported.find((f: {id: string}) => f.id === original.id);
      expect(actual.properties).toEqual(original.properties);
      if (actual.id !== 'route-a') expect(actual.geometry).toEqual(original.geometry);
    }
    await context.close();
    context = await chromium.launchPersistentContext(profile, options);
    context.on('weberror', e => errors.push(e.error().message));
    page = await context.newPage();
    await page.goto('http://127.0.0.1:5173');
    await expect(page.getByRole('button', { name: 'Hide Fictional vector survey', exact: true })).toBeVisible();
    const restored = await exportData(page);
    expect(restored).toEqual(before);
    const geojson = await exportData(page, 'layer');
    expect(geojson.features).toHaveLength(5);
    expect(geojson.features.find((f: {id: string}) => f.id === 'route-a').geometry).toEqual(editedGeometry);
    await page.getByRole('button', { name: 'Import', exact: true }).click();
    await page.getByLabel('Import file').setInputFiles({name:'roundtrip.pw4.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(before))});
    await expect(page.getByRole('dialog').getByText(/Scenario file/)).toBeVisible();
    await page.getByRole('dialog').getByRole('button', {name:'Import',exact:true}).click();
    const roundtrip = await exportData(page);
    expect(roundtrip.id).not.toBe(before.id);
    expect(roundtrip.schemaVersion).toBe(before.schemaVersion);
    expect(roundtrip.features).toEqual(before.features);
    expect(roundtrip.layers).toEqual(before.layers);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
    await rm(profile, { recursive: true, force: true });
  }
});
