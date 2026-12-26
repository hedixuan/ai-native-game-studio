# Workflow Runtime 技术选型

> 文档状态：候选方案比较
> 版本：0.2.0
> 更新日期：2026-12-25

## 1. 选型目标

平台 Workflow 不是简单的任务队列。它需要支持：
- 版本化 Workflow Definition、Node、Edge、控制流和数据依赖。
- 长时间运行、人工输入、Review、Approval 和等待外部事件。
- 并行分支、条件、Join、Subworkflow 和动态任务分配。
- TaskRun 创建、等待、重试、取消和结果结算。
- Agent 执行与 Workflow 控制分离。
- 进程崩溃、Worker 重启、节点离线后的恢复。
- Workflow Definition 升级后，运行中的旧实例保持原定义语义。
- 用户可以可视化查看运行路径、暂停、恢复、取消和人工介入。

核心约束：平台拥有 Workflow Definition / Run / NodeRun 的领域身份与用户可见事实。第三方 Durable Execution Engine 若被采用，只负责持久化执行和恢复，不成为产品领域模型或最终授权系统。

## 2. 候选方案

| 方案 | 优势 | 成本 / 风险 | 适配判断 |
|---|---|---|---|
| PostgreSQL 自研 Workflow Runtime | 与现有模块化单体、TaskRun、Outbox、Lease、Repository 直接整合；部署少；领域控制强 | 需要自行正确实现持久化状态机、定时器、等待信号、恢复、取消、版本迁移、并发和历史回放 | 首发轻量流程可用；必须评估长期维护成本 |
| Temporal | Durable Workflow、Activity、Event History、重试、定时器、信号和 Worker 版本化；TypeScript SDK；MIT | 需部署 Temporal Service 与 Worker；Workflow 必须确定性重放；业务对象和 Temporal History 需要映射 | 长时、复杂和高可靠流程的重要候选 |
| Restate | Durable async/await、Services、Virtual Objects、Workflows、Queues；TypeScript SDK；可自托管 | Runtime 为 BSL License，需评估许可证边界；需要额外 Runtime 服务和运维；与现有数据库状态模型需集成 | 技术上值得比较，许可证是首要门槛 |
| LangGraph JS | Agent Graph、Checkpoint、Human-in-the-loop、状态回溯和 Postgres Checkpointer | 主要面向 Agent 内部图执行；与业务 Workflow 重叠；不同 Durability Mode 保证不同 | 不作为业务 Workflow 的默认引擎 |

## 3. PostgreSQL 自研 Runtime

现有基础设施已有 PostgreSQL、Outbox、Inbox、Worker Loop、Lease 和 fencing token 原型，可作为自研 Runtime 的基础。

需要补齐：
- WorkflowRun / WorkflowNodeRun 的持久化状态机。
- 定时器与延迟调度。
- 等待外部事件 / 人工输入的持久化订阅。
- 并行分支与 Join 的原子状态迁移。
- 节点重试、超时、取消与补偿。
- Workflow Definition Version 与运行实例绑定。
- Worker 崩溃恢复和事件重放 / 状态重建。
- 可解释的执行历史和运行可视化数据。

优点是无额外 Durable Execution 服务、与平台事务边界一致、数据所有权清晰。风险是容易低估复杂度：一个可运行的状态机不等于成熟 Durable Workflow Runtime。尤其定时器、长时间等待、代码升级和取消语义需要严谨实现。

**判断：** 不应因为已有 Worker / Outbox 原型就默认自研完整 Workflow Engine；原型仅验证了可靠投递和基础任务循环，不代表 Durable Workflow 语义已完成。

## 4. Temporal

Temporal 的 TypeScript SDK 允许使用 async / await 编写 Workflow 和 Activity。Workflow 运行在确定性环境中，外部副作用必须通过 Activity 执行；平台记录 Event History，并在故障后重放 Workflow 代码恢复状态。支持长时间运行、重试、Timer、Signal 和版本化执行。

优势：
- Durable Execution 语义成熟，避免从零构建定时器、历史记录和故障恢复。
- Workflow / Activity 的开发模型适合 TypeScript。
- 可将平台 TaskRun、Node Operation、外部服务调用封装为 Activity。
- Worker 代码与 Temporal Service 分离，执行进程可以按任务队列扩展。
- Temporal Server 和 TypeScript SDK 采用 MIT License。

主要代价：
- 引入独立 Temporal Service 与持久化基础设施；即使小团队单实例也增加部署、备份和监控成本。
- Workflow 代码必须满足确定性要求；数据库查询、模型调用、时间、随机数和外部调用必须经 Activity / Durable API。
- Workflow Definition 更新要处理历史实例的 Replay Compatibility 和 Worker Versioning。
- Temporal Event History 不等于平台产品 Event / Audit / Evidence；仍需同步领域事实。
- Temporal Web UI 不能代替平台自有的 Workflow 可视化工作台。

**关键边界：** Temporal Workflow ID 可映射 WorkflowRun ID；Temporal Activity 负责调用平台 Application Service 或受控 Adapter。平台数据库仍是 Project、Task、Artifact、Approval 和 Acceptance 的权威来源。


### 4.1 Temporal Worker 版本化的实施约束

Temporal 的 Workflow 必须满足确定性重放。Workflow 代码发生会改变 Command 序列的变更时，不能直接假设旧执行可由新 Worker 无缝接管。

当前 Worker Versioning 已于 2026-03-30 进入 GA。若原型采用 Temporal，应使用 Worker Deployment Version、Pinned / Auto-Upgrade 行为与 `workerDeploymentOptions` 验证版本隔离；不得继续使用已弃用的旧 `useVersioning` / Build ID 配置。Pinned Workflow 固定在启动时的 Worker Deployment Version；Auto-Upgrade 可在 Workflow Task 边界升级，但仍需 Replay Compatibility。若部署环境无法采用版本化 Worker，再评估 Patching，并将历史兼容代码的保留周期纳入维护成本。

平台的 Workflow Definition Version 与 Temporal Worker Deployment Version 是两个独立版本：
- 平台 Definition Version 固定用户设计的节点、边、参数和业务语义。
- Temporal Worker Version 固定执行这些定义的编译器 / Runtime 代码版本。
- 启动 WorkflowRun 时必须同时固定两类引用，避免只固定图定义却无法重现执行代码。

Temporal Event History 仍然只是执行恢复依据，不替代平台 WorkflowRun、WorkflowNodeRun、Audit 或 Evidence。

### 4.2 当前版本与部署基线

- TypeScript SDK 当前候选版本：所有 `@temporalio/*` 子包统一锁定 `1.28.0`；不得混用不同版本。
- SDK 官方支持 Node.js 22 / 24 / 26；项目首发以 Node.js 24 验证。
- Temporal Server 当前候选基线：`1.33.0`。该版本部署前必须先将 PostgreSQL Visibility Schema 更新到 v1.15；不可只升级 Server 镜像而跳过 Schema Migration。
- Temporal 官方在 2026-12-18 发布的安全公告要求受影响的 Server 版本升级到修复版本；本项目不以 1.29.x、1.30.x 或未修复的 1.31 / 1.32 补丁版本作为新部署基线，候选固定为 1.33.0。
- 小型自托管部署可先验证 PostgreSQL 同时承担 Persistence 与 Visibility，不预先引入 Elasticsearch；但需确认 PostgreSQL 18 的 Schema、查询计划、备份恢复和资源占用。
- Temporal 可通过 Docker Compose 自托管，Server 与 Worker 分离；这仍然是额外 Durable Execution 服务，不应将其成本描述为“只增加一个 npm 包”。

### 4.3 Activity、消息与取消语义

- Workflow 代码必须确定性；数据库查询、模型调用、文件系统、外部 API 和其他非确定性副作用必须放在 Activity 中。
- Activity 默认会按 Retry Policy 重试；Workflow 本身默认不自动重试。必须显式配置最大尝试次数、退避、超时和不可重试错误分类。
- Activity 可能在外部副作用完成、但结果尚未写入 Temporal History 时被重试。Activity 必须使用稳定幂等键；推荐由 WorkflowRun ID + Activity ID 派生，并由平台 Operation Store 进行去重和 Reconcile。
- Signal 是异步单向消息，调用方不能等待 Handler 的处理结果；Update 是可追踪的同步消息，支持 Validator 拒绝请求并返回处理结果。平台人工审批若要求确认接受 / 拒绝结果，应使用平台 API 完成权威授权，再通过 Update 推进 Workflow；不能把 Temporal Update 的成功等同于审批授权。
- Activity 取消必须结合 Heartbeat 验证。默认 `TRY_CANCEL` 可能在 Activity 真正停止前让 Workflow 继续；需要确保旧操作已停止后才能补偿时，应验证 `WAIT_CANCELLATION_COMPLETED`，并要求 Activity 定期 Heartbeat。取消信号不代表外部副作用已回滚。

### 4.4 Temporal 测试方式

Temporal TypeScript SDK 提供 `@temporalio/testing` 与 `TestWorkflowEnvironment`，可运行真实 Worker / Workflow 集成测试，并通过 Time Skipping 加速长时间 Timer。原型应优先使用集成测试，而不是只 Mock Workflow API；同时需要单独保留真实 Server / PostgreSQL 部署验证。测试 Server 下载、平台与操作系统兼容性、CI 耗时需纳入维护成本。

## 5. Restate

Restate 提供 TypeScript SDK，支持 Basic Service、Virtual Object、Workflow 和 Durable Steps。Runtime 通过执行日志重放操作；外部非确定性操作应包装为 Durable Step。

优势：
- Durable async / await 编程模型。
- Virtual Object 可表达按 Key 串行化的状态操作。
- Runtime 可作为单节点或集群自托管。
- TypeScript SDK 为 MIT License。

主要代价：
- Restate Runtime 采用 BSL License，必须单独审查其商业使用、部署和分发边界；不能与 MIT SDK 混为一谈。
- 作为新运行时基础设施，会增加部署、监控、备份和版本升级负担。
- 需要验证与 PostgreSQL 权威领域状态、Outbox 和平台审计的事务边界。
- Restate 的服务模型与 Temporal 的 Workflow / Activity 模型不同，不能仅按基准吞吐量决定。

**判断：** 若许可证符合产品商业模式且 Durable Services / Virtual Objects 的编程模型明显更贴合平台，可进入原型比较；否则不优先。

## 6. LangGraph 的定位边界

LangGraph JS 提供 State Graph、Checkpoint 和 Thread，适合 Agent 内部复杂决策、循环、子图和 Human-in-the-loop。

但平台 Workflow 具有产品级对象、可视化编辑、Artifact 数据依赖、TaskRun 调度、Review / Approval 和跨专业协作。若用 LangGraph 直接承载整个业务 Workflow，会让产品领域模型依赖其 Graph State 和 Checkpoint 语义。

建议：
- LangGraph 可作为某个复杂 Agent 的内部执行图。
- Workflow Definition / Run 仍由平台领域模型管理。
- 不将 LangGraph Checkpoint 当作平台 Artifact、Approval、Acceptance 或 WorkflowRun 的替代品。

## 7. 与平台领域模型的映射

| 平台领域对象 | Runtime 适配关系 |
|---|---|
| Workflow Definition / Version | 平台权威定义；Runtime 执行时固定版本 |
| WorkflowRun | 平台权威运行身份；映射 Runtime Execution ID |
| WorkflowNode / Edge | 平台可视化与业务语义；可编译为 Runtime 执行计划 |
| WorkflowNodeRun | 平台权威节点运行事实；Runtime History / Activity Ref 为执行证据 |
| Task | Planning & Workflow 拥有的工作定义 |
| TaskRun | Agent & Execution 拥有的执行尝试 |
| AgentRun | Agent Runtime 的一次运行 |
| Human Input / Review / Approval | 平台领域等待状态；Runtime Signal / Suspend / Resume 只提供执行机制 |
| Artifact Dependency | 平台显式数据依赖，不由 Runtime History 取代 |
| Approval | Governance & Identity 的授权事实，Runtime 不可自行批准 |
| Evidence | 平台统一证据引用，Runtime History 可作为来源之一 |

## 8. 初步推荐

当前不立即冻结 Workflow Runtime。

推荐采用以下决策顺序：
1. 先用平台 Workflow Definition / Run 领域模型构建一组固定端到端场景。
2. 同一组场景分别用 PostgreSQL 自研 Runtime 和 Temporal 实现最小原型。
3. Restate 只有在许可证审查通过后再纳入同级原型。
4. LangGraph 仅验证 Agent 内部流程，不参与业务 Workflow 竞赛。

原型场景至少包括：
- 简单顺序流程和条件分支。
- 并行分支与 Join。
- 等待人类输入数小时 / 数天后恢复。
- Approval 过期、撤销和 Plan Hash 变化。
- TaskRun 失败重试与幂等。
- Node 离线、外部 Operation unknown、Reconcile。
- Workflow Definition 升级后旧实例继续运行。
- Worker / Runtime 进程崩溃与重启。
- 暂停、恢复、取消和补偿。

## 9. 选型验收标准

- WorkflowRun / NodeRun 事实可追溯到平台领域对象。
- 长时间等待不占用 Worker 线程和数据库事务。
- 进程重启后不丢失等待、定时器和运行进度。
- 外部副作用不因 Workflow 重放而重复执行。
- Approval / Review / Acceptance 由平台领域服务裁定。
- 新定义不改变已启动实例的行为。
- 人类介入和运行控制可由统一工作台操作。
- Runtime 不要求平台将 Artifact / Task / Agent 的权威身份迁移到其内部模型。
- 运维、备份、升级和故障恢复成本符合单人 / 小团队产品定位。

## 10. 待裁定

| 事项 | 当前状态 |
|---|---|
| 首发是否引入独立 Durable Workflow Runtime | 待原型比较 |
| Temporal 是否作为首选候选 | 推荐进入 P0 原型 |
| Restate 商业许可证是否可接受 | 待法律 / 许可证审查 |
| LangGraph 是否用于 Agent 内部 Graph | 按需评估 |
| 平台自研 Runtime 的范围 | 仅保留领域控制层；是否自研执行器待验证 |

## 11. 参考资料

- Temporal Overview：https://docs.temporal.io/temporal
- Temporal TypeScript SDK：https://docs.temporal.io/develop/typescript
- Temporal Workflow Determinism：https://docs.temporal.io/develop/typescript/workflows/basics
- Temporal Versioning：https://docs.temporal.io/develop/typescript/workflows/versioning
- Temporal Self-hosted：https://docs.temporal.io/self-hosted-guide
- Temporal Server License：https://github.com/temporalio/temporal/blob/main/LICENSE
- Restate TypeScript Services：https://docs.restate.dev/develop/ts/services
- Restate Durable Steps：https://docs.restate.dev/develop/ts/durable-steps
- Restate License and Deployment：https://restate.dev/
- LangGraph JS Checkpointers：https://docs.langchain.com/oss/javascript/langgraph/checkpointers
- LangGraph JS Persistence：https://docs.langchain.com/oss/javascript/langgraph/persistence
