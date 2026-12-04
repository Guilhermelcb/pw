import type { Scenario } from '../model.js';
import type { Location } from '../military/positions.js';
import { metresBetween, routeMetrics } from './geometry.js';
import { atJunction, coordinateAt, getComponent, infrastructureIndex, traceBetween } from './infrastructure.js';
import { defaultModes, orderSchema, type Acknowledgement, type Leg, type MovementOrder, type Waypoint } from './schema.js';
import { describeSubject } from './subjects.js';
import { fingerprint } from '../hash.js';
import { effectiveInfrastructure } from './characteristics.js';

const uid = () => crypto.randomUUID();
const now = () => new Date().toISOString();
export type MovementContext = Pick<Scenario, 'id' | 'campaignDate' | 'military' | 'features' | 'layers' | 'orders' | 'movementModes'>
  & Partial<Pick<Scenario, 'executions' | 'infrastructureConditions'>>;
/** Executions that still hold their participants. */
export const openExecution = (status: string) => status === 'Active' || status === 'Paused';
export const modesFor = (scenario: Pick<Scenario, 'movementModes'>) => scenario.movementModes ?? defaultModes;
const modeSignature = (scenario: MovementContext, order: MovementOrder) => JSON.stringify(modesFor(scenario)
  .filter((mode) => order.legs.some((leg) => leg.mode === mode.id)).sort((a, b) => a.id.localeCompare(b.id)));
export function newOrder(scenario: MovementContext, subjectId: string): MovementOrder {
  const subject = describeSubject(scenario.military.records, subjectId);
  if (!subject?.independent || !subject.pose) throw Error('Choose an independent naval or ground subject. Attached units require detachment first.');
  const timestamp = now(), coordinates = subject.pose.coordinates;
  return { id: uid(), revision: uid(), scenarioId: scenario.id, subjectId, name: subject.record.name + ' route', status: 'Draft',
    origin: { type: 'Current position', coordinates }, plannedFrom: coordinates,
    waypoints: [{ id: uid(), coordinates }], legs: [], acknowledgements: [],
    snapshot: { signature: subject.signature, participantIds: [...subject.active, ...subject.passive].map((item) => item.id), modes: '[]' }, createdAt: timestamp, updatedAt: timestamp };
}

export function editWaypoints(order: MovementOrder, waypoints: Waypoint[], mode: string): MovementOrder {
  const old = new Map(order.legs.map((leg) => [JSON.stringify([leg.from, leg.to]), leg]));
  const positions = new Map(order.waypoints.map((item) => [item.id, item.coordinates]));
  const legs = waypoints.slice(1).map((item, i): Leg => {
    const start = waypoints[i];
    const leg = old.get(JSON.stringify([start.id, item.id]));
    if (leg) return metresBetween(positions.get(start.id)!, start.coordinates) < 0.01 &&
      metresBetween(positions.get(item.id)!, item.coordinates) < 0.01 ? leg : { ...leg, trace: undefined, vertices: undefined };
    return { id: uid(), from: start.id, to: item.id, mode };
  });
  return { ...order, waypoints, legs, status: 'Draft' };
}

export function reverseRoute(order: MovementOrder): MovementOrder {
  const waypoints = [...order.waypoints].reverse();
  if (waypoints.length < 2) return order;
  return { ...order, status: 'Draft', origin: { type: 'Planned departure', coordinates: waypoints[0].coordinates },
    waypoints, legs: [...order.legs].reverse().map(({ from, to, vertices, trace, ...leg }) => ({
      ...leg, from: to, to: from, vertices: vertices && [...vertices].reverse(),
      trace: trace && { start: trace.end, end: trace.start },
    })) };
}

export function captureTrace(scenario: MovementContext, order: MovementOrder, legId: string) {
  const leg = order.legs.find((item) => item.id === legId);
  const start = order.waypoints.find((point) => point.id === leg?.from), end = order.waypoints.find((point) => point.id === leg?.to);
  if (!leg || !start || !end) throw Error('Choose a connected leg.');
  const index = infrastructureIndex(scenario.features, scenario.layers);
  for (const ref of [start.infrastructure, end.infrastructure]) {
    if (!ref) continue;
    const same = (test?: typeof ref) => test && test.featureId === ref.featureId && test.component === ref.component;
    const from = same(start.infrastructure) ? start.infrastructure : atJunction(index, ref, start.coordinates);
    const to = same(end.infrastructure) ? end.infrastructure : atJunction(index, ref, end.coordinates);
    if (!from || !to) continue;
    const vertices = traceBetween(index, from, to);
    if (metresBetween(vertices[0], start.coordinates) > 1 || metresBetween(vertices.at(-1)!, end.coordinates) > 1) continue;
    return { ...order, status: 'Draft' as const, legs: order.legs.map((item) => item.id === legId
      ? { ...item, vertices, trace: { start: from, end: to } } : item) };
  }
  throw Error('Snap both ends to the same line or a shared junction within 1 m. For a gap, add an explicit connecting leg.');
}

export type Diagnostic = {
  code: string; severity: 'error' | 'warning' | 'info'; message: string;
  legId?: string; waypointId?: string; featureId?: string; entityId?: string;
  /** Present on warnings that an administrator may acknowledge. Changes whenever the underlying condition changes. */
  fingerprint?: string;
};
/** Diagnostic codes that can be acknowledged. Errors are never acknowledgeable. */
export const acknowledgeableCodes = new Set(['availability', 'future-origin']);
const targetOf = (issue: Diagnostic) => ({ legId: issue.legId, waypointId: issue.waypointId, entityId: issue.entityId, featureId: issue.featureId });
const sameTarget = (a: Acknowledgement['target'], b: Acknowledgement['target']) =>
  (a.legId ?? '') === (b.legId ?? '') && (a.waypointId ?? '') === (b.waypointId ?? '') &&
  (a.entityId ?? '') === (b.entityId ?? '') && (a.featureId ?? '') === (b.featureId ?? '');
export const acknowledges = (ack: Acknowledgement, issue: Diagnostic) => issue.severity === 'warning' && !!issue.fingerprint &&
  acknowledgeableCodes.has(issue.code) && ack.code === issue.code && ack.fingerprint === issue.fingerprint && sameTarget(ack.target, targetOf(issue));
/** Warnings that still need a matching, current acknowledgement. */
export const unacknowledged = (order: MovementOrder, issues: Diagnostic[]) => issues.filter((issue) =>
  issue.severity === 'warning' && acknowledgeableCodes.has(issue.code) && !(order.acknowledgements ?? []).some((ack) => acknowledges(ack, issue)));
/** Record an acknowledgement for one current diagnostic. */
export function acknowledge(order: MovementOrder, issue: Diagnostic, reason: string, actor = 'Local administrator'): MovementOrder {
  if (issue.severity !== 'warning' || !issue.fingerprint || !acknowledgeableCodes.has(issue.code))
    throw Error('Only reviewable warnings can be acknowledged. Integrity errors must be corrected.');
  if (!reason.trim()) throw Error('Record a reason for the acknowledgement.');
  const ack: Acknowledgement = { id: uid(), code: issue.code, target: targetOf(issue), fingerprint: issue.fingerprint, actor,
    reason: reason.trim(), at: now() };
  return { ...order, acknowledgements: [...(order.acknowledgements ?? []).filter((item) => !sameTarget(item.target, ack.target) || item.code !== ack.code), ack] };
}
/** Acknowledgements whose condition no longer matches a current diagnostic. They are retained but no longer authorize. */
export const staleAcknowledgements = (order: MovementOrder, issues: Diagnostic[]) =>
  (order.acknowledgements ?? []).filter((ack) => !issues.some((issue) => acknowledges(ack, issue)));

/** Physical participants of an order, recomputed from authoritative records and unioned with its stored snapshot. */
export function heldParticipants(scenario: MovementContext, subjectId: string, stored: string[] = []) {
  const subject = describeSubject(scenario.military.records, subjectId);
  return new Set([subjectId, ...stored, ...(subject ? [subject.record.id, ...subject.active, ...subject.passive].map((item) => typeof item === 'string' ? item : item.id) : [])]);
}
export function validateOrder(scenario: MovementContext, order: MovementOrder, checkConflicts = true) {
  const issues: Diagnostic[] = [];
  const add = (code: string, severity: Diagnostic['severity'], message: string, link: Partial<Diagnostic> = {}) =>
    issues.push({ code, severity, message, ...link });
  const subject = describeSubject(scenario.military.records, order.subjectId);
  if (order.scenarioId !== scenario.id) add('scenario', 'error', 'This order belongs to another scenario.');
  if (!subject?.independent) add('subject', 'error', subject?.detachFirst ? 'Detach the subject before planning a separate route.'
    : 'The movement subject is missing or is outside the supported ground and naval domains.', { entityId: order.subjectId });
  if (order.waypoints.length < 2) add('waypoints', 'error', 'Place a destination waypoint.');
  const first = order.waypoints[0];
  if (!first || metresBetween(first.coordinates, order.origin.coordinates) > 1) add('origin', 'error', 'The first waypoint must match the planned origin.');
  // Once execution has started, the subject leaves the origin by design; execution review tracks position instead.
  const execution = scenario.executions?.find((item) => item.orderId === order.id && item.status !== 'Cancelled');
  if (!execution && subject?.pose && (metresBetween(subject.pose.coordinates, order.plannedFrom) > 1 ||
    (order.origin.type === 'Current position' && metresBetween(subject.pose.coordinates, order.origin.coordinates) > 1)))
    add('stale-origin', 'error', 'The subject position changed. Rebase or choose an explicit planned departure.');
  if (order.snapshot && ((execution ? subject?.structureSignature !== execution.structureSignature : subject?.signature !== order.snapshot.signature) ||
    (order.status === 'Ready' && modeSignature(scenario, order) !== order.snapshot.modes)))
    add('stale-subject', 'error', 'Participants, headings, templates or modes changed. Review and refresh the snapshot.');
  if (order.origin.type === 'Planned departure' && !execution) add('future-origin', 'warning', 'Review the future departure location against the current subject position.',
    { entityId: order.subjectId, fingerprint: fingerprint(['future-origin', order.origin.coordinates, subject?.pose?.coordinates ?? null, order.requestedDeparture ?? null]) });
  if (order.snapshot && subject) {
    const recomputed = new Set([...subject.active, ...subject.passive].map((item) => item.id));
    const stored = new Set(order.snapshot.participantIds);
    if (recomputed.size !== stored.size || [...recomputed].some((id) => !stored.has(id)))
      add('snapshot-participants', 'error', 'The stored participant list does not match the recomputed physical group. Refresh participants.', { entityId: order.subjectId });
  }
  const modes = new Map(modesFor(scenario).map((mode) => [mode.id, mode]));
  const hasInfrastructure = order.legs.some((leg) => leg.trace) || order.waypoints.some((point) => point.infrastructure);
  const index = hasInfrastructure ? infrastructureIndex(scenario.features, scenario.layers) : undefined;
  const poses = order.waypoints.some((point) => point.installationId) ? new Map(scenario.military.records.map((item) => [item.id, item])) : undefined;
  for (const point of order.waypoints) {
    if (point.infrastructure) {
      const captured = coordinateAt(index!, point.infrastructure);
      if (!captured || metresBetween(captured, point.coordinates) > 1)
        add('stale-snap', 'error', 'Snapped infrastructure changed. Snap the waypoint again or clear its reference.',
          { waypointId: point.id, featureId: point.infrastructure.featureId });
    }
    if (point.crossingId) {
      const crossing = scenario.features.find((item) => item.id === point.crossingId);
      if (crossing?.geometry.type !== 'Point' || !crossing.properties.crossing ||
        metresBetween([crossing.geometry.coordinates[0], crossing.geometry.coordinates[1]], point.coordinates) > 2)
        add('stale-crossing', 'error', 'The referenced crossing moved or was removed. Select the crossing again.', { waypointId: point.id, featureId: point.crossingId });
    }
    if (point.installationId) {
      const installation = poses?.get(point.installationId);
      if (installation?.kind !== 'installation' || installation.position.mode !== 'independent' ||
        metresBetween(installation.position.coordinates, point.coordinates) > 1)
        add('stale-installation', 'error', 'The referenced installation moved or was removed.', { waypointId: point.id, entityId: point.installationId });
    }
  }
  if (order.legs.length !== Math.max(0, order.waypoints.length - 1)) add('connectivity', 'error', 'Adjacent waypoints must have one leg each.');
  for (const [i, data] of routeMetrics(order).legs.entries()) {
    const { leg, vertices, length } = data, mode = modes.get(leg.mode), start = order.waypoints[i], end = order.waypoints[i + 1];
    if (leg.from !== start?.id || leg.to !== end?.id || !vertices.length ||
      metresBetween(start.coordinates, vertices[0]) > 1 || metresBetween(end.coordinates, vertices.at(-1)!) > 1)
      add('connectivity', 'error', 'Leg vertices must connect adjacent waypoints.', { legId: leg.id });
    if (length <= 0.01) add('zero-length', 'error', 'Remove or move the repeated waypoint.', { legId: leg.id });
    if (!mode || mode.domain !== subject?.domain)
      add('mode', 'error', 'This transportation mode is unavailable for the subject domain.', { legId: leg.id });
    if (mode?.infrastructure && !leg.trace)
      add('trace-required', 'error', 'Trace the required historical infrastructure or choose a free-plot mode.', { legId: leg.id });
    if (leg.trace) {
      const { start: from, end: to } = leg.trace, component = getComponent(index!, from);
      let captured: Location[] | undefined;
      try { captured = traceBetween(index!, from, to); } catch { /* diagnostics preserve the planned geometry */ }
      const date = order.requestedDeparture ?? scenario.campaignDate;
      const state = component && effectiveInfrastructure(scenario, component.feature, date);
      if (state && (!state.available || state.condition === 'Closed' || state.condition === 'Destroyed'))
        add('availability', 'warning', 'The source is marked closed, destroyed or unavailable on the planning date.',
          { legId: leg.id, featureId: from.featureId, fingerprint: fingerprint(['availability', component.revision, state.condition, state.availableFrom ?? null,
            state.availableUntil ?? null, state.conditionId ?? null, state.conditionRevision ?? null, date.slice(0, 10)]) });
      if (!leg.vertices || !captured || captured.length !== vertices.length ||
        captured.some((point, j) => metresBetween(point, vertices[j]) > 1) ||
        (mode?.infrastructure && mode.infrastructure !== component?.kind))
        add('stale-trace', 'error', 'The captured trace no longer matches its required source. Retrace it or switch to a free leg.',
          { legId: leg.id, featureId: from.featureId });
    }
  }
  if (checkConflicts && subject) {
    const moving = heldParticipants(scenario, order.subjectId);
    for (const other of scenario.orders) {
      if (other.id === order.id || other.status !== 'Ready' || scenario.executions?.some((item) => item.orderId === other.id && item.status === 'Completed')) continue;
      const held = heldParticipants(scenario, other.subjectId, other.snapshot?.participantIds);
      if ([...held].some((id) => moving.has(id)) && !validateOrder(scenario, other, false).some((issue) => issue.severity === 'error'))
        add('conflict', 'error', 'Ready order overlaps physical participants: ' + other.name, { entityId: other.subjectId });
    }
    for (const execution of scenario.executions ?? []) {
      if (execution.orderId === order.id || !openExecution(execution.status)) continue;
      const held = heldParticipants(scenario, execution.subjectId, execution.participantIds);
      if ([...held].some((id) => moving.has(id)))
        add('execution-conflict', 'error', 'A participant is already moving under another active or paused execution.', { entityId: execution.subjectId });
    }
  }
  add('terrain-unknown', 'info', 'Historical land, water and terrain feasibility are unverified.');
  return issues;
}

const requiresAcknowledgement = (order: MovementOrder, issues: Diagnostic[]) => unacknowledged(order, issues).length > 0;

export function reviewState(scenario: MovementContext, order: MovementOrder) {
  if (order.status !== 'Ready') return order.status;
  const issues = validateOrder(scenario, order);
  return !order.snapshot || issues.some((issue) => issue.severity === 'error') || requiresAcknowledgement(order, issues)
    ? 'Requires review' : order.status;
}

export function refreshOrder(scenario: MovementContext, order: MovementOrder, rebase = false) {
  const subject = describeSubject(scenario.military.records, order.subjectId);
  if (!subject?.independent || !subject.pose) throw Error('The movement subject is unavailable.');
  const { coordinates } = subject.pose;
  const current = rebase || order.origin.type === 'Current position';
  if (!rebase && current && metresBetween(order.origin.coordinates, coordinates) > 1)
    throw Error('Rebase the route or set a planned departure before refreshing participants.');
  let next = { ...order, plannedFrom: coordinates, status: 'Draft' as const,
    snapshot: { signature: subject.signature, modes: modeSignature(scenario, order), participantIds: [...subject.active, ...subject.passive].map((item) => item.id) } };
  if (rebase) {
    const first = order.waypoints[0];
    next = { ...next, ...editWaypoints(next, [{ id: first?.id ?? uid(), coordinates }, ...order.waypoints.slice(1)], order.legs[0]?.mode ?? ''), status: 'Draft' };
    next.origin = { type: 'Current position', coordinates };
  }
  return next;
}

export function saveOrder(scenario: MovementContext, input: MovementOrder, status: MovementOrder['status']) {
  let value = orderSchema.parse({ ...input, status, updatedAt: now(), revision: uid() });
  if (value.scenarioId !== scenario.id) throw Error('This order belongs to another scenario.');
  if (status === 'Ready') {
    const issues = validateOrder(scenario, { ...value, status: input.status });
    const errors = issues.filter((issue) => issue.severity === 'error');
    if (errors.length) throw Error(errors.map((issue) => issue.message).join(' '));
    if (requiresAcknowledgement(value, issues))
      throw Error('Record a condition-specific acknowledgement for each planned departure or source availability warning.');
    const { snapshot } = refreshOrder(scenario, value);
    value = { ...value, snapshot };
  }
  if (!value.snapshot && status === 'Draft') {
    const subject = describeSubject(scenario.military.records, value.subjectId);
    if (subject) value = { ...value, snapshot: { signature: subject.signature, modes: modeSignature(scenario, value),
      participantIds: [...subject.active, ...subject.passive].map((item) => item.id) } };
  }
  return value;
}
