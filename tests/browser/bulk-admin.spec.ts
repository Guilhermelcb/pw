import { expect, test } from '@playwright/test';

test('Bulk edit checked records with a preview, as one undoable change, and find units from the map', async ({ page }) => {
  test.setTimeout(60000);
  await page.addInitScript(() => localStorage.setItem('atlas.reference.v1', '{"mode":"offline"}'));
  await page.goto('/');
  await page.getByRole('button', { name: 'Western Pacific sandbox', exact: true }).click();
  await page.getByRole('button', { name: 'Formation sandbox', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Fictional Western Pacific formation sandbox', exact: true })).toBeVisible();

  // Map search selects and locates a unit; the inspector shows its organizational chain.
  await page.getByText('Find military unit', { exact: true }).click();
  await page.getByLabel('Search military records').fill('Petrel');
  await page.getByRole('button', { name: /^Petrel/ }).first().click();
  await expect(page.locator('.mil-inspector h2')).toHaveText('Petrel');
  await expect(page.getByRole('navigation', { name: 'Organization breadcrumb' }).getByText('Seaward Group')).toBeVisible();

  await page.getByRole('button', { name: 'Military', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Search records').fill('Petrel');
  await dialog.getByLabel('Select for batch Petrel').check();
  await dialog.getByLabel('Search records').fill('Kelp');
  await dialog.getByLabel('Select for batch Kelp').check();
  await dialog.getByRole('button', { name: 'Bulk edit 2 checked records', exact: true }).click();
  const bulk = dialog.getByRole('region', { name: 'Bulk edit' });
  await bulk.getByLabel('Unit status').selectOption('Limited');
  await bulk.getByLabel('Reason').fill('Fictional readiness test');
  await bulk.getByRole('button', { name: 'Preview bulk edit', exact: true }).click();
  await expect(bulk.getByText('2 records will change')).toBeVisible();
  await expect(bulk.getByText('status: Available → Limited')).toHaveCount(2);
  await bulk.getByRole('button', { name: 'Apply to 2 records', exact: true }).click();
  await expect(bulk.getByText('Applied to 2 records as one change.')).toBeVisible();

  await dialog.getByRole('button', { name: 'Event journal', exact: true }).click();
  await expect(dialog.getByText(/Bulk edit · 2 records · status Limited/).first()).toBeVisible();
  await dialog.getByRole('button', { name: 'Close military workspace', exact: true }).click();
  await expect(page.locator('.mil-inspector')).toContainText('Limited');
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.locator('.mil-inspector')).toContainText('Available');
});
