import type { Scenario } from '../model.js';
import type { Location } from '../military/positions.js';
import { metresBetween, routeMetrics } from './geometry.js';
import { atJunction, coordinateAt, getComponent, infrastructureIndex, traceBetween } from './infrastructure.js';
import { defaultModes, orderSchema, type Leg, type MovementOrder, type Waypoint } from './schema.js';
import { describeSubject } from './subjects.js';

const uid = () => crypto.randomUUID();
const now = () => new Date().toISOString();
export type MovementContext = Pick<Scenario, 'id' | 'campaignDate' | 'military' | 'features' | 'layers' | 'orders' | 'movementModes'>;
export const modesFor = (scenario: MovementContext) => scenario.movementModes ?? defaultModes;
const modeSignature = (scenario: MovementContext, order: MovementOrder) => JSON.stringify(modesFor(scenario)
  .filter((mode) => order.legs.some((leg) => leg.mode === mode.id)).sort((a, b) => a.id.localeCompare(b.id)));
export function newOrder(scenario: MovementContext, subjectId: string): MovementOrder {
  const subject = describeSubject(scenario.military.records, subjectId);
  if (!subject?.independent || !subject.pose) throw Error('Choose an independent naval or ground subject. Attached units require detachment first.');
  const timestamp = now(), coordinates = subject.pose.coordinates;
  return { id: uid(), revision: uid(), scenarioId: scenario.id, subjectId, name: subject.record.name + ' route', status: 'Draft',
    origin: { type: 'Current position', coordinates }, plannedFrom: coordinates,
    waypoints: [{ id: uid(), coordinates }], legs: [],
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
};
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
  if (subject?.pose && (metresBetween(subject.pose.coordinates, order.plannedFrom) > 1 ||
    (order.origin.type === 'Current position' && metresBetween(subject.pose.coordinates, order.origin.coordinates) > 1)))
    add('stale-origin', 'error', 'The subject position changed. Rebase or choose an explicit planned departure.');
  if (order.snapshot && (subject?.signature !== order.snapshot.signature || (order.status === 'Ready' && modeSignature(scenario, order) !== order.snapshot.modes)))
    add('stale-subject', 'error', 'Participants, headings, templates or modes changed. Review and refresh the snapshot.');
  if (order.origin.type === 'Planned departure') add('future-origin', 'warning', 'Review the future departure location against the current subject position.');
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
      const metadata = component?.feature.properties;
      const effective = metadata?.effectiveDate;
      const condition = typeof metadata?.condition === 'string' ? metadata.condition.trim().toLowerCase() : undefined;
      const beforeAvailable = typeof effective === 'string' && /^\d{4}-\d{2}-\d{2}/.test(effective) &&
        (order.requestedDeparture ?? scenario.campaignDate).slice(0, 10) < effective.slice(0, 10);
      if (beforeAvailable || condition === 'closed' || condition === 'destroyed')
        add('availability', 'warning', 'The source is marked closed, destroyed or unavailable on the planning date.',
          { legId: leg.id, featureId: from.featureId });
      if (!leg.vertices || !captured || captured.length !== vertices.length ||
        captured.some((point, j) => metresBetween(point, vertices[j]) > 1) ||
        (mode?.infrastructure && mode.infrastructure !== component?.kind))
        add('stale-trace', 'error', 'The captured trace no longer matches its required source. Retrace it or switch to a free leg.',
          { legId: leg.id, featureId: from.featureId });
    }
  }
  if (checkConflicts && subject) {
    const moving = new Set([...subject.active, ...subject.passive].map((item) => item.id));
    for (const other of scenario.orders) {
      if (other.id !== order.id && other.status === 'Ready' && other.snapshot?.participantIds.some((id) => moving.has(id)) &&
        !validateOrder(scenario, other, false).some((issue) => issue.severity === 'error'))
        add('conflict', 'error', 'Ready order overlaps physical participants: ' + other.name, { entityId: other.subjectId });
    }
  }
  add('terrain-unknown', 'info', 'Historical land, water and terrain feasibility are unverified.');
  return issues;
}

const requiresAcknowledgement = (order: MovementOrder, issues: Diagnostic[]) =>
  !order.acknowledgement && issues.some((issue) => issue.code === 'availability' || issue.code === 'future-origin');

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
      throw Error('Record an acknowledgement for the planned departure or source availability warning.');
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
