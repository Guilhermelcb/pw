import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Fix } from '../diagnostic.js';
import type { Map as GLMap, MapMouseEvent } from 'maplibre-gl';
import { featureSchema, type Feature, type Scenario } from '../../../../packages/domain/model.js';
import { wrap } from '../../../../packages/domain/gis.js';
import { isEntity, militaryRecordSchema, type MilitaryRecord } from '../../../../packages/domain/military/schema.js';
import { resolvePoses, type Location } from '../../../../packages/domain/military/positions.js';
import { defaultZoomProfile } from '../../../../packages/domain/military/representation.js';
import type { MovementOrder } from '../../../../packages/domain/movement/schema.js';
import { latestAssessment } from '../../../../packages/domain/movement/execution.js';
import { subjectTime } from '../../../../packages/domain/campaign/clocks.js';
import type { CampaignRole, SharedSnapshot } from '../../../../packages/shared-campaign/protocol.js';
import { createMap, fit, home } from '../map.js';
import { renderScenario } from '../scenario-renderer.js';
import { defaultMilitaryMapPrefs, renderMilitary } from '../military/map.js';
import { MilitaryInspector } from '../military/workspace.js';
import { RecordForm } from '../military/record-form.js';
import { ResourcePanel } from '../military/resource-panel.js';
import { LogisticsPanel, touchedRecords } from '../military/logistics-panel.js';
import { useRoutePlanner } from '../movement/planner.js';
import { OrderInspector } from '../movement/panels.js';
import { drawProgress } from '../movement/map.js';
import { drawAviation, aviationPointLayer } from '../aviation/map.js';
import { AirOperationsPanel, useMissionPlans } from '../aviation/panel.js';
import { AviationSummary } from '../aviation/inspector.js';
import { enduranceRing, rangeRings } from '../../../../packages/domain/aviation/overlays.js';
import { drawCampaign } from '../campaign/map.js';
import { clock } from '../campaign/panel.js';
import { conditionLayer, ConditionPanel } from '../terrain/panels.js';
import { download, message } from '../forms.js';
import { changedMission, SharedError, sharedAPI, useSharedCampaign, type Operation } from './client.js';
import { SharedAdvancement } from './advancement.js';
import { drawIntelligence, intelPointLayer } from './intel-map.js';
import { ActivityFeed, IntelList, MovementFeasibility, movementPayload, PlayerOrders, RecordAttributes } from './player.js';
import { AdjudicationPanel, IntelligencePanel, ParticipationPanel, ReviewQueue } from './play-admin.js';
import { administrativeRoles } from '../../../../packages/shared-campaign/play.js';
import { SharedAdministration, SharedExecutionControls, SharedMissionControls, SharedRecordActions } from './admin.js';
import { MilitaryFinder } from '../military/finder.js';
import { recordLabels } from '../military/fields.js';
import { RecordList } from '../record-list.js';

const adminPanels = ['Military records', 'Geographical features', 'Movement orders', 'Air operations', 'Regional clocks', 'Administration',
  'Players', 'Intelligence', 'Review queue', 'Adjudication', 'Activity'] as const;
const playerPanels = ['Forces', 'Intelligence', 'Orders', 'Activity', 'Geographical features', 'Regional clocks'] as const;
type Panel = typeof adminPanels[number] | typeof playerPanels[number];
const roleNames: Record<CampaignRole, string> = { owner: 'Owner', admin: 'Administrator', player: 'Player', observer: 'Observer' };
const visibilityNames: Record<SharedSnapshot['visibility'], string> = { 'administrator-only': 'Administrator-only', restricted: 'Restricted player views',
  'unrestricted-testing': 'Unrestricted testing' };
const labelsKey = 'atlas.shared.labels';

export function SharedWorkspace({ id, showLobby }: { id: string; showLobby: () => void }) {
  const { snapshot, accept, problem, connection } = useSharedCampaign(id);
  const [previewing, setPreviewing] = useState('');
  if (snapshot && previewing && administrativeRoles.has(snapshot.role))
    return <PlayerPreview id={id} userId={previewing} close={() => setPreviewing('')} showLobby={showLobby} />;
  if (!snapshot) return <section className="shared-lobby">
    {problem ? <p role="alert">{message(problem)}</p> : <p role="status">Loading shared campaign…</p>}
    <div className="actions">
      <button type="button" onClick={showLobby}>Back to campaigns</button>
      {problem instanceof SharedError && problem.status === 401 && <a href={sharedAPI.login()}>Sign in with Discord</a>}
    </div>
  </section>;
  return <SharedMap snapshot={snapshot} accept={(change) => accept.current?.(change)} connection={connection} showLobby={showLobby} preview={setPreviewing} />;
}

/** An administrator's look at a player's view. It is the server's restricted read model for that player, not a client-side filter. */
function PlayerPreview({ id, userId, close, showLobby }: { id: string; userId: string; close: () => void; showLobby: () => void }) {
  const [snapshot, setSnapshot] = useState<SharedSnapshot>();
  const [error, setError] = useState('');
  const [attempt, reload] = useState(0);
  useEffect(() => {
    let active = true;
    setError('');
    sharedAPI.playerView(id, userId).then((value) => { if (active) setSnapshot(value); }, (failure: unknown) => { if (active) setError(message(failure)); });
    return () => { active = false; };
  }, [id, userId, attempt]);
  if (!snapshot) return <section className="shared-lobby">
    {error ? <p role="alert">{error}</p> : <p role="status">Loading the player's view…</p>}
    <button type="button" onClick={close}>Back to administration</button>
  </section>;
  return <SharedMap key={snapshot.revision + ':' + attempt} snapshot={snapshot} accept={() => undefined} connection="Live" showLobby={showLobby}
    previewOf={{ close, refresh: () => reload((old) => old + 1) }} />;
}

function SharedMap({ snapshot, accept, connection, showLobby, preview, previewOf }: {
  snapshot: SharedSnapshot;
  accept: NonNullable<ReturnType<typeof useSharedCampaign>['accept']['current']>;
  connection: ReturnType<typeof useSharedCampaign>['connection'];
  showLobby: () => void;
  preview?: (userId: string) => void;
  previewOf?: { close: () => void; refresh: () => void };
}) {
  const { scenario: s, role, id, play } = snapshot;
  const administrator = administrativeRoles.has(role) && !previewOf;
  const editable = administrator;
  const playing = !administrator;
  const panels: readonly Panel[] = administrator ? adminPanels : playerPanels;
  const control = useMemo(() => new Map(play.control.map((entry) => [entry.id, entry])), [play.control]);
  const [panel, setPanel] = useState<Panel>(administrator ? 'Military records' : 'Forces');
  const [intelId, selectIntel] = useState('');
  const [route, setRoute] = useState<Location[]>();
  const [revising, setRevising] = useState<{ id: string; expected: string }>();
  const [recordId, selectRecord] = useState('');
  const [featureId, selectFeature] = useState('');
  const [missionId, selectMission] = useState<string>();
  const [draftAir, setDraftAir] = useState<Location[]>();
  const [ringsId, setRingsId] = useState('');
  const [edit, setEdit] = useState<MilitaryRecord>();
  const [stack, setStack] = useState<string[]>([]);
  const [checked, setChecked] = useState<string[]>([]);
  const [labels, setLabels] = useState(() => {
    try { return localStorage.getItem(labelsKey) === 'true'; } catch { return false; }
  });
  const [error, setError] = useState('');
  const [mapError, setMapError] = useState('');
  const ref = useRef<HTMLDivElement>(null);
  const picker = useRef<((point: Location) => void) | undefined>();
  const ready = useRef(false);
  const [map, setMap] = useState<GLMap | null>(null);
  const [style, setStyle] = useState(0);
  const [view, updateView] = useState(0);
  const [zoom, setZoom] = useState(s.camera.zoom);
  const records = s.military.records;
  const poses = useMemo(() => resolvePoses(records), [records]);
  const orderNames = useMemo(() => new Map(s.orders.map((order) => [order.id, order])), [s.orders]);
  const record = records.find((item) => item.id === recordId);
  const feature = s.features.find((item) => item.id === featureId);
  const layer = s.layers.find((item) => item.id === feature?.layerId);
  const position = poses.get(recordId)?.coordinates;
  const missionPlans = useMissionPlans(s);
  const profile = s.military.settings?.zoom ?? defaultZoomProfile;
  const options = useMemo(() => ({ zoom, profile }), [zoom, profile]);
  const prefs = useMemo(() => ({ ...defaultMilitaryMapPrefs, labels }), [labels]);
  const orders = useRoutePlanner(s, map, style, ready, recordId, () => setPanel(administrator ? 'Movement orders' : 'Orders'));
  const track = useMemo(() => s.executions.flatMap((entry) => {
    const order = orderNames.get(entry.orderId);
    return order && entry.status !== 'Cancelled' ? [{ order, distance: entry.distanceMeters, status: entry.status }] : [];
  }), [orderNames, s.executions]);
  const hidden = useMemo(() => new Set(records.flatMap((entry) =>
    entry.kind === 'installation' && entry.originFeatureId && !entry.showOrigin ? [entry.originFeatureId] : [])), [records]);
  const visibleFeatures = useMemo(() => hidden.size ? s.features.filter((entry) => !hidden.has(entry.id)) : s.features, [s.features, hidden]);
  const rings = useMemo(() => {
    if (!ringsId) return [];
    const live = s.aviation.missions.find((entry) => entry.id === missionId && entry.status === 'Active');
    const endurance = live && enduranceRing(s, live);
    return [...rangeRings(s, ringsId), ...(endurance ? [endurance] : [])];
  }, [s.aviation.missions, records, ringsId, missionId]);

  function setPanelAndPlot(next: Panel) {
    if (next !== 'Air operations') picker.current = undefined;
    if (next !== 'Orders' && next !== 'Review queue') setRoute(undefined);
    if (next !== 'Movement orders' && next !== 'Orders') {
      orders.setPlot(false);
      orders.setPlacement(undefined);
    }
    setPanel(next);
  }

  function inspectRecord(next: string) {
    if (next !== recordId) setEdit(undefined);
    selectRecord(next);
    setPanelAndPlot(administrator ? 'Military records' : 'Forces');
  }

  const mapClick = useRef<(event: MapMouseEvent) => void>();
  mapClick.current = (event) => {
    if (!map || !ready.current) return;
    if (picker.current) { picker.current([wrap(event.lngLat.lng), event.lngLat.lat]); return; }
    if ((panel === 'Movement orders' || panel === 'Orders') && orders.handleClick(event)) return;
    setStack([]);
    const hits = map.queryRenderedFeatures(event.point);
    const contact = hits.find((hit) => hit.layer.id === intelPointLayer)?.properties.intelId;
    if (contact) { selectIntel(String(contact)); setPanelAndPlot('Intelligence'); return; }
    const air = hits.find((hit) => hit.layer.id === aviationPointLayer)?.properties.missionId;
    if (air) { selectMission(String(air)); setPanelAndPlot('Air operations'); return; }
    const ids = [...new Set(hits.flatMap((hit) =>
      hit.layer.id.startsWith('military:') && hit.layer.id !== 'military:selected' && hit.properties.militaryId ? [String(hit.properties.militaryId)] : []))];
    if (ids.length) {
      setStack(ids.length > 1 ? ids : []);
      const current = ids.indexOf(recordId);
      inspectRecord(ids[(current + 1) % ids.length]);
      return;
    }
    const order = orderNames.get(String(hits.find((hit) => hit.layer.id === 'route:lines')?.properties.orderId));
    if (order && !orders.draft) { orders.select(order); return; }
    const geographic = hits.find((hit) => hit.layer.id.startsWith('edit:'))?.properties.fid;
    if (geographic) { selectFeature(String(geographic)); setPanelAndPlot('Geographical features'); }
  };

  useEffect(() => {
    if (!ref.current) return;
    let instance: GLMap;
    try { instance = createMap(ref.current, s.camera); }
    catch (failure) { setMapError('Map unavailable. ' + message(failure)); return; }
    setMap(instance);
    instance.on('style.load', () => { ready.current = true; setStyle((current) => current + 1); });
    instance.on('moveend', () => { setZoom(instance.getZoom()); updateView((current) => current + 1); });
    instance.on('click', (event) => mapClick.current?.(event));
    const observer = new ResizeObserver(() => instance.resize());
    observer.observe(ref.current);
    return () => { ready.current = false; observer.disconnect(); instance.remove(); };
  }, []);
  useEffect(() => {
    if (map && ready.current) renderScenario(map, { ...s, features: visibleFeatures }, featureId);
  }, [map, style, s.layers, visibleFeatures, featureId]);
  useEffect(() => {
    if (map && ready.current) renderMilitary(map, records, recordId, prefs, options);
  }, [map, style, view, records, recordId, prefs, options]);
  useEffect(() => {
    if (map && ready.current) drawProgress(map, track);
  }, [map, style, track]);
  useEffect(() => {
    if (map && ready.current) drawAviation(map, s, { show: true, selectedMission: missionId, plans: missionPlans, rings, draft: draftAir, zoom });
  }, [map, style, s.aviation.missions, missionId, missionPlans, rings, draftAir, zoom]);
  useEffect(() => {
    if (map && ready.current) drawCampaign(map, s);
  }, [map, style, s.campaign.regions, s.features]);
  useEffect(() => {
    if (map && ready.current) drawIntelligence(map, play.intelligence, intelId, route);
  }, [map, style, play.intelligence, intelId, route]);

  const locate = (point: Location) => map?.easeTo({ center: point, zoom: Math.max(7, map.getZoom()) });
  const submit = async (operation: Operation) => {
    if (connection !== 'Live') throw Error('The connection is recovering. Wait for live updates before saving.');
    const change = await sharedAPI.operation(id, operation);
    accept(change);
    return change;
  };
  const doExport = async () => {
    setError('');
    try { download(s.name + (playing ? '.player-view.json' : '.pw4.json'), await sharedAPI.export(id)); }
    catch (failure) { setError(message(failure)); }
  };
  const doAdministration = async () => {
    setError('');
    try { download(s.name + '.administration.json', await sharedAPI.administration(id)); }
    catch (failure) { setError(message(failure)); }
  };
  const describeRecord = (item: MilitaryRecord) => recordLabels[item.kind] + (playing ? control.get(item.id)?.order ? ' · under your command'
    : control.get(item.id)?.view ? ' · visible to you' : '' : '');
  const listTab = (name: Panel) => (
    <button key={name} type="button" className={panel === name ? 'active' : ''} aria-pressed={panel === name} onClick={() => setPanelAndPlot(name)}>
      {name}
    </button>
  );

  return <>
    <div className="shared-banner">
      <div><h1>{snapshot.name}</h1><p>{visibilityNames[snapshot.visibility]} · {previewOf ? 'Preview of ' + snapshot.viewer.name + ' (' + roleNames[snapshot.viewer.role] + ')'
        : roleNames[role] + (playing ? ' workspace' : ' workspace')}</p></div>
      <span className="flex" />
      {previewOf ? <>
        <p role="status" className="shared-preview-note">Read-only preview built by the server from this player's permissions.</p>
        <button type="button" onClick={previewOf.refresh}>Refresh preview</button>
        <button type="button" className="primary" onClick={previewOf.close}>Back to administration</button>
      </> : <>
        <button type="button" onClick={showLobby}>All campaigns</button>
        <button type="button" className="outlined" onClick={() => void doExport()}>{playing ? 'Export my view' : 'Export portable scenario'}</button>
        {administrator && <button type="button" className="outlined" onClick={() => void doAdministration()}>Export administration</button>}
      </>}
    </div>
    <div className="body shared-body">
      <section className="mapstage shared-canvas" aria-label="Shared campaign map">
        <div className="canvas" data-basemap="offline" ref={ref} />
        {mapError && <p role="alert" className="shared-map-error">{mapError}</p>}
        <div className="mapnav">
          <button type="button" aria-label="Zoom in" onClick={() => map?.zoomIn()}>+</button>
          <button type="button" aria-label="Zoom out" onClick={() => map?.zoomOut()}>−</button>
          <button type="button" onClick={() => { if (map) home(map); }}>Theater view</button>
        </div>
        <div className="attribution">Natural Earth</div>
      </section>
      <aside className="right shared-panel" aria-label="Campaign inspector">
        <nav className="shared-views" aria-label="Shared campaign views">{panels.filter((name) => editable || name !== 'Administration').map(listTab)}</nav>
        <label className="check shared-labels"><input type="checkbox" checked={labels} onChange={(event) => {
          setLabels(event.target.checked);
          try { localStorage.setItem(labelsKey, String(event.target.checked)); } catch { /* Optional display preference. */ }
        }} /> Military unit labels</label>
        {(panel === 'Military records' || panel === 'Forces') && <>
          {stack.length > 1 && <section aria-label="Military counter stack">
            <h2>Counter stack ({stack.length})</h2>
            {stack.map((item) => <button type="button" className="entry" key={item} aria-pressed={item === recordId} onClick={() => inspectRecord(item)}>
              {records.find((candidate) => candidate.id === item)?.name ?? item}
            </button>)}
          </section>}
          {playing && <section aria-label="Formations under your command">
            <h2>Under your command</h2>
            <div className="shared-list">{records.filter((item) => control.get(item.id)?.order).map((item) =>
              <button type="button" className="entry" key={item.id} aria-pressed={item.id === recordId} onClick={() => inspectRecord(item.id)}>
                {item.name}<small>{describeRecord(item)}</small></button>)}</div>
          </section>}
          <MilitaryFinder records={records} selected={recordId} select={inspectRecord} />
          {record && <>
            <MilitaryInspector record={record} records={records} location={position} select={inspectRecord} lineage
              locate={() => { if (position) locate(position); }} open={editable ? () => setEdit(record) : undefined} />
            {edit?.id === record.id && <section aria-label="Edit military record">
              <RecordForm key={edit.revision} kind={edit.kind} original={edit} records={records}
                location={position ?? [s.camera.center[0], s.camera.center[1]]} resolvedHeading={poses.get(recordId)?.heading}
                save={async (draft) => {
                  await submit({ kind: 'military.save', record: militaryRecordSchema.parse(draft), expected: edit.revision });
                  setEdit(undefined);
                }} cancel={() => setEdit(undefined)} />
            </section>}
            {playing && !previewOf && <RecordAttributes key={record.revision} id={id} record={record} settings={play.settings[0]}
              canEdit={!!control.get(record.id)?.edit && role === 'player'} />}
            {editable && <>
              <label className="check"><input type="checkbox" checked={checked.includes(record.id)} onChange={(event) =>
                setChecked(event.target.checked ? [...checked, record.id] : checked.filter((item) => item !== record.id))} /> Include in bulk selection ({checked.length})</label>
              <SharedRecordActions key={'actions:' + record.id} s={s} record={record} submit={submit} pick={(handler) => {
                picker.current = (point) => { picker.current = undefined; handler(point); };
              }} />
            </>}
            <AviationSummary key={record.id} s={s} record={record} rings={ringsId === record.id}
              setRings={(on) => setRingsId(on ? record.id : '')}
              openMission={(mission) => { selectMission(mission); setPanelAndPlot('Air operations'); }}
              readOnly />
            {isEntity(record) && <section><ResourcePanel key={record.id} military={s.military} id={record.id}
              setQuantity={editable ? async (entityId, resourceId, quantity, reason, expected) => {
                await submit({ kind: 'resource.adjust', entityId, resourceId, quantity, reason, expected });
              } : undefined} /></section>}
            {isEntity(record) && <section><LogisticsPanel key={'logistics:' + record.id} military={s.military} id={record.id} selection={checked}
              pick={editable ? (handler) => { picker.current = (point) => { picker.current = undefined; handler(point); }; } : undefined}
              act={editable ? async (action) => {
                const expected = Object.fromEntries(touchedRecords(action).flatMap((item) => {
                  const revision = s.military.records.find((entry) => entry.id === item)?.revision;
                  return revision ? [[item, revision]] : [];
                }));
                await submit({ ...action, expected });
              } : undefined} /></section>}
          </>}
        </>}
        {panel === 'Geographical features' && <>
          <section><RecordList ariaLabel="Search geographical features" items={s.features} selected={featureId} select={selectFeature} /></section>
          {feature && <section aria-label="Feature inspector">
            <span className="eyebrow">{feature.geometry.type}</span><h2>{feature.name}</h2>
            <p>{layer?.name}</p>
            <button type="button" onClick={() => { if (map) fit(map, [feature]); }}>Fit feature</button>
            {editable && layer?.editable && <FeatureEditor key={feature.id} feature={feature} save={async (next, expected) => {
              await submit({ kind: 'feature.save', feature: next, expected });
            }} />}
            {editable && layer?.editable && <button type="button" className="danger" onClick={async () => {
              if (!window.confirm('Delete ' + feature.name + '? You can reverse this in the change history.')) return;
              try { await submit({ kind: 'feature.delete', featureId: feature.id, expected: feature.updatedAt }); selectFeature(''); }
              catch (failure) { window.alert(failure instanceof Error ? failure.message : String(failure)); }
            }}>Delete feature</button>}
            {conditionLayer(layer) && <ConditionPanel key={feature.id} s={s} feature={feature} readOnly={!editable}
              persist={async (condition, expected) => { await submit({ kind: 'condition.save', condition, expected }); }} />}
          </section>}
        </>}
        {panel === 'Movement orders' && <>
          <section>
            {editable && <NewMovement scenario={s} disabled={!!orders.draft} create={orders.create} />}
            <RecordList ariaLabel="Search movement orders" items={s.orders} selected={orders.selected}
              select={(key) => { const order = orderNames.get(key); if (order && !orders.draft) orders.select(order); }}
              describe={(item) => item.status} />
          </section>
          {orders.current && <OrderInspector key={orders.current.id} s={s} plan={orders} locate={locate} openSubject={inspectRecord}
            setPreview={() => undefined} shared={{
              save: editable ? async (order, status, expected) => { await submit({ kind: 'order.save', order, status, expected }); } : undefined,
            }} />}
          {orders.current && !orders.draft && <SharedAssessment key={orders.current.id} scenario={s} order={orders.current}
            assess={editable ? async (orderId, expected, requestedKnots) => {
              await submit({ kind: 'order.assess', orderId, expected, requestedKnots });
            } : undefined} />}
          {orders.current && <OrderDeparture key={orders.current.id} scenario={s} order={orders.current} editable={editable && !orders.draft}
            schedule={async (departureAt, reason, expected) => {
              await submit({ kind: 'order.schedule', orderId: orders.current!.id, departureAt, expected, reason });
            }} />}
          {editable && orders.current && !orders.draft && <SharedExecutionControls key={'exec:' + orders.current.id} s={s} orderId={orders.current.id} submit={submit} />}
        </>}
        {panel === 'Air operations' && <AirOperationsPanel s={s} selected={missionId} select={selectMission} setDraftPoints={setDraftAir}
          setPlotting={(handler) => { picker.current = handler; }} locate={locate} close={() => setPanelAndPlot('Military records')} shared={{
            save: editable ? async (mission, expected, action) => changedMission(await submit({ kind: 'air.save', mission, action, expected })) : undefined,
          }} />}
        {panel === 'Air operations' && editable && missionId && <SharedMissionControls key={'air:' + missionId} s={s} missionId={missionId} submit={submit} />}
        {panel === 'Administration' && editable && <SharedAdministration id={id} s={s} revision={snapshot.revision} submit={submit} accept={accept} checked={checked} />}
        {panel === 'Regional clocks' && <SharedAdvancement snapshot={snapshot} accept={accept} canEdit={connection === 'Live' && editable} />}
        {panel === 'Intelligence' && (administrator
          ? <IntelligencePanel snapshot={snapshot} accept={accept} locate={locate} selected={intelId} select={selectIntel}
            setPicker={(handler) => { picker.current = handler; }} />
          : <IntelList contacts={play.intelligence} selected={intelId} select={selectIntel} locate={locate} />)}
        {panel === 'Orders' && <>
          <PlayerOrders snapshot={snapshot} planner={orders} revising={revising} setRevising={setRevising} observer={role !== 'player' || !!previewOf}
            setDraftPoints={setRoute} setPicker={(handler) => { picker.current = handler; }} />
          {orders.draft && orders.current && <>
            <OrderInspector key={orders.current.id} s={s} plan={orders} locate={locate} openSubject={inspectRecord} setPreview={() => undefined} shared={{
              draftLabel: 'Save draft order', readyLabel: 'Submit for approval',
              save: async (order, status) => {
                await sharedAPI.player(id, { kind: 'submission.save', id: revising?.id, expected: revising?.expected ?? null,
                  payload: movementPayload(s, order), submit: status === 'Ready' });
                setRevising(undefined);
                orders.cancel();
              },
            }} />
            <MovementFeasibility id={id} payload={movementPayload(s, orders.current)} />
          </>}
        </>}
        {panel === 'Activity' && <ActivityFeed notifications={play.notifications} reports={playing ? play.reports : undefined} />}
        {panel === 'Players' && preview && <ParticipationPanel snapshot={snapshot} accept={accept} preview={preview} />}
        {panel === 'Review queue' && <ReviewQueue snapshot={snapshot} accept={accept} showRoute={setRoute} />}
        {panel === 'Adjudication' && <AdjudicationPanel snapshot={snapshot} accept={accept} />}
        {editable && panel === 'Players' && <section><ManageAccess id={id} /></section>}
      </aside>
    </div>
    {error && <p className="alert" role="alert">{error}</p>}
    <div className="status">
      <span role="status">{previewOf ? 'Preview' : connection === 'Live' ? 'Live updates' : connection + '…'} · Revision {snapshot.revision}</span>
      <span>{records.length} {playing ? 'known' : ''} military records</span>
      {playing && <span>{play.intelligence.length} intelligence contacts</span>}
      <span className="flex" />
      <span>{clock(s.campaignDate)}</span>
    </div>
  </>;
}

function FeatureEditor({ feature, save }: { feature: Feature; save: (next: Feature, expected: string) => Promise<void> }) {
  const [original, setOriginal] = useState<Feature>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return original ? <form className="shared-form" aria-label="Edit feature" onSubmit={async (event) => {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    setBusy(true); setError('');
    try {
      const next = featureSchema.parse({ ...original, name: String(data.get('name')).trim(),
        geometry: JSON.parse(String(data.get('geometry'))), properties: JSON.parse(String(data.get('properties'))),
      });
      await save(next, original.updatedAt);
      setOriginal(undefined);
    } catch (failure) { setError(message(failure)); }
    finally { setBusy(false); }
  }}>
    <label>Feature name<input name="name" required defaultValue={original.name} /></label>
    <label>Geometry (GeoJSON)<textarea name="geometry" rows={5} defaultValue={JSON.stringify(original.geometry, null, 2)} required /></label>
    <label>Feature properties (JSON)<textarea name="properties" rows={5} defaultValue={JSON.stringify(original.properties, null, 2)} required /></label>
    <div className="actions">
      <button type="button" disabled={busy} onClick={() => setOriginal(undefined)}>Discard feature edit</button>
      <button className="primary" disabled={busy}>Save feature</button>
    </div>
    {error && <p role="alert" className="error">{error}</p>}
  </form> : <button type="button" onClick={() => { setError(''); setOriginal(feature); }}>Edit feature</button>;
}

function NewMovement({ scenario, create, disabled }: { scenario: Scenario; create: (id: string) => void; disabled: boolean }) {
  const [subject, setSubject] = useState('');
  const [error, setError] = useState('');
  const subjects = scenario.military.records.filter((item) => (item.kind === 'ground' || item.kind === 'naval' || item.kind === 'ship') &&
    item.position.mode === 'independent');
  return <form className="shared-form" onSubmit={(event) => {
    event.preventDefault();
    setError('');
    try { create(subject); } catch (failure) { setError(message(failure)); }
  }}>
    <label>Movement subject<select value={subject} onChange={(event) => setSubject(event.target.value)}>
      <option value="">Choose a subject</option>
      {subjects.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
    </select></label>
    <button disabled={!subject || disabled}>Plan movement</button>
    {error && <p role="alert" className="error">{error}</p>}
  </form>;
}

function SharedAssessment({ scenario, order, assess }: {
  scenario: Scenario; order: MovementOrder; assess?: (orderId: string, expected: string, requestedKnots?: number) => Promise<void>;
}) {
  const [knots, setKnots] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const previous = latestAssessment(scenario, order.id);
  const naval = scenario.military.records.some((record) => record.id === order.subjectId && (record.kind === 'naval' || record.kind === 'ship'));
  return <section aria-label="Server route assessment">
    <h3>Route assessment</h3>
    {assess && <form className="shared-form" onSubmit={async (event) => {
      event.preventDefault();
      if (busy) return;
      setBusy(true); setError('');
      try { await assess(order.id, order.revision, naval && knots ? Number(knots) : undefined); }
      catch (failure) { setError(message(failure)); }
      finally { setBusy(false); }
    }}>
      {naval && <label>Requested speed (kn)<input type="number" step="any" min="0.01" value={knots} onChange={(event) => setKnots(event.target.value)} /></label>}
      <button disabled={busy || order.waypoints.length < 2}>{busy ? 'Assessing…' : 'Assess route'}</button>
    </form>}
    {previous && <>
      <p><strong>{previous.summary.feasibility}</strong>{previous.orderRevision !== order.revision ? ' · route was edited after this assessment' : ''}</p>
      <p>{(previous.summary.totalMeters / 1000).toFixed(1)} km assessed · {(previous.summary.unknownMeters / 1000).toFixed(1)} km unknown · {(previous.summary.impassableMeters / 1000).toFixed(1)} km impassable</p>
      {previous.diagnostics.map((detail, index) => <p key={index} className={detail.severity === 'error' ? 'error' : 'hint'}>{detail.message}<Fix code={detail.code} /></p>)}
    </>}
    {error && <p className="error" role="alert">{error}</p>}
  </section>;
}

function OrderDeparture({ scenario, order, editable, schedule }: {
  scenario: Scenario; order: MovementOrder; editable: boolean; schedule: (departureAt: string, reason: string, expected: string) => Promise<void>;
}) {
  const [departure, setDeparture] = useState('');
  const [basis, setBasis] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const schedules = scenario.campaign.schedules.filter((item) => item.orderId === order.id);
  const execution = scenario.executions.find((item) => item.orderId === order.id && item.status !== 'Cancelled');
  return <section aria-label="Order departures">
    {schedules.map((item) => <p key={item.id}>{item.status} · {clock(item.departureAt)}</p>)}
    {execution && <p>Execution: {execution.status} · {(execution.distanceMeters / 1000).toFixed(1)} km travelled</p>}
    {editable && order.status === 'Ready' && !schedules.some((item) => item.status === 'Scheduled') && !execution &&
      <form className="shared-form" onSubmit={async (event) => {
        event.preventDefault();
        if (saving) return;
        setError(''); setSaving(true);
        try {
          await schedule(new Date((departure || subjectTime(scenario, order.subjectId).slice(0, 16)) + 'Z').toISOString(), reason, basis || order.revision);
          setDeparture(''); setBasis(''); setReason('');
        } catch (failure) { setError(message(failure)); }
        finally { setSaving(false); }
      }}>
        <label>Scheduled departure (UTC)<input type="datetime-local" value={departure || subjectTime(scenario, order.subjectId).slice(0, 16)}
          onChange={(event) => { if (!basis) setBasis(order.revision); setDeparture(event.target.value); }} required /></label>
        <label>Departure note<input value={reason} onChange={(event) => { if (!basis) setBasis(order.revision); setReason(event.target.value); }} /></label>
        <button disabled={saving}>Schedule departure</button>
      </form>}
    {error && <p className="error" role="alert">{error}</p>}
  </section>;
}

function ManageAccess({ id }: { id: string }) {
  const [userId, setUserId] = useState('');
  const [role, setRole] = useState<CampaignRole>('observer');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  return <details><summary>Campaign access</summary>
    <form className="shared-form" onSubmit={async (event) => {
      event.preventDefault();
      if (busy) return;
      setError(''); setNotice(''); setBusy(true);
      try {
        await sharedAPI.member(id, userId.trim(), role);
        setNotice('Campaign access updated.');
      } catch (failure) { setError(message(failure)); }
      finally { setBusy(false); }
    }}>
      <label>Atlas account ID<input value={userId} onChange={(event) => setUserId(event.target.value)} required /></label>
      <label>Campaign role<select value={role} onChange={(event) => setRole(event.target.value as CampaignRole)}>
        <option value="observer">Observer</option><option value="player">Player</option><option value="admin">Administrator</option>
      </select></label>
      <button disabled={busy}>Grant campaign access</button>
    </form>
    {notice && <p role="status">{notice}</p>}
    {error && <p className="error" role="alert">{error}</p>}
  </details>;
}
