import type { Scenario } from '../model.js';
import { administrativeEvent, describeTransaction, type EventKind, type JournalEvent } from '../military/journal.js';
import { updateRecords } from '../military/organization.js';
import type { MilitaryRecord } from '../military/schema.js';
import { subjectTime } from '../campaign/clocks.js';
import { allocationConflicts, reserves } from './availability.js';
import { planMission, type MissionPlan } from './flight.js';
import { aviationHost } from './characteristics.js';
import { missionSchema, revisable, type AirMission, type MissionOutcome } from './schema.js';

const uid = () => crypto.randomUUID();
const now = () => new Date().toISOString();
const event = (s: Scenario, type: EventKind, summary: string, changes: JournalEvent['changes'], reason?: string) =>
  administrativeEvent({ scenarioId: s.id, campaignDate: s.campaignDate }, type, summary, changes, reason?.trim() || undefined);
const find = (s: Scenario, id: string) => {
  const mission = s.aviation.missions.find((item) => item.id === id);
  if (!mission) throw Error('The air mission is unavailable.');
  return mission;
};
const bump = (mission: AirMission, patch: Partial<AirMission>): AirMission =>
  missionSchema.parse({ ...mission, ...patch, updatedAt: now(), revision: uid() });

/** Replace missions and append one journal event. */
export function withMissions(s: Scenario, missions: AirMission[], journal: JournalEvent[]): Scenario {
  return { ...s, aviation: { ...s.aviation, missions, revision: uid() }, journal: [...s.journal, ...journal] };
}
const replace = (s: Scenario, mission: AirMission) => s.aviation.missions.map((item) => item.id === mission.id ? mission : item);
const change = (mission: AirMission, before?: AirMission): JournalEvent['changes'][number] => {
  const fields: JournalEvent['changes'][number]['fields'] = {};
  for (const key of ['name', 'type', 'status', 'allocations', 'originId', 'departureAt', 'waypoints', 'speedKnots', 'timeOnStationMinutes',
    'preparationMinutes', 'recoveryId', 'alternateRecoveryId', 'profile', 'areaRadiusKm', 'outcome'] as const)
    if (JSON.stringify(before?.[key]) !== JSON.stringify(mission[key])) fields[key] = { before: before?.[key], after: mission[key] };
  return { recordId: mission.id, name: mission.name, fields };
};

export type MissionInput = Pick<AirMission, 'name' | 'type' | 'allocations' | 'originId' | 'departureAt' | 'waypoints' | 'recoveryId'> &
  Partial<Pick<AirMission, 'speedKnots' | 'timeOnStationMinutes' | 'preparationMinutes' | 'alternateRecoveryId' | 'profile' | 'fuelConfiguration' | 'areaRadiusKm' | 'notes'>>;

/**
 * Create a draft mission or revise one before departure. Revising a validated or scheduled mission returns it to draft:
 * it must be validated again, so a revision never keeps a stale feasibility or reservation.
 */
export function saveMission(s: Scenario, input: MissionInput & { id?: string }, reason?: string) {
  const before = input.id ? find(s, input.id) : undefined;
  if (before && !revisable.has(before.status)) throw Error('Only draft, validated or scheduled missions can be revised before departure.');
  const time = now();
  const mission = missionSchema.parse({ ...before, ...input, id: before?.id ?? uid(), status: 'Draft', diagnostics: [], flight: undefined, outcome: undefined,
    createdAt: before?.createdAt ?? time, updatedAt: time, revision: uid() });
  const type = before ? 'Air mission modified' : 'Air mission planned';
  return { scenario: withMissions(s, before ? replace(s, mission) : [...s.aviation.missions, mission],
    [event(s, type, type + ' · ' + mission.name, [change(mission, before)], reason)]), mission };
}

/** Planned end of every reserving mission, for overlap checks. */
export function plannedEnds(s: Scenario, except?: AirMission) {
  const ends = new Map<string, string>();
  for (const mission of s.aviation.missions) {
    if (!reserves(mission) && mission !== except) continue;
    if (mission.status === 'Active' || mission.status === 'Completed' || mission.status === 'Interrupted') continue;
    ends.set(mission.id, planMission(s, mission).endAt);
  }
  return ends;
}

/** Full review of a mission: flight plan, range checks, departure time and aircraft allocation conflicts. */
export function reviewMission(s: Scenario, mission: AirMission): { plan: MissionPlan; errors: string[]; warnings: string[] } {
  const plan = planMission(s, mission);
  const errors = plan.checks.filter((item) => item.severity === 'error').map((item) => item.message);
  const warnings = plan.checks.filter((item) => item.severity !== 'error').map((item) => item.message);
  const ready = Date.parse(subjectTime(s, mission.originId));
  if (Date.parse(mission.departureAt) < ready) errors.push('Departure precedes the current campaign time at the departure host (' + new Date(ready).toISOString().slice(0, 16).replace('T', ' ') + ' UTC).');
  const candidate = { ...mission, status: 'Validated' as const };
  const missions = s.aviation.missions.map((item) => item.id === mission.id ? candidate : item);
  const ends = plannedEnds({ ...s, aviation: { ...s.aviation, missions } });
  ends.set(mission.id, plan.endAt);
  const conflicts = allocationConflicts(s.military.records, missions, ends, mission.id);
  for (const message of conflicts) (message.includes('unknown') ? warnings : errors).push(message);
  return { plan, errors, warnings };
}

/** Validate a draft mission. Errors keep it a draft with diagnostics; otherwise it becomes Validated and holds its aircraft. */
export function validateMission(s: Scenario, id: string) {
  const mission = find(s, id);
  if (!revisable.has(mission.status)) throw Error('Only missions that have not departed can be validated.');
  const review = reviewMission(s, mission);
  const next = bump(mission, { status: review.errors.length ? 'Draft' : 'Validated', diagnostics: [...review.errors, ...review.warnings] });
  return { scenario: withMissions(s, replace(s, next), [event(s, 'Air mission validated', (review.errors.length ? 'Mission validation failed · ' : 'Mission validated · ') + mission.name,
    [change(next, mission)])]), review };
}

/** Commit a validated mission to launch at its departure time. */
export function scheduleMission(s: Scenario, id: string, reason?: string) {
  const mission = find(s, id);
  if (mission.status !== 'Validated') throw Error('Validate the mission before scheduling its launch.');
  const review = reviewMission(s, mission);
  if (review.errors.length) throw Error(review.errors.join(' '));
  const next = bump(mission, { status: 'Scheduled', diagnostics: review.warnings });
  return withMissions(s, replace(s, next), [event(s, 'Air mission scheduled', 'Launch scheduled · ' + mission.name + ' at ' + mission.departureAt.slice(0, 16).replace('T', ' '),
    [change(next, mission)], reason)]);
}

/** Cancel a mission before departure. A launched mission is recalled instead. */
export function cancelMission(s: Scenario, id: string, reason?: string) {
  const mission = find(s, id);
  if (!revisable.has(mission.status)) throw Error('A launched mission cannot be cancelled. Recall it instead.');
  const next = bump(mission, { status: 'Cancelled' });
  return withMissions(s, replace(s, next), [event(s, 'Air mission cancelled', 'Mission cancelled · ' + mission.name, [change(next, mission)], reason)]);
}

/** Recall an airborne mission: it ends its outbound flight or time on station and returns for recovery. */
export function recallMission(s: Scenario, id: string, reason: string) {
  const mission = find(s, id);
  if (!reason.trim()) throw Error('Record a reason for the recall.');
  if (mission.status !== 'Active' || !mission.flight) throw Error('Only an active mission can be recalled.');
  const flight = mission.flight;
  let next: AirMission;
  if (flight.phase === 'Preparation' || flight.phase === 'Launch')
    next = bump(mission, { status: 'Cancelled', flight: { ...flight, phase: 'Complete' }, outcome: { kind: 'Recovered', at: flight.at, message: 'Recalled before take-off.' } });
  else if (flight.phase === 'Outbound' || flight.phase === 'On station')
    next = bump(mission, { flight: { ...flight, phase: 'Return', phaseSeconds: 0, aim: undefined, leg: mission.waypoints.length }, type: mission.type === 'Ferry' ? mission.type : mission.type });
  else throw Error('The mission is already returning or recovering.');
  return withMissions(s, replace(s, next), [event(s, 'Air mission recalled', 'Mission recalled · ' + mission.name, [change(next, mission)], reason)]);
}

/**
 * Revise recovery instructions: the planned recovery host and alternate. An interrupted flight resumes from its
 * interruption time and chooses its recovery again; aircraft are never moved without flying.
 */
export function reviseRecovery(s: Scenario, id: string, patch: { recoveryId: string; alternateRecoveryId?: string }, reason: string) {
  const mission = find(s, id);
  if (!reason.trim()) throw Error('Record a reason for revising the recovery.');
  if (mission.status === 'Completed' || mission.status === 'Cancelled') throw Error('The mission has ended.');
  for (const hostId of [patch.recoveryId, patch.alternateRecoveryId]) if (hostId && !aviationHost(s.military.records.find((item) => item.id === hostId), s.military.records))
    throw Error('Choose an airfield or carrier for recovery.');
  const resumed = mission.status === 'Interrupted' && mission.flight && mission.flight.phase !== 'Preparation';
  const flight = mission.flight && (resumed || mission.status === 'Active')
    ? { ...mission.flight, recoveryHostId: undefined, aim: undefined, phase: mission.flight.phase === 'Recovery' ? 'Return' as const : mission.flight.phase } : mission.flight;
  const next = bump(mission, { ...patch, flight, status: resumed ? 'Active' : mission.status === 'Interrupted' ? 'Draft' : mission.status,
    outcome: resumed ? undefined : mission.outcome });
  return withMissions(s, replace(s, next), [event(s, 'Recovery revised', 'Recovery revised · ' + mission.name, [change(next, mission)], reason)]);
}

/**
 * Record an administrator's adjudication of a mission outcome: aircraft recovered away from their base, or a flight that
 * could not be recovered. Nothing is decided automatically.
 */
export function resolveOutcome(s: Scenario, id: string, action: NonNullable<MissionOutcome['resolution']>['action'], reason: string, hostId?: string) {
  const mission = find(s, id);
  if (!reason.trim()) throw Error('Record a reason for the adjudication.');
  if (!mission.outcome || mission.outcome.resolution || mission.outcome.kind === 'Recovered') throw Error('This mission has no unresolved outcome.');
  let military = s.military;
  const host = hostId ?? mission.outcome.hostId;
  if (action === 'Unit rehosted') {
    if (!host || !aviationHost(s.military.records.find((item) => item.id === host), s.military.records)) throw Error('Choose the airfield or carrier that now hosts the unit.');
    const units = [...new Set(mission.allocations.map((item) => item.unitId))];
    military = updateRecords(military, new Map(units.map((unitId) => [unitId, { position: { mode: 'hosted', hostId: host } }])));
  }
  if (action === 'Aircraft written off') {
    const patches = new Map<string, Record<string, unknown>>();
    for (const unitId of new Set(mission.allocations.map((item) => item.unitId))) {
      const unit = military.records.find((item): item is Extract<MilitaryRecord, { kind: 'air' }> => item.id === unitId && item.kind === 'air');
      if (!unit) continue;
      const aircraft = unit.aircraft.map((row) => {
        const lost = mission.allocations.filter((item) => item.unitId === unitId && item.templateId === row.templateId).reduce((sum, item) => sum + item.quantity, 0);
        if (!lost) return row;
        const less = (value?: number) => value === undefined ? undefined : Math.max(0, value - lost);
        return { ...row, present: less(row.present ?? row.quantity), quantity: row.quantity === undefined ? undefined : less(row.quantity), operational: less(row.operational) };
      });
      patches.set(unitId, { aircraft, presentAircraft: undefined, operationalAircraft: undefined });
    }
    military = updateRecords(military, patches);
  }
  const resolution = { action, hostId: host, reason: reason.trim(), at: now() };
  const next = bump(mission, { status: mission.status === 'Interrupted' ? 'Completed' : mission.status,
    flight: mission.flight && { ...mission.flight, phase: 'Complete' }, outcome: { ...mission.outcome, resolution } });
  const events = [event(s, 'Mission outcome resolved', action + ' · ' + mission.name, [change(next, mission)], reason)];
  const records = military !== s.military ? describeTransaction(s.military, military, { scenarioId: s.id, campaignDate: s.campaignDate,
    type: 'Mission outcome resolved', reason, summary: action + ' · ' + mission.name }) : undefined;
  if (records) events.push(records);
  return { ...withMissions(s, replace(s, next), events), military };
}

/** Damage, close, repair or reopen an airfield. Affects launch and recovery eligibility from now on. */
export function setAirfieldCondition(s: Scenario, installationId: string, condition: 'Operational' | 'Damaged' | 'Closed', note: string | undefined, reason: string) {
  const installation = s.military.records.find((item) => item.id === installationId);
  if (installation?.kind !== 'installation') throw Error('Select an airfield installation.');
  if (!reason.trim()) throw Error('Record a reason for the airfield condition change.');
  const index = new Map(s.military.records.map((item) => [item.id, item]));
  const aviation = (item: Extract<MilitaryRecord, { kind: 'installation' }>['capabilities'][number]) => {
    const template = index.get(item.templateId ?? '');
    const merged = { ...(template?.kind === 'capability-template' ? template.capability : {}), ...item };
    return merged.aviation ?? merged.category.toLowerCase() === 'airfield';
  };
  if (!installation.capabilities.some(aviation)) throw Error(installation.name + ' has no airfield capability.');
  const capabilities = installation.capabilities.map((item) => aviation(item) ? { ...item, airfieldCondition: condition, conditionNote: note?.trim() || undefined } : item);
  const military = updateRecords(s.military, new Map([[installationId, { capabilities }]]));
  const journal = describeTransaction(s.military, military, { scenarioId: s.id, campaignDate: s.campaignDate, type: 'Airfield condition changed',
    reason, summary: 'Airfield ' + condition.toLowerCase() + ' · ' + installation.name });
  return { ...s, military, journal: journal ? [...s.journal, journal] : s.journal };
}
