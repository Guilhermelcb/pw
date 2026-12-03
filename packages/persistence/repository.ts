import Dexie, { type Table } from 'dexie';
import { parseScenario, type Scenario } from '../domain/model.js';
export interface ScenarioRepository {
  list(): Promise<Scenario[]>;
  save(value: Scenario, expected: string | null): Promise<void>;
  remove(id: string, expected: string): Promise<void>;
}
export class ScenarioConflict extends Error {
  constructor() {
    super('Another tab changed this scenario. Export your edits or reopen the saved version.');
  }
}
export class LocalRepository extends Dexie implements ScenarioRepository {
  declare scenarios: Table<Scenario, string>;
  constructor(name = 'pacific-atlas-v1') {
    super(name);
    this.version(1).stores({ scenarios: 'id,updatedAt' });
  }
  async list() {
    return (await this.scenarios.toArray())
      .map(parseScenario)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  async save(value: Scenario, expected: string | null) {
    const valid = parseScenario(value);
    await this.transaction('rw', this.scenarios, async () => {
      const old = await this.scenarios.get(valid.id);
      if ((old?.updatedAt ?? null) !== expected)
        throw new ScenarioConflict();
      await this.scenarios.put(valid);
    });
  }
  async remove(id: string, expected: string) {
    await this.transaction('rw', this.scenarios, async () => {
      if ((await this.scenarios.get(id))?.updatedAt !== expected)
        throw new ScenarioConflict();
      await this.scenarios.delete(id);
    });
  }
}
