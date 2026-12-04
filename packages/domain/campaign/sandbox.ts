import { newFeature, newLayer, parseScenario, type Scenario } from '../model.js';
import type { Location } from '../military/positions.js';
import { terrainSandbox } from '../movement/terrain-sandbox.js';
import { createRegion, scheduleDeparture } from './admin.js';
import { withAviationDemo } from '../aviation/sandbox.js';

const box = (w: number, s: number, e: number, n: number): Location[] => [[w, s], [e, s], [e, n], [w, n], [w, s]];
export const sandboxRegions = {
  west: { name: 'Fictional West Kestrel sector', ring: box(123.9, 16.6, 124.2, 17.5), color: '#d8a85b' },
  river: { name: 'Fictional Kestrel River sector', ring: box(124.2, 16.6, 124.4, 17.5), color: '#6fb3c9' },
  sea: { name: 'Fictional Tern sea sector', ring: box(125.4, 16.4, 126.0, 17.9), color: '#8c9fd8' },
} as const;

/** Add the sandbox's fictional region boundary polygons and regions to a scenario. */
export function withSandboxRegions(s: Scenario, keys: (keyof typeof sandboxRegions)[] = ['west', 'river', 'sea']) {
  const layer = s.layers.find((item) => item.kind === 'Regions') ?? newLayer('Fictional operational regions', 'Regions', '#c9b27c');
  layer.opacity = 0.6;
  const features = keys.map((key) => newFeature(layer.id, sandboxRegions[key].name, { type: 'Polygon', coordinates: [sandboxRegions[key].ring] },
    { type: 'Operational region', source: 'Fictional sandbox', description: 'Fictional boundary for regional campaign clocks.' }));
  let next: Scenario = { ...s, layers: s.layers.includes(layer) ? s.layers : [layer, ...s.layers], features: [...s.features, ...features] };
  keys.forEach((key, i) => { next = createRegion(next, { name: sandboxRegions[key].name, color: sandboxRegions[key].color, boundaryFeatureId: features[i].id }); });
  return next;
}

/**
 * Fictional Campaign clocks sandbox: the Terrain & Movement sandbox divided into three operational regions plus the
 * default campaign-wide region, with scheduled departures for the Kestrel road march, Copper rail move, Gannet patrol and
 * Tern Task Force passage, and fictional airfields, squadrons and air missions (see aviation/sandbox.ts).
 * Region names, boundaries and schedules are invented for demonstration.
 */
export function campaignSandbox() {
  const base = terrainSandbox();
  let s: Scenario = withSandboxRegions({ ...base, name: 'Fictional Campaign clocks sandbox',
    description: 'Fictional regions with independent campaign clocks and scheduled departures over the Terrain & Movement sandbox.' });
  const order = (prefix: string) => s.orders.find((item) => item.name.startsWith(prefix))!.id;
  s = scheduleDeparture(s, order('Kestrel road march'), '1941-12-08T02:00:00.000Z', 'Fictional demonstration departure.');
  s = scheduleDeparture(s, order('Copper road and rail'), '1941-12-08T01:00:00.000Z', 'Fictional demonstration departure.');
  s = scheduleDeparture(s, order('Gannet patrol'), '1941-12-08T03:00:00.000Z', 'Fictional demonstration departure.');
  // v0.7.0: the carrier task force sails while its aircraft fly fictional air missions.
  s = scheduleDeparture(s, order('Tern Task Force passage'), '1941-12-08T01:00:00.000Z', 'Fictional demonstration departure.');
  s = withAviationDemo(s);
  return parseScenario(JSON.parse(JSON.stringify(s)));
}
