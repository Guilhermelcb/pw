import { z } from 'zod';
import type { DatasetManifest, TerrainProperties, TerrainProperty } from '../domain/terrain/schema.js';
import { waterClasses } from '../domain/terrain/taxonomy.js';

/**
 * Pacific Atlas analytical tile (PAAT) format, version 1.
 * Little-endian: uint32 header byte length, UTF-8 JSON header, padding to 4 bytes, then each band's values in
 * row-major order starting at the north-west cell. Band values decode as value * scale + offset; `nodata` marks missing.
 * Land-cover bands store one class per component (fraction × 200). Cells are analytical samples, not a movement grid.
 */
export type BandType = 'int16' | 'uint16' | 'uint8';
export type BandInfo = { name: string; type: BandType; scale: number; offset: number; nodata: number; components?: string[] };
export type TileHeader = { format: 'PAAT'; version: 1; dataset: string; revision: string; column: number; row: number;
  west: number; north: number; cellDegrees: number; columns: number; rows: number; bands: BandInfo[] };
type Arrays = Int16Array | Uint16Array | Uint8Array;
export type Tile = TileHeader & { data: Map<string, Arrays> };
const constructors = { int16: Int16Array, uint16: Uint16Array, uint8: Uint8Array };

export const standardBands = (classes: string[]): BandInfo[] => [
  { name: 'elevationMeters', type: 'int16', scale: 1, offset: 0, nodata: -32768 },
  { name: 'elevationMinMeters', type: 'int16', scale: 1, offset: 0, nodata: -32768 },
  { name: 'elevationMaxMeters', type: 'int16', scale: 1, offset: 0, nodata: -32768 },
  { name: 'slopeDegrees', type: 'uint16', scale: 0.01, offset: 0, nodata: 65535 },
  { name: 'slopeMaxDegrees', type: 'uint16', scale: 0.01, offset: 0, nodata: 65535 },
  { name: 'ruggedness', type: 'uint16', scale: 0.1, offset: 0, nodata: 65535 },
  { name: 'landFraction', type: 'uint8', scale: 1 / 200, offset: 0, nodata: 255 },
  { name: 'seasonalWater', type: 'uint8', scale: 1 / 200, offset: 0, nodata: 255 },
  { name: 'surface', type: 'uint8', scale: 1, offset: 0, nodata: 255 },
  { name: 'landCover', type: 'uint8', scale: 1 / 200, offset: 0, nodata: 255, components: classes },
];
const surfaces = ['land', 'inland-water', 'sea', 'mixed'] as const;

export function encodeTile(header: Omit<TileHeader, 'format' | 'version'>, values: Record<string, ArrayLike<number>>): ArrayBuffer {
  const full: TileHeader = { format: 'PAAT', version: 1, ...header };
  const json = new TextEncoder().encode(JSON.stringify(full));
  const start = Math.ceil((4 + json.length) / 4) * 4;
  const cells = header.columns * header.rows;
  const sizes = header.bands.map((band) => cells * (band.components?.length ?? 1) * constructors[band.type].BYTES_PER_ELEMENT);
  const buffer = new ArrayBuffer(start + sizes.reduce((sum, size) => sum + Math.ceil(size / 4) * 4, 0));
  new DataView(buffer).setUint32(0, json.length, true);
  new Uint8Array(buffer, 4, json.length).set(json);
  let offset = start;
  header.bands.forEach((band, i) => {
    const target = new constructors[band.type](buffer, offset, sizes[i] / constructors[band.type].BYTES_PER_ELEMENT);
    const source = values[band.name];
    if (!source || source.length !== target.length) throw Error('Band ' + band.name + ' has the wrong number of values.');
    target.set(source as ArrayLike<number>);
    offset += Math.ceil(sizes[i] / 4) * 4;
  });
  return buffer;
}

export class TileFormatError extends Error {
  constructor(message: string, readonly unsupported = false) { super(message); }
}
const bandSchema = z.object({ name: z.string().min(1).max(80), type: z.enum(['int16', 'uint16', 'uint8']),
  scale: z.number().finite().positive(), offset: z.number().finite(), nodata: z.number().int(),
  components: z.array(z.string().min(1)).min(1).max(64).optional() });
const headerSchema = z.object({ format: z.literal('PAAT'), version: z.literal(1), dataset: z.string().min(1), revision: z.string().min(1),
  column: z.number().int().nonnegative(), row: z.number().int().nonnegative(), west: z.number().finite().min(-180).max(540),
  north: z.number().finite().min(-90).max(90), cellDegrees: z.number().finite().positive().max(180),
  columns: z.number().int().positive().max(2048), rows: z.number().int().positive().max(2048),
  bands: z.array(bandSchema).min(1).max(64) });

export function decodeTile(buffer: ArrayBuffer): Tile {
  const invalid = (message: string): never => { throw new TileFormatError(message); };
  if (buffer.byteLength < 8) return invalid('Truncated PAAT tile.');
  const length = new DataView(buffer).getUint32(0, true);
  if (!length || length > 65536 || length > buffer.byteLength - 4) return invalid('Invalid PAAT header length.');
  let raw: unknown;
  try { raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(buffer, 4, length))); }
  catch { return invalid('Corrupt PAAT JSON header.'); }
  if (raw && typeof raw === 'object' && 'format' in raw && raw.format === 'PAAT' && 'version' in raw && raw.version !== 1)
    throw new TileFormatError('Unsupported PAAT version ' + String(raw.version) + '.', true);
  const parsed = headerSchema.safeParse(raw);
  if (!parsed.success) return invalid('Invalid PAAT header: ' + parsed.error.issues[0]?.path.join('.'));
  const header = parsed.data;
  let offset = Math.ceil((4 + length) / 4) * 4;
  const cells = header.columns * header.rows, data = new Map<string, Arrays>();
  const ranges = { int16: [-32768, 32767], uint16: [0, 65535], uint8: [0, 255] };
  for (const band of header.bands) {
    const [min, max] = ranges[band.type];
    if (data.has(band.name) || band.nodata < min || band.nodata > max || (band.components &&
      (band.name !== 'landCover' || new Set(band.components).size !== band.components.length)))
      return invalid('Invalid or duplicate PAAT band ' + band.name + '.');
    const count = cells * (band.components?.length ?? 1), Type = constructors[band.type];
    const bytes = count * Type.BYTES_PER_ELEMENT, end = offset + Math.ceil(bytes / 4) * 4;
    if (end > buffer.byteLength) return invalid('Truncated PAAT band ' + band.name + '.');
    data.set(band.name, new Type(buffer, offset, count));
    offset = end;
  }
  if (offset !== buffer.byteLength) return invalid('Unexpected trailing PAAT payload.');
  return { ...header, data };
}

/** Cell indices of a coordinate within a tile, or undefined outside it. Longitude must already be in the tile's frame. */
export function cellOf(tile: TileHeader, lon: number, lat: number) {
  const x = Math.floor((lon - tile.west) / tile.cellDegrees + 1e-9), y = Math.floor((tile.north - lat) / tile.cellDegrees + 1e-9);
  return x >= 0 && y >= 0 && x < tile.columns && y < tile.rows ? y * tile.columns + x : undefined;
}

/** Decode a cell into terrain properties. Missing values are listed and never replaced by defaults. */
export function readCell(tile: Tile, cell: number, provides: readonly TerrainProperty[]) {
  const values: TerrainProperties = {}, missing = new Set<TerrainProperty>();
  for (const band of tile.bands) {
    const data = tile.data.get(band.name)!;
    if (band.components) {
      const cover: Record<string, number> = {};
      let nodata = false, total = 0;
      band.components.forEach((name, i) => {
        const raw = data[cell * band.components!.length + i];
        if (raw === undefined || raw === band.nodata) nodata = true;
        else if (raw > 0) { cover[name] = raw * band.scale; total += raw * band.scale; }
      });
      if (nodata || total <= 0) missing.add('landCover');
      else {
        values.landCover = cover;
        values.urbanFraction = cover.urban ?? 0;
        values.wetness = (cover.wetland ?? 0) + (cover.swamp ?? 0) + (cover.mangrove ?? 0);
      }
      continue;
    }
    const raw = data[cell];
    const key = band.name as TerrainProperty;
    if (raw === undefined || raw === band.nodata) { missing.add(key); continue; }
    if (key === 'surface') values.surface = surfaces[raw];
    else (values as Record<string, number>)[key] = raw * band.scale + band.offset;
  }
  if (values.landCover && values.landFraction === undefined) {
    const water = Object.entries(values.landCover).filter(([name]) => waterClasses.has(name)).reduce((sum, [, share]) => sum + share, 0);
    values.landFraction = Math.max(0, Math.min(1, 1 - water));
  }
  for (const key of provides) if (values[key] === undefined) missing.add(key);
  return { values, missing: [...missing].filter((key) => provides.includes(key)) };
}

export const tileKey = (column: number, row: number) => column + '/' + row;
/** Tile column and row of a coordinate in a manifest's tiling scheme (origin at the manifest's north-west corner). */
export function tileOf(manifest: Pick<DatasetManifest, 'bounds' | 'cellDegrees' | 'tileCells'>, lon: number, lat: number) {
  const size = manifest.cellDegrees! * manifest.tileCells!;
  return { column: Math.floor((lon - manifest.bounds[0]) / size + 1e-9), row: Math.floor((manifest.bounds[3] - lat) / size + 1e-9) };
}
