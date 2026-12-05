import type { Scenario } from '../domain/model.js';
import { physicalParent, resolvePoses } from '../domain/military/positions.js';
import { isEntity, isManaged, isTemplate, type MilitaryRecord } from '../domain/military/schema.js';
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
  if (options.unrestricted) return { scenario, play: restrictPlay(play, access, new Set(records.map((record) => record.id)), (text) => text), access };
  const byId = new Map(records.map((record) => [record.id, record]));
  // Templates are added after the forces, from what the viewer may see (below).
  const included = new Set(records.filter((record) => !isTemplate(record) && (referenceKinds.has(record.kind) || access.sees(record, 'identity')))
    .map((record) => record.id));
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
  // Reference templates (ship classes, aircraft types, equipment, formation and capability templates) of other factions
  // would reveal their order of battle. A viewer receives unaffiliated templates, those of their own factions and those
  // the records they receive refer to.
  const wanted = new Set<string>();
  const refer = (value: unknown) => {
    if (!value || typeof value !== 'object') return;
    const item = value as { templateId?: unknown; supportedAircraftTypeIds?: unknown; equipment?: unknown; reportedEquipment?: unknown; aircraft?: unknown;
      capabilities?: unknown; capability?: unknown };
    if (typeof item.templateId === 'string') wanted.add(item.templateId);
    if (Array.isArray(item.supportedAircraftTypeIds)) for (const id of item.supportedAircraftTypeIds) if (typeof id === 'string') wanted.add(id);
    for (const list of [item.equipment, item.reportedEquipment, item.aircraft, item.capabilities]) if (Array.isArray(list)) list.forEach(refer);
    refer(item.capability);
  };
  militaryRecords.forEach(refer);
  for (const mission of scenario.aviation.missions) for (const item of mission.allocations)
    if (included.has(item.unitId) && access.sees(byId.get(item.unitId)!, 'airMissions')) wanted.add(item.templateId);
  const templates = records.filter(isTemplate);
  for (const template of templates) if (!template.factionId || viewer.factionIds.includes(template.factionId)) wanted.add(template.id);
  for (let size = -1; size !== wanted.size;) {
    size = wanted.size;
    for (const template of templates) if (wanted.has(template.id)) refer(template);
  }
  for (const template of templates) if (wanted.has(template.id)) { included.add(template.id); militaryRecords.push(template); }
  const layers = scenario.layers.filter((layer) => access.layer(layer.id));
  const shownLayers = new Set(layers.map((layer) => layer.id));
  const features = scenario.features.filter((feature) => shownLayers.has(feature.layerId));
  const shownFeatures = new Set(features.map((feature) => feature.id));
  const feature = (id: string | undefined) => (id && shownFeatures.has(id) ? id : undefined);
  // Free text produced from the authoritative state (diagnostics, reasons, summaries) is scrubbed of hidden names and IDs.
  const clean = scrubber(scenario, { military: { records: militaryRecords }, layers, features });
  const text = <T extends string | undefined>(value: T): T => (value === undefined ? value : clean(value) as T);
  const administration = 'Campaign administration';
  const ordered = (id: string) => included.has(id) && access.sees(byId.get(id)!, 'movementOrders');
  for (const record of militaryRecords) {
    const value = record as Record<string, unknown>;
    if (typeof value.originFeatureId === 'string' && !shownFeatures.has(value.originFeatureId)) { delete value.originFeatureId; delete value.showOrigin; }
  }
  // Every nested object is rebuilt from named fields: anything not listed here is never sent to a player.
  const orders = scenario.orders.filter((order) => ordered(order.subjectId)).map((order): Scenario['orders'][number] => strip({
    id: order.id, scenarioId: order.scenarioId, subjectId: order.subjectId, name: order.name, status: order.status,
    origin: { type: order.origin.type, coordinates: order.origin.coordinates }, plannedFrom: order.plannedFrom,
    waypoints: order.waypoints.map((point) => strip({ id: point.id, coordinates: point.coordinates, label: text(point.label), notes: text(point.notes),
      infrastructure: point.infrastructure && feature(point.infrastructure.featureId) ? point.infrastructure : undefined,
      installationId: shown(point.installationId), crossingId: feature(point.crossingId), transition: point.transition })),
    legs: order.legs.map((leg) => strip({ id: leg.id, from: leg.from, to: leg.to, mode: leg.mode, vertices: leg.vertices,
      trace: leg.trace && feature(leg.trace.start.featureId) && feature(leg.trace.end.featureId) ? leg.trace : undefined,
      instructions: text(leg.instructions), profile: leg.profile })),
    snapshot: order.snapshot && { signature: 'restricted', participantIds: order.snapshot.participantIds.filter((item) => included.has(item)), modes: order.snapshot.modes },
    requestedDeparture: order.requestedDeparture, railArrival: order.railArrival, alternative: text(order.alternative), notes: text(order.notes),
    acknowledgement: text(order.acknowledgement),
    acknowledgements: order.acknowledgements.map((item) => ({ id: item.id, code: item.code, fingerprint: 'restricted', actor: administration,
      reason: clean(item.reason), at: item.at, target: strip({ legId: item.target.legId, waypointId: item.target.waypointId,
        entityId: shown(item.target.entityId), featureId: feature(item.target.featureId) }) })),
    createdAt: order.createdAt, updatedAt: order.updatedAt, revision: order.revision,
  }));
  const orderIds = new Set(orders.map((order) => order.id));
  const restrictedDependencies = { route: 'restricted', subject: 'restricted', datasets: 'restricted', overrides: 'restricted', conditions: 'restricted',
    infrastructure: 'restricted', rules: 'restricted' };
  const executions = scenario.executions.filter((item) => orderIds.has(item.orderId)).map((item): Scenario['executions'][number] => strip({
    id: item.id, scenarioId: item.scenarioId, orderId: item.orderId, orderRevision: item.orderRevision, subjectId: item.subjectId, status: item.status,
    distanceMeters: item.distanceMeters, elapsedSeconds: item.elapsedSeconds, conditionClockStart: item.conditionClockStart, movingSeconds: item.movingSeconds,
    waitingSeconds: item.waitingSeconds, transition: item.transition, completedTransitions: item.completedTransitions,
    railState: item.railState && feature(item.railState.featureId) ? item.railState : undefined,
    railEntry: item.railEntry && feature(item.railEntry.featureId) ? item.railEntry : undefined,
    lastCommittedPosition: item.lastCommittedPosition, lastCommittedHeading: item.lastCommittedHeading, headingPolicy: item.headingPolicy,
    assumptions: item.assumptions.map((entry) => strip({ kind: entry.kind, metersPerHour: entry.metersPerHour, reason: clean(entry.reason), actor: administration, at: entry.at })),
    dependencies: restrictedDependencies, structureSignature: 'restricted',
    participantIds: item.participantIds.filter((entry) => included.has(entry)),
    review: item.review && { reasons: item.review.reasons.map(clean), detectedAt: item.review.detectedAt },
    createdAt: item.createdAt, updatedAt: item.updatedAt, completedAt: item.completedAt, revision: item.revision,
  }));
  const diagnostic = (item: Scenario['assessments'][number]['diagnostics'][number]) => strip({ code: item.code, severity: item.severity, message: clean(item.message),
    legId: item.legId, waypointId: item.waypointId, featureId: feature(item.featureId), entityId: shown(item.entityId), reviewRequired: item.reviewRequired,
    from: item.from, to: item.to, evidence: text(item.evidence) });
  const assessments = scenario.assessments.filter((item) => orderIds.has(item.orderId)).map((item): Scenario['assessments'][number] => strip({
    id: item.id, orderId: item.orderId, orderRevision: item.orderRevision, createdAt: item.createdAt, effectiveAt: item.effectiveAt,
    nextEffectiveAt: item.nextEffectiveAt, policy: item.policy, dependencies: restrictedDependencies, fingerprint: 'restricted',
    intervals: item.intervals.map((interval) => strip({ ...interval, overrides: [], limitingEntityId: shown(interval.limitingEntityId), reasons: interval.reasons.map(clean) })),
    diagnostics: item.diagnostics.map(diagnostic),
    summary: { ...item.summary, excludes: item.summary.excludes.map(clean), crossings: item.summary.crossings.filter((crossing) => feature(crossing.featureId))
      .map((crossing) => strip({ ...crossing, structureId: feature(crossing.structureId), name: clean(crossing.name), reason: clean(crossing.reason) })) },
    transitions: item.transitions.map((transition) => ({ ...transition, reasons: transition.reasons.map(clean) })),
    speed: strip({ ...item.speed, limitingEntityId: shown(item.speed.limitingEntityId) }),
  }));
  const flown = (id: string) => included.has(id) && access.sees(byId.get(id)!, 'airMissions');
  const host = (id: string) => shown(id) ?? undisclosedId;
  const missions = scenario.aviation.missions.filter((mission) => mission.allocations.some((item) => flown(item.unitId))).map((mission): Scenario['aviation']['missions'][number] => strip({
    id: mission.id, name: mission.name, type: mission.type, status: mission.status,
    allocations: mission.allocations.filter((item) => flown(item.unitId)),
    originId: host(mission.originId), departureAt: mission.departureAt, waypoints: mission.waypoints, areaRadiusKm: mission.areaRadiusKm,
    speedKnots: mission.speedKnots, timeOnStationMinutes: mission.timeOnStationMinutes, preparationMinutes: mission.preparationMinutes,
    recoveryId: host(mission.recoveryId), alternateRecoveryId: mission.alternateRecoveryId && host(mission.alternateRecoveryId),
    profile: mission.profile, notes: text(mission.notes),
    flight: mission.flight && strip({
      phase: mission.flight.phase, at: mission.flight.at, position: mission.flight.position, leg: mission.flight.leg, phaseSeconds: mission.flight.phaseSeconds,
      flownMeters: mission.flight.flownMeters, airborneSeconds: mission.flight.airborneSeconds, launchPosition: mission.flight.launchPosition,
      recoveryHostId: mission.flight.recoveryHostId && host(mission.flight.recoveryHostId), aim: mission.flight.aim, track: mission.flight.track,
      regionId: mission.flight.regionId, pendingRegionId: mission.flight.pendingRegionId,
      fuel: mission.flight.fuel && { sourceId: host(mission.flight.fuel.sourceId), allocations: mission.flight.fuel.allocations.filter((item) => flown(item.unitId)) },
    }),
    outcome: mission.outcome && strip({ kind: mission.outcome.kind, hostId: shown(mission.outcome.hostId), at: mission.outcome.at, message: clean(mission.outcome.message),
      resolution: mission.outcome.resolution && strip({ action: mission.outcome.resolution.action, hostId: shown(mission.outcome.resolution.hostId),
        reason: clean(mission.outcome.resolution.reason), at: mission.outcome.resolution.at }) }),
    diagnostics: mission.diagnostics.map(clean),
    createdAt: mission.createdAt, updatedAt: mission.updatedAt, revision: mission.revision,
  }));
  const clocks = access.campaign('clocks');
  const carrierMotion = scenario.aviation.carrierMotion?.filter((item) => visiblePosition(item.subjectId) && orderIds.has(item.orderId));
  const view: Scenario = {
    schemaVersion: scenario.schemaVersion, id: scenario.id, name: scenario.name, description: scenario.description, campaignDate: scenario.campaignDate,
    // Revision markers and edit times would reveal activity the viewer may not see.
    createdAt: scenario.createdAt, updatedAt: scenario.createdAt,
    camera: scenario.camera, layers, features,
    military: { records: militaryRecords, capacityPolicy: scenario.military.capacityPolicy, settings: scenario.military.settings },
    orders, ...(scenario.movementModes ? { movementModes: scenario.movementModes } : {}),
    provenance: { type: scenario.provenance.type },
    terrain: scenario.terrain, mobility: scenario.mobility,
    executions, assessments,
    infrastructureConditions: access.campaign('infrastructure') ? scenario.infrastructureConditions.filter((item) => shownFeatures.has(item.featureId))
      .map((item) => strip({ id: item.id, featureId: item.featureId, component: item.component, condition: item.condition, crossingAvailable: item.crossingAvailable,
        effectiveFrom: item.effectiveFrom, effectiveUntil: item.effectiveUntil, priority: item.priority, enabled: item.enabled,
        reason: 'Reported condition', actor: administration, createdAt: item.createdAt, updatedAt: item.updatedAt, revision: item.revision })) : [],
    campaign: {
      revision: 'restricted',
      regions: (clocks ? scenario.campaign.regions : scenario.campaign.regions.filter((region) => region.isDefault))
        .map((region) => strip({ ...region, boundaryFeatureId: feature(region.boundaryFeatureId) })),
      schedules: scenario.campaign.schedules.filter((item) => orderIds.has(item.orderId)).map((item) => strip({ id: item.id, orderId: item.orderId,
        subjectId: item.subjectId, departureAt: item.departureAt, status: item.status, executionId: item.executionId, diagnostic: text(item.diagnostic),
        reason: text(item.reason), createdAt: item.createdAt, updatedAt: item.updatedAt, revision: item.revision })),
      subjects: clocks ? scenario.campaign.subjects.filter((item) => visiblePosition(item.subjectId)).map((item) => strip({ subjectId: item.subjectId,
        regionId: item.regionId, lastSimulatedAt: item.lastSimulatedAt, position: item.position,
        override: item.override && { reason: clean(item.override.reason), at: item.override.at, fromRegionId: item.override.fromRegionId } })) : [],
      transfers: scenario.campaign.transfers.filter((item) => ordered(item.subjectId)),
    },
    aviation: { missions, revision: 'restricted', ...(carrierMotion ? { carrierMotion } : {}) },
    // Administrative events about visible records only. Participation events (memberships, grants, rules) and the
    // administrators' reasons, which can hold adjudicated outcomes, are never sent.
    journal: access.campaign('administrativeEvents') ? scenario.journal.filter((event) => event.changes.length > 0 &&
      event.changes.every((change) => included.has(change.recordId))).map((event) => strip({ version: event.version, id: event.id, scenarioId: event.scenarioId,
      transactionId: event.transactionId, actor: '', recordedAt: event.recordedAt, campaignDate: event.campaignDate, type: event.type, codes: event.codes,
      summary: event.summary.startsWith('Adjudication') ? 'Adjudication' : clean(event.summary),
      changes: event.changes.map((change) => ({ recordId: change.recordId, name: byId.get(change.recordId)?.name ?? change.name, fields: {} })) })) : [],
  };
  return { scenario: view, play: restrictPlay(play, access, included, clean), access };
}

/** Copy without undefined properties, so the restricted view has the shape of a portable scenario. */
function strip<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as T;
}

function restrictPlay(play: PlayState, access: Access, included: Set<string>, clean: (text: string) => string): PlayState {
  const viewer = access.viewer;
  const all = (ids: string[]) => ids.every((id) => included.has(id));
  const staff = { id: '0', name: 'Campaign administration' };
  const actor = (by: { id: string; name: string }) => (by.id === viewer.userId ? by : staff);
  return {
    ...emptyPlay(),
    members: play.members.filter((member) => member.id === viewer.userId),
    grants: play.grants.filter((grant) => grant.userId === viewer.userId && included.has(grant.targetId)),
    settings: play.settings,
    intelligence: play.intelligence.filter((item) => item.status === 'Active' && item.audience.some(access.matches)).map((item) => strip({
      id: item.id, status: item.status, title: item.title, reportedPosition: item.reportedPosition, accuracyKm: item.accuracyKm,
      observedAt: item.observedAt, estimatedIdentity: item.estimatedIdentity, estimatedKind: item.estimatedKind, estimatedSize: item.estimatedSize,
      confidence: item.confidence, source: item.source, disclosed: item.disclosed, audience: [],
      history: item.history.map((entry) => ({ action: entry.action, at: entry.at, campaignAt: entry.campaignAt, by: { id: '0', name: 'Intelligence staff' } })),
      createdAt: item.createdAt, updatedAt: item.updatedAt, revision: item.revision,
    })),
    submissions: play.submissions.filter((item) => item.playerId === viewer.userId).map((item) => {
      // A player who no longer sees every record an order acts on keeps the order's own history but stops receiving
      // the progress of the authoritative operation.
      const current = all(item.subjectIds);
      const history = item.history.filter((entry) => current || entry.by).map((entry) => strip({ action: entry.action, status: entry.status,
        by: entry.by && actor(entry.by), at: entry.at, campaignAt: entry.campaignAt, note: entry.note === undefined ? undefined : clean(entry.note), revision: entry.revision }));
      return strip({ id: item.id, kind: item.kind, playerId: item.playerId, playerName: item.playerName, status: current ? item.status : history.at(-1)!.status,
        subjectIds: item.subjectIds, factionIds: item.factionIds.filter((id) => included.has(id)),
        revisions: item.revisions.map((revision) => strip({ ...revision, by: actor(revision.by) })), history,
        response: item.response === undefined ? undefined : clean(item.response), linked: current ? item.linked : {},
        createdAt: item.createdAt, updatedAt: item.updatedAt, revision: item.revision });
    }),
    notifications: play.notifications.filter((item) => item.audience.some(access.matches) && all(item.recordIds)).map((item) => strip({
      id: item.id, kind: item.kind, text: clean(item.text), audience: [], administrators: false, recordIds: item.recordIds,
      submissionId: item.submissionId, intelligenceId: item.intelligenceId, adjudicationId: item.adjudicationId, at: item.at, campaignAt: item.campaignAt })),
    control: [...access.control.values()].filter((entry) => included.has(entry.id)),
    reports: play.adjudications.flatMap((item) => item.disclosures.filter((disclosure) => disclosure.audience.some(access.matches))
      .map((disclosure, index) => ({ id: item.id + ':' + index, kind: item.kind, title: disclosure.title, description: disclosure.description,
        recordIds: disclosure.recordIds.filter((id) => included.has(id)), campaignAt: item.campaignAt, at: item.at }))),
  };
}

type Visible = { military: { records: { id: string }[] }; layers: { id: string }[]; features: { id: string }[] };
/** Names and IDs of records, layers and features hidden from a viewer, longest first. */
export function hiddenNames(scenario: Scenario, view: Visible) {
  const records = new Set(view.military.records.map((record) => record.id));
  const layers = new Set(view.layers.map((layer) => layer.id));
  const features = new Set(view.features.map((feature) => feature.id));
  const terms = [
    // Template names (aircraft types, ship classes) are generic words in many messages and are not scrubbed.
    ...scenario.military.records.filter((record) => !records.has(record.id) && !isTemplate(record)).flatMap((record) => [record.name, record.shortName ?? '', record.id]),
    ...scenario.layers.filter((layer) => !layers.has(layer.id)).flatMap((layer) => [layer.name, layer.id]),
    ...scenario.features.filter((feature) => !features.has(feature.id)).flatMap((feature) => [feature.name, feature.id]),
  ].filter((term) => term.trim().length >= 3);
  return [...new Set(terms)].sort((a, b) => b.length - a.length);
}

/** A scrubbing function replacing every hidden name or ID with a neutral phrase. One pass, longest match first. */
export function scrubber(scenario: Scenario, view: Visible): (text: string) => string {
  const terms = hiddenNames(scenario, view);
  if (!terms.length) return (text) => text;
  const pattern = new RegExp(terms.map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g');
  const cache = new Map<string, string>();
  return (text) => {
    let result = cache.get(text);
    if (result === undefined) {
      result = text.replace(pattern, 'an undisclosed unit');
      if (cache.size < 50_000) cache.set(text, result);
    }
    return result;
  };
}

export function scrub(message: string, names: string[]) {
  let result = message;
  for (const name of names) if (result.includes(name)) result = result.split(name).join('an undisclosed unit');
  return result;
}
