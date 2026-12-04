/** Rebuild with: pnpm exec vitest run tools/convert-japan-oob.test.ts */
import { readFile, writeFile } from 'node:fs/promises';
import { test, expect } from 'vitest';
import { convertOobSheets, type OobPlace } from '../packages/domain/military/oob-sheet.js';
import { newScenario, parseScenario } from '../packages/domain/model.js';
import { defaultCampaign } from '../packages/domain/campaign/schema.js';
import { militaryRecordSchema } from '../packages/domain/military/schema.js';
import { applyOffset, geographicOffset } from '../packages/domain/military/positions.js';

const directory = new URL('../scenarios/japan-oob/', import.meta.url);
const read = async (path: string) => JSON.parse(await readFile(new URL(path, directory), 'utf8'));
test('convert the captured Japan OOB into portable scenario and military imports', async () => {
  const [army, air, hierarchy, locations, airbaseData, nameResearch, aircraftResearch, groundResearch] = await Promise.all([
    read('source/ija.json'), read('source/ijaas.json'), read('source/hierarchy.json'), read('source/locations.json'),
    read('source/airbases.json'), read('source/place-name-research.json'),
    read('source/aircraft-characteristics.json'), read('source/ground-mobility.json'),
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
  const campaignDate = '1941-12-08T00:00:00.000Z';
  const scenario = parseScenario({ ...newScenario('Japan OOB — December 8, 1941 (source draft)'),
    id: 'japan-oob-1941-12-08', createdAt: capturedAt, updatedAt: capturedAt, campaignDate,
    camera: { center: [125, 30], zoom: 3 }, layers: [],
    description: 'Source-derived draft from IJA REAL and IJAAS. '
      + (converted.unplaced ? converted.unplaced + ' unplaced units are review commands with full data in additional.pendingEntity. '
        : 'All source units have scenario positions. ')
      + 'Unit statistics are incomplete. '
      + 'Map symbols use approximate city and marine-region reference anchors, including inherited parent locations, not verified historical deployments. '
      + 'Source colors imply organization. Category totals and textual equipment breakdowns require reconciliation. '
      + 'No reinforcements or template tabs included. Date selected by the project owner. Source: ' + source,
    military: { records, capacityPolicy: 'Warn' },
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
  const counts = Object.fromEntries([...new Set(checked.military.records.map((row) => row.kind))]
    .map((kind) => [kind, checked.military.records.filter((row) => row.kind === kind).length]));
  const entityDrafts = checked.military.records.map((record) => record.additional.pendingEntity ?? record) as typeof checked.military.records;
  const ground = entityDrafts.filter((record) => record.kind === 'ground');
  const aircraft = entityDrafts.filter((record) => record.kind === 'air');
  const review = { source, capturedAt, campaignDate, counts, sourceRows: converted.sourceRows,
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
  expect(counts['aircraft-type']).toBe(22);
  expect(review.sourceAnalysis).toMatchObject({ reportedGhqAircraft: 1322, aircraftTypeCompositionIncludingUnplaced: 1509,
    unknownDirectPersonnelRows: 18, untypedAirRows: 8 });
  expect(converted.issues.filter((item) => item.code === 'equipment-total-mismatch')).toHaveLength(30);
  expect(aircraft.every((record) => record.operationalAircraft === undefined && record.aircraft.every((part) => part.operational === undefined))).toBe(true);
  // Unplaced review commands can sit under a ground formation. Keep the policy warnings in the report.
  expect(converted.sourceRows).toBe(army.values.length + air.values.length - 2);
  const represented = checked.military.records.flatMap((record) => record.additional.sourceRows as {sheetId: number; row: number}[] ?? []);
  expect(new Set(represented.map((row) => row.sheetId + ':' + row.row)).size).toBe(converted.sourceRows);
  for (const [name, value] of Object.entries({ 'japan-1941-12-08.scenario.json': checked,
    'japan-1941-12-08.military.json': checked.military.records, 'review.json': review })) {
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
  expect(counts.ground).toBe(618);
  expect(counts.air).toBe(90);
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
    unresolved.length ? 'These ' + unresolved.length + ' units have named source or inherited locations, but no reviewed coordinate mapping. '
      + unresolved.filter((unit) => unit.inherited).length + ' blank source cells inherit a named ancestor. '
      + 'Assignment annotations such as “On Loan” and “1 btn with Sakaguchi” retain their original text while inheriting parent locations.'
      : 'All source units have scenario positions. No units or airbases await coordinates. Historical deployment accuracy remains subject to the evidence and owner placement notes.', '',
    '| Location name | Ground | Air | Total |', '| --- | ---: | ---: | ---: |'];
  for (const location of groups) {
    const members = unresolved.filter((unit) => unit.location === location);
    lines.push('| ' + escape(location) + ' | ' + members.filter((unit) => unit.kind === 'ground').length
      + ' | ' + members.filter((unit) => unit.kind === 'air').length + ' | ' + members.length + ' |');
  }
  for (const location of groups) {
    lines.push('', '## ' + location, '', '| Unit | Branch | Parent | Source row | Location inherited |', '| --- | --- | --- | --- | --- |');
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
  expect(bases.length).toBe(converted.airbases?.total);
  console.log(JSON.stringify({ counts, sourceRows: converted.sourceRows, unplaced: converted.unplaced, airbases: converted.airbases,
    issues: Object.fromEntries([...new Set(converted.issues.map((issue) => issue.code))].map((code) =>
      [code, converted.issues.filter((issue) => issue.code === code).length])) }));
});
