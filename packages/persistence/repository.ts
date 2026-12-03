import Dexie, { type Table } from 'dexie';
import { parseScenario, type Scenario } from '../domain/model.js';
import type { Military, MilitaryRecord } from '../domain/military/schema.js';
type Geography = Omit<Scenario, 'military'>;
type MilitaryRow = { scenarioId: string; id: string; kind: MilitaryRecord['kind']; record: MilitaryRecord };
type Revision = { id: string; timestamp: string; capacityPolicy: Military['capacityPolicy'] };
export interface ScenarioRepository {
  list(): Promise<Scenario[]>;
  get(id: string): Promise<Scenario | undefined>;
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
  constructor(name = 'pacific-atlas-v1') {
    super(name);
    this.version(1).stores({ scenarios: 'id,updatedAt' });
    this.version(2).stores({ scenarios: 'id,updatedAt', military: '[scenarioId+id],scenarioId,kind', revisions: 'id' });
  }
  private hydrate(geography: Geography, revision: Revision | undefined, rows: MilitaryRow[]) {
    if (!revision) return parseScenario(geography);
    return parseScenario({ ...geography, schemaVersion: 2, updatedAt: revision.timestamp, military: {
      records: rows.map((row) => row.record), capacityPolicy: revision.capacityPolicy,
    } });
  }
  get(id: string) {
    return this.transaction('r', this.scenarios, this.military, this.revisions, async () => {
      const geography = await this.scenarios.get(id);
      if (geography) return this.hydrate(geography, await this.revisions.get(id), await this.military.where('scenarioId').equals(id).toArray());
    });
  }
  async list() {
    return this.transaction('r', this.scenarios, this.military, this.revisions, async () => {
      const revisions = new Map((await this.revisions.toArray()).map((revision) => [revision.id, revision]));
      const rows = new Map<string, MilitaryRow[]>();
      for (const row of await this.military.toArray()) {
        if (!rows.has(row.scenarioId)) rows.set(row.scenarioId, []);
        rows.get(row.scenarioId)!.push(row);
      }
      return (await this.scenarios.toArray()).map((s) => this.hydrate(s, revisions.get(s.id), rows.get(s.id) ?? []))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    });
  }
  async save(value: Scenario, expected: string | null, previous?: Scenario) {
    const prior = previous?.id === value.id && previous.updatedAt === expected ? previous : undefined;
    const { military, ...geo } = prior ? value : parseScenario(value);
    await this.transaction('rw', this.scenarios, this.military, this.revisions, async () => {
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
      await this.revisions.put({ id: geo.id, timestamp: geo.updatedAt, capacityPolicy: military.capacityPolicy });
    });
  }
  async remove(id: string, expected: string) {
    await this.transaction('rw', this.scenarios, this.military, this.revisions, async () => {
      if (((await this.revisions.get(id))?.timestamp ?? (await this.scenarios.get(id))?.updatedAt) !== expected)
        throw new ScenarioConflict();
      await this.scenarios.delete(id);
      await this.revisions.delete(id);
      await this.military.where('scenarioId').equals(id).delete();
    });
  }
}
