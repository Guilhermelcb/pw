import { z } from 'zod';
import { cancelMission, recallMission, reviewMission, saveMission, scheduleMission, setAirfieldCondition, validateMission } from '../../../packages/domain/aviation/admin.js';
import { missionSchema, revisable } from '../../../packages/domain/aviation/schema.js';
import { modifyDeparture, scheduleDeparture } from '../../../packages/domain/campaign/admin.js';
import type { CampaignPreview } from '../../../packages/domain/campaign/advance.js';
import { subjectTime } from '../../../packages/domain/campaign/clocks.js';
import { administrativeEvent, describeTransaction } from '../../../packages/domain/military/journal.js';
import { installRecord } from '../../../packages/domain/military/operations.js';
import { isEntity, isManaged, recordMetadata, type MilitaryRecord } from '../../../packages/domain/military/schema.js';
import type { Scenario } from '../../../packages/domain/model.js';
import { infrastructureConditionSchema, interpretInfrastructure } from '../../../packages/domain/movement/characteristics.js';
import { cancelExecution } from '../../../packages/domain/movement/execution.js';
import { orderEvent } from '../../../packages/domain/movement/history.js';
import { acknowledge, captureTrace, modesFor, openExecution, saveOrder, unacknowledged, validateOrder } from '../../../packages/domain/movement/orders.js';
import type { MovementOrder } from '../../../packages/domain/movement/schema.js';
import { describeSubject } from '../../../packages/domain/movement/subjects.js';
import { adjustInventory } from '../../../packages/domain/resources/admin.js';
import { assessRouteStreamed, type AssessmentEnvironment } from '../../../packages/domain/terrain/analysis.js';
import { accessFor, isAdministrator, type Access, type Viewer } from '../../../packages/shared-campaign/access.js';
import {
  adjudicationKinds, adjudicationSchema, audienceSchema, confidenceLevels, contactKinds, discordId, disclosureSchema, effectSchema,
  grantSchema, intelligenceSchema, memberRoles, memberSchema, notificationLimit, notificationSchema, orderPayloadSchema, ruleSchema,
  settingsOf, settingsSchema, submissionSchema, type Actor, type Audience, type MemberRole, type Notification, type OrderPayload,
  type PlayState, type Submission, type SubmissionStatus,
} from '../../../packages/shared-campaign/play.js';
import { campaignView, scrubber } from '../../../packages/shared-campaign/view.js';
import { finalizeChange, OperationError } from './operations.js';

export type CampaignState = { scenario: Scenario; play: PlayState };
type Environment = (scenario: Scenario) => Promise<AssessmentEnvironment>;
const id = z.string().trim().min(1).max(240);
const uid = () => crypto.randomUUID();
const now = () => new Date().toISOString();
export const actorLabel = (actor: Actor) => actor.name + ' (Discord ' + actor.id + ')';
const unavailable = () => new OperationError(404, 'record_unavailable', 'This record is unavailable to your account.');
const stale = () => new OperationError(409, 'stale_record', 'This record changed. Reload the latest version before editing it again.');
const forbidden = (message = 'Your assignments do not permit this order.') => new OperationError(403, 'not_permitted', message);

/** Viewer of a member from the authoritative membership role and the campaign's member details. */
export function viewerOf(play: PlayState, userId: string, role: MemberRole): Viewer {
  return { userId, role, factionIds: play.members.find((member) => member.id === userId)?.factionIds ?? [] };
}

function notify(play: PlayState, input: Omit<Notification, 'id' | 'at' | 'audience' | 'administrators' | 'recordIds'> &
  Partial<Pick<Notification, 'audience' | 'administrators' | 'recordIds'>>): PlayState {
  const item = notificationSchema.parse({ administrators: true, audience: [], recordIds: [], ...input, id: uid(), at: now() });
  return { ...play, notifications: [...play.notifications, item].slice(-notificationLimit) };
}

// ---------------------------------------------------------------------------------------------------------------
// Administrative operations on membership, permissions, visibility, intelligence, review and adjudication.

const intelInput = intelligenceSchema.omit({ history: true, createdAt: true, updatedAt: true, revision: true, status: true }).extend({ id: id.optional() });
const adjudicationInput = adjudicationSchema.omit({ id: true, by: true, at: true, campaignAt: true, journalEventIds: true });
export const reviewOperationSchema = z.object({ kind: z.literal('submission.review'), id, expected: id,
  action: z.enum(['Under review', 'Revision requested', 'Approved', 'Rejected']), response: z.string().trim().max(4000).optional(),
  payload: orderPayloadSchema.optional(), acknowledgement: z.string().trim().max(1000).optional() });
export type ReviewOperation = z.infer<typeof reviewOperationSchema>;
export const playOperationSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('member.save'), member: z.object({ id: discordId, role: z.enum(memberRoles),
    factionIds: z.array(id).max(64).default([]), note: z.string().max(4000).optional() }) }),
  z.object({ kind: z.literal('member.remove'), userId: discordId }),
  z.object({ kind: z.literal('grant.save'), grant: grantSchema.omit({ id: true, updatedAt: true }).extend({ id: id.optional() }), expected: z.string().nullable() }),
  z.object({ kind: z.literal('grant.remove'), id }),
  z.object({ kind: z.literal('rule.save'), rule: ruleSchema.omit({ id: true, updatedAt: true }).extend({ id: id.optional() }), expected: z.string().nullable() }),
  z.object({ kind: z.literal('rule.remove'), id }),
  z.object({ kind: z.literal('settings.save'), settings: settingsSchema.omit({ id: true, updatedAt: true }) }),
  z.object({ kind: z.literal('intel.save'), contact: intelInput, action: z.enum(['Reported', 'Updated', 'Corrected', 'Revealed']),
    note: z.string().trim().max(4000).optional(), expected: z.string().nullable() }),
  z.object({ kind: z.literal('intel.withdraw'), id, note: z.string().trim().max(4000).optional(), expected: id }),
  reviewOperationSchema,
  z.object({ kind: z.literal('adjudication.record'), adjudication: adjudicationInput }),
]);
export type PlayOperation = z.infer<typeof playOperationSchema>;
export const playOperationKinds = new Set<string>(playOperationSchema.options.map((option) => option.shape.kind.value));

export type Context = { actor: Actor; role: MemberRole; visibility?: string; environment: Environment; userExists: (userId: string) => Promise<string | undefined> };

function journal(s: Scenario, summary: string, recordId: string, name: string, fields: Record<string, { before?: unknown; after?: unknown }>, reason?: string) {
  return { ...s, journal: [...s.journal, administrativeEvent({ scenarioId: s.id, campaignDate: s.campaignDate }, 'Settings', summary,
    [{ recordId, name, fields }], reason)] };
}

function checkAudience(s: Scenario, play: PlayState, audience: Audience[]) {
  const records = new Map(s.military.records.map((record) => [record.id, record]));
  for (const item of audience) {
    if (item.type === 'faction' && records.get(item.id)?.kind !== 'faction') throw Error('Choose an existing faction for the audience.');
    if (item.type === 'command' && records.get(item.id)?.kind !== 'command') throw Error('Choose an existing command for the audience.');
    if (item.type === 'player' && !play.members.some((member) => member.id === item.id)) throw Error('Choose a campaign member for the audience.');
  }
}

export async function runPlayOperation(state: CampaignState, op: PlayOperation, context: Context): Promise<CampaignState> {
  const { actor } = context;
  let { scenario: s, play } = state;
  const time = now();
  switch (op.kind) {
    case 'member.save': {
      const name = await context.userExists(op.member.id);
      if (!name) throw new OperationError(404, 'user-not-found', 'Ask this person to sign in once before granting them access.');
      const before = play.members.find((member) => member.id === op.member.id);
      const roles = [before?.role, op.member.role];
      if (before?.role === 'owner' && op.member.role !== 'owner') throw new OperationError(409, 'owner_required', 'The campaign owner keeps the owner role.');
      if (op.member.role === 'owner' && before?.role !== 'owner') throw new OperationError(409, 'owner_required', 'A campaign has one owner.');
      if (roles.includes('admin') && context.role !== 'owner' && before?.role !== op.member.role)
        throw new OperationError(403, 'owner_required', 'Only the campaign owner grants or removes administrator access.');
      if (context.visibility === 'administrator-only' && !['owner', 'admin'].includes(op.member.role))
        throw new OperationError(409, 'invalid-membership', 'Players and observers need a restricted or unrestricted testing campaign.');
      if (op.member.id === actor.id && before?.role !== op.member.role) throw new OperationError(409, 'invalid-membership', 'You cannot change your own role.');
      for (const faction of op.member.factionIds) if (!s.military.records.some((record) => record.id === faction && record.kind === 'faction'))
        throw Error('Choose existing factions for the member.');
      const member = memberSchema.parse({ ...op.member, name, updatedAt: time });
      play = { ...play, members: before ? play.members.map((item) => item.id === member.id ? member : item) : [...play.members, member] };
      s = journal(s, 'Campaign membership · ' + name + ' · ' + member.role, 'member:' + member.id, name,
        { role: { before: before?.role, after: member.role }, factionIds: { before: before?.factionIds, after: member.factionIds } });
      play = notify(play, { kind: 'Assignment changed', text: 'Your campaign membership is now ' + member.role + '.', audience: [{ type: 'player', id: member.id }],
        campaignAt: s.campaignDate });
      return { scenario: s, play };
    }
    case 'member.remove': {
      const before = play.members.find((member) => member.id === op.userId);
      if (!before) throw new OperationError(404, 'member-not-found', 'This person is not a campaign member.');
      if (before.role === 'owner' || op.userId === actor.id) throw new OperationError(409, 'invalid-membership', 'The owner and your own account cannot be removed.');
      if (before.role === 'admin' && context.role !== 'owner') throw new OperationError(403, 'owner_required', 'Only the campaign owner removes administrators.');
      play = { ...play, members: play.members.filter((member) => member.id !== op.userId), grants: play.grants.filter((grant) => grant.userId !== op.userId),
        rules: play.rules.filter((rule) => !(rule.audience.type === 'player' && rule.audience.id === op.userId)) };
      s = journal(s, 'Campaign membership removed · ' + before.name, 'member:' + before.id, before.name, { role: { before: before.role } });
      return { scenario: s, play };
    }
    case 'grant.save': {
      const before = op.grant.id ? play.grants.find((grant) => grant.id === op.grant.id) : undefined;
      if ((before?.updatedAt ?? null) !== op.expected) throw stale();
      if (!play.members.some((member) => member.id === op.grant.userId && (member.role === 'player' || member.role === 'observer')))
        throw Error('Assign authority to a player or observer of this campaign.');
      const target = s.military.records.find((record) => record.id === op.grant.targetId);
      if (!target || !(isManaged(target) || target.kind === 'faction')) throw Error('Choose a faction, command or force record.');
      const member = play.members.find((item) => item.id === op.grant.userId)!;
      if (member.role === 'observer' && (op.grant.rights.edit || op.grant.rights.order) && op.grant.effect === 'allow')
        throw Error('Observers may receive view authority only.');
      const grant = grantSchema.parse({ ...op.grant, id: before?.id ?? uid(), updatedAt: new Date(Math.max(Date.now(), before ? Date.parse(before.updatedAt) + 1 : 0)).toISOString() });
      play = { ...play, grants: before ? play.grants.map((item) => item.id === grant.id ? grant : item) : [...play.grants, grant] };
      s = journal(s, 'Command assignment · ' + member.name + ' · ' + target.name, 'grant:' + grant.id, target.name, { grant: { before, after: grant } });
      play = notify(play, { kind: 'Assignment changed', text: 'Your authority over ' + target.name + ' changed.', audience: [{ type: 'player', id: member.id }],
        campaignAt: s.campaignDate });
      return { scenario: s, play };
    }
    case 'grant.remove': {
      const before = play.grants.find((grant) => grant.id === op.id);
      if (!before) throw unavailable();
      const target = s.military.records.find((record) => record.id === before.targetId);
      play = { ...play, grants: play.grants.filter((grant) => grant.id !== op.id) };
      s = journal(s, 'Command assignment removed · ' + (target?.name ?? before.targetId), 'grant:' + before.id, target?.name ?? before.targetId, { grant: { before } });
      play = notify(play, { kind: 'Assignment changed', text: 'One of your command assignments was removed.', audience: [{ type: 'player', id: before.userId }],
        campaignAt: s.campaignDate });
      return { scenario: s, play };
    }
    case 'rule.save': {
      const before = op.rule.id ? play.rules.find((rule) => rule.id === op.rule.id) : undefined;
      if ((before?.updatedAt ?? null) !== op.expected) throw stale();
      checkAudience(s, play, [op.rule.audience]);
      const target = op.rule.target;
      if (target.type === 'layer' ? !s.layers.some((layer) => layer.id === target.id)
        : target.type !== 'all' && !s.military.records.some((record) => record.id === target.id)) throw Error('Choose an existing rule target.');
      const rule = ruleSchema.parse({ ...op.rule, id: before?.id ?? uid(), updatedAt: new Date(Math.max(Date.now(), before ? Date.parse(before.updatedAt) + 1 : 0)).toISOString() });
      play = { ...play, rules: before ? play.rules.map((item) => item.id === rule.id ? rule : item) : [...play.rules, rule] };
      return { scenario: journal(s, 'Visibility rule ' + (before ? 'modified' : 'created'), 'rule:' + rule.id, 'Visibility rule', { rule: { before, after: rule } }), play };
    }
    case 'rule.remove': {
      const before = play.rules.find((rule) => rule.id === op.id);
      if (!before) throw unavailable();
      play = { ...play, rules: play.rules.filter((rule) => rule.id !== op.id) };
      return { scenario: journal(s, 'Visibility rule removed', 'rule:' + before.id, 'Visibility rule', { rule: { before } }), play };
    }
    case 'settings.save': {
      const before = settingsOf(play);
      const settings = settingsSchema.parse({ ...op.settings, id: 'settings', updatedAt: time });
      play = { ...play, settings: [settings] };
      return { scenario: journal(s, 'Player participation settings modified', 'settings', 'Participation settings', { settings: { before, after: settings } }), play };
    }
    case 'intel.save': {
      const before = op.contact.id ? play.intelligence.find((item) => item.id === op.contact.id) : undefined;
      if ((before?.revision ?? null) !== op.expected) throw stale();
      checkAudience(s, play, op.contact.audience);
      if (op.contact.linkedRecordId && !s.military.records.some((record) => record.id === op.contact.linkedRecordId)) throw Error('Choose an existing linked record.');
      const contact = intelligenceSchema.parse({ ...before, ...op.contact, id: before?.id ?? uid(), status: 'Active',
        history: [...before?.history ?? [], { action: before ? op.action : 'Reported', by: actor, at: time, campaignAt: s.campaignDate, note: op.note }],
        createdAt: before?.createdAt ?? time, updatedAt: time, revision: uid() });
      play = { ...play, intelligence: before ? play.intelligence.map((item) => item.id === contact.id ? contact : item) : [...play.intelligence, contact] };
      play = notify(play, { kind: 'Intelligence update', text: 'Intelligence ' + (before ? op.action.toLowerCase() : 'reported') + ': ' + contact.title + '.',
        audience: contact.audience, intelligenceId: contact.id, campaignAt: s.campaignDate });
      return { scenario: s, play };
    }
    case 'intel.withdraw': {
      const before = play.intelligence.find((item) => item.id === op.id);
      if (!before) throw unavailable();
      if (before.revision !== op.expected) throw stale();
      const contact = { ...before, status: 'Withdrawn' as const, updatedAt: time, revision: uid(),
        history: [...before.history, { action: 'Withdrawn' as const, by: actor, at: time, campaignAt: s.campaignDate, note: op.note }] };
      play = { ...play, intelligence: play.intelligence.map((item) => item.id === contact.id ? contact : item) };
      play = notify(play, { kind: 'Intelligence update', text: 'Intelligence withdrawn: ' + contact.title + '.', audience: contact.audience, campaignAt: s.campaignDate });
      return { scenario: s, play };
    }
    case 'submission.review':
      return reviewSubmission({ scenario: s, play }, op, context);
    case 'adjudication.record':
      return recordAdjudication({ scenario: s, play }, op.adjudication, context);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Player operations

export const playerOperationSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('submission.save'), id: id.optional(), payload: orderPayloadSchema, submit: z.boolean(), expected: z.string().nullable(),
    note: z.string().trim().max(4000).optional() }),
  z.object({ kind: z.literal('submission.withdraw'), id, expected: id, reason: z.string().trim().max(4000).optional() }),
  z.object({ kind: z.literal('record.edit'), recordId: id, expected: id, patch: z.object({ shortName: z.string().trim().max(240).optional(),
    notes: z.string().max(4000).optional(), mapVisibility: z.enum(['Automatic', 'Always visible', 'Hidden']).optional() }).strict() }),
]);
export type PlayerOperation = z.infer<typeof playerOperationSchema>;

/** Records an order acts on. Every one must be visible to the player and carry the order right. */
export function orderSubjects(s: Scenario, play: PlayState, payload: OrderPayload, playerId?: string): string[] {
  switch (payload.kind) {
    case 'ground-movement':
    case 'naval-movement': return [payload.movement.subjectId];
    case 'air-mission': return [...new Set(payload.mission.allocations.map((item) => item.unitId))];
    case 'organization': return [payload.organization.recordId];
    case 'replenishment': return [payload.replenishment.entityId];
    case 'cancellation': {
      const { target, targetId } = payload.cancellation;
      if (target === 'movement') {
        const order = s.orders.find((item) => item.id === targetId);
        if (!order) throw unavailable();
        return [order.subjectId];
      }
      if (target === 'air-mission') {
        const mission = s.aviation.missions.find((item) => item.id === targetId);
        if (!mission) throw unavailable();
        return [...new Set(mission.allocations.map((item) => item.unitId))];
      }
      const submission = play.submissions.find((item) => item.id === targetId && (!playerId || item.playerId === playerId));
      if (!submission) throw unavailable();
      return submission.subjectIds;
    }
  }
}

/** Check that every subject may be ordered by the viewer and every referenced record is visible to the viewer. */
function checkOrderAccess(state: CampaignState, payload: OrderPayload, access: Access, subjectIds: string[]) {
  const records = new Map(state.scenario.military.records.map((record) => [record.id, record]));
  const view = campaignView(state.scenario, state.play, access.viewer);
  const visible = new Set(view.scenario.military.records.map((record) => record.id));
  for (const subject of subjectIds) {
    if (!visible.has(subject)) throw unavailable();
    if (!access.canOrder(subject)) throw forbidden();
  }
  const referenced: (string | null | undefined)[] = [];
  if (payload.kind === 'air-mission') referenced.push(payload.mission.originId, payload.mission.recoveryId, payload.mission.alternateRecoveryId,
    ...payload.mission.allocations.map((item) => item.templateId));
  if (payload.kind === 'organization') referenced.push(payload.organization.parentId, payload.organization.operationalId, payload.organization.commandId);
  for (const ref of referenced) if (ref && !visible.has(ref)) throw unavailable();
  const kind = (subjectId: string) => records.get(subjectId)?.kind;
  if (payload.kind === 'ground-movement' && kind(payload.movement.subjectId) !== 'ground') throw Error('Ground movement needs a ground formation.');
  if (payload.kind === 'naval-movement' && !['naval', 'ship'].includes(kind(payload.movement.subjectId) ?? '')) throw Error('Naval movement needs a naval formation or ship.');
  if (payload.kind === 'air-mission' && payload.mission.allocations.some((item) => kind(item.unitId) !== 'air')) throw Error('Air missions draw aircraft from air units.');
  if (payload.kind === 'replenishment' && !isEntity(records.get(payload.replenishment.entityId)!)) throw Error('Choose a unit that holds resources.');
}

function access(state: CampaignState, viewer: Viewer) {
  return accessFor(state.scenario, state.play, viewer);
}

function submissionNotice(play: PlayState, submission: Submission, kind: Notification['kind'], text: string, campaignAt: string) {
  return notify(play, { kind, text, audience: [{ type: 'player', id: submission.playerId }], submissionId: submission.id, campaignAt });
}

export function runPlayerOperation(state: CampaignState, op: PlayerOperation, actor: Actor, viewer: Viewer): CampaignState {
  if (viewer.role === 'observer') throw forbidden('Observers cannot submit orders or edit records.');
  const { scenario: s } = state;
  let { play } = state;
  const time = now();
  const rights = access(state, viewer);
  const settings = settingsOf(play);
  switch (op.kind) {
    case 'submission.save': {
      const before = op.id ? play.submissions.find((item) => item.id === op.id && item.playerId === actor.id) : undefined;
      if (op.id && !before) throw unavailable();
      if ((before?.revision ?? null) !== op.expected) throw stale();
      if (before && !settings.reviseWhen.includes(before.status)) throw new OperationError(409, 'not_revisable', 'This order can no longer be revised.');
      if (before && before.kind !== op.payload.kind) throw Error('A revision keeps the order type.');
      const subjectIds = orderSubjects(s, play, op.payload, actor.id);
      checkOrderAccess(state, op.payload, rights, subjectIds);
      const status: SubmissionStatus = op.submit ? 'Submitted' : before && before.status !== 'Draft' ? before.status : 'Draft';
      const number = (before?.revisions.at(-1)?.number ?? 0) + 1;
      const factionIds = [...new Set(subjectIds.flatMap((subject) => {
        const record = s.military.records.find((item) => item.id === subject);
        return record && isManaged(record) && record.factionId ? [record.factionId] : [];
      }))];
      const submission = submissionSchema.parse({
        id: before?.id ?? uid(), kind: op.payload.kind, playerId: actor.id, playerName: actor.name, status, subjectIds, factionIds,
        revisions: [...before?.revisions ?? [], { number, payload: op.payload, by: actor, as: 'player', at: time, campaignAt: s.campaignDate, note: op.note }],
        history: [...before?.history ?? [], { action: before ? (op.submit && before.status === 'Draft' ? 'Submitted' : 'Revised') : op.submit ? 'Submitted' : 'Drafted',
          status, by: actor, at: time, campaignAt: s.campaignDate, note: op.note, revision: number }],
        response: before?.response, linked: {}, createdAt: before?.createdAt ?? time, updatedAt: time, revision: uid(),
      });
      play = { ...play, submissions: before ? play.submissions.map((item) => item.id === submission.id ? submission : item) : [...play.submissions, submission] };
      if (op.submit) play = notify(play, { kind: 'Order submitted', text: actor.name + ' submitted ' + label(submission) + ' (revision ' + number + ').',
        audience: [{ type: 'player', id: actor.id }], submissionId: submission.id, recordIds: subjectIds, campaignAt: s.campaignDate });
      return { scenario: s, play };
    }
    case 'submission.withdraw': {
      const before = play.submissions.find((item) => item.id === op.id && item.playerId === actor.id);
      if (!before) throw unavailable();
      if (before.revision !== op.expected) throw stale();
      if (!settings.withdrawWhen.includes(before.status) || before.linked.orderId || before.linked.missionId)
        throw new OperationError(409, 'not_withdrawable', 'This order can no longer be withdrawn. Submit a cancellation request instead.');
      const latest = before.revisions.at(-1)!.number;
      const submission = { ...before, status: 'Cancelled' as const, updatedAt: time, revision: uid(),
        history: [...before.history, { action: 'Withdrawn', status: 'Cancelled' as const, by: actor, at: time, campaignAt: s.campaignDate, note: op.reason, revision: latest }] };
      play = { ...play, submissions: play.submissions.map((item) => item.id === submission.id ? submission : item) };
      play = notify(play, { kind: 'Order withdrawn', text: actor.name + ' withdrew ' + label(submission) + '.', audience: [{ type: 'player', id: actor.id }],
        submissionId: submission.id, campaignAt: s.campaignDate });
      return { scenario: s, play };
    }
    case 'record.edit': {
      const record = s.military.records.find((item) => item.id === op.recordId);
      const view = campaignView(s, play, viewer).scenario;
      if (!record || !view.military.records.some((item) => item.id === op.recordId)) throw unavailable();
      if (!rights.canEdit(record.id)) throw forbidden('Your assignments do not permit editing this record.');
      if (record.revision !== op.expected) throw stale();
      const keys = Object.keys(op.patch) as (keyof typeof op.patch)[];
      if (!keys.length || keys.some((key) => !settings.editableAttributes.includes(key))) throw forbidden('Players may edit only the attributes the administrators allow.');
      const military = installRecord(s.military, { ...record, ...op.patch, ...recordMetadata('edit', record) });
      const event = describeTransaction(s.military, military, { scenarioId: s.id, campaignDate: s.campaignDate, reason: 'Edited by assigned player' });
      return { scenario: { ...s, military, journal: event ? [...s.journal, event] : s.journal }, play };
    }
  }
}

const label = (submission: Pick<Submission, 'kind' | 'revisions'>) => {
  const payload = submission.revisions.at(-1)!.payload;
  switch (payload.kind) {
    case 'ground-movement': case 'naval-movement': return 'movement order “' + payload.movement.name + '”';
    case 'air-mission': return 'air mission “' + payload.mission.name + '”';
    case 'cancellation': return 'cancellation request';
    case 'organization': return 'organization request';
    case 'replenishment': return 'replenishment request';
  }
};

// ---------------------------------------------------------------------------------------------------------------
// Conversion of approved orders into authoritative records. The domain functions validate everything again.

const freeModes = (s: Scenario, domain: 'ground' | 'naval') => modesFor(s).filter((mode) => mode.domain === domain);

export function movementOrder(s: Scenario, payload: Extract<OrderPayload, { kind: 'ground-movement' | 'naval-movement' }>['movement'], orderId: string): MovementOrder {
  const subject = describeSubject(s.military.records, payload.subjectId);
  if (!subject?.independent || !subject.pose) throw Error('The formation must move independently. Attached units move with their formation.');
  const domain = subject.domain as 'ground' | 'naval' | undefined;
  if (!domain) throw Error('Only ground and naval formations follow movement orders.');
  const time = now();
  // The route always starts where the formation is when the order becomes authoritative.
  const points = [subject.pose.coordinates, ...payload.waypoints.slice(1)];
  const waypoints = points.map((coordinates) => ({ id: uid(), coordinates }));
  const legs = waypoints.slice(1).map((point, index) => {
    const mode = payload.modes.length === 1 ? payload.modes[0] : payload.modes[index];
    if (!freeModes(s, domain).some((item) => item.id === mode)) throw Error('Choose an available ' + domain + ' transportation mode.');
    return { id: uid(), from: waypoints[index].id, to: point.id, mode };
  });
  let order: MovementOrder = { id: orderId, revision: uid(), scenarioId: s.id, subjectId: payload.subjectId, name: payload.name, status: 'Draft',
    origin: { type: 'Current position', coordinates: subject.pose.coordinates }, plannedFrom: subject.pose.coordinates, waypoints, legs,
    acknowledgements: [], requestedDeparture: payload.departureAt, notes: payload.notes, createdAt: time, updatedAt: time };
  for (const leg of legs) {
    const mode = modesFor(s).find((item) => item.id === leg.mode);
    if (mode?.infrastructure) order = captureTrace(s, order, leg.id);
  }
  return order;
}

function linkedOrder(play: PlayState, submissionId: string) {
  return play.submissions.find((item) => item.id === submissionId)?.linked ?? {};
}

async function approve(state: CampaignState, submission: Submission, payload: OrderPayload, context: Context, acknowledgement?: string) {
  let s = state.scenario;
  const actor = actorLabel(context.actor);
  const linked: Submission['linked'] = { ...linkedOrder(state.play, submission.id) };
  let status: SubmissionStatus = 'Completed';
  switch (payload.kind) {
    case 'ground-movement':
    case 'naval-movement': {
      let order = movementOrder(s, payload.movement, uid());
      const issues = validateOrder(s, order);
      if (acknowledgement) for (const issue of unacknowledged(order, issues)) order = acknowledge(order, issue, acknowledgement, actor);
      const saved = saveOrder(s, order, 'Ready');
      s = { ...s, orders: [...s.orders, saved], journal: [...s.journal, orderEvent(s, undefined, saved)] };
      const assessment = await assessRouteStreamed(s, saved, { ...await context.environment(s), requestedKnots: payload.movement.requestedKnots });
      s = { ...s, assessments: [...s.assessments, assessment] };
      if (assessment.summary.feasibility === 'Blocked') throw Error('The route assessment is blocked: ' +
        assessment.diagnostics.filter((item) => item.severity === 'error').map((item) => item.message).join(' '));
      const departure = Math.max(Date.parse(payload.movement.departureAt), Date.parse(subjectTime(s, saved.subjectId)));
      s = scheduleDeparture(s, saved.id, new Date(departure).toISOString(), 'Approved player order');
      linked.orderId = saved.id;
      linked.scheduleId = s.campaign.schedules.find((item) => item.orderId === saved.id)?.id;
      status = 'Scheduled';
      break;
    }
    case 'air-mission': {
      const saved = saveMission(s, { ...payload.mission, preparationMinutes: undefined }, 'Approved player order');
      const validated = validateMission(saved.scenario, saved.mission.id);
      if (validated.review.errors.length) throw Error('The air mission is not feasible: ' + validated.review.errors.join(' '));
      s = scheduleMission(validated.scenario, saved.mission.id, 'Approved player order');
      linked.missionId = saved.mission.id;
      status = 'Scheduled';
      break;
    }
    case 'cancellation': {
      const { target, targetId, reason } = payload.cancellation;
      if (target === 'movement') {
        const schedule = s.campaign.schedules.find((item) => item.orderId === targetId && (item.status === 'Scheduled' || item.status === 'Paused'));
        const execution = s.executions.find((item) => item.orderId === targetId && openExecution(item.status));
        if (schedule) s = modifyDeparture(s, schedule.id, { status: 'Cancelled' }, reason);
        else if (execution) {
          const result = cancelExecution(s, execution.id, reason);
          s = { ...s, executions: result.executions, journal: [...s.journal, result.event] };
        } else throw Error('The movement has no scheduled departure or open execution to cancel.');
      } else if (target === 'air-mission') {
        const mission = s.aviation.missions.find((item) => item.id === targetId);
        if (!mission) throw unavailable();
        s = revisable.has(mission.status) ? cancelMission(s, mission.id, reason) : recallMission(s, mission.id, reason);
      } else throw Error('Pending submissions are withdrawn by their player.');
      break;
    }
    case 'organization': {
      const { recordId, reason, ...links } = payload.organization;
      const record = s.military.records.find((item) => item.id === recordId);
      if (!record || !isManaged(record)) throw unavailable();
      const patch = Object.fromEntries(Object.entries(links).filter(([, value]) => value !== undefined).map(([key, value]) => [key, value ?? undefined]));
      const military = installRecord(s.military, { ...record, ...patch, ...recordMetadata('edit', record) });
      const event = describeTransaction(s.military, military, { scenarioId: s.id, campaignDate: s.campaignDate, reason });
      s = { ...s, military, journal: event ? [...s.journal, event] : s.journal };
      break;
    }
    case 'replenishment': {
      const { entityId, resourceId, quantity, reason } = payload.replenishment;
      const military = adjustInventory(s.military, entityId, resourceId, { mode: 'add', quantity });
      const event = describeTransaction(s.military, military, { scenarioId: s.id, campaignDate: s.campaignDate, reason });
      s = { ...s, military, journal: event ? [...s.journal, event] : s.journal };
      break;
    }
  }
  return { scenario: s, linked, status };
}

async function reviewSubmission(state: CampaignState, op: ReviewOperation, context: Context): Promise<CampaignState> {
  const before = state.play.submissions.find((item) => item.id === op.id);
  if (!before) throw unavailable();
  if (before.revision !== op.expected) throw stale();
  const allowed: Record<typeof op.action, SubmissionStatus[]> = {
    'Under review': ['Submitted'], 'Revision requested': ['Submitted', 'Under review', 'Reversed'], Approved: ['Submitted', 'Under review', 'Reversed'],
    Rejected: ['Submitted', 'Under review', 'Revision requested', 'Reversed'],
  };
  if (!allowed[op.action].includes(before.status)) throw new OperationError(409, 'invalid_transition', 'This order is ' + before.status.toLowerCase() + ' and cannot be marked ' + op.action.toLowerCase() + '.');
  if ((op.action === 'Revision requested' || op.action === 'Rejected') && !op.response) throw Error('Explain the decision to the player.');
  const time = now();
  let scenario = state.scenario, play = state.play;
  let submission: Submission = { ...before };
  let latest = before.revisions.at(-1)!.number;
  if (op.payload) {
    if (op.action !== 'Approved') throw Error('Modify an order only while approving it.');
    if (op.payload.kind !== before.kind) throw Error('A modification keeps the order type.');
    latest += 1;
    submission = { ...submission, revisions: [...submission.revisions, { number: latest, payload: op.payload, by: context.actor, as: 'administrator', at: time,
      campaignAt: scenario.campaignDate, note: op.response }], history: [...submission.history, { action: 'Modified', status: submission.status, by: context.actor,
      at: time, campaignAt: scenario.campaignDate, note: op.response, revision: latest }] };
  }
  let status: SubmissionStatus = op.action;
  if (op.action === 'Approved') {
    const payload = submission.revisions.at(-1)!.payload;
    // Recheck the player's current authority and the records the order acts on.
    const member = play.members.find((item) => item.id === before.playerId);
    if (!member || member.role !== 'player') throw forbidden('The submitting player no longer holds a player role in this campaign.');
    const rights = accessFor(scenario, play, viewerOf(play, member.id, member.role));
    let subjects: string[];
    try {
      subjects = orderSubjects(scenario, play, payload);
      checkOrderAccess(state, payload, rights, subjects);
    } catch (error) {
      if (error instanceof OperationError) throw new OperationError(409, 'player_lacks_authority', 'The submitting player no longer sees or commands every record ' +
        'this order uses, or a record no longer exists. Reject the order or request a revision.');
      throw error;
    }
    const result = await approve(state, submission, payload, context, op.acknowledgement);
    scenario = result.scenario;
    submission = { ...submission, linked: result.linked, subjectIds: subjects };
    submission.history = [...submission.history, { action: 'Approved', status: 'Approved', by: context.actor, at: time, campaignAt: scenario.campaignDate,
      note: op.response, revision: latest }];
    status = result.status;
    submission.history.push({ action: status, status, at: time, campaignAt: scenario.campaignDate, revision: latest });
  } else submission.history = [...submission.history, { action: op.action, status, by: context.actor, at: time, campaignAt: scenario.campaignDate, note: op.response, revision: latest }];
  submission = submissionSchema.parse({ ...submission, status, response: op.response ?? submission.response, updatedAt: time, revision: uid() });
  play = { ...play, submissions: play.submissions.map((item) => item.id === submission.id ? submission : item) };
  const kind: Notification['kind'] = op.action === 'Approved' ? 'Order approved' : op.action === 'Rejected' ? 'Order rejected'
    : op.action === 'Revision requested' ? 'Revision requested' : 'Order submitted';
  const text = label(submission).replace(/^./, (c) => c.toUpperCase()) + ': ' + op.action.toLowerCase() + (op.response ? ' · ' + op.response : '') +
    (op.payload ? ' · modified by the administrator' : '') + (status === 'Scheduled' ? ' · departure scheduled' : '');
  play = submissionNotice(play, submission, kind, text, scenario.campaignDate);
  if (status === 'Scheduled') {
    const departure = submission.linked.scheduleId ? scenario.campaign.schedules.find((item) => item.id === submission.linked.scheduleId)?.departureAt
      : scenario.aviation.missions.find((item) => item.id === submission.linked.missionId)?.departureAt;
    play = submissionNotice(play, submission, 'Departure scheduled', label(submission) + ' departs ' + (departure ?? '').slice(0, 16).replace('T', ' ') + ' UTC.', scenario.campaignDate);
  }
  return { scenario, play };
}

/** Preview a batch of independent reviews on a copy, in order. Nothing is committed. */
export async function previewBatch(state: CampaignState, ops: ReviewOperation[], context: Context) {
  let current = state;
  const results: { id: string; ok: boolean; message: string; status?: SubmissionStatus }[] = [];
  const subjects = new Set<string>();
  for (const op of ops) {
    try {
      const submission = current.play.submissions.find((item) => item.id === op.id);
      if (submission?.subjectIds.some((subject) => subjects.has(subject))) throw Error('Another order in this batch acts on the same formation. Review dependent orders individually.');
      submission?.subjectIds.forEach((subject) => subjects.add(subject));
      current = await runPlayOperation(current, op, context);
      const status = current.play.submissions.find((item) => item.id === op.id)?.status;
      results.push({ id: op.id, ok: true, status, message: op.action + (status && status !== op.action ? ' · ' + status : '') });
    } catch (error) {
      results.push({ id: op.id, ok: false, message: error instanceof Error ? error.message : 'The review was rejected.' });
    }
  }
  return { state: current, results };
}

// ---------------------------------------------------------------------------------------------------------------
// Manual adjudication

async function recordAdjudication(state: CampaignState, input: z.infer<typeof adjudicationInput>, context: Context): Promise<CampaignState> {
  let s = state.scenario, play = state.play;
  const time = now();
  const records = () => new Map(s.military.records.map((record) => [record.id, record]));
  for (const disclosure of input.disclosures) checkAudience(s, play, disclosure.audience);
  for (const recordId of input.recordIds) if (!records().has(recordId)) throw Error('Choose existing records for the adjudication.');
  const journalBefore = s.journal.length;
  for (const effect of input.effects) {
    switch (effect.type) {
      case 'record': {
        const record = records().get(effect.recordId);
        if (!record || !isEntity(record)) throw Error('Adjudication effects apply to existing forces and installations.');
        if (record.revision !== effect.expected) throw stale();
        const next = applyRecordPatch(record, effect.patch);
        const military = installRecord(s.military, { ...next, ...recordMetadata('edit', record) });
        const event = describeTransaction(s.military, military, { scenarioId: s.id, campaignDate: s.campaignDate, reason: input.outcome,
          summary: 'Adjudication · ' + input.title + ' · ' + record.name });
        s = { ...s, military, journal: event ? [...s.journal, event] : s.journal };
        break;
      }
      case 'inventory': {
        const record = records().get(effect.entityId);
        if (!record) throw Error('Choose an existing unit for the inventory change.');
        if (record.revision !== effect.expected) throw stale();
        const military = adjustInventory(s.military, effect.entityId, effect.resourceId, { mode: 'set', quantity: effect.quantity });
        const event = describeTransaction(s.military, military, { scenarioId: s.id, campaignDate: s.campaignDate, reason: input.outcome,
          summary: 'Adjudication · ' + input.title + ' · ' + record.name + ' inventory' });
        s = { ...s, military, journal: event ? [...s.journal, event] : s.journal };
        break;
      }
      case 'airfield':
        s = setAirfieldCondition(s, effect.installationId, effect.condition, effect.note, input.outcome);
        break;
      case 'infrastructure': {
        const feature = s.features.find((item) => item.id === effect.featureId);
        if (!feature || !interpretInfrastructure(feature, s.layers.find((item) => item.id === feature.layerId)?.kind).type)
          throw Error('Choose an existing infrastructure feature.');
        const condition = infrastructureConditionSchema.parse({ id: uid(), featureId: feature.id, condition: effect.condition, effectiveFrom: s.campaignDate,
          effectiveUntil: effect.until, priority: 0, enabled: true, reason: input.outcome, actor: actorLabel(context.actor), createdAt: time, updatedAt: time, revision: uid() });
        s = { ...s, infrastructureConditions: [...s.infrastructureConditions, condition], journal: [...s.journal, administrativeEvent(
          { scenarioId: s.id, campaignDate: s.campaignDate }, 'Campaign condition changed', 'Adjudication · ' + input.title + ' · ' + feature.name,
          [{ recordId: condition.id, name: feature.name, fields: { condition: { after: condition } } }], input.outcome)] };
        break;
      }
    }
  }
  const adjudicationId = uid();
  if (s.journal.length === journalBefore) s = { ...s, journal: [...s.journal, administrativeEvent({ scenarioId: s.id, campaignDate: s.campaignDate }, 'Modify',
    'Adjudication · ' + input.title, input.recordIds.map((recordId) => ({ recordId, name: records().get(recordId)?.name ?? recordId, fields: {} })), input.outcome)] };
  const adjudication = adjudicationSchema.parse({ ...input, id: adjudicationId, by: context.actor, at: time, campaignAt: s.campaignDate,
    journalEventIds: s.journal.slice(journalBefore).map((event) => event.id) });
  play = { ...play, adjudications: [...play.adjudications, adjudication] };
  for (const disclosure of adjudication.disclosures)
    play = notify(play, { kind: 'Adjudication', text: disclosure.title, audience: disclosure.audience, adjudicationId, campaignAt: s.campaignDate });
  if (!adjudication.disclosures.length) play = notify(play, { kind: 'Adjudication', text: 'Adjudication recorded: ' + adjudication.title, adjudicationId, campaignAt: s.campaignDate });
  return { scenario: s, play };
}

function applyRecordPatch(record: MilitaryRecord, patch: z.infer<typeof effectSchema> & { type: 'record' } extends { patch: infer P } ? P : never): MilitaryRecord {
  const next = { ...record } as Record<string, unknown>;
  const set = (key: string, value: unknown) => { if (value !== undefined) next[key] = value; };
  set('status', patch.status); set('readiness', patch.readiness);
  if (patch.morale !== undefined || patch.fatigue !== undefined) {
    if (!['ground', 'air'].includes(record.kind)) throw Error('Morale and fatigue apply to ground and air units.');
    set('morale', patch.morale); set('fatigue', patch.fatigue);
  }
  if (patch.damage !== undefined || patch.condition !== undefined) {
    if (!['ship', 'installation'].includes(record.kind)) throw Error('Damage and condition apply to ships and installations.');
    set('damage', patch.damage); set('condition', patch.condition);
  }
  if (patch.personnelPresent !== undefined || patch.casualties !== undefined || patch.equipment) {
    if (record.kind !== 'ground') throw Error('Personnel strength and equipment changes apply to ground formations.');
    next.strength = { ...record.strength, ...(patch.personnelPresent !== undefined ? { present: patch.personnelPresent } : {}),
      ...(patch.casualties !== undefined ? { casualties: patch.casualties } : {}) };
    if (patch.equipment) {
      const equipment = [...record.equipment];
      for (const item of patch.equipment) {
        const index = equipment.findIndex((entry) => entry.templateId === item.templateId);
        if (index >= 0) equipment[index] = { ...equipment[index], quantity: item.quantity };
        else equipment.push({ templateId: item.templateId, quantity: item.quantity });
      }
      next.equipment = equipment;
    }
  }
  if (patch.crewPresent !== undefined) {
    if (record.kind !== 'ship') throw Error('Crew strength applies to ships.');
    next.crewPresent = patch.crewPresent;
  }
  if (patch.presentAircraft !== undefined || patch.operationalAircraft !== undefined || patch.damagedAircraft !== undefined) {
    if (record.kind !== 'air') throw Error('Aircraft counts apply to air units.');
    set('presentAircraft', patch.presentAircraft); set('operationalAircraft', patch.operationalAircraft); set('damagedAircraft', patch.damagedAircraft);
  }
  return next as MilitaryRecord;
}

// ---------------------------------------------------------------------------------------------------------------
// Status of approved orders follows their authoritative records.

/** Status of an approved submission derived from the authoritative records it produced, or undefined if it has none. */
function operationStatus(s: Scenario, item: Submission): { status: SubmissionStatus; detail?: string } | undefined {
  const { orderId, scheduleId, missionId } = item.linked;
  if (orderId) {
    const executions = s.executions.filter((entry) => entry.orderId === orderId);
    const execution = executions.find((entry) => entry.status !== 'Cancelled') ?? executions.at(-1);
    const schedule = s.campaign.schedules.find((entry) => entry.id === scheduleId);
    if (!s.orders.some((entry) => entry.id === orderId) || (!execution && !schedule))
      return { status: 'Reversed', detail: 'The approved movement order no longer exists.' };
    if (execution?.status === 'Completed') return { status: 'Completed' };
    if (execution && openExecution(execution.status)) return { status: 'Executing', detail: execution.status === 'Paused' ? 'paused' : undefined };
    if (execution?.status === 'Cancelled' || schedule?.status === 'Cancelled') return { status: 'Cancelled' };
    return { status: schedule?.status === 'Started' ? 'Executing' : 'Scheduled' };
  }
  if (missionId) {
    const mission = s.aviation.missions.find((entry) => entry.id === missionId);
    if (!mission) return { status: 'Reversed', detail: 'The approved air mission no longer exists.' };
    switch (mission.status) {
      case 'Active': return { status: 'Executing' };
      case 'Interrupted': return { status: 'Executing', detail: 'interrupted' };
      case 'Completed': return { status: 'Completed' };
      case 'Cancelled': return { status: 'Cancelled' };
      case 'Scheduled': return { status: 'Scheduled' };
      default: return { status: 'Approved', detail: 'The air mission is no longer scheduled.' };
    }
  }
}

/** Statuses that follow the authoritative operation. Rejected and withdrawn submissions are final. */
const following = new Set<SubmissionStatus>(['Approved', 'Scheduled', 'Executing', 'Completed', 'Cancelled', 'Reversed']);

/**
 * Update approved submissions from the movement and air records they produced, and notify their players. The status is
 * derived in both directions: reversing an advancement returns a submission to Scheduled, and reversing the approval
 * itself, which removes the order or mission, marks it Reversed. History is only ever appended.
 */
export function syncSubmissions(state: CampaignState): CampaignState {
  const { scenario: s } = state;
  let play = state.play;
  let changed = false;
  const submissions = play.submissions.map((item) => {
    if (!following.has(item.status) || item.history.at(-1)?.action === 'Withdrawn') return item;
    const derived = operationStatus(s, item);
    if (!derived) return item;
    const { status, detail } = derived;
    // A reversal already recorded is not repeated; the administrator resolves it.
    if (status === item.status || (status === 'Reversed' && item.status === 'Reversed')) return item;
    changed = true;
    const time = now();
    const next = { ...item, status, updatedAt: time, revision: uid(), history: [...item.history, { action: status, status, at: time, campaignAt: s.campaignDate,
      revision: item.revisions.at(-1)!.number, note: detail || undefined }] };
    const kind: Notification['kind'] = status === 'Completed' ? (item.kind === 'air-mission' ? 'Air mission update' : 'Movement completed')
      : status === 'Cancelled' || status === 'Reversed' ? 'Operational interruption' : item.kind === 'air-mission' ? 'Air mission update' : 'Departure scheduled';
    play = notify(play, { kind, text: label(next).replace(/^./, (c) => c.toUpperCase()) + ' is ' + status.toLowerCase() + '.' +
      (status === 'Reversed' ? ' The umpires reversed the approved operation and will decide how to proceed.' : ''),
    audience: [{ type: 'player', id: item.playerId }], submissionId: item.id, recordIds: item.subjectIds, campaignAt: s.campaignDate });
    return next;
  });
  return changed ? { scenario: s, play: { ...play, submissions } } : state;
}

/**
 * Submissions whose approval an administrative reversal undid. Orders and missions are detected by syncSubmissions;
 * organization, replenishment and cancellation requests take effect at approval and leave no record, so the reversed
 * change itself identifies them.
 */
export function reverseApprovals(state: CampaignState, reverted: { revision: number; rows: { collection: string; value: unknown }[] }, reason: string): CampaignState {
  let play = state.play;
  const time = now();
  const ids = new Set(reverted.rows.filter((row) => row.collection === 'play.submissions' && row.value).map((row) => (row.value as Submission).id));
  const submissions = play.submissions.map((item) => {
    if (!ids.has(item.id) || item.linked.orderId || item.linked.missionId || item.status !== 'Completed') return item;
    const approval = (reverted.rows.find((row) => row.collection === 'play.submissions' && (row.value as Submission | null)?.id === item.id)?.value as Submission);
    if (!approval.history.some((entry) => entry.action === 'Approved')) return item;
    const next: Submission = { ...item, status: 'Reversed', updatedAt: time, revision: uid(), history: [...item.history, { action: 'Reversed', status: 'Reversed',
      at: time, campaignAt: state.scenario.campaignDate, revision: item.revisions.at(-1)!.number, note: 'Revision ' + reverted.revision + ' was reversed: ' + reason }] };
    play = notify(play, { kind: 'Operational interruption', text: label(next).replace(/^./, (c) => c.toUpperCase()) +
      ' is reversed. The umpires reversed its approved effect and will decide how to proceed.', audience: [{ type: 'player', id: item.playerId }],
    submissionId: item.id, recordIds: item.subjectIds, campaignAt: state.scenario.campaignDate });
    return next;
  });
  return syncSubmissions({ scenario: state.scenario, play: { ...play, submissions } });
}

/** Notifications from an advancement. Players learn only about records they control; administrators get the whole result. */
export function advancementNotices(state: CampaignState, preview: CampaignPreview): PlayState {
  let play = state.play;
  const s = state.scenario;
  const controllers = new Map<string, string[]>();
  for (const member of play.members) {
    if (member.role !== 'player') continue;
    const rights = accessFor(s, play, viewerOf(play, member.id, member.role));
    for (const entry of rights.control.values()) if (entry.view) controllers.set(entry.id, [...controllers.get(entry.id) ?? [], member.id]);
  }
  const audience = (recordId: string) => (controllers.get(recordId) ?? []).map((idValue) => ({ type: 'player' as const, id: idValue }));
  const send = (kind: Notification['kind'], text: string, recordIds: string[], administrators = true) => {
    const players = [...new Map(recordIds.flatMap(audience).map((item) => [item.id, item])).values()];
    play = notify(play, { kind, text, audience: players, administrators, recordIds, campaignAt: s.campaignDate });
  };
  for (const subject of preview.subjects) {
    for (const arrival of subject.arrivals) send('Movement completed', subject.name + ' completed its movement at ' + arrival.at.slice(0, 16).replace('T', ' ') + ' UTC.', [subject.subjectId]);
    if (subject.blocked) send('Operational interruption', subject.name + ': ' + subject.blocked, [subject.subjectId]);
  }
  for (const shortage of preview.resources.shortages)
    send('Resource shortage', shortage.name + ': ' + shortage.message, [shortage.entityId]);
  for (const mission of preview.airMissions) {
    const record = s.aviation.missions.find((item) => item.id === mission.missionId);
    const units = [...new Set(record?.allocations.map((item) => item.unitId) ?? [])];
    if (mission.status !== mission.fromStatus) send('Air mission update', mission.name + ' is ' + mission.status.toLowerCase() + '.', units);
    if (record?.outcome?.kind === 'Unresolved' && !record.outcome.resolution)
      play = notify(play, { kind: 'Situation requires adjudication', text: mission.name + ': ' + record.outcome.message, campaignAt: s.campaignDate });
  }
  const moved = preview.subjects.filter((item) => item.travelledMeters > 0).length;
  play = notify(play, { kind: 'Campaign advanced', text: 'Regional clocks advanced · ' + moved + ' formations moved · ' + preview.airMissions.length + ' air missions processed.',
    campaignAt: s.campaignDate });
  return play;
}

// ---------------------------------------------------------------------------------------------------------------
// Feasibility checks for players. They read the authoritative state but return only information about the player's
// own order, with names of hidden records removed from messages.

/** Errors thrown while checking a player's order are computed from the authoritative state: scrub them too. */
async function scrubbed<T>(clean: (text: string) => string, run: () => Promise<T>): Promise<T> {
  try { return await run(); }
  catch (error) { throw error instanceof Error && !(error instanceof OperationError) ? Error(clean(error.message)) : error; }
}
function scrubbedSync<T>(clean: (text: string) => string, run: () => T): T {
  try { return run(); }
  catch (error) { throw error instanceof Error && !(error instanceof OperationError) ? Error(clean(error.message)) : error; }
}

export async function movementFeasibility(state: CampaignState, viewer: Viewer, payload: Extract<OrderPayload, { kind: 'ground-movement' | 'naval-movement' }>,
  environment: Environment) {
  const rights = access(state, viewer);
  checkOrderAccess(state, payload, rights, [payload.movement.subjectId]);
  const s = state.scenario;
  const clean = scrubber(s, campaignView(s, state.play, viewer).scenario);
  const { issues, assessment } = await scrubbed(clean, async () => {
    const order = movementOrder(s, payload.movement, uid());
    const issues = validateOrder(s, order).filter((issue) => issue.severity !== 'info');
    return { order, issues, assessment: await assessRouteStreamed(s, order, { ...await environment(s), requestedKnots: payload.movement.requestedKnots }) };
  });
  const { totalMeters, unknownMeters, impassableMeters, feasibility, movingSeconds, transitionSeconds } = assessment.summary;
  return { feasibility, totalMeters, unknownMeters, impassableMeters, movingSeconds, transitionSeconds,
    earliestDeparture: subjectTime(s, payload.movement.subjectId),
    messages: [...issues.map((issue) => issue.severity + ': ' + issue.message),
      ...assessment.diagnostics.filter((item) => item.severity !== 'info').map((item) => item.severity + ': ' + item.message)].map(clean) };
}

export function airFeasibility(state: CampaignState, viewer: Viewer, payload: Extract<OrderPayload, { kind: 'air-mission' }>) {
  const rights = access(state, viewer);
  const subjects = [...new Set(payload.mission.allocations.map((item) => item.unitId))];
  checkOrderAccess(state, payload, rights, subjects);
  const s = state.scenario;
  const clean = scrubber(s, campaignView(s, state.play, viewer).scenario);
  const { mission, review } = scrubbedSync(clean, () => {
    const saved = saveMission(s, payload.mission);
    const mission = missionSchema.parse(saved.mission);
    return { mission, review: reviewMission(saved.scenario, mission) };
  });
  return { feasible: !review.errors.length, departureAt: mission.departureAt, endAt: review.plan.endAt,
    errors: review.errors.map(clean), warnings: review.warnings.map(clean) };
}

export { adjudicationKinds, audienceSchema, confidenceLevels, contactKinds, disclosureSchema, isAdministrator };

/** Run administrative participation operations directly against the repository, for seeding tools and tests. */
export async function administer(repository: { mutate: (userId: string, id: string, run: (context: { scenario: Scenario; play: PlayState; role: MemberRole;
  visibility: string; userName: (id: string) => Promise<string | undefined> }) => Promise<CampaignState>) => Promise<unknown> },
  actor: Actor, campaignId: string, ops: PlayOperation[], environment: Environment = async (s) => ({ at: s.campaignDate, sources: [] })) {
  return repository.mutate(actor.id, campaignId, async (context) => {
    let state: CampaignState = { scenario: context.scenario, play: context.play };
    for (const op of ops) state = await runPlayOperation(state, op, { actor, role: context.role, visibility: context.visibility, environment, userExists: context.userName });
    return syncSubmissions({ scenario: finalizeChange(context.scenario, state.scenario, actorLabel(actor)), play: state.play });
  });
}
