import { z } from 'zod';
import type { Feature, Layer } from './model.js';

type Field = { key: string; label: string } & (
  | { type: 'text' }
  | { type: 'longtext' }
  | { type: 'date' }
  | { type: 'timestamp' }
  | { type: 'boolean' }
  | { type: 'number'; min?: number; integer?: boolean }
);

const ownership: Field[] = [
  { key: 'owner', label: 'Owner or sovereign faction', type: 'text' },
  { key: 'controller', label: 'Current controller', type: 'text' },
];
const condition: Field = { key: 'condition', label: 'Operational condition', type: 'text' };
const source: Field = { key: 'source', label: 'Source', type: 'text' };
const notes: Field = { key: 'notes', label: 'Notes', type: 'longtext' };
const territory: Field[] = [...ownership,
  { key: 'occupationStatus', label: 'Occupation status', type: 'text' },
  { key: 'effectiveDate', label: 'Effective date', type: 'date' }, source, notes];
const transport: Field[] = [
  { key: 'classification', label: 'Transport classification', type: 'text' },
  condition, { key: 'capacity', label: 'Transport capacity', type: 'number', min: 0 },
  { key: 'capacityUnit', label: 'Capacity unit', type: 'text' }, source, notes,
];
const availability: Field[] = [
  { key: 'effectiveDate', label: 'Available from', type: 'date' },
  { key: 'endDate', label: 'Available until', type: 'date' },
  { key: 'crossing', label: 'Crossing type (bridge, ford, ferry, causeway, canal, tunnel, none)', type: 'text' },
  { key: 'bridgeId', label: 'Bridge ID', type: 'text' },
  { key: 'confidence', label: 'Source confidence (documented, interpreted, provisional, fictional)', type: 'text' },
];
const landTransport: Field[] = [...transport, ...availability,
  { key: 'startNodeId', label: 'Start junction ID', type: 'text' },
  { key: 'endNodeId', label: 'End junction ID', type: 'text' },
];
const utcTimestamp = z.string().datetime({ offset: true });

const fieldsByCategory: Partial<Record<Layer['kind'], readonly Field[]>> = {
  Installations: [
    { key: 'stationType', label: 'Installation category', type: 'text' },
    { key: 'elevationM', label: 'Elevation (m)', type: 'number' },
    ...ownership, { key: 'status', label: 'Operational status', type: 'text' }, source, notes,
  ],
  Roads: [
    { key: 'surface', label: 'Road surface', type: 'text' },
    { key: 'lanes', label: 'Number of lanes', type: 'number', min: 1, integer: true },
    ...landTransport,
  ],
  'Sea lanes': [
    { key: 'routeType', label: 'Route type', type: 'text' },
    { key: 'seasonal', label: 'Seasonal route', type: 'boolean' },
    ...transport,
  ],
  Railways: landTransport,
  Rivers: [...transport, ...availability,
    { key: 'navigable', label: 'Documented navigability', type: 'boolean' },
    { key: 'widthMeters', label: 'Documented width (m)', type: 'number', min: 0 },
    { key: 'meanDischargeM3s', label: 'Estimated mean discharge (m³/s)', type: 'number', min: 0 },
    { key: 'drainageKm2', label: 'Upstream drainage (km²)', type: 'number', min: 0 },
  ],
  Territories: territory,
  Occupation: territory,
  'Contested areas': territory,
  Resources: [
    { key: 'resourceType', label: 'Resource type', type: 'text' }, ...ownership,
    { key: 'productionPotential', label: 'Production potential', type: 'number', min: 0 },
    { key: 'productionUnit', label: 'Production unit', type: 'text' }, condition, source, notes,
  ],
  Regions: [
    { key: 'regionType', label: 'Region type', type: 'text' },
    { key: 'regionalTimestamp', label: 'Regional timestamp (ISO 8601)', type: 'timestamp' },
    { key: 'description', label: 'Description', type: 'longtext' }, source,
  ],
};

function accepts(field: Field, value: unknown): boolean {
  if (field.type === 'text')
    return typeof value === 'string' && !!value.trim() && !/[\r\n]/.test(value);
  if (field.type === 'longtext') return typeof value === 'string' && !!value.trim();
  if (field.type === 'date') {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(value);
    return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value;
  }
  if (field.type === 'timestamp') return utcTimestamp.safeParse(value).success;
  if (field.type === 'boolean') return typeof value === 'boolean';
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    (!field.integer || Number.isSafeInteger(value)) &&
    (field.min === undefined || value >= field.min)
  );
}

export function featurePropertyEditor(kind: Layer['kind'], properties: Feature['properties']) {
  const additional = { ...properties };
  const category = fieldsByCategory[kind];
  const fields = category
    ? category.map((field) => {
        const value = properties[field.key];
        if (!accepts(field, value))
          return { ...field, input: '', hasImportedValue: Object.hasOwn(properties, field.key) };
        delete additional[field.key];
        const input = field.type === 'longtext' ? String(value).replace(/\r\n?/g, '\n') : String(value);
        return { ...field, input, hasImportedValue: false };
      })
    : [];
  return { fields, additional };
}

function parseField(field: Field, input: string): string | number | boolean {
  if (field.type === 'text' || field.type === 'longtext') return input;
  if (field.type === 'date' || field.type === 'timestamp') {
    if (!accepts(field, input)) throw Error(`Enter a valid ${field.label.toLowerCase()}.`);
    return input;
  }
  if (field.type === 'boolean') {
    if (input === 'true' || input === 'false') return input === 'true';
    throw Error(`Choose Yes or No for ${field.label.toLowerCase()}.`);
  }
  const value = Number(input);
  if (!accepts(field, value)) {
    if (field.min === 1 && field.integer) throw Error('Enter a positive whole number of lanes.');
    if (field.min === 0) throw Error(`Enter a nonnegative number for ${field.label.toLowerCase()}.`);
    throw Error(`Enter a finite number for ${field.label.toLowerCase()}.`);
  }
  return value;
}

export function editFeatureProperties(
  kind: Layer['kind'],
  original: Feature['properties'],
  additionalJson: string,
  readField: (key: string) => string
): Feature['properties'] {
  const editor = featurePropertyEditor(kind, original);
  const additional: unknown = additionalJson === JSON.stringify(editor.additional, null, 2)
    ? editor.additional
    : JSON.parse(additionalJson);
  if (!additional || typeof additional !== 'object' || Array.isArray(additional))
    throw Error('Properties must be a JSON object.');
  const properties: Feature['properties'] = { ...additional };

  for (const field of editor.fields) {
    if (field.input && Object.hasOwn(properties, field.key))
      throw Error(`Use the ${field.label} field to edit “${field.key}”.`);

    const input = readField(field.key);
    if (input === field.input) {
      if (field.input) properties[field.key] = original[field.key];
    } else if (input.trim()) {
      properties[field.key] = parseField(field, input.trim());
    } else if (field.input) {
      delete properties[field.key];
    }
  }
  return properties;
}
