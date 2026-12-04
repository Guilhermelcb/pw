import { z } from 'zod';

const id = z.string().trim().min(1).max(240);
const timestamp = z.string().datetime();
const coordinates = z.tuple([z.number().finite().min(-180).max(180), z.number().finite().min(-90).max(90)]);
export const infrastructureKinds = ['Roads', 'Railways', 'Rivers', 'Sea lanes', 'Junctions', 'Installations', 'Waypoints'] as const;
export type InfrastructureKind = typeof infrastructureKinds[number];
export const referenceSchema = z.object({
  featureId: id, component: z.number().int().nonnegative(), segment: z.number().int().nonnegative(),
  fraction: z.number().min(0).max(1), revision: id,
});
export type InfrastructureReference = z.infer<typeof referenceSchema>;

export const modeSchema = z.object({
  id, name: id, domain: z.enum(['ground', 'naval']), infrastructure: z.enum(infrastructureKinds).optional(),
});
export type MovementMode = z.infer<typeof modeSchema>;
export const defaultModes: MovementMode[] = [
  { id: 'off-road', name: 'Off-road', domain: 'ground' },
  { id: 'road', name: 'Road', domain: 'ground', infrastructure: 'Roads' },
  { id: 'railway', name: 'Railway', domain: 'ground', infrastructure: 'Railways' },
  { id: 'open-water', name: 'Open water', domain: 'naval' },
  { id: 'sea-lane', name: 'Sea lane', domain: 'naval', infrastructure: 'Sea lanes' },
  { id: 'navigable-river', name: 'Navigable river', domain: 'naval', infrastructure: 'Rivers' },
];
export const waypointSchema = z.object({
  id, coordinates, label: z.string().optional(), notes: z.string().optional(), infrastructure: referenceSchema.optional(),
  installationId: id.optional(), crossingId: id.optional(), transition: z.string().optional(),
});
export const legSchema = z.object({
  id, from: id, to: id, mode: id, vertices: z.array(coordinates).min(2).optional(),
  trace: z.object({ start: referenceSchema, end: referenceSchema }).optional(),
  instructions: z.string().optional(), profile: z.string().optional(),
});
/** A condition-specific acknowledgement. It authorizes only the diagnostic whose code, target and fingerprint match. */
export const acknowledgementSchema = z.object({
  id, code: id,
  target: z.object({ legId: id.optional(), waypointId: id.optional(), entityId: id.optional(), featureId: id.optional() }).default({}),
  fingerprint: z.string().min(1), actor: z.string().min(1), reason: z.string().trim().min(1), at: timestamp,
});
export type Acknowledgement = z.infer<typeof acknowledgementSchema>;
export const orderSchema = z.object({
  id, scenarioId: id, subjectId: id, name: id, status: z.enum(['Draft', 'Ready', 'Cancelled']),
  origin: z.object({ type: z.enum(['Current position', 'Planned departure']), coordinates }),
  plannedFrom: coordinates,
  waypoints: z.array(waypointSchema), legs: z.array(legSchema),
  snapshot: z.object({ signature: z.string(), participantIds: z.array(id), modes: z.string() }).optional(),
  requestedDeparture: timestamp.optional(), railArrival: z.enum(['Disembark', 'Remain aboard']).optional(), alternative: z.string().optional(),
  notes: z.string().optional(),
  /** Legacy (schema v4) generic note. Retained for review; it never authorizes a warning. */
  acknowledgement: z.string().trim().optional(),
  acknowledgements: z.array(acknowledgementSchema).default([]),
  createdAt: timestamp, updatedAt: timestamp, revision: id,
}).superRefine((order, ctx) => {
  for (const records of [order.waypoints, order.legs]) {
    if (new Set(records.map((record) => record.id)).size !== records.length)
      ctx.addIssue({ code: 'custom', message: 'Duplicate waypoint or leg ID.' });
  }
});
export type MovementOrder = z.infer<typeof orderSchema>;
export type Waypoint = z.infer<typeof waypointSchema>;
export type Leg = z.infer<typeof legSchema>;

export const provenanceSchema = z.object({
  type: z.enum(['Original', 'Duplicated', 'Imported']),
  parentScenarioId: id.optional(), sourceRevision: timestamp.optional(),
});
