import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import type { Scenario } from '../../packages/domain/model.js';

const original = 'Japan OOB — December 8, 1941 (source draft)';
const jointScenario = JSON.parse(readFileSync(new URL('../../scenarios/japan-oob/japan-1941-12-08.scenario.json', import.meta.url), 'utf8')) as Scenario;
const copyName = 'Japan 1941 acceptance copy';
const saved = (page: Page) => page.getByText('Saved locally', { exact: true });
const dialog = (page: Page) => page.getByRole('dialog');

async function exportScenario(page: Page) {
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const download = page.waitForEvent('download');
  await dialog(page).getByRole('button', { name: 'Download', exact: true }).click();
  const chunks = [];
  for await (const chunk of await (await download).createReadStream()) chunks.push(chunk);
  await page.keyboard.press('Escape');
  return Buffer.concat(chunks);
}

/** Read the pointer readout to place a click on a geographic coordinate, independent of panel padding. */
async function clickCoordinate(page: Page, [longitude, latitude]: [number, number]) {
  const box = (await page.locator('canvas.maplibregl-canvas').boundingBox())!;
  const read = async (x: number, y: number) => {
    await page.mouse.move(x, y);
    const text = await page.locator('footer, .status, body').getByText(/° [NS] +[\d.]+° [EW]/).first().textContent();
    const [, lat, ns, lon, ew] = /([\d.]+)° ([NS]) +([\d.]+)° ([EW])/.exec(text!)!;
    return [Number(lon) * (ew === 'W' ? -1 : 1), Number(lat) * (ns === 'S' ? -1 : 1)];
  };
  const x0 = box.x + box.width / 2, y0 = box.y + box.height / 2;
  const [a, b] = await read(x0, y0), [c, d] = await read(x0 + 200, y0 + 200);
  await page.mouse.click(x0 + (longitude - a) * 200 / (c - a), y0 + (latitude - b) * 200 / (d - b));
}

test('Japan 1941 accepts dense counter selection and preserves a disposable scenario through export and import', async ({ page }) => {
  test.setTimeout(90_000);
  const ms = (started: number) => Math.round(performance.now() - started);
  await page.addInitScript(() => localStorage.setItem('atlas.reference.v1', '{"mode":"offline"}'));
  const entering = performance.now();
  await page.goto('/japan1941');
  await expect(page.getByRole('button', { name: original, exact: true })).toBeVisible();
  await expect(saved(page)).toBeVisible();
  const openingMs = ms(entering);
  await page.getByRole('button', { name: original, exact: true }).click();
  page.once('dialog', (prompt) => prompt.accept(copyName));
  await dialog(page).getByRole('button', { name: 'Duplicate', exact: true }).click();
  await expect(page.getByRole('button', { name: copyName, exact: true })).toBeVisible();
  await expect(saved(page)).toBeVisible();

  await page.getByRole('button', { name: 'Military', exact: true }).click();
  const hierarchy = performance.now();
  await dialog(page).getByLabel('Search records').fill('Shenyeng airbase');
  await dialog(page).getByRole('button', { name: /^Shenyeng airbase Installation/ }).click();
  await expect(dialog(page).getByRole('heading', { name: 'Shenyeng airbase', exact: true })).toBeVisible();
  const hierarchyMs = ms(hierarchy);
  const zooming = performance.now();
  await dialog(page).getByRole('button', { name: 'Locate', exact: true }).click();
  await expect(page.getByText(/Zoom 6\.0/)).toBeVisible();
  await page.getByText('Military layers', { exact: true }).click();
  await page.getByRole('checkbox', { name: 'Show individual detail' }).check();
  const stack = page.getByRole('region', { name: 'Military counters under pointer' });
  await expect.poll(async () => {
    await clickCoordinate(page, [123.448028, 41.806925]);
    return stack.getByRole('button', { name: /^66th Hikotai/ }).count();
  }).toBe(1);
  const zoomAndMapMs = ms(zooming);
  await expect(stack.getByRole('button', { name: /^Shenyeng airbase/ })).toBeVisible();
  await expect(stack.getByRole('button', { name: /^Air Photo Unit/ })).toBeVisible();
  const selecting = performance.now();
  const squadron = stack.getByRole('button', { name: /^66th Hikotai/ });
  await squadron.click();
  await expect(squadron).toHaveAttribute('aria-pressed', 'true');
  const inspector = page.locator('.right .mil-inspector');
  await expect(inspector.getByRole('heading', { name: '66th Hikotai', exact: true })).toBeVisible();
  await expect(inspector.getByText('Hosted by Shenyeng airbase')).toBeVisible();
  const stackSelectMs = ms(selecting);

  await page.getByRole('button', { name: 'Campaign clocks', exact: true }).click();
  const campaign = page.locator('.campaign-panel');
  await campaign.getByLabel('Advance hours').fill('1');
  await campaign.getByRole('button', { name: 'Preview advancement', exact: true }).click();
  const preview = page.getByRole('region', { name: 'Advancement preview' });
  await preview.getByRole('button', { name: 'Confirm advancement', exact: true }).click();
  await expect(campaign.getByRole('status')).toHaveText('Advancement committed.');
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Campaign clocks', exact: true })).toContainText('08 Dec 1941, 00:00');
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Campaign clocks', exact: true })).toContainText('08 Dec 1941, 01:00');
  await expect(saved(page)).toBeVisible();
  const reopening = performance.now();
  await page.reload();
  await expect(page.getByRole('button', { name: copyName, exact: true })).toBeVisible();
  const reopenMs = ms(reopening);
  const exporting = performance.now();
  const exported = await exportScenario(page);
  const exportMs = ms(exporting);
  const scenario = JSON.parse(exported.toString()) as Scenario;
  expect(scenario.name).toBe(copyName);
  expect(scenario.military.records).toHaveLength(jointScenario.military.records.length);
  const factionNames = (value: Scenario) => value.military.records.filter((item) => item.kind === 'faction').map((item) => item.name).sort();
  expect(factionNames(scenario)).toEqual(factionNames(jointScenario));
  expect(scenario.military.records.find((item) => item.name === 'Enterprise carrier air group')).toMatchObject({
    position: { mode: 'hosted', hostId: 'united-states-1941:1084278475:row:3:column:4' },
  });
  expect(scenario.campaignDate).toBe('1941-12-08T01:00:00.000Z');
  expect(scenario.provenance.type).toBe('Duplicated');
  expect(scenario.military.records.find((record) => record.name === 'Shenyeng airbase')).toMatchObject({
    position: { mode: 'independent', coordinates: [123.448028, 41.806925] },
  });
  const importing = performance.now();
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await dialog(page).getByLabel('Import file').setInputFiles({ name: 'Japan acceptance.pw4.json', mimeType: 'application/json', buffer: exported });
  await expect(dialog(page).getByText(/Scenario file/)).toBeVisible();
  await dialog(page).getByRole('button', { name: 'Import', exact: true }).click();
  await expect(saved(page)).toBeVisible();
  const importMs = ms(importing);
  const imported = JSON.parse((await exportScenario(page)).toString()) as Scenario;
  expect(imported.id).not.toBe(scenario.id);
  expect(imported.provenance.type).toBe('Imported');
  expect(imported.military.records).toEqual(scenario.military.records);
  const heapMiB = await page.evaluate(() => Math.round(((performance as Performance & { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? 0) / 1048576));
  console.log(JSON.stringify({ japanBrowserMs: { openingMs, hierarchyMs, zoomAndMapMs, stackSelectMs, reopenMs, exportMs, importMs }, heapMiB }));
});
