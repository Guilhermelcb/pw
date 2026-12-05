import { z } from 'zod';
import { missionTypes } from '../domain/aviation/schema.js';
import { airfieldConditions, statuses } from '../domain/military/schema.js';
import { infrastructureConditions } from '../domain/movement/characteristics.js';

/**
 * v0.9.0 player participation. These records belong to a shared campaign on the server, not to the portable scenario:
 * they never appear in `.scenario.json` exports and contain no authentication secrets. They are stored as additional
 * collections of campaign rows so they share the scenario's transactions, revision checks and change history.
 */
const id = z.string().trim().min(1).max(240);
const text = z.string().trim().max(4000);
const note = z.string().trim().min(1).max(4000);
const iso = z.string().datetime();
const coordinates = z.tuple([z.number().finite().min(-180).max(180), z.number().finite().min(-90).max(90)]);
export const discordId = z.string().regex(/^\d{1,24}$/, 'Use a numeric Atlas account ID.');

export const memberRoles = ['owner', 'admin', 'player', 'observer'] as const;
export type MemberRole = typeof memberRoles[number];
export const administrativeRoles = new Set<MemberRole>(['owner', 'admin']);

/** Information that visibility rules control. `geography` applies to map layers. */
export const informationCategories = ['identity', 'position', 'composition', 'strength', 'equipment', 'inventories', 'readiness',
  'movementOrders', 'airMissions', 'installations', 'infrastructure', 'clocks', 'administrativeEvents', 'geography'] as const;
export type InformationCategory = typeof informationCategories[number];
export const categoryLabels: Record<InformationCategory, string> = {
  identity: 'Unit identity', position: 'Position', composition: 'Formation composition', strength: 'Personnel strength',
  equipment: 'Equipment', inventories: 'Resource inventories', readiness: 'Operational readiness', movementOrders: 'Movement orders',
  airMissions: 'Air missions', installations: 'Installations', infrastructure: 'Infrastructure conditions', clocks: 'Regional clocks',
  administrativeEvents: 'Administrative events', geography: 'Geographical layer',
};
export const categorySet = z.object(Object.fromEntries(informationCategories.map((key) => [key, z.boolean().optional()])) as
  Record<InformationCategory, z.ZodOptional<z.ZodBoolean>>).strict();
export type CategorySet = z.infer<typeof categorySet>;

export const hierarchies = ['administrative', 'operational', 'command'] as const;
export type Hierarchy = typeof hierarchies[number];
export const controlledKinds = ['command', 'ground', 'naval', 'ship', 'air', 'installation'] as const;

export const audienceSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('everyone') }),
  z.object({ type: z.literal('faction'), id }),
  z.object({ type: z.literal('command'), id }),
  z.object({ type: z.literal('player'), id: discordId }),
]);
export type Audience = z.infer<typeof audienceSchema>;

/** Campaign membership details beyond the role, which PostgreSQL holds. Faction affiliation drives faction visibility. */
export const memberSchema = z.object({
  id: discordId, name: z.string().trim().min(1).max(120), role: z.enum(memberRoles),
  factionIds: z.array(id).max(64).default([]), note: text.optional(), updatedAt: iso,
});
export type Member = z.infer<typeof memberSchema>;

/**
 * Authority over military records. A branch grant follows only the named organizational hierarchies, never physical
 * attachment. The nearest grant to a record decides each right; at equal distance a deny wins.
 */
export const grantSchema = z.object({
  id, userId: discordId, targetId: id, scope: z.enum(['record', 'branch']),
  hierarchies: z.array(z.enum(hierarchies)).min(1).default(['administrative']),
  kinds: z.array(z.enum(controlledKinds)).min(1).optional(),
  effect: z.enum(['allow', 'deny']).default('allow'),
  rights: z.object({ view: z.boolean(), edit: z.boolean(), order: z.boolean() }),
  note: text.optional(), updatedAt: iso,
});
export type Grant = z.infer<typeof grantSchema>;

export const ruleTargetSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('all') }),
  z.object({ type: z.literal('faction'), id }),
  z.object({ type: z.literal('branch'), id, hierarchies: z.array(z.enum(hierarchies)).min(1).default(['administrative']) }),
  z.object({ type: z.literal('record'), id }),
  z.object({ type: z.literal('layer'), id }),
]);
/** A visibility override. The most specific target wins, then the most specific audience; at a tie, hiding wins. */
export const ruleSchema = z.object({ id, audience: audienceSchema, target: ruleTargetSchema, categories: categorySet, note: text.optional(), updatedAt: iso });
export type VisibilityRule = z.infer<typeof ruleSchema>;

/**
 * v0.9.1 adds `Reversed`: an administrator reversed the approved operation. The submission keeps its history and waits for
 * an administrator to approve it again, request a revision or reject it.
 */
export const submissionStatuses = ['Draft', 'Submitted', 'Under review', 'Revision requested', 'Approved', 'Rejected', 'Scheduled',
  'Executing', 'Completed', 'Cancelled', 'Reversed'] as const;
export type SubmissionStatus = typeof submissionStatuses[number];
export const pendingStatuses = new Set<SubmissionStatus>(['Draft', 'Submitted', 'Under review', 'Revision requested']);
export const editableAttributes = ['shortName', 'notes', 'mapVisibility'] as const;

export const settingsSchema = z.object({
  id: z.literal('settings'),
  /** Defaults for records of the viewer's own faction that the viewer does not control. */
  ownFaction: categorySet.default({ identity: true, position: true, composition: true, installations: true }),
  /** Defaults for records of factions allied to the viewer's faction through a diplomacy record. */
  allied: categorySet.default({ identity: true, position: true, installations: true }),
  /** Campaign-wide information. */
  campaign: categorySet.default({ infrastructure: true, clocks: true, geography: true, administrativeEvents: false }),
  reviseWhen: z.array(z.enum(submissionStatuses)).default(['Draft', 'Submitted', 'Revision requested']),
  withdrawWhen: z.array(z.enum(submissionStatuses)).default(['Draft', 'Submitted', 'Under review', 'Revision requested', 'Approved']),
  editableAttributes: z.array(z.enum(editableAttributes)).default(['shortName', 'notes']),
  updatedAt: iso,
});
export type PlaySettings = z.infer<typeof settingsSchema>;
export const defaultSettings = (): PlaySettings => settingsSchema.parse({ id: 'settings', updatedAt: new Date(0).toISOString() });

export const confidenceLevels = ['Confirmed', 'Probable', 'Possible', 'Doubtful'] as const;
export const contactKinds = ['Ground', 'Naval', 'Air', 'Installation', 'Unknown'] as const;
const actorSchema = z.object({ id: discordId, name: z.string() });
export type Actor = z.infer<typeof actorSchema>;

/**
 * Information known to its audience, maintained by administrators. A contact is a report, not a live link: its
 * reported position changes only when an administrator updates it. `linkedRecordId` and `adminNotes` stay on the server.
 */
export const intelligenceSchema = z.object({
  id, audience: z.array(audienceSchema).min(1), status: z.enum(['Active', 'Withdrawn']),
  title: z.string().trim().min(1).max(240), reportedPosition: coordinates.optional(), accuracyKm: z.number().finite().min(0).max(5000).optional(),
  observedAt: iso, estimatedIdentity: text.optional(), estimatedKind: z.enum(contactKinds).default('Unknown'),
  estimatedSize: text.optional(), confidence: z.enum(confidenceLevels), source: text.optional(),
  disclosed: z.record(z.string().max(1000)).default({}),
  adminNotes: text.optional(), linkedRecordId: id.optional(),
  history: z.array(z.object({ action: z.enum(['Reported', 'Updated', 'Corrected', 'Withdrawn', 'Revealed']), by: actorSchema, at: iso,
    campaignAt: iso, note: text.optional() })).default([]),
  createdAt: iso, updatedAt: iso, revision: id,
});
export type IntelligenceContact = z.infer<typeof intelligenceSchema>;

const movementPayload = z.object({
  subjectId: id, name: z.string().trim().min(1).max(240),
  waypoints: z.array(coordinates).min(2).max(200), modes: z.array(id).min(1).max(199),
  departureAt: iso, requestedKnots: z.number().finite().positive().max(80).optional(), notes: text.optional(),
}).refine((value) => value.modes.length === 1 || value.modes.length === value.waypoints.length - 1, 'Give one mode or one mode per leg.');
export const orderPayloadSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('ground-movement'), movement: movementPayload }),
  z.object({ kind: z.literal('naval-movement'), movement: movementPayload }),
  z.object({ kind: z.literal('air-mission'), mission: z.object({
    name: z.string().trim().min(1).max(240), type: z.enum(missionTypes),
    allocations: z.array(z.object({ unitId: id, templateId: id, quantity: z.number().int().min(1).max(10000) })).min(1).max(32),
    originId: id, recoveryId: id, alternateRecoveryId: id.optional(), departureAt: iso, waypoints: z.array(coordinates).max(64).default([]),
    speedKnots: z.number().finite().positive().optional(), timeOnStationMinutes: z.number().finite().min(0).optional(),
    areaRadiusKm: z.number().finite().min(0).optional(), profile: z.string().max(240).optional(), notes: text.optional(),
  }) }),
  z.object({ kind: z.literal('cancellation'), cancellation: z.object({ target: z.enum(['movement', 'air-mission', 'submission']), targetId: id, reason: note }) }),
  z.object({ kind: z.literal('organization'), organization: z.object({ recordId: id, parentId: id.nullable().optional(),
    operationalId: id.nullable().optional(), commandId: id.nullable().optional(), reason: note }) }),
  z.object({ kind: z.literal('replenishment'), replenishment: z.object({ entityId: id, resourceId: id,
    quantity: z.number().finite().positive(), reason: note }) }),
]);
export type OrderPayload = z.infer<typeof orderPayloadSchema>;
export type OrderKind = OrderPayload['kind'];
export const orderKindLabels: Record<OrderKind, string> = {
  'ground-movement': 'Ground movement', 'naval-movement': 'Naval movement', 'air-mission': 'Air mission',
  cancellation: 'Interruption or cancellation', organization: 'Organization request', replenishment: 'Replenishment request',
};

export const submissionSchema = z.object({
  id, kind: z.enum(['ground-movement', 'naval-movement', 'air-mission', 'cancellation', 'organization', 'replenishment']),
  playerId: discordId, playerName: z.string(), status: z.enum(submissionStatuses),
  /** Military records the order acts on; used for permission rechecks and review filters. */
  subjectIds: z.array(id).min(1), factionIds: z.array(id).default([]),
  /** Immutable revisions. A player revision or an administrator modification appends; nothing is rewritten. */
  revisions: z.array(z.object({ number: z.number().int().min(1), payload: orderPayloadSchema, by: actorSchema,
    as: z.enum(['player', 'administrator']), at: iso, campaignAt: iso, note: text.optional() })).min(1),
  history: z.array(z.object({ action: z.string().min(1).max(60), status: z.enum(submissionStatuses), by: actorSchema.optional(),
    at: iso, campaignAt: iso, note: text.optional(), revision: z.number().int().min(1) })).min(1),
  /** Message for the player. */
  response: text.optional(),
  /** Authoritative records created on approval. The submission itself is never executed. */
  linked: z.object({ orderId: id.optional(), missionId: id.optional(), scheduleId: id.optional() }).default({}),
  createdAt: iso, updatedAt: iso, revision: id,
});
export type Submission = z.infer<typeof submissionSchema>;

export const adjudicationKinds = ['Ground engagement', 'Naval engagement', 'Air strike', 'Reconnaissance mission', 'Aircraft recovery failure',
  'Resource loss', 'Infrastructure damage', 'Unit strength and equipment change'] as const;
const count = z.number().int().min(0).max(10_000_000);
export const effectSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('record'), recordId: id, expected: id, patch: z.object({
    status: z.enum(statuses).optional(), readiness: z.number().min(0).max(100).optional(), morale: z.number().min(0).max(100).optional(),
    fatigue: z.number().min(0).max(100).optional(), damage: z.number().min(0).max(100).optional(), condition: text.optional(),
    personnelPresent: count.optional(), casualties: count.optional(), crewPresent: count.optional(),
    presentAircraft: count.optional(), operationalAircraft: count.optional(), damagedAircraft: count.optional(),
    equipment: z.array(z.object({ templateId: id, quantity: count })).optional(),
  }).strict() }),
  z.object({ type: z.literal('inventory'), entityId: id, resourceId: id, quantity: z.number().finite().min(0), expected: id }),
  z.object({ type: z.literal('airfield'), installationId: id, condition: z.enum(airfieldConditions), note: text.optional() }),
  z.object({ type: z.literal('infrastructure'), featureId: id, condition: z.enum(infrastructureConditions), until: iso.optional() }),
]);
export type AdjudicationEffect = z.infer<typeof effectSchema>;
export const disclosureSchema = z.object({ audience: z.array(audienceSchema).min(1), title: z.string().trim().min(1).max(240),
  description: text, recordIds: z.array(id).default([]) });
export const adjudicationSchema = z.object({
  id, kind: z.enum(adjudicationKinds), title: z.string().trim().min(1).max(240),
  /** The authoritative outcome. Administrators only. */
  outcome: note, recordIds: z.array(id).default([]), effects: z.array(effectSchema).max(200).default([]),
  disclosures: z.array(disclosureSchema).max(32).default([]), submissionId: id.optional(), missionId: id.optional(),
  by: actorSchema, at: iso, campaignAt: iso, journalEventIds: z.array(z.string()).default([]),
});
export type Adjudication = z.infer<typeof adjudicationSchema>;

export const notificationKinds = ['Order submitted', 'Order approved', 'Order rejected', 'Revision requested', 'Order modified', 'Order withdrawn',
  'Departure scheduled', 'Movement completed', 'Operational interruption', 'Resource shortage', 'Intelligence update', 'Adjudication',
  'Air mission update', 'Assignment changed', 'Campaign advanced', 'Situation requires adjudication'] as const;
export const notificationSchema = z.object({
  id, kind: z.enum(notificationKinds), text: z.string().max(2000),
  /** Administrators always receive campaign-wide notifications; these audiences add players. */
  audience: z.array(audienceSchema).default([]), administrators: z.boolean().default(false),
  recordIds: z.array(id).default([]), submissionId: id.optional(), intelligenceId: id.optional(), adjudicationId: id.optional(),
  at: iso, campaignAt: iso,
});
export type Notification = z.infer<typeof notificationSchema>;

/** Rights the viewer holds, sent with a restricted view so the interface offers only permitted actions. */
export const controlEntrySchema = z.object({ id, view: z.boolean(), edit: z.boolean(), order: z.boolean() });
export type ControlEntry = z.infer<typeof controlEntrySchema>;
/** A disclosure of an adjudication as one audience receives it. */
export type AdjudicationReport = { id: string; kind: Adjudication['kind']; title: string; description: string; recordIds: string[]; campaignAt: string; at: string };

export const playCollections = ['play.members', 'play.grants', 'play.rules', 'play.settings', 'play.intelligence', 'play.submissions',
  'play.adjudications', 'play.notifications', 'play.control', 'play.reports'] as const;
export type PlayCollection = typeof playCollections[number];
export interface PlayState {
  members: Member[]; grants: Grant[]; rules: VisibilityRule[]; settings: PlaySettings[]; intelligence: IntelligenceContact[];
  submissions: Submission[]; adjudications: Adjudication[]; notifications: Notification[];
  /** Restricted views only. */
  control: ControlEntry[]; reports: AdjudicationReport[];
}
export const playKeys: Record<PlayCollection, keyof PlayState> = {
  'play.members': 'members', 'play.grants': 'grants', 'play.rules': 'rules', 'play.settings': 'settings', 'play.intelligence': 'intelligence',
  'play.submissions': 'submissions', 'play.adjudications': 'adjudications', 'play.notifications': 'notifications', 'play.control': 'control',
  'play.reports': 'reports',
};
export const emptyPlay = (): PlayState => ({ members: [], grants: [], rules: [], settings: [], intelligence: [], submissions: [],
  adjudications: [], notifications: [], control: [], reports: [] });
export const settingsOf = (play: PlayState) => play.settings[0] ?? defaultSettings();
/** Most recent notifications kept per campaign. */
export const notificationLimit = 600;
