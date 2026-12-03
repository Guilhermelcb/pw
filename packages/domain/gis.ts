import { area, booleanPointInPolygon, intersect, kinks, length, lineIntersect } from '@turf/turf';
import { z } from 'zod';
import { geometry, kinds, newFeature, uid, type Feature, type Geometry, type Layer, type Position, type Scenario } from './model.js';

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

const localTopologyLimit = 1500;
const polygon = (coordinates: Position[][]) => ({ type: 'Polygon' as const, coordinates });
const line = (coordinates: Position[]) => ({ type: 'LineString' as const, coordinates });

function polygonBounds(ring: Position[]) {
  const bounds = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of ring) {
    bounds[0] = Math.min(bounds[0], x);
    bounds[1] = Math.min(bounds[1], y);
    bounds[2] = Math.max(bounds[2], x);
    bounds[3] = Math.max(bounds[3], y);
  }
  return bounds;
}

function checkMultipartOverlap(polygons: Position[][][]) {
  const parts = polygons.map((rings) => ({ rings, bounds: polygonBounds(rings[0]) }));
  let review = false;
  for (let i = 0; i < parts.length; i++) {
    const { rings, bounds: [west, south, east, north] } = parts[i];
    for (const part of parts.slice(0, i)) {
      const [w, s, e, n] = part.bounds;
      const shift = 360 * Math.round((west + east - w - e) / 720);
      if (west >= e + shift || east <= w + shift || south >= n || north <= s) continue;
      const aligned = shift ? part.rings.map((ring) => ring.map(([x, y, ...alt]): Position => [x + shift, y, ...alt])) : part.rings;
      let overlap;
      try { overlap = intersect(polygon(rings), polygon(aligned)); }
      catch { review = true; }
      if (overlap) throw Error('MultiPolygon parts overlap. Check the geometry in QGIS.');
    }
  }
  return review;
}

/** Validate individual polygon topology in its continuous longitude frame. */
export function checkTopology(g: Geometry): string | undefined {
  if (g.type !== 'Polygon' && g.type !== 'MultiPolygon') return;
  const continuous = displayGeometry(g);
  const polygons = continuous.type === 'Polygon' ? [continuous.coordinates]
    : continuous.type === 'MultiPolygon' ? continuous.coordinates : [];
  let review = false;
  for (const rings of polygons) {
    const [outer, ...holes] = rings;
    for (const ring of rings) {
      const first = ring[0];
      const last = ring.at(-1)!;
      if (Math.abs(first[0] - last[0]) > 1e-8)
        throw Error('A polygon ring cannot encircle the whole world. Split the geometry in QGIS.');
      ring[ring.length - 1] = first;
      if (area(polygon([ring])) === 0) throw Error('A polygon ring has zero area.');
    }
    if (rings.reduce((size, ring) => size + ring.length, 0) > localTopologyLimit) {
      review = true;
      continue;
    }
    if (rings.some((ring) => kinks(line(ring)).features.length))
      throw Error('A polygon ring intersects itself. Check its vertices in QGIS.');
    for (let i = 0; i < holes.length; i++) {
      const hole = holes[i];
      if (!hole.slice(0, -1).every((point) => booleanPointInPolygon(point, polygon([outer]), { ignoreBoundary: true })) ||
          lineIntersect(line(hole), line(outer)).features.length)
        throw Error('A polygon hole must stay entirely inside its exterior ring.');
      for (const other of holes.slice(0, i)) {
        if (lineIntersect(line(hole), line(other)).features.length ||
            booleanPointInPolygon(hole[0], polygon([other])) || booleanPointInPolygon(other[0], polygon([hole])))
          throw Error('Polygon holes must not touch or overlap.');
      }
    }
  }
  if (polygons.length > 64) review = true;
  else if (!review && polygons.length > 1) review = checkMultipartOverlap(polygons);
  return review ? 'Complex polygon. Check topology in QGIS before using this feature.' : undefined;
}

const atlasLayer = z.object({
  id: z.string().trim().min(1).max(240),
  name: z.string().trim().min(1).max(240),
  kind: z.enum(kinds).refine((kind) => kind !== 'Historical raster'),
  source: z.string().default(''),
});

export function inspectScenarioTopology(scenario: Scenario) {
  const warnings: string[] = [];
  for (const feature of scenario.features) {
    try {
      const warning = checkTopology(feature.geometry);
      if (warning) warnings.push(feature.name + ': ' + warning);
    } catch (error) {
      throw Error(feature.name + ': ' + (error instanceof Error ? error.message : String(error)));
    }
  }
  return warnings;
}
const atlasCollection = z.object({ version: z.literal(1), layers: z.array(atlasLayer) });
const atlasFeature = z.object({ layerId: z.string(), displayName: z.string().trim().min(1).max(240) });
const legacyCrs = z.object({ type: z.literal('name').optional(), properties: z.object({ name: z.string() }) });
const geographicCrs = /^(EPSG:4326|CRS84|urn:ogc:def:crs:EPSG:[^:]*:4326|urn:ogc:def:crs:OGC:[^:]*:CRS84|https?:\/\/www\.opengis\.net\/def\/crs\/EPSG\/[^/]*\/4326)$/i;

export function readGeoJSON(raw: unknown, layerId: string, occupied: Iterable<string> = [], nameField = '') {
  if (!raw || typeof raw !== 'object' || !('type' in raw))
    throw Error('Choose a GeoJSON Feature or FeatureCollection.');
  if ('crs' in raw && raw.crs != null) {
    const crs = legacyCrs.safeParse(raw.crs);
    if (!crs.success || !geographicCrs.test(crs.data.properties.name))
      throw Error('Reproject the file to EPSG:4326 in QGIS.');
  }
  const rows =
    raw.type === 'Feature'
      ? [raw]
      : raw.type === 'FeatureCollection' && 'features' in raw && Array.isArray(raw.features)
      ? raw.features
      : null;
  if (!rows) throw Error('Expected a GeoJSON Feature or FeatureCollection.');
  const atlas = 'pacificAtlas' in raw ? atlasCollection.safeParse(raw.pacificAtlas) : undefined;
  const sourceLayers = new Map(atlas?.success ? atlas.data.layers.map((layer) => [layer.id, layer]) : []);
  const used = new Set(occupied),
    features: Feature[] = [],
    errors: string[] = [],
    warnings: string[] = [],
    fields = new Set<string>();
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
      const warning = checkTopology(g.data);
      const props = 'properties' in item ? item.properties : null;
      if (props != null && (typeof props !== 'object' || Array.isArray(props)))
        throw Error('Invalid properties.');
      const p = (props ?? {}) as Record<string, unknown>;
      for (const key of Object.keys(p)) fields.add(key);
      const metadata = 'pacificAtlas' in item ? atlasFeature.safeParse(item.pacificAtlas) : undefined;
      const atlasInfo = metadata?.success && sourceLayers.has(metadata.data.layerId) ? metadata.data : undefined;
      const preferred = nameField && Object.hasOwn(p, nameField) ? p[nameField] : undefined;
      const name = [preferred, atlasInfo?.displayName, p.name, p.NAME, p.Name, 'id' in item ? item.id : undefined]
        .filter((value) => typeof value === 'string' || typeof value === 'number')
        .map((value) => String(value).trim()).find(Boolean) ?? `Feature ${index + 1}`;
      const f = newFeature(atlasInfo?.layerId ?? layerId, name.slice(0, 240), g.data, p);
      const id =
        'id' in item && (typeof item.id === 'string' || typeof item.id === 'number')
          ? String(item.id).trim()
          : '';
      if (id && id.length <= 240 && !used.has(id)) f.id = id;
      while (used.has(f.id)) f.id = uid();
      used.add(f.id);
      features.push(f);
      if (warning) warnings.push(`Feature ${index + 1}: ${warning}`);
    } catch (e) {
      errors.push('Feature ' + (index + 1) + ': ' + (e instanceof Error ? e.message : String(e)));
    }
  });
  return { features, errors, warnings, fields: [...fields].sort(), sourceLayers: [...sourceLayers.values()] };
}
export function toGeoJSON(features: Feature[], layers?: Layer[]) {
  const metadata = layers?.filter((layer) => layer.editable).map(({ id, name, kind, source }) => ({ id, name, kind, source }));
  const layerIds = new Set(metadata?.map((layer) => layer.id));
  return {
    type: 'FeatureCollection' as const,
    ...(metadata ? { pacificAtlas: { version: 1, layers: metadata } } : {}),
    features: features.map((f) => ({
      type: 'Feature' as const,
      id: f.id,
      geometry: f.geometry,
      properties: { ...f.properties },
      ...(layerIds.has(f.layerId) ? { pacificAtlas: { layerId: f.layerId, displayName: f.name } } : {}),
    })),
  };
}
