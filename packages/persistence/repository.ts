import Dexie, { type Table } from 'dexie';
import { parseScenario, type Scenario } from '../domain/model.js';
import type { Military, MilitaryRecord } from '../domain/military/schema.js';
import type { JournalEvent } from '../domain/military/journal.js';
type Geography = Omit<Scenario, 'military' | 'journal'>;
type MilitaryRow = { scenarioId: string; id: string; kind: MilitaryRecord['kind']; record: MilitaryRecord };
type JournalRow = { scenarioId: string; id: string; ordinal: number; event: JournalEvent };
type Revision = { id: string; timestamp: string; capacityPolicy: Military['capacityPolicy']; settings?: Military['settings'] };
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
  declare journal: Table<JournalRow, [string, string]>;
  constructor(name = 'pacific-atlas-v1') {
    super(name);
    this.version(1).stores({ scenarios: 'id,updatedAt' });
    this.version(2).stores({ scenarios: 'id,updatedAt', military: '[scenarioId+id],scenarioId,kind', revisions: 'id' });
    this.version(3).stores({ journal: '[scenarioId+id],scenarioId' });
  }
  private hydrate(geography: Geography, revision: Revision | undefined, rows: MilitaryRow[], events: JournalRow[]) {
    if (!revision) return parseScenario(geography);
    return parseScenario({ ...geography, schemaVersion: 3, updatedAt: revision.timestamp, military: {
      records: rows.map((row) => row.record), capacityPolicy: revision.capacityPolicy, settings: revision.settings,
    }, journal: events.sort((a, b) => a.ordinal - b.ordinal).map((entry) => entry.event) });
  }
  get(id: string) {
    return this.transaction('r', [this.scenarios, this.military, this.revisions, this.journal], async () => {
      const geography = await this.scenarios.get(id);
      if (geography) return this.hydrate(geography, await this.revisions.get(id), await this.military.where('scenarioId').equals(id).toArray(),
        await this.journal.where('scenarioId').equals(id).toArray());
    });
  }
  async list() {
    return this.transaction('r', [this.scenarios, this.military, this.revisions, this.journal], async () => {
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
      return (await this.scenarios.toArray()).map((s) => this.hydrate(s, revisions.get(s.id), rows.get(s.id) ?? [], events.get(s.id) ?? []))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    });
  }
  async save(value: Scenario, expected: string | null, previous?: Scenario) {
    const prior = previous?.id === value.id && previous.updatedAt === expected ? previous : undefined;
    const { military, journal, ...geo } = prior ? value : parseScenario(value);
    await this.transaction('rw', [this.scenarios, this.military, this.revisions, this.journal], async () => {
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
      if (journal !== prior?.journal) {
        const recorded = prior?.journal.map((event) => event.id) ??
          (await this.journal.where('scenarioId').equals(geo.id).toArray()).sort((a, b) => a.ordinal - b.ordinal).map((row) => row.id);
        if (recorded.some((id, i) => journal[i]?.id !== id)) throw Error('The administrative journal is append-only.');
        const append = journal.slice(recorded.length).map((event, i) => ({ scenarioId: geo.id, id: event.id, ordinal: i + recorded.length, event }));
        if (append.length) await this.journal.bulkAdd(append);
      }
      await this.revisions.put({ id: geo.id, timestamp: geo.updatedAt, capacityPolicy: military.capacityPolicy, settings: military.settings });
    });
  }
  async remove(id: string, expected: string) {
    await this.transaction('rw', [this.scenarios, this.military, this.revisions, this.journal], async () => {
      if (((await this.revisions.get(id))?.timestamp ?? (await this.scenarios.get(id))?.updatedAt) !== expected)
        throw new ScenarioConflict();
      await this.scenarios.delete(id);
      await this.revisions.delete(id);
      await this.military.where('scenarioId').equals(id).delete();
      await this.journal.where('scenarioId').equals(id).delete();
    });
  }
}
