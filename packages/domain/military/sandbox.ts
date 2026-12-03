import { sandbox } from '../sandbox.js';
import { parseScenario } from '../model.js';
import { recordMetadata, type RecordKind } from './schema.js';

export function militarySandbox() {
  const working = sandbox();
  const record = (kind: RecordKind, id: string, name: string, fields: object = {}) =>
    ({ ...recordMetadata('create'), kind, id, name, ...fields });
  const at = (longitude: number, latitude: number) => ({ mode: 'independent', coordinates: [longitude, latitude] });
  const hosted = (hostId: string) => ({ mode: 'hosted', hostId });
  return parseScenario({
    ...working, name: 'Fictional Western Pacific military sandbox',
    description: 'Fictional demonstration records and illustrative characteristics for testing the editor.',
    military: { records: [
      record('faction', 'lantern', 'Lantern Islands', { shortName: 'LI', color: '#56b9ce' }),
      record('faction', 'cedar', 'Cedar Coast', { shortName: 'CC', color: '#e8a570' }),
      record('alliance', 'survey-pact', 'Survey Pact', { memberIds: ['lantern', 'cedar'] }),
      record('diplomacy', 'friendship', 'Survey agreement', { firstFactionId: 'lantern', secondFactionId: 'cedar', relation: 'Friendly' }),
      record('command', 'island-command', 'Island Command', { factionId: 'lantern', classification: 'Regional command' }),
      record('command', 'coast-command', 'Coast Command', { factionId: 'cedar', classification: 'Regional command' }),
      record('ship-class', 'kelp-class', 'Kelp class', { specs: { category: 'Carrier', carrierCapable: true, aircraftCapacity: 18 } }),
      record('ship-class', 'petrel-class', 'Petrel class', { specs: { category: 'Escort' } }),
      record('aircraft-type', 'tanager-type', 'Tanager', { specs: { variant: 'Survey variant', carrierCapable: true } }),
      record('equipment-type', 'hauler', 'Harbor utility truck', { unit: 'vehicles', category: 'Transport' }),
      record('capability-template', 'small-runway', 'Survey airfield', { capability: { category: 'Airfield', aviation: true, aircraftCapacity: 24 } }),
      record('ground', 'sundial', 'Sundial Division', { factionId: 'lantern', parentId: 'island-command', echelon: 'Division', position: at(124, 17), strength: { basis: 'Aggregate', authorized: 1000 } }),
      record('ground', 'morning', 'Morning Detachment', { factionId: 'lantern', parentId: 'sundial', echelon: 'Detachment', position: at(126, 16), equipment: [{ templateId: 'hauler', quantity: 6 }] }),
      record('naval', 'survey-group', 'Seaward Group', { factionId: 'lantern', parentId: 'island-command', echelon: 'Group', position: at(132, 18) }),
      record('ship', 'kelp', 'Kelp', { factionId: 'lantern', templateId: 'kelp-class', parentId: 'survey-group', position: { mode: 'formation-relative', formationId: 'survey-group' },
        inventories: [{ resource: 'General supplies', quantity: 10, unit: 'crates' }] }),
      record('ship', 'petrel', 'Petrel', { factionId: 'lantern', templateId: 'petrel-class', parentId: 'survey-group', position: { mode: 'formation-relative', formationId: 'survey-group', offsetMeters: { east: 1500, north: 500 } } }),
      record('installation', 'signal-field', 'Signal Field', { factionId: 'lantern', position: at(129, 15), capabilities: [{ category: 'Airfield', templateId: 'small-runway' }] }),
      record('installation', 'cedar-harbor', 'Cedar Harbor', { factionId: 'cedar', position: at(138, 19), capabilities: [{ category: 'Naval base' }, { category: 'Shipyard' }, { category: 'Supply depot' }] }),
      record('air', 'tanager-one', 'Tanager Flight One', { factionId: 'lantern', commandId: 'island-command', position: hosted('kelp'), aircraft: [{ templateId: 'tanager-type', quantity: 4 }] }),
      record('air', 'tanager-two', 'Tanager Flight Two', { factionId: 'lantern', position: hosted('signal-field'), presentAircraft: 6 }),
      record('air', 'tanager-three', 'Tanager Flight Three', { factionId: 'lantern', position: hosted('signal-field'), presentAircraft: 5 }),
    ] },
  });
}
