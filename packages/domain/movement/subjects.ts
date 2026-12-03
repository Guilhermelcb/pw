import { organizationIndex, descendants, movementSubject } from '../military/organization.js';
import { effectiveShip } from '../military/operations.js';
import { physicalParent, resolvePoses } from '../military/positions.js';
import { isEntity, type MilitaryEntity, type MilitaryRecord } from '../military/schema.js';

/**
 * Simulation roles. A record can hold several roles. Controllers anchor or command a physical group without
 * being an additional mover or resource consumer; physical movers determine movement capability; resource
 * responsibility is recorded separately so later consumption rules do not double-count controllers.
 */
export const movementRoles = ['anchor', 'controller', 'physical-mover', 'passive-passenger', 'nonparticipant',
  'direct-resources', 'aggregate-resources'] as const;
export type MovementRole = typeof movementRoles[number];

function rolesFor(item: MilitaryEntity, root: string, followers: MilitaryEntity[]): MovementRole[] {
  const roles: MovementRole[] = item.id === root ? ['anchor'] : [];
  if (item.position.mode === 'hosted') return [...roles, 'passive-passenger'];
  const movingFollowers = followers.filter((other) => other.position.mode !== 'hosted' && ['ground', 'ship', 'naval'].includes(other.kind));
  if (item.kind === 'ship') return [...roles, 'physical-mover', 'direct-resources'];
  if (item.kind === 'naval') return movingFollowers.some((other) => other.kind === 'ship' || other.kind === 'naval')
    ? [...roles, 'controller'] : [...roles, 'physical-mover', 'aggregate-resources'];
  if (item.kind === 'ground') {
    const direct = item.inventories.length > 0 || (item.strength.basis === 'Direct' && (item.strength.present ?? 0) > 0);
    if (item.movementRole === 'Controller only') return [...roles, 'controller', ...(direct ? ['direct-resources' as const] : [])];
    if (movingFollowers.length || item.movementRole === 'Controller and mover')
      return [...roles, 'controller', ...(item.movementRole === 'Controller and mover' ? ['physical-mover' as const] : []),
        ...(direct ? ['direct-resources' as const] : [])];
    return [...roles, 'physical-mover', item.strength.basis === 'Aggregate' ? 'aggregate-resources' : 'direct-resources'];
  }
  return [...roles, 'physical-mover'];
}

export function describeSubject(records: MilitaryRecord[], id: string) {
  const index = organizationIndex(records), record = index.byId.get(id);
  if (!record || !isEntity(record)) return;
  const base = movementSubject(records, id);
  const poses = resolvePoses(records), pose = poses.get(id);
  const domain = record.kind === 'ground' ? 'ground' : ['naval', 'ship'].includes(record.kind) ? 'naval' : undefined;
  let root = record.id;
  while (true) {
    const parent = index.byId.get(root);
    const next = parent && physicalParent(parent);
    if (!next) break;
    root = next;
  }
  const participants = [record, ...descendants(id, index.physical).filter(isEntity)];
  const passive = participants.filter((item) => item.position.mode === 'hosted');
  const active = participants.filter((item) => item.position.mode !== 'hosted');
  const roles: Record<string, MovementRole[]> = {};
  for (const item of participants) roles[item.id] = rolesFor(item, record.id, descendants(item.id, index.physical).filter(isEntity));
  for (const other of base.independentSubordinates) roles[other] = ['nonparticipant'];
  const has = (item: MilitaryEntity, role: MovementRole) => roles[item.id]?.includes(role);
  const dependencies = participants.map((item) => {
    const template = 'templateId' in item ? index.byId.get(item.templateId ?? '') : undefined;
    const ship = item.kind === 'ship' ? effectiveShip(item, template) : undefined;
    const characteristics = ship ? { maximumKnots: ship.maximumKnots, cruisingKnots: ship.cruisingKnots,
      fuelCapacityTonnes: ship.fuelCapacityTonnes, fuelProfile: ship.fuelProfile, speedRestriction: item.kind === 'ship' ? item.speedRestriction : undefined }
      : item.kind === 'ground'
        ? { mobility: item.mobility, mechanization: item.mechanization, movementProfile: item.movementProfile, mobilityProfileId: item.mobilityProfileId,
          movementRole: item.movementRole, templateMobilityProfileId: template?.kind === 'ground-template' ? template.mobilityProfileId : undefined,
          equipment: item.equipment, templateEquipment: template?.kind === 'ground-template' ? template.equipment : undefined }
        : item.kind === 'naval' ? { aggregateMaximumKnots: item.aggregateMaximumKnots, aggregateCruisingKnots: item.aggregateCruisingKnots } : undefined;
    // Keep this shape stable: stored v4 snapshots compare against its JSON form. New optional fields are omitted when unset.
    return { id: item.id, kind: item.kind, position: item.position,
      heading: poses.get(item.id)?.heading, templateId: template?.id, templateRevision: template?.revision, characteristics };
  }).sort((a, b) => a.id.localeCompare(b.id));
  // The structural signature ignores the subject's own geographic position and heading so that executing a route,
  // which changes only those two values, does not invalidate the participant snapshot.
  const structure = dependencies.map(({ heading: _resolved, ...item }) => {
    const source = index.byId.get(item.id) as MilitaryEntity;
    const own = { ...item, roles: roles[item.id], headingOffset: 'headingOffset' in source ? source.headingOffset : undefined,
      ownHeading: 'heading' in source ? source.heading : undefined };
    return item.id === record.id ? { ...own, position: { mode: item.position.mode }, ownHeading: undefined } : own;
  });
  return { record, pose, root, domain, independent: !!domain && base.independent, detachFirst: base.detachFirst,
    active, passive, roles, movers: active.filter((item) => has(item, 'physical-mover')),
    controllers: active.filter((item) => has(item, 'controller')),
    independentSubordinates: base.independentSubordinates, dependencies,
    signature: JSON.stringify(dependencies), structureSignature: JSON.stringify(structure) };
}
export type MovementSubject = NonNullable<ReturnType<typeof describeSubject>>;
