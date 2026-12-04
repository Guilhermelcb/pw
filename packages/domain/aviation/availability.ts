import type { MilitaryRecord } from '../military/schema.js';
import { airborne, type AirMission } from './schema.js';

type Squadron = Extract<MilitaryRecord, { kind: 'air' }>;
const never = 8.64e15;

/** Missions that hold their aircraft: from validation until the outcome is settled. */
export function reserves(mission: AirMission) {
  if (mission.status === 'Validated' || mission.status === 'Scheduled' || mission.status === 'Active' || mission.status === 'Interrupted') return true;
  return mission.status === 'Completed' && mission.outcome?.kind !== 'Recovered' && !mission.outcome?.resolution;
}

/**
 * Time window during which a mission holds its aircraft. Planned missions hold them until their planned completion;
 * launched missions until they are recovered; unresolved outcomes until an administrator settles them.
 */
export function reservationWindow(mission: AirMission, plannedEnd?: string): [number, number] {
  const start = Date.parse(mission.departureAt);
  if (mission.status === 'Interrupted' || mission.status === 'Completed') return [start, never];
  if (mission.status === 'Active') return [start, Math.max(Date.parse(plannedEnd ?? mission.departureAt), Date.parse(mission.flight?.at ?? mission.departureAt)) + 1];
  return [start, Math.max(start + 1, Date.parse(plannedEnd ?? mission.departureAt))];
}

export type Availability = {
  unitId: string; templateId: string; present?: number; operational?: number; unserviceable?: number; unavailable?: number;
  assigned: number; airborne: number; awaitingRecovery: number; available?: number;
};

/**
 * Aircraft availability by type for one aviation unit. Present, operational, unserviceable and
 * otherwise unavailable come from the unit's composition (adjusted manually). Assigned, airborne and awaiting-recovery
 * quantities are derived from missions, so the same aircraft are never counted twice.
 */
export function unitAvailability(unit: Squadron, missions: AirMission[]): Availability[] {
  return unit.aircraft.map((row) => {
    const result: Availability = { unitId: unit.id, templateId: row.templateId, present: row.present ?? row.quantity, operational: row.operational,
      unserviceable: row.damaged, unavailable: row.unavailable, assigned: 0, airborne: 0, awaitingRecovery: 0 };
    for (const mission of missions) {
      if (!reserves(mission)) continue;
      const quantity = mission.allocations.filter((item) => item.unitId === unit.id && item.templateId === row.templateId).reduce((sum, item) => sum + item.quantity, 0);
      if (!quantity) continue;
      const phase = mission.flight?.phase;
      if (mission.status === 'Validated' || mission.status === 'Scheduled' || (mission.status === 'Active' && (!phase || phase === 'Preparation' || phase === 'Launch')))
        result.assigned += quantity;
      else if (mission.status === 'Active' && phase && airborne.has(phase)) result.airborne += quantity;
      else result.awaitingRecovery += quantity;
    }
    if (result.operational !== undefined) result.available = Math.max(0, result.operational - result.assigned - result.airborne - result.awaitingRecovery);
    return result;
  });
}

/**
 * Allocation conflicts: at no instant may the reserving missions use more aircraft of a type from a unit than the unit
 * has operational. Returns one message per conflicting unit and type involving `missionId` (or all when omitted).
 */
export function allocationConflicts(records: MilitaryRecord[], missions: AirMission[], ends: Map<string, string>, missionId?: string) {
  const units = new Map(records.filter((item): item is Squadron => item.kind === 'air').map((item) => [item.id, item]));
  const holding = missions.filter(reserves);
  const keys = new Set(holding.flatMap((mission) => mission.allocations.map((item) => item.unitId + '\u0000' + item.templateId)));
  const messages: string[] = [];
  for (const key of keys) {
    const [unitId, templateId] = key.split('\u0000');
    const involved = holding.filter((mission) => mission.allocations.some((item) => item.unitId === unitId && item.templateId === templateId));
    if (missionId && !involved.some((item) => item.id === missionId)) continue;
    const unit = units.get(unitId), row = unit?.aircraft.find((item) => item.templateId === templateId);
    const limit = row?.operational;
    if (limit === undefined) {
      if (unit) messages.push(unit.name + ': operational aircraft of this type are unknown; allocations cannot be verified.');
      continue;
    }
    const edges = involved.flatMap((mission) => {
      const quantity = mission.allocations.filter((item) => item.unitId === unitId && item.templateId === templateId).reduce((sum, item) => sum + item.quantity, 0);
      const [from, to] = reservationWindow(mission, ends.get(mission.id));
      return [{ at: from, delta: quantity, id: mission.id }, { at: to, delta: -quantity, id: mission.id }];
    }).sort((a, b) => a.at - b.at || a.delta - b.delta);
    let used = 0, peak = 0;
    for (const edge of edges) { used += edge.delta; peak = Math.max(peak, used); }
    if (peak > limit) messages.push((unit?.name ?? unitId) + ': overlapping missions need ' + peak + ' aircraft of a type with ' + limit + ' operational.');
  }
  return messages;
}
