import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import maplibregl, { type Map as GLMap, type MapMouseEvent, type Marker } from 'maplibre-gl';
import {
  type Position,
  type Geometry,
  type Scenario,
  type Feature,
  newFeature,
  geometry,
} from '../../../packages/domain/model.js';
import { metric, paths, wrap } from '../../../packages/domain/gis.js';
import { createMap, fit, home, renderDraft, renderScenario } from './map.js';
import { boot, change, state, travel } from './store.js';
import { Dialog, message, type Screen } from './forms.js';
import { Icon } from './icons.js';
import './style.css';
const modes = {
  select: 'Select',
  point: 'Point',
  line: 'Line',
  polygon: 'Polygon',
  distance: 'Distance',
  area: 'Area',
} as const;
type Mode = keyof typeof modes;
function tool(id: string, title: string, click: () => void, disabled = false, active = false) {
  return (
    <button
      type="button"
      key={title}
      title={title}
      aria-label={title}
      className={'iconbtn ' + (active ? 'active' : '')}
      disabled={disabled}
      onClick={click}
    >
      <Icon name={id} />
    </button>
  );
}
function coord(p: Position) {
  return (
    Math.abs(p[1]).toFixed(2) +
    '° ' +
    (p[1] < 0 ? 'S' : 'N') +
    '   ' +
    Math.abs(p[0]).toFixed(2) +
    '° ' +
    (p[0] < 0 ? 'W' : 'E')
  );
}
function draftGeometry(mode: Mode, coords: Position[]): Geometry {
  return mode === 'point'
    ? { type: 'Point', coordinates: coords[0] }
    : mode === 'polygon' || mode === 'area'
    ? { type: 'Polygon', coordinates: [[...coords, coords[0]]] }
    : { type: 'LineString', coordinates: coords };
}
function labelMetric(g: Geometry) {
  const m = metric(g);
  return m.unit === 'point'
    ? coord((g as { coordinates: Position }).coordinates)
    : m.value.toLocaleString('en-US', { maximumFractionDigits: 1 }) +
        ' ' +
        m.unit +
        (m.unit === 'km' ? ' · ' + (m.value / 1.852).toFixed(1) + ' nm' : '');
}
function Editor({ s }: { s: Scenario }) {
  const db = useSyncExternalStore(state.subscribe, state.getState);
  const canvas = useRef<HTMLDivElement>(null),
    map = useRef<GLMap | null>(null),
    [ready, loaded] = useState(false);
  const [lid, layerId] = useState(s.layers[0]?.id ?? ''),
    [fid, featureId] = useState(''),
    [mode, setMode] = useState<Mode>('select'),
    [draft, setDraft] = useState<Position[]>([]),
    [vertex, editVertices] = useState(false);
  const [screen, setScreen] = useState<Screen | null>(null),
    [left, setLeft] = useState(window.innerWidth > 660),
    [right, setRight] = useState(false),
    [coords, setCoords] = useState<Position>([130, 17]),
    [zoom, setZoom] = useState(s.camera.zoom),
    [err, error] = useState(''),
    [group, setGroup] = useState(true),
    [showLand, setLand] = useState(true);
  const l = s.layers.find((x) => x.id === lid) ?? s.layers[0],
    f = s.features.find((x) => x.id === fid),
    layerFeatures = s.features.filter((x) => x.layerId === l?.id);
  const chooseLayer = (id: string) => {
    layerId(id);
    featureId('');
    editVertices(false);
    setDraft([]);
    setMode('select');
  };
  const selectFeature = (v: Feature) => {
    featureId(v.id);
    layerId(v.layerId);
    setRight(true);
    editVertices(false);
  };
  const choose = (m: Mode) => {
    setMode(m);
    setDraft([]);
    editVertices(false);
    error('');
  };
  const attempt = (fn: () => void) => {
    try {
      fn();
      error('');
    } catch (e) {
      error(message(e));
    }
  };
  const finish = (p = draft) =>
    attempt(() => {
      if (!l?.editable || !l.visible) throw Error('Select a visible editable layer first.');
      const g = geometry.parse(draftGeometry(mode, p)),
        v = newFeature(l.id, 'New ' + mode, g);
      change((n) => n.features.push(v));
      choose('select');
      selectFeature(v);
    });
  const handleClick = (e: MapMouseEvent) => {
    if (!map.current) return;
    const p: Position = [wrap(e.lngLat.lng), e.lngLat.lat];
    if (mode === 'select') {
      if (vertex) return;
      const hit = map.current
        .queryRenderedFeatures(e.point)
        .find((v) => v.layer.id.startsWith('edit:') && v.properties.fid);
      const v = s.features.find((x) => x.id === hit?.properties.fid);
      if (v) selectFeature(v);
      else featureId('');
    } else if (mode === 'point') finish([p]);
    else setDraft((prev) => [...prev, p]);
  };
  const handler = useRef(handleClick);
  handler.current = handleClick;
  useEffect(() => {
    if (!canvas.current) return;
    let m: GLMap;
    try {
      m = createMap(canvas.current, s.camera);
      map.current = m;
    } catch (e) {
      error('Map initialization failed. ' + message(e));
      return;
    }
    const onMove = (e: MapMouseEvent) => setCoords([wrap(e.lngLat.lng), e.lngLat.lat]);
    m.on('mousemove', onMove);
    m.on('zoomend', () => setZoom(m.getZoom()));
    m.on('click', (e) => handler.current(e));
    m.on('load', () => loaded(true));
    m.on('error', (e) => error(e.error?.message ?? 'Map source failed.'));
    const ro = new ResizeObserver(() => m.resize());
    ro.observe(canvas.current);
    return () => {
      ro.disconnect();
      m.remove();
      map.current = null;
    };
  }, []);
  useEffect(() => {
    if (ready && map.current) {
      renderScenario(map.current, s, fid);
    }
  }, [ready, s, fid]);
  useEffect(() => {
    if (ready && map.current)
      renderDraft(map.current, draft, mode === 'area' || mode === 'polygon');
  }, [ready, s, fid, draft, mode]);
  useEffect(() => {
    if (!ready || !map.current) return;
    for (const id of ['shelf', 'coast', 'land', 'lakes'])
      map.current.setLayoutProperty(id, 'visibility', showLand ? 'visible' : 'none');
  }, [ready, showLand]);
  useEffect(() => {
    if (!ready || !vertex || !f || !l?.editable || !l.visible || !map.current) return;
    const m = map.current,
      markers: Marker[] = [];
    const polygon = f.geometry.type.includes('Polygon');
    function update(
      path: number,
      index: number,
      operation: 'move' | 'insert' | 'remove',
      p?: Position
    ) {
      attempt(() =>
        change((n) => {
          const a = n.features.find((v) => v.id === f!.id)!;
          if (a.geometry.type === 'Point') {
            if (p) a.geometry.coordinates = p;
          } else {
            const ring = paths(a.geometry)[path];
            if (operation === 'remove') ring.splice(index, 1);
            if (operation === 'insert' && p) ring.splice(index, 0, p);
            if (operation === 'move' && p) ring[index] = p;
            if (polygon) ring[ring.length - 1] = [...ring[0]];
          }
          a.updatedAt = new Date().toISOString();
          geometry.parse(a.geometry);
        })
      );
    }
    paths(f.geometry).forEach((ring, r) => {
      const count = polygon ? ring.length - 1 : ring.length;
      ring.slice(0, count).forEach((p, i) => {
        const el = document.createElement('button');
        el.className = 'vertex';
        el.title = 'Drag vertex; right-click to remove';
        el.setAttribute('aria-label', 'Vertex ' + (i + 1));
        const mark = new maplibregl.Marker({ element: el, draggable: true })
          .setLngLat([p[0], p[1]])
          .addTo(m);
        markers.push(mark);
        mark.on('dragend', () => {
          const a = mark.getLngLat();
          update(r, i, 'move', [wrap(a.lng), a.lat]);
          mark.setLngLat([p[0], p[1]]);
        });
        el.oncontextmenu = (e) => {
          e.preventDefault();
          if (f.geometry.type !== 'Point') update(r, i, 'remove');
        };
        const next = ring[i + 1];
        if (next) {
          const middle: Position = [wrap(p[0] + wrap(next[0] - p[0]) / 2), (p[1] + next[1]) / 2];
          const el2 = document.createElement('button');
          el2.className = 'midpoint';
          el2.title = 'Insert vertex';
          el2.onclick = (e) => {
            e.stopPropagation();
            update(r, i + 1, 'insert', middle);
          };
          markers.push(
            new maplibregl.Marker({ element: el2 }).setLngLat([middle[0], middle[1]]).addTo(m)
          );
        }
      });
    });
    return () => markers.forEach((v) => v.remove());
  }, [ready, vertex, f, l]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (
        screen ||
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement
      )
        return;
      if (e.key === 'Escape') choose('select');
      if (e.key === 'Enter' && ['line', 'polygon'].includes(mode)) finish();
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        travel(e.shiftKey ? 'redo' : 'undo');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [screen, mode, draft, l]);
  const saveCamera = () => {
    const m = map.current;
    if (!m) return;
    const center = m.getCenter();
    change((n) => {
      n.camera = { center: [wrap(center.lng), center.lat], zoom: m.getZoom() };
    });
  };
  const showFit = (items: Feature[]) => {
    if (map.current) fit(map.current, items);
  };
  const order = (d: number) => {
    if (!l) return;
    change((n) => {
      const i = n.layers.findIndex((v) => v.id === l.id);
      const [a] = n.layers.splice(i, 1);
      n.layers.splice(i + d, 0, a);
    });
  };
  const measure =
    (mode === 'area' && draft.length >= 3) || (mode === 'distance' && draft.length >= 2);
  return (
    <main>
      <header>
        <div className="brand">
          <svg viewBox="0 0 40 40" width="38" height="38" aria-hidden="true">
            <circle cx="20" cy="20" r="16" fill="none" stroke="#8eacae" />
            <path d="m23 5-2 16-9 12 3-16z" fill="#dfb279" />
            <path d="m23 5-2 16-6-4z" fill="#f8ddaa" />
          </svg>
          <strong>Pacific Atlas</strong>
        </div>
        <span className="divider" />
        <button className="scenarioName" onClick={() => setScreen('scenario')}>
          {s.name}
          <Icon name="down" size={14} />
        </button>
        <span className="flex" />
        <span className="date">
          {new Date(s.campaignDate).toLocaleDateString('en-GB', {
            day: '2-digit',
            month: 'short',
            year: 'numeric',
            timeZone: 'UTC',
          })}
        </span>
        <button onClick={() => setScreen('import')}>
          <Icon name="import" />
          Import
        </button>
        <button className="outlined" onClick={() => setScreen('export')}>
          <Icon name="export" />
          Export
        </button>
      </header>
      <div className="body">
        {left && (
          <aside className="left">
            <div className="panelhead">
              <h2>Layers</h2>
              {tool('plus', 'Add layer', () => setScreen('newLayer'))}
            </div>
            <button className="group" onClick={() => setGroup(!group)}>
              {group ? '▾' : '▸'} Scenario layers <span>{s.layers.length}</span>
            </button>
            {group && (
              <div className="layers">
                {s.layers.map((a) => (
                  <div key={a.id} className={'layer ' + (a.id === l?.id ? 'chosen' : '')}>
                    <button className="layerName" onClick={() => chooseLayer(a.id)}>
                      <i style={{ background: a.color }} />
                      {a.name}
                      <small>{s.features.filter((x) => x.layerId === a.id).length}</small>
                    </button>
                    {tool(a.visible ? 'eye' : 'off', (a.visible ? 'Hide ' : 'Show ') + a.name, () =>
                      change((n) => {
                        const it = n.layers.find((x) => x.id === a.id)!;
                        it.visible = !it.visible;
                      })
                    )}
                  </div>
                ))}
              </div>
            )}
            <div className="group static">Reference</div>
            <div className="layer">
              <span className="layerName">
                <Icon name="layers" />
                Physical geography
              </span>
              {tool(showLand ? 'eye' : 'off', 'Toggle physical geography', () =>
                setLand(!showLand)
              )}
            </div>
            {l && (
              <section className="layercontrols">
                <div className="row">
                  <strong>{l.name}</strong>
                  {tool('settings', 'Layer settings', () => setScreen('layers'))}
                </div>
                <label className="range">
                  Opacity <span>{Math.round(l.opacity * 100)}%</span>
                  <input
                    aria-label="Layer opacity"
                    type="range"
                    min={0}
                    max={100}
                    value={Math.round(l.opacity * 100)}
                    onChange={(e) =>
                      change((n) => {
                        n.layers.find((x) => x.id === l.id)!.opacity = Number(e.target.value) / 100;
                      })
                    }
                  />
                </label>
                <div className="actions">
                  <button disabled={s.layers[0] === l} onClick={() => order(-1)}>
                    Raise
                  </button>
                  <button disabled={s.layers.at(-1) === l} onClick={() => order(1)}>
                    Lower
                  </button>
                  {tool('fit', 'Fit layer', () => showFit(layerFeatures), !layerFeatures.length)}
                </div>
              </section>
            )}
            <div className="sidefoot">
              <span>Scenario editor</span>
              <small>v0.1.0</small>
            </div>
          </aside>
        )}
        <section className="mapstage">
          <div ref={canvas} className="canvas" aria-label="Interactive Pacific map" />
          <div className="maptop">
            <div className="tools">
              {tool('panel', left ? 'Collapse layers' : 'Show layers', () => setLeft(!left))}
              <i />
              {Object.entries(modes).map(([k, v]) =>
                tool(
                  k,
                  v,
                  () => choose(k as Mode),
                  !['select', 'area', 'distance'].includes(k) && (!l?.editable || !l?.visible),
                  mode === k
                )
              )}
              <i />
              {tool('undo', 'Undo', () => travel('undo'), !db.undo)}
              {tool('redo', 'Redo', () => travel('redo'), !db.redo)}
            </div>
            {tool('list', right ? 'Collapse inspector' : 'Show inspector', () => setRight(!right))}
          </div>
          <div className="mapnav">
            {tool('plus', 'Zoom in', () => map.current?.zoomIn())}
            {tool('minus', 'Zoom out', () => map.current?.zoomOut())}
            {tool('home', 'Theater view', () => map.current && home(map.current))}
          </div>
          {mode !== 'select' && (
            <div className="drawbar">
              <b>{modes[mode]}</b>
              <span>
                {measure
                  ? labelMetric(draftGeometry(mode, draft))
                  : mode === 'point'
                  ? 'Click to place a point'
                  : 'Click to add vertices'}
              </span>
              {(mode === 'line' || mode === 'polygon') && (
                <button
                  disabled={draft.length < (mode === 'line' ? 2 : 3)}
                  onClick={() => finish()}
                >
                  Finish
                </button>
              )}
              <button onClick={() => choose('select')}>{measure ? 'Clear' : 'Cancel'}</button>
            </div>
          )}
          <div className="attribution">
            Natural Earth
            {s.layers
              .filter((x) => x.visible && x.raster?.attribution)
              .map((x) => ' · ' + x.raster!.attribution)}
          </div>
        </section>
        {right && (
          <aside className="right">
            <div className="panelhead">
              <h2>Inspector</h2>
              {tool('close', 'Close inspector', () => setRight(false))}
            </div>
            {f ? (
              <section>
                <span className="eyebrow">{f.geometry.type}</span>
                <h2>{f.name}</h2>
                <p>{l?.name}</p>
                <p className="metric">{labelMetric(f.geometry)}</p>
                <dl>
                  {Object.entries(f.properties).map(([k, v]) => (
                    <React.Fragment key={k}>
                      <dt>{k}</dt>
                      <dd>{typeof v === 'object' ? JSON.stringify(v) : String(v)}</dd>
                    </React.Fragment>
                  ))}
                </dl>
                <div className="actions">
                  {tool('fit', 'Fit feature', () => showFit([f]))}
                  <button disabled={!l?.editable} onClick={() => setScreen('feature')}>
                    Edit details
                  </button>
                  <button
                    disabled={!l?.editable || !l.visible}
                    onClick={() => {
                      choose('select');
                      editVertices(!vertex);
                    }}
                  >
                    {vertex ? 'Finish vertices' : 'Edit vertices'}
                  </button>
                </div>
                {vertex && (
                  <p>
                    Drag a vertex to move it, click a midpoint to insert, or right-click a vertex to
                    remove it.
                  </p>
                )}
                <button
                  className="danger"
                  disabled={!l?.editable}
                  onClick={() => {
                    if (confirm('Delete ' + f.name + '?')) {
                      change((n) => {
                        n.features = n.features.filter((x) => x.id !== f.id);
                      });
                      featureId('');
                    }
                  }}
                >
                  Delete feature
                </button>
              </section>
            ) : (
              <section>
                <span className="eyebrow">Active layer</span>
                <h2>{l?.name ?? 'No layer'}</h2>
              </section>
            )}
            <section>
              <h3>
                Features <small>{layerFeatures.length}</small>
              </h3>
              {layerFeatures.map((v) => (
                <button
                  className={'entry ' + (f === v ? 'current' : '')}
                  key={v.id}
                  onClick={() => {
                    selectFeature(v);
                    showFit([v]);
                  }}
                >
                  <Icon
                    name={
                      v.geometry.type === 'Point'
                        ? 'point'
                        : v.geometry.type.includes('Polygon')
                        ? 'polygon'
                        : 'line'
                    }
                  />
                  {v.name}
                </button>
              ))}
              {!layerFeatures.length && <p>This layer has no features.</p>}
            </section>
          </aside>
        )}
      </div>
      {(err || db.error) && (
        <div className="alert" role="alert">
          {db.error || err}
          <button onClick={() => error('')} aria-label="Dismiss message">
            ×
          </button>
        </div>
      )}
      <div className="status">
        <span className="saved">
          <Icon name="check" size={14} />
          {db.error ? 'Save failed' : db.saving ? 'Saving…' : 'Saved locally'}
        </span>
        <span>{s.features.length} features</span>
        <span className="flex" />
        <span>{coord(coords)}</span>
        <span>Zoom {zoom.toFixed(2)}</span>
        <span>WGS 84</span>
      </div>
      {screen && (
        <Dialog
          screen={screen}
          s={s}
          l={l}
          f={f}
          saveCamera={saveCamera}
          close={() => setScreen(null)}
          select={chooseLayer}
          fit={showFit}
        />
      )}
    </main>
  );
}
function App() {
  const { scenario } = useSyncExternalStore(state.subscribe, state.getState),
    [err, setErr] = useState('');
  useEffect(() => {
    boot().catch((e) => setErr(message(e)));
  }, []);
  return scenario ? (
    <Editor key={scenario.id} s={scenario} />
  ) : (
    <p role="status">{err || 'Opening Pacific Atlas…'}</p>
  );
}
createRoot(document.getElementById('root')!).render(<App />);
