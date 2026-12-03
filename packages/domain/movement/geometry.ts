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
export function atDistance(order: MovementOrder, metres: number) {
  const route = routeMetrics(order), distance = Math.max(0, Math.min(route.metres, metres));
  const leg = route.legs.find((part) => part.length && distance <= part.start + part.length);
  const segment = leg?.segments.find((part) => part.distance && distance <= part.at + part.distance);
  if (!leg || !segment) return;
  const point = interpolate(segment.from, segment.end, (distance - segment.at) / segment.distance);
  const offset = geographicOffset(distance === segment.at + segment.distance
    ? interpolate(segment.from, segment.end, 0.999999) : point, segment.end);
  return { point, bearing: normalizeHeading(Math.atan2(offset.east, offset.north) * 180 / Math.PI),
    leg: leg.leg, remaining: route.metres - distance };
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
