// 老毛病复演台脚本（经典脚本、无模块、无框架）：刻意保留两类旧实现缺陷，
// 供自动化查证在真实 Chromium 中复演并量化，再与修复版对照。
(function () {
  'use strict';

  // ---------- 毛病一：万行全量 + 朴素键盘滚动 ----------
  const TOTAL = 10000;
  const tbody = document.getElementById('lg-tbody');
  const scrollBox = document.getElementById('lg-scroll');
  const readout = document.getElementById('lg-occlusion-readout');
  const ZONES = ['冷冻区', '冷藏区', '气调区'];
  const STATUS = ['待作业', '作业中', '已完成'];

  // 旧实现：上万行一次性全部挂载（这正是旧表格的做法）。
  const t0 = performance.now();
  const html = new Array(TOTAL);
  for (let i = 0; i < TOTAL; i += 1) {
    const seq = String(i + 1).padStart(5, '0');
    html[i] = `<tr tabindex="-1" data-index="${i}">
      <td class="cell-seq">${seq}</td>
      <td class="cell-batch">OLD2612-FZ-${seq}</td>
      <td>${['冷冻牛腩', '冷鲜鸡胸', '气调蓝莓', '冻巴沙鱼柳'][i % 4]}</td>
      <td>${ZONES[i % 3]}</td>
      <td>${STATUS[i % 3]}</td>
    </tr>`;
  }
  tbody.innerHTML = html.join('');
  const buildMs = (performance.now() - t0).toFixed(1);

  let lgIndex = 0;
  const rows = () => tbody.querySelectorAll('tr');

  function paintNaive() {
    const all = rows();
    all.forEach((tr) => tr.classList.remove('lg-selected', 'lg-focus'));
    const tr = all[lgIndex];
    if (tr) {
      tr.classList.add('lg-selected', 'lg-focus');
      // 旧逻辑：把焦点放到行上，并按 block:start 对齐 —— 不考虑 sticky 表头占位。
      try { tr.focus({ preventScroll: true }); } catch { /* ignore */ }
      tr.scrollIntoView({ block: 'start', inline: 'nearest' });
    }
  }

  function occlusionMetrics() {
    const tr = rows()[lgIndex];
    // 遮挡边界必须取 sticky 的 <th>（视觉上固定的表头）；<tr> 的 rect 会随内容滚走。
    const head = document.querySelector('#lg-table thead th');
    if (!tr || !head) return null;
    const r = tr.getBoundingClientRect();
    const h = head.getBoundingClientRect();
    const box = scrollBox.getBoundingClientRect();
    const occludedPx = Math.max(0, h.bottom - r.top); // >0 表示选中行顶部被表头压住
    return {
      index: lgIndex,
      batch: tr.dataset.index ? `OLD2612-FZ-${String(lgIndex + 1).padStart(5, '0')}` : null,
      rowTop: Math.round(r.top * 100) / 100,
      rowBottom: Math.round(r.bottom * 100) / 100,
      headerBottom: Math.round(h.bottom * 100) / 100,
      boxTop: Math.round(box.top * 100) / 100,
      occludedPx: Math.round(occludedPx * 100) / 100,
      occluded: occludedPx >= 12,
      scrollTop: Math.round(scrollBox.scrollTop),
      mountedRows: rows().length,
      buildMs: Number(buildMs),
    };
  }

  function renderOcclusionReadout(m) {
    if (!m) return;
    readout.textContent =
      `挂载行数=${m.mountedRows}（全量）  构造DOM=${m.buildMs}ms\n` +
      `当前选中：第 ${m.index + 1} 行 ${m.batch}\n` +
      `表头下沿 y=${m.headerBottom}  选中行上沿 y=${m.rowTop}  → 被表头压住 ${m.occludedPx}px\n` +
      (m.occluded ? '❌ 复演成功：焦点行钻进固定表头底下，主管看不见当前货批（老毛病）' : '✅ 本次未遮挡（异常，需检查复演步骤）');
    readout.style.color = m.occluded ? '#ffb4b4' : '#9ff0c0';
  }

  function runOcclusion(steps = 30) {
    lgIndex = 0;
    paintNaive();
    for (let k = 0; k < steps; k += 1) {
      lgIndex = Math.min(TOTAL - 1, lgIndex + 1);
      paintNaive();
    }
    const m = occlusionMetrics();
    renderOcclusionReadout(m);
    return m;
  }

  function resetOcclusion() {
    lgIndex = 0;
    scrollBox.scrollTop = 0;
    paintNaive();
    renderOcclusionReadout(occlusionMetrics());
  }

  scrollBox.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); lgIndex = Math.min(TOTAL - 1, lgIndex + 1); paintNaive(); renderOcclusionReadout(occlusionMetrics()); }
    if (e.key === 'ArrowUp') { e.preventDefault(); lgIndex = Math.max(0, lgIndex - 1); paintNaive(); renderOcclusionReadout(occlusionMetrics()); }
  });
  tbody.addEventListener('click', (e) => {
    const tr = e.target.closest('tr[data-index]');
    if (!tr) return;
    lgIndex = Number(tr.dataset.index);
    paintNaive();
    renderOcclusionReadout(occlusionMetrics());
  });

  document.getElementById('lg-occlusion-run').addEventListener('click', () => runOcclusion(30));
  document.getElementById('lg-occlusion-reset').addEventListener('click', resetOcclusion);

  // ---------- 毛病二：乱序慢回包倒灌（无序号守卫的旧查询） ----------
  const raceReadout = document.getElementById('lg-race-readout');
  const raceResult = document.getElementById('lg-race-result');
  let raceLastRendered = null;
  let raceActiveFilter = null;
  let raceSeqNaive = 0; // 旧实现甚至不使用序号；这里仅用于日志

  function mockQuery(filter, delayMs) {
    return new Promise((resolve) => {
      setTimeout(() => {
        resolve({
          filter,
          delayMs,
          rows: Array.from({ length: 40 }, (_, i) => ({
            batchNo: `${filter === 'A' ? 'OLD-A' : 'NEW-B'}-BATCH-${String(i + 1).padStart(4, '0')}`,
            label: filter === 'A' ? '冷冻区·旧查询结果' : '冷藏区·新筛选结果',
          })),
        });
      }, delayMs);
    });
  }

  function renderRaceTable(payload) {
    raceLastRendered = payload;
    const rowsHtml = payload.rows
      .map((r, i) => `<tr data-batch="${r.batchNo}"><td style="width:60px">${i + 1}</td><td class="mono" style="width:200px">${r.batchNo}</td><td>${r.label}</td></tr>`)
      .join('');
    raceResult.innerHTML = `
      <div style="margin-bottom:6px">当前渲染来源：<span class="${payload.filter === 'A' ? 'tag-a' : 'tag-b'}">${payload.filter === 'A' ? 'A 冷冻（慢旧包）' : 'B 冷藏（快新包）'} · 回包延迟 ${payload.delayMs}ms</span></div>
      <table class="legacy-table" style="width:100%"><thead><tr><th>行</th><th>货批号</th><th>归属</th></tr></thead>
      <tbody id="race-tbody">${rowsHtml}</tbody></table>`;
  }

  // 旧实现：谁回来就渲染谁，没有任何 seq/abort/版本校验。
  function naiveQueryAndRender(filter, delayMs) {
    raceActiveFilter = filter;
    raceSeqNaive += 1;
    raceReadout.textContent = `发出查询 ${filter}（期望 ${delayMs}ms 后回包）… 旧实现无在途作废`;
    raceReadout.style.color = '#b9d4ff';
    return mockQuery(filter, delayMs).then((payload) => {
      renderRaceTable(payload); // 注意：不检查“我是不是最后一次筛选”
      raceReadout.textContent = `查询 ${filter} 回包到达并直接渲染（即使它是更早发出的旧查询）`;
      raceReadout.style.color = '#ffb4b4';
      return payload;
    });
  }

  function lockEnter() {
    const first = document.querySelector('#race-tbody tr[data-batch]');
    if (!first) return null;
    return {
      lockedBatch: first.dataset.batch,
      renderedFilter: raceLastRendered ? raceLastRendered.filter : null,
      activeFilter: raceActiveFilter,
      crossBatch: !!(raceActiveFilter === 'B' && raceLastRendered && raceLastRendered.filter === 'A'),
    };
  }

  async function runRace() {
    raceResult.innerHTML = '';
    raceReadout.textContent = '狂点序列：点击 A 冷冻（慢 450ms）→ 立即点击 B 冷藏（快 70ms）…';
    raceReadout.style.color = '#b9d4ff';
    // 两次查询几乎同时发出；A 先发但慢，B 后发但快，A 的回包会最后倒灌。
    const pA = naiveQueryAndRender('A', 450);
    await new Promise((r) => setTimeout(r, 30));
    const pB = naiveQueryAndRender('B', 70);
    await Promise.all([pA, pB]);
    await new Promise((r) => setTimeout(r, 60)); // 等 A 的晚到渲染完成
    const locked = lockEnter();
    const ok = locked && locked.crossBatch;
    raceReadout.textContent =
      `最后激活筛选：${locked.activeFilter === 'B' ? 'B 冷藏区' : locked.activeFilter}\n` +
      `画面实际渲染：${locked.renderedFilter === 'A' ? 'A 冷冻旧结果（慢回包倒灌）' : locked.renderedFilter}\n` +
      `回车锁定货批：${locked.lockedBatch}\n` +
      (ok ? '❌ 复演成功：最终画面与回车锁定的是 A 区旧批次，主管一回车就会错放别的货批（老毛病）'
          : '✅ 未复现串批（请检查脚本时序）');
    raceReadout.style.color = ok ? '#ffb4b4' : '#9ff0c0';
    window.__legacy.raceResult = { ...locked, reproduced: !!ok };
    return window.__legacy.raceResult;
  }

  document.getElementById('lg-race-run').addEventListener('click', () => { void runRace(); });
  document.getElementById('lg-race-a').addEventListener('click', () => { void naiveQueryAndRender('A', 450); });
  document.getElementById('lg-race-b').addEventListener('click', () => { void naiveQueryAndRender('B', 70); });
  document.getElementById('lg-race-lock').addEventListener('click', () => {
    const l = lockEnter();
    raceReadout.textContent = l ? `模拟回车：锁定并签发 ${l.lockedBatch}（当前激活=${l.activeFilter}，画面来源=${l.renderedFilter}）` : '尚无渲染结果';
    raceReadout.style.color = '#ffd9a8';
  });

  // 初始渲染一次遮挡度量，便于脚本确认页面就绪
  renderOcclusionReadout(occlusionMetrics());

  window.__legacy = {
    ready: true,
    rowCount: TOTAL,
    buildMs,
    runOcclusion,
    occlusionMetrics,
    resetOcclusion,
    runRace,
    lockEnter,
    raceState: () => ({ activeFilter: raceActiveFilter, renderedFilter: raceLastRendered?.filter ?? null }),
  };
  window.__LEGACY_READY__ = true;
})();
