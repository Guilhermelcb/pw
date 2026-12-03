import React from 'react';
import type { BasemapMode, ReferencePreferences } from './basemap.js';

export function ReferenceControls({ prefs, update, active, notice, terrainNotice, showLand, setLand, retry }: {
  prefs: ReferencePreferences;
  update: (patch: Partial<ReferencePreferences>) => void;
  active: BasemapMode;
  notice: string;
  terrainNotice: string;
  showLand: boolean;
  setLand: (value: boolean) => void;
  retry: () => void;
}) {
  return (
    <>
      <details className="reference-controls" open>
        <summary>Basemap</summary>
        <select aria-label="Basemap mode" value={prefs.mode} onChange={(event) => update({ mode: event.target.value as BasemapMode })}>
          <option value="historical">Historical campaign</option>
          <option value="modern">Modern reference</option>
          <option value="offline">Offline geography</option>
        </select>
        {notice && <small role="status">{notice}</small>}
        {active === 'offline' && prefs.mode !== 'offline' && notice.startsWith('Online basemap unavailable') && (
          <button type="button" onClick={retry}>Retry online basemap</button>
        )}
        {active !== 'offline' && <small>Modern source geography</small>}
        {active === 'offline' && (
          <label><input type="checkbox" checked={showLand} onChange={(event) => setLand(event.target.checked)} /> Physical geography</label>
        )}
        {active === 'modern' && (['roads', 'railways', 'settlements'] as const).map((key) => (
          <label key={key} className="modern-toggle">
            <input type="checkbox" checked={prefs[key]} onChange={(event) => update({ [key]: event.target.checked })} /> {key}
          </label>
        ))}
      </details>
      <details className="reference-controls" open={prefs.hillshade || undefined}>
        <summary>Topography</summary>
        <label><input type="checkbox" checked={prefs.hillshade} onChange={(event) => update({ hillshade: event.target.checked })} /> Hillshade</label>
        {prefs.hillshade && (
          <label>Relief intensity <input type="range" min="0" max="1" step="0.05" value={prefs.intensity}
            onChange={(event) => update({ intensity: Number(event.target.value) })} /></label>
        )}
        {terrainNotice && <small role="status">{terrainNotice}</small>}
      </details>
    </>
  );
}
