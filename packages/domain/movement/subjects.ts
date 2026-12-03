import { organizationIndex, descendants, movementSubject } from '../military/organization.js';
import { effectiveShip } from '../military/operations.js';
import { physicalParent, resolvePoses } from '../military/positions.js';
import { isEntity, type MilitaryRecord } from '../military/schema.js';

export function describeSubject(records: MilitaryRecord[], id: string) {
  const index = organizationIndex(records), record = index.byId.get(id);
  if (!record || !isEntity(record)) return;
  const base = movementSubject(records, id);
  const pose = resolvePoses(records).get(id);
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
  const dependencies = participants.map((item) => {
    const template = 'templateId' in item ? index.byId.get(item.templateId ?? '') : undefined;
    const ship = item.kind === 'ship' ? effectiveShip(item, template) : undefined;
    const characteristics = ship ? { maximumKnots: ship.maximumKnots, cruisingKnots: ship.cruisingKnots,
      fuelCapacityTonnes: ship.fuelCapacityTonnes, fuelProfile: ship.fuelProfile } : item.kind === 'ground'
      ? { mobility: item.mobility, mechanization: item.mechanization, movementProfile: item.movementProfile,
        equipment: item.equipment, templateEquipment: template?.kind === 'ground-template' ? template.equipment : undefined } : undefined;
    return { id: item.id, kind: item.kind, position: item.position,
      heading: resolvePoses(records).get(item.id)?.heading, templateId: template?.id,
      templateRevision: template?.revision, characteristics };
  }).sort((a, b) => a.id.localeCompare(b.id));
  return { record, pose, root, domain, independent: !!domain && base.independent, detachFirst: base.detachFirst,
    active, passive, independentSubordinates: base.independentSubordinates, dependencies,
    signature: JSON.stringify(dependencies) };
}
