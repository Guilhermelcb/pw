import type { MilitaryEntity, MilitaryRecord } from '../military/schema.js';
import { effectiveShip } from '../military/operations.js';
import type { MovementSubject } from '../movement/subjects.js';
import type { TerrainProperties } from '../terrain/schema.js';
import { KNOT_METRES_PER_HOUR, type Mobility, type MobilityProfile } from './schema.js';

export type SpeedResult = { status: 'Passable' | 'Unknown' | 'Impassable'; metersPerHour?: number; reasons: string[];
  factors: { name: string; value: number }[] };
export type PieceInput = {
  mode: string; domain: 'ground' | 'naval'; infrastructure?: string;
  terrain: TerrainProperties; completeness: 'complete' | 'partial' | 'unknown';
  surfaceEvidence?: 'fine' | 'coarse' | 'documented';
  road?: { classification?: string; condition: string };
};

/** Resolve a ground entity's profile: entity assignment, then template default, then a legacy text field naming a profile. */
export function profileFor(mobility: Mobility, entity: MilitaryEntity, records: ReadonlyMap<string, MilitaryRecord>) {
  if (entity.kind !== 'ground') return undefined;
  const template = records.get(entity.templateId ?? '');
  const id = entity.mobilityProfileId ?? (template?.kind === 'ground-template' ? template.mobilityProfileId : undefined);
  const source = entity.mobilityProfileId ? 'Entity' as const : id ? 'Template' as const : undefined;
  const found = id ? mobility.profiles.find((item) => item.id === id)
    : mobility.profiles.find((item) => entity.movementProfile && (item.id === entity.movementProfile || item.name === entity.movementProfile));
  return found ? { profile: found, source: source ?? 'Legacy movement profile field' as const } : id ? { missingId: id } : undefined;
}

const lookupSlope = (profile: MobilityProfile, slope: number) =>
  [...profile.slopeModifiers].sort((a, b) => a.maxDegrees - b.maxDegrees).find((step) => slope <= step.maxDegrees)?.modifier;

/**
 * Ground speed for one route piece. Modifier order and semantics (documented in GROUND_MOBILITY.md):
 * road: road speed × road-class modifier × road-condition modifier (× slope modifier only when roadSlopeSensitive);
 * railway: railway speed (eligibility required); off-road: base × land-cover modifier (time-weighted by composition)
 * × slope modifier. Modifiers multiply. Unknown inputs yield an Unknown result rather than a default.
 */
export function groundSpeed(profile: MobilityProfile, piece: PieceInput): SpeedResult {
  const reasons: string[] = [], factors: SpeedResult['factors'] = [];
  const unknown = (reason: string): SpeedResult => ({ status: 'Unknown', reasons: [...reasons, reason], factors });
  const impassable = (reason: string): SpeedResult => ({ status: 'Impassable', reasons: [...reasons, reason], factors });
  const t = piece.terrain;
  if (piece.infrastructure === 'Railways') {
    if (!profile.railway.eligible) return impassable(profile.name + ' is not eligible for railway movement.');
    if (piece.road && ['Closed', 'Destroyed', 'Under repair'].includes(piece.road.condition)) return impassable('The railway is ' + piece.road.condition.toLowerCase() + '.');
    if (profile.railway.metersPerHour === undefined) return unknown('Railway speed is not configured for ' + profile.name + '.');
    factors.push({ name: 'Railway speed', value: profile.railway.metersPerHour });
    return { status: 'Passable', metersPerHour: profile.railway.metersPerHour, reasons, factors };
  }
  let speed: number;
  const slope = t.slopeDegrees;
  if (piece.infrastructure === 'Roads') {
    const condition = piece.road?.condition ?? 'Unknown';
    if (['Closed', 'Destroyed', 'Under repair'].includes(condition)) return impassable('The road is ' + condition.toLowerCase() + '.');
    if (profile.roadMetersPerHour === undefined) return unknown('Road speed is not configured for ' + profile.name + '.');
    speed = profile.roadMetersPerHour;
    factors.push({ name: 'Road speed', value: speed });
    const classification = piece.road?.classification?.toLowerCase();
    const classModifier = classification ? Object.entries(profile.roadClassModifiers).find(([key]) => key.toLowerCase() === classification)?.[1] : undefined;
    if (classModifier !== undefined) { speed *= classModifier; factors.push({ name: 'Road class ' + classification, value: classModifier }); }
    if (condition === 'Damaged' || condition === 'Unknown') {
      const modifier = profile.roadConditionModifiers[condition];
      if (modifier === undefined) {
        if (condition === 'Damaged') return unknown('The effect of a damaged road is not configured.');
      } else { speed *= modifier; factors.push({ name: 'Road condition ' + condition, value: modifier }); }
    }
    if (profile.roadSlopeSensitive) {
      if (slope === undefined) return unknown('Slope is unknown.');
      const modifier = lookupSlope(profile, slope);
      if (modifier === undefined) return impassable('Slope exceeds the configured slope table.');
      speed *= modifier; factors.push({ name: 'Slope', value: modifier });
    }
  } else {
    if (profile.offRoadMetersPerHour === undefined) return unknown('Off-road speed is not configured for ' + profile.name + '.');
    if (t.surface === 'sea' || t.surface === 'inland-water' || (t.landFraction !== undefined && t.landFraction < 0.5))
      return piece.surfaceEvidence === 'coarse' ? unknown('Coarse land/water evidence indicates water.') : impassable('Ground movement crosses water.');
    if (!t.landCover) return unknown('Land cover is unknown.');
    let timePerMetre = 0, impassableShare = 0, covered = 0;
    for (const [name, share] of Object.entries(t.landCover)) {
      if (!share || ['inland-water', 'coastal-water', 'open-sea'].includes(name)) continue;
      const modifier = profile.terrainModifiers[name];
      if (modifier === undefined) {
        if (share >= 0.05) return unknown('No movement modifier is configured for ' + name + '.');
        continue;
      }
      if (modifier === null || modifier === 0) { impassableShare += share; continue; }
      timePerMetre += share / modifier; covered += share;
    }
    if (impassableShare > profile.impassableFractionLimit) return impassable('Impassable land cover exceeds the configured limit.');
    if (!covered) return unknown('No passable land cover with a configured modifier.');
    const coverModifier = covered / timePerMetre;
    speed = profile.offRoadMetersPerHour * coverModifier;
    factors.push({ name: 'Off-road speed', value: profile.offRoadMetersPerHour }, { name: 'Land cover', value: coverModifier });
    if (profile.slopeModifiers.length || profile.maxSlopeDegrees !== undefined) {
      if (slope === undefined) return unknown('Slope is unknown.');
      if (profile.maxSlopeDegrees !== undefined && slope > profile.maxSlopeDegrees) return impassable('Mean slope exceeds the profile maximum.');
      const modifier = lookupSlope(profile, slope);
      if (modifier !== undefined) { speed *= modifier; factors.push({ name: 'Slope', value: modifier }); }
    }
  }
  if (!(speed > 0)) return impassable('Effective speed is zero.');
  if (profile.minimumMetersPerHour !== undefined && speed < profile.minimumMetersPerHour) {
    factors.push({ name: 'Minimum speed', value: profile.minimumMetersPerHour / speed });
    speed = profile.minimumMetersPerHour;
  }
  return { status: 'Passable', metersPerHour: speed, reasons, factors };
}

export type MoverSpeed = { entityId: string; profileId?: string; result: SpeedResult };
/** Ground formation speed: the slowest physical mover. Controllers without their own mover role impose no limit. */
export function formationGroundSpeed(mobility: Mobility, subject: MovementSubject, records: ReadonlyMap<string, MilitaryRecord>, piece: PieceInput) {
  const movers: MoverSpeed[] = subject.movers.filter((item) => item.kind === 'ground').map((entity) => {
    const resolved = profileFor(mobility, entity, records);
    if (!resolved || !('profile' in resolved) || !resolved.profile)
      return { entityId: entity.id, result: { status: 'Unknown' as const, reasons: [entity.name + ' has no ' + (resolved && 'missingId' in resolved ? 'existing' : 'assigned') + ' mobility profile.'], factors: [] } };
    return { entityId: entity.id, profileId: resolved.profile.id, result: groundSpeed(resolved.profile, piece) };
  });
  if (!movers.length) return { status: 'Unknown' as const, reasons: ['No physical mover has movement characteristics.'], movers };
  const blocked = movers.find((item) => item.result.status === 'Impassable');
  if (blocked) return { status: 'Impassable' as const, limitingEntityId: blocked.entityId, reasons: blocked.result.reasons, movers };
  const unknown = movers.filter((item) => item.result.status === 'Unknown');
  if (unknown.length) return { status: 'Unknown' as const, limitingEntityId: unknown[0].entityId, reasons: unknown.flatMap((item) => item.result.reasons), movers };
  const slowest = [...movers].sort((a, b) => a.result.metersPerHour! - b.result.metersPerHour! || a.entityId.localeCompare(b.entityId))[0];
  return { status: 'Passable' as const, metersPerHour: slowest.result.metersPerHour!, limitingEntityId: slowest.entityId, reasons: [], movers };
}

/** Characteristics of a ship resolved from its class and explicit overrides, with any explicit speed restriction. */
export function shipSpeeds(entity: MilitaryEntity, records: ReadonlyMap<string, MilitaryRecord>) {
  if (entity.kind === 'ship') {
    const spec = effectiveShip(entity, records.get(entity.templateId ?? ''));
    return { maximumKnots: spec.maximumKnots, cruisingKnots: spec.cruisingKnots, restrictionKnots: entity.speedRestriction?.maximumKnots };
  }
  if (entity.kind === 'naval') return { maximumKnots: entity.aggregateMaximumKnots, cruisingKnots: entity.aggregateCruisingKnots, restrictionKnots: undefined };
  return { maximumKnots: undefined, cruisingKnots: undefined, restrictionKnots: undefined };
}

/**
 * Naval speed: the requested speed (or, if none, each mover's cruising speed) limited by every mover's maximum and
 * explicit restriction. The slowest ship limits a formation. Unknown characteristics are never invented.
 */
export function navalSpeed(subject: MovementSubject, records: ReadonlyMap<string, MilitaryRecord>, requestedKnots?: number) {
  const movers = subject.movers.filter((item) => item.kind === 'ship' || item.kind === 'naval');
  const ships = movers.map((entity) => {
    const speeds = shipSpeeds(entity, records);
    const wanted = requestedKnots ?? speeds.cruisingKnots;
    const limits = [speeds.maximumKnots, speeds.restrictionKnots].filter((value): value is number => value !== undefined);
    const reasons: string[] = [];
    if (wanted === undefined) reasons.push(entity.name + ': no requested speed and no cruising speed.');
    if (speeds.maximumKnots === undefined) reasons.push(entity.name + ': maximum speed is unknown.');
    const knots = wanted === undefined ? undefined : Math.min(wanted, ...limits);
    return { entityId: entity.id, name: entity.name, ...speeds, knots: reasons.length ? undefined : knots, reasons };
  });
  if (!ships.length) return { status: 'Unknown' as const, reasons: ['The naval subject has no ship or aggregate speed characteristics.'], ships };
  const unknown = ships.filter((item) => item.knots === undefined);
  if (unknown.length) return { status: 'Unknown' as const, limitingEntityId: unknown[0].entityId, reasons: unknown.flatMap((item) => item.reasons), ships };
  const slowest = [...ships].sort((a, b) => a.knots! - b.knots! || a.entityId.localeCompare(b.entityId))[0];
  if (!(slowest.knots! > 0)) return { status: 'Impassable' as const, limitingEntityId: slowest.entityId, reasons: [slowest.name + ' cannot move.'], ships };
  return { status: 'Passable' as const, knots: slowest.knots!, metersPerHour: slowest.knots! * KNOT_METRES_PER_HOUR, limitingEntityId: slowest.entityId, reasons: [], ships };
}

/** Configured mode-change delay entering `next` from `previous` for each ground mover; the formation waits for the longest. */
export function transitionSeconds(mobility: Mobility, subject: MovementSubject, records: ReadonlyMap<string, MilitaryRecord>,
  previous: { infrastructure?: string }, next: { infrastructure?: string }) {
  if (subject.domain !== 'ground') return { status: 'Passable' as const, seconds: 0, reasons: [] as string[] };
  let seconds = 0;
  const reasons: string[] = [];
  for (const entity of subject.movers.filter((item) => item.kind === 'ground')) {
    const resolved = profileFor(mobility, entity, records);
    const profile = resolved && 'profile' in resolved ? resolved.profile : undefined;
    if (!profile) { reasons.push(entity.name + ' has no mobility profile.'); continue; }
    let total = profile.transitionSeconds ?? 0;
    if (previous.infrastructure === 'Railways') {
      if (profile.railway.unloadingSeconds === undefined) reasons.push(profile.name + ': railway unloading duration is not configured.');
      else total += profile.railway.unloadingSeconds;
    }
    if (next.infrastructure === 'Railways') {
      if (profile.railway.loadingSeconds === undefined) reasons.push(profile.name + ': railway loading duration is not configured.');
      else total += profile.railway.loadingSeconds;
    }
    seconds = Math.max(seconds, total);
  }
  return { status: reasons.length ? 'Unknown' as const : 'Passable' as const, seconds, reasons };
}
