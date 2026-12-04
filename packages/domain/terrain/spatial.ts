import { longitude, type Location } from '../military/positions.js';
import { interpolate } from '../movement/geometry.js';
import type { Bounds } from '../../terrain-data/provider.js';

export const boxOf = (points: readonly Location[]): Bounds => {
  const box: Bounds = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of points) {
    box[0] = Math.min(box[0], x); box[1] = Math.min(box[1], y);
    box[2] = Math.max(box[2], x); box[3] = Math.max(box[3], y);
  }
  return box;
};
export function unwrapPath(points: readonly number[][]): Location[] {
  let prior = points[0]?.[0] ?? 0;
  return points.map(([lon, lat]) => { prior += longitude(lon - prior); return [prior, lat]; });
}
const overlap = (a: Bounds, b: Bounds) => a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
type Entry<T> = { bbox: Bounds; value: T };
type Tree<T> = { bbox: Bounds; entries: Entry<T>[] } | { bbox: Bounds; children: Tree<T>[] };
function build<T>(entries: Entry<T>[]): Tree<T> {
  const bbox: Bounds = [Infinity, Infinity, -Infinity, -Infinity];
  for (const { bbox: [west, south, east, north] } of entries) {
    bbox[0] = Math.min(bbox[0], west); bbox[1] = Math.min(bbox[1], south);
    bbox[2] = Math.max(bbox[2], east); bbox[3] = Math.max(bbox[3], north);
  }
  if (entries.length <= 24) return { bbox, entries };
  const axis = bbox[2] - bbox[0] > bbox[3] - bbox[1] ? 0 : 1;
  entries.sort((a, b) => a.bbox[axis] + a.bbox[axis + 2] - b.bbox[axis] - b.bbox[axis + 2]);
  const middle = entries.length >> 1;
  return { bbox, children: [build(entries.slice(0, middle)), build(entries.slice(middle))] };
}

/** Packed bounding-box index with equivalent world copies queried at the Date Line. */
export class SpatialIndex<T> {
  private tree: Tree<T>;
  constructor(entries: Entry<T>[]) { this.tree = build(entries); }
  query([w, s, e, n]: Bounds) {
    const found = new Set<T>();
    const east = e < w ? e + 360 : e;
    for (const shift of [0, -360, 360]) {
      const box: Bounds = [w + shift, s, east + shift, n];
      const visit = (node: Tree<T>) => {
        if (!overlap(node.bbox, box)) return;
        if ('children' in node) for (const child of node.children) visit(child);
        else for (const entry of node.entries) if (overlap(entry.bbox, box)) found.add(entry.value);
      };
      visit(this.tree);
    }
    return [...found];
  }
}

export type Edge<T> = { a: Location; b: Location; value: T; previous?: Location; next?: Location };
export class EdgeIndex<T> {
  private tree: SpatialIndex<Edge<T>>;
  constructor(paths: { points: readonly number[][]; value: T }[]) {
    const entries: Entry<Edge<T>>[] = [];
    for (const { points, value } of paths) {
      const line = unwrapPath(points);
      for (let i = 1; i < line.length; i++) {
        const a = line[i - 1], b = line[i];
        if (a[0] !== b[0] || a[1] !== b[1]) entries.push({ bbox: boxOf([a, b]), value: { a, b, value, previous: line[i - 2], next: line[i + 1] } });
      }
    }
    this.tree = new SpatialIndex(entries);
  }
  touches([x, y]: Location, tolerance = 1e-8) {
    const latitudeScale = Math.max(0.01, Math.cos(y * Math.PI / 180));
    const dx = tolerance / latitudeScale;
    return this.tree.query([x - dx, y - tolerance, x + dx, y + tolerance]).some(({ a, b }) => {
      const ax = longitude(a[0] - x) * latitudeScale, ay = a[1] - y;
      const vx = longitude(b[0] - a[0]) * latitudeScale, vy = b[1] - a[1];
      const fraction = Math.max(0, Math.min(1, -(ax * vx + ay * vy) / (vx * vx + vy * vy)));
      return Math.hypot(ax + fraction * vx, ay + fraction * vy) <= tolerance;
    });
  }
  intersections(segment: RouteSegment) {
    const { from, end, at, distance } = segment;
    const hits: { at: number; value: T; edge: [Location, Location]; previous?: Location; next?: Location }[] = [];
    // A short geodesic bows slightly beyond its endpoint box.
    const center = interpolate(from, end, 0.5);
    const [w, s, e, n] = boxOf(unwrapPath([from, center, end]));
    for (const { a, b, value, previous, next } of this.tree.query([w - 0.00008, s - 0.00008, e + 0.00008, n + 0.00008])) {
      const t = crossingFraction(from, end, a, b);
      if (t !== undefined) hits.push({ at: at + distance * t, value, edge: [a, b], previous, next });
    }
    return hits;
  }
}
export type RouteSegment = { from: Location; end: Location; at: number; distance: number };
/** Bound the local chord length before testing it against WGS84 vector edges. */
export function geodesicPieces(segments: RouteSegment[]): RouteSegment[] {
  const pieces: RouteSegment[] = [];
  for (const segment of segments) {
    const count = Math.max(1, Math.ceil(segment.distance / 5000));
    for (let i = 0; i < count; i++) pieces.push({
      from: interpolate(segment.from, segment.end, i / count), end: interpolate(segment.from, segment.end, (i + 1) / count),
      at: segment.at + segment.distance * i / count, distance: segment.distance / count,
    });
  }
  return pieces;
}

function crossingFraction(a: Location, b: Location, c: Location, d: Location) {
  const shift = (p: Location): Location => [a[0] + longitude(p[0] - a[0]), p[1]];
  const [B, C, D] = [shift(b), shift(c), shift(d)];
  const dx = D[0] - C[0], dy = D[1] - C[1];
  const side = ([x, y]: Location) => (x - C[0]) * dy - (y - C[1]) * dx;
  let low = 0, high = 1, sign = side(a);
  const finish = side(B);
  if (Math.abs(sign) < 1e-14 && Math.abs(finish) < 1e-14 || sign * finish > 0) return undefined;
  if (Math.abs(sign) < 1e-14) high = 0;
  else if (Math.abs(finish) < 1e-14) low = 1;
  for (let i = 0; i < 24 && high - low > 1e-8; i++) {
    const mid = (low + high) / 2, value = side(shift(interpolate(a, b, mid)));
    if (value * sign > 0) { low = mid; sign = value; }
    else high = mid;
  }
  const fraction = (low + high) / 2;
  const hit = shift(interpolate(a, b, fraction));
  const along = Math.abs(dx) >= Math.abs(dy) ? (hit[0] - C[0]) / dx : (hit[1] - C[1]) / dy;
  return along >= -1e-6 && along <= 1 + 1e-6 ? fraction : undefined;
}
