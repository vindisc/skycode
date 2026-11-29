# 开发任务工作流首期实现说明

- **状态**：首期代码已落地（2026-11-29），按 `docs/dev-task-workflow-technical-design.md` 基线实现。
- **范围**：后端 devtask 域（V030/V031 迁移、状态机、隐藏会话执行适配器、对账、订阅与授权投递、REST API）+ 前端开发任务面板。
- **验证**：后端 devtask/session/merge/interaction/controller/authorization/config.database 回归 + smoke + SecurityFilterIntegrationTest 全绿；前端 tsc + vite build + store/api 342 测试全绿。**未做容器端到端真实模型执行验证**（见遗留清单）。

## 提交清单

| 提交 | 内容 |
|---|---|
| `9460d528` | Spike 2：`sessions.session_kind`（V030）+ 集中隐藏会话守卫（loadSession 拒绝内部会话、列表谓词收敛、merge 按列判断） |
| `83ee8a42` | Spike 1/4/5 核心：V031 六表 + 阶段状态机（版本 CAS 幂等）+ 执行适配器（devtask 隐藏会话→Run→QueryEngine）+ 启动/周期对账 + 工作区关联与多仓地图 |
| `5696de16` | Spike 3 + API：任务订阅（同连接多队列）、交互网关（脱敏投递/任务 ACK）、决定协议抽取共享、`/api/dev-tasks` 全量端点 |
| `2d963742` | Spike 6 前端：模式入口、任务中心、详情（阶段/时间线/审批/授权/产物）、useDevTaskChannel |
| （本次） | 工作区地图接入执行输入（首跑/重试重新生成） |

## 关键实现决策（对照方案条目）

1. **阶段审批 vs 工具授权分离**：审批是 `dev_task_approvals` 持久实体（Run 结束后仍有效）；工具授权复用 `interaction_requests`，由 `DevTaskInteractionGateway` 按「session_kind=devtask + run link 归属」路由到任务订阅者，ACK 走 `/app/interaction-received` 的 `taskId` 回退分支，决定走任务 REST。两路径共用 `InteractionDecisionProtocol`（permission-v3 裁决不双份漂移）。
2. **跨 Run 修复计数**：`dev_task_stages.repair_round` 在测试执行阶段 verdict=fail 时 +1；达到 `max_repair_rounds`（任务级，默认 3）后阶段转 `waiting_approval`（REPAIR_LIMIT 审批）。驳回该审批 = 人工授权追加一轮（repair_round -1）。
3. **完成只由 COMPLETION 审批驱动**：验收阶段（恒 MANUAL）通过后仍需人工确认；接受遗留失败（REPAIR_LIMIT approve）会连带生成 TEST_EXCEPTION + COMPLETION 双审批。
4. **对账**：`DevTaskReconciler` 在 ApplicationReadyEvent + 每 60s 运行；以 run_envelopes 持久状态为准，`RunExecutionRegistry` 有活动注册时跳过（不误杀在跑阶段）。中断阶段转 blocked 并落「中断恢复说明」产物，重试时注入。
5. **Run ID 回填**：链接先以 sessionId 占位，`QueryEngine.execute` 返回后从 `ToolUseContext.currentRunId()` 回填（`run_id = session_id` 的占位行也可供对账按会话找回）。
6. **隐藏会话命名**：`devtask-{taskId}-{stageKey}-{attempt}`，`registerDevTaskSession` 写 `permission_mode`（任务设置显式落列，默认 DEFAULT）。

## 遗留清单（后续处理）

按风险从高到低：

1. **端到端未验证**（最重要）：真实 LLM 下「阶段 Run 执行 → DEVTASK_RESULT 解析 → 产物落库 → 审批推进」全链路只验证到单测 mock 层。需要部署容器后人工走一遍任务（建议：小需求任务 + DEFAULT 模式观察授权弹窗）。
2. **exitKind 映射粗糙**：`classifyFailure` 按 stopReason 字符串归类（cancel/max_turns/其他）；INTERACTION_EXPIRED、DEADLINE_EXCEEDED 等退出原因未单独映射，受阻原因文案可能不够精确。
3. **双投递路径并发未写特征测试**：`WebSocketController.redeliverUnacknowledgedInteractions` 与 `DevTaskInteractionGateway.redeliverPending` 都会对未投递 devtask 交互尝试 `markDispatched`；互斥靠 CAS（返回 false 即让路），理论安全，缺并发测试兜底。
4. **深链接未做**（方案 §11 二选一，取「任务中心进入」）：无 URL 路由，刷新丢失当前任务视图（store 内存态）。后续若要做需覆盖刷新/登录回跳/前进后退/未授权。
5. **移动端未专项适配**：面板有 md 断点响应式（双栏/单栏），但未接 `mobileNavTab`、无键盘遮挡处理、未复用 MobileBottomSheet 体系。
6. **删除=归档**：硬删除与隐藏 Session/run_envelopes/run_event_log 的显式清理流程未实现（首期允许；将来实现时注意 run_envelopes 对 sessions 无外键，不会级联）。
7. **地图生成同步阻塞**：`buildWorkspaceMap` 在执行线程同步跑（Files.list + git 进程探测，各 10s 上限）；超大目录会拖慢阶段启动。可异步化或限深。
8. **默认根登记拒绝路径未单测**：`associate` 的策略拒绝分支（关联继续 + 警告文案）依赖 `ProjectWorkspaceService` 真实策略，未覆盖单测。
9. **前端 e2e 未跑**：Playwright 用例未新增（现有 36 个 spec 依赖部署实例）；手动验收时注意 `skycode.workbench.default-view` localStorage 干扰。

## UI 与产物可见性修订（2026-11-29，第二轮，`03e42141`）

按《开发任务工作台 UI 与产物可见性修订方案》完成：

- **外壳隔离**：`AppLayout shell="devtask"` 变体——开发任务模式不渲染旧 Sidebar/Inspector/StatusBar/旧移动导航，主内容独占全宽；`Header sessionNavHidden` 隐藏旧会话导航。默认聊天分支零改动（隔离测试覆盖）。
- **产物刷新闭环**（原「阶段通过但资料 (0)」根因修复）：store 请求代次保护（乱序/迟到响应不覆盖、切换任务不污染）+ 失败保留旧数据与重试提示 + 300ms 去抖；`useDevTaskChannel` 按事件类型过滤（`stage_run_finished/passed/blocked/reconciled` 触发拉取），重连后整体校准。
- **详情纵向重排**：摘要（需求可折叠）→ 阶段进度 chip → 审批/授权 → 阶段工作区（焦点优先级 running>waiting_approval>blocked/failed>最近完成>下一待执行，可点击切换）→ 次级时间线/资料历史；整页唯一主滚动容器；发言框 textarea 自动增高（1~5 行、无 resize 手柄/内嵌滚动条）。
- **产物卡**：按类型分组、版本区分（最新默认展开+徽章）；顺带修复 `new Set(string)` 拆字符 bug（会导致任何版本都不展开）；「已通过但无产物」显示诊断空态。
- 测试：AppLayout 隔离 / store 代次与失败保留 / channel 过滤 / 详情产物区共 16 用例；前端全量 1357 通过。

## 已知不改（首期边界，与方案一致）

- Bash/filesystem 无目录强隔离——UI 已明示 DEFAULT/AUTO_APPROVE 差异与授权共享范围。
- 多仓 Git 抽象不做：根目录即 cwd，各仓操作经 Bash 子目录。
- Run 事件保留期短于任务周期：任务时间线/审批/产物全部独立持久化，不依赖 run_event_log。
