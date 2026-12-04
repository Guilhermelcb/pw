import { z } from 'zod';
import { terrainClassIds } from './taxonomy.js';

const id = z.string().trim().min(1).max(240);
const fraction = z.number().finite().min(0).max(1);
export const surfaceClasses = ['land', 'inland-water', 'sea', 'mixed'] as const;
export const evidenceKinds = ['Documented', 'Interpreted', 'Modern baseline', 'Coarse reference', 'Provisional', 'Fictional', 'Unknown'] as const;
export type EvidenceKind = typeof evidenceKinds[number];
const composition = z.record(z.enum(terrainClassIds as [string, ...string[]]), fraction);

/**
 * Analytical terrain properties. Every property is optional: a missing value means unknown, never zero.
 * Units: elevation and ruggedness in metres (ruggedness is the standard deviation of source elevation within the cell),
 * slope in degrees, fractions from 0 to 1.
 */
export const terrainPropertiesSchema = z.object({
  surface: z.enum(surfaceClasses).optional(),
  landFraction: fraction.optional(),
  landCover: composition.optional(),
  elevationMeters: z.number().finite().optional(),
  elevationMinMeters: z.number().finite().optional(),
  elevationMaxMeters: z.number().finite().optional(),
  slopeDegrees: z.number().finite().min(0).max(90).optional(),
  slopeMaxDegrees: z.number().finite().min(0).max(90).optional(),
  ruggedness: z.number().finite().min(0).optional(),
  vegetationDensity: fraction.optional(),
  wetness: fraction.optional(),
  seasonalWater: fraction.optional(),
  permanentWater: fraction.optional(), waterOccurrence: fraction.optional(), intermittentWater: fraction.optional(),
  floodplain: fraction.optional(), vegetationHeightMeters: z.number().finite().nonnegative().optional(),
  urbanFraction: fraction.optional(),
}).strict();
export type TerrainProperties = z.infer<typeof terrainPropertiesSchema>;
export type TerrainProperty = keyof TerrainProperties;
export const terrainPropertyKeys = Object.keys(terrainPropertiesSchema.shape) as TerrainProperty[];

/** One dataset band or vector source registered for analytical sampling. Kept separate from visual tiles. */
export const datasetManifestSchema = z.object({
  id, name: id, revision: id,
  kind: z.enum(['raster-tiles', 'vector', 'generated-fixture']),
  provides: z.array(z.enum(terrainPropertyKeys as [TerrainProperty, ...TerrainProperty[]])),
  evidence: z.enum(evidenceKinds),
  bounds: z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90), z.number().min(-180).max(180), z.number().min(-90).max(90)]),
  resolutionMeters: z.number().positive(),
  cellDegrees: z.number().positive().optional(),
  tileCells: z.number().int().positive().optional(),
  url: z.string().optional(),
  vectorRole: z.enum(['surface', 'hydrography']).optional(),
  detailedCoastline: z.boolean().optional(),
  enabled: z.boolean().optional(),
  assetSha256: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  tileSha256: z.record(z.string().regex(/^[a-f0-9]{64}$/)).optional(),
  sources: z.array(z.object({ name: z.string(), version: z.string().optional(), license: z.string(), attribution: z.string(), url: z.string().optional(),
    observed: z.string().optional(), note: z.string().optional() })).default([]),
  limitations: z.array(z.string()).default([]),
  classes: z.array(z.string()).optional(),
  createdAt: z.string().optional(),
}).superRefine((manifest, ctx) => {
  if (manifest.bounds[1] >= manifest.bounds[3] || manifest.bounds[0] === manifest.bounds[2])
    ctx.addIssue({ code: 'custom', message: 'Dataset bounds must be non-empty.' });
  if (!manifest.provides.length && manifest.vectorRole !== 'hydrography')
    ctx.addIssue({ code: 'custom', message: 'Declare the analytical properties of this dataset.' });
});
export type DatasetManifest = z.infer<typeof datasetManifestSchema>;

export type DataAvailability = 'available' | 'outside' | 'unloaded' | 'loading' | 'unavailable' | 'corrupt' | 'unsupported' | 'nodata';
/** Raw values a dataset reports at one point, or undefined outside its coverage. */
export type DatasetSample = { dataset: DatasetManifest; values: TerrainProperties; missing: TerrainProperty[]; state?: DataAvailability };

export type PropertySource = { property: TerrainProperty; layer: 'dataset' | 'historical' | 'campaign'; sourceId: string; revision: string;
  evidence: EvidenceKind; resolutionMeters?: number };
export type TerrainSample = {
  coordinates: [number, number];
  raw: TerrainProperties;
  effective: TerrainProperties;
  dominantLandCover?: string;
  sources: Partial<Record<TerrainProperty, PropertySource>>;
  datasets: { id: string; revision: string; covered: boolean; state?: DataAvailability; missing?: TerrainProperty[]; resolutionMeters: number; evidence: EvidenceKind }[];
  appliedOverrides: string[];
  conflicts: { property: TerrainProperty; overrideIds: string[] }[];
  missing: TerrainProperty[];
  completeness: 'complete' | 'partial' | 'unknown';
};

/** Properties a correction may set. Each correction overrides only the properties it defines. */
export const correctionSchema = z.object({
  terrain: terrainPropertiesSchema.default({}),
  excludedHydrology: z.array(z.string().trim().min(1)).optional(),
  dominantLandCover: z.enum(terrainClassIds as [string, ...string[]]).optional(),
  effectiveFrom: z.string().optional(),
  effectiveUntil: z.string().optional(),
  priority: z.number().int().default(0),
  enabled: z.boolean().default(true),
  evidence: z.enum(evidenceKinds).default('Unknown'),
  source: z.string().optional(),
  notes: z.string().optional(),
  revision: z.string().optional(),
});
export type CorrectionFields = z.infer<typeof correctionSchema>;
