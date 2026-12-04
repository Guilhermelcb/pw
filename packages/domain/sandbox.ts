import { newScenario, newLayer, newFeature, type Geometry, type Position } from './model.js';
import { demoMilitary } from './military/demo.js';
export function sandbox() {
  const s = newScenario('Western Pacific sandbox');
  s.description = 'Fictional survey features and a fictional demonstration order of battle on real geography. Units, ships, aircraft and installations are demonstration data, not historical records.';
  s.military = demoMilitary();
  const sites = newLayer('Survey stations', 'Installations', '#eeb575'),
    lanes = newLayer('Sea lanes', 'Sea lanes', '#9bd6df'),
    roads = newLayer('Roads', 'Roads', '#d8bb8b'),
    rail = newLayer('Railways', 'Railways', '#caa7d2'),
    regions = newLayer('Survey regions', 'Regions', '#abbd99'),
    resources = newLayer('Resources', 'Resources', '#d3b360'),
    territory = newLayer('Territories', 'Territories', '#a4c6af');
  regions.opacity = 0.55;
  s.layers = [sites, lanes, roads, rail, resources, territory, regions];
  const line = (...coordinates: Position[]): Geometry => ({ type: 'LineString', coordinates });
  const box = (w: number, b: number, e: number, n: number): Geometry => ({
    type: 'Polygon',
    coordinates: [
      [
        [w, b],
        [e, b],
        [e, n],
        [w, n],
        [w, b],
      ],
    ],
  });
  const add = (id: string, name: string, g: Geometry) =>
    s.features.push(newFeature(id, name, g, { source: 'Fictional sandbox' }));
  for (const [name, lon, lat] of [
    ['Harbor Echo', 120.35, 14.82],
    ['Cape Lantern', 123.75, 18.4],
    ['Beacon Nine', 134.5, 7.4],
    ['North Anchorage', 127.8, 26.3],
  ] as const)
    add(sites.id, name, { type: 'Point', coordinates: [lon, lat] });
  add(
    lanes.id,
    'Eastern passage',
    line([123.75, 18.4], [127.2, 20.2], [129.7, 23.5], [127.8, 26.3])
  );
  add(lanes.id, 'Island passage', line([123.75, 18.4], [128.2, 14.1], [134.5, 7.4]));
  add(roads.id, 'Coastal road', line([120.35, 14.82], [120.55, 15.48], [120.7, 16.07]));
  add(roads.id, 'Valley road', line([120.55, 15.48], [121.02, 15.63], [121.15, 16.08]));
  add(rail.id, 'Valley branch', line([120.58, 15.49], [120.82, 15.86], [121, 16.12]));
  add(resources.id, 'Upper valley', box(120.69, 15.66, 120.97, 15.84));
  add(territory.id, 'Northern district', box(120.68, 16.1, 121.17, 16.7));
  add(territory.id, 'Southern district', box(120.7, 15.1, 121.18, 15.59));
  add(regions.id, 'West survey region', box(119.7, 13.2, 124.3, 18.9));
  add(regions.id, 'East survey region', box(133, 6, 136, 9));
  return s;
}
