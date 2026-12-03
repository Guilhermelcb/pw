import type { Location } from '../domain/military/positions.js';
import { longitude } from '../domain/military/positions.js';
import { containsPoint } from '../domain/terrain/overrides.js';
import { datasetManifestSchema, type DatasetManifest, type DatasetSample, type TerrainProperty } from '../domain/terrain/schema.js';
import { BoundedCache } from './cache.js';
import { cellOf, decodeTile, readCell, tileKey, tileOf, type Tile } from './raster.js';

export type Bounds = [number, number, number, number];
/**
 * Provider-neutral analytical terrain source. `sample` is synchronous and deterministic for the data already loaded;
 * callers use `ensure` first to load regional tiles. Outside coverage `sample` returns undefined. Inside coverage
 * every property the dataset provides is either a value or listed as missing.
 */
export interface TerrainSource {
  readonly manifest: DatasetManifest;
  covers(point: Location): boolean;
  sample(point: Location): (DatasetSample & { notLoaded?: boolean }) | undefined;
  ensure(bounds: Bounds): Promise<{ requested: number; loaded: number; failed: string[] }>;
  stats(): { cached: number; hits: number; misses: number; limit: number };
}

export function boundsContain([west, south, east, north]: Bounds, [lon, lat]: Location) {
  if (lat < south || lat > north) return false;
  const x = longitude(lon);
  return west <= east ? x >= west && x <= east : x >= west || x <= east;
}
const frame = (manifest: DatasetManifest, lon: number) => {
  const x = longitude(lon);
  return manifest.bounds[0] > manifest.bounds[2] && x < manifest.bounds[0] ? x + 360 : x;
};

export type TileLoader = (url: string) => Promise<ArrayBuffer | undefined>;
/** Regional raster tiles in PAAT format, loaded on demand with a bounded cache. */
export class RasterTileProvider implements TerrainSource {
  readonly manifest: DatasetManifest;
  private cache: BoundedCache<string, Tile | null>;
  constructor(manifest: DatasetManifest, private loader: TileLoader, limit = 96) {
    this.manifest = datasetManifestSchema.parse(manifest);
    if (!manifest.cellDegrees || !manifest.tileCells || !manifest.url) throw Error('A raster manifest needs cellDegrees, tileCells and url.');
    this.cache = new BoundedCache(limit);
  }
  covers(point: Location) { return boundsContain(this.manifest.bounds, point); }
  private keyFor(point: Location) {
    const { column, row } = tileOf(this.manifest, frame(this.manifest, point[0]), point[1]);
    return { column, row, key: tileKey(column, row) };
  }
  sample(point: Location) {
    if (!this.covers(point)) return undefined;
    const { key } = this.keyFor(point), tile = this.cache.get(key);
    const all = this.manifest.provides;
    if (tile === undefined) return { dataset: this.manifest, values: {}, missing: all, notLoaded: true };
    if (tile === null) return { dataset: this.manifest, values: {}, missing: all };
    const cell = cellOf(tile, frame(this.manifest, point[0]), point[1]);
    if (cell === undefined) return { dataset: this.manifest, values: {}, missing: all };
    return { dataset: this.manifest, ...readCell(tile, cell, all) };
  }
  async ensure([west, south, east, north]: Bounds) {
    const m = this.manifest, size = m.cellDegrees! * m.tileCells!;
    const width = m.bounds[0] <= m.bounds[2] ? m.bounds[2] - m.bounds[0] : m.bounds[2] - m.bounds[0] + 360;
    const maxColumn = Math.max(0, Math.ceil(width / size - 1e-9) - 1), maxRow = Math.max(0, Math.ceil((m.bounds[3] - m.bounds[1]) / size - 1e-9) - 1);
    const w = frame(m, west);
    let e = frame(m, east);
    if (e < w) e += 360;
    const a = tileOf(m, w, Math.min(north, m.bounds[3])), b = tileOf(m, e, Math.max(south, m.bounds[1]));
    const keys = new Map<string, { column: number; row: number }>();
    for (let row = Math.max(0, a.row); row <= Math.min(maxRow, b.row); row++)
      for (let column = Math.max(0, a.column); column <= Math.min(maxColumn, b.column); column++)
        keys.set(tileKey(column, row), { column, row });
    const failed: string[] = [];
    let loaded = 0;
    await Promise.all([...keys.values()].map(async ({ column, row }) => {
      const key = tileKey(column, row);
      if (this.cache.peek(key) !== undefined) return;
      const url = this.manifest.url!.replace('{column}', String(column)).replace('{row}', String(row));
      try {
        const buffer = await this.loader(url);
        const tile = buffer ? decodeTile(buffer) : null;
        if (tile && (tile.dataset !== this.manifest.id || tile.revision !== this.manifest.revision)) throw Error('Tile revision mismatch');
        this.cache.set(key, tile);
        loaded++;
      } catch (error) {
        failed.push(key + ': ' + (error instanceof Error ? error.message : String(error)));
      }
    }));
    return { requested: keys.size, loaded, failed };
  }
  stats() { return { cached: this.cache.size, hits: this.cache.hits, misses: this.cache.misses, limit: this.cache.limit }; }
}

/** Tiles generated in memory, used for deterministic fixtures. Shares decoding with external tiles. */
export class MemoryTileProvider extends RasterTileProvider {
  constructor(manifest: DatasetManifest, tiles: Map<string, ArrayBuffer>) {
    super(manifest, async (url) => tiles.get(url), Math.max(16, tiles.size));
  }
}

type Polygon = { rings: Location[][][]; bbox: Bounds };
function polygons(collection: { features: { geometry: { type: string; coordinates: unknown } }[] }) {
  const result: Polygon[] = [];
  for (const { geometry } of collection.features) {
    const list = geometry.type === 'Polygon' ? [geometry.coordinates as number[][][]] : geometry.type === 'MultiPolygon' ? geometry.coordinates as number[][][][] : [];
    for (const polygon of list) {
      const rings = polygon.map((ring) => ring.map(([x, y]): Location => [x, y]));
      let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
      for (const [x, y] of rings[0]) { w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y); }
      result.push({ rings: [rings], bbox: [w, s, e, n] });
    }
  }
  return result;
}
/**
 * Coarse land/water from vector polygons (for example Natural Earth). Evidence is 'Coarse reference': results are
 * suitable for strategic warnings and must not on their own block execution near coasts.
 */
export class VectorSurfaceProvider implements TerrainSource {
  readonly manifest: DatasetManifest;
  private land: Polygon[];
  private lakes: Polygon[];
  private grid = new Map<string, Polygon[]>();
  constructor(manifest: DatasetManifest, land: Parameters<typeof polygons>[0], lakes?: Parameters<typeof polygons>[0]) {
    this.manifest = datasetManifestSchema.parse(manifest);
    this.land = polygons(land);
    this.lakes = lakes ? polygons(lakes) : [];
    for (const item of this.land) {
      for (let y = Math.floor(item.bbox[1]); y <= Math.floor(item.bbox[3]); y++)
        for (let x = Math.floor(item.bbox[0]); x <= Math.floor(item.bbox[2]); x++) {
          const key = x + ':' + y;
          if (!this.grid.has(key)) this.grid.set(key, []);
          this.grid.get(key)!.push(item);
        }
    }
  }
  covers(point: Location) { return boundsContain(this.manifest.bounds, point); }
  sample(point: Location) {
    if (!this.covers(point)) return undefined;
    const lon = longitude(point[0]), key = Math.floor(lon) + ':' + Math.floor(point[1]);
    const land = (this.grid.get(key) ?? []).some((item) => containsPoint(item, [lon, point[1]]));
    const lake = land && this.lakes.some((item) => containsPoint(item, [lon, point[1]]));
    return { dataset: this.manifest, values: { surface: lake ? 'inland-water' as const : land ? 'land' as const : 'sea' as const,
      landFraction: land && !lake ? 1 : 0 }, missing: [] as TerrainProperty[] };
  }
  async ensure() { return { requested: 0, loaded: 0, failed: [] }; }
  stats() { return { cached: this.land.length, hits: 0, misses: 0, limit: this.land.length }; }
}

/** Ordered analytical sources. For each property the first covering source with a value supplies the raw value. */
export class TerrainCatalog {
  constructor(readonly sources: TerrainSource[]) {}
  get manifests() { return this.sources.map((source) => source.manifest); }
  get revision() { return this.sources.map((source) => source.manifest.id + '@' + source.manifest.revision).join('|'); }
  async ensure(bounds: Bounds) { return Promise.all(this.sources.map((source) => source.ensure(bounds))); }
}
