import { expect, test, type Page } from '@playwright/test';
import type { Scenario } from '../../packages/domain/model.js';

async function demo(page: Page) {
  await page.addInitScript(() => {
    if (!localStorage.getItem('atlas.reference.v1')) localStorage.setItem('atlas.reference.v1', '{"mode":"offline"}');
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Western Pacific sandbox', exact: true }).click();
  await page.getByRole('button', { name: 'Movement sandbox', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Fictional movement planning sandbox', exact: true })).toBeVisible();
}
async function portable(page: Page): Promise<Scenario> {
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const wait = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download', exact: true }).click();
  const chunks = [];
  for await (const chunk of await (await wait).createReadStream()) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString());
}
async function selectOrder(page: Page, name: string) {
  await page.getByRole('button', { name: 'Movement orders', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Search movement orders').fill(name);
  await dialog.getByRole('button', { name: new RegExp('^' + name) }).click();
  return page.getByRole('region', { name: 'Movement order inspector' });
}

test('A grouped division plots a road leg, preserves military state and reopens the undoable route', async ({ page }) => {
  test.setTimeout(60000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await demo(page);
  const before = await portable(page);
  await page.getByRole('button', { name: 'Military', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Search records').fill('Sundial');
  await dialog.getByRole('button', { name: 'Sundial Division Ground' }).click();
  await dialog.getByRole('button', { name: 'Plan movement', exact: true }).click();
  const inspector = page.getByRole('region', { name: 'Movement order inspector' });
  await inspector.getByLabel('Order name', { exact: true }).fill('Ground road draft');
  await expect(page.getByText('Zoom 8.00', { exact: true })).toBeVisible();
  await inspector.getByRole('button', { name: /^1 · 124/ }).click();
  await inspector.getByRole('combobox', { name: 'Mode for new legs' }).selectOption('road');
  const map = page.locator('canvas.maplibregl-canvas');
  await expect(async () => {
    const box = (await map.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2 + 40, box.y + box.height / 2 - 23);
    await page.mouse.move(box.x + box.width / 2 + 44, box.y + box.height / 2 - 23);
    await expect(inspector.getByText(/Snap · Willow Survey Road/)).toBeVisible({ timeout: 450 });
  }).toPass({ timeout: 7000 });
  const box = (await map.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2 + 44, box.y + box.height / 2 - 23);
  await inspector.getByRole('button', { name: /^Leg 1 · Road/ }).click();
  await inspector.getByRole('button', { name: 'Preview infrastructure trace', exact: true }).click();
  await expect(inspector.getByText('Source · Willow Survey Road')).toBeVisible();
  await inspector.getByText('Physical participants', { exact: true }).click();
  await expect(inspector.getByText(/Active participants.*Juniper Regiment.*Willow Regiment/)).toBeVisible();
  await expect(inspector.getByText(/Independent organizational descendants.*Morning Detachment/)).toBeVisible();
  await inspector.getByRole('button', { name: 'Save draft', exact: true }).click();
  await expect(page.getByText('Saved locally', { exact: true })).toBeVisible();
  const saved = await portable(page);
  expect(saved.military).toEqual(before.military);
  expect(saved.campaignDate).toBe(before.campaignDate);
  const order = saved.orders.find((item) => item.name === 'Ground road draft')!;
  expect(order.legs[0].trace).toBeDefined();
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  const undone = await portable(page);
  expect(undone.orders.some((item) => item.id === order.id)).toBe(false);
  expect(undone.journal.at(-1)?.type).toBe('Undo');
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect(page.getByText('Saved locally', { exact: true })).toBeVisible();
  await page.reload();
  await expect((await selectOrder(page, 'Ground road draft')).getByRole('heading', { name: 'Ground road draft' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('Rail traces survive a basemap switch and changed source geometry requires review', async ({ page }) => {
  test.setTimeout(60000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error' && message.text().includes('layers.route:')) errors.push(message.text());
  });
  const heads = { 'access-control-allow-origin': '*' };
  await page.route('https://tiles.openfreemap.org/styles/liberty', (route) => route.fulfill({ headers: heads, json: {
    version: 8, sources: { openmaptiles: { type: 'vector', tiles: ['https://routes.fixture.invalid/{z}/{x}/{y}.pbf'] } },
    layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#566b7a' } },
      { id: 'road-fixture', type: 'line', source: 'openmaptiles', 'source-layer': 'transportation' }],
  } }));
  await page.route('https://routes.fixture.invalid/**', (route) => route.fulfill({ headers: heads, body: Buffer.alloc(0) }));
  await demo(page);
  const inspector = await selectOrder(page, 'Willow road and railway survey');
  await inspector.getByRole('button', { name: 'Edit route', exact: true }).click();
  await inspector.getByRole('button', { name: /^Leg 2 · Railway/ }).click();
  await inspector.getByRole('button', { name: 'Preview infrastructure trace', exact: true }).click();
  await expect(inspector.getByText('Source · Heron Survey Railway')).toBeVisible();
  await page.getByLabel('Basemap mode').selectOption('modern');
  await expect(page.getByLabel('Interactive Pacific map')).toHaveAttribute('data-basemap', 'modern');
  await expect(inspector.getByText('Source · Heron Survey Railway')).toBeVisible();
  await inspector.getByRole('button', { name: 'Discard route edit' }).click();
  const before = await portable(page);
  const name = 'Imported railway revision';
  const updated = { ...before, name, features: before.features.map((feature) => feature.name === 'Heron Survey Railway'
    ? { ...feature, geometry: { type: 'LineString', coordinates: [[124.35, 17.08], [124.6, 17.29], [124.7, 17.26]] } } : feature) };
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Import file').setInputFiles({ name: 'rail-change.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(updated)) });
  await dialog.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(page.getByRole('button', { name, exact: true })).toBeVisible();
  const reopened = await selectOrder(page, 'Willow road and railway survey');
  await expect(reopened.getByText('Requires review', { exact: true })).toBeVisible();
  await expect(reopened.getByText(/captured trace no longer matches/)).toBeVisible();
  expect((await portable(page)).orders.find((order) => order.name === before.orders.find((order) => order.name.startsWith('Willow road'))?.name)?.legs)
    .toEqual(before.orders.find((order) => order.name.startsWith('Willow road'))?.legs);
  expect(errors).toEqual([]);
});

test('The Date Line route prepares without moving the fleet and a division reposition moves only its physical followers', async ({ page }) => {
  test.setTimeout(60000);
  await demo(page);
  const before = await portable(page);
  const naval = await selectOrder(page, 'Date Line survey crossing');
  await naval.getByRole('button', { name: 'Edit route', exact: true }).click();
  await naval.getByRole('button', { name: /^2 · -179/ }).click();
  await naval.getByLabel('Waypoint longitude', { exact: true }).fill('-179.45');
  await naval.getByLabel('Waypoint longitude', { exact: true }).press('Tab');
  await naval.getByRole('button', { name: 'Mark ready', exact: true }).click();
  await expect(naval.getByText('Ready', { exact: true })).toBeVisible();
  const ready = await portable(page);
  expect(ready.orders.find((order) => order.name === 'Date Line survey crossing')?.waypoints[1].coordinates[0]).toBe(-179.45);
  expect(ready.military).toEqual(before.military);
  await page.getByRole('button', { name: 'Military', exact: true }).click();
  const dialog = page.getByRole('dialog');
  const groundCoordinates = async (name: string) => {
    await dialog.getByLabel('Search records').fill(name);
    await dialog.getByRole('button', { name: name + ' Ground formation', exact: true }).click();
    return dialog.locator('dt').filter({ hasText: /^Coordinates$/ }).locator('xpath=following-sibling::dd[1]').textContent();
  };
  const beforeJuniper = await groundCoordinates('Juniper Regiment');
  const beforeWillow = await groundCoordinates('Willow Regiment');
  const beforeMorning = await groundCoordinates('Morning Detachment');
  await groundCoordinates('Sundial Division');
  await dialog.getByRole('button', { name: 'Reposition on map', exact: true }).click();
  await page.locator('canvas.maplibregl-canvas').click({ position: { x: 380, y: 320 } });
  await expect(page.getByText('Saved locally', { exact: true })).toBeVisible();
  const moved = await portable(page);
  await page.getByRole('button', { name: 'Military', exact: true }).click();
  expect(await groundCoordinates('Juniper Regiment')).not.toEqual(beforeJuniper);
  expect(await groundCoordinates('Willow Regiment')).not.toEqual(beforeWillow);
  expect(await groundCoordinates('Morning Detachment')).toEqual(beforeMorning);
  expect(moved.campaignDate).toBe(before.campaignDate);
  expect(moved.military.records.find((item) => item.id === 'sundial')).toMatchObject({
    parentId: 'lantern-corps', inventories: [{ resource: 'General supplies', quantity: 30 }],
  });
});
