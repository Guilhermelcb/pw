/**
 * Build the playable Japan 1941 test scenario from the imported OOB, the provisional gameplay package and the
 * operational infrastructure network. Rebuild with: pnpm exec vitest run tools/build-playable-japan.test.ts
 *
 * The original scenario file is read, never written. Infrastructure is imported through the same GeoJSON pipeline
 * administrators use in the editor; the gameplay package is applied through the same domain operation the
 * Gameplay configuration panel uses, so replacing it later does not require this script.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { expect, test } from 'vitest';
import { createRegion } from '../packages/domain/campaign/admin.js';
import { readGeoJSON } from '../packages/domain/gis.js';
import { applyGameplayPackage } from '../packages/domain/military/gameplay.js';
import { newFeature, newLayer, parseScenario, type Layer, type Scenario } from '../packages/domain/model.js';
import { datasetManifestSchema } from '../packages/domain/terrain/schema.js';

const root = new URL('../', import.meta.url);
const read = async (path: string) => JSON.parse(await readFile(new URL(path, root), 'utf8'));
export const playableId = 'japan-oob-1941-12-08-playable';
const fixedTime = '2026-12-05T00:00:00.000Z';

/** Regions with independent campaign clocks. Boundaries are simple test polygons, not historical theatre limits. */
const clockRegions: { name: string; color: string; ring: [number, number][] }[] = [
  { name: 'Northern theatre (Manchuria, North China, Korea, Japan)', color: '#7aa6d8', ring: [[110, 31], [148, 31], [148, 52], [110, 52], [110, 31]] },
  { name: 'Central and South China, Taiwan', color: '#d8a65a', ring: [[105, 20.5], [124, 20.5], [124, 31], [105, 31], [105, 20.5]] },
  { name: 'Southern operations (Indochina, Malaya, Philippines)', color: '#86c48a', ring: [[95, -2], [128, -2], [128, 20.5], [95, 20.5], [95, -2]] },
];

export async function buildPlayable(): Promise<Scenario> {
  const original = parseScenario(await read('scenarios/japan-oob/japan-1941-12-08.scenario.json'));
  let s: Scenario = { ...structuredClone(original), id: playableId, name: 'Japan 1941 · playable test (provisional values)',
    description: 'Playable test copy of the imported Japan 1941 order of battle (832 records, source quantities unchanged). ' +
      'Movement, aircraft, resource and airfield values come from the replaceable package "Japan 1941 provisional gameplay values" ' +
      'and are not historical. Roads, railways and rivers are a modern Natural Earth baseline for selected operational regions.',
    provenance: { type: 'Duplicated', parentScenarioId: original.id, sourceRevision: original.updatedAt } };
  const layers: [string, Layer['kind'], string, string][] = [
    ['roads', 'Roads', 'Roads · modern baseline (Natural Earth 10m)', '#d9b26f'],
    ['railways', 'Railways', 'Railways · modern baseline (Natural Earth 10m)', '#c97ad1'],
    ['rivers', 'Rivers', 'Rivers · modern baseline (Natural Earth 10m)', '#5aa9e6'],
  ];
  for (const [file, kind, name, color] of layers) {
    const layer = { ...newLayer(name, kind, color), id: 'playable-' + file, minZoom: file === 'rivers' ? 3 : 4,
      source: 'Natural Earth 10m (public domain). Modern baseline; historical corrections remain separate.' };
    const imported = readGeoJSON(await read('scenarios/japan-oob/geography/' + file + '.geojson'), layer.id, s.features.map((item) => item.id));
    expect(imported.errors).toEqual([]);
    const features = imported.features.map((feature, index) => ({ ...feature, id: layer.id + ':' + index, createdAt: fixedTime, updatedAt: fixedTime }));
    s = { ...s, layers: [...s.layers, layer], features: [...s.features, ...features] };
  }
  const regionLayer = { ...newLayer('Campaign clock regions (test boundaries)', 'Regions', '#9aa4b2'), id: 'playable-clock-regions' };
  s = { ...s, layers: [...s.layers, regionLayer] };
  for (const [index, region] of clockRegions.entries()) {
    const feature = { ...newFeature(regionLayer.id, region.name, { type: 'Polygon', coordinates: [region.ring] }, { purpose: 'Regional clock boundary for testing' }),
      id: 'playable-region:' + index, createdAt: fixedTime, updatedAt: fixedTime };
    s = createRegion({ ...s, features: [...s.features, feature] }, { name: region.name, boundaryFeatureId: feature.id, color: region.color });
  }
  const manifests = ['singapore-johor-pilot', 'luzon-surface', 'laguna-elevation', 'laguna-surface-water'];
  const datasets = await Promise.all(manifests.map(async (name) => datasetManifestSchema.parse(await read('apps/web/public/terrain/' + name + '/manifest.json'))));
  s = { ...s, terrain: { datasets } };
  s = applyGameplayPackage(s, await read('scenarios/japan-oob/provisional-gameplay.json'), { actor: 'Scenario build script',
    reason: 'Initial provisional configuration of the playable test copy.' });
  return parseScenario(JSON.parse(JSON.stringify({ ...s, createdAt: fixedTime, updatedAt: fixedTime })));
}

test('build the playable Japan 1941 scenario', async () => {
  const s = await buildPlayable();
  expect(s.military.records.filter((item) => !item.id.startsWith('gameplay:'))).toHaveLength(832);
  const text = JSON.stringify(s) + '\n';
  await writeFile(new URL('scenarios/japan-oob/japan-1941-12-08.playable.scenario.json', root), text);
  await writeFile(new URL('apps/web/public/scenarios/japan-1941-12-08.playable.scenario.json', root), text);
  console.log('Playable scenario: ' + s.features.length + ' features, ' + s.military.records.length + ' records, ' + Math.round(text.length / 1024) + ' KB');
}, 60_000);
