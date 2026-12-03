import type { Feature, Layer } from '../model.js';
import { fingerprint } from '../hash.js';
import { longitude, type Location } from '../military/positions.js';
import { correctionSchema, terrainPropertyKeys, type CorrectionFields, type TerrainProperties, type TerrainProperty } from './schema.js';

/** Layer kinds whose polygon features are terrain overrides, with their precedence rank. */
export const overrideLayers = { 'Terrain corrections': 'historical', 'Campaign terrain': 'campaign' } as const;
export type OverrideLayer = 'historical' | 'campaign';
const rank: Record<OverrideLayer, number> = { historical: 3, campaign: 4 };
export const correctionKey = 'terrainCorrection';

export type TerrainOverride = {
  id: string; name: string; layer: OverrideLayer; feature: Feature; fields: CorrectionFields;
  properties: TerrainProperties; defined: TerrainProperty[]; revision: string; bbox: [number, number, number, number];
  rings: Location[][][]; issue?: string;
};

function unwrap(ring: number[][]): Location[] {
  let previous = ring[0]?.[0] ?? 0;
  return ring.map(([lon, lat]) => { previous += longitude(lon - previous); return [previous, lat]; });
}
const parsed = new WeakMap<Feature, TerrainOverride | undefined>();
function toOverride(feature: Feature, layer: OverrideLayer): TerrainOverride | undefined {
  if (parsed.has(feature)) return parsed.get(feature);
  const g = feature.geometry;
  if (g.type !== 'Polygon' && g.type !== 'MultiPolygon') { parsed.set(feature, undefined); return; }
  const polygons = (g.type === 'Polygon' ? [g.coordinates] : g.coordinates).map((polygon) => polygon.map(unwrap));
  const result = correctionSchema.safeParse(feature.properties[correctionKey] ?? {});
  const fields = result.success ? result.data : correctionSchema.parse({ enabled: false });
  const properties: TerrainProperties = { ...fields.terrain };
  if (fields.dominantLandCover && !properties.landCover) properties.landCover = { [fields.dominantLandCover]: 1 };
  const defined = terrainPropertyKeys.filter((key) => properties[key] !== undefined);
  let west = Infinity, east = -Infinity, south = Infinity, north = -Infinity;
  for (const polygon of polygons) for (const [lon, lat] of polygon[0] ?? []) {
    west = Math.min(west, lon); east = Math.max(east, lon); south = Math.min(south, lat); north = Math.max(north, lat);
  }
  const value: TerrainOverride = { id: feature.id, name: feature.name, layer, feature, fields, properties, defined,
    revision: fields.revision ?? fingerprint([g, fields]), bbox: [west, south, east, north], rings: polygons,
    issue: result.success ? undefined : 'Correction fields are invalid and the correction is disabled: ' + result.error.issues[0]?.message };
  parsed.set(feature, value);
  return value;
}

const cell = 1;
const indexCache = new WeakMap<Feature[], WeakMap<Layer[], ReturnType<typeof build>>>();
function build(features: Feature[], layers: Layer[]) {
  const kinds = new Map(layers.map((layer) => [layer.id, layer.kind]));
  const all: TerrainOverride[] = [];
  const grid = new Map<string, TerrainOverride[]>();
  for (const feature of features) {
    const kind = kinds.get(feature.layerId) as keyof typeof overrideLayers | undefined;
    const layer = kind && overrideLayers[kind];
    if (!layer) continue;
    const item = toOverride(feature, layer);
    if (!item) continue;
    all.push(item);
    const [w, s, e, n] = item.bbox;
    for (let y = Math.floor(s / cell); y <= Math.floor(n / cell); y++)
      for (let x = Math.floor(w / cell); x <= Math.floor(e / cell); x++) {
        const key = (((x * cell + 180) % 360 + 360) % 360 - 180) + ':' + y;
        if (!grid.has(key)) grid.set(key, []);
        grid.get(key)!.push(item);
      }
  }
  return { all, grid, revision: fingerprint(all.map((item) => [item.id, item.revision, item.layer])) };
}
/** Spatial index of terrain override polygons. Rebuilt only when the feature or layer collection changes. */
export function overrideIndex(features: Feature[], layers: Layer[]) {
  let byLayers = indexCache.get(features);
  if (!byLayers) { byLayers = new WeakMap(); indexCache.set(features, byLayers); }
  let index = byLayers.get(layers);
  if (!index) { index = build(features, layers); byLayers.set(layers, index); }
  return index;
}
export type OverrideIndex = ReturnType<typeof overrideIndex>;

function inRing(point: Location, ring: Location[]) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > point[1]) !== (yj > point[1]) && point[0] < (xj - xi) * (point[1] - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
/** Point-in-polygon with holes. Longitudes are compared on the polygon's unwrapped copy, so Date Line polygons work. */
export function containsPoint(item: Pick<TerrainOverride, 'rings' | 'bbox'>, [lon, lat]: Location) {
  for (const shift of [0, 360, -360]) {
    const point: Location = [lon + shift, lat];
    if (point[0] < item.bbox[0] || point[0] > item.bbox[2] || lat < item.bbox[1] || lat > item.bbox[3]) continue;
    if (item.rings.some((polygon) => inRing(point, polygon[0]) && !polygon.slice(1).some((hole) => inRing(point, hole)))) return true;
  }
  return false;
}
export const effectiveAt = (item: TerrainOverride, at?: string) => !at ||
  ((!item.fields.effectiveFrom || item.fields.effectiveFrom <= at) && (!item.fields.effectiveUntil || at < item.fields.effectiveUntil));

/** Enabled overrides that contain a point, effective at a campaign time. */
export function overridesAt(index: OverrideIndex, point: Location, at?: string) {
  const key = Math.floor(longitude(point[0]) / cell) * cell + ':' + Math.floor(point[1] / cell);
  return (index.grid.get(key) ?? []).filter((item) => item.fields.enabled && !item.issue && effectiveAt(item, at) && containsPoint(item, point));
}

/**
 * Deterministic precedence: layer (historical before campaign), then effective date, then explicit priority, then ID.
 * The last candidate supplies the property. Equal layer, date and priority with differing values is reported as a conflict.
 */
export function compareOverrides(a: TerrainOverride, b: TerrainOverride) {
  return rank[a.layer] - rank[b.layer] || (a.fields.effectiveFrom ?? '').localeCompare(b.fields.effectiveFrom ?? '') ||
    a.fields.priority - b.fields.priority || a.id.localeCompare(b.id);
}
export function resolveProperty(candidates: TerrainOverride[], property: TerrainProperty) {
  const defining = candidates.filter((item) => item.properties[property] !== undefined).sort(compareOverrides);
  const winner = defining.at(-1), runner = defining.at(-2);
  const conflict = !!winner && !!runner && rank[winner.layer] === rank[runner.layer] &&
    (winner.fields.effectiveFrom ?? '') === (runner.fields.effectiveFrom ?? '') && winner.fields.priority === runner.fields.priority &&
    JSON.stringify(winner.properties[property]) !== JSON.stringify(runner.properties[property]);
  return { winner, conflict: conflict ? defining.filter((item) => compareOverrides(item, winner) === 0 || (rank[item.layer] === rank[winner.layer] &&
    (item.fields.effectiveFrom ?? '') === (winner.fields.effectiveFrom ?? '') && item.fields.priority === winner.fields.priority)).map((item) => item.id) : undefined };
}

/** Override records intersecting a bounding box, used for affected-only invalidation of route assessments. */
export function overridesInBounds(index: OverrideIndex, [west, south, east, north]: [number, number, number, number]) {
  return index.all.filter((item) => {
    const [w, s, e, n] = item.bbox;
    if (s > north || n < south) return false;
    return [0, 360, -360].some((shift) => w + shift <= east && e + shift >= west);
  });
}
