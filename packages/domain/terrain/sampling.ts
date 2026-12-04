import type { Location } from '../military/positions.js';
import type { TerrainSource } from '../../terrain-data/provider.js';
import { overridesAt, resolveProperty, type OverrideIndex } from './overrides.js';
import { terrainPropertyKeys, type DatasetSample, type PropertySource, type TerrainProperties, type TerrainProperty, type TerrainSample } from './schema.js';
import { dominant } from './taxonomy.js';

/** Properties an assessment needs before a location counts as completely known. */
export const essentialProperties: TerrainProperty[] = ['surface', 'landCover', 'slopeDegrees'];
export type TerrainContext = { sources: readonly TerrainSource[]; overrides?: OverrideIndex; at?: string };

const sourceOrder = new WeakMap<readonly TerrainSource[], TerrainSource[]>();
export function sortedSources(sources: readonly TerrainSource[]) {
  const prior = sourceOrder.get(sources);
  if (prior) return prior;
  const rank = (source: TerrainSource) => ['Documented', 'Fictional'].includes(source.manifest.evidence) ? 0
    : source.manifest.evidence === 'Coarse reference' ? 2 : 1;
  const ordered = [...sources].sort((a, b) => rank(a) - rank(b) || a.manifest.resolutionMeters - b.manifest.resolutionMeters);
  sourceOrder.set(sources, ordered);
  sourceOrder.set(ordered, ordered);
  return ordered;
}

const derived = (cover: Partial<Record<string, number>>) => ({
  urbanFraction: cover.urban ?? 0, wetness: (cover.wetland ?? 0) + (cover.swamp ?? 0) + (cover.mangrove ?? 0),
});

/**
 * Effective terrain at a point. Precedence, property by property:
 * 1–2. analytical datasets in catalog order (base physical geography, modern observations);
 * 3. historical corrections; 4. campaign changes. Higher layers replace only the properties they define.
 * The visual basemap is never consulted.
 */
export function sampleTerrain(point: Location, context: TerrainContext,
  prefetched?: ReadonlyMap<TerrainSource, DatasetSample | undefined>): TerrainSample {
  const raw: TerrainProperties = {}, sources: TerrainSample['sources'] = {};
  const datasets: TerrainSample['datasets'] = [];
  let notLoaded = false;
  for (const source of sortedSources(context.sources)) {
    const sample = prefetched ? prefetched.get(source) : source.sample(point);
    const m = source.manifest;
    const state = sample?.state ?? (sample ? 'available' : 'outside');
    datasets.push({ id: m.id, revision: m.revision, covered: !!sample && state === 'available',
      state, missing: sample?.missing, resolutionMeters: m.resolutionMeters, evidence: m.evidence });
    if (!sample) continue;
    if (['loading', 'unloaded', 'unavailable', 'corrupt', 'unsupported'].includes(state) &&
      m.provides.some((key) => essentialProperties.includes(key))) notLoaded = true;
    for (const key of terrainPropertyKeys) {
      const value = sample.values[key];
      if (value === undefined || raw[key] !== undefined) continue;
      (raw as Record<string, unknown>)[key] = value;
      sources[key] = { property: key, layer: 'dataset', sourceId: m.id, revision: m.revision, evidence: m.evidence, resolutionMeters: m.resolutionMeters };
    }
  }
  const effective: TerrainProperties = { ...raw };
  const applied = new Set<string>(), conflicts: TerrainSample['conflicts'] = [];
  const candidates = context.overrides ? overridesAt(context.overrides, point, context.at) : [];
  const explicit = new Set<TerrainProperty>();
  for (const key of terrainPropertyKeys) {
    const { winner, conflict } = resolveProperty(candidates, key);
    if (!winner) continue;
    (effective as Record<string, unknown>)[key] = winner.properties[key];
    explicit.add(key);
    applied.add(winner.id);
    sources[key] = { property: key, layer: winner.layer, sourceId: winner.id, revision: winner.revision, evidence: winner.fields.evidence } satisfies PropertySource;
    if (conflict) conflicts.push({ property: key, overrideIds: conflict });
  }
  if (explicit.has('landCover') && effective.landCover) {
    const values = derived(effective.landCover);
    for (const key of ['urbanFraction', 'wetness'] as const) if (!explicit.has(key)) {
      effective[key] = values[key];
      sources[key] = { ...sources.landCover!, property: key };
    }
  }
  const missing = terrainPropertyKeys.filter((key) => effective[key] === undefined);
  const essentialMissing = essentialProperties.filter((key) => effective[key] === undefined);
  return { coordinates: point, raw, effective, dominantLandCover: dominant(effective.landCover), sources, datasets,
    appliedOverrides: [...applied], conflicts, missing,
    completeness: !essentialMissing.length && !notLoaded ? 'complete' : essentialMissing.length === essentialProperties.length ? 'unknown' : 'partial' };
}

/** Batch sampling with a per-call memo keyed by analytical cell, so repeated points within one cell reuse work. */
export function sampleMany(points: Location[], context: TerrainContext) {
  return points.map((point) => sampleTerrain(point, context));
}

/** Route sampling retains the cells read by each batch independently of later cache evictions. */
export async function streamTerrain(points: readonly Location[], context: TerrainContext) {
  const outputs: TerrainSample[] = [];
  const sources = sortedSources(context.sources);
  for (let start = 0; start < points.length; start += 256) {
    const window = points.slice(start, start + 256);
    const sampled = await Promise.all(sources.map(async (source) => source.samples ?
      source.samples(window) : window.map((point) => source.sample(point))));
    for (const [i, point] of window.entries())
      outputs.push(sampleTerrain(point, context, new Map(sources.map((source, j) => [source, sampled[j][i]]))));
  }
  return outputs;
}
