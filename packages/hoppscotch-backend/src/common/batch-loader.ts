/**
 * Lightweight request-scoped microtask batcher.
 * Coalesces `.load(key)` calls made within the same event-loop tick into a
 * single `batchFn(uniqueKeys)` invocation and caches results per instance.
 */
export class BatchLoader<K, V, C = K> {
  private readonly cache = new Map<C, Promise<V>>();
  private pending: Array<{
    key: K;
    cacheKey: C;
    resolve: (value: V) => void;
    reject: (reason?: unknown) => void;
  }> = [];
  private scheduled = false;

  constructor(
    private readonly batchFn: (keys: K[]) => Promise<Map<C, V>>,
    private readonly keyFn: (key: K) => C = (key) => key as unknown as C,
    private readonly defaultValue?: () => V,
  ) {}

  load(key: K): Promise<V> {
    const cacheKey = this.keyFn(key);
    const existing = this.cache.get(cacheKey);
    if (existing) return existing;

    const promise = new Promise<V>((resolve, reject) => {
      this.pending.push({ key, cacheKey, resolve, reject });
    });

    this.cache.set(cacheKey, promise);

    if (!this.scheduled) {
      this.scheduled = true;
      Promise.resolve().then(() => this.dispatch());
    }

    return promise;
  }

  private async dispatch(): Promise<void> {
    const batch = this.pending;
    this.pending = [];
    this.scheduled = false;

    const uniqueKeys: K[] = [];
    const seen = new Set<C>();
    for (const item of batch) {
      if (!seen.has(item.cacheKey)) {
        seen.add(item.cacheKey);
        uniqueKeys.push(item.key);
      }
    }

    try {
      const results = await this.batchFn(uniqueKeys);
      for (const item of batch) {
        if (results.has(item.cacheKey)) {
          item.resolve(results.get(item.cacheKey)!);
        } else if (this.defaultValue) {
          item.resolve(this.defaultValue());
        } else {
          item.reject(
            new Error(`Missing batch result for key: ${String(item.cacheKey)}`),
          );
        }
      }
    } catch (err) {
      for (const item of batch) {
        this.cache.delete(item.cacheKey);
        item.reject(err);
      }
    }
  }
}

export function getContextLoaders<T>(
  store: WeakMap<object, T>,
  ctx: unknown,
  factory: () => T,
): T {
  if (ctx !== null && typeof ctx === 'object') {
    let loaders = store.get(ctx);
    if (!loaders) {
      loaders = factory();
      store.set(ctx, loaders);
    }
    return loaders;
  }
  return factory();
}
