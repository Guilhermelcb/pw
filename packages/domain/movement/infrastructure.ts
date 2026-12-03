import type { Feature, Layer } from '../model.js';
import { longitude, type Location } from '../military/positions.js';
import { interpolate, metresBetween } from './geometry.js';
import { infrastructureKinds, type InfrastructureKind, type InfrastructureReference } from './schema.js';

type Component = { feature: Feature; part: number; kind: InfrastructureKind; points: Location[]; revision: string };
type Segment = { component: Component; index: number; a: Location; b: Location };
type Point = { x: number; y: number };
const cellSize = 0.5, columns = 360 / cellSize;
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
    if (!layer || feature.properties.referenceOnly === true) continue;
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
export function snapCandidates(index: Index, cursor: Point, project: (point: Location) => Point, options: {
  tolerance: number; kinds: ReadonlySet<InfrastructureKind>; bounds: Bounds; origin: Location; maxMetres?: number;
}): SnapCandidate[] {
  const { west, east, south, north } = options.bounds;
  const left = column(west), right = column(east), bottom = row(south), top = row(north);
  const candidates = new Set<Segment>(index.longSegments);
  const broad = (right - left + 1) * (top - bottom + 1) > 1024;
  if (!broad) for (let y = bottom; y <= top; y++) for (let x = left; x <= right; x++) {
    for (const segment of index.grid.get(cell(x, y)) ?? []) candidates.add(segment);
  }
  const found = [];
  for (const { component, index: segment, a, b } of broad ? index.segments : candidates) {
    if (!options.kinds.has(component.kind) || !index.visible.has(component.feature.layerId)) continue;
    const start = project(a), end = project(b), dx = end.x - start.x, dy = end.y - start.y;
    const fraction = dx || dy ? Math.max(0, Math.min(1, ((cursor.x - start.x) * dx + (cursor.y - start.y) * dy) / (dx * dx + dy * dy))) : 0;
    const distance = Math.hypot(cursor.x - start.x - fraction * dx, cursor.y - start.y - fraction * dy);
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
