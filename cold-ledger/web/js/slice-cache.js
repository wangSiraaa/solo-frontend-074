// 定额冷热池（缓存派）：
// - 以“筛选签名 + 台账版本”为键，缓存已取到的行窗口（只存轻量行对象，绝不缓存 DOM）；
// - 上下文条数与每上下文窗口数均有硬上限，LRU 逐出，内存有界；
// - 台账版本换代时按版本边界整体失效，杜绝脏读；
// - 在途请求的正确性由 QueryGate 负责，缓存只负责回切秒开。
export class SliceCache {
  constructor({ maxContexts = 6, windowSize = 120, maxWindowsPerContext = 12 } = {}) {
    this.maxContexts = maxContexts;
    this.windowSize = windowSize;
    this.maxWindowsPerContext = maxWindowsPerContext;
    /** @type {Map<string, CachedContext>} key -> context（Map 迭代顺序即 LRU 顺序） */
    this.contexts = new Map();
    this.hits = 0;
    this.misses = 0;
    this.evictions = 0;
  }

  // 取上下文；版本不符或不存在返回 null。命中会刷新 LRU 顺序。
  get(key, currentVersion) {
    const ctx = this.contexts.get(key);
    if (!ctx) {
      this.misses += 1;
      return null;
    }
    if (currentVersion != null && ctx.version !== currentVersion) {
      this.contexts.delete(key);
      this.evictions += 1;
      this.misses += 1;
      return null;
    }
    this.contexts.delete(key);
    this.contexts.set(key, ctx);
    ctx.lastUsed = Date.now();
    ctx.hits += 1;
    this.hits += 1;
    return ctx;
  }

  put({ key, version, total, windows }) {
    let ctx = this.contexts.get(key);
    if (ctx) {
      ctx.version = version;
      ctx.total = total;
      for (const [start, rows] of windows) ctx.windows.set(start, rows);
    } else {
      ctx = { key, version, total, windows: new Map(windows || []), lastUsed: Date.now(), hits: 0 };
      this.contexts.set(key, ctx);
    }
    this._evictWindows(ctx);
    this._evictContexts();
    return ctx;
  }

  putWindow(ctx, start, rows) {
    ctx.windows.set(start, rows);
    this._evictWindows(ctx);
  }

  _evictWindows(ctx) {
    while (ctx.windows.size > this.maxWindowsPerContext) {
      const oldestKey = ctx.windows.keys().next().value;
      ctx.windows.delete(oldestKey);
      this.evictions += 1;
    }
  }

  _evictContexts() {
    while (this.contexts.size > this.maxContexts) {
      const oldestKey = this.contexts.keys().next().value;
      this.contexts.delete(oldestKey);
      this.evictions += 1;
    }
  }

  // 台账换代：丢弃所有旧版本上下文（版本失效边界）。
  invalidateVersion(version) {
    let removed = 0;
    for (const [key, ctx] of this.contexts) {
      if (version == null || ctx.version !== version) {
        this.contexts.delete(key);
        removed += 1;
      }
    }
    this.evictions += removed;
    return removed;
  }

  clear() {
    const n = this.contexts.size;
    this.contexts.clear();
    this.evictions += n;
    return n;
  }

  stats() {
    let rowsCached = 0;
    let windows = 0;
    for (const ctx of this.contexts.values()) {
      windows += ctx.windows.size;
      for (const rows of ctx.windows.values()) rowsCached += rows.length;
    }
    return {
      contexts: this.contexts.size,
      maxContexts: this.maxContexts,
      windows,
      rowsCached,
      maxRowsUpperBound: this.maxContexts * this.maxWindowsPerContext * this.windowSize,
      hits: this.hits,
      misses: this.misses,
      evictions: this.evictions,
    };
  }
}
