// 虚拟滚动表格组件（进入明细表后由 ledger.js 动态 import 引入）。
// 设计要点：
//  1) 无论总行数多大，tbody 只挂载可见窗口 + overscan 的数据行（实测 ~30 行）；
//  2) thead  sticky top、前两列 sticky left，构成行列双向冻结；
//  3) 键盘巡航的滚动定位以“固定表头实际下沿”为安全边界，
//     选中行完整落在表头下方，绝不允许 scrollIntoView(block:start) 把行顶到表头背后；
//  4) 焦点始终留在滚动容器上（行本身不可聚焦），从根上避免焦点钻进固定栏。

export const ROW_H = 40;
export const HEADER_H = 44;

export function createVirtualTable(mount, options) {
  const columns = options.columns;
  const overscan = options.overscan ?? 6;

  const scroll = document.createElement('div');
  scroll.className = 'vt-scroll';
  scroll.tabIndex = 0;
  scroll.setAttribute('role', 'grid');
  scroll.setAttribute('aria-label', options.ariaLabel || '冷链台账明细表');
  scroll.setAttribute('aria-rowcount', '0');
  scroll.setAttribute('aria-colcount', String(columns.length));

  const table = document.createElement('table');
  table.className = 'vt-table';
  const colgroup = document.createElement('colgroup');
  for (const c of columns) {
    const col = document.createElement('col');
    col.style.width = `${c.width}px`;
    col.dataset.key = c.key;
    colgroup.appendChild(col);
  }

  const thead = document.createElement('thead');
  const headRow = document.createElement('tr');
  headRow.className = 'vt-head-row';
  columns.forEach((c, i) => {
    const th = document.createElement('th');
    th.scope = 'col';
    th.textContent = c.title;
    th.style.width = `${c.width}px`;
    if (c.sticky) {
      th.classList.add('sticky-col');
      th.style.left = `${c.left || 0}px`;
      if (i === 0) th.classList.add('corner');
    }
    headRow.appendChild(th);
  });
  thead.appendChild(headRow);
  // 几何基准必须取 sticky 的 <th>（它才是视觉上固定的表头）；
  // <tr> 的 bounding rect 会随表格内容滚动，不能作为遮挡边界。
  const headerProbe = headRow.querySelector('th:nth-child(3)') || headRow.firstElementChild;

  const tbody = document.createElement('tbody');
  table.append(colgroup, thead, tbody);
  scroll.appendChild(table);
  mount.appendChild(scroll);

  // 顶部/底部占位 tr，撑出完整滚动高度，数据行只渲染窗口区间。
  const topSpacer = document.createElement('tr');
  topSpacer.className = 'vt-spacer';
  const topSpacerTd = document.createElement('td');
  topSpacerTd.colSpan = columns.length;
  topSpacer.appendChild(topSpacerTd);
  const bottomSpacer = document.createElement('tr');
  bottomSpacer.className = 'vt-spacer';
  const bottomSpacerTd = document.createElement('td');
  bottomSpacerTd.colSpan = columns.length;
  bottomSpacer.appendChild(bottomSpacerTd);

  let total = 0;
  let selected = 0;
  let renderToken = 0;
  let rafPending = false;
  let destroyed = false;

  const rowEl = (i) => tbody.querySelector(`tr[data-ri="${i}"]`);

  function paintSelection() {
    const rows = tbody.querySelectorAll('tr[data-ri]');
    rows.forEach((tr) => {
      const i = Number(tr.dataset.ri);
      tr.classList.toggle('row-selected', i === selected);
      tr.setAttribute('aria-selected', i === selected ? 'true' : 'false');
    });
    scroll.setAttribute('aria-activedescendant', selected >= 0 ? `vt-row-${selected}` : '');
  }

  function render() {
    if (destroyed) return;
    const token = ++renderToken;
    const st = scroll.scrollTop;
    const vh = scroll.clientHeight || 600;
    // 内容坐标中表头占 HEADER_H，换算窗口时留 1 行余量。
    const first = Math.max(0, Math.floor((st - HEADER_H) / ROW_H) - overscan);
    const last = Math.min(total, Math.ceil((st + vh - HEADER_H) / ROW_H) + overscan);

    tbody.replaceChildren(topSpacer, bottomSpacer);
    topSpacerTd.style.height = `${first * ROW_H}px`;
    bottomSpacerTd.style.height = `${Math.max(0, (total - last) * ROW_H)}px`;

    const missing = [];
    const frag = document.createDocumentFragment();
    for (let i = first; i < last; i += 1) {
      const row = options.getRow ? options.getRow(i) : null;
      if (!row) missing.push(i);
      const tr = document.createElement('tr');
      tr.dataset.ri = String(i);
      tr.id = `vt-row-${i}`;
      tr.setAttribute('role', 'row');
      tr.setAttribute('aria-rowindex', String(i + 1));
      if (i === selected) {
        tr.classList.add('row-selected');
        tr.setAttribute('aria-selected', 'true');
      } else {
        tr.setAttribute('aria-selected', 'false');
      }
      columns.forEach((c) => {
        const td = document.createElement('td');
        td.style.width = `${c.width}px`;
        if (c.sticky) {
          td.classList.add('sticky-col');
          td.style.left = `${c.left || 0}px`;
        }
        if (c.align === 'right') td.classList.add('cell-num');
        if (c.className) td.classList.add(...c.className.split(' '));
        if (!row) {
          const span = document.createElement('span');
          span.className = 'cell-skeleton';
          span.textContent = '加载中…';
          td.appendChild(span);
        } else if (c.render) {
          const out = c.render(row, i);
          if (out instanceof Node) td.appendChild(out);
          else td.textContent = out == null ? '' : String(out);
          if (typeof out === 'string') td.title = out;
        } else {
          const v = row[c.key];
          td.textContent = v == null ? '' : String(v);
          td.title = v == null ? '' : String(v);
        }
        tr.appendChild(td);
      });
      frag.appendChild(tr);
    }
    tbody.insertBefore(frag, bottomSpacer);
    scroll.setAttribute('aria-rowcount', String(total));

    if (missing.length > 0 && options.loadRange) {
      const a = Math.max(0, Math.min(...missing) - overscan);
      const b = Math.min(total, Math.max(...missing) + overscan + 1);
      Promise.resolve(options.loadRange(a, b)).then(() => {
        if (!destroyed && token === renderToken) render();
      }).catch(() => {
        // 窗口加载失败由控制器负责提示；表格保持骨架，下次滚动重试。
      });
    }
  }

  function scheduleRender() {
    if (rafPending || destroyed) return;
    rafPending = true;
    requestAnimationFrame(() => {
      rafPending = false;
      render();
    });
  }

  // 以固定表头下沿为硬边界，把第 i 行完整滚入安全视口。
  function reveal(i) {
    let tr = rowEl(i);
    if (!tr) {
      render();
      tr = rowEl(i);
    }
    if (!tr) return false; // 数据窗口未就绪，加载完成后的 render 会再次经过 select 流程
    const hr = headerProbe.getBoundingClientRect();
    const sr = scroll.getBoundingClientRect();
    const r = tr.getBoundingClientRect();
    const margin = 2;
    let moved = false;
    if (r.top < hr.bottom + margin) {
      // 行钻到表头背后：减小 scrollTop，把行下移到表头下沿之下
      scroll.scrollTop = Math.max(0, scroll.scrollTop - (hr.bottom + margin - r.top));
      moved = true;
    } else if (r.bottom > sr.bottom - margin) {
      // 行在视口下沿之外：增大 scrollTop
      scroll.scrollTop += r.bottom - (sr.bottom - margin);
      moved = true;
    }
    if (moved) render();
    paintSelection();
    return true;
  }

  function emitSelect() {
    const row = options.getRow ? options.getRow(selected) : null;
    options.onSelect?.(selected, row);
  }

  // 统一导航：目标行未挂载时先按行高近似滚动并拉取窗口，最后以表头几何精修。
  async function navigateTo(i, kind, t0) {
    const next = Math.max(0, Math.min(total - 1, Number(i) || 0));
    selected = next;
    paintSelection();
    if (!rowEl(selected)) {
      // 近似定位，使目标落入渲染区间；精确位置由 reveal 按真实表头下沿修正。
      scroll.scrollTop = Math.max(0, selected * ROW_H - HEADER_H - 8);
      render();
    }
    if (!rowEl(selected) && options.loadRange) {
      try {
        await Promise.resolve(options.loadRange(
          Math.max(0, selected - overscan - 4),
          Math.min(total, selected + overscan + 5),
        ));
      } catch {
        // 窗口失败保留骨架，下次按键/滚动重试
      }
      if (destroyed) return;
      render();
    }
    reveal(selected);
    emitSelect();
    if (options.onTiming && t0 != null) {
      options.onTiming(kind || 'move', performance.now() - t0, { index: selected });
    }
  }

  function pageStep() {
    const visibleRows = Math.max(1, Math.floor((scroll.clientHeight - HEADER_H) / ROW_H));
    return Math.max(1, visibleRows - 1); // 保留一行重叠，巡航不丢上下文
  }

  scroll.addEventListener('scroll', scheduleRender, { passive: true });

  scroll.addEventListener('keydown', (e) => {
    if (e.target !== scroll) return; // 容器是唯一键盘焦点主体
    const t0 = performance.now();
    let handled = true;
    switch (e.key) {
      case 'ArrowDown':
        void navigateTo(selected + 1, 'arrow', t0);
        break;
      case 'ArrowUp':
        void navigateTo(selected - 1, 'arrow', t0);
        break;
      case 'PageDown':
        void navigateTo(selected + pageStep(), 'page', t0);
        break;
      case 'PageUp':
        void navigateTo(selected - pageStep(), 'page', t0);
        break;
      case 'Home':
        void navigateTo(0, 'jump', t0);
        break;
      case 'End':
        void navigateTo(total - 1, 'jump', t0);
        break;
      case 'Enter':
        e.preventDefault();
        options.onActivate?.(selected, options.getRow ? options.getRow(selected) : null);
        return;
      case 'ArrowLeft':
        scroll.scrollLeft = Math.max(0, scroll.scrollLeft - 168);
        break;
      case 'ArrowRight':
        scroll.scrollLeft += 168;
        break;
      default:
        handled = false;
    }
    if (handled) e.preventDefault();
  });

  // 容器尺寸变化时重算窗口
  const resizeObserver = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => scheduleRender()) : null;
  resizeObserver?.observe(scroll);

  return {
    el: scroll,
    focus() {
      scroll.focus({ preventScroll: true });
    },
    setDataset({ total: newTotal }) {
      total = Math.max(0, newTotal || 0);
      selected = 0;
      scroll.scrollTop = 0;
      scroll.scrollLeft = 0;
      render();
      paintSelection();
      emitSelect();
    },
    async jumpTo(i) {
      await navigateTo(i);
      scroll.focus({ preventScroll: true });
    },
    selectIndex(i) {
      return navigateTo(i);
    },
    getSelected() {
      return selected;
    },
    getRowAt(i) {
      return options.getRow ? options.getRow(i) : null;
    },
    getMountedCount() {
      return tbody.querySelectorAll('tr[data-ri]').length;
    },
    getMountedIndices() {
      return [...tbody.querySelectorAll('tr[data-ri]')].map((tr) => Number(tr.dataset.ri));
    },
    // 供自动化查证：返回选中行与固定表头的真实视口几何。
    selectedRect() {
      const tr = rowEl(selected);
      const hr = headerProbe.getBoundingClientRect();
      const sr = scroll.getBoundingClientRect();
      if (!tr) return { index: selected, mounted: false, headerBottom: hr.bottom, containerBottom: sr.bottom };
      const r = tr.getBoundingClientRect();
      return {
        index: selected,
        mounted: true,
        rowTop: r.top,
        rowBottom: r.bottom,
        headerBottom: hr.bottom,
        containerTop: sr.top,
        containerBottom: sr.bottom,
        scrollTop: scroll.scrollTop,
        scrollLeft: scroll.scrollLeft,
        occludedByHeader: r.top < hr.bottom - 0.5,
        belowViewport: r.bottom > sr.bottom + 0.5,
        fullyVisible: r.top >= hr.bottom - 0.5 && r.bottom <= sr.bottom + 0.5,
      };
    },
    scrollMetrics() {
      return { scrollTop: scroll.scrollTop, scrollLeft: scroll.scrollLeft, clientHeight: scroll.clientHeight, clientWidth: scroll.clientWidth };
    },
    destroy() {
      destroyed = true;
      resizeObserver?.disconnect();
      scroll.remove();
    },
  };
}
