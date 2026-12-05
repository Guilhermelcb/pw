import { expect, test } from '@playwright/test';

// Every value in this test is fictional.
const dataset = {
  format: 'pacific-atlas-research', formatVersion: 1, datasetId: 'fictional-browser-test', title: 'Fictional browser test',
  sources: [{ id: 'S1', citation: 'Fictional manual' }],
  entries: [{ catalogId: 'aircraft:demo-scout', entityType: 'aircraft', name: 'Demonstration scout', identification: { status: 'Exact' },
    observations: [
      { characteristic: 'enduranceHours', value: 300, unit: 'min', valueStatus: 'Reported', sourceIds: ['S1'], confidence: 'High' },
      { characteristic: 'payloadKg', value: 220, unit: 'kg', valueStatus: 'Reported', sourceIds: ['S1'], confidence: 'Medium' },
      { characteristic: 'combatRadiusKm', value: null, valueStatus: 'Unknown', confidence: 'Low' },
    ] }],
};

test('Reference catalog: import a research dataset, apply it to a template and review data completeness', async ({ page }) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(() => {
    if (!localStorage.getItem('atlas.reference.v1')) localStorage.setItem('atlas.reference.v1', '{"mode":"offline"}');
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Western Pacific sandbox', exact: true }).click();
  await page.getByRole('button', { name: 'Campaign clocks sandbox', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Fictional Campaign clocks sandbox', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Military', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Reference catalog', exact: true }).first().click();
  const panel = dialog.getByRole('region', { name: 'Reference catalog administration' });
  await expect(panel.getByText('The catalog is empty.', { exact: false })).toBeVisible();

  await panel.getByRole('button', { name: 'Import research', exact: true }).click();
  await panel.getByLabel('Research dataset').setInputFiles({ name: 'fictional.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(dataset)) });
  await expect(panel.getByText('1 new, 0 matched', { exact: false })).toBeVisible();
  await panel.getByRole('button', { name: 'Commit import as version 1' }).click();

  // The panel moves to the application step.
  await panel.getByRole('button', { name: 'Link a scenario template to an entry', exact: false }).or(panel.getByText('Link a scenario template to an entry', { exact: false })).first().click();
  await panel.getByLabel('Catalog entry').selectOption('aircraft:demo-scout');
  await panel.getByLabel('Scenario record').selectOption('demo-scout');
  await panel.getByRole('button', { name: 'Add link', exact: true }).click();
  await panel.getByRole('button', { name: 'Preview', exact: true }).click();
  const preview = panel.getByRole('region', { name: 'Catalog application preview' });
  await expect(preview.getByText('Replace provisional', { exact: true })).toBeVisible();
  await expect(preview.getByText('Operations flagged for review', { exact: true })).toBeVisible();
  await preview.getByLabel('Reason').fill('Fictional browser test');
  await preview.getByRole('button', { name: 'Apply catalog version 1' }).click();
  await expect(panel.getByText('Applied catalog version 1', { exact: false })).toBeVisible();

  await panel.getByRole('button', { name: 'Reference catalog', exact: true }).click();
  await panel.getByRole('button', { name: 'Demonstration scout', exact: true }).click();
  await expect(panel.getByRole('region', { name: 'Catalog entry Demonstration scout' }).getByText('Unknown', { exact: true })).toBeVisible();

  await dialog.getByRole('button', { name: 'Data completeness', exact: true }).first().click();
  const dashboard = dialog.getByRole('region', { name: 'Reference catalog administration' });
  await expect(dashboard.getByRole('table')).toBeVisible();
  await dashboard.getByLabel('State').selectOption('');
  await dashboard.getByLabel('Entity type').selectOption('air');
  await expect(dashboard.getByText('Puffin Flight', { exact: false }).first()).toBeVisible();
  await dashboard.getByRole('button', { name: 'Template: Demonstration scout' }).first().click();
  await expect(dialog.getByRole('button', { name: 'Templates', exact: true })).toHaveAttribute('aria-pressed', 'true');
  expect(errors).toEqual([]);
});
