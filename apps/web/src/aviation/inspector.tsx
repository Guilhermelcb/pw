import React, { useState } from 'react';
import type { Scenario } from '../../../../packages/domain/model.js';
import type { MilitaryRecord } from '../../../../packages/domain/military/schema.js';
import { aviationHost, hostedAircraft } from '../../../../packages/domain/aviation/characteristics.js';
import { unitAvailability } from '../../../../packages/domain/aviation/availability.js';
import { changeAirfieldCondition } from '../store.js';

const explain = (failure: unknown) => failure instanceof Error ? failure.message : String(failure);
const value = (amount: number | undefined, unit = '') => amount === undefined ? 'unknown' : amount.toLocaleString('en-US') + unit;

/** Aviation summary in the military inspector: airfield or carrier facilities, hosted units and aircraft availability. */
export function AviationSummary({ s, record, rings, setRings, openMission, readOnly }: {
  s: Scenario; record: MilitaryRecord; rings: boolean; setRings: (on: boolean) => void; openMission: (id: string) => void; readOnly?: boolean;
}) {
  const records = s.military.records, names = new Map(records.map((item) => [item.id, item.name]));
  const facility = aviationHost(record, records);
  const [reason, setReason] = useState(''), [note, setNote] = useState(''), [error, setError] = useState('');
  if (!facility && record.kind !== 'air') return null;
  const hosted = facility ? hostedAircraft(record.id, records) : undefined;
  const units = record.kind === 'air' ? [record] : hosted?.squadrons ?? [];
  const missions = s.aviation.missions.filter((item) => item.originId === record.id || item.recoveryId === record.id ||
    item.allocations.some((allocation) => allocation.unitId === record.id)).filter((item) => !['Cancelled'].includes(item.status));
  return <details className="mil-section aviation-summary" open>
    <summary>{facility ? facility.kind === 'Carrier' ? (facility.flightDeck ? 'Carrier aviation' : 'Seaplane aviation') + (facility.seaplanes !== undefined ? ' · ' + facility.seaplanes + ' seaplanes' : '') : 'Airfield' : 'Aircraft availability'}</summary>
    {facility && <>
      <p>Condition <strong className={'condition ' + facility.condition.toLowerCase()}>{facility.condition}</strong>{facility.note ? ' · ' + facility.note : ''}</p>
      <p>Aircraft {hosted!.present}{hosted!.unknown ? '+ (some unknown)' : ''} of capacity {value(facility.capacity === Infinity ? undefined : facility.capacity)}
        {facility.runwayMeters !== undefined || facility.kind === 'Airfield' ? ' · runway ' + value(facility.runwayMeters, ' m') : ''}
        {'runwaySurface' in facility && facility.runwaySurface ? ' (' + facility.runwaySurface + ')' : ''}</p>
      <p className="hint">Launch {value(facility.launchPerHour, '/h')} · recovery {value(facility.recoveryPerHour, '/h')}
        {facility.supported ? ' · supported types: ' + [...facility.supported].map((id) => names.get(id) ?? id).join(', ') : ''}</p>
      {!readOnly && facility.kind === 'Airfield' && <details><summary>Change airfield condition</summary>
        <label>Condition note<input value={note} onChange={(event) => setNote(event.target.value)} /></label>
        <label>Reason<input aria-label="Airfield condition reason" value={reason} onChange={(event) => setReason(event.target.value)} /></label>
        <div className="actions">
          {([['Damaged', 'Damage'], ['Closed', 'Close'], ['Operational', facility.condition === 'Closed' ? 'Reopen' : 'Repair']] as const)
            .filter(([condition]) => condition !== facility.condition).map(([condition, label]) =>
              <button type="button" key={condition} disabled={!reason.trim()} onClick={() => {
                try { changeAirfieldCondition(record.id, condition, note || undefined, reason); setReason(''); setNote(''); setError(''); }
                catch (failure) { setError(explain(failure)); }
              }}>{label} airfield</button>)}
        </div>
      </details>}
    </>}
    {units.map((unit) => <div key={unit.id} className="availability">
      {record.kind !== 'air' && <p><strong>{unit.name}</strong>{unit.echelon ? ' · ' + unit.echelon : ''}</p>}
      <table className="phase-table"><thead><tr><th>Type</th><th>Present</th><th>Operational</th><th>Unservice­able</th><th>Other</th><th>Assigned</th><th>Airborne</th><th>Awaiting</th><th>Available</th></tr></thead>
        <tbody>{unitAvailability(unit, s.aviation.missions).map((row) => <tr key={row.templateId}>
          <td>{names.get(row.templateId)}</td><td>{value(row.present)}</td><td>{value(row.operational)}</td><td>{value(row.unserviceable)}</td><td>{value(row.unavailable)}</td>
          <td>{row.assigned}</td><td>{row.airborne}</td><td>{row.awaitingRecovery}</td><td><strong>{value(row.available)}</strong></td></tr>)}</tbody></table>
    </div>)}
    {!readOnly && record.kind === 'air' && unit(record) && <p className="hint">Adjust operational, unserviceable and otherwise unavailable aircraft in the record editor.</p>}
    <label className="check"><input type="checkbox" checked={rings} onChange={(event) => setRings(event.target.checked)} /> Show range and radius overlays</label>
    {!!missions.length && <><p><strong>Missions</strong></p>
      {missions.map((item) => <button type="button" className="link" key={item.id} onClick={() => openMission(item.id)}>{item.name} · {item.status}</button>)}</>}
    {error && <p className="error" role="alert">{error}</p>}
  </details>;
}
const unit = (record: MilitaryRecord) => record.kind === 'air';
