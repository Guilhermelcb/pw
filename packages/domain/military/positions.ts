import { isEntity, type MilitaryRecord, type MilitaryEntity } from './schema.js';

export type Location = [number, number];
export type Pose = { coordinates: Location; heading: number };
const radians = Math.PI / 180;
const radius = 6371008.8;
export const normalizeHeading = (angle: number) => ((angle % 360) + 360) % 360;
export const longitude = (value: number) => normalizeHeading(value + 180) - 180;

export function physicalParent(record: MilitaryRecord) {
  if (!isEntity(record) || record.position.mode === 'independent') return undefined;
  return record.position.mode === 'hosted' ? record.position.hostId : record.position.formationId;
}

export function geographicOffset(from: Location, to: Location) {
  const delta = longitude(to[0] - from[0]) * radians;
  const a = from[1] * radians, b = to[1] * radians;
  const hav = Math.sin((b - a) / 2) ** 2 + Math.cos(a) * Math.cos(b) * Math.sin(delta / 2) ** 2;
  const distance = 2 * radius * Math.asin(Math.sqrt(Math.min(1, Math.max(0, hav))));
  const bearing = Math.atan2(Math.sin(delta) * Math.cos(b), Math.cos(a) * Math.sin(b) - Math.sin(a) * Math.cos(b) * Math.cos(delta));
  return { east: distance * Math.sin(bearing), north: distance * Math.cos(bearing), distance };
}

export function fromLocal(forward: number, starboard: number, heading: number) {
  const angle = heading * radians;
  return { east: forward * Math.sin(angle) + starboard * Math.cos(angle),
    north: forward * Math.cos(angle) - starboard * Math.sin(angle) };
}

export function toLocal(east: number, north: number, heading: number) {
  const angle = heading * radians;
  return { forward: east * Math.sin(angle) + north * Math.cos(angle),
    starboard: east * Math.cos(angle) - north * Math.sin(angle) };
}

export function applyOffset([lon, lat]: Location, east: number, north: number): Location {
  if (!east && !north) return [lon, lat];
  const distance = Math.hypot(east, north) / radius;
  const bearing = Math.atan2(east, north), start = lat * radians;
  const end = Math.asin(Math.min(1, Math.max(-1, Math.sin(start) * Math.cos(distance) + Math.cos(start) * Math.sin(distance) * Math.cos(bearing))));
  const delta = Math.atan2(Math.sin(bearing) * Math.sin(distance) * Math.cos(start), Math.cos(distance) - Math.sin(start) * Math.sin(end));
  return [longitude(lon + delta / radians), end / radians];
}

function orientation(entity: MilitaryEntity, parent = 0) {
  return 'heading' in entity && entity.heading !== undefined ? entity.heading
    : normalizeHeading(parent + ('headingOffset' in entity ? entity.headingOffset ?? 0 : 0));
}
const poseCache = new WeakMap<MilitaryRecord[], Map<string, Pose>>();
let previous: { entities: MilitaryEntity[]; poses: Map<string, Pose> } | undefined;

export function resolvePoses(records: MilitaryRecord[]) {
  const cached = poseCache.get(records);
  if (cached) return cached;
  const entities = records.filter(isEntity);
  const last = previous;
  if (last?.entities.length === entities.length && entities.every((record, i) => {
    const old = last.entities[i];
    return record.id === old.id && record.position === old.position &&
      orientation(record) === orientation(old) && ('heading' in record ? record.heading : undefined) === ('heading' in old ? old.heading : undefined);
  })) {
    poseCache.set(records, last.poses);
    return last.poses;
  }
  const index = new Map(entities.map((record) => [record.id, record]));
  const poses = new Map<string, Pose>();
  for (const entity of entities) {
    if (poses.has(entity.id)) continue;
    const path: MilitaryEntity[] = [];
    const seen = new Set<string>();
    let item: MilitaryEntity | undefined = entity;
    while (item && !poses.has(item.id) && !seen.has(item.id)) {
      if (item.position.mode === 'independent') {
        poses.set(item.id, { coordinates: item.position.coordinates, heading: orientation(item) });
        break;
      }
      path.push(item);
      seen.add(item.id);
      item = index.get(physicalParent(item) ?? '');
    }
    let pose = item && poses.get(item.id);
    for (const member of path.reverse()) {
      if (!pose) break;
      const position = member.position;
      let coordinates = pose.coordinates;
      if (position.mode === 'formation-relative' && position.offsetMeters) {
        const offset = position.offsetMeters;
        const vector = position.frame === 'formation-local'
          ? fromLocal(offset.forward ?? 0, offset.starboard ?? 0, pose.heading)
          : { east: offset.east ?? 0, north: offset.north ?? 0 };
        coordinates = applyOffset(coordinates, vector.east, vector.north);
      }
      pose = { coordinates, heading: orientation(member, pose.heading) };
      poses.set(member.id, pose);
    }
  }
  previous = { entities, poses };
  poseCache.set(records, poses);
  return poses;
}

const pointsCache = new WeakMap<Map<string, Pose>, Map<string, Location>>();
export function resolvePositions(records: MilitaryRecord[]) {
  const poses = resolvePoses(records);
  const cached = pointsCache.get(poses);
  if (cached) return cached;
  const points = new Map([...poses].map(([id, pose]) => [id, pose.coordinates]));
  pointsCache.set(poses, points);
  return points;
}
