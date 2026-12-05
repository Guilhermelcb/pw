import type { Scenario } from '../domain/model.js';
import { isManaged, type MilitaryRecord } from '../domain/military/schema.js';
import {
  administrativeRoles, settingsOf, type Audience, type ControlEntry, type Grant, type Hierarchy, type InformationCategory,
  type MemberRole, type PlayState, type VisibilityRule,
} from './play.js';

/** Who is looking. Administrative roles see the authoritative campaign; everyone else gets a restricted read model. */
export interface Viewer { userId: string; role: MemberRole; factionIds: string[] }
export const isAdministrator = (viewer: Pick<Viewer, 'role'>) => administrativeRoles.has(viewer.role);

const hierarchyField: Record<Hierarchy, 'parentId' | 'operationalId' | 'commandId'> = {
  administrative: 'parentId', operational: 'operationalId', command: 'commandId',
};
/** Reference records describe the setting rather than forces: every member may read them. */
export const referenceKinds = new Set<MilitaryRecord['kind']>(['faction', 'alliance', 'diplomacy', 'ship-class', 'aircraft-type',
  'equipment-type', 'ground-template', 'capability-template']);
export const isControllable = (record: MilitaryRecord) => isManaged(record);

type Index = { byId: Map<string, MilitaryRecord>; children: (id: string, via: Hierarchy[]) => MilitaryRecord[]; faction: Map<string, MilitaryRecord[]> };
const indexCache = new WeakMap<MilitaryRecord[], Index>();

function buildIndex(records: MilitaryRecord[]): Index {
  const cached = indexCache.get(records);
  if (cached) return cached;
  const byId = new Map(records.map((record) => [record.id, record]));
  const lists = new Map<Hierarchy, Map<string, MilitaryRecord[]>>();
  const faction = new Map<string, MilitaryRecord[]>();
  for (const record of records) {
    if (!isManaged(record)) continue;
    if (record.factionId) faction.set(record.factionId, [...faction.get(record.factionId) ?? [], record]);
    for (const hierarchy of Object.keys(hierarchyField) as Hierarchy[]) {
      const parent = record[hierarchyField[hierarchy]];
      if (!parent) continue;
      const map = lists.get(hierarchy) ?? new Map<string, MilitaryRecord[]>();
      map.set(parent, [...map.get(parent) ?? [], record]);
      lists.set(hierarchy, map);
    }
  }
  const index: Index = {
    byId, faction,
    children: (id, via) => via.flatMap((hierarchy) => lists.get(hierarchy)?.get(id) ?? []),
  };
  indexCache.set(records, index);
  return index;
}

/**
 * Records reached from a target, with their organizational distance. A faction reaches its own records at distance 1.
 * Only organizational hierarchies are followed: hosting and formation-relative positions never extend authority.
 */
export function reach(records: MilitaryRecord[], targetId: string, scope: 'record' | 'branch', via: Hierarchy[]) {
  const index = buildIndex(records);
  const distances = new Map<string, number>();
  const target = index.byId.get(targetId);
  if (!target) return distances;
  distances.set(targetId, 0);
  if (scope === 'record') return distances;
  const queue: string[] = [targetId];
  if (target.kind === 'faction') {
    for (const record of index.faction.get(targetId) ?? []) {
      if (distances.has(record.id)) continue;
      distances.set(record.id, 1);
      queue.push(record.id);
    }
  }
  for (let head = 0; head < queue.length; head++) {
    const current = queue[head];
    const depth = distances.get(current)!;
    for (const child of index.children(current, via)) {
      if (distances.has(child.id)) continue;
      // Branch grants stay inside the target faction when the target is a faction.
      if (target.kind === 'faction' && isManaged(child) && child.factionId && child.factionId !== targetId) continue;
      distances.set(child.id, depth + 1);
      queue.push(child.id);
    }
  }
  return distances;
}

type Right = 'view' | 'edit' | 'order';
/** Effective control of one viewer. The nearest applicable grant decides each right; at equal distance a deny wins. */
export function resolveControl(records: MilitaryRecord[], grants: Grant[], userId: string): Map<string, ControlEntry> {
  const best = new Map<string, Record<Right, { depth: number; allow: boolean } | undefined>>();
  const index = buildIndex(records);
  for (const grant of grants) {
    if (grant.userId !== userId) continue;
    for (const [recordId, depth] of reach(records, grant.targetId, grant.scope, grant.hierarchies)) {
      const record = index.byId.get(recordId);
      if (!record || !isControllable(record)) continue;
      if (grant.kinds && !grant.kinds.includes(record.kind as typeof grant.kinds[number])) continue;
      const entry = best.get(recordId) ?? { view: undefined, edit: undefined, order: undefined };
      for (const right of ['view', 'edit', 'order'] as const) {
        if (!grant.rights[right]) continue;
        const allow = grant.effect === 'allow';
        const current = entry[right];
        if (!current || depth < current.depth || (depth === current.depth && !allow)) entry[right] = { depth, allow };
      }
      best.set(recordId, entry);
    }
  }
  const control = new Map<string, ControlEntry>();
  for (const [recordId, entry] of best) {
    const view = !!entry.view?.allow, edit = !!entry.edit?.allow, order = !!entry.order?.allow;
    // Editing and ordering require sight of the record.
    if (view || edit || order) control.set(recordId, { id: recordId, view: view || edit || order, edit, order });
  }
  return control;
}

export interface Access {
  viewer: Viewer;
  control: Map<string, ControlEntry>;
  /** Command records the viewer controls; command audiences match these. */
  commands: Set<string>;
  sees(record: MilitaryRecord, category: InformationCategory): boolean;
  campaign(category: InformationCategory): boolean;
  layer(layerId: string): boolean;
  matches(audience: Audience): boolean;
  canOrder(recordId: string): boolean;
  canEdit(recordId: string): boolean;
}

function audienceScore(audience: Audience, viewer: Viewer, commands: Set<string>): number | undefined {
  switch (audience.type) {
    case 'everyone': return 0;
    case 'faction': return viewer.factionIds.includes(audience.id) ? 1 : undefined;
    case 'command': return commands.has(audience.id) ? 2 : undefined;
    case 'player': return audience.id === viewer.userId ? 3 : undefined;
  }
}

function allied(records: MilitaryRecord[], factions: string[]) {
  const result = new Set<string>();
  for (const record of records) {
    if (record.kind === 'diplomacy' && record.relation === 'Allied') {
      if (factions.includes(record.firstFactionId)) result.add(record.secondFactionId);
      if (factions.includes(record.secondFactionId)) result.add(record.firstFactionId);
    }
    if (record.kind === 'alliance' && record.memberIds.some((member) => factions.includes(member)))
      for (const member of record.memberIds) result.add(member);
  }
  for (const faction of factions) result.delete(faction);
  return result;
}

/**
 * Build a viewer's access to a campaign. Rules are resolved per record and category: the most specific target
 * (record > branch by depth > faction > all) wins, then the most specific audience (player > command > faction > everyone),
 * and at a remaining tie the rule that hides wins. Without a rule, the viewer's own and allied faction defaults apply.
 */
export function accessFor(scenario: Pick<Scenario, 'military'>, play: Pick<PlayState, 'grants' | 'rules' | 'settings'>, viewer: Viewer): Access {
  const records = scenario.military.records;
  const control = resolveControl(records, play.grants, viewer.userId);
  const index = buildIndex(records);
  const commands = new Set([...control.values()].filter((entry) => entry.view && index.byId.get(entry.id)?.kind === 'command').map((entry) => entry.id));
  const settings = settingsOf(play as PlayState);
  const friends = allied(records, viewer.factionIds);
  const applicable = play.rules.flatMap((rule) => {
    const score = audienceScore(rule.audience, viewer, commands);
    return score === undefined ? [] : [{ rule, audience: score }];
  });
  // Branch rules are expanded once per access object.
  const branchDepths = new Map<VisibilityRule, Map<string, number>>();
  for (const { rule } of applicable) {
    if (rule.target.type === 'branch') branchDepths.set(rule, reach(records, rule.target.id, 'branch', rule.target.hierarchies));
  }
  const memo = new Map<string, boolean>();
  function targetScore(rule: VisibilityRule, record: MilitaryRecord): number | undefined {
    const target = rule.target;
    switch (target.type) {
      case 'all': return 0;
      case 'faction': return isManaged(record) && record.factionId === target.id ? 1 : undefined;
      case 'branch': {
        const depth = branchDepths.get(rule)?.get(record.id);
        return depth === undefined ? undefined : 2 + 1 / (2 + depth);
      }
      case 'record': return record.id === target.id ? 4 : undefined;
      case 'layer': return undefined;
    }
  }
  function decide(scores: { target: number; audience: number; value: boolean }[]): boolean | undefined {
    let winner: { target: number; audience: number; value: boolean } | undefined;
    for (const item of scores) {
      if (!winner || item.target > winner.target || (item.target === winner.target && (item.audience > winner.audience ||
        (item.audience === winner.audience && !item.value)))) winner = item;
    }
    return winner?.value;
  }
  function category(record: MilitaryRecord, key: InformationCategory): boolean {
    const scores = applicable.flatMap(({ rule, audience }) => {
      const value = rule.categories[key];
      if (value === undefined) return [];
      const target = targetScore(rule, record);
      return target === undefined ? [] : [{ target, audience, value }];
    });
    const ruled = decide(scores);
    if (ruled !== undefined) return ruled;
    const faction = isManaged(record) ? record.factionId : undefined;
    if (faction && viewer.factionIds.includes(faction)) return !!settings.ownFaction[key];
    if (faction && friends.has(faction)) return !!settings.allied[key];
    return false;
  }
  const access: Access = {
    viewer, control, commands,
    sees(record, key) {
      if (isAdministrator(viewer) || referenceKinds.has(record.kind)) return true;
      if (control.get(record.id)?.view) return true;
      const memoKey = record.id + '\u0000' + key;
      let value = memo.get(memoKey);
      if (value === undefined) {
        value = category(record, key);
        // An installation is disclosed only when both its identity and the installation category are visible.
        if (key === 'identity' && record.kind === 'installation') value = value && category(record, 'installations');
        memo.set(memoKey, value);
      }
      return value;
    },
    campaign(key) {
      if (isAdministrator(viewer)) return true;
      const ruled = decide(applicable.flatMap(({ rule, audience }) => rule.target.type === 'all' && rule.categories[key] !== undefined
        ? [{ target: 0, audience, value: rule.categories[key]! }] : []));
      return ruled ?? !!settings.campaign[key];
    },
    layer(layerId) {
      if (isAdministrator(viewer)) return true;
      const ruled = decide(applicable.flatMap(({ rule, audience }) => {
        const value = rule.categories.geography;
        if (value === undefined) return [];
        if (rule.target.type === 'layer' && rule.target.id === layerId) return [{ target: 4, audience, value }];
        if (rule.target.type === 'all') return [{ target: 0, audience, value }];
        return [];
      }));
      return ruled ?? settings.campaign.geography !== false;
    },
    matches(audience) {
      return isAdministrator(viewer) || audienceScore(audience, viewer, commands) !== undefined;
    },
    canOrder: (recordId) => isAdministrator(viewer) || (viewer.role === 'player' && !!control.get(recordId)?.order),
    canEdit: (recordId) => isAdministrator(viewer) || (viewer.role === 'player' && !!control.get(recordId)?.edit),
  };
  return access;
}

/** A stable summary of what decides a viewer's read model. A change requires the client to reload its view. */
export function accessFingerprint(play: Pick<PlayState, 'grants' | 'rules' | 'settings' | 'members'>, viewer: Viewer) {
  const member = play.members.find((item) => item.id === viewer.userId);
  return JSON.stringify([viewer.role, viewer.factionIds, member?.updatedAt, play.grants.filter((grant) => grant.userId === viewer.userId),
    play.rules, play.settings]);
}
