import { expect, test } from '@playwright/test';

test('Expanded fictional subformations have separate clickable symbols at the Date Line without changing physical positions', async ({ page }) => {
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
    const records = [militaryRecordSchema.parse({ ...metadata, id: 'parent', name: 'Kestrel Division', kind: 'ground', echelon: 'Division',
      position: { mode: 'independent', coordinates: [179.99, 12] } }),
    ...Array.from({ length: 12 }, (_, i) => militaryRecordSchema.parse({ ...metadata, id: 'child-' + i, name: 'Fictional Regiment ' + i,
      kind: 'ground', echelon: 'Regiment', parentId: 'parent',
      position: { mode: 'formation-relative', formationId: 'parent', offsetMeters: { east: 0, north: 0 } } }))];
    const original = JSON.stringify(records);
    const snapshots = [];
    for (const view of [{ center: [179.99, 12], zoom: 9, bearing: 0, pitch: 0 },
      { center: [-179.99, 12], zoom: 6, bearing: 35, pitch: 40 }]) {
      map.jumpTo(view);
      renderMilitary(map, records, 'child-0', { ...defaultMilitaryMapPrefs, labels: true, attached: true }, { zoom: view.zoom });
      await new Promise<void>((resolve) => map.once('idle', () => resolve()));
      const data = map.getSource('military:points').serialize().data;
      const positions = data.features.map((feature: { geometry: { coordinates: [number, number] }; properties: { militaryId: string } }) => {
        const point = map.project(feature.geometry.coordinates);
        return { id: feature.properties.militaryId, x: point.x, y: point.y };
      });
      let separated = true;
      for (let i = 0; i < positions.length; i++) for (let j = 0; j < i; j++) {
        if (Math.abs(positions[i].x - positions[j].x) < 123.9 && Math.abs(positions[i].y - positions[j].y) < 71.9) separated = false;
      }
      const child = positions.find((point: { id: string }) => point.id === 'child-0');
      const hitIds = map.queryRenderedFeatures([child.x, child.y], { layers: ['military:formations', 'military:selected'] })
        .map((feature: { properties: { militaryId: string } }) => feature.properties.militaryId);
      const selected = map.getSource('military:selected').serialize().data.features[0];
      const point = map.project(selected.geometry.coordinates);
      snapshots.push({ count: positions.length, separated, hitIds,
        selectedMatches: Math.hypot(point.x - child.x, point.y - child.y) < 0.1,
        leaders: map.getSource('military:leaders').serialize().data.features.length });
    }
    const unchanged = JSON.stringify(records) === original;
    map.remove(); container.remove();
    return { snapshots, unchanged };
  }, '/@fs' + new URL('../../', import.meta.url).pathname);
  expect(result.unchanged).toBe(true);
  for (const snapshot of result.snapshots) {
    expect(snapshot.count).toBe(13); expect(snapshot.separated).toBe(true);
    expect(snapshot.hitIds).toContain('child-0'); expect(snapshot.selectedMatches).toBe(true);
    expect(snapshot.leaders).toBe(12);
  }
});
