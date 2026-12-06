import { convertOobSheets, oobAircraft, type OobIssue, type OobPlace, type OobTab } from './oob-sheet.js';
import type { OobAirbaseSite } from './oob-airbases.js';
import { applyOffset } from './positions.js';
import { militaryRecordSchema, type MilitaryRecord } from './schema.js';

type Sheet = { id: number; title: string; values: OobTab['values']; colors?: string[] };
type Workbook = { url: string; modifiedAt: string; tabs: Sheet[] };
type Point = [number, number];
type NavalPlace = { name: string; coordinates: Point; source?: string; offset?: Point };
type Placements = {
  places: Record<string, OobPlace>;
  airbases: Record<string, OobAirbaseSite>;
  naval: Record<string, NavalPlace>;
};

const namespace = 'united-states-1941';
const depth: Record<string, number> = { '073763': 0, '0b5394': 1, '3d85c6': 2, '6d9eeb': 4, '9fc5e8': 5, c9daf8: 6 };
const text = (value: unknown) => String(value ?? '').trim();

// Each block begins with a command title and a row of formation headings.
const navyBlocks = [
  { title: [1, 1], header: 2, end: 4, columns: [2, 4], anchor: 'Pearl Harbor' },
  { title: [1, 6], header: 2, end: 6, columns: [7, 8, 9], anchor: 'Pearl Harbor' },
  { title: [8, 1], header: 9, end: 13, columns: [2, 3], anchor: 'Pearl Harbor' },
  { title: [9, 6], header: 10, end: 13, columns: [7, 8, 9], anchor: 'Pearl Harbor' },
  { title: [15, 1], header: 16, end: 21, columns: [2, 3, 4], anchor: 'Pearl Harbor' },
  { title: [16, 6], header: 17, end: 18, columns: [7, 8], anchor: 'Pearl Harbor' },
  { title: [21, 6], header: 22, end: 23, columns: [7], anchor: 'Pearl Harbor' },
  { title: [24, 1], header: 25, end: 27, columns: [2, 3], anchor: 'Pearl Harbor' },
  { title: [25, 6], header: 26, end: 32, columns: [7, 8, 9, 10], anchor: 'Cavite' },
  { title: [36, 1], header: 37, end: 40, columns: [2, 4, 6], anchor: 'Pearl Harbor' },
];

export function convertUnitedStates(workbook: Workbook, placements: Placements) {
  const omittedRows: { sheet: string; row: number; unit: string; dateNote: string }[] = [];
  const roster = (title: string, branch: OobTab['branch'], locationOverrides: Record<number, string> = {}): OobTab => {
    const sheet = workbook.tabs.find((tab) => tab.title === title);
    if (!sheet?.colors) throw Error('Missing U.S. roster or hierarchy: ' + title);
    const colors = sheet.colors;
    let delayed: { level: number; note: string } | undefined;
    const values = sheet.values.map((row, index) => {
      const name = text(row[0]);
      if (index === 0 || !name) return row;
      const level = depth[colors[index]];
      if (level === undefined) throw Error('Unrecognized U.S. hierarchy color at ' + title + ' row ' + (index + 1));
      if (delayed && level <= delayed.level) delayed = undefined;
      const note = text(row[branch === 'army' ? 12 : 5]);
      if (/^\[.*\b(?:194[2-9]|195\d)\b.*\]$/.test(note)) delayed = { level, note };
      if (!delayed) return row;
      omittedRows.push({ sheet: title, row: index + 1, unit: name, dateNote: delayed.note });
      return [];
    });
    return { name: title, sheetId: sheet.id, branch, values, locationOverrides,
      hierarchy: values.map((row, index) => ({ row: index + 1, name: text(row[0]), color: colors[index] })) };
  };
  const rosterTabs = [
    roster('United States Army', 'army', { 75: '', 80: '', 94: '' }),
    roster('Air Forces', 'air'),
    roster('United States Navy Airforce', 'air', { 4: 'NAS San Diego', 5: 'NAS Pearl Harbor' }),
  ];
  const landAndAir = convertOobSheets({ namespace, source: workbook.url, capturedAt: workbook.modifiedAt,
    factionName: 'United States', factionColor: '#659677', hierarchyDepths: depth, inheritedSpacingMeters: 250,
    tabs: rosterTabs, places: placements.places, airbases: { sites: placements.airbases } });
  const faction = landAndAir.records.find((record) => record.kind === 'faction')!;
  const navy = workbook.tabs.find((tab) => tab.title === 'United States Navy');
  if (!navy) throw Error('Missing United States Navy tab.');
  const records: MilitaryRecord[] = landAndAir.records.map((record) => ({
    ...record, sourceId: record.sourceId ? namespace + ':' + record.sourceId : undefined,
  }));
  const add = (record: unknown) => records.push(militaryRecordSchema.parse(record));
  const issues: OobIssue[] = [...landAndAir.issues];
  const at = (row: number, column: number) => text(navy.values[row - 1]?.[column - 1]);
  const sourceRow = (row: number, column: number) => ({
    sheet: navy.title, sheetId: navy.id, row, column, cells: { Unit: navy.values[row - 1]?.[column - 1] ?? null },
  });
  const cellId = (row: number, column: number) => namespace + ':' + navy.id + ':row:' + row + ':column:' + column;
  const metadata = { factionId: faction.id, source: workbook.url, createdAt: workbook.modifiedAt,
    updatedAt: workbook.modifiedAt, revision: namespace + ':source', lastAction: 'import' };
  const getPosition = (place: NavalPlace) => ({ mode: 'independent',
    coordinates: place.offset ? applyOffset(place.coordinates, ...place.offset) : place.coordinates });
  const locationReview = (place: NavalPlace) => ({ gazetteerName: place.name, source: place.source,
    precision: 'Representative opening scenario anchor', verifiedHistoricalPosition: false });
  const root = namespace + ':navy';
  add({ ...metadata, id: root, kind: 'command', name: navy.title });

  const coveredCells = new Set<string>();
  function capture(row: number, column: number) {
    coveredCells.add(cellId(row, column));
    return sourceRow(row, column);
  }
  for (const block of navyBlocks) {
    const [titleRow, titleCol] = block.title;
    const groupId = cellId(titleRow, titleCol);
    const commander = at(block.header, titleCol);
    const sourceRows = [capture(titleRow, titleCol)];
    if (commander) sourceRows.push(capture(block.header, titleCol));
    add({ ...metadata, id: groupId, sourceId: groupId, kind: 'command', name: at(titleRow, titleCol), parentId: root,
      notes: commander ? 'Commander as entered in the source: ' + commander : undefined, additional: { sourceRows } });
    for (const column of block.columns) {
      const formationId = cellId(block.header, column);
      const name = at(block.header, column);
      const anchor = placements.naval[name] ?? placements.naval[block.anchor];
      add({ ...metadata, id: formationId, sourceId: formationId, kind: 'naval', name, parentId: groupId,
        position: getPosition(anchor), additional: { sourceRows: [capture(block.header, column)], locationReview: locationReview(anchor) } });
      // Saratoga is listed in the next column without its own formation heading.
      const columns = name === 'Carrier Division 1' ? [column, column + 1] : [column];
      let ordinal = 0;
      for (const shipColumn of columns) {
        for (let row = block.header + 1; row <= block.end; row++) {
          const line = at(row, shipColumn);
          if (!line || coveredCells.has(cellId(row, shipColumn))) continue;
          const source = capture(row, shipColumn);
          const grouped = /^(?:x(\d+)|(\d+)x)\s+(.+)$/i.exec(line);
          const named = grouped ? undefined : /^([A-Z]+)\s+(.+)$/.exec(line);
          if (!grouped && !named) throw Error('Unrecognized U.S. Navy roster entry: ' + line);
          const condition = /^BB\s/.test(line) ? at(row, shipColumn + 1) : '';
          const shipRows = [source];
          if (condition) shipRows.push(capture(row, shipColumn + 1));
          const count = grouped ? Number(grouped[1] ?? grouped[2]) : 1;
          const classification = grouped?.[3] ?? named![1];
          const carrier = classification === 'CV';
          const shipName = named?.[2];
          const shipPlace = shipName ? placements.naval[shipName] : undefined;
          for (let slot = 1; slot <= count; slot++) {
            const id = cellId(row, shipColumn) + (grouped ? ':ship:' + slot : '');
            const angle = ordinal * Math.PI * (3 - Math.sqrt(5));
            const distance = 200 * Math.sqrt(ordinal + 1);
            ordinal++;
            add({ ...metadata, id, sourceId: id, kind: 'ship', name: shipName ?? classification + ' (' + slot + ' of ' + count + ')',
              classification, parentId: formationId, condition: condition || undefined,
              ...(condition === 'UNDER REPAIR' ? { status: 'Limited' } : {}),
              overrides: carrier ? { carrierCapable: true } : {},
              position: shipPlace ? getPosition(shipPlace) : { mode: 'formation-relative', formationId, frame: 'geographic',
                offsetMeters: { east: Math.round(Math.sin(angle) * distance), north: Math.round(Math.cos(angle) * distance) } },
              additional: { sourceRows: shipRows, locationReview: locationReview(shipPlace ?? anchor),
                ...(grouped ? { unnamedHull: { rosterCategory: classification, count, slot } } : {}) } });
            if (!carrier) continue;
            const airRow = capture(row + 1, shipColumn);
            const aircraft = at(row + 1, shipColumn).split(/\s+(?=\d+x\s)/i);
            const embarked = aircraft.filter((part) => !/\(Transit\)/i.test(part));
            const parts = oobAircraft(embarked.map((part) => part.replace(/^(\d+)x/i, 'x$1')).join(', '));
            if (embarked.length !== aircraft.length) issues.push({ sheet: navy.title, row: row + 1, unit: shipName!,
              code: 'carrier-transit-aircraft', message: 'Separate aircraft in transit are preserved in the carrier source cell, outside the carrier air group count.' });
            const composition = parts.map((part) => {
              const typeId = namespace + ':aircraft:' + part.name.toLowerCase();
              if (!records.some((record) => record.id === typeId)) add({ ...metadata, id: typeId, sourceId: typeId,
                kind: 'aircraft-type', name: part.name, specs: { carrierCapable: true }, values: {} });
              return { templateId: typeId, present: part.present };
            });
            const airId = cellId(row + 1, shipColumn);
            add({ ...metadata, id: airId, sourceId: airId, kind: 'air', name: shipName + ' carrier air group',
              parentId: groupId, position: { mode: 'hosted', hostId: id }, aircraft: composition, compositionComplete: true,
              presentAircraft: parts.reduce((sum, part) => sum + part.present, 0), additional: { sourceRows: [airRow] } });
          }
        }
      }
    }
  }
  // Columns L onward contain the dated reinforcement table. Check the opening table separately.
  const unmappedOpeningCells = navy.values.flatMap((row, index) => row.slice(0, 11).flatMap((value, col) =>
    text(value) && !coveredCells.has(cellId(index + 1, col + 1)) ? [sourceRow(index + 1, col + 1)] : []));
  for (const entry of unmappedOpeningCells) issues.push({ sheet: navy.title, row: entry.row, unit: text(entry.cells.Unit),
    code: 'unmapped-navy-cell', message: 'Standalone Navy table label with no ships under it.' });
  const navalReinforcements = navy.values.flatMap((row, index) => index > 0 && row.slice(11).some((cell) => text(cell))
    ? [{ row: index + 1, cells: row.slice(11) }] : []);
  return { records, issues, omittedRows, navalReinforcements, unmappedOpeningCells, sourceRows: landAndAir.sourceRows,
    airbases: landAndAir.airbases, unplaced: landAndAir.unplaced };
}
