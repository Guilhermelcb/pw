import React, { useMemo, useState } from 'react';
import { aggregateFormation, hierarchicalStrength } from '../../../../packages/domain/military/statistics.js';
import { validateMilitary } from '../../../../packages/domain/military/operations.js';
import { assignMany, createFormation, descendants, organizationIndex, type Assignment, type Perspective } from '../../../../packages/domain/military/organization.js';
import { eventKinds, type JournalEvent } from '../../../../packages/domain/military/journal.js';
import { defaultZoomProfile } from '../../../../packages/domain/military/representation.js';
import { militarySettings, representationPolicies, type Military } from '../../../../packages/domain/military/schema.js';
import type { Location } from '../../../../packages/domain/military/positions.js';
import type { MilitaryCommit } from './formation-panel.js';
import { ReferencePicker } from './reference-picker.js';

export function AggregatePanel({ id, military, perspective }: { id: string; military: Military; perspective: Perspective }) {
  const [show, setShow] = useState(false);
  const result = useMemo(() => {
    if (!show) return;
    const index = organizationIndex(military.records);
    const children = index.children(perspective);
    const root = index.byId.get(id);
    return { index, value: aggregateFormation(descendants(id, children), military.settings, military.records),
      coverage: root && hierarchicalStrength(root, children) };
  }, [id, military, perspective, show]);
  return <details className="mil-section" onToggle={(event) => setShow(event.currentTarget.open)}>
    <summary>Aggregate statistics</summary>
    {result && (() => {
      const { index, value, coverage } = result;
      const person = coverage?.reported;
      return <div>
        <p>{perspective} descendants · {value.formations} formations · {value.units} units</p>
        <dl>
          {person !== undefined && <><dt>Reported formation personnel</dt><dd>{person}</dd></>}
          {coverage && <><dt>Hierarchical personnel estimate</dt><dd>{coverage.personnel ?? 'Unknown'}</dd>
            <dt>Known modeled personnel</dt><dd>{coverage.modeled ?? 'Unknown'}{coverage.remainder !== undefined && ' · ' + coverage.remainder + ' outside the modeled subtotal'}</dd>
            {coverage.conflict && <><dt>Strength discrepancy</dt><dd>Reported and modeled strength conflict.</dd></>}</>}
          <dt>Direct descendant personnel</dt><dd>{value.personnel ?? 'Unknown'} · {value.knownGround}/{value.ground} reporting</dd>
          <dt>Subordinate reported aggregates</dt><dd>{value.reportedGround} personnel records · {value.reportedEquipment} equipment records</dd>
          <dt>Aircraft present</dt><dd>{value.aircraft ?? 'Unknown'} · {value.knownAir}/{value.air} reporting</dd>
          {[...value.statuses].map(([status, number]) => <React.Fragment key={status}><dt>{status}</dt><dd>{number}</dd></React.Fragment>)}
        </dl>
        <details><summary>Equipment, vessels and inventory</summary>
          {[...(coverage?.equipment ?? value.equipment)].map(([kind, number]) => <p key={kind}>{index.byId.get(kind)?.name ?? kind} · {number} covered by hierarchy</p>)}
          {[...value.shipTypes].map(([kind, number]) => <p key={kind}>{index.byId.get(kind)?.name ?? kind} · {number} ships</p>)}
          {[...value.airTypes].map(([kind, count]) => <p key={kind}>{index.byId.get(kind)?.name ?? kind} · Present {count.present ?? 'unknown'} · Operational {count.operational ?? 'unknown'}
            {' · Damaged ' + (count.damaged ?? 'unknown') + ' · ' + count.unknown + ' unknown present rows'}</p>)}
          {[...value.inventory].map(([key, item]) => <p key={key}>{item.name} · {item.quantity} {item.unit} recorded</p>)}
        </details>
      </div>;
    })()}
  </details>;
}

export function MultiPanel({ military, ids, center, commit, applied }: {
  military: Military; ids: string[]; center: Location; commit: MilitaryCommit; applied: (id?: string) => void;
}) {
  const [operation, setOperation] = useState<Assignment | 'Create'>('Administrative');
  const [destination, setDestination] = useState('');
  const [name, setName] = useState('');
  const [kind, setKind] = useState<'command' | 'naval' | 'ground'>('ground');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<{ next: Military; original: Military; id?: string; warnings: string[] }>();
  const index = organizationIndex(military.records);
  const candidates = military.records.filter((record) => (operation === 'Command' ? record.kind === 'command'
    : ['command', 'naval', 'ground'].includes(record.kind)) && !ids.includes(record.id));
  function prepare() {
    setError('');
    try {
      const result = operation === 'Create' ? createFormation(military, ids, kind, name, center)
        : { state: assignMany(military, ids, operation, destination || undefined), id: undefined };
      setPreview({ next: result.state, original: military, id: result.id, warnings: validateMilitary(result.state) });
    } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
  }
  return <fieldset className="mil-section"><legend>Selected records ({ids.length})</legend>
    <p>{ids.slice(0, 5).map((id) => index.byId.get(id)?.name ?? id).join(' · ')}{ids.length > 5 ? ' …' : ''}</p>
    <label>Batch operation<select value={operation} onChange={(event) => { setOperation(event.target.value as typeof operation); setDestination(''); setPreview(undefined); }}>
      <option value="Administrative">Assign organizational parent</option><option value="Operational">Change operational attachment</option>
      <option value="Command">Change responsible command</option><option value="Create">Create formation from selection</option></select></label>
    {operation === 'Create' ? <div className="mil-form-grid">
      <label>Formation name<input value={name} onChange={(event) => { setName(event.target.value); setPreview(undefined); }} /></label>
      <label>Formation kind<select value={kind} onChange={(event) => { setKind(event.target.value as typeof kind); setPreview(undefined); }}>
        <option value="ground">Ground formation</option><option value="naval">Naval formation</option><option value="command">Command</option></select></label>
    </div> : <ReferencePicker label="Destination" choices={candidates} records={military.records}
      value={destination} change={(id) => { setDestination(id); setPreview(undefined); }} />}
    <label>Administrative reason<input value={reason} onChange={(event) => setReason(event.target.value)} /></label>
    <button type="button" disabled={operation === 'Create' && !name.trim()} onClick={prepare}>Preview batch</button>
    {preview && <div>
      <p>{ids.length} records · {operation === 'Create' ? 'New parent ' + name
        : operation + ' · ' + (destination ? index.byId.get(destination)?.name : 'Detach')} · Physical positions preserved</p>
      {preview.warnings.slice(0, 5).map((warning) => <p key={warning}>{warning}</p>)}
      <button type="button" disabled={preview.original !== military} onClick={() => {
        try {
          commit(preview.next, { reason, summary: operation + ' · ' + ids.length + ' selected records' });
          applied(preview.id);
        } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
      }}>Confirm batch</button>
    </div>}
    {error && <p className="error" role="alert">{error}</p>}
  </fieldset>;
}

export function OrganizationSettings({ military, commit }: { military: Military; commit: MilitaryCommit }) {
  const profile = military.settings?.zoom ?? defaultZoomProfile;
  const [perspective, setPerspective] = useState(profile.perspective);
  const [distance, setDistance] = useState(String(profile.dispersionKm));
  const [dispersion, setDispersion] = useState(JSON.stringify(profile.dispersionOverrides ?? {}, null, 2));
  const [thresholds, setThresholds] = useState(JSON.stringify(profile.thresholds, null, 2));
  const [organization, setOrganization] = useState(military.settings?.organization ?? 'Warn');
  const [rules, setRules] = useState(JSON.stringify(military.settings?.compatibility ?? {}, null, 2));
  const [resources, setResources] = useState(JSON.stringify(military.settings?.resources ?? [], null, 2));
  const [layouts, setLayouts] = useState(JSON.stringify(military.settings?.layouts ?? [], null, 2));
  const [feedback, setFeedback] = useState('');
  return <form onSubmit={(event) => {
    event.preventDefault();
    try {
      const settings = militarySettings.parse({ organization, compatibility: JSON.parse(rules), resources: JSON.parse(resources), layouts: JSON.parse(layouts),
        zoom: { perspective, dispersionKm: Number(distance), thresholds: JSON.parse(thresholds), dispersionOverrides: JSON.parse(dispersion) } });
      commit({ ...military, settings }, { type: 'Settings' });
      setFeedback('Organization settings saved.');
    } catch (failure) { setFeedback(failure instanceof Error ? failure.message : String(failure)); }
  }}>
    <div className="mil-form-grid">
      <label>Default map perspective<select value={perspective} onChange={(event) => setPerspective(event.target.value as typeof perspective)}>
        {representationPolicies.map((item) => <option key={item}>{item}</option>)}</select></label>
      <label>Maximum aggregation distance (km)<input required type="number" min="0" step="any" value={distance} onChange={(event) => setDistance(event.target.value)} /></label>
      <label>Hierarchy compatibility<select value={organization} onChange={(event) => setOrganization(event.target.value as typeof organization)}>
        <option>Warn</option><option>Enforce</option><option>Allow</option>
      </select></label>
    </div>
    <p>Use domain, kind, or level keys such as <code>domain:naval</code>, <code>kind:ship</code> and <code>level:division</code>. Values are map zooms from 0 to 22.</p>
    <label>Zoom thresholds (JSON)<textarea value={thresholds} onChange={(event) => setThresholds(event.target.value)} rows={5} /></label>
    <label>Dispersion overrides in km (JSON)<textarea value={dispersion} onChange={(event) => setDispersion(event.target.value)} rows={4} /></label>
    <p>Use keys such as <code>record:survey-group</code>, <code>kind:naval</code> or <code>domain:ground</code>.</p>
    <label>Compatibility rules (JSON)<textarea value={rules} onChange={(event) => setRules(event.target.value)} rows={5} /></label>
    <p>Use keys such as <code>Administrative:naval</code> with an array of allowed child kinds.</p>
    <label>Resource definitions (JSON)<textarea value={resources} onChange={(event) => setResources(event.target.value)} rows={6} /></label>
    <p>Resource rows have an ID, name, canonical unit and a conversions object. Enter a multiplier from each alternate unit to the canonical unit.</p>
    <label>Physical layout presets (JSON)<textarea value={layouts} onChange={(event) => setLayouts(event.target.value)} rows={6} /></label>
    <p>Each preset has an ID, a name and a positions array. Each position has a label, forward and starboard offsets in metres, and an optional group.</p>
    <button className="primary">Save organization settings</button>
    {feedback && <p role="status">{feedback}</p>}
  </form>;
}

export function JournalPanel({ journal, military }: { journal: JournalEvent[]; military: Military }) {
  const [query, setQuery] = useState(''), [type, setType] = useState(''), [entity, setEntity] = useState(''),
    [transaction, setTransaction] = useState(''), [page, setPage] = useState(0);
  const matches = useMemo(() => [...journal].reverse().filter((event) =>
    (!type || event.type === type || event.codes.some((code) => code === type)) &&
    (!entity || event.changes.some((change) => change.recordId === entity)) &&
    (!transaction || event.transactionId.includes(transaction)) &&
    (!query || [event.summary, event.reason, ...event.changes.map((change) => change.name)]
      .some((value) => value?.toLowerCase().includes(query.trim().toLowerCase())))), [journal, type, entity, transaction, query]);
  return <section className="mil-import">
    <div className="mil-form-grid">
      <label>Search journal<input value={query} onChange={(event) => { setQuery(event.target.value); setPage(0); }} /></label>
      <label>Event type<select value={type} onChange={(event) => { setType(event.target.value); setPage(0); }}>
        <option value="">All event types</option>{eventKinds.map((value) => <option key={value}>{value}</option>)}</select></label>
      <label>Transaction ID<input value={transaction} onChange={(event) => { setTransaction(event.target.value); setPage(0); }} /></label>
      <label>Entity ID<input value={entity} onChange={(event) => { setEntity(event.target.value); setPage(0); }} /></label>
    </div>
    <ReferencePicker label="Filter by current entity" choices={military.records} records={military.records} value={entity}
      change={(id) => { setEntity(id); setPage(0); }} />
    <p>{matches.length} events</p>
    {matches.slice(page * 25, (page + 1) * 25).map((event) => <details className="mil-section" key={event.id}>
      <summary>{event.summary}</summary>
      <p>Recorded {event.recordedAt} · Campaign {event.campaignDate} · {event.actor}</p>
      <p>Transaction {event.transactionId}</p>{event.reason && <p>{event.reason}</p>}
      {event.changes.slice(0, 100).map((change) => <details key={change.recordId}>
        <summary>{change.name} · {change.recordId || 'scenario'}</summary>
        <pre>{JSON.stringify(change.fields, null, 2)}</pre>
      </details>)}
      {event.changes.length > 100 && <p>Complete changes are available in the scenario export.</p>}
    </details>)}
    <div className="actions">
      <button type="button" disabled={!page} onClick={() => setPage(page - 1)}>Previous events</button>
      <button type="button" disabled={(page + 1) * 25 >= matches.length} onClick={() => setPage(page + 1)}>Next events</button>
    </div>
  </section>;
}
