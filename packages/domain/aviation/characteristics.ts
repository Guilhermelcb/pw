import { aviationCapacity, effectiveShip } from '../military/operations.js';
import { aircraftStrength } from '../military/statistics.js';
import type { MilitaryRecord } from '../military/schema.js';

type Records = MilitaryRecord[] | Map<string, MilitaryRecord>;
type AircraftType = Extract<MilitaryRecord, { kind: 'aircraft-type' }>;
type Installation = Extract<MilitaryRecord, { kind: 'installation' }>;
type Ship = Extract<MilitaryRecord, { kind: 'ship' }>;
export type Squadron = Extract<MilitaryRecord, { kind: 'air' }>;
const indexOf = (records: Records) => records instanceof Map ? records : new Map(records.map((item) => [item.id, item]));
export const knotsToMps = 1852 / 3600;

/** A characteristic value with where it came from. Undefined values are unknown, never assumed. */
export type Value = { value?: number; source?: 'Profile' | 'Type'; provisional: boolean };
export type Performance = {
  typeId: string; name: string; profile?: string;
  cruisingKnots: Value; maximumKnots: Value; ferryKm: Value; radiusKm: Value; enduranceHours: Value; reserveMinutes: Value;
  fuelCapacityLitres: Value; litresPerHour: Value; payloadKg: Value; minimumRunwayMeters: Value; reconnaissanceRangeKm: Value;
  carrierCapable?: boolean; fuelProfile?: { knots: number; litresPerHour: number }[];
};

/**
 * Effective performance of an aircraft type for a mission profile. Profile values replace type values. Ferry range,
 * combat radius and endurance stay separate: none is derived from another.
 */
export function performance(type: AircraftType, profileLabel?: string): Performance {
  const specs = type.specs, profile = profileLabel ? specs.profiles?.find((item) => item.label === profileLabel) : undefined;
  const provisional = new Set(specs.provisional ?? []);
  const pick = (typeKey: keyof typeof specs | undefined, profileKey?: keyof NonNullable<typeof profile>): Value => {
    const fromProfile = profileKey && profile ? profile[profileKey] as number | undefined : undefined;
    if (fromProfile !== undefined) return { value: fromProfile, source: 'Profile', provisional: !!profile?.provisional };
    const fromType = typeKey ? specs[typeKey] as number | undefined : undefined;
    return fromType !== undefined ? { value: fromType, source: 'Type', provisional: provisional.has(String(typeKey)) } : { provisional: false };
  };
  return {
    typeId: type.id, name: type.name, profile: profile?.label,
    cruisingKnots: pick('cruisingKnots', 'cruisingKnots'), maximumKnots: pick('maximumKnots'), ferryKm: pick('ferryKm', 'ferryKm'),
    radiusKm: pick('combatRadiusKm', 'radiusKm'), enduranceHours: pick('enduranceHours', 'enduranceHours'), reserveMinutes: pick(undefined, 'reserveMinutes'),
    fuelCapacityLitres: pick('fuelCapacityLitres'), litresPerHour: pick(undefined, 'litresPerHour'), payloadKg: pick('payloadKg', 'payloadKg'),
    minimumRunwayMeters: pick('minimumRunwayMeters'), reconnaissanceRangeKm: pick('reconnaissanceRangeKm'),
    carrierCapable: specs.carrierCapable, fuelProfile: specs.fuelProfile,
  };
}

/** Fuel use per aircraft (litres per hour) at a speed, interpolated within the configured profile and never extrapolated. */
export function fuelRate(perf: Performance, knots: number): { litresPerHour?: number; note?: string } {
  if (perf.litresPerHour.value !== undefined) return { litresPerHour: perf.litresPerHour.value };
  const curve = [...(perf.fuelProfile ?? [])].sort((a, b) => a.knots - b.knots);
  if (!curve.length) return { note: 'No fuel consumption characteristics are recorded for ' + perf.name + '.' };
  if (knots < curve[0].knots - 1e-9 || knots > curve.at(-1)!.knots + 1e-9)
    return { note: perf.name + ': ' + knots + ' kn is outside the recorded fuel profile (' + curve[0].knots + '–' + curve.at(-1)!.knots + ' kn).' };
  for (let i = 0; i < curve.length; i++) {
    if (Math.abs(curve[i].knots - knots) < 1e-9) return { litresPerHour: curve[i].litresPerHour };
    const next = curve[i + 1];
    if (next && knots < next.knots) {
      const ratio = (knots - curve[i].knots) / (next.knots - curve[i].knots);
      return { litresPerHour: curve[i].litresPerHour + ratio * (next.litresPerHour - curve[i].litresPerHour) };
    }
  }
  return { litresPerHour: curve.at(-1)!.litresPerHour };
}

/** Combined airfield capability of an installation: runway, condition, capacity and rates. */
export function airfieldOf(installation: Installation, records: Records) {
  const index = indexOf(records);
  const capabilities = installation.capabilities.map((item) => {
    const template = index.get(item.templateId ?? '');
    return { ...(template?.kind === 'capability-template' ? template.capability : {}), ...item };
  }).filter((item) => item.aviation ?? item.category.toLowerCase() === 'airfield');
  if (!capabilities.length) return undefined;
  const known = (values: (number | undefined)[]) => values.every((value) => value !== undefined) ? values as number[] : undefined;
  const rank = { Operational: 0, Damaged: 1, Closed: 2 } as const;
  const conditions = capabilities.map((item) => item.airfieldCondition ?? (item.status === 'Unavailable' ? 'Closed' : 'Operational'));
  const runways = capabilities.map((item) => item.runwayMeters).filter((value): value is number => value !== undefined);
  const launch = known(capabilities.map((item) => item.launchPerHour)), recovery = known(capabilities.map((item) => item.recoveryPerHour));
  const supported = capabilities.every((item) => item.supportedAircraftTypeIds) ? new Set(capabilities.flatMap((item) => item.supportedAircraftTypeIds!)) : undefined;
  return {
    kind: 'Airfield' as const, capabilities,
    condition: installation.status === 'Unavailable' ? 'Closed' as const
      : conditions.reduce((worst, item) => rank[item] > rank[worst] ? item : worst, 'Operational' as const),
    note: capabilities.map((item) => item.conditionNote).filter(Boolean).join(' · ') || undefined,
    runwayMeters: runways.length ? Math.max(...runways) : undefined,
    runwaySurface: capabilities.map((item) => item.runwaySurface).filter(Boolean).join(', ') || undefined,
    capacity: aviationCapacity(installation, index),
    launchPerHour: launch?.reduce((a, b) => a + b, 0), recoveryPerHour: recovery?.reduce((a, b) => a + b, 0),
    supported,
  };
}

/** Carrier aviation of a ship, or undefined when the ship is not carrier capable. */
export function carrierOf(ship: Ship, records: Records) {
  const index = indexOf(records);
  const spec = effectiveShip(ship, index.get(ship.templateId ?? ''));
  if (!spec.carrierCapable) return undefined;
  return { kind: 'Carrier' as const, condition: ship.status === 'Unavailable' ? 'Closed' as const : ship.status === 'Limited' ? 'Damaged' as const : 'Operational' as const,
    note: ship.condition, capacity: spec.aircraftCapacity, launchPerHour: spec.launchPerHour, recoveryPerHour: spec.recoveryPerHour,
    runwayMeters: undefined, supported: undefined as Set<string> | undefined };
}

export type AviationHost = NonNullable<ReturnType<typeof aviationHost>>;
/** The aviation facilities of a record: an airfield installation or a carrier. */
export function aviationHost(record: MilitaryRecord | undefined, records: Records) {
  if (record?.kind === 'installation') return airfieldOf(record, records);
  if (record?.kind === 'ship') return carrierOf(record, records);
  return undefined;
}

/** Records that can launch and recover aircraft. */
export const aviationHosts = (records: MilitaryRecord[]) => records.filter((item) => aviationHost(item, records));

/** Aircraft present at a host from the squadrons it hosts. */
export function hostedAircraft(hostId: string, records: MilitaryRecord[]) {
  const squadrons = records.filter((item): item is Squadron => item.kind === 'air' && item.position.mode === 'hosted' && item.position.hostId === hostId);
  let present = 0, unknown = false;
  for (const unit of squadrons) {
    const value = aircraftStrength(unit).present;
    const count = value.value ?? value.detailed;
    if (count === undefined) unknown = true; else present += count;
  }
  return { squadrons, present, unknown };
}

/**
 * Eligibility of an aircraft type at a host, for launch or recovery. Errors make the host ineligible; warnings mark
 * unverified characteristics. Capacity is an eligibility constraint, not a traffic simulation.
 */
export function hostEligibility(host: MilitaryRecord | undefined, type: AircraftType | undefined, records: Records, use: 'launch' | 'recovery') {
  const errors: string[] = [], warnings: string[] = [];
  const facility = aviationHost(host, records);
  if (!host || !facility) { errors.push((host?.name ?? 'The selected host') + ' is not an airfield or carrier.'); return { errors, warnings, facility }; }
  if (facility.condition === 'Closed') errors.push(host.name + ' is closed' + (facility.note ? ' (' + facility.note + ')' : '') + '.');
  else if (facility.condition === 'Damaged') warnings.push(host.name + ' is damaged' + (facility.note ? ' (' + facility.note + ')' : '') + '; ' + use + ' remains permitted.');
  if (!type) return { errors, warnings, facility };
  if (facility.kind === 'Carrier') {
    if (type.specs.carrierCapable === false) errors.push(type.name + ' is not carrier compatible.');
    else if (type.specs.carrierCapable === undefined) warnings.push(type.name + ': carrier compatibility is unknown.');
  } else {
    if (facility.supported && !facility.supported.has(type.id)) errors.push(host.name + ' does not support ' + type.name + '.');
    const needed = type.specs.minimumRunwayMeters;
    if (needed !== undefined && facility.runwayMeters !== undefined && needed > facility.runwayMeters)
      errors.push(host.name + ': runway of ' + facility.runwayMeters + ' m is shorter than the ' + needed + ' m ' + type.name + ' requires.');
    else if (needed === undefined || facility.runwayMeters === undefined)
      warnings.push(host.name + ': runway suitability for ' + type.name + ' is unverified (' + (needed === undefined ? 'aircraft requirement' : 'runway length') + ' unknown).');
  }
  return { errors, warnings, facility };
}
