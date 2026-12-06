import { resourceActivities, statuses, type RecordKind } from '../../../../packages/domain/military/schema.js';

export const recordLabels: Record<RecordKind, string> = {
  faction: 'Faction', alliance: 'Alliance', diplomacy: 'Diplomatic relationship', command: 'Command',
  ground: 'Ground formation', naval: 'Naval formation', ship: 'Ship', air: 'Air squadron', installation: 'Installation',
  'ship-class': 'Ship class', 'aircraft-type': 'Aircraft type', 'equipment-type': 'Ground equipment',
  'ground-template': 'Ground composition', 'capability-template': 'Installation capability',
};
export type Field = { key: string; label: string; type?: 'text' | 'number' | 'date' | 'color' | 'boolean' | 'notes'; choices?: readonly string[]; refs?: readonly RecordKind[]; multiple?: boolean };
export const field = (key: string, label: string, type?: Field['type']): Field => ({ key, label, type });
export const ref = (key: string, label: string, ...refs: RecordKind[]): Field => ({ key, label, refs });
const num = (key: string, label: string) => field(key, label, 'number');
const faction = ref('factionId', 'Faction', 'faction');
const parents: RecordKind[] = ['command', 'ground', 'naval'];
const relationships = [faction, ref('parentId', 'Organizational parent', ...parents),
  ref('operationalId', 'Operational attachment', ...parents), ref('commandId', 'Command assignment', 'command')];
const entity = [
  num('independentMinZoom', 'Independent representation zoom'),
  { key: 'mapVisibility', label: 'Map visibility', choices: ['Automatic', 'Always visible', 'Hidden'] },
  field('designation', 'Designation'), field('classification', 'Classification'),
  { key: 'status', label: 'Status', choices: statuses }, num('readiness', 'Readiness (%)'), num('minZoom', 'Expansion zoom'), ...relationships];
const orientation = [num('heading', 'Absolute heading (° true)'), num('headingOffset', 'Relative heading (°)')];
const strength = [
  { key: 'strength.basis', label: 'Strength basis', choices: ['Direct', 'Aggregate'] },
  { key: 'strength.coverage', label: 'Modeled coverage', choices: ['Complete', 'Partial', 'Unknown'] },
  { key: 'strength.authority', label: 'Subtree strength authority', choices: ['Reported', 'Modeled'] },
  num('strength.authorized', 'Personnel authorized'), num('strength.present', 'Personnel present'), num('strength.reportedPresent', 'Reported subtree personnel'), num('strength.casualties', 'Casualties'),
];
const personnel = [field('veterancy', 'Veterancy'), num('fatigue', 'Fatigue (%)'), num('morale', 'Morale (%)')];
const shipSpecs = (prefix: string) => [
  field(prefix + '.category', 'Ship category'), num(prefix + '.standardTonnes', 'Standard displacement (t)'),
  num(prefix + '.lengthOverallMeters', 'Length overall (m)'), field(prefix + '.commissioningDate', 'Commissioning date', 'date'),
  num(prefix + '.maximumKnots', 'Maximum speed (kn)'), num(prefix + '.cruisingKnots', 'Cruising speed (kn)'),
  num(prefix + '.fuelCapacityTonnes', 'Propulsion fuel capacity (t)'), num(prefix + '.crew', 'Crew complement'),
  field(prefix + '.carrierCapable', 'Carrier capable (flight deck)', 'boolean'), num(prefix + '.aircraftCapacity', 'Aircraft capacity'),
  num(prefix + '.seaplaneCapacity', 'Seaplane capacity'), num(prefix + '.aviationFuelCapacityLitres', 'Aviation fuel capacity (L)'),
  num(prefix + '.troopCapacity', 'Troop capacity, excluding crew'), num(prefix + '.cargoTonnes', 'Cargo capacity (t)'),
  num(prefix + '.cargoVolumeM3', 'Cargo volume (m³)'), num(prefix + '.tankerCapacityTonnes', 'Tanker cargo fuel capacity (t)'),
  field(prefix + '.armor', 'Armor description'),
  field(prefix + '.sensors', 'Sensors'), field(prefix + '.armamentNotes', 'Armament notes', 'notes'),
  num(prefix + '.launchPerHour', 'Aircraft launch rate (per hour)'), num(prefix + '.recoveryPerHour', 'Aircraft recovery rate (per hour)'),
];
const capabilityFields = [
  field('category', 'Capability category'), field('aviation', 'Can host aircraft', 'boolean'), num('aircraftCapacity', 'Aircraft capacity'),
  num('runwayMeters', 'Runway length (m)'), num('berths', 'Berths'), num('capacity', 'Capacity'), field('unit', 'Capacity unit'),
  { key: 'status', label: 'Capability status', choices: statuses },
  field('runwaySurface', 'Runway surface'), { key: 'airfieldCondition', label: 'Airfield condition', choices: ['Operational', 'Damaged', 'Closed'] },
  field('conditionNote', 'Airfield condition note'), num('launchPerHour', 'Launch rate (aircraft per hour)'), num('recoveryPerHour', 'Recovery rate (aircraft per hour)'),
];
export const byKind: Record<RecordKind, Field[]> = {
  faction: [field('symbol', 'Abbreviation'), field('color', 'Faction color', 'color'), field('nationality', 'Nationality or identity'),
    field('flag', 'Flag URL'), field('description', 'Description', 'notes')],
  alliance: [{ ...ref('memberIds', 'Alliance members', 'faction'), multiple: true }, field('description', 'Description', 'notes')],
  diplomacy: [ref('firstFactionId', 'First faction', 'faction'), ref('secondFactionId', 'Second faction', 'faction'),
    { key: 'relation', label: 'Relationship', choices: ['Allied', 'Friendly', 'Neutral', 'Hostile', 'Unknown'] }],
  command: [field('classification', 'Command level'), ...relationships, field('playerAssignmentLabel', 'Player assignment note')],
  ground: [...entity, field('echelon', 'Echelon'), field('role', 'Role'), ...strength, ...personnel,
    field('mobility', 'Mobility'), field('mechanization', 'Mechanization'), field('movementProfile', 'Movement profile reference'), field('supply', 'Supply status'),
    field('mobilityProfileId', 'Mobility profile ID (overrides template)'),
    { key: 'movementRole', label: 'Movement role', choices: ['Automatic', 'Controller only', 'Controller and mover'] },
    ref('templateId', 'Ground composition template', 'ground-template')],
  naval: [...entity, field('echelon', 'Formation level'), ...orientation,
    num('aggregateMaximumKnots', 'Aggregate maximum speed (kn), abstract formations'), num('aggregateCruisingKnots', 'Aggregate cruising speed (kn), abstract formations')],
  ship: [...entity, ref('templateId', 'Ship class template', 'ship-class'), field('availableOn', 'Availability date', 'date'),
    ...orientation, num('crewPresent', 'Crew present'), num('damage', 'Damage (%)'),
    field('condition', 'Condition'), field('cargo', 'Cargo notes', 'notes'),
    num('speedRestriction.maximumKnots', 'Explicit speed restriction (kn)'), field('speedRestriction.reason', 'Speed restriction reason')],
  air: [...entity, field('echelon', 'Aviation level (air group, wing, squadron, flight)'), num('authorizedAircraft', 'Aircraft authorized'), num('presentAircraft', 'Aircraft present'),
    num('operationalAircraft', 'Aircraft operational'), num('damagedAircraft', 'Aircraft damaged'), num('pilots', 'Pilots'),
    field('compositionComplete', 'Composition complete', 'boolean'), ...personnel, field('payloads', 'Available payload notes', 'notes')],
  installation: [...entity, ref('controllerId', 'Current controller', 'faction'), num('damage', 'Damage (%)'),
    field('condition', 'Condition'), field('showOrigin', 'Show original GIS marker', 'boolean')],
  'ship-class': [faction, field('nationality', 'Nationality'), ...shipSpecs('specs')],
  'aircraft-type': [faction, field('nationality', 'Nationality'), field('specs.variant', 'Variant'),
    field('specs.manufacturer', 'Manufacturer'), field('specs.role', 'Role'), num('specs.crew', 'Crew'),
    num('specs.maximumKnots', 'Maximum speed (kn)'), num('specs.cruisingKnots', 'Cruising speed (kn)'),
    num('specs.ferryKm', 'Ferry range (km)'), num('specs.combatRadiusKm', 'Combat radius (km)'),
    num('specs.enduranceHours', 'Endurance (h)'), num('specs.payloadKg', 'Payload (kg)'),
    field('specs.armamentNotes', 'Armament notes', 'notes'), field('specs.carrierCapable', 'Carrier capable', 'boolean'), field('specs.seaplane', 'Seaplane (floatplane or flying boat)', 'boolean'),
    field('specs.availableOn', 'Availability date', 'date'),
    num('specs.fuelCapacityLitres', 'Internal fuel per aircraft (L)'),
    field('specs.externalFuelConfiguration', 'External fuel configuration'), num('specs.externalFuelCapacityLitres', 'External fuel per aircraft (L)'),
    num('specs.externalFuelRangeKm', 'Range with external fuel (km)'), num('specs.externalFuelCombatRadiusKm', 'Combat radius with external fuel (km)'),
    num('specs.passengerCapacity', 'Passengers, excluding crew'), num('specs.cargoCapacityKg', 'Cargo capacity (kg)'),
    field('specs.reconnaissanceNotes', 'Reconnaissance notes', 'notes')],
  'equipment-type': [faction, field('category', 'Equipment category'), field('unit', 'Inventory unit'), num('massKg', 'Mass (kg)')],
  'ground-template': [faction, field('echelon', 'Echelon'), ...strength, field('mobilityProfileId', 'Default mobility profile ID')],
  'capability-template': [faction, ...capabilityFields.map((entry) => ({ ...entry, key: 'capability.' + entry.key }))],
};
export const overrideFields = shipSpecs('overrides');
export const inventoryFields = [field('resource', 'Resource'), num('quantity', 'Quantity (empty = unknown)'), field('unit', 'Unit'),
  field('resourceId', 'Resource ID'), num('capacity', 'Capacity'), num('reserve', 'Reserve'), field('capacityException', 'Allow capacity exception', 'boolean'), field('source', 'Inventory source')];
const resourceChoices = ['ship-fuel', 'ground-fuel', 'aviation-fuel', 'general-supplies'];
export const capacityFields: Field[] = [{ key: 'resourceId', label: 'Resource ID', choices: resourceChoices }, field('unit', 'Unit (empty = base unit)'),
  num('capacity', 'Capacity'), num('reserve', 'Reserve')];
export const ruleFields: Field[] = [{ key: 'resourceId', label: 'Resource ID', choices: resourceChoices },
  { key: 'activity', label: 'Activity', choices: resourceActivities }, num('perHour', 'Per hour (base unit)'), num('perKm', 'Per km while moving (base unit)'),
  { key: 'modes', label: 'Movement modes (none = all except railway)', choices: ['road', 'off-road', 'railway', 'open-water', 'sea-lane', 'navigable-river'], multiple: true },
  { key: 'status', label: 'Value status', choices: ['Demonstration', 'Provisional', 'Approved'] }, field('note', 'Note')];
export const installationFields = [ref('templateId', 'Capability template', 'capability-template'), ...capabilityFields];
export const commonFields = [field('shortName', 'Short label'), field('source', 'Source'), field('sourceId', 'Source identifier'), field('notes', 'Notes', 'notes')];

export type Draft = Record<string, unknown>;
export function readPath(input: Draft, path: string): unknown {
  return path.split('.').reduce<unknown>((current, key) =>
    current && typeof current === 'object' && Object.hasOwn(current, key) ? (current as Draft)[key] : undefined, input);
}
export function writePath(input: Draft, path: string, value: unknown): Draft {
  const [first, ...remaining] = path.split('.');
  const next = { ...input };
  if (!remaining.length) {
    if (value === undefined) delete next[first];
    else next[first] = value;
  } else {
    const current = next[first];
    next[first] = writePath(typeof current === 'object' && current !== null ? current as Draft : {}, remaining.join('.'), value);
  }
  return next;
}
