import { z } from 'zod';
import type { Scenario } from '../model.js';
import { mobilityProfileSchema, movementRulesSchema, profileStatuses } from '../mobility/schema.js';
import { resourceDefinition } from '../resources/definitions.js';
import { administrativeEvent, describeTransaction } from './journal.js';
import { validateMilitary } from './operations.js';
import { isEntity, militaryRecordSchema, recordMetadata, resourceProfile, type MilitaryRecord } from './schema.js';

/**
 * A gameplay configuration package: reusable, clearly labeled game values layered over an imported order of battle.
 *
 * The package never edits source quantities (strength, equipment, authorized or present aircraft). It adds templates,
 * mobility profiles and airfield capability templates whose IDs start with `gameplay:<package>:`, assigns them where
 * the source has no value, and fills unknown aircraft characteristics. Every record it touches carries
 * `additional.gameplay` listing what it set, so a later package can replace the configuration in place without
 * rebuilding the scenario. Inventories and aircraft availability are campaign state: a replacement keeps them unless
 * `resetState` is requested.
 */
const id = z.string().trim().regex(/^[a-z0-9][a-z0-9.-]{0,80}$/, 'Use lowercase letters, digits, dots and hyphens.');
const text = z.string().trim().min(1).max(240);
const numeric = z.number().finite().nonnegative();
/** Retired aircraft characteristics are ignored in older packages: aircraft carry no runway requirement or reconnaissance range. */
const withoutRetired = (value: unknown) => {
  if (!value || typeof value !== 'object') return value;
  const rest = { ...value as Record<string, unknown> };
  delete rest.minimumRunwayMeters;
  delete rest.reconnaissanceRangeKm;
  return rest;
};
const aircraftFields = z.object({
  cruisingKnots: numeric, maximumKnots: numeric, ferryKm: numeric, combatRadiusKm: numeric, enduranceHours: numeric,
  payloadKg: numeric, fuelCapacityLitres: numeric, externalFuelCapacityLitres: numeric, externalFuelRangeKm: numeric,
  externalFuelCombatRadiusKm: numeric,
  /** Litres per hour per aircraft at cruise. Expanded into a two-point fuel profile around cruise speed. */
  litresPerHour: numeric,
}).partial().strict();
const aircraftValues = z.preprocess(withoutRetired, aircraftFields);
const inventory = z.object({ resourceId: text, quantity: numeric.optional(), capacity: numeric.optional(), reserve: numeric.optional() }).strict();
export const gameplayPackageSchema = z.object({
  id, name: text, version: text, status: z.enum(profileStatuses).default('Provisional'), description: z.string().max(4000).default(''),
  movementRules: movementRulesSchema.partial().omit({ revision: true }).optional(),
  mobilityProfiles: z.array(mobilityProfileSchema.omit({ revision: true, updatedAt: true, status: true }).extend({ id })).default([]),
  groundTemplates: z.array(z.object({ id, name: text, echelon: z.string().optional(), mobilityProfileId: id.optional(),
    resourceProfile: resourceProfile.optional() }).strict()).default([]),
  airfieldTemplates: z.array(z.object({ id, name: text, runwayMeters: numeric.optional(), runwaySurface: z.string().optional(),
    aircraftCapacity: numeric.int().optional(), launchPerHour: numeric.optional(), recoveryPerHour: numeric.optional(),
    capacity: numeric.optional(), unit: z.string().optional() }).strict()).default([]),
  /** Aircraft values by type name prefix; the longest matching prefix wins, then `default`. Known values are kept. */
  aircraft: z.object({ default: aircraftValues.optional(), types: z.array(z.preprocess(withoutRetired, aircraftFields.extend({ match: text }))).default([]) }).strict().default({}),
  /** The first matching rule configures an entity. A rule matches kind, then optional echelons and airbase installations. */
  assignments: z.array(z.object({
    match: z.object({ kinds: z.array(z.enum(['ground', 'naval', 'ship', 'air', 'installation'])).min(1),
      echelons: z.array(z.string()).optional(), roles: z.array(z.string()).optional(), airbase: z.boolean().optional() }).strict(),
    groundTemplateId: id.optional(), airfieldTemplateId: id.optional(), inventories: z.array(inventory).default([]),
    operationalPercent: z.number().min(0).max(100).optional(),
  }).strict()).default([]),
}).strict();
export type GameplayPackage = z.infer<typeof gameplayPackageSchema>;
type Assignment = GameplayPackage['assignments'][number];

/** What a package set on one record, kept in `additional.gameplay`. */
export type GameplayTag = { package: string; version: string; created?: boolean; templateId?: boolean; inventories?: string[];
  operational?: string[]; specs?: string[]; fuelProfile?: boolean; capability?: 'added' | 'linked' };
export const gameplayPrefix = 'gameplay:';
const prefixOf = (pkg: Pick<GameplayPackage, 'id'>) => gameplayPrefix + pkg.id + ':';
export const tagOf = (record: MilitaryRecord) => record.additional.gameplay as GameplayTag | undefined;
const isPackageId = (value: string | undefined) => !!value?.startsWith(gameplayPrefix);

export type GameplaySummary = { package?: { id: string; version: string }; templates: number; configured: number; inventories: number;
  aircraftTypes: number; airfields: number; profiles: number };

/** The package currently applied, and how many records it configures. */
export function gameplaySummary(s: Pick<Scenario, 'military' | 'mobility'>): GameplaySummary {
  const summary: GameplaySummary = { templates: 0, configured: 0, inventories: 0, aircraftTypes: 0, airfields: 0,
    profiles: s.mobility.profiles.filter((item) => isPackageId(item.id)).length };
  for (const record of s.military.records) {
    const tag = tagOf(record);
    if (!tag) continue;
    summary.package ??= { id: tag.package, version: tag.version };
    if (tag.created) summary.templates++;
    else summary.configured++;
    summary.inventories += tag.inventories?.length ?? 0;
    if (tag.specs?.length) summary.aircraftTypes++;
    if (record.kind === 'installation' && record.capabilities.some((item) => isPackageId(item.templateId))) summary.airfields++;
  }
  return summary;
}

function matches(rule: Assignment, record: MilitaryRecord) {
  if (!rule.match.kinds.includes(record.kind as never)) return false;
  if (rule.match.echelons && !('echelon' in record && record.echelon && rule.match.echelons.includes(record.echelon))) return false;
  if (rule.match.roles && !('role' in record && record.role && rule.match.roles.includes(record.role))) return false;
  if (rule.match.airbase !== undefined && (record.kind === 'installation' && !!record.additional.airbase) !== rule.match.airbase) return false;
  return true;
}

function withoutTag(record: MilitaryRecord, resetState: boolean): MilitaryRecord {
  const tag = tagOf(record);
  const additional = { ...record.additional };
  delete additional.gameplay;
  const next = { ...record, additional } as Record<string, unknown> & MilitaryRecord;
  if (tag?.templateId) next.templateId = undefined;
  if (record.kind === 'installation')
    next.capabilities = record.capabilities.flatMap((item) => !isPackageId(item.templateId) ? [item]
      : tag?.capability === 'linked' ? [{ ...item, templateId: undefined }] : []);
  if (resetState && tag?.inventories && isEntity(record))
    next.inventories = record.inventories.filter((row) => !tag.inventories!.includes(row.resourceId ?? ''));
  if (resetState && tag?.operational && record.kind === 'air')
    next.aircraft = record.aircraft.map((row) => tag.operational!.includes(row.templateId)
      ? { ...row, operational: undefined, unavailable: undefined } : row);
  if (record.kind === 'aircraft-type' && (tag?.specs || tag?.fuelProfile)) {
    const specs: Record<string, unknown> = { ...record.specs };
    for (const key of tag.specs ?? []) delete specs[key];
    if (tag.fuelProfile) delete specs.fuelProfile;
    const provisional = (record.specs.provisional ?? []).filter((key) => !(tag.specs ?? []).includes(key) && !(tag.fuelProfile && key === 'fuelProfile'));
    specs.provisional = provisional.length ? provisional : undefined;
    next.specs = specs as typeof record.specs;
  }
  // Inventories and availability that remain are campaign state now owned by the scenario.
  if (!resetState && tag && (tag.inventories?.length || tag.operational?.length)) {
    next.additional = { ...additional, gameplayRetained: { package: tag.package, version: tag.version,
      inventories: tag.inventories, operational: tag.operational } };
  }
  return next;
}

/**
 * Apply a package to a scenario, replacing any earlier package. Returns the new scenario with one journal event.
 * `resetState` also replaces inventories and aircraft availability set by an earlier package with the new values.
 */
export function applyGameplayPackage(s: Scenario, input: unknown, options: { resetState?: boolean; actor?: string; reason?: string } = {}): Scenario {
  const pkg = gameplayPackageSchema.parse(input);
  const prefix = prefixOf(pkg), resetState = !!options.resetState;
  const time = new Date().toISOString();
  const localProfile = (value: string | undefined) => value ? prefix + value : undefined;
  for (const template of pkg.groundTemplates) if (template.mobilityProfileId && !pkg.mobilityProfiles.some((item) => item.id === template.mobilityProfileId))
    throw Error('Ground template ' + template.name + ' names an unknown mobility profile: ' + template.mobilityProfileId + '.');
  for (const rule of pkg.assignments) {
    if (rule.groundTemplateId && !pkg.groundTemplates.some((item) => item.id === rule.groundTemplateId))
      throw Error('An assignment names an unknown ground template: ' + rule.groundTemplateId + '.');
    if (rule.airfieldTemplateId && !pkg.airfieldTemplates.some((item) => item.id === rule.airfieldTemplateId))
      throw Error('An assignment names an unknown airfield template: ' + rule.airfieldTemplateId + '.');
    for (const row of rule.inventories) if (!resourceDefinition(row.resourceId, s.military.settings))
      throw Error('Unknown resource in the package: ' + row.resourceId + '.');
  }
  // 1. Strip the previous package: created templates go, assignments revert, campaign state stays unless reset.
  const previous = s.military.records.filter((record) => tagOf(record)?.created).map((record) => record.id);
  const conditions = new Map<string, Pick<MilitaryRecord & { kind: 'installation' }, 'capabilities'>['capabilities'][number]>();
  let records = s.military.records.filter((record) => !previous.includes(record.id)).map((record) => {
    if (record.kind === 'installation') {
      const old = record.capabilities.find((item) => isPackageId(item.templateId));
      if (old) conditions.set(record.id, old);
    }
    return tagOf(record) ? withoutTag(record, resetState) : record;
  });
  const label = ' · ' + pkg.status.toLowerCase() + ' gameplay value (' + pkg.name + ' ' + pkg.version + ')';
  const source = pkg.name + ' ' + pkg.version + ' (' + pkg.status + ' gameplay configuration, not historical data)';
  const tag = (extra: Partial<GameplayTag>) => ({ gameplay: { package: pkg.id, version: pkg.version, ...extra } });
  const base = (templateId: string, name: string) => ({ ...recordMetadata('create'), id: prefix + templateId, name: name + label,
    source, notes: pkg.description || undefined, additional: tag({ created: true }) });
  // 2. Templates.
  const created = [
    ...pkg.groundTemplates.map((item) => militaryRecordSchema.parse({ ...base(item.id, item.name), kind: 'ground-template',
      echelon: item.echelon, mobilityProfileId: localProfile(item.mobilityProfileId),
      resourceProfile: item.resourceProfile && { ...item.resourceProfile, rules: item.resourceProfile.rules.map((rule) => ({ ...rule, status: rule.status ?? pkg.status })) } })),
    ...pkg.airfieldTemplates.map((item) => militaryRecordSchema.parse({ ...base(item.id, item.name), kind: 'capability-template',
      capability: { category: 'Airfield', aviation: true, runwayMeters: item.runwayMeters, runwaySurface: item.runwaySurface,
        aircraftCapacity: item.aircraftCapacity, launchPerHour: item.launchPerHour, recoveryPerHour: item.recoveryPerHour,
        capacity: item.capacity, unit: item.unit, details: { gameplayPackage: pkg.id } } })),
  ];
  // 3. Assignments and aircraft characteristics. Source values always win over package values.
  records = records.map((record) => {
    if (record.kind === 'aircraft-type') return configureAircraft(record, pkg, tag);
    if (!isEntity(record)) return record;
    const rule = pkg.assignments.find((item) => matches(item, record));
    if (!rule) return record;
    const set: Partial<GameplayTag> = {};
    const next = { ...record } as MilitaryRecord & Record<string, unknown>;
    if (rule.groundTemplateId && record.kind === 'ground' && !record.templateId) { next.templateId = prefix + rule.groundTemplateId; set.templateId = true; }
    if (rule.airfieldTemplateId && record.kind === 'installation') {
      // Link the first untemplated airfield capability, so recorded values still override package values; else add one.
      const templateId = prefix + rule.airfieldTemplateId;
      const at = record.capabilities.findIndex((item) => !item.templateId && (item.aviation ?? item.category.toLowerCase() === 'airfield'));
      const old = conditions.get(record.id);
      if (at >= 0) {
        next.capabilities = record.capabilities.map((item, i) => i === at ? { ...item, templateId } : item);
        set.capability = 'linked';
      } else {
        next.capabilities = [...record.capabilities, { category: 'Airfield', aviation: true, templateId, details: {},
          airfieldCondition: old?.airfieldCondition, conditionNote: old?.conditionNote }];
        set.capability = 'added';
      }
    }
    const added: string[] = [];
    let inventories = record.inventories;
    for (const row of rule.inventories) {
      const definition = resourceDefinition(row.resourceId, s.military.settings)!;
      const at = inventories.findIndex((item) => item.resourceId === row.resourceId);
      const existing = inventories[at];
      if (existing?.quantity !== undefined) continue;
      const value = { resource: definition.name, resourceId: definition.id, unit: definition.unit, quantity: row.quantity,
        capacity: row.capacity, reserve: row.reserve, source };
      inventories = at < 0 ? [...inventories, value] : inventories.map((item, i) => i === at ? { ...item, ...value, unit: item.unit === definition.unit ? item.unit : definition.unit } : item);
      added.push(definition.id);
    }
    if (added.length) { next.inventories = inventories; set.inventories = added; }
    if (rule.operationalPercent !== undefined && record.kind === 'air') {
      const changed: string[] = [];
      next.aircraft = record.aircraft.map((row) => {
        const present = row.present ?? row.quantity;
        if (present === undefined || row.operational !== undefined) return row;
        changed.push(row.templateId);
        const operational = Math.floor(present * rule.operationalPercent! / 100 + 1e-9);
        return { ...row, operational, unavailable: present - operational - (row.damaged ?? 0) > 0 ? present - operational - (row.damaged ?? 0) : undefined };
      });
      if (changed.length) set.operational = changed;
    }
    if (!Object.keys(set).length) return record;
    const additional = { ...record.additional };
    delete additional.gameplayRetained;
    return militaryRecordSchema.parse({ ...next, additional: { ...additional, ...tag(set) }, ...recordMetadata('edit', record),
      lastAction: record.lastAction, position: record.position });
  });
  const military = { ...s.military, records: [...records, ...created] };
  validateMilitary(military);
  // 4. Mobility profiles and movement rules.
  const profiles = [...s.mobility.profiles.filter((item) => !isPackageId(item.id)),
    ...pkg.mobilityProfiles.map((item) => mobilityProfileSchema.parse({ ...item, id: prefix + item.id, status: pkg.status,
      name: item.name + label, revision: crypto.randomUUID(), updatedAt: time }))];
  const mobility = { profiles, rules: { ...s.mobility.rules, ...pkg.movementRules, revision: crypto.randomUUID() } };
  const context = { scenarioId: s.id, campaignDate: s.campaignDate, reason: options.reason };
  const events = [
    describeTransaction(s.military, military, { ...context, type: 'Template modification',
      summary: 'Gameplay configuration · ' + pkg.name + ' ' + pkg.version + ' (' + pkg.status + ')' }),
    administrativeEvent(context, 'Mobility profile modified', 'Gameplay configuration · mobility profiles and movement rules',
      [{ recordId: s.id, name: 'Mobility', fields: { profiles: { before: s.mobility.profiles.map((item) => item.id), after: profiles.map((item) => item.id) },
        rules: { before: s.mobility.rules, after: mobility.rules } } }], options.reason),
  ].flatMap((event) => event ? [{ ...compactAdditional(event), actor: options.actor ?? event.actor }] : []);
  return { ...s, military, mobility, journal: [...s.journal, ...events] };
}

/** Remove the applied package. Inventories and availability it set remain unless `resetState` is requested. */
export function removeGameplayPackage(s: Scenario, options: { resetState?: boolean; actor?: string; reason?: string } = {}): Scenario {
  const created = new Set(s.military.records.filter((record) => tagOf(record)?.created).map((record) => record.id));
  const records = s.military.records.filter((record) => !created.has(record.id))
    .map((record) => tagOf(record) ? withoutTag(record, !!options.resetState) : record);
  const military = { ...s.military, records };
  validateMilitary(military);
  const profiles = s.mobility.profiles.filter((item) => !isPackageId(item.id));
  const mobility = { profiles, rules: { ...s.mobility.rules, revision: crypto.randomUUID() } };
  const event = describeTransaction(s.military, military, { scenarioId: s.id, campaignDate: s.campaignDate, type: 'Template modification',
    summary: 'Gameplay configuration removed', reason: options.reason });
  return { ...s, military, mobility, journal: event ? [...s.journal, { ...compactAdditional(event), actor: options.actor ?? event.actor }] : s.journal };
}

/** Journal only the package tag of `additional`, not the unchanged imported source rows it sits beside. */
function compactAdditional<T extends { changes: { fields: Record<string, { before?: unknown; after?: unknown }> }[] }>(event: T): T {
  const pick = (value: unknown) => {
    const additional = value as Record<string, unknown> | undefined;
    return additional && (additional.gameplay ?? additional.gameplayRetained);
  };
  return { ...event, changes: event.changes.map((change) => {
    const { additional, ...fields } = change.fields;
    return additional ? { ...change, fields: { ...fields, gameplay: { before: pick(additional.before), after: pick(additional.after) } } } : change;
  }) };
}

function configureAircraft(record: Extract<MilitaryRecord, { kind: 'aircraft-type' }>, pkg: GameplayPackage,
  tag: (extra: Partial<GameplayTag>) => Record<string, unknown>): MilitaryRecord {
  const byType = [...pkg.aircraft.types].filter((item) => record.name.startsWith(item.match))
    .sort((a, b) => b.match.length - a.match.length)[0];
  const values = { ...pkg.aircraft.default, ...byType };
  delete (values as { match?: string }).match;
  const specs = { ...record.specs } as Record<string, unknown>;
  const set: string[] = [];
  const { litresPerHour, ...rest } = values;
  for (const [key, value] of Object.entries(rest)) {
    if (value === undefined || specs[key] !== undefined) continue;
    specs[key] = value;
    set.push(key);
  }
  let fuelProfile = false;
  const cruise = specs.cruisingKnots as number | undefined, maximum = specs.maximumKnots as number | undefined;
  if (litresPerHour !== undefined && !record.specs.fuelProfile?.length && cruise) {
    // Fuel use rises with speed; two points bracket every speed from 60 % of cruise up to the maximum speed.
    const top = Math.max(maximum ?? cruise * 1.3, cruise);
    specs.fuelProfile = [{ knots: Math.round(cruise * 0.6), litresPerHour: Math.round(litresPerHour * 0.75) },
      { knots: Math.round(cruise), litresPerHour }, ...(top > cruise ? [{ knots: Math.ceil(top), litresPerHour: Math.round(litresPerHour * 1.6) }] : [])];
    fuelProfile = true;
  }
  if (!set.length && !fuelProfile) return record;
  specs.provisional = [...new Set([...(record.specs.provisional ?? []), ...set, ...(fuelProfile ? ['fuelProfile'] : [])])];
  return militaryRecordSchema.parse({ ...record, specs, additional: { ...record.additional, ...tag({ specs: set, fuelProfile: fuelProfile || undefined }) },
    ...recordMetadata('edit', record), lastAction: record.lastAction });
}
