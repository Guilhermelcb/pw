import { expect, test } from '@playwright/test';

test('Built-in scenarios reopen their saved state without creating copies', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('atlas.reference.v1', '{"mode":"offline"}'));
  await page.goto('/');
  const openList = async () => { await page.getByRole('button', { name: /^(Western Pacific sandbox|Fictional Western Pacific military sandbox|Japan OOB — December 8, 1941)/ }).first().click(); };
  await openList();
  await page.getByRole('button', { name: 'Military sandbox', exact: true }).click();
  await expect(page.getByText('Saved locally', { exact: true })).toBeVisible();
  await openList();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('button', { name: /Fictional Western Pacific military sandbox/ })).toHaveCount(1);
  await dialog.getByRole('button', { name: 'Japan 1941', exact: true }).click();
  await expect(page.getByText('Saved locally', { exact: true })).toBeVisible();
  await openList();
  await expect(dialog.getByRole('button', { name: /Japan OOB — December 8, 1941/ })).toHaveCount(1);
  await dialog.getByRole('button', { name: 'Military sandbox', exact: true }).click();
  await openList();
  await dialog.getByRole('button', { name: 'Japan 1941', exact: true }).click();
  await openList();
  await expect(dialog.getByRole('button', { name: /Japan OOB — December 8, 1941/ })).toHaveCount(1);
  await expect(dialog.getByRole('button', { name: /Fictional Western Pacific military sandbox/ })).toHaveCount(1);
  await page.goto('/japan1941');
  await expect(page.getByRole('button', { name: 'Japan OOB — December 8, 1941 (source draft)', exact: true })).toBeVisible();
});
