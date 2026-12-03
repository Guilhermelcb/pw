import { useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import type { Map as GLMap, MapMouseEvent } from 'maplibre-gl';
import type { Scenario } from '../../../../packages/domain/model.js';
import { longitude, type Location } from '../../../../packages/domain/military/positions.js';
import { resolvePositions } from '../../../../packages/domain/military/operations.js';
import { editWaypoints, modesFor, newOrder, reviewState } from '../../../../packages/domain/movement/orders.js';
import { infrastructureIndex, snapCandidates, type SnapCandidate } from '../../../../packages/domain/movement/infrastructure.js';
import { infrastructureKinds, type InfrastructureKind, type MovementOrder, type Waypoint } from '../../../../packages/domain/movement/schema.js';
import { describeSubject } from '../../../../packages/domain/movement/subjects.js';
import { metresBetween, routeMetrics } from '../../../../packages/domain/movement/geometry.js';
import { fit } from '../map.js';
import { drawOrders, drawSnap } from './map.js';

type Draft = { order: MovementOrder; expected?: string };
export type RouteDisplay = { scope: 'All routes' | 'Subject routes' | 'Selected route' | 'Hidden'; status: string; domain: string; faction: string; cancelled: boolean };

export function useRoutePlanner(scenario: Scenario, map: GLMap | null, style: number, loadedStyle: MutableRefObject<boolean>, subjectId: string, show: () => void) {
  const [workspace, setWorkspace] = useState(false);
  const [selected, setSelected] = useState('');
  const [draft, setDraft] = useState<Draft>();
  const [plot, setPlot] = useState(true), [snap, setSnap] = useState(true);
  const [tolerance, setTolerance] = useState(12), [range, setRange] = useState<number>();
  const [kinds, setKinds] = useState<Set<InfrastructureKind>>(() => new Set(infrastructureKinds));
  const [snapIndex, setSnapIndex] = useState(0), [hover, setHover] = useState<SnapCandidate>();
  const [placement, setPlacement] = useState<string>();
  const [display, setDisplay] = useState<RouteDisplay>({ scope: 'All routes', status: '', domain: '', faction: '', cancelled: false });
  const dragging = useRef<string>(), didDrag = useRef(false);
  const current = draft?.order ?? scenario.orders.find((order) => order.id === selected);
  const subject = useMemo(() => current && describeSubject(scenario.military.records, current.subjectId), [scenario.military.records, current?.subjectId]);
  const modes = modesFor(scenario);
  const defaultMode = modes.find((mode) => mode.domain === subject?.domain && !mode.infrastructure)?.id ??
    modes.find((mode) => mode.domain === subject?.domain)?.id ?? 'off-road';
  const [mode, setMode] = useState('');
  const index = useMemo(() => draft && infrastructureIndex(scenario.features, scenario.layers), [!!draft, scenario.features, scenario.layers]);
  const installations = useMemo(() => {
    const poses = resolvePositions(scenario.military.records);
    return scenario.military.records.flatMap((item) => item.kind === 'installation' && poses.has(item.id)
      ? [{ name: item.name, coordinates: poses.get(item.id)!, installationId: item.id }] : []);
  }, [scenario.military.records]);
  const orders = useMemo(() => scenario.orders.map((order) => ({ order, state: reviewState(scenario, order) })),
    [scenario.orders, scenario.military.records, scenario.features, scenario.layers, scenario.movementModes]);
  const filtered = useMemo(() => {
    if (display.scope === 'Hidden') return [];
    return orders.filter(({ order, state }) => {
      if (state === 'Cancelled' && !display.cancelled && order.id !== selected) return false;
      if (display.scope === 'Selected route' && order.id !== selected) return false;
      if (display.scope === 'Subject routes' && order.subjectId !== (current?.subjectId ?? subjectId)) return false;
      const item = scenario.military.records.find((record) => record.id === order.subjectId);
      return (!display.status || display.status === state) &&
        (!display.faction || (item && 'factionId' in item && item.factionId === display.faction)) &&
        (!display.domain || (display.domain === 'ground' ? item?.kind === 'ground' : item?.kind === 'ship' || item?.kind === 'naval'));
    });
  }, [orders, display, selected, current?.subjectId, subjectId, scenario.military.records]);
  function update(order: MovementOrder) { setDraft((value) => value ? { ...value, order } : value); }
  function start(order: MovementOrder, expected?: string, plotOnMap = true) {
    setSelected(order.id);
    setDraft({ order, expected });
    setPlot(plotOnMap);
    setMode('');
    setWorkspace(false);
    setPlacement(undefined);
    show();
  }
  function choose(order: MovementOrder) {
    setSelected(order.id); setDraft(undefined); setWorkspace(false); setPlacement(undefined); show();
  }
  function cancel() {
    if (draft && !draft.expected) setSelected('');
    setDraft(undefined);
    setPlacement(undefined);
    setHover(undefined);
  }
  function fitOrder(order: MovementOrder) {
    if (!map) return;
    fit(map, [...routeMetrics(order).legs.filter((leg) => leg.vertices.length > 1).map(({ vertices }) => ({
      geometry: { type: 'LineString' as const, coordinates: vertices },
    })), ...order.waypoints.map((point) => ({ geometry: { type: 'Point' as const, coordinates: point.coordinates } }))]);
  }
  function getCandidate(e: MapMouseEvent, omit?: string) {
    const order = draft?.order;
    const coordinates: Location = [longitude(e.lngLat.lng), Math.max(-90, Math.min(90, e.lngLat.lat))];
    const free: SnapCandidate = { coordinates, name: '', kind: 'Waypoints', distance: Infinity };
    if (!order || !map || !index || !snap || e.originalEvent.shiftKey) return free;
    const project = ([lon, lat]: Location) => map.project([e.lngLat.lng + longitude(lon - e.lngLat.lng), lat]);
    const corners = [[-tolerance, -tolerance], [-tolerance, tolerance], [tolerance, -tolerance], [tolerance, tolerance]]
      .map(([x, y]) => map.unproject([e.point.x + x, e.point.y + y]));
    const bounds = { west: Math.min(...corners.map((item) => coordinates[0] + longitude(item.lng - e.lngLat.lng))),
      east: Math.max(...corners.map((item) => coordinates[0] + longitude(item.lng - e.lngLat.lng))),
      south: Math.min(...corners.map((item) => item.lat)), north: Math.max(...corners.map((item) => item.lat)) };
    const options = snapCandidates(index, e.point, project, { tolerance, kinds, bounds, origin: coordinates, maxMetres: range });
    const near = (point: Location) => {
      const screen = project(point);
      return Math.hypot(screen.x - e.point.x, screen.y - e.point.y);
    };
    if (kinds.has('Waypoints')) {
      for (const point of order.waypoints) {
        if (point.id === omit) continue;
        const distance = near(point.coordinates);
        if (distance <= tolerance && (range === undefined || metresBetween(coordinates, point.coordinates) <= range))
          options.push({ ...point, distance, name: point.label || 'Route waypoint', kind: 'Waypoints' });
      }
    }
    if (kinds.has('Installations')) for (const item of installations) {
      const distance = near(item.coordinates);
      if (distance <= tolerance && (range === undefined || metresBetween(coordinates, item.coordinates) <= range))
        options.push({ ...item, distance, kind: 'Installations' });
    }
    options.sort((a, b) => a.distance - b.distance);
    return options[snapIndex % options.length] ?? free;
  }

  const waypoint = (candidate: SnapCandidate, id: string = crypto.randomUUID()): Waypoint =>
    ({ id, coordinates: candidate.coordinates, infrastructure: candidate.infrastructure, installationId: candidate.installationId });
  function movePoint(order: MovementOrder, id: string, candidate: SnapCandidate) {
    const first = order.waypoints[0]?.id === id;
    const next = editWaypoints(order, order.waypoints.map((item) => item.id === id ? { ...item, ...waypoint(candidate, id) } : item), mode || defaultMode);
    return first ? { ...next, origin: { ...next.origin, coordinates: candidate.coordinates } } : next;
  }
  function handleClick(e: MapMouseEvent) {
    if (!map) return false;
    if (didDrag.current) { didDrag.current = false; return true; }
    if (draft && (plot || placement)) {
      if (!placement && map.getLayer('route:handles') && map.queryRenderedFeatures(e.point, { layers: ['route:handles'] })
        .some((hit) => hit.properties.orderId === draft.order.id)) return true;
      const candidate = getCandidate(e, placement);
      if (placement) {
        update(movePoint(draft.order, placement, candidate));
        setPlacement(undefined);
      } else update(editWaypoints(draft.order, [...draft.order.waypoints, waypoint(candidate)], mode || defaultMode));
      return true;
    }
    if (draft) return false;
    if (map.getLayer('route:lines') && !map.queryRenderedFeatures(e.point).some((hit) => hit.layer.id.startsWith('military:'))) {
      const hit = map.queryRenderedFeatures(e.point, { layers: ['route:handles', 'route:lines'] })[0];
      const item = scenario.orders.find((order) => order.id === hit?.properties.orderId);
      if (item) { choose(item); return true; }
    }
    return false;
  }
  const interactions = useRef({ move: (event: MapMouseEvent) => { void event; }, down: (event: MapMouseEvent) => { void event; } });
  interactions.current = {
    move(e) {
      if (!draft || (!plot && !placement && !dragging.current)) return;
      const candidate = getCandidate(e, dragging.current ?? placement);
      if (dragging.current) {
        didDrag.current = true;
        update(movePoint(draft.order, dragging.current, candidate));
      }
      setHover(candidate);
    },
    down(e) {
      if (!map || !draft || e.originalEvent.button !== 0 || placement || !map.getLayer('route:handles')) return;
      const hit = map.queryRenderedFeatures(e.point, { layers: ['route:handles'] }).find((item) => item.properties.orderId === draft.order.id);
      if (!hit || hit.properties.waypointId === draft.order.waypoints[0]?.id && draft.order.origin.type === 'Current position') return;
      dragging.current = String(hit.properties.waypointId);
      didDrag.current = false;
      e.preventDefault();
    },
  };
  useEffect(() => {
    if (!map) return;
    const move = (e: MapMouseEvent) => interactions.current.move(e), down = (e: MapMouseEvent) => interactions.current.down(e);
    const up = () => { dragging.current = undefined; setTimeout(() => { didDrag.current = false; }, 100); };
    map.on('mousemove', move);
    map.on('mousedown', down);
    window.addEventListener('mouseup', up);
    return () => { map.off('mousemove', move); map.off('mousedown', down); window.removeEventListener('mouseup', up); };
  }, [map]);
  useEffect(() => {
    if (map && style && loadedStyle.current) drawOrders(map, filtered, selected, draft?.order);
  }, [map, style, loadedStyle, filtered, selected, draft?.order]);
  useEffect(() => {
    if (map && style && loadedStyle.current) drawSnap(map, draft && (plot || placement) ? hover : undefined,
      plot && !placement ? draft?.order.waypoints.at(-1)?.coordinates : undefined);
  }, [map, style, loadedStyle, hover, plot, placement, draft?.order.waypoints]);
  return { current, subject, modes, defaultMode, selected, select: choose, clear: () => setSelected(''), draft, show, update, start, cancel, plot, setPlot, mode, setMode,
    snap, setSnap, tolerance, setTolerance, range, setRange, kinds, setKinds, hover, setHover, nextSnap: () => setSnapIndex((i) => i + 1),
    placement, setPlacement, display, setDisplay, workspace, setWorkspace, orders, fitOrder, handleClick,
    create: (id: string) => start(newOrder(scenario, id)) };
}
export type Planner = ReturnType<typeof useRoutePlanner>;
