import { expect, test } from '@playwright/test';

test('Basemap switches preserve drawings, campaign layers and historical raster settings', async ({ page }) => {
  test.setTimeout(45000);
  await page.addInitScript(() => {
    if (!localStorage.getItem('atlas.reference.v1')) localStorage.setItem('atlas.reference.v1', '{"mode":"offline"}');
  });
  const tile = Buffer.from(await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 256;
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#805660';
    context.fillRect(0, 0, 256, 256);
    return canvas.toDataURL().split(',')[1];
  }), 'base64');
  const headers = { 'access-control-allow-origin': '*' };
  let outage = false;
  await page.route('https://tiles.openfreemap.org/styles/liberty', (route) => outage
    ? route.fulfill({ status: 503, headers })
    : route.fulfill({ headers, json: {
        version: 8,
        sources: { openmaptiles: { type: 'vector', tiles: ['https://fixture.invalid/vector/{z}/{x}/{y}.pbf'] } },
        layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#55697a' } },
          { id: 'road-test', type: 'line', source: 'openmaptiles', 'source-layer': 'transportation' }],
      } }));
  await page.route('https://fixture.invalid/**', (route) => route.request().url().endsWith('.png')
    ? route.fulfill({ headers, contentType: 'image/png', body: tile })
    : route.fulfill({ headers, contentType: 'application/x-protobuf', body: Buffer.alloc(0) }));
  await page.route('https://tiles.mapterhorn.com/tilejson.json', (route) => route.fulfill({ headers, json: {
    tilejson: '3.0.0', maxzoom: 6, tiles: ['https://fixture.invalid/terrain/{z}/{x}/{y}.png'],
  } }));
  await page.goto('/');
  const map = page.getByLabel('Interactive Pacific map');
  const mode = page.getByLabel('Basemap mode');
  await expect(map).toHaveAttribute('data-basemap', 'offline');
  await page.getByRole('button', { name: 'Add layer', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name', { exact: true }).fill('Fictional historical sheet');
  await dialog.getByRole('combobox', { name: /Category/ }).selectOption('Historical raster');
  await dialog.getByLabel('XYZ tile URL').fill('https://fixture.invalid/sheet/{z}/{x}/{y}.png');
  await dialog.getByLabel('Bounds [west, south, east, north]', { exact: true }).fill('[127,14,133,20]');
  await dialog.getByLabel('Source max zoom').fill('2');
  await dialog.getByLabel('Display max zoom').fill('12');
  const raster = page.waitForResponse((response) => /fixture\.invalid\/sheet\/2\//.test(response.url()) && response.ok());
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await raster;
  await page.getByRole('button', { name: 'Fit layer', exact: true }).click();
  await expect(page.getByText(/Zoom [6-9]\./)).toBeVisible();
  await page.getByLabel('Layer opacity').press('Home');
  await expect(page.getByLabel('Layer opacity')).toHaveValue('0');
  await page.getByLabel('Layer opacity').press('End');
  await page.getByRole('button', { name: /^Sea lanes/ }).click();
  await page.getByRole('button', { name: 'Line', exact: true }).click();
  const canvas = map.locator('canvas');
  await canvas.click({ position: { x: 500, y: 360 } });
  await canvas.click({ position: { x: 530, y: 390 } });
  await expect(page.getByRole('button', { name: 'Finish', exact: true })).toBeEnabled();
  await mode.selectOption('historical');
  await expect(map).toHaveAttribute('data-basemap', 'historical');
  await mode.selectOption('modern');
  await expect(map).toHaveAttribute('data-basemap', 'modern');
  await page.getByLabel('roads', { exact: true }).uncheck();
  await page.getByText('Topography', { exact: true }).click();
  const terrain = page.waitForResponse((response) => response.url().includes('fixture.invalid/terrain/') && response.ok());
  await page.getByLabel('Hillshade', { exact: true }).check();
  await terrain;
  await page.getByLabel('Relief intensity').fill('0.65');
  await expect(page.getByRole('button', { name: 'Finish', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Finish', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'New line', exact: true })).toBeVisible();
  outage = true;
  await mode.selectOption('historical');
  await expect(page.getByText('Online basemap unavailable. Showing offline geography.')).toBeVisible();
  await expect(map).toHaveAttribute('data-basemap', 'offline');
  await expect(page.getByRole('heading', { name: 'New line', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Hide Fictional historical sheet', exact: true })).toBeVisible();
  await expect(page.getByText('Saved locally', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Relief intensity')).toHaveValue('0.65');
});
