import { advanceCampaignFlights } from './air.js';
import type { MissionProgress } from '../aviation/execution.js';
import type { CarrierMotion } from '../aviation/schema.js';
import type { Scenario } from '../model.js';
import { fingerprint } from '../hash.js';
import { administrativeEvent, type EventKind, type JournalEvent } from '../military/journal.js';
import { resolvePoses, type Location } from '../military/positions.js';
import { applyPreview, executionReview, latestAssessment, orderReadiness, previewAdvance, startExecution, executionTolerance,
  type ExecutionPreview } from '../movement/execution.js';
import { metresBetween } from '../movement/geometry.js';
import { openExecution } from '../movement/orders.js';
import type { MovementExecution, RouteAssessment } from '../movement/records.js';
import { assessRouteStreamed, assessmentState, nextEffectiveBoundary, type AssessmentEnvironment } from '../terrain/analysis.js';
import { boundaryCrossing, clockFor, defaultRegion, executionClock, governingRegion, movementRoots, regionById, subjectTime, transferFor } from './clocks.js';
import type { Campaign, PendingTransfer, ScheduledDeparture, SubjectClock } from './schema.js';
import { consumptionChanges, emptySummary, mergeSummaries, type ResourceSummary } from '../resources/consumption.js';
import { stationaryConsumers, stationaryConsumption, type StationaryWindow } from '../resources/stationary.js';

const iso = (ms: number) => new Date(ms).toISOString();
const uid = () => crypto.randomUUID();
const seconds = 1000;
/** Upper bound of engine steps for one subject in one advancement (condition boundaries, transfers, departures). */
export const defaultStepLimit = 64;

/** `stepLimit` bounds engine steps per subject (default 64); exceeding it produces an explicit diagnostic. */
export type AdvanceRequest = { regionIds: string[]; durationSeconds?: number; targetAt?: string; stepLimit?: number };
export type SubjectAdvance = {
  subjectId: string; name: string; fromRegionId: string; regionId: string; startAt: string; endAt: string;
  campaignSeconds: number; movingSeconds: number; waitingSeconds: number; travelledMeters: number;
  fromPosition: Location; toPosition: Location; fromHeading?: number; toHeading?: number;
  segments: { orderId: string; from: number; to: number; blocked?: boolean; motion?: CarrierMotion }[];
  departures: { scheduleId: string; orderId: string; at: string }[];
  arrivals: { orderId: string; at: string }[];
  transfers: { toRegionId: string; at: string; status: 'Completed' | 'Pending' | 'Override' }[];
  conditions: { at: string; orderId: string; message: string }[];
  blocked?: string; diagnostics: string[];
  /** v0.6.3: seconds of simulated movement and transitions; the rest of the window is waiting or stationary time. */
  activeSeconds: number; resources: ResourceSummary;
};
export type CampaignPreview = Awaited<ReturnType<typeof previewCampaignAdvance>>;
type Working = Scenario;

/** Requested target clock per region. Regions already at or beyond a target stay where they are. */
export function regionTargets(campaign: Campaign, request: AdvanceRequest) {
  const ids = [...new Set(request.regionIds)];
  if (!ids.length) throw Error('Select at least one region to advance.');
  const targets = new Map<string, number>();
  for (const id of ids) {
    const region = campaign.regions.find((item) => item.id === id);
    if (!region) throw Error('Unknown region: ' + id + '.');
    const from = Date.parse(region.at);
    const to = request.targetAt !== undefined ? Date.parse(request.targetAt) : from + (request.durationSeconds ?? NaN) * seconds;
    if (!Number.isFinite(to)) throw Error('Enter a positive duration or a target campaign time.');
    targets.set(id, Math.max(from, to));
  }
  if ([...targets].every(([id, to]) => to <= Date.parse(regionById(campaign, id).at)))
    throw Error('The selected regions are already at or beyond the requested time.');
  return targets;
}

/** Fingerprint of everything an advancement depends on. A different value makes a stored preview stale. */
export function campaignGuard(s: Scenario, env: AssessmentEnvironment) {
  return fingerprint([s.id, s.campaign, s.aviation, s.orders.map((item) => [item.id, item.revision]), s.executions.map((item) => [item.id, item.revision]),
    s.military.records.map((item) => [item.id, 'revision' in item ? item.revision : '']), s.assessments.map((item) => item.id),
    s.infrastructureConditions.map((item) => [item.id, item.revision]), s.features.map((item) => [item.id, item.updatedAt]),
    s.mobility, s.movementModes ?? null, s.terrain.datasets.map((item) => [item.id, item.revision, item.enabled]),
    env.sources.map((item) => [item.manifest.id, item.manifest.revision]), env.requestedKnots ?? null]);
}

/**
 * Preview advancing the clocks of selected regions. Each independent movement root in an advancing region (or entering
 * one) is simulated from its own `lastSimulatedAt` to the clock of the region that governs it, using the existing
 * deterministic execution engine. Nothing is written: the result carries the complete proposed state.
 */
export async function previewCampaignAdvance(scenario: Scenario, request: AdvanceRequest, env: AssessmentEnvironment) {
  const targets = regionTargets(scenario.campaign, request);
  const limit = (regionId: string) => targets.get(regionId) ?? Date.parse(regionById(scenario.campaign, regionId).at);
  const w: Working = { ...scenario };
  const results: SubjectAdvance[] = [];
  const scheduleNotes: { scheduleId: string; orderId: string; message: string }[] = [];
  const handled = new Set<string>();

  // Formations waiting at a boundary whose destination now reaches their arrival time.
  for (const transfer of [...scenario.campaign.transfers].sort((a, b) => a.arrivalAt.localeCompare(b.arrivalAt) || a.subjectId.localeCompare(b.subjectId))) {
    if (limit(transfer.toRegionId) < Date.parse(transfer.arrivalAt)) continue;
    w.campaign = { ...w.campaign, transfers: w.campaign.transfers.filter((item) => item.id !== transfer.id) };
    handled.add(transfer.subjectId);
    const result = await simulate(w, transfer.subjectId, { regionId: transfer.toRegionId, startAt: Date.parse(transfer.arrivalAt), limit, env, scheduleNotes,
      completedTransfer: transfer, stepLimit: request.stepLimit });
    if (result) results.push(result);
  }
  for (const { record } of movementRoots(scenario.military.records).sort((a, b) => a.record.id.localeCompare(b.record.id))) {
    if (handled.has(record.id) || transferFor(w.campaign, record.id)) continue;
    const region = governingRegion(w, record.id);
    if (!targets.has(region.id)) continue;
    const result = await simulate(w, record.id, { regionId: region.id, startAt: undefined, limit, env, scheduleNotes, stepLimit: request.stepLimit });
    if (result) results.push(result);
  }
  // Stationary and waiting consumption for the simulated time each physical root did not spend moving.
  const resources = chargeStationary(scenario, w, targets, results);
  // Stored clocks of stationary subjects in advanced regions move with their region.
  let campaign = w.campaign;
  campaign = { ...campaign, subjects: campaign.subjects.flatMap((row): SubjectClock[] => {
    if (results.some((item) => item.subjectId === row.subjectId) || transferFor(campaign, row.subjectId)) return [row];
    if (!targets.has(row.regionId)) return [row];
    const at = Math.max(Date.parse(row.lastSimulatedAt), targets.get(row.regionId)!);
    const active = w.executions.some((item) => item.subjectId === row.subjectId && openExecution(item.status)) ||
      campaign.schedules.some((item) => item.subjectId === row.subjectId && item.status === 'Scheduled');
    return at === targets.get(row.regionId) && !active && !row.override ? [] : [{ ...row, lastSimulatedAt: iso(at) }];
  }) };
  const regions = scenario.campaign.regions.map((region) => {
    const to = targets.get(region.id);
    return to === undefined || to === Date.parse(region.at) ? region : { ...region, at: iso(to), updatedAt: new Date().toISOString(), revision: uid() };
  });
  campaign = { ...campaign, regions, revision: uid() };
  const changes = conditionChanges(scenario, request, targets, env);
  const flight = advanceCampaignFlights(scenario, { ...w, campaign, campaignDate: defaultRegion(campaign).at }, results);
  const next = flight.scenario;
  return {
    request, guard: campaignGuard(scenario, env),
    regions: scenario.campaign.regions.map((region) => ({ id: region.id, name: region.name, color: region.color, from: region.at,
      to: targets.has(region.id) ? iso(targets.get(region.id)!) : region.at, advancing: targets.has(region.id) })),
    subjects: results, schedules: scheduleNotes, conditionChanges: changes,
    pendingTransfers: campaign.transfers, resources, airMissions: flight.results,
    digest: outcomeDigest(next, results, resources, flight.results),
    next,
  };
}

/**
 * Charge stationary and waiting consumption over each root's simulated window. Roots that moved use the time not
 * spent moving; other roots in advancing regions use the span from their own simulation time to the region target.
 */
function chargeStationary(scenario: Scenario, w: Working, targets: Map<string, number>, results: SubjectAdvance[]): ResourceSummary {
  const windows = new Map<string, StationaryWindow>();
  for (const item of results) {
    const execution = w.executions.find((other) => other.subjectId === item.subjectId && openExecution(other.status));
    windows.set(item.subjectId, { rootId: item.subjectId, startAt: item.startAt, endAt: item.endAt,
      seconds: Math.max(0, item.campaignSeconds - item.activeSeconds), activity: item.blocked || execution ? 'Waiting' : 'Stationary' });
  }
  for (const { rootId } of stationaryConsumers(w.military.records)) {
    if (windows.has(rootId) || transferFor(w.campaign, rootId)) continue;
    const region = governingRegion(w, rootId), target = targets.get(region.id);
    if (target === undefined) continue;
    const from = Date.parse(subjectTime(scenario, rootId));
    if (target > from) windows.set(rootId, { rootId, startAt: iso(from), endAt: iso(target), seconds: (target - from) / seconds, activity: 'Stationary' });
  }
  if (!windows.size) return emptySummary();
  const charged = stationaryConsumption(w.military.records, w.military.settings, windows);
  if (charged.records !== w.military.records) w.military = { ...w.military, records: charged.records };
  for (const item of results) {
    const own = charged.byRoot.get(item.subjectId);
    if (own) item.resources = mergeSummaries([item.resources, own]);
  }
  return mergeSummaries([...results.map((item) => item.resources),
    ...[...charged.byRoot].filter(([root]) => !results.some((item) => item.subjectId === root)).map(([, summary]) => summary)]);
}

type SimulateOptions = {
  regionId: string; startAt?: number; limit: (regionId: string) => number; env: AssessmentEnvironment;
  scheduleNotes: { scheduleId: string; orderId: string; message: string }[]; stepLimit?: number;
  completedTransfer?: PendingTransfer; override?: { reason: string; limit: number; fromRegionId: string };
};

/** Simulate one movement root through its window, mutating the working scenario. */
async function simulate(w: Working, subjectId: string, options: SimulateOptions): Promise<SubjectAdvance | undefined> {
  const record = w.military.records.find((item) => item.id === subjectId)!;
  const startPose = resolvePoses(w.military.records).get(subjectId);
  if (!startPose) return undefined;
  const row = clockFor(w.campaign, subjectId);
  let region = options.regionId;
  let t = options.startAt ?? Date.parse(row?.lastSimulatedAt ?? regionById(w.campaign, region).at);
  let limit = options.override?.limit ?? options.limit(region);
  const result: SubjectAdvance = {
    subjectId, name: record.name, fromRegionId: options.completedTransfer?.fromRegionId ?? options.override?.fromRegionId ?? region, regionId: region,
    startAt: iso(t), endAt: iso(t), campaignSeconds: 0, movingSeconds: 0, waitingSeconds: 0, travelledMeters: 0,
    fromPosition: startPose.coordinates, toPosition: startPose.coordinates, fromHeading: startPose.heading, toHeading: startPose.heading,
    segments: [], departures: [], arrivals: [], transfers: [], conditions: [], diagnostics: [], activeSeconds: 0, resources: emptySummary(),
  };
  if (options.completedTransfer) result.transfers.push({ toRegionId: region, at: options.completedTransfer.arrivalAt, status: 'Completed' });
  if (options.override) result.transfers.push({ toRegionId: region, at: iso(t), status: 'Override' });
  const open = () => w.executions.find((item) => item.subjectId === subjectId && openExecution(item.status));
  const hasWork = () => !!open() || w.campaign.schedules.some((item) => item.subjectId === subjectId && item.status === 'Scheduled');
  if (!hasWork() && !row && !options.completedTransfer) return undefined;
  let pending: PendingTransfer | undefined;
  let step = 0;
  const stepLimit = options.stepLimit ?? defaultStepLimit;
  for (; step < stepLimit && t < limit - executionTolerance.seconds * seconds; step++) {
    let execution = open();
    if (!execution) {
      const started = await depart(w, subjectId, t, limit, options, result);
      if (!started) break;
      t = started;
      continue;
    }
    if (execution.status !== 'Active') { result.diagnostics.push('The execution is paused; time passes without movement.'); break; }
    const clock = executionClock(execution) ?? t;
    t = Math.max(t, Math.min(clock, limit));
    if (t >= limit) break;
    const stepEnv = { ...options.env, at: iso(t) };
    const order = w.orders.find((item) => item.id === execution!.orderId)!;
    const review = executionReview(w, execution, stepEnv);
    const assessment = latestAssessment(w, order.id);
    const stale = !assessment || assessmentState(w, order, assessment, stepEnv, execution.distanceMeters).state !== 'Current';
    if (review.some((item) => item.kind !== 'dependencies')) { result.blocked = 'Requires review: ' + review.map((item) => item.message).join(' '); break; }
    // v0.9.1: a formation stopped by a dated condition (a destroyed bridge, a closed road) waits for the next condition
    // change on its remaining route inside this advancement, then continues. Several shorter advancements already did
    // this, because each one reassesses the route at its start.
    const waitFor = (from: number, distance: number) => {
      const boundary = nextEffectiveBoundary(w, order, iso(from), stepEnv.sources, distance);
      const until = boundary ? Date.parse(boundary) : undefined;
      if (until === undefined || until >= limit) return false;
      result.conditions.push({ at: boundary!, orderId: order.id, message: 'Waited for a condition change on the remaining route.' });
      t = until;
      return true;
    };
    if (review.length || stale) {
      const adopted = await adoptAssessment(w, execution, stepEnv);
      if ('error' in adopted) {
        if (waitFor(t, execution.distanceMeters)) continue;
        result.blocked = adopted.error;
        break;
      }
      execution = adopted.execution;
      result.conditions.push({ at: iso(t), orderId: order.id, message: 'Effective conditions changed; the remaining route was reassessed (' + adopted.assessment.summary.feasibility + ').' });
    }
    let preview: ExecutionPreview;
    try { preview = previewAdvance(w, execution.id, (limit - t) / seconds, stepEnv); }
    catch (error) { result.blocked = error instanceof Error ? error.message : String(error); break; }
    const crossing = boundaryCrossing(w, order, preview.fromDistance, preview.toDistance, region);
    if (crossing) preview = previewAdvance(w, execution.id, (limit - t) / seconds, stepEnv, { stopAt: crossing.at });
    const reached = crossing && preview.toDistance >= crossing.at - executionTolerance.metres;
    const applied = applyPreview(w, preview);
    w.military = applied.records === w.military.records ? w.military : { ...w.military, records: applied.records };
    w.executions = applied.executions;
    result.movingSeconds += preview.movingSeconds; result.waitingSeconds += preview.waitingSeconds; result.travelledMeters += preview.travelledMeters;
    result.activeSeconds += preview.consumedSeconds;
    result.resources = mergeSummaries([result.resources, preview.resources]);
    const stepStart = t;
    t += preview.consumedSeconds * seconds;
    if (preview.travelledMeters > 0 || preview.consumedSeconds > 0) {
      const { fromDistance, toDistance, fromPosition, toPosition, fromHeading, toHeading } = preview;
      result.segments.push({ orderId: order.id, from: fromDistance, to: toDistance, blocked: !!preview.blocked && !reached,
        motion: {
          subjectId, orderId: order.id, orderRevision: order.revision, startAt: iso(stepStart), endAt: iso(t),
          from: fromDistance, to: toDistance, fromPosition, toPosition, fromHeading, toHeading, followHeading: execution.headingPolicy === 'Follow route',
        },
      });
    }
    if (preview.arrived) { result.arrivals.push({ orderId: order.id, at: iso(t) }); continue; }
    if (reached && crossing) {
      const destination = crossing.regionId, available = options.override ? limit : options.limit(destination);
      if (available >= t) {
        result.transfers.push({ toRegionId: destination, at: iso(t), status: 'Completed' });
        region = destination;
        if (!options.override) limit = available;
        continue;
      }
      pending = { id: uid(), subjectId, executionId: execution.id, fromRegionId: region, toRegionId: destination, arrivalAt: iso(t),
        distanceMeters: preview.toDistance, position: preview.toPosition, createdAt: new Date().toISOString() };
      result.transfers.push({ toRegionId: destination, at: iso(t), status: 'Pending' });
      break;
    }
    if (preview.blocked) {
      if (preview.blocked.startsWith('An effective geographical condition changed')) {
        const boundary = nextEffectiveBoundary(w, order, iso(stepStart), stepEnv.sources, preview.fromDistance);
        if (boundary) result.conditions.push({ at: boundary, orderId: order.id, message: 'Condition boundary on the remaining route.' });
        continue;
      }
      if (waitFor(t, preview.toDistance)) continue;
      result.blocked = preview.blocked;
      break;
    }
    if (preview.consumedSeconds <= executionTolerance.seconds) break;
  }
  if (step >= stepLimit && t < limit - executionTolerance.seconds * seconds && !pending) {
    // v0.6.3: never stop silently. The clock still reaches the target; the formation stays where the last step left it.
    result.blocked ??= 'Simulation step limit reached (' + stepLimit + ' steps) at ' + iso(t).slice(0, 16).replace('T', ' ') +
      '. Movement after this time was not simulated; advance again or review the route conditions.';
    result.diagnostics.push(result.blocked);
  }
  // v0.6.3: a departure scheduled exactly at the target starts in this advancement with no movement yet.
  if (!pending && !open() && Math.abs(Math.max(t, limit) - limit) < seconds && w.campaign.schedules.some((item) => item.subjectId === subjectId &&
      item.status === 'Scheduled' && Math.abs(Date.parse(item.departureAt) - limit) <= executionTolerance.seconds * seconds))
    await depart(w, subjectId, limit, limit + 1, options, result);
  const end = pending ? t : Math.max(t, limit);
  const pose = resolvePoses(w.military.records).get(subjectId)!;
  result.endAt = iso(end); result.regionId = region;
  result.campaignSeconds = (end - Date.parse(result.startAt)) / seconds;
  result.toPosition = pose.coordinates; result.toHeading = pose.heading;
  const campaign = w.campaign;
  const clock: SubjectClock = { subjectId, regionId: region, lastSimulatedAt: iso(Math.max(end, Date.parse(row?.lastSimulatedAt ?? iso(end)))),
    position: pose.coordinates, override: options.override ? { reason: options.override.reason, at: new Date().toISOString(), fromRegionId: options.override.fromRegionId } : row?.override };
  w.campaign = { ...campaign, subjects: [...campaign.subjects.filter((item) => item.subjectId !== subjectId), clock],
    transfers: pending ? [...campaign.transfers.filter((item) => item.subjectId !== subjectId), pending] : campaign.transfers };
  return result;
}

/** Start the subject's next scheduled departure inside the window. Returns the departure time, or undefined. */
async function depart(w: Working, subjectId: string, t: number, limit: number, options: SimulateOptions, result: SubjectAdvance) {
  const schedule = w.campaign.schedules.filter((item) => item.subjectId === subjectId && item.status === 'Scheduled')
    .sort((a, b) => a.departureAt.localeCompare(b.departureAt) || a.createdAt.localeCompare(b.createdAt))[0];
  if (!schedule) return undefined;
  const at = Math.max(t, Date.parse(schedule.departureAt));
  if (at >= limit) return undefined;
  const fail = (message: string) => {
    updateSchedule(w, { ...schedule, diagnostic: message });
    options.scheduleNotes.push({ scheduleId: schedule.id, orderId: schedule.orderId, message });
    result.diagnostics.push(message);
    return undefined;
  };
  const order = w.orders.find((item) => item.id === schedule.orderId);
  if (!order) return fail('The movement order is unavailable.');
  const stepEnv = { ...options.env, at: iso(at) };
  let readiness = orderReadiness(w, order, stepEnv);
  if (readiness.terrain !== 'Current' && readiness.planning === 'Ready') {
    const assessment = await assessRouteStreamed(w, order, stepEnv);
    w.assessments = [...w.assessments.filter((item) => item.orderId !== order.id), assessment];
    readiness = orderReadiness(w, order, stepEnv);
    result.conditions.push({ at: iso(at), orderId: order.id, message: 'The route was assessed at departure (' + assessment.summary.feasibility + ').' });
  }
  if (!readiness.eligible) return fail('Departure pending: ' + readiness.reasons.join(' '));
  try {
    const { execution } = startExecution(w, order.id, stepEnv);
    w.executions = [...w.executions, execution];
    updateSchedule(w, { ...schedule, status: 'Started', executionId: execution.id, diagnostic: undefined });
    result.departures.push({ scheduleId: schedule.id, orderId: order.id, at: iso(at) });
    return at;
  } catch (error) {
    return fail('Departure pending: ' + (error instanceof Error ? error.message : String(error)));
  }
}

function updateSchedule(w: Working, schedule: ScheduledDeparture) {
  w.campaign = { ...w.campaign, schedules: w.campaign.schedules.map((item) => item.id === schedule.id
    ? { ...schedule, updatedAt: new Date().toISOString(), revision: uid() } : item) };
}

/**
 * Reassess the remaining route at the current campaign time and adopt the result for the execution. Committed progress
 * is kept. Movement may then continue up to any newly effective obstacle, where the execution stops.
 */
async function adoptAssessment(w: Working, execution: MovementExecution, env: AssessmentEnvironment) {
  const order = w.orders.find((item) => item.id === execution.orderId)!;
  const assessment: RouteAssessment = await assessRouteStreamed(w, order, env);
  w.assessments = [...w.assessments.filter((item) => item.orderId !== order.id), assessment];
  let transition = execution.transition;
  if (transition) {
    const current = assessment.transitions.find((item) => item.toLegId === transition!.toLegId);
    if (!current) return { error: 'The active transportation transition changed. Reconcile the execution.' };
    const spent = (transition.totalSeconds ?? current.seconds) - transition.remainingSeconds;
    transition = { toLegId: current.toLegId, totalSeconds: current.seconds, remainingSeconds: Math.max(0, current.seconds - Math.max(0, spent)) };
  }
  const next = { ...execution, dependencies: assessment.dependencies, transition, updatedAt: new Date().toISOString(), revision: uid() };
  w.executions = w.executions.map((item) => item.id === next.id ? next : item);
  return { execution: next, assessment };
}

function conditionChanges(s: Scenario, request: AdvanceRequest, targets: Map<string, number>, env: AssessmentEnvironment) {
  const from = Math.min(...[...targets.keys()].map((id) => Date.parse(regionById(s.campaign, id).at)));
  const to = Math.max(...targets.values());
  const names = new Map(s.features.map((item) => [item.id, item.name]));
  void request; void env;
  return s.infrastructureConditions.filter((item) => item.enabled).flatMap((item) => [
    ...(item.effectiveFrom && Date.parse(item.effectiveFrom) > from && Date.parse(item.effectiveFrom) <= to ? [{ at: item.effectiveFrom, message: (names.get(item.featureId) ?? item.featureId) + ' becomes ' + item.condition.toLowerCase() }] : []),
    ...(item.effectiveUntil && Date.parse(item.effectiveUntil) > from && Date.parse(item.effectiveUntil) <= to ? [{ at: item.effectiveUntil, message: (names.get(item.featureId) ?? item.featureId) + ' ' + item.condition.toLowerCase() + ' condition ends' }] : []),
  ]).sort((a, b) => a.at.localeCompare(b.at));
}

/** A stable digest of the proposed outcome, independent of generated identifiers and wall-clock times. */
function outcomeDigest(next: Scenario, results: SubjectAdvance[], resources: ResourceSummary = emptySummary(), air: MissionProgress[] = []) {
  const round = (value: number) => Math.round(value * 1e6) / 1e6;
  return fingerprint([next.campaign.regions.map((item) => [item.id, item.at]),
    results.map((item) => [item.subjectId, item.regionId, item.endAt, round(item.travelledMeters), item.toPosition.map(round), item.blocked ?? '',
      item.transfers.map((transfer) => [transfer.toRegionId, transfer.at, transfer.status]), item.departures.map((departure) => [departure.orderId, departure.at])]),
    next.campaign.transfers.map((item) => [item.subjectId, item.toRegionId, item.arrivalAt]),
    next.campaign.schedules.map((item) => [item.id, item.status, item.diagnostic ?? '']),
    resources.entries.map((item) => [item.entityId, item.resourceId, round(item.used)]), resources.limit?.message ?? '',
    air.map((item) => [item.missionId, item.status, item.phase, item.endAt, round(item.flownMeters), item.toPosition, item.fuelLoad, item.diagnostics]),
    next.aviation.missions.map((item) => [item.id, item.status, item.flight, item.outcome]), next.aviation.carrierMotion]);
}

/** One journal event describing a committed advancement, with codes for each kind of change it contains. */
export function advancementEvent(before: Scenario, preview: CampaignPreview, reason?: string): JournalEvent {
  const codes = new Set<EventKind>(['Campaign advanced']);
  const changes: JournalEvent['changes'] = preview.regions.filter((item) => item.from !== item.to)
    .map((item) => ({ recordId: item.id, name: 'Region ' + item.name, fields: { clock: { before: item.from, after: item.to } } }));
  for (const item of preview.subjects) {
    if (item.departures.length) codes.add('Execution started');
    if (item.arrivals.length) codes.add('Execution completed');
    if (item.travelledMeters > 0) codes.add('Execution advanced');
    if (item.transfers.some((transfer) => transfer.status !== 'Pending')) codes.add('Regional transfer');
    if (item.transfers.some((transfer) => transfer.status === 'Pending')) codes.add('Regional transfer pending');
    changes.push({ recordId: item.subjectId, name: item.name, fields: {
      position: { before: item.fromPosition, after: item.toPosition }, ...(item.fromHeading !== item.toHeading ? { heading: { before: item.fromHeading, after: item.toHeading } } : {}),
      lastSimulatedAt: { before: item.startAt, after: item.endAt }, region: { before: item.fromRegionId, after: item.regionId },
      movement: { after: { travelledMeters: item.travelledMeters, movingSeconds: item.movingSeconds, waitingSeconds: item.waitingSeconds, campaignSeconds: item.campaignSeconds,
        departures: item.departures, arrivals: item.arrivals, transfers: item.transfers, blocked: item.blocked } } } });
  }
  for (const item of preview.airMissions) {
    if (item.events.some((entry) => entry.phase === 'Outbound')) codes.add('Air mission launched');
    if (item.status === 'Completed') codes.add('Air mission completed');
    if (item.status === 'Interrupted') codes.add('Air mission interrupted');
    if (item.airborneSeconds > 0 || item.fromPhase !== item.phase) codes.add('Air mission advanced');
    if (item.fuelLoad?.loaded) codes.add('Resource consumption');
    if (item.diagnostics.some((text) => /fuel.+exhausted/i.test(text))) codes.add('Resource exhaustion');
    if (item.events.some((event) => event.message.includes('synchronized campaign region'))) codes.add('Regional transfer');
    if (item.events.some((event) => event.message.includes('held at the regional boundary'))) codes.add('Regional transfer pending');
    const previous = before.aviation.missions.find((mission) => mission.id === item.missionId);
    const next = preview.next.aviation.missions.find((mission) => mission.id === item.missionId);
    changes.push({ recordId: item.missionId, name: item.name, fields: {
      status: { before: previous?.status, after: item.status }, flight: { before: previous?.flight, after: next?.flight },
      outcome: { before: previous?.outcome, after: next?.outcome }, phaseEvents: { after: item.events },
      airborneFuelBurned: { after: item.litres }, rehosted: { after: item.rehosted },
    } });
    if (item.fuelLoad) changes.push({ recordId: item.fuelLoad.hostId, name: 'Aviation fuel loaded', fields: {
      aviationFuel: { before: item.fuelLoad.before, after: item.fuelLoad.after },
      transfer: { after: { missionId: item.missionId, litres: item.fuelLoad.loaded, at: item.fuelLoad.at } },
    } });
  }
  if (preview.resources?.entries.some((item) => item.used > 0)) codes.add('Resource consumption');
  if (preview.resources?.limit || preview.resources?.shortages.length) codes.add('Resource exhaustion');
  changes.push(...consumptionChanges(preview.resources ?? emptySummary()));
  const advanced = preview.regions.filter((item) => item.advancing);
  const summary = 'Campaign advanced · ' + advanced.map((item) => item.name + ' to ' + item.to.slice(0, 16).replace('T', ' ')).join(', ') +
    ' · ' + preview.subjects.filter((item) => item.travelledMeters > 0).length + ' formations moved' + (preview.airMissions.length ? ' · ' + preview.airMissions.length + ' air missions processed' : '');
  return administrativeEvent({ scenarioId: before.id, campaignDate: preview.next.campaignDate }, 'Campaign advanced', summary, changes, reason, [...codes]);
}

/**
 * Commit a previewed advancement. The preview is rejected when the scenario changed since it was made, or when the
 * recomputed outcome differs. Regional clocks, positions, executions, assessments, simulation clocks, schedules,
 * transfers and the journal change together.
 */
export async function commitCampaignAdvance(scenario: Scenario, preview: CampaignPreview, env: AssessmentEnvironment, reason?: string) {
  if (campaignGuard(scenario, env) !== preview.guard) throw Error('The scenario changed after this preview. Preview the advancement again.');
  const checked = await previewCampaignAdvance(scenario, preview.request, env);
  if (checked.digest !== preview.digest) throw Error('The proposed advancement no longer matches the scenario. Preview it again.');
  const event = advancementEvent(scenario, checked, reason);
  return { scenario: { ...checked.next, journal: [...scenario.journal, event] }, preview: checked, event };
}

/**
 * Administrator override for a pending transfer: admit the formation into its destination region now and let it
 * continue up to its origin region's clock. Its own simulation clock still never repeats time, so the destination
 * region will not move it again until its clock passes the formation's clock.
 */
export async function previewTransferOverride(scenario: Scenario, transferId: string, reason: string, env: AssessmentEnvironment) {
  const transfer = scenario.campaign.transfers.find((item) => item.id === transferId);
  if (!transfer) throw Error('The pending transfer is unavailable.');
  if (!reason.trim()) throw Error('Record a reason for the synchronization override.');
  const w: Working = { ...scenario, campaign: { ...scenario.campaign, transfers: scenario.campaign.transfers.filter((item) => item.id !== transferId) } };
  const originClock = Date.parse(regionById(scenario.campaign, transfer.fromRegionId).at);
  const scheduleNotes: { scheduleId: string; orderId: string; message: string }[] = [];
  const result = await simulate(w, transfer.subjectId, { regionId: transfer.toRegionId, startAt: Date.parse(transfer.arrivalAt),
    limit: (id) => Date.parse(regionById(scenario.campaign, id).at), env, scheduleNotes,
    override: { reason: reason.trim(), limit: originClock, fromRegionId: transfer.fromRegionId } });
  const next = { ...w, campaign: { ...w.campaign, revision: uid() } };
  return { request: { regionIds: [], override: transferId } as AdvanceRequest & { override: string }, guard: campaignGuard(scenario, env),
    regions: scenario.campaign.regions.map((region) => ({ id: region.id, name: region.name, color: region.color, from: region.at, to: region.at, advancing: false })),
    subjects: result ? [result] : [], schedules: scheduleNotes, conditionChanges: [], pendingTransfers: next.campaign.transfers,
    resources: result?.resources ?? emptySummary(), airMissions: [] as MissionProgress[],
    digest: outcomeDigest(next, result ? [result] : []), next, reason: reason.trim() };
}

export async function commitTransferOverride(scenario: Scenario, preview: Awaited<ReturnType<typeof previewTransferOverride>>, env: AssessmentEnvironment) {
  if (campaignGuard(scenario, env) !== preview.guard) throw Error('The scenario changed after this preview. Preview the override again.');
  const checked = await previewTransferOverride(scenario, preview.request.override, preview.reason, env);
  if (checked.digest !== preview.digest) throw Error('The proposed override no longer matches the scenario. Preview it again.');
  const event = administrativeEvent({ scenarioId: scenario.id, campaignDate: scenario.campaignDate }, 'Synchronization override',
    'Synchronization override · ' + (checked.subjects[0]?.name ?? 'formation'), advancementEvent(scenario, checked as unknown as CampaignPreview).changes.filter((item) => item.recordId !== ''),
    checked.reason, ['Synchronization override', 'Regional transfer']);
  return { scenario: { ...checked.next, journal: [...scenario.journal, event] }, preview: checked, event };
}

/** Keep a formation at the boundary in its origin region: the transfer is withdrawn and its execution paused. */
export function holdTransfer(scenario: Scenario, transferId: string, reason: string) {
  const transfer = scenario.campaign.transfers.find((item) => item.id === transferId);
  if (!transfer) throw Error('The pending transfer is unavailable.');
  if (!reason.trim()) throw Error('Record a reason for holding the formation.');
  const executions = scenario.executions.map((item) => item.id === transfer.executionId && item.status === 'Active'
    ? { ...item, status: 'Paused' as const, updatedAt: new Date().toISOString(), revision: uid() } : item);
  const campaign = { ...scenario.campaign, transfers: scenario.campaign.transfers.filter((item) => item.id !== transferId), revision: uid() };
  const event = administrativeEvent({ scenarioId: scenario.id, campaignDate: scenario.campaignDate }, 'Synchronization override',
    'Transfer withdrawn · formation held at the boundary', [{ recordId: transfer.subjectId, name: 'Pending transfer', fields: { transfer: { before: transfer, after: undefined } } }],
    reason.trim(), ['Synchronization override', 'Execution paused']);
  return { ...scenario, executions, campaign, journal: [...scenario.journal, event] };
}

export const positionChanged = (a: Location, b: Location) => metresBetween(a, b) > executionTolerance.positionMetres;
