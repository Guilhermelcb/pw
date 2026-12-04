import { parseMilitary } from './operations.js';
import { recordMetadata, type Military, type RecordKind } from './schema.js';

/**
 * Fictional demonstration order of battle for the default scenario. Every name, number and characteristic is
 * invented for exercising the editor (hierarchy, physical attachment, hosting and templates). None of it describes
 * a historical unit, ship, aircraft or installation.
 */
export const demoSource = 'Demonstration data (fictional, not historical)';
export const demoNote = 'Fictional demonstration value. Not a historical record.';

type Fields = Record<string, unknown>;
const record = (kind: RecordKind, id: string, name: string, fields: Fields = {}) =>
  ({ ...recordMetadata('create'), kind, id, name, source: demoSource, notes: demoNote, ...fields });
const own = (fields: Fields = {}) => ({ factionId: 'demo-meridian', ...fields });
const at = (longitude: number, latitude: number) => ({ mode: 'independent', coordinates: [longitude, latitude] });
const near = (formationId: string, east: number, north: number) =>
  ({ mode: 'formation-relative', formationId, frame: 'geographic', offsetMeters: { east, north } });
const station = (formationId: string, forward: number, starboard: number) =>
  ({ mode: 'formation-relative', formationId, frame: 'formation-local', offsetMeters: { forward, starboard } });
const hosted = (hostId: string) => ({ mode: 'hosted', hostId });
const fuel = (quantity: number) => ({ resource: 'Ship fuel', resourceId: 'ship-fuel', unit: 't', quantity });

function templates() {
  const kit = (id: string, name: string, category: string, unit: string, massKg: number) =>
    record('equipment-type', id, name, { category, unit, massKg });
  const shipClass = (id: string, name: string, specs: Fields) => record('ship-class', id, name, { specs });
  const aircraft = (id: string, name: string, specs: Fields) => record('aircraft-type', id, name, { specs });
  return [
    kit('demo-light-truck', 'Demo light truck', 'Transport', 'vehicles', 2500),
    kit('demo-field-gun', 'Demo field gun', 'Artillery', 'guns', 1800),
    kit('demo-mortar', 'Demo mortar', 'Support weapon', 'tubes', 60),
    record('ground-template', 'demo-infantry-battalion', 'Demo infantry battalion', { echelon: 'Battalion',
      strength: { basis: 'Direct', authorized: 820 }, equipment: [{ templateId: 'demo-light-truck', quantity: 24 }, { templateId: 'demo-mortar', quantity: 8 }] }),
    record('ground-template', 'demo-artillery-battalion', 'Demo artillery battalion', { echelon: 'Battalion',
      strength: { basis: 'Direct', authorized: 560 }, equipment: [{ templateId: 'demo-light-truck', quantity: 36 }, { templateId: 'demo-field-gun', quantity: 12 }] }),
    shipClass('demo-aster-class', 'Aster class (demo carrier)', { category: 'Carrier', standardTonnes: 21000, maximumKnots: 31, cruisingKnots: 16,
      fuelCapacityTonnes: 3800, crew: 1500, carrierCapable: true, aircraftCapacity: 40 }),
    shipClass('demo-bastion-class', 'Bastion class (demo cruiser)', { category: 'Cruiser', standardTonnes: 9500, maximumKnots: 33, cruisingKnots: 15,
      fuelCapacityTonnes: 2200, crew: 780 }),
    shipClass('demo-corvid-class', 'Corvid class (demo destroyer)', { category: 'Destroyer', standardTonnes: 1900, maximumKnots: 35, cruisingKnots: 16,
      fuelCapacityTonnes: 500, crew: 240 }),
    shipClass('demo-wellspring-class', 'Wellspring class (demo oiler)', { category: 'Fleet oiler', standardTonnes: 8000, maximumKnots: 18, cruisingKnots: 12,
      fuelCapacityTonnes: 1500, cargoTonnes: 9000, crew: 190 }),
    aircraft('demo-kestrel', 'Kestrel (demo fighter)', { role: 'Fighter', crew: 1, maximumKnots: 290, cruisingKnots: 180, combatRadiusKm: 380, carrierCapable: true }),
    aircraft('demo-heron', 'Heron (demo scout bomber)', { role: 'Scout bomber', crew: 2, maximumKnots: 220, cruisingKnots: 150, combatRadiusKm: 450, payloadKg: 450, carrierCapable: true }),
    aircraft('demo-albatross', 'Albatross (demo patrol aircraft)', { role: 'Maritime patrol', crew: 8, maximumKnots: 170, cruisingKnots: 110, ferryKm: 3500, carrierCapable: false }),
    record('capability-template', 'demo-airfield', 'Demo airfield', { capability: { category: 'Airfield', aviation: true, aircraftCapacity: 48, runwayMeters: 1400 } }),
    record('capability-template', 'demo-naval-base', 'Demo naval base', { capability: { category: 'Naval base', berths: 14 } }),
    record('capability-template', 'demo-supply-depot', 'Demo supply depot', { capability: { category: 'Supply depot', capacity: 12000, unit: 't' } }),
  ];
}

function groundForces() {
  const battalion = (id: string, name: string, regiment: string, template: 'infantry' | 'artillery', present: number,
    east: number, north: number) => {
    const equipment = template === 'infantry'
      ? [{ templateId: 'demo-light-truck', quantity: 22 }, { templateId: 'demo-mortar', quantity: 8 }]
      : [{ templateId: 'demo-light-truck', quantity: 34 }, { templateId: 'demo-field-gun', quantity: 12 }];
    return record('ground', id, name, own({ parentId: regiment, echelon: 'Battalion', role: template === 'infantry' ? 'Infantry' : 'Artillery',
      templateId: `demo-${template}-battalion`, strength: { basis: 'Direct', authorized: template === 'infantry' ? 820 : 560, present },
      equipment, readiness: 80, position: near(regiment, east, north) }));
  };
  const regiment = (id: string, name: string, role: string, east: number, north: number) =>
    record('ground', id, name, own({ parentId: 'demo-division', echelon: 'Regiment', role,
      strength: { basis: 'Aggregate', coverage: 'Complete' }, position: near('demo-division', east, north) }));
  return [
    record('ground', 'demo-division', '1st Demonstration Division', own({ parentId: 'demo-joint-command', echelon: 'Division', role: 'Infantry',
      strength: { basis: 'Aggregate', coverage: 'Complete' }, position: at(120.8, 15.72) })),
    regiment('demo-regiment-11', '11th Demonstration Regiment', 'Infantry', -14000, -9000),
    battalion('demo-battalion-11-1', '1st Battalion, 11th Demonstration Regiment', 'demo-regiment-11', 'infantry', 790, -3000, 2000),
    battalion('demo-battalion-11-2', '2nd Battalion, 11th Demonstration Regiment', 'demo-regiment-11', 'infantry', 760, 3000, 2000),
    battalion('demo-battalion-11-3', '3rd Battalion, 11th Demonstration Regiment', 'demo-regiment-11', 'infantry', 805, 0, -3000),
    regiment('demo-regiment-12', '12th Demonstration Regiment', 'Infantry', 14000, 9000),
    battalion('demo-battalion-12-1', '1st Battalion, 12th Demonstration Regiment', 'demo-regiment-12', 'infantry', 812, -3000, 2000),
    battalion('demo-battalion-12-2', '2nd Battalion, 12th Demonstration Regiment', 'demo-regiment-12', 'infantry', 744, 3000, 2000),
    battalion('demo-battalion-12-3', '3rd Battalion, 12th Demonstration Regiment', 'demo-regiment-12', 'infantry', 780, 0, -3000),
    regiment('demo-regiment-13', '13th Demonstration Artillery Regiment', 'Artillery', 0, -16000),
    battalion('demo-battalion-13-1', '1st Battalion, 13th Demonstration Artillery Regiment', 'demo-regiment-13', 'artillery', 540, -2500, 0),
    battalion('demo-battalion-13-2', '2nd Battalion, 13th Demonstration Artillery Regiment', 'demo-regiment-13', 'artillery', 525, 2500, 0),
  ];
}

function navalForces() {
  const ship = (id: string, name: string, taskForce: string, templateId: string, tonnes: number, forward: number, starboard: number) =>
    record('ship', id, name, own({ parentId: taskForce, templateId, readiness: 85, inventories: [fuel(tonnes)], position: station(taskForce, forward, starboard) }));
  const taskForce = (id: string, name: string, forward: number, starboard: number) =>
    record('naval', id, name, own({ parentId: 'demo-fleet', echelon: 'Task force', headingOffset: 0, position: station('demo-fleet', forward, starboard) }));
  const squadron = (id: string, name: string, host: string, type: string, present: number, operational: number) =>
    record('air', id, name, own({ parentId: 'demo-naval-aviation', position: hosted(host), compositionComplete: true,
      authorizedAircraft: present + 2, pilots: present + 3, aircraft: [{ templateId: type, present, operational, damaged: 0 }] }));
  return [
    record('naval', 'demo-fleet', 'Demonstration Fleet', own({ parentId: 'demo-joint-command', echelon: 'Fleet', heading: 70, position: at(124.6, 16.9) })),
    taskForce('demo-tf-31', 'Task Force 31 (demo carrier group)', 0, 0),
    ship('demo-aster', 'Aster', 'demo-tf-31', 'demo-aster-class', 3100, 0, -1500),
    ship('demo-bellflower', 'Bellflower', 'demo-tf-31', 'demo-aster-class', 2950, 0, 1500),
    ship('demo-rampart', 'Rampart', 'demo-tf-31', 'demo-bastion-class', 1800, 3000, 0),
    ship('demo-corvid', 'Corvid', 'demo-tf-31', 'demo-corvid-class', 420, 2000, -3500),
    ship('demo-magpie', 'Magpie', 'demo-tf-31', 'demo-corvid-class', 395, 2000, 3500),
    squadron('demo-vf-1', 'Fighter Squadron 1 (demo)', 'demo-aster', 'demo-kestrel', 18, 16),
    squadron('demo-vs-1', 'Scouting Squadron 1 (demo)', 'demo-aster', 'demo-heron', 18, 17),
    squadron('demo-vf-2', 'Fighter Squadron 2 (demo)', 'demo-bellflower', 'demo-kestrel', 20, 18),
    squadron('demo-vs-2', 'Scouting Squadron 2 (demo)', 'demo-bellflower', 'demo-heron', 16, 15),
    taskForce('demo-tf-32', 'Task Force 32 (demo surface group)', 25000, -12000),
    ship('demo-bastion', 'Bastion', 'demo-tf-32', 'demo-bastion-class', 1950, 0, 0),
    ship('demo-jackdaw', 'Jackdaw', 'demo-tf-32', 'demo-corvid-class', 450, 1800, -2000),
    ship('demo-rook', 'Rook', 'demo-tf-32', 'demo-corvid-class', 430, 1800, 2000),
    taskForce('demo-tf-33', 'Task Force 33 (demo logistics group)', -30000, 8000),
    ship('demo-wellspring', 'Wellspring', 'demo-tf-33', 'demo-wellspring-class', 1300, 0, 0),
    ship('demo-starling', 'Starling', 'demo-tf-33', 'demo-corvid-class', 410, 1500, 0),
  ];
}

function installations() {
  const site = (id: string, name: string, longitude: number, latitude: number, capabilities: Fields[], inventories: Fields[] = []) =>
    record('installation', id, name, own({ controllerId: 'demo-meridian', condition: 'Operational', position: at(longitude, latitude), capabilities, inventories }));
  return [
    site('demo-port-meridian', 'Port Meridian (demo naval base)', 120.35, 14.82,
      [{ category: 'Naval base', templateId: 'demo-naval-base' }, { category: 'Supply depot', templateId: 'demo-supply-depot' }],
      [{ resource: 'Ship fuel', unit: 't', quantity: 18000 }, { resource: 'General supplies', unit: 't', quantity: 4200 }]),
    site('demo-valley-field', 'Valley Field (demo airfield)', 120.6, 15.22, [{ category: 'Airfield', templateId: 'demo-airfield' }],
      [{ resource: 'Aviation fuel', unit: 't', quantity: 900 }]),
    site('demo-northgate-depot', 'Northgate Depot (demo supply depot)', 120.75, 16.05, [{ category: 'Supply depot', templateId: 'demo-supply-depot' }],
      [{ resource: 'General supplies', unit: 't', quantity: 6500 }, { resource: 'Ammunition', unit: 't', quantity: 1800 }]),
    site('demo-beacon-anchorage', 'Beacon Anchorage (demo forward anchorage)', 134.5, 7.4,
      [{ category: 'Anchorage', berths: 6 }, { category: 'Airfield', templateId: 'demo-airfield', aircraftCapacity: 12, runwayMeters: 900 }]),
    record('air', 'demo-vp-1', 'Patrol Squadron 1 (demo)', own({ parentId: 'demo-air-wing', position: hosted('demo-valley-field'), compositionComplete: true,
      authorizedAircraft: 12, pilots: 26, aircraft: [{ templateId: 'demo-albatross', present: 10, operational: 8, damaged: 1 }] })),
  ];
}

/** Builds the fictional demonstration order of battle as validated military state. */
export function demoMilitary(): Military {
  const military = parseMilitary({
    capacityPolicy: 'Warn',
    records: [
      record('faction', 'demo-meridian', 'Meridian Commonwealth (demo)', { shortName: 'MC', color: '#6aa6d8',
        description: 'Fictional demonstration faction. Not a historical power.' }),
      record('command', 'demo-joint-command', 'Meridian Joint Command (demo)', own({ classification: 'Theater command' })),
      record('command', 'demo-naval-aviation', 'Meridian Naval Aviation (demo)', own({ parentId: 'demo-joint-command', classification: 'Carrier air group' })),
      record('command', 'demo-air-wing', 'Meridian Land Air Wing (demo)', own({ parentId: 'demo-joint-command', classification: 'Air wing' })),
      ...templates(),
      ...groundForces(),
      ...navalForces(),
      ...installations(),
    ],
  });
  // Stored scenarios keep military records sorted by ID, so the seed matches a saved and reloaded copy.
  military.records.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  return military;
}
