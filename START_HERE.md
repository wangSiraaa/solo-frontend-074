# 冷链多温区万行台账与出库审批系统 —— 入口

完整工程位于 **[`cold-ledger/`](./cold-ledger/README.md)**（零构建、原生 ESM、应用运行时零第三方依赖；无任何编译后的静态资产）。

## 快速运行

```bash
cd /workspace/cold-ledger
npm start                 # 启动本机服务 http://127.0.0.1:8787
#   /                      首页：仅三张温区汇总卡
#   /ledger.html           万行台账明细（进入后动态加载虚拟滚动组件）
#   /approval.html         出库审批端（版本/检疫/车位三闸 + 票据）
#   /legacy-repro.html     历史老毛病复演台（焦点钻表头 + 慢回包倒灌）

npm run gen               # 后台种子进程：预设种子即时构造 12004 行（约 20~40ms）
npm run verify            # 三项查证自动化（Playwright + 真实 Chromium，70 项断言）
```

## 查证结论（最近一次本机运行：70/70 全部通过，退出码 0）

完整证据见 [`cold-ledger/VERIFICATION_REPORT.md`](./cold-ledger/VERIFICATION_REPORT.md)
与 [`cold-ledger/reports/verification-report.md`](./cold-ledger/reports/verification-report.md)
（含 `reports/screenshots/01..11-*.png` 截图与 `reports/server.log`）。

- 老毛病可复演：旧键盘逻辑选中行被固定表头压住 **40px**；无守卫旧查询慢回包倒灌，回车锁定 `OLD-A-*` 错批。
- 优化后：57 次键盘巡航 **0 遮挡**；连续狂点 5 个乱序延迟筛选后，画面与回车审批货批严格等于最后一次筛选。
- 审批端顺序验毕：台账换代 v1→v2、晚到视图 `STALE_LEDGER_VIEW` 拒收、检疫封库 `QUARANTINE_LOCKED`、车位用光 `DOCK_FULL`、邻区富余放行；既往 3 张票据 405 禁改、内容与 JSONL 字节前缀/SHA-256 分毫不动。
- 资源与性能：首页冷启应用资源 **27.41 KB**（限 124 KB，虚拟表 chunk 12.22 KB 按需动态加载）；8 趟温区来回 GC 后堆涨 **+0.66 MB**（限 14 MB）；Arrow P90 **2.2ms**、跳行 P90 **19.0/18.5ms**、切条件 P90 **1.6/1.5ms**（均 < 22ms）。

> 无 root 的 Debian 容器中，查证脚本已自动探测 `/home/node/syslibs` 下解压的 Chromium 依赖库与 `/home/node/.cache/ms-playwright` 浏览器缓存；在其他机器上可按 README 安装 `playwright` 与 Chromium 系统依赖后直接 `npm run verify`。
