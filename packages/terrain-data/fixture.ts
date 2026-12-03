import type { DatasetManifest } from '../domain/terrain/schema.js';
import { terrainClassIds } from '../domain/terrain/taxonomy.js';
import { encodeTile, standardBands } from './raster.js';
import { MemoryTileProvider } from './provider.js';

/**
 * Deterministic FICTIONAL analytical fixture for the Terrain & Movement sandbox and automated tests. Every value is
 * synthesized from simple functions; nothing here describes real geography. Region: 123.8–125.8° E, 16.4–17.9° N
 * at 0.01° cells (about 1.1 km), in 50 × 50 cell tiles.
 */
export const fixtureManifest: DatasetManifest = {
  id: 'fictional-kestrel-fixture', name: 'Fictional Kestrel Valley analytical fixture', revision: 'fixture-1', kind: 'generated-fixture',
  provides: ['surface', 'landFraction', 'landCover', 'elevationMeters', 'elevationMinMeters', 'elevationMaxMeters', 'slopeDegrees', 'slopeMaxDegrees', 'ruggedness'],
  evidence: 'Fictional', bounds: [123.8, 16.4, 125.8, 17.9], resolutionMeters: 1100, cellDegrees: 0.01, tileCells: 50,
  url: 'fixture://kestrel/{column}/{row}', classes: terrainClassIds,
  sources: [{ name: 'Generated fictional fixture', license: 'Project test data', attribution: 'Pacific Atlas fictional fixture' }],
  limitations: ['Fictional data for demonstration and tests only.'], createdAt: '2026-12-03T00:00:00.000Z',
};

const coastAt = (lat: number) => 125.35 + 0.04 * Math.sin(lat * 25);
const ridge = (lon: number, lat: number) => {
  const north = Math.min(1, Math.max(0, (lat - 16.85) / 0.15));
  return 40 + 1100 * Math.exp(-(((lon - 124.75) / 0.04) ** 2)) * north * north * (3 - 2 * north);
};
type Cell = { surface?: number; land?: number; cover?: Record<string, number>; elevation?: number; slope?: number } | undefined;
/** Fictional terrain at a cell centre. Undefined means nodata. */
export function fixtureCell(lon: number, lat: number): Cell {
  if (lon > 124.95 && lon < 125.1 && lat > 16.6 && lat < 16.75) return undefined;
  const coast = coastAt(lat);
  if (lon > coast + 0.02) return { surface: 2, land: 0, cover: { [lon > coast + 0.12 ? 'open-sea' : 'coastal-water']: 1 }, elevation: 0, slope: 0 };
  if (lon >= coast - 0.02) return { surface: 3, land: 0.5, cover: { mangrove: 0.4, 'coastal-water': 0.5, sand: 0.1 }, elevation: 2, slope: 0.5 };
  if (Math.hypot(lon - 124.95, lat - 17.55) < 0.04) return { surface: 1, land: 0, cover: { 'inland-water': 1 }, elevation: 85, slope: 0 };
  const elevation = ridge(lon, lat);
  const metresPerDegree = 111320, dx = 0.002;
  const gx = (ridge(lon + dx, lat) - ridge(lon - dx, lat)) / (2 * dx * metresPerDegree * Math.cos(lat * Math.PI / 180));
  const gy = (ridge(lon, lat + dx) - ridge(lon, lat - dx)) / (2 * dx * metresPerDegree);
  const slope = Math.atan(Math.hypot(gx, gy)) * 180 / Math.PI;
  let cover: Record<string, number>;
  if (Math.hypot(lon - 124.08, lat - 17.0) < 0.05) cover = { urban: 0.7, agricultural: 0.3 };
  else if (lon > 124.40 && lon < 124.50 && Math.abs(lat - 16.9) < 0.05) cover = { wetland: 0.6, grassland: 0.4 };
  else if (elevation > 250) cover = { forest: 0.85, scrub: 0.15 };
  else if (lon < 124.35) cover = { agricultural: 0.65, grassland: 0.2, forest: 0.15 };
  else cover = { grassland: 0.5, scrub: 0.3, forest: 0.2 };
  return { surface: 0, land: 1, cover, elevation, slope };
}

/** Encode the fixture as PAAT tiles keyed by URL. */
export function fixtureTiles(manifest = fixtureManifest) {
  const tiles = new Map<string, ArrayBuffer>();
  const size = manifest.tileCells!, cell = manifest.cellDegrees!, classes = manifest.classes!;
  const columns = Math.round((manifest.bounds[2] - manifest.bounds[0]) / (size * cell));
  const rows = Math.round((manifest.bounds[3] - manifest.bounds[1]) / (size * cell));
  for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++) {
    const west = manifest.bounds[0] + column * size * cell, north = manifest.bounds[3] - row * size * cell;
    const n = size * size;
    const band = (fill: number, Type: typeof Int16Array | typeof Uint16Array | typeof Uint8Array, length = n) => new Type(length).fill(fill);
    const v = {
      elevationMeters: band(-32768, Int16Array), elevationMinMeters: band(-32768, Int16Array), elevationMaxMeters: band(-32768, Int16Array),
      slopeDegrees: band(65535, Uint16Array), slopeMaxDegrees: band(65535, Uint16Array), ruggedness: band(65535, Uint16Array),
      landFraction: band(255, Uint8Array), seasonalWater: band(255, Uint8Array), surface: band(255, Uint8Array),
      landCover: band(255, Uint8Array, n * classes.length),
    };
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const i = y * size + x, value = fixtureCell(west + (x + 0.5) * cell, north - (y + 0.5) * cell);
      if (!value) continue;
      v.elevationMeters[i] = Math.round(value.elevation!);
      v.elevationMinMeters[i] = Math.round(value.elevation! - value.slope! * 8);
      v.elevationMaxMeters[i] = Math.round(value.elevation! + value.slope! * 8);
      v.slopeDegrees[i] = Math.round(value.slope! * 100);
      v.slopeMaxDegrees[i] = Math.round(Math.min(90, value.slope! * 1.4) * 100);
      v.ruggedness[i] = Math.round(value.slope! * 20);
      v.landFraction[i] = Math.round(value.land! * 200);
      v.surface[i] = value.surface!;
      classes.forEach((name, k) => { v.landCover[i * classes.length + k] = Math.round((value.cover![name] ?? 0) * 200); });
    }
    tiles.set(manifest.url!.replace('{column}', String(column)).replace('{row}', String(row)),
      encodeTile({ dataset: manifest.id, revision: manifest.revision, column, row, west, north, cellDegrees: cell, columns: size, rows: size,
        bands: standardBands(classes) }, v));
  }
  return tiles;
}

let shared: MemoryTileProvider | undefined;
/** Shared fixture provider with all tiles preloaded on first `ensure`. */
export function fixtureProvider() {
  shared ??= new MemoryTileProvider(fixtureManifest, fixtureTiles());
  return shared;
}
