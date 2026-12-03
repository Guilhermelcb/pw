import 'fake-indexeddb/auto';
import { test, expect } from 'vitest';
import { LocalRepository } from '../../packages/persistence/repository.js';
import { newScenario } from '../../packages/domain/model.js';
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
