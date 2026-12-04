import { z } from 'zod';
import { terrainClassIds } from '../terrain/taxonomy.js';

const id = z.string().trim().min(1).max(240);
const speed = z.number().finite().nonnegative();
const modifier = z.number().finite().min(0).max(10);
/** Speeds are stored in metres per hour. The interface displays km/h (ground) and knots (naval; 1 kn = 1852 m/h exactly). */
export const KNOT_METRES_PER_HOUR = 1852;
export const profileStatuses = ['Demonstration', 'Provisional', 'Approved'] as const;

/**
 * A configurable ground mobility profile. Values are game rules supplied by the project owner; demonstration profiles
 * are fictional. A missing modifier means "unknown", not 1.0. `null` in terrainModifiers marks impassable land cover.
 */
export const mobilityProfileSchema = z.object({
  id, name: id, status: z.enum(profileStatuses).default('Demonstration'), domain: z.literal('ground').default('ground'),
  offRoadMetersPerHour: speed.optional(),
  roadMetersPerHour: speed.optional(),
  roadClassModifiers: z.record(modifier).default({}),
  roadConditionModifiers: z.object({ Damaged: modifier.optional(), Unknown: modifier.optional() }).default({}),
  roadSlopeSensitive: z.boolean().default(false),
  terrainModifiers: z.record(z.enum(terrainClassIds as [string, ...string[]]), modifier.nullable()).default({}),
  impassableFractionLimit: z.number().min(0).max(1).default(0.5),
  slopeModifiers: z.array(z.object({ maxDegrees: z.number().min(0).max(90), modifier })).default([]),
  maxSlopeDegrees: z.number().min(0).max(90).optional(),
  crossingLoadTonnes: z.number().finite().positive().optional(),
  riverCrossing: z.enum(['Bridge or documented crossing', 'Allowed', 'Unknown']).default('Unknown'),
  railway: z.object({ eligible: z.boolean().default(false), metersPerHour: speed.optional(),
    loadingSeconds: speed.optional(), unloadingSeconds: speed.optional() }).default({}),
  transitionSeconds: speed.optional(),
  dutyCycle: z.number().min(0).max(1).optional(),
  minimumMetersPerHour: speed.optional(),
  provisionalMetersPerHour: speed.optional(),
  notes: z.string().optional(),
  revision: id,
  updatedAt: z.string().datetime(),
});
export type MobilityProfile = z.infer<typeof mobilityProfileSchema>;

export const assessmentPolicies = ['Strict', 'Warning', 'Assumption'] as const;
export type AssessmentPolicy = typeof assessmentPolicies[number];
/** Scenario-wide movement rules. The revision changes whenever profiles or rules change. */
export const movementRulesSchema = z.object({
  policy: z.enum(assessmentPolicies).default('Warning'),
  samplingMeters: z.number().min(50).max(50000).default(500),
  maxSamplesPerRoute: z.number().int().min(10).max(100000).default(4000),
  groundFormationPolicy: z.enum(['Slowest physical mover']).default('Slowest physical mover'),
  navalHeadingPolicy: z.enum(['Follow route', 'Keep heading']).default('Follow route'),
  crossingMatchMetres: z.number().finite().min(1).max(150).optional(),
  inferredRiverWidthMetres: z.number().finite().min(1).max(1000).optional(),
  detailedCoastTreatment: z.enum(['Block', 'Review']).optional(),
  navalLandBlocking: z.enum(['Fine evidence only', 'Never']).default('Fine evidence only'),
  revision: id.default('initial'),
});
export type MovementRules = z.infer<typeof movementRulesSchema>;
export const mobilitySchema = z.object({
  profiles: z.array(mobilityProfileSchema).default([]),
  rules: movementRulesSchema.default({}),
});
export type Mobility = z.infer<typeof mobilitySchema>;
