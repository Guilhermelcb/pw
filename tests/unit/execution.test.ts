import { beforeAll, expect, test } from 'vitest';
import { fixtureProvider } from '../../packages/terrain-data/fixture.js';
import { terrainSandbox } from '../../packages/domain/movement/terrain-sandbox.js';
import { approveAssumption, cancelExecution, commitAdvance, executionReview, orderReadiness, pauseExecution, previewAdvance, reconcileExecution,
  resumeExecution, startExecution, type ExecutionScenario } from '../../packages/domain/movement/execution.js';
import { assessRoute } from '../../packages/domain/terrain/analysis.js';
import { pointAt, routeMetrics, metresBetween } from '../../packages/domain/movement/geometry.js';
import { resolvePoses } from '../../packages/domain/military/positions.js';
import { reposition } from '../../packages/domain/military/operations.js';
import { parseScenario, type Scenario } from '../../packages/domain/model.js';
import { validateOrder } from '../../packages/domain/movement/orders.js';
import { branchScenario } from '../../packages/domain/movement/history.js';
import type { JournalEvent } from '../../packages/domain/military/journal.js';
import type { MovementExecution } from '../../packages/domain/movement/records.js';

const provider = fixtureProvider();
const env = { sources: [provider] };
beforeAll(async () => { await provider.ensure(provider.manifest.bounds); });
const orderOf = (s: Scenario, name: string) => s.orders.find((order) => order.name.startsWith(name))!;
function assessed(s: Scenario, ...names: string[]): Scenario {
  return { ...s, assessments: [...s.assessments, ...names.map((name) => assessRoute(s, orderOf(s, name), env))] };
}
type Result = { executions: MovementExecution[]; event: JournalEvent; records?: Scenario['military']['records']; orders?: Scenario['orders'] };
const apply = (s: Scenario, result: Result): Scenario => ({ ...s, executions: result.executions, orders: result.orders ?? s.orders,
  military: result.records ? { ...s.military, records: result.records } : s.military, journal: [...s.journal, result.event] });
function started(name: string, options = {}, prepare = (s: Scenario) => s) {
  const s = assessed(prepare(terrainSandbox()), name);
  const { execution, event } = startExecution(s, orderOf(s, name).id, env, options);
  return { s: { ...s, executions: [...s.executions, execution], journal: [...s.journal, event] }, id: execution.id };
}
function advance(s: Scenario, id: string, seconds: number) {
  const preview = previewAdvance(s, id, seconds, env);
  return { preview, s: apply(s, commitAdvance(s, preview, env)) };
}
const exec = (s: Scenario, id: string) => s.executions.find((item) => item.id === id)!;

test('Readiness facets are separate and execution requires a current, non-blocked assessment', () => {
  const s = terrainSandbox(), order = orderOf(s, 'Kestrel road');
  expect(orderReadiness(s, order, env)).toMatchObject({ planning: 'Ready', terrain: 'Not assessed', eligible: false });
  expect(() => startExecution(s, order.id, env)).toThrow(/Assess the route/);
  const ready = assessed(s, 'Kestrel road');
  expect(orderReadiness(ready, order, env)).toMatchObject({ terrain: 'Current', feasibility: 'Feasible', eligible: true });
  const spur = assessed(s, 'Copper north spur');
  expect(orderReadiness(spur, orderOf(spur, 'Copper north spur'), env).eligible).toBe(false);
});

test('Partial progress follows intervals with variable speed and stops at arrival with unused time', () => {
  const run1 = started('Kestrel road');
  let s = run1.s;
  const id = run1.id;
  const total = routeMetrics(orderOf(s, 'Kestrel road')).metres;
  const first = advance(s, id, 3600);
  expect(first.preview.travelledMeters).toBeCloseTo(4500, 3);
  expect(first.preview.unusedSeconds).toBe(0);
  s = first.s;
  expect(exec(s, id)).toMatchObject({ status: 'Active', elapsedSeconds: 3600 });
  expect(metresBetween(resolvePoses(s.military.records).get('kestrel-division')!.coordinates, pointAt(orderOf(s, 'Kestrel road'), 4500)!)).toBeLessThan(0.01);
  const rest = advance(s, id, 100 * 3600);
  expect(rest.preview.arrived).toBe(true);
  expect(rest.preview.unusedSeconds).toBeGreaterThan(3600);
  expect(exec(rest.s, id)).toMatchObject({ status: 'Completed' });
  expect(exec(rest.s, id).distanceMeters).toBeCloseTo(total, 6);
  expect(rest.s.journal.at(-1)!.type).toBe('Execution completed');
  expect(() => previewAdvance(rest.s, id, 60, env)).toThrow(/ended/);
});

test('Repeated short advances equal one long advance', () => {
  const a = started('Kestrel road'), b = started('Kestrel road');
  let one = a.s;
  for (let i = 0; i < 10; i++) one = advance(one, a.id, 3600).s;
  const ten = advance(b.s, b.id, 36000).s;
  expect(exec(one, a.id).distanceMeters).toBeCloseTo(exec(ten, b.id).distanceMeters, 3);
  expect(metresBetween(exec(one, a.id).lastCommittedPosition, exec(ten, b.id).lastCommittedPosition)).toBeLessThan(0.5);
});

test('Mode transitions consume configured time at exact leg boundaries', () => {
  const run2 = started('Copper road and rail');
  let s = run2.s;
  const id = run2.id;
  const legs = routeMetrics(orderOf(s, 'Copper road and rail')).legs;
  const road = advance(s, id, 3 * 3600);
  expect(road.preview.toDistance).toBeCloseTo(legs[1].start, 3);
  expect(road.preview.waitingSeconds).toBeGreaterThan(0);
  expect(road.preview.transition).toBeDefined();
  s = road.s;
  const wait = exec(s, id).transition!.remainingSeconds;
  const loaded = advance(s, id, wait + 60);
  expect(loaded.preview.waitingSeconds).toBeCloseTo(wait, 3);
  expect(loaded.preview.travelledMeters).toBeCloseTo(500, 3); // 60 s at 30 km/h railway speed
  expect(exec(loaded.s, id).completedTransitions).toContain(legs[1].leg.id);
});

test('Blocking crossings and unknown terrain stop movement unless an assumption is approved', () => {
  const s0 = terrainSandbox();
  // Heron's river crossing is unknown and part of the route has nodata: Incomplete but not Blocked.
  const prepared = assessed(s0, 'Heron');
  const heron = orderOf(prepared, 'Heron');
  expect(orderReadiness(prepared, heron, env).eligible).toBe(true);
  const { execution, event } = startExecution(prepared, heron.id, env);
  let s: Scenario = { ...prepared, executions: [execution], journal: [...prepared.journal, event] };
  const stuck = previewAdvance(s, execution.id, 1000 * 3600, env);
  expect(stuck.blocked).toMatch(/Kestrel River/);
  expect(stuck.unusedSeconds).toBeGreaterThan(0);
  s = apply(s, commitAdvance(s, stuck, env));
  expect(previewAdvance(s, execution.id, 3600, env).travelledMeters).toBe(0);
  s = apply(s, approveAssumption(s, execution.id, { kind: 'Accept rule warnings', reason: 'Fictional: ford assumed.' }));
  const past = previewAdvance(s, execution.id, 1000 * 3600, env);
  expect(past.blocked).toMatch(/Approve a provisional speed/);
  s = apply(s, commitAdvance(s, past, env));
  s = apply(s, approveAssumption(s, execution.id, { kind: 'Provisional speed for unknown intervals', metersPerHour: 1500, reason: 'Fictional estimate.' }));
  const done = previewAdvance(s, execution.id, 1000 * 3600, env);
  expect(done.arrived).toBe(true);
  expect(done.assumptions.map((item) => item.kind)).toContain('Provisional speed for unknown intervals');
  expect(() => approveAssumption(s, execution.id, { kind: 'Speed override', reason: 'x' })).toThrow(/positive speed/);
});

test('Strict policy refuses unknown intervals even with assumptions', () => {
  const { s, id } = started('Heron', { assumptions: [{ kind: 'Accept rule warnings', reason: 'x' }, { kind: 'Provisional speed for unknown intervals', metersPerHour: 1000, reason: 'x' }] },
    (scenario) => ({ ...scenario, mobility: { ...scenario.mobility, rules: { ...scenario.mobility.rules, policy: 'Strict' } } }));
  expect(previewAdvance(s, id, 1000 * 3600, env).blocked).toMatch(/Kestrel River|strict/);
});

test('Attached subordinates follow, independent subordinates stay, and resources and campaign date are unchanged', () => {
  const { s, id } = started('Kestrel road');
  const before = resolvePoses(s.military.records);
  const after = advance(s, id, 5 * 3600).s;
  const poses = resolvePoses(after.military.records);
  for (const follower of ['ash-regiment', 'brass-motor']) expect(poses.get(follower)!.coordinates).not.toEqual(before.get(follower)!.coordinates);
  expect(poses.get('fern-regiment')).toEqual(before.get('fern-regiment'));
  expect(after.campaignDate).toBe(s.campaignDate);
  const changed = after.military.records.filter((item, i) => item !== s.military.records[i]).map((item) => item.id);
  expect(changed).toEqual(['kestrel-division']);
  const strip = (record: object) => {
    const rest: Record<string, unknown> = { ...record };
    for (const key of ['position', 'updatedAt', 'revision', 'lastAction']) delete rest[key];
    return rest;
  };
  expect(strip(after.military.records.find((item) => item.id === 'kestrel-division')!)).toEqual(strip(s.military.records.find((item) => item.id === 'kestrel-division')!));
});

test('Naval formations follow the route heading; hosted aircraft and local-frame escorts follow the carrier group', () => {
  const { s, id } = started('Tern');
  const before = resolvePoses(s.military.records);
  const after = advance(s, id, 2 * 3600);
  expect(after.preview.toHeading).toBeDefined();
  const root = after.s.military.records.find((item) => item.id === 'tern-force')!;
  expect('heading' in root && root.heading).toBeCloseTo(after.preview.toHeading!, 6);
  const poses = resolvePoses(after.s.military.records);
  expect(poses.get('puffin-flight')!.coordinates).toEqual(poses.get('albatross')!.coordinates);
  expect(poses.get('skua')!.coordinates).not.toEqual(before.get('skua')!.coordinates);
  const keep = started('Tern', { headingPolicy: 'Keep heading' });
  const kept = advance(keep.s, keep.id, 2 * 3600).s.military.records.find((item) => item.id === 'tern-force')!;
  expect('heading' in kept && kept.heading).toBe(0);
  expect(exec(after.s, id).distanceMeters).toBeCloseTo(2 * 14 * 1852, 3);
});

test('Pausing blocks advancing; stale previews, conflicting executions and administrative moves are rejected', () => {
  const run3 = started('Kestrel road');
  let s = run3.s;
  const id = run3.id;
  const preview = previewAdvance(s, id, 3600, env);
  const paused = apply(s, pauseExecution(s, id, 'Fictional halt'));
  expect(() => previewAdvance(paused, id, 3600, env)).toThrow(/Resume/);
  expect(() => commitAdvance(paused, preview, env)).toThrow(/changed after this preview/);
  s = apply(paused, resumeExecution(paused, id, env));
  expect(exec(s, id).status).toBe('Active');
  // Origin checks no longer apply once the subject has left the origin under execution.
  const moving = advance(s, id, 1800).s;
  expect(validateOrder(moving, orderOf(moving, 'Kestrel road')).map((item) => item.code)).not.toContain('stale-origin');
  // Another order holding the same participants conflicts with the open execution.
  const copper = started('Copper road and rail').s;
  expect(validateOrder(copper, orderOf(copper, 'Copper north spur')).map((item) => item.code)).toContain('execution-conflict');
  // Administrative reposition of the moving root requires reconciliation.
  const moved = { ...s, military: reposition(s.military, 'kestrel-division', [124.1, 17.1]) };
  expect(executionReview(moved, exec(moved, id), env).map((item) => item.kind)).toContain('position');
  expect(() => previewAdvance(moved, id, 3600, env)).toThrow(/review/);
  expect(() => reconcileExecution(moved, id, 'accept', env, 'x')).toThrow(/cannot be accepted/);
  const restored = apply(moved, reconcileExecution(moved, id, 'restore', env, 'Fictional correction'));
  expect(executionReview(restored, exec(restored, id), env)).toEqual([]);
  const replanned = reconcileExecution(moved, id, 'replan', env, 'Fictional new plan');
  expect(replanned.orders!.length).toBe(moved.orders.length + 1);
  expect(exec(apply(moved, replanned), id).status).toBe('Cancelled');
  const cancelled = apply(s, cancelExecution(s, id, 'Fictional stop'));
  expect(() => pauseExecution(cancelled, id)).toThrow(/cannot be paused/);
});

test('An execution survives export and import and conflicts with a second execution of the same participants', () => {
  const { s, id } = started('Kestrel road');
  const after = advance(s, id, 3600).s;
  const copy = parseScenario(JSON.parse(JSON.stringify(after)));
  expect(copy.executions).toEqual(after.executions);
  expect(copy.assessments[0].intervals.length).toBe(after.assessments[0].intervals.length);
  const duplicate = { ...exec(after, id), id: 'second' };
  expect(() => parseScenario({ ...JSON.parse(JSON.stringify(after)), executions: [...after.executions, duplicate] })).toThrow(/open execution/);
  const branch = branchScenario(after, 'Copy', 'Duplicated');
  expect(branch.executions.every((item) => item.scenarioId === branch.id)).toBe(true);
  expect(parseScenario(JSON.parse(JSON.stringify(branch))).executions).toHaveLength(1);
  const scenario: ExecutionScenario = after;
  expect(() => startExecution(scenario, orderOf(after, 'Kestrel road').id, env)).toThrow(/already active/);
});
