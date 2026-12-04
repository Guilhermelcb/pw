import { expect, test } from '@playwright/test';

test('Failed saves retain working edits and recover on a subsequent edit', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('atlas.reference.v1', '{"mode":"offline"}'));
  await page.goto('/');
  await expect(page.getByText('Saved locally', { exact: true })).toBeVisible({ timeout: 15000 });
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function () {
      IDBObjectStore.prototype.put = put;
      throw new DOMException('Storage is full for this test.', 'QuotaExceededError');
    };
  });
  await page.getByRole('button', { name: 'Hide Survey stations', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Retry save', exact: true })).toBeVisible();
  await expect(page.getByText('Save failed', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Western Pacific sandbox', exact: true }).click();
  page.once('dialog', (dialog) => dialog.dismiss());
  await page.getByRole('button', { name: 'Fresh sandbox', exact: true }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Show Survey stations', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Hide Sea lanes', exact: true }).click();
  await expect(page.getByText('Saved locally', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Show Survey stations', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Show Sea lanes', exact: true })).toBeVisible();
});

test('A conflicting tab can export its edits and reopen the newer save', async ({ context }) => {
  await context.addInitScript(() => localStorage.setItem('atlas.reference.v1', '{"mode":"offline"}'));
  const first = await context.newPage();
  await first.goto('/');
  await expect(first.getByText('Saved locally', { exact: true })).toBeVisible();
  const second = await context.newPage();
  await second.goto('/');
  await expect(second.getByText('Saved locally', { exact: true })).toBeVisible();
  await first.getByRole('button', { name: 'Hide Roads', exact: true }).click();
  await expect(first.getByText('Saved locally', { exact: true })).toBeVisible();
  await second.getByRole('button', { name: 'Hide Railways', exact: true }).click();
  await expect(second.getByText('Save conflict', { exact: true })).toBeVisible();
  await second.getByRole('button', { name: 'Export', exact: true }).click();
  const pending = second.waitForEvent('download');
  await second.getByRole('button', { name: 'Download', exact: true }).click();
  const chunks = [];
  for await (const chunk of await (await pending).createReadStream()) chunks.push(chunk);
  const exported = JSON.parse(Buffer.concat(chunks).toString());
  expect(exported.layers.find((layer: { name: string }) => layer.name === 'Railways').visible).toBe(false);

  await second.getByRole('button', { name: 'Scenario files', exact: true }).click();
  second.once('dialog', (dialog) => dialog.accept());
  await second.getByRole('button', { name: 'Western Pacific sandbox · 14 features', exact: true }).click();
  await expect(second.getByText('Saved locally', { exact: true })).toBeVisible();
  await expect(second.getByRole('button', { name: 'Show Roads', exact: true })).toBeVisible();
  await expect(second.getByRole('button', { name: 'Hide Railways', exact: true })).toBeVisible();
});
