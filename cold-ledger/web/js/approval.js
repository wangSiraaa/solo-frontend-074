// 出库审批端：按 货批号 + 台账版本 载入审查上下文，三闸独立展示；
// 签发成功后展示不可篡改票据并刷新票据列表；所有阻断都来自服务端权威判定。
import { apiGet, apiSend, ApiError } from './api.js';

const $ = (id) => document.getElementById(id);
const els = {
  batchInput: $('batch-input'),
  versionInput: $('version-input'),
  loadBtn: $('load-btn'),
  bannerSlot: $('ap-banner-slot'),
  ctxFields: $('ctx-fields'),
  ctxStatus: $('ctx-status'),
  checksPanel: $('checks-panel'),
  checksSlot: $('checks-slot'),
  issueBtn: $('issue-btn'),
  issueHint: $('issue-hint'),
  receiptSlot: $('receipt-slot'),
  ordersBody: $('orders-body'),
  ordersMsg: $('orders-msg'),
  topVersion: $('ap-top-version'),
  ctlQuarantine: $('ctl-quarantine'),
  ctlQuarantineState: $('ctl-quarantine-state'),
  ctlDockOcc: $('ctl-dock-occ'),
  ctlDockApply: $('ctl-dock-apply'),
  ctlDockState: $('ctl-dock-state'),
  ctlAppend: $('ctl-append'),
  ctlReset: $('ctl-reset'),
  ctlMsg: $('ctl-msg'),
};

let ctx = null;          // 当前审查上下文
let viewVersion = null;  // 页面所持有的台账版本（签发时提交它）
let issuing = false;

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (ch) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
  ));
}

function banner(kind, html) {
  return `<div class="banner banner-${kind}" role="alert">${html}</div>`;
}

function setCtlMsg(text, kind = '') {
  els.ctlMsg.textContent = text || '';
  els.ctlMsg.style.color = kind === 'err' ? '#dc2626' : kind === 'ok' ? '#15803d' : '';
}

async function loadOrders() {
  try {
    const data = await apiGet('/api/orders');
    if (!data.orders.length) {
      els.ordersBody.innerHTML = '<tr><td colspan="4" class="muted">暂无生效票据（签发后在此只追加展示）</td></tr>';
      return;
    }
    els.ordersBody.innerHTML = data.orders
      .map((o) => {
        const t = new Date(o.createdAt).toLocaleString('zh-CN', { hour12: false });
        return `<tr>
          <td class="mono" title="${esc(o.id)}">${esc(o.orderNo || o.id)}</td>
          <td><div class="mono">${esc(o.batchNo)}</div><div class="muted">台账 v${o.ledgerVersion} · ${esc(o.zoneName || o.zoneId)}</div></td>
          <td>${esc(o.areaId)}<br><span class="muted">${esc(o.dockName)}</span></td>
          <td class="nowrap">${esc(t)}<br><span class="muted">${esc(o.operator)} · 已生效锁死</span></td>
        </tr>`;
      })
      .join('');
    els.ordersMsg.textContent = `共 ${data.total} 张生效票据，任何修改/删除请求都会被服务端拒绝（405）。`;
  } catch (err) {
    els.ordersBody.innerHTML = `<tr><td colspan="4" style="color:#dc2626">票据列表加载失败：${esc(err.message)}</td></tr>`;
  }
}

function renderContext(data) {
  ctx = data;
  viewVersion = data.checks.version.viewVersion ?? data.ledgerVersion;
  els.versionInput.value = viewVersion;
  els.topVersion.textContent = `台账 v${data.ledgerVersion} · 视图 v${viewVersion}`;

  const b = data.batch;
  els.ctxFields.innerHTML = `
    <dt>货批号</dt><dd class="mono">${esc(b.batchNo)}</dd>
    <dt>货品 / 规格</dt><dd>${esc(b.product)} · ${esc(b.spec)} · ${b.qty.toLocaleString()} ${esc(b.unit)}</dd>
    <dt>温区 / 库区</dt><dd><span style="color:${esc(b.zoneColor)};font-weight:700">${esc(b.zoneName)}</span> · ${esc(b.areaId)}</dd>
    <dt>作业</dt><dd>${esc(b.opType)} / ${esc(b.opStatus)} · 操作员 ${esc(b.operator)}</dd>
    <dt>供应商</dt><dd>${esc(b.supplier)} · 生产 ${esc(b.productionDate)} · 到期 ${esc(b.expiryDate)}</dd>
    <dt>台账版本</dt><dd class="mono">当前 v${data.ledgerVersion}（${esc(data.generationId)}）／本视图 v${esc(viewVersion)}</dd>
  `;
  els.ctxStatus.textContent = data.canIssue ? '三闸通过，可签发' : `存在 ${data.blockers.length} 项阻断：${data.blockers.join('、')}`;
  els.ctxStatus.style.color = data.canIssue ? '#15803d' : '#dc2626';

  // 版本横幅
  if (!data.checks.version.pass) {
    els.bannerSlot.innerHTML = banner('warn',
      `⚠ <b>晚到视图拒收：</b>${esc(data.checks.version.detail)}。请重新载入最新台账后再签发，旧视图的回车锁定不作数。` +
      ` <button class="btn" id="reload-latest" type="button" style="margin-left:8px;padding:3px 10px">载入最新 v${data.ledgerVersion}</button>`);
    $('reload-latest').addEventListener('click', () => {
      els.versionInput.value = data.ledgerVersion;
      void loadContext(b.batchNo, data.ledgerVersion);
    });
  } else {
    els.bannerSlot.innerHTML = '';
  }

  // 三闸卡片
  const card = (c, icon) => `
    <div class="check-card ${c.pass ? 'pass' : 'block'}" data-check="${c.id}">
      <div class="check-icon">${c.pass ? '✓' : '✕'}</div>
      <div class="ck-body">
        <div class="ck-title">${esc(c.label)}
          <span class="badge ${c.pass ? 'badge-green' : 'badge-red'} badge-plain">${c.pass ? '通过' : '阻断'}</span>
        </div>
        <div class="ck-detail">${esc(c.detail)}</div>
        ${c.remaining != null ? `<div class="ck-metric">容量 ${c.capacity} · 已占 ${c.occupied} · 余数 <b>${c.remaining}</b></div>` : ''}
        ${c.viewVersion != null ? `<div class="ck-metric">视图版本 v${c.viewVersion} · 当前版本 v${c.currentVersion}</div>` : ''}
      </div>
    </div>`;
  els.checksSlot.innerHTML = card(data.checks.version) + card(data.checks.quarantine) + card(data.checks.dock);
  els.checksPanel.hidden = false;

  els.issueBtn.disabled = !data.canIssue || issuing;
  els.issueHint.textContent = data.canIssue
    ? '检疫敞开且车位有余，点击或按 Enter 签发；票据立即生效且锁死。'
    : '存在阻断闸：请按上方原因处置（解封 / 调月台 / 刷新台账）后重新审查。';

  // 管控台联动
  els.ctlQuarantine.disabled = false;
  els.ctlQuarantine.textContent = data.checks.quarantine.locked ? '解除该货批检疫封存开关' : '扣紧该货批检疫封存开关';
  els.ctlQuarantineState.textContent = data.checks.quarantine.locked ? '当前：检疫锁扣紧' : '当前：检疫开关敞开';
  els.ctlQuarantineState.style.color = data.checks.quarantine.locked ? '#dc2626' : '#15803d';
  els.ctlDockOcc.disabled = false;
  els.ctlDockApply.disabled = false;
  els.ctlDockOcc.value = data.checks.dock.occupied;
  els.ctlDockState.textContent = `${data.checks.dock.dockName}（${data.checks.dock.dockId}）容量 ${data.checks.dock.capacity}，含票据占用`;
}

async function loadContext(batchNo, version, { clearReceipt = true } = {}) {
  const bn = (batchNo ?? els.batchInput.value).trim();
  const v = version ?? els.versionInput.value.trim();
  if (!bn) {
    setCtlMsg('请输入货批号', 'err');
    return;
  }
  els.batchInput.value = bn;
  try {
    const data = await apiGet('/api/approval/context', { batchNo: bn, v: v || undefined });
    renderContext(data);
    if (clearReceipt) els.receiptSlot.innerHTML = '';
    setCtlMsg('');
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) {
      els.ctxFields.innerHTML = `<dt>审查状态</dt><dd style="color:#dc2626">${esc(err.message)}</dd>`;
      els.checksPanel.hidden = true;
      els.bannerSlot.innerHTML = banner('error', `货批不存在：${esc(bn)}`);
    } else {
      setCtlMsg(`审查载入失败：${err.message}`, 'err');
    }
  }
}

async function issue() {
  if (!ctx || issuing) return;
  if (!ctx.canIssue) {
    els.bannerSlot.insertAdjacentHTML('beforeend', banner('error', '签发被拦截：三闸未全部通过，服务端不会创建票据。'));
    return;
  }
  issuing = true;
  els.issueBtn.disabled = true;
  els.issueBtn.textContent = '签发中…';
  try {
    const { order } = await apiSend('POST', '/api/orders', {
      batchNo: ctx.batch.batchNo,
      ledgerVersion: viewVersion,
      operator: '当班主管',
    });
    els.receiptSlot.innerHTML = `
      <div class="receipt" role="status">
        <h3>✅ 出库签发成功 · 票据已生效并锁死</h3>
        <div class="r-id">${esc(order.id)}</div>
        <div style="margin-top:6px;font-size:13px;line-height:1.8">
          货批 <span class="mono">${esc(order.batchNo)}</span> · ${esc(order.product)}（${order.qty}${esc(order.unit)}）<br>
          ${esc(order.zoneName)} / ${esc(order.areaId)} / ${esc(order.dockName)} · 台账 v${order.ledgerVersion}<br>
          月台余数：签发前 ${order.audit.dockRemainingBefore} → 签发后 ${order.audit.dockRemainingAfter} · 时间 ${esc(new Date(order.createdAt).toLocaleString('zh-CN', { hour12: false }))}
        </div>
      </div>`;
    await loadOrders();
    // 以同一视图版本重新审查：版本仍新鲜，车位余数已扣减；保留刚生成的成功回执。
    await loadContext(ctx.batch.batchNo, viewVersion, { clearReceipt: false });
  } catch (err) {
    const code = err.code || 'ERROR';
    const msg = err.message || '签发失败';
    els.bannerSlot.innerHTML = banner('error', `🚫 <b>签发被服务端拒绝（${esc(code)}）：</b>${esc(msg)}`);
    if (err.payload?.error?.currentVersion) {
      const cur = err.payload.error.currentVersion;
      els.bannerSlot.insertAdjacentHTML('beforeend',
        `<div style="margin-top:6px"><button class="btn btn-primary" id="reload-latest-2" type="button" style="padding:4px 12px">载入最新台账 v${cur} 重审</button></div>`);
      $('reload-latest-2')?.addEventListener('click', () => loadContext(ctx.batch.batchNo, cur));
    }
    await loadContext(ctx?.batch?.batchNo, viewVersion).catch(() => {});
  } finally {
    issuing = false;
    els.issueBtn.textContent = '签发出库（Enter）';
    if (ctx) els.issueBtn.disabled = !ctx.canIssue;
  }
}

// 控件事件
els.loadBtn.addEventListener('click', () => loadContext());
els.versionInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') loadContext(); });
els.batchInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') loadContext(); });
document.querySelectorAll('[data-batch]').forEach((b) => {
  b.addEventListener('click', () => {
    els.batchInput.value = b.dataset.batch;
    void loadContext(b.dataset.batch, els.versionInput.value || undefined);
  });
});
els.issueBtn.addEventListener('click', issue);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && document.activeElement === els.issueBtn) {
    // 按钮自身 Enter 会触发 click，避免重复
  }
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
    e.preventDefault();
    void issue();
  }
});

els.ctlQuarantine.addEventListener('click', async () => {
  if (!ctx) return;
  const nextLocked = !ctx.checks.quarantine.locked;
  setCtlMsg('正在切换检疫开关…');
  try {
    await apiSend('POST', '/api/admin/quarantine', { batchNo: ctx.batch.batchNo, locked: nextLocked });
    setCtlMsg(`检疫开关已${nextLocked ? '扣紧（封存）' : '敞开（解除）'}`, nextLocked ? 'err' : 'ok');
    await loadContext(ctx.batch.batchNo, viewVersion);
  } catch (err) {
    setCtlMsg(`切换失败：${err.message}`, 'err');
  }
});

els.ctlDockApply.addEventListener('click', async () => {
  if (!ctx) return;
  const n = Number.parseInt(els.ctlDockOcc.value, 10);
  if (!Number.isFinite(n)) { setCtlMsg('请输入合法的基准占用数', 'err'); return; }
  setCtlMsg('正在设置月台占用…');
  try {
    await apiSend('POST', `/api/admin/docks/${ctx.checks.dock.dockId}`, { baseOccupied: n });
    setCtlMsg(`月台基准占用已设为 ${n}`, 'ok');
    await loadContext(ctx.batch.batchNo, viewVersion);
  } catch (err) {
    setCtlMsg(`设置失败：${err.message}`, 'err');
  }
});

els.ctlAppend.addEventListener('click', async () => {
  els.ctlAppend.disabled = true;
  setCtlMsg('后台正在追加流水并发布新一代台账…');
  try {
    const r = await apiSend('POST', '/api/admin/ledger/append', { count: 160 });
    setCtlMsg(`台账已换代至 v${r.appended.version}（新增 ${r.appended.appended} 行，共 ${r.appended.total} 行）`, 'ok');
    if (ctx) await loadContext(ctx.batch.batchNo, viewVersion); // 故意保留旧视图版本，展示晚到视图拒收
  } catch (err) {
    setCtlMsg(`换代失败：${err.message}`, 'err');
  } finally {
    els.ctlAppend.disabled = false;
  }
});

els.ctlReset.addEventListener('click', async () => {
  if (!window.confirm('将清空全部演练票据并按预设种子重建台账，确定？')) return;
  await apiSend('POST', '/api/admin/reset', {});
  setCtlMsg('演练环境已重置为初始种子状态', 'ok');
  await loadOrders();
  els.checksPanel.hidden = true;
  els.bannerSlot.innerHTML = '';
  ctx = null;
  els.batchInput.value = '';
  els.versionInput.value = '';
});

// 供自动化查证调用
window.__approvalDebug = {
  load: (bn, v) => loadContext(bn, v),
  issue,
  getCtx: () => ctx,
  loadOrders,
};

// 入口：URL 参数 ?batchNo=&v=
const params = new URLSearchParams(location.search);
const qBatch = params.get('batchNo');
const qV = params.get('v');
loadOrders();
if (qBatch) {
  els.batchInput.value = qBatch;
  els.versionInput.value = qV || '';
  void loadContext(qBatch, qV || undefined);
}
