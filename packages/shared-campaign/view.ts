import type { Scenario } from '../domain/model.js';
import { physicalParent, resolvePoses } from '../domain/military/positions.js';
import { isEntity, isManaged, type MilitaryRecord } from '../domain/military/schema.js';
import { accessFor, isAdministrator, referenceKinds, type Access, type Viewer } from './access.js';
import { emptyPlay, type InformationCategory, type PlayState } from './play.js';

/** Physical position of a record whose position the viewer may not see. It resolves to no location. */
export const undisclosedId = 'undisclosed';
export const undisclosedPosition = { mode: 'hosted', hostId: undisclosedId } as const;

const categoryKeys: Partial<Record<InformationCategory, string[]>> = {
  identity: ['id', 'kind', 'name', 'shortName', 'designation', 'classification', 'echelon', 'role', 'templateId', 'factionId', 'createdAt',
    'updatedAt', 'revision', 'playerAssignmentLabel', 'minZoom', 'independentMinZoom', 'mapVisibility', 'mobility', 'mechanization',
    'movementProfile', 'mobilityProfileId', 'movementRole', 'availableOn', 'originFeatureId', 'showOrigin'],
  composition: ['compositionComplete'],
  strength: ['strength', 'authorizedAircraft', 'presentAircraft', 'operationalAircraft', 'damagedAircraft', 'pilots', 'crewPresent'],
  equipment: ['equipment', 'reportedEquipment', 'aircraft', 'payloads', 'overrides', 'capabilities', 'cargo', 'aggregateMaximumKnots',
    'aggregateCruisingKnots'],
  inventories: ['inventories', 'resourceProfile', 'fuelTonnes', 'fuelReview', 'lastInventoryAdjustment', 'supply'],
  readiness: ['status', 'readiness', 'morale', 'fatigue', 'veterancy', 'condition', 'damage', 'speedRestriction'],
};
/** Values the record schema defaults; a redacted record carries empty defaults instead of the hidden values. */
const emptyDefaults: Record<string, unknown> = { additional: {}, inventories: [], equipment: [], aircraft: [], capabilities: [], overrides: {},
  sourceProperties: {}, strength: { basis: 'Direct' } };
const linkFields = ['parentId', 'operationalId', 'commandId'] as const;

export interface ViewResult { scenario: Scenario; play: PlayState; access: Access }

/**
 * The read model a member receives. Administrators receive the authoritative campaign. Other members receive a copy
 * built on the server from which every hidden record, field and reference has been removed: hidden information is
 * never sent and concealed in the interface. The result is derived only from authoritative state and access settings.
 */
export function campaignView(scenario: Scenario, play: PlayState, viewer: Viewer, options: { unrestricted?: boolean } = {}): ViewResult {
  const access = accessFor(scenario, play, viewer);
  if (isAdministrator(viewer)) return { scenario, play: { ...play, control: [], reports: [] }, access };
  const records = scenario.military.records;
  // Unrestricted testing campaigns show every scenario record; player participation records stay personal.
  if (options.unrestricted) return { scenario, play: restrictPlay(play, access, new Set(records.map((record) => record.id))), access };
  const byId = new Map(records.map((record) => [record.id, record]));
  const included = new Set(records.filter((record) => referenceKinds.has(record.kind) || access.sees(record, 'identity')).map((record) => record.id));
  const visiblePosition = (id: string | undefined) => !!id && included.has(id) && access.sees(byId.get(id)!, 'position');
  const poses = resolvePoses(records);
  const shown = (id: string | undefined) => (id && included.has(id) ? id : undefined);

  function redact(record: MilitaryRecord): MilitaryRecord {
    if (referenceKinds.has(record.kind)) return record;
    const full = access.control.get(record.id)?.view;
    const source = record as Record<string, unknown>;
    const result: Record<string, unknown> = {};
    if (full) Object.assign(result, source);
    else {
      for (const [key, value] of Object.entries(emptyDefaults)) if (key in source) result[key] = value;
      for (const [category, keys] of Object.entries(categoryKeys) as [InformationCategory, string[]][]) {
        if (!access.sees(record, category)) continue;
        for (const key of keys) if (key in source) result[key] = source[key];
      }
    }
    if (isManaged(record)) {
      for (const field of linkFields) {
        const parent = record[field];
        result[field] = parent && included.has(parent) && access.sees(byId.get(parent)!, 'composition') ? parent : undefined;
      }
      if (record.factionId && !included.has(record.factionId)) result.factionId = undefined;
    }
    if (record.kind === 'installation') result.controllerId = shown(record.controllerId);
    if (isEntity(record)) {
      if (!full && !access.sees(record, 'position')) {
        result.position = undisclosedPosition;
        delete result.heading;
        delete result.headingOffset;
      } else {
        const parent = physicalParent(record);
        if (parent && !visiblePosition(parent)) {
          // Never reveal a physical host or formation the viewer may not see: resolve the position instead.
          const pose = poses.get(record.id);
          result.position = pose ? { mode: 'independent', coordinates: pose.coordinates } : undisclosedPosition;
          if ('heading' in source || record.kind === 'naval' || record.kind === 'ship') result.heading = pose?.heading;
          delete result.headingOffset;
        } else if (full) result.position = record.position;
        else {
          result.position = record.position;
          for (const key of ['heading', 'headingOffset']) if (key in source) result[key] = source[key];
        }
      }
    }
    for (const key of Object.keys(result)) if (result[key] === undefined) delete result[key];
    return result as MilitaryRecord;
  }

  const militaryRecords = records.filter((record) => included.has(record.id)).map(redact);
  const ordered = (id: string) => included.has(id) && access.sees(byId.get(id)!, 'movementOrders');
  const orders = scenario.orders.filter((order) => ordered(order.subjectId)).map((order) => ({
    ...order,
    waypoints: order.waypoints.map((point) => point.installationId && !included.has(point.installationId) ? { ...point, installationId: undefined } : point),
    snapshot: order.snapshot && { ...order.snapshot, participantIds: order.snapshot.participantIds.filter((item) => included.has(item)) },
  }));
  const orderIds = new Set(orders.map((order) => order.id));
  const executions = scenario.executions.filter((item) => orderIds.has(item.orderId))
    .map((item) => ({ ...item, participantIds: item.participantIds.filter((entry) => included.has(entry)) }));
  const assessments = scenario.assessments.filter((item) => orderIds.has(item.orderId)).map((item) => item.speed.limitingEntityId &&
    !included.has(item.speed.limitingEntityId) ? { ...item, speed: { ...item.speed, limitingEntityId: undefined } } : item);
  const flown = (id: string) => included.has(id) && access.sees(byId.get(id)!, 'airMissions');
  const missions = scenario.aviation.missions.filter((mission) => mission.allocations.some((item) => flown(item.unitId))).map((mission) => ({
    ...mission,
    allocations: mission.allocations.filter((item) => flown(item.unitId)),
    originId: shown(mission.originId) ?? undisclosedId,
    recoveryId: shown(mission.recoveryId) ?? undisclosedId,
    alternateRecoveryId: mission.alternateRecoveryId && (shown(mission.alternateRecoveryId) ?? undisclosedId),
    flight: mission.flight && {
      ...mission.flight,
      recoveryHostId: mission.flight.recoveryHostId && (shown(mission.flight.recoveryHostId) ?? undisclosedId),
      fuel: mission.flight.fuel && { sourceId: shown(mission.flight.fuel.sourceId) ?? undisclosedId,
        allocations: mission.flight.fuel.allocations.filter((item) => flown(item.unitId)) },
    },
    outcome: mission.outcome && { ...mission.outcome, hostId: shown(mission.outcome.hostId),
      resolution: mission.outcome.resolution && { ...mission.outcome.resolution, hostId: shown(mission.outcome.resolution.hostId) } },
  }));
  const clocks = access.campaign('clocks');
  const view: Scenario = {
    ...scenario,
    // Revision markers and edit times would reveal activity the viewer may not see.
    updatedAt: scenario.createdAt,
    layers: scenario.layers.filter((layer) => access.layer(layer.id)),
    features: scenario.features.filter((feature) => access.layer(feature.layerId)),
    military: { ...scenario.military, records: militaryRecords },
    orders, executions, assessments,
    infrastructureConditions: access.campaign('infrastructure') ? scenario.infrastructureConditions : [],
    campaign: {
      ...scenario.campaign,
      revision: 'restricted',
      regions: clocks ? scenario.campaign.regions : scenario.campaign.regions.filter((region) => region.isDefault),
      schedules: scenario.campaign.schedules.filter((item) => orderIds.has(item.orderId)),
      subjects: clocks ? scenario.campaign.subjects.filter((item) => visiblePosition(item.subjectId)) : [],
      transfers: scenario.campaign.transfers.filter((item) => ordered(item.subjectId)),
    },
    aviation: { ...scenario.aviation, missions, revision: 'restricted',
      carrierMotion: scenario.aviation.carrierMotion?.filter((item) => visiblePosition(item.subjectId) && orderIds.has(item.orderId)) },
    journal: access.campaign('administrativeEvents') ? scenario.journal.filter((event) => event.changes.every((change) =>
      !byId.has(change.recordId) || included.has(change.recordId))).map((event) => ({ ...event, actor: '', changes: event.changes.map((change) =>
      ({ recordId: change.recordId, name: change.name, fields: {} })) })) : [],
  };
  if (view.aviation.carrierMotion === undefined) delete view.aviation.carrierMotion;
  return { scenario: view, play: restrictPlay(play, access, included), access };
}

function restrictPlay(play: PlayState, access: Access, included: Set<string>): PlayState {
  const viewer = access.viewer;
  const all = (ids: string[]) => ids.every((id) => included.has(id));
  return {
    ...emptyPlay(),
    members: play.members.filter((member) => member.id === viewer.userId),
    grants: play.grants.filter((grant) => grant.userId === viewer.userId && included.has(grant.targetId)),
    settings: play.settings,
    intelligence: play.intelligence.filter((item) => item.status === 'Active' && item.audience.some(access.matches)).map((item) => ({
      id: item.id, status: item.status, title: item.title, reportedPosition: item.reportedPosition, accuracyKm: item.accuracyKm,
      observedAt: item.observedAt, estimatedIdentity: item.estimatedIdentity, estimatedKind: item.estimatedKind, estimatedSize: item.estimatedSize,
      confidence: item.confidence, source: item.source, disclosed: item.disclosed, audience: [],
      history: item.history.map((entry) => ({ action: entry.action, at: entry.at, campaignAt: entry.campaignAt, by: { id: '0', name: 'Intelligence staff' } })),
      createdAt: item.createdAt, updatedAt: item.updatedAt, revision: item.revision,
    })).map((item) => Object.fromEntries(Object.entries(item).filter(([, value]) => value !== undefined)) as typeof item),
    submissions: play.submissions.filter((item) => item.playerId === viewer.userId),
    notifications: play.notifications.filter((item) => item.audience.some(access.matches) && all(item.recordIds)),
    control: [...access.control.values()].filter((entry) => included.has(entry.id)),
    reports: play.adjudications.flatMap((item) => item.disclosures.filter((disclosure) => disclosure.audience.some(access.matches))
      .map((disclosure, index) => ({ id: item.id + ':' + index, kind: item.kind, title: disclosure.title, description: disclosure.description,
        recordIds: disclosure.recordIds.filter((id) => included.has(id)), campaignAt: item.campaignAt, at: item.at }))),
  };
}

/** Names of records hidden from a viewer, for scrubbing free-text diagnostics produced from the authoritative state. */
export function hiddenNames(scenario: Scenario, view: Scenario) {
  const shown = new Set(view.military.records.map((record) => record.id));
  return scenario.military.records.filter((record) => !shown.has(record.id) && record.name.length >= 3)
    .flatMap((record) => [record.name, record.shortName ?? ''].filter((name) => name.length >= 3))
    .sort((a, b) => b.length - a.length);
}

export function scrub(message: string, names: string[]) {
  let result = message;
  for (const name of names) if (result.includes(name)) result = result.split(name).join('an undisclosed unit');
  return result;
}
