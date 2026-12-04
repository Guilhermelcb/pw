export interface ScreenMarker { id: string; x: number; y: number; parentId?: string }

/** Display-only placement in CSS pixels. Stored positions and simulation distances stay intact. */
export function spreadMarkers(markers: ScreenMarker[], width = 52, height = 48) {
  if (!(width > 0 && height > 0 && Number.isFinite(width) && Number.isFinite(height)))
    throw Error('Symbol spacing must be finite and positive.');
  const byId = new Map(markers.map((marker) => [marker.id, marker]));
  const cells = new Map<string, ScreenMarker[]>(), result = new Map<string, ScreenMarker>();
  const ordered: ScreenMarker[] = [], visited = new Set<string>();
  // Put ancestors first so the parent keeps its anchor when its children share that location.
  for (const marker of [...markers].sort((a, b) => a.id.localeCompare(b.id))) {
    const path: ScreenMarker[] = [], seen = new Set<string>();
    let next: ScreenMarker | undefined = marker;
    while (next && !visited.has(next.id) && !seen.has(next.id)) {
      path.push(next); seen.add(next.id); next = byId.get(next.parentId ?? '');
    }
    for (const item of path.reverse()) { if (!visited.has(item.id)) ordered.push(item); visited.add(item.id); }
  }
  const key = (x: number, y: number) => x + ':' + y;
  const free = (x: number, y: number) => {
    const col = Math.floor(x / width), row = Math.floor(y / height);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      if (cells.get(key(col + dx, row + dy))?.some((other) =>
        Math.abs(other.x - x) < width - 1e-6 && Math.abs(other.y - y) < height - 1e-6)) return false;
    }
    return true;
  };
  for (const marker of ordered) {
    if (!Number.isFinite(marker.x) || !Number.isFinite(marker.y)) continue;
    let point = { ...marker };
    if (!free(point.x, point.y)) {
      // Expanding rings keep crowded siblings around their common anchor, with a bounded search.
      let found = false;
      for (let ring = 1; !found && ring <= markers.length; ring++) {
        const slots = Math.max(8, Math.ceil(2 * Math.PI * ring));
        for (let slot = 0; slot < slots; slot++) {
          const angle = 2 * Math.PI * slot / slots - Math.PI / 2;
          const x = marker.x + Math.cos(angle) * ring * width;
          const y = marker.y + Math.sin(angle) * ring * height;
          if (free(x, y)) { point = { ...marker, x, y }; found = true; break; }
        }
      }
      if (!found) throw Error('Could not allocate a display position.');
    }
    const cell = key(Math.floor(point.x / width), Math.floor(point.y / height));
    cells.set(cell, [...cells.get(cell) ?? [], point]);
    result.set(marker.id, point);
  }
  return result;
}
