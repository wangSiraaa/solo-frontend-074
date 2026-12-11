# 冷链多温区台账 · 三项查证报告

- 生成时间：2026-12-11T03:30:43.161Z
- 运行环境：Node v20.20.2 · linux/arm64 · Playwright 1.48.2 · Chromium 130.0.6723.31
- 断言结果：**70 通过 / 0 失败 / 共 70 项**

## 一、查证结论速览

| 查证 | 关键指标 | 阈值 | 实测 | 结论 |
| --- | --- | --- | --- | --- |
| 首页冷启传输 | 应用资源字节 | ≤124 KB | 27.41 KB（28064 B） | ✅ |
| 键盘巡航遮挡 | 违规次数 / 样本 | 0 | 0 / 57（最小净距 0 px） | ✅ |
| 急切筛选串批 | 最终温区/选中批 | 严格=最后筛选 | chilled/pending · PC2612-RC-000011 | ✅ |
| 八趟温区堆涨 | usedJSHeapSize 增量 | ≤14 MB | 0.66 MB | ✅ |
| 跳行 P90（两轮） | performance.now 包络 | <22 ms | 19 / 18.5 ms（n=40,40） | ✅ |
| 切条件 P90（两轮） | 含本地查询+渲染 | <22 ms | 1.6 / 1.5 ms（n=60,60） | ✅ |

## 二、三项查证与断言明细

### 后台种子进程

| 结果 | 断言 | 关键实测 |
| --- | --- | --- |
| ✅ | 预设种子即时构造 ≥10000 行 | `{"rows":12004,"buildMs":22,"seed":20261211}` |
| ✅ | 构造耗时为即时级别（<500ms） | `{"buildMs":22}` |
| ✅ | 四个固定情景货批齐备 |  |

### 复演-焦点钻表头

| 结果 | 断言 | 关键实测 |
| --- | --- | --- |
| ✅ | 旧逻辑连按30次↓后选中行被固定表头压住≥12px（老毛病成功复演） | `{"index":30,"batch":"OLD2612-FZ-00031","rowTop":67.59,"rowBottom":107.59,"headerBottom":107.59,"boxTop":66.59,"occludedPx":40,"occluded":true,"scrollTop":1240,"mountedRows":10000,"buildMs":51.6}` |

### 复演-真实按键

| 结果 | 断言 | 关键实测 |
| --- | --- | --- |
| ✅ | 真实 ArrowDown 巡航同样出现表头遮挡 | `{"index":16,"batch":"OLD2612-FZ-00017","rowTop":67.59,"rowBottom":107.59,"headerBottom":107.59,"boxTop":66.59,"occludedPx":40,"occluded":true,"scrollTop":680,"mountedRows":10000,"buildMs":51.6}` |

### 复演-慢回包倒灌

| 结果 | 断言 | 关键实测 |
| --- | --- | --- |
| ✅ | A慢包晚到覆盖B新筛选，回车锁定OLD-A批次（串批成功复演） | `{"lockedBatch":"OLD-A-BATCH-0001","renderedFilter":"A","activeFilter":"B","crossBatch":true,"reproduced":true}` |

### 复演台

| 结果 | 断言 | 关键实测 |
| --- | --- | --- |
| ✅ | 复演页面无未捕获 JS 错误 | `[]` |

### 冷启传输

| 结果 | 断言 | 关键实测 |
| --- | --- | --- |
| ✅ | 首页应用资源（HTML+CSS+JS，不含API数据）≤ 124KB | `{"appTransferKiB":27.41,"limitKiB":124,"files":[{"file":"styles.css","transferKB":19.4},{"file":"home.js","transferKB":3.05},{"file":"api.js","transferKB":1.62}]}` |

### 首页形态

| 结果 | 断言 | 关键实测 |
| --- | --- | --- |
| ✅ | 首页只呈现 3 张温区汇总卡 |  |
| ✅ | 首页不存在虚拟表格节点 |  |
| ✅ | 三张卡分别为冷冻/冷藏/气调 | `["冷冻区","冷藏区","气调区"]` |

### 按需加载

| 结果 | 断言 | 关键实测 |
| --- | --- | --- |
| ✅ | 首页未预载 virtual-table 虚拟滚动组件 | `{"requestedVirtual":[]}` |
| ✅ | 进入明细表后动态 import 虚拟滚动组件 | `{"transferSize":12509,"encodedBodySize":12209}` |

### 万行台账

| 结果 | 断言 | 关键实测 |
| --- | --- | --- |
| ✅ | 服务端台账总量 ≥ 12000（URL 带 zone=frozen 时 debug.total 为该温区切片 4607） | `{"globalTotal":12004,"frozenSlice":4607}` |

### 虚拟挂载

| 结果 | 断言 | 关键实测 |
| --- | --- | --- |
| ✅ | 真实挂载数据行处于低位（≤48） | `{"mountedRows":24}` |
| ✅ | 首屏挂载行全部属于初始温区 frozen | `["frozen"]` |
| ✅ | 整页 DOM 节点数远低于万行全量（<3000） | `{"domCount":652}` |

### 键盘巡航零遮挡

| 结果 | 断言 | 关键实测 |
| --- | --- | --- |
| ✅ | 57 次逐行/翻页/首尾/跳行后，焦点行全部完整位于固定表头下方与视口内 | `{"samples":57,"violations":0,"minClearancePx":0,"violationDetail":[]}` |

### 键盘巡航几何

| 结果 | 断言 | 关键实测 |
| --- | --- | --- |
| ✅ | 最小安全净距 ≥ 0（无任何像素级压盖） | `{"minClearancePx":0}` |

### 行列双向冻结

| 结果 | 断言 | 关键实测 |
| --- | --- | --- |
| ✅ | 纵向滚动后固定表头 th 仍贴顶（|偏移|≤1px） | `{"headerThOffsetTop":0,"stickyColOffsets":[0,64],"bodyStickyLeftOffset":0,"scrollLeft":300,"scrollTop":2200}` |
| ✅ | 横向滚动后前两冻结列仍贴左（偏移≈0/64px） | `{"headerThOffsetTop":0,"stickyColOffsets":[0,64],"bodyStickyLeftOffset":0,"scrollLeft":300,"scrollTop":2200}` |

### 急切筛选-最终条件

| 结果 | 断言 | 关键实测 |
| --- | --- | --- |
| ✅ | 狂点序列后控制器条件严格等于最后一次（chilled/pending） | `{"zone":"chilled","status":"pending","type":"all","q":""}` |

### 急切筛选-画面不串批

| 结果 | 断言 | 关键实测 |
| --- | --- | --- |
| ✅ | 挂载行全部属于最后温区 chilled | `["chilled"]` |

### 急切筛选-选中批对应

| 结果 | 断言 | 关键实测 |
| --- | --- | --- |
| ✅ | 当前选中货批属于最后筛选 chilled | `{"selectedBatch":"PC2612-RC-000011","selectedZone":"chilled"}` |

### 闸门序号守卫

| 结果 | 断言 | 关键实测 |
| --- | --- | --- |
| ✅ | 乱序旧回包被序号守卫丢弃、仅最新一代落地，且旧 controller 已 abort | `{"events":["drop:frozen-slow","apply:chilled-fast","drop:frozen-slow-late"],"currentSeq":2,"oldAborted":true,"newAborted":false}` |

### 回车锁定严丝合缝

| 结果 | 断言 | 关键实测 |
| --- | --- | --- |
| ✅ | 回车跳转审批端携带的货批号 == 最后筛选下的选中行货批 | `{"ledgerSelected":"PC2612-RC-000011","approvalBatch":"PC2612-RC-000011","approvalVersion":"1","ctxCanIssue":false}` |

### 回车锁定版本

| 结果 | 断言 | 关键实测 |
| --- | --- | --- |
| ✅ | 审批端携带版本 == 当前台账版本 | `{"apVersion":"1","ledgerVersion":1}` |

### 审批端上下文一致

| 结果 | 断言 | 关键实测 |
| --- | --- | --- |
| ✅ | 审批端载入的正是该货批且版本闸通过 | `{"ctxBatch":"PC2612-RC-000011","versionPass":true}` |

### 优化后台账

| 结果 | 断言 | 关键实测 |
| --- | --- | --- |
| ✅ | 台账页全程无未捕获 JS 错误 | `[]` |

### 堆涨测量环境

| 结果 | 断言 | 关键实测 |
| --- | --- | --- |
| ✅ | Chromium 暴露 gc 且 performance.memory 可用 | `{"hasExposeGC":true,"heap0Bytes":1274946}` |

### 八趟温区回收

| 结果 | 断言 | 关键实测 |
| --- | --- | --- |
| ✅ | 8 趟温区来回 + 巡航后 JS 堆涨 ≤ 14MB | `{"growthMB":0.66,"heap0MB":1.22,"heap1MB":1.88,"cache":{"contexts":4,"maxContexts":6,"windows":11,"rowsCached":1133,"maxRowsUpperBound":8640,"hits":5,"misses":4,"evictions":0},"mountedRows":24,"domNodes":652}` |

### 缓存有界

| 结果 | 断言 | 关键实测 |
| --- | --- | --- |
| ✅ | 冷热池上下文数 ≤ 上限 6 | `{"contexts":4,"maxContexts":6,"windows":11,"rowsCached":1133,"maxRowsUpperBound":8640,"hits":5,"misses":4,"evictions":0}` |

### 节点低位保持

| 结果 | 断言 | 关键实测 |
| --- | --- | --- |
| ✅ | 折腾后挂载数据行仍 ≤48 | `{"mountedRows":24}` |

### P90-键盘逐行

| 结果 | 断言 | 关键实测 |
| --- | --- | --- |
| ✅ | Arrow 逐行 70 次 P90 < 22ms | `{"n":70,"p50":1.9,"p90":2.2,"p99":3.5,"max":3.5,"avg":1.67}` |

### P90-跳行 第1轮

| 结果 | 断言 | 关键实测 |
| --- | --- | --- |
| ✅ | 行号跳转 40 次 P90 < 22ms | `{"n":40,"p50":10,"p90":19,"p99":37.8,"max":37.8,"avg":12.33}` |

### P90-跳行 第2轮（稳定性）

| 结果 | 断言 | 关键实测 |
| --- | --- | --- |
| ✅ | 行号跳转 40 次 P90 < 22ms | `{"n":40,"p50":9.8,"p90":18.5,"p99":25.3,"max":25.3,"avg":11.8}` |

### P90-切条件 第1轮

| 结果 | 断言 | 关键实测 |
| --- | --- | --- |
| ✅ | 高频温区/作业态切换 60 次 P90 < 22ms | `{"n":60,"p50":1.2,"p90":1.6,"p99":22,"max":22,"avg":2.23}` |

### P90-切条件 第2轮（稳定性）

| 结果 | 断言 | 关键实测 |
| --- | --- | --- |
| ✅ | 高频温区/作业态切换 60 次 P90 < 22ms | `{"n":60,"p50":1.3,"p90":1.5,"p99":18.2,"max":18.2,"avg":1.57}` |

### P90-切条件(对抗冷查询)

| 结果 | 断言 | 关键实测 |
| --- | --- | --- |
| ✅ | 48 个互异条件连续切换（缓存反复失效）P90 < 26ms 的压力上限 | `{"n":48,"p50":4.8,"p90":21.8,"p99":25.4,"max":25.4,"avg":11.23}` |

### 既往票据准备

| 结果 | 断言 | 关键实测 |
| --- | --- | --- |
| ✅ | 为 PC-SCEN-OK-0002 创建 v1 生效票据 | `{"status":201}` |
| ✅ | 为 PC2612-RC-000026 创建 v1 生效票据 | `{"status":201}` |
| ✅ | 为 PC2612-CA-000022 创建 v1 生效票据 | `{"status":201}` |
| ✅ | 恰好 3 张既往票据入档 | `{"count":3}` |

### 审批-台账换代

| 结果 | 断言 | 关键实测 |
| --- | --- | --- |
| ✅ | 追加160条流水后版本 v1→v2、总量 12004→12164 | `{"appended":160,"version":2,"generationId":"LDG-20261211-v2","total":12164}` |
| ✅ | 健康检查反映新版本与新总量 | `{"ok":true,"time":"2026-12-11T03:30:41.461Z","version":2,"total":12164}` |

### 审批-晚到视图

| 结果 | 断言 | 关键实测 |
| --- | --- | --- |
| ✅ | v1 视图审查上下文标记 versionFresh=false 且阻断项含 version | `{"versionPass":false,"blockers":["version"]}` |

### 审批-晚到视图拒收

| 结果 | 断言 | 关键实测 |
| --- | --- | --- |
| ✅ | 用旧版本 v1 签发被 409 STALE_LEDGER_VIEW 拒绝并告知当前版本 | `{"status":409,"code":"STALE_LEDGER_VIEW"}` |
| ✅ | 拒收未产生任何票据（仍为 3 张既往票） | `{"total":3}` |

### 审批-同批新单

| 结果 | 断言 | 关键实测 |
| --- | --- | --- |
| ✅ | 同一货批在台账 v2 下可另开新单 201 | `{"status":201}` |

### 审批-新旧单并存

| 结果 | 断言 | 关键实测 |
| --- | --- | --- |
| ✅ | O2 同批货在 v1 旧单之外凭 v2 台账另开新单，两单并存且旧单锁死 | `[{"id":"CK20261211033041B635","v":2},{"id":"CK20261211033041D54A","v":1}]` |

### 审批-检疫封库上下文

| 结果 | 断言 | 关键实测 |
| --- | --- | --- |
| ✅ | Q 批检疫闸阻断、车位闸通过 | `{"q":"检疫封存锁扣紧，该货批禁止出库","dock":"冷冻月台 02 余位 8/12，可装车"}` |

### 审批-检疫封库拦截

| 结果 | 断言 | 关键实测 |
| --- | --- | --- |
| ✅ | 检疫锁扣紧时签发 409 QUARANTINE_LOCKED | `{"code":"QUARANTINE_LOCKED"}` |

### 审批-检疫开关联动

| 结果 | 断言 | 关键实测 |
| --- | --- | --- |
| ✅ | 解除封存后检疫闸通过且整体可签发（车位仍富余） | `{"canIssue":true,"blockers":[]}` |

### 审批-检疫开关复扣

| 结果 | 断言 | 关键实测 |
| --- | --- | --- |
| ✅ | 重新扣紧后签发再次被 QUARANTINE_LOCKED 挡掉 |  |

### 审批-车位用光上下文

| 结果 | 断言 | 关键实测 |
| --- | --- | --- |
| ✅ | D 批所在冷冻月台01 余数 0，车位闸阻断、检疫闸通过 | `{"id":"dock","label":"月台装车位余数","pass":false,"dockId":"DK-FZ-A","dockName":"冷冻月台 01","areaId":"FZ-A","capacity":10,"occupied":10,"remaining":0,"detail":"冷冻月台 01 车位已用光（占用 10/10），禁止派车"}` |

### 审批-车位用光拦截

| 结果 | 断言 | 关键实测 |
| --- | --- | --- |
| ✅ | 月台满位时签发 409 DOCK_FULL | `{"code":"DOCK_FULL"}` |

### 审批-邻区车位也用光

| 结果 | 断言 | 关键实测 |
| --- | --- | --- |
| ✅ | FZ-B 基准占用设为满容量后 O1 被 DOCK_FULL 拦截 | `{"remaining":0,"code":"DOCK_FULL"}` |

### 审批-邻区敞开放行

| 结果 | 断言 | 关键实测 |
| --- | --- | --- |
| ✅ | 恢复余位后相邻 FZ-B 的 O1 签发 201，月台余数 8→7 入账 | `{"versionPass":true,"quarantineLockedBefore":false,"dockCapacity":12,"dockOccupiedBefore":4,"dockRemainingBefore":8,"dockRemainingAfter":7}` |

### 审批-防重复签发

| 结果 | 断言 | 关键实测 |
| --- | --- | --- |
| ✅ | 同批同版本已有生效单时再次签发 409 ORDER_ALREADY_EFFECTIVE | `{"code":"ORDER_ALREADY_EFFECTIVE"}` |

### 票据锁死

| 结果 | 断言 | 关键实测 |
| --- | --- | --- |
| ✅ | 既往 3 张票据 PUT/PATCH/DELETE 全 405，且 GET 内容与签发时逐字段一致 | `[{"method":"PUT","status":405},{"method":"PATCH","status":405},{"method":"DELETE","status":405},{"method":"PUT","status":405},{"method":"PATCH","status":405},{"method":"DELETE","status":405},{"method":"PUT","status":405}` |

### 票据只追加

| 结果 | 断言 | 关键实测 |
| --- | --- | --- |
| ✅ | orders.jsonl 以原 3 行日志为字节前缀，旧行逐行保留、哈希不变 | `{"priorHash":"4995f56e445393d42ecacb54e41eb635872d98fff83dc5ffa1e4ffcb8b06c82f","hashAfterPrefix":"4995f56e445393d42ecacb54e41eb635872d98fff83dc5ffa1e4ffcb8b06c82f","prefixIntact":true,"linesIntact":true}` |

### 审批流程计数

| 结果 | 断言 | 关键实测 |
| --- | --- | --- |
| ✅ | API 查证结束时共 5 张票据（3 既往 + O2-v2 新单 + O1） | `{"total":5}` |

### 审批UI-晚到视图

| 结果 | 断言 | 关键实测 |
| --- | --- | --- |
| ✅ | UI 显示“晚到视图拒收”横幅且签发按钮禁用 | `{"staleBanner":"⚠ 晚到视图拒收：视图基于 v1，当前台账已换代至 v2，晚到视图必须拒收。请重新载入最新台账后再签发，旧视图的回车锁定不作数。 载入最新 v2","staleDisabled":true}` |

### 审批UI-禁用不发单

| 结果 | 断言 | 关键实测 |
| --- | --- | --- |
| ✅ | 禁用态点击签发不产生票据 | `{"ordersBeforeUi":5,"ordersAfterStaleClick":5}` |

### 审批UI-检疫封库

| 结果 | 断言 | 关键实测 |
| --- | --- | --- |
| ✅ | 检疫闸卡片为 block 态、签发按钮禁用 | `{"qCard":"check-card block","qBtnDisabled":true}` |

### 审批UI-车位用光

| 结果 | 断言 | 关键实测 |
| --- | --- | --- |
| ✅ | 车位闸卡片 block 且文案含“车位已用光” | `{"dCard":"check-card block","dDetail":"冷冻月台 01 车位已用光（占用 10/10），禁止派车"}` |

### 审批UI-候选货批

| 结果 | 断言 | 关键实测 |
| --- | --- | --- |
| ✅ | 找到未签发过的富余月台候选批用于 UI 签发 | `{"batch":"PC2612-RC-000029","dock":"DK-RC-A"}` |

### 审批UI-签发成功

| 结果 | 断言 | 关键实测 |
| --- | --- | --- |
| ✅ | 点击签发后出现成功回执，票据落库且货批/版本一致 | `{"receiptId":"CK20261211033042CAA3","uiBatch":"PC2612-RC-000029"}` |

### 审批UI-票据列表

| 结果 | 断言 | 关键实测 |
| --- | --- | --- |
| ✅ | 审批端票据表展示全部 6 张票据 | `{"rowCount":6}` |

### 审批端UI

| 结果 | 断言 | 关键实测 |
| --- | --- | --- |
| ✅ | 审批端全程无未捕获 JS 错误 | `[]` |

## 三、性能采样分布

| 采样组 | n | P50(ms) | P90(ms) | P99(ms) | Max(ms) | Avg(ms) |
| --- | --- | --- | --- | --- | --- | --- |
| 键盘 Arrow | 70 | 1.9 | **2.2** | 3.5 | 3.5 | 1.67 |
| 跳行 第1轮 | 40 | 10 | **19** | 37.8 | 37.8 | 12.33 |
| 跳行 第2轮 | 40 | 9.8 | **18.5** | 25.3 | 25.3 | 11.8 |
| 切条件 高频流 第1轮(60次) | 60 | 1.2 | **1.6** | 22 | 22 | 2.23 |
| 切条件 高频流 第2轮(60次) | 60 | 1.3 | **1.5** | 18.2 | 18.2 | 1.57 |
| 切条件 对抗冷查询 48连(参考) | 48 | 4.8 | **21.8** | 25.4 | 25.4 | 11.23 |

## 四、冷启资源清单（首页）

| 文件 | 传输 KB |
| --- | --- |
| styles.css | 19.4 |
| home.js | 3.05 |
| api.js | 1.62 |
| **合计应用资源** | **27.41 KB** |

虚拟滚动组件动态 chunk：12.22 KB（进入明细页后才请求）

## 五、截图证据

- [01-legacy-occlusion.png](screenshots/01-legacy-occlusion.png)
- [02-legacy-race.png](screenshots/02-legacy-race.png)
- [03-home-cards.png](screenshots/03-home-cards.png)
- [04-ledger-keyboard-cruise.png](screenshots/04-ledger-keyboard-cruise.png)
- [05-enter-approval-locked.png](screenshots/05-enter-approval-locked.png)
- [06-perf-ledger.png](screenshots/06-perf-ledger.png)
- [07-approval-stale-view.png](screenshots/07-approval-stale-view.png)
- [08-approval-quarantine.png](screenshots/08-approval-quarantine.png)
- [09-approval-dock-full.png](screenshots/09-approval-dock-full.png)
- [10-approval-ready.png](screenshots/10-approval-ready.png)
- [11-approval-success.png](screenshots/11-approval-success.png)

## 六、架构取舍（缓存派 + 在途作废底线）

面对频繁切温区的两种权衡，本系统明断采用 **「版本化定额冷热池（缓存派）」**，并把彻底派的在途作废/序号守卫作为不可妥协的正确性底线：

- **回切顺手**：6 个筛选上下文、每上下文 12 个 120 行窗口的 LRU 冷热池，切回刚看过的温区/作业态零请求秒开；
- **内存有界**：只缓存轻量行对象、绝不缓存 DOM（挂载行始终 ~30），上限 `6×12×120=8640` 行对象，LRU 逐出；八趟来回 GC 后堆涨实测 ≤14MB；
- **版本失效边界**：缓存键含台账版本，换代即 `invalidateVersion` 清空旧池；审批端旧版本视图一律 `STALE_LEDGER_VIEW` 拒收；
- **绝无串味**：每次条件变动 `QueryGate.next()`  abort 上一笔并递增序号，响应落地前 `isLatest` 双检；复演台保留无守卫旧实现对照，证实老毛病可复现、新系统零串批；
- **票据锁死**：生效单据仅追加写 `orders.jsonl`，无 PUT/PATCH/DELETE 路由（405），同批同版本防重复，台账换代后允许凭新版本另开新单。
