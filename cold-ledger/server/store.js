// 台账内存仓库 + 出库审批领域逻辑 + 生效票据只追加持久化。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { buildInitialState, appendLedgerRows, zoneById } from './seed.js';

export class HttpError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export class LedgerStore {
  constructor({ dataDir } = {}) {
    this.dataDir = dataDir || path.resolve(process.cwd(), 'data');
    fs.mkdirSync(this.dataDir, { recursive: true });
    this.orderLogPath = path.join(this.dataDir, 'orders.jsonl');
    this.state = buildInitialState();
    this.orders = [];
    this._loadOrders();
  }

  _loadOrders() {
    let text = '';
    try {
      text = fs.readFileSync(this.orderLogPath, 'utf8');
    } catch {
      return; // 首次运行无票据文件
    }
    for (const line of text.split('\n')) {
      const t = line.trim();
      if (!t) continue;
      try {
        this.orders.push(JSON.parse(t));
      } catch {
        // 只追加日志若损坏不应拖垮台账；忽略坏行
      }
    }
  }

  // ---------- 台账查询（默认按 seq 稳定排序，保证筛选结果可复现） ----------
  queryRows({ zone = 'all', status = 'all', type = 'all', q = '', start = 0, limit = 120 } = {}) {
    let arr = this.state.rows;
    if (zone && zone !== 'all') arr = arr.filter((r) => r.zoneId === zone);
    if (status && status !== 'all') arr = arr.filter((r) => r.opStatus === status);
    if (type && type !== 'all') arr = arr.filter((r) => r.opType === type);
    const kw = String(q || '').trim().toLowerCase();
    if (kw) {
      arr = arr.filter(
        (r) =>
          r.batchNo.toLowerCase().includes(kw) ||
          r.product.toLowerCase().includes(kw) ||
          r.supplier.toLowerCase().includes(kw) ||
          r.areaId.toLowerCase().includes(kw) ||
          r.operator.toLowerCase().includes(kw),
      );
    }
    const total = arr.length;
    const safeLimit = Math.min(Math.max(Number.parseInt(limit, 10) || 120, 1), 500);
    const safeStart = Math.min(Math.max(Number.parseInt(start, 10) || 0, 0), total);
    return {
      version: this.state.version,
      generationId: this.state.generationId,
      total,
      start: safeStart,
      limit: safeLimit,
      rows: arr.slice(safeStart, safeStart + safeLimit),
    };
  }

  meta() {
    return {
      seed: this.state.seed,
      version: this.state.version,
      generationId: this.state.generationId,
      total: this.state.rows.length,
      buildMs: this.state.buildMs,
      builtAt: this.state.builtAt,
    };
  }

  // ---------- 汇总卡 ----------
  summary() {
    const orderCountByDock = new Map();
    for (const o of this.orders) {
      if (o.status === 'EFFECTIVE') orderCountByDock.set(o.dockId, (orderCountByDock.get(o.dockId) || 0) + 1);
    }
    const docks = this.state.docks.map((d) => {
      const orderOccupied = orderCountByDock.get(d.id) || 0;
      const occupied = d.baseOccupied + orderOccupied;
      return { ...d, orderOccupied, occupied, remaining: d.capacity - occupied };
    });
    const cards = ['frozen', 'chilled', 'ca'].map((zoneId) => {
      const z = zoneById(zoneId);
      const rows = this.state.rows.filter((r) => r.zoneId === zoneId);
      const zoneDocks = docks.filter((d) => d.zoneId === zoneId);
      return {
        ...z,
        recordCount: rows.length,
        pendingCount: rows.filter((r) => r.opStatus === 'pending').length,
        outboundPending: rows.filter((r) => r.opType === 'out' && r.opStatus === 'pending').length,
        runningCount: rows.filter((r) => r.opStatus === 'running').length,
        quarantineCount: rows.filter((r) => r.quarantineLocked).length,
        docks: zoneDocks.map((d) => ({ id: d.id, name: d.name, capacity: d.capacity, occupied: d.occupied, remaining: d.remaining })),
        dockRemainingTotal: zoneDocks.reduce((s, d) => s + Math.max(0, d.remaining), 0),
        dockCapacityTotal: zoneDocks.reduce((s, d) => s + d.capacity, 0),
      };
    });
    return {
      seed: this.state.seed,
      version: this.state.version,
      generationId: this.state.generationId,
      builtAt: this.state.builtAt,
      buildMs: this.state.buildMs,
      totalRecords: this.state.rows.length,
      orderCount: this.orders.length,
      cards,
    };
  }

  // ---------- 审批检查（版本 / 检疫 / 车位 三条独立闸） ----------
  _dockView(batch) {
    const dock = this.state.docks.find((d) => d.id === batch.dockId);
    const orderOccupied = this.orders.filter((o) => o.dockId === dock.id && o.status === 'EFFECTIVE').length;
    const occupied = dock.baseOccupied + orderOccupied;
    const remaining = dock.capacity - occupied;
    return { dock, orderOccupied, occupied, remaining };
  }

  approvalContext(batchNo, viewVersion) {
    const batch = this.state.rows.find((r) => r.batchNo === String(batchNo || ''));
    if (!batch) throw new HttpError(404, 'BATCH_NOT_FOUND', `货批号不存在：${batchNo}`);
    const { dock, occupied, remaining } = this._dockView(batch);
    const versionFresh = Number.parseInt(viewVersion, 10) === this.state.version;
    const checks = {
      version: {
        id: 'version',
        label: '台账版本',
        pass: versionFresh,
        viewVersion: Number.parseInt(viewVersion, 10) || null,
        currentVersion: this.state.version,
        detail: versionFresh
          ? `视图与当前台账一致（v${this.state.version} · ${this.state.generationId}）`
          : `视图基于 v${viewVersion}，当前台账已换代至 v${this.state.version}，晚到视图必须拒收`,
      },
      quarantine: {
        id: 'quarantine',
        label: '检疫封存开关',
        pass: !batch.quarantineLocked,
        locked: !!batch.quarantineLocked,
        batchNo: batch.batchNo,
        detail: batch.quarantineLocked ? '检疫封存锁扣紧，该货批禁止出库' : '检疫开关敞开，无封存限制',
      },
      dock: {
        id: 'dock',
        label: '月台装车位余数',
        pass: remaining > 0,
        dockId: dock.id,
        dockName: dock.name,
        areaId: batch.areaId,
        capacity: dock.capacity,
        occupied,
        remaining,
        detail: remaining > 0
          ? `${dock.name} 余位 ${remaining}/${dock.capacity}，可装车`
          : `${dock.name} 车位已用光（占用 ${occupied}/${dock.capacity}），禁止派车`,
      },
    };
    const blockers = Object.values(checks).filter((c) => !c.pass).map((c) => c.id);
    return {
      batch: this._batchView(batch),
      ledgerVersion: this.state.version,
      generationId: this.state.generationId,
      checks,
      canIssue: blockers.length === 0,
      blockers,
    };
  }

  _batchView(r) {
    const z = zoneById(r.zoneId);
    return { ...r, zoneName: z?.name || r.zoneId, zoneColor: z?.color || '#334155' };
  }

  // ---------- 签发：严格按货批号 + 台账版本，逐闸审查，通过后生成不可篡改票据 ----------
  issueOrder({ batchNo, ledgerVersion, operator }) {
    const ctx = this.approvalContext(batchNo, ledgerVersion);
    if (ctx.checks.version.pass === false) {
      throw new HttpError(409, 'STALE_LEDGER_VIEW', ctx.checks.version.detail, {
        currentVersion: this.state.version,
        viewVersion: ctx.checks.version.viewVersion,
        checks: ctx.checks,
      });
    }
    const duplicate = this.orders.find(
      (o) => o.batchNo === batchNo && o.ledgerVersion === this.state.version && o.status === 'EFFECTIVE',
    );
    if (duplicate) {
      throw new HttpError(409, 'ORDER_ALREADY_EFFECTIVE', `该货批在台账 v${this.state.version} 下已有生效单据 ${duplicate.id}，禁止重复签发`, {
        existingOrderId: duplicate.id,
      });
    }
    if (ctx.checks.quarantine.pass === false) {
      throw new HttpError(409, 'QUARANTINE_LOCKED', ctx.checks.quarantine.detail, { checks: ctx.checks });
    }
    if (ctx.checks.dock.pass === false) {
      throw new HttpError(409, 'DOCK_FULL', ctx.checks.dock.detail, { checks: ctx.checks });
    }
    const { dock, occupied, remaining } = this._dockView(ctx.batch);
    const now = new Date();
    const stamp = now.toISOString().replace(/[-:T.Z]/g, '').slice(0, 14);
    const order = {
      id: `CK${stamp}${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
      orderNo: `OUT-${stamp.slice(0, 8)}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
      status: 'EFFECTIVE', // 生效后锁死：系统不提供任何修改/删除路径
      batchNo: ctx.batch.batchNo,
      product: ctx.batch.product,
      zoneId: ctx.batch.zoneId,
      zoneName: ctx.batch.zoneName,
      areaId: ctx.batch.areaId,
      dockId: dock.id,
      dockName: dock.name,
      qty: ctx.batch.qty,
      unit: ctx.batch.unit,
      ledgerVersion: this.state.version,
      generationId: this.state.generationId,
      operator: String(operator || '当班主管').slice(0, 20),
      createdAt: now.toISOString(),
      audit: {
        versionPass: true,
        quarantineLockedBefore: false,
        dockCapacity: dock.capacity,
        dockOccupiedBefore: occupied,
        dockRemainingBefore: remaining,
        dockRemainingAfter: remaining - 1,
      },
    };
    this.orders.push(order);
    // 只追加日志：旧票据行永远保留、字节不动
    fs.appendFileSync(this.orderLogPath, `${JSON.stringify(order)}\n`, 'utf8');
    return order;
  }

  listOrders({ batchNo } = {}) {
    const list = batchNo ? this.orders.filter((o) => o.batchNo === batchNo) : this.orders;
    return { total: this.orders.length, orders: [...list].reverse() };
  }

  getOrder(id) {
    const o = this.orders.find((x) => x.id === id || x.orderNo === id);
    if (!o) throw new HttpError(404, 'ORDER_NOT_FOUND', `票据不存在：${id}`);
    return o;
  }

  // ---------- 演练管控（模拟现场开关 / 台账换代） ----------
  adminAppend(count) {
    const n = Math.min(Math.max(Number.parseInt(count, 10) || 160, 1), 2000);
    return appendLedgerRows(this.state, n);
  }

  adminSetQuarantine(batchNo, locked) {
    const row = this.state.rows.find((r) => r.batchNo === String(batchNo || ''));
    if (!row) throw new HttpError(404, 'BATCH_NOT_FOUND', `货批号不存在：${batchNo}`);
    row.quarantineLocked = !!locked;
    if (row.quarantineLocked) row.remark = '检疫封存中，未经放行不得出库';
    return this._batchView(row);
  }

  adminSetDockOccupied(dockId, baseOccupied) {
    const dock = this.state.docks.find((d) => d.id === dockId);
    if (!dock) throw new HttpError(404, 'DOCK_NOT_FOUND', `月台不存在：${dockId}`);
    const n = Number.parseInt(baseOccupied, 10);
    if (!Number.isFinite(n) || n < 0 || n > dock.capacity) {
      throw new HttpError(400, 'BAD_OCCUPANCY', `baseOccupied 必须在 0..${dock.capacity} 之间`);
    }
    dock.baseOccupied = n;
    return this._dockView({ dockId: dock.id });
  }

  adminState() {
    return {
      version: this.state.version,
      generationId: this.state.generationId,
      total: this.state.rows.length,
      docks: this.summary().cards.flatMap((c) => c.docks),
      quarantineBatches: this.state.rows.filter((r) => r.quarantineLocked).slice(0, 20).map((r) => r.batchNo),
      special: {
        quarantine: 'PC-SCEN-Q-0001',
        dockFull: 'PC-SCEN-DK-0001',
        openAdjacent: 'PC-SCEN-OK-0001',
        openChilled: 'PC-SCEN-OK-0002',
      },
      ordersCount: this.orders.length,
      orderLogPath: this.orderLogPath,
    };
  }

  adminReset() {
    this.state = buildInitialState({ seed: this.state.seed });
    this.orders = [];
    try {
      fs.writeFileSync(this.orderLogPath, '', 'utf8');
    } catch {
      // 忽略
    }
    return this.adminState();
  }
}
