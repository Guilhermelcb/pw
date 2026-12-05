import React, { useMemo, useState } from 'react';
import { Fix } from '../diagnostic.js';
import { ResourceSummaryView } from '../military/resource-panel.js';
import type { Scenario } from '../../../../packages/domain/model.js';
import type { Location } from '../../../../packages/domain/military/positions.js';
import { assumptionTargets, executionEnvironment, executionFor, executionReview, latestAssessment, orderReadiness, previewAdvance, type ExecutionPreview } from '../../../../packages/domain/movement/execution.js';
import { pointAt, routeMetrics } from '../../../../packages/domain/movement/geometry.js';
import { openExecution, reviewState } from '../../../../packages/domain/movement/orders.js';
import type { Assumption } from '../../../../packages/domain/movement/records.js';
import type { MovementOrder } from '../../../../packages/domain/movement/schema.js';
import { describeSubject } from '../../../../packages/domain/movement/subjects.js';
import { KNOT_METRES_PER_HOUR } from '../../../../packages/domain/mobility/schema.js';
import { terrainLabel } from '../../../../packages/domain/terrain/taxonomy.js';
import { approveCoastException, approveMovementAssumption, assessOrder, beginExecution, cancelMovement, confirmAdvance, pauseMovement, reconcileMovement, resumeMovement } from '../store.js';
import type { TerrainEnvironment } from '../terrain/environment.js';
import type { PreviewDisplay } from './map.js';
import { subjectTime } from '../../../../packages/domain/campaign/clocks.js';
import { ScheduleControls } from '../campaign/panel.js';

const explain = (failure: unknown) => failure instanceof Error ? failure.message : String(failure);
const km = (metres: number) => (metres / 1000).toLocaleString('en-US', { maximumFractionDigits: 2 }) + ' km';
export const hours = (seconds: number) => {
  const h = Math.floor(seconds / 3600), m = Math.round((seconds - h * 3600) / 60);
  return (m === 60 ? h + 1 + ' h 0 min' : h + ' h ' + m + ' min');
};
const speed = (metresPerHour?: number, naval = false) => metresPerHour === undefined ? 'Unknown'
  : naval ? (metresPerHour / KNOT_METRES_PER_HOUR).toFixed(1) + ' kn' : (metresPerHour / 1000).toFixed(1) + ' km/h';
const assumptionKinds: Assumption['kind'][] = ['Provisional speed for unknown intervals', 'Accept rule warnings'];

/** Readiness facets, route terrain assessment, and the deterministic execution controls for one saved order. */
export function MovementAnalysis({ s, order, terrain, locate, setPreview }: {
  s: Scenario; order: MovementOrder; terrain: TerrainEnvironment; locate: (point: Location) => void; setPreview: (preview?: PreviewDisplay) => void;
}) {
  const assessment = latestAssessment(s, order.id);
  const execution = executionFor(s, order.id);
  const [error, setError] = useState(''), [busy, setBusy] = useState(false),
    [knots, setKnots] = useState(assessment?.speed.requestedKnots?.toString() ?? '');
  const naval = describeSubject(s.military.records, order.subjectId)?.domain === 'naval';
  const subjectAt = subjectTime(s, order.subjectId);
  const env = useMemo(() => executionEnvironment(execution && openExecution(execution.status) ? execution : undefined,
    { ...terrain.env, requestedKnots: knots ? Number(knots) : undefined }, subjectAt), [terrain.env, knots, execution, subjectAt]);
  const readiness = useMemo(() => orderReadiness(s, order, env), [s, order, env]);
  const history = s.executions.filter((item) => item.orderId === order.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const [showAll, setShowAll] = useState(false), [exceptionScope, setExceptionScope] = useState(''), [exceptionReason, setExceptionReason] = useState('');
  const attempt = async (action: () => unknown) => {
    setError(''); setBusy(true);
    try { await action(); } catch (failure) { setError(explain(failure)); } finally { setBusy(false); }
  };
  const assess = () => attempt(() => assessOrder(order.id, env));
  return <>
    <details open className="readiness"><summary>Readiness</summary>
      <dl>
        <dt>Planning</dt><dd>{readiness.planning}</dd>
        <dt>Terrain assessment</dt><dd>{readiness.terrain}{readiness.terrainChanged.length ? ' (' + readiness.terrainChanged.join(', ') + ')' : ''}</dd>
        <dt>Feasibility</dt><dd>{readiness.feasibility ?? 'Not evaluated'}</dd>
        <dt>Movement rules</dt><dd>{readiness.rules} · {s.mobility.rules.policy} policy</dd>
        <dt>Execution</dt><dd>{readiness.execution ?? 'Not started'}</dd>
      </dl>
      {readiness.reasons.map((reason) => <p key={reason} className="hint">{reason}</p>)}
    </details>
    <details open className="route-assessment"><summary>Route terrain analysis</summary>
      {naval && <label>Requested speed (kn)<input type="number" min="0" step="0.1" value={knots} onChange={(e) => setKnots(e.target.value)} /></label>}
      <button disabled={busy || !terrain.ready} onClick={assess}>{assessment ? 'Reassess route' : 'Assess route'}</button>
      {!terrain.ready && <p className="hint">Loading analytical terrain…</p>}
      {assessment && readiness.terrain === 'Current' && !openExecution(execution?.status ?? '') &&
        assessment.diagnostics.some((item) => item.code === 'naval-detailed-land' && item.fingerprint) && <details>
          <summary>Approve shoreline exception</summary>
          <label>Shoreline span<select value={exceptionScope} onChange={(event) => setExceptionScope(event.target.value)}>
            <option value="">Select a modern land finding</option>
            {assessment.diagnostics.filter((item) => item.code === 'naval-detailed-land' && item.fingerprint).map((item) =>
              <option key={item.fingerprint} value={item.fingerprint}>{km(item.from!)}–{km(item.to!)} · {item.featureId}</option>)}
          </select></label>
          <label>Shoreline exception reason<textarea value={exceptionReason} onChange={(event) => setExceptionReason(event.target.value)} /></label>
          <button disabled={!exceptionScope || !exceptionReason.trim() || busy} onClick={() => {
            void attempt(async () => {
              approveCoastException(order.id, exceptionScope, exceptionReason);
              setExceptionReason(''); setExceptionScope('');
              await assessOrder(order.id, env);
            });
          }}>Record shoreline exception</button>
        </details>}
      {assessment && <AssessmentView s={s} order={order} assessment={assessment} naval={naval} locate={locate} showAll={showAll} setShowAll={setShowAll} />}
    </details>
    <details open className="execution-panel"><summary>Execution</summary>
      {execution && openExecution(execution.status)
        ? <ExecutionControls s={s} order={order} executionId={execution.id} env={env} naval={naval} setPreview={setPreview} />
        : <>
          <StartControls s={s} order={order} env={env} eligible={readiness.eligible} naval={naval} />
          {reviewState(s, order) === 'Ready' && <ScheduleControls s={s} orderId={order.id} subjectId={order.subjectId} />}
        </>}
      {!!history.length && <details><summary>Execution history ({history.length})</summary>
        {history.map((item) => <p key={item.id}>{item.status} · {km(item.distanceMeters)} · {hours(item.elapsedSeconds)} · started {item.createdAt.slice(0, 16).replace('T', ' ')}</p>)}
      </details>}
    </details>
    {error && <p className="error" role="alert">{error}</p>}
  </>;
}

function AssessmentView({ s, order, assessment, naval, locate, showAll, setShowAll }: {
  s: Scenario; order: MovementOrder; assessment: NonNullable<ReturnType<typeof latestAssessment>>; naval: boolean;
  locate: (point: Location) => void; showAll: boolean; setShowAll: (on: boolean) => void;
}) {
  const { summary } = assessment;
  const names = new Map([...s.military.records.map((item) => [item.id, item.name] as const), ...s.features.map((item) => [item.id, item.name] as const)]);
  const at = (metres: number) => { const point = pointAt(order, metres); if (point) locate(point); };
  const intervals = showAll ? assessment.intervals : assessment.intervals.slice(0, 30);
  return <div className="assessment">
    <p className="metric">{summary.feasibility}</p>
    <p>{km(summary.totalMeters)} · assessed {assessment.createdAt.slice(0, 16).replace('T', ' ')} · {assessment.policy} policy</p>
    {assessment.effectiveAt && <p>Effective {assessment.effectiveAt.replace('T', ' ').slice(0, 16)} UTC
      {assessment.nextEffectiveAt && ' · next condition boundary ' + assessment.nextEffectiveAt.replace('T', ' ').slice(0, 16) + ' UTC'}</p>}
    {summary.movingSeconds !== undefined && <p>Estimated moving time {hours(summary.movingSeconds)}{summary.transitionSeconds ? ' + transitions ' + hours(summary.transitionSeconds) : ''}
      {assessment.speed.dutyCycle !== undefined && assessment.speed.dutyCycle < 1 ? ' · duty cycle ' + Math.round(assessment.speed.dutyCycle * 100) + '%' : ''}</p>}
    {summary.movingSeconds === undefined && <p>No complete time estimate: some speeds are unknown.</p>}
    {assessment.speed.knots !== undefined && <p>Formation speed {assessment.speed.knots.toFixed(1)} kn{assessment.speed.limitingEntityId ? ' · limited by ' + (names.get(assessment.speed.limitingEntityId) ?? assessment.speed.limitingEntityId) : ''}</p>}
    <p>Unknown {km(summary.unknownMeters)} · impassable {km(summary.impassableMeters)}
      {summary.elevationMin !== undefined ? ' · elevation ' + Math.round(summary.elevationMin) + '–' + Math.round(summary.elevationMax ?? summary.elevationMin) + ' m' : ''}
      {summary.slopeMax !== undefined ? ' · max slope ' + summary.slopeMax.toFixed(1) + '°' : ''}</p>
    <p>Terrain: {Object.entries(summary.terrainMeters).sort((a, b) => b[1] - a[1]).map(([id, metres]) => terrainLabel(id) + ' ' + km(metres)).join(', ') || 'Unknown'}</p>
    {!!summary.crossings.length && <details open><summary>Water crossings ({summary.crossings.length})</summary>
      {summary.crossings.map((item, i) => <button type="button" className="entry" key={i} onClick={() => at(item.at)}>
        {item.name} · {item.status} · {item.reason}</button>)}</details>}
    {!!assessment.transitions.length && <details><summary>Mode transitions ({assessment.transitions.length})</summary>
      {assessment.transitions.map((item, i) => <button type="button" className="entry" key={i} onClick={() => at(item.at)}>
        {item.action ?? item.fromMode + ' → ' + item.toMode} · {item.status === 'Unknown' ? 'Unknown duration' : hours(item.seconds)}{item.reasons.length ? ' · ' + item.reasons.join(' ') : ''}</button>)}</details>}
    <details><summary>Route intervals ({assessment.intervals.length})</summary>
      {intervals.map((item, i) => <button type="button" className={'entry' + (item.status === 'Impassable' ? ' error' : '')} key={i} onClick={() => at((item.from + item.to) / 2)}>
        {km(item.from)}–{km(item.to)} · {item.mode} · {item.terrain.dominant ? terrainLabel(item.terrain.dominant) : item.terrain.surface ?? 'Unknown'} · {item.status}
        {' · '}{speed(item.metersPerHour, naval)}{item.overrides.length ? ' · corrected' : ''}{item.reasons.length ? ' · ' + item.reasons.join(' ') : ''}
      </button>)}
      {assessment.intervals.length > 30 && <button onClick={() => setShowAll(!showAll)}>{showAll ? 'Show fewer intervals' : 'Show all intervals'}</button>}
    </details>
    {!!Object.keys(summary.availability ?? {}).length && <details open><summary>Analytical data availability</summary>
      {Object.entries(summary.availability ?? {}).map(([state, metres]) => <p key={state}>{state} · {km(metres)}</p>)}
    </details>}
    {!!assessment.diagnostics.length && <details open><summary>Assessment diagnostics ({assessment.diagnostics.length})</summary>
      {assessment.diagnostics.map((item, i) => item.from !== undefined
        ? <button type="button" key={i} className={'entry' + (item.severity === 'error' ? ' error' : '')} onClick={() => at((item.from! + (item.to ?? item.from!)) / 2)}>
          {km(item.from)}{item.to !== undefined && item.to > item.from ? '–' + km(item.to) : ''} · {item.message}
          {item.evidence && ' · ' + item.evidence}<Fix code={item.code} /></button>
        : <p key={i} className={item.severity === 'error' ? 'error' : ''}>{item.message}<Fix code={item.code} /></p>)}</details>}
    {!!summary.excludes.length && <p className="hint">Not modelled: {summary.excludes.join(' ')}</p>}
  </div>;
}

function StartControls({ s, order, env, eligible, naval }: {
  s: Scenario; order: MovementOrder; env: TerrainEnvironment['env']; eligible: boolean; naval: boolean;
}) {
  const [heading, setHeading] = useState(s.mobility.rules.navalHeadingPolicy), [provisional, setProvisional] = useState(''), [reason, setReason] = useState('');
  const [error, setError] = useState('');
  return <div>
    {naval && <label>Heading policy<select aria-label="Heading policy" value={heading} onChange={(e) => setHeading(e.target.value as typeof heading)}>
      <option>Follow route</option><option>Keep heading</option></select></label>}
    {s.mobility.rules.policy === 'Assumption' && <>
      <label>Provisional speed for unknown intervals ({naval ? 'kn' : 'km/h'})<input type="number" min="0" step="any" value={provisional} onChange={(e) => setProvisional(e.target.value)} /></label>
      <label>Assumption reason<input value={reason} onChange={(e) => setReason(e.target.value)} /></label>
    </>}
    <button disabled={!eligible} onClick={() => {
      try {
        const metres = Number(provisional) * (naval ? KNOT_METRES_PER_HOUR : 1000);
        beginExecution(order.id, env, { headingPolicy: heading,
          assumptions: provisional ? [{ kind: 'Provisional speed for unknown intervals', metersPerHour: metres, reason }] : [] });
        setError('');
      } catch (failure) { setError(explain(failure)); }
    }}>Start execution</button>
    <p className="hint">Starting does not move anything. Advance this execution explicitly, or schedule a departure and advance its region's campaign clock. Resources never change.</p>
    {error && <p className="error" role="alert">{error}</p>}
  </div>;
}

function ExecutionControls({ s, order, executionId, env, naval, setPreview }: {
  s: Scenario; order: MovementOrder; executionId: string; env: TerrainEnvironment['env']; naval: boolean; setPreview: (preview?: PreviewDisplay) => void;
}) {
  const execution = s.executions.find((item) => item.id === executionId)!;
  const [h, setH] = useState('1'), [m, setM] = useState('0'), [preview, keep] = useState<ExecutionPreview>();
  const [reason, setReason] = useState(''), [error, setError] = useState('');
  const [kind, setKind] = useState<Assumption['kind']>('Provisional speed for unknown intervals'), [value, setValue] = useState('');
  const [scope, setScope] = useState('');
  const targets = assumptionTargets(latestAssessment(s, order.id), kind, execution.distanceMeters);
  const [action, setAction] = useState<'accept' | 'restore' | 'terminate' | 'replan'>('restore');
  const review = useMemo(() => executionReview(s, execution, env), [s, execution, env]);
  const total = routeMetrics(order).metres;
  const attempt = (fn: () => void) => { setError(''); try { fn(); } catch (failure) { setError(explain(failure)); } };
  const show = (next?: ExecutionPreview) => {
    keep(next);
    setPreview(next ? { order, from: next.fromDistance, to: next.toDistance, position: next.toPosition, blocked: !!next.blocked } : undefined);
  };
  return <div>
    <p className="metric">{execution.status} · {km(execution.distanceMeters)} of {km(total)}</p>
    <p>Elapsed {hours(execution.elapsedSeconds)} · moving {hours(execution.movingSeconds)} · waiting {hours(execution.waitingSeconds)}
      {execution.transition ? ' · transition, ' + hours(execution.transition.remainingSeconds) + ' remaining' : ''}</p>
    {execution.railState && <p>Rail transportation · {execution.railState.phase}</p>}
    <progress max={total || 1} value={execution.distanceMeters} aria-label="Route progress" />
    {!!execution.assumptions.length && <details><summary>Approved assumptions ({execution.assumptions.length})</summary>
      {execution.assumptions.map((item, i) => <p key={i}>{item.kind}{item.metersPerHour ? ' · ' + speed(item.metersPerHour, naval) : ''} · {item.reason}</p>)}</details>}
    {!!review.length && <div className="review">
      <p className="error">Review required</p>{review.map((item, i) => <p key={i}>{item.message}</p>)}
      <label>Reconciliation<select aria-label="Reconciliation" value={action} onChange={(e) => setAction(e.target.value as typeof action)}>
        <option value="accept">Accept changed dependencies (after reassessment)</option>
        <option value="restore">Restore last committed route position</option>
        <option value="terminate">Terminate execution</option>
        <option value="replan">Terminate and draft a new order from the current position</option>
      </select></label>
      <label>Reconciliation reason<input value={reason} onChange={(e) => setReason(e.target.value)} /></label>
      <button onClick={() => attempt(() => { reconcileMovement(execution.id, action, env, reason); setReason(''); show(); })}>Reconcile execution</button>
    </div>}
    {execution.status === 'Active' && !review.length && <>
      <div className="mil-form-grid">
        <label>Advance hours<input type="number" min="0" step="1" value={h} onChange={(e) => setH(e.target.value)} /></label>
        <label>Advance minutes<input type="number" min="0" max="59" step="1" value={m} onChange={(e) => setM(e.target.value)} /></label>
      </div>
      <button onClick={() => attempt(() => show(previewAdvance(s, execution.id, (Number(h) || 0) * 3600 + (Number(m) || 0) * 60, env)))}>Preview advance</button>
    </>}
    {preview && <div className="preview">
      <p><strong>Preview</strong> · {km(preview.travelledMeters)} in {hours(preview.consumedSeconds)}{preview.unusedSeconds > 1 ? ' · ' + hours(preview.unusedSeconds) + ' unused' : ''}
        {preview.arrived ? ' · arrives' : ''}</p>
      <p>Moving {hours(preview.movingSeconds)} · waiting {hours(preview.waitingSeconds)} · {km(preview.remainingMeters)} remaining{preview.activeMode ? ' · ' + preview.activeMode : ''}</p>
      {preview.blocked && <p className="error">Stops: {preview.blocked}</p>}
      {preview.assumptions.map((item, i) => <p key={i}>Uses assumption · {item.kind} · {item.reason}</p>)}
      {preview.notes.map((note) => <p key={note}>{note}</p>)}
      {preview.warnings.map((item, i) => <p key={i} className="hint">{item.message}</p>)}
      <ResourceSummaryView summary={preview.resources} />
      <p>Moves {preview.participants.length} participants{preview.passengers.length ? ' and ' + preview.passengers.length + ' transported' : ''}.</p>
      {preview.limitations.map((item) => <p key={item} className="hint">{item}</p>)}
      <div className="actions">
        <button className="primary" disabled={preview.travelledMeters <= 0 && preview.consumedSeconds <= 0} onClick={() => attempt(() => { confirmAdvance(preview, env); show(); })}>Confirm advance</button>
        <button onClick={() => show()}>Discard preview</button>
      </div>
    </div>}
    <details><summary>Approve assumption</summary>
      <label>Assumption kind<select aria-label="Assumption kind" value={kind} onChange={(e) => { setKind(e.target.value as Assumption['kind']); setScope(''); }}>
        {assumptionKinds.map((item) => <option key={item}>{item}</option>)}</select></label>
      {kind !== 'Accept rule warnings' && <label>Assumed speed ({naval ? 'kn' : 'km/h'})<input type="number" min="0" step="any" value={value} onChange={(e) => setValue(e.target.value)} /></label>}
      <label>Affected condition<select value={scope} onChange={(e) => setScope(e.target.value)}>
        <option value="">{kind === 'Accept rule warnings' ? 'Select a warning' : 'All current unknown intervals'}</option>
        {targets.map((target) => <option key={target.id} value={target.id}>{target.label}</option>)}
      </select></label>
      <label>Assumption justification<input value={reason} onChange={(e) => setReason(e.target.value)} /></label>
      <button onClick={() => attempt(() => {
        approveMovementAssumption(execution.id, { kind, reason, scopes: scope ? [scope] : undefined, metersPerHour: kind === 'Accept rule warnings' ? undefined : Number(value) * (naval ? KNOT_METRES_PER_HOUR : 1000) });
        setReason(''); setValue(''); setScope(''); show();
      })}>Approve assumption</button>
    </details>
    <div className="actions">
      {execution.status === 'Active' && <button onClick={() => attempt(() => { pauseMovement(execution.id, reason || undefined); show(); })}>Pause execution</button>}
      {execution.status === 'Paused' && <button onClick={() => attempt(() => resumeMovement(execution.id, env))}>Resume execution</button>}
      <button className="danger" onClick={() => {
        if (window.confirm('Cancel this execution? Committed progress stays in history.')) attempt(() => { cancelMovement(execution.id, reason || undefined); show(); });
      }}>Cancel execution</button>
    </div>
    {error && <p className="error" role="alert">{error}</p>}
  </div>;
}
