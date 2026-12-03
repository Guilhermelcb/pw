import { militaryRecordSchema, recordMetadata, isTemplate, type Military, type MilitaryRecord } from './schema.js';
import { validateMilitary } from './operations.js';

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

export function prepareMilitaryImport(state: Military, rows: ImportRow[], skipExisting: boolean) {
  const existing = new Map(state.records.map((item) => [item.id, item]));
  const sourceIds = new Set<string>();
  const knownSources = new Set(state.records.flatMap((item) => item.sourceId ? [item.kind + ':' + item.sourceId] : []));
  const seen = new Set<string>();
  const drafts: ImportRow[] = [];
  let skipped = 0;
  for (const row of rows) {
    const id = typeof row.id === 'string' ? row.id.trim() : undefined;
    const source = typeof row.sourceId === 'string' && row.sourceId.trim() ? String(row.kind) + ':' + row.sourceId.trim() : undefined;
    if (id && seen.has(id)) throw Error('Duplicate ID in the import file: ' + id);
    if (source && sourceIds.has(source)) throw Error('Duplicate source identifier in the import file: ' + row.sourceId);
    if (id) seen.add(id);
    if (source) sourceIds.add(source);
    if ((id && existing.has(id)) || (source && knownSources.has(source))) {
      if (!skipExisting) throw Error('An existing record matches ' + (row.name ?? id) + '. Choose Skip existing to keep it.');
      skipped++;
    } else {
      const metadata = recordMetadata('import');
      drafts.push({ ...row, ...metadata, id: id || metadata.id });
    }
  }
  const byId = new Set([...existing.keys(), ...drafts.map((row) => String(row.id))]);
  const byName = new Map<string, Set<string>>();
  for (const row of [...state.records, ...drafts]) {
    for (const value of [row.name, row.shortName, row.sourceId, 'designation' in row ? row.designation : undefined]) {
      if (typeof value !== 'string' || !value.trim()) continue;
      const key = value.trim().toLowerCase();
      if (!byName.has(key)) byName.set(key, new Set());
      byName.get(key)!.add(String(row.id));
    }
  }
  const resolve = (value: unknown) => {
    if (typeof value !== 'string' || !value.trim()) return value;
    if (byId.has(value.trim())) return value.trim();
    const match = byName.get(value.trim().toLowerCase());
    if (match?.size === 1) return [...match][0];
    if (match?.size) throw Error('Ambiguous reference “' + value + '”. Use a record ID.');
    return value;
  };
  const referenceKeys = ['factionId', 'parentId', 'operationalId', 'commandId', 'controllerId', 'templateId', 'firstFactionId', 'secondFactionId', 'formationId', 'hostId'];
  const convert = (row: ImportRow): ImportRow => {
    const next = { ...row };
    for (const key of referenceKeys) if (key in next) next[key] = resolve(next[key]);
    if (Array.isArray(next.memberIds)) next.memberIds = next.memberIds.map(resolve);
    for (const key of ['aircraft', 'equipment', 'capabilities']) if (Array.isArray(next[key])) next[key] = (next[key] as unknown[]).map((part) => convert(object(part)));
    if (next.position) next.position = convert(object(next.position));
    return next;
  };
  const parsed = drafts.map((row, i) => {
    try { return militaryRecordSchema.parse(convert(row)); }
    catch (error) { throw Error('Record ' + (i + 1) + ' (' + (row.name ?? 'unnamed') + '): ' + (error instanceof Error ? error.message : String(error))); }
  });
  const next = { ...state, records: [...state.records, ...parsed] };
  return { state: next, count: parsed.length, skipped, warnings: validateMilitary(next) };
}
