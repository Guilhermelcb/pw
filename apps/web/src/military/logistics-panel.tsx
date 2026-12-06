import React, { useMemo, useState } from 'react';
import { effectiveShip } from '../../../../packages/domain/military/operations.js';
import { geographicOffset, resolvePoses, type Location } from '../../../../packages/domain/military/positions.js';
import { planFuelTransfer, transferFuel, type TransferPlan } from '../../../../packages/domain/military/replenishment.js';
import { isEntity, type Military, type MilitaryRecord } from '../../../../packages/domain/military/schema.js';
import { convoyOf, createConvoy, disembarkUnits, embarkUnits, transportSummary } from '../../../../packages/domain/military/transport.js';
import type { MilitaryCommit } from './formation-panel.js';

/** A naval logistics action, as the shared operations name it (without revision checks, which the shared caller adds). */
export type LogisticsAction =
  | { kind: 'fuel.transfer'; oilerId: string; targetIds: string[]; totalTonnes?: number; perShip?: Record<string, number>; reason?: string }
  | { kind: 'transport.embark'; unitIds: string[]; hostId: string; reason?: string }
  | { kind: 'transport.disembark'; unitIds: string[]; coordinates?: [number, number]; reason?: string }
  | { kind: 'transport.convoy'; unitIds: string[]; name: string; cruisingKnots?: number; coordinates?: [number, number]; reason?: string };

/** Records whose revisions a shared logistics operation checks. */
export function touchedRecords(action: LogisticsAction) {
  if (action.kind === 'fuel.transfer') return [action.oilerId, ...action.targetIds];
  if (action.kind === 'transport.embark') return [...action.unitIds, action.hostId];
  return action.unitIds;
}

/** Apply a logistics action to a local military state, with the journal summary the local editor records. */
export function applyLogistics(military: Military, action: LogisticsAction, commit: MilitaryCommit) {
  const name = (id: string) => military.records.find((item) => item.id === id)?.name ?? id;
  const count = (ids: string[]) => ids.length === 1 ? name(ids[0]) : ids.length + ' units';
  switch (action.kind) {
    case 'fuel.transfer': {
      const { military: next, plan } = transferFuel(military, action);
      commit(next, { type: 'Resource replenishment', summary: 'Fuel transfer · ' + plan.oiler + ' · ' + plan.transferred.toLocaleString('en-US') + ' t',
        reason: action.reason });
      return;
    }
    case 'transport.embark':
      commit(embarkUnits(military, action.unitIds, action.hostId), { summary: 'Embarked · ' + count(action.unitIds) + ' on ' + name(action.hostId), reason: action.reason });
      return;
    case 'transport.disembark':
      commit(disembarkUnits(military, action.unitIds, action.coordinates), { summary: 'Disembarked · ' + count(action.unitIds), reason: action.reason });
      return;
    case 'transport.convoy':
      commit(createConvoy(military, action.unitIds, { name: action.name, cruisingKnots: action.cruisingKnots, at: action.coordinates }).military,
        { summary: 'Convoy formed · ' + action.name + ' · ' + count(action.unitIds), reason: action.reason });
  }
}

const show = (value: number | undefined, unit = '') => value === undefined ? 'Unknown' : Math.round(value).toLocaleString('en-US') + (unit ? ' ' + unit : '');
const carrierKinds = new Set(['ship', 'naval']);
const faction = (record: MilitaryRecord) => (record as { factionId?: string }).factionId;

/**
 * Naval logistics for one record: fuel transfer from an oiler, the transport summary of a ship or naval formation, and
 * embarkation, disembarkation and convoys for ground and air units. `selection` adds checked records to a convoy.
 */
export function LogisticsPanel({ military, id, act, selection = [], pick }: {
  military: Military; id: string; act?: (action: LogisticsAction) => Promise<void> | void;
  selection?: string[]; pick?: (handler: (point: Location) => void) => void;
}) {
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const record = military.records.find((item) => item.id === id);
  const poses = useMemo(() => resolvePoses(military.records), [military.records]);
  const index = useMemo(() => new Map(military.records.map((item) => [item.id, item])), [military.records]);
  if (!record || !isEntity(record)) return null;
  const run = async (action: LogisticsAction, done: string) => {
    if (!act || busy) return;
    setError(''); setStatus(''); setBusy(true);
    try { await act(action); setStatus(done); } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
    finally { setBusy(false); }
  };
  const here = poses.get(id)?.coordinates;
  const near = (candidates: MilitaryRecord[]) => candidates
    .map((item) => ({ item, km: here && poses.get(item.id) ? geographicOffset(here, poses.get(item.id)!.coordinates).distance / 1000 : Infinity }))
    .sort((a, b) => a.km - b.km || a.item.name.localeCompare(b.item.name));
  const oiler = record.kind === 'ship' && (effectiveShip(record, index.get(record.templateId ?? '')).tankerCapacityTonnes ?? 0) > 0;
  const transport = carrierKinds.has(record.kind) ? transportSummary(military, id) : undefined;
  const unit = record.kind === 'ground' || record.kind === 'air';
  if (!oiler && !transport && !unit) return null;
  return <details className="mil-section" open>
    <summary>Naval logistics</summary>
    {oiler && <FuelTransfer military={military} id={id} candidates={near(military.records.filter((item) => carrierKinds.has(item.kind) &&
      item.id !== id && faction(item) === faction(record)))} run={act ? run : undefined} busy={busy} />}
    {transport && <TransportSummary summary={transport} run={act ? run : undefined} pick={pick} busy={busy} setStatus={setStatus} />}
    {unit && <UnitTransport record={record} index={index} selection={selection.filter((item) => item !== id)}
      hosts={near(military.records.filter((item) => carrierKinds.has(item.kind) && faction(item) === faction(record)))}
      run={act ? run : undefined} pick={pick} busy={busy} setStatus={setStatus} />}
    {status && <p role="status">{status}</p>}
    {error && <p role="alert" className="error">{error}</p>}
  </details>;
}

type Run = (action: LogisticsAction, done: string) => Promise<void>;
type Candidate = { item: MilitaryRecord; km: number };
const label = ({ item, km }: Candidate) => item.name + ' (' + (item.kind === 'naval' ? 'formation' : 'ship') + (Number.isFinite(km) ? ', ' + show(km, 'km') : '') + ')';

function FuelTransfer({ military, id, candidates, run, busy }: { military: Military; id: string; candidates: Candidate[]; run?: Run; busy: boolean }) {
  const [targets, setTargets] = useState<string[]>([]);
  const [total, setTotal] = useState('');
  const [perShip, setPerShip] = useState<Record<string, string>>({});
  const amounts = Object.fromEntries(Object.entries(perShip).filter(([, value]) => value !== '').map(([key, value]) => [key, Number(value)]));
  const request = { oilerId: id, targetIds: targets, totalTonnes: total === '' ? undefined : Number(total),
    perShip: Object.keys(amounts).length ? amounts : undefined };
  let plan: TransferPlan | undefined, problem = '';
  if (targets.length) try { plan = planFuelTransfer(military, request); } catch (failure) { problem = failure instanceof Error ? failure.message : String(failure); }
  return <section aria-label="Fuel transfer">
    <h4>Fuel transfer</h4>
    <p>Transfers ship fuel from tanker cargo to ships or whole formations. The oiler keeps its own bunkers and reserve. Distance is shown, not limited.</p>
    <div className="mil-form-grid">
      <label>Receiving ships or formations<select multiple size={6} value={targets}
        onChange={(event) => setTargets([...event.target.selectedOptions].map((option) => option.value))}>
        {candidates.map((candidate) => <option key={candidate.item.id} value={candidate.item.id}>{label(candidate)}</option>)}
      </select></label>
      <label>Total to distribute (t)<input type="number" min="0" step="any" placeholder="Fill receivers" value={total}
        onChange={(event) => setTotal(event.target.value)} /></label>
    </div>
    {problem && <p className="error">{problem}</p>}
    {plan && <>
      <p>Transferable: {show(plan.available, 't')} · planned: {show(plan.transferred, 't')}</p>
      <table className="resource-table">
        <thead><tr><th>Ship</th><th>On board</th><th>Capacity</th><th>Distance</th><th>Transfer (t)</th><th>Note</th></tr></thead>
        <tbody>{plan.rows.map((row) => <tr key={row.shipId}>
          <td>{row.name}</td><td>{show(row.before, 't')}</td><td>{show(row.capacity, 't')}</td><td>{show(row.distanceKm, 'km')}</td>
          <td><input type="number" min="0" step="any" aria-label={'Transfer to ' + row.name} value={perShip[row.shipId] ?? ''}
            placeholder={String(row.tonnes)} onChange={(event) => setPerShip({ ...perShip, [row.shipId]: event.target.value })} /></td>
          <td>{row.note ?? ''}</td>
        </tr>)}</tbody>
      </table>
      {plan.warnings.map((warning) => <p key={warning} className="warning">{warning}</p>)}
      {run && <button type="button" disabled={busy || !plan.transferred} onClick={() => void run({ kind: 'fuel.transfer', ...request },
        'Transferred ' + show(plan!.transferred, 't') + ' of fuel.').then(() => { setPerShip({}); setTotal(''); })}>Transfer fuel</button>}
    </>}
  </section>;
}

function TransportSummary({ summary, run, pick, busy, setStatus }: {
  summary: NonNullable<ReturnType<typeof transportSummary>>; run?: Run; pick?: LogisticsPanelPick; busy: boolean; setStatus: (text: string) => void;
}) {
  const ids = summary.embarked.map((item) => item.id);
  return <section aria-label="Transport">
    <h4>{summary.convoy ? 'Convoy' : 'Transport'}</h4>
    <p>{summary.ships} ships · troops {show(summary.troops)} of {show(summary.troopCapacity)} · cargo {show(summary.cargoTonnes, 't')}
      {' '}· volume {show(summary.cargoVolumeM3, 'm³')}{summary.aviation !== undefined ? ' · aircraft ' + show(summary.aviation) : ''}</p>
    {!summary.embarked.length ? <p>No units embarked.</p> : <ul>
      {summary.embarked.map((item) => <li key={item.id}>{item.name} ({item.kind === 'air' ? item.carried ? 'air unit, carried as cargo' : 'air unit, operating' : 'ground unit'})
        {run && <button type="button" disabled={busy} onClick={() => void run({ kind: 'transport.disembark', unitIds: [item.id] }, item.name + ' disembarked.')}>Disembark</button>}
      </li>)}
    </ul>}
    {run && ids.length > 1 && <button type="button" disabled={busy} onClick={() => void run({ kind: 'transport.disembark', unitIds: ids }, 'All units disembarked.')}>Disembark all here</button>}
    {run && pick && !!ids.length && <button type="button" disabled={busy} onClick={() => {
      setStatus('Click the landing point on the map.');
      pick((point) => void run({ kind: 'transport.disembark', unitIds: ids, coordinates: point }, 'All units landed at the chosen point.'));
    }}>Land all at a point</button>}
  </section>;
}

type LogisticsPanelPick = (handler: (point: Location) => void) => void;

function UnitTransport({ record, index, selection, hosts, run, pick, busy, setStatus }: {
  record: MilitaryRecord; index: Map<string, MilitaryRecord>; selection: string[]; hosts: Candidate[];
  run?: Run; pick?: LogisticsPanelPick; busy: boolean; setStatus: (text: string) => void;
}) {
  const [hostId, setHostId] = useState('');
  const [name, setName] = useState(record.name + ' convoy');
  const [speed, setSpeed] = useState('');
  const [withSelection, setWithSelection] = useState(true);
  if (!isEntity(record)) return null;
  const host = record.position.mode === 'hosted' ? index.get(record.position.hostId) : undefined;
  if (host && carrierKinds.has(host.kind)) return <section aria-label="Embarkation">
    <p>Embarked on {host.name}{convoyOf(host) ? ' (convoy)' : ''}.</p>
    {run && <div className="actions">
      <button type="button" disabled={busy} onClick={() => void run({ kind: 'transport.disembark', unitIds: [record.id] }, 'Disembarked.')}>Disembark here</button>
      {pick && <button type="button" disabled={busy} onClick={() => {
        setStatus('Click the landing point on the map.');
        pick((point) => void run({ kind: 'transport.disembark', unitIds: [record.id], coordinates: point }, 'Landed at the chosen point.'));
      }}>Land at a point</button>}
    </div>}
  </section>;
  if (!run) return null;
  const transportable = selection.filter((item) => ['ground', 'air'].includes(index.get(item)?.kind ?? ''));
  const unitIds = [record.id, ...(withSelection ? transportable : [])];
  const free = record.position.mode !== 'hosted';
  return <section aria-label="Embarkation">
    <h4>Naval transport</h4>
    {!free && <p>Hosted on {host?.name ?? 'another record'}. Embarking moves the unit to the ship or formation.</p>}
    {transportable.length > 0 && <label className="check"><input type="checkbox" checked={withSelection} onChange={(event) => setWithSelection(event.target.checked)} />
      {' '}Include {transportable.length} checked units</label>}
    <div className="mil-form-grid">
      <label>Embark on<select value={hostId} onChange={(event) => setHostId(event.target.value)}>
        <option value="">Choose a ship or naval formation</option>
        {hosts.map((candidate) => <option key={candidate.item.id} value={candidate.item.id}>{label(candidate)}</option>)}
      </select></label>
    </div>
    <button type="button" disabled={busy || !hostId} onClick={() => void run({ kind: 'transport.embark', unitIds, hostId },
      'Embarked on ' + (index.get(hostId)?.name ?? hostId) + '.')}>Embark</button>
    <p>Or form a new convoy at the unit's position. The convoy moves with ordinary movement orders and is removed when emptied.</p>
    <div className="mil-form-grid">
      <label>Convoy name<input value={name} onChange={(event) => setName(event.target.value)} /></label>
      <label>Convoy speed (kn, gameplay value)<input type="number" min="0" step="any" placeholder="Unknown" value={speed}
        onChange={(event) => setSpeed(event.target.value)} /></label>
    </div>
    <button type="button" disabled={busy || !name.trim()} onClick={() => void run({ kind: 'transport.convoy', unitIds, name: name.trim(),
      cruisingKnots: speed === '' || !(Number(speed) > 0) ? undefined : Number(speed) }, 'Convoy formed: ' + name.trim() + '.')}>Form convoy</button>
  </section>;
}
