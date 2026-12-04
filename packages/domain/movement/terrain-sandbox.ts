import { newFeature, newLayer, newScenario, parseScenario, type Feature } from '../model.js';
import { recordMetadata, type RecordKind } from '../military/schema.js';
import { describeTransaction } from '../military/journal.js';
import type { Location } from '../military/positions.js';
import { fixtureManifest } from '../../terrain-data/fixture.js';
import { correctionKey } from '../terrain/overrides.js';
import type { MobilityProfile } from '../mobility/schema.js';
import { discoverCrossings } from './crossings.js';
import { captureTrace, editWaypoints, newOrder, saveOrder } from './orders.js';
import { getComponent, infrastructureIndex } from './infrastructure.js';
import type { InfrastructureReference, MovementOrder, Waypoint } from './schema.js';

const stamp = '2026-12-03T00:00:00.000Z';
/** Fictional demonstration mobility profiles. These are not historical movement rates or approved game rules. */
export function demonstrationProfiles(): MobilityProfile[] {
  const base = { status: 'Demonstration' as const, domain: 'ground' as const, roadClassModifiers: { Primary: 1, Secondary: 0.9, Track: 0.7 },
    roadSlopeSensitive: false, impassableFractionLimit: 0.5, riverCrossing: 'Bridge or documented crossing' as const, revision: 'demo-1', updatedAt: stamp,
    notes: 'Fictional demonstration values. Replace with approved game rules.' };
  return [
    { ...base, id: 'demo-foot', name: 'Demonstration foot infantry', offRoadMetersPerHour: 3000, roadMetersPerHour: 4500,
      roadConditionModifiers: { Damaged: 0.7 }, terrainModifiers: { 'open-ground': 1, grassland: 0.95, scrub: 0.7, agricultural: 0.85, plantation: 0.6,
        forest: 0.55, 'dense-forest': 0.3, wetland: 0.35, swamp: 0.2, mangrove: 0.15, urban: 0.9, bare: 1, sand: 0.7, rocky: 0.6, 'snow-ice': 0.4 },
      slopeModifiers: [{ maxDegrees: 5, modifier: 1 }, { maxDegrees: 15, modifier: 0.75 }, { maxDegrees: 30, modifier: 0.45 }], maxSlopeDegrees: 35,
      railway: { eligible: true, metersPerHour: 30000, loadingSeconds: 7200, unloadingSeconds: 3600 }, provisionalMetersPerHour: 2000 },
    { ...base, id: 'demo-motorized', name: 'Demonstration motorized infantry', offRoadMetersPerHour: 10000, roadMetersPerHour: 30000,
      roadConditionModifiers: { Damaged: 0.5 }, terrainModifiers: { 'open-ground': 1, grassland: 0.9, scrub: 0.5, agricultural: 0.7, plantation: 0.4,
        forest: 0.25, 'dense-forest': null, wetland: null, swamp: null, mangrove: null, urban: 0.8, bare: 1, sand: 0.4, rocky: 0.3, 'snow-ice': null },
      slopeModifiers: [{ maxDegrees: 5, modifier: 1 }, { maxDegrees: 10, modifier: 0.6 }, { maxDegrees: 15, modifier: 0.35 }], maxSlopeDegrees: 15,
      railway: { eligible: true, metersPerHour: 30000, loadingSeconds: 14400, unloadingSeconds: 7200 }, provisionalMetersPerHour: 5000 },
    { ...base, id: 'demo-armored', name: 'Demonstration armored formation', offRoadMetersPerHour: 8000, roadMetersPerHour: 20000,
      roadConditionModifiers: {}, terrainModifiers: { 'open-ground': 1, grassland: 0.9, scrub: 0.6, agricultural: 0.75, forest: 0.3, 'dense-forest': null,
        wetland: null, swamp: null, mangrove: null, urban: 0.6, bare: 1, sand: 0.5, rocky: 0.4 },
      slopeModifiers: [{ maxDegrees: 10, modifier: 1 }, { maxDegrees: 20, modifier: 0.5 }], maxSlopeDegrees: 20, railway: { eligible: false } },
  ];
}

/**
 * Fictional Terrain & Movement sandbox. Geography, corrections, military records and movement values are invented for
 * demonstration; corrections are labelled Fictional and are not historical reconstructions.
 */
export function terrainSandbox() {
  const s = newScenario('Fictional Terrain & Movement sandbox');
  const roads = newLayer('Fictional Kestrel roads', 'Roads', '#d8bb8b');
  const crossingLayer = newLayer('Fictional crossing register', 'Crossings', '#63cdbf');
  const rail = newLayer('Fictional Kestrel railways', 'Railways', '#caa7d2');
  const rivers = newLayer('Fictional Kestrel rivers', 'Rivers', '#78b6d9');
  const historical = newLayer('Fictional historical terrain corrections', 'Terrain corrections', '#b98a5e');
  const campaign = newLayer('Fictional campaign terrain changes', 'Campaign terrain', '#d26f6f');
  historical.opacity = 0.35; campaign.opacity = 0.35;
  const line = (layer: string, name: string, coordinates: Location[], properties: Record<string, unknown> = {}) =>
    newFeature(layer, name, { type: 'LineString', coordinates }, { source: 'Fictional sandbox', confidence: 'fictional', ...properties });
  const point = (layer: string, name: string, coordinates: Location, properties: Record<string, unknown>) =>
    newFeature(layer, name, { type: 'Point', coordinates }, { source: 'Fictional sandbox', confidence: 'fictional', ...properties });
  const box = (w: number, so: number, e: number, n: number): Location[] => [[w, so], [e, so], [e, n], [w, n], [w, so]];
  const correction = (layer: string, name: string, rings: Location[][], fields: Record<string, unknown>) =>
    newFeature(layer, name, { type: 'Polygon', coordinates: rings }, { [correctionKey]: { evidence: 'Fictional', source: 'Fictional demonstration', priority: 0, enabled: true, ...fields } });
  const road = line(roads.id, 'Kestrel Valley Road', [[124.02, 17.02], [124.2, 17.04], [124.45, 17.06], [124.6, 17.08]], { classification: 'Primary', condition: 'Operational', bridgeId: 'kestrel-road-bridge' });
  const spurRoad = line(roads.id, 'Copper Spur Road', [[124.25, 16.72], [124.3, 16.75]], { classification: 'Track', condition: 'Operational' });
  const railway = line(rail.id, 'Kestrel Railway', [[124.3, 16.75], [124.45, 16.85], [124.62, 16.92]], { classification: 'Metre gauge', condition: 'Operational', bridgeId: 'kestrel-rail-bridge' });
  const north = line(rail.id, 'Kestrel North Spur', [[124.62, 16.92], [124.66, 17.2]], { classification: 'Metre gauge', condition: 'Operational' });
  const river = line(rivers.id, 'Kestrel River', [[124.45, 16.5], [124.45, 16.85], [124.45, 17.06], [124.45, 17.7]], { classification: 'Major river' });
  const parallel = line(roads.id, 'Kestrel Mill Road', [[124.42, 17.061], [124.49, 17.061]], { classification: 'Secondary', condition: 'Operational' });
  const bypass = line(roads.id, 'Kestrel Orchard Road', [[124.42, 17.059], [124.49, 17.059]], { classification: 'Secondary', condition: 'Operational' });
  const meadow = line(roads.id, 'Kestrel Meadow Road', [[124.42, 17.057], [124.49, 17.057]], { classification: 'Secondary', condition: 'Operational' });
  const fordRoad = line(roads.id, 'Kestrel Ford Track', [[124.42, 17.11], [124.49, 17.11]], { classification: 'Track', condition: 'Operational' });
  const features: Feature[] = [road, spurRoad, railway, north, river, parallel, bypass, meadow, fordRoad,
    point(crossingLayer.id, 'Kestrel documented ford', [124.45, 17.11], { crossing: 'ford', transportIds: [fordRoad.id], condition: 'Operational' }),
    point(roads.id, 'Kestrel Road Bridge', [124.45, 17.06], { crossing: 'bridge', bridgeId: 'kestrel-road-bridge', condition: 'Operational' }),
    point(rail.id, 'Kestrel Rail Bridge', [124.45, 16.85], { crossing: 'bridge', bridgeId: 'kestrel-rail-bridge', condition: 'Operational' }),
    correction(historical.id, 'Fictional 1941 forest over modern farmland', [box(124.15, 16.85, 124.3, 16.98)],
      { dominantLandCover: 'dense-forest', notes: 'Fictional: contemporary agriculture corrected to forest.' }),
    correction(historical.id, 'Fictional smaller 1941 settlement', [box(124.02, 16.94, 124.14, 17.06), box(124.065, 16.985, 124.095, 17.015)],
      { terrain: { landCover: { agricultural: 0.8, grassland: 0.2 } }, notes: 'Fictional: modern built-up area reduced to a smaller settlement core (hole).' }),
    correction(historical.id, 'Fictional historical swamp', [box(124.5, 16.88, 124.58, 16.95)],
      { terrain: { landCover: { swamp: 0.7, forest: 0.3 }, wetness: 0.8 }, notes: 'Fictional historical wetland.' }),
    correction(historical.id, 'Fictional 1941 shoreline', [box(125.3, 17.6, 125.45, 17.75)],
      { terrain: { surface: 'sea', landFraction: 0 }, notes: 'Fictional historical coastline before later reclamation.' }),
    correction(historical.id, 'Fictional Oyster Island', [box(125.708, 17.518, 125.712, 17.522)],
      { terrain: { surface: 'land', landFraction: 1 }, notes: 'Fictional small island for the draft bank crossing.' }),
    correction(historical.id, 'Fictional navigable Oyster Channel', [box(125.704, 17.5205, 125.715, 17.5215)],
      { terrain: { surface: 'sea', landFraction: 0 }, priority: 1, notes: 'Fictional historical channel through the general shoreline.' }),
    correction(campaign.id, 'Fictional Kestrel flood', [box(124.4, 17.1, 124.5, 17.2)],
      { terrain: { wetness: 0.9, surface: 'mixed' }, effectiveFrom: '1941-12-20T00:00:00.000Z', notes: 'Fictional campaign flood effective 20 December 1941.' }),
  ];
  s.layers = [roads, rail, rivers, crossingLayer, historical, campaign, ...s.layers];
  s.features = features;
  const crossingCandidates = discoverCrossings(s, [], s.campaignDate);
  const orchardBridge = crossingCandidates.find((item) => item.binding.transportId === bypass.id)!;
  const millBridge = crossingCandidates.find((item) => item.binding.transportId === parallel.id)!;
  features.push(...[orchardBridge, millBridge].map((item) => ({
    ...point(crossingLayer.id, item.name, item.point, { crossing: 'bridge', condition: 'Operational',
      crossingRecord: { discovery: 'Inferred', sourceId: item.binding.source, bindings: [item.binding] } }), id: item.id,
  })));
  s.camera = { center: [124.6, 17.1], zoom: 8.5 };
  s.description = 'Fictional terrain, corrections, military records and demonstration movement values for testing terrain analysis and movement execution.';
  const record = (kind: RecordKind, id: string, name: string, fields: object = {}) => ({ ...recordMetadata('create'), kind, id, name, factionId: 'kestrel', ...fields });
  const at = (lon: number, lat: number) => ({ mode: 'independent', coordinates: [lon, lat] });
  const attached = (formationId: string, east: number, northOffset: number) => ({ mode: 'formation-relative', formationId, frame: 'geographic', offsetMeters: { east, north: northOffset } });
  const local = (formationId: string, forward: number, starboard: number) => ({ mode: 'formation-relative', formationId, frame: 'formation-local', offsetMeters: { forward, starboard } });
  const records = [
    record('faction', 'kestrel', 'Kestrel Federation', { shortName: 'KF', color: '#7fbf9f' }),
    record('command', 'kestrel-command', 'Kestrel Command'),
    record('ground-template', 'demo-rifle-regiment', 'Demonstration rifle regiment', { mobilityProfileId: 'demo-foot', strength: { basis: 'Direct', authorized: 2400 } }),
    record('ship-class', 'demo-carrier-class', 'Demonstration carrier class', { specs: { category: 'Carrier', maximumKnots: 25, cruisingKnots: 14, carrierCapable: true, aircraftCapacity: 20 } }),
    record('ship-class', 'demo-escort-class', 'Demonstration escort class', { specs: { category: 'Escort', maximumKnots: 32, cruisingKnots: 16 } }),
    record('aircraft-type', 'demo-scout', 'Demonstration scout aircraft', { specs: { carrierCapable: true } }),
    record('ground', 'kestrel-division', 'Kestrel Division', { parentId: 'kestrel-command', echelon: 'Division', position: at(124.02, 17.02), strength: { basis: 'Direct', present: 400 } }),
    record('ground', 'ash-regiment', 'Ash Regiment', { parentId: 'kestrel-division', echelon: 'Regiment', templateId: 'demo-rifle-regiment', position: attached('kestrel-division', 1500, -800), strength: { basis: 'Direct', present: 2200 } }),
    record('ground', 'brass-motor', 'Brass Motor Regiment', { parentId: 'kestrel-division', echelon: 'Regiment', mobilityProfileId: 'demo-motorized', position: attached('kestrel-division', -1200, 900), strength: { basis: 'Direct', present: 1800 } }),
    record('ground', 'fern-regiment', 'Fern Regiment', { parentId: 'kestrel-division', echelon: 'Regiment', templateId: 'demo-rifle-regiment', position: at(124.1, 17.3), strength: { basis: 'Direct', present: 2000 } }),
    record('ground', 'heron-division', 'Heron Division', { parentId: 'kestrel-command', echelon: 'Division', mobilityProfileId: 'demo-heron', position: at(124.12, 16.9), strength: { basis: 'Aggregate', present: 12000, coverage: 'Complete', authority: 'Reported' } }),
    record('ground', 'copper-brigade', 'Copper Motor Brigade', { parentId: 'kestrel-command', echelon: 'Brigade', mobilityProfileId: 'demo-motorized', position: at(124.25, 16.72), strength: { basis: 'Aggregate', present: 3500 } }),
    record('ground', 'lark-company', 'Lark Company', { parentId: 'kestrel-command', echelon: 'Company',
      mobilityProfileId: 'demo-foot', position: at(124.3, 16.75) }),
    record('naval', 'tern-force', 'Tern Task Force', { parentId: 'kestrel-command', echelon: 'Task force', heading: 0, position: at(125.6, 17.0) }),
    record('ship', 'albatross', 'Albatross', { parentId: 'tern-force', templateId: 'demo-carrier-class', position: local('tern-force', 0, 0) }),
    record('ship', 'skua', 'Skua', { parentId: 'tern-force', templateId: 'demo-escort-class', position: local('tern-force', 1500, 800) }),
    record('ship', 'shearwater', 'Shearwater', { parentId: 'tern-force', templateId: 'demo-escort-class', position: { mode: 'formation-relative', formationId: 'tern-force', frame: 'geographic', offsetMeters: { east: -1800, north: -600 } } }),
    record('air', 'puffin-flight', 'Puffin Flight', { parentId: 'tern-force', position: { mode: 'hosted', hostId: 'albatross' }, aircraft: [{ templateId: 'demo-scout', quantity: 6 }] }),
    record('ship', 'gannet', 'Gannet', { parentId: 'kestrel-command', templateId: 'demo-escort-class', heading: 20, position: at(125.65, 16.6) }),
  ];
  const time = '1941-12-01T00:00:00.000Z';
  const bridgeChange = (id: string, featureId: string, condition: string, effectiveFrom: string, reason: string) => ({
    id, featureId, condition, effectiveFrom, reason, actor: 'Local administrator', createdAt: stamp, updatedAt: stamp,
    revision: id, enabled: true, priority: 0,
  });
  const profiles = demonstrationProfiles();
  const scenario = parseScenario({ ...s, military: { records, capacityPolicy: 'Warn' },
    terrain: { datasets: [fixtureManifest] },
    mobility: { profiles: [...profiles, { ...profiles[0], id: 'demo-heron', name: 'Demonstration Heron infantry', riverCrossing: 'Unknown' }], rules: { policy: 'Warning', samplingMeters: 500, revision: 'demo-1' } },
    infrastructureConditions: [
      bridgeChange('orchard-destruction', orchardBridge.id, 'Destroyed', time, 'Fictional campaign damage to Orchard Road bridge.'),
      bridgeChange('mill-destruction', millBridge.id, 'Destroyed', '1941-12-08T10:00:00.000Z', 'Fictional timed loss of the Mill Road bridge.'),
      bridgeChange('mill-repair', millBridge.id, 'Operational', '1941-12-08T18:00:00.000Z', 'Fictional repair to the same Mill Road crossing.'),
      { id: 'north-spur-closure', featureId: north.id, condition: 'Closed', effectiveFrom: time, reason: 'Fictional campaign closure of the north spur.',
      actor: 'Local administrator', createdAt: stamp, updatedAt: stamp, revision: 'closure-1', priority: 0, enabled: true }] });
  const index = infrastructureIndex(scenario.features, scenario.layers);
  const ref = (feature: Feature, segment: number, fraction: number): InfrastructureReference => {
    const position = { featureId: feature.id, component: 0, segment, fraction, revision: '' };
    return { ...position, revision: getComponent(index, position)!.revision };
  };
  const snapped = (feature: Feature, segment: number, fraction: number, coordinates: Location): Waypoint =>
    ({ id: crypto.randomUUID(), coordinates, infrastructure: ref(feature, segment, fraction) });
  const free = (coordinates: Location): Waypoint => ({ id: crypto.randomUUID(), coordinates });
  const plan = (subject: string, name: string, points: (start: Waypoint) => Waypoint[], modes: string[], ready = true): MovementOrder => {
    const draft = newOrder(scenario, subject);
    let order = editWaypoints({ ...draft, name }, points(draft.waypoints[0]), modes[0]);
    order = { ...order, legs: order.legs.map((leg, i) => ({ ...leg, mode: modes[i] ?? modes[0] })) };
    for (const leg of order.legs) if (['road', 'railway'].includes(leg.mode)) order = captureTrace(scenario, order, leg.id);
    return ready ? saveOrder(scenario, order, 'Ready') : saveOrder(scenario, order, 'Draft');
  };
  const orders = [
    plan('kestrel-division', 'Kestrel road march and ridge approach', (start) => [{ ...start, infrastructure: ref(road, 0, 0) },
      snapped(road, 2, 1, [124.6, 17.08]), free([124.72, 17.15])], ['road', 'off-road']),
    plan('heron-division', 'Heron off-road advance', (start) => [start, free([124.38, 16.95]), free([124.52, 16.98]), free([125.0, 16.7])], ['off-road']),
    plan('copper-brigade', 'Copper road and rail move', (start) => [{ ...start, infrastructure: ref(spurRoad, 0, 0) },
      snapped(spurRoad, 0, 1, [124.3, 16.75]), snapped(railway, 1, 1, [124.62, 16.92]), free([124.66, 16.97])], ['road', 'railway', 'off-road']),
    plan('tern-force', 'Tern Task Force passage', (start) => [start, free([125.7, 17.4]), free([125.55, 17.75])], ['open-water']),
    plan('gannet', 'Gannet patrol', (start) => [start, free([125.75, 16.9])], ['open-water']),
  ];
  const spurIndex = orders.length;
  orders.push(plan('copper-brigade', 'Copper north spur alternative (closed)', (start) => [{ ...start, infrastructure: ref(spurRoad, 0, 0) },
    snapped(spurRoad, 0, 1, [124.3, 16.75]), snapped(railway, 1, 1, [124.62, 16.92]), snapped(north, 0, 1, [124.66, 17.2])], ['road', 'railway', 'railway'], false));
  orders[spurIndex] = { ...orders[spurIndex], alternative: 'Alternative B' };
  const firstRail = plan('lark-company', 'Lark railway leg 1', (start) => [{ ...start, infrastructure: ref(railway, 0, 0) },
    snapped(railway, 0, 1, [124.45, 16.85])], ['railway']);
  orders.push({ ...firstRail, railArrival: 'Remain aboard' });
  const larkConnection = plan('lark-company', 'Lark railway leg 2', (start) => [
    { ...start, ...snapped(railway, 0, 1, [124.45, 16.85]), id: start.id }, snapped(railway, 1, 1, [124.62, 16.92])], ['railway'], false);
  orders.push({ ...larkConnection, origin: { type: 'Planned departure', coordinates: [124.45, 16.85] } });
  orders.push(plan('tern-force', 'Oyster Island land-intersection example', (start) => [start, free([125.68, 17.52]), free([125.74, 17.52])],
    ['open-water'], false));
  orders.push(plan('tern-force', 'Oyster Channel historical correction example', (start) => [start, free([125.68, 17.521]), free([125.74, 17.521])],
    ['open-water'], false));
  const event = describeTransaction({ records: [], capacityPolicy: 'Warn' }, scenario.military, {
    scenarioId: scenario.id, campaignDate: scenario.campaignDate, type: 'Create', summary: 'Create fictional Terrain & Movement sandbox' });
  return { ...scenario, orders, infrastructureConditions: [...scenario.infrastructureConditions].sort((a, b) => a.id.localeCompare(b.id)),
    journal: event ? [event] : [] };
}
