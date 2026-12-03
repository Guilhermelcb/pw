import { test, expect } from '@playwright/test';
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
