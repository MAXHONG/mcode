export interface ExpiringMap<K, V> {
  get(key: K): V | undefined;
  set(key: K, value: V): void;
}

/** 只在内存里的缓存：到期就当没有，超过上限时丢掉最早放进去的。 */
export function createExpiringMap<K, V>(options: {
  now: () => number;
  ttlMs: number;
  limit: number;
}): ExpiringMap<K, V> {
  const { now, ttlMs, limit } = options;
  const entries = new Map<K, { value: V; expiresAt: number }>();
  return {
    get(key) {
      const entry = entries.get(key);
      return entry && entry.expiresAt > now() ? entry.value : undefined;
    },
    set(key, value) {
      entries.delete(key);
      entries.set(key, { value, expiresAt: now() + ttlMs });
      const oldest = entries.size > limit ? entries.keys().next() : null;
      if (oldest && !oldest.done) entries.delete(oldest.value);
    },
  };
}
