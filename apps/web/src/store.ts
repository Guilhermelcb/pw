import { crossingMetadata, type Binding, type Structure } from '../../../packages/domain/movement/crossings.js';
import { assertExecutionConsistency } from '../../../packages/domain/movement/reservations.js';
import { createStore } from 'zustand/vanilla';
import { History } from '../../../packages/domain/history.js';
import { featureSchema, layerSchema, newFeature, newLayer, now, parseScenario, type Feature, type Layer, type Scenario } from '../../../packages/domain/model.js';
import { sandbox } from '../../../packages/domain/sandbox.js';
import { japanScenario, japanScenarioId, playableJapanId, playableJapanScenario } from './builtin-scenarios.js';
import { checkTopology } from '../../../packages/domain/gis.js';
import { validateMilitary } from '../../../packages/domain/military/operations.js';
import type { Military } from '../../../packages/domain/military/schema.js';
import { describeTransaction, type EventKind } from '../../../packages/domain/military/journal.js';
import { administrativeEvent } from '../../../packages/domain/military/journal.js';
import { branchScenario, orderEvent } from '../../../packages/domain/movement/history.js';
import { saveOrder } from '../../../packages/domain/movement/orders.js';
import { modeSchema, type MovementMode, type MovementOrder } from '../../../packages/domain/movement/schema.js';
import { LocalRepository, ScenarioConflict } from '../../../packages/persistence/repository.js';
import { correctionEvents } from '../../../packages/domain/terrain/history.js';
import { assessRouteStreamed, assessmentState, type AssessmentEnvironment } from '../../../packages/domain/terrain/analysis.js';
import { approveAssumption, cancelExecution, commitAdvance, pauseExecution, reconcileExecution, resumeExecution, startExecution,
  type ExecutionPreview, type StartOptions } from '../../../packages/domain/movement/execution.js';
import { openExecution } from '../../../packages/domain/movement/orders.js';
import { mobilitySchema, type Mobility } from '../../../packages/domain/mobility/schema.js';
import { datasetManifestSchema, type DatasetManifest } from '../../../packages/domain/terrain/schema.js';
import { infrastructureConditionSchema, interpretInfrastructure, type CrossingType, type InfrastructureCondition } from '../../../packages/domain/movement/characteristics.js';
import type { Assumption, MovementExecution } from '../../../packages/domain/movement/records.js';
import type { JournalEvent } from '../../../packages/domain/military/journal.js';
import { executionClock, governingRegion, syncSubjectClocks, touchClock } from '../../../packages/domain/campaign/clocks.js';
import { createRegion, modifyDeparture, reassignRegions, removeRegion, scheduleDeparture, updateRegion } from '../../../packages/domain/campaign/admin.js';
import { commitCampaignAdvance, commitTransferOverride, holdTransfer, previewCampaignAdvance, previewTransferOverride,
  type AdvanceRequest, type CampaignPreview } from '../../../packages/domain/campaign/advance.js';
import type { CampaignRegion } from '../../../packages/domain/campaign/schema.js';
import { resolvePoses } from '../../../packages/domain/military/positions.js';
import { cancelMission, recallMission, resolveOutcome, reviseRecovery, saveMission, scheduleMission, setAirfieldCondition, validateMission,
  type MissionInput } from '../../../packages/domain/aviation/admin.js';
export const repo = new LocalRepository(),
  history = new History<Scenario>();
export const state = createStore<{
  scenario: Scenario | null;
  status: 'clean' | 'dirty' | 'saving' | 'failed' | 'conflict';
  error: string;
  undo: boolean;
  redo: boolean;
}>(() => ({ scenario: null, status: 'clean', error: '', undo: false, redo: false }));
let pending: Promise<void> = Promise.resolve();
let savedTimestamp: string | null = null;
let savedScenario: Scenario | undefined;
function nextStamp(s: Scenario) {
  return new Date(Math.max(Date.now(), Date.parse(s.updatedAt) + 1)).toISOString();
}
function persist(s: Scenario) {
  state.setState({ scenario: s, status: 'dirty', error: '', undo: history.canUndo, redo: history.canRedo });
  pending = pending
    .catch(() => {})
    .then(async () => {
      if (state.getState().scenario !== s) return;
      state.setState({ status: 'saving' });
      await repo.save(s, savedTimestamp, savedScenario);
      savedTimestamp = s.updatedAt;
      savedScenario = s;
      if (state.getState().scenario === s) state.setState({ status: 'clean', error: '' });
    })
    .catch((error: unknown) => {
      if (state.getState().scenario !== s) return;
      const conflict = error instanceof ScenarioConflict;
      const detail = error instanceof Error || (error && typeof error === 'object' && 'message' in error)
        ? String(error.message)
        : String(error);
      state.setState({
        status: conflict ? 'conflict' : 'failed',
        error: conflict ? detail : `Could not save locally. ${detail} Retry or export your working copy.`,
      });
    });
}

export function retrySave() {
  const { scenario, status } = state.getState();
  if (scenario && status === 'failed') persist(scenario);
}

async function allowLeaving() {
  let latest: Promise<void>;
  do {
    latest = pending;
    await latest;
  } while (latest !== pending);
  return state.getState().status === 'clean' ||
    window.confirm('Discard unsaved changes? Cancel to keep working or export the scenario.');
}

async function activate(s: Scenario, fresh: boolean) {
  history.clear();
  savedTimestamp = fresh ? null : s.updatedAt;
  savedScenario = fresh ? undefined : s;
  state.setState({ scenario: s, status: 'clean', error: '', undo: false, redo: false });
  localStorage.setItem('atlas.last', s.id);
  const routes: Record<string, string> = { [japanScenarioId]: '/japan1941', [playableJapanId]: '/japan1941-playable' };
  if (location.protocol !== 'file:' && (routes[s.id] || Object.values(routes).includes(location.pathname.replace(/\/$/, '')))) {
    const path = routes[s.id] ?? '/';
    window.history.replaceState(null, '', path + location.search + location.hash);
  }
  if (fresh) {
    persist(s);
    await pending;
  }
}

export async function open(s: Scenario, fresh = false) {
  if (!(await allowLeaving())) return false;
  const current = fresh ? s : await repo.get(s.id);
  if (!current) throw Error('This saved scenario was deleted in another tab.');
  await activate(current, fresh);
  return true;
}
/** Reopen the saved instance of a built-in scenario, creating it only on first use. */
export async function openBuiltIn(id: string, create: () => Scenario | Promise<Scenario>) {
  if (!(await allowLeaving())) return false;
  const saved = await repo.get(id);
  if (saved) { await activate(saved, false); return true; }
  const template = await create();
  const scenario = parseScenario({ ...template, id,
    orders: template.orders.map((order) => ({ ...order, scenarioId: id })),
    executions: template.executions.map((execution) => ({ ...execution, scenarioId: id })),
    journal: template.journal.map((event) => ({ ...event, scenarioId: id })) });
  await activate(scenario, true);
  return state.getState().status === 'clean';
}
export const list = () => repo.list();
export async function boot() {
  const route = location.pathname.replace(/\/$/, '');
  if (route === '/japan1941' || route === '/japan1941-playable') {
    const [id, create] = route === '/japan1941' ? [japanScenarioId, japanScenario] : [playableJapanId, playableJapanScenario];
    const saved = await repo.get(id);
    await activate(saved ?? await create(), !saved);
    return;
  }
  const active = localStorage.getItem('atlas.last');
  if (active) {
    const saved = await repo.get(active);
    if (saved) { await activate(saved, false); return; }
  }
  const all = await list();
  const s = all[0];
  await activate(s ?? { ...sandbox(), id: 'builtin-western-pacific' }, !s);
}
export function change(edit: (s: Scenario) => void) {
  const s = state.getState().scenario;
  if (!s) return;
  // Geography edits clone only geography; movement records keep their identities so granular persistence stays granular.
  const next = structuredClone({ ...s, orders: [], journal: [], executions: [], assessments: [], military: { records: [], capacityPolicy: 'Warn' as const } });
  edit(next);
  next.updatedAt = nextStamp(s);
  const valid = parseScenario(next);
  commit(s, { ...valid, military: s.military, journal: s.journal, orders: s.orders, executions: s.executions, assessments: s.assessments,
    infrastructureConditions: s.infrastructureConditions, mobility: s.mobility, terrain: s.terrain, campaign: s.campaign, aviation: s.aviation });
}

export function changeMilitary(military: Military, context?: { type?: EventKind; summary?: string; reason?: string }) {
  const s = state.getState().scenario;
  if (!s) return;
  validateMilitary(military);
  const records = military.records === s.military.records ? military.records : [...military.records].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const event = describeTransaction(s.military, military, { scenarioId: s.id, campaignDate: s.campaignDate, ...context });
  if (!event) return;
  commit(s, { ...s, military: { ...military, records }, journal: [...s.journal, event], updatedAt: nextStamp(s) });
}

/** Apply a domain operation that returns a complete scenario (gameplay configuration). One undo step. */
export function changeScenario(edit: (s: Scenario) => Scenario) {
  const s = state.getState().scenario;
  if (!s) return;
  const next = edit(s);
  if (next === s) return;
  validateMilitary(next.military);
  commit(s, parseScenario({ ...next, updatedAt: nextStamp(s) }));
}

function commit(s: Scenario, next: Scenario) {
  if (s.military.records !== next.military.records || s.executions !== next.executions)
    assertExecutionConsistency(next.military, next.executions);
  // Simulation clocks follow physical membership; stored clocks follow edited region boundaries.
  let campaign = syncSubjectClocks(s, next);
  if (s.features !== next.features) campaign = reassignRegions(s, next, campaign);
  if (campaign !== next.campaign) next = { ...next, campaign };
  history.record(s);
  const events = [...correctionEvents(s, next), ...crossingEvents(s, next)];
  persist(events.length ? { ...next, journal: [...next.journal, ...events] } : next);
}
const current = () => {
  const s = state.getState().scenario;
  if (!s) throw Error('No scenario is open.');
  return s;
};
function executionEvents(before: Scenario, after: Scenario, type: 'Undo' | 'Redo') {
  const old = new Map(before.executions.map((item) => [item.id, item])), next = new Map(after.executions.map((item) => [item.id, item]));
  return [...new Set([...old.keys(), ...next.keys()])].flatMap((id): JournalEvent[] => {
    const a = old.get(id), b = next.get(id);
    if (a === b) return [];
    return [administrativeEvent({ scenarioId: after.id, campaignDate: after.campaignDate }, type, type + ' · movement execution',
      [{ recordId: id, name: 'Execution of ' + (b ?? a)!.orderId, fields: { status: { before: a?.status, after: b?.status },
        distanceMeters: { before: a?.distanceMeters, after: b?.distanceMeters }, elapsedSeconds: { before: a?.elapsedSeconds, after: b?.elapsedSeconds } } }])];
  });
}

function crossingEvents(before: Scenario, after: Scenario, type?: 'Undo' | 'Redo') {
  if (before.features === after.features) return [];
  const registered = (s: Scenario) => new Map(s.features.filter((item) => item.properties.crossingRecord).map((item) => [item.id, item]));
  const old = registered(before), next = registered(after);
  return [...new Set([...old.keys(), ...next.keys()])].flatMap((id) => {
    const a = old.get(id), b = next.get(id);
    if (a === b || JSON.stringify(a) === JSON.stringify(b)) return [];
    const action = type ?? (a ? 'Crossing modified' : 'Crossing registered');
    return [administrativeEvent({ scenarioId: after.id, campaignDate: after.campaignDate }, action,
      action + ' · ' + (b ?? a)!.name, [{ recordId: id, name: (b ?? a)!.name, fields: { crossing: { before: a, after: b } } }])];
  });
}

export function registerCrossing(structure: Structure, edits?: {
  crossing: CrossingType; reason: string; delaySeconds?: number; permittedProfiles?: string[]; shared?: Binding[];
  maximumLoadTonnes?: number; waterSpanMetres?: number; damagedMaximumLoadTonnes?: number; damagedDelaySeconds?: number; damagedPermittedProfiles?: string[];
}) {
  const s = current(), existing = s.features.find((item) => item.id === structure.id);
  if (existing && !edits) return existing;
  if (edits && !edits.reason.trim()) throw Error('Record a reason for the crossing classification.');
  const createdLayer = !existing && !s.layers.some((item) => item.kind === 'Crossings') ? newLayer('Operational crossings', 'Crossings', '#63cdbf') : undefined;
  const layerId = existing?.layerId ?? s.layers.find((item) => item.kind === 'Crossings')?.id ?? createdLayer!.id;
  const old = crossingMetadata.safeParse(existing?.properties.crossingRecord);
  const bindings = [...(old.success ? old.data.bindings : []), structure.binding, ...(edits?.shared ?? [])];
  const unique = new Map(bindings.map((binding) => [JSON.stringify([binding.transportId, binding.part, binding.waterId, binding.ordinal]), binding]));
  const record = crossingMetadata.parse({ ...(old.success ? old.data : {}),
    discovery: edits ? 'Documented' : structure.classification, bindings: [...unique.values()], sourceId: structure.binding.source,
    ...(edits ? { delaySeconds: edits.delaySeconds, permittedProfiles: edits.permittedProfiles, maximumLoadTonnes: edits.maximumLoadTonnes, waterSpanMetres: edits.waterSpanMetres,
      damagedMaximumLoadTonnes: edits.damagedMaximumLoadTonnes, damagedDelaySeconds: edits.damagedDelaySeconds,
      damagedPermittedProfiles: edits.damagedPermittedProfiles } : {}) });
  const source = structure.feature && interpretInfrastructure(structure.feature);
  const base = existing ?? newFeature(layerId, structure.name, { type: 'Point', coordinates: structure.point },
    { condition: source?.conditionText ?? 'Operational' });
  if (base.geometry.type !== 'Point') throw Error('Use a point feature to register and manage a crossing.');
  const properties = { ...base.properties, crossing: edits?.crossing ?? base.properties.crossing ?? source?.crossing ?? 'bridge', crossingRecord: record,
    ...(edits ? { crossingNote: edits.reason } : {}) };
  if (JSON.stringify(base.properties) === JSON.stringify(properties)) return base;
  const feature = featureSchema.parse({ ...base, id: structure.id, properties, updatedAt: now() });
  const features = existing ? s.features.map((item) => item.id === feature.id ? feature : item) : [...s.features, feature];
  commit(s, { ...s, features, layers: createdLayer ? [...s.layers, createdLayer] : s.layers, updatedAt: nextStamp(s) });
  return feature;
}

export function approveCoastException(orderId: string, scope: string, reason: string) {
  const s = current(), order = s.orders.find((item) => item.id === orderId), assessment = s.assessments.find((item) => item.orderId === orderId);
  if (!order || !assessment || assessment.orderRevision !== order.revision || !reason.trim())
    throw Error('Reassess the current order and record a reason for the exception.');
  if (s.executions.some((item) => item.orderId === orderId && openExecution(item.status)))
    throw Error('Resolve the current execution before editing the order’s shoreline exceptions.');
  const diagnostic = assessment.diagnostics.find((item) => item.code === 'naval-detailed-land' && item.fingerprint === scope && item.severity === 'error');
  if (!diagnostic) throw Error('The requested exception does not match a detailed modern shoreline finding.');
  const acknowledgement = { id: crypto.randomUUID(), code: diagnostic.code, target: { featureId: diagnostic.featureId,
    legId: diagnostic.legId, entityId: order.subjectId }, fingerprint: scope, actor: 'Local administrator', reason: reason.trim(), at: now() };
  const updated = { ...order, updatedAt: now(), revision: crypto.randomUUID(), acknowledgements: [...order.acknowledgements, acknowledgement] };
  const event = administrativeEvent({ scenarioId: s.id, campaignDate: s.campaignDate }, 'Acknowledgement recorded',
    'Shoreline exception · ' + order.name, [{ recordId: order.id, name: order.name, fields: { exception: { after: acknowledgement } } }], acknowledgement.reason);
  commit(s, { ...s, orders: s.orders.map((item) => item.id === orderId ? updated : item), journal: [...s.journal, event], updatedAt: nextStamp(s) });
}

// Single-record edits keep unrelated geometries shared by the renderer and history.
export function editLayer(id: string, patch: Partial<Pick<Layer, 'opacity' | 'visible' | 'referenceOnly'>>) {
  const s = state.getState().scenario;
  if (!s) return;
  const layers = s.layers.map((layer) => layer.id === id ? layerSchema.parse({ ...layer, ...patch }) : layer);
  commit(s, { ...s, layers, updatedAt: nextStamp(s) });
}

export function editFeature(id: string, patch: Partial<Pick<Feature, 'name' | 'geometry' | 'properties' | 'color'>>) {
  const s = state.getState().scenario;
  if (!s) return;
  let warning: string | undefined;
  const features = s.features.map((feature) => {
    if (feature.id !== id) return feature;
    const updated = featureSchema.parse({ ...feature, ...patch, updatedAt: now() });
    if (patch.geometry) warning = checkTopology(updated.geometry);
    else updated.geometry = feature.geometry;
    return updated;
  });
  commit(s, { ...s, features, updatedAt: nextStamp(s) });
  return warning;
}
export function travel(direction: 'undo' | 'redo') {
  const s = state.getState().scenario;
  if (!s) return;
  const prev = history[direction](s);
  if (prev !== s) {
    const event = describeTransaction(s.military, prev.military, {
      scenarioId: s.id, campaignDate: s.campaignDate, type: direction === 'undo' ? 'Undo' : 'Redo',
    });
    const old = new Map(s.orders.map((order) => [order.id, order]));
    const next = new Map(prev.orders.map((order) => [order.id, order]));
    const type = direction === 'undo' ? 'Undo' : 'Redo';
    const events = [...new Set([...old.keys(), ...next.keys()])].flatMap((id) => old.get(id) === next.get(id)
      ? [] : [orderEvent(s, old.get(id), next.get(id), type)]);
    if (event) events.push(event);
    events.push(...executionEvents(s, prev, type), ...correctionEvents(s, prev, type), ...crossingEvents(s, prev, type), ...conditionHistory(s, prev, type));
    if (s.campaign !== prev.campaign) events.push(administrativeEvent({ scenarioId: s.id, campaignDate: prev.campaignDate }, type, type + ' · campaign clocks and schedules',
      [{ recordId: s.id, name: 'Campaign', fields: { regions: { before: s.campaign.regions.map((item) => [item.name, item.at]), after: prev.campaign.regions.map((item) => [item.name, item.at]) },
        schedules: { before: s.campaign.schedules.length, after: prev.campaign.schedules.length }, transfers: { before: s.campaign.transfers.length, after: prev.campaign.transfers.length } } }]));
    if (s.aviation !== prev.aviation) events.push(administrativeEvent({ scenarioId: s.id, campaignDate: prev.campaignDate }, type, type + ' · air missions',
      [{ recordId: s.id, name: 'Air missions', fields: { missions: { before: s.aviation.missions.map((item) => [item.name, item.status]), after: prev.aviation.missions.map((item) => [item.name, item.status]) } } }]));
    persist({ ...prev, journal: events.length ? [...s.journal, ...events] : s.journal, updatedAt: nextStamp(s) });
  }
}
export async function removeScenario(s: Scenario) {
  if (!(await allowLeaving())) return false;
  if (savedTimestamp !== null) await repo.remove(s.id, savedTimestamp);
  const all = await list();
  await activate(all[0] ?? { ...sandbox(), id: 'builtin-western-pacific' }, !all.length);
  return true;
}
export const duplicate = (s: Scenario, name: string) => branchScenario(s, name, 'Duplicated');
export const importScenario = (s: Scenario) => branchScenario(s, s.name, 'Imported');

export function updateOrder(input: MovementOrder, status: MovementOrder['status'], expected?: string) {
  const s = state.getState().scenario;
  if (!s) return;
  const before = s.orders.find((item) => item.id === input.id);
  if (before?.revision !== expected) throw Error('This order changed. Reopen it before saving.');
  if (before && s.executions.some((item) => item.orderId === before.id && openExecution(item.status)))
    throw Error('This order is being executed. Pause and cancel the execution, or replan, before editing the route.');
  const after = saveOrder(s, input, status);
  const orders = before ? s.orders.map((item) => item.id === after.id ? after : item) : [...s.orders, after];
  commit(s, { ...s, orders, journal: [...s.journal, orderEvent(s, before, after)], updatedAt: nextStamp(s) });
  return after;
}

export function deleteOrder(id: string) {
  const s = state.getState().scenario, before = s?.orders.find((order) => order.id === id);
  if (!s || !before) return;
  if (s.executions.some((item) => item.orderId === id)) throw Error('An order with execution history cannot be deleted. Cancel it instead.');
  commit(s, { ...s, orders: s.orders.filter((order) => order.id !== id), assessments: s.assessments.filter((item) => item.orderId !== id),
    journal: [...s.journal, orderEvent(s, before)], updatedAt: nextStamp(s) });
}

export function updateMovementModes(modes: MovementMode[]) {
  const s = state.getState().scenario;
  if (!s) return;
  const movementModes = modeSchema.array().min(1).parse(modes);
  if (new Set(movementModes.map((mode) => mode.id)).size !== movementModes.length) throw Error('Mode IDs must be unique.');
  const event = administrativeEvent({ scenarioId: s.id, campaignDate: s.campaignDate }, 'Settings', 'Movement mode settings',
    [{ recordId: s.id, name: 'Movement modes', fields: { modes: { before: s.movementModes, after: movementModes } } }]);
  commit(s, { ...s, movementModes, journal: [...s.journal, event], updatedAt: nextStamp(s) });
}

/** Assess a route against loaded analytical terrain and store the result (replacing earlier assessments of the order). */
export async function assessOrder(orderId: string, env: AssessmentEnvironment) {
  const s = current(), order = s.orders.find((item) => item.id === orderId);
  if (!order) throw Error('The movement order is unavailable.');
  const assessment = await assessRouteStreamed(s, order, env);
  const latest = current(), updated = latest.orders.find((item) => item.id === orderId);
  if (latest.id !== s.id || !updated || updated.revision !== order.revision ||
      assessmentState(latest, updated, assessment, env).state !== 'Current')
    throw Error('The scenario or its analytical dependencies changed. Reassess the route.');
  commit(latest, { ...latest, assessments: [...latest.assessments.filter((item) => item.orderId !== orderId), assessment], updatedAt: nextStamp(latest) });
  return assessment;
}
const applyExecution = (s: Scenario, result: { executions: MovementExecution[]; event: JournalEvent; records?: Scenario['military']['records']; orders?: Scenario['orders'] }) =>
  commit(s, { ...s, executions: result.executions, orders: result.orders ?? s.orders,
    military: result.records && result.records !== s.military.records ? { ...s.military, records: result.records } : s.military,
    journal: [...s.journal, result.event], updatedAt: nextStamp(s) });
export function beginExecution(orderId: string, env: AssessmentEnvironment, options: StartOptions) {
  const s = current(), { execution, event } = startExecution(s, orderId, env, options);
  applyExecution(s, { executions: [...s.executions, execution], event });
  return execution;
}
/** Commit a previewed advancement: root position, execution progress and one journal event in one transaction. */
export function confirmAdvance(preview: ExecutionPreview, env: AssessmentEnvironment) {
  const s = current(), result = commitAdvance(s, preview, env);
  // A manual advance moves the formation ahead of its region; regional advancement will not repeat this time.
  const records = result.records, clock = executionClock(result.execution);
  const pose = resolvePoses(records).get(result.execution.subjectId);
  const campaign = clock !== undefined && pose ? touchClock(s.campaign, { subjectId: result.execution.subjectId, lastSimulatedAt: new Date(clock).toISOString(),
    regionId: governingRegion({ ...s, military: { ...s.military, records } }, result.execution.subjectId).id, position: pose.coordinates }) : s.campaign;
  commit(s, { ...s, executions: result.executions, campaign, military: records !== s.military.records ? { ...s.military, records } : s.military,
    journal: [...s.journal, result.event], updatedAt: nextStamp(s) });
  return result.execution;
}
export const pauseMovement = (id: string, reason?: string) => { const s = current(); applyExecution(s, pauseExecution(s, id, reason)); };
export const resumeMovement = (id: string, env: AssessmentEnvironment) => { const s = current(); applyExecution(s, resumeExecution(s, id, env)); };
export const cancelMovement = (id: string, reason?: string) => { const s = current(); applyExecution(s, cancelExecution(s, id, reason)); };
export const approveMovementAssumption = (id: string, assumption: Omit<Assumption, 'at' | 'actor'>) => {
  const s = current(); applyExecution(s, approveAssumption(s, id, assumption));
};
export const reconcileMovement = (id: string, action: Parameters<typeof reconcileExecution>[2], env: AssessmentEnvironment, reason: string) => {
  const s = current(); applyExecution(s, reconcileExecution(s, id, action, env, reason));
};
export function updateMobility(input: unknown) {
  const s = current();
  const mobility: Mobility = mobilitySchema.parse(input);
  mobility.rules = { ...mobility.rules, revision: crypto.randomUUID() };
  const event = administrativeEvent({ scenarioId: s.id, campaignDate: s.campaignDate }, 'Mobility profile modified', 'Mobility profiles and movement rules',
    [{ recordId: s.id, name: 'Mobility', fields: { mobility: { before: s.mobility, after: mobility } } }]);
  commit(s, { ...s, mobility, journal: [...s.journal, event], updatedAt: nextStamp(s) });
}
function conditionHistory(before: Scenario, after: Scenario, type: 'Undo' | 'Redo') {
  const old = new Map(before.infrastructureConditions.map((item) => [item.id, item]));
  const next = new Map(after.infrastructureConditions.map((item) => [item.id, item]));
  return [...new Set([...old.keys(), ...next.keys()])].flatMap((id) => {
    const a = old.get(id), b = next.get(id);
    if (a === b) return [];
    return [administrativeEvent({ scenarioId: after.id, campaignDate: after.campaignDate }, type,
      type + ' · infrastructure condition', [{ recordId: id, name: (b ?? a)!.condition, fields: { condition: { before: a, after: b } } }])];
  });
}
export function saveInfrastructureCondition(input: Omit<InfrastructureCondition, 'id' | 'createdAt' | 'updatedAt' | 'revision' | 'actor'> & { id?: string }) {
  const s = current(), time = now();
  const before = s.infrastructureConditions.find((item) => item.id === input.id);
  const condition = infrastructureConditionSchema.parse({ ...before, ...input, id: input.id ?? crypto.randomUUID(), actor: 'Local administrator',
    createdAt: before?.createdAt ?? time, updatedAt: time, revision: crypto.randomUUID() });
  const event = administrativeEvent({ scenarioId: s.id, campaignDate: s.campaignDate }, 'Campaign condition changed',
    'Campaign condition · ' + condition.condition, [{ recordId: condition.id, name: 'Infrastructure condition', fields: { condition: { before, after: condition } } }], condition.reason);
  commit(s, { ...s, infrastructureConditions: before ? s.infrastructureConditions.map((item) => item.id === condition.id ? condition : item)
    : [...s.infrastructureConditions, condition], journal: [...s.journal, event], updatedAt: nextStamp(s) });
}
/** Register (or replace by id) an analytical dataset manifest in the scenario's catalog. Order is precedence order. */
export function registerDataset(input: unknown) {
  const s = current(), manifest: DatasetManifest = datasetManifestSchema.parse(input);
  const before = s.terrain.datasets.find((item) => item.id === manifest.id);
  const datasets = before ? s.terrain.datasets.map((item) => item.id === manifest.id ? manifest : item) : [...s.terrain.datasets, manifest];
  const event = administrativeEvent({ scenarioId: s.id, campaignDate: s.campaignDate }, 'Settings', 'Analytical dataset · ' + manifest.name,
    [{ recordId: manifest.id, name: manifest.name, fields: { dataset: { before, after: manifest } } }]);
  commit(s, { ...s, terrain: { datasets }, journal: [...s.journal, event], updatedAt: nextStamp(s) });
}
export function removeDataset(id: string) {
  const s = current(), before = s.terrain.datasets.find((item) => item.id === id);
  if (!before) return;
  const event = administrativeEvent({ scenarioId: s.id, campaignDate: s.campaignDate }, 'Settings', 'Analytical dataset removed · ' + before.name,
    [{ recordId: id, name: before.name, fields: { dataset: { before, after: undefined } } }]);
  commit(s, { ...s, terrain: { datasets: s.terrain.datasets.filter((item) => item.id !== id) }, journal: [...s.journal, event], updatedAt: nextStamp(s) });
}

/** Preview a regional campaign advancement. Nothing changes until it is confirmed. */
export const previewCampaign = (request: AdvanceRequest, env: AssessmentEnvironment) => previewCampaignAdvance(current(), request, env);
/** Commit a previewed advancement as one checked transaction; a stale preview is rejected. */
export async function confirmCampaign(preview: CampaignPreview, env: AssessmentEnvironment, reason?: string) {
  const s = current(), result = await commitCampaignAdvance(s, preview, env, reason);
  if (current() !== s) throw Error('The scenario changed while the advancement was checked. Preview it again.');
  commit(s, { ...result.scenario, updatedAt: nextStamp(s) });
  return result.preview;
}
export const previewOverride = (transferId: string, reason: string, env: AssessmentEnvironment) => previewTransferOverride(current(), transferId, reason, env);
export async function confirmOverride(preview: Awaited<ReturnType<typeof previewTransferOverride>>, env: AssessmentEnvironment) {
  const s = current(), result = await commitTransferOverride(s, preview, env);
  if (current() !== s) throw Error('The scenario changed while the override was checked. Preview it again.');
  commit(s, { ...result.scenario, updatedAt: nextStamp(s) });
}
const campaignCommand = (edit: (s: Scenario) => Scenario) => { const s = current(), next = edit(s); if (next !== s) commit(s, { ...next, updatedAt: nextStamp(s) }); };
export const holdPendingTransfer = (id: string, reason: string) => campaignCommand((s) => holdTransfer(s, id, reason));
export const addRegion = (input: Parameters<typeof createRegion>[1]) => campaignCommand((s) => createRegion(s, input));
export const editRegion = (id: string, patch: Partial<Pick<CampaignRegion, 'name' | 'color' | 'boundaryFeatureId'>>, reason?: string) =>
  campaignCommand((s) => updateRegion(s, id, patch, reason));
export const deleteRegion = (id: string, reason?: string) => campaignCommand((s) => removeRegion(s, id, reason));
export const scheduleOrder = (orderId: string, departureAt: string, reason?: string) => campaignCommand((s) => scheduleDeparture(s, orderId, departureAt, reason));
export const changeDeparture = (id: string, change: Parameters<typeof modifyDeparture>[2], reason?: string) => campaignCommand((s) => modifyDeparture(s, id, change, reason));

// v0.7.0 air operations: every command is a domain function over the scenario, committed with its journal event.
export const planAirMission = (input: MissionInput & { id?: string }, reason?: string) => {
  const s = current(), result = saveMission(s, input, reason);
  commit(s, { ...result.scenario, updatedAt: nextStamp(s) });
  return result.mission;
};
export const validateAirMission = (id: string) => {
  const s = current(), result = validateMission(s, id);
  commit(s, { ...result.scenario, updatedAt: nextStamp(s) });
  return result.review;
};
export const scheduleAirMission = (id: string, reason?: string) => campaignCommand((s) => scheduleMission(s, id, reason));
export const cancelAirMission = (id: string, reason?: string) => campaignCommand((s) => cancelMission(s, id, reason));
export const recallAirMission = (id: string, reason: string) => campaignCommand((s) => recallMission(s, id, reason));
export const reviseAirRecovery = (id: string, patch: Parameters<typeof reviseRecovery>[2], reason: string) => campaignCommand((s) => reviseRecovery(s, id, patch, reason));
export const resolveAirOutcome = (id: string, action: Parameters<typeof resolveOutcome>[2], reason: string, hostId?: string) =>
  campaignCommand((s) => resolveOutcome(s, id, action, reason, hostId));
export const changeAirfieldCondition = (id: string, condition: Parameters<typeof setAirfieldCondition>[2], note: string | undefined, reason: string) =>
  campaignCommand((s) => setAirfieldCondition(s, id, condition, note, reason));
