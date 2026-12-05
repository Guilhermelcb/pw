import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  kinds,
  newLayer,
  newScenario,
  parseScenario,
  geometry,
  type Feature,
  type Layer,
  type Scenario,
} from '../../../packages/domain/model.js';
import { inspectScenarioTopology, readGeoJSON, toGeoJSON } from '../../../packages/domain/gis.js';
import { movementSandbox } from '../../../packages/domain/movement/sandbox.js';
import { terrainSandbox } from '../../../packages/domain/movement/terrain-sandbox.js';
import { formationSandbox, militarySandbox } from '../../../packages/domain/military/sandbox.js';
import { campaignSandbox } from '../../../packages/domain/campaign/sandbox.js';
import { editFeatureProperties, featurePropertyEditor } from '../../../packages/domain/feature-properties.js';
import { sandbox } from '../../../packages/domain/sandbox.js';
import { change, editFeature, open, openBuiltIn, list, duplicate, importScenario, removeScenario } from './store.js';
import { japanScenario, japanScenarioId, playableJapanId, playableJapanScenario } from './builtin-scenarios.js';
const builtInScenarios: Record<string, { id: string; create: () => Scenario | Promise<Scenario> }> = {
  'Japan 1941': { id: japanScenarioId, create: japanScenario },
  'Japan 1941 · playable test (provisional values)': { id: playableJapanId, create: playableJapanScenario },
  'Fresh sandbox': { id: 'builtin-western-pacific', create: sandbox },
  'Military sandbox': { id: 'builtin-military', create: militarySandbox },
  'Formation sandbox': { id: 'builtin-formation', create: formationSandbox },
  'Movement sandbox': { id: 'builtin-movement', create: movementSandbox },
  'Terrain & Movement sandbox': { id: 'builtin-terrain-movement', create: terrainSandbox },
  'Campaign clocks sandbox': { id: 'builtin-campaign', create: campaignSandbox },
};
export type Screen = 'layers' | 'newLayer' | 'scenario' | 'import' | 'export' | 'feature';
type Props = {
  screen: Screen;
  s: Scenario;
  l?: Layer;
  f?: Feature;
  saveCamera: () => void;
  close: () => void;
  select: (id: string) => void;
  fit: (f: Feature[]) => void;
  warn: (message: string) => void;
};
export const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
export function download(name: string, data: unknown) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
  );
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.hidden = true;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
export function Dialog({ screen, s, l, f, saveCamera, close, select, fit, warn }: Props) {
  const ref = useRef<HTMLDialogElement>(null),
    fileSequence = useRef(0),
    [err, setErr] = useState(''),
    [saved, setSaved] = useState<Scenario[]>([]),
    [raw, setRaw] = useState<unknown>(),
    [file, setFile] = useState(''),
    [target, setTarget] = useState(l?.editable ? l.id : 'new'),
    [nameField, setNameField] = useState(''),
    [sourceField, setSourceField] = useState(''),
    [importKind, setImportKind] = useState<Layer['kind']>('Custom'),
    [kind, setKind] = useState<Layer['kind']>(screen === 'layers' && l ? l.kind : 'Custom'),
    [scope, setScope] = useState('scenario');
  useEffect(() => {
    ref.current?.showModal();
    if (screen === 'scenario')
      list()
        .then(setSaved)
        .catch((e) => setErr(message(e)));
  }, [screen]);
  const run = async (fn: () => void | Promise<void>) => {
    try {
      await fn();
    } catch (e) {
      setErr(message(e));
    }
  };
  const isScenario = !!raw && typeof raw === 'object' && 'schemaVersion' in raw;
  const importPreview = useMemo((): {
    preview?: ReturnType<typeof readGeoJSON>;
    scenario?: Scenario;
    parseError?: string;
    topologyWarnings?: string[];
  } => {
    if (raw === undefined) return {};
    try {
      if (isScenario) {
        const scenario = parseScenario(raw);
        return { scenario, topologyWarnings: inspectScenarioTopology(scenario) };
      }
      return { preview: readGeoJSON(raw, '', s.features.map((f) => f.id), nameField) };
    } catch (e) {
      return { parseError: message(e) };
    }
  }, [raw, isScenario, s.features, nameField]);
  const { preview, parseError } = importPreview;
  const title = {
    scenario: 'Scenario files',
    layers: 'Layer settings',
    newLayer: 'Add layer',
    import: 'Import data',
    export: 'Export data',
    feature: 'Edit feature',
  }[screen];
  const featureKind = l?.kind ?? 'Custom';
  const propertyEditor = screen === 'feature' && f
    ? featurePropertyEditor(featureKind, f.properties)
    : undefined;
  function layerForm(data: FormData) {
    const name = String(data.get('name')).trim();
    if (!name) throw Error('Enter a layer name.');
    const layer = screen === 'layers' && l ? structuredClone(l) : newLayer(name, kind);
    Object.assign(layer, {
      name,
      kind,
      color: String(data.get('color')),
      minZoom: Number(data.get('min')),
      maxZoom: Number(data.get('max')),
      source: String(data.get('source') ?? ''),
    });
    if (kind === 'Historical raster') {
      layer.editable = false;
      layer.raster = {
        url: String(data.get('url')),
        bounds: JSON.parse(String(data.get('bounds'))),
        description: String(data.get('description')),
        date: String(data.get('date')),
        attribution: layer.source,
        endDate: String(data.get('endDate') ?? '') || undefined,
        region: String(data.get('region') ?? '').trim() || undefined,
        scale: String(data.get('scale') ?? '').trim() || undefined,
        collection: String(data.get('collection') ?? '').trim() || undefined,
        sourceMinZoom: Number(data.get('sourceMin')),
        sourceMaxZoom: Number(data.get('sourceMax')),
      };
    }
    change((n) => {
      const i = n.layers.findIndex((it) => it.id === layer.id);
      if (i < 0 && layer.raster) n.layers.push(layer);
      else if (i < 0) n.layers.unshift(layer);
      else n.layers[i] = layer;
    });
    select(layer.id);
  }
  const submit = async (form: HTMLFormElement) => {
    const data = new FormData(form);
    if (screen === 'layers' || screen === 'newLayer') layerForm(data);
    if (screen === 'feature' && f) {
      const props = editFeatureProperties(featureKind, f.properties, String(data.get('props')), (key) =>
        String(data.get(`property:${key}`) ?? '')
      );
      const geometryText = String(data.get('geometry'));
      const color = String(data.get('color'));
      const warning = editFeature(f.id, {
        name: String(data.get('name')).trim(),
        ...(geometryText === JSON.stringify(f.geometry) ? {} : { geometry: geometry.parse(JSON.parse(geometryText)) }),
        properties: props,
        ...(color === (f.color ?? l?.color) ? {} : { color }),
      });
      if (warning) warn(warning);
    }
    if (screen === 'import') {
      if (isScenario) {
        const parsed = importPreview.scenario;
        if (!parsed) throw Error('Choose a valid scenario file.');
        if (!(await open(importScenario(parsed), true))) return;
      } else {
        if (!preview?.features.length)
          throw Error('Choose a file with at least one valid feature.');
        const newLayers: Layer[] = [];
        const originalLayers = new Map<string, Layer>();
        let defaultLayer = target === 'new'
          ? newLayer(String(data.get('layerName')).trim(), importKind)
          : s.layers.find((v) => v.id === target && v.editable);
        if (target === 'new' && defaultLayer) newLayers.push(defaultLayer);
        if (target === 'restore') {
          const usedIds = new Set(s.layers.map((layer) => layer.id));
          const present = new Set(preview.features.map((feature) => feature.layerId));
          for (const source of preview.sourceLayers.filter((layer) => present.has(layer.id))) {
            const layer = { ...newLayer(source.name, source.kind), source: source.source };
            if (!usedIds.has(source.id)) layer.id = source.id;
            usedIds.add(layer.id);
            originalLayers.set(source.id, layer);
            newLayers.push(layer);
          }
          if (preview.features.some((feature) => !originalLayers.has(feature.layerId))) {
            defaultLayer = newLayer('Imported geography');
            newLayers.push(defaultLayer);
          }
        }
        const items = preview.features.map((feature) => {
          const layer = originalLayers.get(feature.layerId) ?? defaultLayer;
          if (!layer) throw Error('Choose an editable layer.');
          const source = sourceField && Object.hasOwn(feature.properties, sourceField) ? feature.properties[sourceField] : undefined;
          const properties = typeof source === 'string' && source && !Object.hasOwn(feature.properties, 'source')
            ? { ...feature.properties, source } : feature.properties;
          return { ...feature, layerId: layer.id, properties };
        });
        change((n) => {
          if (newLayers.length) n.layers.unshift(...newLayers);
          else if (defaultLayer) n.layers.find((x) => x.id === defaultLayer.id)!.visible = true;
          n.features.push(...items);
        });
        select(items[0].layerId);
        fit(items);
      }
    }
    if (screen === 'export') {
      const items =
        scope === 'feature' && f
          ? [f]
          : scope === 'layer'
          ? s.features.filter((x) => x.layerId === l?.id)
          : s.features.filter((x) => s.layers.some((y) => y.editable && y.id === x.layerId));
      const portable = scope === 'scenario' || scope === 'scenario-no-journal';
      download(
        (scope === 'layer' ? l?.name : scope === 'feature' ? f?.name : s.name) +
          (portable ? '.pw4.json' : '.geojson'),
        portable ? (scope === 'scenario-no-journal' ? { ...s, journal: [] } : s) : toGeoJSON(items, scope === 'atlas' ? s.layers : undefined)
      );
    }
    if (screen === 'scenario') {
      const name = String(data.get('name')).trim();
      if (!name) throw Error('Enter a scenario name.');
      change((n) => {
        n.name = name;
        n.description = String(data.get('description'));
      });
    }
    close();
  };
  return (
    <dialog ref={ref} onCancel={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void run(() => submit(e.currentTarget));
        }}
      >
        <div className="modalhead">
          <h2>{title}</h2>
          <button type="button" onClick={close} aria-label="Close">
            ×
          </button>
        </div>
        {(screen === 'layers' || screen === 'newLayer') && (
          <>
            <label>
              Name
              <input
                name="name"
                required
                defaultValue={screen === 'layers' ? l?.name : ''}
                autoFocus
              />
            </label>
            <label>
              Category
              <select
                value={kind}
                disabled={screen === 'layers'}
                onChange={(e) => setKind(e.target.value as Layer['kind'])}
              >
                {kinds.map((k) => (
                  <option key={k}>{k}</option>
                ))}
              </select>
            </label>
            <div className="formrow">
              <label>
                Color
                <input
                  type="color"
                  name="color"
                  defaultValue={screen === 'layers' ? l?.color : '#edb372'}
                />
              </label>
              <label>
                Display min zoom
                <input
                  type="number"
                  min="0"
                  max="21"
                  name="min"
                  defaultValue={screen === 'layers' ? l?.minZoom : 0}
                />
              </label>
              <label>
                Display max zoom
                <input
                  type="number"
                  min="1"
                  max="22"
                  name="max"
                  defaultValue={screen === 'layers' ? l?.maxZoom : 22}
                />
              </label>
            </div>
            <label>
              Source or attribution
              <input name="source" defaultValue={screen === 'layers' ? l?.source : ''} />
            </label>
            {kind === 'Historical raster' && (
              <>
                <label>
                  XYZ tile URL
                  <input
                    name="url"
                    required
                    placeholder="https://example.org/{z}/{x}/{y}.png"
                    defaultValue={l?.raster?.url}
                  />
                </label>
                <label>
                  Bounds [west, south, east, north]
                  <input
                    name="bounds"
                    defaultValue={JSON.stringify(l?.raster?.bounds ?? [-180, -85, 180, 85])}
                  />
                </label>
                <label>
                  Historical start date
                  <input type="date" name="date" defaultValue={l?.raster?.date} />
                </label>
                <label>
                  Historical end date
                  <input type="date" name="endDate" defaultValue={l?.raster?.endDate} />
                </label>
                <div className="formrow">
                  <label>
                    Source min zoom
                    <input type="number" name="sourceMin" required min="0" max="22"
                      defaultValue={l?.raster?.sourceMinZoom ?? l?.minZoom ?? 0} />
                  </label>
                  <label>
                    Source max zoom
                    <input type="number" name="sourceMax" required min="0" max="22"
                      defaultValue={l?.raster?.sourceMaxZoom ?? l?.maxZoom ?? 18} />
                  </label>
                </div>
                <div className="formrow">
                  <label>Region <input name="region" defaultValue={l?.raster?.region} /></label>
                  <label>Original map scale <input name="scale" placeholder="1:250,000" defaultValue={l?.raster?.scale} /></label>
                </div>
                <label>Collection <input name="collection" defaultValue={l?.raster?.collection} /></label>
                <label>
                  Description
                  <input name="description" defaultValue={l?.raster?.description} />
                </label>
              </>
            )}
            {screen === 'layers' && l && (
              <button
                type="button"
                className="danger"
                onClick={() => {
                  if (confirm('Delete ' + l.name + ' and all its features?')) {
                    change((n) => {
                      n.layers = n.layers.filter((x) => x.id !== l.id);
                      n.features = n.features.filter((x) => x.layerId !== l.id);
                    });
                    close();
                  }
                }}
              >
                Delete layer
              </button>
            )}
          </>
        )}
        {screen === 'feature' && f && propertyEditor && (
          <>
            <label>
              Name
              <input name="name" required defaultValue={f.name} />
            </label>
            <label>
              Color
              <input type="color" name="color" defaultValue={f.color ?? l?.color} />
            </label>
            {propertyEditor.fields.map((field) => (
              <div key={field.key}>
                <label>
                  {field.label}
                  {field.type === 'boolean' ? (
                    <select name={`property:${field.key}`} defaultValue={field.input}>
                      <option value="">Unspecified</option>
                      <option value="true">Yes</option>
                      <option value="false">No</option>
                    </select>
                  ) : field.type === 'longtext' ? (
                    <textarea name={`property:${field.key}`} defaultValue={field.input} rows={2} />
                  ) : (
                    <input
                      name={`property:${field.key}`}
                      type={field.type === 'timestamp' ? 'text' : field.type}
                      defaultValue={field.input}
                      min={field.type === 'number' ? field.min : undefined}
                      step={field.type === 'number' ? (field.integer ? 1 : 'any') : undefined}
                    />
                  )}
                </label>
                {field.hasImportedValue && (
                  <small>The existing value is in Additional properties. Enter a value to replace it.</small>
                )}
              </div>
            ))}
            {propertyEditor.fields.length ? (
              <details>
                <summary>Additional properties</summary>
                <label>
                  Additional properties (JSON)
                  <textarea
                    name="props"
                    rows={4}
                    defaultValue={JSON.stringify(propertyEditor.additional, null, 2)}
                  />
                </label>
              </details>
            ) : (
              <label>
                Properties (JSON)
                <textarea
                  name="props"
                  rows={4}
                  defaultValue={JSON.stringify(propertyEditor.additional, null, 2)}
                />
              </label>
            )}
            <label>
              Geometry (GeoJSON)
              <textarea name="geometry" rows={5} defaultValue={JSON.stringify(f.geometry)} />
            </label>
          </>
        )}
        {screen === 'import' && (
          <>
            <p>Choose an EPSG:4326 GeoJSON file or a Pacific Atlas scenario.</p>
            <input
              type="file"
              aria-label="Import file"
              accept=".json,.geojson"
              onChange={(e) => {
                const v = e.target.files?.[0];
                const sequence = ++fileSequence.current;
                setRaw(undefined);
                setErr('');
                setNameField('');
                setSourceField('');
                if (target === 'restore') setTarget('new');
                if (v)
                  void run(async () => {
                    const text = await v.text();
                    if (fileSequence.current !== sequence) return;
                    const json = JSON.parse(text);
                    setFile(v.name);
                    setRaw(json);
                  });
              }}
            />
            {raw !== undefined && (
              <p>
                {file} ·{' '}
                {isScenario
                  ? 'Scenario file'
                  : (preview?.features.length ?? 0) + ' supported features'}
              </p>
            )}
            {!isScenario && (
              <>
                <label>
                  Destination layer
                  <select value={target} onChange={(e) => setTarget(e.target.value)}>
                    <option value="new">Create a layer</option>
                    {!!preview?.sourceLayers.length && <option value="restore">Restore exported layers</option>}
                    {s.layers
                      .filter((v) => v.editable)
                      .map((v) => (
                        <option value={v.id} key={v.id}>
                          {v.name}
                        </option>
                      ))}
                  </select>
                </label>
                {target === 'new' && (
                  <>
                    <label>
                      New layer name
                      <input key={file} name="layerName"
                        defaultValue={file.replace(/\.[^.]+$/, '') || 'Imported geography'} required />
                    </label>
                    <label>
                      Layer category
                      <select value={importKind} onChange={(e) => setImportKind(e.target.value as Layer['kind'])}>
                        {kinds.filter((kind) => kind !== 'Historical raster').map((kind) => <option key={kind}>{kind}</option>)}
                      </select>
                    </label>
                  </>
                )}
                {!!preview?.fields.length && <>
                  <label>Feature name field
                    <select value={nameField} onChange={(event) => setNameField(event.target.value)}>
                      <option value="">Automatic</option>
                      {preview.fields.map((field) => <option key={field}>{field}</option>)}
                    </select>
                  </label>
                  <label>Copy attribute to Source
                    <select value={sourceField} onChange={(event) => setSourceField(event.target.value)}>
                      <option value="">None</option>
                      {preview.fields.map((field) => <option key={field}>{field}</option>)}
                    </select>
                  </label>
                </>}
              </>
            )}
            {!!preview?.errors.length && (
              <details>
                <summary>{preview.errors.length} skipped features</summary>
                <p>{preview.errors.slice(0, 20).join('\n')}</p>
              </details>
            )}
            {!!preview?.warnings.length && <details>
              <summary>{preview.warnings.length} features need review</summary>
              <p>{preview.warnings.slice(0, 20).join('\n')}</p>
            </details>}
            {!!importPreview.topologyWarnings?.length && <details>
              <summary>{importPreview.topologyWarnings.length} scenario features need review</summary>
              <p>{importPreview.topologyWarnings.slice(0, 20).join('\n')}</p>
            </details>}
          </>
        )}
        {screen === 'export' && (
          <label>
            Export scope
            <select value={scope} onChange={(e) => setScope(e.target.value)}>
              <option value="scenario">Complete scenario · JSON</option>
              <option value="scenario-no-journal">Scenario without journal · JSON</option>
              <option value="all">All editable layers · GeoJSON</option>
              <option value="atlas">All editable layers · Pacific Atlas GeoJSON</option>
              {l?.editable && <option value="layer">Active layer · GeoJSON</option>}
              {f && <option value="feature">Selected feature · GeoJSON</option>}
            </select>
          </label>
        )}
        {screen === 'scenario' && (
          <>
            <label>
              Current name
              <input required name="name" defaultValue={s.name} />
            </label>
            <label>
              Description
              <input name="description" defaultValue={s.description} />
            </label>
            <button
              type="button"
              onClick={() => {
                saveCamera();
                close();
              }}
            >
              Use current map view on reopen
            </button>
            <h3>Saved on this device</h3>
            {saved.map((v) => (
              <button
                type="button"
                className="savedrow"
                key={v.id}
                onClick={() =>
                  void run(async () => {
                    if (await open(v)) close();
                  })
                }
              >
                {v.name} · {v.features.length} features
              </button>
            ))}
            <div className="actions">
              {['New', 'Duplicate', 'Japan 1941', 'Fresh sandbox', 'Military sandbox', 'Formation sandbox', 'Movement sandbox', 'Terrain & Movement sandbox', 'Campaign clocks sandbox', 'Delete'].map((a) => (
                <button
                  type="button"
                  key={a}
                  onClick={() =>
                    void run(async () => {
                      if (a === 'Delete') {
                        if (!confirm('Delete this saved scenario?')) return;
                        if (!(await removeScenario(s))) return;
                      } else if (a in builtInScenarios) {
                        const builtIn = builtInScenarios[a];
                        if (!(await openBuiltIn(builtIn.id, builtIn.create))) return;
                      } else {
                        const name = prompt(
                          'Scenario name',
                          a === 'New' ? 'Untitled scenario' : s.name + ' copy'
                        )?.trim();
                        if (!name) return;
                        if (!(await open(a === 'New' ? newScenario(name) : duplicate(s, name), true)))
                          return;
                      }
                      close();
                    })
                  }
                >
                  {a}
                </button>
              ))}
            </div>
          </>
        )}
        {(err || parseError) && (
          <p className="error" role="alert">
            {err || parseError}
          </p>
        )}
        <footer>
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button
            className="primary"
            disabled={
              screen === 'import' &&
              (raw === undefined || !!parseError || (!isScenario && !preview?.features.length))
            }
          >
            {screen === 'import' ? 'Import' : screen === 'export' ? 'Download' : 'Save'}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
