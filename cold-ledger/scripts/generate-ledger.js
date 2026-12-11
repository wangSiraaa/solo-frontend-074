#!/usr/bin/env node
// 后台进程：用预设种子即时构造上万条冷链流水，输出可复现的构造摘要。
// 用法：node scripts/generate-ledger.js [--json]
import { buildInitialState, SEED, BASE_ROW_COUNT } from '../server/seed.js';

const asJson = process.argv.includes('--json');
const state = buildInitialState({ seed: SEED, baseCount: BASE_ROW_COUNT });

const byZone = {};
const byStatus = {};
const quarantine = { count: 0 };
for (const r of state.rows) {
  byZone[r.zoneId] = (byZone[r.zoneId] || 0) + 1;
  byStatus[r.opStatus] = (byStatus[r.opStatus] || 0) + 1;
  if (r.quarantineLocked) quarantine.count += 1;
}

const summary = {
  ok: true,
  seed: state.seed,
  version: state.version,
  generationId: state.generationId,
  rows: state.rows.length,
  baseRows: BASE_ROW_COUNT,
  scenarioRows: state.rows.length - BASE_ROW_COUNT,
  buildMs: state.buildMs,
  byZone,
  byStatus,
  quarantineLocked: quarantine.count,
  scenarioBatches: {
    quarantine: 'PC-SCEN-Q-0001',
    dockFull: 'PC-SCEN-DK-0001',
    openAdjacent: 'PC-SCEN-OK-0001',
    openChilled: 'PC-SCEN-OK-0002',
  },
};

if (asJson) {
  console.log(JSON.stringify(summary, null, 2));
} else {
  console.log('── 冷链台账种子构造 ──────────────────────────');
  console.log(`预设种子        : ${summary.seed}`);
  console.log(`构造行数        : ${summary.rows}（基础 ${summary.baseRows} + 固定情景 ${summary.scenarioRows}）`);
  console.log(`构造耗时        : ${summary.buildMs} ms`);
  console.log(`温区分布        : 冷冻 ${byZone.frozen} / 冷藏 ${byZone.chilled} / 气调 ${byZone.ca}`);
  console.log(`作业态分布      :`, byStatus);
  console.log(`检疫封存行      : ${quarantine.count}`);
  console.log(`台账版本        : v${state.version} (${state.generationId})`);
  console.log('──────────────────────────────────────────────');
}
