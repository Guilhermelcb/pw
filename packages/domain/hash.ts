/** Stable FNV-1a fingerprint of a JSON-serializable value. Used for dependency revisions, not for security. */
export function fingerprint(value: unknown) {
  const raw = typeof value === 'string' ? value : JSON.stringify(value) ?? 'undefined';
  let hash = 2166136261;
  for (let i = 0; i < raw.length; i++) hash = Math.imul(hash ^ raw.charCodeAt(i), 16777619);
  return raw.length.toString(36) + '-' + (hash >>> 0).toString(36);
}
