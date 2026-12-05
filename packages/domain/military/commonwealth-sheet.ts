import { convertOobSheets, type OobPlace, type OobTab } from './oob-sheet.js';
import { militaryRecordSchema } from './schema.js';

type SheetValues = OobTab['values'];
type Workbook = { url: string; modifiedAt: string; tabs: { id: number; title: string; values: SheetValues; colors?: string[] }[] };
const british = 'commonwealth-1941';
const dutch = 'dutch-1941';
const stationAnchors: Record<string, [number, number]> = {
  'China Station': [114.17, 22.29],
  'Singapore Station': [103.90, 1.26],
  'Australian Squadron': [151.26, -33.84],
  'Force Z': [103.96, 1.24],
  'East Indies Squadron': [79.81, 6.96],
};

export function convertCommonwealthDutch(workbook: Workbook, places: Record<string, OobPlace>) {
  const base = { source: workbook.url, capturedAt: workbook.modifiedAt, places, airbases: {}, inheritedSpacingMeters: 250 };
  function roster(title: string, branch: OobTab['branch'], lastRow?: number): OobTab {
    const source = workbook.tabs.find((tab) => tab.title === title);
    if (!source?.colors) throw Error('Missing roster or hierarchy: ' + title);
    const values = source.values.slice(0, lastRow);
    return { name: title, sheetId: source.id, branch, values,
      hierarchy: values.map((row, index) => ({ row: index + 1, name: String(row[0] ?? ''), color: source.colors![index] })) };
  }

  const commonwealth = convertOobSheets({ ...base, namespace: british, factionName: 'British Commonwealth', factionColor: '#548f62',
    hierarchyDepths: { '980000': 0, cc0000: 1, ff0000: 2, e06666: 4, ea9999: 5, f4cccc: 6, '00ffff': 6, f6b26b: 6 },
    tabs: [roster('British Army', 'army'), roster('Commonwealth Air Forces', 'air', 55)].map((tab) => {
      if (tab.branch === 'air') for (let index = 27; index <= 31; index++) tab.values[index] = [];
      return tab;
    }) });
  const netherlands = convertOobSheets({ ...base, namespace: dutch, factionName: 'Netherlands', factionColor: '#d18442',
    hierarchyDepths: { ff9900: 0, '783f04': 1, b45f06: 2, bf9000: 5, f6b26b: 6 },
    tabs: [roster('RNEI', 'army'), roster('Dutch Air Forces', 'air')] });
  const britishFaction = commonwealth.records.find((record) => record.kind === 'faction')!;
  const rafCommand = commonwealth.records.find((record) => record.kind === 'command' && record.name === 'RAF Far East Command')!;
  const dutchRecords = netherlands.records.map((record) => record.kind === 'command' && record.name === 'Dutch Detachment'
    ? militaryRecordSchema.parse({ ...record, operationalId: rafCommand.id }) : record);

  const sheet = workbook.tabs.find((tab) => tab.title === 'British Navy')!;
  const metadata = { factionId: britishFaction.id, source: workbook.url, createdAt: workbook.modifiedAt,
    updatedAt: workbook.modifiedAt, revision: british + ':source', lastAction: 'import' };
  const fleetId = british + ':navy';
  const fleet = militaryRecordSchema.parse({ ...metadata, id: fleetId, kind: 'command', name: sheet.values[0][0],
    notes: String(sheet.values[1][0]), additional: { sourceSheetId: sheet.id } });
  const naval = [fleet];
  for (let col = 1; col < sheet.values[1].length; col++) {
    const station = String(sheet.values[1][col]).trim();
    const coordinates = stationAnchors[station];
    if (!coordinates) throw Error('Missing station anchor: ' + station);
    const id = fleetId + ':' + col;
    naval.push(militaryRecordSchema.parse({ ...metadata, id, kind: 'naval', name: station, parentId: fleetId,
      position: { mode: 'independent', coordinates }, additional: { sourceSheetId: sheet.id,
        locationReview: { precision: 'Representative station anchor inferred for this scenario', verifiedHistoricalPosition: false } } }));
    for (let row = 2; row < sheet.values.length; row++) {
      const raw = String(sheet.values[row][col] ?? '').trim();
      if (!raw) continue;
      const match = /^(\S+)\s+(.+)$/.exec(raw);
      if (!match) throw Error('Unrecognized ship roster entry: ' + raw);
      naval.push(militaryRecordSchema.parse({ ...metadata, id: id + ':' + (row + 1), kind: 'ship', name: match[2],
        classification: match[1], parentId: id, position: { mode: 'formation-relative', formationId: id },
        additional: { sourceRows: [{ sheet: sheet.title, sheetId: sheet.id, row: row + 1, column: col + 1, cells: { Unit: raw } }] } }));
    }
  }
  const qualifySource = (record: typeof fleet, namespace: string) => ({
    ...record, sourceId: record.sourceId ? namespace + ':' + record.sourceId : undefined,
  });
  const records = [...commonwealth.records.map((record) => qualifySource(record, british)),
    ...dutchRecords.map((record) => qualifySource(record, dutch)), ...naval];
  return { records, commonwealth, netherlands, naval };
}
