import { z } from 'zod';

const id = z.string().trim().min(1).max(240);
const timestamp = z.string().datetime();
const coordinates = z.tuple([z.number().finite().min(-180).max(180), z.number().finite().min(-90).max(90)]);
const diagnostic = z.object({ code: z.string(), severity: z.enum(['error', 'warning', 'info']), message: z.string(),
  legId: z.string().optional(), waypointId: z.string().optional(), featureId: z.string().optional(), entityId: z.string().optional(),
  fingerprint: z.string().optional(), reviewRequired: z.boolean().optional(), from: z.number().optional(), to: z.number().optional(), evidence: z.string().optional() });

/** Dependency revisions captured by an assessment or execution. Any difference makes the stored result stale. */
export const dependencySchema = z.object({
  route: z.string(), subject: z.string(), datasets: z.string(), overrides: z.string(), conditions: z.string(),
  infrastructure: z.string(), rules: z.string(), crossings: z.string().optional(),
  crossingDetails: z.record(z.object({ at: z.number().nonnegative(), revision: z.string() })).optional(),
});
export type Dependencies = z.infer<typeof dependencySchema>;

export const intervalSchema = z.object({
  from: z.number().min(0), to: z.number().min(0), legId: id, mode: id,
  terrain: z.object({ dominant: z.string().optional(), surface: z.string().optional(), landFraction: z.number().optional(),
    elevation: z.number().optional(), slope: z.number().optional(), wetness: z.number().optional(),
    completeness: z.enum(['complete', 'partial', 'unknown']) }),
  overrides: z.array(z.string()).default([]),
  status: z.enum(['Passable', 'Unknown', 'Impassable']),
  metersPerHour: z.number().nonnegative().optional(), limitMetersPerHour: z.number().nonnegative().optional(),
  limitingEntityId: z.string().optional(),
  reasons: z.array(z.string()).default([]),
});
export type RouteInterval = z.infer<typeof intervalSchema>;

/** A stored route assessment. It is derived data: the order geometry is never changed by assessment. */
export const assessmentSchema = z.object({
  id, orderId: id, orderRevision: id, createdAt: timestamp, effectiveAt: timestamp.optional(), nextEffectiveAt: timestamp.optional(), policy: z.enum(['Strict', 'Warning', 'Assumption']),
  dependencies: dependencySchema, fingerprint: z.string(), dataRecovery: z.record(z.string()).optional(),
  intervals: z.array(intervalSchema),
  diagnostics: z.array(diagnostic).default([]),
  summary: z.object({
    totalMeters: z.number(), byMode: z.record(z.number()), terrainMeters: z.record(z.number()), unknownMeters: z.number(),
    impassableMeters: z.number(), elevationMin: z.number().optional(), elevationMax: z.number().optional(), slopeMax: z.number().optional(),
    movingSeconds: z.number().optional(), transitionSeconds: z.number().optional(), excludes: z.array(z.string()).default([]),
    feasibility: z.enum(['Feasible', 'Feasible with warnings', 'Incomplete', 'Blocked']),
    availability: z.record(z.number().nonnegative()).optional(),
    crossings: z.array(z.object({ featureId: z.string(), name: z.string(), at: z.number(), legId: z.string(), crossing: z.string(),
      structureId: z.string().optional(), discovery: z.string().optional(), delaySeconds: z.number().nonnegative().optional(),
      status: z.enum(['Passable', 'Unknown', 'Impassable']), reason: z.string() })).default([]),
  }),
  transitions: z.array(z.object({ at: z.number(), fromLegId: z.string(), toLegId: z.string(), fromMode: z.string(), toMode: z.string(),
    seconds: z.number().min(0), action: z.enum(['Load rail', 'Unload rail', 'Crossing delay']).optional(),
    status: z.enum(['Passable', 'Unknown']), reasons: z.array(z.string()).default([]) })).default([]),
  speed: z.object({ requestedKnots: z.number().optional(), limitMetersPerHour: z.number().nonnegative().optional(), knots: z.number().optional(), limitingEntityId: z.string().optional(), dutyCycle: z.number().optional() }).default({}),
});
export type RouteAssessment = z.infer<typeof assessmentSchema>;

export const executionStatuses = ['Active', 'Paused', 'Completed', 'Cancelled'] as const;
/** Assumptions an administrator approved for unknown terrain or movement characteristics. */
export const assumptionSchema = z.object({
  kind: z.enum(['Provisional speed for unknown intervals', 'Accept rule warnings', 'Speed override', 'Requested naval speed']),
  metersPerHour: z.number().positive().optional(), reason: z.string().trim().min(1), actor: z.string().min(1), at: timestamp, conditionFingerprint: z.string().optional(),
  scopes: z.array(z.string()).optional(),
});
export type Assumption = z.infer<typeof assumptionSchema>;

/** Actual movement progress along a movement order. Kept separate from the planned order. */
export const executionSchema = z.object({
  id, scenarioId: id, orderId: id, orderRevision: id, subjectId: id,
  status: z.enum(executionStatuses),
  distanceMeters: z.number().finite().min(0),
  elapsedSeconds: z.number().finite().min(0),
  conditionClockStart: timestamp.optional(),
  movingSeconds: z.number().finite().min(0),
  waitingSeconds: z.number().finite().min(0),
  /** Transition being performed at a mode boundary: the leg it leads into and the seconds still required. */
  transition: z.object({ toLegId: id, remainingSeconds: z.number().finite().min(0), totalSeconds: z.number().finite().min(0).optional() }).optional(),
  completedTransitions: z.array(id).default([]),
  railState: z.object({ phase: z.enum(['Loading', 'Aboard', 'Unloading']), featureId: id, component: z.number().int().nonnegative() }).optional(),
  railEntry: z.object({ executionId: id, featureId: id, component: z.number().int().nonnegative(), changedParticipants: z.boolean().optional(),
    /** v0.6.2: an interrupted loading or unloading and its remaining duration carry over to the next order. */
    phase: z.enum(['Loading', 'Aboard', 'Unloading']).optional(), remainingSeconds: z.number().finite().min(0).optional() }).optional(),
  lastCommittedPosition: coordinates,
  lastCommittedHeading: z.number().finite().optional(),
  headingPolicy: z.enum(['Follow route', 'Keep heading']),
  assumptions: z.array(assumptionSchema).default([]),
  dependencies: dependencySchema,
  structureSignature: z.string(),
  participantIds: z.array(id),
  review: z.object({ reasons: z.array(z.string()), detectedAt: timestamp }).optional(),
  createdAt: timestamp, updatedAt: timestamp, completedAt: timestamp.optional(), revision: id,
});
export type MovementExecution = z.infer<typeof executionSchema>;
export type ExecutionDiagnostic = z.infer<typeof diagnostic>;
