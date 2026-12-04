import { militaryRecordSchema, type MilitaryRecord } from './schema.js';

export interface OobAirbaseSite {
  key: string;
  name: string;
  coordinates?: [number, number];
  source?: string;
  evidence?: string[];
  historicalExistence?: 'Documented' | 'Inferred';
  coordinatePrecision?: string;
  notes?: string;
}

/** Build base hosts from the OOB's air units and aviation commands, without inventing runway or capacity data. */
export function addOobAirbases(records: MilitaryRecord[], namespace: string, sites: Record<string, OobAirbaseSite> = {}) {
  type Candidate = { record: MilitaryRecord; label: string; site: OobAirbaseSite; coordinates?: [number, number]; unit: boolean };
  const candidates: Candidate[] = [];
  for (const record of records) {
    const pending = record.additional.pendingEntity as { kind?: string } | undefined;
    const unit = record.kind === 'air' || pending?.kind === 'air';
    if (!unit && !(record.kind === 'command' && record.classification === 'Aviation command')) continue;
    const deployment = record.additional.assumedLocation as { label?: string } | undefined;
    const review = record.additional.locationReview as { gazetteerName?: string; source?: string; precision?: string } | undefined;
    const label = deployment?.label;
    if (!label) continue;
    const existing = record.kind === 'air' && record.position.mode === 'independent' ? record.position.coordinates : undefined;
    const name = review?.gazetteerName ?? label;
    const site = sites[label] ?? { key: name.toLowerCase(), name: name + ' airbase',
      source: review?.source, historicalExistence: 'Inferred', coordinatePrecision: review?.precision ?? 'Unresolved',
      notes: 'Base inferred from the source air-unit presence. Exact historical airfield identity is unverified.' };
    candidates.push({ record, label, site, coordinates: site.coordinates ?? existing, unit });
  }
  const groups = new Map<string, Candidate[]>();
  for (const candidate of candidates) {
    const faction = 'factionId' in candidate.record ? candidate.record.factionId ?? '' : '';
    const key = faction + ':' + candidate.site.key;
    groups.set(key, [...groups.get(key) ?? [], candidate]);
  }
  const replacements = new Map<string, MilitaryRecord>(), bases: MilitaryRecord[] = [];
  for (const members of groups.values()) {
    const first = members[0], site = first.site;
    const points = members.flatMap((member) => member.coordinates ? [member.coordinates] : []);
    if (points.some((point) => point[0] !== points[0][0] || point[1] !== points[0][1]))
      throw Error('Conflicting coordinates for OOB airbase: ' + site.key);
    const coordinates = points[0];
    const id = namespace + ':airbase:' + encodeURIComponent(('factionId' in first.record ? first.record.factionId ?? '' : '') + ':' + site.key);
    const factionId = 'factionId' in first.record ? first.record.factionId : undefined;
    const provenance = {
      sourceLocationLabels: [...new Set(members.map((member) => member.label))].sort(),
      inferredFromRecordIds: members.map((member) => member.record.id).sort(),
      historicalExistence: site.historicalExistence ?? 'Inferred',
      coordinatePrecision: site.coordinatePrecision ?? 'Approximate source-unit anchor',
      exactHistoricalSiteVerified: site.coordinatePrecision === 'Verified historical site',
      evidence: site.evidence ?? [], source: site.source, notes: site.notes,
    };
    const base = {
      id, name: site.name, kind: 'installation', factionId, controllerId: factionId,
      createdAt: first.record.createdAt, updatedAt: first.record.updatedAt, revision: namespace + ':airbase-snapshot',
      source: site.source ?? first.record.source, sourceId: 'airbase:' + site.key,
      lastAction: 'import', classification: 'Airbase',
      ...(coordinates ? { position: { mode: 'independent', coordinates } } : {}),
      capabilities: [{ category: 'Airfield', aviation: true, details: { inference: 'Air-unit presence; runway and capacity unknown.' } }],
      sourceProperties: provenance, additional: { airbase: provenance },
      notes: [site.notes, 'Airbase presence follows the source OOB and owner instruction. '
        + 'Runway length, aircraft capacity and operational condition remain unknown.'].filter(Boolean).join('\n'),
    };
    bases.push(militaryRecordSchema.parse(coordinates ? base : {
      ...base, kind: 'command', classification: 'Unplaced airbase — import review',
      additional: { airbase: provenance, pendingEntity: base },
    }));
    for (const member of members) {
      const record = member.record;
      const additional: Record<string, unknown> = { ...record.additional, airbaseId: id };
      if (record.kind === 'air' && coordinates) {
        replacements.set(record.id, militaryRecordSchema.parse({ ...record,
          position: { mode: 'hosted', hostId: id },
          additional: { ...additional, baseAssignment: { originalPosition: record.position, sourceLocation: member.label } },
        }));
      } else {
        if (member.unit && additional.pendingEntity) additional.pendingEntity = {
          ...(additional.pendingEntity as Record<string, unknown>), position: { mode: 'hosted', hostId: id },
        };
        replacements.set(record.id, { ...record, additional });
      }
    }
  }
  return { records: [...records.map((record) => replacements.get(record.id) ?? record), ...bases],
    bases: bases.length, placed: bases.filter((base) => base.kind === 'installation').length,
    unresolved: bases.filter((base) => base.kind === 'command').length };
}
