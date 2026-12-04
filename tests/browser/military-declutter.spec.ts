import { expect, test } from '@playwright/test';

test('Coincident fictional units stay at their coordinates and can be clicked through', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('atlas.reference.v1', '{"mode":"offline"}'));
  await page.goto('/');
  const result = await page.evaluate(async (base) => {
    const { createMap } = await import(base + 'apps/web/src/map.ts');
    const { renderMilitary, defaultMilitaryMapPrefs } = await import(base + 'apps/web/src/military/map.ts');
    const { militaryRecordSchema } = await import(base + 'packages/domain/military/schema.ts');
    const container = document.createElement('div');
    Object.assign(container.style, { position: 'fixed', inset: '0', width: '900px', height: '650px', zIndex: '10000' });
    document.body.append(container);
    const map = createMap(container, { center: [179.99, 12], zoom: 9 });
    await new Promise<void>((resolve) => map.once('load', () => resolve()));
    const metadata = { createdAt: '2026-12-04T00:00:00.000Z', updatedAt: '2026-12-04T00:00:00.000Z', revision: 'fictional' };
    const records = Array.from({ length: 12 }, (_, i) => militaryRecordSchema.parse({ ...metadata,
      id: 'unit-' + i, name: 'Fictional unit ' + i, kind: 'ground', echelon: 'Regiment',
      position: { mode: 'independent', coordinates: [179.99, 12] } }));
    const original = JSON.stringify(records);
    renderMilitary(map, records, '', { ...defaultMilitaryMapPrefs, attached: true }, { zoom: 9 });
    await new Promise<void>((resolve) => map.once('idle', () => resolve()));
    const data = map.getSource('military:points').serialize().data;
    const point = map.project([179.99, 12]);
    const hits = map.queryRenderedFeatures(point, { layers: ['military:formations'] });
    const output = { count: data.features.length, anchored: data.features.every((f: {geometry: {coordinates: number[]}}) => f.geometry.coordinates[0] === 179.99 && f.geometry.coordinates[1] === 12),
      stacked: data.features.every((f: {properties: {stackCount: number}}) => f.properties.stackCount === 12),
      hitIds: [...new Set(hits.map((f: {properties: {militaryId: string}}) => f.properties.militaryId))], unchanged: JSON.stringify(records) === original };
    map.remove(); container.remove(); return output;
  }, '/@fs' + new URL('../../', import.meta.url).pathname);
  expect(result.count).toBe(12); expect(result.anchored).toBe(true); expect(result.stacked).toBe(true);
  expect(result.hitIds).toHaveLength(12); expect(result.unchanged).toBe(true);
});
