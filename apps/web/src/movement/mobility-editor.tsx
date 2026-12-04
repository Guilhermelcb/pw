import React, { useState } from 'react';
import { groundSpeed } from '../../../../packages/domain/mobility/evaluate.js';
import { mobilityProfileSchema, profileStatuses, type Mobility, type MobilityProfile } from '../../../../packages/domain/mobility/schema.js';
import { terrainClasses } from '../../../../packages/domain/terrain/taxonomy.js';
import { updateMobility } from '../store.js';

const numeric = (value: string) => value.trim() === '' ? undefined : Number(value);
const labelled = (key: string) => terrainClasses.find((item) => item.id === key)?.label ?? key;
export function MobilityEditor({ mobility, saved }: { mobility: Mobility; saved: (mobility: Mobility) => void }) {
  const [selection, select] = useState('');
  const [draft, setDraft] = useState<MobilityProfile>();
  const [error, setError] = useState('');
  const [className, setClassName] = useState(''), [terrain, setTerrain] = useState(''), [slope, setSlope] = useState('');
  const patch = (values: Partial<MobilityProfile>) => setDraft((old) => old && ({ ...old, ...values }));
  const railway = (values: Partial<MobilityProfile['railway']>) => draft && patch({ railway: { ...draft.railway, ...values } });
  const result = draft && terrain ? groundSpeed(draft, { mode: 'off-road', domain: 'ground', completeness: 'partial',
    terrain: { surface: 'land', landCover: { [terrain]: 1 }, slopeDegrees: numeric(slope) } }) : undefined;
  const number = (label: string, value: number | undefined, change: (value?: number) => void) => <label>{label}
    <input type="number" min="0" step="any" value={value ?? ''} onChange={(event) => change(numeric(event.target.value))} /></label>;
  return <fieldset>
    <legend>Structured ground profile</legend>
    <label>Profile to edit<select aria-label="Profile to edit" value={selection} onChange={(event) => {
      const id = event.target.value;
      select(id); setError(''); setDraft(mobility.profiles.find((item) => item.id === id));
    }}>
      <option value="">Choose a profile</option>
      {draft && !mobility.profiles.some((item) => item.id === draft.id) && <option value={draft.id}>New profile</option>}
      {mobility.profiles.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
    </select></label>
    <button type="button" onClick={() => {
      const id = crypto.randomUUID();
      setDraft(mobilityProfileSchema.parse({ id, revision: id, name: 'Untitled profile', updatedAt: new Date().toISOString() }));
      select(id); setError('');
    }}>New mobility profile</button>
    {draft && <>
      <label>Profile name<input value={draft.name} onChange={(event) => patch({ name: event.target.value })} /></label>
      <label>Profile status<select aria-label="Profile status" value={draft.status} onChange={(event) => patch({ status: event.target.value as MobilityProfile['status'] })}>
        {profileStatuses.map((item) => <option key={item}>{item}</option>)}</select></label>
      {number('Off-road speed (m/h)', draft.offRoadMetersPerHour, (value) => patch({ offRoadMetersPerHour: value }))}
      {number('Road speed (m/h)', draft.roadMetersPerHour, (value) => patch({ roadMetersPerHour: value }))}
      {number('Maximum slope (°)', draft.maxSlopeDegrees, (value) => patch({ maxSlopeDegrees: value }))}
      {number('Duty fraction', draft.dutyCycle, (value) => patch({ dutyCycle: value }))}
      {number('Maximum individual crossing load (t)', draft.crossingLoadTonnes, (value) => patch({ crossingLoadTonnes: value }))}
      <label>River crossing policy<select aria-label="River crossing policy" value={draft.riverCrossing} onChange={(event) =>
        patch({ riverCrossing: event.target.value as MobilityProfile['riverCrossing'] })}>
        <option>Unknown</option><option>Bridge or documented crossing</option><option>Allowed</option>
      </select></label>
      <label><input type="checkbox" checked={draft.roadSlopeSensitive} onChange={(event) => patch({ roadSlopeSensitive: event.target.checked })} /> Apply slope modifiers on roads</label>
      <label><input type="checkbox" checked={draft.railway.eligible} onChange={(event) => railway({ eligible: event.target.checked })} /> Eligible for rail transport</label>
      {number('Rail speed (m/h)', draft.railway.metersPerHour, (value) => railway({ metersPerHour: value }))}
      {number('Rail loading (s)', draft.railway.loadingSeconds, (value) => railway({ loadingSeconds: value }))}
      {number('Rail unloading (s)', draft.railway.unloadingSeconds, (value) => railway({ unloadingSeconds: value }))}
      <details><summary>Modifiers</summary>
        {(['Damaged', 'Unknown'] as const).map((field) => <React.Fragment key={field}>
          {number(field + ' road condition factor', draft.roadConditionModifiers[field],
            (value) => patch({ roadConditionModifiers: { ...draft.roadConditionModifiers, [field]: value } }))}
        </React.Fragment>)}
        {Object.entries(draft.roadClassModifiers).map(([key, value]) => <React.Fragment key={key}>{number(key + ' road factor', value, (next) => {
          const modifiers = { ...draft.roadClassModifiers };
          if (next === undefined) delete modifiers[key]; else modifiers[key] = next;
          patch({ roadClassModifiers: modifiers });
        })}</React.Fragment>)}
        <label>New road class<input value={className} onChange={(event) => setClassName(event.target.value)} /></label>
        <button type="button" disabled={!className.trim()} onClick={() => {
          patch({ roadClassModifiers: { ...draft.roadClassModifiers, [className.trim()]: draft.roadClassModifiers[className.trim()] ?? 1 } });
          setClassName('');
        }}>Add road class factor</button>
        {draft.slopeModifiers.map((entry, i) => <div className="mil-form-grid" key={i}>
          {number('Slope threshold (°)', entry.maxDegrees, (value) => { if (value !== undefined)
            patch({ slopeModifiers: draft.slopeModifiers.map((item, j) => i === j ? { ...item, maxDegrees: value } : item) }); })}
          {number('Slope factor', entry.modifier, (value) => { if (value !== undefined)
            patch({ slopeModifiers: draft.slopeModifiers.map((item, j) => i === j ? { ...item, modifier: value } : item) }); })}
          <button type="button" onClick={() => patch({ slopeModifiers: draft.slopeModifiers.filter((_, j) => i !== j) })}>Remove slope row</button>
        </div>)}
        <button type="button" onClick={() => patch({ slopeModifiers: [...draft.slopeModifiers, { maxDegrees: 0, modifier: 1 }] })}>Add slope row</button>
        <label>Terrain class<select aria-label="Terrain class" value={terrain} onChange={(event) => setTerrain(event.target.value)}>
          <option value="">Choose land cover</option>{terrainClasses.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select></label>
        {terrain && <>
          {number(labelled(terrain) + ' factor', draft.terrainModifiers[terrain] ?? undefined, (value) => {
            const modifiers = { ...draft.terrainModifiers };
            if (value === undefined) delete modifiers[terrain]; else modifiers[terrain] = value;
            patch({ terrainModifiers: modifiers });
          })}
          <label><input type="checkbox" checked={draft.terrainModifiers[terrain] === null} onChange={(event) => {
            const modifiers = { ...draft.terrainModifiers };
            if (event.target.checked) modifiers[terrain] = null; else delete modifiers[terrain];
            patch({ terrainModifiers: modifiers });
          }} /> Impassable terrain class</label>
          {number('Preview slope (°)', numeric(slope), (value) => setSlope(value?.toString() ?? ''))}
          {result && <p>Profile preview · {result.status}{result.metersPerHour !== undefined ? ' · ' + result.metersPerHour.toFixed(1) + ' m/h' : ''}
            {result.reasons.length ? ' · ' + result.reasons.join(' ') : ''}</p>}
        </>}
      </details>
      <button type="button" onClick={() => {
        try {
          const profile = mobilityProfileSchema.parse({ ...draft, revision: crypto.randomUUID(), updatedAt: new Date().toISOString() });
          const profiles = mobility.profiles.some((item) => item.id === profile.id)
            ? mobility.profiles.map((item) => item.id === profile.id ? profile : item) : [...mobility.profiles, profile];
          const next = { ...mobility, profiles };
          updateMobility(next); saved(next); setError('');
        } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
      }}>Save mobility profile</button>
    </>}
    {error && <p role="alert" className="error">{error}</p>}
  </fieldset>;
}
