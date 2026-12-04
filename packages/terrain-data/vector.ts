import { geometry } from '../domain/model.js';
import { containsPoint } from '../domain/terrain/overrides.js';
import { boxOf, EdgeIndex, SpatialIndex, unwrapPath } from '../domain/terrain/spatial.js';
import { datasetManifestSchema, type DatasetManifest, type TerrainProperties, type TerrainProperty, type DatasetSample } from '../domain/terrain/schema.js';
import type { Location } from '../domain/military/positions.js';
import { sha256 } from './integrity.js';
import { boundsIntersect, boundsContain, type Bounds, type TerrainSource } from './provider.js';

export type VectorCollection = { features: { id?: string | number; properties?: Record<string, unknown> | null; geometry: { type: string; coordinates: unknown } }[] };
export type VectorHydrology = { id: string; name: string; properties: Record<string, unknown>; kind: 'river' | 'channel' | 'water' };
export type VectorRiverArea = { id: string; name: string; source: string; rings: Location[][][]; bbox: Bounds };
type Surface = { rings: Location[][][]; bbox: Bounds; surface: 'land' | 'inland-water' | 'sea'; name?: string };
function polygonRings(coordinates: number[][][]) {
  const reference = coordinates[0][0][0];
  return coordinates.map((ring) => {
    const points = unwrapPath(ring), shift = Math.round((reference - points[0][0]) / 360) * 360;
    return points.map(([x, y]): Location => [x + shift, y]);
  });
}

/** Regional analytical vectors. Absence from a hydro-only package says nothing about the surrounding surface. */
export class VectorSurfaceProvider implements TerrainSource {
  readonly manifest: DatasetManifest;
  private polygons: SpatialIndex<Surface>;
  private shore: EdgeIndex<Surface>;
  private count: number;
  readonly boundaries: EdgeIndex<Surface>;
  readonly rivers: EdgeIndex<VectorHydrology>;
  readonly riverAreas: EdgeIndex<VectorRiverArea>;
  constructor(manifest: DatasetManifest, land: VectorCollection, lakes?: VectorCollection) {
    this.manifest = datasetManifestSchema.parse(manifest);
    const polygons: Surface[] = [], rivers: { points: number[][]; value: VectorHydrology }[] = [];
    const riverAreas: { points: Location[]; value: VectorRiverArea }[] = [];
    for (const [collection, lakeSource] of [[land, false], [lakes, true]] as const) {
      for (const [i, feature] of (collection?.features ?? []).entries()) {
        const g = geometry.parse(feature.geometry);
        const props = feature.properties ?? {};
        const name = typeof props.name === 'string' ? props.name : undefined;
        if (g.type === 'LineString' || g.type === 'MultiLineString') {
          const value = { id: manifest.id + ':' + (feature.id ?? i), name: name ?? 'Mapped river',
            properties: props, kind: props.kind === 'channel' ? 'channel' as const : 'river' as const };
          for (const points of g.type === 'LineString' ? [g.coordinates] : g.coordinates) rivers.push({ points, value });
          continue;
        }
        const river = props.kind === 'river' || props.waterType === 'river';
        const surface = river || lakeSource || props.surface === 'inland-water' ? 'inland-water' : props.surface === 'sea' ? 'sea' : 'land';
        for (const polygon of g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : []) {
          const rings = polygonRings(polygon);
          const bbox = boxOf(rings[0]);
          polygons.push({ rings: [rings], bbox, surface, name });
          if (river) {
            const value = { id: manifest.id + ':' + (feature.id ?? i), name: name ?? 'Mapped river', source: manifest.id, rings: [rings], bbox };
            for (const points of rings) riverAreas.push({ points, value });
          }
        }
      }
    }
    this.count = polygons.length;
    this.polygons = new SpatialIndex(polygons.map((value) => ({ bbox: value.bbox, value })));
    const [w, s, e, n] = manifest.bounds;
    const footprint = [[w, s], [w, n], [e, n], [e, s], [w, s]];
    const shores = polygons.flatMap((value) => value.rings[0].map((points) => ({ points, value })));
    this.shore = new EdgeIndex(shores);
    this.boundaries = new EdgeIndex([...shores,
      ...(e - w !== 360 ? [{ points: footprint, value: { rings: [], bbox: manifest.bounds, surface: 'land' as const } }] : [])]);
    this.rivers = new EdgeIndex(rivers);
    this.riverAreas = new EdgeIndex(riverAreas);
  }
  covers(point: Location) { return boundsContain(this.manifest.bounds, point); }
  private interior(point: Location) {
    const [x, y] = point;
    const polygons = this.polygons.query([x, y, x, y]).filter((polygon) => containsPoint(polygon, point));
    const inside = polygons.find((item) => item.surface !== 'land') ?? polygons[0];
    return inside?.surface ?? (this.manifest.vectorRole === 'hydrography' ? undefined : 'sea');
  }
  sample(point: Location): DatasetSample | undefined {
    if (!this.covers(point)) return undefined;
    const [x, y] = point, epsilon = 3e-8, dx = epsilon / Math.max(0.01, Math.cos(y * Math.PI / 180));
    const boundary = this.shore.touches(point) && new Set(
      ([[x - dx, y], [x + dx, y], [x, y - epsilon], [x, y + epsilon]] as Location[])
        .filter((candidate) => this.covers(candidate)).map((candidate) => this.interior(candidate)),
    ).size > 1;
    const surface = boundary ? 'mixed' : this.interior(point);
    const values: TerrainProperties = surface ? { surface, landFraction: surface === 'mixed' ? undefined : surface === 'land' ? 1 : 0 } : {};
    const missing = this.manifest.provides.filter((key: TerrainProperty) => values[key] === undefined);
    return { dataset: this.manifest, values, missing };
  }
  async ensure() { return { requested: 0, loaded: 0, failed: [] }; }
  stats() { return { cached: this.count, hits: 0, misses: 0, limit: this.count }; }
}

/** Lazy region registration. Fetch only when the queried footprint intersects the regional package. */
export class RegionalVectorProvider implements TerrainSource {
  readonly manifest: DatasetManifest;
  private vector?: VectorSurfaceProvider;
  private request?: Promise<void>;
  private failure?: { reason: string; state: 'corrupt' | 'unavailable' };
  constructor(manifest: DatasetManifest, private loader: (url: string) => Promise<ArrayBuffer | undefined>) {
    this.manifest = datasetManifestSchema.parse(manifest);
  }
  get boundaries() { return this.vector?.boundaries; }
  get rivers() { return this.vector?.rivers; }
  get riverAreas() { return this.vector?.riverAreas; }
  covers(point: Location) { return boundsContain(this.manifest.bounds, point); }
  sample(point: Location): DatasetSample | undefined {
    if (!this.covers(point)) return undefined;
    return this.vector?.sample(point) ?? { dataset: this.manifest, values: {}, missing: this.manifest.provides,
      state: this.request ? 'loading' as const : this.failure?.state ?? 'unloaded' as const };
  }
  private async fetchVector() {
    let payload: ArrayBuffer | undefined;
    try { payload = await this.loader(this.manifest.url!); }
    catch (error) { this.failure = { state: 'unavailable', reason: String(error) }; return; }
    if (!payload) { this.failure = { state: 'unavailable', reason: 'Regional vector asset is unavailable.' }; return; }
    try {
      if (this.manifest.assetSha256 && await sha256(payload) !== this.manifest.assetSha256)
        throw Error('Vector asset SHA-256 mismatch.');
      const collection = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(payload));
      if (collection?.type !== 'FeatureCollection' || !Array.isArray(collection.features)) throw Error('Expected a GeoJSON FeatureCollection.');
      this.vector = new VectorSurfaceProvider(this.manifest, collection);
      this.failure = undefined;
    } catch (error) { this.failure = { state: 'corrupt', reason: String(error) }; }
  }
  async ensure(bounds: Bounds) {
    if (!boundsIntersect(bounds, this.manifest.bounds)) return { requested: 0, loaded: 0, failed: [] };
    if (this.vector) return { requested: 1, loaded: 0, failed: [] };
    this.request ??= this.fetchVector().finally(() => { this.request = undefined; });
    await this.request;
    return { requested: 1, loaded: this.vector ? 1 : 0, failed: this.failure ? [this.failure.reason] : [] };
  }
  async prepare(bounds: Bounds) { await this.ensure(bounds); }
  availabilityRevision(bounds: Bounds) {
    return boundsIntersect(bounds, this.manifest.bounds) && this.vector ? 'loaded' : '';
  }
  stats() { return this.vector?.stats() ?? { cached: 0, hits: 0, misses: 0, limit: 1 }; }
}
