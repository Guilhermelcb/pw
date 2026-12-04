import { assertExecutionConsistency } from '../domain/movement/reservations.js';
import Dexie, { type Table } from 'dexie';
import { parseScenario, type Scenario } from '../domain/model.js';
import type { Military, MilitaryRecord } from '../domain/military/schema.js';
import type { MovementOrder } from '../domain/movement/schema.js';
import type { JournalEvent } from '../domain/military/journal.js';
import type { MovementExecution, RouteAssessment } from '../domain/movement/records.js';
import type { InfrastructureCondition } from '../domain/movement/characteristics.js';
type Granular = 'military' | 'journal' | 'orders' | 'executions' | 'assessments' | 'infrastructureConditions' | 'mobility' | 'terrain' | 'campaign' | 'aviation';
type Geography = Omit<Scenario, Granular>;
type ExecutionRow = { scenarioId: string; id: string; orderId: string; status: string; execution: MovementExecution };
type AssessmentRow = { scenarioId: string; id: string; orderId: string; assessment: RouteAssessment };
type ConditionRow = { scenarioId: string; id: string; featureId: string; condition: InfrastructureCondition };
type MilitaryRow = { scenarioId: string; id: string; kind: MilitaryRecord['kind']; record: MilitaryRecord };
type OrderRow = { scenarioId: string; id: string; order: MovementOrder };
type JournalRow = { scenarioId: string; id: string; ordinal: number; event: JournalEvent };
type Revision = { id: string; timestamp: string; capacityPolicy: Military['capacityPolicy']; settings?: Military['settings']; movementModes?: Scenario['movementModes'];
  mobility?: Scenario['mobility']; terrain?: Scenario['terrain']; campaign?: Scenario['campaign']; aviation?: Scenario['aviation'] };
export interface ScenarioRepository {
  list(): Promise<Scenario[]>;
  get(id: string): Promise<Scenario | undefined>;
  getOrder(scenarioId: string, id: string): Promise<MovementOrder | undefined>;
  listOrders(scenarioId: string): Promise<MovementOrder[]>;
  save(value: Scenario, expected: string | null, previous?: Scenario): Promise<void>;
  remove(id: string, expected: string): Promise<void>;
}
export class ScenarioConflict extends Error {
  constructor() {
    super('Another tab changed this scenario. Export your edits or reopen the saved version.');
  }
}
export class LocalRepository extends Dexie implements ScenarioRepository {
  declare scenarios: Table<Geography, string>;
  declare military: Table<MilitaryRow, [string, string]>;
  declare revisions: Table<Revision, string>;
  declare orders: Table<OrderRow, [string, string]>;
  declare journal: Table<JournalRow, [string, string]>;
  declare executions: Table<ExecutionRow, [string, string]>;
  declare assessments: Table<AssessmentRow, [string, string]>;
  declare conditions: Table<ConditionRow, [string, string]>;
  constructor(name = 'pacific-atlas-v1') {
    super(name);
    this.version(1).stores({ scenarios: 'id,updatedAt' });
    this.version(2).stores({ scenarios: 'id,updatedAt', military: '[scenarioId+id],scenarioId,kind', revisions: 'id' });
    this.version(3).stores({ journal: '[scenarioId+id],scenarioId' });
    this.version(4).stores({ orders: '[scenarioId+id],scenarioId' });
    this.version(5).stores({ executions: '[scenarioId+id],scenarioId,orderId', assessments: '[scenarioId+id],scenarioId,orderId',
      conditions: '[scenarioId+id],scenarioId,featureId' });
  }
  private get allTables() {
    return [this.scenarios, this.military, this.revisions, this.journal, this.orders, this.executions, this.assessments, this.conditions];
  }
  private hydrate(geography: Geography, revision: Revision | undefined, rows: MilitaryRow[], events: JournalRow[], orders: OrderRow[],
    extra: { executions?: ExecutionRow[]; assessments?: AssessmentRow[]; conditions?: ConditionRow[] } = {}) {
    if (!revision) return parseScenario(geography);
    return parseScenario({ ...geography, schemaVersion: revision.campaign ? (revision.aviation ? 7 : 6) : 5, campaign: revision.campaign, aviation: revision.aviation, updatedAt: revision.timestamp, movementModes: revision.movementModes, orders: orders.map((row) => row.order), military: {
      records: rows.map((row) => row.record), capacityPolicy: revision.capacityPolicy, settings: revision.settings,
    }, journal: events.sort((a, b) => a.ordinal - b.ordinal).map((entry) => entry.event),
    mobility: revision.mobility, terrain: revision.terrain,
    executions: (extra.executions ?? []).map((row) => row.execution).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)),
    assessments: (extra.assessments ?? []).map((row) => row.assessment),
    infrastructureConditions: (extra.conditions ?? []).map((row) => row.condition).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)) });
  }
  async listExecutions(scenarioId: string) {
    return (await this.executions.where('scenarioId').equals(scenarioId).toArray()).map((row) => row.execution);
  }
  async getOrder(scenarioId: string, id: string) {
    return (await this.orders.get([scenarioId, id]))?.order;
  }
  async listOrders(scenarioId: string) {
    return (await this.orders.where('scenarioId').equals(scenarioId).toArray()).map((row) => row.order);
  }
  get(id: string) {
    return this.transaction('r', this.allTables, async () => {
      const geography = await this.scenarios.get(id);
      const of = <T>(table: Table<T, [string, string]>) => table.where('scenarioId').equals(id).toArray();
      if (geography) return this.hydrate(geography, await this.revisions.get(id), await of(this.military),
        await of(this.journal), await of(this.orders),
        { executions: await of(this.executions), assessments: await of(this.assessments), conditions: await of(this.conditions) });
    });
  }
  async list() {
    return this.transaction('r', this.allTables, async () => {
      const revisions = new Map((await this.revisions.toArray()).map((revision) => [revision.id, revision]));
      const rows = new Map<string, MilitaryRow[]>();
      for (const row of await this.military.toArray()) {
        if (!rows.has(row.scenarioId)) rows.set(row.scenarioId, []);
        rows.get(row.scenarioId)!.push(row);
      }
      const events = new Map<string, JournalRow[]>();
      for (const entry of await this.journal.toArray()) {
        if (!events.has(entry.scenarioId)) events.set(entry.scenarioId, []);
        events.get(entry.scenarioId)!.push(entry);
      }
      const orders = new Map<string, OrderRow[]>();
      for (const entry of await this.orders.toArray()) {
        if (!orders.has(entry.scenarioId)) orders.set(entry.scenarioId, []);
        orders.get(entry.scenarioId)!.push(entry);
      }
      const group = async <T extends { scenarioId: string }>(table: Table<T, [string, string]>) => {
        const map = new Map<string, T[]>();
        for (const entry of await table.toArray()) {
          if (!map.has(entry.scenarioId)) map.set(entry.scenarioId, []);
          map.get(entry.scenarioId)!.push(entry);
        }
        return map;
      };
      const executions = await group(this.executions), assessments = await group(this.assessments), conditions = await group(this.conditions);
      return (await this.scenarios.toArray()).map((s) => this.hydrate(s, revisions.get(s.id), rows.get(s.id) ?? [], events.get(s.id) ?? [], orders.get(s.id) ?? [],
        { executions: executions.get(s.id), assessments: assessments.get(s.id), conditions: conditions.get(s.id) }))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    });
  }
  async save(value: Scenario, expected: string | null, previous?: Scenario) {
    const prior = previous?.id === value.id && previous.updatedAt === expected ? previous : undefined;
    const { military, journal, orders, movementModes, executions, assessments, infrastructureConditions, mobility, terrain, campaign, aviation, ...geo } = prior ? value : parseScenario(value);
    if (prior && (prior.military.records !== military.records || prior.executions !== executions))
      assertExecutionConsistency(military, executions);
    await this.transaction('rw', this.allTables, async () => {
      const revision = await this.revisions.get(geo.id);
      if ((revision?.timestamp ?? (await this.scenarios.get(geo.id))?.updatedAt ?? null) !== expected)
        throw new ScenarioConflict();
      if (!prior || geo.features !== prior.features || geo.layers !== prior.layers || geo.camera !== prior.camera ||
          geo.name !== prior.name || geo.description !== prior.description || geo.campaignDate !== prior.campaignDate)
        await this.scenarios.put(geo);
      if (!prior || military.records !== prior.military.records) {
        const previousRecords = new Map((prior?.military.records ?? (await this.military.where('scenarioId').equals(geo.id).toArray()).map((entry) => entry.record))
          .map((record) => [record.id, record]));
        const writes: MilitaryRow[] = [];
        for (const record of military.records) {
          if (previousRecords.get(record.id) !== record) writes.push({ scenarioId: geo.id, id: record.id, kind: record.kind, record });
          previousRecords.delete(record.id);
        }
        if (writes.length) await this.military.bulkPut(writes);
        if (previousRecords.size) await this.military.bulkDelete([...previousRecords.keys()].map((id) => [geo.id, id]));
      }
      if (orders !== prior?.orders) {
        const existing = new Map((prior?.orders ?? (await this.orders.where('scenarioId').equals(geo.id).toArray()).map((row) => row.order))
          .map((order) => [order.id, order]));
        const writes: OrderRow[] = [];
        for (const order of orders) {
          if (existing.get(order.id) !== order) writes.push({ scenarioId: geo.id, id: order.id, order });
          existing.delete(order.id);
        }
        if (writes.length) await this.orders.bulkPut(writes);
        if (existing.size) await this.orders.bulkDelete([...existing.keys()].map((id) => [geo.id, id]));
      }
      // Executions, assessments and infrastructure conditions are written row by row in the same checked transaction.
      const sync = async <T extends { id: string }, R>(table: Table<R, [string, string]>, next: T[], before: T[] | undefined, row: (item: T) => R) => {
        if (next === before) return;
        const existing = new Map((before ?? (await table.where('scenarioId').equals(geo.id).toArray() as unknown as { id: string }[]).map((entry) => ({ id: entry.id } as T)))
          .map((item) => [item.id, item]));
        const writes = next.filter((item) => existing.get(item.id) !== item).map(row);
        for (const item of next) existing.delete(item.id);
        if (writes.length) await table.bulkPut(writes);
        if (existing.size) await table.bulkDelete([...existing.keys()].map((id) => [geo.id, id]));
      };
      await sync(this.executions, executions, prior?.executions, (execution) => ({ scenarioId: geo.id, id: execution.id, orderId: execution.orderId, status: execution.status, execution }));
      await sync(this.assessments, assessments, prior?.assessments, (assessment) => ({ scenarioId: geo.id, id: assessment.id, orderId: assessment.orderId, assessment }));
      await sync(this.conditions, infrastructureConditions, prior?.infrastructureConditions, (condition) => ({ scenarioId: geo.id, id: condition.id, featureId: condition.featureId, condition }));
      if (journal !== prior?.journal) {
        const recorded = prior?.journal.map((event) => event.id) ??
          (await this.journal.where('scenarioId').equals(geo.id).toArray()).sort((a, b) => a.ordinal - b.ordinal).map((row) => row.id);
        if (recorded.some((id, i) => journal[i]?.id !== id)) throw Error('The administrative journal is append-only.');
        const append = journal.slice(recorded.length).map((event, i) => ({ scenarioId: geo.id, id: event.id, ordinal: i + recorded.length, event }));
        if (append.length) await this.journal.bulkAdd(append);
      }
      if (this.failNextWrite) { this.failNextWrite = false; throw Error('Simulated write failure'); }
      // Regional clocks, schedules, simulation clocks, transfers and air missions are written with the revision in the same transaction.
      await this.revisions.put({ id: geo.id, timestamp: geo.updatedAt, capacityPolicy: military.capacityPolicy, settings: military.settings, movementModes, mobility, terrain, campaign, aviation });
    });
  }
  /** Test hook: abort the next save transaction after its row writes, to verify rollback. */
  failNextWrite = false;
  async remove(id: string, expected: string) {
    await this.transaction('rw', this.allTables, async () => {
      if (((await this.revisions.get(id))?.timestamp ?? (await this.scenarios.get(id))?.updatedAt) !== expected)
        throw new ScenarioConflict();
      await this.scenarios.delete(id);
      await this.revisions.delete(id);
      await this.military.where('scenarioId').equals(id).delete();
      await this.journal.where('scenarioId').equals(id).delete();
      await this.orders.where('scenarioId').equals(id).delete();
      for (const table of [this.executions, this.assessments, this.conditions]) await table.where('scenarioId').equals(id).delete();
    });
  }
}
