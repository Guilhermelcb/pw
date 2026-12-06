import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { newFeature, newScenario, parseScenario } from '../../../packages/domain/model.js';
import { recordMetadata, type MilitaryRecord } from '../../../packages/domain/military/schema.js';
import { fingerprint } from '../../../packages/domain/hash.js';
import type { SharedChange, SharedSnapshot } from '../../../packages/shared-campaign/protocol.js';
import { frontendOrigin, serverFor, signIn } from './helpers.js';
import { migrate, type Database } from '../src/db.js';
import { testDatabase } from './database.js';

/** v0.8.1 shared administration: bulk edits, structural edits, layer management and server-side reversal. */
const admin = { id: '30000000000000001', name: 'Fictional administrator' };
let db: Database;
let app: ReturnType<typeof serverFor>;
let cookie = '';

async function call<T = unknown>(method: 'GET' | 'POST', url: string, payload?: unknown) {
  const response = await app.inject({ method, url: '/api/v1' + url, payload: payload as object, headers: { cookie, origin: frontendOrigin } });
  return { status: response.statusCode, body: (response.body ? response.json() : undefined) as T };
}

function fictional() {
  const s = newScenario('Fictional administration test');
  s.features.push(newFeature(s.layers[0].id, 'Fictional depot', { type: 'Point', coordinates: [150, 10] }));
  const ground = (id: string, coordinates: [number, number], parentId?: string) => ({ ...recordMetadata('create'), id, kind: 'ground', name: 'Fictional ' + id,
    echelon: parentId ? 'Regiment' : 'Division', parentId, position: { mode: 'independent', coordinates },
    inventories: [{ resource: 'General supplies', resourceId: 'general-supplies', unit: 't', quantity: 20, capacity: 50 }] });
  s.military.records = [ground('alpha', [150.1, 10.1]), ground('alpha-1', [150.11, 10.1], 'alpha'), ground('alpha-2', [150.12, 10.1], 'alpha'),
    ground('bravo', [150.3, 10.2])] as MilitaryRecord[];
  return parseScenario(JSON.parse(JSON.stringify(s)));
}

async function campaign() {
  const created = await call<SharedSnapshot>('POST', '/campaigns', { scenario: fictional(), visibility: 'administrator-only' });
  expect(created.status).toBe(201);
  return created.body;
}
const load = async (id: string) => (await call<SharedSnapshot>('GET', '/campaigns/' + id)).body.scenario;
const op = (id: string, body: unknown) => call<SharedChange & { code?: string; message?: string }>('POST', '/campaigns/' + id + '/operations', body);
const rec = (s: SharedSnapshot['scenario'], id: string) => s.military.records.find((item) => item.id === id) as Extract<MilitaryRecord, { kind: 'ground' }>;

beforeEach(async () => {
  db = testDatabase();
  await migrate(db);
  app = serverFor(db);
  await app.ready();
  cookie = await signIn(db, admin);
});
afterEach(async () => {
  await app.close();
  await db.close();
});

describe('shared administration', () => {
  it('applies reference catalog entries through the server and journals them', async () => {
    const { id } = await campaign();
    const added = await op(id, { kind: 'military.save', expected: null, record: { ...recordMetadata('create'), id: 'fictional-type', kind: 'aircraft-type',
      name: 'Fictional type', specs: { enduranceHours: 3, provisional: ['enduranceHours'] } } });
    expect(added.status).toBe(200);
    const value = (v: unknown, unit: string) => ({ value: v, unit, status: 'Reported', observationIds: [], version: 1 });
    const catalog = { format: 'pacific-atlas-catalog', formatVersion: 1, id: 'fictional-catalog', name: 'Fictional catalog', version: 1,
      updatedAt: '2026-12-05T00:00:00.000Z', entries: [{ id: 'aircraft:fictional-type', entityType: 'aircraft', name: 'Fictional type',
        values: { enduranceHours: value(5, 'h'), payloadKg: value(100, 'kg') }, createdVersion: 1, updatedVersion: 1 }] };
    const applied = await op(id, { kind: 'catalog.apply', catalog, links: { 'fictional-type': 'aircraft:fictional-type' }, reason: 'Fictional catalog test' });
    expect(applied.status).toBe(200);
    const after = (await load(id)).military.records.find((item) => item.id === 'fictional-type') as Extract<MilitaryRecord, { kind: 'aircraft-type' }>;
    expect(after.specs).toMatchObject({ enduranceHours: 5, payloadKg: 100 });
    expect(after.specs.provisional).toBeUndefined();
    expect((after.additional.catalog as { entryId: string }).entryId).toBe('aircraft:fictional-type');
    expect((await op(id, { kind: 'catalog.apply', catalog: { format: 'wrong' } })).status).toBe(422);
  });

  it('applies a previewed bulk edit to an organizational branch atomically and rejects a stale basis', async () => {
    const { id, scenario } = await campaign();
    const selection = { ids: [], branches: [{ rootId: 'alpha', relation: 'Organizational', perspective: 'Administrative', includeRoot: true }] };
    const basis = Object.fromEntries(['alpha', 'alpha-1', 'alpha-2'].map((key) => [key, rec(scenario, key).revision]));
    const request = { selection, change: { status: 'Limited', inventories: [{ resourceId: 'general-supplies', mode: 'fill' }] }, reason: 'Fictional bulk test', basis };
    const applied = await op(id, { kind: 'military.bulk', request });
    expect(applied.status).toBe(200);
    const after = await load(id);
    for (const key of ['alpha', 'alpha-1', 'alpha-2']) expect(rec(after, key)).toMatchObject({ status: 'Limited' });
    expect(rec(after, 'bravo')).not.toMatchObject({ status: 'Limited' });
    expect(after.journal.at(-1)?.summary).toMatch(/^Bulk edit · 3 records/);
    // Repeating the request with the original basis is stale: the records changed.
    const stale = await op(id, { kind: 'military.bulk', request: { ...request, change: { status: 'Available' } } });
    expect(stale.status, JSON.stringify(stale.body)).toBe(409);
    expect(stale.body.message).toMatch(/changed after the preview/);
  });

  it('deletes, repositions and reassigns records, and manages layers with revision checks', async () => {
    const { id, scenario } = await campaign();
    const moved = await op(id, { kind: 'military.reposition', recordId: 'bravo', coordinates: [151, 11], expected: rec(scenario, 'bravo').revision });
    expect(moved.status).toBe(200);
    let s = await load(id);
    expect(rec(s, 'bravo').position).toMatchObject({ mode: 'independent', coordinates: [151, 11] });
    const assign = await op(id, { kind: 'military.assign', ids: ['bravo'], assignment: 'Administrative', destinationId: 'alpha',
      expected: { bravo: rec(s, 'bravo').revision } });
    expect(assign.status).toBe(200);
    s = await load(id);
    expect(rec(s, 'bravo')).toMatchObject({ parentId: 'alpha' });
    const removed = await op(id, { kind: 'military.delete', recordId: 'alpha-2', expected: rec(s, 'alpha-2').revision, reason: 'Fictional removal' });
    expect(removed.status).toBe(200);
    s = await load(id);
    expect(s.military.records.some((item) => item.id === 'alpha-2')).toBe(false);
    const layer = { ...s.layers[0], name: 'Renamed fictional layer' };
    expect((await op(id, { kind: 'layer.save', layer, expected: 'wrong' })).status).toBe(409);
    expect((await op(id, { kind: 'layer.save', layer, expected: fingerprint(s.layers[0]) })).status).toBe(200);
    s = await load(id);
    expect(s.layers[0].name).toBe('Renamed fictional layer');
    const replenish = await op(id, { kind: 'resource.replenish', entityId: 'alpha', resourceId: 'general-supplies', mode: 'fill',
      reason: 'Fictional replenishment', expected: rec(s, 'alpha').revision });
    expect(replenish.status).toBe(200);
    s = await load(id);
    expect((rec(s, 'alpha') as { inventories: { quantity?: number }[] }).inventories[0].quantity).toBe(50);
  });

  it('transfers oiler fuel, embarks units and forms convoys through server operations', async () => {
    const { id } = await campaign();
    const save = async (record: object) => expect((await op(id, { kind: 'military.save', expected: null, record: { ...recordMetadata('create'), ...record } })).status).toBe(200);
    const fuel = (quantity: number) => [{ resourceId: 'ship-fuel', resource: 'Ship fuel', unit: 't', quantity }];
    await save({ id: 'oiler-class', kind: 'ship-class', name: 'Fictional oiler class', specs: { fuelCapacityTonnes: 100, tankerCapacityTonnes: 900 } });
    await save({ id: 'escort-class', kind: 'ship-class', name: 'Fictional escort class', specs: { fuelCapacityTonnes: 200, troopCapacity: 5000 } });
    await save({ id: 'oiler', kind: 'ship', name: 'Fictional oiler', templateId: 'oiler-class', position: { mode: 'independent', coordinates: [150, 10] }, inventories: fuel(600) });
    await save({ id: 'escort', kind: 'ship', name: 'Fictional escort', templateId: 'escort-class', position: { mode: 'independent', coordinates: [150, 10] }, inventories: fuel(50) });
    let s = await load(id);
    const revisions = (...ids: string[]) => Object.fromEntries(ids.map((item) => [item, rec(s, item).revision]));
    const transfer = await op(id, { kind: 'fuel.transfer', oilerId: 'oiler', targetIds: ['escort'], expected: revisions('oiler', 'escort') });
    expect(transfer.status, JSON.stringify(transfer.body)).toBe(200);
    s = await load(id);
    const quantity = (item: string) => (rec(s, item) as unknown as { inventories: { quantity: number }[] }).inventories[0].quantity;
    expect([quantity('oiler'), quantity('escort')]).toEqual([450, 200]);
    expect((await op(id, { kind: 'transport.embark', unitIds: ['bravo'], hostId: 'escort', expected: { bravo: 'stale' } })).status).toBe(409);
    expect((await op(id, { kind: 'transport.embark', unitIds: ['bravo'], hostId: 'escort', expected: revisions('bravo', 'escort') })).status).toBe(200);
    s = await load(id);
    expect(rec(s, 'bravo').position).toEqual({ mode: 'hosted', hostId: 'escort' });
    const convoy = await op(id, { kind: 'transport.convoy', unitIds: ['alpha-1'], name: 'Fictional convoy', cruisingKnots: 8, expected: revisions('alpha-1') });
    expect(convoy.status, JSON.stringify(convoy.body)).toBe(200);
    s = await load(id);
    const convoyId = (rec(s, 'alpha-1').position as { hostId: string }).hostId;
    expect(s.military.records.find((item) => item.id === convoyId)).toMatchObject({ kind: 'naval', name: 'Fictional convoy' });
    expect((await op(id, { kind: 'transport.disembark', unitIds: ['alpha-1'], coordinates: [151, 11], expected: revisions('alpha-1') })).status).toBe(200);
    s = await load(id);
    expect(rec(s, 'alpha-1').position).toEqual({ mode: 'independent', coordinates: [151, 11] });
    expect(s.military.records.some((item) => item.id === convoyId)).toBe(false);
  });

  it('reverses a change on the server, journals it, and refuses conflicting or repeated reversals', async () => {
    const { id, scenario } = await campaign();
    const first = await op(id, { kind: 'military.reposition', recordId: 'bravo', coordinates: [151, 11], expected: rec(scenario, 'bravo').revision });
    const unrelated = await op(id, { kind: 'military.reposition', recordId: 'alpha', coordinates: [150.5, 10.5], expected: rec(scenario, 'alpha').revision });
    expect([first.status, unrelated.status]).toEqual([200, 200]);
    let s = await load(id);
    const later = await op(id, { kind: 'military.reposition', recordId: 'alpha', coordinates: [150.6, 10.6], expected: rec(s, 'alpha').revision });
    expect(later.status).toBe(200);
    // Reversing the second change conflicts with the third, which touched the same record.
    const conflict = await call<{ code: string; message: string }>('POST', '/campaigns/' + id + '/revert', { revision: unrelated.body.revision, reason: 'Test' });
    expect(conflict.status).toBe(409);
    expect(conflict.body.message).toMatch(/changed the same records/);
    // The first change is independent of later ones and is reversed as a new revision.
    const reverted = await call<SharedChange>('POST', '/campaigns/' + id + '/revert', { revision: first.body.revision, reason: 'Wrong position' });
    expect(reverted.status, JSON.stringify(reverted.body)).toBe(200);
    s = await load(id);
    expect(rec(s, 'bravo').position).toMatchObject({ coordinates: [150.3, 10.2] });
    expect(rec(s, 'alpha').position).toMatchObject({ coordinates: [150.6, 10.6] });
    expect(s.journal.at(-1)).toMatchObject({ type: 'Undo', reason: 'Wrong position', actor: expect.stringContaining('Fictional administrator') });
    const again = await call<{ code: string }>('POST', '/campaigns/' + id + '/revert', { revision: first.body.revision, reason: 'Again' });
    expect(again.status).toBe(409);
    const history = await call<{ changes: { revision: number; summary: string; revertedBy?: number; reversible: boolean }[] }>('GET', '/campaigns/' + id + '/history');
    expect(history.body.changes[0]).toMatchObject({ revision: reverted.body.revision, summary: expect.stringMatching(/^Reversed revision/) });
    expect(history.body.changes.find((item) => item.revision === first.body.revision)).toMatchObject({ revertedBy: reverted.body.revision, reversible: false });
    // The reversal itself can be reversed (redo).
    const redo = await call('POST', '/campaigns/' + id + '/revert', { revision: reverted.body.revision, reason: 'Redo' });
    expect(redo.status).toBe(200);
    expect(rec(await load(id), 'bravo').position).toMatchObject({ coordinates: [151, 11] });
  });
});

describe('terrain manifests in shared campaigns', () => {
  it('accepts the bundled tiled datasets, whose addresses template tile directories, and refuses other paths', async () => {
    const { checkDatasets } = await import('../src/terrain.js');
    const { readFileSync } = await import('node:fs');
    const manifest = JSON.parse(readFileSync(new URL('../../web/public/terrain/singapore-johor-pilot/manifest.json', import.meta.url), 'utf8'));
    const scenario = { ...fictional(), terrain: { datasets: [manifest] } };
    expect(() => checkDatasets(scenario)).not.toThrow();
    for (const url of ['/terrain/../secrets/{row}.paat', '/terrain/x/{other}/{row}.paat', 'https://example.test/terrain/x/{row}.paat'])
      expect(() => checkDatasets({ ...scenario, terrain: { datasets: [{ ...manifest, url }] } }), url).toThrow(/versioned/);
  });
});
