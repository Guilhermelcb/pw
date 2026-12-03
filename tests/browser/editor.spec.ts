import { test, expect } from '@playwright/test';
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('atlas.reference.v1', '{"mode":"offline"}'));
});
test('Create, draw, edit, reload, import and export', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('canvas.maplibregl-canvas')).toBeVisible();
  await page.getByRole('button', { name: 'Western Pacific sandbox' }).click();
  page.once('dialog', (d) => d.accept('Test scenario'));
  await page.getByRole('button', { name: 'New', exact: true }).click();
  await page.getByRole('button', { name: 'Point', exact: true }).click();
  await page.locator('canvas.maplibregl-canvas').click({ position: { x: 160, y: 200 } });
  await page.getByRole('button', { name: 'Edit details' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Survey sample');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Saved locally')).toBeVisible();
  await page.reload();
  await page.getByRole('button', { name: 'Show inspector' }).click();
  await expect(page.getByRole('button', { name: 'Survey sample', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await page.getByLabel('Import file').setInputFiles({
    name: 'line.geojson',
    mimeType: 'application/json',
    buffer: Buffer.from(
      JSON.stringify({
        type: 'Feature',
        geometry: {
          type: 'LineString',
          coordinates: [
            [130, 17],
            [131, 18],
          ],
        },
        properties: { name: 'Sample line' },
      })
    ),
  });
  await page.getByRole('dialog').getByRole('button', { name: 'Import', exact: true }).click();
  await expect(page.getByText('2 features', { exact: true }).first()).toBeVisible();
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const event = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download' }).click();
  expect((await event).suggestedFilename()).toBe('Test scenario.pw4.json');
});

test('Edit a multipart polygon across the Date Line and restore a deletion', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  const dialog = page.getByRole('dialog');
  const geometry = { type: 'MultiPolygon', coordinates: [
    [[[178, 10], [-178, 10], [-178, 14], [178, 14], [178, 10]],
      [[179, 11], [179, 13], [-179, 13], [-179, 11], [179, 11]]],
    [[[-175, 10], [-174, 10], [-174, 11], [-175, 10]]],
  ] };
  await dialog.getByLabel('Import file').setInputFiles({
    name: 'date-line.geojson', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({
      type: 'Feature', geometry, properties: { name: 'Date Line survey' },
    })),
  });
  await dialog.getByRole('button', { name: 'Import', exact: true }).click();
  await page.getByRole('button', { name: 'Show inspector', exact: true }).click();
  await page.getByRole('button', { name: 'Date Line survey', exact: true }).click();
  await page.getByRole('button', { name: 'Edit vertices', exact: true }).click();
  await page.getByRole('button', { name: 'Insert vertex after vertex 1', exact: true }).first().press('Enter');
  await page.getByRole('button', { name: 'Finish vertices', exact: true }).click();
  await page.getByRole('button', { name: 'Edit details', exact: true }).click();
  const edited = JSON.parse(await dialog.getByLabel('Geometry (GeoJSON)').inputValue());
  expect(edited.coordinates[0][0][1]).toEqual([-180, 10]);
  expect(edited.coordinates[0][1]).toEqual(geometry.coordinates[0][1]);
  expect(edited.coordinates[1]).toEqual(geometry.coordinates[1]);
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  page.once('dialog', (prompt) => prompt.accept());
  await page.getByRole('button', { name: 'Delete feature', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Date Line survey', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Date Line survey', exact: true })).toBeVisible();
});
