import { readFile } from 'node:fs/promises';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import type { MilitaryRecord } from '../../packages/domain/military/schema.js';
import type { SharedSnapshot } from '../../packages/shared-campaign/protocol.js';

// Must match the tokens in playwright.shared.config.ts. They exist only in the in-memory demonstration database.
const demoTokens = ['demo-token-a-000000000000000000000000000000', 'demo-token-b-000000000000000000000000000000'];
const api = 'http://127.0.0.1:8797/api/v1';
const frontend = 'http://127.0.0.1:5331';
const campaignName = 'Japan 1941 shared demonstration copy';
const divisionName = 'Imperial Guards Division';
const editedDivisionName = `${divisionName} (shared edit)`;
const revision = (page: Page) => page.getByText(/Live updates · Revision \d+/);

async function client(browser: Browser, token: string) {
  const context = await browser.newContext();
  await context.addCookies([{ name: 'pa_session', value: token, domain: '127.0.0.1', path: '/', httpOnly: true, sameSite: 'Lax' }]);
  // The deployed frontend reads the API address from this element; the demonstration server runs on another port.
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
  await expect(revision(page)).toBeVisible({ timeout: 30_000 });
  return { context, page };
}

async function snapshot(context: BrowserContext): Promise<SharedSnapshot> {
  const list = await (await context.request.get(api + '/campaigns')).json() as { campaigns: { id: string; name: string }[] };
  const id = list.campaigns.find((item) => item.name === campaignName)!.id;
  return await (await context.request.get(api + '/campaigns/' + id)).json() as SharedSnapshot;
}

async function operation(context: BrowserContext, id: string, body: unknown) {
  return context.request.post(api + '/campaigns/' + id + '/operations', { data: body, headers: { origin: frontend } });
}

async function openRecord(page: Page, name: string) {
  await page.getByRole('button', { name: 'Military records', exact: true }).click();
  await page.getByLabel('Search military records').fill(name);
  await page.getByRole('button', { name: new RegExp('^' + name + ' ') }).click();
  await expect(page.locator('.mil-inspector h2')).toHaveText(name);
}

test('Two administrators see, edit and advance one shared Japan campaign', async ({ browser }) => {
  const a = await client(browser, demoTokens[0]);
  const b = await client(browser, demoTokens[1]);
  const start = await snapshot(a.context);
  const status = async (page: Page) => Number(/Revision (\d+)/.exec(await revision(page).textContent() ?? '')![1]);
  expect(await status(a.page)).toBe(start.revision);
  expect(await status(b.page)).toBe(start.revision);

  // B opens an editor on the division before A renames it; B's save must then be rejected as stale.
  await openRecord(b.page, divisionName);
  await b.page.getByRole('button', { name: 'Edit record', exact: true }).click();
  await openRecord(a.page, divisionName);
  await a.page.getByRole('button', { name: 'Edit record', exact: true }).click();
  await a.page.getByRole('form').or(a.page.locator('.mil-record-form')).getByLabel('Name', { exact: true }).fill(editedDivisionName);
  await a.page.getByRole('button', { name: 'Save record', exact: true }).click();
  await expect(revision(b.page)).toHaveText(new RegExp('Revision ' + (start.revision + 1)));
  await expect(b.page.locator('.mil-inspector h2')).toHaveText(editedDivisionName);
  await b.page.locator('.mil-record-form').getByLabel('Name', { exact: true }).fill(`${divisionName} (stale edit)`);
  await b.page.getByRole('button', { name: 'Save record', exact: true }).click();
  await expect(b.page.getByRole('alert')).toContainText(/changed/i);

  // A movement order prepared by A appears for B.
  const division = (await snapshot(a.context)).scenario.military.records.find((item) => item.name === editedDivisionName) as MilitaryRecord & { position: { coordinates: [number, number] } };
  const now = new Date().toISOString();
  const [lon, lat] = division.position.coordinates;
  const order = { id: 'demo-order-1', revision: 'demo-order-1', scenarioId: start.scenario.id, subjectId: division.id, name: 'Shared demonstration march', status: 'Draft',
    origin: { type: 'Current position', coordinates: [lon, lat] }, plannedFrom: [lon, lat],
    waypoints: [{ id: 'w1', coordinates: [lon, lat] }, { id: 'w2', coordinates: [lon + 0.2, lat] }], legs: [{ id: 'l1', from: 'w1', to: 'w2', mode: 'off-road' }],
    acknowledgements: [], createdAt: now, updatedAt: now };
  expect((await operation(a.context, start.id, { kind: 'order.save', order, status: 'Draft', expected: null })).status()).toBe(200);
  await b.page.getByRole('button', { name: 'Movement orders', exact: true }).click();
  await expect(b.page.getByText('Shared demonstration march').first()).toBeVisible();

  // B goes offline; A advances the campaign; B recovers the missed revisions after reconnecting.
  await b.context.setOffline(true);
  await a.page.getByRole('button', { name: 'Regional clocks', exact: true }).click();
  await a.page.getByLabel('Advance hours').fill('2');
  await a.page.getByRole('button', { name: 'Preview advancement', exact: true }).click();
  await a.page.getByRole('region', { name: 'Advancement preview' }).getByRole('button', { name: 'Confirm advancement', exact: true }).click();
  const after = await snapshot(a.context);
  expect(after.scenario.campaignDate).toBe('1941-12-08T02:00:00.000Z');
  await expect(revision(a.page)).toHaveText(new RegExp('Revision ' + after.revision));
  await b.context.setOffline(false);
  await expect(revision(b.page)).toHaveText(new RegExp('Revision ' + after.revision), { timeout: 30_000 });
  await expect(b.page.getByText('08 Dec 1941, 02:00 UTC')).toBeVisible();

  // The portable export of the shared campaign opens in local mode.
  const download = a.page.waitForEvent('download');
  await a.page.getByRole('button', { name: 'Export portable scenario', exact: true }).click();
  const exported = JSON.parse(await readFile((await (await download).path())!, 'utf8'));
  expect(exported.military.records).toEqual(after.scenario.military.records);
  expect(exported.campaignDate).toBe('1941-12-08T02:00:00.000Z');
  await a.page.screenshot({ path: 'test-results/shared-demo-a.png' });
  await b.page.screenshot({ path: 'test-results/shared-demo-b.png' });
});

test('An administrator bulk-edits a shared campaign and reverses the change on the server', async ({ browser }) => {
  const a = await client(browser, demoTokens[0]);
  const b = await client(browser, demoTokens[1]);
  await openRecord(a.page, '16th Division');
  await openRecord(b.page, '16th Division');
  await expect(b.page.locator('.mil-inspector')).toContainText('Available');
  await a.page.getByLabel(/Include in bulk selection/).check();
  await a.page.getByRole('button', { name: 'Administration', exact: true }).click();
  const bulk = a.page.getByRole('region', { name: 'Bulk edit' });
  await bulk.getByLabel('Unit status').selectOption('Limited');
  await bulk.getByRole('button', { name: 'Preview bulk edit', exact: true }).click();
  await expect(bulk.getByText('1 records will change')).toBeVisible();
  await bulk.getByRole('button', { name: 'Apply to 1 records', exact: true }).click();
  await expect(bulk.getByText('Applied to 1 records as one change.')).toBeVisible();
  await expect(b.page.locator('.mil-inspector')).toContainText('Limited');

  const history = a.page.getByRole('region', { name: 'Change history' });
  const entry = history.getByRole('listitem').filter({ hasText: /Bulk edit · 1 records/ }).first();
  await entry.getByRole('button', { name: 'Reverse', exact: true }).click();
  await entry.getByLabel(/Reason for reversing/).fill('Fictional reversal test');
  await entry.getByRole('button', { name: 'Reverse change', exact: true }).click();
  await expect(b.page.locator('.mil-inspector')).toContainText('Available');
  await expect(history.getByText(/Reversed revision \d+ · Bulk edit/)).toBeVisible();
  await expect(history.getByText(/reversed by r\d+/)).toBeVisible();
});

test('An administrator creates a campaign clock region from a polygon and both clients receive it', async ({ browser }) => {
  const a = await client(browser, demoTokens[0]);
  const b = await client(browser, demoTokens[1]);
  const start = await snapshot(a.context);
  const layer = { id: 'fictional-test-layer', name: 'Fictional test layer', kind: 'Regions', visible: true, opacity: 1, color: '#336699',
    editable: true, minZoom: 0, maxZoom: 22, source: 'Fictional test fixture' };
  expect((await operation(a.context, start.id, { kind: 'layer.save', layer, expected: null })).status()).toBe(200);
  const now = new Date().toISOString();
  const feature = { id: 'fictional-region-boundary', layerId: layer.id, name: 'Fictional test boundary', properties: {}, createdAt: now, updatedAt: now,
    geometry: { type: 'Polygon', coordinates: [[[120, 10], [125, 10], [125, 15], [120, 15], [120, 10]]] } };
  expect((await operation(a.context, start.id, { kind: 'feature.save', feature, expected: null })).status()).toBe(200);

  await a.page.getByRole('button', { name: 'Administration', exact: true }).click();
  await a.page.getByText('Campaign regions', { exact: true }).click();
  const regions = a.page.getByRole('region', { name: 'Campaign regions' });
  await regions.getByText('New region', { exact: true }).click();
  await regions.getByLabel('Name').fill('Fictional test region');
  await regions.getByLabel('Boundary feature').selectOption({ label: 'Fictional test boundary' });
  await regions.getByRole('button', { name: 'Create region', exact: true }).click();
  await expect(regions.getByText('Region created.')).toBeVisible();
  await expect.poll(async () => (await snapshot(b.context)).scenario.campaign.regions.map((item) => item.name)).toContain('Fictional test region');
  await expect(regions.getByText('Fictional test region', { exact: true })).toBeVisible();
});
