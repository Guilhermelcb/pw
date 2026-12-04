import { expect, test, type Page } from '@playwright/test';
import type { Scenario } from '../../packages/domain/model.js';

async function openSandbox(page: Page) {
  await page.addInitScript(() => {
    if (!localStorage.getItem('atlas.reference.v1')) localStorage.setItem('atlas.reference.v1', '{"mode":"offline"}');
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Western Pacific sandbox', exact: true }).click();
  await page.getByRole('button', { name: 'Campaign clocks sandbox', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Fictional Campaign clocks sandbox', exact: true })).toBeVisible();
}
async function portable(page: Page): Promise<Scenario> {
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const wait = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download', exact: true }).click();
  const chunks = [];
  for await (const chunk of await (await wait).createReadStream()) chunks.push(chunk);
  await page.keyboard.press('Escape');
  return JSON.parse(Buffer.concat(chunks).toString());
}
const fuelOf = (s: Scenario, id: string, resourceId: string) => {
  const record = s.military.records.find((item) => item.id === id) as { inventories: { resourceId?: string; quantity?: number }[] };
  return record.inventories.find((row) => row.resourceId === resourceId)?.quantity;
};

test('Advancement previews consumption and exhaustion; inventories are inspected, replenished and undone', async ({ page }) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await openSandbox(page);
  await page.getByRole('button', { name: 'Campaign clocks', exact: true }).click();
  const panel = page.locator('.campaign-panel');
  for (const box of await panel.getByRole('checkbox').all()) await box.check();
  await panel.getByLabel('Advance hours').fill('6');
  await panel.getByRole('button', { name: 'Preview advancement', exact: true }).click();
  const preview = page.getByRole('region', { name: 'Advancement preview' });
  await expect(preview).toBeVisible({ timeout: 60_000 });
  await expect(preview.getByText(/Resources exhausted: Skua · Ship fuel reached its reserve of 4 t/).first()).toBeVisible();
  await expect(preview.getByText(/Brass Motor Regiment · Ground fuel: −/)).toBeVisible();
  await expect(preview.getByText(/Lark Company · General supplies: −0\.6 t → 2\.4 t/)).toBeVisible();
  await preview.getByRole('button', { name: 'Confirm advancement', exact: true }).click();
  await expect(panel.getByRole('status')).toHaveText('Advancement committed.', { timeout: 60_000 });
  await expect(page.getByText('Saved locally', { exact: true })).toBeVisible();
  const after = await portable(page);
  expect(fuelOf(after, 'skua', 'ship-fuel')).toBeCloseTo(4, 6);
  expect(after.journal.at(-1)!.codes).toEqual(expect.arrayContaining(['Resource consumption', 'Resource exhaustion']));
  await page.keyboard.press('Escape');

  // Inspect Tern Task Force: Skua limits the formation; refuel it to capacity.
  await page.getByRole('button', { name: 'Military', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Search records').fill('Tern Task');
  await dialog.getByRole('button', { name: 'Tern Task Force Naval' }).click();
  const resources = dialog.locator('details.mil-section', { hasText: 'Replenish or correct' });
  await expect(resources.getByText(/Limiting: Skua · Ship fuel \(0\.0 h/)).toBeVisible();
  await expect(resources.getByRole('row', { name: /Albatross Ship fuel/ })).toContainText('600 t');
  await resources.getByLabel('Inventory to adjust').selectOption({ label: 'Skua · Ship fuel' });
  await resources.getByLabel('Resource reason').fill('Fictional replenishment at sea');
  await resources.getByRole('button', { name: 'Fill to capacity', exact: true }).click();
  await expect(resources.locator('tr', { hasText: 'Skua' })).toContainText('120 t');
  await expect(resources.locator('tr', { hasText: 'Skua' })).toContainText('100%');
  await page.keyboard.press('Escape');
  const refuelled = await portable(page);
  expect(fuelOf(refuelled, 'skua', 'ship-fuel')).toBe(120);
  expect(refuelled.journal.at(-1)).toMatchObject({ type: 'Resource replenishment', reason: 'Fictional replenishment at sea' });
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.getByText('Saved locally', { exact: true })).toBeVisible();
  expect(fuelOf(await portable(page), 'skua', 'ship-fuel')).toBeCloseTo(4, 6);
  expect(errors).toEqual([]);
});
