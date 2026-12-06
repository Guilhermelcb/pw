import React, { useEffect, useMemo, useState } from 'react';
import type { Scenario } from '../../../../packages/domain/model.js';
import { linkOf, planCatalogApplication, type ApplyOptions } from '../../../../packages/domain/catalog/apply.js';
import { commitImport, emptyCatalog, importStrategies, parseCatalog, planImport, revertImport, type Catalog, type ImportDecisions,
  type ImportStrategy } from '../../../../packages/domain/catalog/catalog.js';
import { completenessStates, completenessSummary, scenarioCompleteness, type CompletenessState } from '../../../../packages/domain/catalog/completeness.js';
import { catalogEntityTypes, characteristicByKey, entityTypeLabels, simulationUses, targetOf } from '../../../../packages/domain/catalog/dictionary.js';
import { readResearchFile, type ValidatedDataset } from '../../../../packages/domain/catalog/research.js';
import { CatalogRepository } from '../../../../packages/persistence/catalogs.js';
import { recordLabels } from './fields.js';

let repository: CatalogRepository | undefined;
const repo = () => repository ??= new CatalogRepository();
export type CatalogTab = 'Reference catalog' | 'Import research' | 'Apply to scenario' | 'Data completeness';
export const catalogTabs: CatalogTab[] = ['Reference catalog', 'Import research', 'Apply to scenario', 'Data completeness'];
export type CatalogActions = {
  scenario: Scenario;
  /** Apply catalog entries to the open scenario (locally, or through the shared server). */
  apply: (catalog: Catalog, options: ApplyOptions & { reason?: string }) => Promise<void> | void;
  /** Open a scenario record in its editor. */
  openRecord?: (id: string) => void;
  download: (name: string, data: unknown) => void;
};
const show = (value: unknown) => value === undefined ? '—' : value === null ? 'null' : Array.isArray(value) ? value.length + ' points' : typeof value === 'object' ? JSON.stringify(value) : String(value);
const pageSize = 60;
/** Only the entries an application needs, so the shared server receives a small document. */
const subset = (catalog: Catalog, ids?: string[]): Catalog => ({ ...catalog, history: [], sources: [],
  entries: catalog.entries.filter((entry) => !ids || ids.includes(entry.id)).map((entry) => ({ ...entry, observations: [] })) });

/**
 * Reference catalog administration: the versioned catalog, research dataset import, application to the open scenario
 * and the operational data completeness dashboard. The catalog is stored in this browser, independent of scenarios.
 */
export function CatalogPanel({ scenario, apply, openRecord, download, initialTab = 'Reference catalog' }: CatalogActions & { initialTab?: CatalogTab }) {
  const [tab, setTab] = useState<CatalogTab>(initialTab);
  const [catalog, setCatalog] = useState<Catalog>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  useEffect(() => { repo().current().then(setCatalog, (failure) => { setError(String(failure)); setCatalog(emptyCatalog()); }); }, []);
  const save = async (next: Catalog, message: string) => {
    setError(''); setNotice('');
    try { setCatalog(await repo().save(next, catalog?.version ?? 0)); setNotice(message); }
    catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
  };
  return <section className="catalog-panel" aria-label="Reference catalog administration">
    <nav className="mil-tabs" aria-label="Catalog sections">{catalogTabs.map((item) =>
      <button type="button" key={item} aria-pressed={tab === item} onClick={() => { setTab(item); setNotice(''); setError(''); }}>{item}</button>)}</nav>
    {notice && <p role="status">{notice}</p>}
    {error && <p role="alert" className="error">{error}</p>}
    {!catalog ? <p>Loading the catalog…</p>
      : tab === 'Reference catalog' ? <CatalogView catalog={catalog} save={save} download={download} />
      : tab === 'Import research' ? <ImportView catalog={catalog} save={save} done={() => setTab('Apply to scenario')} />
      : tab === 'Apply to scenario' ? <ApplyView catalog={catalog} scenario={scenario} apply={async (options) => {
        setError(''); setNotice('');
        try {
          await apply(subset(catalog, options.entryIds), options);
          setNotice('Applied catalog version ' + catalog.version + ' to the scenario. The change is in the event journal.');
        } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
      }} />
      : <CompletenessView scenario={scenario} openRecord={openRecord} openImport={() => setTab('Import research')} />}
  </section>;
}

function CatalogView({ catalog, save, download }: { catalog: Catalog; save: (next: Catalog, message: string) => Promise<void>; download: CatalogActions['download'] }) {
  const [query, setQuery] = useState('');
  const [type, setType] = useState('');
  const [selected, setSelected] = useState('');
  const [reverting, setReverting] = useState<number>();
  const [reason, setReason] = useState('');
  const [page, setPage] = useState(0);
  const entries = useMemo(() => {
    const term = query.trim().toLowerCase();
    return catalog.entries.filter((entry) => (!type || entry.entityType === type) &&
      (!term || [entry.id, entry.name, ...entry.aliases].some((value) => value.toLowerCase().includes(term))));
  }, [catalog, query, type]);
  const entry = catalog.entries.find((item) => item.id === selected);
  const sources = new Map(catalog.sources.map((item) => [item.datasetId + '|' + item.id, item]));
  return <div className="catalog-view">
    <p><strong>{catalog.name}</strong> · <code>{catalog.id}</code> · version {catalog.version} · {catalog.entries.length} entries ·
      {' '}{catalog.entries.reduce((n, item) => n + item.observations.length, 0)} observations
      {catalog.version ? ' · updated ' + catalog.updatedAt.slice(0, 16).replace('T', ' ') + ' UTC' : ''}</p>
    <p className="hint">Reference characteristics only. Scenario quantities, readiness, damage and inventories are never stored here. Applying the catalog copies values into a scenario, so later catalog versions never change a campaign by themselves.</p>
    <div className="actions">
      <button type="button" onClick={() => download(catalog.id + '-v' + catalog.version + '.catalog.json', catalog)}>Export catalog</button>
      <label className="file-button">Load catalog file<input type="file" accept=".json,application/json" onChange={async (event) => {
        const file = event.target.files?.[0];
        if (!file) return;
        try {
          const next = parseCatalog(JSON.parse(await file.text()));
          if (next.id !== catalog.id) throw Error('This browser keeps catalog ' + catalog.id + '; the file holds ' + next.id + '.');
          if (next.version < catalog.version && !window.confirm('The file is version ' + next.version + ', older than the stored version ' + catalog.version + '. Replace it?')) return;
          await save(next, 'Loaded catalog version ' + next.version + '.');
        } catch (failure) { window.alert(failure instanceof Error ? failure.message : String(failure)); }
        event.target.value = '';
      }} /></label>
    </div>
    <div className="mil-form-grid">
      <label>Search entries<input type="search" value={query} onChange={(event) => { setQuery(event.target.value); setPage(0); }} /></label>
      <label>Entity type<select value={type} onChange={(event) => { setType(event.target.value); setPage(0); }}>
        <option value="">All types</option>{catalogEntityTypes.map((item) => <option key={item} value={item}>{entityTypeLabels[item]}</option>)}</select></label>
    </div>
    {!entries.length && <p>{catalog.entries.length ? 'No matching entries.' : 'The catalog is empty. Import a research dataset to begin.'}</p>}
    <ul className="catalog-list">{entries.slice(page * pageSize, (page + 1) * pageSize).map((item) => <li key={item.id}>
      <button type="button" aria-pressed={item.id === selected} onClick={() => setSelected(item.id)}>{item.name}</button>
      {' '}<small><code>{item.id}</code> · {Object.keys(item.values).length} values · {item.observations.length} observations{item.variantOf ? ' · variant of ' + item.variantOf : ''}</small>
    </li>)}</ul>
    <Pager page={page} total={entries.length} setPage={setPage} />
    {entry && <section aria-label={'Catalog entry ' + entry.name} className="catalog-entry">
      <h4>{entry.name} <small>{entityTypeLabels[entry.entityType]}</small></h4>
      {entry.aliases.length > 0 && <p>Aliases: {entry.aliases.join(', ')}</p>}
      {entry.identification && <p>Identification: {entry.identification.status}{entry.identification.note ? ' · ' + entry.identification.note : ''}</p>}
      {entry.inventoryIds.length > 0 && <p className="hint">Identifies: {entry.inventoryIds.join(', ')}</p>}
      <table><thead><tr><th>Characteristic</th><th>Value</th><th>Status</th><th>Confidence</th><th>Observations</th></tr></thead><tbody>
        {Object.entries(entry.values).map(([key, value]) => <tr key={key}><td>{characteristicByKey.get(key)?.label ?? key}</td>
          <td>{value.curve ? value.curve.map((point) => point.x + ' kn: ' + point.y).join('; ') : show(value.value)} {value.unit ?? ''}</td>
          <td>{value.status}</td><td>{value.confidence ?? '—'}</td><td>{entry.observations.filter((item) => item.characteristic === key).length}</td></tr>)}
      </tbody></table>
      <details><summary>Observations and sources ({entry.observations.length})</summary><ul>
        {entry.observations.map((item) => <li key={item.id}>{characteristicByKey.get(item.characteristic)?.label ?? item.characteristic}: {show(item.value)} {item.unit ?? ''}
          {' '}({item.valueStatus}, {item.confidence}){item.conditions ? ' · ' + JSON.stringify(item.conditions) : ''}
          {item.applicableFrom ? ' · from ' + item.applicableFrom : ''}{item.note ? ' · ' + item.note : ''}
          {' '}<small>· {item.sourceIds.map((ref) => sources.get(item.datasetId + '|' + ref)?.citation ?? ref).join('; ')} · dataset {item.datasetId}</small></li>)}
      </ul></details>
    </section>}
    <details><summary>Import history ({catalog.history.length})</summary><ol className="shared-history">
      {[...catalog.history].reverse().map((item) => <li key={item.version}>
        <span><strong>v{item.version}</strong> · {item.title} <small>· {item.strategy} · {item.changes.length} value changes · {item.createdEntries.length} new entries ·
          {' '}{item.actor} · {item.at.slice(0, 16).replace('T', ' ')} UTC{item.reason ? ' · ' + item.reason : ''}{item.revertedAt ? ' · reverted' : ''}</small></span>
        {!item.revertedAt && item.strategy !== 'revert' && <button type="button" onClick={() => { setReverting(item.version); setReason(''); }}>Revert</button>}
        {reverting === item.version && <form className="shared-form" onSubmit={async (event) => {
          event.preventDefault();
          const result = revertImport(catalog, item.version, { actor: 'Local administrator', reason });
          await save(result.catalog, 'Reverted import v' + item.version + '.' + (result.blocked.length ? ' Kept: ' + result.blocked.join(' ') : ''));
          setReverting(undefined);
        }}><label>Reason<input required value={reason} onChange={(event) => setReason(event.target.value)} /></label>
          <button type="submit" className="danger">Revert import</button></form>}
      </li>)}
    </ol></details>
  </div>;
}

function ImportView({ catalog, save, done }: { catalog: Catalog; save: (next: Catalog, message: string) => Promise<void>; done: () => void }) {
  const [file, setFile] = useState<{ name: string; text: string }>();
  const [sources, setSources] = useState<string>();
  const [strategy, setStrategy] = useState<ImportStrategy>('upgrade');
  const [approve, setApprove] = useState(false);
  const [matches, setMatches] = useState<Record<string, string>>({});
  const [values, setValues] = useState<Record<string, 'keep' | 'replace'>>({});
  const [reason, setReason] = useState('');
  const [filter, setFilter] = useState<'All' | 'Needs decision' | 'Changes'>('Needs decision');
  const [page, setPage] = useState(0);
  const validated = useMemo<ValidatedDataset | undefined>(() => {
    if (!file) return undefined;
    try { return readResearchFile(file.name, file.text, sources); }
    catch (failure) { return { entries: [], issues: [{ level: 'error', path: '', message: failure instanceof Error ? failure.message : String(failure) }] }; }
  }, [file, sources]);
  const decisions: ImportDecisions = { strategy, approveOverwrite: approve, matches, values };
  const plan = useMemo(() => validated && planImport(catalog, validated, decisions), [catalog, validated, strategy, approve, matches, values]);
  const shown = plan?.entries.filter((entry) => filter === 'All' || (filter === 'Changes'
    ? entry.values.some((value) => value.action === 'Add' || value.action === 'Replace') || entry.state === 'New'
    : entry.state === 'Ambiguous' || entry.values.some((value) => value.action === 'Conflict' || value.disagreement))) ?? [];
  return <div className="catalog-import">
    <p className="hint">Datasets use the <code>pacific-atlas-research</code> format (JSON, or CSV observation rows with an optional source table). See docs/research/RESEARCH_SPECIFICATION.md.</p>
    <div className="mil-form-grid">
      <label>Research dataset<input type="file" accept=".json,.csv,application/json,text/csv" onChange={async (event) => {
        const chosen = event.target.files?.[0];
        if (chosen) { setFile({ name: chosen.name, text: await chosen.text() }); setMatches({}); setValues({}); setPage(0); }
      }} /></label>
      <label>Source table (CSV, optional)<input type="file" accept=".csv,text/csv" onChange={async (event) => {
        const chosen = event.target.files?.[0];
        setSources(chosen ? await chosen.text() : undefined);
      }} /></label>
      <label>Conflict strategy<select value={strategy} onChange={(event) => setStrategy(event.target.value as ImportStrategy)}>
        {(Object.keys(importStrategies) as ImportStrategy[]).map((item) => <option key={item} value={item}>{item}</option>)}</select></label>
    </div>
    <p className="hint">{importStrategies[strategy]}</p>
    <label className="check"><input type="checkbox" checked={approve} onChange={(event) => setApprove(event.target.checked)} />
      {' '}Approve replacing existing reported or estimated values where I chose replace (or with the overwrite strategy)</label>
    {validated && validated.issues.length > 0 && <details open={validated.issues.some((item) => item.level === 'error')}>
      <summary>{validated.issues.filter((item) => item.level === 'error').length} errors · {validated.issues.filter((item) => item.level === 'warning').length} warnings</summary>
      <ul className="issues">{validated.issues.slice(0, 200).map((item, i) => <li key={i} className={item.level}>{item.level}: {item.path} {item.message}</li>)}</ul>
    </details>}
    {plan && <>
      <p role="status">Dataset <code>{plan.datasetId}</code> · {plan.entries.length} entries: {plan.counts.new} new, {plan.counts.matched} matched,
        {' '}{plan.counts.ambiguous} ambiguous · values: {plan.counts.add} added, {plan.counts.replace} replaced, {plan.counts.conflict} conflicts kept,
        {' '}{plan.counts.unchanged} unchanged · {plan.counts.observations} observations preserved</p>
      {plan.warnings.map((item) => <p key={item} className="hint">{item}</p>)}
      <label>Show<select value={filter} onChange={(event) => { setFilter(event.target.value as typeof filter); setPage(0); }}>
        <option>Needs decision</option><option>Changes</option><option>All</option></select></label>
      <ul className="catalog-plan">{shown.slice(page * pageSize, (page + 1) * pageSize).map((entry) => <li key={entry.incomingId}>
        <strong>{entry.name}</strong> <code>{entry.incomingId}</code> · {entry.state}{entry.targetId && entry.targetId !== entry.incomingId ? ' → ' + entry.targetId : ''}
        {entry.warnings.map((item) => <p key={item} className="hint">{item}</p>)}
        {(entry.state === 'Ambiguous' || matches[entry.incomingId]) && <label>Match {entry.name}<select value={matches[entry.incomingId] ?? ''}
          onChange={(event) => setMatches({ ...matches, [entry.incomingId]: event.target.value })}>
          <option value="">Unresolved</option><option value="new">Create a separate entry</option>
          {entry.candidates.map((item) => <option key={item.id} value={item.id}>Merge into {item.name} ({item.reason})</option>)}
        </select></label>}
        <table><tbody>{entry.values.filter((value) => value.action !== 'Unchanged').map((value) => {
          const key = (entry.targetId ?? entry.incomingId) + '|' + value.key;
          return <tr key={value.key} className={value.action === 'Conflict' ? 'conflict' : undefined}>
            <td>{characteristicByKey.get(value.key)?.label ?? value.key}</td><td>{value.action}</td>
            <td>{value.before ? show(value.before.curve ?? value.before.value) + ' (' + value.before.status + ')' : '—'}</td>
            <td>→ {value.after ? show(value.after.curve ?? value.after.value) + ' ' + (value.after.unit ?? '') + ' (' + value.after.status + ')' : '—'}</td>
            <td>{value.reason}</td>
            <td>{value.before && value.after && !['Add', 'Unchanged', 'Evidence'].includes(value.action) && <select aria-label={'Decision for ' + value.key}
              value={values[key] ?? ''} onChange={(event) => setValues({ ...values, [key]: event.target.value as 'keep' | 'replace' })}>
              <option value="">Strategy default</option><option value="keep">Keep existing</option><option value="replace">Replace</option></select>}</td>
          </tr>;
        })}</tbody></table>
      </li>)}</ul>
      <Pager page={page} total={shown.length} setPage={setPage} />
      <label>Reason<input value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Recorded in the catalog history" /></label>
      <div className="actions"><button type="button" className="primary" disabled={!plan.committable} onClick={async () => {
        const next = commitImport(catalog, validated!, decisions, { actor: 'Local administrator', reason: reason || undefined });
        await save(next, 'Imported ' + plan.datasetId + ' as catalog version ' + next.version + '.');
        setFile(undefined); done();
      }}>Commit import as version {catalog.version + 1}</button>
        {!plan.committable && <span className="hint">{plan.errors.length ? 'Fix the dataset errors first.' : 'Resolve ambiguous matches first.'}</span>}</div>
    </>}
  </div>;
}

function ApplyView({ catalog, scenario, apply }: { catalog: Catalog; scenario: Scenario; apply: (options: ApplyOptions & { reason?: string }) => Promise<void> }) {
  const [type, setType] = useState('');
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [links, setLinks] = useState<Record<string, string>>({});
  const [linkRecord, setLinkRecord] = useState('');
  const [linkEntry, setLinkEntry] = useState('');
  const [replace, setReplace] = useState(false);
  const [reason, setReason] = useState('');
  const [preview, setPreview] = useState<ReturnType<typeof planCatalogApplication>>();
  const [busy, setBusy] = useState(false);
  const candidates = catalog.entries.filter((entry) => targetOf[entry.entityType] && (!type || entry.entityType === type));
  const options = (): ApplyOptions => ({ entryIds: chosen.size ? [...chosen] : candidates.map((entry) => entry.id), links, replaceScenarioValues: replace });
  const templates = scenario.military.records.filter((record) => Object.values(targetOf).includes(record.kind) || record.kind === 'installation');
  const linkEntryType = catalog.entries.find((entry) => entry.id === linkEntry)?.entityType;
  useEffect(() => setPreview(undefined), [catalog, scenario, type, chosen, links, replace]);
  return <div className="catalog-apply">
    <p className="hint">Templates receive catalog values through explicit links or the inventory references in the research data, never through similar names.
      Provisional gameplay values are replaced; values the scenario changed after an earlier application are kept unless you choose otherwise.
      Quantities, readiness, damage, inventories, organization and positions are never changed.</p>
    <div className="mil-form-grid">
      <label>Entity type<select value={type} onChange={(event) => { setType(event.target.value); setChosen(new Set()); }}>
        <option value="">All applicable types</option>{catalogEntityTypes.filter((item) => targetOf[item]).map((item) => <option key={item} value={item}>{entityTypeLabels[item]}</option>)}</select></label>
      <label className="check"><input type="checkbox" checked={replace} onChange={(event) => setReplace(event.target.checked)} /> Also replace scenario-specific values</label>
    </div>
    <details><summary>Entries ({chosen.size ? chosen.size + ' selected' : 'all ' + candidates.length})</summary>
      <ul className="catalog-list">{candidates.slice(0, 500).map((entry) => <li key={entry.id}><label><input type="checkbox" checked={chosen.has(entry.id)} onChange={(event) => {
        const next = new Set(chosen);
        if (event.target.checked) next.add(entry.id); else next.delete(entry.id);
        setChosen(next);
      }} /> {entry.name} <small><code>{entry.id}</code></small></label></li>)}</ul>
    </details>
    <details><summary>Link a scenario template to an entry ({Object.keys(links).length})</summary>
      <div className="mil-form-grid">
        <label>Catalog entry<select value={linkEntry} onChange={(event) => { setLinkEntry(event.target.value); setLinkRecord(''); }}>
          <option value="">Choose…</option>{catalog.entries.filter((entry) => targetOf[entry.entityType]).map((entry) => <option key={entry.id} value={entry.id}>{entry.name} · {entry.id}</option>)}</select></label>
        <label>Scenario record<select value={linkRecord} onChange={(event) => setLinkRecord(event.target.value)}>
          <option value="">Choose…</option>{templates.filter((record) => !linkEntryType || record.kind === targetOf[linkEntryType] || (linkEntryType === 'installation' && record.kind === 'installation'))
            .map((record) => <option key={record.id} value={record.id}>{record.name} · {recordLabels[record.kind]}{linkOf(record) ? ' · linked to ' + linkOf(record)!.entryId : ''}</option>)}</select></label>
        <button type="button" disabled={!linkRecord || !linkEntry} onClick={() => setLinks({ ...links, [linkRecord]: linkEntry })}>Add link</button>
      </div>
      <ul>{Object.entries(links).map(([record, entry]) => <li key={record}>{scenario.military.records.find((item) => item.id === record)?.name ?? record} → {entry}
        {' '}<button type="button" onClick={() => { const next = { ...links }; delete next[record]; setLinks(next); }}>Remove</button></li>)}</ul>
    </details>
    <div className="actions"><button type="button" onClick={() => setPreview(planCatalogApplication(scenario, catalog, options()))}>Preview</button></div>
    {preview && <section aria-label="Catalog application preview">
      <p role="status">{preview.targets.length} templates · {Object.entries(preview.counts).filter(([, n]) => n).map(([action, n]) => n + ' ' + action.toLowerCase()).join(' · ') || 'no values'}
        {' '}· {preview.affectedUnits} affected units · {preview.operations.length} operations to review</p>
      {preview.operations.length > 0 && <details open><summary>Operations flagged for review</summary><ul>
        {preview.operations.map((item) => <li key={item.id}>{item.type}: {item.name} ({item.status}) · {item.reason}</li>)}</ul></details>}
      {preview.unlinked.length > 0 && <details><summary>Entries without a scenario target ({preview.unlinked.length})</summary><ul>
        {preview.unlinked.slice(0, 300).map((item) => <li key={item.entryId}>{item.name} <code>{item.entryId}</code> · {item.reason}</li>)}</ul></details>}
      <ul className="catalog-plan">{preview.targets.slice(0, 300).map((target) => <li key={target.recordId + target.entryId}>
        <strong>{target.name}</strong> {target.created ? '(new ship class)' : ''} ← <code>{target.entryId}</code> · {target.affectedUnits.length} units
        {target.assignShips && <> · assigns {target.assignShips.length} unclassified ships</>}
        <table><tbody>{target.changes.filter((change) => change.action !== 'Unchanged').map((change) => <tr key={change.key}>
          <td>{characteristicByKey.get(change.key)?.label ?? change.key}</td><td>{change.action}</td><td>{show(change.before)}</td><td>→ {show(change.after)}</td><td>{change.status}{change.note && <span className="hint"> · {change.note}</span>}</td></tr>)}</tbody></table>
      </li>)}</ul>
      <label>Reason<input value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Recorded in the event journal" /></label>
      <div className="actions"><button type="button" className="primary" disabled={busy || !preview.targets.length} onClick={async () => {
        setBusy(true);
        try { await apply({ ...options(), reason: reason || undefined }); setPreview(undefined); } finally { setBusy(false); }
      }}>Apply catalog version {catalog.version}</button></div>
    </section>}
  </div>;
}

const stateClass = (state: CompletenessState) => 'state-' + state.toLowerCase();
function CompletenessView({ scenario, openRecord, openImport }: { scenario: Scenario; openRecord?: (id: string) => void; openImport: () => void }) {
  const rows = useMemo(() => scenarioCompleteness(scenario), [scenario]);
  const summary = useMemo(() => completenessSummary(rows), [rows]);
  const [faction, setFaction] = useState('');
  const [kind, setKind] = useState('');
  const [template, setTemplate] = useState('');
  const [use, setUse] = useState('');
  const [state, setState] = useState<CompletenessState | ''>('Blocked');
  const [missing, setMissing] = useState('');
  const [page, setPage] = useState(0);
  const byId = useMemo(() => new Map(scenario.military.records.map((item) => [item.id, item])), [scenario]);
  const factions = scenario.military.records.filter((item) => item.kind === 'faction');
  const templateIds = useMemo(() => [...new Set(rows.flatMap((row) => row.templateIds))].sort((a, b) => (byId.get(a)?.name ?? a).localeCompare(byId.get(b)?.name ?? b)), [rows, byId]);
  const term = missing.trim().toLowerCase();
  const shown = rows.filter((row) => (!faction || row.factionId === faction) && (!kind || row.kind === kind) && (!template || row.templateIds.includes(template)) &&
    row.checks.some((check) => (!use || check.use === use) && (!state || check.state === state) && (!term || check.missing.some((item) => item.toLowerCase().includes(term)))));
  return <div className="completeness">
    <p className="hint">What must be configured before a campaign runs. Blocked operations cannot execute; Unknown means the aspect (for example consumption) is not simulated; Provisional values are gameplay values awaiting research.</p>
    <table className="completeness-summary"><thead><tr><th>Use</th>{completenessStates.map((item) => <th key={item}>{item}</th>)}</tr></thead><tbody>
      {simulationUses.filter((item) => summary[item]).map((item) => <tr key={item}><th>{item}</th>{completenessStates.map((value) =>
        <td key={value}><button type="button" className={stateClass(value)} onClick={() => { setUse(item); setState(value); setPage(0); }}>{summary[item]![value]}</button></td>)}</tr>)}
    </tbody></table>
    <div className="mil-form-grid">
      <label>Faction<select value={faction} onChange={(event) => { setFaction(event.target.value); setPage(0); }}><option value="">All factions</option>
        {factions.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      <label>Entity type<select value={kind} onChange={(event) => { setKind(event.target.value); setPage(0); }}><option value="">All types</option>
        {['ground', 'naval', 'ship', 'air', 'installation'].map((item) => <option key={item} value={item}>{recordLabels[item as 'ground']}</option>)}</select></label>
      <label>Template<select value={template} onChange={(event) => { setTemplate(event.target.value); setPage(0); }}><option value="">All templates</option>
        {templateIds.map((id) => <option key={id} value={id}>{byId.get(id)?.name ?? id}</option>)}</select></label>
      <label>Use<select value={use} onChange={(event) => { setUse(event.target.value); setPage(0); }}><option value="">All uses</option>
        {simulationUses.map((item) => <option key={item}>{item}</option>)}</select></label>
      <label>State<select value={state} onChange={(event) => { setState(event.target.value as CompletenessState | ''); setPage(0); }}><option value="">Any state</option>
        {completenessStates.map((item) => <option key={item}>{item}</option>)}</select></label>
      <label>Missing characteristic<input type="search" value={missing} onChange={(event) => { setMissing(event.target.value); setPage(0); }} placeholder="e.g. maximum speed" /></label>
    </div>
    <p role="status">{shown.length} of {rows.length} units · <button type="button" onClick={openImport}>Import research data</button></p>
    <ul className="completeness-rows">{shown.slice(page * pageSize, (page + 1) * pageSize).map((row) => <li key={row.recordId}>
      <span><strong>{row.name}</strong> <small>{recordLabels[row.kind]} · {byId.get(row.factionId ?? '')?.name ?? 'No faction'}</small></span>
      {openRecord && <button type="button" onClick={() => openRecord(row.recordId)}>Open</button>}
      {openRecord && row.templateIds.slice(0, 3).map((id) => <button type="button" key={id} onClick={() => openRecord(id)}>Template: {byId.get(id)?.name ?? id}</button>)}
      <ul>{row.checks.filter((check) => (!use || check.use === use)).map((check) => <li key={check.use}><span className={stateClass(check.state)}>{check.state}</span> {check.use}
        {check.missing.length > 0 && <small> · missing: {check.missing.slice(0, 6).join(', ')}{check.missing.length > 6 ? '…' : ''}</small>}
        {check.provisional.length > 0 && <small> · provisional: {check.provisional.slice(0, 4).join(', ')}{check.provisional.length > 4 ? '…' : ''}</small>}</li>)}</ul>
    </li>)}</ul>
    <Pager page={page} total={shown.length} setPage={setPage} />
  </div>;
}

function Pager({ page, total, setPage }: { page: number; total: number; setPage: (page: number) => void }) {
  const last = Math.max(0, Math.ceil(total / pageSize) - 1);
  if (!last) return null;
  return <div className="pager"><button type="button" disabled={!page} onClick={() => setPage(page - 1)}>Previous</button>
    <span>Page {page + 1} of {last + 1}</span><button type="button" disabled={page >= last} onClick={() => setPage(page + 1)}>Next</button></div>;
}
