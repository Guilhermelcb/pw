import { beforeAll, expect, test } from 'vitest';
import { fixtureProvider } from '../../packages/terrain-data/fixture.js';
import { demonstrationProfiles, terrainSandbox } from '../../packages/domain/movement/terrain-sandbox.js';
import { arrivalBearing, departureBearing, interpolate, pointAt, routeMetrics, routeProgress, sliceRoute, atDistance } from '../../packages/domain/movement/geometry.js';
import { acknowledge, editWaypoints, heldParticipants, newOrder, reviewState, saveOrder, staleAcknowledgements, unacknowledged, validateOrder } from '../../packages/domain/movement/orders.js';
import { infrastructureIndex, snapCandidates } from '../../packages/domain/movement/infrastructure.js';
import { describeSubject } from '../../packages/domain/movement/subjects.js';
import { assessRoute, assessmentState } from '../../packages/domain/terrain/analysis.js';
import { formationGroundSpeed, groundSpeed, navalSpeed, profileFor, transitionSeconds } from '../../packages/domain/mobility/evaluate.js';
import { KNOT_METRES_PER_HOUR } from '../../packages/domain/mobility/schema.js';
import { correctionKey } from '../../packages/domain/terrain/overrides.js';
import { newFeature, newLayer, newScenario, type Scenario } from '../../packages/domain/model.js';

const provider = fixtureProvider();
const env = { sources: [provider] };
beforeAll(async () => { await provider.ensure(provider.manifest.bounds); });
const byName = (s: Scenario, name: string) => s.orders.find((order) => order.name.startsWith(name))!;

test('Leg boundaries are half-open, zero-length legs are never active, and arrival has no active leg', () => {
  const s = terrainSandbox(), order = byName(s, 'Copper road and rail');
  const legs = routeMetrics(order).legs;
  const boundary = legs[1].start;
  const at = routeProgress(order, boundary);
  expect(at.activeLeg?.id).toBe(legs[1].leg.id);
  expect(at.completedLegIds).toEqual([legs[0].leg.id]);
  expect(at.atLegBoundary).toBe(true);
  expect(at.transition).toMatchObject({ fromMode: 'road', toMode: 'railway' });
  expect(routeProgress(order, boundary - 0.01).activeLeg?.id).toBe(legs[0].leg.id);
  expect(routeProgress(order, boundary + 1e-7).activeLeg?.id).toBe(legs[1].leg.id);
  const end = routeProgress(order, routeMetrics(order).metres);
  expect(end).toMatchObject({ arrived: true, activeLeg: undefined, remaining: 0 });
  expect(end.completedLegIds).toHaveLength(legs.length);
  expect(end.departureBearing).toBeUndefined();
  expect(atDistance(order, routeMetrics(order).metres)!.leg.id).toBe(legs.at(-1)!.leg.id);
  // A repeated waypoint creates a zero-length leg which is never active.
  const points = [...order.waypoints.slice(0, 2), { ...order.waypoints[1], id: 'repeat' }, ...order.waypoints.slice(2)];
  const repeated = editWaypoints(order, points, 'off-road');
  const zero = routeMetrics(repeated).legs.find((leg) => leg.length === 0)!;
  expect(routeProgress(repeated, zero.start).activeLeg?.id).not.toBe(zero.leg.id);
});

test('Arrival and departure bearings use the correct great-circle direction', () => {
  expect(departureBearing([0, 0], [1, 0])).toBeCloseTo(90, 3);
  expect(arrivalBearing([0, 0], [0, 1])).toBeCloseTo(0, 3);
  const s = terrainSandbox(), order = byName(s, 'Kestrel road');
  const legs = routeMetrics(order).legs;
  const corner = routeProgress(order, legs[1].start);
  expect(corner.arrivalBearing).not.toBeUndefined();
  expect(corner.departureBearing).not.toBeUndefined();
  expect(Math.abs(corner.arrivalBearing! - corner.departureBearing!)).toBeGreaterThan(1);
  const slice = sliceRoute(order, 1000, 2000);
  expect(slice[0]).toEqual(pointAt(order, 1000));
  expect(slice.at(-1)).toEqual(pointAt(order, 2000));
});

test('Acknowledgements are condition-specific and stop authorizing when the condition changes', () => {
  const s = terrainSandbox(), order = byName(s, 'Copper north spur');
  const ready = { ...order, status: 'Draft' as const };
  const others = { ...s, orders: s.orders.filter((item) => item.subjectId !== 'copper-brigade' || item.id === order.id) };
  const warning = validateOrder(others, ready).find((issue) => issue.code === 'availability')!;
  expect(warning.fingerprint).toBeTruthy();
  expect(() => saveOrder(others, ready, 'Ready')).toThrow(/acknowledgement/);
  const acknowledged = acknowledge(ready, warning, 'Fictional: accepted closure risk.');
  const saved = saveOrder(others, acknowledged, 'Ready');
  expect(reviewState(others, saved)).toBe('Ready');
  // Changing the campaign condition revision invalidates the acknowledgement.
  const changed = { ...others, infrastructureConditions: others.infrastructureConditions.map((item) => ({ ...item, revision: 'closure-2' })) };
  const issues = validateOrder(changed, saved);
  expect(unacknowledged(saved, issues)).toHaveLength(1);
  expect(staleAcknowledgements(saved, issues)).toHaveLength(1);
  expect(reviewState(changed, saved)).toBe('Requires review');
  expect(() => acknowledge(saved, { code: 'stale-trace', severity: 'error', message: 'x' }, 'no')).toThrow(/Integrity errors/);
});

test('Conflicts use recomputed participants and malformed snapshots are rejected', () => {
  const s = terrainSandbox(), kestrel = byName(s, 'Kestrel road');
  expect([...heldParticipants(s, 'kestrel-division')]).toEqual(expect.arrayContaining(['ash-regiment', 'brass-motor']));
  // Attaching Fern Regiment makes the Kestrel order hold it; a Fern order then conflicts even though Kestrel's snapshot predates it.
  const records = s.military.records.map((item) => item.id === 'fern-regiment'
    ? { ...item, position: { mode: 'formation-relative' as const, formationId: 'kestrel-division', frame: 'geographic' as const, offsetMeters: { east: 0, north: 2000 } } } : item);
  const attached = { ...s, military: { ...s.military, records: records as typeof s.military.records } };
  expect(validateOrder(attached, kestrel).map((issue) => issue.code)).toContain('snapshot-participants');
  const malformed = { ...kestrel, snapshot: { ...kestrel.snapshot!, participantIds: ['kestrel-division'] } };
  expect(validateOrder(s, malformed).map((issue) => issue.code)).toContain('snapshot-participants');
  const fern = newOrder(s, 'fern-regiment');
  const draft = editWaypoints(fern, [fern.waypoints[0], { id: 'x', coordinates: [124.2, 17.35] }], 'off-road');
  expect(validateOrder({ ...s, orders: [...s.orders] }, draft).some((issue) => issue.code === 'conflict')).toBe(false);
  const stored = { ...kestrel, snapshot: { ...kestrel.snapshot!, participantIds: [...kestrel.snapshot!.participantIds, 'fern-regiment'] } };
  expect(validateOrder({ ...s, orders: s.orders.map((item) => item.id === kestrel.id ? stored : item) }, draft).map((issue) => issue.code))
    .not.toContain('conflict'); // the stored order is itself invalid, so it does not hold participants
});

test('Snapping densifies long segments and handles the Date Line, world copies and high latitudes', () => {
  const s = newScenario('Snap edges');
  const layer = newLayer('Lanes', 'Sea lanes', '#3355aa');
  const long = newFeature(layer.id, 'Long lane', { type: 'LineString', coordinates: [[150, 0], [170, 40]] }, {});
  const cross = newFeature(layer.id, 'Date Line lane', { type: 'LineString', coordinates: [[179.5, -10], [-179.5, -10]] }, {});
  const polar = newFeature(layer.id, 'Polar lane', { type: 'LineString', coordinates: [[10, 80], [40, 80]] }, {});
  s.layers = [layer]; s.features = [long, cross, polar];
  const index = infrastructureIndex(s.features, s.layers);
  const mercator = ([lon, lat]: [number, number]) => ({ x: lon * 1000, y: -Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360)) * 180 / Math.PI * 1000 });
  const kinds = new Set(['Sea lanes'] as const);
  const find = (cursor: [number, number], unwrap: (point: [number, number]) => [number, number] = (p) => p) => snapCandidates(index, mercator(cursor),
    (point) => mercator(unwrap(point)), { tolerance: 4, kinds, origin: cursor, bounds: { west: cursor[0] - 0.01, east: cursor[0] + 0.01, south: cursor[1] - 0.01, north: cursor[1] + 0.01 } })[0];
  // Long segment: the hit lies on the interpolated segment the reference re-derives.
  const middle = interpolate([150, 0], [170, 40], 0.5);
  const probe = find(middle);
  expect(probe?.name).toBe('Long lane');
  expect(probe!.infrastructure!.fraction).toBeCloseTo(0.5, 2);
  // Date Line: cursor east of 180 and its world copy.
  const near = (cursor: [number, number]) => (p: [number, number]): [number, number] => [cursor[0] + ((p[0] - cursor[0] + 540) % 360) - 180, p[1]];
  expect(find([-179.9, -10], near([-179.9, -10]))?.name).toBe('Date Line lane');
  expect(find([180.1, -10], near([180.1, -10]))?.name).toBe('Date Line lane');
  expect(find([179.9, -10], near([179.9, -10]))?.infrastructure?.fraction).toBeGreaterThan(0.3);
  // High latitude.
  const polarMiddle = interpolate([10, 80], [40, 80], 0.5);
  const polarHit = find(polarMiddle);
  expect(polarHit?.name).toBe('Polar lane');
  expect(polarHit!.infrastructure!.fraction).toBeCloseTo(0.5, 2);
  expect(find([polarMiddle[0], polarMiddle[1] - 0.05])).toBeUndefined();
});

test('Ground mobility: road, off-road, terrain and slope modifiers, railway eligibility and missing profiles', () => {
  const [foot, motorized, armored] = demonstrationProfiles();
  const flat = { mode: 'off-road', domain: 'ground' as const, completeness: 'complete' as const, terrain: { landCover: { grassland: 1 }, slopeDegrees: 0, surface: 'land' as const } };
  expect(groundSpeed(foot, flat)).toMatchObject({ status: 'Passable', metersPerHour: 3000 * 0.95 });
  expect(groundSpeed(foot, { ...flat, terrain: { ...flat.terrain, slopeDegrees: 10 } }).metersPerHour).toBeCloseTo(3000 * 0.95 * 0.75);
  expect(groundSpeed(foot, { ...flat, terrain: { ...flat.terrain, slopeDegrees: 40 } }).status).toBe('Impassable');
  expect(groundSpeed(motorized, { ...flat, terrain: { ...flat.terrain, landCover: { swamp: 1 } } }).status).toBe('Impassable');
  const road = { ...flat, mode: 'road', infrastructure: 'Roads', road: { classification: 'Track', condition: 'Operational' } };
  expect(groundSpeed(motorized, road).metersPerHour).toBeCloseTo(30000 * 0.7);
  expect(groundSpeed(motorized, { ...road, road: { classification: 'Track', condition: 'Damaged' } }).metersPerHour).toBeCloseTo(30000 * 0.7 * 0.5);
  expect(groundSpeed(motorized, { ...road, road: { condition: 'Closed' } }).status).toBe('Impassable');
  const rail = { ...flat, mode: 'railway', infrastructure: 'Railways', road: { condition: 'Operational' } };
  expect(groundSpeed(foot, rail).metersPerHour).toBe(30000);
  expect(groundSpeed(armored, rail).status).toBe('Impassable');
  expect(groundSpeed(foot, { ...flat, completeness: 'unknown', terrain: {} }).status).toBe('Unknown');
  const s = terrainSandbox(), records = new Map(s.military.records.map((item) => [item.id, item]));
  const ash = records.get('ash-regiment')!;
  if (ash.kind !== 'ground') throw Error('fixture');
  expect(profileFor(s.mobility, ash, records)).toMatchObject({ source: 'Template', profile: { id: 'demo-foot' } });
  expect(profileFor(s.mobility, { ...ash, mobilityProfileId: 'missing' }, records)).toEqual({ missingId: 'missing' });
  expect(profileFor(s.mobility, { ...ash, templateId: undefined }, records)).toBeUndefined();
});

test('Formation speed follows the slowest physical mover and abstract formations use their own profile', () => {
  const s = terrainSandbox(), records = new Map(s.military.records.map((item) => [item.id, item]));
  const kestrel = describeSubject(s.military.records, 'kestrel-division')!;
  expect(kestrel.roles['kestrel-division']).toContain('controller');
  expect(kestrel.movers.map((item) => item.id).sort()).toEqual(['ash-regiment', 'brass-motor']);
  const grass = { mode: 'off-road', domain: 'ground' as const, completeness: 'complete' as const, terrain: { landCover: { grassland: 1 }, slopeDegrees: 0 } };
  expect(formationGroundSpeed(s.mobility, kestrel, records, grass)).toMatchObject({ limitingEntityId: 'ash-regiment', metersPerHour: 2850 });
  const forest = { ...grass, terrain: { landCover: { forest: 1 }, slopeDegrees: 12 } };
  expect(formationGroundSpeed(s.mobility, kestrel, records, forest).limitingEntityId).toBe('brass-motor');
  const heron = describeSubject(s.military.records, 'heron-division')!;
  expect(heron.movers.map((item) => item.id)).toEqual(['heron-division']);
  expect(formationGroundSpeed(s.mobility, heron, records, grass).metersPerHour).toBe(2850);
  // Without profiles, the speed is unknown rather than defaulted.
  expect(formationGroundSpeed({ ...s.mobility, profiles: [] }, kestrel, records, grass).status).toBe('Unknown');
  // Configured railway loading and unloading delays: the formation waits for the longest.
  const copper = describeSubject(s.military.records, 'copper-brigade')!;
  expect(transitionSeconds(s.mobility, copper, records, { infrastructure: 'Roads' }, { infrastructure: 'Railways' })).toMatchObject({ seconds: 14400, status: 'Passable' });
  expect(transitionSeconds(s.mobility, copper, records, { infrastructure: 'Railways' }, {})).toMatchObject({ seconds: 7200 });
});

test('Naval speed converts knots, respects class, restrictions and the slowest ship, and never invents unknown speeds', () => {
  expect(KNOT_METRES_PER_HOUR).toBe(1852);
  const s = terrainSandbox(), records = new Map(s.military.records.map((item) => [item.id, item]));
  const tern = describeSubject(s.military.records, 'tern-force')!;
  expect(tern.passive.map((item) => item.id)).toContain('puffin-flight');
  expect(tern.movers.map((item) => item.id)).not.toContain('puffin-flight');
  expect(navalSpeed(tern, records)).toMatchObject({ knots: 14, limitingEntityId: 'albatross', metersPerHour: 14 * 1852 });
  expect(navalSpeed(tern, records, 30)).toMatchObject({ knots: 25, limitingEntityId: 'albatross' });
  const restricted = s.military.records.map((item) => item.id === 'skua' ? { ...item, speedRestriction: { maximumKnots: 9, reason: 'Fictional engine damage' } } : item);
  expect(navalSpeed(describeSubject(restricted, 'tern-force')!, new Map(restricted.map((item) => [item.id, item])), 20)).toMatchObject({ knots: 9, limitingEntityId: 'skua' });
  const overridden = s.military.records.map((item) => item.id === 'gannet' ? { ...item, overrides: { maximumKnots: 12 } } : item);
  expect(navalSpeed(describeSubject(overridden, 'gannet')!, new Map(overridden.map((item) => [item.id, item])), 20).knots).toBe(12);
  const unknown = s.military.records.map((item) => item.id === 'gannet' ? { ...item, templateId: undefined } : item);
  expect(navalSpeed(describeSubject(unknown, 'gannet')!, new Map(unknown.map((item) => [item.id, item]))).status).toBe('Unknown');
});

test('Route assessment samples traced geometry into intervals with crossings, transitions and feasibility', () => {
  const s = terrainSandbox();
  const kestrel = assessRoute(s, byName(s, 'Kestrel road'), env);
  expect(kestrel.summary.feasibility).toBe('Feasible');
  expect(kestrel.intervals.length).toBeGreaterThan(3);
  expect(kestrel.intervals[0].from).toBe(0);
  expect(kestrel.intervals.at(-1)!.to).toBeCloseTo(kestrel.summary.totalMeters, 3);
  expect(new Set(kestrel.intervals.map((item) => item.metersPerHour)).size).toBeGreaterThan(2);
  expect(kestrel.summary.crossings).toEqual([expect.objectContaining({ name: 'Kestrel River', status: 'Passable' })]);
  expect(kestrel.intervals.some((item) => item.overrides.length)).toBe(true);
  const heron = assessRoute(s, byName(s, 'Heron'), env);
  expect(heron.summary.feasibility).toBe('Incomplete');
  expect(heron.summary.unknownMeters).toBeGreaterThan(0);
  expect(heron.summary.crossings[0]).toMatchObject({ status: 'Unknown' });
  const copper = assessRoute(s, byName(s, 'Copper road and rail'), env);
  expect(copper.transitions.map((item) => item.seconds)).toEqual([14400, 7200]);
  expect(copper.summary.transitionSeconds).toBe(21600);
  expect(assessRoute(s, byName(s, 'Copper north spur'), env).summary.feasibility).toBe('Blocked');
  const tern = assessRoute(s, byName(s, 'Tern'), env);
  expect(tern.speed).toMatchObject({ knots: 14, limitingEntityId: 'albatross' });
  expect(tern.summary.excludes.join(' ')).toMatch(/Fuel/);
});

test('Ground routes crossing water and naval routes crossing land or mixed coast are flagged', () => {
  const s = terrainSandbox();
  const gannet = byName(s, 'Gannet');
  const inland = editWaypoints(gannet, [gannet.waypoints[0], { id: 'land', coordinates: [124.9, 16.6] }], 'open-water');
  const overLand = assessRoute(s, inland, env);
  expect(overLand.intervals.some((item) => item.status !== 'Passable')).toBe(true);
  expect(overLand.summary.feasibility).not.toBe('Feasible');
  const heron = byName(s, 'Heron');
  const wet = editWaypoints(heron, [heron.waypoints[0], { id: 'sea', coordinates: [125.7, 16.95] }], 'off-road');
  const intoSea = assessRoute(s, wet, env);
  expect(intoSea.intervals.some((item) => item.status === 'Impassable' && item.terrain.surface === 'sea')).toBe(true);
  expect(intoSea.diagnostics.map((item) => item.code)).toEqual(expect.arrayContaining(['ground-water', 'coast-mixed']));
  expect(intoSea.summary.feasibility).toBe('Blocked');
  // Coarse evidence alone never blocks: the same crossing is uncertain.
  const coarse = { ...provider, manifest: { ...provider.manifest, evidence: 'Coarse reference' as const }, sample: provider.sample.bind(provider),
    covers: provider.covers.bind(provider), ensure: provider.ensure.bind(provider), stats: provider.stats.bind(provider) };
  const uncertain = assessRoute(s, wet, { sources: [coarse] });
  expect(uncertain.diagnostics.map((item) => item.code)).toContain('ground-water-uncertain');
  expect(uncertain.summary.feasibility).not.toBe('Blocked');
});

test('Assessments become stale when corrections, conditions, rules, datasets or the route change', () => {
  const s = terrainSandbox(), order = byName(s, 'Kestrel road');
  const assessment = assessRoute(s, order, env);
  expect(assessmentState(s, order, assessment, env).state).toBe('Current');
  const correction = s.features.find((item) => item.name === 'Fictional smaller 1941 settlement')!;
  const edited = { ...s, features: s.features.map((item) => item.id === correction.id
    ? { ...item, properties: { ...item.properties, [correctionKey]: { ...item.properties[correctionKey] as object, priority: 3 } } } : item) };
  expect(assessmentState(edited, order, assessment, env)).toMatchObject({ state: 'Stale', changed: ['overrides'] });
  // An unrelated correction elsewhere does not invalidate the route.
  const far = { ...s, features: s.features.map((item) => item.name === 'Fictional 1941 shoreline'
    ? { ...item, properties: { ...item.properties, [correctionKey]: { ...item.properties[correctionKey] as object, priority: 9 } } } : item) };
  expect(assessmentState(far, order, assessment, env).state).toBe('Current');
  expect(assessmentState({ ...s, mobility: { ...s.mobility, rules: { ...s.mobility.rules, revision: 'x' } } }, order, assessment, env).changed).toEqual(['rules']);
  expect(assessmentState(s, order, assessment, { sources: [] }).changed).toEqual(['datasets']);
  const moved = editWaypoints(order, [...order.waypoints.slice(0, -1), { ...order.waypoints.at(-1)!, coordinates: [124.73, 17.16] }], 'off-road');
  expect(assessmentState(s, moved, assessment, env).changed).toContain('route');
  const subject = { ...s, military: { ...s.military, records: s.military.records.map((item) => item.id === 'brass-motor' ? { ...item, mobilityProfileId: 'demo-armored' } : item) } };
  expect(assessmentState(subject, order, assessment, env).changed).toContain('subject');
});
