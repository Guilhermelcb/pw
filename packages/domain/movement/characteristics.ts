import { z } from 'zod';
import type { Feature, Layer } from '../model.js';

/**
 * Route-relevant infrastructure characteristics interpreted from the existing free-form feature properties.
 * Source properties are never rewritten; unrecognized values remain available as provenance.
 */
export const infrastructureConditions = ['Operational', 'Damaged', 'Closed', 'Destroyed', 'Restricted', 'Under repair', 'Unknown'] as const;
export type InfrastructureConditionValue = typeof infrastructureConditions[number];
export const crossingTypes = ['bridge', 'ford', 'ferry', 'causeway', 'canal', 'tunnel', 'none'] as const;
export type CrossingType = typeof crossingTypes[number];
export const evidenceCategories = ['Documented', 'Interpreted', 'Modern baseline', 'Provisional', 'Fictional', 'Unknown'] as const;
export type EvidenceCategory = typeof evidenceCategories[number];

const text = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : undefined;
const day = (value: unknown) => { const v = text(value); return v && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : undefined; };
function condition(value: unknown): InfrastructureConditionValue {
  const v = text(value)?.toLowerCase();
  if (!v) return 'Unknown';
  if (/destroy|demolish|blown/.test(v)) return 'Destroyed';
  if (/clos|block|cut|impass/.test(v)) return 'Closed';
  if (/repair/.test(v)) return 'Under repair';
  if (/restrict/.test(v)) return 'Restricted';
  if (/damag|degrad|partial|limited/.test(v)) return 'Damaged';
  if (/open|operat|good|serviceable|active|intact/.test(v)) return 'Operational';
  return 'Unknown';
}
function confidence(value: unknown): EvidenceCategory {
  const v = text(value)?.toLowerCase();
  if (!v) return 'Unknown';
  return evidenceCategories.find((item) => v.startsWith(item.toLowerCase().slice(0, 6))) ?? 'Unknown';
}

export function interpretInfrastructure(feature: Feature, layerKind?: Layer['kind']) {
  const p = feature.properties;
  const crossing = crossingTypes.find((item) => item === text(p.crossing)?.toLowerCase()) ?? (p.bridge === true || text(p.bridgeId) ? 'bridge' : undefined);
  const capacity = typeof p.capacity === 'number' && Number.isFinite(p.capacity) ? p.capacity : undefined;
  return {
    featureId: feature.id, type: layerKind, classification: text(p.classification), surface: text(p.surface),
    condition: condition(p.condition), conditionText: text(p.condition),
    availableFrom: day(p.effectiveDate), availableUntil: day(p.endDate),
    crossing, bridgeId: text(p.bridgeId), capacity, capacityUnit: text(p.capacityUnit),
    source: text(p.source), confidence: confidence(p.confidence ?? p.evidence),
    navigable: typeof p.navigable === 'boolean' ? p.navigable : undefined,
    widthMeters: typeof p.widthMeters === 'number' && p.widthMeters > 0 && Number.isFinite(p.widthMeters) ? p.widthMeters : undefined,
  };
}
export type InfrastructureCharacteristics = ReturnType<typeof interpretInfrastructure>;

const id = z.string().trim().min(1).max(240);
const timestamp = z.string().datetime();
/**
 * A campaign-specific infrastructure condition. It supplements, never rewrites, the historical source feature.
 * Conditions take effect at `effectiveFrom` in campaign time and can be disabled without deleting their history.
 */
export const infrastructureConditionSchema = z.object({
  id, featureId: id, component: z.number().int().nonnegative().optional(),
  condition: z.enum(infrastructureConditions), crossingAvailable: z.boolean().optional(),
  effectiveFrom: timestamp, effectiveUntil: timestamp.optional(), priority: z.number().int().default(0),
  enabled: z.boolean().default(true), reason: z.string().trim().min(1), source: z.string().optional(),
  actor: z.string().min(1), createdAt: timestamp, updatedAt: timestamp, revision: id,
});
export type InfrastructureCondition = z.infer<typeof infrastructureConditionSchema>;

/** Campaign conditions applicable at a campaign time, ordered so the last entry wins. */
export function applicableConditions(conditions: readonly InfrastructureCondition[], featureId: string, at: string) {
  const time = Date.parse(at);
  return conditions.filter((item) => item.enabled && item.featureId === featureId && Date.parse(item.effectiveFrom) <= time &&
    (!item.effectiveUntil || time < Date.parse(item.effectiveUntil)))
    .sort((a, b) => Date.parse(a.effectiveFrom) - Date.parse(b.effectiveFrom) || a.priority - b.priority || a.id.localeCompare(b.id));
}

/** Infrastructure state on a date: source characteristics, then campaign conditions in deterministic order. */
export function effectiveInfrastructure(scenario: { layers: Layer[]; infrastructureConditions?: readonly InfrastructureCondition[] },
  feature: Feature, at: string) {
  const kind = scenario.layers.find((layer) => layer.id === feature.layerId)?.kind;
  const base = interpretInfrastructure(feature, kind);
  const date = at.slice(0, 10);
  const available = (!base.availableFrom || base.availableFrom <= date) && (!base.availableUntil || date <= base.availableUntil);
  const applied = applicableConditions(scenario.infrastructureConditions ?? [], feature.id, at);
  const last = applied.at(-1);
  return { ...base, available, sourceCondition: base.condition, condition: last?.condition ?? base.condition,
    crossingAvailable: last?.crossingAvailable, conditionId: last?.id, conditionRevision: last?.revision,
    conditionSource: last ? 'Campaign condition' as const : 'Source feature' as const, appliedConditions: applied.map((item) => item.id) };
}
