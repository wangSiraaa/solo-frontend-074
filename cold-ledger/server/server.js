// 冷链台账本机服务：零依赖 Node HTTP 服务，同时托管原生 ESM 前端与 JSON API。
// 启动：npm start （默认 127.0.0.1:8787，可用 PORT / HOST / COLD_LEDGER_DATA 覆盖）
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LedgerStore, HttpError } from './store.js';
import { ZONES, AREAS } from './seed.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, '..');
export const WEB_DIR = path.join(ROOT, 'web');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

export function createServer(store = new LedgerStore()) {
  const server = http.createServer((req, res) => handle(req, res, store));
  return { server, store };
}

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  res.end(body);
}

function sendError(res, err) {
  if (err instanceof HttpError) {
    sendJson(res, err.status, { error: { code: err.code, message: err.message, ...err.extra } });
    return;
  }
  const status = err?.status || 500;
  sendJson(res, status, { error: { code: 'INTERNAL', message: err?.message || '服务器内部错误' } });
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1_000_000) throw new HttpError(413, 'BODY_TOO_LARGE', '请求体过大');
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  } catch {
    throw new HttpError(400, 'BAD_JSON', '请求体不是合法 JSON');
  }
}

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' ) rel = '/index.html';
  // 防路径穿越：解析后必须仍在 WEB_DIR 内
  const filePath = path.resolve(WEB_DIR, '.' + rel);
  if (!filePath.startsWith(WEB_DIR + path.sep) && filePath !== WEB_DIR) {
    sendJson(res, 403, { error: { code: 'FORBIDDEN', message: '非法路径' } });
    return;
  }
  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      sendJson(res, 404, { error: { code: 'NOT_FOUND', message: `资源不存在：${pathname}` } });
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      // 前端全部为手写源码、无构建产物；HTML/JS/CSS 每次校验，避免旧模块缓存串味
      'Cache-Control': ext === '.html' ? 'no-cache' : 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    });
    fs.createReadStream(filePath).pipe(res);
  });
}

async function handleApi(req, res, url, store) {
  const p = url.pathname;
  const method = req.method;

  if (p === '/api/health' && method === 'GET') {
    sendJson(res, 200, { ok: true, time: new Date().toISOString(), version: store.state.version, total: store.state.rows.length });
    return;
  }
  if (p === '/api/meta' && method === 'GET') {
    sendJson(res, 200, { ...store.meta(), zones: ZONES, areas: AREAS });
    return;
  }
  if (p === '/api/summary' && method === 'GET') {
    sendJson(res, 200, store.summary());
    return;
  }
  if (p === '/api/ledger/rows' && method === 'GET') {
    const q = url.searchParams;
    sendJson(res, 200, store.queryRows({
      zone: q.get('zone') || 'all',
      status: q.get('status') || 'all',
      type: q.get('type') || 'all',
      q: q.get('q') || '',
      start: q.get('start') || 0,
      limit: q.get('limit') || 120,
    }));
    return;
  }
  if (p === '/api/approval/context' && method === 'GET') {
    const batchNo = url.searchParams.get('batchNo') || '';
    const v = url.searchParams.get('v') || store.state.version;
    sendJson(res, 200, store.approvalContext(batchNo, v));
    return;
  }
  if (p === '/api/orders' && method === 'GET') {
    sendJson(res, 200, store.listOrders({ batchNo: url.searchParams.get('batchNo') || undefined }));
    return;
  }
  if (p === '/api/orders' && method === 'POST') {
    const body = await readJsonBody(req);
    const order = store.issueOrder({
      batchNo: body.batchNo,
      ledgerVersion: body.ledgerVersion,
      operator: body.operator,
    });
    sendJson(res, 201, { order });
    return;
  }
  const orderMatch = p.match(/^\/api\/orders\/([^/]+)$/);
  if (orderMatch) {
    if (method === 'GET') {
      sendJson(res, 200, { order: store.getOrder(decodeURIComponent(orderMatch[1])) });
      return;
    }
    // 已生效票据锁死：任何改写/删除方法一律拒绝
    res.writeHead(405, { Allow: 'GET', 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: { code: 'METHOD_NOT_ALLOWED', message: '生效票据只读，禁止修改或删除' } }));
    return;
  }
  if (p === '/api/admin/ledger/append' && method === 'POST') {
    const body = await readJsonBody(req);
    sendJson(res, 200, { appended: store.adminAppend(body.count) });
    return;
  }
  if (p === '/api/admin/quarantine' && method === 'POST') {
    const body = await readJsonBody(req);
    sendJson(res, 200, { batch: store.adminSetQuarantine(body.batchNo, body.locked) });
    return;
  }
  const dockMatch = p.match(/^\/api\/admin\/docks\/([^/]+)$/);
  if (dockMatch && method === 'POST') {
    const body = await readJsonBody(req);
    sendJson(res, 200, { dock: store.adminSetDockOccupied(decodeURIComponent(dockMatch[1]), body.baseOccupied) });
    return;
  }
  if (p === '/api/admin/state' && method === 'GET') {
    sendJson(res, 200, store.adminState());
    return;
  }
  if (p === '/api/admin/reset' && method === 'POST') {
    await readJsonBody(req).catch(() => ({}));
    sendJson(res, 200, { state: store.adminReset() });
    return;
  }
  // 其余 /api 路径
  if (p.startsWith('/api/')) {
    sendJson(res, 404, { error: { code: 'NO_ROUTE', message: `未知接口：${method} ${p}` } });
    return;
  }
  serveStatic(req, res, p);
}

async function handle(req, res, store) {
  const started = process.hrtime.bigint();
  const url = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
  try {
    await handleApi(req, res, url, store);
  } catch (err) {
    if (!res.headersSent) sendError(res, err);
    else res.end();
  } finally {
    if (url.pathname.startsWith('/api/')) {
      const ms = Number(process.hrtime.bigint() - started) / 1e6;
      console.log(`${req.method} ${url.pathname}${url.search ? ' ' + url.search : ''} -> ${res.statusCode} ${ms.toFixed(2)}ms`);
    }
  }
}

// 直接运行时启动服务；被测试脚本 import 时不自动监听。
const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMain) {
  const host = process.env.HOST || '127.0.0.1';
  const port = Number(process.env.PORT || 8787);
  const dataDir = process.env.COLD_LEDGER_DATA || path.join(ROOT, 'data');
  const store = new LedgerStore({ dataDir });
  const { server } = createServer(store);
  server.listen(port, host, () => {
    console.log('==========================================================');
    console.log(' 冷链多温区万行台账系统已启动');
    console.log(` 首页(温区汇总卡) : http://${host}:${port}/`);
    console.log(` 台账明细(虚拟表) : http://${host}:${port}/ledger.html`);
    console.log(` 出库审批端       : http://${host}:${port}/approval.html`);
    console.log(` 老毛病复演台     : http://${host}:${port}/legacy-repro.html`);
    console.log(` 种子 ${store.state.seed} · 即时构造 ${store.state.rows.length} 行 · 构造耗时 ${store.state.buildMs}ms · 台账 v${store.state.version}`);
    console.log(` 票据日志         : ${store.orderLogPath}`);
    console.log('==========================================================');
  });
}
