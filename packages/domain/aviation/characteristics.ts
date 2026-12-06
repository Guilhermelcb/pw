import { aviationCapacity, effectiveShip, shipAviation } from '../military/operations.js';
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
export type Value = { value?: number; source?: 'Profile' | 'Type' | 'External fuel'; provisional: boolean; note?: string };
/** Fuel configurations a mission can plan with. Absent means internal fuel only. */
export const fuelConfigurations = ['Internal', 'External'] as const;
export type FuelConfiguration = typeof fuelConfigurations[number];
export type Performance = {
  typeId: string; name: string; profile?: string; fuelConfiguration: FuelConfiguration; externalFuelConfiguration?: string;
  cruisingKnots: Value; maximumKnots: Value; ferryKm: Value; radiusKm: Value; enduranceHours: Value; reserveMinutes: Value;
  /** Fuel available per aircraft in the planned configuration: internal only, or internal plus external tanks. */
  fuelCapacityLitres: Value; internalFuelLitres: Value; externalFuelLitres: Value; litresPerHour: Value; payloadKg: Value;
  carrierCapable?: boolean; fuelProfile?: { knots: number; litresPerHour: number }[];
};

/**
 * Effective performance of an aircraft type for a mission profile and fuel configuration. Profile values replace type
 * values. Ferry range, combat radius and endurance stay separate: none is derived from another.
 *
 * With external fuel, range and combat radius are the documented external-fuel figures (absolute distances, never the
 * internal figure plus an increment, and never a radius derived from range). Internal-only endurance does not describe
 * a flight with external tanks, so endurance is unknown for that configuration unless a profile documents it; fuel
 * capacity is internal plus external fuel and still limits the flight through the fuel consumption profile.
 */
export function performance(type: AircraftType, profileLabel?: string, configuration: FuelConfiguration = 'Internal'): Performance {
  const specs = type.specs, profile = profileLabel ? specs.profiles?.find((item) => item.label === profileLabel) : undefined;
  const provisional = new Set(specs.provisional ?? []);
  const external = configuration === 'External';
  const fromType = (typeKey: keyof typeof specs, source: Value['source'] = 'Type'): Value => {
    const value = specs[typeKey] as number | undefined;
    return value !== undefined ? { value, source, provisional: provisional.has(String(typeKey)) } : { provisional: false };
  };
  const pick = (typeKey: keyof typeof specs | undefined, profileKey?: keyof NonNullable<typeof profile>, externalKey?: keyof typeof specs | null): Value => {
    const fromProfile = profileKey && profile ? profile[profileKey] as number | undefined : undefined;
    if (fromProfile !== undefined) return { value: fromProfile, source: 'Profile', provisional: !!profile?.provisional };
    // null: no external-fuel figure exists for this characteristic, so it is unknown with external tanks.
    if (external && externalKey === null) return { provisional: false, note: 'not documented for external fuel' };
    if (external && externalKey) return fromType(externalKey, 'External fuel');
    return typeKey ? fromType(typeKey) : { provisional: false };
  };
  const internalFuel = fromType('fuelCapacityLitres'), externalFuel = fromType('externalFuelCapacityLitres', 'External fuel');
  const totalFuel: Value = !external ? internalFuel : internalFuel.value !== undefined && externalFuel.value !== undefined
    ? { value: internalFuel.value + externalFuel.value, source: 'External fuel', provisional: internalFuel.provisional || externalFuel.provisional }
    : { provisional: false };
  return {
    typeId: type.id, name: type.name, profile: profile?.label, fuelConfiguration: configuration,
    externalFuelConfiguration: external ? specs.externalFuelConfiguration : undefined,
    cruisingKnots: pick('cruisingKnots', 'cruisingKnots'), maximumKnots: pick('maximumKnots'),
    ferryKm: pick('ferryKm', 'ferryKm', 'externalFuelRangeKm'), radiusKm: pick('combatRadiusKm', 'radiusKm', 'externalFuelCombatRadiusKm'),
    enduranceHours: pick('enduranceHours', 'enduranceHours', null), reserveMinutes: pick(undefined, 'reserveMinutes'),
    fuelCapacityLitres: totalFuel, internalFuelLitres: internalFuel, externalFuelLitres: externalFuel,
    litresPerHour: pick(undefined, 'litresPerHour'), payloadKg: pick('payloadKg', 'payloadKg'),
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

/**
 * Shipboard aviation of a ship: a flight deck (carrier capable) and/or seaplane facilities. Undefined when it has
 * neither. Seaplane ships launch and recover seaplanes the same way carriers handle conventional aircraft.
 */
export function carrierOf(ship: Ship, records: Records) {
  const index = indexOf(records);
  const spec = effectiveShip(ship, index.get(ship.templateId ?? ''));
  const slots = shipAviation(ship, index);
  if (slots.conventional === undefined && slots.seaplanes === undefined) return undefined;
  return { kind: 'Carrier' as const, condition: ship.status === 'Unavailable' ? 'Closed' as const : ship.status === 'Limited' ? 'Damaged' as const : 'Operational' as const,
    note: ship.condition, capacity: aviationCapacity(ship, index), launchPerHour: spec.launchPerHour, recoveryPerHour: spec.recoveryPerHour,
    flightDeck: slots.conventional !== undefined, seaplanes: slots.seaplanes,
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
    if (type.specs.seaplane) { if (facility.seaplanes === undefined) errors.push(host.name + ' cannot operate seaplanes.'); }
    else if (!facility.flightDeck) errors.push(host.name + ' operates seaplanes only; ' + type.name + (type.specs.seaplane === false ? ' is not a seaplane.' : ' is not recorded as a seaplane.'));
    else if (type.specs.carrierCapable === false) errors.push(type.name + ' is not carrier compatible.');
    else if (type.specs.carrierCapable === undefined) warnings.push(type.name + ': carrier compatibility is unknown.');
  } else {
    if (facility.supported && !facility.supported.has(type.id)) errors.push(host.name + ' does not support ' + type.name + '.');
    // Runway length is an airfield characteristic. Aircraft have no runway requirement in this model.
  }
  return { errors, warnings, facility };
}
