import { expect, test, type Page } from '@playwright/test';
import type { Scenario } from '../../packages/domain/model.js';

// All analytical data comes from the bundled fictional fixture and Natural Earth; no live provider is used.
async function sandbox(page: Page) {
  await page.addInitScript(() => {
    if (!localStorage.getItem('atlas.reference.v1')) localStorage.setItem('atlas.reference.v1', '{"mode":"offline"}');
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Western Pacific sandbox', exact: true }).click();
  await page.getByRole('button', { name: 'Terrain & Movement sandbox', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Fictional Terrain & Movement sandbox', exact: true })).toBeVisible();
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
async function selectOrder(page: Page, name: string) {
  await page.getByRole('button', { name: 'Movement orders', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Search movement orders').fill(name);
  await dialog.getByRole('button', { name: new RegExp('^' + name) }).click();
  return page.getByRole('region', { name: 'Movement order inspector' });
}
async function assess(page: Page, name: string) {
  const inspector = await selectOrder(page, name);
  await inspector.getByRole('button', { name: /^(Assess|Reassess) route$/ }).click();
  await expect(inspector.locator('.assessment .metric')).toBeVisible();
  return inspector;
}
async function startAndPreview(inspector: ReturnType<Page['getByRole']>, hours: string) {
  await inspector.getByRole('button', { name: 'Start execution', exact: true }).click();
  await inspector.getByLabel('Advance hours').fill(hours);
  await inspector.getByRole('button', { name: 'Preview advance', exact: true }).click();
  await expect(inspector.getByText(/^Preview ·/)).toBeVisible();
}
type Pose = { coordinates: [number, number]; heading: number };
/** Resolve physical poses with the domain resolver served by the dev server (the spec runner cannot import TS modules). */
async function poses(page: Page, s: Scenario): Promise<Record<string, Pose>> {
  return page.evaluate(async ({ records, root }) => {
    const module = await import(/* @vite-ignore */ '/@fs' + root + '/packages/domain/military/positions.ts');
    return Object.fromEntries(module.resolvePoses(records));
  }, { records: s.military.records, root: process.cwd() });
}
const mapCenter = async (page: Page) => {
  const box = (await page.locator('canvas.maplibregl-canvas').boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};

test('Analytical terrain inspection shows modern land cover, corrections and effective values', async ({ page }) => {
  test.setTimeout(60000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await sandbox(page);
  await page.getByText('Analytical terrain', { exact: true }).click();
  await expect(page.getByText(/Fictional Kestrel terrain fixture|fictional-kestrel-fixture|Kestrel/).first()).toBeVisible();
  await page.getByRole('button', { name: 'Inspect terrain at a map point', exact: true }).click();
  const center = await mapCenter(page);
  await page.mouse.click(center.x, center.y);
  const inspector = page.getByRole('region', { name: 'Terrain inspector' });
  await expect(inspector).toBeVisible();
  await expect(inspector.getByRole('row', { name: /^Land cover/ })).toContainText(/%/);
  await expect(inspector.getByRole('row', { name: /^Slope/ })).toContainText('°');
  await expect(inspector.getByText(/^Data (complete|partial)/)).toBeVisible();
  // Visualization layer renders without errors.
  await page.getByLabel('Analytical layer').selectOption('Land cover');
  await page.getByLabel('Analytical layer').selectOption('Data completeness');
  await page.getByLabel('Analytical layer').selectOption('Off');
  // The real-data pilot registers from the locally served manifest; its tiles load on demand.
  await page.getByRole('button', { name: 'Register Singapore and Johor pilot dataset', exact: true }).click();
  await expect(page.getByText(/Singapore and southern Johor analytical pilot \(modern baseline\) · Available · Modern baseline/)).toBeVisible();
  const tile = await page.evaluate(async () => (await fetch('/terrain/singapore-johor-pilot/2/1.paat')).status);
  expect(tile).toBe(200);
  expect((await portable(page)).terrain.datasets.map((item) => item.id)).toEqual(['fictional-kestrel-fixture', 'singapore-johor-pilot']);
  expect(errors).toEqual([]);
});

test('Creating and changing a historical correction changes effective terrain and stales the route assessment', async ({ page }) => {
  test.setTimeout(90000);
  await sandbox(page);
  const kestrel = await assess(page, 'Kestrel road');
  await expect(kestrel.getByText(/^Terrain assessment/).locator('xpath=following-sibling::dd[1]')).toHaveText('Current');
  await page.getByRole('button', { name: 'Close inspector' }).click();
  // Draw a correction polygon around the map center.
  await page.getByRole('button', { name: /^Fictional historical terrain corrections \d+$/ }).click();
  await page.getByRole('button', { name: 'Polygon', exact: true }).click();
  const c = await mapCenter(page);
  for (const [dx, dy] of [[-30, -30], [30, -30], [30, 30], [-30, 30]]) await page.mouse.click(c.x + dx, c.y + dy);
  await page.getByRole('button', { name: 'Finish', exact: true }).click();
  const form = page.locator('.correction-form');
  await expect(form).toBeVisible();
  await form.getByLabel('Dominant land cover').selectOption('swamp');
  await form.getByLabel('Wetness (0–1)').fill('0.9');
  await form.getByLabel('Correction evidence').selectOption('Fictional');
  await form.getByRole('button', { name: 'Save terrain correction', exact: true }).click();
  await expect(page.getByText('Saved locally')).toBeVisible();
  // The inspector opened and narrowed the map: center the new polygon before probing its middle.
  await page.getByRole('button', { name: 'Fit feature', exact: true }).click();
  await page.waitForTimeout(1200);
  await page.getByText('Analytical terrain', { exact: true }).click();
  await page.getByRole('button', { name: 'Inspect terrain at a map point', exact: true }).click();
  const middle = await mapCenter(page);
  await page.mouse.click(middle.x, middle.y);
  const inspector = page.getByRole('region', { name: 'Terrain inspector' });
  await expect(inspector.getByRole('row', { name: /^Land cover/ })).toContainText('Swamp 100%');
  await expect(inspector.getByRole('row', { name: /^Wetness/ })).toContainText('Historical: New polygon');
  const s = await portable(page);
  expect(s.journal.some((event) => event.type === 'Terrain correction created' || event.type === 'Terrain correction modified')).toBe(true);
  // Changing a correction crossed by the Kestrel route makes its assessment stale.
  await page.getByRole('button', { name: 'Close terrain inspector', exact: true }).click();
  await page.getByRole('button', { name: /Fictional smaller 1941 settlement/ }).click();
  await page.locator('.correction-form').getByLabel('Priority').fill('3');
  await page.locator('.correction-form').getByRole('button', { name: 'Save terrain correction', exact: true }).click();
  const again = await selectOrder(page, 'Kestrel road');
  await expect(again.getByText(/^Terrain assessment/).locator('xpath=following-sibling::dd[1]')).toHaveText(/Stale \(overrides\)/);
});

test('Mobility profiles are editable and routes are assessed with warnings', async ({ page }) => {
  test.setTimeout(60000);
  await sandbox(page);
  await page.getByRole('button', { name: 'Movement orders', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByText('Mobility profiles and movement rules', { exact: true }).click();
  const field = dialog.getByLabel('Mobility configuration (JSON)');
  const config = JSON.parse(await field.inputValue());
  config.profiles.push({ ...config.profiles[0], id: 'demo-cyclist', name: 'Fictional cyclist battalion', roadMetersPerHour: 12000 });
  await field.fill(JSON.stringify(config));
  await dialog.getByRole('button', { name: 'Save mobility configuration', exact: true }).click();
  await page.keyboard.press('Escape');
  expect((await portable(page)).mobility.profiles.map((item) => item.id)).toContain('demo-cyclist');
  // Off-road route with unknown crossing and missing data.
  const heron = await assess(page, 'Heron');
  await expect(heron.locator('.assessment .metric')).toHaveText('Incomplete');
  await expect(heron.getByText('Kestrel River · Unknown', { exact: false })).toBeVisible();
  await expect(heron.getByText(/crosses wetland/).first()).toBeVisible();
  // Historical road route with a bridge.
  const kestrel = await assess(page, 'Kestrel road');
  await expect(kestrel.locator('.assessment .metric')).toHaveText('Feasible');
  await expect(kestrel.getByText(/Kestrel River · Passable/)).toBeVisible();
  await expect(kestrel.getByText(/Estimated moving time/)).toBeVisible();
});

test('Ground execution previews, discards, commits, pauses, resumes, reloads and undoes', async ({ page }) => {
  test.setTimeout(90000);
  await sandbox(page);
  const before = await portable(page);
  const inspector = await assess(page, 'Kestrel road');
  await startAndPreview(inspector, '2');
  await expect(inspector.getByText(/9 km in 2 h 0 min/)).toBeVisible();
  await inspector.getByRole('button', { name: 'Discard preview', exact: true }).click();
  await expect(inspector.getByText(/^Preview ·/)).toBeHidden();
  const start = await poses(page, before);
  expect((await poses(page, await portable(page)))['kestrel-division']).toEqual(start['kestrel-division']);
  await inspector.getByRole('button', { name: 'Preview advance', exact: true }).click();
  await inspector.getByRole('button', { name: 'Confirm advance', exact: true }).click();
  await expect(inspector.locator('.execution-panel .metric')).toHaveText(/^Active · 9 km of/);
  const moved = await portable(page), now = await poses(page, moved);
  expect(now['kestrel-division'].coordinates).not.toEqual(start['kestrel-division'].coordinates);
  for (const follower of ['ash-regiment', 'brass-motor']) expect(now[follower].coordinates).not.toEqual(start[follower].coordinates);
  expect(now['fern-regiment']).toEqual(start['fern-regiment']);
  expect(moved.campaignDate).toBe(before.campaignDate);
  expect(moved.journal.at(-1)!.type).toBe('Execution advanced');
  await inspector.getByRole('button', { name: 'Pause execution', exact: true }).click();
  await expect(inspector.locator('.execution-panel .metric')).toHaveText(/^Paused ·/);
  await expect(inspector.getByRole('button', { name: 'Preview advance', exact: true })).toBeHidden();
  await inspector.getByRole('button', { name: 'Resume execution', exact: true }).click();
  await expect(inspector.locator('.execution-panel .metric')).toHaveText(/^Active ·/);
  // Undo the resume, pause and advance (history is per session): the root returns to the origin. Redo restores it.
  for (let i = 0; i < 3; i++) await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(inspector.locator('.execution-panel .metric')).toHaveText(/^Active · 0 km of/);
  expect((await poses(page, await portable(page)))['kestrel-division']).toEqual(start['kestrel-division']);
  for (let i = 0; i < 3; i++) await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect(inspector.locator('.execution-panel .metric')).toHaveText(/^Active · 9 km of/);
  await expect(page.getByText('Saved locally')).toBeVisible();
  await page.reload();
  const reloaded = await selectOrder(page, 'Kestrel road');
  await expect(reloaded.locator('.execution-panel .metric')).toHaveText(/^Active · 9 km of/);
  expect((await poses(page, await portable(page)))['kestrel-division']).toEqual(now['kestrel-division']);
});

test('Naval execution moves the task force, turns it and carries hosted aircraft', async ({ page }) => {
  test.setTimeout(60000);
  await sandbox(page);
  const before = await portable(page);
  const inspector = await assess(page, 'Tern');
  await startAndPreview(inspector, '1');
  await inspector.getByRole('button', { name: 'Confirm advance', exact: true }).click();
  await expect(inspector.locator('.execution-panel .metric')).toHaveText(/^Active · 25\.93 km of/);
  const after = await portable(page), a = await poses(page, after), b = await poses(page, before);
  const root = after.military.records.find((item) => item.id === 'tern-force')!;
  expect('heading' in root && root.heading).not.toBe(0);
  expect(a['tern-force'].coordinates).not.toEqual(b['tern-force'].coordinates);
  expect(a['puffin-flight'].coordinates).toEqual(a['albatross'].coordinates);
  expect(a['skua'].coordinates).not.toEqual(b['skua'].coordinates);
  expect(a['skua'].heading).toBeCloseTo(a['tern-force'].heading, 6);
});

test('Switching visual basemaps does not change analytical results, and exports reopen with execution state', async ({ page }) => {
  test.setTimeout(90000);
  await page.route('https://tiles.openfreemap.org/**', (route) => route.abort());
  await sandbox(page);
  const inspector = await assess(page, 'Copper road and rail');
  const summary = await inspector.locator('.assessment').innerText();
  await inspector.getByRole('button', { name: 'Start execution', exact: true }).click();
  await inspector.getByLabel('Advance hours').fill('1');
  await inspector.getByRole('button', { name: 'Preview advance', exact: true }).click();
  await inspector.getByRole('button', { name: 'Confirm advance', exact: true }).click();
  await page.getByLabel('Basemap mode').selectOption('modern');
  await expect(page.getByText(/Online basemap unavailable/)).toBeVisible();
  await inspector.getByRole('button', { name: 'Reassess route', exact: true }).click();
  const analyticalText = (value: string) => value.replace(/assessed [^·]+·/, '').replace(/^Effective .+UTC$/m, '');
  expect(analyticalText(await inspector.locator('.assessment').innerText())).toBe(analyticalText(summary));
  const exported = await portable(page);
  expect(exported.executions).toHaveLength(1);
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await page.getByLabel('Import file').setInputFiles({ name: 'with-execution.pw4.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(exported)) });
  await page.getByRole('dialog').getByRole('button', { name: 'Import', exact: true }).click();
  const reopened = await portable(page);
  expect(reopened.id).not.toBe(exported.id);
  expect(reopened.executions.map((item) => item.distanceMeters)).toEqual(exported.executions.map((item) => item.distanceMeters));
  const order = await selectOrder(page, 'Copper road and rail');
  await expect(order.locator('.execution-panel .metric')).toHaveText(/^Active ·/);
});

test('A mapped island between raster samples blocks the fictional naval route and exposes exact distances', async ({ page }) => {
  await sandbox(page);
  const s = await portable(page), order = s.orders.find((item) => item.name.startsWith('Tern'))!;
  const layer = s.layers.find((item) => item.kind === 'Terrain corrections')!;
  const island = { id: 'browser-small-island', layerId: layer.id, name: 'Fictional narrow island',
    createdAt: s.createdAt, updatedAt: s.updatedAt,
    geometry: { type: 'Polygon', coordinates: [[[125.639, 17.167], [125.645, 17.167], [125.645, 17.168],
      [125.639, 17.168], [125.639, 17.167]]] },
    properties: { terrainCorrection: { evidence: 'Fictional', terrain: { surface: 'land' } } } };
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await page.getByLabel('Import file').setInputFiles({ name: 'narrow-island.pw4.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ ...s, name: 'Fictional island review', features: [...s.features, island] })) });
  await page.getByRole('dialog').getByRole('button', { name: 'Import', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Fictional island review', exact: true })).toBeVisible();
  const inspector = await assess(page, 'Tern');
  await expect(inspector.locator('.assessment .metric')).toHaveText('Blocked');
  await expect(inspector.getByRole('button', { name: /route intersects land/ }).first()).toBeVisible();
  await expect(inspector.getByRole('button', { name: 'Start execution', exact: true })).toBeDisabled();
  const stored = (await portable(page)).assessments.find((item) => item.orderId === order.id)!;
  expect(stored.diagnostics.find((item) => item.featureId === island.id)?.to).toBeGreaterThan(0);
});

test('Luzon layers register with source metadata and analysis can be toggled independently from coverage display', async ({ page }) => {
  await sandbox(page);
  await page.getByText('Analytical terrain', { exact: true }).click();
  await page.getByRole('button', { name: 'Register Luzon pilot datasets', exact: true }).click();
  const line = page.getByText('Luzon modern coast and inland water · Available · Coarse reference', { exact: true });
  await line.click();
  await expect(page.getByText(/Natural Earth 1:10m land · Public domain/)).toBeVisible();
  await page.getByLabel('Analytical layer', { exact: true }).selectOption('Dataset coverage');
  await page.getByRole('button', { name: 'Disable analysis', exact: true }).click();
  await expect(page.getByText('Luzon modern coast and inland water · Disabled · Coarse reference', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Analytical layer', { exact: true })).toHaveValue('Dataset coverage');
});

test('A discovered bridge can be registered, destroyed, repaired and reloaded with the same ID', async ({ page }) => {
  test.setTimeout(90000);
  await sandbox(page);
  await page.getByRole('button', { name: /^Fictional Kestrel roads \d+$/ }).click();
  await page.getByRole('button', { name: 'Show inspector', exact: true }).click();
  await page.getByRole('button', { name: /^Kestrel Meadow Road$/ }).click();
  await page.getByRole('button', { name: 'Fit feature', exact: true }).click();
  await page.getByRole('button', { name: 'Close inspector', exact: true }).click();
  await page.getByText('Infrastructure crossings', { exact: true }).click();
  await expect(async () => {
    await page.getByRole('button', { name: 'Discover crossings in map view', exact: true }).click({ timeout: 1500 });
    await expect(page.getByRole('button', { name: /^Kestrel Meadow Road road bridge · Inferred/ })).toBeVisible({ timeout: 1500 });
  }).toPass({ timeout: 12000 });
  await page.getByRole('button', { name: /^Kestrel Meadow Road road bridge · Inferred/ }).click();
  const details = page.getByRole('region', { name: 'Crossing details' });
  await details.getByRole('button', { name: 'Register crossing', exact: true }).click();
  await details.getByText(/^Campaign condition \(/).click();
  await details.getByLabel('New condition').selectOption('Destroyed');
  await details.getByLabel('Condition reason').fill('Fictional bridge damage');
  await details.getByRole('button', { name: 'Record campaign condition', exact: true }).click();
  await expect(details.getByText('bridge · Destroyed · Inferred', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Kestrel Valley Road road bridge · .*Operational|^Kestrel Road Bridge · .*Operational/ })).toBeVisible();

  await details.getByLabel('New condition').selectOption('Operational');
  await details.getByLabel('Condition effective from time (UTC)').fill('18:00');
  await details.getByLabel('Condition reason').fill('Fictional repair');
  await details.getByRole('button', { name: 'Record campaign condition', exact: true }).click();
  await expect(page.getByText('Saved locally', { exact: true })).toBeVisible();
  const saved = await portable(page);
  const bridge = saved.features.find((item) => item.name === 'Kestrel Meadow Road road bridge')!;
  const matching = (scenario: Scenario) => scenario.infrastructureConditions.filter((item) => item.featureId === bridge.id);
  expect(matching(saved).map((item) => item.condition)).toEqual(['Destroyed', 'Operational']);
  expect(saved.journal.filter((item) => item.type === 'Crossing registered').map((item) => item.changes[0].recordId)).toContain(bridge.id);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Fictional Terrain & Movement sandbox', exact: true })).toBeVisible();
  const reloaded = await portable(page);
  expect(reloaded.features.find((item) => item.id === bridge.id)).toEqual(bridge);
  expect(matching(reloaded)).toEqual(matching(saved));
});
