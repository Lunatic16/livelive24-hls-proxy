// Tiny TTL cache with a background sweep.
// Entries: { value, expiresAt, pruneAt }
// - expiresAt drives normal reuse (freshUntil)
// - pruneAt drives the background sweep that removes stale entries
//   (used for ended events: retentionHours after they finish)

const DEFAULT_TTL_MS = 120 * 1000;
const DEFAULT_PRUNE_MS = 24 * 60 * 60 * 1000;

export class TTLCache {
  constructor({ ttlMs = DEFAULT_TTL_MS, pruneMs = DEFAULT_PRUNE_MS, sweepIntervalMs = 60 * 1000, sweeper = null } = {}) {
    this.map = new Map();
    this.ttlMs = ttlMs;
    this.pruneMs = pruneMs;
    this.sweepIntervalMs = sweepIntervalMs;
    this.sweeper = sweeper; // optional hook called with (key, entry) before removal
    this.timer = setInterval(() => this.sweep(), this.sweepIntervalMs);
    if (this.timer.unref) this.timer.unref();
  }

  get(key) {
    const e = this.map.get(key);
    if (!e) return undefined;
    if (Date.now() > e.expiresAt) return undefined; // stale for reuse, kept until prune
    return e.value;
  }

  set(key, value, { ttlMs = this.ttlMs, pruneMs = this.pruneMs } = {}) {
    const now = Date.now();
    this.map.set(key, { value, expiresAt: now + ttlMs, pruneAt: now + pruneMs, created: now });
  }

  getOrUpdate(key, loader, opts = {}) {
    const cached = this.get(key);
    if (cached !== undefined) return Promise.resolve(cached);
    return loader().then((value) => {
      this.set(key, value, opts);
      return value;
    });
  }

  // Entries whose reuse TTL has passed but which are not yet pruned.
  staleEntries() {
    const now = Date.now();
    const out = [];
    for (const [k, e] of this.map) if (now > e.expiresAt) out.push([k, e]);
    return out;
  }

  sweep() {
    const now = Date.now();
    for (const [k, e] of this.map) {
      if (now > e.pruneAt) {
        if (this.sweeper) {
          try { this.sweeper(k, e); } catch { /* ignore */ }
        }
        this.map.delete(k);
      }
    }
  }

  clear() { this.map.clear(); }

  stats() {
    const now = Date.now();
    let fresh = 0, stale = 0;
    for (const [, e] of this.map) (now > e.expiresAt ? stale++ : fresh++);
    return { entries: this.map.size, fresh, stale };
  }
}
