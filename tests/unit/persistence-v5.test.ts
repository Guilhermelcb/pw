import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { beforeAll, expect, test, vi } from 'vitest';
import { LocalRepository } from '../../packages/persistence/repository.js';
import { newScenario, parseScenario, type Scenario } from '../../packages/domain/model.js';
import { terrainSandbox } from '../../packages/domain/movement/terrain-sandbox.js';
import { assessRoute } from '../../packages/domain/terrain/analysis.js';
import { commitAdvance, orderReadiness, previewAdvance, startExecution } from '../../packages/domain/movement/execution.js';
import { fixtureManifest, fixtureProvider } from '../../packages/terrain-data/fixture.js';
import { correctionEvents } from '../../packages/domain/terrain/history.js';
import { correctionKey } from '../../packages/domain/terrain/overrides.js';

const provider = fixtureProvider();
const env = { sources: [provider] };
beforeAll(async () => { await provider.ensure(provider.manifest.bounds); });
/** Rows come back keyed by id; compare documents independently of row order and absent optional keys. */
const normal = (s: Scenario) => JSON.parse(JSON.stringify({ ...s, orders: [...s.orders].sort((a, b) => a.id.localeCompare(b.id)) }));
const later = (s: Scenario, ms = 1) => new Date(Date.parse(s.updatedAt) + ms).toISOString();

function executed() {
  const base = terrainSandbox();
  const order = base.orders.find((item) => item.name.startsWith('Kestrel road'))!;
  const s = { ...base, assessments: [assessRoute(base, order, env)] };
  const { execution, event } = startExecution(s, order.id, env);
  const started = { ...s, executions: [execution], journal: [...s.journal, event] };
  return { started, order, executionId: execution.id };
}

test('Movement commits write execution, root position and journal granularly in one transaction', async () => {
  const repo = new LocalRepository(crypto.randomUUID());
  try {
    const { started, executionId } = executed();
    await repo.save(started, null);
    expect(normal((await repo.get(started.id))!)).toEqual(normal(started));
    const preview = previewAdvance(started, executionId, 3600, env);
    const result = commitAdvance(started, preview, env);
    const next: Scenario = { ...started, executions: result.executions, military: { ...started.military, records: result.records },
      journal: [...started.journal, result.event], updatedAt: later(started) };
    const militaryWrites = vi.fn(), orderWrites = vi.fn(), assessmentWrites = vi.fn();
    repo.military.hook('updating', militaryWrites);
    repo.orders.hook('updating', orderWrites);
    repo.assessments.hook('updating', assessmentWrites);
    await repo.save(next, started.updatedAt, started);
    expect(militaryWrites).toHaveBeenCalledTimes(1);
    expect(orderWrites).not.toHaveBeenCalled();
    expect(assessmentWrites).not.toHaveBeenCalled();
    const stored = (await repo.get(started.id))!;
    expect(stored.executions[0].distanceMeters).toBeCloseTo(4500, 3);
    expect(stored.journal.at(-1)!.type).toBe('Execution advanced');
    expect(normal(stored)).toEqual(normal(next));
    expect(await repo.listExecutions(started.id)).toEqual(next.executions);
    // A failing transaction leaves the previous state intact.
    const preview2 = previewAdvance(next, executionId, 3600, env);
    const result2 = commitAdvance(next, preview2, env);
    const failed: Scenario = { ...next, executions: result2.executions, military: { ...next.military, records: result2.records },
      journal: [...next.journal, result2.event], updatedAt: later(next) };
    repo.failNextWrite = true;
    await expect(repo.save(failed, next.updatedAt, next)).rejects.toThrow('Simulated write failure');
    expect(normal((await repo.get(started.id))!)).toEqual(normal(next));
    await repo.save(failed, next.updatedAt, next);
    expect((await repo.get(started.id))!.executions[0].distanceMeters).toBeCloseTo(9000, 3);
  } finally { await repo.delete(); }
});

test('Reloading restores execution progress, assessments, conditions and mobility configuration', async () => {
  const name = crypto.randomUUID();
  const repo = new LocalRepository(name);
  try {
    const { started } = executed();
    await repo.save(started, null);
    repo.close();
    const reopened = new LocalRepository(name);
    const copy = (await reopened.get(started.id))!;
    expect(copy.executions).toEqual(started.executions);
    expect(copy.assessments).toEqual(started.assessments);
    expect(copy.infrastructureConditions).toEqual(started.infrastructureConditions);
    expect(copy.mobility).toEqual(started.mobility);
    expect(copy.terrain.datasets[0].id).toBe(fixtureManifest.id);
    const order = copy.orders.find((item) => item.name.startsWith('Kestrel road'))!;
    expect(orderReadiness(copy, order, env).execution).toBe('Active');
    reopened.close();
  } finally { await new LocalRepository(name).delete(); }
});

test('A version 4 database upgrades without losing data and v4 documents migrate to v5', async () => {
  const name = crypto.randomUUID();
  const legacy = new Dexie(name);
  legacy.version(4).stores({ scenarios: 'id,updatedAt', military: '[scenarioId+id],scenarioId,kind', journal: '[scenarioId+id],scenarioId,ordinal',
    revisions: 'id', orders: '[scenarioId+id],scenarioId' });
  const old = { ...newScenario('Legacy v4'), schemaVersion: 4 } as Record<string, unknown>;
  for (const key of ['terrain', 'mobility', 'executions', 'assessments', 'infrastructureConditions']) delete old[key];
  await legacy.table('scenarios').put(old);
  legacy.close();
  const repo = new LocalRepository(name);
  try {
    const migrated = (await repo.get(String(old.id)))!;
    expect(migrated).toMatchObject({ schemaVersion: 7, executions: [], assessments: [], infrastructureConditions: [], terrain: { datasets: [] } });
    expect(migrated.mobility.profiles).toEqual([]);
    expect(migrated.campaign.regions).toMatchObject([{ isDefault: true, at: migrated.campaignDate }]);
    expect(parseScenario({ ...old }).schemaVersion).toBe(7);
    expect(() => parseScenario({ ...old, schemaVersion: 8 })).toThrow();
  } finally { await repo.delete(); }
});

test('Export and import keep user properties, corrections and missing external dataset references', () => {
  const s = terrainSandbox();
  const external = { ...fixtureManifest, id: 'pilot-external', name: 'External pilot', kind: 'raster-tiles' as const, evidence: 'Modern baseline' as const,
    url: 'https://example.invalid/{column}/{row}.paat' };
  const withExternal = { ...s, terrain: { datasets: [...s.terrain.datasets, external] },
    features: s.features.map((item, i) => i === 0 ? { ...item, properties: { ...item.properties, customNote: 'kept' } } : item) };
  const copy = parseScenario(JSON.parse(JSON.stringify(withExternal)));
  expect(copy.terrain.datasets.map((item) => item.id)).toEqual([fixtureManifest.id, 'pilot-external']);
  expect(copy.features[0].properties.customNote).toBe('kept');
  const correction = copy.features.find((item) => item.properties[correctionKey]);
  expect(correction?.properties[correctionKey]).toMatchObject({ evidence: 'Fictional' });
  // Assessments record the datasets they used, so a missing external dataset makes them stale rather than silently current.
  const order = copy.orders[0];
  const assessment = assessRoute(copy, order, env);
  expect(assessment.dependencies.datasets).toBeTruthy();
});

test('Correction edits produce journal events for creation, modification and deletion', () => {
  const s = terrainSandbox();
  const target = s.features.find((item) => item.properties[correctionKey])!;
  const modified = { ...s, features: s.features.map((item) => item.id === target.id
    ? { ...item, properties: { ...item.properties, [correctionKey]: { ...item.properties[correctionKey] as object, priority: 4 } } } : item) };
  expect(correctionEvents(s, modified).map((item) => item.type)).toEqual(['Terrain correction modified']);
  const removed = { ...s, features: s.features.filter((item) => item.id !== target.id) };
  expect(correctionEvents(s, removed).map((item) => item.type)).toEqual(['Terrain correction deleted']);
  expect(correctionEvents(removed, s).map((item) => item.type)).toEqual(['Terrain correction created']);
  expect(correctionEvents(s, modified, 'Undo')[0].type).toBe('Undo');
});
