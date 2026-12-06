import { z } from 'zod';

const id = z.string().trim().min(1).max(240);
const timestamp = z.string().datetime();
const coordinates = z.tuple([z.number().finite().min(-180).max(180), z.number().finite().min(-90).max(90)]);
const nonnegative = z.number().finite().min(0);

export const missionTypes = ['Ferry', 'Reconnaissance', 'Patrol', 'Combat air patrol', 'Escort', 'Strike', 'Search'] as const;
export type MissionType = typeof missionTypes[number];
/** Mission types that remain over an operating area for a planned time on station. */
export const stationMissions = new Set<MissionType>(['Reconnaissance', 'Patrol', 'Combat air patrol', 'Search', 'Escort']);

export const missionStatuses = ['Draft', 'Validated', 'Scheduled', 'Active', 'Completed', 'Cancelled', 'Interrupted'] as const;
export type MissionStatus = typeof missionStatuses[number];
/** Statuses that may still be revised before departure. */
export const revisable = new Set<MissionStatus>(['Draft', 'Validated', 'Scheduled']);

export const flightPhases = ['Preparation', 'Launch', 'Outbound', 'On station', 'Return', 'Recovery', 'Complete'] as const;
export type FlightPhase = typeof flightPhases[number];
/** Phases in which aircraft are in the air. */
export const airborne = new Set<FlightPhase>(['Outbound', 'On station', 'Return']);

/** Aircraft of one type drawn from one aviation unit. */
export const allocationSchema = z.object({ unitId: id, templateId: id, quantity: z.number().int().min(1).max(10000) });
export type Allocation = z.infer<typeof allocationSchema>;

/**
 * Progress of a launched mission. It is the authoritative position of the airborne allocation: while a mission is
 * active its aircraft no longer follow their carrier or airbase. `at` is the campaign time the flight was simulated to.
 */
export const flightStateSchema = z.object({
  phase: z.enum(flightPhases), at: timestamp, position: coordinates,
  /** Next route point index along the planned path (0 is the first waypoint after the launch point). */
  leg: z.number().int().min(0),
  /** Seconds already spent in the current timed phase (preparation, launch, on station, recovery). */
  phaseSeconds: nonnegative,
  flownMeters: nonnegative, airborneSeconds: nonnegative,
  launchPosition: coordinates.optional(),
  /** Host currently used for recovery, possibly the alternate. */
  recoveryHostId: id.optional(),
  /** Fixed pursuit aim point for the current return step, so partial advances follow the same path. */
  aim: z.object({ position: coordinates, until: timestamp }).optional(),
  /** Flown path for display, with the current position last. */
  track: z.array(coordinates).default([]),
  regionId: id.optional(),
  pendingRegionId: id.optional(),
  fuel: z.object({ sourceId: id, allocations: z.array(allocationSchema.extend({
    loadedLitres: nonnegative, remainingLitres: nonnegative, litresPerHour: nonnegative,
  }).refine((item) => item.remainingLitres <= item.loadedLitres + 1e-6, 'Remaining fuel exceeds the amount loaded.')).min(1) }).optional(),
});
export type FlightState = z.infer<typeof flightStateSchema>;

/** The result of a mission that needs or received an administrator's adjudication. */
export const outcomeSchema = z.object({
  kind: z.enum(['Recovered', 'Recovered away', 'Unresolved']),
  hostId: id.optional(), at: timestamp, message: z.string(),
  resolution: z.object({ action: z.enum(['Returned to unit', 'Unit rehosted', 'Aircraft written off', 'Recovered administratively']),
    hostId: id.optional(), reason: z.string().min(1), at: timestamp }).optional(),
});
export type MissionOutcome = z.infer<typeof outcomeSchema>;

export const missionSchema = z.object({
  id, name: z.string().trim().min(1).max(240), type: z.enum(missionTypes), status: z.enum(missionStatuses),
  allocations: z.array(allocationSchema).min(1),
  /** Departure airbase (installation) or carrier (ship). */
  originId: id,
  departureAt: timestamp,
  /** Flight waypoints after the launch point. The last one is the destination or operating area; ferry missions may omit it. */
  waypoints: z.array(coordinates).default([]),
  /** Optional operating-area radius around the last waypoint, for display and search planning. */
  areaRadiusKm: nonnegative.optional(),
  speedKnots: z.number().finite().positive().optional(),
  timeOnStationMinutes: nonnegative.optional(),
  preparationMinutes: nonnegative.optional(),
  recoveryId: id,
  alternateRecoveryId: id.optional(),
  /** Aircraft performance profile label (aircraft-type profiles). */
  profile: z.string().optional(),
  /** Internal fuel only (default) or with the aircraft types' documented external fuel configuration. */
  fuelConfiguration: z.enum(['Internal', 'External']).optional(),
  notes: z.string().optional(),
  flight: flightStateSchema.optional(),
  outcome: outcomeSchema.optional(),
  /** Latest validation or execution messages. */
  diagnostics: z.array(z.string()).default([]),
  createdAt: timestamp, updatedAt: timestamp, revision: id,
});
export type AirMission = z.infer<typeof missionSchema>;

/** v7: air missions. Aviation organization, aircraft and airfields live in the military records. */
export const carrierMotionSchema = z.object({
  subjectId: id, orderId: id, orderRevision: id, startAt: timestamp, endAt: timestamp,
  from: nonnegative, to: nonnegative, fromPosition: coordinates, toPosition: coordinates,
  fromHeading: z.number().finite().optional(), toHeading: z.number().finite().optional(), followHeading: z.boolean().optional(),
});
export type CarrierMotion = z.infer<typeof carrierMotionSchema>;

export const aviationSchema = z.object({
  carrierMotion: z.array(carrierMotionSchema).optional(),
  missions: z.array(missionSchema).default([]),
  revision: id.default('aviation-initial'),
}).superRefine((aviation, ctx) => {
  if (new Set(aviation.missions.map((item) => item.id)).size !== aviation.missions.length)
    ctx.addIssue({ code: 'custom', message: 'Duplicate air mission ID.' });
});
export type Aviation = z.infer<typeof aviationSchema>;
export const emptyAviation = (): Aviation => ({ missions: [], revision: crypto.randomUUID() });
