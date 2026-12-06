import { asEntity, resourceIds, resourceState } from '../resources/catalog.js';
import type { Scenario } from '../model.js';
import { applyOffset, geographicOffset, resolvePoses, type Location } from '../military/positions.js';
import type { MilitaryRecord } from '../military/schema.js';
import { effectiveShip } from '../military/operations.js';
import { interpolate, metresBetween, pointAt } from '../movement/geometry.js';
import { latestAssessment } from '../movement/execution.js';
import { openExecution } from '../movement/orders.js';
import { executionClock, physicalRoot, subjectTime } from '../campaign/clocks.js';
import { aviationHost, fuelRate, hostEligibility, knotsToMps, performance, type Performance, type Value } from './characteristics.js';
import { stationMissions, type AirMission, type FlightPhase, type FlightState, type MissionOutcome } from './schema.js';

const iso = (ms: number) => new Date(ms).toISOString();
const second = 1000;
/** Pursuit steps toward a moving recovery host are aligned to this absolute grid, so partial advances agree. */
export const pursuitStepSeconds = 300;
/** Aircraft within this distance of their recovery host's actual position begin recovery. */
export const recoveryToleranceMeters = 2000;
/** Planning horizon: a plan that has not completed after this long is reported as unbounded. */
const horizonSeconds = 14 * 86400;

type FlightScenario = Pick<Scenario, 'military' | 'orders' | 'executions' | 'assessments' | 'campaign' | 'features'>;
export type HostFix = { position: Location; basis: 'Fixed' | 'Current' | 'Movement order estimate' | 'Scheduled departure estimate' | 'Simulated' };
/** Position of a launch or recovery host at a campaign time, or undefined when the host no longer exists. */
export type HostPositionAt = (hostId: string, at: number) => HostFix | undefined;

/**
 * Estimated position of an airfield or carrier at a campaign time from the committed scenario. Installations are fixed.
 * A ship follows its physical root: an active movement order is extrapolated along its route at the assessed average
 * speed, and a scheduled departure starts that extrapolation at its departure time. Without an order the ship stays.
 */
export function estimatedHostPosition(s: FlightScenario, hostId: string, at: number): HostFix | undefined {
  const records = s.military.records, poses = resolvePoses(records);
  const host = records.find((item) => item.id === hostId), pose = poses.get(hostId);
  if (!host || !pose) return undefined;
  if (host.kind === 'installation') return { position: pose.coordinates, basis: 'Fixed' };
  const rootId = physicalRoot(records, hostId) ?? hostId, root = poses.get(rootId);
  if (!root) return { position: pose.coordinates, basis: 'Current' };
  const shift = (point: Location): Location => {
    const offset = geographicOffset(root.coordinates, pose.coordinates);
    return applyOffset(point, offset.east, offset.north);
  };
  // Speed of the root along its order: the assessed average, else the formation or ship cruising speed.
  const rootRecord = records.find((item) => item.id === rootId);
  const shipCruise = (ship: MilitaryRecord) => ship.kind === 'ship' ? effectiveShip(ship, records.find((item) => item.id === ship.templateId)).cruisingKnots : undefined;
  const members = records.filter((item) => item.kind === 'ship' && physicalRoot(records, item.id) === rootId).map(shipCruise);
  const cruising = rootRecord?.kind === 'naval' ? rootRecord.aggregateCruisingKnots ??
      (members.length && members.every((value) => value !== undefined) ? Math.min(...members as number[]) : undefined)
    : rootRecord ? shipCruise(rootRecord) : undefined;
  const along = (orderId: string, fromDistance: number, fromTime: number) => {
    const order = s.orders.find((item) => item.id === orderId), assessment = latestAssessment(s, orderId);
    const seconds = assessment?.summary.movingSeconds, total = assessment?.summary.totalMeters;
    const mps = seconds && total ? total / seconds : cruising ? cruising * knotsToMps : undefined;
    if (!order || !mps) return undefined;
    const point = pointAt(order, fromDistance + mps * Math.max(0, at - fromTime) / second);
    return point && shift(point);
  };
  const execution = s.executions.find((item) => item.subjectId === rootId && item.status === 'Active');
  if (execution) {
    const clock = executionClock(execution) ?? Date.parse(subjectTime(s, rootId));
    const point = at > clock ? along(execution.orderId, execution.distanceMeters, clock) : undefined;
    return point ? { position: point, basis: 'Movement order estimate' } : { position: pose.coordinates, basis: 'Current' };
  }
  if (!s.executions.some((item) => item.subjectId === rootId && openExecution(item.status))) {
    const schedule = s.campaign.schedules.filter((item) => item.subjectId === rootId && item.status === 'Scheduled')
      .sort((a, b) => a.departureAt.localeCompare(b.departureAt))[0];
    if (schedule && Date.parse(schedule.departureAt) < at) {
      const point = along(schedule.orderId, 0, Date.parse(schedule.departureAt));
      if (point) return { position: point, basis: 'Scheduled departure estimate' };
    }
  }
  return { position: pose.coordinates, basis: 'Current' };
}

/** Group performance of all aircraft types in a mission: the most restrictive known value, or unknown if any is unknown. */
export function missionPerformance(records: MilitaryRecord[], mission: Pick<AirMission, 'allocations' | 'profile' | 'fuelConfiguration'>) {
  const index = new Map(records.map((item) => [item.id, item]));
  const types = [...new Set(mission.allocations.map((item) => item.templateId))].map((id) => index.get(id))
    .filter((item): item is Extract<MilitaryRecord, { kind: 'aircraft-type' }> => item?.kind === 'aircraft-type');
  const perfs = types.map((type) => performance(type, mission.profile, mission.fuelConfiguration ?? 'Internal'));
  const least = (key: keyof Performance): Value => {
    const values = perfs.map((item) => item[key] as Value);
    if (!values.length || values.some((item) => item.value === undefined)) return { provisional: false };
    const min = values.reduce((a, b) => (b.value! < a.value! ? b : a));
    return { ...min, provisional: values.some((item) => item.provisional) };
  };
  return { types, perfs, cruisingKnots: least('cruisingKnots'), maximumKnots: least('maximumKnots'), ferryKm: least('ferryKm'), radiusKm: least('radiusKm'),
    enduranceHours: least('enduranceHours'), reserveMinutes: perfs.length && perfs.every((item) => item.reserveMinutes.value === undefined)
      ? { value: 0, provisional: false } as Value : least('reserveMinutes') };
}

/** Fixed timing and geometry of a mission derived from its parameters and the host characteristics. */
export function flightContext(s: FlightScenario, mission: AirMission) {
  const records = s.military.records, index = new Map(records.map((item) => [item.id, item]));
  const group = missionPerformance(records, mission);
  const knots = mission.speedKnots ?? group.cruisingKnots.value;
  const quantity = mission.allocations.reduce((sum, item) => sum + item.quantity, 0);
  const origin = aviationHost(index.get(mission.originId), index);
  const rate = (perHour: number | undefined) => perHour ? Math.ceil(quantity / perHour * 3600) : 0;
  const ferry = mission.type === 'Ferry';
  const endurance = group.enduranceHours.value !== undefined ? group.enduranceHours.value * 3600 : undefined;
  const reserve = (group.reserveMinutes.value ?? 0) * 60;
  return {
    mission, group, knots, speed: knots !== undefined ? knots * knotsToMps : undefined, quantity, ferry,
    prepSeconds: (mission.preparationMinutes ?? 0) * 60,
    launchSeconds: rate(origin?.launchPerHour),
    launchRateKnown: !!origin?.launchPerHour,
    stationSeconds: !ferry && stationMissions.has(mission.type) ? (mission.timeOnStationMinutes ?? 0) * 60 : 0,
    /** Airborne time available before recovery; the planned reserve is held back. */
    enduranceSeconds: endurance !== undefined ? Math.max(0, endurance - reserve) : undefined,
    reserveSeconds: reserve,
    recoverySeconds: (hostId: string) => rate(aviationHost(index.get(hostId), index)?.recoveryPerHour),
  };
}
export type FlightContext = ReturnType<typeof flightContext>;

export type FlightEvent = { at: string; phase: FlightPhase; message: string; position: Location; flownMeters: number };
export type FlightStep = {
  state: FlightState; status: AirMission['status']; outcome?: MissionOutcome; events: FlightEvent[]; diagnostics: string[];
  /** Fuel burned by all mission aircraft in this step, when characteristics allow. */
  litres?: number;
};

const gridEnd = (t: number) => (Math.floor(t / (pursuitStepSeconds * second)) + 1) * pursuitStepSeconds * second;

/** Initial flight state at departure (preparation at the origin). */
export function initialFlight(mission: AirMission, origin: Location): FlightState {
  return { phase: 'Preparation', at: mission.departureAt, position: origin, leg: 0, phaseSeconds: 0, flownMeters: 0, airborneSeconds: 0, track: [] };
}

/**
 * Advance one launched mission from its flight state to `until`. Deterministic: advancing to T in one call or in several
 * partial calls gives the same state. Host positions come from `hostAt` at timestamps no later than the simulated time,
 * so a carrier's movement and its aircraft's flight stay consistent. Endurance is enforced; nothing is destroyed: a
 * flight that cannot recover is interrupted and left for administrative adjudication.
 */
export type FlightLimits = {
  regionAt: (point: Location) => string;
  regionTime: (id: string) => number;
  crossing: (from: Location, to: Location, regionId: string) => { at: number; regionId: string } | undefined;
  load?: (at: string) => { fuel?: FlightState['fuel']; warning?: string; error?: string };
};

export function advanceFlight(s: FlightScenario, ctx: FlightContext, start: FlightState, until: number, hostAt: HostPositionAt,
  homeHostOf: (unitId: string) => string | undefined, limits?: FlightLimits): FlightStep {
  const mission = ctx.mission, records = s.military.records, index = new Map(records.map((item) => [item.id, item]));
  let state: FlightState = { ...start, track: [...start.track] };
  let t = Date.parse(state.at);
  let admitted = false;
  if (limits) {
    state.regionId ??= limits.regionAt(state.position);
    if (state.pendingRegionId && limits.regionTime(state.pendingRegionId) >= t) {
      state.regionId = state.pendingRegionId;
      state.pendingRegionId = undefined;
      admitted = true;
    }
  }
  const windowEnd = () => Math.min(until, limits && state.regionId ? limits.regionTime(state.regionId) : Infinity);
  const fuelSeconds = () => state.fuel ? Math.min(...state.fuel.allocations.map((row) =>
    row.litresPerHour > 0 ? row.remainingLitres / row.litresPerHour * 3600 : Infinity)) : Infinity;
  const exhaustion = (other: string) => fuelSeconds() <= 1e-6 ? 'Allocated aviation fuel exhausted.' : other;
  const events: FlightEvent[] = [], diagnostics: string[] = [];
  let status: AirMission['status'] = 'Active', outcome: MissionOutcome | undefined;
  let airborneTotal = 0;
  const note = (phase: FlightPhase, message: string) => events.push({ at: iso(t), phase, message, position: state.position, flownMeters: state.flownMeters });
  if (admitted) note(state.phase, 'Flight entered a synchronized campaign region.');
  const enter = (phase: FlightPhase, message: string) => { state = { ...state, phase, phaseSeconds: 0, aim: undefined }; note(phase, message); };
  const interrupt = (message: string) => {
    status = 'Interrupted';
    outcome = { kind: 'Unresolved', at: iso(t), message };
    diagnostics.push(message);
    note(state.phase, message);
  };
  const record = (point: Location) => {
    const last = state.track.at(-1);
    if (!last || metresBetween(last, point) > 1) state.track.push(point);
    if (state.track.length > 400) state.track = [state.track[0], ...state.track.slice(-399)];
  };
  const fly = (target: Location, budget: number) => {
    const distance = metresBetween(state.position, target), reach = ctx.speed! * budget;
    const boundary = limits && state.regionId ? limits.crossing(state.position, target, state.regionId) : undefined;
    const moved = Math.min(distance, reach, boundary?.at ?? Infinity);
    const used = moved / ctx.speed!;
    state = { ...state, position: moved >= distance ? target : interpolate(state.position, target, moved / distance), flownMeters: state.flownMeters + moved };
    return { used, arrived: moved >= distance - 1e-6, nextRegion: boundary && moved >= boundary.at - 1e-6 ? boundary.regionId : undefined };
  };
  const budget = (inAir: boolean) => Math.min((windowEnd() - t) / second,
    inAir ? Math.min(fuelSeconds(), ctx.enduranceSeconds === undefined ? Infinity : Math.max(0, ctx.enduranceSeconds - state.airborneSeconds)) : Infinity);
  const spend = (duration: number, inAir: boolean) => {
    t += duration * second;
    if (!inAir) return;
    airborneTotal += duration;
    state = { ...state, airborneSeconds: state.airborneSeconds + duration,
      fuel: state.fuel && { ...state.fuel, allocations: state.fuel.allocations.map((row) => ({
        ...row, remainingLitres: Math.max(0, row.remainingLitres - row.litresPerHour * duration / 3600),
      })) } };
  };
  const transfer = (region: string | undefined) => {
    if (!region || !limits) return;
    if (limits.regionTime(region) + 0.000001 >= t) {
      state = { ...state, regionId: region, pendingRegionId: undefined };
      note(state.phase, 'Flight entered a synchronized campaign region.');
    } else {
      state = { ...state, pendingRegionId: region };
      diagnostics.push('Flight held at the regional boundary until the destination clock reaches its arrival time.');
      note(state.phase, diagnostics.at(-1)!);
    }
  };
  const usable = (hostId: string | undefined) => {
    if (!hostId) return 'No recovery host is set.';
    const host = index.get(hostId);
    if (!host || !hostAt(hostId, t)) return 'The recovery host is unavailable.';
    for (const type of ctx.group.types) {
      const check = hostEligibility(host, type, index, 'recovery');
      if (check.errors.length) return check.errors.join(' ');
    }
    return undefined;
  };
  const reachable = (hostId: string) => {
    const available = Math.min(fuelSeconds(), (ctx.enduranceSeconds ?? Infinity) - state.airborneSeconds);
    const fix = hostAt(hostId, t)!;
    return metresBetween(state.position, fix.position) / ctx.speed! <= available + 1e-6;
  };
  /** Choose the recovery host on entering the approach: the planned host, else the alternate. */
  const chooseRecovery = () => {
    const problems: string[] = [];
    for (const [hostId, label] of [[mission.recoveryId, 'Planned recovery'], [mission.alternateRecoveryId, 'Alternate recovery']] as const) {
      if (!hostId) continue;
      const name = index.get(hostId)?.name ?? hostId;
      const problem = usable(hostId) ?? (reachable(hostId) ? undefined : name + ' cannot be reached within the remaining endurance.');
      if (!problem) {
        if (label === 'Alternate recovery') diagnostics.push('Diverted to the alternate recovery ' + name + ': ' + problems.join(' '));
        return hostId;
      }
      problems.push(label + ': ' + problem);
    }
    interrupt('No reachable recovery host. ' + problems.join(' ') + ' Revise the recovery instructions or select an alternate.');
    return undefined;
  };
  const approach = (phase: FlightPhase) => {
    if (!state.recoveryHostId) {
      const chosen = chooseRecovery();
      if (!chosen) return false;
      state = { ...state, recoveryHostId: chosen };
      note(phase, 'Recovery at ' + (index.get(chosen)?.name ?? chosen) + '.');
    }
    const hostId = state.recoveryHostId!;
    const fix = hostAt(hostId, t);
    if (!fix) { interrupt('The recovery host ' + hostId + ' is no longer available.'); return false; }
    if (metresBetween(state.position, fix.position) <= recoveryToleranceMeters) {
      const closed = usable(hostId);
      if (closed) {
        diagnostics.push(closed);
        state = { ...state, recoveryHostId: undefined };
        if (hostId === mission.alternateRecoveryId || !mission.alternateRecoveryId) { interrupt('Recovery refused at arrival: ' + closed); return false; }
        return true;
      }
      state = { ...state, position: fix.position };
      enter('Recovery', 'Recovering aboard or at ' + (index.get(hostId)?.name ?? hostId) + '.');
      return true;
    }
    const left = budget(true);
    if (left <= 1e-9) {
      if (t < windowEnd()) interrupt(exhaustion('Endurance exhausted before recovery at ' + (index.get(hostId)?.name ?? hostId) + '.'));
      return false;
    }
    if (!state.aim || Date.parse(state.aim.until) <= t || metresBetween(state.position, state.aim.position) < 1e-3)
      state = { ...state, aim: { position: fix.position, until: iso(gridEnd(t)) } };
    const step = Math.min(left, (Date.parse(state.aim!.until) - t) / second);
    const { used, arrived, nextRegion } = fly(state.aim!.position, step);
    spend(arrived || nextRegion ? used : step, true);
    transfer(nextRegion);
    record(state.position);
    if (arrived) state = { ...state, aim: undefined };
    return true;
  };

  let guard = 0;
  for (; guard < 20000 && t < windowEnd() && status === 'Active' && !state.pendingRegionId; guard++) {
    if (state.phase === 'Preparation') {
      const left = ctx.prepSeconds - state.phaseSeconds, use = Math.min(left, (windowEnd() - t) / second);
      t += use * second; state = { ...state, phaseSeconds: state.phaseSeconds + use };
      if (state.phaseSeconds < ctx.prepSeconds - 1e-9) break;
      const origin = index.get(mission.originId), fix = hostAt(mission.originId, t);
      const problems = ctx.group.types.flatMap((type) => hostEligibility(origin, type, index, 'launch').errors);
      if (!fix || problems.length) { interrupt('Launch impossible: ' + (problems.join(' ') || 'the origin is unavailable.')); break; }
      state = { ...state, position: fix.position };
      enter('Launch', 'Launching ' + ctx.quantity + ' aircraft from ' + (origin?.name ?? mission.originId) + '.');
      continue;
    }
    if (state.phase === 'Launch') {
      const left = ctx.launchSeconds - state.phaseSeconds, use = Math.min(left, (windowEnd() - t) / second);
      t += use * second; state = { ...state, phaseSeconds: state.phaseSeconds + use };
      const fix = hostAt(mission.originId, t);
      if (fix) state = { ...state, position: fix.position };
      if (state.phaseSeconds < ctx.launchSeconds - 1e-9) break;
      const load = limits?.load?.(iso(t));
      if (load?.error) { interrupt(load.error); break; }
      if (load?.warning) diagnostics.push(load.warning);
      state = { ...state, launchPosition: state.position, track: [state.position], fuel: load?.fuel ?? state.fuel,
        regionId: limits?.regionAt(state.position) ?? state.regionId };
      enter('Outbound', 'Airborne; outbound flight begins.');
      continue;
    }
    if (state.phase === 'Outbound' && state.leg < mission.waypoints.length) {
      const left = budget(true);
      if (left <= 1e-9) { if (t < windowEnd()) interrupt(exhaustion('Endurance exhausted during the outbound flight.')); break; }
      const { used, arrived, nextRegion } = fly(mission.waypoints[state.leg], left);
      spend(used, true);
      transfer(nextRegion);
      record(state.position);
      if (arrived) state = { ...state, leg: state.leg + 1 };
      continue;
    }
    if (state.phase === 'Outbound') {
      if (ctx.ferry) { if (!approach('Outbound')) break; continue; }
      if (ctx.stationSeconds > 0) enter('On station', 'On station at the operating area.');
      else enter('Return', 'Mission point reached; returning.');
      continue;
    }
    if (state.phase === 'On station') {
      const left = Math.min(ctx.stationSeconds - state.phaseSeconds, budget(true));
      if (left <= 1e-9 && state.phaseSeconds < ctx.stationSeconds - 1e-9) {
        diagnostics.push('Time on station was cut short by endurance.');
        enter('Return', 'Leaving station early: endurance limit.');
        continue;
      }
      spend(left, true);
      state = { ...state, phaseSeconds: state.phaseSeconds + left };
      if (state.phaseSeconds < ctx.stationSeconds - 1e-9) continue;
      enter('Return', 'Time on station complete; returning.');
      continue;
    }
    if (state.phase === 'Return') { if (!approach('Return')) break; continue; }
    if (state.phase === 'Recovery') {
      const hostId = state.recoveryHostId!, total = ctx.recoverySeconds(hostId);
      const use = Math.min(total - state.phaseSeconds, (windowEnd() - t) / second);
      t += use * second; state = { ...state, phaseSeconds: state.phaseSeconds + use };
      const fix = hostAt(hostId, t);
      if (fix) state = { ...state, position: fix.position };
      if (state.phaseSeconds < total - 1e-9) break;
      record(state.position);
      const home = new Set(mission.allocations.map((item) => homeHostOf(item.unitId)));
      const away = !(home.size === 1 && home.has(hostId));
      status = 'Completed';
      outcome = { kind: away ? 'Recovered away' : 'Recovered', hostId, at: iso(t),
        message: (away ? 'Recovered away from the home base at ' : 'Recovered at ') + (index.get(hostId)?.name ?? hostId) + '.' };
      enter('Complete', outcome.message);
      break;
    }
    break;
  }
  if (guard === 20000) interrupt('Flight simulation step limit reached. Review the mission before continuing.');
  state = { ...state, at: iso(Math.max(t, Date.parse(start.at))) };
  const rates = ctx.knots !== undefined ? ctx.group.perfs.map((perf) => fuelRate(perf, ctx.knots!)) : [];
  const litres = rates.length && rates.every((item) => item.litresPerHour !== undefined)
    ? mission.allocations.reduce((sum, item) => {
      const i = ctx.group.perfs.findIndex((perf) => perf.typeId === item.templateId);
      return sum + (rates[i]?.litresPerHour ?? 0) * item.quantity;
    }, 0) * airborneTotal / 3600 : undefined;
  return { state, status, outcome, events, diagnostics, litres };
}

export type PlannedPhase = { phase: FlightPhase; start: string; end: string; distanceMeters: number; from: Location; to: Location };
export type Check = { code: string; severity: 'error' | 'warning' | 'info'; message: string };

/** Physical home base of an aviation unit (its hosted position), if any. */
export const homeHost = (records: MilitaryRecord[], unitId: string) => {
  const unit = records.find((item) => item.id === unitId);
  return unit?.kind === 'air' && unit.position.mode === 'hosted' ? unit.position.hostId : undefined;
};

/**
 * Plan a mission: run the flight engine from its departure with host positions estimated from committed movement
 * orders. The result gives phases, distances, durations, the estimated recovery position and range checks.
 */
export function planMission(s: FlightScenario, mission: AirMission, hostAt: HostPositionAt = (id, at) => estimatedHostPosition(s, id, at)) {
  const ctx = flightContext(s, mission);
  const records = s.military.records, index = new Map(records.map((item) => [item.id, item]));
  const checks: Check[] = [];
  const add = (severity: Check['severity'], code: string, message: string) => checks.push({ severity, code, message });
  const departure = Date.parse(mission.departureAt);
  const origin = hostAt(mission.originId, departure);
  // Structural checks.
  if (!origin) add('error', 'origin', 'Select an existing airbase or carrier as the departure host.');
  if (!index.get(mission.recoveryId)) add('error', 'recovery', 'Select an existing recovery airbase or carrier.');
  if (mission.alternateRecoveryId && !index.get(mission.alternateRecoveryId)) add('error', 'alternate', 'The alternate recovery host is unavailable.');
  if (!mission.waypoints.length && mission.type !== 'Ferry') add('error', 'waypoints', 'Add a destination or operating-area waypoint.');
  if (ctx.speed === undefined) add('error', 'speed', 'Enter a mission speed: the cruise speed of the aircraft is unknown.');
  else if (ctx.group.maximumKnots.value !== undefined && ctx.knots! > ctx.group.maximumKnots.value + 1e-9)
    add('error', 'speed', 'Mission speed ' + ctx.knots + ' kn exceeds the maximum of ' + ctx.group.maximumKnots.value + ' kn.');
  if (ctx.group.types.length !== new Set(mission.allocations.map((item) => item.templateId)).size)
    add('error', 'types', 'Every allocation needs an aircraft type.');
  for (const allocation of mission.allocations) {
    const unit = index.get(allocation.unitId);
    if (unit?.kind !== 'air') { add('error', 'unit', 'Allocation unit ' + allocation.unitId + ' is not an aviation unit.'); continue; }
    if (homeHost(records, unit.id) !== mission.originId)
      add('error', 'based', unit.name + ' is not based at the departure host.');
    if (!unit.aircraft.some((row) => row.templateId === allocation.templateId))
      add('error', 'type', unit.name + ' has no aircraft of the allocated type.');
  }
  for (const [hostId, use] of [[mission.originId, 'launch'], [mission.recoveryId, 'recovery'], [mission.alternateRecoveryId, 'recovery']] as const) {
    if (!hostId || !index.get(hostId)) continue;
    const label = hostId === mission.alternateRecoveryId && use === 'recovery' && hostId !== mission.recoveryId ? 'Alternate: ' : '';
    // A closed or unsuitable planned recovery is a warning when an alternate is set: the flight diverts if it must.
    const soft = !!label || (use === 'recovery' && hostId === mission.recoveryId && !!mission.alternateRecoveryId && hostId !== mission.originId);
    for (const type of ctx.group.types.length ? ctx.group.types : [undefined]) {
      const result = hostEligibility(index.get(hostId), type, index, use);
      for (const message of result.errors) add(soft ? 'warning' : 'error', 'host', label + message);
      for (const message of result.warnings) add('warning', 'host', label + message);
    }
  }
  if (!ctx.launchRateKnown) add('info', 'launch', 'Launch rate unknown at the departure host: launch time is not modeled.');
  const blocked = checks.some((item) => item.severity === 'error' && ['origin', 'speed', 'waypoints', 'types', 'recovery'].includes(item.code));
  const phases: PlannedPhase[] = [];
  let step: FlightStep | undefined;
  if (!blocked && origin) {
    step = advanceFlight(s, ctx, initialFlight(mission, origin.position), departure + horizonSeconds * second, hostAt, (id) => homeHost(records, id));
    const marks = [{ phase: 'Preparation' as FlightPhase, at: mission.departureAt, position: origin.position, flownMeters: 0 },
      ...step.events.filter((event, i, all) => event.phase !== (all[i - 1]?.phase ?? 'Preparation'))];
    for (let i = 0; i < marks.length && marks[i].phase !== 'Complete'; i++) {
      const next = marks[i + 1] ?? { at: step.state.at, position: step.state.position, flownMeters: step.state.flownMeters };
      phases.push({ phase: marks[i].phase, start: marks[i].at, end: next.at, distanceMeters: next.flownMeters - marks[i].flownMeters,
        from: marks[i].position, to: next.position });
    }
  }
  const departureHost = asEntity(index.get(mission.originId));
  const stock = departureHost && resourceState(departureHost, resourceIds.aviationFuel, index, s.military.settings);
  if (departureHost && stock?.quantity === undefined)
    add('info', 'fuel-stock', 'Aviation fuel stock is unknown or untracked at ' + departureHost.name + '.');
  if (stock?.quantity !== undefined && stock.unit === 'L' && step?.litres !== undefined && stock.quantity - stock.reserve < step.litres)
    add('warning', 'fuel-stock', 'Departure stock above its reserve is below the estimated flight fuel. The mission may stop early.');
  const track = step?.state.track ?? [];
  const totalMeters = step?.state.flownMeters ?? 0;
  const launch = step?.state.launchPosition ?? origin?.position;
  const farthest = launch ? Math.max(0, ...track.map((point) => metresBetween(launch, point)), ...mission.waypoints.map((point) => metresBetween(launch, point))) : 0;
  const airborneSeconds = step?.state.airborneSeconds ?? 0;
  const recoveryHostId = step?.outcome?.hostId ?? step?.state.recoveryHostId;
  const end = step?.state.at ?? mission.departureAt;
  const recovery = recoveryHostId ? { hostId: recoveryHostId, position: step!.state.position, at: step!.outcome?.at ?? end,
    basis: hostAt(recoveryHostId, Date.parse(end))?.basis, alternate: recoveryHostId !== mission.recoveryId } : undefined;
  if (step) {
    for (const message of step.diagnostics) add(step.status === 'Interrupted' ? 'error' : 'warning', 'flight', message);
    if (step.status === 'Active') add('error', 'horizon', 'The mission does not complete within ' + horizonSeconds / 86400 + ' days.');
  }
  // Range and endurance: each characteristic is checked on its own terms.
  const g = ctx.group, km = (metres: number) => Math.round(metres / 100) / 10;
  const external = mission.fuelConfiguration === 'External';
  const unverified = (what: string) => add('warning', 'unverified', what + (external ? ' with external fuel' : '') + ' is unknown for the allocated aircraft; this limit is unverified.');
  if (external) for (const perf of g.perfs) {
    if (perf.externalFuelLitres.value === undefined && !perf.externalFuelConfiguration)
      add('warning', 'unverified', perf.name + ' has no documented external fuel configuration.');
    else add('info', 'fuel-configuration', perf.name + ' with external fuel' + (perf.externalFuelConfiguration ? ' (' + perf.externalFuelConfiguration + ')' : '') +
      ': ' + (perf.fuelCapacityLitres.value !== undefined ? perf.fuelCapacityLitres.value + ' L in total' : 'total fuel unknown') + '.');
  }
  if (step) {
    if (ctx.ferry) {
      if (g.ferryKm.value === undefined) unverified('Ferry range');
      else if (totalMeters / 1000 > g.ferryKm.value + 1e-6) add('error', 'ferry', 'Ferry distance ' + km(totalMeters) + ' km exceeds the ' +
        (g.ferryKm.source === 'External fuel' ? 'external-fuel range' : 'ferry range') + ' of ' + g.ferryKm.value + ' km.');
    } else {
      if (g.radiusKm.value === undefined) unverified('Combat radius' + (mission.profile ? ' for profile ' + mission.profile : ''));
      else if (farthest / 1000 > g.radiusKm.value + 1e-6) add('error', 'radius', 'The farthest point is ' + km(farthest) + ' km from the launch point, beyond the ' +
        (g.radiusKm.source === 'Profile' ? 'profile' : g.radiusKm.source === 'External fuel' ? 'external-fuel combat' : 'combat') + ' radius of ' + g.radiusKm.value + ' km.');
    }
    if (g.enduranceHours.value === undefined) unverified('Endurance');
    else {
      const needed = airborneSeconds + ctx.reserveSeconds, available = g.enduranceHours.value * 3600;
      if (step.status === 'Interrupted' || needed > available + 1) add('error', 'endurance', 'The flight needs ' + (needed / 3600).toFixed(2) + ' h including reserve; endurance is ' + available / 3600 + ' h.');
    }
    const fuel = ctx.knots !== undefined ? g.perfs.map((perf) => ({ perf, rate: fuelRate(perf, ctx.knots!) })) : [];
    for (const { perf, rate } of fuel) {
      if (rate.litresPerHour === undefined || perf.fuelCapacityLitres.value === undefined) continue;
      const needed = rate.litresPerHour * (airborneSeconds + ctx.reserveSeconds) / 3600;
      if (needed > perf.fuelCapacityLitres.value + 1e-6)
        add('error', 'fuel', perf.name + ' needs ' + Math.round(needed) + ' L per aircraft including reserve; ' + (external ? 'internal and external fuel total ' : 'internal fuel capacity is ') +
          perf.fuelCapacityLitres.value + ' L.');
    }
    const labels: Record<string, string> = { cruisingKnots: 'cruise speed', maximumKnots: 'maximum speed', ferryKm: 'ferry range', radiusKm: 'radius',
      enduranceHours: 'endurance', reserveMinutes: 'reserve', fuelCapacityLitres: 'fuel capacity', internalFuelLitres: 'internal fuel', externalFuelLitres: 'external fuel',
      litresPerHour: 'fuel use', payloadKg: 'payload' };
    const provisional = [...new Set(g.perfs.flatMap((perf) => (Object.entries(perf) as [string, unknown][])
      .filter(([, value]) => value && typeof value === 'object' && (value as Value).provisional && (value as Value).value !== undefined)
      .map(([key]) => perf.name + ' ' + (labels[key] ?? key))))];
    if (provisional.length) add('info', 'provisional', 'Uses provisional values: ' + provisional.join(', ') + '.');
  }
  const feasibility = checks.some((item) => item.severity === 'error') ? 'Infeasible' as const
    : checks.some((item) => item.severity === 'warning' && item.code === 'unverified') ? 'Unverified' as const : 'Feasible' as const;
  return { ctx, phases, checks, feasibility, totalMeters, farthestMeters: farthest, airborneSeconds, endAt: end, track, recovery,
    launchPosition: launch, litres: step?.litres, status: step?.status, outcome: step?.outcome, events: step?.events ?? [] };
}
export type MissionPlan = ReturnType<typeof planMission>;
