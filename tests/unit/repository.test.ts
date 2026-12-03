import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { test, expect, vi } from 'vitest';
import { LocalRepository } from '../../packages/persistence/repository.js';
import { newScenario } from '../../packages/domain/model.js';
import { militarySandbox } from '../../packages/domain/military/sandbox.js';
import { reposition } from '../../packages/domain/military/operations.js';
import { recordMetadata } from '../../packages/domain/military/schema.js';
import { describeTransaction } from '../../packages/domain/military/journal.js';
test('A second connection reads the scenario and rejects stale writes', async () => {
  const name = crypto.randomUUID(),
    a = new LocalRepository(name),
    s = newScenario('Shared file');
  await a.save(s, null);
  a.close();
  const b = new LocalRepository(name);
  const [copy] = await b.list();
  expect(copy).toEqual(s);
  const edited = {
    ...copy,
    name: 'Revised',
    updatedAt: new Date(Date.parse(s.updatedAt) + 1).toISOString(),
  };
  await b.save(edited, s.updatedAt);
  await expect(b.save(copy, s.updatedAt)).rejects.toThrow('Another tab');
  await b.remove(edited.id, edited.updatedAt);
  expect(await b.list()).toEqual([]);
  await b.delete();
});

test('A military commit updates only the changed entity and rolls back on write failure', async () => {
  const repo = new LocalRepository(crypto.randomUUID());
  try {
    const first = militarySandbox();
    await repo.save(first, null);
    const geography = await repo.scenarios.get(first.id);
    const next = { ...first, military: reposition(first.military, 'survey-group', [133, 19]),
      updatedAt: new Date(Date.parse(first.updatedAt) + 1).toISOString() };
    const updating = vi.fn();
    repo.military.hook('updating', updating);
    await repo.save(next, first.updatedAt, first);
    expect(updating).toHaveBeenCalledTimes(1);
    expect(await repo.scenarios.get(first.id)).toEqual(geography);
    expect(await repo.get(first.id)).toEqual(next);
    await expect(repo.save(first, first.updatedAt, first)).rejects.toThrow(/Another tab/);
    const fail = () => { throw Error('Injected write failure'); };
    repo.revisions.hook('updating', fail);
    const later = { ...next, military: reposition(next.military, 'survey-group', [134, 20]),
      updatedAt: new Date(Date.parse(next.updatedAt) + 1).toISOString() };
    await expect(repo.save(later, next.updatedAt, next)).rejects.toThrow('Injected write failure');
    expect(await repo.get(first.id)).toEqual(next);
    repo.revisions.hook('updating').unsubscribe(fail);
    await repo.save(later, next.updatedAt, next);
    expect(await repo.get(first.id)).toEqual(later);
  } finally {
    await repo.delete();
  }
});

test('A database upgraded from version 1 retains a military-only first save', async () => {
  const name = crypto.randomUUID();
  const legacy = new Dexie(name);
  legacy.version(1).stores({ scenarios: 'id,updatedAt' });
  const old = { ...newScenario('Legacy map'), schemaVersion: 1, military: undefined };
  await legacy.table('scenarios').put(old);
  legacy.close();
  const repo = new LocalRepository(name);
  try {
    const migrated = (await repo.get(old.id))!;
    const edited = { ...migrated, updatedAt: new Date(Date.parse(migrated.updatedAt) + 1).toISOString(),
      military: { ...migrated.military, records: [
        { ...recordMetadata('create'), kind: 'faction' as const, name: 'Survey Federation', color: '#8dc6cc', additional: {} },
      ] } };
    await repo.save(edited, migrated.updatedAt, migrated);
    expect((await repo.scenarios.get(old.id))?.schemaVersion).toBe(1);
    expect(await repo.get(old.id)).toEqual(edited);
  } finally { await repo.delete(); }
});

test('Journal and records commit atomically and an entity deletion preserves its events', async () => {
  const repo = new LocalRepository(crypto.randomUUID());
  try {
    const scenario = militarySandbox();
    await repo.save(scenario, null);
    const military = reposition(scenario.military, 'survey-group', [133, 19]);
    const base = { scenarioId: scenario.id, campaignDate: scenario.campaignDate };
    const event = describeTransaction(scenario.military, military, base)!;
    const updated = { ...scenario, military, journal: [event], updatedAt: new Date(Date.parse(scenario.updatedAt) + 1).toISOString() };
    const fail = () => { throw Error('Journal unavailable'); };
    repo.journal.hook('creating', fail);
    await expect(repo.save(updated, scenario.updatedAt, scenario)).rejects.toThrow('Journal unavailable');
    expect(await repo.get(scenario.id)).toEqual(scenario);
    repo.journal.hook('creating').unsubscribe(fail);
    await repo.save(updated, scenario.updatedAt, scenario);
    const undo = describeTransaction(military, scenario.military, { ...base, type: 'Undo' })!;
    const compensated = { ...scenario, journal: [event, undo], updatedAt: new Date(Date.parse(updated.updatedAt) + 1).toISOString() };
    await repo.save(compensated, updated.updatedAt, updated);
    expect((await repo.get(scenario.id))?.journal.map((entry) => entry.type)).toEqual(['Reposition', 'Undo']);
    const remaining = { ...military, records: military.records.filter((record) => record.id !== 'sundial' && record.id !== 'morning') };
    const deletion = describeTransaction(compensated.military, remaining, base)!;
    const deleted = { ...compensated, military: remaining, journal: [event, undo, deletion],
      updatedAt: new Date(Date.parse(compensated.updatedAt) + 1).toISOString() };
    await repo.save(deleted, compensated.updatedAt, compensated);
    expect((await repo.get(scenario.id))?.journal[2].changes.some((change) => change.recordId === 'morning')).toBe(true);
  } finally { await repo.delete(); }
});

test('Movement orders update granularly and roll back with their journal append', async () => {
  const { movementSandbox } = await import('../../packages/domain/movement/sandbox.js');
  const { orderEvent } = await import('../../packages/domain/movement/history.js');
  const scenario = movementSandbox(), repo = new LocalRepository(crypto.randomUUID());
  try {
    await repo.save(scenario, null);
    const geo = await repo.scenarios.get(scenario.id);
    const [before, ...rest] = scenario.orders;
    const after = { ...before, name: 'Revised local draft', revision: crypto.randomUUID(), status: 'Draft' as const };
    const updated = { ...scenario, orders: [after, ...rest], journal: [...scenario.journal, orderEvent(scenario, before, after)],
      updatedAt: new Date(Date.parse(scenario.updatedAt) + 1).toISOString() };
    const fail = () => { throw Error('Journal rejected the order'); };
    repo.journal.hook('creating', fail);
    await expect(repo.save(updated, scenario.updatedAt, scenario)).rejects.toThrow(/Journal rejected/);
    expect(await repo.getOrder(scenario.id, before.id)).toEqual(before);
    repo.journal.hook('creating').unsubscribe(fail);
    const writes = vi.fn();
    repo.orders.hook('updating', writes);
    await repo.save(updated, scenario.updatedAt, scenario);
    expect(writes).toHaveBeenCalledTimes(1);
    expect(await repo.getOrder(scenario.id, before.id)).toEqual(after);
    expect(await repo.scenarios.get(scenario.id)).toEqual(geo);
    expect(await repo.save(updated, scenario.updatedAt, scenario).catch((error) => error.message)).toMatch(/Another tab/);
    expect((await repo.get(scenario.id))?.journal.at(-1)?.changes[0].recordId).toBe(before.id);
  } finally { await repo.delete(); }
});
