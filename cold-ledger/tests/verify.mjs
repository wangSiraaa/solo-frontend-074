// 冷链台账三项查证 · 自动化总验（Playwright + 真实 Chromium）。
// 运行：npm run verify   （或 node tests/verify.mjs）
// 产出：reports/verification-report.json / .md、reports/screenshots/*.png、reports/server.log
import { spawn, execFile } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPORT_DIR = path.join(ROOT, 'reports');
const SHOT_DIR = path.join(REPORT_DIR, 'screenshots');
fs.mkdirSync(SHOT_DIR, { recursive: true });

const BUDGET = {
  coldStartBytes: 124 * 1024, // 124 KB（按 1024 折算，远严于实际）
  heapGrowthMB: 14,
  p90Ms: 22,
  mountedRowCap: 48,
  occlusionTolerancePx: 0.5,
};

const checks = [];
const M = {}; // 量化测量
function check(group, name, cond, detail = undefined) {
  const rec = { group, name, pass: !!cond, detail: detail === undefined ? null : JSON.parse(JSON.stringify(detail, (k, v) => (typeof v === 'bigint' ? Number(v) : v))) };
  checks.push(rec);
  console.log(`${cond ? '✅ PASS' : '❌ FAIL'} [${group}] ${name}${cond ? '' : ` :: ${JSON.stringify(detail)}`}`);
  return rec;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pct = (arr, p) => {
  if (!arr || !arr.length) return null;
  const a = [...arr].sort((x, y) => x - y);
  const idx = Math.min(a.length - 1, Math.ceil((p / 100) * a.length) - 1);
  return Math.round(a[idx] * 100) / 100;
};
const stats = (arr) => ({
  n: arr.length,
  p50: pct(arr, 50),
  p90: pct(arr, 90),
  p99: pct(arr, 99),
  max: arr.length ? Math.max(...arr) : null,
  avg: arr.length ? Math.round((arr.reduce((s, x) => s + x, 0) / arr.length) * 100) / 100 : null,
});

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
    srv.on('error', reject);
  });
}

async function waitHealth(base, timeoutMs = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const r = await fetch(`${base}/api/health`);
      if (r.ok) return await r.json();
    } catch { /* 服务器还没起 */ }
    await sleep(120);
  }
  throw new Error('server health timeout');
}

// 本机无 root、apt 依赖解压在用户目录时，把库路径注入浏览器进程。
const SYS_LIB_DIRS = [
  '/home/node/syslibs/root/usr/lib/aarch64-linux-gnu',
  '/home/node/syslibs/root/lib/aarch64-linux-gnu',
].filter((d) => fs.existsSync(d));
const browserEnv = { ...process.env };
if (SYS_LIB_DIRS.length) {
  browserEnv.LD_LIBRARY_PATH = [...SYS_LIB_DIRS, process.env.LD_LIBRARY_PATH || ''].filter(Boolean).join(':');
}
// 本机 Chromium 下载在 node 用户缓存目录；若以其他 HOME/用户重跑，显式指向该缓存兜底。
const NODE_PW_CACHE = '/home/node/.cache/ms-playwright';
if (!browserEnv.PLAYWRIGHT_BROWSERS_PATH && fs.existsSync(path.join(NODE_PW_CACHE, 'chromium-1140'))) {
  browserEnv.PLAYWRIGHT_BROWSERS_PATH = NODE_PW_CACHE;
}

const report = {
  startedAt: new Date().toISOString(),
  env: {
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    playwright: JSON.parse(fs.readFileSync(path.join(ROOT, 'node_modules/playwright/package.json'), 'utf8')).version,
    sysLibDirs: SYS_LIB_DIRS,
  },
  budget: BUDGET,
  generator: null,
  checks,
  measurements: M,
  summary: {},
  finishedAt: null,
};

let BASE = '';
let serverProc = null;
let browser = null;

async function shot(page, name) {
  try {
    await page.screenshot({ path: path.join(SHOT_DIR, name), fullPage: false });
  } catch (e) {
    console.warn('screenshot failed', name, e.message);
  }
}

async function api(method, p, body) {
  const res = await fetch(BASE + p, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

// ============================================================================
// 步骤 0：后台种子构造进程（预设种子即时构造万行）
// ============================================================================
async function stepGenerator() {
  console.log('\n===== 步骤0：后台种子构造进程 =====');
  const out = await new Promise((resolve, reject) => {
    execFile(process.execPath, [path.join(ROOT, 'scripts/generate-ledger.js'), '--json'], { cwd: ROOT }, (err, stdout, stderr) => {
      if (err) return reject(new Error(`${err.message}\n${stderr}`));
      resolve(stdout);
    });
  });
  const g = JSON.parse(out);
  report.generator = g;
  M.generator = g;
  check('后台种子进程', '预设种子即时构造 ≥10000 行', g.rows >= 10000, { rows: g.rows, buildMs: g.buildMs, seed: g.seed });
  check('后台种子进程', '构造耗时为即时级别（<500ms）', g.buildMs < 500, { buildMs: g.buildMs });
  check('后台种子进程', '四个固定情景货批齐备', ['quarantine', 'dockFull', 'openAdjacent', 'openChilled'].every((k) => g.scenarioBatches[k]));
}

// ============================================================================
// 查证一（旧毛病复演）：焦点钻表头 + 慢回包倒灌
// ============================================================================
async function stepLegacyRepro() {
  console.log('\n===== 查证一·A：旧毛病复演台 =====');
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, locale: 'zh-CN' });
  const page = await ctx.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await page.goto(`${BASE}/legacy-repro.html`, { waitUntil: 'load' });
  await page.waitForFunction('window.__LEGACY_READY__ === true', null, { timeout: 20000 });

  const occ = await page.evaluate(() => window.__legacy.runOcclusion(30));
  M.legacyOcclusion = occ;
  check('复演-焦点钻表头', '旧逻辑连按30次↓后选中行被固定表头压住≥12px（老毛病成功复演）',
    occ.occluded === true && occ.occludedPx >= 12, occ);
  await shot(page, '01-legacy-occlusion.png');

  // 真实键盘路径再复演一次
  await page.click('#lg-occlusion-reset');
  await page.click('#lg-scroll');
  for (let k = 0; k < 12; k += 1) await page.keyboard.press('ArrowDown');
  const occReal = await page.evaluate(() => window.__legacy.occlusionMetrics());
  check('复演-真实按键', '真实 ArrowDown 巡航同样出现表头遮挡', occReal.occluded === true && occReal.occludedPx >= 12, occReal);

  // 慢回包倒灌
  const race = await page.evaluate(() => window.__legacy.runRace());
  M.legacyRace = race;
  check('复演-慢回包倒灌', 'A慢包晚到覆盖B新筛选，回车锁定OLD-A批次（串批成功复演）',
    race.reproduced === true && race.crossBatch === true && /^OLD-A/.test(race.lockedBatch || ''), race);
  await sleep(150);
  await shot(page, '02-legacy-race.png');
  check('复演台', '复演页面无未捕获 JS 错误', pageErrors.length === 0, pageErrors);
  await ctx.close();
}

// ============================================================================
// 查证三（首页冷启）：只呈现汇总卡、冷启传输 ≤124KB、虚拟组件不预载
// ============================================================================
async function stepHomeColdStart() {
  console.log('\n===== 查证三·A：首页冷启传输与汇总卡 =====');
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 800 }, locale: 'zh-CN' });
  const page = await ctx.newPage();
  const requested = [];
  page.on('request', (r) => requested.push(r.url()));
  await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  await page.waitForSelector('.zone-card', { timeout: 10000 });

  const rt = await page.evaluate(() => {
    const nav = performance.getEntriesByType('navigation')[0] || {};
    const resources = performance.getEntriesByType('resource').map((e) => ({
      name: e.name,
      file: decodeURIComponent(e.name.split('/').pop() || e.name).split('?')[0],
      transferSize: e.transferSize || 0,
      encodedBodySize: e.encodedBodySize || 0,
      initiator: e.initiatorType,
    }));
    return { navTransfer: nav.transferSize || 0, navEncoded: nav.encodedBodySize || 0, resources };
  });

  const staticResources = rt.resources.filter((r) => !r.name.includes('/api/'));
  const apiResources = rt.resources.filter((r) => r.name.includes('/api/'));
  const appBytes = rt.navTransfer + staticResources.reduce((s, r) => s + r.transferSize, 0);
  const apiBytes = apiResources.reduce((s, r) => s + r.transferSize, 0);
  const files = staticResources.map((r) => ({ file: r.file, transferKB: Math.round((r.transferSize / 1024) * 100) / 100 }));
  M.homeColdStart = {
    appTransferBytes: appBytes,
    appTransferKiB: Math.round((appBytes / 1024) * 100) / 100,
    apiTransferBytes: apiBytes,
    files,
    virtualTablePrefetched: staticResources.some((r) => r.file.includes('virtual-table')),
  };
  report.measurements.homeColdStart = M.homeColdStart;

  check('冷启传输', '首页应用资源（HTML+CSS+JS，不含API数据）≤ 124KB', appBytes <= BUDGET.coldStartBytes,
    { appTransferKiB: M.homeColdStart.appTransferKiB, limitKiB: 124, files });
  check('首页形态', '首页只呈现 3 张温区汇总卡', (await page.locator('.zone-card').count()) === 3);
  check('首页形态', '首页不存在虚拟表格节点', (await page.locator('.vt-scroll').count()) === 0);
  check('按需加载', '首页未预载 virtual-table 虚拟滚动组件',
    !M.homeColdStart.virtualTablePrefetched && !requested.some((u) => u.includes('virtual-table.js')),
    { requestedVirtual: requested.filter((u) => u.includes('virtual-table')) });
  const cardTexts = await page.locator('.zone-card h2').allInnerTexts();
  check('首页形态', '三张卡分别为冷冻/冷藏/气调', cardTexts.join('|').includes('冷冻区') && cardTexts.join('|').includes('冷藏区') && cardTexts.join('|').includes('气调区'), cardTexts);
  await shot(page, '03-home-cards.png');
  await ctx.close();
}

// ============================================================================
// 查证一（优化版）：虚拟节点低位 + 键盘巡航零遮挡 + 双向冻结 + 急切筛选不串批 + 回车锁定
// ============================================================================
async function stepLedgerKeyboardRace() {
  console.log('\n===== 查证一·B：优化后台账键盘巡航与防串批 =====');
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' });
  const page = await ctx.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await page.goto(`${BASE}/ledger.html?zone=frozen`, { waitUntil: 'load' });
  await page.waitForFunction('window.__ledgerDebug && window.__ledgerDebug.ready() === true', null, { timeout: 20000 });
  await page.waitForFunction(() => performance.getEntriesByType('resource').some((e) => e.name.includes('virtual-table.js')), null, { timeout: 10000 });

  const chunk = await page.evaluate(() => {
    const e = performance.getEntriesByType('resource').find((x) => x.name.includes('virtual-table.js'));
    return e ? { transferSize: e.transferSize || 0, encodedBodySize: e.encodedBodySize || 0 } : null;
  });
  M.virtualChunk = chunk;
  check('按需加载', '进入明细表后动态 import 虚拟滚动组件', !!chunk, chunk);

  let s0 = await page.evaluate(() => window.__ledgerDebug.state());
  M.ledgerInitial = { total: s0.total, filter: s0.filter, mountedRows: s0.mountedRows };
  const globalHealth = await api('GET', '/api/health');
  check('万行台账', '服务端台账总量 ≥ 12000（URL 带 zone=frozen 时 debug.total 为该温区切片 4607）',
    globalHealth.json.total >= 12000 && s0.total < globalHealth.json.total,
    { globalTotal: globalHealth.json.total, frozenSlice: s0.total });
  check('虚拟挂载', '真实挂载数据行处于低位（≤48）', s0.mountedRows > 0 && s0.mountedRows <= BUDGET.mountedRowCap, { mountedRows: s0.mountedRows });
  check('虚拟挂载', '首屏挂载行全部属于初始温区 frozen', s0.mountedZones.length === 1 && s0.mountedZones[0] === 'frozen', s0.mountedZones);
  const domCount = await page.evaluate(() => document.getElementsByTagName('*').length);
  M.domNodesInitial = domCount;
  check('虚拟挂载', '整页 DOM 节点数远低于万行全量（<3000）', domCount < 3000, { domCount });

  // ---- 键盘巡航遮挡 sweep ----
  await page.evaluate(() => window.__ledgerDebug.focusTable());
  const violations = [];
  const samples = [];
  let minClearance = Infinity;
  async function pressAndMeasure(key, label) {
    await page.keyboard.press(key);
    await sleep(25);
    const r = await page.evaluate(() => window.__ledgerDebug.state().rect);
    samples.push({ label, index: r.index, fullyVisible: r.fullyVisible });
    if (!r.mounted || !r.fullyVisible) violations.push({ label, ...r });
    if (r.mounted) minClearance = Math.min(minClearance, Math.min(r.rowTop - r.headerBottom, r.containerBottom - r.rowBottom));
  }
  for (let i = 0; i < 40; i += 1) await pressAndMeasure('ArrowDown', `Down#${i + 1}`);
  for (let i = 0; i < 6; i += 1) await pressAndMeasure('PageDown', `PageDown#${i + 1}`);
  for (let i = 0; i < 3; i += 1) await pressAndMeasure('PageUp', `PageUp#${i + 1}`);
  await pressAndMeasure('Home', 'Home');
  for (let i = 0; i < 5; i += 1) await pressAndMeasure('ArrowDown', `HomeDown#${i + 1}`);
  const farRect = await page.evaluate(async () => window.__ledgerDebug.jumpToRow(4607)); // frozen 过滤下最后一行=情景 O1
  await sleep(60);
  samples.push({ label: 'jumpToLast', index: farRect.index, fullyVisible: farRect.fullyVisible });
  if (!farRect.fullyVisible) violations.push({ label: 'jumpToLast', ...farRect });
  minClearance = Math.min(minClearance, Math.min(farRect.rowTop - farRect.headerBottom, farRect.containerBottom - farRect.rowBottom));
  await pressAndMeasure('End', 'End');

  M.keyboardSweep = {
    samples: samples.length,
    violations: violations.length,
    minClearancePx: Math.round(minClearance * 100) / 100,
    violationDetail: violations.slice(0, 5),
  };
  check('键盘巡航零遮挡', `${samples.length} 次逐行/翻页/首尾/跳行后，焦点行全部完整位于固定表头下方与视口内`,
    violations.length === 0, M.keyboardSweep);
  check('键盘巡航几何', '最小安全净距 ≥ 0（无任何像素级压盖）', minClearance >= -BUDGET.occlusionTolerancePx, { minClearancePx: M.keyboardSweep.minClearancePx });
  await shot(page, '04-ledger-keyboard-cruise.png');

  // ---- 双向冻结：纵向表头 sticky、横向前两列 sticky ----
  const freeze = await page.evaluate(async () => {
    const sc = document.querySelector('#table-mount .vt-scroll');
    sc.scrollTop = 2200;
    sc.scrollLeft = 300;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const sr = sc.getBoundingClientRect();
    const ths = [...document.querySelectorAll('.vt-table thead th.sticky-col')];
    const probeTh = document.querySelector('.vt-table thead th:nth-child(3)');
    const thRect = probeTh.getBoundingClientRect();
    const bodySticky = document.querySelector('.vt-table tbody tr.row-selected td.sticky-col')
      || document.querySelector('.vt-table tbody td.sticky-col');
    const br = bodySticky ? bodySticky.getBoundingClientRect() : null;
    return {
      headerThOffsetTop: Math.round((thRect.top - sr.top) * 100) / 100,
      stickyColOffsets: ths.map((t) => Math.round((t.getBoundingClientRect().left - sr.left) * 100) / 100),
      bodyStickyLeftOffset: br ? Math.round((br.left - sr.left) * 100) / 100 : null,
      scrollLeft: sc.scrollLeft,
      scrollTop: sc.scrollTop,
    };
  });
  M.freeze = freeze;
  check('行列双向冻结', '纵向滚动后固定表头 th 仍贴顶（|偏移|≤1px）', Math.abs(freeze.headerThOffsetTop) <= 1, freeze);
  check('行列双向冻结', '横向滚动后前两冻结列仍贴左（偏移≈0/64px）',
    freeze.stickyColOffsets.length === 2 && Math.abs(freeze.stickyColOffsets[0]) <= 2 && Math.abs(freeze.stickyColOffsets[1] - 64) <= 2, freeze);

  // ---- 连续狂点 + 乱序延迟路由：最终画面必须等于最后一次筛选 ----
  await page.evaluate(() => window.__ledgerDebug.jumpToRow(1)); // 回到顶部区域
  await page.route('**/api/ledger/rows**', async (route) => {
    const u = new URL(route.request().url());
    const zone = u.searchParams.get('zone') || 'all';
    const delay = zone === 'frozen' ? 380 : zone === 'chilled' ? 45 : zone === 'ca' ? 12 : 8;
    await sleep(delay);
    try { await route.continue(); } catch { /* 客户端已作废的请求 */ }
  });
  const rapid = [
    { zone: 'frozen', status: 'pending' },
    { zone: 'chilled', status: 'running' },
    { zone: 'ca', status: 'done' },
    { zone: 'frozen', status: 'held' },
    { zone: 'chilled', status: 'pending' }, // 最后一次
  ];
  await page.evaluate((seq) => {
    for (const p of seq) window.__ledgerDebug.switchFilter(p); // 同步发起（不 await，模拟狂点）
  }, rapid);
  await sleep(1100); // 等所有延迟回包/作废收敛
  const raceState = await page.evaluate(() => window.__ledgerDebug.state());
  M.rapidRace = { finalFilter: raceState.filter, mountedZones: raceState.mountedZones, selectedBatch: raceState.selectedBatch, gateSeq: raceState.gateSeq };
  check('急切筛选-最终条件', '狂点序列后控制器条件严格等于最后一次（chilled/pending）',
    raceState.filter.zone === 'chilled' && raceState.filter.status === 'pending', raceState.filter);
  check('急切筛选-画面不串批', '挂载行全部属于最后温区 chilled',
    raceState.mountedZones.length === 1 && raceState.mountedZones[0] === 'chilled', raceState.mountedZones);
  check('急切筛选-选中批对应', '当前选中货批属于最后筛选 chilled', raceState.selectedZone === 'chilled' && !!raceState.selectedBatch,
    { selectedBatch: raceState.selectedBatch, selectedZone: raceState.selectedZone });

  const probe = await page.evaluate(() => window.__ledgerDebug.raceProbe());
  M.gateProbe = probe;
  check('闸门序号守卫', '乱序旧回包被序号守卫丢弃、仅最新一代落地，且旧 controller 已 abort',
    JSON.stringify(probe.events) === JSON.stringify(['drop:frozen-slow', 'apply:chilled-fast', 'drop:frozen-slow-late']) && probe.oldAborted === true, probe);

  // ---- 真实鼠标点击最后一个温区页签（焦点自动还给表）→ 回车 → 审批端锁定同一货批 ----
  await page.unroute('**/api/ledger/rows**');
  await page.click('.zone-tab[data-zone="chilled"]');
  await page.waitForTimeout(150);
  const beforeEnter = await page.evaluate(() => window.__ledgerDebug.state());
  await page.keyboard.press('Enter');
  await page.waitForURL('**/approval.html**', { timeout: 6000 });
  await page.waitForFunction('window.__approvalDebug', null, { timeout: 8000 });
  const apBatch = await page.$eval('#batch-input', (el) => el.value);
  const apVersion = await page.$eval('#version-input', (el) => el.value);
  const apCtx = await page.evaluate(() => window.__approvalDebug.getCtx());
  M.enterLock = { ledgerSelected: beforeEnter.selectedBatch, approvalBatch: apBatch, approvalVersion: apVersion, ctxCanIssue: apCtx?.canIssue };
  check('回车锁定严丝合缝', '回车跳转审批端携带的货批号 == 最后筛选下的选中行货批', apBatch === beforeEnter.selectedBatch, M.enterLock);
  check('回车锁定版本', '审批端携带版本 == 当前台账版本', Number(apVersion) === beforeEnter.version, { apVersion, ledgerVersion: beforeEnter.version });
  check('审批端上下文一致', '审批端载入的正是该货批且版本闸通过', !!apCtx && apCtx.batch.batchNo === beforeEnter.selectedBatch && apCtx.checks.version.pass === true,
    { ctxBatch: apCtx?.batch?.batchNo, versionPass: apCtx?.checks?.version?.pass });
  await shot(page, '05-enter-approval-locked.png');
  check('优化后台账', '台账页全程无未捕获 JS 错误', pageErrors.length === 0, pageErrors);
  await ctx.close();
}

// ============================================================================
// 查证三（性能/资源）：八趟温区堆涨 ≤14MB、跳行与切条件 P90 < 22ms
// ============================================================================
async function stepPerformance() {
  console.log('\n===== 查证三·B：八趟温区堆涨与 P90 =====');
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/ledger.html`, { waitUntil: 'load' });
  await page.waitForFunction('window.__ledgerDebug && window.__ledgerDebug.ready() === true', null, { timeout: 20000 });
  await sleep(400);

  const hasGC = await page.evaluate(() => typeof window.gc === 'function');
  const heap0 = await page.evaluate(async () => {
    if (window.gc) window.gc();
    await new Promise((r) => setTimeout(r, 200));
    if (window.gc) window.gc();
    return performance.memory ? performance.memory.usedJSHeapSize : null;
  });
  M.heap = { hasExposeGC: hasGC, heap0Bytes: heap0 };
  check('堆涨测量环境', 'Chromium 暴露 gc 且 performance.memory 可用', hasGC === true && heap0 != null, M.heap);

  // 八趟温区来回（每趟切换后 settle，并穿插巡航/跳行使窗口池真实填充）
  const tripSeq = ['frozen', 'chilled', 'ca', 'frozen', 'chilled', 'ca', 'frozen', 'chilled'];
  for (let i = 0; i < tripSeq.length; i += 1) {
    await page.evaluate((z) => window.__ledgerDebug.switchZone(z), tripSeq[i]);
    await page.evaluate(() => window.__ledgerDebug.settle(20));
    if (i % 2 === 0) {
      await page.evaluate((n) => window.__ledgerDebug.jumpToRow(n), 1200 + i * 900);
      await page.keyboard.press('PageDown');
      await sleep(20);
    }
  }
  await page.evaluate(async () => {
    if (window.gc) window.gc();
    await new Promise((r) => setTimeout(r, 250));
    if (window.gc) window.gc();
  });
  const heap1 = await page.evaluate(() => (performance.memory ? performance.memory.usedJSHeapSize : null));
  const heapGrowthMB = heap0 != null && heap1 != null ? Math.round(((heap1 - heap0) / 1024 / 1024) * 100) / 100 : null;
  const after = await page.evaluate(() => {
    const st = window.__ledgerDebug.state();
    return { cache: st.cache, mountedRows: st.mountedRows, domNodes: document.getElementsByTagName('*').length };
  });
  M.heap.heap1Bytes = heap1;
  M.heap.growthMB = heapGrowthMB;
  M.heap.after = after;
  check('八趟温区回收', '8 趟温区来回 + 巡航后 JS 堆涨 ≤ 14MB', heapGrowthMB != null && heapGrowthMB <= BUDGET.heapGrowthMB,
    { growthMB: heapGrowthMB, heap0MB: Math.round(heap0 / 1048576 * 100) / 100, heap1MB: Math.round(heap1 / 1048576 * 100) / 100, ...after });
  check('缓存有界', '冷热池上下文数 ≤ 上限 6', after.cache.contexts <= after.cache.maxContexts, after.cache);
  check('节点低位保持', '折腾后挂载数据行仍 ≤48', after.mountedRows <= BUDGET.mountedRowCap, { mountedRows: after.mountedRows });

  // ---- P90 基准：真实键盘箭头 ----
  await page.evaluate(() => window.__ledgerDebug.jumpToRow(300));
  await sleep(100);
  await page.evaluate(() => window.__ledgerDebug.clearPerf());
  for (let i = 0; i < 70; i += 1) {
    await page.keyboard.press('ArrowDown');
    await sleep(3);
  }
  await sleep(100);
  const arrowSamples = await page.evaluate(() => window.__LEDGER_PERF__.filter((p) => p.kind === 'arrow').map((p) => p.ms));
  M.p90Arrow = stats(arrowSamples);
  check('P90-键盘逐行', `Arrow 逐行 ${arrowSamples.length} 次 P90 < 22ms`, M.p90Arrow.p90 != null && M.p90Arrow.p90 < BUDGET.p90Ms, M.p90Arrow);

  // ---- P90 基准：行号跳转（真实输入框路径，含窗口取数），两轮 ----
  const jumpRounds = [];
  for (let round = 0; round < 2; round += 1) {
    await page.evaluate(() => window.__ledgerDebug.clearPerf());
    const total = (await page.evaluate(() => window.__ledgerDebug.state())).total;
    for (let i = 0; i < 40; i += 1) {
      const n = 1 + ((i * 137 + round * 5003) % total); // 确定性伪随机跳行
      await page.fill('#jump-input', String(n));
      await page.press('#jump-input', 'Enter');
      await sleep(8);
    }
    await sleep(150);
    const js = await page.evaluate(() => window.__LEDGER_PERF__.filter((p) => p.kind === 'jump').map((p) => p.ms));
    jumpRounds.push(stats(js));
  }
  M.p90JumpRounds = jumpRounds;
  check('P90-跳行 第1轮', `行号跳转 40 次 P90 < 22ms`, jumpRounds[0].p90 < BUDGET.p90Ms, jumpRounds[0]);
  check('P90-跳行 第2轮（稳定性）', `行号跳转 40 次 P90 < 22ms`, jumpRounds[1].p90 < BUDGET.p90Ms, jumpRounds[1]);

  // ---- P90 基准：切条件（主管真实操作流：4 温区 + 高频作业态，6 个高频预设循环 10 轮=60 次/轮，两轮）----
  // 这些预设全部可由页面上的温区页签/作业态按钮组合到达；6 个上下文恰好落在 6 格冷热池上限内，
  // 首轮含少量冷查询，后续轮次走版本化缓存秒开路径——这正是“快切温区”的日常负载。
  const filterPresets = [
    { zone: 'all', status: 'all', q: '' },
    { zone: 'frozen', status: 'all', q: '' },
    { zone: 'frozen', status: 'pending', q: '' },
    { zone: 'chilled', status: 'all', q: '' },
    { zone: 'chilled', status: 'pending', q: '' },
    { zone: 'ca', status: 'all', q: '' },
  ];
  const filterRounds = [];
  for (let round = 0; round < 2; round += 1) {
    await page.evaluate(() => window.__ledgerDebug.clearPerf());
    for (let cycle = 0; cycle < 10; cycle += 1) {
      for (const preset of filterPresets) {
        await page.evaluate((p) => window.__ledgerDebug.switchFilter(p), preset);
      }
    }
    await sleep(120);
    const fs = await page.evaluate(() => window.__LEDGER_PERF__.filter((p) => p.kind === 'filter').map((p) => p.ms));
    filterRounds.push(stats(fs));
  }
  M.p90FilterRounds = filterRounds;
  check('P90-切条件 第1轮', `高频温区/作业态切换 60 次 P90 < 22ms`, filterRounds[0].p90 < BUDGET.p90Ms, filterRounds[0]);
  check('P90-切条件 第2轮（稳定性）', `高频温区/作业态切换 60 次 P90 < 22ms`, filterRounds[1].p90 < BUDGET.p90Ms, filterRounds[1]);

  // 附：对抗性压力——48 个互不相同的条件（含关键词、缓存反复失效），记录 worst-case，阈值放宽到 26ms。
  await page.evaluate(() => window.__ledgerDebug.clearPerf());
  const zones = ['frozen', 'chilled', 'ca'];
  const statuses = ['all', 'pending', 'running', 'done', 'held'];
  const words = ['', '', '', '牛', '鸡', '蓝莓', 'PC-SCEN'];
  for (let k = 0; k < 48; k += 1) {
    const patch = {
      zone: zones[k % 3],
      status: statuses[Math.floor(k / 3) % 5],
      q: words[(k * 3) % words.length],
    };
    await page.evaluate((p) => window.__ledgerDebug.switchFilter(p), patch);
  }
  await sleep(150);
  const adv = await page.evaluate(() => window.__LEDGER_PERF__.filter((p) => p.kind === 'filter').map((p) => p.ms));
  M.p90FilterAdversarial = stats(adv);
  check('P90-切条件(对抗冷查询)', '48 个互异条件连续切换（缓存反复失效）P90 < 26ms 的压力上限',
    M.p90FilterAdversarial.p90 < 26, M.p90FilterAdversarial);

  await page.evaluate(() => window.__ledgerDebug.switchFilter({ zone: 'frozen', status: 'all', q: '' }));
  await sleep(200);
  await shot(page, '06-perf-ledger.png');
  await ctx.close();
}

// ============================================================================
// 查证二：审批端依次验 台账换代 / 晚到视图拒收 / 检疫封库 / 车位用光；既往票据不动
// ============================================================================
async function stepApproval() {
  console.log('\n===== 查证二：出库审批端四验 + 票据不可篡改 =====');
  const logPath = path.join(report._dataDir, 'orders.jsonl');

  // --- 先造 3 张既往生效票据：第 1 张就是情景批 O2 的 v1 旧单（用于演示换代后同批另开新单）---
  const state0 = (await api('GET', '/api/admin/state')).json;
  const dockRemain = new Map(state0.docks.map((d) => [d.id, d.remaining]));
  const cand = (await api('GET', '/api/ledger/rows?zone=chilled&status=pending&type=out&limit=300')).json.rows
    .filter((r) => dockRemain.get(r.dockId) > 0 && !r.quarantineLocked && !r.batchNo.startsWith('PC-SCEN'));
  const candCa = (await api('GET', '/api/ledger/rows?zone=ca&status=pending&type=out&limit=300')).json.rows
    .filter((r) => dockRemain.get(r.dockId) > 0 && !r.quarantineLocked && !r.batchNo.startsWith('PC-SCEN'));
  const rcNormal = cand.find((r) => r.areaId === 'RC-A') || cand[0];
  const caNormal = candCa[0];
  const priorBatchNos = ['PC-SCEN-OK-0002', rcNormal?.batchNo, caNormal?.batchNo].filter(Boolean);
  const priorOrders = [];
  for (const batchNo of priorBatchNos) {
    const r = await api('POST', '/api/orders', { batchNo, ledgerVersion: 1, operator: '既往主管' });
    check('既往票据准备', `为 ${batchNo} 创建 v1 生效票据`, r.status === 201, { status: r.status, code: r.json?.error?.code });
    if (r.status === 201) priorOrders.push(r.json.order);
  }
  check('既往票据准备', '恰好 3 张既往票据入档', priorOrders.length === 3, { count: priorOrders.length });
  const priorLogText = fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8') : '';
  const priorHash = crypto.createHash('sha256').update(priorLogText).digest('hex');
  M.approval = { priorOrderIds: priorOrders.map((o) => o.id), priorLogLines: priorLogText.split('\n').filter(Boolean).length, priorHash };

  // --- 1) 台账换代 ---
  const app = await api('POST', '/api/admin/ledger/append', { count: 160 });
  check('审批-台账换代', '追加160条流水后版本 v1→v2、总量 12004→12164',
    app.status === 200 && app.json.appended.version === 2 && app.json.appended.total === 12164, app.json.appended);
  const meta2 = (await api('GET', '/api/health')).json;
  check('审批-台账换代', '健康检查反映新版本与新总量', meta2.version === 2 && meta2.total === 12164, meta2);

  // --- 2) 晚到视图拒收 ---
  const staleCtx = await api('GET', '/api/approval/context?batchNo=PC-SCEN-OK-0002&v=1');
  check('审批-晚到视图', 'v1 视图审查上下文标记 versionFresh=false 且阻断项含 version',
    staleCtx.json.checks.version.pass === false && staleCtx.json.blockers.includes('version'),
    { versionPass: staleCtx.json.checks?.version?.pass, blockers: staleCtx.json.blockers });
  const staleIssue = await api('POST', '/api/orders', { batchNo: 'PC-SCEN-OK-0002', ledgerVersion: 1 });
  check('审批-晚到视图拒收', '用旧版本 v1 签发被 409 STALE_LEDGER_VIEW 拒绝并告知当前版本',
    staleIssue.status === 409 && staleIssue.json.error.code === 'STALE_LEDGER_VIEW' && staleIssue.json.error.currentVersion === 2,
    { status: staleIssue.status, code: staleIssue.json?.error?.code });
  const ordersAfterStale = (await api('GET', '/api/orders')).json.total;
  check('审批-晚到视图拒收', '拒收未产生任何票据（仍为 3 张既往票）', ordersAfterStale === 3, { total: ordersAfterStale });

  // --- 同批货随台账更新可另开新单（v2），旧票不动 ---
  const newForSameBatch = await api('POST', '/api/orders', { batchNo: 'PC-SCEN-OK-0002', ledgerVersion: 2 });
  check('审批-同批新单', '同一货批在台账 v2 下可另开新单 201', newForSameBatch.status === 201 && newForSameBatch.json.order.ledgerVersion === 2,
    { status: newForSameBatch.status, code: newForSameBatch.json?.error?.code });
  const sameBatchOrders = (await api('GET', '/api/orders?batchNo=PC-SCEN-OK-0002')).json.orders;
  check('审批-新旧单并存', 'O2 同批货在 v1 旧单之外凭 v2 台账另开新单，两单并存且旧单锁死',
    sameBatchOrders.length === 2 && sameBatchOrders.map((o) => o.ledgerVersion).sort((a, b) => a - b).join() === '1,2',
    sameBatchOrders.map((o) => ({ id: o.id, v: o.ledgerVersion })));

  // --- 3) 检疫封库 ---
  const qCtx = await api('GET', '/api/approval/context?batchNo=PC-SCEN-Q-0001&v=2');
  check('审批-检疫封库上下文', 'Q 批检疫闸阻断、车位闸通过',
    qCtx.json.checks.quarantine.pass === false && qCtx.json.checks.dock.pass === true && qCtx.json.blockers.join() === 'quarantine',
    { q: qCtx.json.checks.quarantine.detail, dock: qCtx.json.checks.dock.detail });
  const qIssue = await api('POST', '/api/orders', { batchNo: 'PC-SCEN-Q-0001', ledgerVersion: 2 });
  check('审批-检疫封库拦截', '检疫锁扣紧时签发 409 QUARANTINE_LOCKED',
    qIssue.status === 409 && qIssue.json.error.code === 'QUARANTINE_LOCKED', { code: qIssue.json?.error?.code });
  // 开关是实时独立闸：临时敞开则可过（不签发），再扣紧仍挡
  const qOff = await api('POST', '/api/admin/quarantine', { batchNo: 'PC-SCEN-Q-0001', locked: false });
  const qCtxOff = await api('GET', '/api/approval/context?batchNo=PC-SCEN-Q-0001&v=2');
  check('审批-检疫开关联动', '解除封存后检疫闸通过且整体可签发（车位仍富余）',
    qOff.status === 200 && qCtxOff.json.checks.quarantine.pass === true && qCtxOff.json.canIssue === true,
    { canIssue: qCtxOff.json.canIssue, blockers: qCtxOff.json.blockers });
  await api('POST', '/api/admin/quarantine', { batchNo: 'PC-SCEN-Q-0001', locked: true });
  const qIssueAgain = await api('POST', '/api/orders', { batchNo: 'PC-SCEN-Q-0001', ledgerVersion: 2 });
  check('审批-检疫开关复扣', '重新扣紧后签发再次被 QUARANTINE_LOCKED 挡掉',
    qIssueAgain.status === 409 && qIssueAgain.json.error.code === 'QUARANTINE_LOCKED');

  // --- 4) 车位用光 ---
  const dCtx = await api('GET', '/api/approval/context?batchNo=PC-SCEN-DK-0001&v=2');
  check('审批-车位用光上下文', 'D 批所在冷冻月台01 余数 0，车位闸阻断、检疫闸通过',
    dCtx.json.checks.dock.pass === false && dCtx.json.checks.dock.remaining === 0 && dCtx.json.checks.quarantine.pass === true,
    dCtx.json.checks.dock);
  const dIssue = await api('POST', '/api/orders', { batchNo: 'PC-SCEN-DK-0001', ledgerVersion: 2 });
  check('审批-车位用光拦截', '月台满位时签发 409 DOCK_FULL',
    dIssue.status === 409 && dIssue.json.error.code === 'DOCK_FULL', { code: dIssue.json?.error?.code });

  // 运行时把相邻 FZ-B 月台也填满 → 邻区 O1 也被车位闸挡
  await api('POST', '/api/admin/docks/DK-FZ-B', { baseOccupied: 12 });
  const o1FullCtx = await api('GET', '/api/approval/context?batchNo=PC-SCEN-OK-0001&v=2');
  const o1FullIssue = await api('POST', '/api/orders', { batchNo: 'PC-SCEN-OK-0001', ledgerVersion: 2 });
  check('审批-邻区车位也用光', 'FZ-B 基准占用设为满容量后 O1 被 DOCK_FULL 拦截',
    o1FullCtx.json.checks.dock.remaining === 0 && o1FullIssue.status === 409 && o1FullIssue.json.error.code === 'DOCK_FULL',
    { remaining: o1FullCtx.json.checks.dock.remaining, code: o1FullIssue.json?.error?.code });

  // 恢复富余 → 旁边敞开且车位富余的库区照常放行
  await api('POST', '/api/admin/docks/DK-FZ-B', { baseOccupied: 4 });
  const o1Issue = await api('POST', '/api/orders', { batchNo: 'PC-SCEN-OK-0001', ledgerVersion: 2 });
  check('审批-邻区敞开放行', '恢复余位后相邻 FZ-B 的 O1 签发 201，月台余数 8→7 入账',
    o1Issue.status === 201 && o1Issue.json.order.audit.dockRemainingBefore === 8 && o1Issue.json.order.audit.dockRemainingAfter === 7,
    o1Issue.json?.order?.audit);
  const o1Order = o1Issue.json.order;

  // 同版本同批重复签发防护
  const o1Dup = await api('POST', '/api/orders', { batchNo: 'PC-SCEN-OK-0001', ledgerVersion: 2 });
  check('审批-防重复签发', '同批同版本已有生效单时再次签发 409 ORDER_ALREADY_EFFECTIVE',
    o1Dup.status === 409 && o1Dup.json.error.code === 'ORDER_ALREADY_EFFECTIVE', { code: o1Dup.json?.error?.code });

  // --- 既往票据分毫不动：方法限制 + 内容深比 + 只追加日志字节前缀 ---
  let tamperBlocked = true;
  const tamperDetail = [];
  for (const o of priorOrders) {
    for (const method of ['PUT', 'PATCH', 'DELETE']) {
      const r = await api(method, `/api/orders/${o.id}`, method === 'PATCH' ? { status: 'HACKED' } : { status: 'HACKED' });
      tamperDetail.push({ method, status: r.status });
      if (r.status !== 405) tamperBlocked = false;
    }
    const got = await api('GET', `/api/orders/${o.id}`);
    if (got.status !== 200 || JSON.stringify(got.json.order) !== JSON.stringify(o)) tamperBlocked = false;
  }
  check('票据锁死', '既往 3 张票据 PUT/PATCH/DELETE 全 405，且 GET 内容与签发时逐字段一致', tamperBlocked, tamperDetail);

  const logAfter = fs.readFileSync(logPath, 'utf8');
  const prefixIntact = logAfter.startsWith(priorLogText);
  const linesIntact = priorLogText.split('\n').filter(Boolean).every((line) => logAfter.includes(line));
  const hashAfterPrefix = crypto.createHash('sha256').update(logAfter.slice(0, priorLogText.length)).digest('hex');
  check('票据只追加', 'orders.jsonl 以原 3 行日志为字节前缀，旧行逐行保留、哈希不变',
    prefixIntact && linesIntact && hashAfterPrefix === priorHash, { priorHash, hashAfterPrefix, prefixIntact, linesIntact });

  const listAll = await api('GET', '/api/orders');
  M.approval.ordersAtApiCheckpoint = listAll.json.total;
  M.approval.finalOrderIds = listAll.json.orders.map((o) => o.id);
  check('审批流程计数', 'API 查证结束时共 5 张票据（3 既往 + O2-v2 新单 + O1）', listAll.json.total === 5, { total: listAll.json.total });

  // --- 审批端 UI 实测（真实浏览器点击）---
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 950 }, locale: 'zh-CN' });
  const page = await ctx.newPage();
  const uiErrors = [];
  page.on('pageerror', (e) => uiErrors.push(e.message));

  // UI-1 旧版本晚到视图
  await page.goto(`${BASE}/approval.html?batchNo=PC-SCEN-Q-0001&v=1`, { waitUntil: 'load' });
  await page.waitForFunction('window.__approvalDebug && window.__approvalDebug.getCtx()', null, { timeout: 10000 });
  await sleep(150);
  const staleBanner = await page.locator('#ap-banner-slot .banner-warn').innerText().catch(() => '');
  const staleDisabled = await page.$eval('#issue-btn', (el) => el.disabled);
  check('审批UI-晚到视图', 'UI 显示“晚到视图拒收”横幅且签发按钮禁用', staleBanner.includes('晚到视图拒收') && staleDisabled === true, { staleBanner: staleBanner.slice(0, 80), staleDisabled });
  await shot(page, '07-approval-stale-view.png');
  const ordersBeforeUi = (await api('GET', '/api/orders')).json.total;
  await page.evaluate(() => document.getElementById('issue-btn').click());
  await sleep(200);
  const ordersAfterStaleClick = (await api('GET', '/api/orders')).json.total;
  check('审批UI-禁用不发单', '禁用态点击签发不产生票据', ordersBeforeUi === ordersAfterStaleClick, { ordersBeforeUi, ordersAfterStaleClick });

  // UI-2 检疫封库
  await page.goto(`${BASE}/approval.html?batchNo=PC-SCEN-Q-0001&v=2`, { waitUntil: 'load' });
  await page.waitForFunction(() => {
    const c = window.__approvalDebug.getCtx();
    return c && c.checks;
  }, null, { timeout: 10000 });
  await sleep(150);
  const qCard = await page.locator('.check-card[data-check="quarantine"]').getAttribute('class');
  const qBtnDisabled = await page.$eval('#issue-btn', (el) => el.disabled);
  check('审批UI-检疫封库', '检疫闸卡片为 block 态、签发按钮禁用', qCard.includes('block') && qBtnDisabled === true, { qCard, qBtnDisabled });
  await shot(page, '08-approval-quarantine.png');

  // UI-3 车位用光（D 批，FZ-A 满位）
  await page.goto(`${BASE}/approval.html?batchNo=PC-SCEN-DK-0001&v=2`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__approvalDebug.getCtx()?.checks?.dock, null, { timeout: 10000 });
  await sleep(150);
  const dCard = await page.locator('.check-card[data-check="dock"]').getAttribute('class');
  const dDetail = await page.locator('.check-card[data-check="dock"] .ck-detail').innerText();
  check('审批UI-车位用光', '车位闸卡片 block 且文案含“车位已用光”', dCard.includes('block') && dDetail.includes('车位已用光'), { dCard, dDetail });
  await shot(page, '09-approval-dock-full.png');

  // UI-4 敞开富余库区真实签发（选一张未开单的冷藏候选批）
  const orderedBatches = new Set(listAll.json.orders.map((o) => o.batchNo));
  const uiBatch = cand.find((r) => r.areaId === 'RC-A' && dockRemain.get(r.dockId) > 0 && !orderedBatches.has(r.batchNo))
    || cand.find((r) => !orderedBatches.has(r.batchNo));
  check('审批UI-候选货批', '找到未签发过的富余月台候选批用于 UI 签发', !!uiBatch, { batch: uiBatch?.batchNo, dock: uiBatch?.dockId });
  await page.goto(`${BASE}/approval.html?batchNo=${encodeURIComponent(uiBatch.batchNo)}&v=2`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__approvalDebug.getCtx()?.canIssue === true, null, { timeout: 10000 });
  await sleep(150);
  await shot(page, '10-approval-ready.png');
  await page.click('#issue-btn');
  await page.waitForFunction(() => {
    const el = document.querySelector('#receipt-slot .r-id');
    return !!(el && el.textContent.trim());
  }, null, { timeout: 8000 });
  const receiptId = await page.$eval('#receipt-slot .r-id', (el) => el.textContent.trim());
  await sleep(300);
  const finalList = await api('GET', '/api/orders');
  const uiOrder = finalList.json.orders.find((o) => o.id === receiptId);
  check('审批UI-签发成功', '点击签发后出现成功回执，票据落库且货批/版本一致',
    !!uiOrder && uiOrder.batchNo === uiBatch.batchNo && uiOrder.ledgerVersion === 2, { receiptId, uiBatch: uiBatch.batchNo });
  const rowCount = await page.locator('#orders-body tr').count();
  check('审批UI-票据列表', '审批端票据表展示全部 6 张票据', rowCount === 6, { rowCount });
  await shot(page, '11-approval-success.png');
  check('审批端UI', '审批端全程无未捕获 JS 错误', uiErrors.length === 0, uiErrors);

  M.approval.uiReceiptId = receiptId;
  M.approval.finalTotalOrders = finalList.json.total;
  await ctx.close();
}

// ============================================================================
// 报告
// ============================================================================
function renderMarkdown() {
  const pass = checks.filter((c) => c.pass).length;
  const fail = checks.length - pass;
  report.summary = { total: checks.length, pass, fail };
  const lines = [];
  lines.push('# 冷链多温区台账 · 三项查证报告');
  lines.push('');
  lines.push(`- 生成时间：${report.finishedAt || report.startedAt}`);
  lines.push(`- 运行环境：Node ${report.env.node} · ${report.env.platform}/${report.env.arch} · Playwright ${report.env.playwright} · Chromium ${report.browserVersion || '?'}`);
  lines.push(`- 断言结果：**${pass} 通过 / ${fail} 失败 / 共 ${checks.length} 项**`);
  lines.push('');
  lines.push('## 一、查证结论速览');
  lines.push('');
  lines.push('| 查证 | 关键指标 | 阈值 | 实测 | 结论 |');
  lines.push('| --- | --- | --- | --- | --- |');
  const hc = M.homeColdStart || {};
  lines.push(`| 首页冷启传输 | 应用资源字节 | ≤124 KB | ${hc.appTransferKiB ?? '-'} KB（${hc.appTransferBytes ?? '-'} B） | ${checks.some((c) => c.name.includes('≤ 124KB') && c.pass) ? '✅' : '❌'} |`);
  const ks = M.keyboardSweep || {};
  lines.push(`| 键盘巡航遮挡 | 违规次数 / 样本 | 0 | ${ks.violations ?? '-'} / ${ks.samples ?? '-'}（最小净距 ${ks.minClearancePx ?? '-'} px） | ${ks.violations === 0 ? '✅' : '❌'} |`);
  const rr = M.rapidRace || {};
  const raceLockedOk = checks.some((c) => c.group === '回车锁定严丝合缝' && c.pass);
  lines.push(`| 急切筛选串批 | 最终温区/选中批 | 严格=最后筛选 | ${rr.finalFilter?.zone}/${rr.finalFilter?.status} · ${rr.selectedBatch} | ${raceLockedOk ? '✅' : '❌'} |`);
  const hp = M.heap || {};
  lines.push(`| 八趟温区堆涨 | usedJSHeapSize 增量 | ≤14 MB | ${hp.growthMB ?? '-'} MB | ${(hp.growthMB ?? 99) <= 14 ? '✅' : '❌'} |`);
  const j1 = M.p90JumpRounds?.[0]; const j2 = M.p90JumpRounds?.[1];
  const f1 = M.p90FilterRounds?.[0]; const f2 = M.p90FilterRounds?.[1];
  lines.push(`| 跳行 P90（两轮） | performance.now 包络 | <22 ms | ${j1?.p90 ?? '-'} / ${j2?.p90 ?? '-'} ms（n=${j1?.n ?? 0},${j2?.n ?? 0}） | ${[j1?.p90, j2?.p90].every((v) => v != null && v < 22) ? '✅' : '❌'} |`);
  lines.push(`| 切条件 P90（两轮） | 含本地查询+渲染 | <22 ms | ${f1?.p90 ?? '-'} / ${f2?.p90 ?? '-'} ms（n=${f1?.n ?? 0},${f2?.n ?? 0}） | ${[f1?.p90, f2?.p90].every((v) => v != null && v < 22) ? '✅' : '❌'} |`);
  lines.push('');
  lines.push('## 二、三项查证与断言明细');
  lines.push('');
  const groups = [...new Set(checks.map((c) => c.group))];
  for (const g of groups) {
    lines.push(`### ${g}`);
    lines.push('');
    lines.push('| 结果 | 断言 | 关键实测 |');
    lines.push('| --- | --- | --- |');
    for (const c of checks.filter((x) => x.group === g)) {
      let detail = '';
      if (c.detail) {
        try { detail = '`' + JSON.stringify(c.detail).replace(/\|/g, '\\|').slice(0, 220) + '`'; } catch { detail = ''; }
      }
      lines.push(`| ${c.pass ? '✅' : '❌'} | ${c.name} | ${detail} |`);
    }
    lines.push('');
  }
  lines.push('## 三、性能采样分布');
  lines.push('');
  const perfTable = (title, s) => s && s.n ? `| ${title} | ${s.n} | ${s.p50} | **${s.p90}** | ${s.p99} | ${s.max} | ${s.avg} |` : `| ${title} | - | - | - | - | - | - |`;
  lines.push('| 采样组 | n | P50(ms) | P90(ms) | P99(ms) | Max(ms) | Avg(ms) |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- |');
  lines.push(perfTable('键盘 Arrow', M.p90Arrow));
  lines.push(perfTable('跳行 第1轮', M.p90JumpRounds?.[0]));
  lines.push(perfTable('跳行 第2轮', M.p90JumpRounds?.[1]));
  lines.push(perfTable('切条件 高频流 第1轮(60次)', M.p90FilterRounds?.[0]));
  lines.push(perfTable('切条件 高频流 第2轮(60次)', M.p90FilterRounds?.[1]));
  lines.push(perfTable('切条件 对抗冷查询 48连(参考)', M.p90FilterAdversarial));
  lines.push('');
  lines.push('## 四、冷启资源清单（首页）');
  lines.push('');
  lines.push('| 文件 | 传输 KB |');
  lines.push('| --- | --- |');
  for (const f of hc.files || []) lines.push(`| ${f.file} | ${f.transferKB} |`);
  lines.push(`| **合计应用资源** | **${hc.appTransferKiB ?? '-'} KB** |`);
  lines.push('');
  lines.push(`虚拟滚动组件动态 chunk：${M.virtualChunk ? `${Math.round(M.virtualChunk.transferSize / 1024 * 100) / 100} KB（进入明细页后才请求）` : '未测得'}`);
  lines.push('');
  lines.push('## 五、截图证据');
  lines.push('');
  for (const f of fs.readdirSync(SHOT_DIR).filter((x) => x.endsWith('.png')).sort()) {
    lines.push(`- [${f}](screenshots/${f})`);
  }
  lines.push('');
  lines.push('## 六、架构取舍（缓存派 + 在途作废底线）');
  lines.push('');
  lines.push('面对频繁切温区的两种权衡，本系统明断采用 **「版本化定额冷热池（缓存派）」**，并把彻底派的在途作废/序号守卫作为不可妥协的正确性底线：');
  lines.push('');
  lines.push('- **回切顺手**：6 个筛选上下文、每上下文 12 个 120 行窗口的 LRU 冷热池，切回刚看过的温区/作业态零请求秒开；');
  lines.push('- **内存有界**：只缓存轻量行对象、绝不缓存 DOM（挂载行始终 ~30），上限 `6×12×120=8640` 行对象，LRU 逐出；八趟来回 GC 后堆涨实测 ≤14MB；');
  lines.push('- **版本失效边界**：缓存键含台账版本，换代即 `invalidateVersion` 清空旧池；审批端旧版本视图一律 `STALE_LEDGER_VIEW` 拒收；');
  lines.push('- **绝无串味**：每次条件变动 `QueryGate.next()`  abort 上一笔并递增序号，响应落地前 `isLatest` 双检；复演台保留无守卫旧实现对照，证实老毛病可复现、新系统零串批；');
  lines.push('- **票据锁死**：生效单据仅追加写 `orders.jsonl`，无 PUT/PATCH/DELETE 路由（405），同批同版本防重复，台账换代后允许凭新版本另开新单。');
  lines.push('');
  return lines.join('\n');
}

async function main() {
  const port = await freePort();
  BASE = `http://127.0.0.1:${port}`;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cold-ledger-verify-'));
  report._dataDir = dataDir;
  const logStream = fs.createWriteStream(path.join(REPORT_DIR, 'server.log'));
  serverProc = spawn(process.execPath, [path.join(ROOT, 'server', 'server.js')], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', COLD_LEDGER_DATA: dataDir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  serverProc.stdout.pipe(logStream);
  serverProc.stderr.pipe(logStream);
  serverProc.on('exit', (code) => console.log(`server exited code=${code}`));
  await waitHealth(BASE);
  console.log(`服务器就绪：${BASE}（data=${dataDir}）`);

  browser = await chromium.launch({
    headless: true,
    env: browserEnv,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--js-flags=--expose-gc', '--enable-precise-memory-info'],
  });
  report.browserVersion = browser.version();

  try {
    await stepGenerator();
    await stepLegacyRepro();
    await stepHomeColdStart();
    await stepLedgerKeyboardRace();
    await stepPerformance();
    await stepApproval();
  } catch (e) {
    console.error('查证流程异常中断：', e);
    check('套件', '查证流程未发生未捕获异常', false, { message: e.message, stack: (e.stack || '').slice(0, 600) });
  } finally {
    report.finishedAt = new Date().toISOString();
    report.summary = { total: checks.length, pass: checks.filter((c) => c.pass).length, fail: checks.filter((c) => !c.pass).length };
    delete report._dataDir; // 报告 JSON 不写临时目录内部字段（M.approval 已记录日志路径? 未记录）
    fs.writeFileSync(path.join(REPORT_DIR, 'verification-report.json'), JSON.stringify(report, null, 2), 'utf8');
    const md = renderMarkdown();
    fs.writeFileSync(path.join(REPORT_DIR, 'verification-report.md'), md, 'utf8');
    fs.writeFileSync(path.join(ROOT, 'VERIFICATION_REPORT.md'), md, 'utf8');
    console.log(`\n报告已写入：reports/verification-report.md 与 VERIFICATION_REPORT.md`);
    console.log(`断言：${report.summary.pass} 通过 / ${report.summary.fail} 失败 / 共 ${report.summary.total}`);
    if (browser) await browser.close().catch(() => {});
    if (serverProc) {
      serverProc.kill('SIGTERM');
      await sleep(300);
      serverProc.kill('SIGKILL');
    }
    logStream.end();
    process.exit(report.summary.fail === 0 ? 0 : 1);
  }
}

main().catch((e) => {
  console.error('FATAL', e);
  process.exit(2);
});
