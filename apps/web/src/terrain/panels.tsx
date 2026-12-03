import React, { useEffect, useMemo, useState } from 'react';
import type { Feature, Layer, Scenario } from '../../../../packages/domain/model.js';
import type { Location } from '../../../../packages/domain/military/positions.js';
import { correctionSchema, evidenceKinds, surfaceClasses, terrainPropertyKeys, type CorrectionFields, type TerrainProperty } from '../../../../packages/domain/terrain/schema.js';
import { terrainClasses, terrainLabel } from '../../../../packages/domain/terrain/taxonomy.js';
import { correctionKey, overrideIndex, overrideLayers } from '../../../../packages/domain/terrain/overrides.js';
import { sampleTerrain } from '../../../../packages/domain/terrain/sampling.js';
import { applicableConditions, effectiveInfrastructure, infrastructureConditions } from '../../../../packages/domain/movement/characteristics.js';
import { editFeature, registerDataset, removeDataset, saveInfrastructureCondition } from '../store.js';
import type { TerrainEnvironment } from './environment.js';
import { terrainModes, type TerrainMode } from './map.js';

const pilotManifest = '/terrain/singapore-johor-pilot/manifest.json';
const explain = (failure: unknown) => failure instanceof Error ? failure.message : String(failure);
const units: Partial<Record<TerrainProperty, string>> = { elevationMeters: ' m', elevationMinMeters: ' m', elevationMaxMeters: ' m',
  slopeDegrees: '°', slopeMaxDegrees: '°', ruggedness: ' m' };
const labels: Record<TerrainProperty, string> = { surface: 'Surface', landFraction: 'Land fraction', landCover: 'Land cover', elevationMeters: 'Elevation',
  elevationMinMeters: 'Minimum elevation', elevationMaxMeters: 'Maximum elevation', slopeDegrees: 'Slope', slopeMaxDegrees: 'Maximum slope',
  ruggedness: 'Ruggedness', vegetationDensity: 'Vegetation density', wetness: 'Wetness', seasonalWater: 'Seasonal water', urbanFraction: 'Urban fraction' };
export function formatTerrain(key: TerrainProperty, value: unknown) {
  if (value === undefined) return 'Unknown';
  if (key === 'landCover') return Object.entries(value as Record<string, number>).sort((a, b) => b[1] - a[1])
    .map(([id, share]) => terrainLabel(id) + ' ' + Math.round(share * 100) + '%').join(', ');
  if (typeof value === 'number') return (Number.isInteger(value) ? String(value) : value.toFixed(2)) + (units[key] ?? '');
  return String(value);
}

/** Left-panel controls: registered datasets, analytical visualization and the terrain probe. */
export function TerrainPanel({ terrain, mode, setMode, probing, setProbing }: {
  terrain: TerrainEnvironment; mode: TerrainMode; setMode: (mode: TerrainMode) => void; probing: boolean; setProbing: (on: boolean) => void;
}) {
  const [error, setError] = useState('');
  return <details className="reference-controls terrain-panel">
    <summary>Analytical terrain</summary>
    <label>Analytical layer<select aria-label="Analytical layer" value={mode} onChange={(e) => setMode(e.target.value as TerrainMode)}>
      {terrainModes.map((item) => <option key={item}>{item}</option>)}
    </select></label>
    <button type="button" aria-pressed={probing} onClick={() => setProbing(!probing)}>{probing ? 'Stop terrain inspection' : 'Inspect terrain at a map point'}</button>
    <p className="hint">Analytical values come from registered datasets, not from the visual basemap.</p>
    {terrain.status.map((item) => <p key={item.id} className={item.state === 'Unavailable' ? 'error' : ''}>
      <strong>{item.name}</strong> · {item.state} · {item.evidence} · ~{item.resolutionMeters} m
      {item.detail && <><br />{item.detail}</>}
      {item.failed?.length ? <><br />Tiles failed: {item.failed.slice(0, 3).join('; ')}</> : null}
    </p>)}
    {terrain.status.length === 1 && <p>No regional analytical dataset is registered for this scenario. Results rely on coarse coastlines only.</p>}
    {terrain.status.slice(0, -1).map((item) => <button key={item.id} type="button" onClick={() => removeDataset(item.id)}>Unregister {item.name}</button>)}
    <button type="button" onClick={async () => {
      try {
        const response = await fetch(pilotManifest);
        if (!response.ok) throw Error('The pilot manifest is unavailable (' + response.status + ').');
        registerDataset(await response.json()); setError('');
      } catch (failure) { setError(explain(failure) + ' The standalone file cannot load tiles; use the local web build.'); }
    }}>Register Singapore and Johor pilot dataset</button>
    {error && <p className="error" role="alert">{error}</p>}
  </details>;
}

/** Raw dataset values, applied corrections and effective values at a point, with provenance. */
export function TerrainInspector({ s, terrain, point, close, locate }: {
  s: Scenario; terrain: TerrainEnvironment; point: Location; close: () => void; locate: (point: Location) => void;
}) {
  const [loaded, setLoaded] = useState(0);
  useEffect(() => {
    let live = true;
    terrain.ensure([point[0] - 0.01, point[1] - 0.01, point[0] + 0.01, point[1] + 0.01]).then(() => live && setLoaded((n) => n + 1));
    return () => { live = false; };
  }, [point[0], point[1], terrain.env]);
  const index = useMemo(() => overrideIndex(s.features, s.layers), [s.features, s.layers]);
  const sample = useMemo(() => sampleTerrain(point, { sources: terrain.env.sources, overrides: index, at: s.campaignDate }),
    [point[0], point[1], terrain.env, index, s.campaignDate, loaded]);
  const names = new Map(s.features.map((feature) => [feature.id, feature.name]));
  return <section className="terrain-inspector" aria-label="Terrain inspector">
    <span className="eyebrow">Analytical terrain</span>
    <h2>{point.map((v) => v.toFixed(5)).join(', ')}</h2>
    <p>Data {sample.completeness} · campaign date {s.campaignDate.slice(0, 10)}{sample.dominantLandCover ? ' · ' + terrainLabel(sample.dominantLandCover) : ''}</p>
    <div className="actions"><button onClick={() => locate(point)}>Locate</button><button onClick={close}>Close terrain inspector</button></div>
    <table className="terrain-table"><thead><tr><th>Property</th><th>Dataset</th><th>Effective</th><th>Source</th></tr></thead>
      <tbody>{terrainPropertyKeys.map((key) => {
        const source = sample.sources[key];
        const conflict = sample.conflicts.find((item) => item.property === key);
        return <tr key={key}><td>{labels[key]}</td><td>{formatTerrain(key, sample.raw[key])}</td><td>{formatTerrain(key, sample.effective[key])}</td>
          <td>{source ? (source.layer === 'dataset' ? source.sourceId : (source.layer === 'historical' ? 'Historical: ' : 'Campaign: ') + (names.get(source.sourceId) ?? source.sourceId))
            + ' · ' + source.evidence : '—'}{conflict && <><br /><span className="error">Conflict with {conflict.overrideIds.map((id) => names.get(id) ?? id).join(', ')}</span></>}</td></tr>;
      })}</tbody></table>
    <details><summary>Datasets ({sample.datasets.length})</summary>
      {sample.datasets.map((item) => <p key={item.id}>{item.id} · {item.covered ? 'covers this point' : 'no coverage or not loaded'} · {item.evidence} · ~{item.resolutionMeters} m</p>)}
    </details>
    <details open={!!sample.appliedOverrides.length}><summary>Applied corrections ({sample.appliedOverrides.length})</summary>
      {sample.appliedOverrides.map((id) => <p key={id}>{names.get(id) ?? id}</p>)}
    </details>
    {!!sample.missing.length && <p>Unknown: {sample.missing.map((key) => labels[key]).join(', ')}. Unknown values are never treated as zero.</p>}
  </section>;
}

const parseNumber = (value: string) => value === '' ? undefined : Number(value);
/** Correction fields of a polygon in a 'Terrain corrections' or 'Campaign terrain' layer, stored in feature properties. */
export function CorrectionForm({ feature, layer }: { feature: Feature; layer: Layer }) {
  const stored = feature.properties[correctionKey] as Partial<CorrectionFields> | undefined;
  const [draft, setDraft] = useState<Partial<CorrectionFields>>(stored ?? { terrain: {}, evidence: 'Unknown', priority: 0, enabled: true });
  const [error, setError] = useState('');
  useEffect(() => setDraft(stored ?? { terrain: {}, evidence: 'Unknown', priority: 0, enabled: true }), [feature.id, stored]);
  const terrain = draft.terrain ?? {};
  const setTerrain = (patch: Record<string, unknown>) => {
    const next: Record<string, unknown> = { ...terrain, ...patch };
    for (const key of Object.keys(next)) if (next[key] === undefined || Number.isNaN(next[key])) delete next[key];
    setDraft({ ...draft, terrain: next });
  };
  const layerType = overrideLayers[layer.kind as keyof typeof overrideLayers];
  const polygon = feature.geometry.type === 'Polygon' || feature.geometry.type === 'MultiPolygon';
  const number = (key: TerrainProperty, label: string, step = 'any') => <label key={key}>{label}
    <input type="number" step={step} value={(terrain as Record<string, number | undefined>)[key] ?? ''} onChange={(e) => setTerrain({ [key]: parseNumber(e.target.value) })} /></label>;
  return <details className="correction-form" open>
    <summary>{layerType === 'campaign' ? 'Campaign terrain change' : 'Historical terrain correction'}</summary>
    {!polygon && <p className="error">Terrain corrections apply to polygons only. This feature is ignored by analysis.</p>}
    <p className="hint">Only the properties set here override the dataset; unset properties keep dataset values.</p>
    <label>Dominant land cover<select aria-label="Dominant land cover" value={draft.dominantLandCover ?? ''} onChange={(e) => setDraft({ ...draft, dominantLandCover: (e.target.value || undefined) as CorrectionFields['dominantLandCover'] })}>
      <option value="">Not overridden</option>{terrainClasses.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
    </select></label>
    <label>Surface<select aria-label="Corrected surface" value={terrain.surface ?? ''} onChange={(e) => setTerrain({ surface: e.target.value || undefined })}>
      <option value="">Not overridden</option>{surfaceClasses.map((item) => <option key={item}>{item}</option>)}
    </select></label>
    {number('landFraction', 'Land fraction (0–1)')}{number('wetness', 'Wetness (0–1)')}{number('seasonalWater', 'Seasonal water (0–1)')}
    {number('vegetationDensity', 'Vegetation density (0–1)')}{number('urbanFraction', 'Urban fraction (0–1)')}
    {number('elevationMeters', 'Elevation (m)')}{number('slopeDegrees', 'Slope (°)')}
    <label>Effective from<input type="date" value={draft.effectiveFrom?.slice(0, 10) ?? ''} onChange={(e) => setDraft({ ...draft, effectiveFrom: e.target.value ? e.target.value + 'T00:00:00.000Z' : undefined })} /></label>
    <label>Effective until<input type="date" value={draft.effectiveUntil?.slice(0, 10) ?? ''} onChange={(e) => setDraft({ ...draft, effectiveUntil: e.target.value ? e.target.value + 'T00:00:00.000Z' : undefined })} /></label>
    <label>Priority<input type="number" step="1" value={draft.priority ?? 0} onChange={(e) => setDraft({ ...draft, priority: Math.trunc(Number(e.target.value) || 0) })} /></label>
    <label><input type="checkbox" checked={draft.enabled ?? true} onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })} /> Correction enabled</label>
    <label>Evidence<select aria-label="Correction evidence" value={draft.evidence ?? 'Unknown'} onChange={(e) => setDraft({ ...draft, evidence: e.target.value as CorrectionFields['evidence'] })}>
      {evidenceKinds.map((item) => <option key={item}>{item}</option>)}
    </select></label>
    <label>Source or citation<input value={draft.source ?? ''} onChange={(e) => setDraft({ ...draft, source: e.target.value || undefined })} /></label>
    <label>Correction notes<textarea value={draft.notes ?? ''} onChange={(e) => setDraft({ ...draft, notes: e.target.value || undefined })} /></label>
    <div className="actions">
      <button className="primary" onClick={() => {
        try {
          const fields = correctionSchema.parse({ ...draft, revision: crypto.randomUUID() });
          editFeature(feature.id, { properties: { ...feature.properties, [correctionKey]: fields } });
          setError('');
        } catch (failure) { setError(explain(failure)); }
      }}>Save terrain correction</button>
      {stored && <button onClick={() => {
        const rest = { ...feature.properties };
        delete rest[correctionKey];
        editFeature(feature.id, { properties: rest });
      }}>Remove correction fields</button>}
    </div>
    {error && <p className="error" role="alert">{error}</p>}
  </details>;
}

const infrastructureKinds = new Set(['Roads', 'Railways', 'Rivers']);
export const conditionLayer = (layer?: Layer) => !!layer && infrastructureKinds.has(layer.kind);
/** Campaign conditions of an infrastructure feature, kept separate from its historical characteristics. */
export function ConditionPanel({ s, feature }: { s: Scenario; feature: Feature }) {
  const [condition, setCondition] = useState<typeof infrastructureConditions[number]>('Closed');
  const [from, setFrom] = useState(s.campaignDate.slice(0, 10)), [until, setUntil] = useState(''), [reason, setReason] = useState('');
  const [crossing, setCrossing] = useState(''), [error, setError] = useState('');
  const state = effectiveInfrastructure(s, feature, s.campaignDate);
  const list = s.infrastructureConditions.filter((item) => item.featureId === feature.id);
  const active = new Set(applicableConditions(s.infrastructureConditions, feature.id, s.campaignDate).map((item) => item.id));
  return <details className="condition-panel">
    <summary>Campaign condition ({state.condition}{state.available ? '' : ', unavailable'})</summary>
    <p>On {s.campaignDate.slice(0, 10)}: {state.condition} · {state.available ? 'available' : 'unavailable'}{state.conditionSource ? ' · ' + state.conditionSource : ''}</p>
    {list.map((item) => <div key={item.id} className="route-point">
      <p><strong>{item.condition}</strong> from {item.effectiveFrom.slice(0, 10)}{item.effectiveUntil ? ' until ' + item.effectiveUntil.slice(0, 10) : ''}
        {active.has(item.id) ? ' · applies now' : ''}{item.enabled ? '' : ' · disabled'} · {item.reason}</p>
      <button onClick={() => { try { saveInfrastructureCondition({ ...item, enabled: !item.enabled }); } catch (failure) { setError(explain(failure)); } }}>
        {item.enabled ? 'Disable condition' : 'Enable condition'}</button>
    </div>)}
    <label>New condition<select aria-label="New condition" value={condition} onChange={(e) => setCondition(e.target.value as typeof condition)}>
      {infrastructureConditions.map((item) => <option key={item}>{item}</option>)}
    </select></label>
    <label>Crossing available<select aria-label="Crossing available" value={crossing} onChange={(e) => setCrossing(e.target.value)}>
      <option value="">Not specified</option><option value="true">Yes</option><option value="false">No</option>
    </select></label>
    <label>Condition effective from<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
    <label>Condition effective until<input type="date" value={until} onChange={(e) => setUntil(e.target.value)} /></label>
    <label>Condition reason<textarea value={reason} onChange={(e) => setReason(e.target.value)} /></label>
    <button onClick={() => {
      try {
        if (!from) throw Error('Choose the date the condition takes effect.');
        saveInfrastructureCondition({ featureId: feature.id, condition, reason, priority: 0, enabled: true,
          crossingAvailable: crossing === '' ? undefined : crossing === 'true',
          effectiveFrom: from + 'T00:00:00.000Z', effectiveUntil: until ? until + 'T00:00:00.000Z' : undefined });
        setReason(''); setError('');
      } catch (failure) { setError(explain(failure)); }
    }}>Record campaign condition</button>
    {error && <p className="error" role="alert">{error}</p>}
  </details>;
}
