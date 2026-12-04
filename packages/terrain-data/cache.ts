/** Bounded least-recently-used cache. Values are evicted once `limit` entries are exceeded. */
export class BoundedCache<K, V> {
  private entries = new Map<K, V>();
  hits = 0;
  misses = 0;
  constructor(readonly limit: number) {
    if (!Number.isInteger(limit) || limit < 1) throw Error('Cache capacity must be a positive integer.');
  }
  get(key: K) {
    const value = this.entries.get(key);
    if (value === undefined) { this.misses++; return undefined; }
    this.hits++;
    this.entries.delete(key);
    this.entries.set(key, value);
    return value;
  }
  peek(key: K) { return this.entries.get(key); }
  set(key: K, value: V) {
    this.entries.delete(key);
    this.entries.set(key, value);
    while (this.entries.size > this.limit) this.entries.delete(this.entries.keys().next().value as K);
  }
  has(key: K) { return this.entries.has(key); }
  get size() { return this.entries.size; }
  clear() { this.entries.clear(); this.hits = 0; this.misses = 0; }
}
