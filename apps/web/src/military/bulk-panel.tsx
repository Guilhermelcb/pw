import React, { useMemo, useState } from 'react';
import { previewBulk, type BulkChange, type BulkPreview, type BulkRequest, type BulkSelection } from '../../../../packages/domain/military/bulk.js';
import { entityKinds, isManaged, statuses, type Military, type MilitaryRecord } from '../../../../packages/domain/military/schema.js';
import { resourceCatalog } from '../../../../packages/domain/resources/definitions.js';
import { recordLabels } from './fields.js';
import { ReferencePicker } from './reference-picker.js';

type Assignment = { mode: '' | 'assign' | 'clear'; id: string };
const noAssignment: Assignment = { mode: '', id: '' };
const previewRows = 200;

/**
 * Bulk administrative editing for local and shared mode. The panel builds a selection (checked records, a filter and
 * organizational or physical branches) and a change, previews every affected record, and applies the previewed request.
 * The preview's record revisions travel with the request, so a record changed in between makes the apply fail.
 */
export function BulkEditPanel({ military, profiles, initialIds, apply, close }: {
  military: Military; profiles: { id: string; name: string }[]; initialIds: string[];
  apply: (request: BulkRequest & { basis: Record<string, string> }) => Promise<void> | void; close?: () => void;
}) {
  const records = military.records;
  const [useIds, setUseIds] = useState(initialIds.length > 0);
  const [kinds, setKinds] = useState<string[]>([]);
  const [factionId, setFaction] = useState('');
  const [echelons, setEchelons] = useState<string[]>([]);
  const [commandId, setCommand] = useState('');
  const [status, setStatus] = useState('');
  const [query, setQuery] = useState('');
  const [branch, setBranch] = useState({ rootId: '', relation: 'Organizational' as 'Organizational' | 'Physical',
    perspective: 'Administrative' as 'Administrative' | 'Operational' | 'Command', includeRoot: true });
  const [templateId, setTemplate] = useState('');
  const [mobilityProfileId, setProfile] = useState('');
  const [newStatus, setNewStatus] = useState('');
  const [inventory, setInventory] = useState({ resourceId: '', mode: 'set' as 'set' | 'add' | 'fill' | 'unknown', quantity: '', capacity: '', reserve: '' });
  const [operational, setOperational] = useState('');
  const [assign, setAssign] = useState<Record<'parentId' | 'operationalId' | 'commandId', Assignment>>(
    { parentId: noAssignment, operationalId: noAssignment, commandId: noAssignment });
  const [reason, setReason] = useState('');
  const [preview, setPreview] = useState<{ request: BulkRequest; result: BulkPreview }>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  const factions = useMemo(() => records.filter((item) => item.kind === 'faction'), [records]);
  const commands = useMemo(() => records.filter((item) => item.kind === 'command'), [records]);
  const echelonOptions = useMemo(() => [...new Set(records.flatMap((item) => 'echelon' in item && item.echelon && item.kind !== 'ground-template' ? [item.echelon] : []))].sort(), [records]);
  const templates = useMemo(() => records.filter((item) => item.kind === 'ground-template' || item.kind === 'ship-class'), [records]);
  const managed = useMemo(() => records.filter(isManaged), [records]);
  const resources = resourceCatalog(military.settings);

  function selection(): BulkSelection {
    const filtered = kinds.length || factionId || echelons.length || commandId || status || query.trim();
    return {
      ids: useIds ? initialIds : [],
      filter: filtered ? { kinds: kinds.length ? kinds : undefined, factionId: factionId || undefined, echelons: echelons.length ? echelons : undefined,
        commandId: commandId || undefined, status: (status || undefined) as never,
        query: query.trim() || undefined } : undefined,
      branches: branch.rootId ? [branch] : [],
    };
  }
  function change(): BulkChange {
    const result: Record<string, unknown> = {};
    if (templateId) result.templateId = templateId === '-' ? null : templateId;
    if (mobilityProfileId) result.mobilityProfileId = mobilityProfileId === '-' ? null : mobilityProfileId;
    if (newStatus) result.status = newStatus;
    if (inventory.resourceId) {
      const number = (value: string) => value.trim() === '' ? undefined : Number(value);
      result.inventories = [{ resourceId: inventory.resourceId, mode: inventory.mode, quantity: number(inventory.quantity),
        capacity: number(inventory.capacity), reserve: number(inventory.reserve) }];
    }
    if (operational.trim() !== '') result.aircraftAvailability = { operationalPercent: Number(operational) };
    for (const [field, value] of Object.entries(assign)) {
      if (value.mode === 'clear') result[field] = null;
      else if (value.mode === 'assign' && value.id) result[field] = value.id;
    }
    return result as BulkChange;
  }
  const reset = () => { setPreview(undefined); setNotice(''); };
  function review() {
    setError(''); setNotice('');
    try {
      const request = { selection: selection(), change: change(), reason: reason.trim() || undefined };
      setPreview({ request, result: previewBulk(military, request, profiles.map((item) => item.id)) });
    } catch (failure) {
      setPreview(undefined);
      setError(failure instanceof Error ? failure.message.replace(/^\[[\s\S]*"message":\s*"([^"]+)"[\s\S]*$/, '$1') : String(failure));
    }
  }
  async function confirm() {
    if (!preview || busy) return;
    setBusy(true); setError('');
    try {
      await apply({ ...preview.request, basis: preview.result.basis });
      setNotice('Applied to ' + preview.result.affected + ' records as one change.');
      setPreview(undefined);
    } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
    finally { setBusy(false); }
  }
  const toggle = (list: string[], value: string, on: boolean) => on ? [...list, value] : list.filter((item) => item !== value);
  const pick = (field: keyof typeof assign, label: string) => <fieldset className="bulk-assign">
    <legend>{label}</legend>
    <select aria-label={label + ' change'} value={assign[field].mode} onChange={(event) => { reset(); setAssign({ ...assign, [field]: { ...assign[field], mode: event.target.value as Assignment['mode'] } }); }}>
      <option value="">No change</option><option value="assign">Assign</option><option value="clear">Clear</option>
    </select>
    {assign[field].mode === 'assign' && <ReferencePicker label={label} choices={field === 'commandId' ? commands : managed} records={records}
      value={assign[field].id} change={(id) => { reset(); setAssign({ ...assign, [field]: { mode: id ? 'assign' : '', id } }); }} />}
  </fieldset>;

  return <section className="bulk-panel" aria-label="Bulk edit">
    <div className="modalhead"><h3>Bulk edit</h3>{close && <button type="button" onClick={close} aria-label="Close bulk edit">×</button>}</div>
    <fieldset><legend>Selection</legend>
      {initialIds.length > 0 && <label className="check"><input type="checkbox" checked={useIds} onChange={(event) => { reset(); setUseIds(event.target.checked); }} />
        {' '}Checked records ({initialIds.length})</label>}
      <div className="bulk-kinds" role="group" aria-label="Record kinds">
        {entityKinds.map((kind) => <label className="check" key={kind}><input type="checkbox" checked={kinds.includes(kind)}
          onChange={(event) => { reset(); setKinds(toggle(kinds, kind, event.target.checked)); }} /> {recordLabels[kind]}</label>)}
      </div>
      <div className="mil-form-grid">
        <label>Faction<select value={factionId} onChange={(event) => { reset(); setFaction(event.target.value); }}>
          <option value="">Any faction</option>{factions.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <label>Command<select value={commandId} onChange={(event) => { reset(); setCommand(event.target.value); }}>
          <option value="">Any command</option>{commands.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <label>Status<select value={status} onChange={(event) => { reset(); setStatus(event.target.value); }}>
          <option value="">Any status</option>{statuses.map((item) => <option key={item}>{item}</option>)}</select></label>
        <label>Name contains<input type="search" value={query} onChange={(event) => { reset(); setQuery(event.target.value); }} /></label>
      </div>
      {!!echelonOptions.length && <details><summary>Echelons{echelons.length ? ' (' + echelons.join(', ') + ')' : ''}</summary>
        <div className="bulk-kinds">{echelonOptions.map((item) => <label className="check" key={item}><input type="checkbox" checked={echelons.includes(item)}
          onChange={(event) => { reset(); setEchelons(toggle(echelons, item, event.target.checked)); }} /> {item}</label>)}</div>
      </details>}
      <fieldset><legend>Branch</legend>
        <ReferencePicker label="Branch root" choices={managed} records={records} value={branch.rootId} change={(rootId) => { reset(); setBranch({ ...branch, rootId }); }} />
        {branch.rootId && <div className="mil-form-grid">
          <label>Relation<select value={branch.relation} onChange={(event) => { reset(); setBranch({ ...branch, relation: event.target.value as typeof branch.relation }); }}>
            <option value="Organizational">Organizational descendants</option><option value="Physical">Physically attached participants</option></select></label>
          {branch.relation === 'Organizational' && <label>Hierarchy<select value={branch.perspective}
            onChange={(event) => { reset(); setBranch({ ...branch, perspective: event.target.value as typeof branch.perspective }); }}>
            <option>Administrative</option><option>Operational</option><option>Command</option></select></label>}
          <label className="check"><input type="checkbox" checked={branch.includeRoot} onChange={(event) => { reset(); setBranch({ ...branch, includeRoot: event.target.checked }); }} /> Include the root</label>
        </div>}
      </fieldset>
    </fieldset>
    <fieldset><legend>Change</legend>
      <div className="mil-form-grid">
        <label>Template or class<select value={templateId} onChange={(event) => { reset(); setTemplate(event.target.value); }}>
          <option value="">No change</option><option value="-">Clear template</option>
          {templates.map((item) => <option key={item.id} value={item.id}>{item.name} · {recordLabels[item.kind]}</option>)}</select></label>
        <label>Mobility profile<select value={mobilityProfileId} onChange={(event) => { reset(); setProfile(event.target.value); }}>
          <option value="">No change</option><option value="-">Use the template default</option>
          {profiles.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <label>Unit status<select value={newStatus} onChange={(event) => { reset(); setNewStatus(event.target.value); }}>
          <option value="">No change</option>{statuses.map((item) => <option key={item}>{item}</option>)}</select></label>
        <label>Operational aircraft (% of present)<input type="number" min="0" max="100" step="1" value={operational}
          onChange={(event) => { reset(); setOperational(event.target.value); }} placeholder="No change" /></label>
      </div>
      <fieldset><legend>Inventory</legend>
        <div className="mil-form-grid">
          <label>Resource<select value={inventory.resourceId} onChange={(event) => { reset(); setInventory({ ...inventory, resourceId: event.target.value }); }}>
            <option value="">No change</option>{resources.map((item) => <option key={item.id} value={item.id}>{item.name} ({item.unit})</option>)}</select></label>
          {inventory.resourceId && <>
            <label>Inventory change<select value={inventory.mode} onChange={(event) => { reset(); setInventory({ ...inventory, mode: event.target.value as typeof inventory.mode }); }}>
              <option value="set">Set quantity</option><option value="add">Add quantity</option><option value="fill">Fill to capacity</option><option value="unknown">Mark unknown</option></select></label>
            {(inventory.mode === 'set' || inventory.mode === 'add') && <label>Quantity<input type="number" min="0" step="any" value={inventory.quantity}
              onChange={(event) => { reset(); setInventory({ ...inventory, quantity: event.target.value }); }} /></label>}
            <label>Capacity<input type="number" min="0" step="any" value={inventory.capacity} placeholder="Unchanged"
              onChange={(event) => { reset(); setInventory({ ...inventory, capacity: event.target.value }); }} /></label>
            <label>Reserve<input type="number" min="0" step="any" value={inventory.reserve} placeholder="Unchanged"
              onChange={(event) => { reset(); setInventory({ ...inventory, reserve: event.target.value }); }} /></label>
          </>}
        </div>
      </fieldset>
      {pick('parentId', 'Administrative parent')}
      {pick('operationalId', 'Operational attachment')}
      {pick('commandId', 'Command')}
      <label>Reason<input value={reason} onChange={(event) => { reset(); setReason(event.target.value); }} placeholder="Recorded in the journal" /></label>
    </fieldset>
    <div className="actions"><button type="button" onClick={review}>Preview bulk edit</button></div>
    {preview && <section aria-label="Bulk edit preview">
      <p role="status"><strong>{preview.result.affected} records will change</strong>{preview.result.skipped ? ' · ' + preview.result.skipped + ' skipped' : ''}</p>
      {preview.result.warnings.map((warning) => <p key={warning} className="hint">{warning}</p>)}
      <div className="bulk-preview"><table className="resource-table">
        <thead><tr><th>Record</th><th>Selected by</th><th>Change</th></tr></thead>
        <tbody>{preview.result.rows.slice(0, previewRows).map((row) => <tr key={row.id} className={row.skipped ? 'skipped' : ''}>
          <td>{row.name}<br /><small>{recordLabels[row.kind]}</small></td>
          <td><small>{row.via.join('; ')}</small></td>
          <td>{row.skipped ? <small>Skipped: {row.skipped}</small> : Object.entries(row.fields).map(([field, value]) =>
            <div key={field}><small>{field}: {display(value.before, records)} → {display(value.after, records)}</small></div>)}</td>
        </tr>)}</tbody>
      </table></div>
      {preview.result.rows.length > previewRows && <p className="hint">Showing {previewRows} of {preview.result.rows.length} rows.</p>}
      <div className="actions">
        <button type="button" onClick={reset}>Discard preview</button>
        <button type="button" className="primary" disabled={busy || !preview.result.affected} onClick={() => void confirm()}>
          {busy ? 'Applying…' : 'Apply to ' + preview.result.affected + ' records'}</button>
      </div>
    </section>}
    {notice && <p role="status">{notice}</p>}
    {error && <p role="alert" className="error">{error}</p>}
  </section>;
}

function display(value: unknown, records: MilitaryRecord[]): string {
  if (value === undefined || value === null) return '—';
  if (typeof value === 'string') return records.find((item) => item.id === value)?.name ?? value;
  if (Array.isArray(value)) return value.map((item) => item && typeof item === 'object' && 'resourceId' in item
    ? (item as { resourceId: string; quantity?: number }).resourceId + ' ' + ((item as { quantity?: number }).quantity ?? '?')
    : item && typeof item === 'object' && 'templateId' in item ? String((item as { operational?: number }).operational ?? '?') + ' operational'
      : JSON.stringify(item)).join(', ');
  if (typeof value === 'object') return 'set';
  return String(value);
}
