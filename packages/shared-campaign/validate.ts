import { z } from 'zod';
import {
  adjudicationSchema, controlEntrySchema, grantSchema, intelligenceSchema, memberSchema, notificationSchema, ruleSchema, settingsSchema,
  submissionSchema, type PlayState,
} from './play.js';

const unique = <T extends z.ZodTypeAny>(schema: T, label: string) => z.array(schema).superRefine((items, ctx) => {
  const ids = items.map((item: { id: string }) => item.id);
  if (new Set(ids).size !== ids.length) ctx.addIssue({ code: 'custom', message: 'Duplicate ' + label + ' ID.' });
});

/** Authoritative player participation state. Restricted views (`control`, `reports`) are never stored. */
export const playSchema = z.object({
  members: unique(memberSchema, 'member').refine((items) => items.filter((item) => item.role === 'owner').length <= 1, 'A campaign has one owner.'),
  grants: unique(grantSchema, 'grant'), rules: unique(ruleSchema, 'rule'), settings: unique(settingsSchema, 'settings').refine((items) => items.length <= 1),
  intelligence: unique(intelligenceSchema, 'intelligence'), submissions: unique(submissionSchema, 'submission'),
  adjudications: unique(adjudicationSchema, 'adjudication'), notifications: unique(notificationSchema, 'notification'),
  control: z.array(controlEntrySchema).max(0), reports: z.array(z.unknown()).max(0),
}).superRefine((play, ctx) => {
  const members = new Set(play.members.map((item) => item.id));
  if (play.grants.some((grant) => !members.has(grant.userId))) ctx.addIssue({ code: 'custom', message: 'A command assignment names a non-member.' });
  if (play.submissions.some((item) => item.revisions.some((revision, index) => revision.number !== index + 1)))
    ctx.addIssue({ code: 'custom', message: 'Submission revisions must be numbered in order.' });
});

export function parsePlay(play: unknown): PlayState {
  return playSchema.parse(play) as PlayState;
}
