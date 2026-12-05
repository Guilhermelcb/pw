import { readFile, realpath } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { fingerprint } from '../../../packages/domain/hash.js';
import type { Scenario } from '../../../packages/domain/model.js';
import type { AssessmentEnvironment } from '../../../packages/domain/terrain/analysis.js';
import type { DatasetManifest } from '../../../packages/domain/terrain/schema.js';
import { naturalEarthManifest } from '../../../packages/terrain-data/coarse.js';
import { fixtureManifest, fixtureProvider } from '../../../packages/terrain-data/fixture.js';
import { RasterTileProvider, RegionalVectorProvider, VectorSurfaceProvider, type TerrainSource } from '../../../packages/terrain-data/provider.js';

const terrainPath = /^\/terrain\/(?:[a-z0-9_-]+\/)+[a-z0-9_.-]+$/i;
/** Manifest addresses may template tile directories, as in /terrain/<dataset>/{column}/{row}.paat. */
const terrainTemplate = /^\/terrain\/[a-z0-9_-]+\/(?:(?:[a-z0-9_-]+|\{column\}|\{row\})\/)*[a-z0-9_.{}-]+$/i;

export function checkDatasets(scenario: Scenario) {
  const datasetIds = new Set<string>();
  for (const manifest of scenario.terrain.datasets) {
    if (datasetIds.has(manifest.id)) throw Error('Duplicate analytical dataset: ' + manifest.id + '.');
    datasetIds.add(manifest.id);
    if (manifest.enabled === false) continue;
    if (manifest.kind === 'generated-fixture') {
      if (manifest.id === fixtureManifest.id && manifest.revision === fixtureManifest.revision) continue;
      throw Error('Unknown generated dataset: ' + manifest.id + '@' + manifest.revision + '.');
    }
    if (!manifest.url || !terrainTemplate.test(manifest.url) || /(?:\/\.\.?\/|\/\.\.?$)/.test(manifest.url)) {
      throw Error('Provide a versioned /terrain/ asset path for ' + manifest.name + ', or disable its manifest before importing.');
    }
    if (manifest.kind === 'vector' && !manifest.assetSha256) throw Error('Provide the asset SHA-256 for ' + manifest.name + '.');
    if (manifest.kind === 'raster-tiles' && (!Object.keys(manifest.tileSha256 ?? {}).length ||
      !manifest.url.includes('{column}') || !manifest.url.includes('{row}'))) {
      throw Error('Provide tile addresses and SHA-256 checksums for ' + manifest.name + '.');
    }
  }
}

/** Server and browser sample the same pinned assets. The server reads only its trusted deployment files. */
export function serverTerrain(assetDirectory: string) {
  const providers = new Map<string, TerrainSource>();
  let fallback: Promise<VectorSurfaceProvider> | undefined;
  const coarse = () => fallback ??= Promise.all(['land', 'lakes'].map(async (name) =>
    JSON.parse(await readFile(join(assetDirectory, 'geography', name + '.json'), 'utf8')) as ConstructorParameters<typeof VectorSurfaceProvider>[1]))
    .then(([land, lakes]) => new VectorSurfaceProvider(naturalEarthManifest, land, lakes))
    .catch((error: unknown) => { fallback = undefined; throw error; });
  async function readAsset(url: string) {
    if (!terrainPath.test(url) || /(?:\/\.\.?\/|\/\.\.?$)/.test(url)) throw Error('Invalid terrain asset path.');
    try {
      const base = await realpath(join(assetDirectory, 'terrain'));
      const path = await realpath(join(assetDirectory, url));
      if (!path.startsWith(base + sep)) throw Error('Terrain asset points outside the deployment directory.');
      const bytes = await readFile(path);
      return Uint8Array.from(bytes).buffer;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
  }
  function open(manifest: DatasetManifest) {
    if (manifest.kind === 'generated-fixture') return fixtureProvider();
    const key = fingerprint(manifest);
    const source = providers.get(key) ?? (manifest.kind === 'vector'
      ? new RegionalVectorProvider(manifest, readAsset) : new RasterTileProvider(manifest, readAsset));
    providers.delete(key);
    providers.set(key, source);
    if (providers.size > 12) providers.delete(providers.keys().next().value!);
    return source;
  }
  return async (s: Scenario): Promise<AssessmentEnvironment> => {
    checkDatasets(s);
    const sources = s.terrain.datasets.filter((manifest) => manifest.enabled !== false).map(open);
    return { at: s.campaignDate, sources: [...sources, await coarse()] };
  };
}
