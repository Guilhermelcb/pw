import { area, length } from '@turf/turf';
import { geometry, newFeature, uid, type Feature, type Geometry, type Position } from './model.js';

export function paths(g: Geometry): Position[][] {
  switch (g.type) {
    case 'Point':
      return [[g.coordinates]];
    case 'LineString':
      return [g.coordinates];
    case 'Polygon':
    case 'MultiLineString':
      return g.coordinates;
    case 'MultiPolygon':
      return g.coordinates.flat();
  }
}
export const wrap = (n: number) => ((((n + 180) % 360) + 360) % 360) - 180;
function continuous(line: Position[], anchor = line[0][0]): Position[] {
  let previous = anchor;
  return line.map(([lon, lat, ...alt]) => {
    previous += wrap(lon - previous);
    return [previous, lat, ...alt];
  });
}
export function displayGeometry(g: Geometry): Geometry {
  const poly = (rings: Position[][]) => rings.map((line) => continuous(line, rings[0][0][0]));
  if (g.type === 'LineString') return { ...g, coordinates: continuous(g.coordinates) };
  if (g.type === 'MultiLineString')
    return { ...g, coordinates: g.coordinates.map((line) => continuous(line)) };
  if (g.type === 'Polygon') return { ...g, coordinates: poly(g.coordinates) };
  if (g.type === 'MultiPolygon') return { ...g, coordinates: g.coordinates.map(poly) };
  return g;
}
export function extent(
  features: Pick<Feature, 'geometry'>[]
): [number, number, number, number] | null {
  const points = features.flatMap((f) => paths(f.geometry).flat());
  if (!points.length) return null;
  const longs = points.map((p) => p[0]).sort((a, b) => a - b);
  let gap = -1,
    west = longs[0],
    south = 90,
    north = -90;
  for (let i = 0; i < longs.length; i++) {
    const next = i + 1 < longs.length ? longs[i + 1] : longs[0] + 360;
    if (next - longs[i] > gap) {
      gap = next - longs[i];
      west = wrap(next);
    }
  }
  for (const p of points) {
    south = Math.min(south, p[1]);
    north = Math.max(north, p[1]);
  }
  return [west, south, west + 360 - gap, north];
}
export function metric(g: Geometry): { value: number; unit: 'km' | 'km²' | 'point' } {
  if (g.type === 'Point') return { value: 0, unit: 'point' };
  const f = { type: 'Feature' as const, properties: {}, geometry: displayGeometry(g) };
  return g.type.includes('Polygon')
    ? { value: area(f) / 1e6, unit: 'km²' }
    : { value: length(f, { units: 'kilometers' }), unit: 'km' };
}
export function readGeoJSON(raw: unknown, layerId: string, occupied: Iterable<string> = []) {
  if (!raw || typeof raw !== 'object' || !('type' in raw))
    throw Error('Choose a GeoJSON Feature or FeatureCollection.');
  if ('crs' in raw && raw.crs && !/4326|CRS84/i.test(JSON.stringify(raw.crs)))
    throw Error('Reproject the file to EPSG:4326 in QGIS.');
  const rows =
    raw.type === 'Feature'
      ? [raw]
      : raw.type === 'FeatureCollection' && 'features' in raw && Array.isArray(raw.features)
      ? raw.features
      : null;
  if (!rows) throw Error('Expected a GeoJSON Feature or FeatureCollection.');
  const used = new Set(occupied),
    features: Feature[] = [],
    errors: string[] = [];
  rows.forEach((item: unknown, index) => {
    try {
      if (
        !item ||
        typeof item !== 'object' ||
        !('type' in item) ||
        item.type !== 'Feature' ||
        !('geometry' in item)
      )
        throw Error('Expected a Feature.');
      const g = geometry.safeParse(item.geometry);
      if (!g.success)
        throw Error(
          'Unsupported or invalid geometry. Check the type, vertices and WGS 84 coordinates.'
        );
      const props = 'properties' in item ? item.properties : null;
      if (props != null && (typeof props !== 'object' || Array.isArray(props)))
        throw Error('Invalid properties.');
      const p = (props ?? {}) as Record<string, unknown>;
      const name =
        String(p.name ?? p.NAME ?? p.Name ?? ('id' in item ? item.id : '') ?? '').trim() ||
        'Feature ' + (index + 1);
      const f = newFeature(layerId, name.slice(0, 240), g.data, p);
      const id =
        'id' in item && (typeof item.id === 'string' || typeof item.id === 'number')
          ? String(item.id)
          : '';
      if (id && id.length <= 240 && !used.has(id)) f.id = id;
      while (used.has(f.id)) f.id = uid();
      used.add(f.id);
      features.push(f);
    } catch (e) {
      errors.push('Feature ' + (index + 1) + ': ' + (e instanceof Error ? e.message : String(e)));
    }
  });
  return { features, errors };
}
export function toGeoJSON(features: Feature[]) {
  return {
    type: 'FeatureCollection' as const,
    features: features.map((f) => ({
      type: 'Feature' as const,
      id: f.id,
      geometry: f.geometry,
      properties: { ...f.properties, name: f.name },
    })),
  };
}
