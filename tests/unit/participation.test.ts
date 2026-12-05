import { describe, expect, it } from 'vitest';
import { militaryRecordSchema, recordMetadata, type MilitaryRecord } from '../../packages/domain/military/schema.js';
import type { Scenario } from '../../packages/domain/model.js';
import { accessFingerprint, accessFor, resolveControl } from '../../packages/shared-campaign/access.js';
import { demoAccounts, multiplayerScenario } from '../../packages/shared-campaign/demo.js';
import { defaultSettings, emptyPlay, grantSchema, ruleSchema, type PlayState } from '../../packages/shared-campaign/play.js';
import { applyPlayChange, diffRows, playRows, splitCampaign } from '../../packages/shared-campaign/records.js';
import { campaignView, undisclosedPosition } from '../../packages/shared-campaign/view.js';

const at = new Date(0).toISOString();
const grant = (userId: string, targetId: string, scope: 'record' | 'branch', rights: { view: boolean; edit: boolean; order: boolean }, effect: 'allow' | 'deny' = 'allow') =>
  grantSchema.parse({ id: userId + ':' + targetId + ':' + effect, userId, targetId, scope, rights, effect, updatedAt: at });

function play(): PlayState {
  return { ...emptyPlay(), settings: [defaultSettings()],
    members: [
      { id: demoAccounts.umpire.id, name: 'Umpire', role: 'owner', factionIds: [], updatedAt: at },
      { id: demoAccounts.kestrelGround.id, name: 'Ground', role: 'player', factionIds: ['kestrel'], updatedAt: at },
      { id: demoAccounts.corvidGround.id, name: 'Corvid', role: 'player', factionIds: ['corvid'], updatedAt: at },
    ],
    grants: [
      grant(demoAccounts.kestrelGround.id, 'kestrel-army', 'branch', { view: true, edit: true, order: true }),
      // A deny names the rights it removes.
      grant(demoAccounts.kestrelGround.id, 'fern-regiment', 'record', { view: false, edit: true, order: true }, 'deny'),
      grant(demoAccounts.corvidGround.id, 'corvid-command', 'branch', { view: true, edit: true, order: true }),
    ],
    rules: [ruleSchema.parse({ id: 'lark', audience: { type: 'faction', id: 'kestrel' }, target: { type: 'record', id: 'lark-company' },
      categories: { identity: false }, updatedAt: at })],
  };
}
const viewer = (key: 'kestrelGround' | 'corvidGround') => ({ userId: demoAccounts[key].id, role: 'player' as const,
  factionIds: key === 'kestrelGround' ? ['kestrel'] : ['corvid'] });

describe('player permissions and restricted read models', () => {
  const s = multiplayerScenario();
  const state = play();

  it('inherits command authority, applies the nearest exception and ignores physical attachment', () => {
    const control = resolveControl(s.military.records, state.grants, demoAccounts.kestrelGround.id);
    expect(control.get('heron-division')).toMatchObject({ view: true, edit: true, order: true });
    // A deny on the record itself is nearer than the branch grant: edit and order are removed.
    expect(control.get('fern-regiment')).toMatchObject({ edit: false, order: false });
    // Copper Brigade is administratively under the corps and only operationally attached to an army formation.
    expect(control.get('copper-brigade')?.order ?? false).toBe(false);
    expect(control.has('corvid-1-div')).toBe(false);
  });

  it('removes hidden records, fields and references and keeps every reference resolvable', () => {
    const view = campaignView(s, state, viewer('kestrelGround')).scenario;
    const ids = new Set(view.military.records.map((record) => record.id));
    expect(ids.has('corvid-1-div')).toBe(false);
    expect(ids.has('lark-company')).toBe(false);
    const text = JSON.stringify(view);
    for (const hidden of ['Corvid 1st Division', 'Lark Company', 'corvid-guard']) expect(text).not.toContain(hidden);
    for (const record of view.military.records) {
      for (const key of ['parentId', 'operationalId', 'commandId'] as const) {
        const value = (record as Record<string, unknown>)[key];
        if (typeof value === 'string') expect(ids.has(value)).toBe(true);
      }
    }
    // The view does not reveal when hidden records last changed.
    expect(view.updatedAt).toBe(s.createdAt);
  });

  it('keeps antimeridian positions of visible records and never resolves hidden ones', () => {
    const edge = (id: string, factionId: string, lon: number) => militaryRecordSchema.parse({ ...recordMetadata('create'), id, kind: 'ground', name: 'Fictional ' + id,
      factionId, parentId: factionId === 'kestrel' ? 'kestrel-army' : 'corvid-command', position: { mode: 'independent', coordinates: [lon, 10] } }) as MilitaryRecord;
    const edited: Scenario = { ...s, military: { ...s.military, records: [...s.military.records, edge('east-edge', 'kestrel', 179.99), edge('west-edge', 'corvid', -179.99)] } };
    const view = campaignView(edited, state, viewer('kestrelGround')).scenario;
    const east = view.military.records.find((record) => record.id === 'east-edge') as { position: unknown };
    expect(east.position).toEqual({ mode: 'independent', coordinates: [179.99, 10] });
    expect(view.military.records.some((record) => record.id === 'west-edge')).toBe(false);
    // An own-faction record outside the command whose position is hidden by a rule resolves to no location.
    const hidden = { ...state, rules: [...state.rules, ruleSchema.parse({ id: 'edge', audience: { type: 'faction', id: 'kestrel' },
      target: { type: 'record', id: 'copper-brigade' }, categories: { position: false }, updatedAt: at })] };
    const copper = campaignView(edited, hidden, viewer('kestrelGround')).scenario.military.records.find((record) => record.id === 'copper-brigade') as { position: unknown };
    expect(copper.position).toEqual(undisclosedPosition);
  });

  it('hides an edited geographical layer through a visibility rule, independently of map layer toggles', () => {
    const layer = s.layers[0];
    const rules = [...state.rules, ruleSchema.parse({ id: 'layer', audience: { type: 'faction', id: 'corvid' }, target: { type: 'layer', id: layer.id },
      categories: { geography: false }, updatedAt: at })];
    const edited: Scenario = { ...s, features: s.features.map((feature) => feature.layerId === layer.id
      ? { ...feature, geometry: feature.geometry.type === 'Point' ? { type: 'Point', coordinates: [-179.5, 1] } : feature.geometry } : feature) };
    const view = campaignView(edited, { ...state, rules }, viewer('corvidGround')).scenario;
    expect(view.layers.some((item) => item.id === layer.id)).toBe(false);
    expect(view.features.some((item) => item.layerId === layer.id)).toBe(false);
    expect(campaignView(edited, { ...state, rules }, viewer('kestrelGround')).scenario.layers.some((item) => item.id === layer.id)).toBe(true);
  });

  it('changes the access fingerprint when permissions change, so live clients are reset', () => {
    const before = accessFingerprint(state, viewer('kestrelGround'));
    const after = accessFingerprint({ ...state, grants: state.grants.slice(1) }, viewer('kestrelGround'));
    expect(after).not.toBe(before);
    expect(accessFingerprint(state, viewer('kestrelGround'))).toBe(before);
    expect(accessFor(s, state, viewer('kestrelGround')).canOrder('heron-division')).toBe(true);
  });

  it('diffs restricted views row by row and applies participation changes', () => {
    const first = campaignView(s, state, viewer('kestrelGround'));
    const { rows } = splitCampaign(first.scenario, first.play);
    const baseline = diffRows(new Map(), rows);
    expect(diffRows(baseline.hashes, rows).rows).toEqual([]);
    const notified = { ...state, notifications: [{ id: 'n1', kind: 'Order approved' as const, text: 'Fictional approval', audience: [{ type: 'faction' as const, id: 'kestrel' }],
      administrators: true, recordIds: ['heron-division'], at, campaignAt: s.campaignDate }] };
    const second = campaignView(s, notified, viewer('kestrelGround'));
    const change = diffRows(baseline.hashes, splitCampaign(second.scenario, second.play).rows);
    expect(change.rows.map((row) => row.collection)).toEqual(['play.notifications']);
    expect(applyPlayChange(first.play, { revision: 2, rows: change.rows }).notifications).toHaveLength(1);
    // The opposing player never receives it.
    expect(campaignView(s, notified, viewer('corvidGround')).play.notifications).toHaveLength(0);
    expect(playRows(campaignView(s, notified, viewer('corvidGround')).play).some((row) => row.collection === 'play.notifications')).toBe(false);
  });
});
