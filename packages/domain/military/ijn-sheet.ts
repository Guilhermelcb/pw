import { addOobAirbases } from './oob-airbases.js';
import { oobCount } from './oob-sheet.js';
import { applyOffset, type Location } from './positions.js';
import { militaryRecordSchema, type MilitaryRecord } from './schema.js';

type Snapshot = { url: string; modifiedAt: string; tabs: { id: number; title: string; values: (string | null)[][] }[] };
type Place = { coordinates: Location; gazetteerName: string; source?: string; precision?: string };
type Evidence = { sheet: string; sheetId: number; row: number; column: number; cells: (string | null)[] };
const clean = (value?: string | null) => value?.trim() ?? '';
const key = (value: string) => value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const ports: Record<string, string> = { takau: 'Takao', camrahn: 'Cam Ranh Bay', 'marshal-islands': 'Marshall Islands' };
const compass = [['n', 'north'], ['ne', 'northeast'], ['e', 'east'], ['se', 'southeast'],
  ['s', 'south'], ['sw', 'southwest'], ['w', 'west'], ['nw', 'northwest']];

export function convertIjnWorkbook(snapshot: Snapshot, factionId: string, places: Record<string, Place>, equipmentIds: Record<string, string>,
  fleetLocations: Record<number, string>) {
  const records: MilitaryRecord[] = [];
  const ships = new Map<string, { name: string; type: string; className: string; parentId: string; location: string; rows: Evidence[]; assignments: string[] }>();
  const assignments: { vessel: string; parents: string[] }[] = [];
  const positionedFormations = new Map<string, string>();
  const root = 'japan-ijn';
  const base = { factionId, source: snapshot.url, createdAt: snapshot.modifiedAt, updatedAt: snapshot.modifiedAt,
    revision: root + ':source', lastAction: 'import' };
  const ref = (tab: Snapshot['tabs'][number], row: number, column: number, width = 1): Evidence =>
    ({ sheet: tab.title, sheetId: tab.id, row: row + 1, column: column + 1, cells: tab.values[row].slice(column, column + width) });
  const add = (record: Record<string, unknown>) => records.push(militaryRecordSchema.parse({ ...base, sourceId: record.id, ...record }));
  const command = (id: string, name: string, parentId?: string, rows: Evidence[] = []) => {
    add({ kind: 'command', id, name, parentId, classification: 'Navy command', additional: { sourceRows: rows } });
    return id;
  };
  const findPlace = (name: string) => places[ports[key(name)] ?? name] ??
    Object.entries(places).find(([label]) => key(label) === key(name))?.[1];
  function locate(name: string): Place | undefined {
    const direct = findPlace(name);
    if (direct) return direct;
    const match = /^(\d+)(?:\s*[-–]\s*(\d+))?\s*nm\s+([a-z-]+)\s+of\s+(.+)$/i.exec(name);
    if (!match) return;
    const anchor = findPlace(match[4]);
    const direction = compass.findIndex((labels) => labels.includes(match[3].toLowerCase().replaceAll('-', '')));
    const low = Number(match[1]), high = Number(match[2] ?? match[1]);
    if (!anchor || direction < 0 || high < low) return;
    const metres = ((low + high) / 2) * 1852;
    const radians = direction * Math.PI / 4;
    return { coordinates: applyOffset(anchor.coordinates, Math.sin(radians) * metres, Math.cos(radians) * metres),
      source: anchor.source, gazetteerName: anchor.gazetteerName, precision: 'Estimated nautical-mile offset from reference point' };
  }
  function formation(id: string, name: string, parentId: string, rows: Evidence[], explicit = '') {
    const location = explicit || positionedFormations.get(parentId);
    const place = explicit ? findPlace(explicit) : undefined;
    if (!location || (explicit && !place)) return command(id, name, parentId, rows);
    positionedFormations.set(id, location);
    const position = place ? { mode: 'independent', coordinates: place.coordinates } : { mode: 'formation-relative', formationId: parentId };
    add({ id, name, parentId, kind: 'naval', position, additional: { sourceRows: rows,
      assumedLocation: { label: location, inherited: !explicit }, locationReview: { originalLocation: explicit, source: place?.source } } });
    return id;
  }
  function entity(draft: Record<string, unknown> & { kind: string; name: string; id: string; parentId: string }, rows: Evidence[], location: string, extra = {}) {
    const place = locate(location);
    const inherited = !location && draft.kind === 'ship' ? positionedFormations.get(draft.parentId) : undefined;
    const provenance = { ...extra, sourceRows: rows, assumedLocation: { label: location || inherited || '', inherited: !!inherited },
      locationReview: { originalLocation: location, gazetteerName: place?.gazetteerName, source: place?.source, precision: place?.precision } };
    if (place) add({ ...draft, position: { mode: 'independent', coordinates: place.coordinates }, additional: provenance });
    else if (inherited) add({ ...draft, position: { mode: 'formation-relative', formationId: draft.parentId }, additional: provenance });
    else add({ id: draft.id, name: draft.name, parentId: draft.parentId, kind: 'command',
      classification: 'Unplaced ' + draft.kind + ' — import review',
      additional: { ...provenance, pendingEntity: { ...base, ...draft, sourceId: draft.id } } });
  }
  command(root, 'Imperial Japanese Navy');
  function vessel(raw: string, className: string, parentId: string, row: Evidence, location = '') {
    const match = /^(CV[LES]?|AV|BB|CA|CL|DD|SSM?|AS|PC|AO|AE|TB|DE)\s+(.+)$/i.exec(raw);
    const name = (match?.[2] ?? raw).replace(/\s*(?:\[FF\]|\(FF?\))\s*$/i, '').trim();
    const type = match?.[1].toUpperCase() ?? (/^(?:I|RO)-\d+$/i.test(name) ? 'SS' : '');
    if (!type) return;
    const id = key(name).replace(/^(ro|i)-0+/, '$1-');
    const existing = ships.get(id);
    if (existing) {
      existing.rows.push(row);
      if (!existing.assignments.includes(parentId)) existing.assignments.push(parentId);
      if (location) { existing.location = location; existing.parentId = parentId; }
      if (!existing.className) existing.className = className;
    } else ships.set(id, { name, type, className, parentId, location, rows: [row], assignments: [parentId] });
  }
  const fleets = [1778502222, 2074038804, 799854222, 651074615, 1434120034];
  for (const tab of snapshot.tabs.filter((entry) => fleets.includes(entry.id))) {
    const fleet = formation(root + ':fleet:' + tab.id, tab.title.trim(), root, [ref(tab, 0, 0), ref(tab, 1, 0)], fleetLocations[tab.id]);
    for (let col = 4; col < tab.values[1].length; col += 2) {
      const heading = clean(tab.values[1][col]);
      if (!heading) continue;
      let group = formation(fleet + ':' + col, heading, fleet, [ref(tab, 1, col, 2)]);
      let division = group;
      for (let row = 2; row < tab.values.length; row++) {
        const value = clean(tab.values[row][col]);
        if (value === 'Assigned Ground Forces') break;
        if (/^\d+\.\s.*(?:Division|Divison|Div\.|Squadron|Desron|Subron)/i.test(value)) {
          if (/Division|Divison|Div\./i.test(value)) division = formation(fleet + ':' + col + ':' + row, value, group, [ref(tab, row, col, 2)]);
          else division = group = formation(fleet + ':' + col + ':' + row, value, fleet, [ref(tab, row, col, 2)]);
        } else vessel(value, clean(tab.values[row][col + 1]), division, ref(tab, row, col, 2));
      }
    }
  }

  const submarines = snapshot.tabs.find((tab) => tab.id === 1126326545)!;
  const subFleet = command(root + ':submarines', '6th Fleet', root, [ref(submarines, 0, 0)]);
  const divisions = new Map<string, string>();
  for (let row = 3; row < submarines.values.length; row++) {
    const cells = submarines.values[row], division = clean(cells[4]);
    if (division && !divisions.has(division))
      divisions.set(division, command(subFleet + ':' + key(division), division, subFleet));
    vessel(clean(cells[0]), '', divisions.get(division) ?? subFleet, ref(submarines, row, 0, 7), clean(cells[6]));
  }
  const roster = snapshot.tabs.find((tab) => tab.id === 1608225301)!;
  const homeHq = root + ':fleet:1778502222';
  const firstFleet = root + ':fleet:799854222';
  const rosterAssignments = new Set<string>();
  for (let row = 2; row < roster.values.length; row++) {
    if (row === 23 || row === 24) continue; // Class and armament reference rows.
    for (let col = 0; col < (row < 23 ? 16 : 15); col++) {
      const name = clean(roster.values[row][col]);
      if (!name || /^\d+x\s/i.test(name)) continue;
      if (row < 23 && ![0, 1, 2, 3, 4, 5, 6, 15].includes(col)) continue;
      const type = clean(roster.values[1][col]).split('/')[0];
      const className = row > 24 ? clean(roster.values[23][col]).replace(/-class$/i, '') : '';
      const canonical = name.replace(/\s*\(Ryuho\)$/i, '');
      const existing = ships.get(key(canonical.replace(/^(?:DD|TB)\s+/i, '')));
      const evidence = ref(roster, row, col);
      if (existing) { existing.rows.push(evidence); if (!existing.className) existing.className = className; }
      else {
        const id = key(canonical.replace(/^(?:DD|TB)\s+/i, ''));
        vessel(row > 24 ? name : type + ' ' + canonical, className, id === 'kunikawa-maru' ? firstFleet : homeHq, evidence);
        rosterAssignments.add(id);
      }
    }
  }

  const classes = new Set<string>();
  const fuel = new Map<string, { raw: string; capacity: number; knots: number; tonnesPerHour: number }>();
  const fuelTab = snapshot.tabs.find((tab) => tab.id === 0)!;
  for (const row of fuelTab.values.slice(2)) for (let col = 0; col < 16; col += 2) {
    const raw = clean(row[col + 1]), match = /^([\d,]+)\s*t\s*[,/]\s*([\d,]+)\s*nmi\s*@\s*(\d+)\s*(?:kts|knots)$/i.exec(raw);
    if (!match) continue;
    const capacity = oobCount(match[1]), miles = oobCount(match[2]), knots = Number(match[3]);
    if (capacity && miles && knots)
      fuel.set(key(clean(row[col]).replace(/^\d+x\s+/i, '')), { raw, capacity, knots, tonnesPerHour: capacity * knots / miles });
  }
  for (const [id, ship] of ships) {
    const templateId = ship.className ? root + ':class:' + ship.type.toLowerCase() + ':' + key(ship.className) : undefined;
    if (templateId && !classes.has(templateId)) {
      classes.add(templateId);
      add({ id: templateId, kind: 'ship-class', name: ship.className, specs: { category: ship.type,
        ...(/^CV[LE]?$/.test(ship.type) ? { carrierCapable: true } : {}) } });
    }
    if (ship.assignments.length > 1) assignments.push({ vessel: ship.name, parents: ship.assignments });
    const range = fuel.get(id);
    const hqFallback = !ship.location && !positionedFormations.has(ship.parentId);
    const location = hqFallback ? positionedFormations.get(homeHq) ?? '' : ship.location;
    entity({ id: root + ':ship:' + id, kind: 'ship', name: ship.name, classification: ship.type, templateId, parentId: ship.parentId,
      overrides: range ? { fuelCapacityTonnes: range.capacity } : {} }, ship.rows, location,
    { reportedFuelRange: range, sourceAssignments: rosterAssignments.has(id) ? [] : ship.assignments,
      ...(rosterAssignments.has(id) ? { ownerFleetAssignment: ship.parentId } : {}),
      ...(hqFallback ? { placeBasis: 'Home HQ reference for a blank deployment' } : {}) });
  }

  const landing = snapshot.tabs.find((tab) => tab.id === 453696266)!;
  const snlf = command(root + ':landing', 'Special Naval Landing Forces and garrisons', root);
  const landingPlaces = ['Hankow', 'Kure', 'Maizuru', 'Sasebo', 'Yokosuka', 'Shanghai', 'Takao', 'Palau', 'Truk',
    'Saipan', 'Kwajalein', 'Jailut', 'Maloelap', 'Wotje', 'Ominato', 'Camrahn', 'Yangtze'];
  for (let row = 2; row < landing.values.length; row++) {
    const cells = landing.values[row], name = clean(cells[0]);
    if (!name || name === 'Garrisons') continue;
    const location = clean(cells[9]) || landingPlaces.find((label) => name.split(/\s+/).includes(label)) || '';
    const equipment = ([['Artillery', 2], ['Vehicles', 4], ['Armor', 6]] as const).flatMap(([category, column]) => {
      const quantity = oobCount(cells[column]), templateId = equipmentIds[category];
      return quantity === undefined || !templateId ? [] : [{ templateId, quantity }];
    });
    entity({ id: snlf + ':' + (row + 1), name, kind: 'ground', parentId: snlf,
      strength: { basis: 'Direct', present: oobCount(cells[1]) }, equipment, notes: clean(cells[8]) }, [ref(landing, row, 0, 10)], location,
    { placeBasis: clean(cells[9]) ? 'Workbook assignment' : 'Reference locality in unit name' });
  }

  const aircraftTypes = new Set<string>(), airStart = records.length;
  for (const tab of snapshot.tabs.filter((entry) => [1358179159, 520007561].includes(entry.id))) {
    const parentId = command(root + ':air:' + tab.id, tab.title, root);
    const home = tab.id === 1358179159;
    const columns = home ? [1, 2, 3, 4, 5] : Array.from({ length: Math.max(11, tab.values[0].length) - 6 }, (_, i) => i + 6);
    for (const col of columns) {
      const deployment = home ? '' : clean(tab.values[0][col]);
      const title = clean(tab.values[1][col]) || deployment;
      const group = title ? command(parentId + ':' + col, title, parentId,
        deployment ? [ref(tab, 0, col), ref(tab, 1, col)] : [ref(tab, 1, col)]) : parentId;
      for (let row = 2; row < (home ? tab.values.length : 9); row++) {
        const value = clean(tab.values[row]?.[col]);
        const firstCount = value.search(/\b\d+x\s/i);
        if (firstCount < 0) continue;
        const name = value.slice(0, firstCount).trim();
        if (!name) continue;
        const composition = new Map<string, number>();
        for (const match of value.slice(firstCount).matchAll(/\b(\d+)x\s+(.+?)(?=\s+\d+x\s|$)/gi)) {
          const type = match[2].replace(/\s+/g, ' ').trim();
          const templateId = root + ':aircraft:' + key(type);
          if (!aircraftTypes.has(templateId)) { aircraftTypes.add(templateId); add({ kind: 'aircraft-type', id: templateId, name: type }); }
          composition.set(templateId, (composition.get(templateId) ?? 0) + Number(match[1]));
        }
        const location = home ? ['Ominato', 'Kisarazu', 'Kure', 'Sasebo', 'Tateyama', 'Saeki', 'Yokosuka', 'Usa']
          .find((label) => name.toLowerCase().startsWith(label.toLowerCase() + ' ')) ?? '' : col === 6 ? 'Formosa' : deployment;
        entity({ id: parentId + ':unit:' + key(name), name, kind: 'air', parentId: group,
          aircraft: [...composition].map(([templateId, present]) => ({ templateId, present })),
          compositionComplete: composition.size > 0 }, [ref(tab, row, col)], location,
        { placeBasis: home ? 'Reference locality in unit name' : col === 6 ? 'Owner-directed Taiwan transport base' : 'Workbook deployment column' });
      }
    }
  }
  const withBases = addOobAirbases(records.slice(airStart), root);
  return { records: [...records.slice(0, airStart), ...withBases.records], assignments,
    shipCount: ships.size, snapshotTabs: snapshot.tabs.length };
}
