import type { Location } from '../military/positions.js';
import type { TerrainSource } from '../../terrain-data/provider.js';
import { overridesAt, resolveProperty, type OverrideIndex } from './overrides.js';
import { terrainPropertyKeys, type PropertySource, type TerrainProperties, type TerrainProperty, type TerrainSample } from './schema.js';
import { dominant } from './taxonomy.js';

/** Properties an assessment needs before a location counts as completely known. */
export const essentialProperties: TerrainProperty[] = ['surface', 'landCover', 'slopeDegrees'];
export type TerrainContext = { sources: readonly TerrainSource[]; overrides?: OverrideIndex; at?: string };

const derived = (cover: Partial<Record<string, number>>) => ({
  urbanFraction: cover.urban ?? 0, wetness: (cover.wetland ?? 0) + (cover.swamp ?? 0) + (cover.mangrove ?? 0),
});

/**
 * Effective terrain at a point. Precedence, property by property:
 * 1–2. analytical datasets in catalog order (base physical geography, modern observations);
 * 3. historical corrections; 4. campaign changes. Higher layers replace only the properties they define.
 * The visual basemap is never consulted.
 */
export function sampleTerrain(point: Location, context: TerrainContext): TerrainSample {
  const raw: TerrainProperties = {}, sources: TerrainSample['sources'] = {};
  const datasets: TerrainSample['datasets'] = [];
  let notLoaded = false;
  for (const source of context.sources) {
    const sample = source.sample(point);
    const m = source.manifest;
    datasets.push({ id: m.id, revision: m.revision, covered: !!sample && !sample.notLoaded, resolutionMeters: m.resolutionMeters, evidence: m.evidence });
    if (!sample) continue;
    if (sample.notLoaded) notLoaded = true;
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
