import { MobilityEditor } from './mobility-editor.js';
import { Fix } from '../diagnostic.js';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { Scenario } from '../../../../packages/domain/model.js';
import type { Location } from '../../../../packages/domain/military/positions.js';
import { acknowledge, acknowledgeableCodes, captureTrace, editWaypoints, newOrder, refreshOrder, reverseRoute, staleAcknowledgements, unacknowledged, validateOrder } from '../../../../packages/domain/movement/orders.js';
import { interpolate, portableLine, routeMetrics } from '../../../../packages/domain/movement/geometry.js';
import { infrastructureKinds, type MovementOrder } from '../../../../packages/domain/movement/schema.js';
import { resolvePositions } from '../../../../packages/domain/military/operations.js';
import { ReferencePicker } from '../military/reference-picker.js';
import { deleteOrder, updateMobility, updateMovementModes, updateOrder } from '../store.js';
import type { TerrainEnvironment } from '../terrain/environment.js';
import { MovementAnalysis, hours } from './execution-panels.js';
import type { PreviewDisplay } from './map.js';
import { download } from '../forms.js';
import type { Planner, RouteDisplay } from './planner.js';

const distance = (n: number, naval = false) => (n / (naval ? 1852 : 1000)).toLocaleString('en-US', { maximumFractionDigits: 2 }) + (naval ? ' nm' : ' km');
const statuses = ['Draft', 'Ready', 'Requires review', 'Cancelled'];
const explain = (failure: unknown) => failure instanceof Error ? failure.message : String(failure);
const candidates = (s: Scenario) => s.military.records.filter((item) =>
  (item.kind === 'ground' || item.kind === 'ship' || item.kind === 'naval') && item.position.mode === 'independent');

export function RouteLayers({ s, plan }: { s: Scenario; plan: Planner }) {
  const { display, setDisplay } = plan;
  const set = (change: Partial<RouteDisplay>) => setDisplay({ ...display, ...change });
  return <details className="route-layers"><summary>Movement route layers</summary>
    <label>Route visibility<select aria-label="Route visibility" value={display.scope} onChange={(e) => set({ scope: e.target.value as RouteDisplay['scope'] })}>
      {['All routes', 'Subject routes', 'Selected route', 'Hidden'].map((scope) => <option key={scope}>{scope}</option>)}
    </select></label>
    <label>Map order status<select aria-label="Map order status" value={display.status} onChange={(e) => set({ status: e.target.value })}>
      <option value="">Any status</option>{statuses.map((status) => <option key={status}>{status}</option>)}
    </select></label>
    <label>Map route domain<select aria-label="Map route domain" value={display.domain} onChange={(e) => set({ domain: e.target.value })}>
      <option value="">Any domain</option><option value="ground">Ground</option><option value="naval">Naval</option>
    </select></label>
    <label>Map route faction<select aria-label="Map route faction" value={display.faction} onChange={(e) => set({ faction: e.target.value })}>
      <option value="">Any faction</option>{s.military.records.filter((record) => record.kind === 'faction').map((record) => <option key={record.id} value={record.id}>{record.name}</option>)}
    </select></label>
    <label><input type="checkbox" checked={display.cancelled} onChange={(e) => set({ cancelled: e.target.checked })} /> Show cancelled orders</label>
  </details>;
}

export function OrderWorkspace({ s, plan }: { s: Scenario; plan: Planner }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState(''), [filter, setFilter] = useState(''), [sort, setSort] = useState('Recent');
  const [page, setPage] = useState(0), [subject, setSubject] = useState(''), [error, setError] = useState('');
  const [modes, setModes] = useState(JSON.stringify(plan.modes, null, 2));
  const [mobility, setMobility] = useState(JSON.stringify(s.mobility, null, 2));
  const records = useMemo(() => new Map(s.military.records.map((item) => [item.id, item])), [s.military.records]);
  const items = plan.orders.filter(({ order, state }) => (!filter || filter === state) &&
    (order.name + ' ' + records.get(order.subjectId)?.name + ' ' + (order.alternative ?? '')).toLowerCase().includes(query.trim().toLowerCase()));
  items.sort((a, b) => sort === 'Distance' ? routeMetrics(a.order).metres - routeMetrics(b.order).metres
    : sort === 'Name' ? a.order.name.localeCompare(b.order.name) : b.order.updatedAt.localeCompare(a.order.updatedAt));
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} onCancel={() => plan.setWorkspace(false)} className="order-workspace">
    <div className="modalhead"><h2>Movement orders</h2><button aria-label="Close movement orders" onClick={() => plan.setWorkspace(false)}>×</button></div>
    <div className="order-workspace-body">
      <fieldset><legend>New route</legend><ReferencePicker label="Movement subject" choices={candidates(s)} records={s.military.records} value={subject} change={setSubject} />
        <button disabled={!subject || !!plan.draft} onClick={() => {
          try { plan.create(subject); } catch (failure) { setError(explain(failure)); }
        }}>Plan movement</button>{plan.draft && <p>Finish the active route edit before starting another.</p>}
      </fieldset>
      <div className="mil-form-grid">
        <label>Search movement orders<input type="search" value={query} onChange={(e) => { setQuery(e.target.value); setPage(0); }} /></label>
        <label>Order status<select aria-label="Order status" value={filter} onChange={(e) => { setFilter(e.target.value); setPage(0); }}>
          <option value="">Any status</option>{statuses.map((status) => <option key={status}>{status}</option>)}
        </select></label>
        <label>Sort orders<select aria-label="Sort orders" value={sort} onChange={(e) => { setSort(e.target.value); setPage(0); }}>
          <option>Recent</option><option>Name</option><option>Distance</option>
        </select></label>
      </div>
      <p>{items.length} orders</p>
      <div className="mil-tree">
        {items.slice(page * 20, page * 20 + 20).map(({ order, state }) => <button type="button" className="entry" key={order.id}
          disabled={!!plan.draft} onClick={() => { plan.select(order); plan.fitOrder(order); }}>
          <span>{order.name}</span><small>{records.get(order.subjectId)?.name ?? 'Missing subject'} · {state} · {distance(routeMetrics(order).metres)}</small>
        </button>)}
      </div>
      {items.length > 20 && <div className="actions">
        <button disabled={!page} onClick={() => setPage(page - 1)}>Previous orders</button>
        <button disabled={(page + 1) * 20 >= items.length} onClick={() => setPage(page + 1)}>Next orders</button>
      </div>}
      <details><summary>Scenario transportation modes</summary>
        <label>Transportation modes (JSON)<textarea rows={8} value={modes} onChange={(e) => setModes(e.target.value)} /></label>
        <button onClick={() => {
          try { updateMovementModes(JSON.parse(modes)); setError(''); }
          catch (failure) { setError(explain(failure)); }
        }}>Save transportation modes</button>
      </details>
      <details><summary>Mobility profiles and movement rules</summary>
        <MobilityEditor mobility={s.mobility} saved={(value) => setMobility(JSON.stringify(value, null, 2))} />
        <p className="hint">Profiles and rules are scenario configuration. Speeds are metres per hour; null terrain modifiers mean impassable. Demonstration values are fictional.</p>
        <label>Mobility configuration (JSON)<textarea rows={14} value={mobility} onChange={(e) => setMobility(e.target.value)} /></label>
        <button onClick={() => {
          try { updateMobility(JSON.parse(mobility)); setError(''); }
          catch (failure) { setError(explain(failure)); }
        }}>Save mobility configuration</button>
      </details>
      <details><summary>Executions ({s.executions.length})</summary>
        {[...s.executions].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 50).map((item) => {
          const order = s.orders.find((entry) => entry.id === item.orderId);
          return <button type="button" className="entry" key={item.id} disabled={!order || !!plan.draft} onClick={() => { if (order) { plan.select(order); plan.fitOrder(order); } }}>
            <span>{order?.name ?? item.orderId}</span><small>{item.status} · {distance(item.distanceMeters)} · {hours(item.elapsedSeconds)}</small>
          </button>;
        })}
      </details>
      {error && <p className="error" role="alert">{error}</p>}
    </div>
  </dialog>;
}

export function OrderInspector({ s, plan, locate, openSubject, terrain, setPreview, shared }: {
  s: Scenario; plan: Planner; locate: (point: Location) => void; openSubject: (id: string) => void;
  terrain?: TerrainEnvironment; setPreview: (preview?: PreviewDisplay) => void;
  shared?: { save?: (order: MovementOrder, status: 'Draft' | 'Ready', expected: string | null) => Promise<void>; readyLabel?: string; draftLabel?: string };
}) {
  const [saving, setSaving] = useState(false);
  const [ackReason, setAckReason] = useState('');
  const order = plan.current!;
  const { draft, subject } = plan;
  const [error, setError] = useState(''), [units, setUnits] = useState<'km' | 'nm'>(subject?.domain === 'naval' ? 'nm' : 'km');
  const [pointId, selectPoint] = useState(''), [legId, selectLeg] = useState(''), [copySubject, setCopySubject] = useState('');
  const metrics = routeMetrics(order), editing = !!draft;
  const diagnostics = useMemo(() => validateOrder(s, order), [s, order]);
  const selectedPoint = order.waypoints.find((point) => point.id === pointId);
  const pickedLeg = metrics.legs.find((part) => part.leg.id === legId);
  const recorded = plan.orders.find((entry) => entry.order.id === order.id);
  const moveMode = plan.mode || plan.defaultMode;
  const origin = order.waypoints[0];
  const names = useMemo(() => new Map(s.military.records.map((item) => [item.id, item.name])), [s.military.records]);
  const modify = (patch: Partial<MovementOrder>) => { setError(''); plan.update({ ...order, ...patch, status: 'Draft' }); };
  const changePoints = (waypoints: MovementOrder['waypoints']) => plan.update(editWaypoints(order, waypoints, moveMode));
  const attempt = (action: () => void) => {
    setError('');
    try { action(); } catch (failure) { setError(explain(failure)); }
  };
  async function persist(status: MovementOrder['status']) {
    if (saving) return;
    setError('');
    setSaving(true);
    try {
      const expected = draft ? draft.expected : recorded?.order.revision;
      if (shared) {
        if (!shared.save || (status !== 'Draft' && status !== 'Ready')) return;
        await shared.save(order, status, expected ?? null);
        plan.select(order);
      } else {
        const saved = updateOrder(order, status, expected);
        if (saved) plan.select(saved);
      }
    } catch (failure) {
      setError(explain(failure));
    } finally { setSaving(false); }
  }
  const showPoint = (id: string, point: Location) => { selectPoint(id); locate(point); };
  const editPoint = (axis: number, value: number) => {
    if (!selectedPoint || !Number.isFinite(value) || Math.abs(value) > (axis ? 90 : 180)) return;
    const coordinates = [...selectedPoint.coordinates] as Location;
    coordinates[axis] = value;
    const next = editWaypoints(order, order.waypoints.map((item) => item.id === pointId
      ? { ...item, coordinates, infrastructure: undefined, installationId: undefined } : item), moveMode);
    plan.update(pointId === origin?.id ? { ...next, origin: { ...next.origin, coordinates } } : next);
  };
  return <section className="route-inspector" aria-label="Movement order inspector">
    <span className="eyebrow">{editing ? 'Route edit' : recorded?.state ?? order.status}</span><h2>{order.name}</h2>
    <p>{subject?.record.name ?? 'Missing subject'}{subject?.domain ? ' · ' + subject.domain : ''}
      {subject && 'factionId' in subject.record && subject.record.factionId ? ' · ' + (names.get(subject.record.factionId) ?? '') : ''}</p>
    <div className="actions">
      <button onClick={() => plan.fitOrder(order)}>Fit route</button>
      <button disabled={!subject || editing} onClick={() => openSubject(order.subjectId)}>Inspect movement subject</button>
      {!editing && (!shared || shared.save) && <button onClick={() => plan.start(order, order.revision, false)}>Edit route</button>}
    </div>
    <p className="metric">{distance(metrics.metres, units === 'nm')} along route</p>
    <p>{distance(metrics.displacement, units === 'nm')} straight-line displacement</p>
    <label>Distance units<select aria-label="Distance units" value={units} onChange={(e) => setUnits(e.target.value as 'km' | 'nm')}>
      <option value="km">Kilometres</option><option value="nm">Nautical miles</option>
    </select></label>
    {order.waypoints.length > 0 && <dl><dt>Planned origin</dt><dd>{order.origin.type} · {order.origin.coordinates.map((v) => v.toFixed(5)).join(', ')}</dd>
      <dt>Destination</dt><dd>{order.waypoints.at(-1)?.coordinates.map((v) => v.toFixed(5)).join(', ')}</dd></dl>}
    {[...metrics.byMode].map(([mode, value]) => <p key={mode}>{plan.modes.find((item) => item.id === mode)?.name ?? mode} · {distance(value, units === 'nm')}</p>)}
    {editing ? <>
      <label>Order name<input value={order.name} onChange={(e) => modify({ name: e.target.value })} /></label>
      <label>Origin type<select aria-label="Origin type" value={order.origin.type} onChange={(e) => {
        if (e.target.value === 'Current position') attempt(() => plan.update(refreshOrder(s, order, true)));
        else modify({ origin: { ...order.origin, type: 'Planned departure' } });
      }}><option>Current position</option><option>Planned departure</option></select></label>
      <label>Requested departure (UTC)<input type="datetime-local" value={order.requestedDeparture?.slice(0, 16) ?? ''} onChange={(e) =>
        modify({ requestedDeparture: e.target.value ? new Date(e.target.value + 'Z').toISOString() : undefined })} /></label>
      {plan.modes.find((item) => item.id === order.legs.at(-1)?.mode)?.infrastructure === 'Railways' && <label>Railway arrival
        <select value={order.railArrival ?? 'Disembark'} onChange={(e) => modify({ railArrival: e.target.value as MovementOrder['railArrival'] })}>
          <option>Disembark</option><option>Remain aboard</option>
        </select></label>}
      <label>Alternative or sequence label<input value={order.alternative ?? ''} onChange={(e) => modify({ alternative: e.target.value })} /></label>
      <label>Order notes<textarea value={order.notes ?? ''} onChange={(e) => modify({ notes: e.target.value })} /></label>
      <div className="actions">
        <button aria-pressed={plan.plot} onClick={() => plan.setPlot(!plan.plot)}>{plan.plot ? 'Pause map plotting' : 'Plot on map'}</button>
        <button disabled={order.waypoints.length < 2} onClick={() => plan.update(reverseRoute(order))}>Reverse route</button>
        <button onClick={() => attempt(() => plan.update(refreshOrder(s, order, true)))}>Rebase origin</button>
        <button onClick={() => attempt(() => plan.update(refreshOrder(s, order)))}>Refresh participants</button>
      </div>
      <label>Mode for new legs<select aria-label="Mode for new legs" value={moveMode} onChange={(e) => plan.setMode(e.target.value)}>
        {plan.modes.filter((item) => item.domain === subject?.domain).map((mode) => <option key={mode.id} value={mode.id}>{mode.name}</option>)}
      </select></label>
      <details><summary>Snapping</summary>
        <label><input type="checkbox" checked={plan.snap} onChange={(e) => plan.setSnap(e.target.checked)} /> Enable scenario snapping</label>
        <label>Snap radius (px)<input type="number" min="2" max="50" value={plan.tolerance} onChange={(e) => plan.setTolerance(Math.min(50, Math.max(2, Number(e.target.value))))} /></label>
        <label>Maximum snap distance (m)<input type="number" min="1" value={plan.range ?? ''} onChange={(e) => plan.setRange(e.target.valueAsNumber > 0 ? e.target.valueAsNumber : undefined)} /></label>
        {infrastructureKinds.map((kind) => <label key={kind}><input type="checkbox" checked={plan.kinds.has(kind)}
          onChange={(e) => { const next = new Set(plan.kinds); if (e.target.checked) next.add(kind); else next.delete(kind); plan.setKinds(next); }} /> {kind}</label>)}
        <button onClick={plan.nextSnap}>Next nearby candidate</button>
        <p>Hold Shift to plot without snapping.</p>
      </details>
      {plan.hover?.name && <p className="route-snap">Snap · {plan.hover.name} · {plan.hover.kind}{plan.hover.source && ' · ' + plan.hover.source}</p>}
      {plan.placement && <p>Click a location for the selected waypoint.</p>}
    </> : <>{order.railArrival === 'Remain aboard' && <p>Remain aboard on railway arrival</p>}{order.requestedDeparture && <p>Requested departure {order.requestedDeparture}</p>}
      {order.alternative && <p>{order.alternative}</p>}{order.notes && <p>{order.notes}</p>}</>}
    <details open><summary>Waypoints ({order.waypoints.length})</summary>
      {order.waypoints.map((point, i) => <button className="entry" type="button" key={point.id} onClick={() => showPoint(point.id, point.coordinates)}>
        {i + 1} · {point.label || point.coordinates.map((v) => v.toFixed(5)).join(', ')}
        {point.infrastructure && ' · Snapped'}
      </button>)}
      {editing && <button onClick={() => {
        const center = order.waypoints.at(-1)?.coordinates ?? order.origin.coordinates;
        const id = crypto.randomUUID(); changePoints([...order.waypoints, { id, coordinates: [...center] }]); selectPoint(id);
      }}>Add waypoint numerically</button>}
      {selectedPoint && editing && <div key={selectedPoint.id} className="route-point">
        {['Waypoint longitude', 'Waypoint latitude'].map((label, i) => <label key={label}>{label}
          <input type="number" step="any" defaultValue={selectedPoint.coordinates[i]} key={selectedPoint.coordinates[i]}
            disabled={origin?.id === pointId && order.origin.type === 'Current position'} onBlur={(e) => editPoint(i, e.target.valueAsNumber)} />
        </label>)}
        <label>Waypoint label<input value={selectedPoint.label ?? ''} onChange={(e) => changePoints(order.waypoints.map((point) =>
          point.id === pointId ? { ...point, label: e.target.value } : point))} /></label>
        {subject?.domain === 'ground' && origin?.id !== pointId && <label>Explicit crossing<select value={selectedPoint.crossingId ?? ''} onChange={(e) => {
          const feature = s.features.find((item) => item.id === e.target.value);
          const coordinates = feature?.geometry.type === 'Point' ? [feature.geometry.coordinates[0], feature.geometry.coordinates[1]] as Location : selectedPoint.coordinates;
          changePoints(order.waypoints.map((point) => point.id === pointId ? { ...point, coordinates, crossingId: feature?.id } : point));
        }}><option value="">None</option>{s.features.filter((item) => item.geometry.type === 'Point' && item.properties.crossing).map((item) =>
          <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>}
        <label>Transition or waypoint notes<textarea value={selectedPoint.transition ?? ''} onChange={(e) => changePoints(order.waypoints.map((point) =>
          point.id === pointId ? { ...point, transition: e.target.value } : point))} /></label>
        <div className="actions">
          <button disabled={origin?.id === pointId && order.origin.type === 'Current position'} onClick={() => plan.setPlacement(pointId)}>Place waypoint on map</button>
          <button disabled={!selectedPoint.infrastructure && !selectedPoint.installationId} onClick={() => changePoints(order.waypoints.map((item) =>
            item.id === pointId ? { ...item, infrastructure: undefined, installationId: undefined } : item))}>Clear snap reference</button>
          {[-1, 1].map((delta) => {
            const i = order.waypoints.indexOf(selectedPoint);
            return <button key={delta} disabled={i === 0 || i + delta < 1 || i + delta >= order.waypoints.length} onClick={() => {
              const next = [...order.waypoints]; [next[i], next[i + delta]] = [next[i + delta], next[i]]; changePoints(next);
            }}>{delta < 0 ? 'Move waypoint earlier' : 'Move waypoint later'}</button>;
          })}
          <button disabled={origin?.id === pointId} onClick={() => { changePoints(order.waypoints.filter((item) => item.id !== pointId)); selectPoint(''); }}>Remove waypoint</button>
          <button disabled={origin?.id === pointId} onClick={() => changePoints(order.waypoints.slice(0, order.waypoints.indexOf(selectedPoint) + 1))}>Truncate here</button>
        </div>
      </div>}
    </details>
    <details open><summary>Legs ({metrics.legs.length})</summary>
      {metrics.legs.map(({ leg, length, vertices }, i) => <button type="button" className="entry" key={leg.id} onClick={() => {
        selectLeg(leg.id); if (vertices.length) locate(vertices[0]);
      }}>Leg {i + 1} · {plan.modes.find((mode) => mode.id === leg.mode)?.name ?? leg.mode} · {distance(length, units === 'nm')}</button>)}
      {pickedLeg && pickedLeg.leg.trace && <p>Source · {s.features.find((feature) => feature.id === pickedLeg.leg.trace?.start.featureId)?.name ?? pickedLeg.leg.trace.start.featureId}</p>}
      {pickedLeg && editing && <div className="route-point">
        <label>Leg transportation mode<select aria-label="Leg transportation mode" value={pickedLeg.leg.mode} onChange={(e) => modify({
          legs: order.legs.map((leg) => leg.id === legId ? { ...leg, mode: e.target.value } : leg),
        })}>{plan.modes.map((mode) => <option key={mode.id} value={mode.id}>{mode.name}</option>)}</select></label>
        <label>Leg instructions<textarea value={pickedLeg.leg.instructions ?? ''} onChange={(e) => modify({
          legs: order.legs.map((leg) => leg.id === legId ? { ...leg, instructions: e.target.value } : leg),
        })} /></label>
        <div className="actions">
          <button onClick={() => attempt(() => plan.update(captureTrace(s, order, legId)))}>Preview infrastructure trace</button>
          <button disabled={!pickedLeg.leg.trace} onClick={() => modify({ legs: order.legs.map((leg) =>
            leg.id === legId ? { ...leg, vertices: undefined, trace: undefined } : leg) })}>Clear trace</button>
          <button disabled={pickedLeg.vertices.length < 2} onClick={() => {
            const i = order.waypoints.findIndex((point) => point.id === pickedLeg.leg.to), id = crypto.randomUUID();
            const point = interpolate(pickedLeg.vertices[0], pickedLeg.vertices.at(-1)!, 0.5);
            const next = [...order.waypoints]; next.splice(i, 0, { id, coordinates: point }); changePoints(next); selectPoint(id);
          }}>Insert waypoint</button>
        </div>
      </div>}
    </details>
    <details><summary>Physical participants</summary>
      {[['Active participants', subject?.active.map((item) => item.id)], ['Passive transported participants', subject?.passive.map((item) => item.id)],
        ['Independent organizational descendants', subject?.independentSubordinates]].map(([label, ids]) =>
        <p key={label as string}><strong>{label}</strong> · {(ids as string[] | undefined)?.map((id) => names.get(id)).join(', ') || 'None'}</p>)}
    </details>
    <details open><summary>Route validation</summary>
      {diagnostics.map((item, i) => <p key={i} className={item.severity === 'error' ? 'error' : ''}>{item.message}<Fix code={item.code} /></p>)}
      {editing && unacknowledged(order, diagnostics).length > 0 && <div className="route-point">
        <label>Acknowledgement reason<textarea value={ackReason} onChange={(e) => setAckReason(e.target.value)} /></label>
        {unacknowledged(order, diagnostics).map((issue, i) => <button key={i} onClick={() => attempt(() => { plan.update(acknowledge(order, issue, ackReason)); setAckReason(''); })}>
          Acknowledge: {issue.message}</button>)}
      </div>}
      {(order.acknowledgements ?? []).map((ack) => <p key={ack.id} className={staleAcknowledgements(order, diagnostics).includes(ack) ? 'hint' : ''}>
        Acknowledged {ack.code} · {ack.reason} · {ack.actor} · {ack.at.slice(0, 10)}{staleAcknowledgements(order, diagnostics).includes(ack) ? ' · no longer matches a current warning' : ''}
      </p>)}
      {order.acknowledgement && <p className="hint">Legacy review note (does not authorize warnings): {order.acknowledgement}</p>}
      {diagnostics.some((item) => item.severity === 'warning' && !acknowledgeableCodes.has(item.code)) && <p className="hint">Other warnings are informational.</p>}
    </details>
    {!editing && recorded && terrain && !shared && <MovementAnalysis s={s} order={order} terrain={terrain} locate={locate} setPreview={setPreview} />}
    {editing ? <div className="actions">
      <button className="primary" disabled={saving} onClick={() => void persist('Draft')}>{shared?.draftLabel ?? 'Save draft'}</button>
      <button disabled={saving} onClick={() => void persist('Ready')}>{shared?.readyLabel ?? 'Mark ready'}</button>
      <button disabled={saving} onClick={plan.cancel}>Discard route edit</button>
    </div> : <>
      <div className="actions">
        {!shared && order.status !== 'Cancelled' && <button onClick={() => void persist('Cancelled')}>Cancel order</button>}
        {!shared && <button className="danger" onClick={() => {
          if (window.confirm('Delete this movement order?')) { deleteOrder(order.id); plan.cancel(); }
        }}>Delete order</button>}
        <button onClick={() => download(order.name + '.geojson', { type: 'FeatureCollection', features: metrics.legs.filter(({ vertices }) => vertices.length >= 2).map(({ leg, vertices }) =>
          ({ type: 'Feature', id: leg.id, properties: { name: order.name, mode: leg.mode }, geometry: portableLine(vertices) })) })}>Export route GeoJSON</button>
        <button onClick={() => download(order.name + '.order.json', { format: 'pacific-atlas-order', version: 1, order })}>Export order JSON</button>
      </div>
      {(!shared || shared.save) && <details><summary>Duplicate route</summary>
        <ReferencePicker label="Copy subject" choices={candidates(s)} records={s.military.records} value={copySubject} change={setCopySubject} />
        <button onClick={() => attempt(() => {
          const next = newOrder(s, copySubject || order.subjectId);
          plan.start({ ...order, id: next.id, name: order.name.slice(0, 230) + ' copy', subjectId: next.subjectId, plannedFrom: next.plannedFrom,
            origin: { ...order.origin, type: 'Planned departure' }, snapshot: undefined, acknowledgement: undefined, acknowledgements: [],
            status: 'Draft', revision: next.revision, createdAt: next.createdAt, updatedAt: next.updatedAt }, undefined, false);
        })}>Create draft copy</button>
      </details>}
      <details><summary>Order history</summary>
        {s.journal.filter((event) => event.changes.some((change) => change.recordId === order.id)).slice(-20).reverse().map((event) =>
          <p key={event.id}>{event.summary} · {event.recordedAt}</p>)}
      </details>
    </>}
    {error && <p className="error" role="alert">{error}</p>}
  </section>;
}

export function locateCoordinates(scenario: Scenario, id: string) {
  return resolvePositions(scenario.military.records).get(id);
}
