import { administrativeRoles } from '../../../../packages/shared-campaign/play.js';
import React, { useState } from 'react';
import type { SharedAdvancePreview, SharedSnapshot } from '../../../../packages/shared-campaign/protocol.js';
import type { SharedChange } from '../../../../packages/shared-campaign/protocol.js';
import { message } from '../forms.js';
import { clock } from '../campaign/panel.js';
import { ResourceSummaryView } from '../military/resource-panel.js';
import { sharedAPI } from './client.js';

export function SharedAdvancement({ snapshot, accept, canEdit }: {
  snapshot: SharedSnapshot; accept: (change: SharedChange) => void; canEdit: boolean;
}) {
  const { scenario, id, revision, role } = snapshot;
  const administrator = administrativeRoles.has(role) && !snapshot.restricted;
  const regions = scenario.campaign.regions;
  const [selected, select] = useState(() => regions.map((region) => region.id));
  const [hours, setHours] = useState('6');
  const [target, setTarget] = useState('');
  const [mode, setMode] = useState<'duration' | 'target'>('duration');
  const [preview, setPreview] = useState<SharedAdvancePreview>();
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState('');
  const old = preview && preview.revision !== revision;

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setError(''); setFeedback(''); setBusy(true);
    try { await action(); } catch (failure) { setError(message(failure)); }
    finally { setBusy(false); }
  }

  return <section aria-label="Campaign clocks">
    <h2>Regional clocks</h2>
    {regions.map((region) => <div className="region-row" key={region.id}>
      <label className="check">{administrator && <input type="checkbox" checked={selected.includes(region.id)} disabled={busy}
        onChange={(event) => {
          setPreview(undefined);
          select(event.target.checked ? [...selected, region.id] : selected.filter((item) => item !== region.id));
        }} />} <strong>{region.name}</strong></label>
      <span className="region-clock">{clock(region.at)}</span>
    </div>)}
    {administrator && <form className="shared-form" onSubmit={(event) => {
      event.preventDefault();
      void run(async () => {
        setPreview(undefined);
        setPreview(await sharedAPI.preview(id, {
          regionIds: selected,
          ...(mode === 'duration' ? { durationSeconds: Number(hours) * 3600 } : { targetAt: new Date(target + 'Z').toISOString() }),
        }));
      });
    }}>
      <label>Advance by<select value={mode} onChange={(event) => { setMode(event.target.value as typeof mode); setPreview(undefined); }}>
        <option value="duration">Elapsed time</option><option value="target">Target time</option>
      </select></label>
      {mode === 'duration'
        ? <label>Advance hours<input type="number" value={hours} onChange={(event) => { setHours(event.target.value); setPreview(undefined); }} required min="0.25" step="0.25" /></label>
        : <label>Target time (UTC)<input type="datetime-local" value={target} onChange={(event) => { setTarget(event.target.value); setPreview(undefined); }} required /></label>}
      <button className="primary" disabled={busy || !selected.length || !canEdit}>Preview advancement</button>
    </form>}
    {preview && <section className="preview campaign-preview shared-preview" aria-label="Advancement preview">
      <h3>Advancement preview</h3>
      {preview.summary.regions.filter((region) => region.advancing).map((region) => <p key={region.id}>
        <strong>{region.name}</strong> · {clock(region.from)} → {clock(region.to)}
      </p>)}
      {preview.summary.subjects.length > 0 && <details>
        <summary>Formation activity ({preview.summary.subjects.length})</summary>
        {preview.summary.subjects.map((subject) => <div key={subject.subjectId}>
          <p>{subject.name} · {(subject.travelledMeters / 1000).toFixed(1)} km{subject.blocked && ' · ' + subject.blocked}</p>
          {subject.diagnostics.filter((detail) => detail !== subject.blocked).map((detail, index) => <p className="hint" key={index}>{detail}</p>)}
        </div>)}
      </details>}
      {preview.summary.airMissions.length > 0 && <details open>
        <summary>Air missions ({preview.summary.airMissions.length})</summary>
        {preview.summary.airMissions.map((mission) => <p key={mission.missionId}>
          {mission.name} · {mission.status}{mission.phase && ' · ' + mission.phase}
          {mission.litres !== undefined && ' · ' + mission.litres.toFixed(1) + ' L used'}
        </p>)}
      </details>}
      {preview.summary.pendingTransfers.length > 0 && <p>{preview.summary.pendingTransfers.length} pending transfers</p>}
      {preview.summary.schedules.map((schedule) => <p className="hint" key={schedule.scheduleId}>{schedule.message}</p>)}
      <ResourceSummaryView summary={preview.summary.resources} />
      {old && <p className="warning">The campaign changed. Request a new preview before advancing.</p>}
      <div className="actions">
        <button className="primary" disabled={busy || !!old || !canEdit} onClick={() => void run(async () => {
          accept(await sharedAPI.confirm(id, preview.previewId));
          setPreview(undefined);
          setFeedback('Advancement committed.');
        })}>Confirm advancement</button>
        <button disabled={busy} onClick={() => setPreview(undefined)}>Discard preview</button>
      </div>
    </section>}
    {feedback && <p role="status">{feedback}</p>}
    {error && <p className="error" role="alert">{error}</p>}
    <details><summary>Administrative history</summary>
      {scenario.journal.slice(-25).reverse().map((event) => <p key={event.id}>
        <small>{clock(event.recordedAt)}</small> {event.summary}{event.reason && ' · ' + event.reason}
      </p>)}
    </details>
  </section>;
}
