import type { Feature, Layer } from '../model.js';
import { fingerprint } from '../hash.js';
import type { Location } from '../military/positions.js';
import { EdgeIndex, SpatialIndex, unwrapPath } from './spatial.js';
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

const parsed = new WeakMap<Feature, TerrainOverride | undefined>();
function toOverride(feature: Feature, layer: OverrideLayer): TerrainOverride | undefined {
  if (parsed.has(feature)) return parsed.get(feature);
  const g = feature.geometry;
  if (g.type !== 'Polygon' && g.type !== 'MultiPolygon') { parsed.set(feature, undefined); return; }
  const polygons = (g.type === 'Polygon' ? [g.coordinates] : g.coordinates).map((polygon) => polygon.map((ring, i) => {
    const points = unwrapPath(ring);
    if (!i) return points;
    const shift = Math.round((polygon[0][0][0] - points[0][0]) / 360) * 360;
    return points.map(([x, y]): Location => [x + shift, y]);
  }));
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
    revision: fingerprint([g, fields]), bbox: [west, south, east, north], rings: polygons,
    issue: result.success ? undefined : 'Correction fields are invalid and the correction is disabled: ' + result.error.issues[0]?.message };
  parsed.set(feature, value);
  return value;
}

const indexCache = new WeakMap<Feature[], WeakMap<Layer[], ReturnType<typeof build>>>();
function build(features: Feature[], layers: Layer[]) {
  const kinds = new Map(layers.map((layer) => [layer.id, layer.kind]));
  const all: TerrainOverride[] = [];
  for (const feature of features) {
    const kind = kinds.get(feature.layerId) as keyof typeof overrideLayers | undefined;
    const layer = kind && overrideLayers[kind];
    if (!layer) continue;
    const item = toOverride(feature, layer);
    if (item) all.push(item);
  }
  return { all, spatial: new SpatialIndex(all.map((value) => ({ bbox: value.bbox, value }))),
    edges: new EdgeIndex(all.flatMap((value) => value.rings.flatMap((polygon) => polygon.map((points) => ({ points, value }))))),
    revision: fingerprint(all.map((item) => [item.id, item.revision, item.layer])) };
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
  const [lon, lat] = point;
  return index.spatial.query([lon, lat, lon, lat]).filter((item) => item.fields.enabled && !item.issue && effectiveAt(item, at) && containsPoint(item, point));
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
export function overridesInBounds(index: OverrideIndex, bounds: [number, number, number, number]) {
  return index.spatial.query(bounds);
}
