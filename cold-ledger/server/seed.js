// 冷链多温区台账 —— 预设种子数据构造器（纯函数、可复现、零依赖）。
// 上万条批次流水由后台进程在启动时即时构造，不携带任何预生成/编译的数据资产。

export const SEED = 20261211;
export const BASE_ROW_COUNT = 12000;
export const INITIAL_VERSION = 1;
export const BASE_TIME = Date.UTC(2026, 11, 11, 1, 0, 0); // 2026-12-11 09:00 CST

// 确定性伪随机数（mulberry32）
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const ZONES = [
  { id: 'frozen', code: 'FZ', name: '冷冻区', tempLabel: '-25℃ ~ -18℃', color: '#1d4ed8', soft: '#dbeafe' },
  { id: 'chilled', code: 'RC', name: '冷藏区', tempLabel: '0℃ ~ 4℃', color: '#0e7490', soft: '#cffafe' },
  { id: 'ca', code: 'CA', name: '气调区', tempLabel: '2℃ ~ 8℃ · O₂ 3% / CO₂ 5%', color: '#047857', soft: '#d1fae5' },
];

export const AREAS = [
  { id: 'FZ-A', zoneId: 'frozen', name: '冷冻一库 A 区', dockId: 'DK-FZ-A' },
  { id: 'FZ-B', zoneId: 'frozen', name: '冷冻一库 B 区', dockId: 'DK-FZ-B' },
  { id: 'RC-A', zoneId: 'chilled', name: '冷藏二库 A 区', dockId: 'DK-RC-A' },
  { id: 'RC-B', zoneId: 'chilled', name: '冷藏二库 B 区', dockId: 'DK-RC-B' },
  { id: 'CA-A', zoneId: 'ca', name: '气调三库 A 区', dockId: 'DK-CA-A' },
  { id: 'CA-B', zoneId: 'ca', name: '气调三库 B 区', dockId: 'DK-CA-B' },
];

// 月台装车位：baseOccupied 为既有作业占用，审批生效单据会继续追加占用。
export const DOCKS = [
  { id: 'DK-FZ-A', name: '冷冻月台 01', areaId: 'FZ-A', zoneId: 'frozen', capacity: 10, baseOccupied: 10 },
  { id: 'DK-FZ-B', name: '冷冻月台 02', areaId: 'FZ-B', zoneId: 'frozen', capacity: 12, baseOccupied: 4 },
  { id: 'DK-RC-A', name: '冷藏月台 01', areaId: 'RC-A', zoneId: 'chilled', capacity: 10, baseOccupied: 2 },
  { id: 'DK-RC-B', name: '冷藏月台 02', areaId: 'RC-B', zoneId: 'chilled', capacity: 8, baseOccupied: 8 },
  { id: 'DK-CA-A', name: '气调月台 01', areaId: 'CA-A', zoneId: 'ca', capacity: 8, baseOccupied: 3 },
  { id: 'DK-CA-B', name: '气调月台 02', areaId: 'CA-B', zoneId: 'ca', capacity: 10, baseOccupied: 6 },
];

// 三项查证使用的固定情景货批（序号接在基础万行之后，批次号固定便于断言）。
export const SCENARIO_BATCHES = {
  quarantine: {
    batchNo: 'PC-SCEN-Q-0001',
    product: '进口冷冻牛腩（检疫待封）',
    zoneId: 'frozen', areaId: 'FZ-B', dockId: 'DK-FZ-B',
    quarantineLocked: true,
    scenario: '检疫封库',
  },
  dockFull: {
    batchNo: 'PC-SCEN-DK-0001',
    product: '冷冻猪五花（月台满位）',
    zoneId: 'frozen', areaId: 'FZ-A', dockId: 'DK-FZ-A',
    quarantineLocked: false,
    scenario: '车位用光',
  },
  openAdjacent: {
    batchNo: 'PC-SCEN-OK-0001',
    product: '冷冻巴沙鱼柳（邻区富余）',
    zoneId: 'frozen', areaId: 'FZ-B', dockId: 'DK-FZ-B',
    quarantineLocked: false,
    scenario: '邻区敞开放行',
  },
  openChilled: {
    batchNo: 'PC-SCEN-OK-0002',
    product: '冷鲜鸡胸（冷藏富余）',
    zoneId: 'chilled', areaId: 'RC-A', dockId: 'DK-RC-A',
    quarantineLocked: false,
    scenario: '冷藏正常放行',
  },
};

const PRODUCTS = {
  frozen: ['进口冷冻牛腩', '冷冻猪五花', '冻巴沙鱼柳', '冷冻虾仁', '速冻水饺', '冻薯条', '冷冻蓝莓', '冻鸡翅中', '冷冻牛腱', '速冻西兰花'],
  chilled: ['冷鲜猪肉', '冰鲜鸡胸', '鲜牛奶', '巴氏酸奶', '鲜鸡蛋', '生菜', '西兰花', '红颜草莓', '冷鲜牛肉', '豆腐'],
  ca: ['气调蓝莓', '气调猕猴桃', '气调红富士苹果', '气调生菜', '气调牛肉片', '气调三文鱼柳', '气调草莓', '气调鲜切芦笋'],
};
const SUPPLIERS = ['海源冷链', '牧原食品', '绿源果蔬', '正大禽业', '伊利乳业', '洋海水产', '北疆牧业', '鲜丰果园', '中粮肉食', '智利鲜果'];
const OPERATORS = ['王海涛', '李雪', '张敏', '陈磊', '刘洋', '赵静', '孙强', '周婷', '吴凯', '郑楠'];
const SPECS = ['25kg/箱', '10kg/箱', '5kg/箱', '200kg/托', '1.2kg/袋', '30枚/箱', '20kg/箱', '4kg/盒'];
const ZONE_WEIGHTS = [['frozen', 0.38], ['chilled', 0.34], ['ca', 0.28]];
const TYPE_WEIGHTS = [['in', 0.52], ['out', 0.34], ['move', 0.14]];
const STATUS_WEIGHTS = [['pending', 0.24], ['running', 0.13], ['done', 0.59], ['held', 0.04]];

function pickWeighted(rng, entries) {
  const r = rng();
  let acc = 0;
  for (const [value, w] of entries) {
    acc += w;
    if (r <= acc) return value;
  }
  return entries[entries.length - 1][0];
}

function pad(n, width) {
  return String(n).padStart(width, '0');
}

function isoDate(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

function makeRow(seq, rng, overrides = {}) {
  const zoneId = overrides.zoneId ?? pickWeighted(rng, ZONE_WEIGHTS);
  const zone = ZONES.find((z) => z.id === zoneId);
  const areas = AREAS.filter((a) => a.zoneId === zoneId);
  const area = overrides.areaId ? areas.find((a) => a.id === overrides.areaId) : areas[Math.floor(rng() * areas.length)];
  const dock = DOCKS.find((d) => d.id === area.dockId);
  const products = PRODUCTS[zoneId];
  const product = overrides.product ?? products[Math.floor(rng() * products.length)];
  const opType = overrides.opType ?? pickWeighted(rng, TYPE_WEIGHTS);
  const opStatus = overrides.opStatus ?? pickWeighted(rng, STATUS_WEIGHTS);
  const qty = overrides.qty ?? 20 + Math.floor(rng() * 580);
  const unit = overrides.unit ?? (rng() < 0.12 ? '托' : '箱');
  const createdAtMs = BASE_TIME - Math.floor(rng() * 14 * 86400000) - Math.floor(rng() * 8 * 3600000);
  const prodMs = createdAtMs - Math.floor(rng() * 90) * 86400000;
  const shelfDays = zoneId === 'frozen' ? 365 : zoneId === 'ca' ? 30 : 21;
  const quarantineLocked = overrides.quarantineLocked ?? rng() < 0.012;
  const batchNo = overrides.batchNo ?? `PC2612-${zone.code}-${pad(seq, 6)}`;
  return {
    seq,
    batchNo,
    product,
    category: zone.name,
    spec: overrides.spec ?? SPECS[Math.floor(rng() * SPECS.length)],
    qty,
    unit,
    weightKg: Math.round(qty * (unit === '托' ? 200 : 8 + rng() * 18)),
    opType, // in 入库 / out 出库 / move 移库
    opStatus, // pending 待作业 / running 作业中 / done 已完成 / held 异常
    zoneId,
    areaId: area.id,
    dockId: dock.id,
    dockName: dock.name,
    supplier: SUPPLIERS[Math.floor(rng() * SUPPLIERS.length)],
    operator: OPERATORS[Math.floor(rng() * OPERATORS.length)],
    productionDate: isoDate(prodMs),
    expiryDate: isoDate(prodMs + shelfDays * 86400000),
    tempTarget: zone.tempLabel.split(' · ')[0],
    quarantineLocked,
    createdAt: new Date(createdAtMs).toISOString(),
    remark: quarantineLocked ? '检疫封存中，未经放行不得出库' : opStatus === 'held' ? '温区波动复核' : '',
  };
}

// 构造初始台账：12000 条随机流水 + 4 条固定情景批。
export function buildInitialState({ seed = SEED, baseCount = BASE_ROW_COUNT } = {}) {
  const t0 = process.hrtime.bigint();
  const rng = mulberry32(seed);
  const rows = [];
  for (let seq = 1; seq <= baseCount; seq += 1) {
    rows.push(makeRow(seq, rng));
  }
  let seq = baseCount;
  for (const key of Object.keys(SCENARIO_BATCHES)) {
    seq += 1;
    const s = SCENARIO_BATCHES[key];
    rows.push(makeRow(seq, mulberry32(seed + seq * 97), {
      batchNo: s.batchNo,
      product: s.product,
      zoneId: s.zoneId,
      areaId: s.areaId,
      quarantineLocked: s.quarantineLocked,
      opType: 'out',
      opStatus: 'pending',
      qty: key === 'dockFull' ? 120 : 86,
    }));
  }
  const buildMs = Number((process.hrtime.bigint() - t0) / 1000000n) || 0.1;
  return {
    seed,
    version: INITIAL_VERSION,
    generationId: `LDG-${seed}-v${INITIAL_VERSION}`,
    rows,
    docks: DOCKS.map((d) => ({ ...d })),
    buildMs: Math.round(buildMs * 100) / 100,
    builtAt: new Date().toISOString(),
  };
}

// 台账换代：追加一批新流水，既有行与货批号保持稳定，版本号 +1。
export function appendLedgerRows(state, count = 160) {
  const startSeq = state.rows.length;
  const rng = mulberry32(SEED ^ (state.version + 1) * 0x9e3779b9);
  for (let i = 1; i <= count; i += 1) {
    state.rows.push(makeRow(startSeq + i, rng));
  }
  state.version += 1;
  state.generationId = `LDG-${state.seed}-v${state.version}`;
  return { appended: count, version: state.version, generationId: state.generationId, total: state.rows.length };
}

export function zoneById(id) {
  return ZONES.find((z) => z.id === id) || null;
}
