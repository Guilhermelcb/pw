import { readFile } from 'node:fs/promises';
import { expect, test } from 'vitest';
import { RasterTileProvider } from '../../packages/terrain-data/provider.js';
import { datasetManifestSchema } from '../../packages/domain/terrain/schema.js';
import { sampleTerrain } from '../../packages/domain/terrain/sampling.js';

// Checks the committed real-data pilot tiles (tools/terrain/build-pilot.py) decode with the browser decoder.
const root = new URL('../../apps/web/public', import.meta.url);
test('The Singapore and southern Johor pilot decodes and matches known landforms', async () => {
  const manifest = datasetManifestSchema.parse(JSON.parse(await readFile(new URL('terrain/singapore-johor-pilot/manifest.json', root + '/'), 'utf8')));
  const provider = new RasterTileProvider(manifest, async (url) => {
    try { const data = await readFile(new URL('.' + url, root + '/')); return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength); }
    catch { return undefined; }
  });
  const result = await provider.ensure(manifest.bounds);
  expect(result).toMatchObject({ requested: 30, loaded: 30, failed: [] });
  const at = (lon: number, lat: number) => sampleTerrain([lon, lat], { sources: [provider] });
  const timah = at(103.776, 1.355);
  expect(timah.effective.surface).toBe('land');
  expect(timah.effective.elevationMaxMeters).toBeGreaterThan(100);
  const strait = at(103.95, 1.24);
  expect(strait.effective.surface).toBe('sea');
  expect(strait.dominantLandCover).toBe('coastal-water');
  const city = at(103.85, 1.29);
  expect(city.dominantLandCover).toBe('urban');
  const pulai = at(103.545, 1.6);
  expect(pulai.effective.elevationMaxMeters).toBeGreaterThan(300);
  expect(pulai.effective.slopeMaxDegrees).toBeGreaterThan(10);
  expect(at(104.5, 1.5).datasets[0].covered).toBe(false);
  expect(manifest.sources.map((item) => item.license)).toEqual(['CC BY 4.0', 'Copernicus DEM licence (free use with attribution)']);
});
