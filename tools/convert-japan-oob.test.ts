/** Rebuild with: pnpm exec vitest run tools/convert-japan-oob.test.ts */
import { readFile, writeFile as writeText } from 'node:fs/promises';
import { test, expect } from 'vitest';
import { convertOobSheets, type OobPlace } from '../packages/domain/military/oob-sheet.js';
import { convertIjnWorkbook } from '../packages/domain/military/ijn-sheet.js';
import { convertCommonwealthDutch } from '../packages/domain/military/commonwealth-sheet.js';
import { convertUnitedStates } from '../packages/domain/military/united-states-sheet.js';
import { militaryRecordSchema } from '../packages/domain/military/schema.js';
import { validateMilitary } from '../packages/domain/military/operations.js';
import { prepareMilitaryImport } from '../packages/domain/military/interchange.js';
import { newScenario, parseScenario } from '../packages/domain/model.js';
import { defaultCampaign } from '../packages/domain/campaign/schema.js';
import { applyOffset, geographicOffset, resolvePoses } from '../packages/domain/military/positions.js';

const directory = new URL('../scenarios/japan-oob/', import.meta.url);
const read = async (path: string) => JSON.parse(await readFile(new URL(path, directory), 'utf8'));
async function writeFile(path: URL, content: string) {
  const previous = await readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  });
  if (previous !== content) await writeText(path, content);
}
test('convert the captured Japan OOB into portable scenario and military imports', async () => {
  const [army, air, hierarchy, locations, airbaseData, nameResearch, navySource, navyPlaces, navyFleets, nra, chinaPlaces, alliedSource, alliedPlaces, aircraftResearch, groundResearch, usSource, usPlaces] = await Promise.all([
    read('source/ija.json'), read('source/ijaas.json'), read('source/hierarchy.json'), read('source/locations.json'),
    read('source/airbases.json'), read('source/place-name-research.json'), read('source/ijn.json'), read('source/ijn-locations.json'), read('source/ijn-fleets.json'),
    read('source/nra.json'), read('source/nra-locations.json'),
    read('source/commonwealth-dutch.json'), read('source/commonwealth-dutch-locations.json'),
    read('source/aircraft-characteristics.json'), read('source/ground-mobility.json'),
    read('source/united-states.json'), read('source/united-states-locations.json'),
  ]);
  for (const place of Object.values(locations.places) as (OobPlace & { corridorEndpoints?: [[number, number], [number, number]] })[]) {
    if (!place.corridorEndpoints) continue;
    const [start, end] = place.corridorEndpoints, offset = geographicOffset(start, end);
    place.coordinates = applyOffset(start, offset.east / 2, offset.north / 2);
  }
  const capturedAt = army.modified_time;
  const source = 'https://docs.google.com/spreadsheets/d/1XtWfBb2EPRfx5nuYVWT9hGCUleK3ur4CdHkN3_X_MIE/edit';
  const converted = convertOobSheets({ namespace: 'japan-oob-1941', source, capturedAt,
    tabs: [{ ...hierarchy[0], name: hierarchy[0].sheet, hierarchy: hierarchy[0].rows, branch: 'army', values: army.values },
      { ...hierarchy[1], name: hierarchy[1].sheet, hierarchy: hierarchy[1].rows, branch: 'air', values: air.values }],
    places: locations.places as Record<string, OobPlace>, airbases: { sites: airbaseData.sites }, inheritedSpacingMeters: 250 });
  const research = new Map(Object.entries(aircraftResearch.aircraft));
  const records = converted.records.map((record) => {
    if (record.kind !== 'aircraft-type') return record;
    const data = aircraftResearch.aircraft[record.name];
    expect(data, 'historical aircraft evidence for ' + record.name).toBeDefined();
    research.delete(record.name);
    const estimate = data.periodEstimate;
    const knotsFromMph = (mph: number) => Math.round(mph * 1609.344 / 1852 * 10) / 10;
    const performance = estimate ? {
      cruisingKnots: knotsFromMph(estimate.normalCruise.mph), maximumKnots: knotsFromMph(estimate.maximumSpeed.mph),
      provisional: ['cruisingKnots', 'maximumKnots'],
    } : {};
    const references = data.references.map((id: string) => aircraftResearch.references[id]);
    expect(references.every(Boolean)).toBe(true);
    return militaryRecordSchema.parse({ ...record, specs: { ...record.specs, ...data.specs, ...performance }, notes: data.notes,
      additional: { ...record.additional, aircraftEvidence: { references, ...(estimate ? { periodEstimate: estimate } : {}) } } });
  });
  expect(research.size).toBe(0);
  const faction = converted.records.find((record) => record.kind === 'faction')!;
  const equipment = converted.records.filter((record) => record.kind === 'equipment-type');
  const equipmentIds = Object.fromEntries(equipment.map((record) => [record.category, record.id]));
  const navy = convertIjnWorkbook(navySource, faction.id, { ...locations.places, ...navyPlaces }, equipmentIds, navyFleets);
  const navyImport = [faction, ...equipment, ...navy.records];
  validateMilitary({ records: navyImport, capacityPolicy: 'Warn' });
  const importPreview = prepareMilitaryImport({ records: converted.records, capacityPolicy: 'Warn' }, navyImport, true);
  expect(importPreview.created).toBe(navy.records.length);
  expect(importPreview.skipped).toBe(1 + equipment.length);
  const nraHqRow = 4;
  expect(nra.values[nraHqRow - 1].slice(0, 3)).toEqual(['HQ', '', 'He Yinqing']);
  const chinaPlacements = { [nraHqRow]: 'Chongqing', 274: 'Mengyin', 275: 'Xinghua', 277: 'Daming' };
  expect([274, 275, 277].map((row) => nra.values[row - 1][0])).toEqual(['51st Army', '89th Army', '69th Army']);
  const china = convertOobSheets({ namespace: 'china-nra-1941', source: nra.url, capturedAt: nra.modifiedAt,
    factionColor: '#4b86ca', hierarchyDepths: { '073763': 0, '0b5394': 1, '3d85c6': 2, '6d9eeb': 2, '9fc5e8': 4, c9daf8: 5, d0e0e3: 6 },
    tabs: [{ name: nra.name, sheetId: nra.sheetId, branch: 'army', values: nra.values,
      hierarchy: nra.colors.map((color: string, i: number) => ({ row: i + 1, name: nra.values[i]?.[0], color })),
      locationOverrides: chinaPlacements }],
    places: chinaPlaces, inheritedSpacingMeters: 250 });
  const chinaPreview = prepareMilitaryImport({ records: [...converted.records, ...navy.records], capacityPolicy: 'Warn' }, china.records, true);
  expect(chinaPreview.created).toBe(china.records.length);
  expect(china.sourceRows).toBe(nra.values.slice(1).filter((row: string[]) => row[0]?.trim()).length);
  expect(new Set(china.records.flatMap((record) => (record.additional.sourceRows as { row: number }[] | undefined) ?? [])
    .map((row) => row.row)).size).toBe(china.sourceRows);
  for (const label of Object.keys(chinaPlaces)) {
    const placed = china.records.some((record) => record.kind === 'ground' &&
      (record.additional.assumedLocation as { label?: string } | undefined)?.label === label);
    expect(placed, label).toBe(true);
  }
  const chinaGround = china.records.filter((record) => record.kind === 'ground').length;
  expect(china.unplaced).toBe(0);
  const hqUnits = china.records.filter((record) => record.kind === 'ground' && record.parentId === 'china-nra-1941:0:row:4');
  expect(hqUnits).toHaveLength(19);
  expect(hqUnits.every((record) => record.position.mode === 'independent' &&
    geographicOffset(chinaPlaces.Chongqing.coordinates, record.position.coordinates).distance <= 1_100)).toBe(true);
  const campaignDate = '1941-12-08T00:00:00.000Z';
  const allies = convertCommonwealthDutch(alliedSource, alliedPlaces);
  const prior = [...records, ...navy.records, ...china.records];
  const alliedPreview = prepareMilitaryImport({ records: prior, capacityPolicy: 'Warn' }, allies.records, true);
  expect(alliedPreview.created).toBe(allies.records.length);
  const alliedGround = allies.records.filter((record) => record.kind === 'ground').length;
  const alliedAir = allies.records.filter((record) => record.kind === 'air').length;
  const alliedShips = allies.records.filter((record) => record.kind === 'ship').length;
  const unitedStates = convertUnitedStates(usSource, usPlaces);
  const joint = [...prior, ...allies.records];
  const usPreview = prepareMilitaryImport({ records: joint, capacityPolicy: 'Warn' }, unitedStates.records, true);
  expect(usPreview.created).toBe(unitedStates.records.length);
  expect(usPreview.skipped).toBe(0);
  expect(unitedStates.unplaced).toBe(0);
  expect(unitedStates.airbases?.unresolved).toBe(0);
  expect(unitedStates.unmappedOpeningCells.map((entry) => entry.cells.Unit)).toEqual(['Mine Squadron 1']);
  const usCount = (kind: string) => unitedStates.records.filter((record) => record.kind === kind).length;
  const usRows = new Set(unitedStates.records.flatMap((record) => (record.additional.sourceRows as { sheetId: number; row: number; column?: number }[] | undefined) ?? [])
    .filter((row) => row.column === undefined).map((row) => row.sheetId + ':' + row.row));
  expect(usRows.size).toBe(unitedStates.sourceRows);
  for (const entry of unitedStates.omittedRows) {
    const sheet = usSource.tabs.find((tab: { title: string }) => tab.title === entry.sheet);
    expect(usRows.has(sheet.id + ':' + entry.row)).toBe(false);
  }
  expect(unitedStates.records.find((record) => record.id === 'united-states-1941:0:row:14')).toMatchObject({
    kind: 'ground', position: { mode: 'formation-relative', formationId: 'united-states-1941:0:row:13' },
  });
  const usCarriers = unitedStates.records.filter((record) => record.kind === 'ship' && record.overrides.carrierCapable);
  expect(usCarriers.map((record) => record.name)).toEqual(['Lexington', 'Saratoga', 'Enterprise']);
  const usPoses = resolvePoses(unitedStates.records);
  for (const carrier of usCarriers) {
    const group = unitedStates.records.find((record) => record.kind === 'air' && record.position.mode === 'hosted' && record.position.hostId === carrier.id);
    expect(group).toBeDefined();
    expect(usPoses.get(group!.id)?.coordinates).toEqual(usPoses.get(carrier.id)?.coordinates);
  }
  const scenario = parseScenario({ ...newScenario('Japan OOB — December 8, 1941 (source draft)'),
    id: 'japan-oob-1941-12-08', createdAt: capturedAt, updatedAt: capturedAt, campaignDate,
    camera: { center: [125, 30], zoom: 3 }, layers: [],
    description: 'December 1941 opening orders of battle for Japan, China, the British Commonwealth, the Netherlands and the United States. '
      + (converted.unplaced ? converted.unplaced + ' unplaced units are review commands with full data in additional.pendingEntity. '
        : 'Japanese units have scenario positions. ')
      + china.unplaced + ' Chinese records await location review. '
      + 'Unit statistics are incomplete. '
      + 'Map symbols use approximate city and marine-region reference anchors, including inherited parent locations, not verified historical deployments. '
      + 'Source colors imply organization. Category totals and textual equipment breakdowns require reconciliation. '
      + 'No reinforcements or template tabs included. Date selected by the project owner. Source: ' + source,
    military: { records: [...joint, ...unitedStates.records], capacityPolicy: 'Warn' },
    campaign: defaultCampaign(campaignDate, capturedAt),
    mobility: { profiles: groundResearch.profiles.map((profile: object) => ({ ...profile, updatedAt: capturedAt })) },
  });
  // Stabilize generated region identities so rebuilding an unchanged snapshot is reproducible.
  scenario.campaign.regions[0].id = 'japan-oob-campaign-wide';
  scenario.campaign.regions[0].revision = 'japan-oob-source-region';
  scenario.campaign.revision = 'japan-oob-source-snapshot';
  scenario.aviation.revision = 'japan-oob-aviation-snapshot';
  for (const clock of scenario.campaign.subjects) clock.regionId = scenario.campaign.regions[0].id;
  const checked = parseScenario(scenario);
  expect(new Set(checked.military.records.filter((record) => record.kind === 'faction').map((record) => record.name)))
    .toEqual(new Set([faction.name, 'Republic of China', 'British Commonwealth', 'Netherlands', 'United States']));
  const counts = Object.fromEntries([...new Set(checked.military.records.map((row) => row.kind))]
    .map((kind) => [kind, checked.military.records.filter((row) => row.kind === kind).length]));
  const entityDrafts = converted.records.map((record) => record.additional.pendingEntity ?? record) as typeof checked.military.records;
  const ground = entityDrafts.filter((record) => record.kind === 'ground');
  const aircraft = entityDrafts.filter((record) => record.kind === 'air');
  const review = { source, capturedAt, campaignDate, counts, sourceRows: converted.sourceRows,
    unitedStates: { source: usSource.url, sourceRows: unitedStates.sourceRows, placedGround: usCount('ground'),
      placedAir: usCount('air'), placedShips: usCount('ship'), namedShips: unitedStates.records.filter((record) =>
        record.kind === 'ship' && !record.additional.unnamedHull).length, navalFormations: usCount('naval'),
      pending: unitedStates.unplaced, airbases: unitedStates.airbases, omittedRows: unitedStates.omittedRows,
      navalReinforcements: unitedStates.navalReinforcements, issues: unitedStates.issues },
    commonwealthDutch: { source: alliedSource.url, placedGround: alliedGround, placedAir: alliedAir, placedShips: alliedShips,
      pending: allies.commonwealth.unplaced + allies.netherlands.unplaced, issues: [...allies.commonwealth.issues, ...allies.netherlands.issues] },
    china: { source: nra.url, sourceRows: china.sourceRows, placedGround: chinaGround, pending: china.unplaced,
      issues: china.issues, validationWarnings: china.warnings },
    navy: { source: navySource.url, snapshotTabs: navy.snapshotTabs, namedShips: navy.shipCount,
      placedShips: navy.records.filter((record) => record.kind === 'ship').length,
      placedGround: navy.records.filter((record) => record.kind === 'ground').length,
      placedAir: navy.records.filter((record) => record.kind === 'air').length,
      pending: navy.records.filter((record) => record.additional.pendingEntity).length,
      fleetLocations: navyFleets, multipleShipAssignments: navy.assignments },
    unplaced: converted.unplaced, airbases: converted.airbases,
    mapPositions: 'Town, province, corridor and field reference anchors; historical deployment and site confidence retained per record.',
    sourceAnalysis: {
      intendedGroundUnits: ground.length, intendedAirUnits: aircraft.length,
      reportedGhqPersonnel: 1336177,
      knownDirectPersonnelIncludingUnplaced: ground.reduce((sum, record) => sum + (record.strength.basis === 'Direct' ? record.strength.present ?? 0 : 0), 0),
      unknownDirectPersonnelRows: ground.filter((record) => record.strength.basis === 'Direct' && record.strength.present === undefined).length,
      reportedGhqAircraft: 1322,
      aircraftTypeCompositionIncludingUnplaced: aircraft.reduce((sum, record) => sum + record.aircraft.reduce((total, part) => total + (part.present ?? 0), 0), 0),
      untypedAirRows: aircraft.filter((record) => !record.aircraft.length).length,
      note: 'Source-analysis totals include all unit records, including pending drafts if present. Missing quantities remain unknown.',
    },
    issues: converted.issues, validationWarnings: converted.warnings };
  expect(checked.schemaVersion).toBe(7);
  expect(checked.aviation.missions).toEqual([]);
  expect(records.filter((record) => record.kind === 'aircraft-type')).toHaveLength(22);
  expect(review.sourceAnalysis).toMatchObject({ reportedGhqAircraft: 1322, aircraftTypeCompositionIncludingUnplaced: 1509,
    unknownDirectPersonnelRows: 18, untypedAirRows: 8 });
  expect(converted.issues.filter((item) => item.code === 'equipment-total-mismatch')).toHaveLength(30);
  expect(aircraft.every((record) => record.operationalAircraft === undefined && record.aircraft.every((part) => part.operational === undefined))).toBe(true);
  // Unplaced review commands can sit under a ground formation. Keep the policy warnings in the report.
  expect(converted.sourceRows).toBe(army.values.length + air.values.length - 2);
  const represented = converted.records.flatMap((record) => record.additional.sourceRows as {sheetId: number; row: number}[] ?? []);
  expect(new Set(represented.map((row) => row.sheetId + ':' + row.row)).size).toBe(converted.sourceRows);
  for (const [name, value] of Object.entries({ 'japan-1941-12-08.scenario.json': checked,
    'japan-1941-12-08.military.json': checked.military.records,
    'japan-1941-12-08.navy.json': navyImport, 'china-1941-12-08.military.json': china.records,
    'commonwealth-dutch-1941-12-08.military.json': allies.records,
    'united-states-1941-12-08.military.json': unitedStates.records, 'review.json': review })) {
    await writeFile(new URL(name, directory), JSON.stringify(value, null, 2) + '\n');
  }
  await writeFile(new URL('../apps/web/public/scenarios/japan-1941-12-08.scenario.json', import.meta.url), JSON.stringify(checked, null, 2) + '\n');
  const index = new Map(checked.military.records.map((record) => [record.id, record]));
  const unresolved = checked.military.records.filter((record) => {
    const pending = record.additional.pendingEntity as { kind?: string } | undefined;
    return pending && pending.kind !== 'installation';
  }).map((record) => {
    const deployment = record.additional.assumedLocation as { label?: string; inherited?: boolean } | undefined;
    const location = record.additional.locationReview as { originalLocation?: string };
    const rows = record.additional.sourceRows as { sheet: string; row: number }[];
    const pending = record.additional.pendingEntity as { kind: string; parentId?: string };
    return { id: record.id, unit: record.name, kind: pending.kind,
      parent: index.get(pending.parentId ?? '')?.name ?? '',
      location: deployment?.label ?? '', originalLocation: location.originalLocation ?? '', inherited: !!deployment?.inherited,
      sheet: rows[0].sheet, row: rows[0].row };
  }).sort((a, b) => a.location.localeCompare(b.location) || a.sheet.localeCompare(b.sheet) || a.row - b.row);
  for (const label of ['Tungan', 'Yeho', 'Keinei', 'Near Hong Kong', 'Thai Border',
    'China', 'Holomoching', 'Kongetsu', 'Kurile islands', 'Taiwan', 'Teng-shan-tzu'])
    expect(unresolved.some((unit) => unit.location === label)).toBe(false);
  expect(converted.unplaced).toBe(0);
  expect(converted.airbases?.unresolved).toBe(0);
  expect(counts.ground).toBe(618 + review.navy.placedGround + chinaGround + alliedGround + usCount('ground'));
  expect(counts.air).toBe(90 + review.navy.placedAir + alliedAir + usCount('air'));
  expect(navy.records.filter((record) => record.kind === 'ship' ||
    (record.additional.pendingEntity as { kind?: string } | undefined)?.kind === 'ship')).toHaveLength(navy.shipCount);
  const poses = resolvePoses(checked.military.records);
  const navyAir = navy.records.filter((record) => record.kind === 'air' && record.id.startsWith('japan-ijn:air:520007561:'));
  expect(navyAir).toHaveLength(18);
  expect(navyAir.filter((record) => record.additional.placeBasis === 'Owner-directed Taiwan transport base')).toHaveLength(4);
  expect(navyImport.find((record) => record.id === 'japan-ijn:ship:kunikawa-maru')).toMatchObject({
    kind: 'ship', parentId: 'japan-ijn:fleet:799854222',
  });
  expect(navyImport.find((record) => record.id === 'japan-ijn:ship:chiyoda')).toMatchObject({
    kind: 'ship', parentId: 'japan-ijn:fleet:1778502222',
  });
  expect(review.navy.pending).toBe(0);
  expect(new Set(navyAir.map((record) => (record.additional.assumedLocation as { label: string }).label)))
    .toEqual(new Set(['Formosa', 'Saigon', 'Palau', 'Truk', 'Marshal Islands']));
  const eastOfKuantan = poses.get('japan-ijn:ship:i-53')!.coordinates;
  const kuantanOffset = geographicOffset(navyPlaces.Kuantan.coordinates, eastOfKuantan);
  expect(kuantanOffset.east).toBeCloseTo(100 * 1852, 1);
  expect(kuantanOffset.north).toBeCloseTo(0, 1);
  const northOfOahu = poses.get('japan-ijn:ship:i-9')!.coordinates;
  expect(geographicOffset(navyPlaces.Oahu.coordinates, northOfOahu).north).toBeCloseTo(37.5 * 1852, 1);
  for (const [sheet, location] of Object.entries(navyFleets)) {
    const fleetId = 'japan-ijn:fleet:' + sheet;
    expect(poses.get(fleetId)?.coordinates).toEqual(navyPlaces[String(location)].coordinates);
    const vessel = navy.records.find((record) => record.kind === 'ship' && record.parentId?.startsWith(fleetId + ':')
      && record.position.mode === 'formation-relative');
    expect(vessel).toBeDefined();
    expect(poses.get(vessel!.id)?.coordinates).toEqual(navyPlaces[String(location)].coordinates);
  }
  const atLocation = (label: string) => checked.military.records.filter((record) =>
    (record.kind === 'ground' || record.kind === 'air')
      && (record.additional.assumedLocation as { label?: string } | undefined)?.label === label);
  const shanghaiDivision = atLocation('China').find((record) => record.name === '33rd Division');
  expect(shanghaiDivision?.position).toEqual({ mode: 'independent', coordinates: locations.places.Shanghai.coordinates });
  expect(atLocation('China').filter((record) => record.id !== shanghaiDivision?.id).every((record) =>
    record.position.mode === 'formation-relative' && record.position.formationId === shanghaiDivision?.id
      && Math.hypot(record.position.offsetMeters?.east ?? 0, record.position.offsetMeters?.north ?? 0) > 0
      && Math.hypot(record.position.offsetMeters?.east ?? 0, record.position.offsetMeters?.north ?? 0) < 1000)).toBe(true);
  for (const [label, target] of [['Kongetsu', 'Fukuoka'], ['Taiwan', 'Taipei'], ['Teng-shan-tzu', 'Hai-lang']]) {
    const hosts = new Set(checked.military.records.filter((record) => record.kind === 'installation'
      && record.name === airbaseData.sites[target].name)
      .map((record) => record.id));
    expect(hosts.size).toBe(1);
    expect(index.get([...hosts][0])?.position).toEqual({ mode: 'independent', coordinates: locations.places[target].coordinates });
    expect(atLocation(label).length).toBeGreaterThan(0);
    expect(atLocation(label).every((record) => record.kind === 'air' && record.position.mode === 'hosted'
      && hosts.has(record.position.hostId))).toBe(true);
  }
  await writeFile(new URL('unresolved-locations.json', directory), JSON.stringify(unresolved, null, 2) + '\n');
  const groups = [...new Set(unresolved.map((unit) => unit.location))];
  const escape = (value: string) => value.replaceAll('|', '\\|');
  const lines = ['# Units awaiting coordinates', '',
    unresolved.length ? 'These ' + unresolved.length + ' units have blank, approximate, or unreviewed source locations. '
      + unresolved.filter((unit) => unit.inherited).length + ' blank source cells inherit a named ancestor. '
      + 'Assignment annotations such as “On Loan” and “1 btn with Sakaguchi” retain their original text while inheriting parent locations.'
      : 'All source units have scenario positions. No units or airbases await coordinates. Historical deployment accuracy remains subject to the evidence and owner placement notes.', '',
    '| Location name | Ground | Air | Ship | Total |', '| --- | ---: | ---: | ---: | ---: |'];
  for (const location of groups) {
    const members = unresolved.filter((unit) => unit.location === location);
    lines.push('| ' + escape(location || 'No source location') + ' | ' + members.filter((unit) => unit.kind === 'ground').length
      + ' | ' + members.filter((unit) => unit.kind === 'air').length + ' | ' + members.filter((unit) => unit.kind === 'ship').length + ' | ' + members.length + ' |');
  }
  for (const location of groups) {
    lines.push('', '## ' + (location || 'No source location'), '', '| Unit | Branch | Parent | Source row | Location inherited |', '| --- | --- | --- | --- | --- |');
    for (const unit of unresolved.filter((unit) => unit.location === location)) lines.push('| ' + escape(unit.unit) + ' | '
      + unit.kind + ' | ' + escape(unit.parent) + ' | ' + unit.sheet + ' ' + unit.row + ' | ' + (unit.inherited ? 'Yes' : 'No') + ' |');
  }
  await writeFile(new URL('UNRESOLVED_LOCATIONS.md', directory), lines.join('\n') + '\n');
  const researchLines = ['# Historical place-name equivalents', '',
    'Original sheet strings are preserved. High confidence identifies a modern locality or region; Probable is an explicit interpretation. Owner placement records a scenario decision rather than a verified historical synonym. Regional anchors and exact airfield coordinates are separate questions.', '',
    '| Source name | Modern equivalent | Result | Confidence | Evidence and notes |', '| --- | --- | --- | --- | --- |'];
  for (const entry of nameResearch.entries) researchLines.push('| ' + escape(entry.sourceName) + ' | '
    + escape(entry.modernEquivalent ?? 'Unresolved') + ' | ' + entry.status + ' | ' + entry.confidence + ' | '
    + entry.evidence.map((url: string, i: number) => '[' + (i + 1) + '](' + url + ')').join(', ') + ' ' + escape(entry.notes) + ' |');
  await writeFile(new URL('PLACE_NAMES.md', directory), researchLines.join('\n') + '\n');
  const bases = checked.military.records.filter((record) => !!record.additional.airbase);
  const baseLines = ['# Airbase hosts', '',
    'Each aviation location has a base installation or an unresolved base review record. Air units use hosted positions. Documented existence does not imply verified coordinates. Capacity and runway dimensions remain unknown.', '',
    '| Airbase | Placement | Historical existence | Coordinate evidence | Source names | Hosted air units |', '| --- | --- | --- | --- | --- | ---: |'];
  for (const base of bases) {
    const info = base.additional.airbase as { historicalExistence: string; coordinatePrecision: string; sourceLocationLabels: string[] };
    const hosted = checked.military.records.filter((record) => record.kind === 'air' && record.position.mode === 'hosted' && record.position.hostId === base.id).length;
    baseLines.push('| ' + escape(base.name) + ' | ' + (base.kind === 'installation' ? 'Placed' : 'Unresolved') + ' | '
      + info.historicalExistence + ' | ' + info.coordinatePrecision + ' | ' + escape(info.sourceLocationLabels.join(', ')) + ' | ' + hosted + ' |');
  }
  await writeFile(new URL('AIRBASES.md', directory), baseLines.join('\n') + '\n');
  expect(checked.military.records.filter((record) => record.kind === 'air')
    .every((record) => record.position.mode === 'hosted')).toBe(true);
  expect(bases.filter((record) => record.id.startsWith('japan-oob-1941')).length).toBe(converted.airbases?.total);
  console.log(JSON.stringify({ counts, sourceRows: converted.sourceRows, unplaced: converted.unplaced, airbases: converted.airbases,
    issues: Object.fromEntries([...new Set(converted.issues.map((issue) => issue.code))].map((code) =>
      [code, converted.issues.filter((issue) => issue.code === code).length])) }));
});
