import type { EdgeIndex } from '../domain/terrain/spatial.js';
import type { VectorHydrology, VectorRiverArea } from './vector.js';
import type { Location } from '../domain/military/positions.js';
import { longitude } from '../domain/military/positions.js';
import { datasetManifestSchema, type DatasetManifest, type DatasetSample, type DataAvailability } from '../domain/terrain/schema.js';
import { BoundedCache } from './cache.js';
import { cellOf, decodeTile, readCell, tileKey, tileOf, TileFormatError, type Tile } from './raster.js';

import { sha256 } from './integrity.js';

export type Bounds = [number, number, number, number];
/**
 * Provider-neutral analytical terrain source. `sample` is synchronous and deterministic for the data already loaded;
 * callers use `ensure` first to load regional tiles. Outside coverage `sample` returns undefined. Inside coverage
 * every property the dataset provides is either a value or listed as missing.
 */
export interface TerrainSource {
  readonly manifest: DatasetManifest;
  readonly boundaries?: EdgeIndex<unknown>;
  readonly rivers?: EdgeIndex<VectorHydrology>;
  readonly riverAreas?: EdgeIndex<VectorRiverArea>;
  covers(point: Location): boolean;
  sample(point: Location): DatasetSample | undefined;
  prepare?(bounds: Bounds): Promise<void>;
  availabilityRevision?(bounds: Bounds): string;
  samples?(points: readonly Location[]): Promise<(DatasetSample | undefined)[]>;
  ensure(bounds: Bounds): Promise<{ requested: number; loaded: number; failed: string[] }>;
  stats(): { cached: number; hits: number; misses: number; limit: number };
}

export function boundsContain([west, south, east, north]: Bounds, [lon, lat]: Location) {
  if (lat < south || lat > north) return false;
  const x = longitude(lon);
  return west <= east ? x >= west && x <= east : x >= west || x <= east;
}
export function boundsIntersect(a: Bounds, b: Bounds) {
  if (a[1] > b[3] || a[3] < b[1]) return false;
  const ae = a[2] < a[0] ? a[2] + 360 : a[2], be = b[2] < b[0] ? b[2] + 360 : b[2];
  return [0, -360, 360].some((shift) => a[0] <= be + shift && ae >= b[0] + shift);
}
const frame = (manifest: DatasetManifest, lon: number) => {
  const x = longitude(lon);
  return manifest.bounds[0] > manifest.bounds[2] && x < manifest.bounds[0] ? x + 360 : x;
};

export type TileLoader = (url: string) => Promise<ArrayBuffer | undefined>;
type TileRequest = { key: string; column: number; row: number };
type TileResult = { tile: Tile } | { state: Extract<DataAvailability, 'unavailable' | 'corrupt' | 'unsupported'>; reason: string };
async function batch<T>(items: Iterable<T>, action: (item: T) => Promise<void>) {
  const queue = items[Symbol.iterator]();
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let item = queue.next(); !item.done; item = queue.next()) await action(item.value);
  }));
}

/** Regional raster tiles. Each batch retains its tile while reading cells even if another request evicts it. */
export class RasterTileProvider implements TerrainSource {
  readonly manifest: DatasetManifest;
  private cache: BoundedCache<string, TileResult>;
  private failures = new BoundedCache<string, boolean>(4096);
  private recovered = new BoundedCache<string, number>(4096);
  private revision = 0;
  private pending = new Map<string, Promise<TileResult>>();
  constructor(manifest: DatasetManifest, private loader: TileLoader, limit = 96) {
    this.manifest = datasetManifestSchema.parse(manifest);
    if (!manifest.cellDegrees || !manifest.tileCells || !manifest.url || manifest.tileCells > 2048)
      throw Error('A raster manifest needs a tile URL, cell size and valid tile dimensions.');
    this.cache = new BoundedCache(limit);
  }
  covers(point: Location) { return boundsContain(this.manifest.bounds, point); }
  private keyFor(point: Location): TileRequest {
    const m = this.manifest;
    const size = m.cellDegrees! * m.tileCells!;
    const width = (m.bounds[2] - m.bounds[0] + 360) % 360 || 360;
    const { column, row } = tileOf(m, Math.min(frame(m, point[0]), m.bounds[0] + width - 1e-10),
      Math.max(point[1], m.bounds[1] + 1e-10));
    const maxColumn = Math.ceil(width / size - 1e-9) - 1, maxRow = Math.ceil((m.bounds[3] - m.bounds[1]) / size - 1e-9) - 1;
    const x = Math.min(maxColumn, Math.max(0, column)), y = Math.min(maxRow, Math.max(0, row));
    return { column: x, row: y, key: tileKey(x, y) };
  }
  private read(point: Location, result?: TileResult, waiting = false): DatasetSample {
    const dataset = this.manifest, all = dataset.provides;
    if (!result) return { dataset, values: {}, missing: all, state: waiting ? 'loading' : 'unloaded' };
    if (!('tile' in result)) return { dataset, values: {}, missing: all, state: result.state };
    const { tile } = result;
    const cell = cellOf(tile, frame(dataset, point[0]), point[1]);
    if (cell === undefined) return { dataset, values: {}, missing: all, state: 'nodata' };
    const sample = readCell(tile, cell, all);
    return { dataset, ...sample, state: sample.missing.length === all.length ? 'nodata' : 'available' };
  }
  sample(point: Location) {
    if (!this.covers(point)) return undefined;
    const { key } = this.keyFor(point);
    return this.read(point, this.cache.get(key), this.pending.has(key));
  }
  private load(request: TileRequest) {
    const existing = this.cache.get(request.key);
    if (existing && 'tile' in existing) return Promise.resolve(existing);
    const pending = this.pending.get(request.key);
    if (pending) return pending;
    const promise = this.fetchTile(request).then((value) => {
      if (!('tile' in value)) this.failures.set(request.key, true);
      else if (this.failures.peek(request.key)) {
        this.failures.set(request.key, false);
        this.recovered.set(request.key, ++this.revision);
      }
      this.cache.set(request.key, value);
      return value;
    })
      .finally(() => this.pending.delete(request.key));
    this.pending.set(request.key, promise);
    return promise;
  }
  private async fetchTile({ column, row, key }: TileRequest): Promise<TileResult> {
    const m = this.manifest;
    const url = m.url!.replace('{column}', String(column)).replace('{row}', String(row));
    let buffer: ArrayBuffer | undefined;
    try { buffer = await this.loader(url); }
    catch (error) { return { state: 'unavailable', reason: String(error) }; }
    if (!buffer) return { state: 'unavailable', reason: 'Tile is unavailable.' };
    try {
      const expected = m.tileSha256?.[key];
      if (expected && await sha256(buffer) !== expected) throw new TileFormatError('Tile SHA-256 mismatch.');
      const tile = decodeTile(buffer), size = m.cellDegrees! * m.tileCells!;
      if (tile.dataset !== m.id || tile.revision !== m.revision || tile.column !== column || tile.row !== row ||
        Math.abs(tile.west - m.bounds[0] - column * size) > 1e-8 || Math.abs(tile.north - m.bounds[3] + row * size) > 1e-8 ||
        tile.columns > m.tileCells! || tile.rows > m.tileCells! || Math.abs(tile.cellDegrees - m.cellDegrees!) > 1e-10)
        throw new TileFormatError('Tile does not match the registered grid, address or revision.');
      return { tile };
    } catch (error) {
      return { state: error instanceof TileFormatError && error.unsupported ? 'unsupported' : 'corrupt', reason: String(error) };
    }
  }
  async samples(points: readonly Location[]) {
    const samples = new Array<DatasetSample | undefined>(points.length).fill(undefined);
    const groups = new Map<string, { request: TileRequest; indices: number[] }>();
    for (const [i, point] of points.entries()) {
      if (!this.covers(point)) continue;
      const request = this.keyFor(point), group = groups.get(request.key);
      if (group) group.indices.push(i);
      else groups.set(request.key, { request, indices: [i] });
    }
    await batch(groups.values(), async ({ request, indices }) => {
      const tile = await this.load(request);
      for (const i of indices) samples[i] = this.read(points[i], tile);
    });
    return samples;
  }
  private requests([west, south, east, north]: Bounds) {
    const m = this.manifest, start = m.bounds[0], finish = m.bounds[2] < start ? m.bounds[2] + 360 : m.bounds[2];
    const requests = new Map<string, TileRequest>();
    if (north >= m.bounds[1] && south <= m.bounds[3]) {
      const queryEast = east < west ? east + 360 : east;
      for (const shift of [0, 360, -360]) {
        const low = Math.max(start, west + shift), high = Math.min(finish, queryEast + shift);
        if (low > high) continue;
        const a = this.keyFor([low, Math.min(north, m.bounds[3])]);
        const b = this.keyFor([high - 1e-10, Math.max(south, m.bounds[1])]);
        for (let row = a.row; row <= b.row; row++) for (let column = a.column; column <= b.column; column++)
          requests.set(tileKey(column, row), { key: tileKey(column, row), column, row });
      }
    }
    return requests;
  }
  availabilityRevision(bounds: Bounds) {
    if (!this.revision || !boundsIntersect(bounds, this.manifest.bounds)) return '';
    let latest = 0;
    for (const key of this.requests(bounds).keys()) latest = Math.max(latest, this.recovered.peek(key) ?? 0);
    return latest ? String(latest) : '';
  }
  async ensure(bounds: Bounds) {
    const requests = this.requests(bounds), failed: string[] = [];
    let loaded = 0;
    await batch(requests.values(), async (request) => {
      const present = this.cache.peek(request.key), result = await this.load(request);
      if (!('tile' in result)) failed.push(request.key + ': ' + result.reason);
      else if (!present || !('tile' in present)) loaded++;
    });
    return { requested: requests.size, loaded, failed: failed.sort() };
  }
  stats() { return { cached: this.cache.size, hits: this.cache.hits, misses: this.cache.misses, limit: this.cache.limit }; }
}

/** Tiles generated in memory, used for deterministic fixtures. Shares decoding with external tiles. */
export class MemoryTileProvider extends RasterTileProvider {
  constructor(manifest: DatasetManifest, tiles: Map<string, ArrayBuffer>) {
    super(manifest, async (url) => tiles.get(url), Math.max(16, tiles.size));
  }
}

export { RegionalVectorProvider, VectorSurfaceProvider } from './vector.js';

/** Ordered analytical sources. For each property the first covering source with a value supplies the raw value. */
export class TerrainCatalog {
  constructor(readonly sources: TerrainSource[]) {}
  get manifests() { return this.sources.map((source) => source.manifest); }
  get revision() { return this.sources.map((source) => source.manifest.id + '@' + source.manifest.revision).join('|'); }
  async ensure(bounds: Bounds) { return Promise.all(this.sources.map((source) => source.ensure(bounds))); }
}
