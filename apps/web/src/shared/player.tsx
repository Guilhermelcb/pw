import React, { useMemo, useState } from 'react';
import type { Scenario } from '../../../../packages/domain/model.js';
import type { MilitaryRecord } from '../../../../packages/domain/military/schema.js';
import type { Location } from '../../../../packages/domain/military/positions.js';
import { missionTypes } from '../../../../packages/domain/aviation/schema.js';
import type { MovementOrder } from '../../../../packages/domain/movement/schema.js';
import { describeSubject } from '../../../../packages/domain/movement/subjects.js';
import { subjectTime } from '../../../../packages/domain/campaign/clocks.js';
import { orderKindLabels, pendingStatuses, type AdjudicationReport, type ControlEntry, type IntelligenceContact, type Notification,
  type OrderPayload, type PlaySettings, type Submission } from '../../../../packages/shared-campaign/play.js';
import type { SharedSnapshot } from '../../../../packages/shared-campaign/protocol.js';
import { clock } from '../campaign/panel.js';
import { message } from '../forms.js';
import { sharedAPI, type AirCheck, type MovementCheck, type PlayerOperation } from './client.js';

export const statusClass = (status: string) => status === 'Rejected' || status === 'Cancelled' || status === 'Reversed' ? 'error'
  : status === 'Revision requested' ? 'hint' : '';

/** Converts a route drawn with the existing movement planner into an order proposal. The server rebuilds and checks it. */
export function movementPayload(s: Scenario, order: MovementOrder): OrderPayload {
  const subject = describeSubject(s.military.records, order.subjectId);
  const movement = { subjectId: order.subjectId, name: order.name, waypoints: order.waypoints.map((point) => point.coordinates),
    modes: order.legs.map((leg) => leg.mode), departureAt: order.requestedDeparture ?? subjectTime(s, order.subjectId), notes: order.notes };
  if (movement.modes.length > 1 && new Set(movement.modes).size === 1) movement.modes = [movement.modes[0]];
  return subject?.domain === 'naval' ? { kind: 'naval-movement', movement } : { kind: 'ground-movement', movement };
}

export function payloadSummary(s: Scenario, payload: OrderPayload) {
  const name = (id: string) => s.military.records.find((item) => item.id === id)?.name ?? 'Undisclosed record';
  switch (payload.kind) {
    case 'ground-movement': case 'naval-movement':
      return name(payload.movement.subjectId) + ' · ' + (payload.movement.waypoints.length - 1) + ' legs · departs ' + clock(payload.movement.departureAt);
    case 'air-mission':
      return payload.mission.type + ' · ' + payload.mission.allocations.map((item) => item.quantity + ' × ' + item.templateId + ' of ' + name(item.unitId)).join(', ') +
        ' · departs ' + clock(payload.mission.departureAt);
    case 'cancellation': return 'Interrupt ' + payload.cancellation.target + ' · ' + payload.cancellation.reason;
    case 'organization': return name(payload.organization.recordId) + ' · ' + payload.organization.reason;
    case 'replenishment': return name(payload.replenishment.entityId) + ' · ' + payload.replenishment.quantity + ' ' + payload.replenishment.resourceId;
  }
}

export function payloadRoute(payload: OrderPayload | undefined): Location[] | undefined {
  if (!payload) return;
  if (payload.kind === 'ground-movement' || payload.kind === 'naval-movement') return payload.movement.waypoints as Location[];
  if (payload.kind === 'air-mission') return payload.mission.waypoints as Location[];
}

export function SubmissionCard({ s, item, selected, select, children }: {
  s: Scenario; item: Submission; selected?: boolean; select?: () => void; children?: React.ReactNode;
}) {
  const latest = item.revisions.at(-1)!;
  return <article className="play-card" aria-label={'Order ' + latest.payload.kind} data-selected={selected || undefined}>
    <header>
      <button type="button" className="entry" aria-pressed={!!selected} onClick={select}>
        <strong>{orderKindLabels[item.kind]}</strong> <span className={statusClass(item.status)}>{item.status}</span>
        <small>{payloadSummary(s, latest.payload)}</small>
      </button>
    </header>
    {selected && <>
      {item.response && <p className="hint">Umpire response: {item.response}</p>}
      <details><summary>Revisions ({item.revisions.length})</summary>
        {item.revisions.map((revision) => <p key={revision.number}>#{revision.number} · {revision.as === 'administrator' ? 'Administrator modification' : 'Player revision'} ·
          {' '}{revision.by.name} · {clock(revision.campaignAt)} campaign · {new Date(revision.at).toLocaleString('en-GB')}{revision.note ? ' · ' + revision.note : ''}</p>)}
      </details>
      <details><summary>History</summary>
        {item.history.map((entry, index) => <p key={index}>{entry.status} · {entry.action}{entry.by ? ' · ' + entry.by.name : ''} · {clock(entry.campaignAt)} campaign ·
          {' '}{new Date(entry.at).toLocaleString('en-GB')}{entry.note ? ' · ' + entry.note : ''}</p>)}
      </details>
      {children}
    </>}
  </article>;
}

export function ActivityFeed({ notifications, reports }: { notifications: Notification[]; reports?: AdjudicationReport[] }) {
  const [kind, setKind] = useState('');
  const items = useMemo(() => [...notifications].reverse().filter((item) => !kind || item.kind === kind), [notifications, kind]);
  const kinds = [...new Set(notifications.map((item) => item.kind))];
  return <section aria-label="Activity feed">
    <h2>Activity</h2>
    <label>Notification type<select value={kind} onChange={(event) => setKind(event.target.value)}>
      <option value="">All notifications</option>{kinds.map((item) => <option key={item}>{item}</option>)}
    </select></label>
    {reports && reports.length > 0 && <details open><summary>Adjudication reports ({reports.length})</summary>
      {[...reports].reverse().map((report) => <article key={report.id} className="play-card" aria-label="Adjudication report">
        <strong>{report.title}</strong><small>{report.kind} · {clock(report.campaignAt)}</small><p>{report.description}</p>
      </article>)}
    </details>}
    <div className="shared-list" aria-label="Notifications">
      {items.slice(0, 200).map((item) => <p key={item.id} className="play-note"><strong>{item.kind}</strong> · {item.text}
        <small>{clock(item.campaignAt)} campaign · {new Date(item.at).toLocaleString('en-GB')}</small></p>)}
      {!items.length && <p>No notifications.</p>}
    </div>
  </section>;
}

export function IntelList({ contacts, selected, select, locate, children }: {
  contacts: IntelligenceContact[]; selected: string; select: (id: string) => void; locate: (point: Location) => void; children?: React.ReactNode;
}) {
  const contact = contacts.find((item) => item.id === selected);
  return <section aria-label="Intelligence contacts">
    <h2>Intelligence</h2>
    <p className="hint">Reports, not live tracks. Positions and identities are estimates from the time of observation.</p>
    <div className="shared-list">
      {contacts.map((item) => <button type="button" key={item.id} className="entry" aria-pressed={item.id === selected} onClick={() => {
        select(item.id);
        if (item.reportedPosition) locate(item.reportedPosition);
      }}>{item.title}<small>{item.status} · {item.confidence} · observed {clock(item.observedAt)}</small></button>)}
      {!contacts.length && <p>No intelligence contacts.</p>}
    </div>
    {contact && <article className="play-card" aria-label="Intelligence contact">
      <strong>{contact.title}</strong>
      <p>{contact.estimatedKind}{contact.estimatedSize ? ' · ' + contact.estimatedSize : ''}{contact.estimatedIdentity ? ' · ' + contact.estimatedIdentity : ''}</p>
      <p>Confidence {contact.confidence}{contact.accuracyKm !== undefined ? ' · within about ' + contact.accuracyKm + ' km' : ''} · observed {clock(contact.observedAt)}</p>
      {contact.reportedPosition && <p>Reported at {contact.reportedPosition[1].toFixed(3)}, {contact.reportedPosition[0].toFixed(3)}</p>}
      {contact.source && <p>Source: {contact.source}</p>}
      {Object.entries(contact.disclosed).map(([key, value]) => <p key={key}><strong>{key}</strong> · {value}</p>)}
      <details><summary>Report history</summary>{contact.history.map((entry, index) =>
        <p key={index}>{entry.action} · {clock(entry.campaignAt)}{entry.note ? ' · ' + entry.note : ''}</p>)}</details>
      {children}
    </article>}
  </section>;
}

type Planner = { create: (id: string) => void; draft?: unknown; cancel: () => void; current?: MovementOrder };

/** Order preparation for players: proposals only. Nothing a player does here changes the authoritative campaign. */
export function PlayerOrders({ snapshot, planner, revising, setRevising, setDraftPoints, setPicker, observer }: {
  snapshot: SharedSnapshot; planner: Planner; revising?: { id: string; expected: string }; setRevising: (value?: { id: string; expected: string }) => void;
  setDraftPoints: (points?: Location[]) => void; setPicker: (handler?: (point: Location) => void) => void; observer: boolean;
}) {
  const { scenario: s, play, id } = snapshot;
  const [selected, setSelected] = useState('');
  const [kind, setKind] = useState<OrderPayload['kind']>('ground-movement');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const control = useMemo(() => new Map(play.control.map((entry) => [entry.id, entry])), [play.control]);
  const settings = play.settings[0];
  const orderable = s.military.records.filter((item) => control.get(item.id)?.order);
  const mine = [...play.submissions].reverse();
  const current = mine.find((item) => item.id === selected);
  async function run(operation: PlayerOperation) {
    if (busy) return;
    setBusy(true); setError('');
    try { await sharedAPI.player(id, operation); }
    catch (failure) { setError(message(failure)); }
    finally { setBusy(false); }
  }
  return <section aria-label="Player orders">
    <h2>Orders</h2>
    {observer ? <p className="hint">Observers can follow the campaign but cannot submit orders.</p> : <>
      <p className="hint">Orders are proposals. An umpire reviews each one before anything happens in the campaign.</p>
      {revising && <p role="status">Revising an order. Your next submission adds a revision to it. <button type="button" onClick={() => setRevising(undefined)}>Stop revising</button></p>}
      <label>Order type<select value={kind} onChange={(event) => { setKind(event.target.value as OrderPayload['kind']); setDraftPoints(undefined); setPicker(undefined); }}>
        {Object.entries(orderKindLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
      {(kind === 'ground-movement' || kind === 'naval-movement') && <MovementStart s={s} records={orderable} domain={kind === 'naval-movement' ? 'naval' : 'ground'}
        disabled={!!planner.draft} start={planner.create} />}
      {kind === 'air-mission' && <AirProposal key={revising?.id ?? 'new'} snapshot={snapshot} units={orderable.filter((item) => item.kind === 'air')}
        setDraftPoints={setDraftPoints} setPicker={setPicker} submit={(payload, submit) => run({ kind: 'submission.save', id: revising?.id, expected: revising?.expected ?? null, payload, submit })} />}
      {kind === 'cancellation' && <CancellationProposal s={s} submissions={mine} control={control}
        submit={(payload) => run({ kind: 'submission.save', id: revising?.id, expected: revising?.expected ?? null, payload, submit: true })} />}
      {kind === 'organization' && <OrganizationProposal s={s} records={orderable}
        submit={(payload) => run({ kind: 'submission.save', id: revising?.id, expected: revising?.expected ?? null, payload, submit: true })} />}
      {kind === 'replenishment' && <ReplenishmentProposal s={s} records={orderable}
        submit={(payload) => run({ kind: 'submission.save', id: revising?.id, expected: revising?.expected ?? null, payload, submit: true })} />}
    </>}
    {error && <p role="alert" className="error">{error}</p>}
    <h3>My orders</h3>
    <div className="play-cards">
      {mine.map((item) => <SubmissionCard key={item.id} s={s} item={item} selected={item.id === selected} select={() => {
        setSelected(item.id === selected ? '' : item.id);
        setDraftPoints(item.id === selected ? undefined : payloadRoute(item.revisions.at(-1)!.payload));
      }}>
        {!observer && <div className="actions">
          {settings?.reviseWhen.includes(item.status) && <button type="button" disabled={busy} onClick={() => {
            setRevising({ id: item.id, expected: item.revision });
            setKind(item.kind);
          }}>Revise order</button>}
          {item.status === 'Draft' && <button type="button" disabled={busy} onClick={() => void run({ kind: 'submission.save', id: item.id,
            expected: item.revision, payload: item.revisions.at(-1)!.payload, submit: true })}>Submit for approval</button>}
          {settings?.withdrawWhen.includes(item.status) && <button type="button" className="danger" disabled={busy}
            onClick={() => void run({ kind: 'submission.withdraw', id: item.id, expected: item.revision })}>Withdraw order</button>}
        </div>}
      </SubmissionCard>)}
      {!mine.length && <p>You have not prepared any orders.</p>}
    </div>
    {current && pendingStatuses.has(current.status) && <p className="hint">Awaiting umpire review.</p>}
  </section>;
}

function MovementStart({ s, records, domain, start, disabled }: {
  s: Scenario; records: MilitaryRecord[]; domain: 'ground' | 'naval'; start: (id: string) => void; disabled: boolean;
}) {
  const [subject, setSubject] = useState('');
  const [error, setError] = useState('');
  const choices = records.filter((item) => describeSubject(s.military.records, item.id)?.domain === domain && item.kind !== 'command' &&
    'position' in item && item.position.mode === 'independent');
  return <form className="shared-form" onSubmit={(event) => {
    event.preventDefault();
    setError('');
    try { start(subject); } catch (failure) { setError(message(failure)); }
  }}>
    <label>Formation to move<select value={subject} onChange={(event) => setSubject(event.target.value)}>
      <option value="">Choose a formation you command</option>
      {choices.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
    </select></label>
    <button disabled={!subject || disabled}>Plot route on the map</button>
    <p className="hint">Click the map to add waypoints, then check feasibility and submit the route from the route inspector.</p>
    {error && <p role="alert" className="error">{error}</p>}
  </form>;
}

export function MovementFeasibility({ id, payload }: { id: string; payload: OrderPayload }) {
  const [result, setResult] = useState<MovementCheck>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return <section aria-label="Movement feasibility">
    <button type="button" disabled={busy} onClick={async () => {
      setBusy(true); setError('');
      try { setResult(await sharedAPI.assess(id, payload)); } catch (failure) { setError(message(failure)); setResult(undefined); }
      finally { setBusy(false); }
    }}>{busy ? 'Checking…' : 'Check feasibility'}</button>
    {result && <>
      <p><strong>{result.feasibility}</strong> · {(result.totalMeters / 1000).toFixed(1)} km · about {(result.movingSeconds / 3600).toFixed(1)} h moving
        {' '}· earliest departure {clock(result.earliestDeparture)}</p>
      {result.messages.map((text, index) => <p key={index} className={text.startsWith('error') ? 'error' : 'hint'}>{text}</p>)}
    </>}
    {error && <p role="alert" className="error">{error}</p>}
  </section>;
}

function AirProposal({ snapshot, units, setDraftPoints, setPicker, submit }: {
  snapshot: SharedSnapshot; units: MilitaryRecord[]; setDraftPoints: (points?: Location[]) => void;
  setPicker: (handler?: (point: Location) => void) => void; submit: (payload: OrderPayload, submit: boolean) => Promise<void>;
}) {
  const s = snapshot.scenario;
  const [name, setName] = useState('Air mission');
  const [type, setType] = useState<typeof missionTypes[number]>('Reconnaissance');
  const [unitId, setUnitId] = useState(units[0]?.id ?? '');
  const unit = units.find((item) => item.id === unitId);
  const aircraft = unit && 'aircraft' in unit ? (unit.aircraft as { templateId: string; operational?: number; present?: number }[]) : [];
  const [templateId, setTemplate] = useState('');
  const [quantity, setQuantity] = useState(2);
  const airfields = s.military.records.filter((item) => item.kind === 'installation' || item.kind === 'ship');
  const host = unit && 'position' in unit && unit.position.mode === 'hosted' ? unit.position.hostId : '';
  const [originId, setOrigin] = useState(host);
  const [recoveryId, setRecovery] = useState(host);
  const [departure, setDeparture] = useState(() => subjectTime(s, unitId || s.military.records[0]?.id || '').slice(0, 16));
  const [points, setPoints] = useState<Location[]>([]);
  const [station, setStation] = useState(60);
  const [check, setCheck] = useState<AirCheck>();
  const [error, setError] = useState('');
  const [plotting, setPlotting] = useState(false);
  const payload: OrderPayload = { kind: 'air-mission', mission: { name, type, originId: originId || host, recoveryId: recoveryId || host || originId,
    departureAt: new Date(departure + 'Z').toISOString(), waypoints: points,
    allocations: [{ unitId, templateId: templateId || aircraft[0]?.templateId || '', quantity }], timeOnStationMinutes: station } };
  function plot(on: boolean) {
    setPlotting(on);
    setPicker(on ? (point) => setPoints((old) => { const next = [...old, point]; setDraftPoints(next); return next; }) : undefined);
  }
  return <form className="shared-form" aria-label="Air mission proposal" onSubmit={(event) => event.preventDefault()}>
    <label>Mission name<input value={name} onChange={(event) => setName(event.target.value)} required /></label>
    <label>Mission type<select value={type} onChange={(event) => setType(event.target.value as typeof type)}>{missionTypes.map((item) => <option key={item}>{item}</option>)}</select></label>
    <label>Air unit<select value={unitId} onChange={(event) => setUnitId(event.target.value)}>
      <option value="">Choose an air unit you command</option>{units.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
    </select></label>
    <label>Aircraft type<select value={templateId || aircraft[0]?.templateId || ''} onChange={(event) => setTemplate(event.target.value)}>
      {aircraft.map((item) => <option key={item.templateId} value={item.templateId}>{item.templateId} ({item.operational ?? item.present ?? 0} operational)</option>)}
    </select></label>
    <label>Aircraft<input type="number" min={1} value={quantity} onChange={(event) => setQuantity(Number(event.target.value))} /></label>
    <label>Origin<select value={originId || host} onChange={(event) => setOrigin(event.target.value)}>
      <option value="">Choose a base</option>{airfields.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
    <label>Recovery base<select value={recoveryId || host} onChange={(event) => setRecovery(event.target.value)}>
      <option value="">Choose a base</option>{airfields.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
    <label>Departure (UTC)<input type="datetime-local" value={departure} onChange={(event) => setDeparture(event.target.value)} /></label>
    <label>Time on station (min)<input type="number" min={0} value={station} onChange={(event) => setStation(Number(event.target.value))} /></label>
    <p>{points.length} mission waypoints</p>
    <div className="actions">
      <button type="button" aria-pressed={plotting} onClick={() => plot(!plotting)}>{plotting ? 'Stop plotting' : 'Plot waypoints on the map'}</button>
      <button type="button" onClick={() => { setPoints([]); setDraftPoints(undefined); }}>Clear waypoints</button>
      <button type="button" disabled={!unitId} onClick={async () => {
        setError('');
        try { setCheck(await sharedAPI.airCheck(snapshot.id, payload)); } catch (failure) { setError(message(failure)); setCheck(undefined); }
      }}>Check feasibility</button>
    </div>
    {check && <div aria-label="Air mission feasibility">
      <p><strong>{check.feasible ? 'Feasible' : 'Not feasible'}</strong>{check.endAt ? ' · returns ' + clock(check.endAt) : ''}</p>
      {check.errors.map((text, index) => <p key={'e' + index} className="error">{text}</p>)}
      {check.warnings.map((text, index) => <p key={'w' + index} className="hint">{text}</p>)}
    </div>}
    <div className="actions">
      <button type="button" disabled={!unitId} onClick={() => void submit(payload, false).then(() => plot(false))}>Save draft order</button>
      <button type="button" className="primary" disabled={!unitId} onClick={() => void submit(payload, true).then(() => { plot(false); setDraftPoints(undefined); })}>Submit for approval</button>
    </div>
    {error && <p role="alert" className="error">{error}</p>}
  </form>;
}

function CancellationProposal({ s, submissions, control, submit }: {
  s: Scenario; submissions: Submission[]; control: Map<string, ControlEntry>; submit: (payload: OrderPayload) => Promise<void>;
}) {
  const options = [
    ...s.orders.filter((order) => control.get(order.subjectId)?.order).map((order) => ({ value: 'movement:' + order.id, label: 'Movement · ' + order.name })),
    ...s.aviation.missions.filter((mission) => mission.allocations.some((item) => control.get(item.unitId)?.order) && !['Completed', 'Cancelled'].includes(mission.status))
      .map((mission) => ({ value: 'air-mission:' + mission.id, label: 'Air mission · ' + mission.name })),
    ...submissions.filter((item) => item.kind !== 'cancellation' && ['Approved', 'Scheduled'].includes(item.status))
      .map((item) => ({ value: 'submission:' + item.id, label: 'My order · ' + payloadSummary(s, item.revisions.at(-1)!.payload) })),
  ];
  const [target, setTarget] = useState('');
  const [reason, setReason] = useState('');
  return <form className="shared-form" aria-label="Interruption request" onSubmit={(event) => {
    event.preventDefault();
    const [kind, ...rest] = target.split(':');
    void submit({ kind: 'cancellation', cancellation: { target: kind as 'movement', targetId: rest.join(':'), reason } }).then(() => setReason(''));
  }}>
    <label>Movement or mission to interrupt<select value={target} onChange={(event) => setTarget(event.target.value)}>
      <option value="">Choose</option>{options.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label>
    <label>Reason<textarea value={reason} onChange={(event) => setReason(event.target.value)} required /></label>
    <button className="primary" disabled={!target || !reason.trim()}>Submit for approval</button>
  </form>;
}

function OrganizationProposal({ s, records, submit }: { s: Scenario; records: MilitaryRecord[]; submit: (payload: OrderPayload) => Promise<void> }) {
  const [recordId, setRecord] = useState('');
  const [operationalId, setOperational] = useState('');
  const [reason, setReason] = useState('');
  const formations = s.military.records.filter((item) => item.kind === 'command' || item.kind === 'ground' || item.kind === 'naval');
  return <form className="shared-form" aria-label="Organization request" onSubmit={(event) => {
    event.preventDefault();
    void submit({ kind: 'organization', organization: { recordId, operationalId: operationalId || null, reason } }).then(() => setReason(''));
  }}>
    <label>Unit<select value={recordId} onChange={(event) => setRecord(event.target.value)}>
      <option value="">Choose a unit you command</option>{records.filter((item) => item.kind !== 'command').map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
    <label>Attach operationally to<select value={operationalId} onChange={(event) => setOperational(event.target.value)}>
      <option value="">Detach (no operational parent)</option>{formations.filter((item) => item.id !== recordId).map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
    <label>Reason<textarea value={reason} onChange={(event) => setReason(event.target.value)} required /></label>
    <button className="primary" disabled={!recordId || !reason.trim()}>Submit for approval</button>
  </form>;
}

function ReplenishmentProposal({ s, records, submit }: { s: Scenario; records: MilitaryRecord[]; submit: (payload: OrderPayload) => Promise<void> }) {
  const [entityId, setEntity] = useState('');
  const resources = s.military.settings?.resources ?? [];
  const [resourceId, setResource] = useState(resources[0]?.id ?? 'general-supplies');
  const [quantity, setQuantity] = useState(10);
  const [reason, setReason] = useState('');
  return <form className="shared-form" aria-label="Replenishment request" onSubmit={(event) => {
    event.preventDefault();
    void submit({ kind: 'replenishment', replenishment: { entityId, resourceId, quantity, reason } }).then(() => setReason(''));
  }}>
    <label>Unit or installation<select value={entityId} onChange={(event) => setEntity(event.target.value)}>
      <option value="">Choose</option>{records.filter((item) => item.kind !== 'command').map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
    <label>Resource<select value={resourceId} onChange={(event) => setResource(event.target.value)}>
      {resources.length ? resources.map((item) => <option key={item.id} value={item.id}>{item.name}</option>) : <option value="general-supplies">General supplies</option>}</select></label>
    <label>Quantity<input type="number" min={0.1} step="any" value={quantity} onChange={(event) => setQuantity(Number(event.target.value))} /></label>
    <label>Reason<textarea value={reason} onChange={(event) => setReason(event.target.value)} required /></label>
    <button className="primary" disabled={!entityId || !reason.trim() || !(quantity > 0)}>Submit for approval</button>
  </form>;
}

/** Edits a player may make directly: only the attributes the umpires allow, on records the player may edit. */
export function RecordAttributes({ id, record, settings, canEdit }: { id: string; record: MilitaryRecord; settings?: PlaySettings; canEdit: boolean }) {
  const allowed = settings?.editableAttributes ?? [];
  const [shortName, setShortName] = useState(record.shortName ?? '');
  const [notes, setNotes] = useState(record.notes ?? '');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  if (!canEdit || !allowed.length) return null;
  return <details><summary>Edit permitted attributes</summary>
    <form className="shared-form" onSubmit={async (event) => {
      event.preventDefault();
      setError(''); setNotice('');
      const patch: { shortName?: string; notes?: string } = {};
      if (allowed.includes('shortName')) patch.shortName = shortName;
      if (allowed.includes('notes')) patch.notes = notes;
      try { await sharedAPI.player(id, { kind: 'record.edit', recordId: record.id, expected: record.revision, patch }); setNotice('Saved.'); }
      catch (failure) { setError(message(failure)); }
    }}>
      {allowed.includes('shortName') && <label>Short name<input value={shortName} onChange={(event) => setShortName(event.target.value)} /></label>}
      {allowed.includes('notes') && <label>Notes<textarea value={notes} onChange={(event) => setNotes(event.target.value)} /></label>}
      <button>Save attributes</button>
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert" className="error">{error}</p>}
    </form>
  </details>;
}
