import React, { useEffect, useRef, useState } from 'react';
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
import { readGeoJSON, toGeoJSON } from '../../../packages/domain/gis.js';
import { sandbox } from '../../../packages/domain/sandbox.js';
import { change, open, list, flush, duplicate, removeScenario } from './store.js';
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
};
export const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
export function download(name: string, data: unknown) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
  );
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
export function Dialog({ screen, s, l, f, saveCamera, close, select, fit }: Props) {
  const ref = useRef<HTMLDialogElement>(null),
    [err, setErr] = useState(''),
    [saved, setSaved] = useState<Scenario[]>([]),
    [raw, setRaw] = useState<unknown>(),
    [file, setFile] = useState(''),
    [target, setTarget] = useState(l?.editable ? l.id : 'new'),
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
  let preview: ReturnType<typeof readGeoJSON> | undefined,
    parseError = '';
  if (raw !== undefined) {
    try {
      if (isScenario) parseScenario(raw);
      else
        preview = readGeoJSON(
          raw,
          target,
          s.features.map((f) => f.id)
        );
    } catch (e) {
      parseError = message(e);
    }
  }
  const title = {
    scenario: 'Scenario files',
    layers: 'Layer settings',
    newLayer: 'Add layer',
    import: 'Import data',
    export: 'Export data',
    feature: 'Edit feature',
  }[screen];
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
      };
    }
    change((n) => {
      const i = n.layers.findIndex((it) => it.id === layer.id);
      if (i < 0) n.layers.unshift(layer);
      else n.layers[i] = layer;
    });
    select(layer.id);
  }
  const submit = async (form: HTMLFormElement) => {
    const data = new FormData(form);
    if (screen === 'layers' || screen === 'newLayer') layerForm(data);
    if (screen === 'feature' && f) {
      const props = JSON.parse(String(data.get('props')));
      if (!props || typeof props !== 'object' || Array.isArray(props))
        throw Error('Properties must be a JSON object.');
      change((n) => {
        const a = n.features.find((v) => v.id === f.id)!;
        a.name = String(data.get('name')).trim();
        a.geometry = geometry.parse(JSON.parse(String(data.get('geometry'))));
        a.properties = props;
        a.color = String(data.get('color'));
        a.updatedAt = new Date().toISOString();
      });
    }
    if (screen === 'import') {
      if (isScenario) {
        const parsed = parseScenario(raw);
        await open(duplicate(parsed, parsed.name), true);
      } else {
        if (!preview?.features.length)
          throw Error('Choose a file with at least one valid feature.');
        const dest =
          target === 'new'
            ? newLayer(String(data.get('layerName')).trim())
            : s.layers.find((v) => v.id === target && v.editable);
        if (!dest) throw Error('Choose an editable layer.');
        const items = preview.features.map((v) => ({ ...v, layerId: dest.id }));
        change((n) => {
          if (target === 'new') n.layers.unshift(dest);
          else n.layers.find((x) => x.id === dest.id)!.visible = true;
          n.features.push(...items);
        });
        select(dest.id);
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
      download(
        (scope === 'layer' ? l?.name : scope === 'feature' ? f?.name : s.name) +
          (scope === 'scenario' ? '.pw4.json' : '.geojson'),
        scope === 'scenario' ? s : toGeoJSON(items)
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
                Min zoom
                <input
                  type="number"
                  min="0"
                  max="21"
                  name="min"
                  defaultValue={screen === 'layers' ? l?.minZoom : 0}
                />
              </label>
              <label>
                Max zoom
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
                  Historical date
                  <input type="date" name="date" defaultValue={l?.raster?.date} />
                </label>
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
        {screen === 'feature' && f && (
          <>
            <label>
              Name
              <input name="name" required defaultValue={f.name} />
            </label>
            <label>
              Color
              <input type="color" name="color" defaultValue={f.color ?? l?.color} />
            </label>
            <label>
              Properties (JSON)
              <textarea
                name="props"
                rows={4}
                defaultValue={JSON.stringify(f.properties, null, 2)}
              />
            </label>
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
                setRaw(undefined);
                setErr('');
                if (v)
                  void run(async () => {
                    const json = JSON.parse(await v.text());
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
                  <label>
                    New layer name
                    <input
                      key={file}
                      name="layerName"
                      defaultValue={file.replace(/\.[^.]+$/, '') || 'Imported geography'}
                      required
                    />
                  </label>
                )}
              </>
            )}
            {!!preview?.errors.length && (
              <details>
                <summary>{preview.errors.length} skipped features</summary>
                <p>{preview.errors.slice(0, 20).join('\n')}</p>
              </details>
            )}
          </>
        )}
        {screen === 'export' && (
          <label>
            Export scope
            <select value={scope} onChange={(e) => setScope(e.target.value)}>
              <option value="scenario">Complete scenario · JSON</option>
              <option value="all">All editable layers · GeoJSON</option>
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
                    await flush().catch(() => {});
                    const current = (await list()).find((x) => x.id === v.id);
                    if (current) {
                      await open(current);
                      close();
                    }
                  })
                }
              >
                {v.name} · {v.features.length} features
              </button>
            ))}
            <div className="actions">
              {['New', 'Duplicate', 'Fresh sandbox', 'Delete'].map((a) => (
                <button
                  type="button"
                  key={a}
                  onClick={() =>
                    void run(async () => {
                      if (a === 'Delete') {
                        if (!confirm('Delete this saved scenario?')) return;
                        await removeScenario(s);
                      } else if (a === 'Fresh sandbox') {
                        await open(sandbox(), true);
                      } else {
                        const name = prompt(
                          'Scenario name',
                          a === 'New' ? 'Untitled scenario' : s.name + ' copy'
                        )?.trim();
                        if (!name) return;
                        await open(a === 'New' ? newScenario(name) : duplicate(s, name), true);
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
