import { discoverCrossingsInView, type Structure } from '../../../packages/domain/movement/crossings.js';
import { MilitaryFinder } from './military/finder.js';
import { latestAssessment } from '../../../packages/domain/movement/execution.js';
import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import type { Map as GLMap, MapMouseEvent } from 'maplibre-gl';
import {
  type Position,
  type Geometry,
  type Scenario,
  type Feature,
  newFeature,
  geometry,
} from '../../../packages/domain/model.js';
import { checkTopology, metric, paths, wrap } from '../../../packages/domain/gis.js';
import { createMap, fit, fitRaster, home, offlineStyle, renderDraft } from './map.js';
import { renderScenario } from './scenario-renderer.js';
import { LayerGroups, layerGroup } from './layers.js';
import { FeatureList } from './feature-list.js';
import { useVertexHandles, vertexHandleLimit } from './vertex-handles.js';
import { applyReferenceVisibility, elevationId, fetchBasemap, referenceKey, referencePreferences,
  type BasemapMode, type ReferencePreferences } from './basemap.js';
import { ReferenceControls } from './reference-controls.js';
import { boot, change, changeMilitary, changeScenario, editLayer, retrySave, state, travel } from './store.js';
import { applyGameplayPackage, gameplaySummary, removeGameplayPackage } from '../../../packages/domain/military/gameplay.js';
import { applyCatalog } from '../../../packages/domain/catalog/apply.js';
import { Dialog, download, message, type Screen } from './forms.js';
import { MilitaryCounterList, MilitaryInspector, MilitaryWorkspace } from './military/workspace.js';
import { ResourcePanel } from './military/resource-panel.js';
import { applyLogistics, LogisticsPanel } from './military/logistics-panel.js';
import { defaultMilitaryMapPrefs, groupLabel, militaryGroups, militaryStackHits, renderMilitary } from './military/map.js';
import { nextMilitaryHit } from './military/hit-cycle.js';
import { reposition, resolvePositions, type Location } from '../../../packages/domain/military/operations.js';
import type { MilitaryRecord, RecordKind } from '../../../packages/domain/military/schema.js';
import { isEntity, representationPolicies } from '../../../packages/domain/military/schema.js';
import { defaultZoomProfile, type Expansion, type ZoomProfile } from '../../../packages/domain/military/representation.js';
import { descendants, organizationIndex } from '../../../packages/domain/military/organization.js';
import type { Draft } from './military/fields.js';
import { useRoutePlanner } from './movement/planner.js';
import { OrderInspector, OrderWorkspace, RouteLayers } from './movement/panels.js';
import { drawObstacles, drawProgress, type PreviewDisplay } from './movement/map.js';
import { useTerrainEnvironment } from './terrain/environment.js';
import { ConditionPanel, CorrectionForm, TerrainInspector, TerrainPanel, conditionLayer } from './terrain/panels.js';
import { CrossingsPanel, crossingMapLayer, drawCrossings } from './terrain/crossings.js';
import { drawTerrainGrid, terrainCoverage, terrainGrid, type TerrainMode } from './terrain/map.js';
import { overrideIndex, overrideLayers } from '../../../packages/domain/terrain/overrides.js';
import { Icon } from './icons.js';
import { CampaignPanel, clock } from './campaign/panel.js';
import { drawCampaign } from './campaign/map.js';
import { AirOperationsPanel, useMissionPlans } from './aviation/panel.js';
import { AviationSummary } from './aviation/inspector.js';
import { aviationPointLayer, drawAviation } from './aviation/map.js';
import { enduranceRing, rangeRings } from '../../../packages/domain/aviation/overlays.js';
import { setSharedLocation, SharedApp, sharedMode } from './shared/lobby.js';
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
function Editor({ s, openShared }: { s: Scenario; openShared?: () => void }) {
  const db = useSyncExternalStore(state.subscribe, state.getState);
  const canvas = useRef<HTMLDivElement>(null),
    map = useRef<GLMap | null>(null),
    [ready, loaded] = useState(0);
  const styleReady = useRef(false), liveMode = useRef<BasemapMode>('offline');
  const [militaryPrefs, setMilitaryPrefs] = useState(defaultMilitaryMapPrefs),
    [perspective, setPerspective] = useState<ZoomProfile['perspective']>(),
    [overrides, setOverrides] = useState(new Map<string, Expansion>()),
    [isolate, setIsolate] = useState<string>(),
    [militaryOpen, setMilitaryOpen] = useState(false),
    [militaryId, setMilitaryId] = useState(''),
    [militaryHits, setMilitaryHits] = useState<string[]>([]),
    [militaryEdit, setMilitaryEdit] = useState<{ kind: RecordKind; original?: MilitaryRecord; initial?: Draft }>(),
    [placement, setPlacement] = useState(''),
    [warning, setWarning] = useState('');
  const militaryRecord = s.military.records.find((item) => item.id === militaryId);
  const zoomProfile = s.military.settings?.zoom ?? defaultZoomProfile;
  const locations = useMemo(() => resolvePositions(s.military.records), [s.military.records]);
  const hiddenOrigins = useMemo(() => new Set(s.military.records.flatMap((item) =>
    item.kind === 'installation' && item.originFeatureId && !item.showOrigin ? [item.originFeatureId] : [])), [s.military.records]);
  const renderedFeatures = useMemo(() => hiddenOrigins.size ? s.features.filter((feature) => !hiddenOrigins.has(feature.id)) : s.features,
    [hiddenOrigins, s.features]);
  const [prefs, setPrefs] = useState(referencePreferences),
    [activeBasemap, setActiveBasemap] = useState<BasemapMode>('offline'),
    [basemapNotice, setBasemapNotice] = useState(''),
    [basemapAttempt, setBasemapAttempt] = useState(0),
    [terrainNotice, setTerrainNotice] = useState('');
  const [lid, layerId] = useState(s.layers[0]?.id ?? ''),
    [fid, featureId] = useState(''),
    [mode, setMode] = useState<Mode>('select'),
    [draft, setDraft] = useState<Position[]>([]),
    [vertex, editVertices] = useState(false);
  const [screen, setScreen] = useState<Screen | null>(null),
    [left, setLeft] = useState(window.innerWidth > 660),
    [right, setRight] = useState(false),
    [campaignOpen, setCampaignOpen] = useState(false),
    [airOpen, setAirOpen] = useState(false),
    [airMission, setAirMission] = useState<string>(),
    [airDraft, setAirDraft] = useState<Location[]>(),
    [ringsFor, setRingsFor] = useState<string>(),
    [showAir, setShowAir] = useState(true),
    [coords, setCoords] = useState<Position>([130, 17]),
    [zoom, setZoom] = useState(s.camera.zoom),
    [err, error] = useState(''),
    [group, setGroup] = useState(true),
    [showLand, setLand] = useState(true),
    [opacityPreview, setOpacityPreview] = useState<{ id: string; value: number } | null>(null);
  const plan = useRoutePlanner(s, map.current, ready, styleReady, militaryId, () => setRight(true));
  const terrain = useTerrainEnvironment(s);
  const [terrainMode, setTerrainMode] = useState<TerrainMode>('Off'), [probing, setProbing] = useState(false),
    [probe, setProbe] = useState<Position>(), [preview, setPreview] = useState<PreviewDisplay>(), [view, setView] = useState(0);
  const [crossingBounds, setCrossingBounds] = useState<[number, number, number, number]>();
  const [structures, setStructures] = useState<Structure[]>([]), [crossingStatus, setCrossingStatus] = useState(''),
    [crossingBusy, setCrossingBusy] = useState(false), [selectedCrossing, setSelectedCrossing] = useState('');
  const refreshCrossings = () => {
    const m = map.current;
    if (!m || m.getZoom() < 8) { setCrossingStatus('Zoom to a region to discover crossings.'); return; }
    const b = m.getBounds();
    setCrossingBounds([wrap(b.getWest()), Math.max(-85, b.getSouth()), wrap(b.getEast()), Math.min(85, b.getNorth())]);
  };
  const inspectCrossing = (item: Structure) => {
    setSelectedCrossing(item.id);
    map.current?.easeTo({ center: item.point, zoom: Math.max(9, map.current.getZoom()) });
  };
  const terrainOverrides = useMemo(() => overrideIndex(s.features, s.layers), [s.features, s.layers]);
  const representationOptions = useMemo(() => ({
    zoom, profile: perspective ? { ...zoomProfile, perspective } : zoomProfile, overrides, isolate,
  }), [zoom, zoomProfile, perspective, overrides, isolate]);
  const featuresByLayer = useMemo(() => {
    const index = new Map<string, Feature[]>();
    for (const feature of s.features) {
      if (!index.has(feature.layerId)) index.set(feature.layerId, []);
      index.get(feature.layerId)!.push(feature);
    }
    return index;
  }, [s.features]);
  const counts = useMemo(() => new Map([...featuresByLayer].map(([id, items]) => [id, items.length])), [featuresByLayer]);
  const l = s.layers.find((x) => x.id === lid) ?? s.layers[0],
    f = s.features.find((x) => x.id === fid),
    layerFeatures = featuresByLayer.get(l?.id ?? '') ?? [];
  const vertexCount = useMemo(() => f ? paths(f.geometry).reduce((sum, path) => sum + path.length, 0) : 0, [f?.geometry]);
  const siblings = l ? s.layers.filter((layer) => layerGroup(layer) === layerGroup(l)) : [];
  const layerOpacity = l && opacityPreview?.id === l.id ? opacityPreview.value : l?.opacity ?? 1;
  const raster = l?.raster;
  const rasterDetails = raster ? [raster.collection, raster.region, raster.scale,
    [raster.date, raster.endDate].filter(Boolean).join(' – ')].filter(Boolean).join(' · ') : '';
  const chooseLayer = (id: string) => {
    layerId(id);
    featureId('');
    setMilitaryId('');
    editVertices(false);
    setDraft([]);
    setMode('select');
  };
  const selectFeature = (v: Feature) => {
    if (!plan.draft) plan.clear();
    setMilitaryId('');
    featureId(v.id);
    layerId(v.layerId);
    setRight(true);
    editVertices(false);
  };
  const choose = (m: Mode) => {
    if (m !== 'select') plan.setPlot(false);
    setPlacement('');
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
      setWarning(checkTopology(g) ?? '');
      change((n) => n.features.push(v));
      choose('select');
      selectFeature(v);
    });
  const handleClick = (e: MapMouseEvent) => {
    if (!map.current) return;
    const p: Position = [wrap(e.lngLat.lng), e.lngLat.lat];
    if (airPlot.current) { airPlot.current([p[0], p[1]]); return; }
    if (mode === 'select' && map.current.getLayer(aviationPointLayer)) {
      const id = map.current.queryRenderedFeatures(e.point, { layers: [aviationPointLayer] })[0]?.properties.missionId;
      if (id) { setAirMission(String(id)); setAirOpen(true); setRight(true); return; }
    }
    if (probing && mode === 'select') {
      setProbe(p); setRight(true);
      return;
    }
    if (placement) {
      attempt(() => changeMilitary(reposition(s.military, placement, [p[0], p[1]])));
      setPlacement('');
      return;
    }
    if (mode === 'select') {
      if (vertex) return;
      if (plan.handleClick(e)) return;
      if (map.current.getLayer(crossingMapLayer)) {
        const id = map.current.queryRenderedFeatures(e.point, { layers: [crossingMapLayer] })[0]?.properties.crossingId;
        if (id) { setSelectedCrossing(String(id)); setLeft(true); return; }
      }
      const hits = map.current.queryRenderedFeatures(e.point);
      const counters = militaryStackHits(map.current, hits.filter((v) =>
        v.layer.id.startsWith('military:') && v.layer.id !== 'military:selected' && v.properties.militaryId)
        .map((v) => String(v.properties.militaryId)));
      setMilitaryHits(counters);
      const next = nextMilitaryHit(counters, militaryId);
      if (next) { selectMilitary(next); return; }
      const hit = hits.find((v) => v.layer.id.startsWith('edit:') && v.properties.fid);
      const v = s.features.find((x) => x.id === hit?.properties.fid);
      if (v) selectFeature(v);
      else { featureId(''); setMilitaryId(''); }
    } else if (mode === 'point') finish([p]);
    else setDraft((prev) => [...prev, p]);
  };
  const airPlot = useRef<((point: Location) => void) | undefined>(undefined);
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
    m.on('moveend', () => setView((n) => n + 1));
    m.on('click', (e) => handler.current(e));
    m.on('style.load', () => {
      styleReady.current = true;
      loaded((version) => version + 1);
    });
    m.on('error', (e) => {
      const source = 'sourceId' in e ? e.sourceId : undefined;
      if (source === elevationId) {
        setTerrainNotice('Elevation tiles are unavailable.');
      } else if (liveMode.current !== 'offline' && 'tile' in e &&
        (source === 'openmaptiles' || source === 'ne2_shaded' || !source)) {
        setBasemapNotice('Some online map tiles are unavailable.');
      } else if (liveMode.current !== 'offline' &&
        (source === 'openmaptiles' || source === 'ne2_shaded' || !source)) {
        console.warn('Online basemap failed:', e.error);
        liveMode.current = 'offline';
        styleReady.current = false;
        setActiveBasemap('offline');
        setBasemapNotice('Online basemap unavailable. Showing offline geography.');
        m.setStyle(offlineStyle, { diff: false });
      } else {
        error(e.error?.message ?? 'Map source failed.');
      }
    });
    const ro = new ResizeObserver(() => m.resize());
    ro.observe(canvas.current);
    return () => {
      ro.disconnect();
      m.remove();
      map.current = null;
    };
  }, []);
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const request = new AbortController();
    const switchStyle = (mode: BasemapMode, style: typeof offlineStyle) => {
      liveMode.current = mode;
      styleReady.current = false;
      setActiveBasemap(mode);
      m.setStyle(style, { diff: false });
    };
    setBasemapNotice('');
    if (prefs.mode === 'offline') {
      if (liveMode.current !== 'offline') switchStyle('offline', offlineStyle);
    } else {
      const mode = prefs.mode;
      setBasemapNotice('Loading online geography…');
      const timer = window.setTimeout(() => request.abort(), 8000);
      let obsolete = false;
      void fetchBasemap(mode, request.signal).then((style) => {
        if (obsolete) return;
        setBasemapNotice('');
        switchStyle(mode, style);
      }).catch(() => {
        if (obsolete) return;
        if (liveMode.current !== 'offline') switchStyle('offline', offlineStyle);
        setBasemapNotice('Online basemap unavailable. Showing offline geography.');
      }).finally(() => window.clearTimeout(timer));
      return () => { obsolete = true; request.abort(); window.clearTimeout(timer); };
    }
  }, [prefs.mode, basemapAttempt]);
  const updateReference = (patch: Partial<ReferencePreferences>) => {
    if ('hillshade' in patch) setTerrainNotice('');
    const next = { ...prefs, ...patch };
    setPrefs(next);
    try { localStorage.setItem(referenceKey, JSON.stringify(next)); } catch { /* optional preferences */ }
  };
  useEffect(() => {
    if (styleReady.current && map.current) {
      const layers = opacityPreview ? s.layers.map((layer) => layer.id === opacityPreview.id
        ? { ...layer, opacity: opacityPreview.value } : layer) : s.layers;
      renderScenario(map.current, { ...s, layers, features: renderedFeatures }, fid);
    }
  }, [ready, s.layers, fid, opacityPreview, renderedFeatures]);
  useEffect(() => {
    if (styleReady.current && map.current) renderMilitary(map.current, s.military.records, militaryId, militaryPrefs, representationOptions);
  }, [ready, s.military.records, militaryId, militaryPrefs, representationOptions, view]);
  useEffect(() => {
    if (styleReady.current && map.current)
      renderDraft(map.current, draft, mode === 'area' || mode === 'polygon');
  }, [ready, draft, mode]);
  useEffect(() => {
    if (styleReady.current && map.current)
      applyReferenceVisibility(map.current, activeBasemap, prefs, showLand);
  }, [ready, activeBasemap, prefs, showLand]);
  useEffect(() => {
    if (!crossingBounds || !terrain.ready) return;
    const controller = new AbortController();
    setCrossingBusy(true);
    void terrain.ensure(crossingBounds).then(() => discoverCrossingsInView(s, terrain.env.sources, s.campaignDate, crossingBounds, controller.signal))
      .then((items) => {
        if (controller.signal.aborted) return;
        setStructures(items); setCrossingStatus(new Set(items.map((item) => item.id)).size + ' crossings in the selected region.');
      })
      .catch((failure) => { if (!controller.signal.aborted) setCrossingStatus(message(failure)); })
      .finally(() => { if (!controller.signal.aborted) setCrossingBusy(false); });
    return () => controller.abort();
  }, [crossingBounds, s.features, s.layers, s.mobility, s.infrastructureConditions, s.campaignDate, terrain.env, terrain.ready]);
  useEffect(() => {
    if (styleReady.current && map.current) drawCrossings(map.current, s, structures);
  }, [ready, s.layers, s.features, s.infrastructureConditions, s.campaignDate, structures]);
  useEffect(() => {
    const m = map.current;
    if (!styleReady.current || !m) return;
    if (terrainMode === 'Off') { drawTerrainGrid(m, []); return; }
    if (terrainMode === 'Dataset coverage') { drawTerrainGrid(m, terrainCoverage(s.terrain.datasets)); return; }
    const b = m.getBounds(), bounds: [number, number, number, number] = [wrap(b.getWest()), Math.max(-85, b.getSouth()), wrap(b.getEast()), Math.min(85, b.getNorth())];
    let live = true;
    void terrain.ensure(bounds).then(() => { if (live && map.current && styleReady.current) drawTerrainGrid(map.current, terrainGrid(bounds, terrainMode, terrain.env.sources, terrainOverrides, s.campaignDate)); });
    return () => { live = false; };
  }, [ready, view, terrainMode, terrain.env, terrainOverrides, s.campaignDate, s.terrain.datasets]);
  useEffect(() => {
    const m = map.current;
    if (!styleReady.current || !m) return;
    const items = s.executions.flatMap((item) => {
      const order = s.orders.find((entry) => entry.id === item.orderId);
      return order && item.distanceMeters > 0 ? [{ order, distance: item.distanceMeters, status: item.status }] : [];
    });
    drawProgress(m, items, preview && s.orders.some((order) => order.id === preview.order.id) ? preview : undefined);
    const order = !plan.draft ? s.orders.find((order) => order.id === plan.selected) : undefined;
    const assessment = order && latestAssessment(s, order.id);
    drawObstacles(m, order, assessment?.orderRevision === order?.revision ? assessment?.diagnostics : []);

  }, [ready, s.executions, s.orders, s.assessments, plan.selected, !!plan.draft, preview]);
  useEffect(() => {
    if (styleReady.current && map.current) drawCampaign(map.current, s, campaignOpen ? f?.id : undefined);
  }, [ready, view, s.campaign, s.features, campaignOpen, f?.id]);
  const missionPlans = useMissionPlans(s);
  const airRings = useMemo(() => {
    const rings = ringsFor ? rangeRings(s, ringsFor) : [];
    const mission = s.aviation.missions.find((item) => item.id === airMission);
    const endurance = mission && airOpen ? enduranceRing(s, mission) : undefined;
    return endurance ? [...rings, endurance] : rings;
  }, [ringsFor, airMission, airOpen, s.military.records, s.aviation]);
  useEffect(() => {
    if (styleReady.current && map.current) drawAviation(map.current, s, { show: showAir, selectedMission: airOpen ? airMission : undefined, plans: missionPlans,
      rings: airRings, draft: airOpen ? airDraft : undefined, zoom });
  }, [ready, view, s.aviation, missionPlans, airRings, airDraft, airOpen, airMission, showAir, zoom >= 5]);
  useVertexHandles(map.current, f, !!(ready && vertex && l?.editable && l.visible && vertexCount <= vertexHandleLimit), setWarning, error);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (
        screen || militaryOpen || plan.workspace ||
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement
      )
        return;
      if (e.key === 'Escape') {
        if (plan.draft && plan.placement) plan.setPlacement(undefined);
        else if (plan.draft) plan.setPlot(false);
        setPlacement(''); choose('select');
      }
      if (e.key === 'Enter' && ['line', 'polygon'].includes(mode)) finish();
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        travel(e.shiftKey ? 'redo' : 'undo');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [screen, militaryOpen, mode, draft, l, plan.workspace, plan.draft, plan.placement]);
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
    const neighbor = siblings[siblings.indexOf(l) + d];
    if (!neighbor) return;
    change((n) => {
      const i = n.layers.findIndex((v) => v.id === l.id);
      const j = n.layers.findIndex((v) => v.id === neighbor.id);
      [n.layers[i], n.layers[j]] = [n.layers[j], n.layers[i]];
    });
  };
  const commitOpacity = (value: string) => {
    if (l && l.opacity !== Number(value) / 100) editLayer(l.id, { opacity: Number(value) / 100 });
    setOpacityPreview(null);
  };
  const measure =
    (mode === 'area' && draft.length >= 3) || (mode === 'distance' && draft.length >= 2);
  const selectMilitary = (id: string) => {
    if (!plan.draft) plan.clear();
    setMilitaryId(id);
    featureId('');
    setRight(true);
    choose('select');
  };
  const locateMilitary = (id: string) => {
    selectMilitary(id);
    const point = locations.get(id);
    if (point && map.current) map.current.easeTo({ center: point, zoom: Math.max(6, map.current.getZoom()) });
  };
  const beginPlacement = (id: string) => { plan.setPlot(false); locateMilitary(id); setPlacement(id); };
  const fitMilitary = (id: string) => {
    const militaryIndex = organizationIndex(s.military.records);
    const ids = [id, ...descendants(id, militaryIndex.physical).map((item) => item.id)];
    const points = ids.flatMap((key) => {
      const coordinates = locations.get(key);
      return coordinates ? [{ geometry: { type: 'Point' as const, coordinates } }] : [];
    });
    if (map.current && points.length) fit(map.current, points);
    selectMilitary(id);
  };
  const expandMap = (mode: Expansion) => setOverrides((old) => new Map(old).set(militaryId, mode));
  const planMilitary = (id: string) => attempt(() => {
    if (plan.draft) throw Error('Finish the active route edit first.');
    choose('select');
    plan.create(id);
    const point = locations.get(id);
    if (point && map.current) map.current.easeTo({ center: point, zoom: Math.max(7, map.current.getZoom()) });
    setMilitaryOpen(false);
  });
  const openMilitary = (record?: MilitaryRecord) => {
    setMilitaryEdit(record ? { kind: record.kind, original: record } : undefined);
    setMilitaryOpen(true);
  };
  const convertInstallation = (feature: Feature) => {
    if (feature.geometry.type !== 'Point') return;
    const existing = s.military.records.find((item) => item.kind === 'installation' && item.originFeatureId === feature.id);
    if (existing) { selectMilitary(existing.id); openMilitary(existing); return; }
    const [lon, lat] = feature.geometry.coordinates;
    setMilitaryEdit({ kind: 'installation', initial: {
      name: feature.name, source: typeof feature.properties.source === 'string' ? feature.properties.source : undefined,
      position: { mode: 'independent', coordinates: [lon, lat] }, sourceProperties: feature.properties, originFeatureId: feature.id,
    } });
    setMilitaryOpen(true);
  };
  const center = map.current?.getCenter();
  const militaryCenter: Location = center ? [wrap(center.lng), center.lat] : [s.camera.center[0], s.camera.center[1]];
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
        <button aria-label="Campaign clocks" className={'date' + (campaignOpen ? ' active' : '')} title="Regional campaign clocks, scheduled departures and advancement"
          onClick={() => { setCampaignOpen(!campaignOpen || !right); setRight(true); }}>
          {clock(s.campaignDate)}
          {s.campaign.regions.length > 1 && <small> · {s.campaign.regions.length} regions</small>}
          {s.campaign.transfers.length > 0 && <span className="badge" title="Formations held at a regional boundary">{s.campaign.transfers.length} pending</span>}
        </button>
        <button onClick={() => openMilitary()}>Military</button>
        <button className={airOpen ? 'active' : ''} title="Air missions, aircraft availability and airfields" onClick={() => { setAirOpen(!airOpen || !right); setRight(true); }}>
          Air operations
          {s.aviation.missions.some((item) => item.status === 'Interrupted' || (item.outcome && item.outcome.kind !== 'Recovered' && !item.outcome.resolution)) &&
            <span className="badge" title="Air missions awaiting adjudication">{s.aviation.missions.filter((item) => item.status === 'Interrupted' ||
              (item.outcome && item.outcome.kind !== 'Recovered' && !item.outcome.resolution)).length}</span>}
        </button>
        <button onClick={() => { choose('select'); plan.setWorkspace(true); }}>Movement orders</button>
        <button onClick={() => setScreen('import')}>
          <Icon name="import" />
          Import
        </button>
        {openShared && <button onClick={openShared}>Shared campaigns</button>}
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
              <div className="layers"><LayerGroups layers={s.layers} counts={counts} selected={l?.id}
                select={chooseLayer} toggle={(layer) => editLayer(layer.id, { visible: !layer.visible })} /></div>
            )}
            <RouteLayers s={s} plan={plan} />
            <TerrainPanel s={s} terrain={terrain} mode={terrainMode} setMode={setTerrainMode} probing={probing}
              fitBounds={([w, s, e, n]) => map.current?.fitBounds([w, Math.max(-85, s), e < w ? e + 360 : e, Math.min(85, n)], { padding: 45 })}
              setProbing={(on) => { setProbing(on); if (on) { choose('select'); setRight(true); } }} />
            <CrossingsPanel s={s} structures={structures} selected={structures.find((item) => item.id === selectedCrossing)}
              select={inspectCrossing} discover={refreshCrossings} busy={crossingBusy} status={crossingStatus} />
            <ReferenceControls prefs={prefs} update={updateReference} active={activeBasemap} notice={basemapNotice}
              terrainNotice={terrainNotice} showLand={showLand} setLand={setLand}
              retry={() => setBasemapAttempt((attempt) => attempt + 1)} />
            {!!s.military.records.length && <details className="reference-controls">
              <summary>Find military unit</summary>
              <MilitaryFinder records={s.military.records} selected={militaryId} select={(id) => { selectMilitary(id); locateMilitary(id); }} />
            </details>}
            {!!s.military.records.length && <details className="reference-controls">
              <summary>Military layers</summary>
              {militaryGroups.map((group) => <label key={group}><input type="checkbox" checked={militaryPrefs[group]}
                onChange={(event) => setMilitaryPrefs({ ...militaryPrefs, [group]: event.target.checked })} /> {groupLabel[group]}</label>)}
              <label><input type="checkbox" checked={showAir} onChange={(event) => setShowAir(event.target.checked)} /> Air missions</label>
              <label><input type="checkbox" checked={militaryPrefs.labels} onChange={(event) => setMilitaryPrefs({ ...militaryPrefs, labels: event.target.checked })} /> Unit labels</label>
              <label><input type="checkbox" checked={militaryPrefs.attached} onChange={(event) => setMilitaryPrefs({ ...militaryPrefs, attached: event.target.checked })} /> Show individual detail</label>
              <label><input type="checkbox" checked={militaryPrefs.indicators} onChange={(event) => setMilitaryPrefs({ ...militaryPrefs, indicators: event.target.checked })} /> Aggregation indicators</label>
              <label>Map perspective<select aria-label="Map perspective" value={perspective ?? zoomProfile.perspective}
                onChange={(event) => setPerspective(event.target.value as ZoomProfile['perspective'])}>
                {representationPolicies.map((item) => <option key={item}>{item}</option>)}
              </select></label>
              {(overrides.size > 0 || isolate || perspective) && <button type="button" onClick={() => {
                setOverrides(new Map()); setIsolate(undefined); setPerspective(undefined);
              }}>Restore automatic representation</button>}
            </details>}
            {l && (
              <section className="layercontrols">
                <div className="row">
                  <strong>{l.name}</strong>
                  {tool('settings', 'Layer settings', () => setScreen('layers'))}
                </div>
                {rasterDetails && <p>{rasterDetails}</p>}
                {['Roads', 'Railways', 'Rivers', 'Sea lanes', 'Crossings'].includes(l.kind) && <label>
                  <input type="checkbox" checked={!!l.referenceOnly} onChange={(event) => editLayer(l.id, { referenceOnly: event.target.checked })} /> Reference only
                </label>}
                <label className="range">
                  Opacity <span>{Math.round(layerOpacity * 100)}%</span>
                  <input
                    aria-label="Layer opacity"
                    type="range"
                    min={0}
                    max={100}
                    value={Math.round(layerOpacity * 100)}
                    onChange={(e) => setOpacityPreview({ id: l.id, value: Number(e.target.value) / 100 })}
                    onPointerUp={(e) => commitOpacity(e.currentTarget.value)}
                    onKeyUp={(e) => commitOpacity(e.currentTarget.value)}
                    onBlur={(e) => commitOpacity(e.currentTarget.value)}
                  />
                </label>
                <div className="actions">
                  <button disabled={siblings[0] === l} onClick={() => order(-1)}>
                    Raise
                  </button>
                  <button disabled={siblings.at(-1) === l} onClick={() => order(1)}>
                    Lower
                  </button>
                  {tool('fit', 'Fit layer', () => {
                    if (l.raster && map.current) fitRaster(map.current, l.raster);
                    else showFit(layerFeatures);
                  }, !l.raster && !layerFeatures.length)}
                </div>
              </section>
            )}
            <div className="sidefoot">
              <span>Scenario editor</span>
              <small>v0.9.0</small>
            </div>
          </aside>
        )}
        <section className="mapstage">
          <div ref={canvas} className="canvas" aria-label="Interactive Pacific map" data-basemap={activeBasemap} />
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
          {placement && <div className="drawbar"><span>Click the map to set the administrative position.</span>
            <button type="button" onClick={() => setPlacement('')}>Cancel repositioning</button></div>}
          <div className="attribution">
            {activeBasemap === 'offline' ? 'Natural Earth' : <>
              <a href="https://openfreemap.org/" target="_blank" rel="noreferrer">OpenFreeMap</a> ·{' '}
              <a href="https://openmaptiles.org/" target="_blank" rel="noreferrer">© OpenMapTiles</a> ·{' '}
              <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap contributors</a>
            </>}
            {prefs.hillshade && <> · <a href="https://mapterhorn.com/attribution/" target="_blank" rel="noreferrer">Mapterhorn elevation sources</a></>}
            {s.layers
              .filter((x) => x.visible && x.raster?.attribution)
              .map((x) => ' · ' + x.raster!.attribution)}
          </div>
        </section>
        {right && (
          <aside className={'right' + (plan.current ? ' route-sidebar' : '')}>
            <div className="panelhead">
              <h2>Inspector</h2>
              {tool('close', 'Close inspector', () => { plan.setPlot(false); plan.setPlacement(undefined); setRight(false); })}
            </div>
            {campaignOpen && <CampaignPanel s={s} terrain={terrain} selected={f} setPreview={setPreview}
              locate={(point) => map.current?.easeTo({ center: point, zoom: Math.max(9, map.current.getZoom()) })}
              fit={(b) => map.current?.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: 60 })}
              close={() => setCampaignOpen(false)} />}
            {airOpen && <AirOperationsPanel s={s} selected={airMission} select={setAirMission}
              setPlotting={(handler) => { airPlot.current = handler; }} setDraftPoints={setAirDraft}
              locate={(point) => map.current?.easeTo({ center: point, zoom: Math.max(7, map.current.getZoom()) })}
              close={() => { setAirOpen(false); airPlot.current = undefined; }} />}
            {probe && <TerrainInspector s={s} terrain={terrain} point={[probe[0], probe[1]]} locate={(point) => map.current?.easeTo({ center: point })}
              close={() => { setProbe(undefined); setProbing(false); }} />}
            {plan.current ? <OrderInspector key={plan.current.id} s={s} plan={plan} terrain={terrain} setPreview={setPreview}
              locate={(point) => map.current?.easeTo({ center: point })}
              openSubject={(id) => { const record = s.military.records.find((item) => item.id === id);
                if (record) { setMilitaryId(id); openMilitary(); } }} />
            : militaryRecord ? <>
              {militaryHits.length > 1 && militaryHits.includes(militaryId) && <MilitaryCounterList
                records={s.military.records} ids={militaryHits} selected={militaryId} select={selectMilitary} />}
              <MilitaryInspector record={militaryRecord} records={s.military.records}
              location={locations.get(militaryId)} open={() => openMilitary(militaryRecord)}
              locate={() => locateMilitary(militaryId)} reposition={() => beginPlacement(militaryId)} select={selectMilitary} lineage />
              <AviationSummary key={militaryId} s={s} record={militaryRecord} rings={ringsFor === militaryId} setRings={(on) => { setRingsFor(on ? militaryId : undefined); if (on) setShowAir(true); }}
                openMission={(id) => { setAirMission(id); setAirOpen(true); }} />
              {isEntity(militaryRecord) && <section><ResourcePanel key={militaryId} military={s.military} id={militaryId} commit={changeMilitary} /></section>}
              {isEntity(militaryRecord) && <section><LogisticsPanel key={'logistics:' + militaryId} military={s.military} id={militaryId}
                act={(action) => applyLogistics(s.military, action, changeMilitary)} /></section>}
              <section>
                <button type="button" onClick={() => openMilitary()}>Open in order of battle</button>
                {(militaryRecord.kind === 'ground' || militaryRecord.kind === 'naval' || militaryRecord.kind === 'ship') &&
                  militaryRecord.position.mode === 'independent' &&
                  <button type="button" onClick={() => planMilitary(militaryRecord.id)}>Plan movement</button>}
                <details className="mil-section"><summary>Formation display</summary>
                  <div className="actions">
                    <button type="button" onClick={() => expandMap('one')}>Expand one level</button>
                    <button type="button" onClick={() => expandMap('all')}>Show all subordinates</button>
                    <button type="button" onClick={() => expandMap('collapse')}>Collapse formation</button>
                    <button type="button" onClick={() => setIsolate(isolate === militaryId ? undefined : militaryId)}>{isolate === militaryId ? 'Stop isolating' : 'Isolate formation'}</button>
                    <button type="button" onClick={() => {
                      setOverrides((old) => { const next = new Map(old); next.delete(militaryId); return next; });
                      setIsolate(undefined);
                    }}>Use automatic display</button>
                  </div>
                </details>
              </section>
            </>
            : f ? (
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
                    disabled={!l?.editable || !l.visible || vertexCount > vertexHandleLimit}
                    onClick={() => {
                      choose('select');
                      editVertices(!vertex);
                    }}
                  >
                    {vertex ? 'Finish vertices' : 'Edit vertices'}
                  </button>
                </div>
                {l && l.kind in overrideLayers && <CorrectionForm key={f.id} feature={f} layer={l} />}
                {conditionLayer(l) && <ConditionPanel key={f.id} s={s} feature={f} />}
                {l?.kind === 'Installations' && f.geometry.type === 'Point' && <button type="button"
                  onClick={() => convertInstallation(f)}>Create military installation</button>}
                {vertexCount > vertexHandleLimit && <p>This feature has over {vertexHandleLimit} coordinates. Edit its GeoJSON in Details or use QGIS.</p>}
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
            {!militaryRecord && <FeatureList key={l?.id} features={layerFeatures} selected={f?.id} select={(feature) => {
              selectFeature(feature);
              showFit([feature]);
            }} />}
          </aside>
        )}
      </div>
      {(err || db.error) && (
        <div className="alert" role="alert">
          {db.error || err}
          {db.status === 'failed' && <button onClick={retrySave}>Retry save</button>}
          {db.status === 'conflict' && <button onClick={() => setScreen('scenario')}>Scenario files</button>}
          {!db.error && <button onClick={() => error('')} aria-label="Dismiss message">×</button>}
        </div>
      )}
      {warning && <div className="alert" role="status">{warning}<button type="button" onClick={() => setWarning('')}>Dismiss warning</button></div>}
      <div className="status">
        <span className="saved">
          <Icon name="check" size={14} />
          {{ clean: 'Saved locally', dirty: 'Unsaved changes', saving: 'Saving…', failed: 'Save failed', conflict: 'Save conflict' }[db.status]}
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
          warn={setWarning}
        />
      )}
      {plan.workspace && <OrderWorkspace s={s} plan={plan} />}
      {militaryOpen && <MilitaryWorkspace military={s.military} journal={s.journal} initialSelected={militaryId} initialEdit={militaryEdit}
        profiles={s.mobility.profiles} gameplay={{ summary: gameplaySummary(s),
          apply: (input, options) => changeScenario((current) => applyGameplayPackage(current, input, options)),
          remove: (options) => changeScenario((current) => removeGameplayPackage(current, options)) }}
        catalog={{ scenario: s, apply: (catalog, options) => changeScenario((current) => applyCatalog(current, catalog, options).scenario) }}
        center={militaryCenter} commit={changeMilitary} close={() => setMilitaryOpen(false)} download={download}
        locate={locateMilitary} reposition={beginPlacement} fitPhysical={fitMilitary} planMovement={planMilitary} />}
    </main>
  );
}
function App() {
  const { scenario, status } = useSyncExternalStore(state.subscribe, state.getState);
  const [err, setErr] = useState('');
  const [shared, setShared] = useState(sharedMode);
  const sharedAvailable = location.protocol !== 'file:';
  function changeMode(enabled: boolean) {
    setSharedLocation(enabled);
    setShared(enabled);
  }
  useEffect(() => {
    if (!shared && !state.getState().scenario) boot().catch((e) => setErr(message(e)));
  }, [shared]);
  useEffect(() => {
    if (status === 'clean') return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [status]);
  if (shared) return <SharedApp local={() => changeMode(false)} />;
  return scenario ? (
    <Editor key={scenario.id} s={scenario} openShared={sharedAvailable ? () => changeMode(true) : undefined} />
  ) : (
    <p role="status">{err || 'Opening Pacific Atlas…'}</p>
  );
}
createRoot(document.getElementById('root')!).render(<App />);
