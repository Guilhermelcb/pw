import { expect, test } from '@playwright/test';

test('A fictional converted OOB retains inherited positions and unplaced source data through import, save and export', async ({ page }) => {
  test.setTimeout(60000);
  await page.addInitScript(() => localStorage.setItem('atlas.reference.v1', '{"mode":"offline"}'));
  await page.goto('/');
  const scenario = await page.evaluate(async ({ converterUrl, modelUrl }) => {
  const { convertOobSheets } = await import(converterUrl);
  const { newScenario, parseScenario } = await import(modelUrl);
  const converted = convertOobSheets({ namespace: 'fictional-oob', source: 'Fictional OOB', capturedAt: '2026-12-04T00:00:00.000Z',
    tabs: [{ name: 'Fictional army', sheetId: 1, branch: 'army',
      values: [['Unit', 'Type', 'Location', 'Commander', 'Regiments', 'Strength'], ['Meridian Commonwealth'],
        ['Northern Staff', null, 'Harbor'], ['Kestrel Division', null, 'Harbor', null, null, '100'],
        ['1st Regiment', null, null, null, null, '100'], ['Shore Patrol', null, 'Unsurveyed coast', null, null, '12']],
      hierarchy: [{ row: 2, name: 'Meridian Commonwealth', color: '4c1130' }, { row: 3, name: 'Northern Staff', color: '741b47' },
        { row: 4, name: 'Kestrel Division', color: 'd5a6bd' }, { row: 5, name: '1st Regiment', color: 'ead1dc' },
        { row: 6, name: 'Shore Patrol', color: 'ead1dc' }] },
      { name: 'Fictional air', sheetId: 2, branch: 'air',
        values: [['Unit', 'Type', 'Base', 'Commander', 'Fighters', 'Bombers', 'Attack', 'Recon/Other', 'Aircraft Type'],
          ['Meridian Commonwealth'], ['Northern Staff'], ['Tern Flight', null, 'Harbor', null, '3', null, null, null, '[x3] Aster']],
        hierarchy: [{ row: 2, name: 'Meridian Commonwealth', color: '4c1130' }, { row: 3, name: 'Northern Staff', color: '741b47' },
          { row: 4, name: 'Tern Flight', color: 'ead1dc' }] }],
    places: { Harbor: { coordinates: [-180, 10], gazetteerName: 'Harbor', precision: 'city' } }, airbases: {} });
  return parseScenario({ ...newScenario('Fictional converted OOB'), military: { records: converted.records, capacityPolicy: 'Warn' } });
  }, { converterUrl: '/@fs' + new URL('../../packages/domain/military/oob-sheet.ts', import.meta.url).pathname,
    modelUrl: '/@fs' + new URL('../../packages/domain/model.ts', import.meta.url).pathname });
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Import file').setInputFiles({ name: 'fictional-oob.scenario.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(scenario)) });
  await dialog.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(page.getByRole('button', { name: scenario.name, exact: true })).toBeVisible();
  await expect(page.getByText('Saved locally', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: scenario.name, exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download', exact: true }).click();
  const chunks = [];
  for await (const chunk of await (await pending).createReadStream()) chunks.push(chunk);
  const exported = JSON.parse(Buffer.concat(chunks).toString());
  expect(exported.military.records).toEqual(scenario.military.records);
  expect(exported.military.records.find((record: { name: string }) => record.name === 'Shore Patrol').additional.pendingEntity.strength.present).toBe(12);
  expect(exported.military.records.find((record: { name: string }) => record.name === '1st Regiment').position.mode).toBe('formation-relative');
  const flight = exported.military.records.find((record: { name: string }) => record.name === 'Tern Flight');
  expect(flight.position.mode).toBe('hosted');
  const base = exported.military.records.find((record: { id: string }) => record.id === flight.position.hostId);
  expect(base.kind).toBe('installation');
  expect(base.additional.airbase.historicalExistence).toBe('Inferred');
  expect(base.capabilities[0].aviation).toBe(true);
});
