import React, { useMemo, useState } from 'react';
import { isEntity, type Military } from '../../../../packages/domain/military/schema.js';
import { effectiveShip } from '../../../../packages/domain/military/operations.js';
import { describeSubject } from '../../../../packages/domain/movement/subjects.js';
import { adjustInventory, knots, resourceOutlook } from '../../../../packages/domain/resources/admin.js';
import { resourceCatalog } from '../../../../packages/domain/resources/catalog.js';
import { round, type ResourceSummary } from '../../../../packages/domain/resources/consumption.js';
import type { MilitaryCommit } from './formation-panel.js';

const show = (value: number | undefined, unit = '') => value === undefined ? 'Unknown' : round(value).toLocaleString('en-US') + (unit ? ' ' + unit : '');

/** Default planning speed: the slowest ship's cruising speed for naval subjects, otherwise none (enter one). */
function planningKnots(military: Military, id: string) {
  const subject = describeSubject(military.records, id);
  if (subject?.domain !== 'naval') return undefined;
  const index = new Map(military.records.map((item) => [item.id, item]));
  const speeds = subject.active.flatMap((item) => item.kind === 'ship' ? [effectiveShip(item, index.get(item.templateId ?? '')).cruisingKnots] : [])
    .filter((value): value is number => value !== undefined);
  return speeds.length ? Math.min(...speeds) : undefined;
}

/**
 * Inspect and replenish resources: authoritative inventories per consumer, fuel percentage, consumption estimates,
 * endurance and range at a planning speed, derived totals and the limiting unit or ship.
 */
export function ResourcePanel({ military, id, commit, setQuantity }: {
  military: Military; id: string; commit?: MilitaryCommit;
  setQuantity?: (entityId: string, resourceId: string, quantity: number, reason: string, expected: string) => Promise<void>;
}) {
  const record = military.records.find((item) => item.id === id);
  const naval = describeSubject(military.records, id)?.domain === 'naval';
  const [speed, setSpeed] = useState(() => String(planningKnots(military, id) ?? ''));
  const [mode, setMode] = useState(naval ? 'open-water' : 'road');
  const [target, setTarget] = useState('');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [expected, setExpected] = useState<string>();
  const [saving, setSaving] = useState(false);
  const metersPerHour = speed === '' ? undefined : naval ? knots(Number(speed)) : Number(speed) * 1000;
  const outlook = useMemo(() => resourceOutlook(military, id, { metersPerHour, modeId: mode, railway: mode === 'railway' }),
    [military, id, metersPerHour, mode]);
  if (!record || !isEntity(record)) return null;
  const catalog = resourceCatalog(military.settings);
  const rows = outlook.rows;
  const [entityId, resourceId] = target ? target.split('\u0000') : [record.id, catalog[0].id];
  const apply = async (change: Parameters<typeof adjustInventory>[3]) => {
    if (saving) return;
    setError('');
    setSaving(true);
    try {
      if (setQuantity && change.mode === 'set') {
        if (!expected) throw Error('Select the inventory and enter a quantity.');
        await setQuantity(entityId, resourceId, change.quantity ?? 0, reason, expected);
        setAmount('');
        setExpected(undefined);
        return;
      }
      if (!commit) return;
      const next = adjustInventory(military, entityId, resourceId, change);
      const name = military.records.find((item) => item.id === entityId)?.name ?? entityId;
      const resource = catalog.find((item) => item.id === resourceId)?.name ?? resourceId;
      commit(next, { type: 'Resource replenishment', summary: 'Resource replenishment · ' + name + ' · ' + resource, reason: reason || undefined });
      setAmount('');
    } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
    finally { setSaving(false); }
  };
  return <details className="mil-section" open>
    <summary>Resources</summary>
    <div className="mil-form-grid">
      <label>Planning speed ({naval ? 'kn' : 'km/h'})<input type="number" min="0" step="any" value={speed} onChange={(event) => setSpeed(event.target.value)} /></label>
      <label>Planning mode<select value={mode} onChange={(event) => setMode(event.target.value)}>
        {(naval ? ['open-water', 'sea-lane', 'navigable-river'] : ['road', 'off-road', 'railway']).map((item) => <option key={item}>{item}</option>)}
      </select></label>
    </div>
    {!rows.length ? <p>No inventories or consumption rules. Nothing is consumed until rules or a ship fuel profile are configured.</p> :
      <table className="resource-table">
        <thead><tr><th>Unit or ship</th><th>Resource</th><th>Quantity</th><th>Capacity</th><th>Fill</th><th>Use while moving</th><th>Endurance</th><th>Range</th></tr></thead>
        <tbody>{rows.map((row) => <tr key={row.entityId + row.resourceId} className={outlook.limiting === row ? 'limiting' : undefined}>
          <td>{row.name}</td><td>{row.resource}</td>
          <td>{show(row.quantity, row.unit)}{row.reserve ? ' (reserve ' + show(row.reserve, row.unit) + ')' : ''}</td>
          <td>{show(row.capacity, row.unit)}</td>
          <td>{row.percent === undefined ? '—' : row.percent.toFixed(0) + '%'}</td>
          <td>{row.unknown ? 'Unknown at this speed' : row.movingPerHour === undefined ? (row.stationaryPerHour ? 'Stationary ' + show(row.stationaryPerHour, row.unit + '/h') : '—')
            : show(row.movingPerHour, row.unit + '/h')}</td>
          <td>{row.enduranceHours === undefined ? '—' : row.enduranceHours.toFixed(1) + ' h'}</td>
          <td>{row.rangeKm === undefined ? '—' : row.rangeKm.toFixed(0) + ' km'}</td>
        </tr>)}</tbody>
      </table>}
    {outlook.limiting && <p className="limiting-note">Limiting: {outlook.limiting.name} · {outlook.limiting.resource} ({outlook.limiting.enduranceHours!.toFixed(1)} h
      {outlook.limiting.rangeKm !== undefined ? ', ' + outlook.limiting.rangeKm.toFixed(0) + ' km' : ''})</p>}
    {outlook.derived.length > 0 && rows.some((row) => row.entityId !== id) && <p>Derived totals (not authoritative): {outlook.derived.map((item) =>
      item.resource + ' ' + show(item.quantity, item.unit) + (item.unknown ? ' + ' + item.unknown + ' unknown' : '')).join(' · ')}</p>}
    {(commit || setQuantity) && <fieldset disabled={saving}>
      <legend>Replenish or correct</legend>
      <div className="mil-form-grid">
        <label>Inventory<select aria-label="Inventory to adjust" value={target} onChange={(event) => { setTarget(event.target.value); setAmount(''); setExpected(undefined); }}>
          <option value="">{record.name} · {catalog[0].name}</option>
          {[record.id, ...rows.map((row) => row.entityId)].filter((item, i, all) => all.indexOf(item) === i).flatMap((entity) => catalog.map((resource) =>
            <option key={entity + resource.id} value={entity + '\u0000' + resource.id}>{military.records.find((item) => item.id === entity)?.name} · {resource.name}</option>))}
        </select></label>
        <label>Quantity<input aria-label="Resource quantity" type="number" min="0" step="any" value={amount} onChange={(event) => {
          setAmount(event.target.value);
          if (setQuantity && (!expected || !event.target.value))
            setExpected(event.target.value ? military.records.find((item) => item.id === entityId)?.revision : undefined);
        }} /></label>
        <label>Reason<input aria-label="Resource reason" value={reason} onChange={(event) => setReason(event.target.value)} /></label>
      </div>
      <div className="actions">
        {commit && <button type="button" onClick={() => apply({ mode: 'fill' })}>Fill to capacity</button>}
        {commit && <button type="button" disabled={amount === ''} onClick={() => apply({ mode: 'add', quantity: Number(amount) })}>Add quantity</button>}
        <button type="button" disabled={amount === '' || (setQuantity && !reason.trim())} onClick={() => apply({ mode: 'set', quantity: Number(amount) })}>Set quantity</button>
        {commit && <button type="button" onClick={() => apply({ mode: 'unknown' })}>Mark unknown</button>}
      </div>
      {error && <p className="error" role="alert">{error}</p>}
    </fieldset>}
  </details>;
}

/** Consumption and exhaustion of a movement or advancement preview. */
export function ResourceSummaryView({ summary, title = 'Resource consumption' }: { summary?: ResourceSummary; title?: string }) {
  if (!summary || (!summary.entries.length && !summary.limit && !summary.shortages.length && !summary.unknown.length && !summary.untracked.length)) return null;
  return <details className="resource-summary" open>
    <summary>{title} ({summary.entries.filter((item) => item.used > 0).length})</summary>
    {summary.limit && <p className="error">{summary.limit.message}</p>}
    {summary.shortages.map((item) => <p key={item.entityId + item.resourceId} className="warning">{item.message}</p>)}
    {summary.entries.filter((item) => item.used > 0).map((item) => <p key={item.entityId + item.resourceId}>
      {item.name} · {item.resource}: −{show(item.used, item.unit)}{item.tracked ? ' → ' + show(item.after, item.unit) : ' (quantity unknown, not tracked)'}
      {' '}<span className="hint">{Object.entries(item.byActivity).map(([activity, value]) => activity.toLowerCase() + ' ' + show(value)).join(', ')}</span></p>)}
    {summary.unknown.map((text) => <p key={text} className="warning">{text}</p>)}
    {!!summary.untracked.length && <p className="hint">Untracked (unknown quantity): {summary.untracked.join('; ')}</p>}
  </details>;
}
