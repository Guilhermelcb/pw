import { expect, test, type Page } from '@playwright/test';

async function exportScenario(page: Page) {
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download', exact: true }).click();
  const chunks = [];
  for await (const chunk of await (await download).createReadStream()) chunks.push(chunk);
  await page.keyboard.press('Escape');
  return JSON.parse(Buffer.concat(chunks).toString());
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    if (!localStorage.getItem('atlas.reference.v1')) localStorage.setItem('atlas.reference.v1', '{"mode":"offline"}');
  });
});

test('Forms a convoy for a fictional detachment, embarks it on a formation and lands it again', async ({ page }) => {
  test.setTimeout(60000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  await page.getByRole('button', { name: 'Western Pacific sandbox', exact: true }).click();
  await page.getByRole('button', { name: 'Military sandbox', exact: true }).click();
  await page.getByRole('button', { name: 'Military', exact: true }).click();
  const dialog = page.getByRole('dialog');
  const open = async (name: string, kind: string) => {
    await dialog.getByLabel('Search records').fill(name);
    await dialog.getByRole('button', { name: name + ' ' + kind }).click();
  };
  await open('Morning Detachment', 'Ground formation');
  const transport = dialog.getByRole('region', { name: 'Embarkation' });
  await transport.getByLabel('Convoy name').fill('Fictional Lift');
  await transport.getByLabel('Convoy speed (kn, gameplay value)').fill('9');
  await transport.getByRole('button', { name: 'Form convoy', exact: true }).click();
  await expect(transport.getByText('Embarked on Fictional Lift (convoy).', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Disembark here', exact: true }).click();
  await transport.getByLabel('Embark on').selectOption('survey-group');
  await transport.getByRole('button', { name: 'Embark', exact: true }).click();
  await expect(transport.getByText('Embarked on Seaward Group.', { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  const saved = await exportScenario(page);
  const records = saved.military.records as { id: string; kind: string; name: string; position?: { mode: string; hostId?: string } }[];
  expect(records.find((record) => record.id === 'morning')!.position).toEqual({ mode: 'hosted', hostId: 'survey-group' });
  expect(records.some((record) => record.name === 'Fictional Lift')).toBe(false);
  expect(errors).toEqual([]);
});
