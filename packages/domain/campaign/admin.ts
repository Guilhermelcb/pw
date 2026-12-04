import type { Scenario } from '../model.js';
import { administrativeEvent, type EventKind, type JournalEvent } from '../military/journal.js';
import { openExecution, reviewState } from '../movement/orders.js';
import { executionFor } from '../movement/execution.js';
import { clockPositionMetres, governingRegion, isClockRoot, regionAt, regionShapes, subjectTime, transferFor } from './clocks.js';
import { resolvePoses, type Location } from '../military/positions.js';
import { regionSchema, scheduleSchema, type Campaign, type CampaignRegion, type ScheduledDeparture } from './schema.js';

const uid = () => crypto.randomUUID();
const now = () => new Date().toISOString();
const event = (s: Scenario, type: EventKind, summary: string, changes: JournalEvent['changes'], reason?: string) =>
  administrativeEvent({ scenarioId: s.id, campaignDate: s.campaignDate }, type, summary, changes, reason);
const withCampaign = (s: Scenario, campaign: Campaign, journal: JournalEvent) =>
  ({ ...s, campaign: reassignRegions(s, s, { ...campaign, revision: uid() }), journal: [...s.journal, journal] });

function boundaryOf(s: Scenario, featureId: string | undefined) {
  if (!featureId) return undefined;
  const feature = s.features.find((item) => item.id === featureId);
  if (!feature || (feature.geometry.type !== 'Polygon' && feature.geometry.type !== 'MultiPolygon'))
    throw Error('Choose a polygon feature as the region boundary.');
  return feature.id;
}

/**
 * Create an operational region. Its clock starts at the default region's clock: subjects inside it have been
 * simulated up to that time. Clocks only move forward through campaign advancement.
 */
export function createRegion(s: Scenario, input: { name: string; boundaryFeatureId: string; color?: string; at?: string }) {
  const time = now(), base = s.campaign.regions.find((item) => item.isDefault)!;
  const at = input.at ?? base.at;
  if (Date.parse(at) < Date.parse(base.at)) throw Error('A new region cannot start before the campaign-wide clock.');
  const region = regionSchema.parse({ id: uid(), name: input.name, color: input.color, boundaryFeatureId: boundaryOf(s, input.boundaryFeatureId),
    at: new Date(at).toISOString(), createdAt: time, updatedAt: time, revision: uid() });
  return withCampaign(s, { ...s.campaign, regions: [...s.campaign.regions, region] },
    event(s, 'Region created', 'Region created · ' + region.name, [{ recordId: region.id, name: region.name, fields: { region: { after: region } } }]));
}

/** Rename, recolor or change the boundary of a region. The clock is changed only by advancement. */
export function updateRegion(s: Scenario, id: string, patch: Partial<Pick<CampaignRegion, 'name' | 'color' | 'boundaryFeatureId'>>, reason?: string) {
  const before = s.campaign.regions.find((item) => item.id === id);
  if (!before) throw Error('The region is unavailable.');
  if (before.isDefault && patch.boundaryFeatureId) throw Error('The default campaign-wide region has no boundary.');
  const after = regionSchema.parse({ ...before, ...patch, boundaryFeatureId: before.isDefault ? undefined : boundaryOf(s, patch.boundaryFeatureId ?? before.boundaryFeatureId),
    updatedAt: now(), revision: uid() });
  const fields: JournalEvent['changes'][number]['fields'] = {};
  for (const key of ['name', 'color', 'boundaryFeatureId'] as const) if (before[key] !== after[key]) fields[key] = { before: before[key], after: after[key] };
  if (!Object.keys(fields).length) return s;
  return withCampaign(s, { ...s.campaign, regions: s.campaign.regions.map((item) => item.id === id ? after : item) },
    event(s, 'Region modified', 'Region modified · ' + after.name, [{ recordId: id, name: after.name, fields }], reason));
}

/** Remove a region that holds no pending transfers. Its subjects return to whichever region now contains them. */
export function removeRegion(s: Scenario, id: string, reason?: string) {
  const region = s.campaign.regions.find((item) => item.id === id);
  if (!region || region.isDefault) throw Error('The default campaign-wide region cannot be removed.');
  if (s.campaign.transfers.some((item) => item.fromRegionId === id || item.toRegionId === id))
    throw Error('Resolve the pending transfers of this region first.');
  const base = s.campaign.regions.find((item) => item.isDefault)!;
  const subjects = s.campaign.subjects.map((row) => row.regionId === id ? { ...row, regionId: base.id,
    lastSimulatedAt: new Date(Math.max(Date.parse(row.lastSimulatedAt), Date.parse(region.at))).toISOString() } : row);
  return withCampaign(s, { ...s.campaign, regions: s.campaign.regions.filter((item) => item.id !== id), subjects },
    event(s, 'Region removed', 'Region removed · ' + region.name, [{ recordId: id, name: region.name, fields: { region: { before: region } } }], reason));
}

/**
 * Reassess subject regions after regions or their boundaries change (v0.6.3).
 *
 * - A stored clock outside a pending transfer moves to the region that now contains its position. A subject standing
 *   within a metre of its current region's boundary (where a transfer left it) keeps that region.
 * - An independent movement root or installation without a stored clock shares its region's clock. If an edit places it in a region whose clock
 *   differs, it receives a stored clock at its former time, so it neither repeats nor skips simulated time.
 */
export function reassignRegions(before: Pick<Scenario, 'features' | 'campaign' | 'military'>, after: Pick<Scenario, 'features' | 'military'>, campaign: Campaign): Campaign {
  let changed = false;
  const next = { features: after.features, campaign };
  const subjects = campaign.subjects.map((row) => {
    if (transferFor(campaign, row.subjectId)) return row;
    const region = regionAt(next, row.position);
    if (region.id === row.regionId || nearBoundary(next, row.regionId, row.position)) return row;
    changed = true;
    return { ...row, regionId: region.id };
  });
  const previousIds = new Set(before.military.records.map((item) => item.id));
  const clockIds = new Set(subjects.map((row) => row.subjectId));
  const poses = resolvePoses(after.military.records);
  for (const record of after.military.records) {
    if (!isClockRoot(record) || !previousIds.has(record.id) || clockIds.has(record.id) || transferFor(campaign, record.id)) continue;
    const pose = poses.get(record.id);
    if (!pose) continue;
    const old = governingRegion(before, record.id), now = regionAt(next, pose.coordinates);
    if (old.id === now.id || old.at === now.at) continue;
    subjects.push({ subjectId: record.id, regionId: now.id, lastSimulatedAt: subjectTime(before, record.id), position: pose.coordinates });
    changed = true;
  }
  return changed ? { ...campaign, subjects } : campaign;
}

/** Whether a point lies within `metres` of the boundary of a region (the default region has none). */
function nearBoundary(s: Pick<Scenario, 'features' | 'campaign'>, regionId: string, point: Location, metres = clockPositionMetres) {
  const shape = regionShapes(s).shapes.find((item) => item.region.id === regionId);
  if (!shape) return false;
  const k = Math.cos(point[1] * Math.PI / 180) * 111_320, m = 110_540;
  for (const polygon of shape.rings) for (const ring of polygon) for (let i = 1; i < ring.length; i++) {
    for (const shift of [0, 360, -360]) {
      const ax = (ring[i - 1][0] - point[0] - shift) * k, ay = (ring[i - 1][1] - point[1]) * m;
      const bx = (ring[i][0] - point[0] - shift) * k, by = (ring[i][1] - point[1]) * m;
      const dx = bx - ax, dy = by - ay, len = dx * dx + dy * dy;
      const t = len ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len)) : 0;
      if (Math.hypot(ax + t * dx, ay + t * dy) <= metres) return true;
    }
  }
  return false;
}

/**
 * Schedule a Ready order to depart at a campaign time. The departure cannot precede the subject's simulation clock.
 * Terrain eligibility is checked when the regional clock reaches the departure.
 */
export function scheduleDeparture(s: Scenario, orderId: string, departureAt: string, reason?: string) {
  const order = s.orders.find((item) => item.id === orderId);
  if (!order) throw Error('The movement order is unavailable.');
  if (reviewState(s, order) !== 'Ready') throw Error('Prepare a valid Ready order before scheduling it.');
  const execution = executionFor(s, orderId);
  if (execution && openExecution(execution.status)) throw Error('This order is already executing.');
  if (s.campaign.schedules.some((item) => item.orderId === orderId && (item.status === 'Scheduled' || item.status === 'Paused')))
    throw Error('This order already has a scheduled departure. Modify or cancel it instead.');
  const at = Date.parse(departureAt);
  if (!Number.isFinite(at)) throw Error('Enter a departure time.');
  const clock = subjectTime(s, order.subjectId);
  if (at < Date.parse(clock)) throw Error('The departure precedes the formation’s campaign time (' + clock.slice(0, 16).replace('T', ' ') + ' UTC).');
  const time = now();
  const schedule = scheduleSchema.parse({ id: uid(), orderId, subjectId: order.subjectId, departureAt: new Date(at).toISOString(), status: 'Scheduled',
    reason: reason?.trim() || undefined, createdAt: time, updatedAt: time, revision: uid() });
  return withCampaign(s, { ...s.campaign, schedules: [...s.campaign.schedules, schedule] },
    event(s, 'Departure scheduled', 'Departure scheduled · ' + order.name + ' at ' + schedule.departureAt.slice(0, 16).replace('T', ' '),
      [{ recordId: schedule.id, name: order.name, fields: { schedule: { after: schedule } } }], schedule.reason));
}

/** Pause, resume, cancel or retime a scheduled departure that has not started. */
export function modifyDeparture(s: Scenario, id: string, change: { status?: 'Scheduled' | 'Paused' | 'Cancelled'; departureAt?: string }, reason?: string) {
  const before = s.campaign.schedules.find((item) => item.id === id);
  if (!before) throw Error('The scheduled departure is unavailable.');
  if (before.status === 'Started' || before.status === 'Cancelled') throw Error('This departure has already ' + (before.status === 'Started' ? 'started' : 'been cancelled') + '.');
  const departureAt = change.departureAt ? new Date(change.departureAt).toISOString() : before.departureAt;
  if (change.departureAt && Date.parse(departureAt) < Date.parse(subjectTime(s, before.subjectId)))
    throw Error('The departure precedes the formation’s campaign time.');
  const after: ScheduledDeparture = scheduleSchema.parse({ ...before, status: change.status ?? before.status, departureAt,
    diagnostic: change.departureAt ? undefined : before.diagnostic, updatedAt: now(), revision: uid() });
  const order = s.orders.find((item) => item.id === before.orderId);
  return withCampaign(s, { ...s.campaign, schedules: s.campaign.schedules.map((item) => item.id === id ? after : item) },
    event(s, 'Departure modified', 'Scheduled departure ' + after.status.toLowerCase() + ' · ' + (order?.name ?? before.orderId),
      [{ recordId: id, name: order?.name ?? before.orderId, fields: { status: { before: before.status, after: after.status }, departureAt: { before: before.departureAt, after: after.departureAt } } }], reason));
}
