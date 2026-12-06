import { z } from 'zod';
import { cancelMission, recallMission, resolveOutcome, reviseRecovery, scheduleMission, saveMission, setAirfieldCondition,
  validateMission } from '../../../packages/domain/aviation/admin.js';
import { missionSchema } from '../../../packages/domain/aviation/schema.js';
import { createRegion, modifyDeparture, removeRegion, scheduleDeparture, reassignRegions, updateRegion } from '../../../packages/domain/campaign/admin.js';
import { readGeoJSON } from '../../../packages/domain/gis.js';
import { fingerprint } from '../../../packages/domain/hash.js';
import { attachPhysical, detachPhysical } from '../../../packages/domain/military/arrangements.js';
import { applyBulk, BulkConflict, bulkRequestSchema } from '../../../packages/domain/military/bulk.js';
import { applyGameplayPackage, removeGameplayPackage } from '../../../packages/domain/military/gameplay.js';
import { applyCatalog } from '../../../packages/domain/catalog/apply.js';
import { parseCatalog } from '../../../packages/domain/catalog/catalog.js';
import { assignMany } from '../../../packages/domain/military/organization.js';
import { transferFuel } from '../../../packages/domain/military/replenishment.js';
import { createConvoy, disembarkUnits, embarkUnits } from '../../../packages/domain/military/transport.js';
import { mobilitySchema } from '../../../packages/domain/mobility/schema.js';
import { approveAssumption, cancelExecution, pauseExecution, resumeExecution, startExecution } from '../../../packages/domain/movement/execution.js';
import { assumptionSchema } from '../../../packages/domain/movement/records.js';
import { datasetManifestSchema } from '../../../packages/domain/terrain/schema.js';
import { checkDatasets } from './terrain.js';
import { syncSubjectClocks } from '../../../packages/domain/campaign/clocks.js';
import { checkTopology } from '../../../packages/domain/gis.js';
import { administrativeEvent, describeTransaction, type JournalEvent } from '../../../packages/domain/military/journal.js';
import { installRecord, removeMilitaryRecord, reposition } from '../../../packages/domain/military/operations.js';
import { militaryRecordSchema, recordMetadata, type Military } from '../../../packages/domain/military/schema.js';
import { featureSchema, layerSchema, type Scenario } from '../../../packages/domain/model.js';
import { infrastructureConditionSchema, interpretInfrastructure } from '../../../packages/domain/movement/characteristics.js';
import { orderEvent } from '../../../packages/domain/movement/history.js';
import { openExecution, saveOrder } from '../../../packages/domain/movement/orders.js';
import { orderSchema } from '../../../packages/domain/movement/schema.js';
import { adjustInventory } from '../../../packages/domain/resources/admin.js';
import { assessRouteStreamed, type AssessmentEnvironment } from '../../../packages/domain/terrain/analysis.js';
import { correctionEvents } from '../../../packages/domain/terrain/history.js';

const id = z.string().trim().min(1).max(240);
const expected = id.nullable();
const reason = z.string().trim().min(1).max(1000);
const missionInput = missionSchema.omit({ status: true, diagnostics: true, flight: true, outcome: true,
  createdAt: true, updatedAt: true, revision: true }).extend({ id: id.optional() });
const conditionInput = infrastructureConditionSchema.omit({ actor: true, createdAt: true, updatedAt: true,
  revision: true }).extend({ id: id.optional() });
export const operationSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('military.save'), record: militaryRecordSchema, expected }),
  z.object({ kind: z.literal('feature.save'), feature: featureSchema, expected }),
  z.object({ kind: z.literal('order.save'), order: orderSchema, status: z.enum(['Draft', 'Ready']), expected }),
  z.object({ kind: z.literal('order.assess'), orderId: id, expected: id, requestedKnots: z.number().finite().positive().optional() }),
  z.object({ kind: z.literal('order.schedule'), orderId: id, departureAt: z.string().datetime(), expected: id, reason: reason.optional() }),
  z.object({ kind: z.literal('resource.adjust'), entityId: id, resourceId: id, quantity: z.number().finite().nonnegative(), reason, expected: id }),
  z.object({ kind: z.literal('air.save'), mission: missionInput, action: z.enum(['Draft', 'Validate', 'Schedule']), expected }),
  z.object({ kind: z.literal('condition.save'), condition: conditionInput, expected }),
  // v0.8.1 shared administration. Each operation reuses the domain function the local editor uses.
  z.object({ kind: z.literal('military.delete'), recordId: id, expected: id, replacementId: id.optional(), reason: reason.optional() }),
  z.object({ kind: z.literal('military.attach'), recordId: id, destinationId: id, frame: z.enum(['geographic', 'formation-local']).default('geographic'), expected: id }),
  z.object({ kind: z.literal('military.detach'), recordId: id, expected: id }),
  z.object({ kind: z.literal('military.reposition'), recordId: id, coordinates: z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)]), expected: id }),
  z.object({ kind: z.literal('military.assign'), ids: z.array(id).min(1).max(5000), assignment: z.enum(['Administrative', 'Operational', 'Command']),
    destinationId: id.nullable(), expected: z.record(id), reason: reason.optional() }),
  z.object({ kind: z.literal('military.bulk'), request: bulkRequestSchema.extend({ basis: z.record(z.string()) }) }),
  z.object({ kind: z.literal('gameplay.apply'), package: z.record(z.unknown()), resetState: z.boolean().default(false), reason: reason.optional() }),
  z.object({ kind: z.literal('gameplay.remove'), resetState: z.boolean().default(false), reason: reason.optional() }),
  // v0.9.1 reference catalog: the administrator's browser sends the catalog entries to apply; the server applies them.
  z.object({ kind: z.literal('catalog.apply'), catalog: z.record(z.unknown()), entryIds: z.array(z.string()).max(20000).optional(),
    recordIds: z.array(id).max(20000).optional(), links: z.record(z.string()).optional(), replaceScenarioValues: z.boolean().default(false), reason: reason.optional() }),
  z.object({ kind: z.literal('feature.delete'), featureId: id, expected: id }),
  z.object({ kind: z.literal('features.import'), layerId: id, collection: z.record(z.unknown()), nameField: z.string().max(240).optional() }),
  z.object({ kind: z.literal('layer.save'), layer: z.record(z.unknown()), expected: z.string().nullable() }),
  z.object({ kind: z.literal('layer.delete'), layerId: id, expected: z.string() }),
  z.object({ kind: z.literal('dataset.save'), manifest: z.record(z.unknown()), expected: z.string().nullable() }),
  z.object({ kind: z.literal('dataset.remove'), datasetId: id, expected: z.string() }),
  z.object({ kind: z.literal('mobility.save'), mobility: z.record(z.unknown()), expected: id }),
  z.object({ kind: z.literal('region.save'), region: z.object({ id: id.optional(), name: z.string().trim().min(1).max(240),
    color: z.string().regex(/^#[0-9a-f]{6}$/i).optional(), boundaryFeatureId: id }).strict(), expected, reason: reason.optional() }),
  z.object({ kind: z.literal('region.delete'), regionId: id, expected: id, reason: reason.optional() }),
  z.object({ kind: z.literal('departure.modify'), scheduleId: id, status: z.enum(['Scheduled', 'Paused', 'Cancelled']).optional(),
    departureAt: z.string().datetime().optional(), expected: id, reason: reason.optional() }),
  z.object({ kind: z.literal('execution.start'), orderId: id, expected: id }),
  z.object({ kind: z.literal('execution.pause'), executionId: id, expected: id, reason: reason.optional() }),
  z.object({ kind: z.literal('execution.resume'), executionId: id, expected: id }),
  z.object({ kind: z.literal('execution.cancel'), executionId: id, expected: id, reason: reason.optional() }),
  z.object({ kind: z.literal('execution.assume'), executionId: id, expected: id,
    assumption: assumptionSchema.omit({ at: true, actor: true, conditionFingerprint: true }) }),
  z.object({ kind: z.literal('air.cancel'), missionId: id, expected: id, reason: reason.optional() }),
  z.object({ kind: z.literal('air.recall'), missionId: id, expected: id, reason }),
  z.object({ kind: z.literal('air.recovery'), missionId: id, expected: id, recoveryId: id, alternateRecoveryId: id.optional(), reason }),
  z.object({ kind: z.literal('air.outcome'), missionId: id, expected: id, reason, hostId: id.optional(),
    action: z.enum(['Returned to unit', 'Unit rehosted', 'Aircraft written off', 'Recovered administratively']) }),
  z.object({ kind: z.literal('airfield.condition'), installationId: id, expected: id, condition: z.enum(['Operational', 'Damaged', 'Closed']),
    note: z.string().max(1000).optional(), reason }),
  z.object({ kind: z.literal('resource.replenish'), entityId: id, resourceId: id, mode: z.enum(['set', 'add', 'fill']),
    quantity: z.number().finite().nonnegative().optional(), reason, expected: id }),
  // Naval logistics: fuel transfer from an oiler, embarkation and convoys. `expected` maps every record touched to its revision.
  z.object({ kind: z.literal('fuel.transfer'), oilerId: id, targetIds: z.array(id).min(1).max(500),
    totalTonnes: z.number().finite().nonnegative().optional(), perShip: z.record(z.number().finite().nonnegative()).optional(),
    expected: z.record(id), reason: reason.optional() }),
  z.object({ kind: z.literal('transport.embark'), unitIds: z.array(id).min(1).max(5000), hostId: id, expected: z.record(id), reason: reason.optional() }),
  z.object({ kind: z.literal('transport.disembark'), unitIds: z.array(id).min(1).max(5000), expected: z.record(id),
    coordinates: z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)]).optional(), reason: reason.optional() }),
  z.object({ kind: z.literal('transport.convoy'), unitIds: z.array(id).min(1).max(5000), name: z.string().trim().min(1).max(240),
    cruisingKnots: z.number().finite().positive().optional(), expected: z.record(id),
    coordinates: z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)]).optional(), reason: reason.optional() }),
]);
export type SharedOperation = z.infer<typeof operationSchema>;

export class OperationError extends Error {
  constructor(public statusCode: number, public code: string, message: string) { super(message); }
}

function checkRevision(actual: string | undefined, expected: string | null) {
  if ((actual ?? null) !== expected) {
    throw new OperationError(409, 'stale_record', 'This record changed. Reload the latest version before editing it again.');
  }
}

function withEvent(s: Scenario, state: Partial<Scenario>, event?: JournalEvent): Scenario {
  return { ...s, ...state, journal: event ? [...s.journal, event] : s.journal };
}

function withMilitary(s: Scenario, military: Military, reason?: string) {
  const event = describeTransaction(s.military, military, { scenarioId: s.id, campaignDate: s.campaignDate, reason });
  return event ? withEvent(s, { military }, event) : s;
}

type Environment = (scenario: Scenario) => Promise<AssessmentEnvironment>;
const record = (s: Scenario, recordId: string) => s.military.records.find((item) => item.id === recordId);

async function editScenario(s: Scenario, op: z.infer<typeof operationSchema>, actor: string, environment: Environment): Promise<Scenario> {
  const context = { scenarioId: s.id, campaignDate: s.campaignDate };
  switch (op.kind) {
    case 'military.save': {
      const before = s.military.records.find((item) => item.id === op.record.id);
      checkRevision(before?.revision, op.expected);
      const metadata = recordMetadata(before ? 'edit' : 'create', before);
      return withMilitary(s, installRecord(s.military, { ...op.record, ...metadata, id: op.record.id }));
    }
    case 'feature.save': {
      const before = s.features.find((item) => item.id === op.feature.id);
      checkRevision(before?.updatedAt, op.expected);
      const layer = s.layers.find((item) => item.id === op.feature.layerId);
      if (!layer || layer.raster || layer.referenceOnly) throw Error('Choose an editable vector layer.');
      checkTopology(op.feature.geometry);
      if (s.campaign.regions.some((region) => region.boundaryFeatureId === op.feature.id) &&
          op.feature.geometry.type !== 'Polygon' && op.feature.geometry.type !== 'MultiPolygon') {
        throw Error('A regional clock boundary must remain a polygon.');
      }
      const time = new Date(Math.max(Date.now(), before ? Date.parse(before.updatedAt) + 1 : 0)).toISOString();
      const after = { ...op.feature, updatedAt: time, createdAt: before?.createdAt ?? time };
      const features = before ? s.features.map((item) => item.id === after.id ? after : item) : [...s.features, after];
      return withEvent(s, { features }, administrativeEvent(context, before ? 'Modify' : 'Create', 'Geographical feature · ' + after.name,
        [{ recordId: after.id, name: after.name, fields: { feature: { before, after } } }]));
    }
    case 'order.save': {
      const before = s.orders.find((item) => item.id === op.order.id);
      checkRevision(before?.revision, op.expected);
      if (s.executions.some((item) => item.orderId === op.order.id && openExecution(item.status))) {
        throw Error('This order has an open execution. Resolve it before editing the order.');
      }
      const after = saveOrder(s, { ...op.order, scenarioId: s.id, status: before?.status ?? 'Draft',
        createdAt: before?.createdAt ?? new Date().toISOString() }, op.status);
      const orders = before ? s.orders.map((item) => item.id === after.id ? after : item) : [...s.orders, after];
      return withEvent(s, { orders }, orderEvent(s, before, after));
    }
    case 'order.assess': {
      const order = s.orders.find((item) => item.id === op.orderId);
      checkRevision(order?.revision, op.expected);
      if (!order) throw Error('The movement order is unavailable.');
      const assessment = await assessRouteStreamed(s, order, { ...await environment(s), requestedKnots: op.requestedKnots });
      const assessments = [...s.assessments.filter((item) => item.orderId !== order.id), assessment];
      return withEvent(s, { assessments }, administrativeEvent(context, 'Route assessed', 'Route assessed · ' + order.name,
        [{ recordId: order.id, name: order.name, fields: { assessment: { after: assessment.id } } }]));
    }
    case 'order.schedule': {
      checkRevision(s.orders.find((item) => item.id === op.orderId)?.revision, op.expected);
      return scheduleDeparture(s, op.orderId, op.departureAt, op.reason);
    }
    case 'resource.adjust': {
      checkRevision(s.military.records.find((item) => item.id === op.entityId)?.revision, op.expected);
      return withMilitary(s, adjustInventory(s.military, op.entityId, op.resourceId, { mode: 'set', quantity: op.quantity }), op.reason);
    }
    case 'air.save': {
      const before = s.aviation.missions.find((item) => item.id === op.mission.id);
      checkRevision(before?.revision, op.expected);
      if (op.action === 'Draft') return saveMission(s, { ...op.mission, id: before?.id }).scenario;
      if (!before) throw Error('Save the mission draft first.');
      if (op.action === 'Schedule') return scheduleMission(s, before.id);
      return validateMission(s, before.id).scenario;
    }
    case 'condition.save': {
      const before = s.infrastructureConditions.find((item) => item.id === op.condition.id);
      checkRevision(before?.revision, op.expected);
      const time = new Date().toISOString();
      const condition = infrastructureConditionSchema.parse({ ...op.condition, id: before?.id ?? crypto.randomUUID(),
        updatedAt: time, createdAt: before?.createdAt ?? time, revision: crypto.randomUUID(), actor });
      const feature = s.features.find((item) => item.id === condition.featureId);
      if (!feature || !interpretInfrastructure(feature, s.layers.find((item) => item.id === feature.layerId)?.kind).type) {
        throw Error('Choose an existing infrastructure feature.');
      }
      if (condition.effectiveUntil && Date.parse(condition.effectiveUntil) <= Date.parse(condition.effectiveFrom)) {
        throw Error('The end of a condition must follow its start.');
      }
      const conditions = before ? s.infrastructureConditions.map((item) => item.id === condition.id ? condition : item)
        : [...s.infrastructureConditions, condition];
      return withEvent(s, { infrastructureConditions: conditions }, administrativeEvent(context, 'Campaign condition changed',
        'Campaign condition · ' + condition.condition, [{ recordId: condition.id, name: feature.name,
          fields: { condition: { before, after: condition } } }], condition.reason));
    }
    case 'military.delete': {
      checkRevision(record(s, op.recordId)?.revision, op.expected);
      return withMilitary(s, removeMilitaryRecord(s.military, op.recordId, op.replacementId), op.reason);
    }
    case 'military.attach':
      checkRevision(record(s, op.recordId)?.revision, op.expected);
      return withMilitary(s, attachPhysical(s.military, op.recordId, op.destinationId, op.frame));
    case 'military.detach':
      checkRevision(record(s, op.recordId)?.revision, op.expected);
      return withMilitary(s, detachPhysical(s.military, op.recordId));
    case 'military.reposition':
      checkRevision(record(s, op.recordId)?.revision, op.expected);
      return withMilitary(s, reposition(s.military, op.recordId, op.coordinates));
    case 'military.assign': {
      for (const item of op.ids) checkRevision(record(s, item)?.revision, op.expected[item] ?? null);
      return withMilitary(s, assignMany(s.military, op.ids, op.assignment, op.destinationId ?? undefined), op.reason);
    }
    case 'military.bulk':
      try { return applyBulk(s, op.request, actor).scenario; }
      catch (error) {
        if (error instanceof BulkConflict) throw new OperationError(409, 'stale_record', error.message);
        throw error;
      }
    case 'gameplay.apply': return applyGameplayPackage(s, op.package, { resetState: op.resetState, actor, reason: op.reason });
    case 'gameplay.remove': return removeGameplayPackage(s, { resetState: op.resetState, actor, reason: op.reason });
    case 'catalog.apply': return applyCatalog(s, parseCatalog(op.catalog), { entryIds: op.entryIds, recordIds: op.recordIds, links: op.links,
      replaceScenarioValues: op.replaceScenarioValues, actor, reason: op.reason }).scenario;
    case 'feature.delete': {
      const before = s.features.find((item) => item.id === op.featureId);
      checkRevision(before?.updatedAt, op.expected);
      if (s.campaign.regions.some((region) => region.boundaryFeatureId === op.featureId)) throw Error('Remove or move the region that uses this boundary first.');
      if (s.military.records.some((item) => item.kind === 'installation' && item.originFeatureId === op.featureId))
        throw Error('An installation was created from this feature. Clear its origin first.');
      return withEvent(s, { features: s.features.filter((item) => item.id !== op.featureId) }, administrativeEvent(context, 'Delete',
        'Geographical feature deleted · ' + before!.name, [{ recordId: before!.id, name: before!.name, fields: { feature: { before } } }]));
    }
    case 'features.import': {
      const layer = s.layers.find((item) => item.id === op.layerId);
      if (!layer || layer.raster || !layer.editable) throw Error('Choose an editable vector layer for the import.');
      const result = readGeoJSON(op.collection, layer.id, s.features.map((item) => item.id), op.nameField);
      if (result.errors.length) throw Error(result.errors.length + ' features could not be imported. ' + result.errors.slice(0, 3).join(' '));
      if (!result.features.length) throw Error('The file has no features.');
      return withEvent(s, { features: [...s.features, ...result.features] }, administrativeEvent(context, 'Create',
        'GIS import · ' + result.features.length + ' features into ' + layer.name, [{ recordId: layer.id, name: layer.name,
          fields: { features: { after: result.features.length }, warnings: { after: result.warnings.slice(0, 20) } } }]));
    }
    case 'layer.save': {
      const layer = layerSchema.parse(op.layer);
      const before = s.layers.find((item) => item.id === layer.id);
      checkRevision(before && fingerprint(before), op.expected);
      const layers = before ? s.layers.map((item) => item.id === layer.id ? layer : item) : [...s.layers, layer];
      return withEvent(s, { layers }, administrativeEvent(context, 'Settings', (before ? 'Layer modified · ' : 'Layer created · ') + layer.name,
        [{ recordId: layer.id, name: layer.name, fields: { layer: { before, after: layer } } }]));
    }
    case 'layer.delete': {
      const before = s.layers.find((item) => item.id === op.layerId);
      checkRevision(before && fingerprint(before), op.expected);
      const removed = s.features.filter((item) => item.layerId === op.layerId);
      const ids = new Set(removed.map((item) => item.id));
      if (s.campaign.regions.some((region) => region.boundaryFeatureId && ids.has(region.boundaryFeatureId)))
        throw Error('This layer holds a regional clock boundary. Move or remove the region first.');
      return withEvent(s, { layers: s.layers.filter((item) => item.id !== op.layerId), features: s.features.filter((item) => !ids.has(item.id)) },
        administrativeEvent(context, 'Delete', 'Layer deleted · ' + before!.name + ' (' + removed.length + ' features)',
          [{ recordId: before!.id, name: before!.name, fields: { layer: { before }, features: { before: removed.length } } }]));
    }
    case 'dataset.save': {
      const manifest = datasetManifestSchema.parse(op.manifest);
      const before = s.terrain.datasets.find((item) => item.id === manifest.id);
      checkRevision(before && fingerprint(before), op.expected);
      const datasets = before ? s.terrain.datasets.map((item) => item.id === manifest.id ? manifest : item) : [...s.terrain.datasets, manifest];
      checkDatasets({ ...s, terrain: { datasets } });
      return withEvent(s, { terrain: { datasets } }, administrativeEvent(context, 'Settings', 'Analytical dataset · ' + manifest.name,
        [{ recordId: manifest.id, name: manifest.name, fields: { dataset: { before, after: manifest } } }]));
    }
    case 'dataset.remove': {
      const before = s.terrain.datasets.find((item) => item.id === op.datasetId);
      checkRevision(before && fingerprint(before), op.expected);
      return withEvent(s, { terrain: { datasets: s.terrain.datasets.filter((item) => item.id !== op.datasetId) } }, administrativeEvent(context, 'Settings',
        'Analytical dataset removed · ' + before!.name, [{ recordId: before!.id, name: before!.name, fields: { dataset: { before } } }]));
    }
    case 'mobility.save': {
      checkRevision(s.mobility.rules.revision, op.expected);
      const mobility = mobilitySchema.parse(op.mobility);
      mobility.rules = { ...mobility.rules, revision: crypto.randomUUID() };
      return withEvent(s, { mobility }, administrativeEvent(context, 'Mobility profile modified', 'Mobility profiles and movement rules',
        [{ recordId: s.id, name: 'Mobility', fields: { profiles: { before: s.mobility.profiles.map((item) => item.id), after: mobility.profiles.map((item) => item.id) },
          rules: { before: s.mobility.rules, after: mobility.rules } } }]));
    }
    case 'region.save': {
      const before = s.campaign.regions.find((item) => item.id === op.region.id);
      checkRevision(before?.revision, op.expected);
      if (!before) return createRegion(s, op.region);
      return updateRegion(s, before.id, { name: op.region.name, color: op.region.color, boundaryFeatureId: op.region.boundaryFeatureId }, op.reason);
    }
    case 'region.delete':
      checkRevision(s.campaign.regions.find((item) => item.id === op.regionId)?.revision, op.expected);
      return removeRegion(s, op.regionId, op.reason);
    case 'departure.modify':
      checkRevision(s.campaign.schedules.find((item) => item.id === op.scheduleId)?.revision, op.expected);
      return modifyDeparture(s, op.scheduleId, { status: op.status, departureAt: op.departureAt }, op.reason);
    case 'execution.start': {
      checkRevision(s.orders.find((item) => item.id === op.orderId)?.revision, op.expected);
      const { execution, event } = startExecution(s, op.orderId, await environment(s));
      return withEvent(s, { executions: [...s.executions, execution] }, event);
    }
    case 'execution.pause': case 'execution.resume': case 'execution.cancel': case 'execution.assume': {
      checkRevision(s.executions.find((item) => item.id === op.executionId)?.revision, op.expected);
      const result = op.kind === 'execution.pause' ? pauseExecution(s, op.executionId, op.reason)
        : op.kind === 'execution.resume' ? resumeExecution(s, op.executionId, await environment(s))
          : op.kind === 'execution.cancel' ? cancelExecution(s, op.executionId, op.reason)
            : approveAssumption(s, op.executionId, op.assumption);
      const records = 'records' in result && result.records ? result.records as Scenario['military']['records'] : undefined;
      const orders = 'orders' in result && result.orders ? result.orders as Scenario['orders'] : undefined;
      return withEvent(s, { executions: result.executions, ...(orders ? { orders } : {}),
        ...(records ? { military: { ...s.military, records } } : {}) }, result.event);
    }
    case 'air.cancel': case 'air.recall': case 'air.recovery': case 'air.outcome': {
      checkRevision(s.aviation.missions.find((item) => item.id === op.missionId)?.revision, op.expected);
      if (op.kind === 'air.cancel') return cancelMission(s, op.missionId, op.reason);
      if (op.kind === 'air.recall') return recallMission(s, op.missionId, op.reason);
      if (op.kind === 'air.recovery') return reviseRecovery(s, op.missionId, { recoveryId: op.recoveryId, alternateRecoveryId: op.alternateRecoveryId }, op.reason);
      return resolveOutcome(s, op.missionId, op.action, op.reason, op.hostId);
    }
    case 'airfield.condition':
      checkRevision(record(s, op.installationId)?.revision, op.expected);
      return setAirfieldCondition(s, op.installationId, op.condition, op.note, op.reason);
    case 'resource.replenish':
      checkRevision(record(s, op.entityId)?.revision, op.expected);
      return withMilitary(s, adjustInventory(s.military, op.entityId, op.resourceId, { mode: op.mode, quantity: op.quantity }), op.reason);
    case 'fuel.transfer': {
      for (const item of [op.oilerId, ...op.targetIds]) checkRevision(record(s, item)?.revision, op.expected[item] ?? null);
      return withMilitary(s, transferFuel(s.military, { oilerId: op.oilerId, targetIds: op.targetIds, totalTonnes: op.totalTonnes,
        perShip: op.perShip }).military, op.reason ?? 'Fuel transfer');
    }
    case 'transport.embark':
      for (const item of [...op.unitIds, op.hostId]) checkRevision(record(s, item)?.revision, op.expected[item] ?? null);
      return withMilitary(s, embarkUnits(s.military, op.unitIds, op.hostId), op.reason);
    case 'transport.disembark':
      for (const item of op.unitIds) checkRevision(record(s, item)?.revision, op.expected[item] ?? null);
      return withMilitary(s, disembarkUnits(s.military, op.unitIds, op.coordinates), op.reason);
    case 'transport.convoy':
      for (const item of op.unitIds) checkRevision(record(s, item)?.revision, op.expected[item] ?? null);
      return withMilitary(s, createConvoy(s.military, op.unitIds, { name: op.name, cruisingKnots: op.cruisingKnots,
        at: op.coordinates }).military, op.reason);
    default: throw Error('Unknown operation.');
  }
}

export function finalizeChange(before: Scenario, proposed: Scenario, actor: string) {
  if (proposed === before) return before;
  let campaign = syncSubjectClocks(before, proposed);
  if (before.features !== proposed.features) campaign = reassignRegions(before, proposed, campaign);
  const events = correctionEvents(before, proposed);
  const journal = [...before.journal, ...[...proposed.journal.slice(before.journal.length), ...events].map((event) => ({ ...event, actor }))];
  const updatedAt = new Date(Math.max(Date.now(), Date.parse(before.updatedAt) + 1)).toISOString();
  // The repository validates the complete result once before committing (parsing a large scenario costs ~70 ms).
  return { ...proposed, campaign, journal, updatedAt };
}

export async function runOperation(scenario: Scenario, input: z.infer<typeof operationSchema>, actor: string, environment: Environment) {
  return finalizeChange(scenario, await editScenario(scenario, input, actor, environment), actor);
}
