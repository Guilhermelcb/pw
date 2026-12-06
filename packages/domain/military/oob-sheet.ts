import { militaryRecordSchema, type MilitaryRecord } from './schema.js';
import { validateMilitary } from './operations.js';
import { addOobAirbases, type OobAirbaseSite } from './oob-airbases.js';
import { applyOffset } from './positions.js';

/** A read-only snapshot. Row numbers and colors are part of the source evidence. */
export interface OobTab {
  name: string;
  sheetId: number;
  branch: 'army' | 'air';
  values: (string | number | null)[][];
  hierarchy: { row: number; name?: string; color: string }[];
  locationOverrides?: Record<number, string>;
}
export interface OobPlace {
  coordinates: [number, number];
  gazetteerName: string;
  precision: string;
  alias?: boolean;
  source?: string;
  ownerInstruction?: string;
  evidence?: string[];
  confidence?: string;
  interpretation?: string;
}
export interface OobIssue { sheet: string; row: number; unit: string; code: string; message: string }
interface SourceRow { sheet: string; sheetId: number; row: number; color: string; cells: Record<string, unknown> }
type Draft = Record<string, unknown> & { id: string; name: string; kind: string; additional: Record<string, unknown> };
const depths: Record<string, number> = {
  '4c1130': 0, '741b47': 1, ad1457: 2, a64d79: 3, c27ba0: 4, d5a6bd: 5,
  ead1dc: 6, cfe2f3: 6, c9daf8: 6, d9d2e9: 6,
};
const text = (value: unknown) => value == null ? '' : String(value).trim();
/** Blank means unknown; zero remains zero. Reject annotations such as x9. */
export function oobCount(value: unknown): number | undefined {
  if (value == null || text(value) === '') return undefined;
  const raw = text(value);
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(raw)) return undefined;
  const number = Number(raw.replaceAll(',', ''));
  return Number.isSafeInteger(number) ? number : undefined;
}
export function oobAircraft(value: unknown, allowBareCount = false) {
  if (!text(value)) return [];
  return text(value).split(',').map((part) => {
    const tokens = allowBareCount ? part.replace(/^\s*(\d+)(?=\s)/, 'x$1') : part;
    const match = /^\s*(?:\[x(\d+)\]|x(\d+)|\[(\d+)x\])\s+(.+?)\s*$/i.exec(tokens);
    if (!match) throw Error('Unrecognized aircraft composition: ' + part);
    const present = oobCount(match[1] ?? match[2] ?? match[3]);
    if (present === undefined) throw Error('Invalid aircraft count: ' + part);
    return { name: match[4], present };
  });
}

/** Converts source records without touching storage or changing the portable schema.
 * Unresolved positions become explicit review commands carrying a complete entity draft.
 * No geographic coordinate is invented to satisfy the entity schema.
 */
export function convertOobSheets(input: {
  namespace: string; source: string; capturedAt: string; tabs: OobTab[]; places: Record<string, OobPlace>;
  airbases?: { sites?: Record<string, OobAirbaseSite> };
  inheritedSpacingMeters?: number;
  hierarchyDepths?: Record<string, number>;
  factionColor?: string;
  factionName?: string;
}) {
  const rowDepths = input.hierarchyDepths ?? depths;
  const drafts: Draft[] = [], issues: OobIssue[] = [];
  const recordsById = new Map<string, Draft>(), shared = new Map<string, Draft>();
  const anchors = new Map<string, { place: OobPlace; sourceRow: SourceRow }>();
  const deployments = new Map<string, { label: string; sourceRow: SourceRow }>();
  const commandByName = new Map<string, Draft[]>();
  const attachments: { draft: Draft; source: SourceRow; label: string }[] = [];
  const aliases: { draft: Draft; parentId?: string; source: SourceRow }[] = [];
  const seenSources = new Set<string>();
  const siblingCounts = new Map<string, number>();
  const idFor = (part: string) => input.namespace + ':' + part;
  const metadata = { source: input.source, createdAt: input.capturedAt, updatedAt: input.capturedAt,
    revision: idFor('snapshot'), lastAction: 'import' };
  const add = (draft: Draft) => { drafts.push(draft); recordsById.set(draft.id, draft); return draft; };
  const issue = (source: SourceRow, code: string, message: string) => issues.push({
    sheet: source.sheet, row: source.row, unit: text(source.cells.Unit), code, message,
  });
  const appendSource = (draft: Draft, source: SourceRow) => {
    (draft.additional.sourceRows as SourceRow[]).push(source);
  };
  const equipment = [
    ['Artillery', 'Artillery pieces', 'pieces'], ['Vehicles', 'Vehicles', 'vehicles'],
    ['Animals', 'Transport animals', 'animals'], ['Armor', 'Armored vehicles', 'vehicles'],
  ];
  for (const [column, name, unit] of equipment) add({ ...metadata, id: idFor('equipment:' + column.toLowerCase()),
    sourceId: 'equipment:' + column, kind: 'equipment-type', name, unit, category: column,
    additional: { explanation: 'Reported category totals. Do not add the textual type breakdown again.' }, values: {} });
  let faction: Draft | undefined;
  for (const tab of input.tabs) {
    const stack: { depth: number; draft: Draft }[] = [];
    const headers = tab.values[0]?.map(text) ?? [];
    if (!headers.length || headers[0] !== 'Unit') throw Error('OOB snapshot needs a Unit header.');
    if (new Set(headers).size !== headers.length) throw Error('OOB snapshot has duplicate headers.');
    const hierarchy = new Map(tab.hierarchy.map((row) => [row.row, row]));
    for (let i = 1; i < tab.values.length; i++) {
      const values = tab.values[i], name = text(values[0]);
      if (!name) {
        if (values.some((value) => text(value))) throw Error(tab.name + ': unnamed populated row ' + (i + 1));
        continue;
      }
      const info = hierarchy.get(i + 1), depth = info && rowDepths[info.color];
      if (!info || depth === undefined || text(info.name) !== name) throw Error(tab.name + ': missing or mismatched hierarchy evidence at row ' + (i + 1));
      const source: SourceRow = { sheet: tab.name, sheetId: tab.sheetId, row: i + 1, color: info.color,
        cells: Object.fromEntries(headers.map((header, column) => [header, values[column] ?? null])) };
      const sourceId = tab.sheetId + ':row:' + (i + 1);
      if (seenSources.has(sourceId)) throw Error('Duplicate sheet and row in OOB snapshots.');
      seenSources.add(sourceId);
      while (stack.length && stack.at(-1)!.depth >= depth) stack.pop();
      const parent = stack.at(-1)?.draft;
      const newDraft = (kind: string): Draft => ({ ...metadata, kind, id: idFor(sourceId), name,
        sourceId, additional: { sourceRows: [source], hierarchy: 'Inferred from source row colors and order; requires historical review.' } });
      if (depth === 0) {
        const factionName = input.factionName ?? name;
        if (faction) {
          if (faction.name !== factionName) throw Error('Tabs disagree on the faction.');
          appendSource(faction, source);
        } else faction = add({ ...newDraft('faction'), name: factionName, color: input.factionColor ?? '#b44855' });
        stack.push({ depth, draft: faction });
        continue;
      }
      if (!faction || !parent) throw Error('Every OOB record needs a preceding faction and parent.');
      const isCommand = depth <= 4 || (tab.branch === 'air' && depth === 5);
      let draft: Draft;
      if (isCommand) {
        const key = parent.id + ':' + name.toLowerCase();
        const known = shared.get(key);
        if (known) { draft = known; appendSource(draft, source); }
        else {
          draft = add({ ...newDraft('command'), factionId: faction.id,
            ...(parent.kind !== 'faction' ? { parentId: parent.id } : {}),
            classification: tab.branch === 'air' ? 'Aviation command' : 'Army command' });
          shared.set(key, draft);
          const matches = commandByName.get(name.toLowerCase()) ?? [];
          matches.push(draft); commandByName.set(name.toLowerCase(), matches);
        }
      } else {
        const kind = tab.branch === 'army' || /Anti-Air/i.test(name) ? 'ground' : 'air';
        draft = newDraft(kind);
        draft.factionId = faction.id;
        if (parent.kind !== 'faction') draft.parentId = parent.id;
        draft.designation = name;
        draft.classification = text(source.cells.Type) || undefined;
        draft.notes = [text(source.cells.Commander) && 'Commander / source annotation: ' + text(source.cells.Commander),
          text(source.cells.Notes ?? source.cells.Note)].filter(Boolean).join('\n');
        if (kind === 'ground') {
          const modeledChildren = depth === 5 && tab.hierarchy.some((row) => row.row === i + 2 && rowDepths[row.color] > depth);
          draft.echelon = /\bDivision\b/.test(name) ? 'Division' : /Brigade/.test(name) ? 'Brigade'
            : /Battalion|^[IVX]+\//.test(name) ? 'Battalion' : /Regiment/.test(name) ? 'Regiment' : 'Group';
          draft.role = /Anti-Air/.test(name) ? 'Anti-aircraft' : /Artillery/.test(name) ? 'Artillery'
            : /Engineer/.test(name) ? 'Engineer' : /Tank/.test(name) ? 'Armor' : 'Ground';
          draft.strength = { basis: modeledChildren ? 'Aggregate' : 'Direct',
            present: oobCount(source.cells.Strength), authorized: oobCount(source.cells['TOE Strength']), coverage: 'Unknown' };
          const counts = equipment.flatMap(([column]) => {
            const quantity = oobCount(source.cells[column]);
            return quantity === undefined ? [] : [{ templateId: idFor('equipment:' + column.toLowerCase()), quantity }];
          });
          draft.equipment = modeledChildren ? [] : counts;
          if (modeledChildren) draft.reportedEquipment = counts;
          // OG Strength is a source baseline, not proof of authorized establishment.
          draft.additional.originalStrength = oobCount(source.cells['OG Strength']);
          for (const column of ['Strength', 'OG Strength', ...equipment.map(([column]) => column)]) {
            if (text(source.cells[column]) && oobCount(source.cells[column]) === undefined)
              issue(source, 'invalid-count', column + ' is not an unambiguous nonnegative integer.');
          }
          for (const [column, detail] of [['Artillery', 'Artillery Types'], ['Vehicles', 'Vehicle Types'], ['Armor', 'Armor Types']]) {
            const total = oobCount(source.cells[column]);
            const parts = text(source.cells[detail]).split(',').filter((part) => part.trim());
            const parsed = parts.map((part) => /^\s*x?\s*(\d+)\s+/i.exec(part));
            if (total !== undefined && parsed.length && parsed.every(Boolean)) {
              const detailed = parsed.reduce((sum, match) => sum + Number(match![1]), 0);
              if (total !== detailed) issue(source, 'equipment-total-mismatch', column + ' total ' + total
                + ' differs from textual breakdown ' + detailed + '. Reported total used; breakdown preserved.');
            }
          }
          const location = text(source.cells.Location);
          if (/^on loan$/i.test(location)) aliases.push({ draft, parentId: draft.parentId as string | undefined, source });
        } else {
          let composition: { name: string; present: number }[] = [];
          try { composition = oobAircraft(source.cells['Aircraft Type'], Object.hasOwn(source.cells, 'Aircraft')); }
          catch (error) { issue(source, 'aircraft-composition', String(error)); }
          const combined = new Map<string, { templateId: string; present: number }>();
          for (const part of composition) {
            const token = part.name.toLowerCase(), templateId = idFor('aircraft:' + token);
            if (!recordsById.has(templateId)) add({ ...metadata, id: templateId, name: part.name, kind: 'aircraft-type',
              sourceId: 'aircraft:' + token, factionId: faction.id, specs: {}, values: {},
              additional: { explanation: 'Source spelling preserved; capitalization variants merged. No performance specifications inferred.' } });
            combined.set(token, { templateId, present: (combined.get(token)?.present ?? 0) + part.present });
          }
          draft.aircraft = [...combined.values()];
          const categories = ['Fighters', 'Bombers', 'Attack', 'Recon/Other'];
          const categoryValues = categories.map((column) => source.cells[column]);
          const valid = categoryValues.every((value) => !text(value) || oobCount(value) !== undefined);
          const reported = oobCount(source.cells.Aircraft) ?? (valid && categoryValues.some((value) => text(value))
            ? categoryValues.reduce<number>((sum, value) => sum + (oobCount(value) ?? 0), 0) : undefined);
          if (!valid) issue(source, 'aircraft-count', 'Aircraft category annotation is not a number; composition retained separately.');
          draft.presentAircraft = reported;
          const detailed = composition.reduce((sum, part) => sum + part.present, 0);
          // A mismatch remains two source values for review; it does not become an authoritative composition.
          draft.compositionComplete = composition.length > 0 && (reported === undefined || detailed === reported);
          if (reported !== undefined && composition.length && reported !== detailed)
            issue(source, 'aircraft-total-mismatch', 'Category total ' + reported + ' differs from type composition ' + detailed + '. Both retained.');
          if (!composition.length) issue(source, 'unknown-aircraft', 'No aircraft type composition supplied; blank quantities remain unknown.');
          const note = text(source.cells.Note);
          const control = /^Direct\s+(.+?)\s+Control$/i.exec(note);
          if (control) attachments.push({ draft, source, label: control[1] });
        }
        add(draft);
      }
      const sourcePlace = text(source.cells.Location ?? source.cells.Base);
      const assignmentAnnotation = /^on loan$/i.test(sourcePlace) || /^\d+\s+btn\s+with\s+/i.test(sourcePlace);
      const override = tab.locationOverrides?.[source.row];
      const rawPlace = override ?? (assignmentAnnotation ? '' : sourcePlace);
      if (override !== undefined) draft.additional.locationOverride = { original: sourcePlace, scenarioLocation: override };
      if (assignmentAnnotation) draft.additional.locationAnnotation = sourcePlace;
      const deployment = rawPlace ? { label: rawPlace, sourceRow: source } : parent ? deployments.get(parent.id) : undefined;
      if (deployment && !deployments.has(draft.id)) deployments.set(draft.id, deployment);
      if (deployment) draft.additional.assumedLocation = { label: deployment.label,
        inherited: !rawPlace, sheet: deployment.sourceRow.sheet, row: deployment.sourceRow.row };
      const place = rawPlace ? input.places[rawPlace] : undefined;
      // Explicit but unresolved locations never fall back to a parent city.
      const inherited = !rawPlace && parent ? anchors.get(parent.id) : undefined;
      const anchor = place ? { place, sourceRow: source } : inherited;
      if (anchor && !anchors.has(draft.id)) anchors.set(draft.id, anchor);
      if (draft.kind === 'ground' || draft.kind === 'air') {
        if (anchor) {
          let east = 0, north = 0;
          if (inherited && draft.kind === 'ground' && parent && input.inheritedSpacingMeters) {
            const ordinal = siblingCounts.get(parent.id) ?? 0;
            siblingCounts.set(parent.id, ordinal + 1);
            const angle = ordinal * Math.PI * (3 - Math.sqrt(5));
            const radius = input.inheritedSpacingMeters * Math.sqrt(ordinal + 1);
            east = Math.round(Math.sin(angle) * radius);
            north = Math.round(Math.cos(angle) * radius);
          }
          draft.position = inherited && draft.kind === 'ground' && parent?.kind === 'ground'
            ? { mode: 'formation-relative', formationId: parent.id, frame: 'geographic', offsetMeters: { east, north } }
            : { mode: 'independent', coordinates: applyOffset(anchor.place.coordinates, east, north) };
          draft.additional.locationReview = { precision: anchor.place.precision,
            gazetteerName: anchor.place.gazetteerName, inheritedFrom: inherited ? inherited.sourceRow : undefined,
            alias: anchor.place.alias ?? false, source: anchor.place.source, ownerInstruction: anchor.place.ownerInstruction,
            evidence: anchor.place.evidence, confidence: anchor.place.confidence, interpretation: anchor.place.interpretation,
            verifiedHistoricalPosition: false, ...(east || north ? { representativeFormationOffsetMeters: { east, north } } : {}) };
          draft.notes = [draft.notes, 'Map position is an approximate ' + anchor.place.precision + ' reference anchor'
            + (inherited ? ' inherited from a parent' : '') + '; historical deployment is unverified.'].filter(Boolean).join('\n');
        } else {
          const intendedKind = draft.kind;
          const entityDraft = { ...draft, additional: undefined };
          draft.kind = 'command';
          draft.classification = 'Unplaced ' + intendedKind + ' unit — import review';
          draft.additional.pendingEntity = entityDraft;
          draft.additional.locationReview = { originalLocation: rawPlace, assumedLocation: deployment?.label, verifiedHistoricalPosition: false };
          draft.notes = 'Unplaced ' + intendedKind + ' unit. Full entity data is retained in additional.pendingEntity. '
            + 'Resolve its location and rebuild before using it in strength or movement calculations.\n' + text(draft.notes);
          issue(source, 'unplaced', 'No reviewed city anchor for ' + (deployment?.label || '(blank location without a located parent)')
            + '; retained as an unplaced review command, excluded from unit statistics.');
        }
      }
      // Leaf rows never become parents merely because they occur before another leaf.
      if (depth < 6) stack.push({ depth, draft });
    }
  }
  for (const alias of aliases) {
    const candidates = drafts.filter((draft) => draft !== alias.draft && draft.name === alias.draft.name && draft.kind === 'ground');
    const pending = alias.draft.additional.pendingEntity as Draft | undefined;
    const cells = alias.source.cells;
    if (candidates.length === 1 && !text(cells.Strength)) {
      const unit = candidates[0];
      unit.operationalId = unit.parentId;
      unit.parentId = alias.parentId;
      appendSource(unit, alias.source);
      unit.additional.detachmentReview = 'Administrative parent from loan marker; operational parent from detailed occurrence.';
      drafts.splice(drafts.indexOf(alias.draft), 1);
      for (let i = issues.length - 1; i >= 0; i--) if (issues[i].sheet === alias.source.sheet && issues[i].row === alias.source.row && issues[i].code === 'unplaced') issues.splice(i, 1);
      issue(alias.source, 'loan-merged', 'Loan reference merged into ' + unit.sourceId + '; administrative and operational parents retained.');
    } else {
      if (pending) pending.additional = { detachment: text(cells.Commander) };
      issue(alias.source, 'loan-review', 'Loan destination cannot be resolved uniquely; no extra formation invented.');
    }
  }
  for (const item of attachments) {
    const pattern = new RegExp('^' + item.label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?: \\(|$)', 'i');
    const matches = [...commandByName.values()].flat().filter((draft) => pattern.test(draft.name));
    if (matches.length === 1) item.draft.operationalId = matches[0].id;
    else issue(item.source, 'control-review', 'Unresolved operational control: ' + item.label);
  }
  const parsed: MilitaryRecord[] = drafts.map((draft) => militaryRecordSchema.parse(draft));
  const airbases = input.airbases ? addOobAirbases(parsed, input.namespace, input.airbases.sites) : undefined;
  const records = airbases?.records ?? parsed;
  const warnings = validateMilitary({ records, capacityPolicy: 'Warn' });
  return { records, issues, warnings, sourceRows: seenSources.size,
    airbases: airbases && { total: airbases.bases, placed: airbases.placed, unresolved: airbases.unresolved },
    unplaced: records.filter((record) => {
      const pending = record.additional.pendingEntity as { kind?: string } | undefined;
      return pending && pending.kind !== 'installation';
    }).length };
}
