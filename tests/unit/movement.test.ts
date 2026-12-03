import { expect, test } from 'vitest';
import { hierarchicalStrength } from '../../packages/domain/military/statistics.js';
import { assignMany, organizationIndex } from '../../packages/domain/military/organization.js';
import { reposition } from '../../packages/domain/military/operations.js';
import { resolvePoses } from '../../packages/domain/military/positions.js';
import { describeTransaction } from '../../packages/domain/military/journal.js';
import { newScenario, parseScenario } from '../../packages/domain/model.js';
import { atDistance, continuousLine, metresBetween, portableLine, routeMetrics } from '../../packages/domain/movement/geometry.js';
import { branchScenario } from '../../packages/domain/movement/history.js';
import { infrastructureIndex, snapCandidates, traceBetween } from '../../packages/domain/movement/infrastructure.js';
import { acknowledge, captureTrace, editWaypoints, newOrder, refreshOrder, reverseRoute, reviewState, saveOrder, validateOrder } from '../../packages/domain/movement/orders.js';
import { movementSandbox } from '../../packages/domain/movement/sandbox.js';
import { describeSubject } from '../../packages/domain/movement/subjects.js';

test('An abstract report covers its subtree and complete modeled strength uses direct personnel', () => {
  const s = movementSandbox(), index = organizationIndex(s.military.records);
  const tree = index.children('Administrative');
  expect(hierarchicalStrength(index.byId.get('coast-command')!, tree).personnel).toBe(15000);
  expect(hierarchicalStrength(index.byId.get('sundial')!, tree).personnel).toBe(2880);
  const next = assignMany(s.military, ['abstract-division', 'willow-regiment'], 'Operational', 'coast-command');
  const nextIndex = organizationIndex(next.records);
  expect(hierarchicalStrength(nextIndex.byId.get('coast-command')!, nextIndex.children('Operational')).personnel).toBe(16000);
  const report = { ...index.byId.get('abstract-division')!, id: 'sundial' };
  const nested = new Map(tree);
  nested.set('coast-command', [report]);
  expect(hierarchicalStrength(index.byId.get('coast-command')!, nested)).toMatchObject({ personnel: 15000, modeled: 2380 });
});

test('A grouped division retains administrative and physical independence rules', () => {
  const scenario = movementSandbox(), records = scenario.military.records;
  const subject = describeSubject(records, 'sundial')!;
  expect(subject.active.map((item) => item.id).sort()).toEqual(['juniper-regiment', 'sundial', 'willow-regiment']);
  expect(subject.independentSubordinates).toContain('morning');
  expect(describeSubject(records, 'juniper-regiment')).toMatchObject({ root: 'sundial', independent: false, detachFirst: true });
  const after = reposition(scenario.military, 'sundial', [124.25, 17.1]);
  const beforePoses = resolvePoses(records), afterPoses = resolvePoses(after.records);
  for (const item of ['juniper-regiment', 'willow-regiment']) expect(afterPoses.get(item)).not.toEqual(beforePoses.get(item));
  expect(afterPoses.get('morning')).toEqual(beforePoses.get('morning'));
  const original = records.find((item) => item.id === 'sundial')!;
  const moved = after.records.find((item) => item.id === 'sundial')!;
  expect(moved).toMatchObject({ parentId: 'lantern-corps', inventories: 'inventories' in original ? original.inventories : [] });
  expect(describeSubject(records, 'survey-group')!.passive.map((item) => item.id)).toContain('tanager-one');
});

test('A compact Date Line crossing uses geodesic sampling, reversal and portable split geometry', () => {
  const s = movementSandbox(), order = s.orders.find((item) => item.subjectId === 'shoal-fleet')!;
  const metrics = routeMetrics(order);
  expect(metrics.metres).toBeGreaterThan(50000);
  expect(metrics.metres).toBeLessThan(65000);
  expect(atDistance(order, metrics.metres / 2)).toMatchObject({ remaining: metrics.metres / 2 });
  const sample = atDistance(order, metrics.metres / 2)!;
  expect(sample.point[0]).toBeLessThan(-179);
  expect(sample.bearing).toBeGreaterThan(55);
  expect(sample.bearing).toBeLessThan(65);
  const points = metrics.legs[0].vertices;
  expect(continuousLine(points)[1][0]).toBeGreaterThan(180);
  expect(portableLine(points).type).toBe('MultiLineString');
  expect(routeMetrics(reverseRoute(order)).metres).toBeCloseTo(metrics.metres);
  const split = editWaypoints(order, [order.waypoints[0], { id: 'between', coordinates: sample.point }, order.waypoints[1]], 'open-water');
  expect(split.legs).toHaveLength(2);
  expect(routeMetrics(split).metres).toBeCloseTo(metrics.metres, 4);
  expect(editWaypoints(split, order.waypoints, 'open-water').legs).toHaveLength(1);
});

test('Snapping uses filtered historical segments and explicit connected reverse traces', () => {
  const s = movementSandbox(), index = infrastructureIndex(s.features, s.layers);
  const options = { tolerance: 3, kinds: new Set(['Roads'] as const), maxMetres: 10000,
    origin: [124.08, 17.04] as [number, number], bounds: { west: 124.01, east: 124.13, south: 17, north: 17.08 } };
  const project = ([x, y]: [number, number]) => ({ x: x * 1000, y: y * 1000 });
  const hit = snapCandidates(index, { x: 124080, y: 17041 }, project, options)[0];
  expect(hit?.name).toBe('Willow Survey Road');
  expect(snapCandidates(index, { x: 124080, y: 17100 }, project, options)).toHaveLength(0);
  expect(snapCandidates(index, { x: 124080, y: 17041 }, project, { ...options, kinds: new Set(['Railways']) })).toHaveLength(0);
  const mixed = s.orders[0];
  expect(mixed.legs.map((leg) => leg.mode)).toEqual(['road', 'railway']);
  expect(reviewState(s, mixed)).toBe('Ready');
  const rail = mixed.legs[1].trace!;
  const reverse = traceBetween(index, rail.end, rail.start);
  expect(reverse).toEqual([...mixed.legs[1].vertices!].reverse());
  expect(() => traceBetween(index, mixed.legs[0].trace!.start, rail.end)).toThrow(/disconnected/);
  expect(metresBetween(reverse[0], reverse.at(-1)!)).toBeLessThan(routeMetrics(mixed).legs[1].length);
});

test('Validation flags stale geometry, conflicts, moves and missing prerequisites', () => {
  const s = movementSandbox(), ready = s.orders[0];
  const duplicate = { ...ready, id: 'copy', status: 'Draft' as const };
  expect(() => saveOrder(s, duplicate, 'Ready')).toThrow(/overlaps/);
  const featureId = ready.legs[1].trace!.start.featureId;
  const changed = { ...s, features: s.features.filter((feature) => feature.id !== featureId) };
  expect(reviewState(changed, ready)).toBe('Requires review');
  expect(validateOrder(changed, ready)).toContainEqual(expect.objectContaining({ code: 'stale-trace', featureId }));
  expect(() => captureTrace(changed, ready, ready.legs[1].id)).toThrow(/Snap both ends|changed/);
  const moved = { ...s, military: reposition(s.military, 'sundial', [124.2, 17.1]) };
  expect(validateOrder(moved, ready).map((item) => item.code)).toContain('stale-origin');
  const rebased = refreshOrder(moved, ready, true);
  expect(rebased.origin.coordinates).toEqual([124.2, 17.1]);
  expect(rebased.legs[0].trace).toBeUndefined();
  expect(() => newOrder(s, 'kelp')).toThrow(/detachment/);
  const naval = s.orders.find((item) => item.subjectId === 'shoal-fleet')!;
  expect(() => saveOrder(s, reverseRoute(naval), 'Ready')).toThrow(/acknowledgement/);
});

test('Portable branches preserve inherited event identities and migration starts with empty orders', () => {
  const s = movementSandbox();
  const branched = branchScenario(s, 'Copy', 'Duplicated');
  expect(branched.provenance).toMatchObject({ type: 'Duplicated', parentScenarioId: s.id, sourceRevision: s.updatedAt });
  expect(branched.journal[0]).toEqual(s.journal[0]);
  expect(branched.journal.at(-1)).toMatchObject({ type: 'Scenario branch', scenarioId: branched.id });
  expect(branched.orders.every((order) => order.scenarioId === branched.id)).toBe(true);
  expect(parseScenario(JSON.parse(JSON.stringify(branched))).orders).toEqual(branched.orders);
  const { orders, provenance, ...geography } = newScenario('Old');
  expect(orders).toEqual([]);
  expect(provenance.type).toBe('Original');
  for (const version of [1, 2, 3, 4]) expect(parseScenario({ ...geography, schemaVersion: version }).orders).toEqual([]);
  const event = describeTransaction({ ...s.military, records: [] }, s.military, { scenarioId: s.id, campaignDate: s.campaignDate });
  expect(event?.changes.find((change) => change.recordId === 'sundial')?.fields.inventories.after).toBeDefined();
});

test('Reported coverage can coexist with direct personnel and source availability requires a documented exception', () => {
  const s = movementSandbox();
  const root = s.military.records.find((item) => item.kind === 'ground' && item.id === 'sundial')!;
  if (root.kind !== 'ground') throw Error('Missing fixture');
  const covered = { ...root, strength: { ...root.strength, reportedPresent: 3100, authority: 'Reported' as const },
    reportedEquipment: [{ templateId: 'hauler', quantity: 30 }] };
  const result = hierarchicalStrength(covered, organizationIndex(s.military.records).children('Administrative'));
  expect(result).toMatchObject({ personnel: 3100, modeled: 2880, reported: 3100, remainder: 220 });
  expect(result.equipment.get('hauler')).toBe(30);
  const order = s.orders[0], road = order.legs[0].trace!.start.featureId;
  const disrupted = { ...s, features: s.features.map((item) => item.id === road
    ? { ...item, properties: { ...item.properties, condition: 'Closed' } } : item) };
  expect(reviewState(disrupted, order)).toBe('Requires review');
  expect(() => saveOrder(disrupted, order, 'Ready')).toThrow(/acknowledgement/);
  // A legacy generic note never authorizes a warning.
  expect(() => saveOrder(disrupted, { ...order, acknowledgement: 'Fictional exception reviewed.' }, 'Ready')).toThrow(/acknowledgement/);
  const warning = validateOrder(disrupted, order).find((issue) => issue.code === 'availability')!;
  expect(saveOrder(disrupted, acknowledge(order, warning, 'Fictional exception reviewed.'), 'Ready').status).toBe('Ready');
});
