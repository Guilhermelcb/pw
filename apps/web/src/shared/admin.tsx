import React, { useEffect, useState } from 'react';
import type { Scenario } from '../../../../packages/domain/model.js';
import { fingerprint } from '../../../../packages/domain/hash.js';
import { gameplaySummary } from '../../../../packages/domain/military/gameplay.js';
import { isEntity, isManaged, type MilitaryRecord } from '../../../../packages/domain/military/schema.js';
import { physicalCandidates } from '../../../../packages/domain/military/operations.js';
import { aviationHosts } from '../../../../packages/domain/aviation/characteristics.js';
import { resourceState, entityIndex } from '../../../../packages/domain/resources/catalog.js';
import type { Location } from '../../../../packages/domain/military/positions.js';
import { BulkEditPanel } from '../military/bulk-panel.js';
import { GameplayPanel } from '../military/gameplay-panel.js';
import { CatalogPanel } from '../military/catalog-panel.js';
import { message } from '../forms.js';
import { sharedAPI, type ChangeSummary, type Operation } from './client.js';
import type { SharedChange } from '../../../../packages/shared-campaign/protocol.js';

type Submit = (operation: Operation) => Promise<SharedChange>;

/** Administrator tools for a shared campaign. Every action is a validated server operation; nothing edits a local copy. */
export function SharedAdministration({ id, s, revision, submit, accept, checked }: {
  id: string; s: Scenario; revision: number; submit: Submit; accept: (change: SharedChange) => void; checked: string[];
}) {
  return <>
    <details open><summary>Bulk edit</summary>
      <BulkEditPanel key={checked.join(':')} military={s.military} profiles={s.mobility.profiles} initialIds={checked}
        apply={async (request) => { await submit({ kind: 'military.bulk', request }); }} />
    </details>
    <details><summary>Gameplay configuration</summary>
      <GameplayPanel summary={gameplaySummary(s)}
        apply={async (input, options) => { await submit({ kind: 'gameplay.apply', package: input, ...options }); }}
        remove={async (options) => { await submit({ kind: 'gameplay.remove', ...options }); }} />
    </details>
    <details><summary>Reference catalog and data completeness</summary>
      <CatalogPanel scenario={s} download={saveJSON}
        apply={async (catalog, { reason, ...options }) => { await submit({ kind: 'catalog.apply', catalog, ...options, reason }); }} />
    </details>
    <details><summary>Layers and GIS import</summary><LayerAdmin s={s} submit={submit} /></details>
    <details><summary>Campaign regions</summary><RegionAdmin s={s} submit={submit} /></details>
    <details open><summary>Change history and reversal</summary><History id={id} revision={revision} accept={accept} /></details>
  </>;
}

function saveJSON(name: string, data: unknown) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  const link = Object.assign(document.createElement('a'), { href: url, download: name });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function History({ id, revision, accept }: { id: string; revision: number; accept: (change: SharedChange) => void }) {
  const [changes, setChanges] = useState<ChangeSummary[]>([]);
  const [reverting, setReverting] = useState<number>();
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    sharedAPI.history(id, abort.signal).then((result) => setChanges(result.changes), (failure) => {
      if (!abort.signal.aborted) setError(message(failure));
    });
    return () => abort.abort();
  }, [id, revision]);
  return <section aria-label="Change history">
    <p className="hint">Reversal applies the stored inverse of one change as a new revision. It is refused when a later change edited the same records: reverse that one first.</p>
    <ol className="shared-history">
      {changes.map((item) => <li key={item.revision}>
        <span><strong>r{item.revision}</strong> · {item.summary || 'Change'} <small>· {item.actor} · {new Date(item.at).toISOString().slice(0, 16).replace('T', ' ')} UTC
          {item.revertedBy ? ' · reversed by r' + item.revertedBy : ''}</small></span>
        {item.reversible && <button type="button" onClick={() => { setReverting(item.revision); setReason(''); setError(''); }}>Reverse</button>}
        {reverting === item.revision && <form className="shared-form" onSubmit={async (event) => {
          event.preventDefault();
          if (busy) return;
          setBusy(true); setError('');
          try {
            accept(await sharedAPI.revert(id, item.revision, reason));
            setReverting(undefined);
          } catch (failure) { setError(message(failure)); }
          finally { setBusy(false); }
        }}>
          <label>Reason for reversing r{item.revision}<input value={reason} onChange={(event) => setReason(event.target.value)} required /></label>
          <div className="actions"><button type="button" onClick={() => setReverting(undefined)}>Cancel</button><button className="primary" disabled={busy}>Reverse change</button></div>
        </form>}
      </li>)}
    </ol>
    {error && <p role="alert" className="error">{error}</p>}
  </section>;
}

function LayerAdmin({ s, submit }: { s: Scenario; submit: Submit }) {
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const run = async (action: () => Promise<unknown>, done: string) => {
    setError(''); setNotice('');
    try { await action(); setNotice(done); } catch (failure) { setError(message(failure)); }
  };
  return <section aria-label="Layer administration">
    {s.layers.map((layer) => <div className="shared-layer" key={layer.id}>
      <label className="check"><input type="checkbox" checked={layer.visible} onChange={(event) => void run(() =>
        submit({ kind: 'layer.save', layer: { ...layer, visible: event.target.checked }, expected: fingerprint(layer) }), 'Layer updated.')} />
        {' '}{layer.name} <small>· {s.features.filter((item) => item.layerId === layer.id).length} features</small></label>
      {layer.editable && !layer.raster && <label className="file">Import GeoJSON<input type="file" accept=".geojson,.json,application/geo+json,application/json"
        onChange={async (event) => {
          const file = event.target.files?.[0];
          if (!file) return;
          const text = await file.text();
          await run(() => submit({ kind: 'features.import', layerId: layer.id, collection: JSON.parse(text) }), 'Imported ' + file.name + ' into ' + layer.name + '.');
          event.target.value = '';
        }} /></label>}
      <button type="button" className="danger" onClick={() => {
        if (window.confirm('Delete the layer ' + layer.name + ' and its features? You can reverse this in the change history.'))
          void run(() => submit({ kind: 'layer.delete', layerId: layer.id, expected: fingerprint(layer) }), 'Layer deleted.');
      }}>Delete layer</button>
    </div>)}
    {notice && <p role="status">{notice}</p>}
    {error && <p role="alert" className="error">{error}</p>}
  </section>;
}

/** Structural actions on one military record. Repositioning picks a point on the shared map. */
export function SharedRecordActions({ s, record, submit, pick }: {
  s: Scenario; record: MilitaryRecord; submit: Submit; pick: (handler: (point: Location) => void) => void;
}) {
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [reason, setReason] = useState('');
  const run = async (action: () => Promise<unknown>, done: string) => {
    setError(''); setStatus('');
    try { await action(); setStatus(done); } catch (failure) { setError(message(failure)); }
  };
  const index = entityIndex(s.military.records);
  const fillable = isEntity(record) ? record.inventories.filter((row) => row.resourceId &&
    resourceState(record, row.resourceId, index, s.military.settings)?.capacity !== undefined) : [];
  return <section aria-label="Record administration" className="shared-record-actions">
    <div className="actions">
      {isEntity(record) && record.position.mode === 'independent' && <button type="button" onClick={() => {
        setStatus('Click the new position on the map.');
        pick((point) => void run(() => submit({ kind: 'military.reposition', recordId: record.id, coordinates: point, expected: record.revision }), 'Repositioned.'));
      }}>Reposition on map</button>}
      {isEntity(record) && record.position.mode !== 'independent' && <button type="button" onClick={() => void run(() =>
        submit({ kind: 'military.detach', recordId: record.id, expected: record.revision }), 'Detached at its current position.')}>Detach</button>}
      {fillable.map((row) => <button type="button" key={row.resourceId} onClick={() => void run(() => submit({ kind: 'resource.replenish', entityId: record.id,
        resourceId: row.resourceId!, mode: 'fill', reason: 'Administrative replenishment', expected: record.revision }), row.resource + ' replenished.')}>
        Replenish {row.resource.toLowerCase()}</button>)}
      <button type="button" className="danger" onClick={() => setDeleting(true)}>Delete record</button>
    </div>
    {isEntity(record) && <AttachForm s={s} record={record} run={run} submit={submit} />}
    {isManaged(record) && <ReassignForm s={s} record={record} run={run} submit={submit} />}
    {deleting && <form className="shared-form" onSubmit={(event) => {
      event.preventDefault();
      void run(() => submit({ kind: 'military.delete', recordId: record.id, expected: record.revision, reason: reason || undefined }), 'Deleted.');
    }}>
      <p>References to this record are detached. You can reverse the deletion in the change history.</p>
      <label>Reason<input value={reason} onChange={(event) => setReason(event.target.value)} /></label>
      <div className="actions"><button type="button" onClick={() => setDeleting(false)}>Cancel</button><button className="danger">Confirm deletion</button></div>
    </form>}
    {status && <p role="status">{status}</p>}
    {error && <p role="alert" className="error">{error}</p>}
  </section>;
}

/** Start, pause, resume or cancel the movement of an order; cancel or recall an air mission. */
export function SharedExecutionControls({ s, orderId, submit }: { s: Scenario; orderId: string; submit: Submit }) {
  const [error, setError] = useState('');
  const order = s.orders.find((item) => item.id === orderId);
  const execution = s.executions.find((item) => item.orderId === orderId && item.status !== 'Cancelled' && item.status !== 'Completed');
  const run = async (operation: Operation) => {
    setError('');
    try { await submit(operation); } catch (failure) { setError(message(failure)); }
  };
  if (!order) return null;
  return <section aria-label="Movement control">
    <div className="actions">
      {!execution && order.status === 'Ready' && <button type="button" onClick={() => void run({ kind: 'execution.start', orderId, expected: order.revision })}>Start movement now</button>}
      {execution && execution.status !== 'Paused' && <button type="button" onClick={() => void run({ kind: 'execution.pause', executionId: execution.id, expected: execution.revision })}>Interrupt movement</button>}
      {execution?.status === 'Paused' && <button type="button" onClick={() => void run({ kind: 'execution.resume', executionId: execution.id, expected: execution.revision })}>Resume movement</button>}
      {execution && <button type="button" className="danger" onClick={() => {
        if (window.confirm('Cancel this movement? The unit stays where it is.'))
          void run({ kind: 'execution.cancel', executionId: execution.id, expected: execution.revision, reason: 'Cancelled by administrator' });
      }}>Cancel movement</button>}
    </div>
    {error && <p role="alert" className="error">{error}</p>}
  </section>;
}

export function SharedMissionControls({ s, missionId, submit }: { s: Scenario; missionId: string; submit: Submit }) {
  const [error, setError] = useState('');
  const mission = s.aviation.missions.find((item) => item.id === missionId);
  const hosts = aviationHosts(s.military.records);
  if (!mission) return null;
  const run = async (operation: Operation) => {
    setError('');
    try { await submit(operation); } catch (failure) { setError(message(failure)); }
  };
  return <section aria-label="Air mission control">
    <div className="actions">
      {['Draft', 'Validated', 'Scheduled'].includes(mission.status) && <button type="button" className="danger"
        onClick={() => void run({ kind: 'air.cancel', missionId, expected: mission.revision, reason: 'Cancelled by administrator' })}>Cancel mission</button>}
      {mission.status === 'Active' && <button type="button" onClick={() => void run({ kind: 'air.recall', missionId, expected: mission.revision, reason: 'Recalled by administrator' })}>Recall mission</button>}
    </div>
    {['Scheduled', 'Active', 'Interrupted'].includes(mission.status) && <details><summary>Revise recovery</summary><form className="shared-form" onSubmit={(event) => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      void run({ kind: 'air.recovery', missionId, expected: mission.revision, recoveryId: String(data.get('recovery')),
        alternateRecoveryId: String(data.get('alternate') || '') || undefined, reason: String(data.get('reason')) });
    }}>
      <label>Recovery host<select name="recovery" defaultValue={mission.recoveryId}>{hosts.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      <label>Alternate recovery<select name="alternate" defaultValue={mission.alternateRecoveryId ?? ''}><option value="">None</option>
        {hosts.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      <label>Reason<input name="reason" required /></label>
      <button type="submit">Revise recovery</button>
    </form></details>}
    {mission.outcome?.kind === 'Unresolved' && !mission.outcome.resolution && <details open><summary>Resolve unresolved recovery</summary>
      <p className="hint">{mission.outcome.message}</p>
      <form className="shared-form" onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        void run({ kind: 'air.outcome', missionId, expected: mission.revision, action: String(data.get('action')) as 'Returned to unit',
          hostId: String(data.get('host') || '') || undefined, reason: String(data.get('reason')) });
      }}>
        <label>Resolution<select name="action">{['Returned to unit', 'Unit rehosted', 'Aircraft written off', 'Recovered administratively'].map((item) => <option key={item}>{item}</option>)}</select></label>
        <label>Host (for rehosting)<select name="host"><option value="">None</option>{hosts.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <label>Reason<input name="reason" required /></label>
        <button type="submit">Record resolution</button>
      </form></details>}
    {error && <p role="alert" className="error">{error}</p>}
  </section>;
}

type Run = (action: () => Promise<unknown>, done: string) => Promise<void>;
/** Physical attachment to a formation (geographic or formation-local frame) or hosting on a carrier or airfield. */
function AttachForm({ s, record, run, submit }: { s: Scenario; record: Extract<MilitaryRecord, { position: unknown }>; run: Run; submit: Submit }) {
  const candidates = [...physicalCandidates(record, s.military.records, 'formation-relative'), ...physicalCandidates(record, s.military.records, 'hosted')];
  if (!candidates.length) return null;
  return <details><summary>Attach to a formation or host</summary><form className="shared-form" onSubmit={(event) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void run(() => submit({ kind: 'military.attach', recordId: record.id, destinationId: String(data.get('destination')),
      frame: String(data.get('frame')) as 'geographic', expected: record.revision }), 'Attached; the resolved position is preserved.');
  }}>
    <label>Destination<select name="destination">{candidates.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
    <label>Offset frame<select name="frame"><option value="geographic">Geographic</option><option value="formation-local">Formation local</option></select></label>
    <button type="submit">Attach</button>
  </form></details>;
}
/** Administrative, operational or command reassignment of one record. */
function ReassignForm({ s, record, run, submit }: { s: Scenario; record: MilitaryRecord; run: Run; submit: Submit }) {
  const [query, setQuery] = useState('');
  const term = query.trim().toLowerCase();
  const options = s.military.records.filter((item) => item.id !== record.id && isManaged(item) && (!term || item.name.toLowerCase().includes(term))).slice(0, 200);
  return <details><summary>Reassign command or organization</summary><form className="shared-form" onSubmit={(event) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const destination = String(data.get('destination'));
    void run(() => submit({ kind: 'military.assign', ids: [record.id], assignment: String(data.get('assignment')) as 'Administrative',
      destinationId: destination || null, expected: { [record.id]: record.revision }, reason: String(data.get('reason') || '') || undefined }), 'Reassigned.');
  }}>
    <label>Relationship<select name="assignment"><option>Administrative</option><option>Operational</option><option>Command</option></select></label>
    <label>Find destination<input type="search" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
    <label>Destination<select name="destination"><option value="">None (unassign)</option>{options.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
    <label>Reason<input name="reason" /></label>
    <button type="submit">Reassign</button>
  </form></details>;
}

/** Campaign clock regions: create from a polygon feature, rename, recolor, change the boundary, or remove. */
function RegionAdmin({ s, submit }: { s: Scenario; submit: Submit }) {
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const polygons = s.features.filter((item) => item.geometry.type === 'Polygon' || item.geometry.type === 'MultiPolygon');
  const run = async (action: () => Promise<unknown>, done: string) => {
    setError(''); setStatus('');
    try { await action(); setStatus(done); } catch (failure) { setError(message(failure)); }
  };
  const form = (region?: Scenario['campaign']['regions'][number]) => <form className="shared-form" key={region?.id ?? 'new'} onSubmit={(event) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void run(() => submit({ kind: 'region.save', region: { id: region?.id, name: String(data.get('name')), color: String(data.get('color')) || undefined,
      boundaryFeatureId: String(data.get('boundary')) }, expected: region?.revision ?? null, reason: String(data.get('reason') || '') || undefined }),
    region ? 'Region updated.' : 'Region created.');
  }}>
    <label>Name<input name="name" required defaultValue={region?.name} /></label>
    <label>Color<input name="color" type="color" defaultValue={region?.color ?? '#9aa4b2'} /></label>
    <label>Boundary feature<select name="boundary" defaultValue={region?.boundaryFeatureId}>{polygons.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
    <label>Reason<input name="reason" /></label>
    <button type="submit">{region ? 'Save region' : 'Create region'}</button>
    {region && <button type="button" className="danger" onClick={() => {
      if (window.confirm('Remove region ' + region.name + '? Its subjects return to the regions that contain them.'))
        void run(() => submit({ kind: 'region.delete', regionId: region.id, expected: region.revision }), 'Region removed.');
    }}>Remove region</button>}
  </form>;
  return <section aria-label="Campaign regions">
    <p className="hint">Draw or import a polygon in a vector layer first, then use it as the region boundary.</p>
    {s.campaign.regions.filter((item) => !item.isDefault).map((region) => <details key={region.id}><summary>{region.name}</summary>{form(region)}</details>)}
    {polygons.length ? <details><summary>New region</summary>{form()}</details> : <p>No polygon features are available for a boundary.</p>}
    {status && <p role="status">{status}</p>}
    {error && <p role="alert" className="error">{error}</p>}
  </section>;
}
