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

## 空间型工作台（2026-11-29 第三轮，`a7438563`）

按《开发任务空间型工作台需求与技术方案》完成（阶段 A/B/C 代码与测试；真实浏览器人工验收待用户执行）：

- **三栏布局**（`DevTaskWorkspaceLayout`，单 DOM 响应式重排）：≥1440px Grid「左列（任务概览+产物导航）｜中央（阶段工作区）｜右（完整流程图）」；<1440px 单列流（横向流程步骤置顶）。中央最小宽度受 `minmax(560px,1fr)` 保护；整页仍是一个主纵向滚动容器。
- **工作流图**（`DevTaskWorkflowMap`）：只读六阶段状态图——状态严格映射服务端 `stages`（文字标签+图标，不只靠颜色）；running 受控呼吸/流光全部 `motion-safe:`（尊重 prefers-reduced-motion），无真实 running 不播动效；节点为 button（Enter/Space 选中）只切换查看焦点；横竖两种朝向分别 aria-label「流程步骤」/「任务流程」。
- **产物导航**（`DevTaskArtifactNavigator`）：按阶段分组、版本与「新」标记；点击定位中央对应阶段并展开产物（`ArtifactFocus` 提升至 Workbench，nonce 支持重复定位）；三态（刷新中/空/失败保留+重试）。
- **顶栏合并**：AppLayout devtask 外壳不再渲染全局 Header；DevTaskWorkbench 自带顶栏 + `DevTaskToolbarMenu` 紧凑菜单（MCP/记忆/Skill/设置复用全局 dialogStore，外点/Esc 关闭）；旧聊天模式 Header 不变（隔离测试更新）。
- **选择语义**：`pickFocusStage` 抽至 `stageSelection.ts`；用户手动选择不被焦点优先级抢回，任务切换统一重置；「开始阶段」按钮绑定焦点阶段常驻中央顶部（与后端 startStage=第一个未完结阶段语义一致，避免选中≠启动的错位）。
- **实现踩坑**：首版布局渲染两份 DOM（单列流+三栏各一份）导致重复 id/aria 与测试重复匹配——改为单 DOM + Grid col/row-start 响应式摆放。
- 测试：新增/更新 11 用例；前端全量 1364 通过。

## 分支流程图升级（2026-11-29 第四轮，`3bae1903`）

按新版空间型工作台方案把右栏从阶段列表升级为有向流程图并部署：

- `workflowModel.ts` 纯函数：判断映射（pending 非当前=未到达 / 当前=待判断 / 已开始=是 / skipped=否+skipReason）、修复回路轮数、轮数耗尽转人工、通过边；主干边 running 优先于 done（修复了优先级短路 bug）。
- `DevTaskWorkflowMap`：固定 viewBox 纵向主干+右侧旁路通道；SVG 画边/菱形 + HTML 节点（键盘/aria 完整）；开始节点、六阶段、两个判断菱形、人工确认节点；否旁路虚线仅在服务端确认 skip 后高亮加粗；测试失败自环回路显示当前/上限/剩余轮数；动效全部 motion-safe。
- GateNotice 判断详情条：选中技术方案/测试方案时中央展示问题、分支状态与审计理由；跳过/开始仍在阶段工作区。
- 右栏加宽 minmax(340,420)，中央最小 520；窄屏横向步骤条保留 ◇ 判断语义与回路标签。
- 测试：workflowModel 8 用例 + 组件适配；前端全量 1372 通过。

## 实测反馈修订（2026-11-29 第五轮，`d3c7c490`）

四个实测问题全部修复并部署：

1. **三栏同滚** → ≥1440px 三栏受视口高度约束（外层 overflow-hidden + grid h-full），中央列唯一 overflow-y-auto；左栏/流程图常驻。纵向流程图纯 SVG 化（preserveAspectRatio="xMidYMin meet"）随右栏高度等比完整显示。
2. **菱形无选中反馈/无决策入口** → SelectedNode 联合焦点（stage|gate 独立）；菱形选中双描边 + aria-pressed；中央统一分支决策卡（DevTaskGateDecisionCard）：「是，开始{阶段}」「否，本次不需要（理由必填）」。
3. **「没有可开始的阶段」根因修复** → pickFocusStage 优先级改为 running→waiting→blocked/failed→下一个待执行→最近完成（原 lastPassed 遮蔽 nextPending）。
4. **阶段级启动 API** → POST /api/dev-tasks/{taskId}/stages/{stageId}/start：仅当目标为 firstOpenStage 且 pending 时启动，否则 409 DEVTASK_STAGE_NOT_CURRENT；「是」精确启动菱形所指阶段。

附带：产物导航摘要化（每组默认最新 1 条 + 查看全部切中央资料标签）；后端 21 测试、前端 1377 测试全绿。

## 已知不改（首期边界，与方案一致）

- Bash/filesystem 无目录强隔离——UI 已明示 DEFAULT/AUTO_APPROVE 差异与授权共享范围。
- 多仓 Git 抽象不做：根目录即 cwd，各仓操作经 Bash 子目录。
- Run 事件保留期短于任务周期：任务时间线/审批/产物全部独立持久化，不依赖 run_event_log。

## 测试用例与执行证据

测试方案可以为已有的命令行断言生成用例。每条用例有稳定编号、业务规则、执行命令和预期退出码。审批方案后，测试执行按这些用例运行。工作台在测试执行阶段的交付物中展示每条用例的实际退出码和状态。旧任务和跳过测试方案的任务仍可按原流程执行。

复测沿用已通过审批的用例。每次执行独立保留一份证据，便于比较同一编号在修复前后的状态。用例状态由实际工具执行记录判定；受阻和未执行都不能作为通过证据。命令需要包含能判断业务预期的断言，例如 `node --test price.test.cjs`，命令退出码只是这条断言的执行结果。
