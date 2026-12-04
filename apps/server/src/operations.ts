import { z } from 'zod';
import { scheduleMission, saveMission, validateMission } from '../../../packages/domain/aviation/admin.js';
import { missionSchema } from '../../../packages/domain/aviation/schema.js';
import { scheduleDeparture, reassignRegions } from '../../../packages/domain/campaign/admin.js';
import { syncSubjectClocks } from '../../../packages/domain/campaign/clocks.js';
import { checkTopology } from '../../../packages/domain/gis.js';
import { administrativeEvent, describeTransaction, type JournalEvent } from '../../../packages/domain/military/journal.js';
import { installRecord } from '../../../packages/domain/military/operations.js';
import { militaryRecordSchema, recordMetadata, type Military } from '../../../packages/domain/military/schema.js';
import { featureSchema, parseScenario, type Scenario } from '../../../packages/domain/model.js';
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
]);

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
  }
}

export function finalizeChange(before: Scenario, proposed: Scenario, actor: string) {
  if (proposed === before) return before;
  let campaign = syncSubjectClocks(before, proposed);
  if (before.features !== proposed.features) campaign = reassignRegions(before, proposed, campaign);
  const events = correctionEvents(before, proposed);
  const journal = [...before.journal, ...[...proposed.journal.slice(before.journal.length), ...events].map((event) => ({ ...event, actor }))];
  const updatedAt = new Date(Math.max(Date.now(), Date.parse(before.updatedAt) + 1)).toISOString();
  return parseScenario({ ...proposed, campaign, journal, updatedAt });
}

export async function runOperation(scenario: Scenario, input: z.infer<typeof operationSchema>, actor: string, environment: Environment) {
  return finalizeChange(scenario, await editScenario(scenario, input, actor, environment), actor);
}
