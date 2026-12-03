import { useEffect, useMemo, useState } from 'react';
import type { Scenario } from '../../../../packages/domain/model.js';
import type { AssessmentEnvironment } from '../../../../packages/domain/terrain/analysis.js';
import type { DatasetManifest } from '../../../../packages/domain/terrain/schema.js';
import { fixtureManifest, fixtureProvider } from '../../../../packages/terrain-data/fixture.js';
import { RasterTileProvider, VectorSurfaceProvider, type Bounds, type TerrainSource } from '../../../../packages/terrain-data/provider.js';

type Collection = ConstructorParameters<typeof VectorSurfaceProvider>[1];
declare global { interface Window { atlasLand?: Collection; atlasLakes?: Collection } }

/** Coarse global land and lakes from the bundled Natural Earth data (public domain). Used only as a last fallback. */
export const naturalEarthManifest: DatasetManifest = {
  id: 'natural-earth-coarse-surface', name: 'Natural Earth land and lakes (coarse)', revision: '1:50m land, 1:110m lakes',
  kind: 'vector', provides: ['surface', 'landFraction'], evidence: 'Coarse reference', bounds: [-180, -90, 180, 90],
  resolutionMeters: 5000,
  sources: [{ name: 'Natural Earth', license: 'Public domain', attribution: 'Made with Natural Earth', url: 'https://www.naturalearthdata.com/' }],
  limitations: ['Coarse generalized coastlines: suitable for strategic warnings, not for blocking movement near coasts.',
    'Modern geography, not historically corrected.'],
};

async function geography(name: 'land' | 'lakes') {
  const bundled = name === 'land' ? window.atlasLand : window.atlasLakes;
  if (bundled) return bundled;
  const response = await fetch('/geography/' + name + '.json');
  if (!response.ok) throw Error('Natural Earth ' + name + ' is unavailable (' + response.status + ').');
  return await response.json() as Collection;
}
let coarse: Promise<VectorSurfaceProvider> | undefined;
const coarseProvider = () => coarse ??= Promise.all([geography('land'), geography('lakes').catch(() => undefined)])
  .then(([land, lakes]) => new VectorSurfaceProvider(naturalEarthManifest, land, lakes));

const rasters = new Map<string, RasterTileProvider>();
const loader = async (url: string) => {
  const response = await fetch(url);
  if (response.status === 404) return undefined;
  if (!response.ok) throw Error('HTTP ' + response.status);
  return await response.arrayBuffer();
};
/** Provider for one registered manifest, or a reason it cannot be used in this browser. */
function providerFor(manifest: DatasetManifest): TerrainSource | string {
  if (manifest.kind === 'generated-fixture')
    return manifest.id === fixtureManifest.id && manifest.revision === fixtureManifest.revision ? fixtureProvider()
      : 'Unknown generated fixture ' + manifest.id + '@' + manifest.revision + '.';
  if (manifest.kind === 'raster-tiles') {
    if (!manifest.url) return 'The dataset has no tile URL.';
    const key = manifest.id + '@' + manifest.revision;
    let provider = rasters.get(key);
    if (!provider) { provider = new RasterTileProvider(manifest, loader); rasters.set(key, provider); }
    return provider;
  }
  return 'Registered vector datasets are not loaded by the browser yet.';
}

export type TerrainStatus = { id: string; name: string; evidence: string; resolutionMeters: number; state: 'Available' | 'Unavailable' | 'Loading';
  detail?: string; failed?: string[] };
/**
 * The analytical terrain environment for a scenario: registered datasets in catalog order, then the coarse Natural Earth
 * fallback. `ready` is false until the fallback loaded, so dependency fingerprints are stable once assessments run.
 */
export function useTerrainEnvironment(s: Scenario, at = s.campaignDate) {
  const [fallback, setFallback] = useState<VectorSurfaceProvider | string>();
  const [failures, setFailures] = useState(new Map<string, string[]>());
  useEffect(() => {
    let live = true;
    coarseProvider().then((item) => live && setFallback(item), (error: unknown) => live && setFallback(error instanceof Error ? error.message : String(error)));
    return () => { live = false; };
  }, []);
  const resolved = useMemo(() => s.terrain.datasets.map((manifest) => ({ manifest, provider: providerFor(manifest) })), [s.terrain.datasets]);
  const sources = useMemo(() => [...resolved.flatMap(({ provider }) => typeof provider === 'string' ? [] : [provider]),
    ...(fallback && typeof fallback !== 'string' ? [fallback] : [])], [resolved, fallback]);
  const env: AssessmentEnvironment = useMemo(() => ({ sources, at }), [sources, at]);
  const status: TerrainStatus[] = [
    ...resolved.map(({ manifest, provider }) => ({ id: manifest.id, name: manifest.name, evidence: manifest.evidence, resolutionMeters: manifest.resolutionMeters,
      state: typeof provider === 'string' ? 'Unavailable' as const : 'Available' as const,
      detail: typeof provider === 'string' ? provider : undefined, failed: failures.get(manifest.id) })),
    { id: naturalEarthManifest.id, name: naturalEarthManifest.name, evidence: naturalEarthManifest.evidence, resolutionMeters: naturalEarthManifest.resolutionMeters,
      state: fallback === undefined ? 'Loading' : typeof fallback === 'string' ? 'Unavailable' : 'Available',
      detail: typeof fallback === 'string' ? fallback : undefined },
  ];
  /** Load regional tiles for an area before sampling it. Failed tiles are reported and stay unknown. */
  const ensure = async (bounds: Bounds) => {
    const results = await Promise.all(sources.map(async (source) => [source.manifest.id, (await source.ensure(bounds)).failed] as const));
    const failed = results.filter(([, list]) => list.length);
    if (failed.length) setFailures((old) => new Map([...old, ...failed.map(([id, list]) => [id, list] as [string, string[]])]));
    return failed;
  };
  return { env, ready: fallback !== undefined, status, ensure };
}
export type TerrainEnvironment = ReturnType<typeof useTerrainEnvironment>;
