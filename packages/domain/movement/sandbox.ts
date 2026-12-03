import { newFeature, newLayer, parseScenario } from '../model.js';
import { formationSandbox } from '../military/sandbox.js';
import { recordMetadata } from '../military/schema.js';
import { captureTrace, editWaypoints, newOrder, saveOrder } from './orders.js';
import { coordinateAt, getComponent, infrastructureIndex } from './infrastructure.js';
import type { InfrastructureReference, Waypoint } from './schema.js';
import type { Location } from '../military/positions.js';

export function movementSandbox() {
  const base = formationSandbox();
  const ground = (id: string, name: string, fields: object) => ({ ...recordMetadata('create'), id, kind: 'ground', name,
    factionId: 'lantern', parentId: 'sundial', ...fields });
  const attached = (east: number, north: number) => ({ mode: 'formation-relative', formationId: 'sundial', frame: 'geographic', offsetMeters: { east, north } });
  const roads = newLayer('Fictional survey roads', 'Roads', '#b3ae81');
  const rail = newLayer('Fictional survey railway', 'Railways', '#af91b5');
  const start: Location = [124, 17], junction: Location = [124.35, 17.08], destination: Location = [124.7, 17.26];
  const road = newFeature(roads.id, 'Willow Survey Road', { type: 'LineString', coordinates: [start, [124.12, 17.06], junction] }, { source: 'Fictional survey sheet' });
  const railway = newFeature(rail.id, 'Heron Survey Railway', { type: 'MultiLineString', coordinates: [
    [junction, [124.54, 17.12], destination], [[125.02, 17.3], [125.2, 17.35]],
  ] }, { source: 'Fictional survey sheet' });
  const s = parseScenario({ ...base, name: 'Fictional movement planning sandbox', camera: { center: [124.22, 17.08], zoom: 8 },
    layers: [...base.layers, roads, rail], features: [...base.features, road, railway,
      newFeature(roads.id, 'Willow Junction', { type: 'Point', coordinates: junction }, { junction: true })],
    military: { ...base.military, records: [...base.military.records.map((item) => item.id === 'sundial' ? { ...item,
      strength: { basis: 'Direct', present: 500, coverage: 'Complete' },
      inventories: [{ resource: 'General supplies', quantity: 30, unit: 'crates' }] } : item),
      ground('juniper-regiment', 'Juniper Regiment', { position: attached(2200, 400), strength: { basis: 'Direct', present: 1200 } }),
      ground('willow-regiment', 'Willow Regiment', { position: attached(-900, 1700), strength: { basis: 'Direct', present: 1000 } }),
      ground('abstract-division', 'Heron Division', { parentId: 'coast-command', position: { mode: 'independent', coordinates: [125.3, 17.45] },
        strength: { basis: 'Aggregate', present: 15000, coverage: 'Partial', authority: 'Reported' } }),
    ] },
  });
  const index = infrastructureIndex(s.features, s.layers);
  const ref = (id: string, segment: number, fraction: number): InfrastructureReference => {
    const position = { featureId: id, component: 0, segment, fraction, revision: '' };
    return { ...position, revision: getComponent(index, position)!.revision };
  };
  const point = (infrastructure: InfrastructureReference): Waypoint =>
    ({ id: crypto.randomUUID(), coordinates: coordinateAt(index, infrastructure)!, infrastructure });
  const mixed = newOrder(s, 'sundial');
  const linked = editWaypoints({ ...mixed, name: 'Willow road and railway survey' }, [
    { ...mixed.waypoints[0], infrastructure: ref(road.id, 0, 0) }, point(ref(road.id, 1, 1)), point(ref(railway.id, 1, 1)),
  ], 'road');
  linked.legs[1] = { ...linked.legs[1], mode: 'railway' };
  const traced = linked.legs.reduce((order, leg) => captureTrace(s, order, leg.id), linked);
  const free = newOrder(s, 'sundial');
  const naval = newOrder(s, 'shoal-fleet');
  const dateLine = editWaypoints({ ...naval, name: 'Date Line survey crossing' },
    [...naval.waypoints, { id: crypto.randomUUID(), coordinates: [-179.55, 18.25] }], 'open-water');
  const invalid = newOrder(s, 'abstract-division');
  const ready = saveOrder(s, traced, 'Ready');
  const stale = { ...ready, id: crypto.randomUUID(), name: 'Archived railway alignment', waypoints: ready.waypoints.map((item) =>
    item.infrastructure?.featureId === railway.id ? { ...item, infrastructure: { ...item.infrastructure, revision: 'previous-alignment' } } : item) };
  return { ...s, orders: [
    ready, stale, editWaypoints({ ...free, name: 'Off-road alternative', alternative: 'Alternative A' },
      [...free.waypoints, { id: crypto.randomUUID(), coordinates: [124.18, 16.98] }], 'off-road'),
    dateLine, { ...invalid, name: 'Incomplete Heron plan' },
  ] };
}
