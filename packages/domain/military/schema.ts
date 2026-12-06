import { z } from 'zod';

export const recordId = z.string().trim().min(1).max(240);
const optionalText = z.string().optional();
const numeric = z.number().finite().nonnegative();
const count = numeric.int().safe();
const rating = numeric.max(100);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD.').refine((value) => {
  const parsed = new Date(value);
  return Number.isFinite(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
});
const iso = z.string().datetime();
const details = z.record(z.unknown()).default({});
export const coordinates = z.tuple([z.number().finite().min(-180).max(180), z.number().finite().min(-90).max(90)]);
const independent = z.object({ mode: z.literal('independent'), coordinates });
const offset = z.number().finite().min(-20000000).max(20000000);
export const heading = z.number().finite().transform((value) => ((value % 360) + 360) % 360);
export const militaryPosition = z.discriminatedUnion('mode', [
  independent,
  z.object({ mode: z.literal('formation-relative'), formationId: recordId,
    frame: z.enum(['geographic', 'formation-local']).default('geographic'),
    offsetMeters: z.object({ east: offset.optional(), north: offset.optional(), forward: offset.optional(), starboard: offset.optional() }).optional() }),
  z.object({ mode: z.literal('hosted'), hostId: recordId }),
]);
export type MilitaryPosition = z.infer<typeof militaryPosition>;

const base = z.object({
  id: recordId, name: recordId, shortName: optionalText, notes: optionalText, source: optionalText,
  sourceId: optionalText, createdAt: iso, updatedAt: iso, revision: recordId,
  lastAction: z.enum(['create', 'edit', 'import', 'duplicate', 'reposition', 'detach', 'inventory', 'consumption']).optional(),
  additional: details,
});
/**
 * An authoritative resource quantity held by one entity. v7: `quantity` may be omitted to record a resource whose
 * amount is unknown, which is distinct from a known zero. `reserve` is the quantity movement may not consume.
 */
const inventory = z.object({ resource: recordId, resourceId: recordId.optional(), quantity: numeric.optional(),
  unit: recordId, capacity: numeric.optional(), capacityException: z.boolean().optional(), reserve: numeric.optional(), source: optionalText });
/** Activities that consume resources. Loading, unloading and waiting fall back to the stationary rate when not configured. */
export const resourceActivities = ['Moving', 'Loading', 'Unloading', 'Waiting', 'Stationary'] as const;
/**
 * A configurable consumption rule in the resource's base unit. Rules are game data supplied by the scenario owner: no
 * rate is assumed. A Moving rule without `modes` applies to every movement mode except railway transportation.
 */
export const consumptionRule = z.object({
  resourceId: recordId, activity: z.enum(resourceActivities),
  perHour: numeric.optional(), perKm: numeric.optional(), modes: z.array(recordId).optional(),
  terrainModifiers: z.record(z.number().finite().min(0).max(10)).optional(),
  status: z.enum(['Demonstration', 'Provisional', 'Approved']).optional(), note: optionalText,
});
export type ConsumptionRule = z.infer<typeof consumptionRule>;
/** v7: resource capacities, reserves and consumption rules. Templates provide defaults; entities override by resource. */
export const resourceProfile = z.object({
  capacities: z.array(z.object({ resourceId: recordId, unit: recordId.optional(), capacity: numeric.optional(), reserve: numeric.optional() })).default([]),
  rules: z.array(consumptionRule).default([]),
});
export type ResourceProfile = z.infer<typeof resourceProfile>;
const managing = base.extend({
  factionId: recordId.optional(), parentId: recordId.optional(), operationalId: recordId.optional(), commandId: recordId.optional(),
});
export const statuses = ['Available', 'Limited', 'Inactive', 'Unavailable'] as const;
/** Administrative airfield condition: damaged fields remain usable with a warning; closed fields cannot launch or recover. */
export const airfieldConditions = ['Operational', 'Damaged', 'Closed'] as const;
const entity = managing.extend({
  designation: optionalText, classification: optionalText, status: z.enum(statuses).default('Available'),
  readiness: rating.optional(), position: militaryPosition,
  customValues: details.optional(),
  inventories: z.array(inventory).default([]),
  resourceProfile: resourceProfile.optional(),
  minZoom: z.number().min(0).max(22).optional(),
  independentMinZoom: z.number().min(0).max(22).optional(),
  mapVisibility: z.enum(['Automatic', 'Always visible', 'Hidden']).optional(),
  lastInventoryAdjustment: z.object({ resource: recordId, unit: recordId, previous: numeric.optional(), current: numeric.optional(), at: iso }).optional(),
});
const composition = z.object({ templateId: recordId, quantity: count, note: optionalText });
/**
 * Aircraft of one type in an aviation unit. `operational`, `damaged` (unserviceable) and `unavailable` (other reasons)
 * are distinct subsets of `present`. Assigned, airborne and awaiting-recovery aircraft are derived from air missions.
 */
const airComposition = composition.omit({ quantity: true }).extend({
  quantity: count.optional(), authorized: count.optional(), present: count.optional(), operational: count.optional(), damaged: count.optional(),
  unavailable: count.optional(),
});
const groundStrength = z.object({ basis: z.enum(['Aggregate', 'Direct']).default('Direct'), authorized: count.optional(), present: count.optional(), casualties: count.optional(),
  reportedPresent: count.optional(), coverage: z.enum(['Complete', 'Partial', 'Unknown']).optional(), authority: z.enum(['Reported', 'Modeled']).optional() });
const capability = z.object({
  category: recordId, templateId: recordId.optional(), aviation: z.boolean().optional(), aircraftCapacity: count.optional(),
  runwayMeters: numeric.optional(), berths: count.optional(), capacity: numeric.optional(), unit: optionalText,
  status: z.enum(statuses).optional(), details,
  /** v7 airfield fields. Unknown values stay absent; nothing is inferred. */
  runwaySurface: optionalText, airfieldCondition: z.enum(airfieldConditions).optional(), conditionNote: optionalText,
  launchPerHour: numeric.optional(), recoveryPerHour: numeric.optional(), supportedAircraftTypeIds: z.array(recordId).optional(),
});
/** Characteristics retired from the ship model. Stored values move into `archivedCharacteristics`; fuel inventories are untouched. */
export const retiredShipCharacteristics = ['fullLoadTonnes', 'fuelType'] as const;
/** Retired values kept as evidence, each with its provisional marker. Not read by operational logic. */
const archivedCharacteristics = z.record(z.object({ value: z.unknown(), provisional: z.boolean().optional() })).optional();
/**
 * Ship-class characteristics, also used for per-ship overrides: an override (for example `commissioningDate`) replaces
 * the class value for that vessel. Capacities are what the class can carry, never current inventory.
 */
export const shipCharacteristics = z.preprocess((specs) => archiveRetired(specs, retiredShipCharacteristics), z.object({
  category: optionalText,
  /** Standard displacement in its historical (Washington Treaty) loading definition: fully equipped, without fuel and reserve feed water. */
  standardTonnes: numeric.optional(), lengthOverallMeters: numeric.optional(), maximumKnots: numeric.optional(),
  cruisingKnots: numeric.optional(), fuelCapacityTonnes: numeric.optional(), crew: count.optional(),
  /** Conventional flight-deck carrier operations. Seaplane capacity does not imply it. */
  carrierCapable: z.boolean().optional(), aircraftCapacity: count.optional(),
  /** Seaplanes carried, independent of conventional aircraft capacity. */
  seaplaneCapacity: count.optional(),
  /** Aviation fuel for embarked aircraft, separate from propulsion fuel. */
  aviationFuelCapacityLitres: numeric.optional(),
  /** Troops carried, excluding the ship's own crew. */
  troopCapacity: count.optional(),
  /** Cargo mass and cargo volume are independent constraints. */
  cargoTonnes: numeric.optional(), cargoVolumeM3: numeric.optional(),
  /** Transferable fuel cargo (oilers), not propulsion fuel. */
  tankerCapacityTonnes: numeric.optional(),
  /** Class: first vessel commissioned. Ship override: that vessel's own date. */
  commissioningDate: date.optional(),
  armor: optionalText, sensors: optionalText, armamentNotes: optionalText,
  fuelProfile: z.array(z.object({ knots: numeric, tonnesPerHour: numeric })).optional(),
  /** v7 carrier aviation: optional launch and recovery rates in aircraft per hour. */
  launchPerHour: numeric.optional(), recoveryPerHour: numeric.optional(),
  archivedCharacteristics,
}));
export const aircraftProfile = z.object({ label: recordId, radiusKm: numeric.optional(), enduranceHours: numeric.optional(), payloadKg: numeric.optional(),
  missionTypes: z.array(z.string()).optional(), cruisingKnots: numeric.optional(), ferryKm: numeric.optional(), reserveMinutes: numeric.optional(),
  litresPerHour: numeric.optional(), provisional: z.boolean().optional(), note: optionalText });
/**
 * Characteristics retired from the aircraft model. Values found in older files are moved, unchanged, into
 * `archivedCharacteristics` so the evidence survives, and operational logic no longer reads them.
 */
export const retiredAircraftCharacteristics = ['minimumRunwayMeters', 'reconnaissanceRangeKm'] as const;
/** Move retired aircraft characteristics into the archive. Applied on every parse, so older scenarios load unchanged otherwise. */
export const archiveRetiredAircraftCharacteristics = (specs: unknown) => archiveRetired(specs, retiredAircraftCharacteristics);
function archiveRetired(specs: unknown, retired: readonly string[]) {
  if (!specs || typeof specs !== 'object' || !retired.some((key) => key in specs)) return specs;
  const next = { ...specs } as Record<string, unknown>;
  const provisional = new Set(Array.isArray(next.provisional) ? next.provisional as string[] : []);
  const archive = { ...(next.archivedCharacteristics as Record<string, unknown> | undefined) };
  for (const key of retired) {
    if (!(key in next)) continue;
    if (next[key] !== undefined) archive[key] = { value: next[key], ...(provisional.has(key) ? { provisional: true } : {}) };
    delete next[key];
    provisional.delete(key);
  }
  next.provisional = Array.isArray(next.provisional) ? (provisional.size ? [...provisional] : undefined) : next.provisional;
  next.archivedCharacteristics = Object.keys(archive).length ? archive : undefined;
  return next;
}
const aircraftCharacteristics = z.preprocess(archiveRetiredAircraftCharacteristics, z.object({
  variant: optionalText, manufacturer: optionalText, role: optionalText, crew: count.optional(), maximumKnots: numeric.optional(),
  cruisingKnots: numeric.optional(), ferryKm: numeric.optional(), combatRadiusKm: numeric.optional(), enduranceHours: numeric.optional(),
  payloadKg: numeric.optional(), armamentNotes: optionalText, carrierCapable: z.boolean().optional(), availableOn: date.optional(),
  /** Floatplane or flying boat: operates from ships with seaplane capacity, not from flight decks. */
  seaplane: z.boolean().optional(),
  /** v7: mission-specific performance. Profile values replace type values for missions that use the profile. */
  profiles: z.array(aircraftProfile).optional(),
  /** Internal fuel only. External tanks are described by the external fuel characteristics below. */
  fuelCapacityLitres: numeric.optional(),
  /** Fuel use per aircraft at a speed; values between points are interpolated, never extrapolated. */
  fuelProfile: z.array(z.object({ knots: numeric, litresPerHour: numeric })).optional(),
  /** External tank configuration the three external fuel values describe, e.g. one 200 L drop tank. */
  externalFuelConfiguration: optionalText,
  /** Additional fuel in external tanks, excluding internal fuel. */
  externalFuelCapacityLitres: numeric.optional(),
  /** Total flight range with the external fuel configuration: an absolute distance, not an increment. */
  externalFuelRangeKm: numeric.optional(),
  /** Documented combat radius with the external fuel configuration: an absolute distance, never derived from range. */
  externalFuelCombatRadiusKm: numeric.optional(),
  /** Passengers or troops, excluding crew. Not combined with cargo or payload. */
  passengerCapacity: count.optional(),
  /** Documented freight capacity. Not combined with passengers or payload. */
  cargoCapacityKg: numeric.optional(),
  reconnaissanceNotes: optionalText,
  /** Keys of characteristics recorded as provisional assumptions rather than known values. */
  provisional: z.array(z.string()).optional(),
  /** Retired characteristics kept as evidence (see `retiredAircraftCharacteristics`). Not read by operational logic. */
  archivedCharacteristics: z.record(z.object({ value: z.unknown(), provisional: z.boolean().optional() })).optional(),
}));
const customField = z.object({ key: recordId, label: recordId, type: z.enum(['text', 'number', 'boolean']), unit: optionalText,
  minimum: z.number().finite().optional(), maximum: z.number().finite().optional(), default: z.union([z.string(), z.number().finite(), z.boolean()]).optional(), description: optionalText });
const template = base.extend({ nationality: optionalText, factionId: recordId.optional(), fields: z.array(customField).default([]), values: details,
  resourceProfile: resourceProfile.optional() });
const orientation = { heading: heading.optional(), headingOffset: heading.optional() };
export const militaryRecordSchema = z.discriminatedUnion('kind', [
  base.extend({ kind: z.literal('faction'), color: z.string().regex(/^#[0-9a-f]{6}$/i).default('#8dc6cc'), symbol: optionalText,
    nationality: optionalText, flag: z.string().url().optional(), description: optionalText }),
  base.extend({ kind: z.literal('alliance'), memberIds: z.array(recordId).default([]), description: optionalText }),
  base.extend({ kind: z.literal('diplomacy'), firstFactionId: recordId, secondFactionId: recordId,
    relation: z.enum(['Allied', 'Friendly', 'Neutral', 'Hostile', 'Unknown']) }),
  managing.extend({ kind: z.literal('command'), classification: optionalText, playerAssignmentLabel: optionalText }),
  entity.extend({ kind: z.literal('ground'), echelon: optionalText, role: optionalText, strength: groundStrength.default({ basis: 'Direct' }),
    equipment: z.array(composition).default([]), reportedEquipment: z.array(composition).optional(), templateId: recordId.optional(), veterancy: optionalText, fatigue: rating.optional(),
    morale: rating.optional(), mobility: optionalText, mechanization: optionalText, movementProfile: optionalText, supply: optionalText,
    mobilityProfileId: recordId.optional(), movementRole: z.enum(['Automatic', 'Controller only', 'Controller and mover']).optional() }),
  entity.extend({ kind: z.literal('naval'), echelon: optionalText, ...orientation,
    aggregateMaximumKnots: numeric.optional(), aggregateCruisingKnots: numeric.optional() }),
  entity.extend({ kind: z.literal('ship'), templateId: recordId.optional(), availableOn: date.optional(), fuelTonnes: numeric.optional(),
    ...orientation, fuelReview: z.object({ formerFuelTonnes: numeric, candidates: z.array(inventory) }).optional(),
    crewPresent: count.optional(), condition: optionalText, damage: rating.optional(), cargo: optionalText, overrides: shipCharacteristics.default({}),
    speedRestriction: z.object({ maximumKnots: numeric, reason: z.string().trim().min(1) }).optional() }),
  entity.extend({ kind: z.literal('air'), echelon: optionalText, aircraft: z.array(airComposition).default([]), compositionComplete: z.boolean().optional(),
    authorizedAircraft: count.optional(), presentAircraft: count.optional(),
    operationalAircraft: count.optional(), damagedAircraft: count.optional(), pilots: count.optional(), veterancy: optionalText,
    morale: rating.optional(), fatigue: rating.optional(), payloads: optionalText }),
  entity.extend({ kind: z.literal('installation'), position: independent, controllerId: recordId.optional(), condition: optionalText,
    damage: rating.optional(), capabilities: z.array(capability).default([]), originFeatureId: recordId.optional(), showOrigin: z.boolean().default(false),
    sourceProperties: details }),
  template.extend({ kind: z.literal('ship-class'), specs: shipCharacteristics.default({}) }),
  template.extend({ kind: z.literal('aircraft-type'), specs: aircraftCharacteristics.default({}) }),
  template.extend({ kind: z.literal('equipment-type'), category: optionalText, unit: optionalText, massKg: numeric.optional() }),
  template.extend({ kind: z.literal('ground-template'), echelon: optionalText, strength: groundStrength.default({ basis: 'Direct' }), equipment: z.array(composition).default([]),
    mobilityProfileId: recordId.optional() }),
  template.extend({ kind: z.literal('capability-template'), capability: capability.omit({ templateId: true }) }),
]);

export const perspectives = ['Administrative', 'Operational', 'Command', 'Physical', 'Hosted'] as const;
export const representationPolicies = [...perspectives, 'Individual'] as const;
const resourceDefinition = z.object({ id: recordId, name: recordId, unit: recordId,
  category: optionalText, description: optionalText, source: optionalText, conversions: z.record(z.number().finite().positive()).default({}) });
const layout = z.object({
  id: recordId, name: recordId,
  positions: z.array(z.object({ label: recordId, forward: offset, starboard: offset, group: optionalText })).min(1),
});
export const militarySettings = z.object({
  organization: z.enum(['Warn', 'Enforce', 'Allow']).optional(),
  compatibility: z.record(z.array(z.string())).optional(),
  zoom: z.object({ perspective: z.enum(representationPolicies), dispersionKm: numeric, dispersionOverrides: z.record(numeric).optional(), thresholds: z.record(z.number().finite().min(0).max(22)) }).optional(),
  resources: z.array(resourceDefinition).optional(),
  layouts: z.array(layout).optional(),
});
export const militarySchema = z.object({
  records: z.array(militaryRecordSchema).default([]),
  capacityPolicy: z.enum(['Warn', 'Enforce']).default('Warn'),
  settings: militarySettings.optional(),
});
export type Military = z.infer<typeof militarySchema>;
export type MilitaryRecord = z.infer<typeof militaryRecordSchema>;
export type RecordKind = MilitaryRecord['kind'];
export type MilitaryEntity = Extract<MilitaryRecord, { position: MilitaryPosition }>;
export type PhysicalLayout = z.infer<typeof layout>;
export const entityKinds = ['ground', 'naval', 'ship', 'air', 'installation'] as const;
export const templateKinds = ['ship-class', 'aircraft-type', 'equipment-type', 'ground-template', 'capability-template'] as const;
export const militaryKinds = [...entityKinds, 'faction', 'alliance', 'diplomacy', 'command', ...templateKinds] as const;
export const isEntity = (record: MilitaryRecord): record is MilitaryEntity => 'position' in record;
export const isManaged = (record: MilitaryRecord): record is MilitaryEntity | Extract<MilitaryRecord, { kind: 'command' }> =>
  isEntity(record) || record.kind === 'command';
export const isTemplate = (record: MilitaryRecord): record is Extract<MilitaryRecord, { fields: unknown }> => 'fields' in record;

export function recordMetadata(action: NonNullable<MilitaryRecord['lastAction']>, previous?: MilitaryRecord) {
  const time = new Date().toISOString();
  return { id: previous?.id ?? crypto.randomUUID(), createdAt: previous?.createdAt ?? time, updatedAt: time,
    revision: crypto.randomUUID(), lastAction: action };
}
