import { applyOffset, geographicOffset, longitude, normalizeHeading, type Location } from '../military/positions.js';
import type { Leg, MovementOrder } from './schema.js';

export const metresBetween = (a: Location, b: Location) => geographicOffset(a, b).distance;
export function interpolate(a: Location, b: Location, ratio: number): Location {
  if (ratio <= 0) return a;
  if (ratio >= 1) return b;
  const offset = geographicOffset(a, b);
  return applyOffset(a, offset.east * ratio, offset.north * ratio);
}
export function continuousLine(points: Location[]) {
  let previous = points[0]?.[0] ?? 0;
  return points.map(([lon, lat]): Location => {
    previous += longitude(lon - previous);
    return [previous, lat];
  });
}
export function legPoints(leg: Leg, points: ReadonlyMap<string, Location>): Location[] {
  if (leg.vertices) return leg.vertices;
  const start = points.get(leg.from), end = points.get(leg.to);
  return start && end ? [start, end] : [];
}

const cache = new WeakMap<MovementOrder, ReturnType<typeof measure>>();
function measure(order: MovementOrder) {
  const points = new Map(order.waypoints.map((item) => [item.id, item.coordinates]));
  const byMode = new Map<string, number>();
  let metres = 0;
  const legs = order.legs.map((leg) => {
    const vertices = legPoints(leg, points);
    const start = metres;
    const segments = vertices.slice(1).map((end, i) => {
      const from = vertices[i], distance = metresBetween(from, end), at = metres;
      metres += distance;
      return { from, end, at, distance };
    });
    byMode.set(leg.mode, (byMode.get(leg.mode) ?? 0) + metres - start);
    return { leg, vertices, segments, start, length: metres - start };
  });
  const end = order.waypoints.at(-1);
  return { metres, legs, byMode, displacement: end ? metresBetween(order.origin.coordinates, end.coordinates) : 0 };
}
export function routeMetrics(order: MovementOrder) {
  const cached = cache.get(order);
  if (cached) return cached;
  const value = measure(order);
  cache.set(order, value);
  return value;
}
/** Distance tolerance (metres) used to treat two route distances as the same boundary. */
export const boundaryTolerance = 1e-6;
const bearingBetween = (a: Location, b: Location) => {
  const offset = geographicOffset(a, b);
  return normalizeHeading(Math.atan2(offset.east, offset.north) * 180 / Math.PI);
};
/** Initial great-circle bearing leaving `a` toward `b`. */
export const departureBearing = (a: Location, b: Location) => bearingBetween(a, b);
/** Final great-circle bearing arriving at `b` from `a` (reverse initial bearing from b). */
export const arrivalBearing = (a: Location, b: Location) => normalizeHeading(bearingBetween(b, a) + 180);

/** Geographical position at a cumulative route distance. Interpolation is independent of active-leg semantics. */
export function pointAt(order: MovementOrder, metres: number): Location | undefined {
  const route = routeMetrics(order), distance = Math.max(0, Math.min(route.metres, metres));
  for (const leg of route.legs) for (const segment of leg.segments) {
    if (segment.distance > 0 && distance <= segment.at + segment.distance + boundaryTolerance)
      return interpolate(segment.from, segment.end, Math.min(1, (distance - segment.at) / segment.distance));
  }
  return order.waypoints.at(-1)?.coordinates;
}

/** Route vertices between two cumulative distances, for drawing traversed, previewed and remaining portions. */
export function sliceRoute(order: MovementOrder, from: number, to: number): Location[] {
  const route = routeMetrics(order), start = Math.max(0, Math.min(from, to)), end = Math.min(route.metres, Math.max(from, to));
  const points: Location[] = [];
  const push = (point: Location) => { const last = points.at(-1); if (!last || last[0] !== point[0] || last[1] !== point[1]) points.push(point); };
  for (const leg of route.legs) for (const segment of leg.segments) {
    if (!(segment.distance > 0)) continue;
    const a = segment.at, b = segment.at + segment.distance;
    if (b < start || a > end) continue;
    push(start > a ? interpolate(segment.from, segment.end, (start - a) / segment.distance) : segment.from);
    push(end < b ? interpolate(segment.from, segment.end, (end - a) / segment.distance) : segment.end);
  }
  return points;
}

const segmentCache = new WeakMap<object, RouteSegment[]>();
type RouteSegment = ReturnType<typeof routeMetrics>['legs'][number]['segments'][number];
function positiveSegments(route: ReturnType<typeof routeMetrics>) {
  let value = segmentCache.get(route);
  if (!value) { value = route.legs.flatMap((leg) => leg.segments.filter((part) => part.distance > 0)); segmentCache.set(route, value); }
  return value;
}

/**
 * Route progress at a cumulative distance. Legs and segments are active on the half-open interval [start, end):
 * at an exact boundary the preceding leg is completed and the following leg is active. Zero-length legs are never
 * active and count as completed once reached. At the final distance the route is arrived and no leg is active.
 */
export function routeProgress(order: MovementOrder, metres: number) {
  const route = routeMetrics(order);
  const distance = Math.max(0, Math.min(route.metres, metres));
  const arrived = route.metres > 0 && distance >= route.metres - boundaryTolerance;
  const completed: string[] = [];
  let active: (typeof route.legs)[number] | undefined, activeIndex = -1, previousLeg: (typeof route.legs)[number] | undefined;
  for (const [i, leg] of route.legs.entries()) {
    if (leg.length > 0 && !arrived && distance >= leg.start - boundaryTolerance && distance < leg.start + leg.length - boundaryTolerance) {
      active = leg; activeIndex = i; break;
    }
    if (distance >= leg.start + leg.length - boundaryTolerance) {
      completed.push(leg.leg.id);
      if (leg.length > 0) previousLeg = leg;
    }
  }
  const next = route.legs.slice(activeIndex + 1 || completed.length).find((leg) => leg !== active && leg.length > 0);
  const segments = positiveSegments(route);
  // Segments are ordered by cumulative distance: binary search for the last one starting before, and the first ending after.
  let low = 0, high = segments.length;
  while (low < high) { const mid = (low + high) >> 1; if (segments[mid].at < distance - boundaryTolerance) low = mid + 1; else high = mid; }
  const incoming = low > 0 ? segments[low - 1] : undefined;
  low = 0; high = segments.length;
  while (low < high) { const mid = (low + high) >> 1; if (segments[mid].at + segments[mid].distance > distance + boundaryTolerance) high = mid; else low = mid + 1; }
  const outgoing = arrived ? undefined : segments[low];
  const point = pointAt(order, distance) ?? order.origin.coordinates;
  const boundary = !!previousLeg && Math.abs(previousLeg.start + previousLeg.length - distance) <= boundaryTolerance;
  return {
    distance, total: route.metres, remaining: Math.max(0, route.metres - distance), arrived,
    completedLegIds: completed, activeLeg: active?.leg, activeLegIndex: active ? activeIndex : undefined,
    nextLeg: active ? next?.leg : (arrived ? undefined : next?.leg),
    point,
    arrivalBearing: incoming ? arrivalBearing(incoming.from, incoming.at + incoming.distance > distance + boundaryTolerance ? point : incoming.end) : undefined,
    departureBearing: outgoing ? departureBearing(distance > outgoing.at ? point : outgoing.from, outgoing.end) : undefined,
    atLegBoundary: boundary,
    transition: boundary && active && previousLeg && previousLeg.leg.mode !== active.leg.mode
      ? { fromLegId: previousLeg.leg.id, toLegId: active.leg.id, fromMode: previousLeg.leg.mode, toMode: active.leg.mode } : undefined,
  };
}

/** Compatibility view of {@link routeProgress}: the active leg at a boundary is the following leg; at arrival, the final leg. */
export function atDistance(order: MovementOrder, metres: number) {
  const route = routeMetrics(order);
  if (!route.legs.some((leg) => leg.length > 0)) return;
  const progress = routeProgress(order, metres);
  const leg = progress.activeLeg ?? [...route.legs].reverse().find((part) => part.length > 0)!.leg;
  return { point: progress.point, bearing: progress.departureBearing ?? progress.arrivalBearing ?? 0, leg, remaining: progress.remaining,
    progress };
}

export function portableLine(points: Location[]) {
  const parts: Location[][] = [[points[0]]];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i], delta = longitude(b[0] - a[0]);
    let part = parts.at(-1)!;
    const end = a[0] + delta;
    if (end > 180 || end < -180) {
      const edge = end > 180 ? 180 : -180;
      let low = 0, high = 1;
      for (let j = 0; j < 30; j++) {
        const t = (low + high) / 2;
        const lon = a[0] + longitude(interpolate(a, b, t)[0] - a[0]);
        if ((lon < edge) === (delta > 0)) low = t;
        else high = t;
      }
      const lat = interpolate(a, b, (low + high) / 2)[1];
      if (metresBetween(part.at(-1)!, [edge, lat]) > 0.001) part.push([edge, lat]);
      part = [[-edge, lat]];
      parts.push(part);
    }
    part.push(b);
  }
  const lines = parts.filter((part) => part.length >= 2);
  return lines.length > 1 ? { type: 'MultiLineString' as const, coordinates: lines }
    : { type: 'LineString' as const, coordinates: lines[0] ?? points };
}
