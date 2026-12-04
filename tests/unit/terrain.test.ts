import { beforeAll, expect, test } from 'vitest';
import { newFeature, newLayer, newScenario } from '../../packages/domain/model.js';
import { fixtureManifest, fixtureProvider, fixtureTiles } from '../../packages/terrain-data/fixture.js';
import { cellOf, decodeTile, encodeTile, readCell, standardBands, tileOf } from '../../packages/terrain-data/raster.js';
import { BoundedCache } from '../../packages/terrain-data/cache.js';
import { MemoryTileProvider, RasterTileProvider, TerrainCatalog, VectorSurfaceProvider, boundsContain } from '../../packages/terrain-data/provider.js';
import { dominant, worldCoverClasses } from '../../packages/domain/terrain/taxonomy.js';
import { correctionKey, overrideIndex, overridesInBounds } from '../../packages/domain/terrain/overrides.js';
import { sampleMany, sampleTerrain } from '../../packages/domain/terrain/sampling.js';
import { terrainSandbox } from '../../packages/domain/movement/terrain-sandbox.js';
import type { DatasetManifest } from '../../packages/domain/terrain/schema.js';

const provider = fixtureProvider();
beforeAll(async () => { await provider.ensure(provider.manifest.bounds); });

test('Raster tiles round-trip with scaled bands, nodata and land-cover fractions', () => {
  const classes = ['forest', 'grassland'];
  const header = { dataset: 'unit', revision: 'r1', column: 0, row: 0, west: 10, north: 1, cellDegrees: 0.5, columns: 2, rows: 2, bands: standardBands(classes) };
  const n = 4;
  const fill = (value: number) => Array.from({ length: n }, () => value);
  const buffer = encodeTile(header, {
    elevationMeters: [12, -32768, 300, -5], elevationMinMeters: fill(-32768), elevationMaxMeters: fill(-32768),
    slopeDegrees: [125, 65535, 1000, 0], slopeMaxDegrees: fill(65535), ruggedness: fill(65535),
    landFraction: [200, 255, 100, 0], seasonalWater: fill(255), surface: [0, 255, 3, 2],
    landCover: [150, 50, 255, 255, 100, 100, 0, 0],
  });
  const tile = decodeTile(buffer);
  expect(tile).toMatchObject({ dataset: 'unit', revision: 'r1', columns: 2 });
  const first = readCell(tile, 0, ['elevationMeters', 'slopeDegrees', 'landFraction', 'surface', 'landCover']);
  expect(first.values).toMatchObject({ elevationMeters: 12, slopeDegrees: 1.25, landFraction: 1, surface: 'land' });
  expect(first.values.landCover).toEqual({ forest: 0.75, grassland: 0.25 });
  const nodata = readCell(tile, 1, ['elevationMeters', 'slopeDegrees', 'landCover', 'surface']);
  expect(nodata.values).toEqual({});
  expect(nodata.missing.sort()).toEqual(['elevationMeters', 'landCover', 'slopeDegrees', 'surface']);
  expect(readCell(tile, 2, ['surface', 'slopeDegrees']).values).toMatchObject({ surface: 'mixed', slopeDegrees: 10, landFraction: 0.5 });
  // Cell addressing: north-west origin, rows go south.
  expect(cellOf(tile, 10.1, 0.9)).toBe(0);
  expect(cellOf(tile, 10.9, 0.1)).toBe(3);
  expect(cellOf(tile, 11.1, 0.5)).toBeUndefined();
});

test('Tile addressing covers regional bounds and Date Line manifests', () => {
  const manifest = { bounds: [179, -1, -179, 1] as [number, number, number, number], cellDegrees: 0.5, tileCells: 2 };
  expect(tileOf(manifest, 179.1, 0.9)).toEqual({ column: 0, row: 0 });
  expect(tileOf(manifest, 180.6, 0.9)).toEqual({ column: 1, row: 0 });
  expect(boundsContain(manifest.bounds, [-179.5, 0])).toBe(true);
  expect(boundsContain(manifest.bounds, [178, 0])).toBe(false);
  // Points are wrapped before testing, so world copies of a longitude are inside the same coverage.
  expect(boundsContain([10, 0, 20, 5], [375, 2])).toBe(true);
  expect(boundsContain([10, 0, 20, 5], [15, 6])).toBe(false);
});

test('Fixture sampling reports regional coverage, nodata and class mapping', () => {
  expect(provider.sample([120, 10])).toBeUndefined();
  const farmland = sampleTerrain([124.2, 16.6], { sources: [provider] });
  expect(farmland.completeness).toBe('complete');
  expect(farmland.dominantLandCover).toBe('agricultural');
  expect(Object.values(farmland.effective.landCover!).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 2);
  expect(farmland.sources.landCover).toMatchObject({ layer: 'dataset', sourceId: fixtureManifest.id, evidence: 'Fictional' });
  const hole = sampleTerrain([125.0, 16.7], { sources: [provider] });
  expect(hole.completeness).toBe('unknown');
  expect(hole.missing).toContain('landCover');
  const ridge = sampleTerrain([124.75, 17.3], { sources: [provider] });
  expect(ridge.effective.slopeDegrees).toBeGreaterThan(1);
  expect(ridge.effective.slopeDegrees).toBeLessThan(90);
  expect(ridge.effective.elevationMeters!).toBeGreaterThan(sampleTerrain([124.2, 16.6], { sources: [provider] }).effective.elevationMeters!);
  expect(sampleTerrain([125.7, 17], { sources: [provider] }).effective.surface).toBe('sea');
  expect(worldCoverClasses[10].terrain).toBe('forest');
  expect(worldCoverClasses[80].terrain).toBe('inland-water');
  expect(dominant({ forest: 0.3, swamp: 0.7 })).toBe('swamp');
});

test('Unloaded tiles stay unknown and loader failures are reported, not invented', async () => {
  const tiles = fixtureTiles();
  const lazy = new MemoryTileProvider(fixtureManifest, tiles);
  const before = lazy.sample([124.2, 16.6])!;
  expect(before).toMatchObject({ state: 'unloaded', values: {} });
  expect(sampleTerrain([124.2, 16.6], { sources: [lazy] }).completeness).toBe('unknown');
  await lazy.ensure([124.1, 16.5, 124.3, 16.7]);
  expect(lazy.sample([124.2, 16.6])!.values).toMatchObject({ surface: 'land' });
  const broken = new RasterTileProvider({ ...fixtureManifest, id: 'broken', url: 'x/{column}/{row}' }, async () => { throw Error('offline'); });
  const result = await broken.ensure([124.1, 16.5, 124.3, 16.7]);
  expect(result.loaded).toBe(0);
  expect(result.failed[0]).toMatch(/offline/);
  const stale = new RasterTileProvider({ ...fixtureManifest, revision: 'other' }, async (url) => tiles.get(url));
  expect((await stale.ensure([124.1, 16.5, 124.3, 16.7])).failed[0]).toMatch(/revision/);
});

test('Bounded caches evict least recently used tiles and count hits', () => {
  const cache = new BoundedCache<string, number>(2);
  cache.set('a', 1); cache.set('b', 2);
  expect(cache.get('a')).toBe(1);
  cache.set('c', 3);
  expect(cache.get('b')).toBeUndefined();
  expect(cache.size).toBe(2);
  expect(cache.hits).toBe(1);
  expect(cache.misses).toBe(1);
});

test('Catalog order decides raw values; coarse vector data fills only gaps', async () => {
  const land = { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'Polygon', coordinates: [[[124, 16], [126, 16], [126, 18], [124, 18], [124, 16]]] } }] };
  const coarse: DatasetManifest = { id: 'coarse', name: 'Coarse', revision: '1', kind: 'vector', provides: ['surface', 'landFraction'], evidence: 'Coarse reference',
    bounds: [-180, -90, 180, 90], resolutionMeters: 5000, sources: [], limitations: [] };
  const vector = new VectorSurfaceProvider(coarse, land);
  const catalog = new TerrainCatalog([provider, vector]);
  expect(catalog.revision).toBe(fixtureManifest.id + '@' + fixtureManifest.revision + '|coarse@1');
  const sea = sampleTerrain([125.7, 17], { sources: catalog.sources });
  expect(sea.effective.surface).toBe('sea');
  expect(sea.sources.surface?.sourceId).toBe(fixtureManifest.id);
  const gap = sampleTerrain([125.0, 16.7], { sources: catalog.sources });
  expect(gap.effective.surface).toBe('land');
  expect(gap.sources.surface).toMatchObject({ sourceId: 'coarse', evidence: 'Coarse reference' });
  expect(gap.completeness).toBe('partial');
});

test('Historical and campaign corrections override only their properties with deterministic precedence', () => {
  const s = terrainSandbox(), index = overrideIndex(s.features, s.layers);
  const forest = sampleTerrain([124.2, 16.9], { sources: [provider], overrides: index, at: s.campaignDate });
  expect(forest.raw.landCover && dominant(forest.raw.landCover)).toBe('agricultural');
  expect(forest.dominantLandCover).toBe('dense-forest');
  expect(forest.sources.landCover?.layer).toBe('historical');
  expect(forest.sources.slopeDegrees?.layer).toBe('dataset');
  expect(forest.effective.elevationMeters).toBe(forest.raw.elevationMeters);
  // A hole in the settlement correction keeps dataset values.
  const core = sampleTerrain([124.08, 17.0], { sources: [provider], overrides: index, at: s.campaignDate });
  expect(core.dominantLandCover).toBe('urban');
  const ring = sampleTerrain([124.04, 16.96], { sources: [provider], overrides: index, at: s.campaignDate });
  expect(ring.appliedOverrides).toHaveLength(1);
  // Campaign flood is effective only from 20 December 1941.
  const before = sampleTerrain([124.45, 17.15], { sources: [provider], overrides: index, at: '1941-12-01T00:00:00.000Z' });
  const after = sampleTerrain([124.45, 17.15], { sources: [provider], overrides: index, at: '1941-12-21T00:00:00.000Z' });
  expect(before.sources.wetness?.layer).not.toBe('campaign');
  expect(after.effective).toMatchObject({ wetness: 0.9, surface: 'mixed' });
  expect(after.sources.wetness?.layer).toBe('campaign');
  expect(overridesInBounds(index, [124.4, 17.1, 124.5, 17.2]).length).toBeGreaterThan(0);
});

test('Overlapping corrections resolve by priority and report equal-priority conflicts', () => {
  const s = newScenario('Overlap');
  const layer = newLayer('Corrections', 'Terrain corrections', '#888888');
  const box: [number, number][][] = [[[124.1, 16.5], [124.3, 16.5], [124.3, 16.7], [124.1, 16.7], [124.1, 16.5]]];
  const make = (name: string, fields: object) => newFeature(layer.id, name, { type: 'Polygon', coordinates: box }, { [correctionKey]: { evidence: 'Fictional', ...fields } });
  const low = make('Low', { terrain: { wetness: 0.2 }, priority: 0 });
  const high = make('High', { terrain: { wetness: 0.7 }, priority: 5 });
  const peer = make('Peer', { terrain: { wetness: 0.4, slopeDegrees: 2 }, priority: 5 });
  s.layers = [layer];
  s.features = [low, high];
  expect(sampleTerrain([124.2, 16.6], { sources: [provider], overrides: overrideIndex(s.features, s.layers) }).effective.wetness).toBe(0.7);
  const tied = [...s.features, peer];
  const sample = sampleTerrain([124.2, 16.6], { sources: [provider], overrides: overrideIndex(tied, s.layers) });
  expect(sample.conflicts.find((item) => item.property === 'wetness')).toBeDefined();
  expect(sample.effective.slopeDegrees).toBe(2);
  // Disabled and out-of-range corrections are ignored.
  const disabled = make('Disabled', { terrain: { wetness: 1 }, priority: 99, enabled: false });
  expect(sampleTerrain([124.2, 16.6], { sources: [provider], overrides: overrideIndex([low, disabled], s.layers) }).effective.wetness).toBe(0.2);
});

test('Corrections crossing the Date Line apply on both sides', () => {
  const s = newScenario('Date Line');
  const layer = newLayer('Corrections', 'Terrain corrections', '#888888');
  const polygon = newFeature(layer.id, 'Across', { type: 'Polygon', coordinates: [[[179.5, -1], [-179.5, -1], [-179.5, 1], [179.5, 1], [179.5, -1]]] },
    { [correctionKey]: { terrain: { surface: 'sea' }, evidence: 'Fictional' } });
  const index = overrideIndex([polygon], [layer]);
  for (const lon of [179.8, -179.8, 180]) expect(sampleTerrain([lon, 0], { sources: [], overrides: index }).effective.surface).toBe('sea');
  expect(sampleTerrain([179, 0], { sources: [], overrides: index }).effective.surface).toBeUndefined();
  expect(s.layers.length).toBeGreaterThan(0);
});

test('Batch sampling reuses analytical cells and keeps per-point results', () => {
  const points = Array.from({ length: 500 }, (_, i) => [124.2 + (i % 5) * 0.0001, 16.6] as [number, number]);
  const samples = sampleMany(points, { sources: [provider] });
  expect(samples).toHaveLength(500);
  expect(new Set(samples.map((item) => item.dominantLandCover)).size).toBe(1);
  expect(samples[3].coordinates).toEqual(points[3]);
});

test('Correction polygons export to GeoJSON and import with their correction fields intact', async () => {
  const { readGeoJSON, toGeoJSON } = await import('../../packages/domain/gis.js');
  const s = terrainSandbox();
  const corrections = s.features.filter((item) => item.properties[correctionKey]);
  expect(corrections.length).toBeGreaterThan(0);
  const exported = JSON.parse(JSON.stringify(toGeoJSON(corrections)));
  const target = newLayer('Imported corrections', 'Terrain corrections', '#888888');
  const preview = readGeoJSON(exported, target.id, []);
  const imported = preview.features;
  expect(imported.map((item) => item.properties[correctionKey])).toEqual(corrections.map((item) => item.properties[correctionKey]));
  const index = overrideIndex(imported, [target]);
  expect(index.all.length).toBe(corrections.filter((item) => (item.properties[correctionKey] as { enabled?: boolean }).enabled !== false).length);
});
