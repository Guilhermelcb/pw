import type { Scenario } from '../model.js';
import { applyOffset, resolvePoses, type Location } from '../military/positions.js';
import type { MilitaryRecord } from '../military/schema.js';
import { continuousLine } from '../movement/geometry.js';
import { performance } from './characteristics.js';
import { flightContext } from './flight.js';
import type { AirMission } from './schema.js';

export type RingKind = 'Ferry range' | 'Combat radius' | 'Mission reach' | 'Remaining endurance';
export type RangeRing = { kind: RingKind; typeName: string; label: string; radiusKm: number; provisional: boolean; center: Location; ring: Location[] };

/** Geodesic circle as a closed, longitude-continuous ring (it may extend past ±180° for drawing across the Date Line). */
export function geodesicCircle(center: Location, radiusMeters: number, segments = 96): Location[] {
  const points: Location[] = [];
  for (let i = 0; i <= segments; i++) {
    const bearing = (i % segments) / segments * 2 * Math.PI;
    points.push(applyOffset(center, radiusMeters * Math.sin(bearing), radiusMeters * Math.cos(bearing)));
  }
  const ring = continuousLine(points);
  if (Math.abs(ring[0][0] - ring.at(-1)![0]) < 1e-8) ring[ring.length - 1] = ring[0];
  return ring;
}

type AircraftType = Extract<MilitaryRecord, { kind: 'aircraft-type' }>;
/**
 * Range overlays for an airbase, carrier or aviation unit: for each aircraft type present, the one-way ferry range, the
 * combat radius and each mission profile's radius, drawn only where the characteristic is recorded. Each ring keeps
 * its own value; none is derived from another.
 */
export function rangeRings(s: Pick<Scenario, 'military'>, recordId: string): RangeRing[] {
  const records = s.military.records, index = new Map(records.map((item) => [item.id, item]));
  const center = resolvePoses(records).get(recordId)?.coordinates, record = index.get(recordId);
  if (!center || !record) return [];
  const units = record.kind === 'air' ? [record]
    : records.filter((item): item is Extract<MilitaryRecord, { kind: 'air' }> => item.kind === 'air' && item.position.mode === 'hosted' && item.position.hostId === recordId);
  const types = [...new Set(units.flatMap((unit) => unit.aircraft.map((row) => row.templateId)))]
    .map((id) => index.get(id)).filter((item): item is AircraftType => item?.kind === 'aircraft-type');
  const rings: RangeRing[] = [];
  const add = (kind: RingKind, type: AircraftType, km: number | undefined, provisional: boolean, label?: string) => {
    if (km === undefined || km <= 0) return;
    rings.push({ kind, typeName: type.name, label: (label ?? kind) + ' · ' + type.name + ' · ' + km + ' km' + (provisional ? ' (provisional)' : ''),
      radiusKm: km, provisional, center, ring: geodesicCircle(center, km * 1000) });
  };
  for (const type of types) {
    const perf = performance(type);
    add('Ferry range', type, perf.ferryKm.value, perf.ferryKm.provisional, 'One-way ferry range');
    add('Combat radius', type, perf.radiusKm.value, perf.radiusKm.provisional);
    const external = performance(type, undefined, 'External');
    add('Combat radius', type, external.radiusKm.value, external.radiusKm.provisional, 'Combat radius with external fuel');
    for (const profile of type.specs.profiles ?? []) add('Mission reach', type, profile.radiusKm, !!profile.provisional, 'Profile ' + profile.label);
  }
  return rings;
}

/** Remaining endurance of an airborne mission at its mission speed, around its current position. */
export function enduranceRing(s: Pick<Scenario, 'military' | 'orders' | 'executions' | 'assessments' | 'campaign' | 'features'>, mission: AirMission): RangeRing | undefined {
  const flight = mission.flight;
  if (!flight || mission.status !== 'Active') return undefined;
  const ctx = flightContext(s, mission);
  if (ctx.enduranceSeconds === undefined || ctx.speed === undefined) return undefined;
  const km = Math.round(Math.max(0, ctx.enduranceSeconds - flight.airborneSeconds) * ctx.speed / 100) / 10;
  if (km <= 0) return undefined;
  return { kind: 'Remaining endurance', typeName: mission.name, label: 'Remaining endurance · ' + mission.name + ' · ' + km + ' km', radiusKm: km,
    provisional: ctx.group.enduranceHours.provisional, center: flight.position, ring: geodesicCircle(flight.position, km * 1000) };
}
