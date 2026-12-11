// 台账明细控制器：条件状态、QueryGate 在途作废、SliceCache 冷热池、
// 动态 import 虚拟滚动组件、键盘巡航与回车签发跳转。
import { apiGet } from './api.js';
import { QueryGate } from './query-gate.js';
import { SliceCache } from './slice-cache.js';

const WINDOW = 120; // 每次向后台取 120 行窗口（约 3~6 屏）

// 性能采样缓冲（查证脚本读取百分位）
window.__LEDGER_PERF__ = window.__LEDGER_PERF__ || [];
const perf = window.__LEDGER_PERF__;
function recordPerf(kind, ms, extra = {}) {
  perf.push({ kind, ms: Math.round(ms * 100) / 100, at: Date.now(), ...extra });
  if (perf.length > 2000) perf.splice(0, perf.length - 2000);
}

const STATUS_LABEL = { pending: '待作业', running: '作业中', done: '已完成', held: '异常' };
const TYPE_LABEL = { in: '入库', out: '出库', move: '移库' };
const ZONE_COLOR = { frozen: '#1d4ed8', chilled: '#0e7490', ca: '#047857' };
const ZONE_NAME = { frozen: '冷冻区', chilled: '冷藏区', ca: '气调区', all: '全部温区' };

function badge(text, cls) {
  const s = document.createElement('span');
  s.className = `badge ${cls}`;
  s.textContent = text;
  return s;
}

const COLUMNS = [
  { key: 'seq', title: '序号', width: 64, sticky: true, left: 0, className: 'cell-seq', render: (r) => String(r.seq).padStart(5, '0') },
  {
    key: 'batchNo', title: '货批号', width: 196, sticky: true, left: 64, className: 'cell-batch',
    render: (r) => {
      const b = document.createElement('span');
      b.className = 'cell-batch';
      b.textContent = r.batchNo;
      return b;
    },
  },
  { key: 'product', title: '货品', width: 168 },
  { key: 'category', title: '温区', width: 92, render: (r) => {
    const wrap = document.createElement('span');
    wrap.className = 'zone-tag';
    const dot = document.createElement('span');
    dot.className = 'zd';
    dot.style.background = ZONE_COLOR[r.zoneId] || '#64748b';
    wrap.append(dot, document.createTextNode(ZONE_NAME[r.zoneId] || r.zoneId));
    return wrap;
  } },
  { key: 'spec', title: '规格', width: 104 },
  { key: 'qty', title: '数量', width: 84, align: 'right', render: (r) => `${r.qty.toLocaleString()} ${r.unit}` },
  { key: 'weightKg', title: '重量(kg)', width: 92, align: 'right', render: (r) => r.weightKg.toLocaleString() },
  { key: 'opType', title: '作业类型', width: 92, render: (r) => {
    const cls = r.opType === 'out' ? 'badge-amber' : r.opType === 'in' ? 'badge-blue' : 'badge-gray';
    return badge(TYPE_LABEL[r.opType] || r.opType, cls);
  } },
  { key: 'opStatus', title: '作业态', width: 104, render: (r) => {
    const cls = r.opStatus === 'pending' ? 'badge-amber'
      : r.opStatus === 'running' ? 'badge-blue badge-pulse'
        : r.opStatus === 'done' ? 'badge-green' : 'badge-red';
    return badge(STATUS_LABEL[r.opStatus] || r.opStatus, cls);
  } },
  { key: 'areaId', title: '库区', width: 132, className: 'cell-mono' },
  { key: 'dockName', title: '装车位', width: 132 },
  { key: 'supplier', title: '供应商', width: 132 },
  { key: 'productionDate', title: '生产日期', width: 108, className: 'cell-mono' },
  { key: 'expiryDate', title: '到期日', width: 108, className: 'cell-mono' },
  { key: 'quarantineLocked', title: '检疫', width: 108, render: (r) => (r.quarantineLocked ? badge('检疫封存', 'badge-red') : badge('正常', 'badge-gray badge-plain')) },
  { key: 'operator', title: '操作员', width: 84 },
];

const state = {
  filter: {
    zone: new URLSearchParams(location.search).get('zone') || 'all',
    status: 'all',
    type: 'all',
    q: '',
  },
  version: null,
  total: 0,
  context: null,
  error: null,
};

const gate = new QueryGate();
const cache = new SliceCache({ maxContexts: 6, windowSize: WINDOW, maxWindowsPerContext: 12 });
let table = null;
let qDebounce = null;

const $ = (sel) => document.querySelector(sel);
const els = {
  mount: $('#table-mount'),
  loading: $('#table-loading'),
  versionChip: $('#version-chip'),
  sbTotal: $('#sb-total'),
  sbSelected: $('#sb-selected'),
  sbCache: $('#sb-cache'),
  qInput: $('#q-input'),
  qClear: $('#q-clear'),
  jumpInput: $('#jump-input'),
  jumpBtn: $('#jump-btn'),
  refreshBtn: $('#refresh-btn'),
  zoneTabs: $('#zone-tabs'),
  statusSeg: $('#status-seg'),
};

function filterKey(f) {
  return [f.zone, f.status, f.type, f.q.trim().toLowerCase()].join('|');
}

function rowsParams(f, start, limit) {
  return { zone: f.zone, status: f.status, type: f.type, q: f.q, start, limit };
}

function syncControls() {
  els.zoneTabs.querySelectorAll('.zone-tab').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.zone === state.filter.zone));
  });
  els.statusSeg.querySelectorAll('button').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.status === state.filter.status));
  });
  if (document.activeElement !== els.qInput) els.qInput.value = state.filter.q;
}

function updateChrome() {
  els.versionChip.textContent = state.version != null ? `台账 v${state.version}` : '台账版本读取中…';
  els.sbTotal.innerHTML = `共 <b>${state.total.toLocaleString()}</b> 条批次明细`;
  updateCacheBar();
}

function updateCacheBar() {
  const s = cache.stats();
  els.sbCache.textContent = `冷热池 ${s.contexts}/${s.maxContexts} 上下文 · 缓存 ${s.rowsCached} 行 · 命中 ${s.hits}`;
}

function rowAt(index) {
  const ctx = state.context;
  if (!ctx) return null;
  const wStart = Math.floor(index / WINDOW) * WINDOW;
  const rows = ctx.windows.get(wStart);
  return rows ? rows[index - wStart] : null;
}

// 同一窗口的在途请求去重：虚拟表渲染与键盘远跳可能同时请求同一窗口，
// 合并为同一个 Promise，避免重复 fetch 造成的尾延迟与缓存竞态。
const windowInflight = new Map();

async function loadWindow(ctx, start) {
  const key = `${ctx.key}|${ctx.version}|${start}`;
  const existing = windowInflight.get(key);
  if (existing) return existing;
  const job = (async () => {
    const data = await apiGet('/api/ledger/rows', rowsParams(state.filter, start, WINDOW));
    // 版本边界 + 上下文归属双校验：旧条件/旧版本回调不得写进当前池。
    if (state.context === ctx && data.version === state.version) {
      cache.putWindow(ctx, start, data.rows);
      updateCacheBar();
    }
  })();
  windowInflight.set(key, job);
  try {
    await job;
  } finally {
    windowInflight.delete(key);
  }
  return job;
}

async function loadRange(start, end) {
  const ctx = state.context;
  if (!ctx) return;
  const a = Math.max(0, Math.floor(start / WINDOW) * WINDOW);
  const b = Math.min(state.total, Math.ceil(end / WINDOW) * WINDOW);
  const jobs = [];
  for (let s = a; s < b; s += WINDOW) {
    if (!ctx.windows.has(s)) jobs.push(loadWindow(ctx, s));
  }
  if (jobs.length) await Promise.all(jobs);
}

// 条件变动的唯一入口：闸门作废在途 -> 缓存命中秒开 / 未命中取首窗 -> 仅最新序号可落地。
async function applyFilter(source = 'ui') {
  const t0 = performance.now();
  const f = state.filter;
  syncControls();
  const key = filterKey(f);
  const token = gate.next();

  const cached = cache.get(key, state.version);
  if (cached) {
    state.context = cached;
    state.version = cached.version;
    state.total = cached.total;
    table?.setDataset({ total: cached.total });
    updateChrome();
    recordPerf('filter', performance.now() - t0, { source, cached: true });
    window.__LEDGER_READY__ = true;
    return;
  }

  els.loading.hidden = false;
  let data;
  try {
    data = await apiGet('/api/ledger/rows', rowsParams(f, 0, WINDOW), token.signal);
  } catch (err) {
    els.loading.hidden = true;
    if (err.name === 'AbortError' || token.signal.aborted) return; // 被新条件作废
    if (gate.isLatest(token.seq)) {
      els.sbSelected.textContent = `查询失败：${err.message}`;
    }
    return;
  }
  els.loading.hidden = true;
  if (!gate.isLatest(token.seq)) return; // 慢半拍的旧回包：序号不符，直接丢弃

  if (state.version != null && data.version !== state.version) {
    cache.invalidateVersion(data.version); // 台账换代：旧版本池整体失效
  }
  state.version = data.version;
  state.total = data.total;
  const ctx = cache.put({ key, version: data.version, total: data.total, windows: [[0, data.rows]] });
  state.context = ctx;
  table.setDataset({ total: data.total });
  updateChrome();
  recordPerf('filter', performance.now() - t0, { source, cached: false });
  window.__LEDGER_READY__ = true;
}

function currentSelectedRow() {
  const i = table ? table.getSelected() : 0;
  return { index: i, row: rowAt(i) };
}

function openApproval(row) {
  if (!row) return;
  const url = `approval.html?batchNo=${encodeURIComponent(row.batchNo)}&v=${state.version}`;
  window.location.href = url;
}

async function jumpToRowInput() {
  const n = Number.parseInt(els.jumpInput.value, 10);
  if (!Number.isFinite(n) || n < 1 || n > state.total) {
    els.sbSelected.textContent = `跳行范围 1 ~ ${state.total.toLocaleString()}`;
    return;
  }
  const t0 = performance.now();
  await table.jumpTo(n - 1);
  recordPerf('jump', performance.now() - t0, { row: n });
  els.jumpInput.blur();
}

function wireControls() {
  els.zoneTabs.querySelectorAll('.zone-tab').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      state.filter.zone = btn.dataset.zone;
      void applyFilter('zone-click');
      // 鼠标点击切温区后把键盘焦点还给巡航表，主管可立刻继续方向键/回车。
      if (e.detail > 0) table?.focus();
    });
  });
  els.statusSeg.querySelectorAll('button').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      state.filter.status = btn.dataset.status;
      void applyFilter('status-click');
      if (e.detail > 0) table?.focus();
    });
  });
  els.qInput.addEventListener('input', () => {
    clearTimeout(qDebounce);
    qDebounce = setTimeout(() => {
      state.filter.q = els.qInput.value.trim();
      void applyFilter('search-debounce');
    }, 160);
  });
  els.qInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      clearTimeout(qDebounce);
      state.filter.q = els.qInput.value.trim();
      void applyFilter('search-enter');
    }
  });
  els.qClear.addEventListener('click', () => {
    els.qInput.value = '';
    state.filter.q = '';
    void applyFilter('search-clear');
    els.qInput.focus();
  });
  els.jumpBtn.addEventListener('click', jumpToRowInput);
  els.jumpInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') void jumpToRowInput();
  });
  els.refreshBtn.addEventListener('click', async () => {
    cache.clear();
    state.version = null;
    await applyFilter('refresh');
    table?.focus();
  });

  // 全局快捷键：0=全部温区，1/2/3=冻/藏/气（输入框内不拦截）。
  document.addEventListener('keydown', (e) => {
    const tag = (e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.target.isContentEditable) return;
    const map = { '0': 'all', '1': 'frozen', '2': 'chilled', '3': 'ca' };
    if (map[e.key]) {
      state.filter.zone = map[e.key];
      syncControls();
      void applyFilter(`hotkey-${e.key}`);
      table?.focus();
      e.preventDefault();
    }
  });
}

// 查证脚本钩子
window.__ledgerDebug = {
  ready: () => !!window.__LEDGER_READY__,
  state() {
    const sel = table ? table.getSelected() : 0;
    const row = table ? table.getRowAt(sel) : null;
    return {
      ready: !!window.__LEDGER_READY__,
      version: state.version,
      total: state.total,
      filter: { ...state.filter },
      selectedIndex: sel,
      selectedBatch: row?.batchNo ?? null,
      selectedZone: row?.zoneId ?? null,
      selectedOpStatus: row?.opStatus ?? null,
      mountedRows: table ? table.getMountedCount() : 0,
      mountedIndices: table ? table.getMountedIndices() : [],
      mountedZones: table
        ? [...new Set(table.getMountedIndices().map((i) => table.getRowAt(i)?.zoneId).filter(Boolean))]
        : [],
      rect: table ? table.selectedRect() : null,
      cache: cache.stats(),
      gateSeq: gate.seq,
      perfCount: perf.length,
    };
  },
  async switchZone(z) {
    state.filter.zone = z;
    syncControls();
    await applyFilter('debug-zone');
  },
  async switchFilter(patch) {
    Object.assign(state.filter, patch);
    syncControls();
    await applyFilter('debug-filter');
  },
  async jumpToRow(n) {
    const t0 = performance.now();
    await table.jumpTo(Number(n) - 1);
    recordPerf('jump', performance.now() - t0, { row: n });
    return table.selectedRect();
  },
  async settle(ms = 50) {
    await new Promise((r) => setTimeout(r, ms));
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  },
  clearPerf() {
    perf.length = 0;
  },
  perf: () => perf.slice(),
  focusTable() {
    table?.focus();
  },
  // 不依赖网络的闸门竞态探针：模拟两代查询乱序落地，验证序号守卫只放行最新一代。
  raceProbe() {
    const g = new QueryGate();
    const events = [];
    const oldToken = g.next(); // 第 1 代（旧慢查询）
    const newToken = g.next(); // 第 2 代（新筛选），旧 controller 已 abort
    const deliver = (token, label) => {
      if (g.isLatest(token.seq)) events.push(`apply:${label}`);
      else events.push(`drop:${label}`);
    };
    deliver(oldToken, 'frozen-slow'); // 旧回包晚到
    deliver(newToken, 'chilled-fast'); // 新回包先到
    deliver(oldToken, 'frozen-slow-late'); // 旧回包更晚的尾巴
    return { events, currentSeq: g.seq, oldAborted: oldToken.signal.aborted, newAborted: newToken.signal.aborted };
  },
};

async function boot() {
  wireControls();
  // 关键：虚拟滚动组件在进入明细表后才动态引入（首页不加载该 chunk）。
  const { createVirtualTable } = await import('./virtual-table.js');
  table = createVirtualTable(els.mount, {
    columns: COLUMNS,
    rowHeight: 40,
    overscan: 6,
    ariaLabel: '冷链批次明细虚拟表（方向键巡航，回车签发）',
    getRow: rowAt,
    loadRange,
    onSelect: (i, row) => {
      if (!row) {
        els.sbSelected.textContent = `第 ${i + 1} 行 · 窗口加载中…`;
        return;
      }
      els.sbSelected.innerHTML = `第 <b>${i + 1}</b> 行 · <span class="sb-batch">${row.batchNo}</span> · ${ZONE_NAME[row.zoneId]} · ${STATUS_LABEL[row.opStatus]}`;
    },
    onActivate: (_i, row) => openApproval(row),
    onTiming: (kind, ms) => recordPerf(kind, ms),
  });
  await applyFilter('boot');
  table.focus();
}

boot().catch((err) => {
  els.loading.hidden = false;
  els.loading.textContent = `台账初始化失败：${err.message}`;
  console.error(err);
});
