import 'fake-indexeddb/auto';
import { beforeAll, describe, expect, it } from 'vitest';
import { newFeature, newLayer, newScenario, parseScenario, type Scenario } from '../../packages/domain/model.js';
import { militaryRecordSchema, recordMetadata, type MilitaryRecord } from '../../packages/domain/military/schema.js';
import { validateMilitary } from '../../packages/domain/military/operations.js';
import { applyOffset, resolvePoses, type Location } from '../../packages/domain/military/positions.js';
import { metresBetween, pointAt } from '../../packages/domain/movement/geometry.js';
import { advanceFlight, flightContext, homeHost, initialFlight, planMission, recoveryToleranceMeters, type HostPositionAt } from '../../packages/domain/aviation/flight.js';
import { fuelRate, hostEligibility, performance } from '../../packages/domain/aviation/characteristics.js';
import { allocationConflicts, unitAvailability } from '../../packages/domain/aviation/availability.js';
import { cancelMission, recallMission, resolveOutcome, reviseRecovery, saveMission, scheduleMission, setAirfieldCondition, validateMission,
  type MissionInput } from '../../packages/domain/aviation/admin.js';
import { progressMissions } from '../../packages/domain/aviation/execution.js';
import { geodesicCircle } from '../../packages/domain/aviation/overlays.js';
import { fixtureProvider } from '../../packages/terrain-data/fixture.js';
import { commitCampaignAdvance, previewCampaignAdvance } from '../../packages/domain/campaign/advance.js';
import { createRegion } from '../../packages/domain/campaign/admin.js';
import { campaignSandbox } from '../../packages/domain/campaign/sandbox.js';
import { branchScenario } from '../../packages/domain/movement/history.js';
import { LocalRepository } from '../../packages/persistence/repository.js';
import type { AirMission } from '../../packages/domain/aviation/schema.js';

const t0 = Date.parse('1941-12-08T00:00:00.000Z');
const at = (hours: number) => new Date(t0 + hours * 3_600_000).toISOString();
const hours = (h: number) => t0 + h * 3_600_000;
const record = (kind: MilitaryRecord['kind'], id: string, fields: object) =>
  militaryRecordSchema.parse({ ...recordMetadata('create'), kind, id, name: 'Fictional ' + id, ...fields });
const fixed = (lon: number, lat: number) => ({ mode: 'independent', coordinates: [lon, lat] });

/** A fictional aviation fixture on the equator: one degree of longitude is about 111.2 km. */
function fixture(extra: { scoutSpecs?: object; fieldCapability?: object } = {}) {
  const s = newScenario('Fictional air test');
  const records = [
    record('aircraft-type', 'scout', { specs: { cruisingKnots: 120, maximumKnots: 180, combatRadiusKm: 300, enduranceHours: 5, ferryKm: 900, carrierCapable: true,
      minimumRunwayMeters: 400, fuelCapacityLitres: 600, fuelProfile: [{ knots: 100, litresPerHour: 80 }, { knots: 140, litresPerHour: 120 }], ...extra.scoutSpecs } }),
    record('aircraft-type', 'heavy', { specs: { cruisingKnots: 150, combatRadiusKm: 800, enduranceHours: 9, carrierCapable: false, minimumRunwayMeters: 1500 } }),
    record('ship-class', 'carrier-class', { specs: { carrierCapable: true, aircraftCapacity: 30, cruisingKnots: 15, launchPerHour: 30, recoveryPerHour: 30 } }),
    record('installation', 'west-field', { position: fixed(0, 0), capabilities: [{ category: 'Airfield', aviation: true, runwayMeters: 1000, aircraftCapacity: 40, ...extra.fieldCapability }] }),
    record('installation', 'east-field', { position: fixed(3, 0), capabilities: [{ category: 'Airfield', aviation: true, runwayMeters: 2000, aircraftCapacity: 40 }] }),
    record('ship', 'carrier', { templateId: 'carrier-class', position: fixed(1, 0) }),
    record('air', 'squadron', { position: { mode: 'hosted', hostId: 'west-field' }, compositionComplete: true,
      aircraft: [{ templateId: 'scout', present: 8, operational: 6, damaged: 1, unavailable: 1 }] }),
    record('air', 'embarked', { position: { mode: 'hosted', hostId: 'carrier' }, compositionComplete: true,
      aircraft: [{ templateId: 'scout', present: 6, operational: 6 }] }),
  ];
  return parseScenario(JSON.parse(JSON.stringify({ ...s, military: { records, capacityPolicy: 'Warn' } })));
}
const input = (fields: Partial<MissionInput> = {}): MissionInput => ({ name: 'Fictional sortie', type: 'Patrol', originId: 'west-field', recoveryId: 'west-field',
  departureAt: at(1), waypoints: [[1, 0]], allocations: [{ unitId: 'squadron', templateId: 'scout', quantity: 2 }], timeOnStationMinutes: 30, ...fields });
function planned(s: Scenario, fields: Partial<MissionInput> = {}) {
  const { scenario, mission } = saveMission(s, input(fields));
  return { s: scenario, mission };
}
/** Carrier steaming east at a fixed speed from a start point, as an explicit host track. */
const steaming = (s: Scenario, start: Location, knots: number, from = t0): HostPositionAt => (hostId, time) => {
  if (hostId !== 'carrier') { const r = s.military.records.find((item) => item.id === hostId); return r && 'position' in r && r.position.mode === 'independent' ? { position: r.position.coordinates, basis: 'Fixed' } : undefined; }
  return { position: applyOffset(start, knots * 1852 / 3600 * Math.max(0, time - from) / 1000, 0), basis: 'Simulated' };
};

describe('aircraft characteristics and eligibility', () => {
  it('interpolates fuel use within the profile and refuses to extrapolate', () => {
    const s = fixture(), type = s.military.records.find((item) => item.id === 'scout')!;
    const perf = performance(type as Extract<MilitaryRecord, { kind: 'aircraft-type' }>);
    expect(fuelRate(perf, 120).litresPerHour).toBeCloseTo(100);
    expect(fuelRate(perf, 140).litresPerHour).toBe(120);
    expect(fuelRate(perf, 160).litresPerHour).toBeUndefined();
    expect(fuelRate(perf, 160).note).toMatch(/outside the recorded fuel profile/);
  });
  it('uses mission profiles without equating ferry range, radius and endurance', () => {
    const s = fixture({ scoutSpecs: { profiles: [{ label: 'Search', radiusKm: 450, provisional: true }], provisional: ['ferryKm'] } });
    const type = s.military.records.find((item) => item.id === 'scout') as Extract<MilitaryRecord, { kind: 'aircraft-type' }>;
    const perf = performance(type, 'Search');
    expect(perf.radiusKm).toEqual({ value: 450, source: 'Profile', provisional: true });
    expect(perf.ferryKm).toEqual({ value: 900, source: 'Type', provisional: true });
    expect(perf.enduranceHours.value).toBe(5);
    const bare = performance(fixture({ scoutSpecs: { combatRadiusKm: undefined } }).military.records.find((item) => item.id === 'scout') as typeof type);
    expect(bare.radiusKm.value).toBeUndefined();
  });
  it('checks carrier compatibility, supported types and closure; aircraft carry no runway requirement', () => {
    const s = fixture({ fieldCapability: { supportedAircraftTypeIds: ['scout'] } }), index = new Map(s.military.records.map((item) => [item.id, item]));
    const scout = index.get('scout') as Extract<MilitaryRecord, { kind: 'aircraft-type' }>, heavy = index.get('heavy') as typeof scout;
    expect(hostEligibility(index.get('west-field'), scout, index, 'launch').errors).toEqual([]);
    expect(hostEligibility(index.get('west-field'), heavy, index, 'launch').errors.join(' ')).toMatch(/does not support/);
    expect(hostEligibility(index.get('east-field'), heavy, index, 'launch').errors).toEqual([]);
    expect(hostEligibility(index.get('carrier'), heavy, index, 'recovery').errors.join(' ')).toMatch(/not carrier compatible/);
    const closed = setAirfieldCondition(s, 'east-field', 'Closed', 'Fictional crater', 'Fictional damage');
    const closedIndex = new Map(closed.military.records.map((item) => [item.id, item]));
    expect(hostEligibility(closedIndex.get('east-field'), scout, closedIndex, 'recovery').errors.join(' ')).toMatch(/closed \(Fictional crater\)/);
    expect(closed.journal.at(-1)!.type).toBe('Airfield condition changed');
    const damaged = setAirfieldCondition(closed, 'east-field', 'Damaged', undefined, 'Partial repair');
    const damagedIndex = new Map(damaged.military.records.map((item) => [item.id, item]));
    expect(hostEligibility(damagedIndex.get('east-field'), scout, damagedIndex, 'launch')).toMatchObject({ errors: [], warnings: [expect.stringMatching(/damaged/)] });
    const reopened = setAirfieldCondition(damaged, 'east-field', 'Operational', undefined, 'Repaired');
    expect(hostEligibility(new Map(reopened.military.records.map((item) => [item.id, item])).get('east-field'), scout, reopened.military.records, 'launch').warnings).toEqual([]);
  });
  it('lets air units contain air units and keeps availability subsets within aircraft present', () => {
    const s = fixture();
    const flight = record('air', 'flight', { parentId: 'squadron', echelon: 'Flight', position: { mode: 'hosted', hostId: 'west-field' } });
    expect(() => validateMilitary({ ...s.military, records: [...s.military.records, flight] })).not.toThrow();
    const over = s.military.records.map((item) => item.id === 'squadron' && item.kind === 'air'
      ? { ...item, aircraft: [{ ...item.aircraft[0], unavailable: 2 }] } : item);
    expect(() => validateMilitary({ ...s.military, records: over })).toThrow(/exceed the present count/);
  });
});

describe('mission planning', () => {
  it('computes phases, distance and duration for a return mission with time on station', () => {
    const { s, mission } = planned(fixture(), { preparationMinutes: 20 });
    const plan = planMission(s, mission);
    expect(plan.phases.map((item) => item.phase)).toEqual(['Preparation', 'Launch', 'Outbound', 'On station', 'Return', 'Recovery']);
    const outbound = plan.phases.find((item) => item.phase === 'Outbound')!;
    expect(outbound.distanceMeters).toBeCloseTo(111195, -2);
    // 111.2 km at 120 kn (61.73 m/s) is about 30.0 minutes.
    expect((Date.parse(outbound.end) - Date.parse(outbound.start)) / 60000).toBeCloseTo(30.02, 1);
    expect(Date.parse(plan.phases[1].start) - Date.parse(mission.departureAt)).toBe(20 * 60000);
    const station = plan.phases.find((item) => item.phase === 'On station')!;
    expect(Date.parse(station.end) - Date.parse(station.start)).toBe(30 * 60000);
    expect(plan.airborneSeconds).toBeCloseTo(2 * 1801.3 + 1800, -1);
    expect(plan.feasibility).toBe('Feasible');
    expect(plan.litres).toBeCloseTo(2 * 100 * plan.airborneSeconds / 3600, 3);
  });
  it('plans ferry missions without return phases', () => {
    const { s, mission } = planned(fixture(), { type: 'Ferry', waypoints: [[1.5, 0.5]], recoveryId: 'east-field', timeOnStationMinutes: 90 });
    const plan = planMission(s, mission);
    expect(plan.phases.map((item) => item.phase)).toEqual(['Preparation', 'Launch', 'Outbound', 'Recovery']);
    expect(plan.recovery?.hostId).toBe('east-field');
    expect(plan.totalMeters).toBeCloseTo(metresBetween([0, 0], [1.5, 0.5]) + metresBetween([1.5, 0.5], [3, 0]), -1);
  });
  it('reports range, ferry and endurance limits from the relevant characteristic', () => {
    const far = planned(fixture(), { waypoints: [[3.5, 0]] });
    expect(planMission(far.s, far.mission).checks.map((item) => item.code)).toContain('radius');
    const ferry = planned(fixture({ scoutSpecs: { ferryKm: 300 } }), { type: 'Ferry', waypoints: [], recoveryId: 'east-field' });
    expect(planMission(ferry.s, ferry.mission).checks.find((item) => item.code === 'ferry')?.severity).toBe('error');
    const long = planned(fixture(), { timeOnStationMinutes: 300 });
    const plan = planMission(long.s, long.mission);
    expect(plan.feasibility).toBe('Infeasible');
    expect(plan.checks.map((item) => item.message).join(' ')).toMatch(/cut short by endurance/);
    const unknown = planned(fixture({ scoutSpecs: { combatRadiusKm: undefined, enduranceHours: undefined } }));
    const vague = planMission(unknown.s, unknown.mission);
    expect(vague.feasibility).toBe('Unverified');
    expect(vague.checks.filter((item) => item.code === 'unverified')).toHaveLength(2);
    const thirsty = planned(fixture({ scoutSpecs: { fuelCapacityLitres: 100 } }));
    expect(planMission(thirsty.s, thirsty.mission).checks.map((item) => item.code)).toContain('fuel');
  });
  it('estimates recovery at a carrier that follows a movement order', () => {
    const s = fixture();
    const { s: next, mission } = planned(s, { originId: 'carrier', recoveryId: 'carrier', allocations: [{ unitId: 'embarked', templateId: 'scout', quantity: 4 }] });
    const host = steaming(next, [1, 0], 15);
    const plan = planMission(next, mission, host);
    const launch = host('carrier', Date.parse(plan.phases.find((item) => item.phase === 'Outbound')!.start))!.position;
    expect(metresBetween(plan.launchPosition!, launch)).toBeLessThan(1);
    const recovered = Date.parse(plan.phases.find((item) => item.phase === 'Recovery')!.start);
    expect(metresBetween(plan.phases.find((item) => item.phase === 'Recovery')!.from, host('carrier', recovered)!.position)).toBeLessThan(recoveryToleranceMeters);
    expect(metresBetween(plan.recovery!.position, [1, 0])).toBeGreaterThan(20000);
  });
});

describe('availability and reservations', () => {
  it('derives assigned, airborne and awaiting-recovery aircraft from missions', () => {
    const created = planned(fixture());
    let s = created.s;
    const mission = created.mission;
    s = validateMission(s, mission.id).scenario;
    const unit = s.military.records.find((item) => item.id === 'squadron') as Extract<MilitaryRecord, { kind: 'air' }>;
    expect(unitAvailability(unit, s.aviation.missions)[0]).toMatchObject({ present: 8, operational: 6, unserviceable: 1, unavailable: 1, assigned: 2, available: 4 });
    s = scheduleMission(s, mission.id);
    s = progressMissions(s, () => hours(1.5), (id, time) => steaming(s, [1, 0], 0)(id, time)).scenario;
    expect(unitAvailability(unit, s.aviation.missions)[0]).toMatchObject({ assigned: 0, airborne: 2, available: 4 });
  });
  it('rejects overlapping allocations beyond the operational aircraft and allows them after recovery', () => {
    let s = fixture();
    const first = planned(s, { allocations: [{ unitId: 'squadron', templateId: 'scout', quantity: 4 }] });
    s = validateMission(first.s, first.mission.id).scenario;
    const second = planned(s, { allocations: [{ unitId: 'squadron', templateId: 'scout', quantity: 3 }] });
    const checked = validateMission(second.s, second.mission.id);
    expect(checked.review.errors.join(' ')).toMatch(/overlapping missions need 7 aircraft/);
    expect(checked.scenario.aviation.missions.find((item) => item.id === second.mission.id)!.status).toBe('Draft');
    const later = planned(s, { departureAt: at(8), allocations: [{ unitId: 'squadron', templateId: 'scout', quantity: 3 }] });
    expect(validateMission(later.s, later.mission.id).review.errors).toEqual([]);
    expect(allocationConflicts(s.military.records, s.aviation.missions, new Map())).toEqual([]);
  });
  it('revises before departure only, and cancellation releases aircraft', () => {
    const created = planned(fixture());
    let s = created.s;
    const mission = created.mission;
    s = scheduleMission(validateMission(s, mission.id).scenario, mission.id);
    const revised = saveMission(s, { ...input({ timeOnStationMinutes: 45 }), id: mission.id });
    expect(revised.mission.status).toBe('Draft');
    s = cancelMission(revised.scenario, mission.id, 'Fictional change of plan');
    expect(s.aviation.missions[0].status).toBe('Cancelled');
    expect(() => saveMission(s, { ...input(), id: mission.id })).toThrow(/before departure/);
  });
});

describe('mission execution', () => {
  const launched = (fields: Partial<MissionInput> = {}, base = fixture()) => {
    const created = planned(base, fields);
    let s = created.s;
    const mission = created.mission;
    s = validateMission(s, mission.id).scenario;
    return { s: scheduleMission(s, mission.id), id: mission.id };
  };
  const missionOf = (s: Scenario, id: string) => s.aviation.missions.find((item) => item.id === id)!;
  it('launches at the scheduled time and passes through every phase to completion', () => {
    const { s, id } = launched();
    const host = steaming(s, [1, 0], 0);
    const early = progressMissions(s, () => hours(0.5), host);
    expect(early.results).toHaveLength(0);
    const done = progressMissions(s, () => hours(6), host);
    const phases = done.results[0].events.map((item) => item.phase);
    expect([...new Set(phases)]).toEqual(['Launch', 'Outbound', 'On station', 'Return', 'Recovery', 'Complete']);
    expect(missionOf(done.scenario, id)).toMatchObject({ status: 'Completed', outcome: { kind: 'Recovered', hostId: 'west-field' } });
  });
  it('gives the same result for one advance and for several partial advances', () => {
    const { s, id } = launched({ originId: 'carrier', recoveryId: 'carrier', allocations: [{ unitId: 'embarked', templateId: 'scout', quantity: 3 }], waypoints: [[1.4, 0.6]] });
    const host = steaming(s, [1, 0], 18, hours(0));
    const whole = missionOf(progressMissions(s, () => hours(5), host).scenario, id);
    let stepwise = s;
    for (const h of [1.13, 1.4, 1.71, 2.05, 2.333, 2.9, 3.3, 5]) stepwise = progressMissions(stepwise, () => hours(h), host).scenario;
    const split = missionOf(stepwise, id);
    expect(split.status).toBe(whole.status);
    expect(split.flight!.at).toBe(whole.flight!.at);
    expect(metresBetween(split.flight!.position, whole.flight!.position)).toBeLessThan(1);
    expect(split.flight!.airborneSeconds).toBeCloseTo(whole.flight!.airborneSeconds, 3);
  });
  it('launches from the carrier position at departure and recovers aboard the moving carrier without teleporting', () => {
    const { s, id } = launched({ originId: 'carrier', recoveryId: 'carrier', allocations: [{ unitId: 'embarked', templateId: 'scout', quantity: 4 }], waypoints: [[1.5, 0.8]] });
    const host = steaming(s, [1, 0], 20);
    const result = progressMissions(s, () => hours(6), host);
    const mission = missionOf(result.scenario, id), events = result.results[0].events;
    const outbound = events.find((item) => item.phase === 'Outbound')!;
    expect(metresBetween(mission.flight!.launchPosition!, host('carrier', Date.parse(outbound.at))!.position)).toBeLessThan(1);
    const recovery = events.find((item) => item.phase === 'Recovery')!;
    const before = mission.flight!.track.at(-2)!;
    expect(metresBetween(before, host('carrier', Date.parse(recovery.at))!.position)).toBeLessThan(recoveryToleranceMeters + 1);
    expect(mission.status).toBe('Completed');
    // Recovered where the carrier actually is, well away from where it was at launch.
    expect(metresBetween(mission.flight!.position, [1, 0])).toBeGreaterThan(50000);
  });
  it('interrupts when no recovery host is reachable, then resumes after the recovery is revised', () => {
    const base = fixture({ scoutSpecs: { enduranceHours: 2.2, combatRadiusKm: 400 } });
    const { s, id } = launched({ originId: 'carrier', recoveryId: 'carrier', allocations: [{ unitId: 'embarked', templateId: 'scout', quantity: 2 }],
      waypoints: [[0.2, 0]], timeOnStationMinutes: 0 }, base);
    // The fictional carrier races away at 60 kn: at the end of the outbound leg it is beyond the remaining endurance.
    const host = steaming(s, [1, 0], 60, hours(0));
    const after = progressMissions(s, () => hours(4), host).scenario, mission = missionOf(after, id);
    expect(mission.status).toBe('Interrupted');
    expect(mission.outcome).toMatchObject({ kind: 'Unresolved' });
    expect(mission.diagnostics.join(' ')).toMatch(/Revise the recovery/);
    const revised = reviseRecovery(after, id, { recoveryId: 'west-field' }, 'Divert to the nearest field');
    expect(missionOf(revised, id).status).toBe('Active');
    const recovered = missionOf(progressMissions(revised, () => hours(8), host).scenario, id);
    expect(recovered).toMatchObject({ status: 'Completed', outcome: { kind: 'Recovered away', hostId: 'west-field' } });
    expect(Date.parse(recovered.flight!.at)).toBeGreaterThan(Date.parse(mission.flight!.at));
  });
  it('diverts to the alternate when the planned recovery is closed, and records the outcome for adjudication', () => {
    let base = fixture();
    base = setAirfieldCondition(base, 'east-field', 'Closed', undefined, 'Fictional closure');
    const { s, id } = launched({ recoveryId: 'east-field', alternateRecoveryId: 'west-field', waypoints: [[2, 0]], timeOnStationMinutes: 0,
      allocations: [{ unitId: 'squadron', templateId: 'scout', quantity: 2 }] }, base);
    const done = progressMissions(s, () => hours(8), steaming(s, [1, 0], 0)).scenario;
    const mission = missionOf(done, id);
    expect(mission.outcome).toMatchObject({ kind: 'Recovered', hostId: 'west-field' });
    expect(mission.diagnostics.join(' ')).toMatch(/Diverted to the alternate/);
  });
  it('rehosts a whole unit after a ferry and leaves partial recoveries away for adjudication', () => {
    const whole = fixture();
    const ferry = launched({ type: 'Ferry', waypoints: [], recoveryId: 'east-field', allocations: [{ unitId: 'embarked', templateId: 'scout', quantity: 6 }], originId: 'carrier' }, whole);
    const done = progressMissions(ferry.s, () => hours(8), steaming(ferry.s, [1, 0], 0));
    expect(done.results[0].rehosted).toEqual(['embarked']);
    expect(homeHost(done.scenario.military.records, 'embarked')).toBe('east-field');
    const part = launched({ type: 'Ferry', waypoints: [], recoveryId: 'east-field' }, whole);
    let s = progressMissions(part.s, () => hours(8), steaming(part.s, [1, 0], 0)).scenario;
    expect(missionOf(s, part.id).outcome).toMatchObject({ kind: 'Recovered away' });
    const unit = s.military.records.find((item) => item.id === 'squadron') as Extract<MilitaryRecord, { kind: 'air' }>;
    expect(unitAvailability(unit, s.aviation.missions)[0].awaitingRecovery).toBe(2);
    s = resolveOutcome(s, part.id, 'Returned to unit', 'Flown back administratively');
    expect(unitAvailability(unit, s.aviation.missions)[0].awaitingRecovery).toBe(0);
    expect(s.journal.at(-1)!.type).toBe('Mission outcome resolved');
  });
  it('recalls an airborne mission', () => {
    const { s, id } = launched({ timeOnStationMinutes: 120 });
    const host = steaming(s, [1, 0], 0);
    const airborne = progressMissions(s, () => hours(1.9), host).scenario;
    expect(missionOf(airborne, id).flight!.phase).toBe('On station');
    const recalled = recallMission(airborne, id, 'Fictional weather');
    const done = missionOf(progressMissions(recalled, () => hours(5), host).scenario, id);
    expect(done.status).toBe('Completed');
    expect(Date.parse(done.flight!.at)).toBeLessThan(hours(3));
  });
  it('leaves the flight state independent of later carrier movement', () => {
    const { s, id } = launched({ originId: 'carrier', recoveryId: 'carrier', allocations: [{ unitId: 'embarked', templateId: 'scout', quantity: 2 }] });
    const flying = progressMissions(s, () => hours(1.4), steaming(s, [1, 0], 0)).scenario;
    const moved = { ...flying, military: { ...flying.military, records: flying.military.records.map((item) => item.id === 'carrier' && item.kind === 'ship'
      ? { ...item, position: { mode: 'independent' as const, coordinates: [2, 1] as [number, number] } } : item) } };
    expect(missionOf(moved, id).flight!.position).toEqual(missionOf(flying, id).flight!.position);
    expect(metresBetween(missionOf(flying, id).flight!.position, [2, 1])).toBeGreaterThan(50000);
  });
  it('flight context respects launch and recovery rates', () => {
    const { s, mission } = planned(fixture(), { originId: 'carrier', recoveryId: 'carrier', allocations: [{ unitId: 'embarked', templateId: 'scout', quantity: 6 }] });
    const ctx = flightContext(s, mission);
    expect(ctx.launchSeconds).toBe(720);
    expect(ctx.recoverySeconds('carrier')).toBe(720);
    const step = advanceFlight(s, ctx, initialFlight(mission, [1, 0]), hours(1) + 600_000, steaming(s, [1, 0], 0), () => 'carrier');
    expect(step.state.phase).toBe('Launch');
  });
});

describe('persistence and migration', () => {
  it('migrates version 6 documents to version 7 without air missions', () => {
    const s = fixture();
    const { aviation, ...rest } = s;
    void aviation;
    const migrated = parseScenario(JSON.parse(JSON.stringify({ ...rest, schemaVersion: 6 })));
    expect(migrated.schemaVersion).toBe(7);
    expect(migrated.aviation.missions).toEqual([]);
    expect(migrated.military.records.find((item) => item.id === 'squadron')).toEqual(s.military.records.find((item) => item.id === 'squadron'));
  });
  it('round-trips missions and flight state through export, branching and IndexedDB', async () => {
    const created = planned(fixture());
    let s = created.s;
    const mission = created.mission;
    s = scheduleMission(validateMission(s, mission.id).scenario, mission.id);
    s = progressMissions(s, () => hours(1.6), steaming(s, [1, 0], 0)).scenario;
    const exported = parseScenario(JSON.parse(JSON.stringify(s)));
    expect(exported.aviation).toEqual(s.aviation);
    const branch = branchScenario(s, 'Fictional branch', 'Duplicated');
    expect(branch.aviation.missions[0].flight).toEqual(s.aviation.missions[0].flight);
    const repo = new LocalRepository(crypto.randomUUID());
    await repo.save(s, null);
    const loaded = await repo.get(s.id);
    expect(loaded!.aviation).toEqual(s.aviation);
    const next = { ...loaded!, aviation: { ...loaded!.aviation, missions: loaded!.aviation.missions.map((item) => ({ ...item, notes: 'Edited' })) }, updatedAt: at(100) };
    repo.failNextWrite = true;
    await expect(repo.save(next, loaded!.updatedAt, loaded!)).rejects.toThrow(/Simulated/);
    expect((await repo.get(s.id))!.aviation.missions[0].notes).toBeUndefined();
  });
  it('builds the fictional demonstration missions in the campaign sandbox', () => {
    const s = campaignSandbox();
    const byName = (prefix: string) => s.aviation.missions.find((item) => item.name.startsWith(prefix)) as AirMission;
    expect(byName('Merlin reconnaissance').status).toBe('Scheduled');
    expect(byName('Harrier ferry').status).toBe('Scheduled');
    expect(byName('Puffin patrol').status).toBe('Scheduled');
    expect(planMission(s, byName('Puffin patrol')).recovery?.basis).toBe('Scheduled departure estimate');
    expect(planMission(s, byName('Puffin search')).recovery?.hostId).toBe('kite-field');
    expect(byName('Merlin long-range probe')).toMatchObject({ status: 'Draft' });
    expect(byName('Merlin long-range probe').diagnostics.join(' ')).toMatch(/combat radius/);
    const plover = s.military.records.find((item) => item.id === 'plover-strip') as Extract<MilitaryRecord, { kind: 'installation' }>;
    expect(plover.capabilities[0].airfieldCondition).toBe('Closed');
  });
});

describe('shared campaign advancement and aviation fuel', () => {
  const terrain = fixtureProvider(), env = { sources: [terrain] };
  beforeAll(async () => { await terrain.ensure(terrain.manifest.bounds); });
  const stock = (s: Scenario, id: string) => {
    const host = s.military.records.find((item) => item.id === id);
    return host && 'inventories' in host ? host.inventories.find((item) => item.resourceId === 'aviation-fuel')?.quantity : undefined;
  };
  const tracked = (quantity = 1400, reserve = 50) => {
    const s = fixture();
    const records = s.military.records.map((item) => item.kind === 'installation' && item.id === 'west-field' ? {
      ...item, inventories: [{ resourceId: 'aviation-fuel', resource: 'Aviation fuel', unit: 'L', quantity, reserve }],
    } : item);
    return { ...s, military: { ...s.military, records } };
  };
  const schedule = (s: Scenario, fields: Partial<MissionInput> = {}) => {
    const saved = planned(s, fields);
    return scheduleMission(validateMission(saved.s, saved.mission.id).scenario, saved.mission.id);
  };
  const advance = async (s: Scenario, hour: number, regionIds = s.campaign.regions.map((item) => item.id)) => {
    const preview = await previewCampaignAdvance(s, { regionIds, targetAt: at(hour) }, env);
    return commitCampaignAdvance(s, preview, env);
  };

  it('starts a mission at the exact target and loads fuel once across partial advances and reloads', async () => {
    const s = schedule(tracked());
    const first = await advance(s, 1);
    expect(first.scenario.aviation.missions[0]).toMatchObject({ status: 'Active', flight: { at: at(1), phase: 'Preparation' } });
    expect(stock(first.scenario, 'west-field')).toBe(1400);
    const partial = await advance(first.scenario, 1.4);
    expect(partial.preview.airMissions[0].fuelLoad).toMatchObject({ before: 1400, after: 200, loaded: 1200 });
    const final = await advance(parseScenario(JSON.parse(JSON.stringify(partial.scenario))), 3);
    const direct = await advance(s, 3);
    const done = final.scenario.aviation.missions[0], full = direct.scenario.aviation.missions[0];
    expect(done.status).toBe('Completed');
    expect(done.flight?.at).toBe(full.flight?.at);
    expect(done.flight?.flownMeters).toBeCloseTo(full.flight!.flownMeters, 4);
    expect(done.flight?.fuel?.allocations[0].remainingLitres).toBeCloseTo(full.flight!.fuel!.allocations[0].remainingLitres, 5);
    expect(stock(final.scenario, 'west-field')).toBe(200);
    expect(final.preview.airMissions[0].fuelLoad).toBeUndefined();
    expect(direct.event.codes).toEqual(expect.arrayContaining(['Air mission launched', 'Air mission completed', 'Resource consumption']));
  });

  it('interrupts on onboard fuel exhaustion and retains the host reserve and the aircraft', async () => {
    const s = schedule(tracked(100, 50));
    const { scenario, preview, event } = await advance(s, 3);
    const mission = scenario.aviation.missions[0];
    expect(mission).toMatchObject({ status: 'Interrupted', outcome: { kind: 'Unresolved', message: 'Allocated aviation fuel exhausted.' } });
    expect(stock(scenario, 'west-field')).toBe(50);
    expect(mission.flight?.fuel?.allocations[0]).toMatchObject({ loadedLitres: 50, remainingLitres: 0 });
    expect(preview.airMissions[0].litres).toBeCloseTo(50);
    expect(mission.flight?.airborneSeconds).toBeCloseTo(900);
    expect(scenario.military.records.find((item) => item.id === 'squadron')).toEqual(s.military.records.find((item) => item.id === 'squadron'));
    expect(event.codes).toContain('Resource exhaustion');
  });

  it('holds a flight at an unsynchronized boundary and resumes once the receiving clock catches up', async () => {
    const base = tracked(), layer = newLayer('Fictional sectors');
    const feature = newFeature(layer.id, 'East flight sector', { type: 'Polygon', coordinates: [[[0.5, -1], [2, -1], [2, 1], [0.5, 1], [0.5, -1]]] });
    const regional = createRegion({ ...base, layers: [layer, ...base.layers], features: [...base.features, feature] },
      { name: 'Fictional east', boundaryFeatureId: feature.id });
    const s = schedule(regional);
    const [west, east] = s.campaign.regions.map((item) => item.id);
    const held = await advance(s, 2, [west]);
    const flight = held.scenario.aviation.missions[0].flight!;
    expect(flight.pendingRegionId).toBe(east);
    expect(flight.position[0]).toBeCloseTo(0.5, 6);
    expect(held.event.codes).toContain('Regional transfer pending');
    const clockAtBoundary = (Date.parse(flight.at) - t0) / 3_600_000;
    const admitted = await advance(held.scenario, clockAtBoundary, [east]);
    expect(admitted.scenario.aviation.missions[0].flight).toMatchObject({ regionId: east, flownMeters: flight.flownMeters });
    expect(admitted.event.codes).toContain('Regional transfer');
    const resumed = await advance(admitted.scenario, 2, [east]);
    expect(resumed.scenario.aviation.missions[0].flight?.pendingRegionId).toBeUndefined();
    expect(resumed.scenario.aviation.missions[0].flight!.flownMeters).toBeGreaterThan(flight.flownMeters);
    expect(stock(resumed.scenario, 'west-field')).toBe(200);
  });

  it('uses the moving carrier’s committed timeline and commits air, naval and ground changes atomically', async () => {
    const s = campaignSandbox(), request = { regionIds: s.campaign.regions.map((item) => item.id), targetAt: at(5) };
    const p = await previewCampaignAdvance(s, request, env);
    expect(p.subjects.some((item) => item.subjectId === 'kestrel-division' && item.travelledMeters > 0)).toBe(true);
    const carrier = p.subjects.find((item) => item.subjectId === 'tern-force')!;
    expect(carrier.travelledMeters).toBeGreaterThan(0);
    const row = p.airMissions.find((item) => item.name.startsWith('Puffin patrol'))!;
    const takeoff = row.events.find((item) => item.phase === 'Outbound')!;
    const sailed = carrier.segments.map((item) => item.motion).find((item) => item && takeoff.at >= item.startAt && takeoff.at <= item.endAt)!;
    const order = s.orders.find((item) => item.id === sailed.orderId)!;
    const fraction = (Date.parse(takeoff.at) - Date.parse(sailed.startAt)) / (Date.parse(sailed.endAt) - Date.parse(sailed.startAt));
    const expected = pointAt(order, sailed.from + (sailed.to - sailed.from) * fraction)!;
    expect(metresBetween(takeoff.position, expected)).toBeLessThan(1);
    expect(metresBetween(takeoff.position, resolvePoses(s.military.records).get('albatross')!.coordinates)).toBeGreaterThan(1000);
    expect(row.fuelLoad?.loaded).toBe(2800);
    const edit = { ...s, aviation: { ...s.aviation, revision: 'new-aviation-revision' } };
    await expect(commitCampaignAdvance(edit, p, env)).rejects.toThrow(/changed after this preview/);
    const result = await commitCampaignAdvance(s, p, env);
    expect(result.scenario.military.records.find((item) => item.id === 'harrier-squadron')).toMatchObject({ position: { hostId: 'osprey-field' } });
    const repo = new LocalRepository(crypto.randomUUID());
    try {
      await repo.save(s, null);
      const updatedAt = new Date(Date.parse(s.updatedAt) + 1).toISOString();
      await repo.save({ ...result.scenario, updatedAt }, s.updatedAt);
      const saved = (await repo.get(s.id))!;
      expect(saved.aviation).toEqual(result.scenario.aviation);
      expect(stock(saved, 'albatross')).toBe(4700);
      expect(saved.journal.at(-1)?.id).toBe(result.event.id);
    } finally { await repo.delete(); }
  });
});


it('keeps an aviation range overlay continuous across the Date Line', () => {
  const center: Location = [179.7, 22];
  const ring = geodesicCircle(center, 150000);
  expect(ring[0]).toEqual(ring.at(-1));
  expect(ring.some(([longitude]) => longitude > 180)).toBe(true);
  expect(ring.every((p, i) => !i || Math.abs(p[0] - ring[i - 1][0]) < 1)).toBe(true);
  for (const point of ring) expect(metresBetween(center, point)).toBeCloseTo(150000, 3);
});
