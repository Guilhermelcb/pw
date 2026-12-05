import React, { useState } from 'react';
import type { GameplaySummary } from '../../../../packages/domain/military/gameplay.js';

export type GameplayActions = {
  summary: GameplaySummary;
  apply: (input: unknown, options: { resetState: boolean; reason?: string }) => Promise<void> | void;
  remove: (options: { resetState: boolean; reason?: string }) => Promise<void> | void;
};

/**
 * Gameplay configuration: a replaceable package of provisional movement, aircraft, resource and airfield values.
 * Applying a new version replaces the previous package in place without touching source quantities; campaign state
 * (current inventories, availability, airfield condition) is kept unless the administrator resets it.
 */
export function GameplayPanel({ summary, apply, remove }: GameplayActions) {
  const [text, setText] = useState('');
  const [file, setFile] = useState('');
  const [resetState, setReset] = useState(false);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const run = async (action: () => Promise<void> | void, done: string) => {
    if (busy) return;
    setBusy(true); setError(''); setNotice('');
    try { await action(); setNotice(done); }
    catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
    finally { setBusy(false); }
  };
  return <section aria-label="Gameplay configuration" className="gameplay-panel">
    <h3>Gameplay configuration</h3>
    {summary.package ? <p><strong>{summary.package.id}</strong> version {summary.package.version} · {summary.templates} templates ·
      {' '}{summary.configured} configured records · {summary.profiles} mobility profiles · {summary.aircraftTypes} aircraft types with provisional values ·
      {' '}{summary.airfields} airfields</p> : <p>No gameplay package is applied. Source values only.</p>}
    <p className="hint">Packaged values are provisional game values, not historical data. Source quantities are never changed.</p>
    <label>Package file (JSON)<input type="file" accept="application/json,.json" onChange={async (event) => {
      const chosen = event.target.files?.[0];
      if (!chosen) return;
      setFile(chosen.name); setText(await chosen.text());
    }} /></label>
    <label className="check"><input type="checkbox" checked={resetState} onChange={(event) => setReset(event.target.checked)} />
      {' '}Reset campaign state (inventories, aircraft availability) to the package values</label>
    <label>Reason<input value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Recorded in the journal" /></label>
    <div className="actions">
      <button type="button" className="primary" disabled={busy || !text} onClick={() => void run(() => apply(JSON.parse(text), { resetState, reason: reason || undefined }),
        (summary.package ? 'Replaced the package with ' : 'Applied ') + file + '.')}>{summary.package ? 'Replace package' : 'Apply package'}</button>
      {summary.package && <button type="button" className="danger" disabled={busy} onClick={() => {
        if (window.confirm('Remove the gameplay package? Templates and profiles it created are removed; source records stay.'))
          void run(() => remove({ resetState, reason: reason || undefined }), 'Removed the gameplay package.');
      }}>Remove package</button>}
    </div>
    {notice && <p role="status">{notice}</p>}
    {error && <p role="alert" className="error">{error}</p>}
  </section>;
}
