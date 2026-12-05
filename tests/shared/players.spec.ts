import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import type { SharedSnapshot } from '../../packages/shared-campaign/protocol.js';
// Must match playwright.shared.config.ts. These sessions exist only in the in-memory demonstration database.
const playerTokens: Record<string, string> = Object.fromEntries(['umpire', 'assistant', 'kestrelGround', 'kestrelAir', 'corvidGround', 'liaison']
  .map((key) => [key, ('demo-' + key.toLowerCase() + '-').padEnd(43, '0')]));

// Several independent browser sessions on the fictional Kestrel–Corvid campaign (packages/shared-campaign/demo.ts).
const api = 'http://127.0.0.1:8797/api/v1';
const frontend = 'http://127.0.0.1:5331';
const campaignName = 'Fictional Kestrel–Corvid multiplayer demonstration';
const live = (page: Page) => page.getByText(/Live updates · Revision \d+/);

async function client(browser: Browser, account: keyof typeof playerTokens | string) {
  const context = await browser.newContext();
  await context.addCookies([{ name: 'pa_session', value: playerTokens[account], domain: '127.0.0.1', path: '/', httpOnly: true, sameSite: 'Lax' }]);
  await context.addInitScript((url) => {
    document.addEventListener('DOMContentLoaded', () => {
      const meta = document.createElement('meta');
      meta.name = 'atlas-shared-api';
      meta.content = url;
      document.head.append(meta);
    });
  }, api);
  const page = await context.newPage();
  await page.goto('/?mode=shared');
  await page.getByRole('button', { name: new RegExp(campaignName) }).click();
  await expect(live(page)).toBeVisible({ timeout: 30_000 });
  return { context, page };
}

async function campaignId(context: BrowserContext) {
  const list = await (await context.request.get(api + '/campaigns')).json() as { campaigns: { id: string; name: string }[] };
  return list.campaigns.find((item) => item.name === campaignName)!.id;
}
async function snapshot(context: BrowserContext) {
  return await (await context.request.get(api + '/campaigns/' + await campaignId(context))).json() as SharedSnapshot;
}
const panel = (page: Page, name: string) => page.getByRole('navigation', { name: 'Shared campaign views' }).getByRole('button', { name, exact: true }).click();

test('Players on opposing sides receive different information, submit orders and see only their own results', async ({ browser }) => {
  test.setTimeout(300_000);
  const umpire = await client(browser, 'umpire');
  const ground = await client(browser, 'kestrelGround');
  const air = await client(browser, 'kestrelAir');
  const corvid = await client(browser, 'corvidGround');
  const id = await campaignId(umpire.context);

  // One authoritative campaign, four different read models.
  const views = await Promise.all([umpire, ground, air, corvid].map((item) => snapshot(item.context)));
  const names = views.map((view) => new Set(view.scenario.military.records.map((record) => record.name)));
  expect(names[0].has('Corvid 1st Division') && names[0].has('Heron Division') && names[0].has('Lark Company')).toBe(true);
  expect(names[1].has('Heron Division')).toBe(true);
  expect(names[1].has('Corvid 1st Division')).toBe(false);
  expect(names[1].has('Lark Company')).toBe(false);
  expect(names[3].has('Corvid 1st Division')).toBe(true);
  expect(names[3].has('Heron Division')).toBe(false);
  expect(new Set(views.map((view) => JSON.stringify(view.scenario.military.records))).size).toBe(4);

  // The player workspace: forces, intelligence reports rather than enemy records, and no administration.
  await expect(ground.page.getByRole('navigation', { name: 'Shared campaign views' }).getByRole('button', { name: 'Review queue' })).toHaveCount(0);
  await panel(ground.page, 'Intelligence');
  await expect(ground.page.getByRole('button', { name: /Enemy division west of the Kestrel River/ })).toBeVisible();
  await ground.page.getByRole('button', { name: /Enemy division west of the Kestrel River/ }).click();
  await expect(ground.page.getByRole('article', { name: 'Intelligence contact' })).toContainText('Probably a Corvid infantry division');
  await panel(corvid.page, 'Intelligence');
  await expect(corvid.page.getByRole('button', { name: /Naval force east of the sea sector/ })).toBeVisible();
  await expect(corvid.page.getByText('Enemy division west of the Kestrel River')).toHaveCount(0);

  // The ground commander plots a route with the movement planner and submits it for approval.
  await panel(ground.page, 'Forces');
  await ground.page.getByRole('region', { name: 'Formations under your command' }).getByRole('button', { name: /^Fern Regiment/ }).click();
  await ground.page.getByRole('button', { name: 'Locate', exact: true }).click();
  await ground.page.waitForTimeout(1500);
  await panel(ground.page, 'Orders');
  await ground.page.getByLabel('Formation to move').selectOption({ label: 'Fern Regiment' });
  await ground.page.getByRole('button', { name: 'Plot route on the map' }).click();
  const canvas = ground.page.locator('.shared-canvas .canvas canvas').first();
  const box = (await canvas.boundingBox())!;
  await canvas.click({ position: { x: box.width / 2 - 50, y: box.height / 2 + 30 } });
  await ground.page.getByRole('button', { name: 'Check feasibility' }).click();
  await expect(ground.page.getByRole('region', { name: 'Movement feasibility' })).toContainText(/km/);
  await ground.page.getByRole('button', { name: 'Submit for approval' }).click();
  await expect(ground.page.getByRole('article', { name: 'Order ground-movement' })).toContainText('Submitted');

  // The air commander proposes a reconnaissance mission through the server's feasibility check.
  await panel(air.page, 'Orders');
  await air.page.getByLabel('Order type').selectOption('air-mission');
  await air.page.getByLabel('Air unit').selectOption({ index: 1 });
  await air.page.getByLabel('Mission name').fill('Dawn reconnaissance');
  await air.page.getByRole('button', { name: 'Submit for approval' }).click();
  await expect(air.page.getByRole('article', { name: 'Order air-mission' })).toContainText(/Submitted/);

  // Players cannot act on the authoritative campaign directly, whatever the interface shows.
  const direct = await ground.context.request.post(api + '/campaigns/' + id + '/operations', { headers: { origin: frontend },
    data: { kind: 'resource.adjust', entityId: 'fern-regiment', resourceId: 'general-supplies', quantity: 999, reason: 'Bypass', expected: 'x' } });
  expect(direct.status()).toBe(403);
  const enemy = await ground.context.request.post(api + '/campaigns/' + id + '/player', { headers: { origin: frontend }, data: { kind: 'submission.save',
    expected: null, submit: true, payload: { kind: 'replenishment', replenishment: { entityId: 'corvid-1-div', resourceId: 'general-supplies', quantity: 5, reason: 'x' } } } });
  expect(enemy.status()).toBe(404);
  expect(await enemy.text()).not.toContain('Corvid 1st');

  // The umpire reviews the queue and approves the movement; approval goes through the existing scheduling.
  await panel(umpire.page, 'Review queue');
  const movement = umpire.page.getByRole('button', { name: /Ground movement.*Fern Regiment/ });
  await expect(movement).toBeVisible();
  await movement.click();
  await umpire.page.getByRole('button', { name: 'Approve', exact: true }).click();
  await panel(ground.page, 'Orders');
  await expect(ground.page.getByRole('article', { name: 'Order ground-movement' })).toContainText(/Approved|Scheduled|Executing/, { timeout: 20_000 });
  await expect.poll(async () => (await snapshot(umpire.context)).scenario.orders.some((order) => order.subjectId === 'fern-regiment' && order.status === 'Ready')).toBe(true);

  // Manual adjudication with a different disclosure for each side.
  await panel(umpire.page, 'Adjudication');
  const form = umpire.page.getByRole('form', { name: 'Adjudication form' });
  await form.getByLabel('Title').fill('Skirmish at the river crossing');
  await form.getByLabel('Authoritative outcome (umpires only)').fill('Corvid Guard Regiment loses 120 men; Fern Regiment loses 40.');
  await form.getByRole('button', { name: 'Add disclosure' }).click();
  await form.getByRole('button', { name: 'Add disclosure' }).click();
  const kestrelReport = form.locator('[aria-label="Disclosure 1"]'), corvidReport = form.locator('[aria-label="Disclosure 2"]');
  await kestrelReport.getByLabel('Audience member').selectOption({ label: 'Kestrel Federation' });
  await kestrelReport.getByLabel('Report title').fill('Contact at the river crossing');
  await kestrelReport.getByLabel('What this audience learns').fill('Our patrols exchanged fire with an enemy force of unknown size.');
  await corvidReport.getByLabel('Audience member').selectOption({ label: 'Corvid Union' });
  await corvidReport.getByLabel('Report title').fill('Guard Regiment engaged');
  await corvidReport.getByLabel('What this audience learns').fill('The Guard Regiment repelled a probe and lost 120 men.');
  await form.getByRole('button', { name: 'Record adjudication' }).click();
  await expect(umpire.page.getByRole('article', { name: 'Recorded adjudication' })).toContainText('Skirmish at the river crossing');
  await panel(ground.page, 'Activity');
  await expect(ground.page.getByRole('article', { name: 'Adjudication report' })).toContainText('Our patrols exchanged fire', { timeout: 20_000 });
  await expect(ground.page.getByText('loses 120 men')).toHaveCount(0);
  await panel(corvid.page, 'Activity');
  await expect(corvid.page.getByRole('article', { name: 'Adjudication report' })).toContainText('repelled a probe', { timeout: 20_000 });
  await expect(corvid.page.getByText('Contact at the river crossing')).toHaveCount(0);

  // Regional advancement by the umpire; players keep only their own picture.
  await panel(umpire.page, 'Regional clocks');
  await umpire.page.getByLabel('Advance hours').fill('2');
  await umpire.page.getByRole('button', { name: 'Preview advancement', exact: true }).click();
  await umpire.page.getByRole('region', { name: 'Advancement preview' }).getByRole('button', { name: 'Confirm advancement', exact: true }).click();
  await expect(live(umpire.page)).toBeVisible();
  const after = await snapshot(corvid.context);
  expect(after.scenario.military.records.some((record) => record.id === 'fern-regiment')).toBe(false);
  expect(JSON.stringify(after.play)).not.toContain('Fern');

  // The umpire previews the Corvid commander's view, served by the server's restricted read model.
  await panel(umpire.page, 'Players');
  await umpire.page.getByRole('group', { name: 'Member Corvid ground commander' }).or(umpire.page.locator('[aria-label="Member Corvid ground commander"]'))
    .getByRole('button', { name: "Preview this player's view" }).click();
  await expect(umpire.page.getByText(/Preview of Corvid ground commander/)).toBeVisible();
  await panel(umpire.page, 'Forces');
  await expect(umpire.page.getByText('Heron Division')).toHaveCount(0);
  await umpire.page.getByRole('button', { name: 'Back to administration' }).click();
  await expect(live(umpire.page)).toBeVisible();

  for (const item of [umpire, ground, air, corvid]) await item.context.close();
});
