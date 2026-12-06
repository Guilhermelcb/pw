import { updateRecords, organizationIndex } from './organization.js';
import { geographicOffset, normalizeHeading, resolvePoses, toLocal, type Location, type Pose } from './positions.js';
import { isEntity, type Military, type MilitaryEntity, type PhysicalLayout } from './schema.js';

type Frame = 'geographic' | 'formation-local';
type Offset = { east?: number; north?: number; forward?: number; starboard?: number };
const naval = (record: MilitaryEntity) => record.kind === 'ship' || record.kind === 'naval';

function relativePatch(member: MilitaryEntity, current: Pose, target: Pose, destination: string, frame: Frame, offsets?: Offset) {
  const vector = geographicOffset(target.coordinates, current.coordinates);
  return { position: { mode: 'formation-relative', formationId: destination, frame, offsetMeters: offsets ??
    (frame === 'geographic' ? { east: vector.east, north: vector.north } : toLocal(vector.east, vector.north, target.heading)) },
  ...(naval(member) ? { heading: undefined, headingOffset: normalizeHeading(current.heading - target.heading) } : {}) };
}

export function attachPhysical(state: Military, id: string, destination: string, frame: Frame, offsets?: Offset) {
  const { byId } = organizationIndex(state.records);
  const item = byId.get(id), formation = byId.get(destination);
  if (!item || !isEntity(item) || !formation || !isEntity(formation)) throw Error('Choose a positioned member and formation.');
  // Air units are hosted by airfields, carriers and transports; ground units embark on ships and naval formations.
  const hosting = (item.kind === 'air' && ['installation', 'ship', 'naval'].includes(formation.kind)) ||
    (item.kind === 'ground' && (formation.kind === 'ship' || formation.kind === 'naval'));
  if (hosting) return updateRecords(state, new Map([[id, { position: { mode: 'hosted', hostId: destination } }]]));
  const poses = resolvePoses(state.records);
  const member = poses.get(id), parent = poses.get(destination);
  if (!member || !parent) throw Error('Both positions must resolve.');
  return updateRecords(state, new Map([[id, relativePatch(item, member, parent, destination, frame, offsets)]]));
}

export function detachPhysical(state: Military, id: string) {
  const item = organizationIndex(state.records).byId.get(id), pose = resolvePoses(state.records).get(id);
  if (!item || !isEntity(item) || !pose || item.position.mode === 'independent') throw Error('Choose a physically attached or hosted entity.');
  return updateRecords(state, new Map([[id, { position: { mode: 'independent', coordinates: pose.coordinates },
    ...(naval(item) ? { heading: pose.heading, headingOffset: undefined } : {}) }]]));
}

export function rotateFormation(state: Military, id: string, heading: number) {
  const item = organizationIndex(state.records).byId.get(id);
  if (!item || item.kind !== 'naval') throw Error('Choose a naval formation to rotate.');
  return updateRecords(state, new Map([[id, { heading, headingOffset: undefined }]]));
}

export function recenterFormation(state: Military, id: string, coordinates: Location) {
  const index = organizationIndex(state.records), formation = index.byId.get(id);
  const poses = resolvePoses(state.records), pose = poses.get(id);
  if (!formation || formation.kind !== 'naval' || formation.position.mode !== 'independent' || !pose)
    throw Error('Choose an independently positioned naval formation to recenter.');
  const patches = new Map<string, Record<string, unknown>>([[id, { position: { mode: 'independent', coordinates } }]]);
  for (const member of index.physical.get(id) ?? []) {
    const current = poses.get(member.id);
    if (current && isEntity(member) && member.position.mode === 'formation-relative') {
      const { position } = relativePatch(member, current, { ...pose, coordinates }, id, member.position.frame);
      patches.set(member.id, { position });
    }
  }
  return updateRecords(state, patches);
}

export function layoutPreview(state: Military, id: string, layout: PhysicalLayout) {
  const index = organizationIndex(state.records);
  const formation = index.byId.get(id);
  if (!formation || formation.kind !== 'naval') throw Error('Choose a naval formation.');
  const members = (index.physical.get(id) ?? []).filter((item) => item.kind === 'ship' || item.kind === 'naval')
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  if (!members.length) throw Error('Attach ships or naval formations before applying a layout.');
  if (layout.positions.length < members.length) throw Error('The preset needs a position for each physical member.');
  return members.map((member, i) => ({ member, slot: layout.positions[i] }));
}

export function applyLayout(state: Military, id: string, layout: PhysicalLayout) {
  return updateRecords(state, new Map(layoutPreview(state, id, layout).map(({ member, slot }) => [member.id, {
    position: { mode: 'formation-relative', formationId: id, frame: 'formation-local',
      offsetMeters: { forward: slot.forward, starboard: slot.starboard } },
  }])));
}
