import type { Feature, Layer } from '../model.js';
import { longitude, type Location } from '../military/positions.js';
import { interpolate, metresBetween } from './geometry.js';
import { infrastructureKinds, type InfrastructureKind, type InfrastructureReference } from './schema.js';

type Component = { feature: Feature; part: number; kind: InfrastructureKind; points: Location[]; revision: string };
type Segment = { component: Component; index: number; a: Location; b: Location };
type Point = { x: number; y: number };
const cellSize = 0.5, columns = 360 / cellSize;
/** Segments longer than this are tested piecewise when snapping. */
export const densifyMetres = 20000;
const column = (lon: number) => Math.floor((lon + 180) / cellSize);
const row = (lat: number) => Math.floor((lat + 90) / cellSize);
const cell = (x: number, y: number) => y * columns + ((x % columns) + columns) % columns;
const key = (id: string, part: number) => JSON.stringify([id, part]);

function fingerprint(points: Location[], kind: string) {
  let hash = 2166136261;
  const raw = JSON.stringify([kind, points]);
  for (let i = 0; i < raw.length; i++) hash = Math.imul(hash ^ raw.charCodeAt(i), 16777619);
  return raw.length.toString(36) + '-' + (hash >>> 0).toString(36);
}

const cache = new WeakMap<Feature[], WeakMap<Layer[], ReturnType<typeof indexInfrastructure>>>();
export function infrastructureIndex(features: Feature[], layers: Layer[]) {
  let byLayer = cache.get(features);
  if (!byLayer) { byLayer = new WeakMap(); cache.set(features, byLayer); }
  const cached = byLayer.get(layers);
  if (cached) return cached;
  const result = indexInfrastructure(features, layers);
  byLayer.set(layers, result);
  return result;
}

function indexInfrastructure(features: Feature[], layers: Layer[]) {
  const layerMap = new Map(layers.map((layer) => [layer.id, layer]));
  const components = new Map<string, Component>(), grid = new Map<number, Segment[]>();
  const longSegments: Segment[] = [], segments: Segment[] = [];
  for (const feature of features) {
    const layer = layerMap.get(feature.layerId), geometry = feature.geometry;
    if (!layer || layer.referenceOnly || feature.properties.referenceOnly === true || feature.properties.excludeFromSimulation === true) continue;
    const point = geometry.type === 'Point';
    const category = point && (feature.properties.junction === true || ['Roads', 'Railways', 'Rivers', 'Sea lanes'].includes(layer.kind))
      ? 'Junctions' : layer.kind;
    if (!infrastructureKinds.some((kind) => kind === category)) continue;
    const lines = geometry.type === 'LineString' ? [geometry.coordinates] : geometry.type === 'MultiLineString' ? geometry.coordinates
      : geometry.type === 'Point' ? [[geometry.coordinates]] : [];
    for (const [part, line] of lines.entries()) {
      const points = line.map(([lon, lat]): Location => [lon, lat]);
      const component = { feature, part, kind: category as InfrastructureKind, points, revision: fingerprint(points, category) };
      components.set(key(feature.id, part), component);
      for (let i = 0; i < Math.max(1, points.length - 1); i++) {
        const a = points[i], b = points[i + 1] ?? a, segment = { component, index: i, a, b };
        segments.push(segment);
        const unwrapped = a[0] + longitude(b[0] - a[0]);
        const left = column(Math.min(a[0], unwrapped)), right = column(Math.max(a[0], unwrapped));
        const bottom = row(Math.min(a[1], b[1])), top = row(Math.max(a[1], b[1]));
        if ((right - left + 1) * (top - bottom + 1) > 64) { longSegments.push(segment); continue; }
        for (let y = bottom; y <= top; y++) for (let x = left; x <= right; x++) {
          const bucket = cell(x, y);
          let entries = grid.get(bucket);
          if (!entries) { entries = []; grid.set(bucket, entries); }
          entries.push(segment);
        }
      }
    }
  }
  return { components, segments, grid, longSegments, visible: new Set(layers.filter((layer) => layer.visible).map((layer) => layer.id)) };
}

type Index = ReturnType<typeof infrastructureIndex>;
export type SnapCandidate = { coordinates: Location; name: string; source?: string; kind: InfrastructureKind; distance: number;
  infrastructure?: InfrastructureReference; installationId?: string };
type Bounds = { west: number; east: number; south: number; north: number };
const densifyCache = new Map<string, { points: Location[]; south: number; north: number }>();
function densified(a: Location, b: Location) {
  const key = a.join() + ';' + b.join();
  let value = densifyCache.get(key);
  if (!value) {
    const pieces = Math.min(64, Math.max(1, Math.ceil(metresBetween(a, b) / densifyMetres)));
    const points = Array.from({ length: pieces + 1 }, (_, k) => interpolate(a, b, k / pieces));
    value = { points, south: Math.min(...points.map((point) => point[1])), north: Math.max(...points.map((point) => point[1])) };
    if (densifyCache.size > 4096) densifyCache.clear();
    densifyCache.set(key, value);
  }
  return value;
}
export function snapCandidates(index: Index, cursor: Point, project: (point: Location) => Point, options: {
  tolerance: number; kinds: ReadonlySet<InfrastructureKind>; bounds: Bounds; origin: Location; maxMetres?: number;
}): SnapCandidate[] {
  const { west, east, south, north } = options.bounds;
  // Bounds may be unwrapped beyond ±180 or cross the Date Line (west > east); cells wrap around the world.
  const left = column(west), bottom = row(south), top = row(north);
  const right = column(east) < left ? column(east) + columns : column(east);
  const candidates = new Set<Segment>(index.longSegments);
  const broad = (right - left + 1) * (top - bottom + 1) > 1024;
  if (!broad) for (let y = bottom; y <= top; y++) for (let x = left; x <= right; x++) {
    for (const segment of index.grid.get(cell(x, y)) ?? []) candidates.add(segment);
  }
  const found = [];
  for (const { component, index: segment, a, b } of broad ? index.segments : candidates) {
    if (!options.kinds.has(component.kind) || !index.visible.has(component.feature.layerId)) continue;
    let fraction = 0, distance = Infinity;
    if (Math.abs(a[1] - b[1]) + Math.abs(longitude(a[0] - b[0])) < 0.15) {
      // Ordinary short segments (under about 16.7 km): plain screen-space projection onto the segment.
      const start = project(a), end = project(b), dx = end.x - start.x, dy = end.y - start.y;
      fraction = dx || dy ? Math.max(0, Math.min(1, ((cursor.x - start.x) * dx + (cursor.y - start.y) * dy) / (dx * dx + dy * dy))) : 0;
      distance = Math.hypot(cursor.x - start.x - fraction * dx, cursor.y - start.y - fraction * dy);
    } else {
      // Long segments are densified (once, cached) so the screen-space hit matches the interpolated segment used by
      // references. Densified latitudes bound the great-circle path closely, so segments far from the view are skipped.
      const { points, south: low, north: high } = densified(a, b);
      if (high < south - 0.05 || low > north + 0.05) continue;
      const pieces = points.length - 1;
      for (let k = 0; k < pieces; k++) {
        const start = project(points[k]), end = project(points[k + 1]);
        const dx = end.x - start.x, dy = end.y - start.y;
        const local = dx || dy ? Math.max(0, Math.min(1, ((cursor.x - start.x) * dx + (cursor.y - start.y) * dy) / (dx * dx + dy * dy))) : 0;
        const d = Math.hypot(cursor.x - start.x - local * dx, cursor.y - start.y - local * dy);
        if (d < distance) { distance = d; fraction = (k + local) / pieces; }
      }
    }
    if (distance > options.tolerance) continue;
    const coordinates = interpolate(a, b, fraction);
    if (options.maxMetres !== undefined && metresBetween(options.origin, coordinates) > options.maxMetres) continue;
    found.push({ name: component.feature.name, source: String(component.feature.properties.source ?? ''), kind: component.kind,
      coordinates, distance, infrastructure: reference(component, segment, fraction) });
  }
  return found.sort((a, b) => a.distance - b.distance || a.name.localeCompare(b.name)).slice(0, 20);
}
function reference(component: Component, segment: number, fraction: number): InfrastructureReference {
  return { featureId: component.feature.id, component: component.part, revision: component.revision, segment, fraction };
}
export const getComponent = (index: Index, ref: InfrastructureReference) => index.components.get(key(ref.featureId, ref.component));
export function coordinateAt(index: Index, ref: InfrastructureReference) {
  const component = getComponent(index, ref);
  if (!component || component.revision !== ref.revision) return;
  const start = component.points[ref.segment];
  if (start) return interpolate(start, component.points[ref.segment + 1] ?? start, ref.fraction);
}

export function traceBetween(index: Index, start: InfrastructureReference, end: InfrastructureReference): Location[] {
  if (start.featureId !== end.featureId || start.component !== end.component)
    throw Error('The selected points are on disconnected components. Add an explicit connecting leg or choose a shared junction.');
  const component = getComponent(index, start), a = coordinateAt(index, start), b = coordinateAt(index, end);
  if (!component || !a || !b || component.points.length < 2) throw Error('The source line changed or is missing. Snap the endpoints again.');
  const forward = start.segment + start.fraction <= end.segment + end.fraction;
  const first = forward ? start : end, last = forward ? end : start;
  const between = component.points.slice(first.segment + 1, last.segment + 1);
  return [a, ...(forward ? between : between.reverse()), b].filter((point, i, list) =>
    i === 0 || i === list.length - 1 || metresBetween(list[i - 1], point) > 0.001);
}

export function atJunction(index: Index, ref: InfrastructureReference, point: Location) {
  const component = getComponent(index, ref);
  if (!component || component.revision !== ref.revision) return;
  for (let i = 0; i < component.points.length - 1; i++) {
    const a = component.points[i], b = component.points[i + 1], length = metresBetween(a, b);
    if (!length) continue;
    const fraction = Math.max(0, Math.min(1, metresBetween(a, point) / length));
    if (metresBetween(interpolate(a, b, fraction), point) <= 1) return reference(component, i, fraction);
  }
}
