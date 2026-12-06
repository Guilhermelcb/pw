import { expect, test, type Page } from '@playwright/test';

async function exportScenario(page: Page) {
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download', exact: true }).click();
  const chunks = [];
  for await (const chunk of await (await download).createReadStream()) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString());
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    if (!localStorage.getItem('atlas.reference.v1')) localStorage.setItem('atlas.reference.v1', '{"mode":"offline"}');
  });
});

test('Fictional formation, ship and hosted squadron positions survive map edits and reload', async ({ page }) => {
  test.setTimeout(60000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  await page.getByRole('button', { name: 'Western Pacific sandbox', exact: true }).click();
  await page.getByRole('button', { name: 'Military sandbox', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Fictional Western Pacific military sandbox', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Military', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Search records').fill('Seaward Group');
  await dialog.getByRole('button', { name: 'Seaward Group Naval formation' }).click();
  await dialog.getByRole('button', { name: 'Locate', exact: true }).click();
  await expect(page.locator('.right').getByRole('heading', { name: 'Seaward Group', exact: true })).toBeVisible();
  const canvas = page.locator('canvas.maplibregl-canvas');
  const inspector = page.locator('.right');
  await inspector.getByRole('button', { name: 'Locate', exact: true }).click();
  await expect(page.getByText('Zoom 6.00', { exact: true })).toBeVisible();
  await canvas.click({ position: { x: 75, y: 220 } });
  await expect(inspector.getByRole('heading', { name: 'Seaward Group', exact: true })).toHaveCount(0);
  const viewport = (await canvas.boundingBox())!;
  await expect(async () => {
    await canvas.click({ position: { x: viewport.width / 2, y: viewport.height / 2 } });
    await expect(inspector.getByRole('heading', { name: 'Seaward Group', exact: true })).toBeVisible({ timeout: 500 });
  }).toPass({ timeout: 8000 });
  await inspector.getByRole('button', { name: 'Reposition on map', exact: true }).click();
  await canvas.click({ position: { x: 350, y: 390 } });
  await expect(page.getByText('Saved locally', { exact: true })).toBeVisible();
  const moved = await exportScenario(page);
  const formation = moved.military.records.find((record: {id: string}) => record.id === 'survey-group');
  expect(formation.position.coordinates).not.toEqual([132, 18]);
  expect(moved.military.records.find((record: {id: string}) => record.id === 'kelp').inventories[0].quantity).toBe(10);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  const undone = await exportScenario(page);
  expect(undone.military.records.find((record: {id: string}) => record.id === 'survey-group').position.coordinates).toEqual([132, 18]);
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect(page.getByText('Saved locally', { exact: true })).toBeVisible();
  await page.reload();
  const saved = await exportScenario(page);
  expect(saved.military).toEqual(moved.military);
  await page.getByRole('button', { name: 'Military', exact: true }).click();
  await dialog.getByLabel('Search records').fill('Tanager Flight One');
  await dialog.getByRole('button', { name: 'Tanager Flight One Air squadron' }).click();
  await expect(dialog.getByText('Hosted by Kelp', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Edit record', exact: true }).click();
  await dialog.getByLabel('Position mode').selectOption('independent');
  await dialog.getByRole('button', { name: 'Save record', exact: true }).click();
  await expect(dialog.getByText('Independent', { exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

test('Migrates old geography and creates records through forms and a CSV preview', async ({ page }) => {
  test.setTimeout(60000);
  await page.goto('/');
  await expect(page.getByText('Saved locally', { exact: true })).toBeVisible({ timeout: 15000 });
  const current = await exportScenario(page);
  delete current.military;
  current.schemaVersion = 1;
  current.name = 'Legacy geography';
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Import file').setInputFiles({ name: 'old.pw4.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(current)) });
  await dialog.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Legacy geography', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Military', exact: true }).click();
  await dialog.getByRole('button', { name: 'Factions and commands', exact: true }).click();
  await dialog.getByRole('button', { name: 'New record', exact: true }).click();
  await dialog.getByLabel('Name', { exact: true }).fill('Survey Federation');
  await dialog.getByRole('button', { name: 'Save record', exact: true }).click();
  await dialog.getByLabel('Record type', { exact: true }).selectOption('command');
  await dialog.getByRole('button', { name: 'New record', exact: true }).click();
  await dialog.getByLabel('Name', { exact: true }).fill('Survey Command');
  await dialog.getByLabel('Faction', { exact: true }).selectOption({ label: 'Survey Federation' });
  await dialog.getByRole('button', { name: 'Save record', exact: true }).click();
  await dialog.getByRole('button', { name: 'Templates', exact: true }).click();
  await dialog.getByRole('button', { name: 'New record', exact: true }).click();
  await dialog.getByLabel('Name', { exact: true }).fill('Invented Survey Class');
  await dialog.getByRole('button', { name: 'Save record', exact: true }).click();
  await dialog.getByRole('button', { name: 'Import military data', exact: true }).click();
  await dialog.getByLabel('Military data file').setInputFiles({ name: 'survey.csv', mimeType: 'text/csv',
    buffer: Buffer.from('name,factionId,commandId,longitude,latitude\nSurvey Force,Survey Federation,Survey Command,130,17') });
  await expect(dialog.getByText('1 records ready · 0 skipped')).toBeVisible();
  await dialog.getByRole('button', { name: 'Confirm import', exact: true }).click();
  await dialog.getByRole('button', { name: 'Close military workspace', exact: true }).click();
  await expect(page.getByText('Saved locally', { exact: true })).toBeVisible();
  const output = await exportScenario(page);
  expect(output.schemaVersion).toBe(7);
  expect(output.features).toEqual(current.features);
  const faction = output.military.records.find((record: {kind: string}) => record.kind === 'faction');
  const command = output.military.records.find((record: {kind: string}) => record.kind === 'command');
  expect(output.military.records.find((record: {kind: string}) => record.kind === 'ground'))
    .toMatchObject({ name: 'Survey Force', factionId: faction.id, commandId: command.id });
});

test('Creates an installation from geography and authors an aviation host and unit', async ({ page }) => {
  test.setTimeout(60000);
  await page.goto('/');
  await page.getByRole('button', { name: 'Show inspector', exact: true }).click();
  await page.getByRole('button', { name: 'Harbor Echo', exact: true }).click();
  await page.getByRole('button', { name: 'Create military installation', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Name', { exact: true })).toHaveValue('Harbor Echo');
  await dialog.getByText('Capability (0)', { exact: true }).click();
  await dialog.getByRole('button', { name: 'Add capability row', exact: true }).click();
  await dialog.getByLabel('Aircraft capacity', { exact: true }).fill('12');
  await dialog.getByRole('button', { name: 'Save record', exact: true }).click();
  await expect(dialog.getByRole('heading', { name: 'Harbor Echo', exact: true })).toBeVisible();

  const create = async (kind: string, name: string) => {
    await dialog.getByLabel('Record type', { exact: true }).selectOption(kind);
    await dialog.getByRole('button', { name: 'New record', exact: true }).click();
    await dialog.getByLabel('Name', { exact: true }).fill(name);
  };
  const save = async (name: string) => {
    await dialog.getByRole('button', { name: 'Save record', exact: true }).click();
    await expect(dialog.getByRole('heading', { name, exact: true })).toBeVisible();
  };
  await dialog.getByRole('button', { name: 'Templates', exact: true }).click();
  await create('aircraft-type', 'Fictional Survey Aircraft');
  await dialog.getByLabel('Carrier capable').selectOption('true');
  await save('Fictional Survey Aircraft');
  await dialog.getByRole('button', { name: 'Order of battle', exact: true }).click();
  await create('naval', 'Survey Convoy');
  await save('Survey Convoy');
  await create('ship', 'Fictional Ship');
  await dialog.getByLabel('Position mode').selectOption('formation-relative');
  await dialog.getByLabel('Physical formation').selectOption({ label: 'Survey Convoy' });
  await save('Fictional Ship');
  await create('air', 'Airfield Squadron');
  await dialog.getByLabel('Position mode').selectOption('hosted');
  await dialog.getByLabel('Aviation host or transport').selectOption({ label: 'Harbor Echo' });
  await dialog.getByText('Aircraft composition (0)', { exact: true }).click();
  await dialog.getByRole('button', { name: 'Add aircraft composition row', exact: true }).click();
  await dialog.getByLabel('Aircraft type', { exact: true }).selectOption({ label: 'Fictional Survey Aircraft' });
  await dialog.getByLabel('Quantity', { exact: true }).fill('3');
  await save('Airfield Squadron');
  await expect(dialog.getByText('Hosted by Harbor Echo', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Close military workspace', exact: true }).click();
  const portable = await exportScenario(page);
  const installation = portable.military.records.find((record: { kind: string; name: string }) => record.kind === 'installation' && record.name === 'Harbor Echo');
  expect(installation).toBeDefined();
  expect(portable.features.find((feature: { id: string }) => feature.id === installation.originFeatureId)).toMatchObject({ name: 'Harbor Echo' });
  expect(installation.capabilities[0].aircraftCapacity).toBe(12);
});
