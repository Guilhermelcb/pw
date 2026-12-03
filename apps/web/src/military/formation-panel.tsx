import React, { useEffect, useMemo, useState } from 'react';
import { applyLayout, attachPhysical, detachPhysical, layoutPreview, recenterFormation, rotateFormation } from '../../../../packages/domain/military/arrangements.js';
import { organizationIndex } from '../../../../packages/domain/military/organization.js';
import { resolvePoses, type Location } from '../../../../packages/domain/military/positions.js';
import { isEntity, type Military } from '../../../../packages/domain/military/schema.js';
import type { EventKind } from '../../../../packages/domain/military/journal.js';
import { ReferencePicker } from './reference-picker.js';

export type MilitaryCommit = (state: Military, context?: { type?: EventKind; summary?: string; reason?: string }) => void;
export function FormationPanel({ military, id, commit, fit, move }: {
  military: Military; id: string; commit: MilitaryCommit; fit: () => void; move: () => void;
}) {
  const index = useMemo(() => organizationIndex(military.records), [military.records]);
  const poses = useMemo(() => resolvePoses(military.records), [military.records]);
  const pose = poses.get(id)!;
  const selected = index.byId.get(id);
  const [heading, setHeading] = useState(String(pose.heading));
  const [center, setCenter] = useState<Location>(pose.coordinates);
  const [member, setMember] = useState('');
  const [frame, setFrame] = useState<'geographic' | 'formation-local'>('formation-local');
  const [placement, setPlacement] = useState<'preserve' | 'offset'>('preserve');
  const [offset, setOffset] = useState([0, 0]);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [page, setPage] = useState(0);
  const [layoutId, setLayoutId] = useState('');
  const [preview, setPreview] = useState<{ basis: Military; placements: ReturnType<typeof layoutPreview> }>();
  useEffect(() => { setHeading(String(pose.heading)); setCenter(pose.coordinates); }, [pose]);
  const members = (index.physical.get(id) ?? []).filter(isEntity);
  const choices = military.records.filter((record) => (record.kind === 'ship' || record.kind === 'naval') && record.id !== id);
  const apply = (operation: () => Military, type: EventKind, summary: string) => {
    setError('');
    try { commit(operation(), { type, summary, reason }); }
    catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
  };
  const independent = selected?.kind === 'naval' && selected.position.mode === 'independent';
  const labels = frame === 'geographic' ? ['East offset (m)', 'North offset (m)'] : ['Forward offset (m)', 'Starboard offset (m)'];
  return <details className="mil-section">
    <summary>Physical formation</summary>
    <p>{pose.coordinates.map((value) => value.toFixed(5)).join(', ')} · {pose.heading.toFixed(1)}° true</p>
    <div className="actions"><button type="button" onClick={fit}>Fit physical extent</button>
      {independent && <button type="button" onClick={move}>Move formation on map</button>}</div>
    <label>Administrative reason <input value={reason} onChange={(event) => setReason(event.target.value)} /></label>
    <div className="mil-form-grid">
      <label>Formation heading (° true)<input type="number" step="any" value={heading} onChange={(event) => setHeading(event.target.value)} /></label>
      <button type="button" disabled={!heading.trim()} onClick={() => apply(() => rotateFormation(military, id, Number(heading)), 'Rotation', 'Rotate ' + selected?.name)}>Rotate formation</button>
    </div>
    {independent && <div className="mil-form-grid">
      {['New center longitude', 'New center latitude'].map((label, i) => <label key={label}>{label}
        <input type="number" step="any" value={Number.isFinite(center[i]) ? center[i] : ''}
          onChange={(event) => setCenter(i === 0 ? [event.target.valueAsNumber, center[1]] : [center[0], event.target.valueAsNumber])} /></label>)}
      <button type="button" disabled={!center.every(Number.isFinite)} onClick={() => apply(() => recenterFormation(military, id, center), 'Reposition', 'Recenter ' + selected?.name)}>Recenter without moving members</button>
    </div>}
    <h3>Physical members ({members.length})</h3>
    {members.slice(page * 25, (page + 1) * 25).map((item) => <div key={item.id} className="mil-row">
      <button type="button" onClick={() => {
        setMember(item.id);
        if (item.position.mode === 'formation-relative') {
          setFrame(item.position.frame); setPlacement('offset');
          const values = item.position.offsetMeters;
          setOffset(item.position.frame === 'geographic' ? [values?.east ?? 0, values?.north ?? 0] : [values?.forward ?? 0, values?.starboard ?? 0]);
        }
      }}>{item.name} · {poses.get(item.id)?.heading.toFixed(1)}°</button>
      <button type="button" onClick={() => apply(() => detachPhysical(military, item.id), 'Physical detachment', 'Detach ' + item.name)}>Detach</button>
    </div>)}
    {members.length > 25 && <div className="actions"><button type="button" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous members</button>
      <button type="button" disabled={(page + 1) * 25 >= members.length} onClick={() => setPage(page + 1)}>Next members</button></div>}
    <ReferencePicker label="Ship or naval formation" choices={choices} records={military.records} value={member} change={setMember} />
    <div className="mil-form-grid">
      <label>Coordinate frame<select value={frame} onChange={(event) => { setFrame(event.target.value as typeof frame); setOffset([0, 0]); }}>
        <option value="formation-local">Formation local</option><option value="geographic">Geographic</option>
      </select></label>
      <label>Placement<select value={placement} onChange={(event) => setPlacement(event.target.value as typeof placement)}>
        <option value="preserve">Preserve current position and heading</option><option value="offset">Use entered offsets</option>
      </select></label>
      {placement === 'offset' && labels.map((label, index) => <label key={label}>{label}
        <input type="number" step="any" value={offset[index]} onChange={(event) => setOffset(offset.map((value, i) => i === index ? Number(event.target.value) : value))} /></label>)}
    </div>
    <button type="button" disabled={!member} onClick={() => apply(() => attachPhysical(military, member, id, frame, placement === 'preserve' ? undefined
      : frame === 'geographic' ? { east: offset[0], north: offset[1] } : { forward: offset[0], starboard: offset[1] }),
    'Physical attachment', 'Place ' + (index.byId.get(member)?.name ?? 'member') + ' in ' + selected?.name)}>Apply physical placement</button>
    {!!military.settings?.layouts?.length && <fieldset><legend>Reusable physical layout</legend>
      <label>Layout preset<select value={layoutId} onChange={(event) => { setLayoutId(event.target.value); setPreview(undefined); }}>
        <option value="">Choose a layout</option>{military.settings.layouts.map((layout) => <option key={layout.id} value={layout.id}>{layout.name}</option>)}
      </select></label>
      <button type="button" disabled={!layoutId} onClick={() => {
        setError('');
        try { setPreview({ basis: military, placements: layoutPreview(military, id, military.settings!.layouts!.find((layout) => layout.id === layoutId)!) }); }
        catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
      }}>Preview layout</button>
      {preview?.basis === military && <>
        <ul>{preview.placements.slice(0, 40).map(({ member, slot }) => <li key={member.id}>
          {member.name} · {slot.label} · {slot.forward} m forward, {slot.starboard} m starboard
        </li>)}</ul>
        {preview.placements.length > 40 && <p>{preview.placements.length - 40} additional member placements</p>}
        <button type="button" onClick={() => {
          apply(() => applyLayout(military, id, military.settings!.layouts!.find((layout) => layout.id === layoutId)!),
            'Reposition', 'Apply layout to ' + selected?.name);
          setPreview(undefined);
        }}>Confirm layout</button>
      </>}
    </fieldset>}
    {error && <p className="error" role="alert">{error}</p>}
  </details>;
}
