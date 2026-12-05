import { describe, expect, it } from 'vitest';
import { militaryRecordSchema, recordMetadata, type MilitaryRecord } from '../../packages/domain/military/schema.js';
import type { Scenario } from '../../packages/domain/model.js';
import { demoAccounts, multiplayerScenario } from '../../packages/shared-campaign/demo.js';
import { defaultSettings, emptyPlay, grantSchema, ruleSchema, type PlayState, type Submission } from '../../packages/shared-campaign/play.js';
import { campaignView, scrubber } from '../../packages/shared-campaign/view.js';

/**
 * Adversarial disclosure tests. A hidden enemy record carries deliberately distinctive names, identifiers, coordinates,
 * quantities and descriptions, and is then referenced from every structure a player can receive. None of those
 * markers may reach a restricted read model, however the authoritative state refers to them.
 */
const at = '1941-12-08T00:00:00.000Z';
const umpire = demoAccounts.umpire;
const ground = demoAccounts.kestrelGround;
const canary = {
  id: 'zz-canary-unit', name: 'Obsidian Lantern Detachment', shortName: 'Obsidian Lantern', notes: 'OBSIDIAN-NOTES do not disclose',
  coordinates: [124.987654, 17.123456] as [number, number], quantity: 987654.321,
};
const markers = ['Obsidian', 'OBSIDIAN', 'zz-canary', '987654', '124.987654', '17.123456', umpire.id, 'Fictional umpire'];

const grant = (userId: string, targetId: string) => grantSchema.parse({ id: 'g:' + userId + ':' + targetId, userId, targetId, scope: 'branch',
  rights: { view: true, edit: true, order: true }, updatedAt: at });

function adversarialCampaign(): { scenario: Scenario; play: PlayState } {
  const base = multiplayerScenario();
  const record = (fields: Record<string, unknown>) => militaryRecordSchema.parse({ ...recordMetadata('create'), ...fields }) as MilitaryRecord;
  const hidden = record({ kind: 'ground', id: canary.id, name: canary.name, shortName: canary.shortName, notes: canary.notes, factionId: 'corvid',
    parentId: 'corvid-command', source: 'OBSIDIAN-SOURCE', sourceId: 'zz-canary-source', additional: { secret: 'OBSIDIAN-ADDITIONAL' },
    customValues: { codeword: 'OBSIDIAN-CUSTOM' }, position: { mode: 'independent', coordinates: canary.coordinates },
    strength: { basis: 'Direct', authorized: 987654, present: 987654 },
    inventories: [{ resource: 'General supplies', resourceId: 'general-supplies', unit: 't', quantity: canary.quantity, source: 'OBSIDIAN-INVENTORY' }] });
  // An aircraft type only the enemy operates would reveal its order of battle.
  const hiddenType = record({ kind: 'aircraft-type', id: 'zz-canary-type', name: 'Obsidian Kite', factionId: 'corvid', specs: { maximumKnots: 987654 } });
  const hiddenAir = record({ kind: 'air', id: 'zz-canary-air', name: 'Obsidian Night Squadron', factionId: 'corvid', parentId: 'corvid-command',
    position: { mode: 'independent', coordinates: canary.coordinates }, aircraft: [{ templateId: hiddenType.id, present: 9, operational: 9 }] });
  // An own air unit under the ground commander's branch, so the commander sees an air mission that also uses hidden aircraft.
  const ownAir = record({ kind: 'air', id: 'heron-flight', name: 'Heron Liaison Flight', factionId: 'kestrel', parentId: 'kestrel-army',
    position: { mode: 'independent', coordinates: [124.3, 16.8] }, aircraft: [{ templateId: 'demo-scout', present: 2, operational: 2 }] });
  // A visible unit hosted aboard a hidden one keeps a resolved position but never the host reference.
  // Its own position necessarily discloses where the host is, which is why the host here is not the canary.
  const transport = record({ kind: 'ship', id: 'zz-canary-transport', name: 'Obsidian Ferry', factionId: 'corvid', parentId: 'corvid-command',
    position: { mode: 'independent', coordinates: [125.5, 17.5] } });
  const passenger = record({ kind: 'ground', id: 'heron-scouts', name: 'Heron Scouts', factionId: 'kestrel', parentId: 'heron-division',
    position: { mode: 'hosted', hostId: transport.id } });

  const order = base.orders.find((item) => item.subjectId === 'heron-division') ?? base.orders[0];
  const subject = 'heron-division';
  const ownOrder = { ...order, id: 'own-order', subjectId: subject, notes: 'Push past Obsidian Lantern Detachment',
    acknowledgements: [{ id: 'ack', code: 'R1', target: { entityId: canary.id, featureId: 'zz-canary-feature' }, fingerprint: 'zz-canary-fingerprint',
      actor: umpire.name + ' (Discord ' + umpire.id + ')', reason: 'Cleared beside Obsidian Lantern Detachment', at }] };
  const hiddenOrder = { ...order, id: 'zz-canary-order', subjectId: canary.id, name: 'Obsidian advance' };
  const dependencies = { route: 'zz-canary-route', subject: 'zz-canary-subject', datasets: 'd', overrides: 'o', conditions: 'zz-canary-conditions',
    infrastructure: 'i', rules: 'r' };
  const assessment = {
    id: 'own-assessment', orderId: ownOrder.id, orderRevision: ownOrder.revision, createdAt: at, policy: 'Warning', dependencies, fingerprint: 'zz-canary-fp',
    intervals: [{ from: 0, to: 10, legId: ownOrder.legs[0]?.id ?? 'leg', mode: 'off-road', terrain: { completeness: 'complete' }, overrides: ['zz-canary-override'],
      status: 'Passable', limitingEntityId: canary.id, reasons: ['Slowed by Obsidian Lantern Detachment'] }],
    diagnostics: [{ code: 'D1', severity: 'warning', message: 'Route passes zz-canary-unit (Obsidian Lantern Detachment)', entityId: canary.id,
      featureId: 'zz-canary-feature', evidence: 'Obsidian Pass survey' }],
    summary: { totalMeters: 10, byMode: {}, terrainMeters: {}, unknownMeters: 0, impassableMeters: 0, excludes: [], feasibility: 'Feasible with warnings',
      crossings: [{ featureId: 'zz-canary-feature', name: 'Obsidian Pass', at: 5, legId: 'leg', crossing: 'Bridge', status: 'Passable', reason: 'Obsidian' }] },
    transitions: [], speed: { limitingEntityId: canary.id },
  };
  const execution = {
    id: 'own-execution', scenarioId: base.id, orderId: ownOrder.id, orderRevision: ownOrder.revision, subjectId: subject, status: 'Active',
    distanceMeters: 0, elapsedSeconds: 0, movingSeconds: 0, waitingSeconds: 0, completedTransitions: [], lastCommittedPosition: [124.3, 16.8],
    headingPolicy: 'Follow route', assumptions: [{ kind: 'Speed override', metersPerHour: 1000, reason: 'Escort by Obsidian Lantern Detachment',
      actor: umpire.name + ' (Discord ' + umpire.id + ')', at }], dependencies, structureSignature: 'zz-canary-structure',
    participantIds: [subject, canary.id], review: { reasons: ['Obsidian Lantern Detachment moved'], detectedAt: at },
    createdAt: at, updatedAt: at, revision: 'r',
  };
  const mission = {
    id: 'own-mission', name: 'Liaison sortie', type: 'Reconnaissance', status: 'Active', departureAt: at, waypoints: [[124.4, 16.9]],
    allocations: [{ unitId: ownAir.id, templateId: 'demo-scout', quantity: 1 }, { unitId: 'zz-canary-air', templateId: 'zz-canary-type', quantity: 9 }],
    originId: 'rook-field', recoveryId: 'rook-field', diagnostics: ['Escorted by Obsidian Night Squadron'],
    outcome: { kind: 'Unresolved', hostId: 'rook-field', at, message: 'Recovered beside zz-canary-air' },
    flight: { phase: 'Outbound', at, position: [124.4, 16.9], leg: 0, phaseSeconds: 0, flownMeters: 0, airborneSeconds: 0, track: [],
      recoveryHostId: 'rook-field', fuel: { sourceId: 'rook-field', allocations: [
        { unitId: ownAir.id, templateId: 'demo-scout', quantity: 1, loadedLitres: 100, remainingLitres: 90, litresPerHour: 10 },
        { unitId: 'zz-canary-air', templateId: 'zz-canary-type', quantity: 9, loadedLitres: 987654, remainingLitres: 987654, litresPerHour: 10 }] } },
    createdAt: at, updatedAt: at, revision: 'r',
  };
  const hiddenLayer = { ...base.layers.find((item) => item.kind === 'Custom')!, id: 'zz-canary-layer', name: 'Obsidian Minefields' };
  const visibleFeature = base.features[0];
  const hiddenFeature = { ...visibleFeature, id: 'zz-canary-feature', layerId: hiddenLayer.id, name: 'Obsidian Pass' };
  const condition = (id: string, featureId: string) => ({ id, featureId, condition: 'Damaged', effectiveFrom: at, priority: 0, enabled: true,
    reason: 'OBSIDIAN-OUTCOME of the adjudication', actor: umpire.name + ' (Discord ' + umpire.id + ')', createdAt: at, updatedAt: at, revision: 'r' });
  const event = (id: string, summary: string, recordId: string, name: string, reason?: string) => ({ version: 1, id, scenarioId: base.id, transactionId: id,
    actor: umpire.name + ' (Discord ' + umpire.id + ')', recordedAt: at, campaignDate: at, type: 'Modify', codes: ['Modify'], summary, reason,
    changes: [{ recordId, name, fields: { notes: { before: 'OBSIDIAN-BEFORE', after: 'OBSIDIAN-AFTER' } } }] });
  const region = base.campaign.regions.find((item) => item.isDefault)!;

  const scenario = {
    ...base,
    layers: [...base.layers, hiddenLayer],
    features: [...base.features, hiddenFeature],
    military: { ...base.military, records: [...base.military.records, hidden, hiddenType, hiddenAir, ownAir, transport, passenger] },
    orders: [...base.orders.filter((item) => item.id !== order.id), ownOrder, hiddenOrder],
    assessments: [assessment],
    executions: [execution],
    infrastructureConditions: [condition('c-visible', visibleFeature.id), condition('zz-canary-condition', hiddenFeature.id)],
    journal: [
      event('j-grant', 'Command assignment · Corvid ground commander · Obsidian Lantern Detachment', 'grant:zz-canary', canary.name),
      event('j-member', 'Campaign membership · ' + umpire.name + ' · owner', 'member:' + umpire.id, umpire.name),
      event('j-adjudication', 'Adjudication · Obsidian ambush · Heron Division', subject, 'Heron Division', 'OBSIDIAN-OUTCOME authoritative result'),
      event('j-hidden', 'Edited Obsidian Lantern Detachment', canary.id, canary.name),
    ],
    campaign: { ...base.campaign,
      schedules: [{ id: 'own-schedule', orderId: ownOrder.id, subjectId: subject, departureAt: at, status: 'Started', diagnostic: 'Waited for Obsidian Lantern',
        reason: 'Held for zz-canary-unit', createdAt: at, updatedAt: at, revision: 'r' }],
      subjects: [{ subjectId: canary.id, regionId: region.id, lastSimulatedAt: at, position: canary.coordinates }],
      transfers: [{ id: 'zz-canary-transfer', subjectId: canary.id, executionId: 'x', fromRegionId: region.id, toRegionId: region.id, arrivalAt: at,
        distanceMeters: 987654, position: canary.coordinates, createdAt: at }],
    },
    aviation: { ...base.aviation, missions: [mission],
      carrierMotion: [{ subjectId: canary.id, orderId: hiddenOrder.id, orderRevision: 'r', startAt: at, endAt: at, from: 0, to: 1,
        fromPosition: canary.coordinates, toPosition: canary.coordinates }] },
  } as unknown as Scenario;

  const submission: Submission = {
    id: 'own-submission', kind: 'ground-movement', playerId: ground.id, playerName: ground.name, status: 'Scheduled', subjectIds: [subject], factionIds: ['kestrel'],
    revisions: [{ number: 1, payload: { kind: 'ground-movement', movement: { subjectId: subject, name: 'Advance', waypoints: [[124.3, 16.8], [124.35, 16.85]],
      modes: ['off-road'], departureAt: at } }, by: { id: ground.id, name: ground.name }, as: 'player', at, campaignAt: at }],
    history: [{ action: 'Submitted', status: 'Submitted', by: { id: ground.id, name: ground.name }, at, campaignAt: at, revision: 1 },
      { action: 'Approved', status: 'Approved', by: { id: umpire.id, name: umpire.name }, at, campaignAt: at, revision: 1, note: 'Mind the Obsidian Lantern Detachment' }],
    response: 'Approved despite zz-canary-unit', linked: { orderId: ownOrder.id, scheduleId: 'own-schedule' }, createdAt: at, updatedAt: at, revision: 'r',
  };
  const play: PlayState = { ...emptyPlay(),
    settings: [{ ...defaultSettings(), campaign: { infrastructure: true, clocks: true, geography: true, administrativeEvents: true },
      ownFaction: { identity: true, position: true, composition: true, installations: true, movementOrders: true, airMissions: true } }],
    members: [{ id: umpire.id, name: umpire.name, role: 'owner', factionIds: [], updatedAt: at },
      { id: ground.id, name: ground.name, role: 'player', factionIds: ['kestrel'], updatedAt: at }],
    grants: [grant(ground.id, 'kestrel-army')],
    rules: [ruleSchema.parse({ id: 'zz-canary-rule', audience: { type: 'faction', id: 'kestrel' }, target: { type: 'layer', id: hiddenLayer.id },
      categories: { geography: false }, note: 'OBSIDIAN-RULE', updatedAt: at })],
    submissions: [submission],
    notifications: [{ id: 'n1', kind: 'Operational interruption', text: 'Heron Division halted by Obsidian Lantern Detachment', audience: [{ type: 'faction', id: 'kestrel' }],
      administrators: true, recordIds: [subject], at, campaignAt: at },
    { id: 'zz-canary-notice', kind: 'Resource shortage', text: 'Obsidian supplies low', audience: [{ type: 'faction', id: 'kestrel' }],
      administrators: true, recordIds: [canary.id], at, campaignAt: at }],
  };
  return { scenario, play };
}

const viewer = { userId: ground.id, role: 'player' as const, factionIds: ['kestrel'] };

describe('restricted read models under adversarial content', () => {
  const { scenario, play } = adversarialCampaign();
  const view = campaignView(scenario, play, viewer);
  const text = JSON.stringify(view.scenario) + JSON.stringify(view.play);

  it('never sends a hidden name, identifier, coordinate, quantity, description or administrator identity', () => {
    for (const marker of markers) expect(text, marker).not.toContain(marker);
    // The authoritative campaign really does contain every marker, so the assertions above are meaningful.
    const authoritative = JSON.stringify(scenario) + JSON.stringify(play);
    for (const marker of markers) expect(authoritative, marker).toContain(marker);
  });

  it('keeps the player’s own operations, with hidden references removed rather than the operation', () => {
    const s = view.scenario;
    expect(s.orders.map((item) => item.id)).toEqual(expect.arrayContaining(['own-order']));
    expect(s.orders.some((item) => item.id === 'zz-canary-order')).toBe(false);
    const ack = s.orders.find((item) => item.id === 'own-order')!.acknowledgements[0];
    expect(ack.target).toEqual({});
    expect(ack.actor).toBe('Campaign administration');
    expect(s.executions[0].participantIds).toEqual(['heron-division']);
    expect(s.assessments[0].diagnostics[0]).not.toHaveProperty('entityId');
    expect(s.assessments[0].diagnostics[0].message).toContain('an undisclosed unit');
    expect(s.assessments[0].summary.crossings).toEqual([]);
    const mission = s.aviation.missions[0];
    expect(mission.allocations.map((item) => item.unitId)).toEqual(['heron-flight']);
    expect(mission.originId).toBe('undisclosed');
    expect(mission.flight?.fuel?.allocations).toHaveLength(1);
    expect(s.campaign.schedules).toHaveLength(1);
    expect(s.campaign.subjects).toEqual([]);
    expect(s.campaign.transfers).toEqual([]);
    expect(s.aviation.carrierMotion ?? []).toEqual([]);
    const scouts = s.military.records.find((item) => item.id === 'heron-scouts') as { position: unknown };
    expect(scouts.position).toEqual({ mode: 'independent', coordinates: [125.5, 17.5] });
  });

  it('sends only administrative events about visible records, without reasons, actors or field values', () => {
    const journal = view.scenario.journal;
    expect(journal.map((item) => item.id)).toEqual(['j-adjudication']);
    expect(journal[0]).toMatchObject({ actor: '', summary: 'Adjudication', changes: [{ recordId: 'heron-division', fields: {} }] });
    expect(journal[0]).not.toHaveProperty('reason');
  });

  it('drops conditions of hidden geography and the administrators’ reasons for visible ones', () => {
    expect(view.scenario.layers.some((item) => item.id === 'zz-canary-layer')).toBe(false);
    expect(view.scenario.infrastructureConditions.map((item) => item.id)).toEqual(['c-visible']);
    expect(view.scenario.infrastructureConditions[0]).toMatchObject({ reason: 'Reported condition', actor: 'Campaign administration' });
  });

  it('keeps the player’s submission history with administrators anonymised and hidden names scrubbed', () => {
    const [submission] = view.play.submissions;
    expect(submission.history[1].by).toEqual({ id: '0', name: 'Campaign administration' });
    expect(submission.response).toBe('Approved despite an undisclosed unit');
    expect(view.play.notifications.map((item) => item.id)).toEqual(['n1']);
    expect(view.play.notifications[0].text).toBe('Heron Division halted by an undisclosed unit');
  });

  it('stops reporting operation progress once the player loses sight of the order’s subject', () => {
    const revoked = { ...play, grants: [] };
    const hiddenRule = ruleSchema.parse({ id: 'hide-heron', audience: { type: 'player', id: ground.id }, target: { type: 'record', id: 'heron-division' },
      categories: { identity: false }, updatedAt: at });
    const after = campaignView(scenario, { ...revoked, rules: [...revoked.rules, hiddenRule] }, viewer);
    const [submission] = after.play.submissions;
    expect(submission.linked).toEqual({});
    expect(submission.status).toBe('Approved');
    expect(after.scenario.orders.some((item) => item.id === 'own-order')).toBe(false);
  });

  it('sends unaffiliated templates, the viewer’s own faction’s templates and those its records use, not the enemy’s', () => {
    const ids = new Set(view.scenario.military.records.map((item) => item.id));
    expect(ids.has('zz-canary-type')).toBe(false);
    expect(ids.has('demo-scout')).toBe(true);
    for (const record of view.scenario.military.records) for (const item of (record as { aircraft?: { templateId: string }[] }).aircraft ?? [])
      expect(ids.has(item.templateId)).toBe(true);
  });

  it('leaves no reference to a record the viewer does not receive', () => {
    const ids = new Set(view.scenario.military.records.map((item) => item.id));
    for (const record of view.scenario.military.records) {
      const value = record as Record<string, unknown> & { position?: { hostId?: string; formationId?: string } };
      for (const key of ['parentId', 'operationalId', 'commandId', 'controllerId', 'factionId']) if (typeof value[key] === 'string') expect(ids.has(value[key] as string), key).toBe(true);
      const host = value.position?.hostId ?? value.position?.formationId;
      if (host && host !== 'undisclosed') expect(ids.has(host)).toBe(true);
    }
    for (const order of view.scenario.orders) expect(ids.has(order.subjectId)).toBe(true);
    for (const item of view.scenario.executions) for (const id of item.participantIds) expect(ids.has(id)).toBe(true);
  });

  it('scrubs hidden names and identifiers from free text in one pass, longest first', () => {
    const clean = scrubber(scenario, view.scenario);
    expect(clean('Obsidian Lantern Detachment and Obsidian Lantern near zz-canary-unit')).toBe('an undisclosed unit and an undisclosed unit near an undisclosed unit');
    expect(clean('Heron Division (heron-division)')).toBe('Heron Division (heron-division)');
  });
});
