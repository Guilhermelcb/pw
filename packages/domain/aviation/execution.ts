import type { Scenario } from '../model.js';
import type { Location } from '../military/positions.js';
import { updateRecords } from '../military/organization.js';
import type { MilitaryRecord } from '../military/schema.js';
import { aircraftStrength } from '../military/statistics.js';
import { advanceFlight, flightContext, homeHost, initialFlight, type FlightEvent, type HostPositionAt } from './flight.js';
import { missionSchema, type AirMission } from './schema.js';

const iso = (ms: number) => new Date(ms).toISOString();

export type MissionProgress = {
  missionId: string; name: string; fromStatus: AirMission['status']; status: AirMission['status'];
  fromPhase?: string; phase?: string; startAt: string; endAt: string; fromPosition?: Location; toPosition?: Location;
  flownMeters: number; airborneSeconds: number; litres?: number; events: FlightEvent[]; diagnostics: string[]; launched: boolean; rehosted: string[];
};

/**
 * Progress air missions to the campaign time each one may reach. Scheduled missions launch at their departure time;
 * active missions continue from their own flight clock, so no mission receives the same elapsed time twice. Host
 * positions come from `hostAt`, evaluated at the relevant timestamps. A completed ferry of a whole unit rehosts it at its
 * destination; other recoveries away from home remain for administrative adjudication.
 */
export function progressMissions(s: Scenario, until: (mission: AirMission) => number, hostAt: HostPositionAt) {
  const results: MissionProgress[] = [];
  let records = s.military.records;
  const missions = s.aviation.missions.map((mission) => {
    if (mission.status !== 'Scheduled' && mission.status !== 'Active') return mission;
    const limit = until(mission), departure = Date.parse(mission.departureAt);
    if (mission.status === 'Scheduled' && departure >= limit) return mission;
    const ctx = flightContext({ ...s, military: { ...s.military, records } }, mission);
    let start = mission.flight;
    if (!start) {
      const origin = hostAt(mission.originId, departure);
      if (!origin) {
        results.push(summary(mission, mission, [], ['Launch impossible: the departure host is unavailable.'], false, []));
        return { ...mission, status: 'Interrupted' as const, diagnostics: ['Launch impossible: the departure host is unavailable.'],
          outcome: { kind: 'Unresolved' as const, at: mission.departureAt, message: 'Launch impossible: the departure host is unavailable.' } };
      }
      start = initialFlight(mission, origin.position);
    }
    if (Date.parse(start.at) >= limit) return mission;
    if (ctx.speed === undefined) return mission;
    const step = advanceFlight(s, ctx, start, limit, hostAt, (id) => homeHost(records, id));
    let next: AirMission = missionSchema.parse({ ...mission, status: step.status, flight: step.state, outcome: step.outcome ?? mission.outcome,
      diagnostics: [...new Set([...(mission.status === 'Scheduled' ? [] : mission.diagnostics), ...step.diagnostics])], updatedAt: new Date().toISOString(), revision: crypto.randomUUID() });
    const rehosted: string[] = [];
    if (next.status === 'Completed' && next.type === 'Ferry' && next.outcome?.kind === 'Recovered away' && next.outcome.hostId) {
      const units = [...new Set(next.allocations.map((item) => item.unitId))];
      const whole = units.every((unitId) => {
        const unit = records.find((item): item is Extract<MilitaryRecord, { kind: 'air' }> => item.id === unitId && item.kind === 'air');
        const present = unit && aircraftStrength(unit).present;
        const total = present?.value ?? present?.detailed;
        return total !== undefined && total === next.allocations.filter((item) => item.unitId === unitId).reduce((sum, item) => sum + item.quantity, 0);
      });
      if (whole) {
        records = updateRecords({ ...s.military, records }, new Map(units.map((unitId) => [unitId, { position: { mode: 'hosted', hostId: next.outcome!.hostId } }]))).records;
        rehosted.push(...units);
        next = { ...next, outcome: { ...next.outcome!, resolution: { action: 'Unit rehosted', hostId: next.outcome!.hostId, reason: 'Ferry of the whole unit completed.', at: next.outcome!.at } } };
      }
    }
    results.push(summary(mission, next, step.events, step.diagnostics, !mission.flight, rehosted, step.litres));
    return next;
  });
  const changed = results.length > 0;
  return {
    scenario: changed ? { ...s, aviation: { missions, revision: crypto.randomUUID() }, military: records === s.military.records ? s.military : { ...s.military, records } } : s,
    results,
  };
}

function summary(before: AirMission, after: AirMission, events: FlightEvent[], diagnostics: string[], launched: boolean, rehosted: string[], litres?: number): MissionProgress {
  return { missionId: after.id, name: after.name, fromStatus: before.status, status: after.status, fromPhase: before.flight?.phase, phase: after.flight?.phase,
    startAt: before.flight?.at ?? before.departureAt, endAt: after.flight?.at ?? before.departureAt, fromPosition: before.flight?.position, toPosition: after.flight?.position,
    flownMeters: (after.flight?.flownMeters ?? 0) - (before.flight?.flownMeters ?? 0), airborneSeconds: (after.flight?.airborneSeconds ?? 0) - (before.flight?.airborneSeconds ?? 0),
    litres, events, diagnostics, launched, rehosted };
}

/** Current map position of a mission's aircraft: the flight while launched, otherwise undefined (they are with their unit). */
export const missionPosition = (mission: AirMission) =>
  (mission.status === 'Active' || mission.status === 'Interrupted') && mission.flight && mission.flight.phase !== 'Complete' ? mission.flight.position : undefined;

export const missionClock = (mission: AirMission) => mission.flight?.at ?? iso(Date.parse(mission.departureAt));
