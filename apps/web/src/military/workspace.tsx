import React, { useEffect, useMemo, useRef, useState } from 'react';
import { entityKinds, isEntity, isManaged, isTemplate, perspectives, recordMetadata, templateKinds,
  type Military, type MilitaryRecord, type RecordKind } from '../../../../packages/domain/military/schema.js';
import { effectiveShip, installRecord, removeMilitaryRecord, resolvePositions, validateMilitary,
  type Location } from '../../../../packages/domain/military/operations.js';
import { templatePackage } from '../../../../packages/domain/military/interchange.js';
import { RecordForm } from './record-form.js';
import { MilitaryImport } from './import-panel.js';
import { recordLabels, type Draft } from './fields.js';
import { ancestry, descendants, duplicateFormation, organizationIndex, parentIn, type Perspective } from '../../../../packages/domain/military/organization.js';
import { resolvePoses } from '../../../../packages/domain/military/positions.js';
import { aircraftStrength, fuelQuantity, shipFuelResource } from '../../../../packages/domain/military/statistics.js';
import type { JournalEvent } from '../../../../packages/domain/military/journal.js';
import { FormationPanel, type MilitaryCommit } from './formation-panel.js';
import { ResourcePanel } from './resource-panel.js';
import { applyLogistics, LogisticsPanel } from './logistics-panel.js';
import { AggregatePanel, JournalPanel, MultiPanel, OrganizationSettings } from './organization-panels.js';
import { BulkEditPanel } from './bulk-panel.js';
import { GameplayPanel, type GameplayActions } from './gameplay-panel.js';
import { CatalogPanel, type CatalogActions } from './catalog-panel.js';
import { resolveBulk } from '../../../../packages/domain/military/bulk.js';

const pageSize = 60;
const panes = {
  'Order of battle': ['command', 'ground', 'naval', 'ship', 'air', 'installation'],
  Installations: ['installation'],
  Templates: templateKinds,
  'Factions and commands': ['faction', 'alliance', 'diplomacy', 'command'],
  'Bulk edit': [],
  'Import military data': [],
  'Organization settings': [],
  'Event journal': [],
  'Reference catalog': [],
  'Data completeness': [],
} satisfies Record<string, readonly RecordKind[]>;
type Pane = keyof typeof panes;
type Edit = { kind: RecordKind; original?: MilitaryRecord; initial?: Draft };
const independent = (position: Location) => ({ mode: 'independent', coordinates: position });
const parentOf = (record: MilitaryRecord) => 'parentId' in record ? record.parentId : undefined;

function rows(records: MilitaryRecord[], open: Set<string>, flat: boolean, perspective: Perspective) {
  const sorted = [...records].sort((a, b) => a.name.localeCompare(b.name));
  if (flat) return sorted.map((record) => ({ record, depth: 0, hasChildren: false }));
  const ids = new Set(records.map((record) => record.id));
  const children = new Map<string | undefined, MilitaryRecord[]>();
  for (const record of sorted) {
    const parent = parentIn(record, perspective);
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

export function MilitaryCounterList({ records, ids, selected, select }: {
  records: MilitaryRecord[]; ids: string[]; selected: string; select: (id: string) => void;
}) {
  const index = organizationIndex(records).byId;
  const counters = ids.flatMap((id) => {
    const record = index.get(id);
    return record ? [record] : [];
  }).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  if (counters.length < 2) return null;
  return <section aria-label="Military counters under pointer">
    <h3>Map counters ({counters.length})</h3>
    <ul className="mil-counter-list">
      {counters.map((record) => <li key={record.id}>
        <button type="button" className="entry" aria-pressed={selected === record.id} onClick={() => select(record.id)}>
          <span>{record.name}</span><small>{recordLabels[record.kind]}</small>
        </button>
      </li>)}
    </ul>
  </section>;
}

export function MilitaryInspector({ record, records, location, open, locate, reposition, select, lineage }: {
  record: MilitaryRecord; records: MilitaryRecord[]; location?: Location; lineage?: boolean;
  open?: () => void; locate: () => void; reposition?: () => void; select: (id: string) => void;
}) {
  const index = useMemo(() => new Map(records.map((item) => [item.id, item])), [records]);
  const name = (id: string | undefined) => (id && index.get(id)?.name) || 'Unassigned';
  const children = records.filter((item) => parentOf(item) === record.id);
  const hosted = records.filter((item) => isEntity(item) &&
    (item.position.mode === 'hosted' && item.position.hostId === record.id ||
      item.position.mode === 'formation-relative' && item.position.formationId === record.id));
  const ship = record.kind === 'ship' ? effectiveShip(record, index.get(record.templateId ?? '')) : undefined;
  const fuel = record.kind === 'ship' ? record.inventories.find((entry) => entry.resourceId === shipFuelResource) : undefined;
  const air = record.kind === 'air' ? aircraftStrength(record) : undefined;
  const deployment = record.additional.assumedLocation as { label?: unknown; inherited?: unknown } | undefined;
  const evidence = record.additional.locationReview as { precision?: unknown; verifiedHistoricalPosition?: unknown } | undefined;
  const airbase = record.additional.airbase as { coordinatePrecision?: unknown } | undefined;
  const precision = airbase?.coordinatePrecision ?? evidence?.precision;
  const chain = lineage ? ancestry(record.id, records, 'Administrative') : [];
  return <section className="mil-inspector">
    {chain.length > 1 && <nav aria-label="Organization breadcrumb" className="breadcrumb">
      {chain.map((item) => <button type="button" key={item.id} aria-current={item.id === record.id ? 'true' : undefined}
        onClick={() => select(item.id)}>{item.name}</button>)}
    </nav>}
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
        {typeof deployment?.label === 'string' && deployment.label && <><dt>Imported deployment</dt>
          <dd>{deployment.label}{deployment.inherited === true ? ' · inherited from an ancestor' : ' · recorded in the source row'}</dd></>}
        {typeof precision === 'string' && <><dt>Imported coordinate evidence</dt><dd>{precision}
          {evidence?.verifiedHistoricalPosition === false ? ' · historical position unverified' : ''}</dd></>}
        {record.inventories.map((item) => <React.Fragment key={item.resource + ':' + item.unit}>
          <dt>{item.resource}</dt><dd>{item.quantity} {item.unit}</dd></React.Fragment>)}
      </>}
      {record.kind === 'ground' && <><dt>Strength ({record.strength.basis.toLowerCase()})</dt>
        <dd>{record.strength.present ?? '—'} present / {record.strength.authorized ?? '—'} authorized</dd>
        {record.supply && <><dt>Supply</dt><dd>{record.supply}</dd></>}
        {record.equipment.map((item, i) => <React.Fragment key={i}><dt>{name(item.templateId)}</dt><dd>{item.quantity}</dd></React.Fragment>)}</>}
      {record.kind === 'ship' && <><dt>Class</dt><dd>{name(record.templateId)}</dd><dt>Fuel</dt><dd>{fuel ? (fuelQuantity(fuel) ?? 'Unknown') + ' t' : 'Unknown'}</dd>
        {record.fuelReview && <><dt>Imported fuel review</dt><dd>Former fuel field {record.fuelReview.formerFuelTonnes} t</dd></>}
        <dt>Condition</dt><dd>{record.condition || 'Unspecified'}{record.damage !== undefined ? ' · ' + record.damage + '% damage' : ''}</dd>
        {ship?.maximumKnots !== undefined && <><dt>Class maximum speed</dt><dd>{ship.maximumKnots} kn</dd></>}
        {ship?.aircraftCapacity !== undefined && <><dt>Aircraft capacity</dt><dd>{ship.aircraftCapacity}</dd></>}
        {ship?.seaplaneCapacity !== undefined && <><dt>Seaplane capacity</dt><dd>{ship.seaplaneCapacity}</dd></>}
        {ship?.commissioningDate !== undefined && <><dt>Commissioned</dt><dd>{ship.commissioningDate}{record.overrides.commissioningDate ? '' : ' (class, first vessel)'}</dd></>}
        {[['Troop capacity', ship?.troopCapacity, ''], ['Cargo capacity', ship?.cargoTonnes, ' t'], ['Cargo volume', ship?.cargoVolumeM3, ' m³'],
          ['Tanker cargo fuel capacity', ship?.tankerCapacityTonnes, ' t'], ['Aviation fuel capacity', ship?.aviationFuelCapacityLitres, ' L']]
          .filter(([, value]) => value !== undefined).map(([label, value, unit]) => <React.Fragment key={String(label)}><dt>{label}</dt><dd>{String(value) + unit} (capacity)</dd></React.Fragment>)}</>}
      {record.kind === 'air' && air && <><dt>Aircraft present / operational</dt><dd>{air.present.value ?? 'Unknown'} / {air.operational.value ?? 'Unknown'}</dd>
        <dt>Composition</dt><dd>{air.present.complete ? 'Complete detail' : 'Partial detail'}{air.present.conflict ? ' · reported total ' + air.present.reported : ''}</dd>
        {record.aircraft.map((part, i) => { const template = index.get(part.templateId); return <React.Fragment key={i}>
          <dt>{name(part.templateId)}</dt><dd>{part.present ?? part.quantity ?? 'Unknown'}{template?.kind === 'aircraft-type' && template.specs.ferryKm !== undefined ? ' · Ferry ' + template.specs.ferryKm + ' km' : ''}</dd></React.Fragment>; })}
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
      {open && <button type="button" onClick={open}>Edit record</button>}
      {location && <button type="button" onClick={locate}>Locate</button>}
      {reposition && isEntity(record) && record.position.mode === 'independent' && <button type="button" onClick={reposition}>Reposition on map</button>}
    </div>
  </section>;
}

export function MilitaryWorkspace({ military, journal, profiles = [], gameplay, catalog, initialSelected, initialEdit, center, commit, locate, reposition, fitPhysical, planMovement, close, download }: {
  military: Military; journal: JournalEvent[]; profiles?: { id: string; name: string }[]; gameplay?: GameplayActions;
  catalog?: Omit<CatalogActions, 'openRecord' | 'download'>; initialSelected?: string; initialEdit?: Edit; center: Location; commit: MilitaryCommit;
  locate: (id: string) => void; reposition: (id: string) => void; fitPhysical: (id: string) => void; planMovement: (id: string) => void;
  close: () => void; download: (name: string, data: unknown) => void;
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
  const [perspective, setPerspective] = useState<Perspective>('Administrative');
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(
    initialSelected ? ancestry(initialSelected, military.records, 'Administrative').slice(0, -1).map((item) => item.id) : []));
  const [batch, setBatch] = useState<Set<string>>(() => new Set());
  const [bulkIds, setBulkIds] = useState<string[]>([]);
  const [detached, setDetached] = useState(false);
  const [copyMode, setCopyMode] = useState<'record' | 'structure' | 'all'>('record');
  const [page, setPage] = useState(0);
  const [error, setError] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [replacement, setReplacement] = useState('');
  useEffect(() => { dialog.current?.showModal(); }, []);
  const kinds: readonly RecordKind[] = panes[pane];
  const record = military.records.find((item) => item.id === selection);
  const index = useMemo(() => organizationIndex(military.records), [military.records]);
  const lineage = record ? ancestry(record.id, military.records, perspective) : [];
  const children = index.children(perspective);
  const nested = useMemo(() => selection ? descendants(selection, children) : [], [selection, children]);
  const positions = useMemo(() => resolvePositions(military.records), [military.records]);
  const warnings = useMemo(() => validateMilitary(military), [military]);
  const visible = useMemo(() => {
    const term = query.trim().toLowerCase();
    return rows(military.records.filter((item) => kinds.includes(item.kind) && (!typeFilter || item.kind === typeFilter) &&
      (!faction || ('factionId' in item && item.factionId === faction)) &&
      (!unassigned || !parentIn(item, perspective)) &&
      (!detached || (isManaged(item) && !!item.operationalId && item.operationalId !== item.parentId)) &&
      (!term || [item.name, item.shortName, recordLabels[item.kind], 'designation' in item ? item.designation : undefined,
        isManaged(item) ? index.byId.get(item.commandId ?? '')?.name : undefined,
        'factionId' in item ? index.byId.get(item.factionId ?? '')?.name : undefined]
        .some((part) => part?.toLowerCase().includes(term)))),
    expanded, pane !== 'Order of battle' || !!term || !!typeFilter || !!faction || unassigned || detached, perspective);
  }, [military.records, kinds, typeFilter, faction, unassigned, detached, query, expanded, pane, perspective, index]);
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
          if (tab === 'Bulk edit') setBulkIds([...batch]);
          setPane(tab); setKind(panes[tab][0] ?? 'ground'); setPage(0); setTypeFilter(''); setFaction(''); setUnassigned(false); setDetached(false); setBatch(new Set()); select('');
        }}>{tab}</button>)}</nav>
      {pane === 'Bulk edit' ? <BulkEditPanel key={bulkIds.join(':')} military={military} profiles={profiles} initialIds={bulkIds} apply={(request) => {
        const result = resolveBulk(military, request, profiles.map((item) => item.id));
        commit(result.next, { summary: result.summary, reason: request.reason });
      }} />
        : pane === 'Import military data' ? <MilitaryImport military={military} commit={(next) => commit(next, { type: 'Bulk import' })} />
        : pane === 'Event journal' ? <JournalPanel journal={journal} military={military} />
        : pane === 'Reference catalog' || pane === 'Data completeness' ? (catalog ? <CatalogPanel key={pane} {...catalog} download={download}
          initialTab={pane === 'Data completeness' ? 'Data completeness' : 'Reference catalog'} openRecord={(id) => {
            const target = military.records.find((item) => item.id === id);
            if (!target) return;
            setPane(templateKinds.includes(target.kind as never) ? 'Templates' : target.kind === 'installation' ? 'Installations' : 'Order of battle');
            setKind(target.kind); select(target.id); setEdit({ kind: target.kind, original: target });
          }} /> : <p>The reference catalog needs an open scenario.</p>)
        : pane === 'Organization settings' ? <>{gameplay && <GameplayPanel {...gameplay} />}<OrganizationSettings military={military} commit={commit} /></>
        : <div className="mil-columns">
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
          {pane === 'Order of battle' && <>
            <label>Organization perspective<select aria-label="Organization perspective" value={perspective}
              onChange={(event) => { setPerspective(event.target.value as Perspective); setPage(0); }}>
              {perspectives.map((item) => <option key={item}>{item}</option>)}
            </select></label>
            <label><input type="checkbox" checked={detached} onChange={(event) => { setDetached(event.target.checked); setPage(0); }} /> Operationally detached</label>
          </>}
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
              {pane === 'Order of battle' && isManaged(item) && <input type="checkbox" aria-label={'Select for batch ' + item.name}
                checked={batch.has(item.id)} onChange={(event) => {
                  const next = new Set(batch);
                  if (event.target.checked) next.add(item.id); else next.delete(item.id);
                  setBatch(next);
                }} />}
              {hasChildren && <button type="button" aria-label={(expanded.has(item.id) ? 'Collapse ' : 'Expand ') + item.name} aria-expanded={expanded.has(item.id)}
                onClick={() => { const next = new Set(expanded); if (next.has(item.id)) next.delete(item.id); else next.add(item.id); setExpanded(next); }}>
                {expanded.has(item.id) ? '▾' : '▸'}
              </button>}
              <button type="button" className={selection === item.id ? 'current' : ''} onClick={() => select(item.id)}>
                {item.name} <small>{recordLabels[item.kind]}</small></button>
              {isManaged(item) && item.operationalId && item.operationalId !== item.parentId && <small title="Operationally detached">Detached</small>}
            </div>)}
          </div>
          {lastPage > 0 && <div className="actions"><button type="button" disabled={activePage === 0} onClick={() => setPage(activePage - 1)}>Previous</button>
            <span>{activePage + 1} / {lastPage + 1}</span><button type="button" disabled={activePage === lastPage} onClick={() => setPage(activePage + 1)}>Next</button></div>}
        </section>
        <section className="mil-detail">
          {!!batch.size && !edit && <button type="button" onClick={() => { setBulkIds([...batch]); setBatch(new Set()); select(''); setPane('Bulk edit'); }}>
            Bulk edit {batch.size} checked records</button>}
          {!!batch.size && !edit && <MultiPanel key={[...batch].join(':')} military={military} ids={[...batch]} center={center}
            commit={commit} applied={(id) => { setBatch(new Set()); if (id) select(id); }} />}
          {edit ? <RecordForm key={(edit.original?.id ?? 'new') + ':' + edit.kind} kind={edit.kind}
            original={edit.original} initial={edit.initial} records={military.records}
            location={positions.get(edit.original?.id ?? '') ?? center}
            resolvedHeading={resolvePoses(military.records).get(edit.original?.id ?? '')?.heading}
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
            {lineage.length > 1 && <nav aria-label="Organization breadcrumb" className="actions">
              {lineage.map((item) => <button type="button" key={item.id} onClick={() => select(item.id)}>{item.name}</button>)}
            </nav>}
            <MilitaryInspector record={record} records={military.records} location={positions.get(record.id)} select={select}
              open={() => setEdit({ kind: record.kind, original: record })} locate={() => { locate(record.id); close(); }}
              reposition={() => { reposition(record.id); close(); }} />
            {isEntity(record) && <ResourcePanel key={'resources:' + record.id} military={military} id={record.id} commit={commit} />}
            {isEntity(record) && <LogisticsPanel key={'logistics:' + record.id} military={military} id={record.id} selection={[...batch]}
              act={(action) => applyLogistics(military, action, commit)} />}
            {nested.length > 0 && <div>
              <p>{children.get(record.id)?.length ?? 0} immediate · {nested.length} total descendants</p>
              <button type="button" onClick={() => setBatch(new Set((children.get(record.id) ?? []).filter(isManaged).map((item) => item.id)))}>Select immediate subordinates</button>
              <AggregatePanel id={record.id} military={military} perspective={perspective} />
            </div>}
            {(record.kind === 'ground' || record.kind === 'naval' || record.kind === 'ship') && record.position.mode === 'independent' &&
              <button type="button" onClick={() => planMovement(record.id)}>Plan movement</button>}
            {record.kind === 'naval' && <FormationPanel key={record.id} military={military}
              id={record.id} commit={commit} fit={() => { fitPhysical(record.id); close(); }}
              move={() => { reposition(record.id); close(); }} />}
            <div className="actions">
              {['command', 'ground', 'naval'].includes(record.kind) && pane === 'Order of battle' && <button type="button" onClick={() => setEdit({
                kind, initial: { parentId: record.id, factionId: 'factionId' in record ? record.factionId : undefined,
                  ...(entityKinds.some((value) => value === kind) ? { position: independent(positions.get(record.id) ?? center) } : {}) },
              })}>Create child</button>}
              {['command', 'ground', 'naval'].includes(record.kind) && <>
                <label>Duplication mode<select value={copyMode} onChange={(event) => setCopyMode(event.target.value as typeof copyMode)}>
                  <option value="record">Formation only</option><option value="structure">Structure without individual units</option>
                  <option value="all">Complete subordinate records</option></select></label>
                <button type="button" onClick={() => run(() => {
                  if (!window.confirm('Duplicate ' + record.name + ' using the selected mode?')) return;
                  const copy = duplicateFormation(military, record.id, copyMode);
                  commit(copy.state); select(copy.id);
                })}>Duplicate formation</button>
              </>}
              {!['diplomacy', 'command', 'ground', 'naval'].includes(record.kind) && <button type="button" onClick={() => run(() => {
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
