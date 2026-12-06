/**
 * The characteristic dictionary: every characteristic the reference catalog and the research import format support.
 *
 * It is the single source for the research specification, import validation, unit conversion, catalog application
 * and the completeness dashboard. Each entry states whether the value is a historical characteristic (researched) or
 * a gameplay rule (configured by the project owner and never requested from research), and where the value lands in
 * the existing military template model when applied to a scenario.
 */

/**
 * Revision of the characteristic set. Research format version 1 stays valid across revisions: retired characteristics
 * are still accepted as evidence. 1: initial; 2: aircraft external fuel and transport capacity, runway and
 * reconnaissance range retired; 3: naval revision (length, seaplanes, troops, cargo volume, aviation fuel, tanker
 * capacity, commissioning date; full load displacement and fuel type retired); 4: aircraft seaplane flag.
 */
export const dictionaryRevision = 4;

/** Kinds of reference entries. Each maps onto an existing scenario template kind or configuration (see `targetOf`). */
export const catalogEntityTypes = ['aircraft', 'ship-class', 'ground-formation', 'equipment', 'mobility-category', 'installation', 'resource'] as const;
export type CatalogEntityType = typeof catalogEntityTypes[number];

export const entityTypeLabels: Record<CatalogEntityType, string> = {
  aircraft: 'Aircraft type or variant', 'ship-class': 'Ship class', 'ground-formation': 'Ground formation template',
  equipment: 'Equipment type', 'mobility-category': 'Mobility profile category', installation: 'Installation or installation category',
  resource: 'Resource and consumption category',
};

/** Where an applied entry lands in a scenario. Mobility categories and resources are reference-only for now. */
export const targetOf: Record<CatalogEntityType, string | undefined> = {
  aircraft: 'aircraft-type', 'ship-class': 'ship-class', 'ground-formation': 'ground-template', equipment: 'equipment-type',
  installation: 'capability-template', 'mobility-category': undefined, resource: undefined,
};

export const characteristicNatures = ['Historical characteristic', 'Gameplay rule'] as const;
export type CharacteristicNature = typeof characteristicNatures[number];
export type ValueType = 'number' | 'integer' | 'text' | 'boolean' | 'enum' | 'date';

/** Simulation subsystems that read characteristics. Used by the completeness dashboard. */
export const simulationUses = ['Ground movement', 'Railway transportation', 'Naval movement', 'Fuel consumption', 'Air mission planning',
  'Airfield and carrier operations', 'Supply consumption', 'Statistics'] as const;
export type SimulationUse = typeof simulationUses[number];

export type Characteristic = {
  /** Exact field name used in research files and the catalog. */
  key: string;
  label: string;
  meaning: string;
  entityTypes: CatalogEntityType[];
  type: ValueType;
  /** Canonical unit. Values in `units` are converted by multiplying with the factor. */
  unit?: string;
  units?: Record<string, number>;
  enum?: readonly string[];
  minimum?: number;
  maximum?: number;
  nature: CharacteristicNature;
  /** Requested from historical research. Gameplay rules are never requested. */
  research: boolean;
  /** Required for the listed simulation uses; empty when the simulation does not read it. */
  requiredFor: SimulationUse[];
  /** Read by the simulation at all (possibly optionally). */
  simulation: boolean;
  /** Path in the scenario template the value is applied to, or undefined when it is kept as a reference observation only. */
  target?: string;
  /** Observations may carry `conditions.speedKnots`; several observations form a speed curve. */
  curve?: { x: 'speedKnots'; target: string; y: string };
  /** Observations must name the configuration they describe in this condition (e.g. the external tank fit). */
  condition?: 'externalFuel';
  /** No longer requested or used. Observations are still accepted and kept as archival evidence. */
  retired?: true;
  note?: string;
};

const knots = { kn: 1, 'km/h': 1 / 1.852, mph: 1.609344 / 1.852 };
const kilometres = { km: 1, nmi: 1.852, mi: 1.609344, m: 0.001 };
const metres = { m: 1, ft: 0.3048, yd: 0.9144, km: 1000 };
const kilograms = { kg: 1, t: 1000, lb: 0.45359237 };
const tonnes = { t: 1, 'long ton': 1.0160469088, 'short ton': 0.90718474, kg: 0.001 };
const litres = { L: 1, 'US gal': 3.785411784, 'imp gal': 4.54609 };
const hours = { h: 1, min: 1 / 60 };

const air: CatalogEntityType[] = ['aircraft'];
const ship: CatalogEntityType[] = ['ship-class'];

export const characteristics: Characteristic[] = [
  // Aircraft — historical characteristics.
  { key: 'manufacturer', label: 'Manufacturer', meaning: 'Manufacturer or design bureau.', entityTypes: air, type: 'text', nature: 'Historical characteristic', research: true, requiredFor: [], simulation: false, target: 'specs.manufacturer' },
  { key: 'role', label: 'Role', meaning: 'Primary operational role, e.g. fighter, light bomber, reconnaissance, transport, trainer.', entityTypes: air, type: 'text', nature: 'Historical characteristic', research: true, requiredFor: [], simulation: false, target: 'specs.role' },
  { key: 'crew', label: 'Crew', meaning: 'Normal crew complement (aircraft) or complement (ship).', entityTypes: [...air, ...ship], type: 'integer', unit: 'persons', minimum: 0, maximum: 5000, nature: 'Historical characteristic', research: true, requiredFor: [], simulation: false, target: 'specs.crew' },
  { key: 'maximumKnots', label: 'Maximum speed', meaning: 'Maximum level speed. State the altitude in conditions for aircraft.', entityTypes: [...air, ...ship], type: 'number', unit: 'kn', units: knots, minimum: 0, maximum: 500, nature: 'Historical characteristic', research: true, requiredFor: ['Naval movement'], simulation: true, target: 'specs.maximumKnots' },
  { key: 'cruisingKnots', label: 'Cruising speed', meaning: 'Normal cruising speed. Aircraft: economical cruise used for mission timing. Ships: cruising speed for the endurance figure.', entityTypes: [...air, ...ship], type: 'number', unit: 'kn', units: knots, minimum: 0, maximum: 400, nature: 'Historical characteristic', research: true, requiredFor: ['Air mission planning', 'Naval movement'], simulation: true, target: 'specs.cruisingKnots' },
  { key: 'ferryKm', label: 'Ferry range', meaning: 'Maximum one-way range without combat load on internal fuel only. Ranges with external tanks are externalFuelRangeKm.', entityTypes: air, type: 'number', unit: 'km', units: kilometres, minimum: 0, maximum: 20000, nature: 'Historical characteristic', research: true, requiredFor: ['Air mission planning'], simulation: true, target: 'specs.ferryKm' },
  { key: 'rangeKm', label: 'Normal range', meaning: 'Documented normal range with typical load. Kept as evidence; the simulation uses combat radius and ferry range.', entityTypes: air, type: 'number', unit: 'km', units: kilometres, minimum: 0, maximum: 20000, nature: 'Historical characteristic', research: true, requiredFor: [], simulation: false },
  { key: 'combatRadiusKm', label: 'Combat radius', meaning: 'Documented operational radius for a typical mission on internal fuel. Never derive it from range; report Unknown instead. Reconnaissance missions also use this radius.', entityTypes: air, type: 'number', unit: 'km', units: kilometres, minimum: 0, maximum: 10000, nature: 'Historical characteristic', research: true, requiredFor: ['Air mission planning'], simulation: true, target: 'specs.combatRadiusKm' },
  { key: 'enduranceHours', label: 'Endurance', meaning: 'Maximum flight time at economical cruise.', entityTypes: air, type: 'number', unit: 'h', units: hours, minimum: 0, maximum: 72, nature: 'Historical characteristic', research: true, requiredFor: ['Air mission planning'], simulation: true, target: 'specs.enduranceHours' },
  { key: 'payloadKg', label: 'Mission payload', meaning: 'Normal bomb or mission load. State maximum overload loads as a separate observation with conditions. Freight and passengers are separate characteristics and are never combined with payload.', entityTypes: air, type: 'number', unit: 'kg', units: kilograms, minimum: 0, maximum: 20000, nature: 'Historical characteristic', research: true, requiredFor: [], simulation: true, target: 'specs.payloadKg' },
  { key: 'fuelCapacityLitres', label: 'Internal fuel capacity', meaning: 'Internal fuel only, per aircraft. Never include external tanks: report them as externalFuelCapacityLitres.', entityTypes: air, type: 'number', unit: 'L', units: litres, minimum: 0, maximum: 50000, nature: 'Historical characteristic', research: true, requiredFor: ['Fuel consumption'], simulation: true, target: 'specs.fuelCapacityLitres' },
  { key: 'fuelConsumptionLitresPerHour', label: 'Fuel consumption at speed', meaning: 'Fuel used per aircraft per hour at the speed given in conditions.speedKnots. Several observations form a speed curve.', entityTypes: air, type: 'number', unit: 'L/h', units: { 'L/h': 1, 'US gal/h': 3.785411784, 'imp gal/h': 4.54609 }, minimum: 0, maximum: 10000, nature: 'Historical characteristic', research: true, requiredFor: ['Fuel consumption'], simulation: true, curve: { x: 'speedKnots', target: 'specs.fuelProfile', y: 'litresPerHour' } },
  { key: 'externalFuelCapacityLitres', label: 'External fuel capacity', meaning: 'Total additional fuel carried in external tanks, excluding internal fuel, for the configuration named in conditions.externalFuel. One observation per configuration.', entityTypes: air, type: 'number', unit: 'L', units: litres, minimum: 0, maximum: 50000, nature: 'Historical characteristic', research: true, requiredFor: [], simulation: true, target: 'specs.externalFuelCapacityLitres', condition: 'externalFuel' },
  { key: 'externalFuelRangeKm', label: 'Range with external fuel', meaning: 'Total published flight range with the external fuel configuration named in conditions.externalFuel. An absolute distance, not an increment over the internal range.', entityTypes: air, type: 'number', unit: 'km', units: kilometres, minimum: 0, maximum: 20000, nature: 'Historical characteristic', research: true, requiredFor: [], simulation: true, target: 'specs.externalFuelRangeKm', condition: 'externalFuel' },
  { key: 'externalFuelCombatRadiusKm', label: 'Combat radius with external fuel', meaning: 'Documented combat radius with the external fuel configuration named in conditions.externalFuel. An absolute distance. Never derive it from a range; report Unknown instead.', entityTypes: air, type: 'number', unit: 'km', units: kilometres, minimum: 0, maximum: 10000, nature: 'Historical characteristic', research: true, requiredFor: [], simulation: true, target: 'specs.externalFuelCombatRadiusKm', condition: 'externalFuel' },
  { key: 'passengerCapacity', label: 'Passenger capacity', meaning: 'Passengers or troops carried, excluding crew. Not combined with cargo capacity or payload.', entityTypes: air, type: 'integer', unit: 'persons', minimum: 0, maximum: 500, nature: 'Historical characteristic', research: true, requiredFor: [], simulation: false, target: 'specs.passengerCapacity' },
  { key: 'cargoCapacityKg', label: 'Cargo capacity', meaning: 'Documented freight carrying capacity. Not combined with passenger capacity or payload.', entityTypes: air, type: 'number', unit: 'kg', units: kilograms, minimum: 0, maximum: 50000, nature: 'Historical characteristic', research: true, requiredFor: [], simulation: false, target: 'specs.cargoCapacityKg' },
  { key: 'seaplane', label: 'Seaplane', meaning: 'Floatplane or flying boat. Seaplanes operate from ships with seaplane capacity; carrierCapable describes flight-deck operation.', entityTypes: air, type: 'boolean', nature: 'Historical characteristic', research: true, requiredFor: ['Airfield and carrier operations'], simulation: true, target: 'specs.seaplane' },
  { key: 'carrierCapable', label: 'Carrier capable', meaning: 'Aircraft: can operate from aircraft carriers. Ship class: conventional flight-deck launch and recovery. Seaplane capacity does not imply it.', entityTypes: [...air, ...ship], type: 'boolean', nature: 'Historical characteristic', research: true, requiredFor: ['Airfield and carrier operations'], simulation: true, target: 'specs.carrierCapable' },
  { key: 'serviceCeilingMeters', label: 'Service ceiling', meaning: 'Service ceiling. Evidence only.', entityTypes: air, type: 'number', unit: 'm', units: metres, minimum: 0, maximum: 20000, nature: 'Historical characteristic', research: true, requiredFor: [], simulation: false },
  { key: 'armamentNotes', label: 'Armament', meaning: 'Defensive and offensive armament, as text.', entityTypes: [...air, ...ship], type: 'text', nature: 'Historical characteristic', research: true, requiredFor: [], simulation: false, target: 'specs.armamentNotes' },
  { key: 'availableOn', label: 'In service from', meaning: 'Date the type or class entered operational service with the faction.', entityTypes: air, type: 'date', nature: 'Historical characteristic', research: true, requiredFor: [], simulation: true, target: 'specs.availableOn' },
  // Aircraft — retired characteristics, accepted as archival evidence only.
  { key: 'minimumRunwayMeters', label: 'Minimum runway length (retired)', meaning: 'Retired: aircraft have no runway requirement in this model. Runway length is an installation characteristic. Older observations are kept as evidence.', entityTypes: air, type: 'number', unit: 'm', units: metres, minimum: 0, maximum: 5000, nature: 'Historical characteristic', research: false, requiredFor: [], simulation: false, retired: true },
  { key: 'reconnaissanceRangeKm', label: 'Reconnaissance range (retired)', meaning: 'Retired: reconnaissance missions use the standard range and combat radius. Older observations are kept as evidence.', entityTypes: air, type: 'number', unit: 'km', units: kilometres, minimum: 0, maximum: 10000, nature: 'Historical characteristic', research: false, requiredFor: [], simulation: false, retired: true },
  // Aircraft — gameplay rules.
  { key: 'reserveMinutes', label: 'Fuel reserve', meaning: 'Required fuel reserve on return. Gameplay rule set by the administrator.', entityTypes: air, type: 'number', unit: 'min', minimum: 0, maximum: 600, nature: 'Gameplay rule', research: false, requiredFor: [], simulation: true },
  { key: 'availabilityPercent', label: 'Aircraft availability assumption', meaning: 'Share of present aircraft assumed operational. Gameplay rule.', entityTypes: air, type: 'number', unit: '%', minimum: 0, maximum: 100, nature: 'Gameplay rule', research: false, requiredFor: [], simulation: false },

  // Ship classes — historical characteristics.
  { key: 'category', label: 'Hull category', meaning: 'Hull classification such as BB, CV, CA, CL, DD, SS, AV, AO. Equipment: equipment category.', entityTypes: [...ship, 'equipment'], type: 'text', nature: 'Historical characteristic', research: true, requiredFor: [], simulation: false, target: 'specs.category' },
  { key: 'standardTonnes', label: 'Standard displacement', meaning: 'Standard displacement in its historical (Washington Treaty) definition: fully manned and equipped, without fuel and reserve feed water. Give other loadings only in notes.', entityTypes: ship, type: 'number', unit: 't', units: tonnes, minimum: 0, maximum: 100000, nature: 'Historical characteristic', research: true, requiredFor: [], simulation: false, target: 'specs.standardTonnes' },
  { key: 'fuelCapacityTonnes', label: 'Fuel capacity', meaning: 'Propulsion fuel (bunker) capacity at full load. Not tanker cargo and not aviation fuel.', entityTypes: ship, type: 'number', unit: 't', units: tonnes, minimum: 0, maximum: 20000, nature: 'Historical characteristic', research: true, requiredFor: ['Fuel consumption'], simulation: true, target: 'specs.fuelCapacityTonnes' },
  { key: 'enduranceNmi', label: 'Cruising endurance', meaning: 'Documented range at the speed given in conditions.speedKnots. Evidence; several observations help build the fuel curve.', entityTypes: ship, type: 'number', unit: 'nmi', units: { nmi: 1, km: 1 / 1.852 }, minimum: 0, maximum: 50000, nature: 'Historical characteristic', research: true, requiredFor: [], simulation: false },
  { key: 'fuelConsumptionTonnesPerHour', label: 'Fuel consumption at speed', meaning: 'Fuel burned per hour at conditions.speedKnots. Several observations form the fuel curve used by naval movement.', entityTypes: ship, type: 'number', unit: 't/h', units: { 't/h': 1, 't/day': 1 / 24 }, minimum: 0, maximum: 100, nature: 'Historical characteristic', research: true, requiredFor: ['Fuel consumption'], simulation: true, curve: { x: 'speedKnots', target: 'specs.fuelProfile', y: 'tonnesPerHour' } },
  { key: 'aircraftCapacity', label: 'Aircraft capacity', meaning: 'Aircraft normally embarked (ship) or accommodated (installation). For ships, conventional aircraft only: seaplanes are seaplaneCapacity.', entityTypes: [...ship, 'installation'], type: 'integer', unit: 'aircraft', minimum: 0, maximum: 500, nature: 'Historical characteristic', research: true, requiredFor: ['Airfield and carrier operations'], simulation: true, target: 'specs.aircraftCapacity' },
  { key: 'cargoTonnes', label: 'Cargo capacity', meaning: 'Cargo mass capacity. Independent of cargo volume; troops are troopCapacity.', entityTypes: ship, type: 'number', unit: 't', units: tonnes, minimum: 0, maximum: 100000, nature: 'Historical characteristic', research: true, requiredFor: [], simulation: false, target: 'specs.cargoTonnes' },
  { key: 'lengthOverallMeters', label: 'Length overall', meaning: 'Length overall.', entityTypes: ship, type: 'number', unit: 'm', units: metres, minimum: 0, maximum: 500, nature: 'Historical characteristic', research: true, requiredFor: [], simulation: false, target: 'specs.lengthOverallMeters' },
  { key: 'seaplaneCapacity', label: 'Seaplane capacity', meaning: 'Seaplanes carried. Independent of aircraftCapacity and of carrierCapable.', entityTypes: ship, type: 'integer', unit: 'aircraft', minimum: 0, maximum: 100, nature: 'Historical characteristic', research: true, requiredFor: [], simulation: false, target: 'specs.seaplaneCapacity' },
  { key: 'aviationFuelCapacityLitres', label: 'Aviation fuel capacity', meaning: 'Aviation fuel stowage for embarked aircraft. Not propulsion fuel. A capacity, not the current inventory.', entityTypes: ship, type: 'number', unit: 'L', units: litres, minimum: 0, maximum: 5000000, nature: 'Historical characteristic', research: true, requiredFor: [], simulation: false, target: 'specs.aviationFuelCapacityLitres' },
  { key: 'troopCapacity', label: 'Troop capacity', meaning: 'Troops carried, excluding the ship\'s own crew.', entityTypes: ship, type: 'integer', unit: 'persons', minimum: 0, maximum: 20000, nature: 'Historical characteristic', research: true, requiredFor: [], simulation: false, target: 'specs.troopCapacity' },
  { key: 'cargoVolumeM3', label: 'Cargo volume', meaning: 'Cargo volume capacity. Independent of cargo mass.', entityTypes: ship, type: 'number', unit: 'm3', units: { m3: 1, 'cu ft': 0.028316846592 }, minimum: 0, maximum: 200000, nature: 'Historical characteristic', research: true, requiredFor: [], simulation: false, target: 'specs.cargoVolumeM3' },
  { key: 'tankerCapacityTonnes', label: 'Tanker capacity', meaning: 'Transferable fuel cargo (oilers and tankers). Not propulsion fuel. A capacity, not the current inventory.', entityTypes: ship, type: 'number', unit: 't', units: tonnes, minimum: 0, maximum: 100000, nature: 'Historical characteristic', research: true, requiredFor: [], simulation: false, target: 'specs.tankerCapacityTonnes' },
  { key: 'commissioningDate', label: 'Commissioning date', meaning: 'Class: commissioning date of the first vessel of the class. Individual ships may override it in the scenario.', entityTypes: ship, type: 'date', nature: 'Historical characteristic', research: true, requiredFor: [], simulation: false, target: 'specs.commissioningDate' },
  { key: 'armor', label: 'Armor', meaning: 'Belt and deck armor, as text.', entityTypes: ship, type: 'text', nature: 'Historical characteristic', research: true, requiredFor: [], simulation: false, target: 'specs.armor' },
  { key: 'sensors', label: 'Sensors', meaning: 'Radar and sonar fitted at the date, as text.', entityTypes: ship, type: 'text', nature: 'Historical characteristic', research: true, requiredFor: [], simulation: false, target: 'specs.sensors' },
  // Ship classes — retired characteristics, accepted as archival evidence only.
  { key: 'fullLoadTonnes', label: 'Full load displacement (retired)', meaning: 'Retired: standard displacement is sufficient. Older observations are kept as evidence.', entityTypes: ship, type: 'number', unit: 't', units: tonnes, minimum: 0, maximum: 100000, nature: 'Historical characteristic', research: false, requiredFor: [], simulation: false, retired: true },
  { key: 'fuelType', label: 'Fuel type (retired)', meaning: 'Retired: naval propulsion uses one unified ship fuel resource. Older observations are kept as evidence.', entityTypes: ship, type: 'enum', enum: ['Oil', 'Coal', 'Mixed', 'Diesel', 'Other'], nature: 'Historical characteristic', research: false, requiredFor: [], simulation: false, retired: true },
  // Ship classes — gameplay rules.
  { key: 'launchPerHour', label: 'Launch rate', meaning: 'Aircraft launched per hour. Gameplay rule abstracting deck or field handling.', entityTypes: [...ship, 'installation'], type: 'number', unit: 'aircraft/h', minimum: 0, maximum: 500, nature: 'Gameplay rule', research: false, requiredFor: [], simulation: true },
  { key: 'recoveryPerHour', label: 'Recovery rate', meaning: 'Aircraft recovered per hour. Gameplay rule.', entityTypes: [...ship, 'installation'], type: 'number', unit: 'aircraft/h', minimum: 0, maximum: 500, nature: 'Gameplay rule', research: false, requiredFor: [], simulation: true },

  // Ground formation templates.
  { key: 'echelon', label: 'Echelon', meaning: 'Formation level: Army, Division, Brigade, Regiment, Battalion, Group.', entityTypes: ['ground-formation'], type: 'text', nature: 'Historical characteristic', research: true, requiredFor: [], simulation: false, target: 'echelon' },
  { key: 'authorizedPersonnel', label: 'Authorized personnel', meaning: 'Table of organization strength.', entityTypes: ['ground-formation'], type: 'integer', unit: 'persons', minimum: 0, maximum: 2000000, nature: 'Historical characteristic', research: true, requiredFor: ['Statistics'], simulation: true, target: 'strength.authorized' },
  { key: 'authorizedEquipment', label: 'Authorized equipment', meaning: 'Authorized equipment of one type. Give the equipment catalog ID in conditions.equipmentId; one observation per equipment type.', entityTypes: ['ground-formation'], type: 'integer', unit: 'items', minimum: 0, maximum: 1000000, nature: 'Historical characteristic', research: true, requiredFor: [], simulation: true, target: 'equipment' },
  { key: 'roadMarchKmPerDay', label: 'Documented road march', meaning: 'Documented daily road march. Evidence for mobility rules; not applied directly.', entityTypes: ['ground-formation', 'mobility-category'], type: 'number', unit: 'km/day', units: { 'km/day': 1, 'mi/day': 1.609344 }, minimum: 0, maximum: 1000, nature: 'Historical characteristic', research: true, requiredFor: [], simulation: false },
  { key: 'roadSpeedKmh', label: 'Documented road speed', meaning: 'Documented march or convoy speed on roads. Evidence for mobility rules; not applied directly.', entityTypes: ['ground-formation', 'mobility-category', 'equipment'], type: 'number', unit: 'km/h', units: { 'km/h': 1, mph: 1.609344 }, minimum: 0, maximum: 200, nature: 'Historical characteristic', research: true, requiredFor: [], simulation: false },
  { key: 'offRoadSpeedKmh', label: 'Documented cross-country speed', meaning: 'Documented cross-country speed. Evidence only.', entityTypes: ['mobility-category', 'equipment'], type: 'number', unit: 'km/h', units: { 'km/h': 1, mph: 1.609344 }, minimum: 0, maximum: 200, nature: 'Historical characteristic', research: true, requiredFor: [], simulation: false },

  // Equipment.
  { key: 'massKg', label: 'Mass', meaning: 'Combat or travelling mass of one item.', entityTypes: ['equipment'], type: 'number', unit: 'kg', units: kilograms, minimum: 0, maximum: 500000, nature: 'Historical characteristic', research: true, requiredFor: [], simulation: false, target: 'massKg' },
  { key: 'calibreMm', label: 'Calibre', meaning: 'Gun calibre.', entityTypes: ['equipment'], type: 'number', unit: 'mm', units: { mm: 1, in: 25.4, cm: 10 }, minimum: 0, maximum: 1000, nature: 'Historical characteristic', research: true, requiredFor: [], simulation: false },
  { key: 'equipmentCrew', label: 'Crew', meaning: 'Crew or detachment per item.', entityTypes: ['equipment'], type: 'integer', unit: 'persons', minimum: 0, maximum: 100, nature: 'Historical characteristic', research: true, requiredFor: [], simulation: false },
  { key: 'traction', label: 'Traction', meaning: 'How the item moves.', entityTypes: ['equipment'], type: 'enum', enum: ['Tracked', 'Half-tracked', 'Wheeled', 'Towed', 'Animal-drawn', 'Pack', 'Man-portable', 'Other'], nature: 'Historical characteristic', research: true, requiredFor: [], simulation: false },
  { key: 'vehicleFuelLitresPer100Km', label: 'Vehicle fuel consumption', meaning: 'Road fuel consumption of one vehicle. Evidence for consumption rules; not applied directly.', entityTypes: ['equipment'], type: 'number', unit: 'L/100 km', units: { 'L/100 km': 1, 'km/L': -1 }, minimum: 0, maximum: 2000, nature: 'Historical characteristic', research: true, requiredFor: [], simulation: false, note: 'km/L is accepted and converted as 100 / value.' },
  { key: 'vehicleFuelCapacityLitres', label: 'Vehicle fuel capacity', meaning: 'Fuel tank capacity of one vehicle.', entityTypes: ['equipment'], type: 'number', unit: 'L', units: litres, minimum: 0, maximum: 5000, nature: 'Historical characteristic', research: true, requiredFor: [], simulation: false },
  { key: 'vehicleRangeKm', label: 'Vehicle road range', meaning: 'Road range of one vehicle on internal fuel.', entityTypes: ['equipment'], type: 'number', unit: 'km', units: kilometres, minimum: 0, maximum: 5000, nature: 'Historical characteristic', research: true, requiredFor: [], simulation: false },

  // Installations.
  { key: 'runwayMeters', label: 'Runway length', meaning: 'Longest usable runway or landing strip at the date.', entityTypes: ['installation'], type: 'number', unit: 'm', units: metres, minimum: 0, maximum: 5000, nature: 'Historical characteristic', research: true, requiredFor: ['Airfield and carrier operations'], simulation: true, target: 'capability.runwayMeters' },
  { key: 'runwayWidthMeters', label: 'Runway width', meaning: 'Width of the longest runway. Evidence only.', entityTypes: ['installation'], type: 'number', unit: 'm', units: metres, minimum: 0, maximum: 1000, nature: 'Historical characteristic', research: true, requiredFor: [], simulation: false },
  { key: 'runwaySurface', label: 'Runway surface', meaning: 'Surface of the main runway, e.g. grass, gravel, concrete.', entityTypes: ['installation'], type: 'text', nature: 'Historical characteristic', research: true, requiredFor: [], simulation: true, target: 'capability.runwaySurface' },
  { key: 'berths', label: 'Berths', meaning: 'Ship berths at a port.', entityTypes: ['installation'], type: 'integer', unit: 'berths', minimum: 0, maximum: 1000, nature: 'Historical characteristic', research: true, requiredFor: [], simulation: false, target: 'capability.berths' },
  { key: 'storageTonnes', label: 'Storage capacity', meaning: 'Fuel or supply storage capacity. Name the resource in conditions.resourceId.', entityTypes: ['installation'], type: 'number', unit: 't', units: tonnes, minimum: 0, maximum: 10000000, nature: 'Historical characteristic', research: true, requiredFor: [], simulation: false },

  // Resources and consumption.
  { key: 'perCapitaKgPerDay', label: 'Daily requirement per person', meaning: 'Documented daily ration or supply requirement per person. Evidence for consumption rules.', entityTypes: ['resource'], type: 'number', unit: 'kg/person/day', units: { 'kg/person/day': 1, 'lb/person/day': 0.45359237 }, minimum: 0, maximum: 100, nature: 'Historical characteristic', research: true, requiredFor: [], simulation: false },
  { key: 'perAnimalKgPerDay', label: 'Daily forage per animal', meaning: 'Documented daily forage per animal.', entityTypes: ['resource'], type: 'number', unit: 'kg/animal/day', units: { 'kg/animal/day': 1, 'lb/animal/day': 0.45359237 }, minimum: 0, maximum: 100, nature: 'Historical characteristic', research: true, requiredFor: [], simulation: false },
  { key: 'densityKgPerLitre', label: 'Density', meaning: 'Density of a liquid resource. Evidence only; the simulation never converts mass into volume.', entityTypes: ['resource'], type: 'number', unit: 'kg/L', minimum: 0, maximum: 5, nature: 'Historical characteristic', research: true, requiredFor: [], simulation: false },
  { key: 'formationTonnesPerDay', label: 'Formation supply requirement', meaning: 'Documented daily supply requirement for a formation template (conditions.formationId) and activity (conditions.activity).', entityTypes: ['resource', 'ground-formation'], type: 'number', unit: 't/day', units: { 't/day': 1, 'long ton/day': 1.0160469088, 'short ton/day': 0.90718474 }, minimum: 0, maximum: 100000, nature: 'Historical characteristic', research: true, requiredFor: [], simulation: false },

  // Mobility profile rules (configured in Gameplay configuration, never researched).
  { key: 'roadMetersPerHour', label: 'Road movement rate', meaning: 'Planning rate on roads. Gameplay rule derived from documented evidence.', entityTypes: ['mobility-category'], type: 'number', unit: 'm/h', minimum: 0, maximum: 200000, nature: 'Gameplay rule', research: false, requiredFor: ['Ground movement'], simulation: true },
  { key: 'offRoadMetersPerHour', label: 'Off-road movement rate', meaning: 'Planning rate off roads. Gameplay rule.', entityTypes: ['mobility-category'], type: 'number', unit: 'm/h', minimum: 0, maximum: 200000, nature: 'Gameplay rule', research: false, requiredFor: ['Ground movement'], simulation: true },
  { key: 'terrainModifiers', label: 'Terrain modifiers', meaning: 'Speed multipliers by land cover. Gameplay rule.', entityTypes: ['mobility-category'], type: 'number', minimum: 0, maximum: 10, nature: 'Gameplay rule', research: false, requiredFor: ['Ground movement'], simulation: true },
  { key: 'dutyCycle', label: 'Movement duty cycle', meaning: 'Share of each day spent moving. Gameplay rule.', entityTypes: ['mobility-category'], type: 'number', minimum: 0, maximum: 1, nature: 'Gameplay rule', research: false, requiredFor: [], simulation: true },
  { key: 'railwayMetersPerHour', label: 'Railway rate', meaning: 'Railway transport rate. Gameplay rule.', entityTypes: ['mobility-category'], type: 'number', unit: 'm/h', minimum: 0, maximum: 200000, nature: 'Gameplay rule', research: false, requiredFor: ['Railway transportation'], simulation: true },
  { key: 'loadingSeconds', label: 'Loading and unloading delays', meaning: 'Railway loading and unloading delays. Gameplay rule.', entityTypes: ['mobility-category'], type: 'number', unit: 's', minimum: 0, maximum: 1000000, nature: 'Gameplay rule', research: false, requiredFor: ['Railway transportation'], simulation: true },
  { key: 'consumptionRules', label: 'Consumption rules', meaning: 'Per-hour and per-kilometre consumption by activity on templates and entities. Gameplay rule.', entityTypes: ['resource', 'ground-formation'], type: 'number', minimum: 0, nature: 'Gameplay rule', research: false, requiredFor: ['Supply consumption'], simulation: true },
];

/** Entity types each simulation use concerns, so shared characteristics report only the relevant requirements. */
export const useEntityTypes: Record<SimulationUse, CatalogEntityType[]> = {
  'Ground movement': ['mobility-category', 'ground-formation'], 'Railway transportation': ['mobility-category'], 'Naval movement': ['ship-class'],
  'Fuel consumption': ['aircraft', 'ship-class', 'equipment', 'resource'], 'Air mission planning': ['aircraft'],
  'Airfield and carrier operations': ['aircraft', 'ship-class', 'installation'], 'Supply consumption': ['resource', 'ground-formation'],
  Statistics: ['ground-formation', 'equipment'],
};
export const requiredForType = (item: Characteristic, type?: CatalogEntityType) =>
  type ? item.requiredFor.filter((use) => useEntityTypes[use].includes(type)) : item.requiredFor;
export const characteristicByKey = new Map(characteristics.map((item) => [item.key, item]));
export const characteristicsFor = (type: CatalogEntityType) => characteristics.filter((item) => item.entityTypes.includes(type));
export const researchCharacteristicsFor = (type: CatalogEntityType) => characteristicsFor(type).filter((item) => item.research);

/** Convert a value into the characteristic's canonical unit. Undefined means the unit is not accepted. */
export function toCanonical(item: Characteristic, value: number, unit: string | undefined): number | undefined {
  if (!item.unit || unit === item.unit) return value;
  if (unit === undefined) return undefined;
  const factor = item.units?.[unit];
  if (factor === undefined) return undefined;
  if (factor === -1) return value === 0 ? undefined : 100 / value;
  return value * factor;
}
