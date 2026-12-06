import { z } from 'zod';
import { parseCsv } from '../military/interchange.js';
import { catalogEntityTypes, characteristicByKey, dictionaryRevision, characteristics, characteristicsFor, researchCharacteristicsFor, toCanonical, type CatalogEntityType } from './dictionary.js';

/**
 * The research interchange format (`pacific-atlas-research`, version 1). Research sessions return one dataset per
 * file; JSON is primary and CSV (one observation per row) is accepted for tabular data. Every value is an observation
 * that names its source, confidence and conditions. Unknown is an explicit status with a null value and is never zero.
 */
export const researchFormat = 'pacific-atlas-research';
export const researchFormatVersion = 1;
export const valueStatuses = ['Reported', 'Estimate', 'Unknown', 'Not applicable'] as const;
export const confidenceLevels = ['High', 'Medium', 'Low'] as const;
export const identificationStatuses = ['Exact', 'Probable', 'Generic', 'Unidentified'] as const;
export const sourceKinds = ['Primary', 'Official', 'Reference work', 'Secondary', 'Online', 'Other'] as const;

export const catalogIdPattern = /^[a-z0-9][a-z0-9._-]*(:[a-z0-9][a-z0-9._-]*)+$/;
const catalogId = z.string().regex(catalogIdPattern, 'Use lowercase segments separated by colons, e.g. aircraft:ki-43-i.').max(200);
const text = z.string().trim().min(1).max(4000);
const day = z.string().regex(/^\d{4}(-\d{2}(-\d{2})?)?$/, 'Use YYYY, YYYY-MM or YYYY-MM-DD.');

export const researchSourceSchema = z.object({
  id: z.string().trim().min(1).max(80), citation: text, url: z.string().url().optional(), kind: z.enum(sourceKinds).optional(),
  accessed: day.optional(), note: text.optional(),
}).strict();
export const conditionsSchema = z.object({
  speedKnots: z.number().finite().nonnegative().optional(), altitudeMeters: z.number().finite().optional(), load: text.optional(),
  equipmentId: catalogId.optional(), resourceId: z.string().trim().min(1).optional(), formationId: catalogId.optional(),
  activity: z.string().trim().min(1).optional(), text: text.optional(),
  /** External tank configuration an external fuel observation describes, e.g. "1 x 200 L ventral drop tank". */
  externalFuel: text.optional(),
}).strict();
export const observationSchema = z.object({
  id: z.string().trim().min(1).max(120).optional(),
  characteristic: z.string().trim().min(1),
  value: z.union([z.number().finite(), z.string(), z.boolean(), z.null()]),
  unit: z.string().trim().min(1).optional(),
  valueStatus: z.enum(valueStatuses),
  minimum: z.number().finite().optional(), maximum: z.number().finite().optional(),
  conditions: conditionsSchema.optional(),
  applicableFrom: day.optional(), applicableTo: day.optional(),
  sourceIds: z.array(z.string().trim().min(1)).default([]),
  confidence: z.enum(confidenceLevels),
  note: text.optional(),
}).strict();
export const researchEntrySchema = z.object({
  catalogId, entityType: z.enum(catalogEntityTypes), name: text,
  variant: text.optional(), variantOf: catalogId.optional(), nationality: text.optional(),
  aliases: z.array(text).default([]),
  /** Inventory items this entry identifies (from the research inventory files). */
  inventoryIds: z.array(z.string().trim().min(1)).default([]),
  identification: z.object({ status: z.enum(identificationStatuses), note: text.optional() }).strict().optional(),
  observations: z.array(observationSchema).default([]),
  notes: text.optional(),
}).strict();
export const researchDatasetSchema = z.object({
  format: z.literal(researchFormat), formatVersion: z.literal(researchFormatVersion),
  datasetId: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,119}$/, 'Use lowercase letters, digits, dots, underscores and hyphens.'),
  title: text, preparedBy: text.optional(), preparedAt: day.optional(), inventoryVersion: text.optional(),
  /** Characteristic dictionary revision the dataset was prepared against (see `dictionaryRevision`). */
  dictionaryRevision: z.number().int().positive().optional(),
  sources: z.array(researchSourceSchema).default([]),
  entries: z.array(researchEntrySchema).min(1),
  notes: text.optional(),
}).strict();
export type ResearchDataset = z.infer<typeof researchDatasetSchema>;
export type ResearchEntry = z.infer<typeof researchEntrySchema>;
export type Observation = z.infer<typeof observationSchema>;

/** An observation after validation: `canonical` holds the value in the dictionary unit; the original stays as received. */
export type NormalizedObservation = Observation & { id: string; canonical: number | string | boolean | null; canonicalUnit?: string };
export type Issue = { level: 'error' | 'warning'; path: string; message: string };
export type ValidatedDataset = { dataset?: ResearchDataset; entries: ValidatedEntry[]; issues: Issue[] };
export type ValidatedEntry = Omit<ResearchEntry, 'observations'> & { observations: NormalizedObservation[] };

/** Validate structure, characteristics, units, ranges, statuses and source references. Nothing is defaulted. */
export function validateResearch(input: unknown): ValidatedDataset {
  const parsed = researchDatasetSchema.safeParse(input);
  if (!parsed.success) return { entries: [], issues: parsed.error.issues.map((item) => ({ level: 'error', path: item.path.join('.'), message: item.message })) };
  const dataset = parsed.data, issues: Issue[] = [];
  if (dataset.dictionaryRevision !== undefined && dataset.dictionaryRevision < dictionaryRevision)
    issues.push({ level: 'warning', path: 'dictionaryRevision', message: 'Prepared against characteristic dictionary revision ' + dataset.dictionaryRevision +
      '; the current revision is ' + dictionaryRevision + '. Retired characteristics are kept as evidence only.' });
  if (dataset.dictionaryRevision !== undefined && dataset.dictionaryRevision > dictionaryRevision)
    issues.push({ level: 'error', path: 'dictionaryRevision', message: 'Prepared against characteristic dictionary revision ' + dataset.dictionaryRevision + ', newer than this application (' + dictionaryRevision + ').' });
  const sourceIds = new Set<string>();
  for (const [i, source] of dataset.sources.entries()) {
    if (sourceIds.has(source.id)) issues.push({ level: 'error', path: 'sources.' + i, message: 'Duplicate source ID ' + source.id + '.' });
    sourceIds.add(source.id);
  }
  const ids = new Set<string>();
  const entries = dataset.entries.map((entry, e) => {
    const at = 'entries.' + e;
    if (ids.has(entry.catalogId)) issues.push({ level: 'error', path: at, message: 'Duplicate catalog ID ' + entry.catalogId + ' in the dataset.' });
    ids.add(entry.catalogId);
    if (!entry.catalogId.startsWith(entry.entityType + ':')) issues.push({ level: 'error', path: at + '.catalogId', message: entry.catalogId + ' must start with "' + entry.entityType + ':".' });
    if (entry.variantOf === entry.catalogId) issues.push({ level: 'error', path: at + '.variantOf', message: 'An entry cannot be a variant of itself.' });
    const allowed = new Set(characteristicsFor(entry.entityType).filter((item) => item.research || item.retired).map((item) => item.key));
    const observations = entry.observations.map((obs, o): NormalizedObservation => {
      const path = at + '.observations.' + o;
      const error = (message: string) => issues.push({ level: 'error', path, message });
      const warn = (message: string) => issues.push({ level: 'warning', path, message });
      const id = obs.id ?? dataset.datasetId + ':' + entry.catalogId + ':' + o;
      const definition = characteristicByKey.get(obs.characteristic);
      const base = { ...obs, id, canonical: null as NormalizedObservation['canonical'], canonicalUnit: definition?.unit };
      if (!definition) { error('Unknown characteristic "' + obs.characteristic + '".'); return base; }
      if (definition.nature === 'Gameplay rule') { error(obs.characteristic + ' is a gameplay rule and is not accepted from research.'); return base; }
      if (definition.retired) warn(obs.characteristic + ' is retired. The observation is kept as archival evidence and is not applied to scenarios.');
      if (!allowed.has(obs.characteristic)) { error(obs.characteristic + ' does not apply to ' + entry.entityType + '.'); return base; }
      for (const ref of obs.sourceIds) if (!sourceIds.has(ref)) error('Unknown source ID ' + ref + '.');
      if (obs.applicableFrom && obs.applicableTo && obs.applicableFrom > obs.applicableTo) error('applicableFrom is after applicableTo.');
      if (obs.valueStatus === 'Unknown' || obs.valueStatus === 'Not applicable') {
        if (obs.value !== null) error(obs.valueStatus + ' observations must have a null value.');
        return base;
      }
      if (obs.value === null) { error(obs.valueStatus + ' observations need a value. Use valueStatus "Unknown" for unknown values.'); return base; }
      if (obs.valueStatus === 'Reported' && !obs.sourceIds.length) error('Reported values must cite at least one source.');
      if (obs.valueStatus === 'Estimate' && !obs.note) warn('Explain the basis of the estimate in note.');
      if (definition.curve && obs.conditions?.speedKnots === undefined) error(obs.characteristic + ' needs conditions.speedKnots.');
      if (obs.characteristic === 'authorizedEquipment' && !obs.conditions?.equipmentId) error('authorizedEquipment needs conditions.equipmentId.');
      if (definition.condition === 'externalFuel' && !obs.conditions?.externalFuel) error(obs.characteristic + ' needs conditions.externalFuel naming the external tank configuration.');
      switch (definition.type) {
        case 'number': case 'integer': {
          if (typeof obs.value !== 'number') { error(obs.characteristic + ' must be a number.'); return base; }
          if (definition.unit && !obs.unit) { error(obs.characteristic + ' needs a unit (' + [definition.unit, ...Object.keys(definition.units ?? {})].filter((v, i, a) => a.indexOf(v) === i).join(', ') + ').'); return base; }
          const canonical = toCanonical(definition, obs.value, obs.unit);
          if (canonical === undefined) { error('Unit "' + obs.unit + '" is not accepted for ' + obs.characteristic + '.'); return base; }
          const range = [obs.minimum, obs.maximum].map((v) => v === undefined ? undefined : toCanonical(definition, v, obs.unit));
          if (obs.minimum !== undefined && obs.maximum !== undefined && obs.minimum > obs.maximum) error('minimum is greater than maximum.');
          if ((definition.minimum !== undefined && canonical < definition.minimum) || (definition.maximum !== undefined && canonical > definition.maximum))
            error(obs.characteristic + ' ' + round(canonical) + ' ' + (definition.unit ?? '') + ' is outside ' + definition.minimum + '–' + definition.maximum + '.');
          if (definition.type === 'integer' && obs.unit === definition.unit && !Number.isInteger(obs.value)) error(obs.characteristic + ' must be a whole number.');
          if (range.some((v) => v !== undefined && (canonical < (range[0] ?? -Infinity) || canonical > (range[1] ?? Infinity)))) warn('The value lies outside its stated range.');
          return { ...base, canonical: definition.type === 'integer' ? Math.round(canonical) : round(canonical) };
        }
        case 'boolean':
          if (typeof obs.value !== 'boolean') { error(obs.characteristic + ' must be true or false.'); return base; }
          return { ...base, canonical: obs.value };
        case 'enum':
          if (typeof obs.value !== 'string' || !definition.enum?.includes(obs.value)) { error(obs.characteristic + ' must be one of ' + definition.enum?.join(', ') + '.'); return base; }
          return { ...base, canonical: obs.value };
        case 'date':
          if (typeof obs.value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(obs.value)) { error(obs.characteristic + ' must be a date (YYYY-MM-DD).'); return base; }
          return { ...base, canonical: obs.value };
        default:
          if (typeof obs.value !== 'string' || !obs.value.trim()) { error(obs.characteristic + ' must be text.'); return base; }
          return { ...base, canonical: obs.value.trim() };
      }
    });
    return { ...entry, observations };
  });
  return { dataset, entries, issues };
}
const round = (value: number) => Math.round(value * 1e6) / 1e6;

const list = (value: string | undefined) => value?.split(';').map((item) => item.trim()).filter(Boolean) ?? [];
const num = (value: string | undefined) => value === undefined || value.trim() === '' ? undefined : Number(value);
/** CSV columns for observation rows. Lists use semicolons. */
export const csvColumns = ['catalogId', 'entityType', 'name', 'variant', 'variantOf', 'nationality', 'aliases', 'inventoryIds', 'identification',
  'characteristic', 'value', 'unit', 'valueStatus', 'minimum', 'maximum', 'speedKnots', 'altitudeMeters', 'load', 'equipmentId', 'resourceId',
  'formationId', 'activity', 'externalFuel', 'conditions', 'applicableFrom', 'applicableTo', 'sourceIds', 'confidence', 'note'] as const;

/**
 * Convert a CSV observation table (and an optional source table with id, citation, url, kind, accessed, note) into a
 * dataset object for `validateResearch`. Rows sharing a catalogId form one entry. An empty value cell is null, never zero.
 */
export function researchFromCsv(observationsCsv: string, meta: { datasetId: string; title: string; sourcesCsv?: string }): unknown {
  const table = parseCsv(observationsCsv);
  const unknown = table.columns.filter((column) => !(csvColumns as readonly string[]).includes(column));
  if (unknown.length) throw Error('Unknown CSV columns: ' + unknown.join(', ') + '.');
  const rows = table.rows.map((row) => Object.fromEntries(table.columns.map((column, i) => [column, row[i]?.trim() || undefined])) as Partial<Record<typeof csvColumns[number], string>>);
  const entries = new Map<string, Record<string, unknown> & { observations: unknown[] }>();
  for (const row of rows) {
    if (!row.catalogId) throw Error('Every CSV row needs a catalogId.');
    let entry = entries.get(row.catalogId);
    if (!entry) {
      entry = { catalogId: row.catalogId, entityType: row.entityType, name: row.name ?? row.catalogId, variant: row.variant, variantOf: row.variantOf,
        nationality: row.nationality, aliases: list(row.aliases), inventoryIds: list(row.inventoryIds),
        identification: row.identification ? { status: row.identification } : undefined, observations: [] };
      entries.set(row.catalogId, entry);
    }
    if (!row.characteristic) continue;
    const definition = characteristicByKey.get(row.characteristic);
    const raw = row.value;
    const value = raw === undefined ? null : definition?.type === 'number' || definition?.type === 'integer' ? Number(raw)
      : definition?.type === 'boolean' ? (raw.toLowerCase() === 'true' ? true : raw.toLowerCase() === 'false' ? false : raw) : raw;
    const conditions = Object.fromEntries(Object.entries({ speedKnots: num(row.speedKnots), altitudeMeters: num(row.altitudeMeters), load: row.load,
      equipmentId: row.equipmentId, resourceId: row.resourceId, formationId: row.formationId, activity: row.activity, externalFuel: row.externalFuel, text: row.conditions })
      .filter(([, v]) => v !== undefined));
    entry.observations.push({ characteristic: row.characteristic, value, unit: row.unit, valueStatus: row.valueStatus,
      minimum: num(row.minimum), maximum: num(row.maximum), conditions: Object.keys(conditions).length ? conditions : undefined,
      applicableFrom: row.applicableFrom, applicableTo: row.applicableTo, sourceIds: list(row.sourceIds), confidence: row.confidence, note: row.note });
  }
  const strip = (value: Record<string, unknown>) => Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined));
  let sources: unknown[] = [];
  if (meta.sourcesCsv) {
    const st = parseCsv(meta.sourcesCsv);
    sources = st.rows.map((row) => strip(Object.fromEntries(st.columns.map((column, i) => [column, row[i]?.trim() || undefined]))));
  }
  return { format: researchFormat, formatVersion: researchFormatVersion, datasetId: meta.datasetId, title: meta.title, sources,
    entries: [...entries.values()].map((entry) => strip({ ...entry, observations: entry.observations.map((o) => strip(o as Record<string, unknown>)) })) };
}

/** Read a research file: a JSON dataset, or a CSV observation table. */
export function readResearchFile(name: string, content: string, sourcesCsv?: string) {
  if (/\.csv$/i.test(name)) {
    const base = name.replace(/\.csv$/i, '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[^a-z0-9]+/, '') || 'csv-import';
    return validateResearch(researchFromCsv(content, { datasetId: base, title: name, sourcesCsv }));
  }
  let value: unknown;
  try { value = JSON.parse(content); } catch { return { entries: [], issues: [{ level: 'error' as const, path: '', message: 'The file is not valid JSON.' }] }; }
  return validateResearch(value);
}

/** A JSON Schema (draft 2020-12) equivalent of the research format, generated from the dictionary. */
export function researchJsonSchema() {
  const researchable = characteristics.filter((item) => item.research);
  const perType = catalogEntityTypes.map((type) => ({
    if: { properties: { entityType: { const: type } } },
    then: { properties: { observations: { items: { properties: { characteristic: { enum: researchCharacteristicsFor(type).map((item) => item.key) } } } } } },
  }));
  const units = researchable.filter((item) => item.unit).map((item) => ({
    if: { properties: { characteristic: { const: item.key }, valueStatus: { enum: ['Reported', 'Estimate'] } }, required: ['characteristic', 'valueStatus'] },
    then: { required: ['unit', 'value'], properties: { unit: { enum: [...new Set([item.unit!, ...Object.keys(item.units ?? {})])] }, value: { type: 'number' } } },
  }));
  const configured = researchable.filter((item) => item.condition).map((item) => ({
    if: { properties: { characteristic: { const: item.key }, valueStatus: { enum: ['Reported', 'Estimate'] } }, required: ['characteristic', 'valueStatus'] },
    then: { required: ['conditions'], properties: { conditions: { required: [item.condition!] } } },
  }));
  const str = { type: 'string', minLength: 1 };
  const dayPattern = '^\\d{4}(-\\d{2}(-\\d{2})?)?$';
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: 'https://pacific-atlas.invalid/schemas/research-dataset.v1.json',
    title: 'Pacific Atlas research dataset, version 1 (characteristic dictionary revision ' + dictionaryRevision + ')',
    type: 'object', additionalProperties: false,
    required: ['format', 'formatVersion', 'datasetId', 'title', 'entries'],
    properties: {
      format: { const: researchFormat }, formatVersion: { const: researchFormatVersion },
      datasetId: { type: 'string', pattern: '^[a-z0-9][a-z0-9._-]{0,119}$' }, title: str, preparedBy: str,
      preparedAt: { type: 'string', pattern: dayPattern }, inventoryVersion: str, dictionaryRevision: { type: 'integer', minimum: 1, maximum: dictionaryRevision }, notes: str,
      sources: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['id', 'citation'], properties: {
        id: str, citation: str, url: { type: 'string', format: 'uri' }, kind: { enum: [...sourceKinds] }, accessed: { type: 'string', pattern: dayPattern }, note: str } } },
      entries: { type: 'array', minItems: 1, items: { $ref: '#/$defs/entry' } },
    },
    $defs: {
      entry: {
        type: 'object', additionalProperties: false, required: ['catalogId', 'entityType', 'name'],
        properties: {
          catalogId: { type: 'string', pattern: catalogIdPattern.source }, entityType: { enum: [...catalogEntityTypes] }, name: str,
          variant: str, variantOf: { type: 'string', pattern: catalogIdPattern.source }, nationality: str,
          aliases: { type: 'array', items: str }, inventoryIds: { type: 'array', items: str },
          identification: { type: 'object', additionalProperties: false, required: ['status'], properties: { status: { enum: [...identificationStatuses] }, note: str } },
          observations: { type: 'array', items: { $ref: '#/$defs/observation' } }, notes: str,
        },
        allOf: perType,
      },
      observation: {
        type: 'object', additionalProperties: false, required: ['characteristic', 'value', 'valueStatus', 'confidence'],
        properties: {
          id: str, characteristic: { enum: researchable.map((item) => item.key) },
          value: { type: ['number', 'string', 'boolean', 'null'] }, unit: str, valueStatus: { enum: [...valueStatuses] },
          minimum: { type: 'number' }, maximum: { type: 'number' },
          conditions: { type: 'object', additionalProperties: false, properties: { speedKnots: { type: 'number', minimum: 0 }, altitudeMeters: { type: 'number' },
            load: str, equipmentId: { type: 'string', pattern: catalogIdPattern.source }, resourceId: str, formationId: { type: 'string', pattern: catalogIdPattern.source }, activity: str, externalFuel: str, text: str } },
          applicableFrom: { type: 'string', pattern: dayPattern }, applicableTo: { type: 'string', pattern: dayPattern },
          sourceIds: { type: 'array', items: str }, confidence: { enum: [...confidenceLevels] }, note: str,
        },
        allOf: [
          { if: { properties: { valueStatus: { enum: ['Unknown', 'Not applicable'] } } }, then: { properties: { value: { type: 'null' } } } },
          { if: { properties: { valueStatus: { const: 'Reported' } } }, then: { properties: { sourceIds: { minItems: 1 }, value: { not: { type: 'null' } } }, required: ['sourceIds'] } },
          ...units, ...configured,
        ],
      },
    },
  };
}

export type { CatalogEntityType };
