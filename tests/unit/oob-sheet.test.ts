import { describe, expect, it } from 'vitest';
import { convertOobSheets, oobAircraft, oobCount, type OobTab } from '../../packages/domain/military/oob-sheet.js';
import { geographicOffset, resolvePoses } from '../../packages/domain/military/positions.js';
const at = '2026-12-04T00:00:00.000Z';
const headers = ['Unit', 'Type', 'Location', 'Commander', 'Regiments', 'Strength', 'OG Strength', 'Artillery', 'Artillery Types', 'Vehicles', 'Vehicle Types', 'Animals', 'Armor'];
function army(rows: (string | number | null)[][], colors: string[]): OobTab {
  return { name: 'Fictional army', sheetId: 1, branch: 'army', values: [headers, ...rows],
    hierarchy: rows.map((row, i) => ({ row: i + 2, name: String(row[0]), color: colors[i] })) };
}
const options = { namespace: 'fictional', source: 'Fictional test OOB', capturedAt: at };
describe('source OOB conversion', () => {
  it('keeps zero, unknown and malformed counts distinct', () => {
    expect(oobCount('0')).toBe(0); expect(oobCount('1,234')).toBe(1234);
    for (const value of ['', null, 'x9', '1,23', '-1', '1.5']) expect(oobCount(value)).toBeUndefined();
    expect(oobAircraft('[x2] Aster I, [1x] Aster II')).toEqual([{ name: 'Aster I', present: 2 }, { name: 'Aster II', present: 1 }]);
    expect(() => oobAircraft('2 Aster')).toThrow();
  });
  it('retains aggregate reports and never uses OG strength as authorization', () => {
    const tab = army([['Meridian'], ['General staff', null, 'Harbor'], ['Kestrel Division', null, 'Harbor', null, null, '20', '25'],
      ['HQ', null, null, null, null, '0'], ['1st Regiment', null, null, null, null, '18'], ['Divisional Artillery']],
    ['4c1130', '741b47', 'd5a6bd', 'ead1dc', 'ead1dc', 'ead1dc']);
    const result = convertOobSheets({ ...options, tabs: [tab], places: { Harbor: { coordinates: [180, 12], precision: 'city', gazetteerName: 'Harbor' } } });
    const division = result.records.find((row) => row.name === 'Kestrel Division')!;
    expect(division.kind === 'ground' && division.strength).toEqual({ basis: 'Aggregate', present: 20, coverage: 'Unknown' });
    expect(division.additional.originalStrength).toBe(25);
    expect(division).toMatchObject({ echelon: 'Division' });
    expect(result.records.find((row) => row.name === 'Divisional Artillery')).toMatchObject({
      kind: 'ground', echelon: 'Group', role: 'Artillery', parentId: division.id,
    });
    const regiment = result.records.find((row) => row.name === '1st Regiment')!;
    expect('parentId' in regiment && regiment.parentId).toBe(division.id);
    expect('position' in regiment && regiment.position).toEqual({ mode: 'formation-relative', formationId: division.id,
      frame: 'geographic', offsetMeters: { east: 0, north: 0 } });
    expect(result.unplaced).toBe(0);
    const invalid = () => convertOobSheets({ ...options, tabs: [tab], places: { Harbor: { coordinates: [181, 12], precision: 'city', gazetteerName: 'Harbor' } } });
    expect(invalid).toThrow();
  });
  it('places inherited subunits nearby across the Date Line and preserves the parent link', () => {
    const tab = army([['Meridian'], ['General staff', null, 'Harbor'], ['Kestrel Division', null, 'Harbor'],
      ['1st Regiment'], ['2nd Regiment']], ['4c1130', '741b47', 'd5a6bd', 'ead1dc', 'ead1dc']);
    const result = convertOobSheets({ ...options, tabs: [tab], inheritedSpacingMeters: 250,
      places: { Harbor: { coordinates: [179.999, 12], precision: 'city', gazetteerName: 'Harbor' } } });
    const poses = resolvePoses(result.records);
    const parent = result.records.find((record) => record.name === 'Kestrel Division')!;
    const children = result.records.filter((record) => /Regiment/.test(record.name));
    for (const child of children) {
      expect(child.kind === 'ground' && child.position.mode === 'formation-relative' && child.position.formationId).toBe(parent.id);
      const distance = geographicOffset(poses.get(parent.id)!.coordinates, poses.get(child.id)!.coordinates).distance;
      expect(distance).toBeGreaterThan(240); expect(distance).toBeLessThan(360);
    }
    expect(poses.get(children[0].id)!.coordinates).not.toEqual(poses.get(children[1].id)!.coordinates);
  });
  it('does not assign a parent city to an explicit unresolved deployment', () => {
    const tab = army([['Meridian'], ['General staff', null, 'Harbor'], ['Kestrel Regiment', null, 'At sea', null, null, '100']],
      ['4c1130', '741b47', 'ead1dc']);
    const result = convertOobSheets({ ...options, tabs: [tab], places: { Harbor: { coordinates: [-180, 0], precision: 'city', gazetteerName: 'Harbor' } } });
    const record = result.records.find((row) => row.name === 'Kestrel Regiment')!;
    expect(record.kind).toBe('command'); expect('position' in record).toBe(false);
    expect(record.additional.pendingEntity).toMatchObject({ kind: 'ground', strength: { present: 100 } });
    expect(result.unplaced).toBe(1);
  });
  it('inherits a named parent deployment even before that place is geocoded', () => {
    const tab = army([['Meridian'], ['General staff', null, 'Fictional coast'], ['Kestrel Division'], ['1st Regiment']],
      ['4c1130', '741b47', 'd5a6bd', 'ead1dc']);
    const result = convertOobSheets({ ...options, tabs: [tab], places: {} });
    const regiment = result.records.find((row) => row.name === '1st Regiment')!;
    expect(regiment.additional.assumedLocation).toMatchObject({ label: 'Fictional coast', inherited: true, row: 3 });
    expect(result.issues.find((issue) => issue.unit === '1st Regiment')?.message).toContain('Fictional coast');
  });
  it('keeps equipment breakdown disagreements visible while using reported totals', () => {
    const tab = army([['Meridian'], ['General staff'], ['1st Regiment', null, 'Harbor', null, null, '10', null, '4', 'x2 Aster guns, x1 Tern gun']],
      ['4c1130', '741b47', 'ead1dc']);
    const result = convertOobSheets({ ...options, tabs: [tab], places: { Harbor: { coordinates: [0, 0], precision: 'city', gazetteerName: 'Harbor' } } });
    const regiment = result.records.find((row) => row.name === '1st Regiment');
    expect(regiment?.kind === 'ground' && regiment.equipment[0].quantity).toBe(4);
    expect(result.issues.some((issue) => issue.code === 'equipment-total-mismatch')).toBe(true);
  });
  it('merges an empty loan occurrence into one unit with distinct administrative and operational parents', () => {
    const tab = army([['Meridian'], ['General staff', null, 'Harbor'], ['Tern Detachment', null, 'Harbor'],
      ['1st Regiment', null, 'Harbor', null, null, '10'], ['Kestrel Division', null, 'Harbor'],
      ['1st Regiment', null, 'ON LOAN', 'Tern Detachment']],
      ['4c1130', '741b47', 'd5a6bd', 'ead1dc', 'd5a6bd', 'cfe2f3']);
    const result = convertOobSheets({ ...options, tabs: [tab], places: { Harbor: { coordinates: [130, 12], precision: 'city', gazetteerName: 'Harbor' } } });
    const units = result.records.filter((record) => record.name === '1st Regiment');
    expect(units).toHaveLength(1);
    expect(units[0]).toMatchObject({ kind: 'ground', parentId: 'fictional:1:row:6', operationalId: 'fictional:1:row:4' });
    expect(units[0].additional.sourceRows).toHaveLength(2);
    expect(result.unplaced).toBe(0);
    expect(result.issues.map((issue) => issue.code)).toEqual(['loan-merged']);
  });
  it('rejects mismatched hierarchy evidence instead of guessing', () => {
    const tab = army([['Meridian'], ['General staff']], ['4c1130', 'ffffff']);
    expect(() => convertOobSheets({ ...options, tabs: [tab], places: {} })).toThrow('hierarchy');
  });
  it('treats assignment annotations as missing locations and preserves the source wording', () => {
    const tab = army([['Meridian'], ['General staff', null, 'Harbor'], ['Kestrel Division', null, 'Harbor'],
      ['1st Regiment', null, 'On Loan', null, null, '100'], ['2nd Regiment', null, '1 btn with Tern', null, null, '80']],
      ['4c1130', '741b47', 'd5a6bd', 'ead1dc', 'ead1dc']);
    const result = convertOobSheets({ ...options, tabs: [tab], places: { Harbor: { coordinates: [-180, 12], precision: 'city', gazetteerName: 'Harbor' } } });
    const units = result.records.filter((record) => record.kind === 'ground' && /Regiment/.test(record.name));
    expect(result.unplaced).toBe(0);
    expect(units.map((record) => record.additional.locationAnnotation)).toEqual(['On Loan', '1 btn with Tern']);
    for (const unit of units) expect(resolvePoses(result.records).get(unit.id)?.coordinates).toEqual([-180, 12]);
  });
  it('creates shared airbase hosts, keeps unknown sites pending, and follows a moved base across the Date Line', () => {
    const tab: OobTab = { name: 'Fictional aviation', sheetId: 2, branch: 'air',
      values: [['Unit', 'Type', 'Base', 'Commander', 'Fighters', 'Bombers', 'Attack', 'Recon/Other', 'Aircraft Type'],
        ['Meridian'], ['General staff'], ['Tern Air Brigade', null, 'Harbor'],
        ['Tern Flight One', null, 'Harbor', null, '3', null, null, null, '[x3] Aster'],
        ['Tern Flight Two', null, null, null, '2', null, null, null, '[x2] Aster'],
        ['Unsurveyed Flight', null, 'Unsurveyed field']],
      hierarchy: [{ row: 2, name: 'Meridian', color: '4c1130' }, { row: 3, name: 'General staff', color: '741b47' },
        { row: 4, name: 'Tern Air Brigade', color: 'd5a6bd' }, { row: 5, name: 'Tern Flight One', color: 'ead1dc' },
        { row: 6, name: 'Tern Flight Two', color: 'ead1dc' }, { row: 7, name: 'Unsurveyed Flight', color: 'ead1dc' }] };
    const result = convertOobSheets({ ...options, tabs: [tab],
      places: { Harbor: { coordinates: [-180, 12], precision: 'city', gazetteerName: 'Harbor' } }, airbases: {} });
    expect(result.airbases).toEqual({ total: 2, placed: 1, unresolved: 1 });
    expect(result.unplaced).toBe(1);
    const base = result.records.find((record) => record.kind === 'installation')!;
    expect(base.kind === 'installation' && base.capabilities).toEqual([{ category: 'Airfield', aviation: true,
      details: { inference: 'Air-unit presence; runway and capacity unknown.' } }]);
    const flights = result.records.filter((record) => record.kind === 'air');
    expect(flights).toHaveLength(2);
    for (const flight of flights) expect(flight.position).toEqual({ mode: 'hosted', hostId: base.id });
    const moved = result.records.map((record) => record.id === base.id && record.kind === 'installation'
      ? { ...record, position: { mode: 'independent' as const, coordinates: [179.9, 15] as [number, number] } } : record);
    for (const flight of flights) expect(resolvePoses(moved).get(flight.id)?.coordinates).toEqual([179.9, 15]);
    expect(result.records.find((record) => record.name === 'Unsurveyed field airbase')?.additional.pendingEntity).toMatchObject({ kind: 'installation' });
  });
  it('merges cross-tab commands and uses command containers for composite air units', () => {
    const land = army([['Meridian'], ['General staff']], ['4c1130', '741b47']);
    const air: OobTab = { name: 'Fictional air', sheetId: 2, branch: 'air',
      values: [['Unit', 'Type', 'Base', 'Commander', 'Fighters', 'Bombers', 'Attack', 'Recon/Other', 'Aircraft Type'],
        ['Meridian'], ['General staff'], ['Transport Sentai'], ['1st Flight', null, 'Harbor', null, '0', null, null, '3', '[x2] Aster, [x2] ASTER']],
      hierarchy: [{ row: 2, name: 'Meridian', color: '4c1130' }, { row: 3, name: 'General staff', color: '741b47' },
        { row: 4, name: 'Transport Sentai', color: 'd5a6bd' }, { row: 5, name: '1st Flight', color: 'ead1dc' }] };
    const result = convertOobSheets({ ...options, tabs: [land, air], places: { Harbor: { coordinates: [0, 0], precision: 'city', gazetteerName: 'Harbor' } } });
    expect(result.records.filter((row) => row.name === 'General staff')).toHaveLength(1);
    const container = result.records.find((row) => row.name === 'Transport Sentai')!;
    expect(container.kind).toBe('command');
    const flight = result.records.find((row) => row.kind === 'air');
    expect(flight?.kind === 'air' && flight.aircraft).toEqual([{ templateId: 'fictional:aircraft:aster', present: 4 }]);
    expect(flight?.kind === 'air' && flight.presentAircraft).toBe(3);
    expect(flight?.kind === 'air' && flight.compositionComplete).toBe(false);
    expect(result.issues.some((issue) => issue.code === 'aircraft-total-mismatch')).toBe(true);
  });
});
