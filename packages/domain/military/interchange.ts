import { militaryRecordSchema, recordMetadata, isTemplate, type Military, type MilitaryRecord } from './schema.js';
import { validateMilitary } from './operations.js';
import { normalizeFuel } from './statistics.js';

export function parseCsv(text: string) {
  const rows: string[][] = [];
  let row: string[] = [], field = '', quoted = false, closed = false;
  const column = () => { row.push(field); field = ''; closed = false; };
  const line = () => { column(); if (row.some((value) => value.trim())) rows.push(row); row = []; };
  const body = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < body.length; i++) {
    const char = body[i];
    if (quoted) {
      if (char === '"' && body[i + 1] === '"') { field += '"'; i++; }
      else if (char === '"') { quoted = false; closed = true; }
      else field += char;
    } else if (char === ',' ) column();
    else if (char === '\r' || char === '\n') {
      if (char === '\r' && body[i + 1] === '\n') i++;
      line();
    } else if (char === '"' && !field && !closed) quoted = true;
    else if (closed || char === '"') throw Error('Unexpected character after a CSV quote.');
    else field += char;
  }
  if (quoted) throw Error('Unclosed quoted CSV field.');
  if (field || row.length || closed) line();
  const columns = rows.shift()?.map((header) => header.trim()) ?? [];
  if (!columns.length || columns.some((column) => !column) || new Set(columns).size !== columns.length)
    throw Error('CSV column headers must be present and unique.');
  if (rows.some((record) => record.length !== columns.length)) throw Error('A CSV row has a different number of columns than the header.');
  return { columns, rows };
}

type ImportRow = Record<string, unknown>;
const object = (value: unknown): ImportRow => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Each imported record must be an object.');
  return value as ImportRow;
};

export function templatePackage(records: MilitaryRecord[]) {
  const templates = records.filter(isTemplate);
  const factions = new Set(templates.map((item) => item.factionId));
  return { format: 'pacific-atlas-templates', version: 1,
    records: [...records.filter((record) => record.kind === 'faction' && factions.has(record.id)), ...templates] };
}

export function importRows(value: unknown): ImportRow[] {
  if (Array.isArray(value)) return value.map(object);
  const data = object(value);
  if (data.format && (data.format !== 'pacific-atlas-templates' || data.version !== 1)) throw Error('Unsupported template package version.');
  if (!Array.isArray(data.records)) throw Error('Choose an array of military records or a version 1 template package.');
  return data.records.map(object);
}

export type ImportStrategy = boolean | 'update-templates' | 'update-entities';
export function prepareMilitaryImport(state: Military, rows: ImportRow[], strategy: ImportStrategy) {
  const existing = new Map(state.records.map((item) => [item.id, item]));
  const sourceIds = new Set<string>();
  const knownSources = new Map<string, MilitaryRecord[]>();
  const sourceKey = (row: ImportRow) => typeof row.sourceId === 'string' && row.sourceId.trim()
    ? JSON.stringify([row.kind, row.source ?? '', row.sourceId.trim()]) : undefined;
  for (const item of state.records) {
    const key = sourceKey(item);
    if (key) knownSources.set(key, [...(knownSources.get(key) ?? []), item]);
  }
  const seen = new Set<string>();
  const drafts: ImportRow[] = [];
  const remapped = new Map<string, string>();
  const updating = new Set<string>();
  let skipped = 0, created = 0;
  for (const row of rows) {
    const id = typeof row.id === 'string' ? row.id.trim() : undefined;
    const source = sourceKey(row);
    if (id && seen.has(id)) throw Error('Duplicate ID in the import file: ' + id);
    if (source && sourceIds.has(source)) throw Error('Duplicate source identifier in the import file: ' + row.sourceId);
    if (id) seen.add(id);
    if (source) sourceIds.add(source);
    const bySource = source ? knownSources.get(source) ?? [] : [];
    if (bySource.length > 1) throw Error('Ambiguous existing source identifier: ' + row.sourceId);
    const exact = id ? existing.get(id) : undefined;
    if (exact && bySource[0] && exact.id !== bySource[0].id) throw Error('Incoming ID and source identifier match different records.');
    const match = exact ?? bySource[0];
    if (match) {
      if (match.kind !== row.kind) throw Error('An existing ID has a different record type: ' + match.id);
      if (!strategy) throw Error('An existing record matches ' + (row.name ?? id) + '. Choose Skip existing to keep it.');
      if (id && id !== match.id) remapped.set(id, match.id);
      if ((strategy === 'update-templates' && isTemplate(match)) || (strategy === 'update-entities' && !isTemplate(match))) {
        if (updating.has(match.id)) throw Error('Multiple incoming records match ' + match.id);
        updating.add(match.id);
        drafts.push({ ...match, ...row, ...recordMetadata('import', match) });
      } else skipped++;
    } else {
      const metadata = recordMetadata('import');
      drafts.push({ ...row, ...metadata, id: id || metadata.id });
      created++;
    }
  }
  const byId = new Map<string, ImportRow>(existing);
  for (const row of drafts) byId.set(String(row.id), row);
  const byName = new Map<string, Set<string>>();
  for (const row of byId.values()) {
    for (const value of [row.name, row.shortName, row.sourceId, 'designation' in row ? row.designation : undefined]) {
      if (typeof value !== 'string' || !value.trim()) continue;
      const key = value.trim().toLowerCase();
      if (!byName.has(key)) byName.set(key, new Set());
      byName.get(key)!.add(String(row.id));
    }
  }
  const resolve = (value: unknown, expected: string[]) => {
    const qualifier = typeof value === 'object' && value ? object(value) : undefined;
    const token = qualifier ? qualifier.name ?? qualifier.sourceId : value;
    if (typeof token !== 'string' || !token.trim()) return value;
    const id = remapped.get(token.trim()) ?? token.trim();
    if (!qualifier && byId.has(id)) {
      if (!expected.includes(String(byId.get(id)?.kind))) throw Error('Record ' + id + ' has an incompatible reference type.');
      return id;
    }
    const matches = [...(byName.get(token.trim().toLowerCase()) ?? [])].filter((candidate) => {
      const row = byId.get(candidate)!;
      return expected.includes(String(row.kind)) && (!qualifier || ['kind', 'factionId', 'source', 'sourceId', 'designation', 'parentId']
        .every((key) => qualifier[key] === undefined || qualifier[key] === row[key]));
    });
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) throw Error('Ambiguous reference “' + token + '”. Use a record ID or additional context.');
    return value;
  };
  const convert = (row: ImportRow, category = row.kind): ImportRow => {
    const next = { ...row };
    const template = { ship: 'ship-class', ground: 'ground-template', aircraft: 'aircraft-type', equipment: 'equipment-type', reportedEquipment: 'equipment-type', capabilities: 'capability-template' };
    const parents = ['command', 'ground', 'naval'];
    const refs: Record<string, string[]> = {
      factionId: ['faction'], controllerId: ['faction'], firstFactionId: ['faction'], secondFactionId: ['faction'],
      parentId: parents, operationalId: parents, commandId: ['command'], hostId: ['ship', 'installation'],
      formationId: [category === 'ground' ? 'ground' : 'naval'],
      templateId: [template[String(category) as keyof typeof template]].filter(Boolean),
    };
    for (const [key, expected] of Object.entries(refs)) if (key in next) next[key] = resolve(next[key], expected);
    if (Array.isArray(next.memberIds)) next.memberIds = next.memberIds.map((value) => resolve(value, ['faction']));
    for (const key of ['aircraft', 'equipment', 'reportedEquipment', 'capabilities']) if (Array.isArray(next[key])) next[key] = (next[key] as unknown[]).map((part) => convert(object(part), key));
    if (next.position) next.position = convert(object(next.position), category);
    return next;
  };
  const parsed = drafts.map((row, i) => {
    try { return normalizeFuel(militaryRecordSchema.parse(convert(row))); }
    catch (error) { throw Error('Record ' + (i + 1) + ' (' + (row.name ?? 'unnamed') + '): ' + (error instanceof Error ? error.message : String(error))); }
  });
  const next = { ...state, records: [...state.records.filter((item) => !updating.has(item.id)), ...parsed] };
  return { state: next, count: parsed.length, created, updated: updating.size, skipped, remapped: [...remapped], warnings: validateMilitary(next) };
}
