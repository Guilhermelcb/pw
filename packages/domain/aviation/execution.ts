import type { Scenario } from '../model.js';
import type { Location } from '../military/positions.js';
import { updateRecords } from '../military/organization.js';
import type { MilitaryRecord } from '../military/schema.js';
import { unitAvailability } from './availability.js';
import { aircraftStrength } from '../military/statistics.js';
import { advanceFlight, flightContext, homeHost, initialFlight, type FlightEvent, type HostPositionAt, type FlightLimits } from './flight.js';
import { loadAviationFuel, type FuelLoad } from './fuel.js';
import { missionSchema, type AirMission } from './schema.js';

const iso = (ms: number) => new Date(ms).toISOString();

export type MissionProgress = {
  missionId: string; name: string; fromStatus: AirMission['status']; status: AirMission['status'];
  fromPhase?: string; phase?: string; startAt: string; endAt: string; fromPosition?: Location; toPosition?: Location;
  flownMeters: number; airborneSeconds: number; litres?: number; events: FlightEvent[]; diagnostics: string[]; launched: boolean; rehosted: string[]; fuelLoad?: FuelLoad['stock']; fuelTracked?: boolean;
};

/**
 * Progress air missions to the campaign time each one may reach. Scheduled missions launch at their departure time;
 * active missions continue from their own flight clock, so no mission receives the same elapsed time twice. Host
 * positions come from `hostAt`, evaluated at the relevant timestamps. A completed ferry of a whole unit rehosts it at its
 * destination; other recoveries away from home remain for administrative adjudication.
 */
export function progressMissions(s: Scenario, until: (mission: AirMission) => number, hostAt: HostPositionAt, limits?: FlightLimits) {
  const results: MissionProgress[] = [], byId = new Map<string, AirMission>();
  let military = s.military;
  const launchAt = (mission: AirMission) => {
    const ctx = flightContext(s, mission);
    const remainingPreparation = mission.flight?.phase === 'Preparation' ? mission.flight.phaseSeconds : 0;
    const remainingLaunch = mission.flight?.phase === 'Launch' ? mission.flight.phaseSeconds : 0;
    const remaining = mission.flight && !['Preparation', 'Launch'].includes(mission.flight.phase) ? 0 :
      mission.flight?.phase === 'Launch' ? ctx.launchSeconds - remainingLaunch : ctx.prepSeconds + ctx.launchSeconds - remainingPreparation;
    return Date.parse(mission.flight?.at ?? mission.departureAt) + remaining * 1000;
  };
  const open = s.aviation.missions.filter((mission) => ['Scheduled', 'Active'].includes(mission.status));
  const launchTimes = new Map(open.map((item) => [item.id, launchAt(item)]));
  const pending = open.sort((a, b) => launchTimes.get(a.id)! - launchTimes.get(b.id)! || a.id.localeCompare(b.id));
  for (const mission of pending) {
    const limit = until(mission), departure = Date.parse(mission.departureAt);
    if (mission.status === 'Scheduled' && departure > limit) continue;
    const ctx = flightContext({ ...s, military }, mission);
    let start = mission.flight;
    if (!start) {
      const origin = hostAt(mission.originId, departure);
      if (!origin) {
        const message = 'Launch impossible: the departure host has no position at the scheduled time.';
        const next = missionSchema.parse({ ...mission, status: 'Interrupted', diagnostics: [message],
          outcome: { kind: 'Unresolved', at: mission.departureAt, message }, revision: crypto.randomUUID(), updatedAt: new Date().toISOString() });
        results.push(summary(mission, next, [], [message], false, [])); byId.set(mission.id, next);
        continue;
      }
      start = initialFlight(mission, origin.position);
    }
    const atStart = Date.parse(start.at);
    const admitsAtBoundary = start.pendingRegionId && limits && limits.regionTime(start.pendingRegionId) >= atStart && limit === atStart;
    if (mission.flight && atStart >= limit && !admitsAtBoundary) continue;
    if (ctx.speed === undefined) {
      const message = 'Launch impossible: aircraft speed is unknown.';
      const next = missionSchema.parse({ ...mission, status: 'Interrupted', flight: start, diagnostics: [message],
        outcome: { kind: 'Unresolved', at: start.at, message }, revision: crypto.randomUUID(), updatedAt: new Date().toISOString() });
      results.push(summary(mission, next, [], [message], false, [])); byId.set(mission.id, next);
      continue;
    }
    let fuelLoad: FuelLoad['stock'];
    const step = advanceFlight({ ...s, military }, ctx, start, limit, hostAt, (id) => homeHost(military.records, id), limits && {
      ...limits,
      load: (at) => {
        const operational = new Map(military.records.filter((item) => item.kind === 'air').map((item) => [item.id, item]));
        const overlapping = s.aviation.missions.map((item) => byId.get(item.id) ?? item).filter((item) =>
          item.id !== mission.id && Date.parse(item.departureAt) <= Date.parse(at)).map((item): AirMission =>
          item.outcome && Date.parse(item.outcome.at) > Date.parse(at) ? { ...item, status: 'Active' } :
            ['Scheduled', 'Validated'].includes(item.status) ? { ...item, status: 'Draft' } : item);
        for (const { unitId, templateId } of mission.allocations) {
          const unit = operational.get(unitId);
          const count = mission.allocations.filter((item) => item.unitId === unitId && item.templateId === templateId).reduce((n, item) => n + item.quantity, 0);
          const available = unit && unitAvailability(unit, overlapping).find((row) => row.templateId === templateId)?.available;
          if (!unit || homeHost(military.records, unitId) !== mission.originId || available === undefined || available < count)
            return { error: 'Launch impossible: the assigned aircraft are unavailable at the departure host.' };
        }
        const load = loadAviationFuel(military, ctx, at);
        military = load.military; fuelLoad = load.stock;
        return load;
      },
    });
    if (mission.flight && JSON.stringify(step.state) === JSON.stringify(mission.flight) && step.status === mission.status) continue;
    let next: AirMission = missionSchema.parse({ ...mission, status: step.status, flight: step.state, outcome: step.outcome ?? mission.outcome,
      diagnostics: [...new Set([...(mission.status === 'Scheduled' ? [] : mission.diagnostics), ...step.diagnostics])], updatedAt: new Date().toISOString(), revision: crypto.randomUUID() });
    const rehosted: string[] = [];
    if (next.status === 'Completed' && next.type === 'Ferry' && next.outcome?.kind === 'Recovered away' && next.outcome.hostId) {
      const units = [...new Set(next.allocations.map((item) => item.unitId))];
      const whole = units.every((unitId) => {
        const unit = military.records.find((item): item is Extract<MilitaryRecord, { kind: 'air' }> => item.id === unitId && item.kind === 'air');
        const present = unit && aircraftStrength(unit).present;
        const total = present?.value ?? present?.detailed;
        return total !== undefined && total === next.allocations.filter((item) => item.unitId === unitId).reduce((sum, item) => sum + item.quantity, 0);
      });
      if (whole) {
        try {
          military = updateRecords(military, new Map(units.map((unitId) => [unitId, { position: { mode: 'hosted', hostId: next.outcome!.hostId } }])));
          rehosted.push(...units);
          next = { ...next, outcome: { ...next.outcome!, resolution: { action: 'Unit rehosted', hostId: next.outcome!.hostId, reason: 'Ferry of the whole unit completed.', at: next.outcome!.at } } };
        } catch (failure) {
          const message = 'Recovery was recorded. Rehosting requires review. ' + (failure instanceof Error ? failure.message : String(failure));
          next = { ...next, diagnostics: [...next.diagnostics, message] };
          step.diagnostics.push(message);
        }
      }
    }
    const tracked = next.flight?.fuel;
    const remaining = tracked?.allocations.reduce((sum, row) => sum + row.remainingLitres, 0);
    const initialFuel = start.fuel?.allocations.reduce((sum, row) => sum + row.remainingLitres, 0) ?? fuelLoad?.loaded;
    const burned = remaining !== undefined && initialFuel !== undefined ? Math.max(0, initialFuel - remaining) : step.litres;
    results.push({ ...summary(mission, next, step.events, step.diagnostics, step.events.some((item) => item.phase === 'Outbound'), rehosted, burned),
      fuelLoad, fuelTracked: !!tracked });
    byId.set(mission.id, next);
  }
  return { scenario: byId.size ? { ...s, aviation: {
    ...s.aviation, missions: s.aviation.missions.map((item) => byId.get(item.id) ?? item), revision: crypto.randomUUID(),
  }, military } : s, results };
}

function summary(before: AirMission, after: AirMission, events: FlightEvent[], diagnostics: string[], launched: boolean, rehosted: string[], litres?: number): MissionProgress {
  return { missionId: after.id, name: after.name, fromStatus: before.status, status: after.status, fromPhase: before.flight?.phase, phase: after.flight?.phase,
    startAt: before.flight?.at ?? before.departureAt, endAt: after.flight?.at ?? before.departureAt, fromPosition: before.flight?.position, toPosition: after.flight?.position,
    flownMeters: (after.flight?.flownMeters ?? 0) - (before.flight?.flownMeters ?? 0), airborneSeconds: (after.flight?.airborneSeconds ?? 0) - (before.flight?.airborneSeconds ?? 0),
    litres, events, diagnostics, launched, rehosted };
}

/** Current map position of a mission's aircraft: the flight while launched, otherwise undefined (they are with their unit). */
export const missionPosition = (mission: AirMission) =>
  (mission.status === 'Active' || mission.status === 'Interrupted') && mission.flight?.launchPosition && mission.flight.phase !== 'Complete' ? mission.flight.position : undefined;

export const missionClock = (mission: AirMission) => mission.flight?.at ?? iso(Date.parse(mission.departureAt));
