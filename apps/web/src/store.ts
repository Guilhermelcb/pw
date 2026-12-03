import { createStore } from 'zustand/vanilla';
import { History } from '../../../packages/domain/history.js';
import { featureSchema, layerSchema, now, parseScenario, type Feature, type Layer, type Scenario } from '../../../packages/domain/model.js';
import { sandbox } from '../../../packages/domain/sandbox.js';
import { checkTopology } from '../../../packages/domain/gis.js';
import { validateMilitary } from '../../../packages/domain/military/operations.js';
import type { Military } from '../../../packages/domain/military/schema.js';
import { describeTransaction, type EventKind } from '../../../packages/domain/military/journal.js';
import { LocalRepository, ScenarioConflict } from '../../../packages/persistence/repository.js';
const repo = new LocalRepository(),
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
export const list = () => repo.list();
export async function boot() {
  const active = localStorage.getItem('atlas.last');
  if (active) {
    const saved = await repo.get(active);
    if (saved) { await activate(saved, false); return; }
  }
  const all = await list();
  const s = all[0];
  await activate(s ?? sandbox(), !s);
}
export function change(edit: (s: Scenario) => void) {
  const s = state.getState().scenario;
  if (!s) return;
  const next = structuredClone({ ...s, journal: [], military: { records: [], capacityPolicy: 'Warn' as const } });
  edit(next);
  next.updatedAt = nextStamp(s);
  const valid = parseScenario(next);
  commit(s, { ...valid, military: s.military, journal: s.journal });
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

function commit(s: Scenario, next: Scenario) {
  history.record(s);
  persist(next);
}

// Single-record edits keep unrelated geometries shared by the renderer and history.
export function editLayer(id: string, patch: Partial<Pick<Layer, 'opacity' | 'visible'>>) {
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
    persist({ ...prev, journal: event ? [...s.journal, event] : s.journal, updatedAt: nextStamp(s) });
  }
}
export async function removeScenario(s: Scenario) {
  if (!(await allowLeaving())) return false;
  if (savedTimestamp !== null) await repo.remove(s.id, savedTimestamp);
  const all = await list();
  await activate(all[0] ?? sandbox(), !all.length);
  return true;
}
export function duplicate(s: Scenario, name: string) {
  const t = now();
  return { ...structuredClone(s), id: crypto.randomUUID(), name, createdAt: t, updatedAt: t };
}
