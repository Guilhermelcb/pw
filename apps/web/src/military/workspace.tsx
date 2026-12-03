import React, { useEffect, useMemo, useRef, useState } from 'react';
import { entityKinds, isEntity, isManaged, isTemplate, recordMetadata, templateKinds,
  type Military, type MilitaryRecord, type RecordKind } from '../../../../packages/domain/military/schema.js';
import { effectiveShip, installRecord, removeMilitaryRecord, resolvePositions, validateMilitary,
  type Location } from '../../../../packages/domain/military/operations.js';
import { templatePackage } from '../../../../packages/domain/military/interchange.js';
import { RecordForm } from './record-form.js';
import { MilitaryImport } from './import-panel.js';
import { recordLabels, type Draft } from './fields.js';

const pageSize = 60;
const panes = {
  'Order of battle': ['command', 'ground', 'naval', 'ship', 'air'],
  Installations: ['installation'],
  Templates: templateKinds,
  'Factions and commands': ['faction', 'alliance', 'diplomacy', 'command'],
  'Import military data': [],
} satisfies Record<string, readonly RecordKind[]>;
type Pane = keyof typeof panes;
type Edit = { kind: RecordKind; original?: MilitaryRecord; initial?: Draft };
const independent = (position: Location) => ({ mode: 'independent', coordinates: position });
const parentOf = (record: MilitaryRecord) => 'parentId' in record ? record.parentId : undefined;

function rows(records: MilitaryRecord[], open: Set<string>, flat: boolean) {
  const sorted = [...records].sort((a, b) => a.name.localeCompare(b.name));
  if (flat) return sorted.map((record) => ({ record, depth: 0, hasChildren: false }));
  const ids = new Set(records.map((record) => record.id));
  const children = new Map<string | undefined, MilitaryRecord[]>();
  for (const record of sorted) {
    const parent = parentOf(record);
    const key = parent && ids.has(parent) ? parent : undefined;
    if (!children.has(key)) children.set(key, []);
    children.get(key)!.push(record);
  }
  const queue = (children.get(undefined) ?? []).slice().reverse().map((record) => ({ record, depth: 0 }));
  const result: { record: MilitaryRecord; depth: number; hasChildren: boolean }[] = [];
  while (queue.length) {
    const item = queue.pop()!;
    const descendants = children.get(item.record.id) ?? [];
    result.push({ ...item, hasChildren: !!descendants.length });
    if (open.has(item.record.id)) for (const child of [...descendants].reverse()) queue.push({ record: child, depth: item.depth + 1 });
  }
  return result;
}

export function MilitaryInspector({ record, records, location, open, locate, reposition, select }: {
  record: MilitaryRecord; records: MilitaryRecord[]; location?: Location;
  open: () => void; locate: () => void; reposition: () => void; select: (id: string) => void;
}) {
  const index = useMemo(() => new Map(records.map((item) => [item.id, item])), [records]);
  const name = (id: string | undefined) => (id && index.get(id)?.name) || 'Unassigned';
  const children = records.filter((item) => parentOf(item) === record.id);
  const hosted = records.filter((item) => isEntity(item) &&
    (item.position.mode === 'hosted' && item.position.hostId === record.id ||
      item.position.mode === 'formation-relative' && item.position.formationId === record.id));
  const ship = record.kind === 'ship' ? effectiveShip(record, index.get(record.templateId ?? '')) : undefined;
  return <section className="mil-inspector">
    <span className="eyebrow">{recordLabels[record.kind]}</span>
    <h2>{record.name}</h2>
    {'designation' in record && record.designation && <p>{record.designation}</p>}
    <dl>
      {'factionId' in record && <><dt>Faction</dt><dd>{name(record.factionId)}</dd></>}
      {isManaged(record) && <><dt>Organizational parent</dt><dd>{name(record.parentId)}</dd>
        <dt>Command</dt><dd>{name(record.commandId)}</dd><dt>Operational attachment</dt><dd>{name(record.operationalId)}</dd></>}
      {isEntity(record) && <>
        <dt>Status</dt><dd>{record.status}</dd>
        {record.readiness !== undefined && <><dt>Readiness</dt><dd>{record.readiness}%</dd></>}
        <dt>Position</dt><dd>{record.position.mode === 'hosted' ? 'Hosted by ' + name(record.position.hostId)
          : record.position.mode === 'formation-relative' ? 'Relative to ' + name(record.position.formationId) : 'Independent'}</dd>
        {!!location && <><dt>Coordinates</dt><dd>{location.map((point) => point.toFixed(4)).join(', ')}</dd></>}
        {record.inventories.map((item) => <React.Fragment key={item.resource + ':' + item.unit}>
          <dt>{item.resource}</dt><dd>{item.quantity} {item.unit}</dd></React.Fragment>)}
      </>}
      {record.kind === 'ground' && <><dt>Strength ({record.strength.basis.toLowerCase()})</dt>
        <dd>{record.strength.present ?? '—'} present / {record.strength.authorized ?? '—'} authorized</dd>
        {record.supply && <><dt>Supply</dt><dd>{record.supply}</dd></>}
        {record.equipment.map((item, i) => <React.Fragment key={i}><dt>{name(item.templateId)}</dt><dd>{item.quantity}</dd></React.Fragment>)}</>}
      {record.kind === 'ship' && <><dt>Class</dt><dd>{name(record.templateId)}</dd><dt>Fuel</dt><dd>{record.fuelTonnes ?? '—'} t</dd>
        <dt>Condition</dt><dd>{record.condition || 'Unspecified'}{record.damage !== undefined ? ' · ' + record.damage + '% damage' : ''}</dd>
        {ship?.maximumKnots !== undefined && <><dt>Class maximum speed</dt><dd>{ship.maximumKnots} kn</dd></>}
        {ship?.aircraftCapacity !== undefined && <><dt>Aircraft capacity</dt><dd>{ship.aircraftCapacity}</dd></>}</>}
      {record.kind === 'air' && <><dt>Aircraft present / operational</dt><dd>{record.presentAircraft ?? '—'} / {record.operationalAircraft ?? '—'}</dd>
        {record.aircraft.map((part, i) => { const template = index.get(part.templateId); return <React.Fragment key={i}>
          <dt>{name(part.templateId)}</dt><dd>{part.quantity}{template?.kind === 'aircraft-type' && template.specs.ferryKm !== undefined ? ' · Ferry ' + template.specs.ferryKm + ' km' : ''}</dd></React.Fragment>; })}
        {record.payloads && <><dt>Payloads</dt><dd>{record.payloads}</dd></>}</>}
      {record.kind === 'installation' && <><dt>Controller</dt><dd>{name(record.controllerId)}</dd>
        <dt>Capabilities</dt><dd>{record.capabilities.map((cap) => cap.category).join(', ') || 'None'}</dd>
        {record.condition && <><dt>Condition</dt><dd>{record.condition}</dd></>}</>}
      {record.source && <><dt>Source</dt><dd>{record.source}</dd></>}
    </dl>
    {!!children.length && <details><summary>Subordinates ({children.length})</summary>
      {children.slice(0, pageSize).map((item) => <button type="button" className="entry" key={item.id} onClick={() => select(item.id)}>{item.name}</button>)}</details>}
    {!!hosted.length && <details><summary>Physically attached ({hosted.length})</summary>
      {hosted.slice(0, pageSize).map((item) => <button type="button" className="entry" key={item.id} onClick={() => select(item.id)}>{item.name}</button>)}</details>}
    <div className="actions">
      <button type="button" onClick={open}>Edit record</button>
      {location && <button type="button" onClick={locate}>Locate</button>}
      {isEntity(record) && record.position.mode === 'independent' && <button type="button" onClick={reposition}>Reposition on map</button>}
    </div>
  </section>;
}

export function MilitaryWorkspace({ military, initialSelected, initialEdit, center, commit, locate, reposition, close, download }: {
  military: Military; initialSelected?: string; initialEdit?: Edit; center: Location; commit: (data: Military) => void;
  locate: (id: string) => void; reposition: (id: string) => void; close: () => void; download: (name: string, data: unknown) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [pane, setPane] = useState<Pane>(initialEdit?.kind === 'installation' ? 'Installations' : 'Order of battle');
  const [kind, setKind] = useState<RecordKind>(initialEdit?.kind ?? 'ground');
  const [selection, setSelection] = useState(initialSelected ?? '');
  const [edit, setEdit] = useState<Edit | undefined>(initialEdit);
  const [query, setQuery] = useState('');
  const [faction, setFaction] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [unassigned, setUnassigned] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [page, setPage] = useState(0);
  const [error, setError] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [replacement, setReplacement] = useState('');
  useEffect(() => { dialog.current?.showModal(); }, []);
  const kinds: readonly RecordKind[] = panes[pane];
  const record = military.records.find((item) => item.id === selection);
  const positions = useMemo(() => resolvePositions(military.records), [military.records]);
  const warnings = useMemo(() => validateMilitary(military), [military]);
  const visible = useMemo(() => {
    const term = query.trim().toLowerCase();
    return rows(military.records.filter((item) => kinds.includes(item.kind) && (!typeFilter || item.kind === typeFilter) &&
      (!faction || ('factionId' in item && item.factionId === faction)) &&
      (!unassigned || (isManaged(item) && !item.parentId && !item.commandId)) &&
      (!term || [item.name, item.shortName, recordLabels[item.kind], 'designation' in item ? item.designation : undefined]
        .some((part) => part?.toLowerCase().includes(term)))),
    expanded, pane !== 'Order of battle' || !!term || !!typeFilter || !!faction || unassigned);
  }, [military.records, kinds, typeFilter, faction, unassigned, query, expanded, pane]);
  const lastPage = Math.max(0, Math.ceil(visible.length / pageSize) - 1);
  const activePage = Math.min(lastPage, page);
  const factionRecords = military.records.filter((item) => item.kind === 'faction');
  const run = (action: () => void) => {
    setError('');
    try { action(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
  };
  const select = (id: string) => { setSelection(id); setEdit(undefined); setDeleting(false); setError(''); };
  return <dialog className="mil-workspace" ref={dialog} onCancel={close}>
    <div className="mil-body">
      <div className="modalhead"><h2>Military workspace</h2><button type="button" onClick={close} aria-label="Close military workspace">×</button></div>
      <nav aria-label="Military sections" className="mil-tabs">{(Object.keys(panes) as Pane[]).map((tab) =>
        <button type="button" key={tab} aria-pressed={pane === tab} onClick={() => {
          setPane(tab); setKind(panes[tab][0] ?? 'ground'); setPage(0); setTypeFilter(''); setFaction(''); setUnassigned(false); select('');
        }}>{tab}</button>)}</nav>
      {pane === 'Import military data' ? <MilitaryImport military={military} commit={commit} /> : <div className="mil-columns">
        <section className="mil-list">
          <label>Search records <input type="search" value={query} onChange={(event) => { setQuery(event.target.value); setPage(0); }} /></label>
          <div className="mil-form-grid">
            <label>Filter by type <select value={typeFilter} onChange={(event) => { setTypeFilter(event.target.value); setPage(0); }}>
              <option value="">All types</option>{kinds.map((value) => <option value={value} key={value}>{recordLabels[value]}</option>)}
            </select></label>
            {pane === 'Order of battle' && <label>Filter by faction <select value={faction} onChange={(event) => { setFaction(event.target.value); setPage(0); }}>
              <option value="">All factions</option>{factionRecords.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select></label>}
          </div>
          {pane === 'Order of battle' && <label><input type="checkbox" checked={unassigned} onChange={(event) => { setUnassigned(event.target.checked); setPage(0); }} /> Unassigned records</label>}
          <div className="mil-form-grid">
            <label>Record type <select aria-label="Record type" value={kind} onChange={(event) => setKind(event.target.value as RecordKind)}>
              {kinds.map((value) => <option value={value} key={value}>{recordLabels[value]}</option>)}
            </select></label>
            <button type="button" onClick={() => { select(''); setEdit({ kind }); }}>New record</button>
          </div>
          {pane === 'Templates' && <button type="button" onClick={() => download('Pacific Atlas templates.json', templatePackage(military.records))}>Export template package</button>}
          {pane === 'Installations' && <label>Aircraft capacity policy <select value={military.capacityPolicy}
            onChange={(event) => run(() => commit({ ...military, capacityPolicy: event.target.value as Military['capacityPolicy'] }))}>
            <option>Warn</option><option>Enforce</option></select></label>}
          {!visible.length && <p>No matching records.</p>}
          <div className="mil-tree">
            {visible.slice(activePage * pageSize, (activePage + 1) * pageSize).map(({ record: item, depth, hasChildren }) => <div className="mil-row"
              style={{ paddingInlineStart: Math.min(depth, 8) * 12 }} key={item.id}>
              {hasChildren && <button type="button" aria-label={(expanded.has(item.id) ? 'Collapse ' : 'Expand ') + item.name} aria-expanded={expanded.has(item.id)}
                onClick={() => { const next = new Set(expanded); if (next.has(item.id)) next.delete(item.id); else next.add(item.id); setExpanded(next); }}>
                {expanded.has(item.id) ? '▾' : '▸'}
              </button>}
              <button type="button" className={selection === item.id ? 'current' : ''} onClick={() => select(item.id)}>
                {item.name} <small>{recordLabels[item.kind]}</small></button>
            </div>)}
          </div>
          {lastPage > 0 && <div className="actions"><button type="button" disabled={activePage === 0} onClick={() => setPage(activePage - 1)}>Previous</button>
            <span>{activePage + 1} / {lastPage + 1}</span><button type="button" disabled={activePage === lastPage} onClick={() => setPage(activePage + 1)}>Next</button></div>}
        </section>
        <section className="mil-detail">
          {edit ? <RecordForm key={(edit.original?.id ?? 'new') + ':' + edit.kind} kind={edit.kind}
            original={edit.original} initial={edit.initial} records={military.records}
            location={positions.get(edit.original?.id ?? '') ?? center}
            cancel={() => setEdit(undefined)} save={(input) => {
              const next = installRecord(military, input);
              commit(next);
              const id = (input as { id: string }).id;
              const saved = next.records.find((item) => item.id === id)!;
              const parent = parentOf(saved);
              if (parent) setExpanded((old) => new Set([...old, parent]));
              select(id);
            }} />
          : record ? <>
            <MilitaryInspector record={record} records={military.records} location={positions.get(record.id)} select={select}
              open={() => setEdit({ kind: record.kind, original: record })} locate={() => { locate(record.id); close(); }}
              reposition={() => { reposition(record.id); close(); }} />
            <div className="actions">
              {['command', 'ground', 'naval'].includes(record.kind) && pane === 'Order of battle' && <button type="button" onClick={() => setEdit({
                kind, initial: { parentId: record.id, factionId: 'factionId' in record ? record.factionId : undefined,
                  ...(entityKinds.some((value) => value === kind) ? { position: independent(positions.get(record.id) ?? center) } : {}) },
              })}>Create child</button>}
              {record.kind !== 'diplomacy' && <button type="button" onClick={() => run(() => {
                const copy = { ...record, ...recordMetadata('duplicate'), name: record.name.slice(0, 233) + ' copy', sourceId: undefined,
                  ...(record.kind === 'installation' ? { originFeatureId: undefined } : {}) };
                commit(installRecord(military, copy)); select(copy.id);
              })}>Duplicate record</button>}
              <button type="button" className="danger" onClick={() => { setDeleting(true); setReplacement(''); }}>Delete record</button>
            </div>
            {deleting && <fieldset><legend>Confirm deletion</legend>
              <p>Physical dependents keep their resolved coordinates. Other references are detached or reassigned. Template references must be removed first.</p>
              {!isTemplate(record) && <label>Reassign administrative references
                <select value={replacement} onChange={(event) => setReplacement(event.target.value)}>
                  <option value="">Detach references</option>
                  {military.records.filter((item) => item.id !== record.id && item.kind === record.kind)
                    .map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                </select></label>}
              <button type="button" onClick={() => setDeleting(false)}>Cancel deletion</button>
              <button type="button" className="danger" onClick={() => run(() => {
                commit(removeMilitaryRecord(military, record.id, replacement || undefined)); select('');
              })}>Confirm deletion</button>
            </fieldset>}
          </> : <p>Select a record or create one.</p>}
          {error && <p role="alert" className="error">{error}</p>}
          {warnings.slice(0, 5).map((warning) => <p key={warning} role="status">{warning}</p>)}
        </section>
      </div>}
    </div>
  </dialog>;
}
