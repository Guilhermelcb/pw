import React, { useState } from 'react';
import type { GeoJSONSource, Map as GLMap } from 'maplibre-gl';
import type { FeatureCollection } from 'geojson';
import type { Scenario } from '../../../../packages/domain/model.js';
import { metresBetween } from '../../../../packages/domain/movement/geometry.js';
import { crossingMetadata, crossingState, type Structure } from '../../../../packages/domain/movement/crossings.js';
import { crossingTypes, infrastructureConditions, type CrossingType } from '../../../../packages/domain/movement/characteristics.js';
import { registerCrossing } from '../store.js';
import { ConditionPanel } from './panels.js';

export const crossingMapLayer = 'crossing:locations';

export function drawCrossings(map: GLMap, s: Scenario, structures: Structure[]) {
  const id = 'crossing-locations';
  const unique = new Map(structures.map((item) => [item.id, item]));
  const data: FeatureCollection = { type: 'FeatureCollection', features: [...unique.values()].map((item) => {
    const state = crossingState(s, item, s.campaignDate);
    return { type: 'Feature', id: item.id, geometry: { type: 'Point', coordinates: item.point },
      properties: { crossingId: item.id, color: state.status === 'Impassable' ? '#f27771' : state.condition === 'Damaged' ||
        state.condition === 'Restricted' || state.status === 'Unknown' ? '#f4c271' :
          ['ford', 'ferry'].includes(state.crossing) ? '#7fbcfb' : '#6de0bd',
      stroke: item.classification === 'Inferred' ? '#202a2e' : '#f4eacf' } };
  }) };
  const source = map.getSource<GeoJSONSource>(id);
  if (source) source.setData(data);
  else if (data.features.length) map.addSource(id, { type: 'geojson', data });
  else return;
  if (!map.getLayer(crossingMapLayer)) map.addLayer({ id: crossingMapLayer, source: id, type: 'circle', minzoom: 8,
    paint: { 'circle-radius': 6, 'circle-color': ['get', 'color'], 'circle-stroke-color': ['get', 'stroke'], 'circle-stroke-width': 2 } });
}

export function CrossingsPanel({ s, structures, selected, select, discover, busy, status }: {
  s: Scenario; structures: Structure[]; selected?: Structure; select: (item: Structure) => void; discover: () => void; busy: boolean; status: string;
}) {
  const [query, setQuery] = useState(''), [kind, setKind] = useState(''), [condition, setCondition] = useState('');
  const names = new Map(s.features.map((item) => [item.id, item.name]));
  const found = structures.filter((item) => (!kind || item.kind === kind) &&
    (!condition || crossingState(s, item, s.campaignDate).condition === condition) &&
    [item.name, item.waterName, names.get(item.binding.transportId)].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  const unique = [...new Map(found.map((item) => [item.id, item])).values()];
  return <details open={selected ? true : undefined} className="reference-controls">
    <summary>Infrastructure crossings</summary>
    <button type="button" disabled={busy} onClick={discover}>{busy ? 'Discovering crossings…' : 'Discover crossings in map view'}</button>
    {status && <p role="status">{status}</p>}
    <label>Search crossings<input value={query} onChange={(event) => setQuery(event.target.value)} /></label>
    <label>Transportation filter<select value={kind} onChange={(event) => setKind(event.target.value)}>
      <option value="">All transportation</option><option>Roads</option><option>Railways</option>
    </select></label>
    <label>Condition filter<select value={condition} onChange={(event) => setCondition(event.target.value)}>
      <option value="">All conditions</option>{infrastructureConditions.map((value) => <option key={value}>{value}</option>)}
    </select></label>
    {selected && <CrossingDetails key={selected.id} s={s} structure={selected} structures={structures} />}
    {unique.slice(0, 100).map((item) => <button key={item.id} type="button" className="entry" onClick={() => select(item)}>
      {item.name} · {item.classification} · {crossingState(s, item, s.campaignDate).condition}
    </button>)}
    {unique.length > 100 && <p>Showing 100 of {unique.length}. Search or zoom in to narrow the results.</p>}
  </details>;
}

function CrossingDetails({ s, structure, structures }: { s: Scenario; structure: Structure; structures: Structure[] }) {
  const feature = s.features.find((item) => item.id === structure.id);
  const metadata = crossingMetadata.safeParse(feature?.properties.crossingRecord);
  const state = crossingState(s, { ...structure, feature: feature ?? structure.feature }, s.campaignDate);
  const [kind, setKind] = useState<CrossingType>(state.crossing), [reason, setReason] = useState(''), [error, setError] = useState('');
  const [delay, setDelay] = useState(state.delaySeconds?.toString() ?? ''), [profiles, setProfiles] = useState(metadata.success ? metadata.data.permittedProfiles ?? [] : []);
  const [waterSpan, setWaterSpan] = useState(metadata.success ? metadata.data.waterSpanMetres?.toString() ?? '' : '');
  const [maximumLoad, setMaximumLoad] = useState(metadata.success ? metadata.data.maximumLoadTonnes?.toString() ?? '' : '');
  const [damagedLoad, setDamagedLoad] = useState(metadata.success ? metadata.data.damagedMaximumLoadTonnes?.toString() ?? '' : '');
  const [damagedDelay, setDamagedDelay] = useState(metadata.success ? metadata.data.damagedDelaySeconds?.toString() ?? '' : '');
  const [damagedProfiles, setDamagedProfiles] = useState(metadata.success ? metadata.data.damagedPermittedProfiles ?? [] : []);
  const [shared, setShared] = useState<string[]>([]);
  const names = new Map(s.features.map((item) => [item.id, item.name]));
  const bindings = metadata.success ? metadata.data.bindings : [structure.binding];
  const eligible = structures.filter((item) => !item.feature && item.id !== structure.id && item.binding.waterId === structure.binding.waterId &&
    metresBetween(item.point, structure.point) <= (s.mobility.rules.crossingMatchMetres ?? 25));
  const attempt = (action: () => void) => { try { action(); setError(''); } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); } };
  return <section aria-label="Crossing details">
    <h3>{feature?.name ?? structure.name}</h3>
    <p>{state.crossing} · {state.condition} · {metadata.success ? metadata.data.discovery : structure.classification}</p>
    <p>{structure.waterName} · {bindings.map((item) => names.get(item.transportId) ?? item.transportId).join(', ')}</p>
    <p>Source {structure.binding.source}</p>
    {structure.needsReview && <p className="error">Review the association with the current geometry.</p>}
    {!feature && <button type="button" onClick={() => attempt(() => { registerCrossing(structure); })}>Register crossing</button>}
    <details>
      <summary>Document crossing</summary>
      <label>Crossing type<select value={kind} onChange={(event) => setKind(event.target.value as CrossingType)}>
        {crossingTypes.map((value) => <option key={value}>{value}</option>)}
      </select></label>
      <label>Crossing delay (seconds)<input type="number" min="0" value={delay} onChange={(event) => setDelay(event.target.value)} /></label>
      <label>Permitted mobility profiles<select multiple value={profiles} onChange={(event) => setProfiles([...event.currentTarget.selectedOptions].map((option) => option.value))}>
        {s.mobility.profiles.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select></label>
      <label>Documented water span (m)<input type="number" min="1" value={waterSpan} onChange={(e) => setWaterSpan(e.target.value)} /></label>
      <label>Maximum individual load (t)<input type="number" min="0.01" step="any" value={maximumLoad} onChange={(e) => setMaximumLoad(e.target.value)} /></label>
      <details><summary>Restrictions while damaged</summary>
        <label>Damaged maximum individual load (t)<input type="number" min="0.01" step="any" value={damagedLoad} onChange={(e) => setDamagedLoad(e.target.value)} /></label>
        <label>Damaged crossing delay (seconds)<input type="number" min="0" value={damagedDelay} onChange={(e) => setDamagedDelay(e.target.value)} /></label>
        <label>Damaged permitted mobility profiles<select multiple value={damagedProfiles} onChange={(event) =>
          setDamagedProfiles([...event.currentTarget.selectedOptions].map((option) => option.value))}>
          {s.mobility.profiles.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>
      </details>
      {!!eligible.length && <label>Share explicitly with nearby transportation<select multiple value={shared} onChange={(event) =>
        setShared([...event.currentTarget.selectedOptions].map((option) => option.value))}>
        {eligible.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select></label>}
      <label>Crossing source or reason<textarea value={reason} onChange={(event) => setReason(event.target.value)} /></label>
      <button type="button" onClick={() => attempt(() => { registerCrossing(structure, { crossing: kind, reason, delaySeconds: delay ? Number(delay) : undefined,
        permittedProfiles: profiles, waterSpanMetres: waterSpan ? Number(waterSpan) : undefined, maximumLoadTonnes: maximumLoad ? Number(maximumLoad) : undefined,
        damagedMaximumLoadTonnes: damagedLoad ? Number(damagedLoad) : undefined, damagedDelaySeconds: damagedDelay ? Number(damagedDelay) : undefined,
        damagedPermittedProfiles: damagedProfiles.length ? damagedProfiles : undefined, shared: eligible.filter((item) => shared.includes(item.id)).map((item) => item.binding) }); })}>Save documented crossing</button>
    </details>
    {feature && <ConditionPanel s={s} feature={feature} />}
    {error && <p role="alert" className="error">{error}</p>}
  </section>;
}
