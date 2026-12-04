import React, { useMemo, useState } from 'react';
import type { Feature, Scenario } from '../../../../packages/domain/model.js';
import type { Location } from '../../../../packages/domain/military/positions.js';
import type { CampaignPreview, SubjectAdvance } from '../../../../packages/domain/campaign/advance.js';
import { regionShapes, subjectTime } from '../../../../packages/domain/campaign/clocks.js';
import { executionFor } from '../../../../packages/domain/movement/execution.js';
import { addRegion, changeDeparture, confirmCampaign, confirmOverride, deleteRegion, editRegion, holdPendingTransfer, previewCampaign,
  previewOverride, scheduleOrder } from '../store.js';
import type { TerrainEnvironment } from '../terrain/environment.js';
import type { PreviewDisplay } from '../movement/map.js';
import { hours } from '../movement/execution-panels.js';
import { ResourceSummaryView } from '../military/resource-panel.js';

const explain = (failure: unknown) => failure instanceof Error ? failure.message : String(failure);
/** Campaign times are shown in UTC, minute resolution. */
export const clock = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit',
  minute: '2-digit', timeZone: 'UTC', hour12: false }) + ' UTC';
const km = (metres: number) => (metres / 1000).toLocaleString('en-US', { maximumFractionDigits: 2 }) + ' km';
const toInput = (iso: string) => iso.slice(0, 16);
const fromInput = (value: string) => value ? new Date(value + ':00.000Z').toISOString() : '';
const coords = ([lon, lat]: Location) => lat.toFixed(3) + '°, ' + lon.toFixed(3) + '°';
const historyKinds = new Set(['Campaign advanced', 'Region created', 'Region modified', 'Region removed', 'Departure scheduled', 'Departure modified',
  'Regional transfer', 'Regional transfer pending', 'Synchronization override']);
type Override = Awaited<ReturnType<typeof previewOverride>>;

/** Regional campaign clocks: regions, advancement preview and commit, scheduled departures, pending transfers and history. */
export function CampaignPanel({ s, terrain, selected, setPreview, locate, fit, close }: {
  s: Scenario; terrain: TerrainEnvironment; selected?: Feature; setPreview: (preview?: PreviewDisplay) => void;
  locate: (point: Location) => void; fit: (bounds: [number, number, number, number]) => void; close: () => void;
}) {
  const regions = s.campaign.regions;
  const [chosen, setChosen] = useState<string[]>(regions.map((item) => item.id));
  const [mode, setMode] = useState<'duration' | 'target'>('duration');
  const [h, setH] = useState('6'), [m, setM] = useState('0'), [target, setTarget] = useState(toInput(regions[0].at));
  const [preview, setLocalPreview] = useState<CampaignPreview>(), [reason, setReason] = useState('');
  const [error, setError] = useState(''), [busy, setBusy] = useState(false), [notice, setNotice] = useState('');
  const [name, setName] = useState(''), [color, setColor] = useState('#c9b27c');
  const [override, setOverride] = useState<Override>(), [overrideReason, setOverrideReason] = useState('');
  const names = useMemo(() => new Map([...s.military.records.map((item) => [item.id, item.name] as const), ...s.orders.map((item) => [item.id, item.name] as const),
    ...regions.map((item) => [item.id, item.name] as const)]), [s.military.records, s.orders, regions]);
  const shapes = useMemo(() => regionShapes(s).shapes, [s]);
  const attempt = async (action: () => unknown) => {
    setError(''); setNotice(''); setBusy(true);
    try { await action(); } catch (failure) { setError(explain(failure)); } finally { setBusy(false); }
  };
  const request = () => ({ regionIds: chosen, ...(mode === 'duration' ? { durationSeconds: (Number(h) || 0) * 3600 + (Number(m) || 0) * 60 } : { targetAt: fromInput(target) }) });
  const discard = () => { setLocalPreview(undefined); setPreview(undefined); };
  const inspect = (item: SubjectAdvance) => {
    const first = item.segments[0], last = item.segments.at(-1);
    const order = last && s.orders.find((entry) => entry.id === last.orderId);
    if (order && first) setPreview({ order, from: item.segments.filter((segment) => segment.orderId === order.id)[0].from, to: last.to,
      position: item.toPosition, blocked: !!item.blocked });
    locate(item.toPosition);
  };
  const history = s.journal.filter((item) => historyKinds.has(item.type)).slice(-30).reverse();
  const schedules = [...s.campaign.schedules].sort((a, b) => a.departureAt.localeCompare(b.departureAt));
  const selectable = selected && (selected.geometry.type === 'Polygon' || selected.geometry.type === 'MultiPolygon') ? selected : undefined;
  return <div className="campaign-panel">
    <section>
      <div className="panelhead"><h3>Regional campaign clocks</h3>
        <button type="button" className="link" onClick={() => { setPreview(undefined); close(); }}>Hide</button></div>
      <p className="hint">All regions share one campaign chronology from 8 December 1941. Clocks advance only when you confirm an advancement.</p>
      {regions.map((region) => {
        const shape = shapes.find((item) => item.region.id === region.id);
        return <div className="region-row" key={region.id}>
          <label className="check"><input type="checkbox" aria-label={'Advance ' + region.name} checked={chosen.includes(region.id)}
            onChange={(event) => { discard(); setChosen(event.target.checked ? [...chosen, region.id] : chosen.filter((id) => id !== region.id)); }} />
            <span className="swatch" style={{ background: region.color ?? '#9198a4' }} /> <strong>{region.name}</strong></label>
          <span className="region-clock" data-region={region.id}>{clock(region.at)}</span>
          <small>{region.isDefault ? 'Default campaign-wide region · everywhere outside other regions' : shape ? 'Boundary: ' + (s.features.find((item) => item.id === region.boundaryFeatureId)?.name ?? '') : 'Boundary missing: assign a polygon'}</small>
          <div className="actions">
            {shape && <button type="button" onClick={() => fit(shape.bbox)}>Show boundary</button>}
            {!region.isDefault && selectable && selectable.id !== region.boundaryFeatureId &&
              <button type="button" onClick={() => attempt(() => editRegion(region.id, { boundaryFeatureId: selectable.id }, 'Boundary reassigned'))}>Use selected polygon as boundary</button>}
            {!region.isDefault && <button type="button" className="danger" onClick={() => {
              if (window.confirm('Remove region ' + region.name + '? Its formations return to the region that contains them.')) attempt(() => deleteRegion(region.id));
            }}>Remove region</button>}
          </div>
        </div>;
      })}
      <div className="actions">
        <button type="button" onClick={() => { discard(); setChosen(regions.map((item) => item.id)); }}>Select all regions</button>
        <button type="button" onClick={() => { discard(); setChosen([]); }}>Clear selection</button>
      </div>
      <details><summary>New region</summary>
        <p className="hint">Draw or select a polygon feature, for example on a Regions layer, then create the region from it. Edit the polygon with the vertex tools to change the boundary.</p>
        <label>Region name<input value={name} onChange={(event) => setName(event.target.value)} /></label>
        <label>Region color<input type="color" value={color} onChange={(event) => setColor(event.target.value)} /></label>
        <button type="button" disabled={!selectable || !name.trim() || busy} onClick={() => attempt(() => {
          addRegion({ name: name.trim(), color, boundaryFeatureId: selectable!.id }); setName('');
        })}>Create region from selected polygon</button>
        {!selectable && <p className="hint">Select a polygon feature on the map first.</p>}
      </details>
    </section>

    <section>
      <h3>Advance campaign time</h3>
      <div className="segmented" role="radiogroup" aria-label="Advancement mode">
        <label><input type="radio" checked={mode === 'duration'} onChange={() => { discard(); setMode('duration'); }} /> Duration</label>
        <label><input type="radio" checked={mode === 'target'} onChange={() => { discard(); setMode('target'); }} /> Target time</label>
      </div>
      {mode === 'duration' ? <div className="mil-form-grid">
        <label>Advance hours<input type="number" min="0" step="1" value={h} onChange={(event) => { discard(); setH(event.target.value); }} /></label>
        <label>Advance minutes<input type="number" min="0" max="59" step="1" value={m} onChange={(event) => { discard(); setM(event.target.value); }} /></label>
      </div> : <label>Target campaign time (UTC)<input type="datetime-local" value={target} onChange={(event) => { discard(); setTarget(event.target.value); }} /></label>}
      <button type="button" className="primary" disabled={busy || !chosen.length || !terrain.ready}
        onClick={() => attempt(async () => { const next = await previewCampaign(request(), terrain.env); setLocalPreview(next); setPreview(undefined); })}>Preview advancement</button>
      {!terrain.ready && <p className="hint">Loading analytical terrain…</p>}
    </section>

    {preview && <section className="preview campaign-preview" aria-label="Advancement preview">
      <h3>Advancement preview</h3>
      {preview.regions.filter((item) => item.advancing).map((item) => <p key={item.id}><strong>{item.name}</strong> · {clock(item.from)} → {clock(item.to)}</p>)}
      <p>{preview.subjects.filter((item) => item.travelledMeters > 0).length} formations advancing · {preview.subjects.reduce((sum, item) => sum + item.departures.length, 0)} departures ·
        {' '}{preview.subjects.reduce((sum, item) => sum + item.arrivals.length, 0)} arrivals · {preview.subjects.filter((item) => item.blocked).length} blocked ·
        {' '}{preview.pendingTransfers.length} pending transfers</p>
      {preview.subjects.map((item) => <div className={'subject-result' + (item.blocked ? ' blocked' : '')} key={item.subjectId}>
        <p><strong>{item.name}</strong> · {km(item.travelledMeters)} · campaign {hours(item.campaignSeconds)} · moving {hours(item.movingSeconds)} · waiting {hours(item.waitingSeconds)}</p>
        {item.departures.map((departure) => <p key={departure.scheduleId}>Departs {clock(departure.at)} · {names.get(departure.orderId)}</p>)}
        {item.arrivals.map((arrival) => <p key={arrival.orderId + arrival.at}>Arrives {clock(arrival.at)} · {names.get(arrival.orderId)}</p>)}
        {item.transfers.map((transfer, i) => <p key={i} className={transfer.status === 'Pending' ? 'warning' : ''}>
          {transfer.status === 'Pending' ? 'Pending transfer' : transfer.status === 'Override' ? 'Override transfer' : 'Transfers'} into {names.get(transfer.toRegionId)} at {clock(transfer.at)}</p>)}
        {item.conditions.map((change, i) => <p key={i} className="hint">{clock(change.at)} · {change.message}</p>)}
        {item.blocked && <p className="error">Stops: {item.blocked}</p>}
        {item.diagnostics.filter((text) => text !== item.blocked).map((text) => <p key={text} className="hint">{text}</p>)}
        <ResourceSummaryView summary={item.resources} />
        <p className="hint">Final position {coords(item.toPosition)}{item.toHeading !== undefined && item.fromHeading !== item.toHeading ? ' · heading ' + Math.round(item.toHeading) + '°' : ''} · simulated to {clock(item.endAt)}</p>
        {!!item.segments.length && <button type="button" onClick={() => inspect(item)}>Show on map</button>}
      </div>)}
      {!preview.subjects.length && !preview.airMissions.length && <p>No movement or aviation activity in the selected windows.</p>}
      {!!preview.airMissions.length && <section aria-label="Air mission progression">
        <h4>Air missions ({preview.airMissions.length})</h4>
        {preview.airMissions.map((item) => <div key={item.missionId} className="subject-result">
          <p><strong>{item.name}</strong> · {item.status}{item.phase ? ' · ' + item.phase : ''} · {km(item.flownMeters)} · {clock(item.endAt)}</p>
          {item.fuelLoad && <p>Loaded {item.fuelLoad.loaded.toFixed(1)} L · departure stock {item.fuelLoad.before.toFixed(1)} → {item.fuelLoad.after.toFixed(1)} L</p>}
          {item.litres !== undefined && item.airborneSeconds > 0 && <p>{item.fuelTracked ? 'Onboard fuel used' : 'Estimated flight fuel'} {item.litres.toFixed(1)} L</p>}
          {item.events.map((event, i) => <p key={i} className="hint">{clock(event.at)} · {event.message}</p>)}
          {item.diagnostics.map((entry) => <p key={entry} className="warning">{entry}</p>)}
          {item.toPosition && <button type="button" onClick={() => locate(item.toPosition!)}>Locate flight</button>}
        </div>)}
      </section>}
      {!!preview.schedules.length && <details open><summary>Pending departures ({preview.schedules.length})</summary>
        {preview.schedules.map((item) => <p key={item.scheduleId}>{names.get(item.orderId)} · {item.message}</p>)}</details>}
      {!!preview.conditionChanges.length && <details open><summary>Condition changes ({preview.conditionChanges.length})</summary>
        {preview.conditionChanges.map((item, i) => <p key={i}>{clock(item.at)} · {item.message}</p>)}</details>}
      <ResourceSummaryView title="Stationary consumption of units without movement" summary={preview.resources && {
        ...preview.resources, limit: undefined, unknown: [], untracked: [],
        entries: preview.resources.entries.filter((entry) => !preview.subjects.some((item) => item.resources.entries.some((other) => other.entityId === entry.entityId && other.resourceId === entry.resourceId))),
        shortages: preview.resources.shortages.filter((entry) => !preview.subjects.some((item) => item.resources.shortages.includes(entry))) }} />
      <p className="hint">Configured fuel and supply consumption is charged; ammunition is not. Units without movement orders stay where they are.</p>
      <label>Advancement note (optional)<input value={reason} onChange={(event) => setReason(event.target.value)} /></label>
      <div className="actions">
        <button type="button" className="primary" disabled={busy} onClick={() => attempt(async () => {
          await confirmCampaign(preview, terrain.env, reason.trim() || undefined);
          setNotice('Advancement committed.'); setReason(''); discard();
        })}>Confirm advancement</button>
        <button type="button" onClick={discard}>Discard preview</button>
      </div>
    </section>}

    <section>
      <h3>Pending regional transfers ({s.campaign.transfers.length})</h3>
      {!s.campaign.transfers.length && <p className="hint">No formation is waiting at a regional boundary.</p>}
      {s.campaign.transfers.map((transfer) => <div key={transfer.id} className="transfer-row">
        <p><strong>{names.get(transfer.subjectId)}</strong> · {names.get(transfer.fromRegionId)} → {names.get(transfer.toRegionId)}</p>
        <p>Arrived at the boundary {clock(transfer.arrivalAt)} · waits until {names.get(transfer.toRegionId)} reaches that time</p>
        <div className="actions">
          <button type="button" onClick={() => locate(transfer.position)}>Locate</button>
        </div>
        <details><summary>Synchronization override</summary>
          <label>Override reason<input value={overrideReason} onChange={(event) => setOverrideReason(event.target.value)} /></label>
          <div className="actions">
            <button type="button" disabled={!overrideReason.trim() || busy} onClick={() => attempt(async () => setOverride(await previewOverride(transfer.id, overrideReason, terrain.env)))}>Preview admission now</button>
            <button type="button" disabled={!overrideReason.trim() || busy} onClick={() => attempt(() => { holdPendingTransfer(transfer.id, overrideReason); setOverrideReason(''); })}>Hold in origin region</button>
          </div>
          {override?.request.override === transfer.id && <div className="preview">
            {override.subjects.map((item) => <p key={item.subjectId}>{item.name} continues {km(item.travelledMeters)} to {clock(item.endAt)} under the origin clock.</p>)}
            <div className="actions">
              <button type="button" className="primary" onClick={() => attempt(async () => { await confirmOverride(override, terrain.env); setOverride(undefined); setOverrideReason(''); })}>Confirm override</button>
              <button type="button" onClick={() => setOverride(undefined)}>Discard override</button>
            </div>
          </div>}
        </details>
      </div>)}
    </section>

    <section>
      <h3>Scheduled movement ({schedules.filter((item) => item.status === 'Scheduled' || item.status === 'Paused').length} open)</h3>
      {!schedules.length && <p className="hint">Schedule a Ready order from its Execution section in the movement inspector.</p>}
      {schedules.map((item) => {
        const execution = item.executionId ? s.executions.find((entry) => entry.id === item.executionId) : executionFor(s, item.orderId);
        return <div key={item.id} className="schedule-row">
          <p><strong>{names.get(item.orderId) ?? item.orderId}</strong> · {names.get(item.subjectId)}</p>
          <p>Departs {clock(item.departureAt)} · {item.status === 'Scheduled' && item.diagnostic ? 'Pending' : item.status}
            {execution && item.status === 'Started' ? ' · execution ' + execution.status.toLowerCase() + ', ' + km(execution.distanceMeters) : ''}</p>
          {item.diagnostic && <p className="warning">{item.diagnostic}</p>}
          {(item.status === 'Scheduled' || item.status === 'Paused') && <div className="actions">
            {item.status === 'Scheduled' && <button type="button" onClick={() => attempt(() => changeDeparture(item.id, { status: 'Paused' }))}>Pause departure</button>}
            {item.status === 'Paused' && <button type="button" onClick={() => attempt(() => changeDeparture(item.id, { status: 'Scheduled' }))}>Resume departure</button>}
            <button type="button" className="danger" onClick={() => attempt(() => changeDeparture(item.id, { status: 'Cancelled' }))}>Cancel departure</button>
          </div>}
        </div>;
      })}
    </section>

    <details className="campaign-history"><summary>Execution and clock history ({history.length})</summary>
      {history.map((item) => <p key={item.id}><small>{item.recordedAt.slice(0, 16).replace('T', ' ')}</small> {item.summary}{item.reason ? ' · ' + item.reason : ''}</p>)}
    </details>
    {notice && <p role="status">{notice}</p>}
    {error && <p className="error" role="alert">{error}</p>}
  </div>;
}

/** Schedule controls for one Ready order, shown in the movement inspector's Execution section. */
export function ScheduleControls({ s, orderId, subjectId }: { s: Scenario; orderId: string; subjectId: string }) {
  const current = s.campaign.schedules.find((item) => item.orderId === orderId && (item.status === 'Scheduled' || item.status === 'Paused'));
  const earliest = subjectTime(s, subjectId);
  const [value, setValue] = useState(toInput(earliest)), [error, setError] = useState('');
  if (current) return <div className="schedule-row">
    <p>Scheduled departure {clock(current.departureAt)} · {current.diagnostic ? 'Pending' : current.status}</p>
    {current.diagnostic && <p className="warning">{current.diagnostic}</p>}
    <p className="hint">Manage it in Campaign clocks → Scheduled movement.</p>
  </div>;
  return <div>
    <label>Departure (UTC)<input type="datetime-local" aria-label="Departure time" value={value} min={toInput(earliest)} onChange={(event) => setValue(event.target.value)} /></label>
    <button type="button" onClick={() => { try { scheduleOrder(orderId, fromInput(value)); setError(''); } catch (failure) { setError(explain(failure)); } }}>Schedule departure</button>
    <p className="hint">The formation's campaign time is {clock(earliest)}. It departs when its regional clock is advanced through the departure time.</p>
    {error && <p className="error" role="alert">{error}</p>}
  </div>;
}
