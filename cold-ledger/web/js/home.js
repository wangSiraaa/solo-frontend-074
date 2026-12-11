// 首页：只呈现各温区汇总卡（不加载虚拟滚动组件）。
import { apiGet } from './api.js';

const grid = document.getElementById('summary-grid');
const meta = document.getElementById('home-meta');
const versionChip = document.getElementById('home-version');

function dockBar(card) {
  return card.docks
    .map((d) => {
      const pct = d.capacity ? Math.round((d.occupied / d.capacity) * 100) : 0;
      const full = d.remaining <= 0;
      return `
        <div class="zc-dockrow">
          <span title="${d.id}">${d.name.replace(/月台 /, '月台')}</span>
          <span class="zc-track"><span class="zc-fill ${full ? 'full' : ''}" style="width:${Math.min(100, pct)}%;background:${full ? '#dc2626' : card.color}"></span></span>
          <span class="${full ? 'right' : 'right'}" style="color:${full ? '#dc2626' : 'inherit'};font-weight:700">余 ${Math.max(0, d.remaining)}/${d.capacity}</span>
        </div>`;
    })
    .join('');
}

function render(s) {
  versionChip.textContent = `台账 v${s.version} · ${s.generationId}`;
  meta.innerHTML = [
    `<span class="meta-pill">种子 ${s.seed}</span>`,
    `<span class="meta-pill">批次流水 ${s.totalRecords.toLocaleString()} 行</span>`,
    `<span class="meta-pill">构造耗时 ${s.buildMs} ms</span>`,
    `<span class="meta-pill">生效票据 ${s.orderCount}</span>`,
  ].join('');

  grid.innerHTML = s.cards
    .map(
      (c) => `
      <a class="zone-card" href="./ledger.html?zone=${c.id}" style="--zone-color:${c.color};--zone-soft:${c.soft}"
         aria-label="进入${c.name}明细">
        <div class="zc-head">
          <span class="zone-dot"></span>
          <h2>${c.name}</h2>
          <span class="zc-temp">${c.tempLabel}</span>
        </div>
        <div class="zc-big">${c.recordCount.toLocaleString()}<small>条批次明细</small></div>
        <div class="zc-sub">待作业 ${c.pendingCount.toLocaleString()} · 出库待签发 ${c.outboundPending.toLocaleString()} · 作业中 ${c.runningCount}</div>
        <div class="zc-stats">
          <div class="zc-stat"><span>检疫封存</span><b style="color:${c.quarantineCount ? '#dc2626' : 'inherit'}">${c.quarantineCount}</b></div>
          <div class="zc-stat"><span>月台总余位</span><b>${c.dockRemainingTotal}/${c.dockCapacityTotal}</b></div>
        </div>
        <div class="zc-dockbar">${dockBar(c)}</div>
        <div class="zc-enter"><span>进入${c.name}明细 →</span><span>键盘巡航 · 回车签发</span></div>
      </a>`,
    )
    .join('');
}

async function boot() {
  try {
    const s = await apiGet('/api/summary');
    render(s);
  } catch (err) {
    grid.innerHTML = `<div class="error-card">汇总数据加载失败：${err.message}<br><br>请先运行 <code>npm start</code> 启动本机服务。</div>`;
  }
}

boot();
