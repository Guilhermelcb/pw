import { z } from 'zod';

const id = z.string().trim().min(1).max(240);
const timestamp = z.string().datetime();
const coordinates = z.tuple([z.number().finite().min(-180).max(180), z.number().finite().min(-90).max(90)]);
const color = z.string().regex(/^#[0-9a-f]{6}$/i);

/** The campaign starts on December 8, 1941. Every region clock shares this chronology; regions are not time zones. */
export const campaignStart = '1941-12-08T00:00:00.000Z';
export const defaultRegionId = 'campaign-wide';

/**
 * An administrator-defined operational region with its own campaign clock. The boundary is a polygon feature of the
 * scenario, so it is drawn and edited with the ordinary geometry tools. Exactly one region is the default
 * campaign-wide region: it has no boundary and governs everything outside the other regions.
 */
export const regionSchema = z.object({
  id, name: z.string().trim().min(1).max(240), at: timestamp, color: color.optional(),
  boundaryFeatureId: id.optional(), isDefault: z.boolean().optional(),
  createdAt: timestamp, updatedAt: timestamp, revision: id,
});
export type CampaignRegion = z.infer<typeof regionSchema>;

/** A scheduled departure for a Ready movement order. The order itself is not modified by scheduling. */
export const scheduleSchema = z.object({
  id, orderId: id, subjectId: id, departureAt: timestamp,
  status: z.enum(['Scheduled', 'Paused', 'Started', 'Cancelled']),
  executionId: id.optional(), diagnostic: z.string().optional(), reason: z.string().optional(),
  createdAt: timestamp, updatedAt: timestamp, revision: id,
});
export type ScheduledDeparture = z.infer<typeof scheduleSchema>;

/**
 * Simulation clock of an independently simulated movement root. Rows exist only for subjects the campaign engine
 * has simulated or that are out of step with their region. `position` is the pose the engine last committed: a
 * different current position means an administrative reposition, which reassigns the region but not the time.
 */
export const subjectClockSchema = z.object({
  subjectId: id, regionId: id, lastSimulatedAt: timestamp, position: coordinates,
  override: z.object({ reason: z.string().min(1), at: timestamp, fromRegionId: id }).optional(),
});
export type SubjectClock = z.infer<typeof subjectClockSchema>;

/** A formation held at a regional boundary until the destination clock reaches its arrival time. */
export const transferSchema = z.object({
  id, subjectId: id, executionId: id, fromRegionId: id, toRegionId: id, arrivalAt: timestamp,
  distanceMeters: z.number().finite().min(0), position: coordinates, createdAt: timestamp,
});
export type PendingTransfer = z.infer<typeof transferSchema>;

export const campaignSchema = z.object({
  regions: z.array(regionSchema).min(1),
  schedules: z.array(scheduleSchema).default([]),
  subjects: z.array(subjectClockSchema).default([]),
  transfers: z.array(transferSchema).default([]),
  revision: id,
}).superRefine((campaign, ctx) => {
  if (campaign.regions.filter((item) => item.isDefault).length !== 1)
    ctx.addIssue({ code: 'custom', message: 'A campaign needs exactly one default campaign-wide region.' });
  if (campaign.regions.some((item) => item.isDefault && item.boundaryFeatureId))
    ctx.addIssue({ code: 'custom', message: 'The default campaign-wide region has no boundary.' });
  const regions = new Set(campaign.regions.map((item) => item.id));
  if (regions.size !== campaign.regions.length) ctx.addIssue({ code: 'custom', message: 'Duplicate region ID.' });
  if (new Set(campaign.schedules.map((item) => item.id)).size !== campaign.schedules.length)
    ctx.addIssue({ code: 'custom', message: 'Duplicate scheduled departure ID.' });
  if (new Set(campaign.subjects.map((item) => item.subjectId)).size !== campaign.subjects.length)
    ctx.addIssue({ code: 'custom', message: 'Duplicate subject simulation clock.' });
  if (new Set(campaign.transfers.map((item) => item.subjectId)).size !== campaign.transfers.length)
    ctx.addIssue({ code: 'custom', message: 'A subject has more than one pending transfer.' });
  if ([...campaign.subjects.map((item) => item.regionId), ...campaign.transfers.flatMap((item) => [item.fromRegionId, item.toRegionId])]
    .some((item) => !regions.has(item))) ctx.addIssue({ code: 'custom', message: 'A clock or transfer references an unknown region.' });
  const open = campaign.schedules.filter((item) => item.status === 'Scheduled' || item.status === 'Paused');
  if (new Set(open.map((item) => item.orderId)).size !== open.length)
    ctx.addIssue({ code: 'custom', message: 'A movement order has more than one open scheduled departure.' });
});
export type Campaign = z.infer<typeof campaignSchema>;

export function defaultCampaign(at = campaignStart, time = new Date().toISOString()): Campaign {
  return { regions: [{ id: defaultRegionId, name: 'Campaign-wide', at, isDefault: true, createdAt: time, updatedAt: time, revision: crypto.randomUUID() }],
    schedules: [], subjects: [], transfers: [], revision: crypto.randomUUID() };
}
