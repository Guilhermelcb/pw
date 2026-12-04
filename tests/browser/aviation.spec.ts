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

test('Air operations: plan, validate and schedule a mission with map waypoints, then persist it', async ({ page }) => {
  test.setTimeout(120_000);
  await openSandbox(page);
  await page.getByRole('button', { name: /^Air operations/ }).click();
  const panel = page.locator('.aviation-panel');
  const queue = panel.getByRole('list', { name: 'Mission queue' });
  await expect(queue.getByRole('listitem')).toHaveCount(5);
  await queue.getByRole('listitem').filter({ hasText: 'Puffin search' }).click();
  const plan = panel.getByLabel('Flight plan');
  await expect(plan.getByText('Diverted to the alternate recovery Kite Field', { exact: false })).toBeVisible();
  await queue.getByRole('listitem').filter({ hasText: 'Merlin long-range probe' }).click();
  await expect(plan.getByText('Infeasible', { exact: true })).toBeVisible();

  await panel.getByRole('button', { name: 'New air mission', exact: true }).click();
  await panel.getByLabel('Mission name').fill('Fictional coastal reconnaissance');
  await panel.getByLabel('Mission type').selectOption('Reconnaissance');
  await panel.getByLabel('Departure host').selectOption({ label: 'Kite Field' });
  await panel.getByLabel('Recovery host').selectOption({ label: 'Kite Field' });
  await panel.getByLabel('Mission departure').fill('1941-12-08T08:00');
  await panel.getByLabel('Allocation unit 1').selectOption({ label: 'Merlin Reconnaissance Squadron' });
  await panel.getByLabel('Allocation quantity 1').fill('2');
  // A new mission starts in waypoint plotting mode.
  await expect(panel.getByRole('button', { name: 'Stop adding waypoints', exact: true })).toBeVisible();
  const canvas = page.locator('canvas.maplibregl-canvas');
  const box = (await canvas.boundingBox())!;
  await page.mouse.click(box.x + box.width * 0.62, box.y + box.height * 0.3);
  await page.mouse.click(box.x + box.width * 0.75, box.y + box.height * 0.25);
  await expect(panel.locator('.waypoints li')).toHaveCount(2);
  await expect(plan.getByText('Feasible', { exact: true })).toBeVisible();
  await panel.getByRole('button', { name: 'Save draft', exact: true }).click();
  await expect(panel.getByRole('status')).toHaveText('Mission saved as draft.');
  await panel.getByRole('button', { name: 'Validate', exact: true }).click();
  await expect(panel.getByRole('status')).toHaveText('Mission validated.');
  await panel.getByRole('button', { name: 'Schedule launch', exact: true }).click();
  await expect(panel.getByRole('status')).toHaveText('Launch scheduled.');
  await expect(queue.getByRole('listitem').filter({ hasText: 'Fictional coastal reconnaissance' })).toContainText('Scheduled');
  await expect(page.getByText('Saved locally', { exact: true })).toBeVisible();
  const saved = await portable(page);
  expect(saved.schemaVersion).toBe(7);
  const mission = saved.aviation.missions.find((item) => item.name === 'Fictional coastal reconnaissance')!;
  expect(mission).toMatchObject({ status: 'Scheduled', type: 'Reconnaissance', originId: 'kite-field', departureAt: '1941-12-08T08:00:00.000Z',
    allocations: [{ unitId: 'merlin-squadron', templateId: 'demo-patrol-boat', quantity: 2 }] });
  expect(mission.waypoints).toHaveLength(2);
  expect(saved.journal.map((item) => item.type)).toEqual(expect.arrayContaining(['Air mission planned', 'Air mission validated', 'Air mission scheduled']));

  // Undo returns to the validated mission; reload keeps the persisted state.
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(queue.getByRole('listitem').filter({ hasText: 'Fictional coastal reconnaissance' })).toContainText('Validated');
  await page.reload();
  await page.getByRole('button', { name: /^Air operations/ }).click();
  await expect(page.locator('.aviation-panel').getByRole('list', { name: 'Mission queue' }).getByRole('listitem')
    .filter({ hasText: 'Fictional coastal reconnaissance' })).toContainText('Validated');
});

test('Airfield inspector shows availability and closes and reopens an airfield', async ({ page }) => {
  test.setTimeout(90_000);
  await openSandbox(page);
  await page.getByRole('button', { name: 'Military', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Search records').fill('Kite Field');
  await dialog.getByRole('button', { name: /^Kite Field/ }).first().click();
  await dialog.getByRole('button', { name: 'Locate', exact: true }).click();
  const summary = page.locator('.aviation-summary');
  const condition = summary.locator('.condition');
  await expect(condition).toHaveText('Operational');
  await expect(summary.getByText('Merlin Reconnaissance Squadron')).toBeVisible();
  // Merlin: 6 present, 4 operational, 1 unserviceable, 1 other; the sweep holds 2.
  const merlin = summary.locator('.availability').filter({ hasText: 'Merlin' }).locator('tbody tr').first();
  await expect(merlin.locator('td')).toHaveText(['Demonstration patrol aircraft', '6', '4', '1', '1', /\d/, '0', '0', /\d/]);
  await summary.getByText('Change airfield condition').click();
  await summary.getByLabel('Airfield condition reason').fill('Fictional raid');
  await summary.getByRole('button', { name: 'Close airfield', exact: true }).click();
  await expect(condition).toHaveText('Closed');
  await summary.getByLabel('Airfield condition reason').fill('Fictional repairs complete');
  await summary.getByRole('button', { name: 'Reopen airfield', exact: true }).click();
  await expect(condition).toHaveText('Operational');
  await summary.getByLabel('Show range and radius overlays').check();
  const saved = await portable(page);
  expect(saved.journal.filter((item) => item.type === 'Airfield condition changed').length).toBeGreaterThanOrEqual(3);
});

test('Campaign preview commits aviation fuel and flight phases and restores them on reload', async ({ page }) => {
  test.setTimeout(90000);
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await openSandbox(page);
  const before = await portable(page);
  await page.getByRole('button', { name: 'Campaign clocks', exact: true }).click();
  const panel = page.locator('.campaign-panel').filter({ hasText: 'Regional campaign clocks' });
  await panel.getByLabel('Advance hours').fill('5');
  await panel.getByRole('button', { name: 'Preview advancement', exact: true }).click();
  const flights = page.getByRole('region', { name: 'Air mission progression' });
  await expect(flights.getByText(/Puffin patrol from the moving carrier/)).toBeVisible();
  await expect(flights.getByText(/Loaded 2800.0 L/)).toBeVisible();
  await expect(flights.getByText(/Onboard fuel used/).first()).toBeVisible();
  await panel.getByRole('button', { name: 'Confirm advancement', exact: true }).click();
  await expect(panel.getByRole('status')).toHaveText('Advancement committed.');
  await expect(page.getByText('Saved locally', { exact: true })).toBeVisible();
  const saved = await portable(page);
  const fuel = (scenario: Scenario) => scenario.military.records.find((record) => record.kind === 'ship' && record.id === 'albatross');
  expect(fuel(before)).toMatchObject({ inventories: expect.arrayContaining([expect.objectContaining({ resourceId: 'aviation-fuel', quantity: 7500 })]) });
  expect(fuel(saved)).toMatchObject({ inventories: expect.arrayContaining([expect.objectContaining({ resourceId: 'aviation-fuel', quantity: 4700 })]) });
  expect(saved.journal.at(-1)?.codes).toEqual(expect.arrayContaining(['Air mission launched', 'Air mission completed', 'Resource consumption']));
  await page.reload();
  expect((await portable(page)).aviation).toEqual(saved.aviation);
  expect(pageErrors).toEqual([]);
});
