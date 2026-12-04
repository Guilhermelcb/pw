import type { Feature, Scenario } from '../model.js';
import { fingerprint } from '../hash.js';
import { interpolate, routeMetrics, pointAt } from '../movement/geometry.js';
import type { MovementOrder } from '../movement/schema.js';
import { type Location } from '../military/positions.js';
import type { Bounds, TerrainSource } from '../../terrain-data/provider.js';
import { EdgeIndex, SpatialIndex, boxOf, geodesicPieces, unwrapPath } from './spatial.js';
import { containsPoint, effectiveAt, overrideIndex } from './overrides.js';
import type { TerrainSample } from './schema.js';

type Layers = Pick<Scenario, 'features' | 'layers'>;
const layerRelevance = new Set(['Roads', 'Railways', 'Rivers', 'Sea lanes', 'Crossings']);
const indexCache = new WeakMap<Feature[], WeakMap<Scenario['layers'], ReturnType<typeof buildFeatures>>>();
export const isCrossing = (feature: Feature) => feature.geometry.type === 'Point' &&
  (feature.properties.crossing !== undefined || feature.properties.bridge === true || feature.properties.junction === true);

function buildFeatures({ features, layers }: Layers) {
  const layersById = new Map(layers.map((layer) => [layer.id, layer]));
  const entries = [], rivers: { points: number[][]; value: Feature }[] = [];
  const areas: { points: number[][]; value: { feature: Feature; rings: Location[][][]; bbox: Bounds } }[] = [];
  for (const feature of features) {
    const layer = layersById.get(feature.layerId), kind = layer?.kind;
    if (layer?.referenceOnly || !layerRelevance.has(kind ?? '') && !isCrossing(feature) ||
      feature.properties.referenceOnly === true || feature.properties.excludeFromSimulation === true) continue;
    const g = feature.geometry;
    if (kind === 'Rivers') for (const polygon of g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : []) {
      const rings = polygon.map((ring) => unwrapPath(ring));
      const value = { feature, rings: [rings], bbox: boxOf(rings[0]) };
      for (const ring of rings) areas.push({ points: ring, value });
    }
    const paths = g.type === 'Point' ? [[g.coordinates]] : g.type === 'LineString' ? [g.coordinates] :
      g.type === 'MultiLineString' || g.type === 'Polygon' ? g.coordinates : g.coordinates.flat();
    for (const points of paths) {
      if (!points.length) continue;
      entries.push({ bbox: boxOf(unwrapPath(points)), value: feature });
      if (kind === 'Rivers' && (g.type === 'LineString' || g.type === 'MultiLineString')) rivers.push({ points, value: feature });
    }
  }
  return { features: new SpatialIndex(entries), rivers: new EdgeIndex(rivers), riverAreas: new EdgeIndex(areas) };
}
export function featureIndex(scenario: Layers) {
  let perLayer = indexCache.get(scenario.features);
  if (!perLayer) { perLayer = new WeakMap(); indexCache.set(scenario.features, perLayer); }
  let index = perLayer.get(scenario.layers);
  if (!index) { index = buildFeatures(scenario); perLayer.set(scenario.layers, index); }
  return index;
}
const regionEdges = new WeakMap<TerrainSource, EdgeIndex<string>>();
function footprintFor(source: TerrainSource) {
  const known = regionEdges.get(source);
  if (known) return known;
  const [w, s, e, n] = source.manifest.bounds;
  const paths = w === -180 && e === 180 ? [] : [
    { points: [[w, s], [w, n], [e, n], [e, s], [w, s]], value: source.manifest.id },
  ];
  const index = new EdgeIndex(paths);
  regionEdges.set(source, index);
  return index;
}

export const referenceEvidence = (evidence?: string) => !evidence || !['Documented', 'Fictional'].includes(evidence);
export function vectorSurface(point: Location, sources: readonly TerrainSource[], terrain: TerrainSample) {
  const correction = terrain.sources.surface?.layer !== 'dataset' ? terrain.sources.surface : undefined;
  const fraction = terrain.sources.landFraction?.layer !== 'dataset' ? terrain.sources.landFraction : undefined;
  if (correction || fraction) {
    const source = correction ?? fraction!;
    const surface = correction ? terrain.effective.surface : terrain.effective.landFraction === 0 ? 'inland-water'
      : terrain.effective.landFraction === 1 ? 'land' : 'mixed';
    return { surface, sourceId: source.sourceId, evidence: source.evidence, detailedModern: false, revision: source.revision };
  }
  for (const source of sources) {
    if (!source.boundaries || !source.covers(point)) continue;
    const value = source.sample(point)?.values.surface;
    const effective = terrain.sources.surface;
    if (referenceEvidence(source.manifest.evidence) && effective && !referenceEvidence(effective.evidence) &&
        terrain.effective.surface !== value) continue;
    if (value) return { surface: value, sourceId: source.manifest.id, evidence: source.manifest.evidence,
      detailedModern: source.manifest.detailedCoastline === true && source.manifest.evidence === 'Modern baseline', revision: source.manifest.revision };
  }
}
const geodesicCache = new WeakMap<MovementOrder, ReturnType<typeof geodesicPieces>[]>();
export function routeGeodesicPieces(order: MovementOrder) {
  let parts = geodesicCache.get(order);
  if (!parts) {
    parts = routeMetrics(order).legs.map((leg) => geodesicPieces(leg.segments));
    geodesicCache.set(order, parts);
  }
  return parts;
}
const corridorCache = new WeakMap<object, WeakMap<MovementOrder, unknown[]>>();
/** Narrow dependency corridor around the stored geodesics and nearby authored crossing points. */
export function corridor<T>(order: MovementOrder, index: SpatialIndex<T>, distance = 0) {
  let byRoute = corridorCache.get(index);
  if (!byRoute) { byRoute = new WeakMap(); corridorCache.set(index, byRoute); }
  const existing = distance === 0 ? byRoute.get(order) : undefined;
  if (existing) return existing as T[];
  const found = new Set<T>();
  for (const { from, end, at, distance: length } of routeGeodesicPieces(order).flat()) {
    if (at + length < distance) continue;
    const middle = interpolate(from, end, 0.5);
    const [w, s, e, n] = boxOf(unwrapPath([from, middle, end]));
    const pad = Math.min(180, 0.004 / Math.max(0.001, Math.cos(middle[1] * Math.PI / 180)));
    for (const item of index.query([w - pad, s - 0.004, e + pad, n + 0.004])) found.add(item);
  }
  const list = [...found];
  if (distance === 0) byRoute.set(order, list);
  return list;
}
export type Cut = { from: number; to: number; spanFrom: number; spanTo: number; point: Location };
export type WaterHit = { at: number; id: string; name: string; feature?: Feature; evidence?: string; width?: number };
export function routeCuts(scenario: Layers, order: MovementOrder, sources: readonly TerrainSource[], at: string, step: number) {
  const overrides = overrideIndex(scenario.features, scenario.layers);
  const indexed = featureIndex(scenario);
  const route = routeMetrics(order);
  return route.legs.map((leg, j) => {
    if (!leg.length) return { pieces: [] as Cut[], rivers: [] as WaterHit[] };
    const cuts = [leg.start, leg.start + leg.length];
    const rivers: WaterHit[] = [];
    type RiverArea = { id: string; name: string; rings: Location[][][]; bbox: Bounds; evidence?: string; feature?: Feature };
    const waterAreas = new Map<object, { water: RiverArea; entries: number[] }>();
    const addArea = (key: object, water: RiverArea, distance: number) => {
      const entry = waterAreas.get(key) ?? { water, entries: [] };
      entry.entries.push(distance); waterAreas.set(key, entry);
    };
    for (const section of routeGeodesicPieces(order)[j]) {
      for (const hit of overrides.edges.intersections(section))
        if (hit.value.fields.enabled && !hit.value.issue && effectiveAt(hit.value, at)) cuts.push(hit.at);
      for (const hit of indexed.rivers.intersections(section))
        rivers.push({ at: hit.at, id: hit.value.id, name: hit.value.name, feature: hit.value, evidence: String(hit.value.properties.confidence ?? 'Unknown') });
      for (const hit of indexed.riverAreas.intersections(section))
        addArea(hit.value, { ...hit.value, id: hit.value.feature.id, name: hit.value.feature.name,
          evidence: String(hit.value.feature.properties.confidence ?? 'Unknown') }, hit.at);
      for (const source of sources) {
        for (const hit of source.riverAreas?.intersections(section) ?? [])
          addArea(hit.value, { ...hit.value, evidence: source.manifest.evidence }, hit.at);
        for (const hit of footprintFor(source).intersections(section)) cuts.push(hit.at);
        for (const hit of source.boundaries?.intersections(section) ?? []) cuts.push(hit.at);
        for (const hit of source.rivers?.intersections(section) ?? [])
          rivers.push({ at: hit.at, id: hit.value.id, name: hit.value.name, evidence: source.manifest.evidence });
      }
    }
    for (const { water, entries } of waterAreas.values()) {
      const edges = entries.sort((a, b) => a - b).filter((value, i) => i === 0 || value - entries[i - 1] > 0.1);
      for (let i = 1; i < edges.length; i++) {
        const at = (edges[i - 1] + edges[i]) / 2;
        if (containsPoint(water, pointAt(order, at)!)) rivers.push({ id: water.id, name: water.name, at, feature: water.feature, evidence: water.evidence, width: edges[i] - edges[i - 1] });
      }
    }
    cuts.sort((a, b) => a - b);
    const breaks = cuts.filter((value, i) => i === 0 || value - cuts[i - 1] > 0.0001);
    const pieces: Cut[] = [];
    for (let i = 1; i < breaks.length; i++) {
      const start = breaks[i - 1], length = breaks[i] - start;
      const center = pointAt(order, start + length / 2)!;
      const scales = sources.filter((source) => source.manifest.kind === 'raster-tiles' && source.covers(center)).map((source) => source.manifest.resolutionMeters);
      // At most four times the ordinary sampling budget, plus mandatory vector boundaries.
      const localStep = Math.max(step / 4, Math.min(step, ...scales));
      const count = Math.max(1, Math.ceil(length / localStep));
      for (let j = 0; j < count; j++) {
        const from = start + length * j / count, to = start + length * (j + 1) / count;
        pieces.push({ from, to, spanFrom: start, spanTo: breaks[i], point: pointAt(order, (from + to) / 2)! });
      }
    }
    const seen = new Map<string, number>();
    return { pieces, rivers: rivers.sort((a, b) => a.at - b.at).filter(({ id, at }) => {
      if (at - (seen.get(id) ?? -Infinity) < 0.05) return false;
      seen.set(id, at);
      return true;
    }) };
  });
}

const routeBox = new WeakMap<MovementOrder, Bounds>();
export function routeBounds(order: MovementOrder, padding = 0.02): Bounds {
  const cached = routeBox.get(order);
  if (cached && padding === 0.02) return cached;
  const vertices = routeGeodesicPieces(order).flatMap((leg) => leg.flatMap((piece) => [piece.from, piece.end]));
  if (!vertices.length) return [0, 0, 0, 0];
  const [w, s, e, n] = boxOf(unwrapPath(vertices));
  const wrap = (x: number) => ((x + 180) % 360 + 360) % 360 - 180;
  const bounds: Bounds = e - w + padding * 2 >= 360 ? [-180, Math.max(-90, s - padding), 180, Math.min(90, n + padding)]
    : [wrap(w - padding), Math.max(-90, s - padding), wrap(e + padding), Math.min(90, n + padding)];
  if (padding === 0.02) routeBox.set(order, bounds);
  return bounds;
}

export function routeFingerprint(order: MovementOrder) {
  return fingerprint([order.waypoints.map((point) => [point.coordinates, point.crossingId]), order.legs.map((leg) => [leg.mode, leg.vertices, leg.trace])]);
}
