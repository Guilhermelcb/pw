import { createStore } from 'zustand/vanilla';
import { History } from '../../../packages/domain/history.js';
import { now, parseScenario, type Scenario } from '../../../packages/domain/model.js';
import { sandbox } from '../../../packages/domain/sandbox.js';
import { LocalRepository } from '../../../packages/persistence/repository.js';
const repo = new LocalRepository(),
  history = new History<Scenario>();
export const state = createStore<{
  scenario: Scenario | null;
  saving: boolean;
  error: string;
  undo: boolean;
  redo: boolean;
}>(() => ({ scenario: null, saving: false, error: '', undo: false, redo: false }));
let pending: Promise<void> = Promise.resolve();
let savedTimestamp: string | null = null;
function nextStamp(s: Scenario) {
  return new Date(Math.max(Date.now(), Date.parse(s.updatedAt) + 1)).toISOString();
}
export function flush() {
  return pending;
}
function persist(s: Scenario) {
  state.setState({ scenario: s, saving: true, undo: history.canUndo, redo: history.canRedo });
  pending = pending
    .then(async () => {
      await repo.save(s, savedTimestamp);
      savedTimestamp = s.updatedAt;
      if (state.getState().scenario === s) state.setState({ saving: false, error: '' });
    })
    .catch((e) => {
      state.setState({ saving: false, error: String(e.message ?? e) });
      throw e;
    });
  void pending.catch(() => {});
}
export async function open(s: Scenario, fresh = false) {
  await pending.catch(() => {});
  pending = Promise.resolve();
  history.clear();
  savedTimestamp = fresh ? null : s.updatedAt;
  state.setState({ scenario: s, saving: false, error: '', undo: false, redo: false });
  if (fresh) {
    persist(s);
    await pending;
  }
  localStorage.setItem('atlas.last', s.id);
}
export const list = () => repo.list();
export async function boot() {
  const all = await list();
  const s = all.find((it) => it.id === localStorage.getItem('atlas.last')) ?? all[0];
  await open(s ?? sandbox(), !s);
}
export function change(edit: (s: Scenario) => void) {
  const s = state.getState().scenario;
  if (!s) return;
  const next = structuredClone(s);
  edit(next);
  next.updatedAt = nextStamp(s);
  const valid = parseScenario(next);
  history.record(s);
  persist(valid);
}
export function travel(direction: 'undo' | 'redo') {
  const s = state.getState().scenario;
  if (!s) return;
  const prev = history[direction](s);
  if (prev !== s) persist({ ...prev, updatedAt: nextStamp(s) });
}
export async function removeScenario(s: Scenario) {
  await flush();
  await repo.remove(s.id, s.updatedAt);
  const all = await list();
  await open(all[0] ?? sandbox(), !all.length);
}
export function duplicate(s: Scenario, name: string) {
  const t = now();
  return { ...structuredClone(s), id: crypto.randomUUID(), name, createdAt: t, updatedAt: t };
}
