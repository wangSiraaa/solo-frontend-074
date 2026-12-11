// 查询闸门：每次条件变动都递增序号并作废上一笔在途查询（AbortController）。
// 即使旧响应因任何原因晚到，调用方也必须用 isLatest(seq) 二次校验，
// 从根上杜绝“慢回包倒灌覆盖新结果”。
export class QueryGate {
  constructor() {
    this.seq = 0;
    this.controller = null;
  }

  // 开启新一代查询；返回 { seq, signal }。上一代 fetch 会被 abort。
  next() {
    this.seq += 1;
    if (this.controller) {
      try {
        this.controller.abort();
      } catch {
        // 已结束的 controller abort 无副作用
      }
    }
    this.controller = new AbortController();
    return { seq: this.seq, signal: this.controller.signal };
  }

  isLatest(seq) {
    return seq === this.seq;
  }

  // 彻底作废（例如离开页面/整体重置），序号推进使所有在途回调失效。
  invalidate() {
    this.seq += 1;
    if (this.controller) {
      try {
        this.controller.abort();
      } catch {
        // ignore
      }
    }
    this.controller = null;
  }
}
