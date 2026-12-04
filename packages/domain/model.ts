import { assertExecutionConsistency } from './movement/reservations.js';
import { z } from 'zod';
import { militarySchema } from './military/schema.js';
import { validateMilitary } from './military/operations.js';
import { journalEvent } from './military/journal.js';
import { modeSchema, orderSchema, provenanceSchema } from './movement/schema.js';
import { normalizeFuel } from './military/statistics.js';
import { infrastructureConditionSchema } from './movement/characteristics.js';
import { assessmentSchema, executionSchema } from './movement/records.js';
import { mobilitySchema } from './mobility/schema.js';
import { datasetManifestSchema } from './terrain/schema.js';
import { campaignSchema, defaultCampaign } from './campaign/schema.js';
import { defaultRegion, migrateCampaign, syncSubjectClocks } from './campaign/clocks.js';
import { aviationSchema, emptyAviation } from './aviation/schema.js';

export const position = z
  .tuple([z.number().finite().min(-180).max(180), z.number().finite().min(-90).max(90)])
  .rest(z.number().finite());
export type Position = z.infer<typeof position>;
const line = z
  .array(position)
  .min(2)
  .refine(
    (p) => new Set(p.map((v) => v.slice(0, 2).join(','))).size > 1,
    'A line needs two distinct positions.'
  );
const ring = z
  .array(position)
  .min(4)
  .refine(
    (p) =>
      p.length >= 4 &&
      p[0][0] === p.at(-1)![0] &&
      p[0][1] === p.at(-1)![1] &&
      new Set(p.map((v) => v.slice(0, 2).join(','))).size >= 3,
    'A ring needs three distinct vertices and a matching endpoint.'
  );
const polygon = z.array(ring).min(1);
export const geometry = z.discriminatedUnion('type', [
  z.object({ type: z.literal('Point'), coordinates: position }),
  z.object({ type: z.literal('LineString'), coordinates: line }),
  z.object({ type: z.literal('Polygon'), coordinates: polygon }),
  z.object({ type: z.literal('MultiLineString'), coordinates: z.array(line).min(1) }),
  z.object({ type: z.literal('MultiPolygon'), coordinates: z.array(polygon).min(1) }),
]);
export type Geometry = z.infer<typeof geometry>;
export const kinds = [
  'Territories',
  'Occupation',
  'Contested areas',
  'Roads',
  'Railways',
  'Rivers',
  'Crossings',
  'Sea lanes',
  'Resources',
  'Regions',
  'Installations',
  'Custom',
  'Historical raster',
  'Terrain corrections',
  'Campaign terrain',
] as const;
const color = z.string().regex(/^#[0-9a-f]{6}$/i);
const title = z.string().trim().min(1).max(240);
const timestamp = z.string().datetime();
const bounds = z
  .tuple([
    z.number().min(-180).max(180),
    z.number().min(-85.0511).max(85.0511),
    z.number().min(-180).max(180),
    z.number().min(-85.0511).max(85.0511),
  ])
  .refine(([w, s, e, n]) => w !== e && !(w === 180 && e === -180) && s < n,
    'Bounds must be west, south, east, north. West may exceed east across the Date Line.');
export const splitRasterBounds = ([w, s, e, n]: z.infer<typeof bounds>): z.infer<typeof bounds>[] =>
  w < e ? [[w, s, e, n]] : [
    ...(w < 180 ? [[w, s, 180, n] as const] : []),
    ...(e > -180 ? [[-180, s, e, n] as const] : []),
  ].map(([west, south, east, north]) => [west, south, east, north]);
const raster = z.object({
  url: z
    .string()
    .url()
    .refine(
      (s) => /^https?:\/\//i.test(s) && ['{x}', '{y}', '{z}'].every((k) => s.includes(k)),
      'Use an HTTP(S) XYZ template.'
    ),
  bounds,
  attribution: z.string(),
  description: z.string(),
  date: z.string(),
  endDate: z.string().optional(),
  region: z.string().optional(),
  scale: z.string().optional(),
  collection: z.string().optional(),
  sourceMinZoom: z.number().int().min(0).max(22).optional(),
  sourceMaxZoom: z.number().int().min(0).max(22).optional(),
}).refine((r) => r.sourceMinZoom === undefined || r.sourceMaxZoom === undefined || r.sourceMinZoom <= r.sourceMaxZoom,
  'Minimum source zoom must be at or below maximum source zoom.')
  .refine((r) => !r.date || !r.endDate || r.date <= r.endDate, 'The end date must follow the start date.');
export const layerSchema = z
  .object({
    id: title,
    name: title,
    kind: z.enum(kinds),
    visible: z.boolean(),
    opacity: z.number().min(0).max(1),
    color,
    editable: z.boolean(),
    referenceOnly: z.boolean().optional(),
    minZoom: z.number().min(0).max(22),
    maxZoom: z.number().min(0).max(22),
    source: z.string(),
    raster: raster.optional(),
  })
  .refine(
    (l) =>
      l.minZoom < l.maxZoom &&
      (l.kind === 'Historical raster') === !!l.raster &&
      !(l.raster && l.editable),
    'Invalid zoom range or raster settings.'
  );
export type Layer = z.infer<typeof layerSchema>;
export const featureSchema = z.object({
  id: title,
  layerId: title,
  name: title,
  geometry,
  properties: z.record(z.unknown()),
  color: color.optional(),
  createdAt: timestamp,
  updatedAt: timestamp,
});
export type Feature = z.infer<typeof featureSchema>;
export const scenarioSchema = z
  .object({
    schemaVersion: z.literal(7),
    id: title,
    name: title,
    description: z.string(),
    campaignDate: timestamp,
    createdAt: timestamp,
    updatedAt: timestamp,
    camera: z.object({ center: position, zoom: z.number().min(0).max(20) }),
    layers: z.array(layerSchema),
    features: z.array(featureSchema),
    military: militarySchema,
    orders: z.array(orderSchema).default([]),
    movementModes: z.array(modeSchema).optional(),
    provenance: provenanceSchema.default({ type: 'Original' }),
    journal: z.array(journalEvent).default([]),
    /** v5: analytical dataset manifests the scenario depends on. Raster tiles stay external. */
    terrain: z.object({ datasets: z.array(datasetManifestSchema).default([]) }).default({}),
    infrastructureConditions: z.array(infrastructureConditionSchema).default([]),
    mobility: mobilitySchema.default({}),
    assessments: z.array(assessmentSchema).default([]),
    executions: z.array(executionSchema).default([]),
    /** v6: operational regions with independent campaign clocks, scheduled departures, subject clocks and transfers. */
    campaign: campaignSchema,
    /** v7: air missions and their flight state. Aviation units, aircraft and airfields are military records. */
    aviation: aviationSchema.default({ missions: [], revision: 'aviation-initial' }),
  })
  .superRefine((s, ctx) => {
    const ids = new Map(s.layers.map((l) => [l.id, l]));
    if (
      ids.size !== s.layers.length ||
      new Set(s.features.map((f) => f.id)).size !== s.features.length
    )
      ctx.addIssue({ code: 'custom', message: 'Duplicate layer or feature ID.' });
    if (new Set(s.orders.map((order) => order.id)).size !== s.orders.length || s.orders.some((order) => order.scenarioId !== s.id))
      ctx.addIssue({ code: 'custom', message: 'Duplicate or foreign movement order.' });
    if (s.movementModes && new Set(s.movementModes.map((mode) => mode.id)).size !== s.movementModes.length)
      ctx.addIssue({ code: 'custom', message: 'Duplicate movement mode ID.' });
    const orderSubjects = new Map(s.orders.map((order) => [order.id, order.subjectId]));
    if (new Set(s.executions.map((item) => item.id)).size !== s.executions.length ||
      s.executions.some((item) => item.scenarioId !== s.id || orderSubjects.get(item.orderId) !== item.subjectId))
      ctx.addIssue({ code: 'custom', message: 'Duplicate execution or execution without its movement order.' });
    if (s.campaign.schedules.some((item) => orderSubjects.get(item.orderId) !== item.subjectId))
      ctx.addIssue({ code: 'custom', message: 'A scheduled departure references a missing movement order.' });
    const records = new Set(s.military.records.map((item) => item.id));
    if (s.aviation.missions.some((item) => [item.originId, item.recoveryId, item.alternateRecoveryId, ...item.allocations.flatMap((a) => [a.unitId, a.templateId])]
      .some((ref) => ref !== undefined && !records.has(ref)) && !['Cancelled', 'Completed'].includes(item.status)))
      ctx.addIssue({ code: 'custom', message: 'An open air mission references a missing military record.' });
    const executionIds = new Set(s.executions.map((item) => item.id));
    if (s.campaign.transfers.some((item) => !executionIds.has(item.executionId)))
      ctx.addIssue({ code: 'custom', message: 'A pending transfer references a missing execution.' });
    const open = s.executions.filter((item) => item.status === 'Active' || item.status === 'Paused');
    if (new Set(open.map((item) => item.orderId)).size !== open.length)
      ctx.addIssue({ code: 'custom', message: 'A movement order has more than one open execution.' });
    if (new Set(s.mobility.profiles.map((item) => item.id)).size !== s.mobility.profiles.length)
      ctx.addIssue({ code: 'custom', message: 'Duplicate mobility profile ID.' });
    if (new Set(s.infrastructureConditions.map((item) => item.id)).size !== s.infrastructureConditions.length)
      ctx.addIssue({ code: 'custom', message: 'Duplicate infrastructure condition ID.' });
    for (const f of s.features) {
      const layer = ids.get(f.layerId);
      if (!layer || layer.raster)
        ctx.addIssue({ code: 'custom', message: 'Feature references an invalid layer.' });
    }
  });
export type Scenario = z.infer<typeof scenarioSchema>;
export const uid = () => crypto.randomUUID();
export const now = () => new Date().toISOString();
export function newLayer(name: string, kind: Layer['kind'] = 'Custom', color = '#eab16a'): Layer {
  return {
    id: uid(),
    name,
    kind,
    color,
    visible: true,
    opacity: 1,
    editable: true,
    minZoom: 0,
    maxZoom: 22,
    source: '',
  };
}
export function newScenario(name: string): Scenario {
  const t = now();
  return {
    schemaVersion: 7,
    id: uid(),
    name,
    description: '',
    campaignDate: '1941-12-08T00:00:00.000Z',
    createdAt: t,
    updatedAt: t,
    camera: { center: [130, 17], zoom: 3.25 },
    layers: [newLayer('Field notes')],
    features: [],
    military: { records: [], capacityPolicy: 'Warn' },
    journal: [],
    orders: [],
    provenance: { type: 'Original' },
    terrain: { datasets: [] },
    infrastructureConditions: [],
    mobility: { profiles: [], rules: movementRulesDefaults() },
    assessments: [],
    executions: [],
    campaign: defaultCampaign('1941-12-08T00:00:00.000Z', t),
    aviation: emptyAviation(),
  };
}
const movementRulesDefaults = () => mobilitySchema.parse({}).rules;
export function newFeature(
  layerId: string,
  name: string,
  g: Geometry,
  properties: Record<string, unknown> = {}
): Feature {
  const t = now();
  return {
    id: uid(),
    layerId,
    name,
    geometry: geometry.parse(g),
    properties,
    createdAt: t,
    updatedAt: t,
  };
}
export const homeCamera = { center: [130, 17] as [number, number], zoom: 3.25 };
/**
 * Reads versions 1 through 7. Version 7 adds an aviation collection and optional resource rules. Older documents gain empty terrain,
 * mobility, assessment and execution collections; legacy order acknowledgements are retained but never authorize.
 * Version 5 documents gain one default campaign-wide region at their campaign date. The default region's clock is
 * the scenario campaign date.
 */
export function parseScenario(raw: unknown): Scenario {
  if (typeof raw === 'object' && raw !== null && 'schemaVersion' in raw) {
    if (raw.schemaVersion === 1) raw = { ...raw, schemaVersion: 5, military: { records: [], capacityPolicy: 'Warn' } };
    else if (raw.schemaVersion === 2 || raw.schemaVersion === 3 || raw.schemaVersion === 4) raw = { ...raw, schemaVersion: 5 };
    else if (raw.schemaVersion !== 5 && raw.schemaVersion !== 6 && raw.schemaVersion !== 7) throw Error('Unsupported scenario version. This editor reads versions 1 through 7.');
    if ((raw as { schemaVersion: number }).schemaVersion === 5) {
      const legacy = raw as { campaignDate?: unknown; executions?: unknown };
      raw = { ...legacy, schemaVersion: 6, campaign: migrateCampaign(legacy) };
    }
    // v6 → v7: no air missions yet. Aviation records, aircraft and installations keep their fields and meaning.
    if ((raw as { schemaVersion: number }).schemaVersion === 6) raw = { ...(raw as object), schemaVersion: 7, aviation: (raw as { aviation?: unknown }).aviation ?? emptyAviation() };
  }
  const scenario = scenarioSchema.parse(raw);
  scenario.military.records = scenario.military.records.map(normalizeFuel);
  validateMilitary(scenario.military);
  assertExecutionConsistency(scenario.military, scenario.executions);
  if (new Set(scenario.journal.map((event) => event.id)).size !== scenario.journal.length) throw Error('Duplicate administrative event ID.');
  scenario.military.records.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  scenario.campaignDate = defaultRegion(scenario.campaign).at;
  scenario.campaign = syncSubjectClocks(undefined, scenario);
  return scenario;
}
