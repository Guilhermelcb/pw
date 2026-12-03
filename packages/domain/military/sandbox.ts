import { sandbox } from '../sandbox.js';
import { parseScenario } from '../model.js';
import { recordMetadata, type RecordKind } from './schema.js';
import { describeTransaction } from './journal.js';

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

export function formationSandbox() {
  const scenario = militarySandbox();
  const coordinate = (lon: number, lat: number) => ({ mode: 'independent', coordinates: [lon, lat] });
  const attached = (formationId: string, forward: number, starboard: number) =>
    ({ mode: 'formation-relative', frame: 'formation-local', formationId, offsetMeters: { forward, starboard } });
  const add = (kind: RecordKind, id: string, name: string, fields: object) =>
    ({ ...recordMetadata('create'), id, kind, name, factionId: 'lantern', ...fields });
  const records: unknown[] = scenario.military.records.map((item) => {
    if (item.id === 'survey-group') return { ...item, heading: 35 };
    if (item.id === 'sundial') return { ...item, parentId: 'lantern-corps' };
    if (item.id === 'petrel') return { ...item, position: attached('sounding-group', 1200, 300) };
    if (item.id === 'tanager-one') return { ...item, compositionComplete: true };
    if (item.id === 'kelp') return { ...item, operationalId: 'shoal-fleet', fuelTonnes: 26,
      inventories: [{ resource: 'Ship fuel', resourceId: 'ship-fuel', quantity: 22, unit: 't' }] };
    if (item.id === 'tanager-three') return { ...item, parentId: 'harbor-air-command' };
    if (item.id === 'tanager-two') return { ...item, parentId: 'harbor-air-command' };
    return item;
  });
  records.push(
    add('ground', 'lantern-army', 'Lantern Field Army', { parentId: 'island-command', echelon: 'Army', position: coordinate(124, 17) }),
    add('ground', 'lantern-corps', 'Lantern Survey Corps', { parentId: 'lantern-army', echelon: 'Corps', position: coordinate(124.2, 17.1) }),
    add('ground', 'far-post', 'Distant Survey Battalion', { parentId: 'morning', echelon: 'Battalion', position: coordinate(139, 22), strength: { basis: 'Direct', present: 180 } }),
    add('command', 'harbor-air-command', 'Harbor Air Group', { parentId: 'island-command', classification: 'Air group' }),
    add('naval', 'sounding-group', 'Sounding Group', { parentId: 'survey-group', echelon: 'Task group', headingOffset: 18, position: attached('survey-group', -1700, 2400) }),
    add('naval', 'shoal-fleet', 'Shoal Fleet', { parentId: 'coast-command', echelon: 'Fleet', heading: 275, position: coordinate(179.98, 18) }),
  );
  const next = parseScenario({ ...scenario, name: 'Fictional Western Pacific formation sandbox',
    military: { ...scenario.military, records, settings: { layouts: [
      { id: 'survey-coordinates', name: 'Survey positions', positions: [
        { label: 'A', forward: 800, starboard: -500 }, { label: 'B', forward: -600, starboard: 750 },
        { label: 'C', forward: 250, starboard: 2000 },
      ] },
    ] } }, description: 'Fictional hierarchy, reported strength, formations and journal examples.' });
  const event = describeTransaction({ records: [], capacityPolicy: 'Warn' }, next.military, {
    scenarioId: next.id, campaignDate: next.campaignDate, type: 'Create', summary: 'Create fictional formation sandbox',
  });
  return { ...next, journal: event ? [event] : [] };
}
