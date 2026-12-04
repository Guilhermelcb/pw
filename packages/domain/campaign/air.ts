import { progressMissions } from '../aviation/execution.js';
import type { HostPositionAt } from '../aviation/flight.js';
import type { AirMission, CarrierMotion } from '../aviation/schema.js';
import { resolvePoses } from '../military/positions.js';
import { isEntity } from '../military/schema.js';
import type { Scenario } from '../model.js';
import { interpolate, routeProgress } from '../movement/geometry.js';
import type { SubjectAdvance } from './advance.js';
import { flightBoundary, physicalRoot, regionAt, regionById, subjectTime } from './clocks.js';

const hostIds = (mission: AirMission) => [mission.originId, mission.recoveryId, mission.alternateRecoveryId].filter((id): id is string => !!id);

/** Campaign simulation can read a carrier's actual movement at any retained campaign instant. */
export function advanceCampaignFlights(before: Scenario, after: Scenario, timeline: SubjectAdvance[]) {
  const open = before.aviation.missions.filter((item) => ['Scheduled', 'Active'].includes(item.status));
  if (!open.length) return { scenario: after.aviation.carrierMotion ? { ...after, aviation: { ...after.aviation, carrierMotion: undefined } } : after, results: [] };
  const records = after.military.records, beforePoses = resolvePoses(before.military.records), afterPoses = resolvePoses(records);
  const byId = new Map(records.map((item) => [item.id, item]));
  const orders = new Map(after.orders.map((item) => [item.id, item]));
  const subjects = new Map(timeline.map((item) => [item.subjectId, item]));
  const roots = new Map<string, string>();
  for (const id of new Set(open.flatMap(hostIds))) if (byId.get(id)?.kind === 'ship') {
    const root = physicalRoot(records, id);
    if (root) roots.set(id, root);
  }

  const history = new Map<string, CarrierMotion[]>();
  const retain = new Map<string, number>();
  for (const mission of open) for (const id of hostIds(mission)) {
    const root = roots.get(id);
    if (!root) continue;
    const at = Date.parse(mission.flight?.at ?? mission.departureAt);
    retain.set(root, Math.min(at, retain.get(root) ?? Infinity));
  }
  const append = (segment: CarrierMotion) => {
    if (Date.parse(segment.endAt) < (retain.get(segment.subjectId) ?? Infinity)) return;
    const list = history.get(segment.subjectId) ?? [];
    list.push(segment); history.set(segment.subjectId, list);
  };
  for (const item of before.aviation.carrierMotion ?? []) append(item);
  for (const [root] of retain) for (const piece of subjects.get(root)?.segments ?? []) if (piece.motion) append(piece.motion);
  const horizon = new Map([...roots].map(([host, root]) => [host, Date.parse(subjects.get(root)?.endAt ?? subjectTime(after, root))]));
  const firstTime = new Map([...new Set(roots.values())].map((root) => [root, Date.parse(subjects.get(root)?.startAt ?? subjectTime(before, root))]));
  const hostAt: HostPositionAt = (host, at) => {
    const root = roots.get(host);
    const end = afterPoses.get(host)?.coordinates;
    if (!root) return end && byId.get(host)?.kind === 'installation' ? { position: end, basis: 'Fixed' } : undefined;
    if (at > horizon.get(host)! + 1e-6) return undefined;
    const segments = history.get(root) ?? [];
    const segment = segments.find((item) => at >= Date.parse(item.startAt) && at <= Date.parse(item.endAt));
    if (!segment) {
      const previous = [...segments].reverse().find((item) => at > Date.parse(item.endAt));
      if (previous) return fixAt(root, host, previous, Date.parse(previous.endAt));
      const following = segments.find((item) => at < Date.parse(item.startAt));
      if (following) return fixAt(root, host, following, Date.parse(following.startAt));
      const prior = beforePoses.get(host)?.coordinates;
      return prior || end ? { position: (prior ?? end)!, basis: 'Simulated' } : undefined;
    }
    return fixAt(root, host, segment, at);
  };
  function fixAt(root: string, host: string, item: CarrierMotion, at: number): ReturnType<HostPositionAt> {
    const start = Date.parse(item.startAt), end = Date.parse(item.endAt), fraction = end <= start ? 1 : Math.min(1, Math.max(0, (at - start) / (end - start)));
    const order = orders.get(item.orderId);
    const progress = order?.revision === item.orderRevision ? routeProgress(order, item.from + (item.to - item.from) * fraction) : undefined;
    const coordinates = progress?.point ?? interpolate(item.fromPosition, item.toPosition, fraction);
    if (root === host) return { position: coordinates, basis: 'Simulated' };
    const heading = fraction <= 0 || item.followHeading === false ? item.fromHeading : fraction >= 1 ? item.toHeading :
      progress?.departureBearing ?? progress?.arrivalBearing ?? item.toHeading;
    const source = byId.get(root);
    if (!source || !isEntity(source) || source.position.mode !== 'independent') return undefined;
    const moved = { ...source, position: { mode: 'independent' as const, coordinates }, heading };
    const position = resolvePoses(records.map((record) => record.id === root ? moved : record)).get(host)?.coordinates;
    return position ? { position, basis: 'Simulated' } : undefined;
  }

  const to = (id: string) => Date.parse(regionById(after.campaign, id).at);
  const region = (point: Parameters<typeof regionAt>[1]) => regionAt(after, point).id;
  const maxRegionTime = Math.max(...after.campaign.regions.map((item) => Date.parse(item.at)));
  const air = progressMissions(after, (mission) => {
    const origin = hostAt(mission.originId, Date.parse(mission.departureAt))?.position ?? beforePoses.get(mission.originId)?.coordinates;
    const startRegion = origin ? region(origin) : regionById(after.campaign, '')?.id;
    const earliest = Date.parse(mission.flight?.at ?? mission.departureAt);
    const hostTimes = hostIds(mission).flatMap((id) => {
      const end = horizon.get(id);
      return end === undefined ? [] : [end];
    });
    if (!mission.flight && (to(startRegion) < earliest || to(startRegion) <= Date.parse(regionById(before.campaign, startRegion).at))) return earliest - 1;
    // When clocks differ, stop at the latest instant for which all participating moving hosts have been simulated.
    const latestHosts = Math.min(...hostTimes);
    const originRoot = roots.get(mission.originId);
    if (!mission.flight && originRoot && !history.has(originRoot) && earliest < (firstTime.get(originRoot) ?? earliest) &&
      subjects.get(originRoot)?.travelledMeters) return earliest - 1;
    return Math.min(maxRegionTime, latestHosts);
  }, hostAt, { regionAt: region, regionTime: to, crossing: (from, end, id) => flightBoundary(after, from, end, id) });
  const carrierMotion = [...history.values()].flat();
  return { ...air, scenario: carrierMotion.length || before.aviation.carrierMotion?.length ? {
    ...air.scenario, aviation: { ...air.scenario.aviation, carrierMotion: carrierMotion.length ? carrierMotion : undefined },
  } : air.scenario };
}
