import { campaignSandbox } from '../domain/campaign/sandbox.js';
import { militaryRecordSchema, recordMetadata, type MilitaryRecord, type RecordKind } from '../domain/military/schema.js';
import { parseScenario, type Scenario } from '../domain/model.js';
import type { Audience, CategorySet, Hierarchy, MemberRole } from './play.js';

/**
 * Fictional multiplayer demonstration: the fictional Campaign clocks sandbox (Kestrel Federation) opposed by the
 * fictional Corvid Union, with the allied fictional Wren Isles. Every name, position and value is invented.
 */
export const demoAccounts = {
  umpire: { id: '50000000000000001', name: 'Fictional umpire', role: 'owner' },
  assistant: { id: '50000000000000002', name: 'Fictional assistant umpire', role: 'admin' },
  kestrelGround: { id: '50000000000000011', name: 'Kestrel ground commander', role: 'player' },
  kestrelAir: { id: '50000000000000012', name: 'Kestrel air commander', role: 'player' },
  kestrelNaval: { id: '50000000000000013', name: 'Kestrel naval commander', role: 'player' },
  corvidGround: { id: '50000000000000021', name: 'Corvid ground commander', role: 'player' },
  corvidAir: { id: '50000000000000022', name: 'Corvid air commander', role: 'player' },
  liaison: { id: '50000000000000031', name: 'Kestrel liaison observer', role: 'observer' },
} as const satisfies Record<string, { id: string; name: string; role: MemberRole }>;
export const demoFactions: Record<keyof typeof demoAccounts, string[]> = {
  umpire: [], assistant: [], kestrelGround: ['kestrel'], kestrelAir: ['kestrel'], kestrelNaval: ['kestrel'],
  corvidGround: ['corvid'], corvidAir: ['corvid'], liaison: ['kestrel'],
};

export function multiplayerScenario(): Scenario {
  const base = campaignSandbox();
  const record = (kind: RecordKind, id: string, name: string, fields: object = {}) =>
    militaryRecordSchema.parse({ ...recordMetadata('create'), kind, id, name, source: 'Fictional multiplayer demonstration', ...fields });
  const at = (lon: number, lat: number) => ({ mode: 'independent', coordinates: [lon, lat] });
  const supplies = (quantity: number) => [{ resourceId: 'general-supplies', resource: 'General supplies', unit: 't', quantity, source: 'Fictional' }];
  const reparent: Record<string, object> = {
    'kestrel-division': { parentId: 'kestrel-army' }, 'heron-division': { parentId: 'kestrel-army' },
    // Administratively a corps unit, operationally attached to the Kestrel Division: not inherited by the division's commander.
    'copper-brigade': { parentId: 'kestrel-command', operationalId: 'kestrel-division' },
    'tern-force': { parentId: 'kestrel-fleet' }, gannet: { parentId: 'kestrel-fleet' },
    'kite-field': { parentId: 'kestrel-air-wing' }, 'osprey-field': { parentId: 'kestrel-air-wing' }, 'plover-strip': { parentId: 'kestrel-air-wing' },
  };
  const records: MilitaryRecord[] = base.military.records.map((item) => reparent[item.id]
    ? militaryRecordSchema.parse({ ...item, ...reparent[item.id] }) : item);
  records.push(
    record('command', 'kestrel-army', 'Kestrel Army Group', { factionId: 'kestrel', parentId: 'kestrel-command', playerAssignmentLabel: 'Ground commander' }),
    record('command', 'kestrel-fleet', 'Kestrel Fleet', { factionId: 'kestrel', parentId: 'kestrel-command', playerAssignmentLabel: 'Naval commander' }),
    record('faction', 'corvid', 'Corvid Union', { color: '#c9634f', description: 'Fictional opposing faction.' }),
    record('faction', 'wren', 'Wren Isles', { color: '#7fbf7f', description: 'Fictional faction allied to the Kestrel Federation.' }),
    record('diplomacy', 'kestrel-corvid', 'Kestrel–Corvid hostilities', { firstFactionId: 'kestrel', secondFactionId: 'corvid', relation: 'Hostile' }),
    record('diplomacy', 'kestrel-wren', 'Kestrel–Wren alliance', { firstFactionId: 'kestrel', secondFactionId: 'wren', relation: 'Allied' }),
    record('command', 'corvid-command', 'Corvid Command', { factionId: 'corvid', playerAssignmentLabel: 'Corvid ground commander' }),
    record('ground', 'corvid-1-div', 'Corvid 1st Division', { factionId: 'corvid', parentId: 'corvid-command', echelon: 'Division', position: at(124.45, 17.05),
      strength: { basis: 'Direct', authorized: 12000, present: 10400 }, readiness: 80, inventories: supplies(60), mobilityProfileId: 'demo-foot' }),
    record('ground', 'corvid-guard', 'Corvid Guard Regiment', { factionId: 'corvid', parentId: 'corvid-1-div', echelon: 'Regiment', position: at(124.52, 17.12),
      strength: { basis: 'Direct', authorized: 3200, present: 3000 }, readiness: 90, mobilityProfileId: 'demo-foot' }),
    record('installation', 'rook-field', 'Rook Field', { factionId: 'corvid', parentId: 'corvid-command', position: at(124.8, 16.95), condition: 'Operational',
      capabilities: [{ category: 'Airfield', aviation: true, runwayMeters: 1200, runwaySurface: 'Grass (fictional)', aircraftCapacity: 18, launchPerHour: 12,
        recoveryPerHour: 12, details: {} }] }),
    record('air', 'corvid-strike', 'Corvid Strike Squadron', { factionId: 'corvid', parentId: 'corvid-command', echelon: 'Squadron', position: { mode: 'hosted', hostId: 'rook-field' },
      compositionComplete: true, aircraft: [{ templateId: 'demo-scout', authorized: 8, present: 6, operational: 6, damaged: 0 }], pilots: 7 }),
    record('naval', 'corvid-flotilla', 'Corvid Flotilla', { factionId: 'corvid', parentId: 'corvid-command', position: at(125.9, 17.6), heading: 220 }),
    record('ground', 'wren-garrison', 'Wren Isles Garrison', { factionId: 'wren', echelon: 'Battalion', position: at(124.98, 17.43),
      strength: { basis: 'Direct', authorized: 900, present: 850 }, readiness: 70, mobilityProfileId: 'demo-foot' }),
  );
  return parseScenario(JSON.parse(JSON.stringify({ ...base, name: 'Fictional Kestrel–Corvid multiplayer demonstration',
    description: 'Fictional two-faction campaign for player participation: assigned commands, restricted information, intelligence, orders and adjudication.',
    military: { ...base.military, records } })));
}

type Grant = { account: keyof typeof demoAccounts; targetId: string; scope: 'record' | 'branch'; hierarchies?: Hierarchy[];
  rights: { view: boolean; edit: boolean; order: boolean }; effect?: 'allow' | 'deny'; kinds?: ('command' | 'ground' | 'naval' | 'ship' | 'air' | 'installation')[] };
const full = { view: true, edit: true, order: true };

/** Administrative participation operations that set up the demonstration's players, permissions and intelligence. */
export function multiplayerSetup(scenario: Scenario) {
  const members = (Object.keys(demoAccounts) as (keyof typeof demoAccounts)[]).filter((key) => key !== 'umpire')
    .map((key) => ({ kind: 'member.save' as const, member: { id: demoAccounts[key].id, role: demoAccounts[key].role as MemberRole, factionIds: demoFactions[key] } }));
  const grants: Grant[] = [
    { account: 'kestrelGround', targetId: 'kestrel-army', scope: 'branch', rights: full },
    { account: 'kestrelAir', targetId: 'kestrel-air-wing', scope: 'branch', rights: full },
    { account: 'kestrelNaval', targetId: 'kestrel-fleet', scope: 'branch', rights: full },
    // Explicit exception: the Kestrel Fleet's carrier aviation stays with the air commander.
    { account: 'kestrelNaval', targetId: 'puffin-flight', scope: 'record', rights: { view: false, edit: true, order: true }, effect: 'deny' },
    { account: 'kestrelAir', targetId: 'puffin-flight', scope: 'record', rights: full },
    { account: 'corvidGround', targetId: 'corvid-command', scope: 'branch', rights: full },
    { account: 'corvidGround', targetId: 'corvid-strike', scope: 'record', rights: { view: false, edit: true, order: true }, effect: 'deny' },
    { account: 'corvidAir', targetId: 'corvid-strike', scope: 'record', rights: full },
    { account: 'corvidAir', targetId: 'rook-field', scope: 'record', rights: { view: true, edit: false, order: false } },
    { account: 'liaison', targetId: 'kestrel-command', scope: 'record', rights: { view: true, edit: false, order: false } },
  ];
  const kestrel: Audience = { type: 'faction', id: 'kestrel' }, corvid: Audience = { type: 'faction', id: 'corvid' };
  const rules: { audience: Audience; target: { type: 'record' | 'branch' | 'faction' | 'all'; id?: string }; categories: CategorySet; note: string }[] = [
    { audience: kestrel, target: { type: 'record', id: 'wren-garrison' }, categories: { strength: true, readiness: true }, note: 'Allied liaison reports.' },
    { audience: kestrel, target: { type: 'record', id: 'lark-company' }, categories: { identity: false }, note: 'A detachment known only to the umpires.' },
    { audience: { type: 'player', id: demoAccounts.kestrelAir.id }, target: { type: 'branch', id: 'kestrel-army' }, categories: { strength: true, movementOrders: true },
      note: 'The air commander supports the army group.' },
    { audience: corvid, target: { type: 'faction', id: 'corvid' }, categories: { strength: true }, note: 'Corvid commanders share strength returns.' },
  ];
  const records = new Map(scenario.military.records.map((item) => [item.id, item]));
  if (!records.has('corvid-1-div')) throw Error('Use the multiplayer demonstration scenario.');
  return [
    ...members,
    ...grants.map(({ account, ...grant }) => ({ kind: 'grant.save' as const, expected: null,
      grant: { userId: demoAccounts[account].id, hierarchies: grant.hierarchies ?? ['administrative'], effect: grant.effect ?? 'allow', ...grant } })),
    ...rules.map((rule) => ({ kind: 'rule.save' as const, expected: null, rule: { ...rule, target: rule.target as never } })),
    { kind: 'intel.save' as const, action: 'Reported' as const, expected: null, note: 'Initial situation.', contact: {
      audience: [kestrel], title: 'Enemy division west of the Kestrel River', reportedPosition: [124.4, 17.0] as [number, number], accuracyKm: 8,
      observedAt: '1941-12-07T20:00:00.000Z', estimatedIdentity: 'Probably a Corvid infantry division', estimatedKind: 'Ground' as const, estimatedSize: 'Division',
      confidence: 'Probable' as const, source: 'Merlin reconnaissance report (fictional)', disclosed: { Activity: 'Entrenching', Vehicles: 'Few observed' },
      adminNotes: 'True position is about 7 km north-east and the Guard Regiment is not reported.', linkedRecordId: 'corvid-1-div' } },
    { kind: 'intel.save' as const, action: 'Reported' as const, expected: null, contact: {
      audience: [kestrel], title: 'Airfield activity near Rook Field', reportedPosition: [124.82, 16.93] as [number, number], accuracyKm: 3,
      observedAt: '1941-12-07T22:30:00.000Z', estimatedKind: 'Installation' as const, confidence: 'Possible' as const, source: 'Wren Isles coast watchers (fictional)',
      disclosed: {}, linkedRecordId: 'rook-field' } },
    { kind: 'intel.save' as const, action: 'Reported' as const, expected: null, contact: {
      audience: [corvid], title: 'Naval force east of the sea sector', reportedPosition: [125.75, 17.15] as [number, number], accuracyKm: 25,
      observedAt: '1941-12-07T18:00:00.000Z', estimatedIdentity: 'Unknown task force', estimatedKind: 'Naval' as const, estimatedSize: 'Three to five ships',
      confidence: 'Doubtful' as const, source: 'Fishing vessel report (fictional)', disclosed: {}, linkedRecordId: 'tern-force' } },
  ];
}
