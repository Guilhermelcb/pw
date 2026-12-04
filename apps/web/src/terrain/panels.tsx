import React, { useEffect, useMemo, useState } from 'react';
import type { Feature, Layer, Scenario } from '../../../../packages/domain/model.js';
import type { Location } from '../../../../packages/domain/military/positions.js';
import { correctionSchema, evidenceKinds, surfaceClasses, terrainPropertyKeys, type CorrectionFields, type TerrainProperty } from '../../../../packages/domain/terrain/schema.js';
import { terrainClasses, terrainLabel } from '../../../../packages/domain/terrain/taxonomy.js';
import { correctionKey, overrideIndex, overrideLayers } from '../../../../packages/domain/terrain/overrides.js';
import { sampleTerrain } from '../../../../packages/domain/terrain/sampling.js';
import { applicableConditions, effectiveInfrastructure, infrastructureConditions } from '../../../../packages/domain/movement/characteristics.js';
import { editFeature, registerDataset, updateMobility, removeDataset, saveInfrastructureCondition } from '../store.js';
import type { Bounds } from '../../../../packages/terrain-data/provider.js';
import { bundledTerrainAsset, type TerrainEnvironment } from './environment.js';
import { terrainModes, type TerrainMode } from './map.js';

const detailedCoastManifest = '/terrain/singapore-johor-gshhg/manifest.json';
const pilotManifest = '/terrain/singapore-johor-pilot/manifest.json';
const luzonManifests = ['/terrain/luzon-surface/manifest.json', '/terrain/laguna-elevation/manifest.json', '/terrain/laguna-surface-water/manifest.json'];
async function loadManifest(url: string) {
  const bundled = bundledTerrainAsset(url);
  if (bundled !== undefined) return JSON.parse(bundled);
  const location = new URL(url, window.location.href);
  if (!['https:', 'http:'].includes(location.protocol))
    throw Error('Use an HTTP(S) manifest URL or open the editor through a local web server.');
  const response = await fetch(location);
  if (!response.ok) throw Error('Manifest request failed (HTTP ' + response.status + ').');
  const manifest = await response.json();
  if (typeof manifest.url === 'string' && !manifest.url.startsWith('/') && !/^https?:/i.test(manifest.url))
    manifest.url = decodeURI(new URL(manifest.url, location).href);
  return manifest;
}
const explain = (failure: unknown) => failure instanceof Error ? failure.message : String(failure);
const units: Partial<Record<TerrainProperty, string>> = { elevationMeters: ' m', elevationMinMeters: ' m', elevationMaxMeters: ' m',
  slopeDegrees: '°', slopeMaxDegrees: '°', ruggedness: ' m', vegetationHeightMeters: ' m' };
const labels: Record<TerrainProperty, string> = { surface: 'Surface', landFraction: 'Land fraction', landCover: 'Land cover', elevationMeters: 'Elevation',
  elevationMinMeters: 'Minimum elevation', elevationMaxMeters: 'Maximum elevation', slopeDegrees: 'Slope', slopeMaxDegrees: 'Maximum slope',
  ruggedness: 'Ruggedness', vegetationDensity: 'Vegetation density', vegetationHeightMeters: 'Vegetation height', permanentWater: 'Permanent water',
  waterOccurrence: 'Water occurrence', intermittentWater: 'Intermittent water', floodplain: 'Floodplain', wetness: 'Wetness', seasonalWater: 'Seasonal water', urbanFraction: 'Urban fraction' };
export function formatTerrain(key: TerrainProperty, value: unknown) {
  if (value === undefined) return 'Unknown';
  if (key === 'landCover') return Object.entries(value as Record<string, number>).sort((a, b) => b[1] - a[1])
    .map(([id, share]) => terrainLabel(id) + ' ' + Math.round(share * 100) + '%').join(', ');
  if (typeof value === 'number') return (Number.isInteger(value) ? String(value) : value.toFixed(2)) + (units[key] ?? '');
  return String(value);
}

/** Left-panel controls: registered datasets, analytical visualization and the terrain probe. */
export function TerrainPanel({ s, terrain, mode, setMode, probing, setProbing, fitBounds }: {
  s: Scenario; terrain: TerrainEnvironment; mode: TerrainMode; setMode: (mode: TerrainMode) => void; probing: boolean; setProbing: (on: boolean) => void; fitBounds: (bounds: Bounds) => void;
}) {
  const [error, setError] = useState(''), [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const register = async (urls: string[]) => {
    setError(''); setBusy(true);
    try {
      const items = await Promise.all(urls.map(loadManifest));
      for (const item of items) registerDataset(item);
    } catch (failure) { setError(explain(failure)); } finally { setBusy(false); }
  };
  return <details className="reference-controls terrain-panel">
    <summary>Analytical terrain</summary>
    <label>Analytical layer<select aria-label="Analytical layer" value={mode} onChange={(e) => setMode(e.target.value as TerrainMode)}>
      {terrainModes.map((item) => <option key={item}>{item}</option>)}
    </select></label>
    <button type="button" aria-pressed={probing} onClick={() => setProbing(!probing)}>{probing ? 'Stop terrain inspection' : 'Inspect terrain at a map point'}</button>
    <p className="hint">Analytical values come from registered datasets, not from the visual basemap.</p>
    {terrain.status.map((item, i) => <details key={item.id}>
      <summary>{item.name} · {item.state} · {item.evidence}</summary>
      <p>~{item.resolutionMeters} m · revision {item.manifest.revision}</p>
      <p>Bounds {item.manifest.bounds.join(', ')}</p>
      <p>{item.manifest.provides.length ? item.manifest.provides.map((key) => labels[key]).join(', ') : 'Vector hydrography'}</p>
      <p>{item.manifest.url ?? 'Bundled source'}</p>
      {item.manifest.sources.map((source, j) => <p key={j}>{source.name} · {source.license} · {source.attribution}</p>)}
      {item.cache && <p>Cache {item.cache.cached}/{item.cache.limit}</p>}
      {item.detail && <p className="error">{item.detail}</p>}
      {item.failed?.length ? <p className="error">{item.failed.slice(0, 3).join('; ')}</p> : null}
      {i < terrain.status.length - 1 && <div className="actions">
        <button type="button" onClick={() => { setMode('Dataset coverage'); fitBounds(item.manifest.bounds); }}>Locate coverage</button>
        <button type="button" onClick={() => registerDataset({ ...item.manifest, enabled: item.state === 'Disabled' })}>
          {item.state === 'Disabled' ? 'Enable analysis' : 'Disable analysis'}
        </button>
        <button type="button" onClick={() => removeDataset(item.id)}>Unregister {item.name}</button>
      </div>}
    </details>)}
    {terrain.status.length === 1 && <p>No regional analytical dataset registered. The coarse coastline is the available fallback.</p>}
    <label>Detailed modern coastline<select value={s.mobility.rules.detailedCoastTreatment ?? 'Block'} onChange={(event) => {
      try { updateMobility({ ...s.mobility, rules: { ...s.mobility.rules, detailedCoastTreatment: event.target.value } }); }
      catch (failure) { setError(explain(failure)); }
    }}><option value="Block">Block land intersections</option><option value="Review">Review land intersections</option></select></label>
    <button type="button" disabled={busy} onClick={() => register([detailedCoastManifest])}>Register detailed Singapore–Johor coastline</button>
    <button type="button" disabled={busy} onClick={() => register([pilotManifest])}>Register Singapore and Johor pilot dataset</button>
    <button type="button" disabled={busy} onClick={() => register(luzonManifests)}>Register Luzon pilot datasets</button>
    <label>Analytical manifest URL<input value={url} onChange={(event) => setUrl(event.target.value)} /></label>
    <button type="button" disabled={busy || !url.trim()} onClick={() => register([url.trim()])}>Register dataset manifest</button>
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
      {sample.datasets.map((item) => <p key={item.id}>{item.id} · {item.state ?? (item.covered ? 'available' : 'outside coverage')} · {item.evidence} · ~{item.resolutionMeters} m{item.missing?.length ? ' · missing: ' + item.missing.map((key) => labels[key]).join(', ') : ''}</p>)}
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
    {number('permanentWater', 'Permanent water (0–1)')}{number('intermittentWater', 'Intermittent water (0–1)')}
    {number('waterOccurrence', 'Water occurrence (0–1)')}{number('floodplain', 'Floodplain (0–1)')}{number('vegetationHeightMeters', 'Vegetation height (m)')}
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
    <label>Exclude modern hydrography IDs (comma-separated)<input defaultValue={draft.excludedHydrology?.join(', ') ?? ''}
      key={feature.id + ':' + stored?.revision} onBlur={(e) => setDraft({ ...draft,
        excludedHydrology: e.target.value.split(',').map((id) => id.trim()).filter(Boolean) })} /></label>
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

const infrastructureKinds = new Set(['Roads', 'Railways', 'Rivers', 'Crossings']);
export const conditionLayer = (layer?: Layer) => !!layer && infrastructureKinds.has(layer.kind);
/** Campaign conditions of an infrastructure feature, kept separate from its historical characteristics. */
export function ConditionPanel({ s, feature, readOnly, persist }: {
  s: Scenario; feature: Feature; readOnly?: boolean;
  persist?: (condition: Parameters<typeof saveInfrastructureCondition>[0], expected: string | null) => Promise<void>;
}) {
  const [condition, setCondition] = useState<typeof infrastructureConditions[number]>('Closed');
  const [from, setFrom] = useState(s.campaignDate.slice(0, 10)), [until, setUntil] = useState(''), [reason, setReason] = useState('');
  const [crossing, setCrossing] = useState(''), [error, setError] = useState('');
  const [fromTime, setFromTime] = useState('00:00'), [untilTime, setUntilTime] = useState('00:00');
  const [saving, setSaving] = useState(false);
  async function save(input: Parameters<typeof saveInfrastructureCondition>[0], expected: string | null) {
    if (saving || readOnly) return false;
    setError(''); setSaving(true);
    try {
      if (persist) await persist(input, expected);
      else saveInfrastructureCondition(input);
      return true;
    } catch (failure) {
      setError(explain(failure));
      return false;
    } finally { setSaving(false); }
  }
  const state = effectiveInfrastructure(s, feature, s.campaignDate);
  const list = s.infrastructureConditions.filter((item) => item.featureId === feature.id);
  const active = new Set(applicableConditions(s.infrastructureConditions, feature.id, s.campaignDate).map((item) => item.id));
  return <details className="condition-panel">
    <summary>Campaign condition ({state.condition}{state.available ? '' : ', unavailable'})</summary>
    <p>On {s.campaignDate.slice(0, 10)}: {state.condition} · {state.available ? 'available' : 'unavailable'}{state.conditionSource ? ' · ' + state.conditionSource : ''}</p>
    {list.map((item) => <div key={item.id} className="route-point">
      <p><strong>{item.condition}</strong> from {item.effectiveFrom.slice(0, 16).replace('T', ' ') + ' UTC'}{item.effectiveUntil ? ' until ' + item.effectiveUntil.slice(0, 16).replace('T', ' ') + ' UTC' : ''}
        {active.has(item.id) ? ' · applies now' : ''}{item.enabled ? '' : ' · disabled'} · {item.reason}</p>
      {!readOnly && <button disabled={saving} onClick={() => void save({ ...item, enabled: !item.enabled }, item.revision)}>
        {item.enabled ? 'Disable condition' : 'Enable condition'}</button>}
    </div>)}
    {!readOnly && <fieldset disabled={saving}>
    <label>New condition<select aria-label="New condition" value={condition} onChange={(e) => setCondition(e.target.value as typeof condition)}>
      {infrastructureConditions.map((item) => <option key={item}>{item}</option>)}
    </select></label>
    <label>Crossing available<select aria-label="Crossing available" value={crossing} onChange={(e) => setCrossing(e.target.value)}>
      <option value="">Not specified</option><option value="true">Yes</option><option value="false">No</option>
    </select></label>
    <label>Condition effective from<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
    <label>Condition effective from time (UTC)<input type="time" value={fromTime} onChange={(e) => setFromTime(e.target.value)} /></label>
    <label>Condition effective until<input type="date" value={until} onChange={(e) => setUntil(e.target.value)} /></label>
    <label>Condition effective until time (UTC)<input type="time" value={untilTime} onChange={(e) => setUntilTime(e.target.value)} /></label>
    <label>Condition reason<textarea value={reason} onChange={(e) => setReason(e.target.value)} /></label>
    <button type="button" onClick={async () => {
      if (!from) { setError('Choose the date the condition takes effect.'); return; }
      const saved = await save({ featureId: feature.id, condition, reason, priority: 0, enabled: true,
        crossingAvailable: crossing === '' ? undefined : crossing === 'true',
        effectiveFrom: from + 'T' + (fromTime || '00:00') + ':00.000Z',
        effectiveUntil: until ? until + 'T' + (untilTime || '00:00') + ':00.000Z' : undefined,
      }, null);
      if (saved) setReason('');
    }}>Record campaign condition</button>
    </fieldset>}
    {error && <p className="error" role="alert">{error}</p>}
  </details>;
}
