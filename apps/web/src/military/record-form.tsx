import React, { useMemo, useState } from 'react';
import { entityKinds, isEntity, recordMetadata, templateKinds, type MilitaryRecord, type RecordKind } from '../../../../packages/domain/military/schema.js';
import { aviationCapacity, type Location } from '../../../../packages/domain/military/operations.js';
import { byKind, capacityFields, commonFields, field, installationFields, inventoryFields, ruleFields, overrideFields, readPath, ref, writePath, type Draft, type Field } from './fields.js';
import { ReferencePicker } from './reference-picker.js';

export function Fields({ fields, draft, change, records }: {
  fields: Field[]; draft: Draft; change: (key: string, value: unknown) => void; records: MilitaryRecord[];
}) {
  return <div className="mil-form-grid">{fields.map((entry) => {
    const value = readPath(draft, entry.key);
    const candidates = entry.refs ? records.filter((record) => entry.refs!.includes(record.kind) && record.id !== draft.id) : undefined;
    if (candidates && !entry.multiple && (candidates.length > 60 ||
        new Set(candidates.map((record) => record.name.trim().toLowerCase())).size < candidates.length)) return <ReferencePicker key={entry.key} label={entry.label}
      choices={candidates} records={records} value={String(value ?? '')} change={(id) => change(entry.key, id || undefined)} />;
    const options = candidates ? candidates.map((record) => ({ value: record.id, label: record.name }))
      : entry.choices?.map((option) => ({ value: option, label: option }));
    if (entry.type === 'boolean') return <label key={entry.key}>{entry.label}
      <select aria-label={entry.label} value={value === undefined ? '' : String(value)} onChange={(event) => change(entry.key, event.target.value === '' ? undefined : event.target.value === 'true')}>
        <option value="">Unspecified</option><option value="true">Yes</option><option value="false">No</option>
      </select></label>;
    return <label key={entry.key}>{entry.label}
      {options ? <select aria-label={entry.label} multiple={entry.multiple} value={entry.multiple ? (Array.isArray(value) ? value : []) : String(value ?? '')}
        onChange={(event) => change(entry.key, entry.multiple ? Array.from(event.target.selectedOptions, (option) => option.value) : event.target.value || undefined)}>
        {!entry.multiple && <option value="">Unassigned</option>}
        {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select> : entry.type === 'notes' ? <textarea rows={2} value={String(value ?? '')}
        onChange={(event) => change(entry.key, event.target.value || undefined)} />
        : <input type={entry.type ?? 'text'} step={entry.type === 'number' ? 'any' : undefined}
          value={String(value ?? (entry.type === 'color' ? '#8dc6cc' : ''))}
          onChange={(event) => change(entry.key, event.target.value === '' ? undefined
            : entry.type === 'number' ? event.target.valueAsNumber : event.target.value)} />}
    </label>;
  })}</div>;
}

function Rows({ label, fields, rows, initial, change, records }: {
  label: string; fields: Field[]; rows: Draft[]; initial: Draft; change: (value: Draft[]) => void; records: MilitaryRecord[];
}) {
  return <details className="mil-section">
    <summary>{label} ({rows.length})</summary>
    {rows.map((row, index) => <fieldset key={index}>
      <legend>{label} {index + 1}</legend>
      <Fields fields={fields.map((entry) => entry.key === 'default' && label === 'Custom field'
        ? { ...entry, type: row.type === 'number' ? 'number' : row.type === 'boolean' ? 'boolean' : 'text' } : entry)} draft={row} records={records}
        change={(key, value) => {
          let next = writePath(row, key, value);
          if (label === 'Capability' && key === 'templateId') {
            const template = records.find((item) => item.id === value);
            if (template?.kind === 'capability-template') next = { ...next, category: template.capability.category };
          }
          change(rows.map((item, i) => i === index ? next : item));
        }} />
      <button type="button" onClick={() => change(rows.filter((_, i) => index !== i))}>Remove row {index + 1}</button>
    </fieldset>)}
    <button type="button" onClick={() => change([...rows, initial])}>Add {label.toLowerCase()} row</button>
  </details>;
}

interface Props {
  kind: RecordKind;
  original?: MilitaryRecord;
  initial?: Draft;
  records: MilitaryRecord[];
  location: Location;
  resolvedHeading?: number;
  save: (draft: unknown) => void | Promise<void>;
  cancel: () => void;
}
const Json = ({ label, value, change }: { label: string; value: string; change: (value: string) => void }) =>
  <label>{label}<textarea rows={4} value={value} onChange={(event) => change(event.target.value)} /></label>;

export function RecordForm({ kind, original, initial, records, location, resolvedHeading, save, cancel }: Props) {
  const [draft, setDraft] = useState<Draft>(() => ({
    ...initial, ...original, kind,
    ...(entityKinds.some((entry) => entry === kind) && !original && !initial?.position ? { position: { mode: 'independent', coordinates: location } } : {}),
  }));
  const [advanced, setAdvanced] = useState(JSON.stringify(original?.additional ?? initial?.additional ?? {}, null, 2));
  const [customValues, setCustomValues] = useState(JSON.stringify(original && 'values' in original ? original.values : {}, null, 2));
  const [entityValues, setEntityValues] = useState(JSON.stringify(original && isEntity(original) ? original.customValues ?? {} : {}, null, 2));
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const change = (key: string, value: unknown) => setDraft((old) => writePath(old, key, value));
  const rows = (key: string, label: string, fields: Field[], initial: Draft) => <Rows label={label} fields={fields}
    rows={(readPath(draft, key) as Draft[] | undefined) ?? []} initial={initial} records={records} change={(value) => change(key, value)} />;
  const position = draft.position as { mode: string; frame?: string; coordinates?: (number | undefined)[] } | undefined;
  const hosts = useMemo(() => {
    // Air units: aviation hosts, or any ship or naval formation that carries them as cargo. Ground units: embarked on ships.
    if (kind === 'ground') return records.filter((record) => record.kind === 'ship' || record.kind === 'naval');
    if (kind !== 'air') return [];
    const index = new Map(records.map((record) => [record.id, record]));
    return records.filter((record) => record.kind === 'ship' || record.kind === 'naval' || aviationCapacity(record, index) !== undefined);
  }, [kind, records]);
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (saving) return;
    setError('');
    setSaving(true);
    try {
      const metadata = recordMetadata(original ? 'edit' : 'create', original);
      const input = { ...draft, ...metadata, additional: JSON.parse(advanced) } as Draft;
      if (templateKinds.some((entry) => entry === kind)) input.values = JSON.parse(customValues);
      if (kind === 'ship' || kind === 'ground') {
        const values = JSON.parse(entityValues);
        if (!values || typeof values !== 'object' || Array.isArray(values)) throw Error('Custom overrides must be a JSON object.');
        input.customValues = Object.keys(values).length ? values : undefined;
      }
      if (original && isEntity(original) && Array.isArray(input.inventories)) {
        const incoming = input.inventories as typeof original.inventories;
        const modified = incoming.find((row) => row.quantity !== (original.inventories.find((prior) => prior.resource === row.resource && prior.unit === row.unit)?.quantity ?? 0));
        const removed = original.inventories.find((row) => !incoming.some((next) => next.resource === row.resource && next.unit === row.unit));
        if (modified || removed) {
          const row = (modified ?? removed)!;
          input.lastAction = 'inventory';
          input.lastInventoryAdjustment = { resource: row.resource, unit: row.unit, current: modified?.quantity ?? 0,
            previous: original.inventories.find((prior) => prior.resource === row.resource && prior.unit === row.unit)?.quantity ?? 0, at: metadata.updatedAt };
        }
      }
      await save(input);
    } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
    finally { setSaving(false); }
  }
  return <form className="mil-record-form" onSubmit={submit}>
    <label>Name <input required value={String(draft.name ?? '')} onChange={(event) => change('name', event.target.value)} /></label>
    <Fields fields={[...commonFields.slice(0, 1), ...byKind[kind]]} draft={draft} change={change} records={records} />
    {position && <fieldset>
      <legend>Physical position</legend>
      {kind !== 'installation' && <label>Position mode
        <select aria-label="Position mode" value={position.mode} onChange={(event) => {
          const mode = event.target.value;
          setDraft((old) => ({ ...old, ...(mode === 'independent' && position.mode !== 'independent' && (kind === 'ship' || kind === 'naval')
            ? { heading: resolvedHeading, headingOffset: undefined } : {}),
          position: mode === 'independent' ? { mode, coordinates: location } : { mode },
          }));
        }}>
          <option value="independent">Independent</option>
          {kind !== 'air' && <option value="formation-relative">Formation relative</option>}
          {kind === 'air' && <option value="hosted">Hosted or embarked</option>}
          {kind === 'ground' && <option value="hosted">Embarked</option>}
        </select>
      </label>}
      {position.mode === 'independent' && <div className="mil-form-grid">
        {['Longitude', 'Latitude'].map((label, i) => <label key={label}>{label}
          <input required type="number" step="any" min={i ? -90 : -180} max={i ? 90 : 180}
            value={position.coordinates?.[i] ?? ''} onChange={(event) => {
              const coords = [...(position.coordinates ?? location)];
              coords[i] = event.target.value === '' ? undefined : event.target.valueAsNumber;
              change('position', { ...position, coordinates: coords });
            }} />
        </label>)}
      </div>}
      {position.mode === 'formation-relative' && <>
        {(kind === 'naval' || kind === 'ship') && <label>Offset frame<select aria-label="Offset frame" value={position.frame ?? 'geographic'}
          onChange={(event) => change('position', { ...position, frame: event.target.value, offsetMeters: undefined })}>
          <option value="geographic">Geographic</option><option value="formation-local">Formation local</option></select></label>}
        <Fields draft={draft} change={change} records={records} fields={[
          ref('position.formationId', 'Physical formation', kind === 'ground' ? 'ground' : 'naval'),
          ...(position.frame === 'formation-local'
            ? [field('position.offsetMeters.forward', 'Forward offset (m)', 'number'), field('position.offsetMeters.starboard', 'Starboard offset (m)', 'number')]
            : [field('position.offsetMeters.east', 'East offset (m)', 'number'), field('position.offsetMeters.north', 'North offset (m)', 'number')]),
        ]} />
      </>}
      {position.mode === 'hosted' && <Fields draft={draft} change={change}
        records={hosts}
        fields={[kind === 'ground' ? ref('position.hostId', 'Ship or naval formation', 'ship', 'naval')
          : ref('position.hostId', 'Aviation host or transport', 'ship', 'installation', 'naval')]} />}
    </fieldset>}
    {position && rows('inventories', 'Inventory', inventoryFields, { quantity: 0 })}
    {(position || templateKinds.some((entry) => entry === kind)) && <>
      {rows('resourceProfile.capacities', 'Resource capacity', capacityFields, { resourceId: 'ground-fuel' })}
      {rows('resourceProfile.rules', 'Consumption rule', ruleFields, { resourceId: 'ground-fuel', activity: 'Moving', status: 'Provisional' })}
      <p>Consumption rules are scenario game data in the resource's base unit (ship fuel t, ground and aviation fuel L, supplies t). Nothing is consumed without a rule;
        ship fuel while moving comes from the ship class fuel profile. Terrain modifiers can be added through JSON import.</p>
    </>}
    {kind === 'ship' && <p>Use an inventory row with resource ID <code>ship-fuel</code> and unit <code>t</code> or <code>kg</code> for current fuel.</p>}
    {(kind === 'ground' || kind === 'ground-template') && rows('equipment', 'Equipment', [ref('templateId', 'Equipment type', 'equipment-type'),
      field('quantity', 'Quantity', 'number'), field('note', 'Note')], { quantity: 0 })}
    {kind === 'ground' && rows('reportedEquipment', 'Reported subtree equipment', [ref('templateId', 'Equipment type', 'equipment-type'),
      field('quantity', 'Quantity', 'number'), field('note', 'Note')], { quantity: 0 })}
    {kind === 'air' && rows('aircraft', 'Aircraft composition', [ref('templateId', 'Aircraft type', 'aircraft-type'),
      field('quantity', 'Quantity', 'number'), field('authorized', 'Authorized', 'number'), field('present', 'Present', 'number'),
      field('operational', 'Operational', 'number'), field('damaged', 'Unserviceable', 'number'), field('unavailable', 'Unavailable (other)', 'number'),
      field('note', 'Note')], {})}
    {kind === 'installation' && rows('capabilities', 'Capability', installationFields, { category: 'Airfield' })}
    {kind === 'ship' && <details className="mil-section"><summary>Ship class overrides</summary>
      <Fields fields={overrideFields} draft={draft} change={change} records={records} /></details>}
    {kind === 'ship-class' && rows('specs.fuelProfile', 'Fuel profile', [field('knots', 'Speed (kn)', 'number'),
      field('tonnesPerHour', 'Fuel (t/h)', 'number')], {})}
    {kind === 'aircraft-type' && rows('specs.profiles', 'Mission profile', [field('label', 'Profile'), field('radiusKm', 'Radius (km)', 'number'),
      field('enduranceHours', 'Endurance (h)', 'number'), field('payloadKg', 'Payload (kg)', 'number'), field('cruisingKnots', 'Cruise (kn)', 'number'),
      field('ferryKm', 'Ferry range (km)', 'number'), field('reserveMinutes', 'Reserve (min)', 'number'), field('litresPerHour', 'Fuel (L/h)', 'number'),
      field('provisional', 'Provisional', 'boolean'), field('note', 'Note')], {})}
    {kind === 'aircraft-type' && rows('specs.fuelProfile', 'Aircraft fuel profile', [field('knots', 'Speed (kn)', 'number'),
      field('litresPerHour', 'Fuel per aircraft (L/h)', 'number')], {})}
    {(kind === 'aircraft-type' || kind === 'ship-class' || kind === 'ship') && (() => {
      const archived = readPath(draft, (kind === 'ship' ? 'overrides' : 'specs') + '.archivedCharacteristics') as Record<string, { value: unknown; provisional?: boolean }> | undefined;
      return archived && Object.keys(archived).length ? <details className="mil-section"><summary>Retired characteristics (archival evidence)</summary>
        <p className="hint">Kept from an older version as evidence. Not used by the simulation.</p>
        <dl>{Object.entries(archived).map(([key, item]) => <React.Fragment key={key}><dt>{key}</dt>
          <dd>{String(item.value)}{item.provisional ? ' (provisional gameplay value)' : ''}</dd></React.Fragment>)}</dl></details> : null;
    })()}
    <details className="mil-section"><summary>Provenance and additional fields</summary>
      <Fields fields={commonFields.slice(1)} draft={draft} change={change} records={records} />
      <Json label="Additional fields (JSON object)" value={advanced} change={setAdvanced} />
      {(kind === 'ship' || kind === 'ground') && <Json label="Custom template overrides (JSON object)" value={entityValues} change={setEntityValues} />}
      {templateKinds.some((entry) => entry === kind) && <>
        {rows('fields', 'Custom field', [field('key', 'Field ID'), field('label', 'Field label'), field('unit', 'Unit'),
          { key: 'type', label: 'Data type', choices: ['text', 'number', 'boolean'] }, field('minimum', 'Minimum', 'number'),
          field('maximum', 'Maximum', 'number'), field('default', 'Default value'), field('description', 'Description')], { type: 'text' })}
        <Json label="Custom field values (JSON object)" value={customValues} change={setCustomValues} />
        {original && <p>{records.filter((item) => ('templateId' in item && item.templateId === original.id) ||
          ('aircraft' in item && item.aircraft.some((entry) => entry.templateId === original.id)) ||
          ('equipment' in item && item.equipment.some((entry) => entry.templateId === original.id)) ||
          (item.kind === 'ground' && item.reportedEquipment?.some((entry) => entry.templateId === original.id)) ||
          ('capabilities' in item && item.capabilities.some((entry) => entry.templateId === original.id))).length} records reference this template.</p>}
      </>}
    </details>
    {error && <p className="error" role="alert">{error}</p>}
    <footer><button type="button" onClick={cancel}>Cancel</button><button className="primary" disabled={saving}>Save record</button></footer>
  </form>;
}
