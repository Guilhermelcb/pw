import React, { useMemo, useRef, useState } from 'react';
import { importRows, parseCsv, prepareMilitaryImport, type ImportStrategy } from '../../../../packages/domain/military/interchange.js';
import { entityKinds, militaryKinds, type Military, type RecordKind } from '../../../../packages/domain/military/schema.js';
import { byKind, commonFields, recordLabels, writePath, type Draft } from './fields.js';

export function MilitaryImport({ military, commit }: { military: Military; commit: (state: Military) => void }) {
  const [file, setFile] = useState<{ name: string; text: string }>();
  const [kind, setKind] = useState<RecordKind>('ground');
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [factor, setFactor] = useState<Record<string, string>>({});
  const [strategy, setStrategy] = useState('skip');
  const [message, setMessage] = useState('');
  const sequence = useRef(0);
  const source = useMemo(() => {
    if (!file) return {};
    try {
      return /\.csv$/i.test(file.name) ? { csv: parseCsv(file.text) } : { json: importRows(JSON.parse(file.text)) };
    } catch (error) { return { error: error instanceof Error ? error.message : String(error) }; }
  }, [file]);
  const located = entityKinds.some((entry) => entry === kind);
  const fields = useMemo(() => [
    { key: 'name', label: 'Name' }, { key: 'id', label: 'Stable ID' }, ...commonFields, ...byKind[kind],
    ...(located ? [{ key: 'longitude', label: 'Longitude (degrees)', type: 'number' as const },
      { key: 'latitude', label: 'Latitude (degrees)', type: 'number' as const }] : []),
  ], [kind, located]);
  const preview = useMemo(() => {
    try {
      let rows = source.json;
      if (source.csv) {
        const { columns, rows: csvRows } = source.csv;
        const selected = fields.map((field) => ({
          ...field, column: columns.indexOf(mapping[field.key] ?? columns.find((column) => column.toLowerCase() === field.key.toLowerCase()) ?? ''),
        }));
        if (selected[0].column < 0) throw Error('Map the Name column to preview records.');
        rows = csvRows.map((row) => {
          let draft: Draft = { kind };
          for (const field of selected) {
            const value = row[field.column]?.trim();
            if (!value) continue;
            let parsed: unknown = value;
            if (field.type === 'number') {
              const scale = Number(factor[field.key] || 1);
              if (!Number.isFinite(scale) || scale <= 0 || !Number.isFinite(Number(value))) throw Error('Invalid number or unit multiplier for ' + field.label + '.');
              parsed = Number(value) * scale;
            } else if (field.type === 'boolean') {
              if (!['yes', 'no', 'true', 'false'].includes(value.toLowerCase())) throw Error('Use Yes or No for ' + field.label + '.');
              parsed = /^(true|yes)$/i.test(value);
            } else if ('multiple' in field && field.multiple) parsed = value.split('|').map((part) => part.trim());
            draft = writePath(draft, field.key, parsed);
          }
          if (located) draft.position = { mode: 'independent', coordinates: [draft.longitude, draft.latitude] };
          return draft;
        });
      }
      const mode: ImportStrategy = strategy === 'skip' ? true : strategy === 'new' ? false : strategy as ImportStrategy;
      return rows ? { results: prepareMilitaryImport(military, rows, mode), names: rows.slice(0, 8).map((row) => String(row.name ?? 'Unnamed')) } : {};
    } catch (error) { return { error: error instanceof Error ? error.message : String(error) }; }
  }, [source, fields, mapping, located, kind, factor, military, strategy]);
  return <section className="mil-import">
    <label>Military data file <input type="file" accept=".csv,.json" onChange={async (event) => {
      const selected = event.target.files?.[0], run = ++sequence.current;
      setFile(undefined); setMessage(''); setMapping({}); setFactor({});
      if (!selected) return;
      try {
        const text = await selected.text();
        if (run === sequence.current) setFile({ name: selected.name, text });
      } catch { if (run === sequence.current) setMessage('Could not read the file.'); }
    }} /></label>
    {source.csv && <>
      <label>CSV record type <select value={kind} onChange={(event) => { setKind(event.target.value as RecordKind); setMapping({}); setFactor({}); }}>
        {militaryKinds.map((value) => <option key={value} value={value}>{recordLabels[value]}</option>)}
      </select></label>
      <details open><summary>Column mapping</summary><div className="mil-form-grid">{fields.map((entry) =>
        <div key={entry.key}><label>{entry.label}
          <select value={mapping[entry.key] ?? source.csv!.columns.find((column) => column.toLowerCase() === entry.key.toLowerCase()) ?? ''}
            onChange={(event) => setMapping({ ...mapping, [entry.key]: event.target.value })}>
            <option value="">Ignore</option>{source.csv!.columns.map((column) => <option key={column}>{column}</option>)}
          </select>
        </label>{entry.type === 'number' && <label>Multiplier for {entry.label}<input type="number" min="0" step="any"
          placeholder="1" value={factor[entry.key] ?? ''} onChange={(event) => setFactor({ ...factor, [entry.key]: event.target.value })} /></label>}</div>
      )}</div></details>
    </>}
    {file && <label>Import strategy<select aria-label="Import strategy" value={strategy} onChange={(event) => setStrategy(event.target.value)}>
      <option value="skip">Create new and skip matching records</option>
      <option value="new">Create new and reject matches</option>
      <option value="update-templates">Update matched templates</option>
      <option value="update-entities">Update matched entity records</option>
    </select></label>}
    {(source.error || preview.error) && <p className="error" role="alert">{source.error || preview.error}</p>}
    {preview.results && <>
      <p>{preview.results.count} records ready · {preview.results.skipped} skipped</p>
      {!!preview.results.updated && <p>{preview.results.created} created · {preview.results.updated} updated</p>}
      {!!preview.results.remapped.length && <details><summary>{preview.results.remapped.length} remapped references</summary>
        <ul>{preview.results.remapped.slice(0, 15).map(([from, to]) => <li key={from}>{from} → {to}</li>)}</ul></details>}
      <ul>{preview.names?.map((name, i) => <li key={i}>{name}</li>)}</ul>
      {preview.results.warnings.map((warning) => <p key={warning}>{warning}</p>)}
      <button type="button" className="primary" disabled={!preview.results.count} onClick={() => {
        try { commit(preview.results!.state); setMessage('Imported ' + preview.results!.count + ' records.'); setFile(undefined); }
        catch (error) { setMessage(error instanceof Error ? error.message : String(error)); }
      }}>Confirm import</button>
    </>}
    {message && <p role="status">{message}</p>}
  </section>;
}
