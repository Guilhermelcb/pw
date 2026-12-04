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

test('Regional clocks preview, confirm and persist a scheduled six-hour advancement', async ({ page }) => {
  test.setTimeout(120_000);
  await openSandbox(page);
  await page.getByRole('button', { name: 'Campaign clocks', exact: true }).click();
  const panel = page.locator('.campaign-panel');
  await expect(panel.getByText('Regional campaign clocks')).toBeVisible();
  await expect(panel.locator('.region-row')).toHaveCount(4);
  await expect(panel.locator('.schedule-row')).toHaveCount(4);

  // Advance only the West Kestrel sector first: other clocks stay put.
  for (const name of ['Campaign-wide', 'Fictional Kestrel River sector', 'Fictional Tern sea sector'])
    await panel.getByRole('checkbox', { name: 'Advance ' + name }).uncheck();
  await panel.getByLabel('Advance hours').fill('6');
  await panel.getByRole('button', { name: 'Preview advancement', exact: true }).click();
  const preview = page.getByRole('region', { name: 'Advancement preview' });
  await expect(preview).toBeVisible({ timeout: 60_000 });
  await expect(preview.getByText(/· 08 Dec 1941, 00:00 UTC → 08 Dec 1941, 06:00 UTC/)).toBeVisible();
  const before = await portable(page);
  await preview.getByRole('button', { name: 'Discard preview', exact: true }).click();
  expect((await portable(page)).campaign).toEqual(before.campaign);

  // Advance every region six hours and confirm.
  for (const box of await panel.getByRole('checkbox').all()) await box.check();
  await panel.getByRole('button', { name: 'Preview advancement', exact: true }).click();
  await expect(preview).toBeVisible({ timeout: 60_000 });
  await expect(preview.getByText(/Departs 08 Dec 1941, 02:00/).first()).toBeVisible();
  await expect(preview.getByText(/moving 4 h 0 min/).first()).toBeVisible();
  await expect(preview.getByRole('button', { name: 'Show on map' }).first()).toBeVisible();
  await preview.getByRole('button', { name: 'Show on map' }).first().click();
  await preview.getByLabel('Advancement note (optional)').fill('Fictional six-hour advancement');
  await preview.getByRole('button', { name: 'Confirm advancement', exact: true }).click();
  await expect(panel.getByRole('status')).toHaveText('Advancement committed.', { timeout: 60_000 });
  await expect(page.getByText('Saved locally', { exact: true })).toBeVisible();
  const after = await portable(page);
  expect(after.schemaVersion).toBe(7);
  expect(after.campaign.regions.map((item) => item.at)).toEqual(after.campaign.regions.map(() => '1941-12-08T06:00:00.000Z'));
  expect(after.campaignDate).toBe('1941-12-08T06:00:00.000Z');
  expect(after.campaign.schedules.filter((item) => item.status === 'Started').length).toBeGreaterThan(0);
  expect(after.journal.filter((item) => item.type === 'Campaign advanced').at(-1)?.reason).toBe('Fictional six-hour advancement');
  await expect(page.getByRole('button', { name: 'Campaign clocks', exact: true })).toContainText('08 Dec 1941, 06:00');

  // Undo restores the clocks; redo reapplies; reload keeps them.
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Campaign clocks', exact: true })).toContainText('08 Dec 1941, 00:00');
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Campaign clocks', exact: true })).toContainText('08 Dec 1941, 06:00');
  await expect(page.getByText('Saved locally', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Campaign clocks', exact: true })).toContainText('08 Dec 1941, 06:00');
  const reloaded = await portable(page);
  expect(reloaded.campaign).toEqual(after.campaign);
});
