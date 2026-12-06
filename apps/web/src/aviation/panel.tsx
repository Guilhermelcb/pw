import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Fix } from '../diagnostic.js';
import type { MissionInput } from '../../../../packages/domain/aviation/admin.js';
import type { Scenario } from '../../../../packages/domain/model.js';
import type { Location } from '../../../../packages/domain/military/positions.js';
import type { MilitaryRecord } from '../../../../packages/domain/military/schema.js';
import { aviationHosts } from '../../../../packages/domain/aviation/characteristics.js';
import { estimatedHostPosition, flightContext, homeHost, planMission, type MissionPlan } from '../../../../packages/domain/aviation/flight.js';
import { unitAvailability } from '../../../../packages/domain/aviation/availability.js';
import { missionTypes, revisable, stationMissions, type AirMission, type MissionType } from '../../../../packages/domain/aviation/schema.js';
import { metresBetween } from '../../../../packages/domain/movement/geometry.js';
import { subjectTime } from '../../../../packages/domain/campaign/clocks.js';
import { cancelAirMission, planAirMission, recallAirMission, resolveAirOutcome, reviseAirRecovery, scheduleAirMission, validateAirMission } from '../store.js';
import { clock } from '../campaign/panel.js';

const explain = (failure: unknown) => failure instanceof Error ? failure.message : String(failure);
const km = (metres: number) => (metres / 1000).toLocaleString('en-US', { maximumFractionDigits: 1 }) + ' km';
const duration = (seconds: number) => Math.floor(seconds / 3600) + ' h ' + String(Math.round(seconds % 3600 / 60)).padStart(2, '0') + ' min';
const toInput = (iso: string) => iso.slice(0, 16);
const fromInput = (value: string) => value ? new Date(value + ':00.000Z').toISOString() : '';
const short = (iso: string) => iso.slice(0, 10) + ' ' + iso.slice(11, 16);
const basisText = { Fixed: 'fixed airfield', Current: 'carrier position held (no movement order)', Simulated: 'simulated carrier position',
  'Movement order estimate': 'estimated along the carrier\'s active movement order', 'Scheduled departure estimate': 'estimated along the carrier\'s scheduled movement order' };
const coords = ([lon, lat]: Location) => lat.toFixed(3) + '°, ' + lon.toFixed(3) + '°';
type Squadron = Extract<MilitaryRecord, { kind: 'air' }>;
type Resolution = NonNullable<NonNullable<AirMission['outcome']>['resolution']>['action'];
type Draft = {
  id?: string; revision?: string; name: string; type: MissionType; originId: string; departureAt: string; recoveryId: string; alternateRecoveryId: string;
  allocations: { unitId: string; templateId: string; quantity: number }[]; waypoints: Location[]; speedKnots: string; timeOnStationMinutes: string;
  preparationMinutes: string; areaRadiusKm: string; profile: string; fuelConfiguration: 'Internal' | 'External'; notes: string;
};
const optional = (value: string) => value.trim() === '' ? undefined : Number(value);
const toDraft = (mission: AirMission): Draft => ({ id: mission.id, revision: mission.revision, name: mission.name, type: mission.type, originId: mission.originId, departureAt: toInput(mission.departureAt),
  recoveryId: mission.recoveryId, alternateRecoveryId: mission.alternateRecoveryId ?? '', allocations: mission.allocations.map((item) => ({ ...item })),
  waypoints: mission.waypoints.map((point) => [...point] as Location), speedKnots: mission.speedKnots?.toString() ?? '',
  timeOnStationMinutes: mission.timeOnStationMinutes?.toString() ?? '', preparationMinutes: mission.preparationMinutes?.toString() ?? '',
  areaRadiusKm: mission.areaRadiusKm?.toString() ?? '', profile: mission.profile ?? '', fuelConfiguration: mission.fuelConfiguration ?? 'Internal', notes: mission.notes ?? '' });
const fromDraft = (draft: Draft) => ({ id: draft.id, name: draft.name.trim() || 'Untitled mission', type: draft.type, originId: draft.originId,
  departureAt: fromInput(draft.departureAt), recoveryId: draft.recoveryId, alternateRecoveryId: draft.alternateRecoveryId || undefined,
  allocations: draft.allocations.filter((item) => item.unitId && item.templateId && item.quantity > 0), waypoints: draft.waypoints,
  speedKnots: optional(draft.speedKnots), timeOnStationMinutes: optional(draft.timeOnStationMinutes), preparationMinutes: optional(draft.preparationMinutes),
  areaRadiusKm: optional(draft.areaRadiusKm), profile: draft.profile || undefined,
  fuelConfiguration: draft.fuelConfiguration === 'External' ? 'External' as const : undefined, notes: draft.notes.trim() || undefined });

/** Mission plans for display, recomputed when the scenario changes. */
export function useMissionPlans(s: Scenario) {
  return useMemo(() => new Map(s.aviation.missions.filter((item) => revisable.has(item.status))
    .map((mission) => [mission.id, planMission(s, mission)] as const)), [s.aviation, s.military.records, s.executions, s.orders, s.assessments, s.campaign, s.features]);
}

function PlanSummary({ plan, names }: { plan: MissionPlan; names: Map<string, string> }) {
  return <div className="preview aviation-plan" aria-label="Flight plan">
    <p><strong className={'feasibility ' + plan.feasibility.toLowerCase()}>{plan.feasibility}</strong> · {km(plan.totalMeters)} · airborne {duration(plan.airborneSeconds)} ·
      ends {clock(plan.endAt)}{plan.litres !== undefined ? ' · ' + Math.round(plan.litres).toLocaleString('en-US') + ' L fuel (characteristics estimate)' : ''}</p>
    <table className="phase-table"><thead><tr><th>Phase</th><th>Starts (UTC)</th><th>Duration</th><th>Distance</th></tr></thead><tbody>
      {plan.phases.map((phase, i) => <tr key={i}><td>{phase.phase}</td><td>{short(phase.start)}</td><td>{duration((Date.parse(phase.end) - Date.parse(phase.start)) / 1000)}</td>
        <td>{phase.distanceMeters > 0 ? km(phase.distanceMeters) : ''}</td></tr>)}
    </tbody></table>
    {plan.recovery && <p>Planned recovery {plan.recovery.alternate ? 'at the alternate ' : 'at '}<strong>{names.get(plan.recovery.hostId)}</strong> · {coords(plan.recovery.position)} ·
      {' '}{plan.recovery.basis ? basisText[plan.recovery.basis] : ''}</p>}
    <p className="hint">Farthest point {km(plan.farthestMeters)} from the launch point.</p>
    {plan.checks.map((check, i) => <p key={i} className={check.severity === 'error' ? 'error' : check.severity === 'warning' ? 'warning' : 'hint'}>{check.message}{check.severity !== 'info' && <Fix code={check.code} />}</p>)}
  </div>;
}

/** Air operations: mission queue, planning, validation, scheduling, active mission progress and adjudication. */
export function AirOperationsPanel({ s, selected, select, setPlotting, setDraftPoints, locate, close, shared }: {
  s: Scenario; selected?: string; select: (id?: string) => void;
  setPlotting: (handler?: (point: Location) => void) => void; setDraftPoints: (points?: Location[]) => void;
  locate: (point: Location) => void; close: () => void;
  shared?: { save?: (mission: MissionInput & { id?: string }, expected: string | null,
    action: 'Draft' | 'Validate' | 'Schedule') => Promise<AirMission> };
}) {
  const records = s.military.records;
  const names = useMemo(() => new Map(records.map((item) => [item.id, item.name])), [records]);
  const hosts = useMemo(() => aviationHosts(records), [records]);
  const squadrons = useMemo(() => records.filter((item): item is Squadron => item.kind === 'air'), [records]);
  const mission = s.aviation.missions.find((item) => item.id === selected);
  const [draft, setDraft] = useState<Draft>();
  const previous = useRef<AirMission>();
  const saving = useRef(false);
  const [busy, setBusy] = useState(false);
  const [plotting, setPlot] = useState(false);
  const [error, setError] = useState(''), [notice, setNotice] = useState(''), [reason, setReason] = useState('');
  const [statusFilter, setStatusFilter] = useState<'Open' | 'All'>('Open');
  const [recovery, setRecovery] = useState({ recoveryId: '', alternateRecoveryId: '' });
  const [resolution, setResolution] = useState<{ action: Resolution; hostId: string }>({ action: 'Returned to unit', hostId: '' });
  useEffect(() => {
    // A new, unsaved draft survives deselection; selecting a mission replaces the draft with that mission.
    const observed = previous.current;
    previous.current = mission;
    setDraft((current) => {
      if (!mission) return current && !current.id ? current : undefined;
      if (shared && !shared.save) return undefined;
      if (!revisable.has(mission.status)) return undefined;
      if (shared && !saving.current && current?.id === mission.id && observed?.id === mission.id &&
        JSON.stringify(fromDraft(current)) !== JSON.stringify(fromDraft(toDraft(observed)))) return current;
      return toDraft(mission);
    });
    if (mission) setPlot(false);
    setError('');
    if (mission) setRecovery({ recoveryId: mission.recoveryId, alternateRecoveryId: mission.alternateRecoveryId ?? '' }); }, [mission?.id, mission?.revision]);
  useEffect(() => { setDraftPoints(draft?.waypoints); }, [draft?.waypoints]);
  useEffect(() => {
    setPlotting(plotting ? (point) => setDraft((current) => current && { ...current, waypoints: [...current.waypoints, point] }) : undefined);
    return () => setPlotting(undefined);
  }, [plotting]);
  useEffect(() => () => setDraftPoints(undefined), []);
  async function attempt(action: () => unknown | Promise<unknown>, done?: string) {
    if (saving.current) return;
    saving.current = true;
    setBusy(true); setError(''); setNotice('');
    try { await action(); if (done) setNotice(done); }
    catch (failure) { setError(explain(failure)); }
    finally { saving.current = false; setBusy(false); }
  }
  const preview = useMemo(() => {
    if (!draft || !draft.originId || !draft.recoveryId || !draft.departureAt) return undefined;
    const input = fromDraft(draft);
    if (!input.allocations.length) return undefined;
    try {
      return planMission(s, { ...input, id: draft.id ?? 'draft', status: 'Draft', diagnostics: [], createdAt: input.departureAt, updatedAt: input.departureAt, revision: 'draft' } as AirMission);
    } catch { return undefined; }
  }, [draft, s]);
  const selectMission = (id?: string) => {
    setError(''); setNotice(''); setReason(''); setPlot(false); select(id);
  };
  const newMission = () => {
    const origin = hosts[0]?.id ?? '';
    const unit = squadrons.find((item) => homeHost(records, item.id) === origin);
    selectMission(undefined); setNotice('');
    setDraft({ name: 'New air mission', type: 'Patrol', originId: origin, departureAt: toInput(origin ? subjectTime(s, origin) : s.campaignDate), recoveryId: origin,
      alternateRecoveryId: '', allocations: unit?.aircraft[0] ? [{ unitId: unit.id, templateId: unit.aircraft[0].templateId, quantity: 1 }] : [],
      waypoints: [], speedKnots: '', timeOnStationMinutes: '60', preparationMinutes: '', areaRadiusKm: '', profile: '', fuelConfiguration: 'Internal', notes: '' });
    setPlot(true);
  };
  const missions = [...s.aviation.missions].filter((item) => statusFilter === 'All' || !['Completed', 'Cancelled'].includes(item.status) ||
    (item.outcome && item.outcome.kind !== 'Recovered' && !item.outcome.resolution)).sort((a, b) => a.departureAt.localeCompare(b.departureAt));
  const profiles = draft ? [...new Set(draft.allocations.flatMap((item) => {
    const type = records.find((record) => record.id === item.templateId);
    return type?.kind === 'aircraft-type' ? (type.specs.profiles ?? []).map((profile) => profile.label) : [];
  }))] : [];
  const set = (patch: Partial<Draft>) => setDraft((current) => current && { ...current, ...patch });
  const ctx = mission?.flight ? flightContext(s, mission) : undefined;
  const dirty = !!(mission && draft && JSON.stringify(draft) !== JSON.stringify(toDraft(mission)));
  const target = mission?.flight?.recoveryHostId ?? mission?.recoveryId;
  const actual = mission?.flight && target ? estimatedHostPosition(s, target, Date.parse(mission.flight.at)) : undefined;

  return <div className="campaign-panel aviation-panel">
    <section>
      <div className="panelhead"><h3>Air operations</h3><button type="button" className="link" onClick={close}>Hide</button></div>
      <p className="hint">Air missions launch, fly and recover as regional campaign clocks advance. Aircraft are counted by unit and type; a mission's aircraft
        follow the flight, not their carrier, until recovery.</p>
      <div className="actions">
        {(!shared || shared.save) && <button type="button" className="primary" disabled={!hosts.length || busy} onClick={newMission}>New air mission</button>}
        <label className="check"><input type="checkbox" checked={statusFilter === 'All'} onChange={(event) => setStatusFilter(event.target.checked ? 'All' : 'Open')} /> Show finished missions</label>
      </div>
      {!hosts.length && <p className="hint">Create an installation with an airfield capability or a carrier-capable ship first.</p>}
      <div className="mission-queue" role="list" aria-label="Mission queue">
        {missions.map((item) => <button type="button" role="listitem" key={item.id} className={'mission-row' + (item.id === selected ? ' active' : '')}
          onClick={() => { setNotice(''); select(item.id); }}>
          <span className={'mission-status ' + item.status.toLowerCase()}>{item.status}</span> <strong>{item.name}</strong>
          <small>{item.type} · {names.get(item.originId)} · {clock(item.departureAt)}{item.flight && item.status === 'Active' ? ' · ' + item.flight.phase : ''}
            {item.outcome && !item.outcome.resolution && item.outcome.kind !== 'Recovered' ? ' · needs adjudication' : ''}</small>
        </button>)}
        {!missions.length && <p className="hint">No air missions.</p>}
      </div>
    </section>

    {draft && <section aria-label="Mission planning">
      <h3>{draft.id ? 'Revise mission' : 'Plan mission'}</h3>
      {mission && mission.status !== 'Draft' && <p className="hint">Saving a revision returns the mission to Draft. Validate and schedule it again.</p>}
      <label>Mission name<input value={draft.name} onChange={(event) => set({ name: event.target.value })} /></label>
      <div className="mil-form-grid">
        <label>Mission type<select value={draft.type} onChange={(event) => set({ type: event.target.value as MissionType })}>
          {missionTypes.map((item) => <option key={item}>{item}</option>)}</select></label>
        <label>Departure (UTC)<input type="datetime-local" aria-label="Mission departure" value={draft.departureAt} onChange={(event) => set({ departureAt: event.target.value })} /></label>
        <label>Departure airbase or carrier<select aria-label="Departure host" value={draft.originId} onChange={(event) => set({ originId: event.target.value })}>
          {hosts.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <label>{draft.type === 'Ferry' ? 'Destination' : 'Recovery'} airbase or carrier<select aria-label="Recovery host" value={draft.recoveryId} onChange={(event) => set({ recoveryId: event.target.value })}>
          {hosts.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <label>Alternate recovery<select aria-label="Alternate recovery" value={draft.alternateRecoveryId} onChange={(event) => set({ alternateRecoveryId: event.target.value })}>
          <option value="">None</option>{hosts.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <label>Performance profile<select value={draft.profile} onChange={(event) => set({ profile: event.target.value })}>
          <option value="">Aircraft type values</option>{profiles.map((item) => <option key={item}>{item}</option>)}</select></label>
        <label>Fuel configuration<select value={draft.fuelConfiguration} onChange={(event) => set({ fuelConfiguration: event.target.value as Draft['fuelConfiguration'] })}>
          <option value="Internal">Internal fuel only</option><option value="External">With external fuel tanks</option></select></label>
        <label>Mission speed (kn)<input type="number" min="1" placeholder="Cruise" value={draft.speedKnots} onChange={(event) => set({ speedKnots: event.target.value })} /></label>
        {stationMissions.has(draft.type) && <label>Time on station (min)<input type="number" min="0" value={draft.timeOnStationMinutes} onChange={(event) => set({ timeOnStationMinutes: event.target.value })} /></label>}
        <label>Preparation (min)<input type="number" min="0" placeholder="0" value={draft.preparationMinutes} onChange={(event) => set({ preparationMinutes: event.target.value })} /></label>
        {draft.type !== 'Ferry' && <label>Operating area radius (km)<input type="number" min="0" value={draft.areaRadiusKm} onChange={(event) => set({ areaRadiusKm: event.target.value })} /></label>}
      </div>
      <h4>Aircraft</h4>
      {draft.allocations.map((allocation, i) => {
        const unit = squadrons.find((item) => item.id === allocation.unitId);
        const availability = unit ? unitAvailability(unit, s.aviation.missions.filter((item) => item.id !== draft.id)).find((item) => item.templateId === allocation.templateId) : undefined;
        const update = (patch: Partial<Draft['allocations'][number]>) => set({ allocations: draft.allocations.map((item, j) => j === i ? { ...item, ...patch } : item) });
        return <div key={i} className="mil-form-grid allocation-row">
          <label>Unit<select aria-label={'Allocation unit ' + (i + 1)} value={allocation.unitId} onChange={(event) => {
            const next = squadrons.find((item) => item.id === event.target.value);
            update({ unitId: event.target.value, templateId: next?.aircraft[0]?.templateId ?? '' });
          }}>
            <option value="">Choose a unit</option>
            {squadrons.map((item) => <option key={item.id} value={item.id}>{item.name}{homeHost(records, item.id) !== draft.originId ? ' (elsewhere)' : ''}</option>)}
          </select></label>
          <label>Aircraft type<select value={allocation.templateId} onChange={(event) => update({ templateId: event.target.value })}>
            {(unit?.aircraft ?? []).map((row) => <option key={row.templateId} value={row.templateId}>{names.get(row.templateId)}</option>)}</select></label>
          <label>Quantity<input type="number" min="1" aria-label={'Allocation quantity ' + (i + 1)} value={allocation.quantity} onChange={(event) => update({ quantity: Number(event.target.value) })} /></label>
          <p className="hint">{availability ? (availability.available ?? '?') + ' available of ' + (availability.operational ?? '?') + ' operational' : ''}
            <button type="button" className="link" onClick={() => set({ allocations: draft.allocations.filter((_, j) => j !== i) })}>Remove</button></p>
        </div>;
      })}
      <button type="button" onClick={() => set({ allocations: [...draft.allocations, { unitId: '', templateId: '', quantity: 1 }] })}>Add aircraft</button>
      <h4>Flight waypoints</h4>
      <p className="hint">{draft.type === 'Ferry' ? 'Optional waypoints before the destination.' : 'The last waypoint is the destination or operating area.'} Flights follow great circles between waypoints; no pathfinding is applied.</p>
      <ol className="waypoints">{draft.waypoints.map((point, i) => <li key={i}>{coords(point)}
        <button type="button" className="link" onClick={() => set({ waypoints: draft.waypoints.filter((_, j) => j !== i) })}>Remove</button></li>)}</ol>
      <div className="actions">
        <button type="button" className={plotting ? 'active' : ''} aria-pressed={plotting} onClick={() => setPlot(!plotting)}>{plotting ? 'Stop adding waypoints' : 'Add waypoints on the map'}</button>
        <button type="button" disabled={!draft.waypoints.length} onClick={() => set({ waypoints: [] })}>Clear waypoints</button>
      </div>
      {plotting && <p className="hint" role="status">Click the map to add waypoints.</p>}
      <label>Notes<input value={draft.notes} onChange={(event) => set({ notes: event.target.value })} /></label>
      {preview && <PlanSummary plan={preview} names={names} />}
      <div className="actions">
        <button type="button" className="primary" disabled={busy} onClick={() => void attempt(async () => {
          const input = fromDraft(draft);
          const saved = shared?.save ? await shared.save(input, draft.revision ?? null, 'Draft') : planAirMission(input);
          if (shared) setDraft(toDraft(saved));
          setPlot(false); select(saved.id);
        }, 'Mission saved as draft.')}>Save draft</button>
        {dirty && <p className="hint">Save the draft before validating or scheduling this revision.</p>}
        {shared && draft.revision && mission?.revision !== draft.revision && <p className="warning">This mission changed while you were editing. Reopen it to review the changes.
          <button type="button" disabled={busy || !mission} onClick={() => { if (mission) setDraft(toDraft(mission)); }}>Reload mission</button></p>}
        {draft.id && mission?.status === 'Draft' && <button type="button" disabled={dirty || busy} onClick={() => void attempt(async () => {
          if (shared?.save) await shared.save(fromDraft(draft), draft.revision ?? null, 'Validate');
          else {
            const review = validateAirMission(draft.id!);
            if (review.errors.length) throw Error('Validation failed: ' + review.errors.join(' '));
          }
        }, 'Mission validated.')}>Validate</button>}
        {mission?.status === 'Validated' && <button type="button" disabled={dirty || busy} onClick={() => void attempt(async () => {
          if (shared?.save) await shared.save(fromDraft(draft), draft.revision ?? null, 'Schedule');
          else scheduleAirMission(mission.id);
        }, 'Launch scheduled.')}>Schedule launch</button>}
        {!shared && mission && revisable.has(mission.status) && <button type="button" className="danger" onClick={() => void attempt(() => cancelAirMission(mission.id, reason || undefined), 'Mission cancelled.')}>Cancel mission</button>}
        {!draft.id && <button type="button" onClick={() => { setDraft(undefined); setPlot(false); }}>Discard</button>}
      </div>
      {mission && mission.diagnostics.length > 0 && <details open><summary>Latest validation ({mission.diagnostics.length})</summary>
        {mission.diagnostics.map((text, i) => <p key={i} className="hint">{text}</p>)}</details>}
    </section>}

    {mission && (!revisable.has(mission.status) || (shared && !shared.save)) && <section aria-label="Mission progress">
      <h3>{mission.name}</h3>
      <p><span className={'mission-status ' + mission.status.toLowerCase()}>{mission.status}</span> {mission.type} · {mission.allocations.map((item) => item.quantity + ' × ' + names.get(item.templateId) + ' (' + names.get(item.unitId) + ')').join(', ')}</p>
      {mission.flight && <>
        <p>Phase <strong>{mission.flight.phase}</strong> · simulated to {clock(mission.flight.at)} · {coords(mission.flight.position)}</p>
        <p>Flown {km(mission.flight.flownMeters)} · airborne {duration(mission.flight.airborneSeconds)}
          {ctx?.enduranceSeconds !== undefined ? ' · remaining endurance ' + duration(Math.max(0, ctx.enduranceSeconds - mission.flight.airborneSeconds)) : ' · endurance unknown'}</p>
        {mission.flight.fuel && <p>Onboard aviation fuel {Math.round(mission.flight.fuel.allocations.reduce((sum, row) => sum + row.remainingLitres, 0))} L remaining
          {' · loaded from ' + (names.get(mission.flight.fuel.sourceId) ?? mission.flight.fuel.sourceId)}</p>}
        {mission.flight.pendingRegionId && <p className="warning">Waiting for the destination region’s clock.</p>}
        {target && <p>Recovery destination <strong>{names.get(target)}</strong>{mission.flight.recoveryHostId && mission.flight.recoveryHostId !== mission.recoveryId ? ' (alternate)' : ''}
          {actual ? ' · now at ' + coords(actual.position) + (mission.flight.phase !== 'Complete' ? ' · ' + km(metresBetween(mission.flight.position, actual.position)) + ' away' : '') : ''}</p>}
        <button type="button" onClick={() => locate(mission.flight!.position)}>Locate aircraft</button>
      </>}
      {mission.outcome && <p className={mission.outcome.kind === 'Unresolved' ? 'error' : mission.outcome.kind === 'Recovered away' && !mission.outcome.resolution ? 'warning' : ''}>
        {mission.outcome.message}{mission.outcome.resolution ? ' · ' + mission.outcome.resolution.action + ': ' + mission.outcome.resolution.reason : ''}</p>}
      {mission.diagnostics.map((text, i) => <p key={i} className="warning">{text}</p>)}
      {!shared && (mission.status === 'Active' || mission.status === 'Interrupted') && <details open={mission.status === 'Interrupted'}><summary>Recovery instructions</summary>
        <div className="mil-form-grid">
          <label>Recovery<select aria-label="Revised recovery" value={recovery.recoveryId} onChange={(event) => setRecovery({ ...recovery, recoveryId: event.target.value })}>
            {hosts.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
          <label>Alternate<select value={recovery.alternateRecoveryId} onChange={(event) => setRecovery({ ...recovery, alternateRecoveryId: event.target.value })}>
            <option value="">None</option>{hosts.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        </div>
        <label>Reason<input aria-label="Air operations reason" value={reason} onChange={(event) => setReason(event.target.value)} /></label>
        <div className="actions">
          <button type="button" disabled={!reason.trim()} onClick={() => attempt(() => { reviseAirRecovery(mission.id, { recoveryId: recovery.recoveryId, alternateRecoveryId: recovery.alternateRecoveryId || undefined }, reason); setReason(''); }, 'Recovery revised.')}>Revise recovery</button>
          {mission.status === 'Active' && <button type="button" disabled={!reason.trim()} onClick={() => attempt(() => { recallAirMission(mission.id, reason); setReason(''); }, 'Mission recalled.')}>Recall</button>}
        </div>
      </details>}
      {!shared && mission.outcome && !mission.outcome.resolution && mission.outcome.kind !== 'Recovered' && <details open><summary>Adjudicate outcome</summary>
        <p className="hint">Nothing is destroyed automatically. Record what happened to the aircraft.</p>
        <div className="mil-form-grid">
          <label>Decision<select aria-label="Adjudication" value={resolution.action} onChange={(event) => setResolution({ ...resolution, action: event.target.value as typeof resolution.action })}>
            {(['Returned to unit', 'Unit rehosted', 'Recovered administratively', 'Aircraft written off'] as const).map((item) => <option key={item}>{item}</option>)}</select></label>
          {resolution.action === 'Unit rehosted' && <label>New host<select value={resolution.hostId} onChange={(event) => setResolution({ ...resolution, hostId: event.target.value })}>
            <option value="">{mission.outcome.hostId ? names.get(mission.outcome.hostId) : 'Choose'}</option>{hosts.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>}
        </div>
        <label>Reason<input aria-label="Adjudication reason" value={reason} onChange={(event) => setReason(event.target.value)} /></label>
        <button type="button" disabled={!reason.trim()} onClick={() => attempt(() => { resolveAirOutcome(mission.id, resolution.action, reason, resolution.hostId || undefined); setReason(''); }, 'Outcome recorded.')}>Record adjudication</button>
      </details>}
    </section>}
    <details className="campaign-history"><summary>Air operations history</summary>
      {s.journal.filter((item) => item.type.startsWith('Air mission') || ['Recovery revised', 'Mission outcome resolved', 'Airfield condition changed'].includes(item.type))
        .slice(-30).reverse().map((item) => <p key={item.id}><small>{item.recordedAt.slice(0, 16).replace('T', ' ')}</small> {item.summary}{item.reason ? ' · ' + item.reason : ''}</p>)}
    </details>
    {notice && <p role="status">{notice}</p>}
    {error && <p className="error" role="alert">{error}</p>}
  </div>;
}
