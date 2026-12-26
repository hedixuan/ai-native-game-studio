# Workflow Runtime 对比原型：统一场景与验证契约

> 文档状态：原型设计基线
> 版本：0.1.0
> 更新日期：2026-12-26
> 对应选型：《Workflow Runtime 技术选型》
> 对应架构：《Workflow 与任务调度架构》《平台运行时与持久化架构设计》

## 1. 验证目标

以相同的平台领域对象、输入、故障注入和验收标准，对比：

| 候选 | 执行方式 | 本轮验证范围 |
|---|---|---|
| PostgreSQL Runtime | 平台自研状态机 + PostgreSQL + Worker | 在现有 Outbox / Lease / fencing 基础上补齐最小 Workflow Runtime |
| Temporal | Temporal Server + TypeScript SDK + Worker | 将平台 WorkflowRun / NodeRun 映射到 Durable Workflow / Activity |

Restate 暂不进入同级原型：其 Runtime 采用 BSL License，先完成商业使用与分发边界审查。LangGraph 仅作为 Agent 内部图执行候选，不参与业务 Workflow Runtime 竞赛。

本轮不是比较 API 数量或单次吞吐，而是验证平台能否在长时间运行、并行调度、人工等待、Worker 故障和版本升级时保留领域控制权、授权事实和副作用安全。

## 2. 不可变平台边界

1. Workflow Definition / Version、WorkflowRun、WorkflowNodeRun 和 TaskRun 的业务身份由平台持有。
2. WorkflowRun 创建时固定平台 Definition Version、输入快照、ArtifactVersion 引用和运行策略。
3. Runtime 只负责执行推进、等待、定时、重试和恢复，不拥有 Task、Artifact、Approval、Review、Acceptance 的业务事实。
4. 人工 Approval / Review 必须先由平台领域服务完成身份、权限、有效期、Plan Hash 和 Workspace Revision 校验；Runtime Signal / Update 只是把已裁定结果交给执行流。
5. 所有外部副作用必须通过 Activity / Platform Operation 执行；副作用未知时进入 Reconcile，不允许仅因超时或 Worker 崩溃就推断失败并盲目重试。
6. 所有执行至少一次；必须用稳定 Operation Key、幂等处理、Lease / fencing 和结果对账控制重复副作用，不承诺 exactly-once。
7. 平台业务事件、Audit、Evidence 与 Runtime History 分离；Runtime History 可作为证据来源，不替代平台事件事实。
8. 长时间等待必须持久化，不占用 Worker 线程、不持有数据库事务、不依赖进程内 Promise。

## 3. 统一测试领域模型

原型只实现最小模型，不复制完整平台：

- `WorkflowDefinition`：不可变版本化定义。
- `WorkflowRun`：一次流程实例，固定 Definition Version 和输入快照。
- `WorkflowNodeRun`：节点实例及状态迁移。
- `TaskRun`：节点请求平台执行协调器创建的任务运行。
- `Operation`：外部副作用的稳定身份、输入摘要、执行状态和对账结果。
- `Approval`：平台授权引用、审批对象、Plan Hash、Workspace Revision、有效期与一次性消费状态。
- `ArtifactVersion`：节点消费的固定输入版本与提交的输出版本。

状态至少覆盖：Pending、Ready、Running、Waiting、Succeeded、Failed、Cancelled、Compensating、ReconciliationRequired。各 Runtime 可有自己的内部状态，但必须映射到同一平台状态语义；不能把 Runtime 内部状态直接当作平台领域事实。

## 4. 统一场景

### WF-01：顺序流程与条件分支

输入：固定版本 Workflow Definition，包含 A → B → Condition → C / D → Join。

验收：
- 两种 Runtime 产生相同的节点启动顺序和分支结果。
- 未命中分支不得创建 TaskRun。
- 节点输出固定到 ArtifactVersion；下游只能消费定义中声明的版本。
- 重复调度事件不创建重复 NodeRun / TaskRun。

### WF-02：并行分支与 Join

输入：三个并行节点，分别模拟成功、延迟和失败；Join 采用明确策略（全部成功 / 全部分支终结）。

验收：
- 多 Worker 并发推进时，Join 只发生一次合法状态迁移。
- 分支重复完成、迟到完成不能覆盖已终结状态。
- 部分失败和 Join 超时有明确结果，不把“所有分支都不再运行”误判为成功。
- 同一 NodeRun 的竞争领取由数据库并发控制或 Runtime 保证。

### WF-03：长时间等待与人工输入

输入：Workflow 等待人工补充信息、Review 或 Approval；等待时长覆盖数小时 / 数天的语义，并通过测试时钟加速。

验收：
- 等待期间不占用 Worker、不持有数据库事务。
- Worker / Runtime 重启后仍能收到输入并继续。
- 重复提交相同 Update / Signal 不重复推进状态。
- 过期、撤销、越权和重复审批均被平台拒绝。
- 等待超时与人工拒绝是不同终态和审计事实。

Temporal 对应能力：Timer + `workflow.condition`；人工同步校验可用 Update，异步通知可用 Signal。Signal 不返回处理结果，Update 可验证并返回处理结果；平台 Approval 服务仍是权威。

### WF-04：Activity / Task 失败重试与幂等

输入：节点调用外部 Operation，模拟短暂失败、超时、Worker 在外部操作完成后但结果确认前崩溃。

验收：
- Runtime 可恢复调度，但同一逻辑 Operation 不得重复产生外部副作用。
- Operation Key 在所有重试尝试中保持稳定，至少绑定 WorkflowRun / NodeRun / TaskRun / Operation 身份。
- 已完成 Operation 返回已记录结果；结果未知时先查询外部状态并 Reconcile。
- 重试策略区分可重试错误、永久错误、取消和 unknown。
- Workflow 本身的重放不能再次直接执行外部副作用。

Temporal 对应能力：外部调用必须放在 Activity；Activity 可能因超时或 Worker 崩溃而重试，必须实现幂等。官方建议可用 Workflow Run ID + Activity ID 构造稳定幂等键。

### WF-05：取消、超时与补偿

输入：长时间运行的 Activity / Task，在副作用已开始、尚未完成和完成但未回报三种时机分别取消 Workflow。

验收：
- 取消信号必须传到真实执行端；取消请求不等于副作用已回滚。
- 平台能区分 Cancel Requested、Cancelled、Unknown / ReconciliationRequired。
- 若需要等待执行端确认停止，必须验证等待语义；不能在原操作仍可能运行时并发启动补偿。
- 补偿是新的显式 Operation，有独立授权、幂等键和结果记录。
- 超时不得自动等价为失败。

Temporal 特别验证 Activity Heartbeat 和 Cancellation Type：`TRY_CANCEL` 可能在 Activity 真正停止前让 Workflow 继续；需要等待执行端确认时，验证 `WAIT_CANCELLATION_COMPLETED` 与 Activity Heartbeat 配合。

### WF-06：Workflow Definition 升级与运行中版本兼容

输入：启动 V1 WorkflowRun 后发布 V2 Definition；同时升级 Worker 执行代码。

验收：
- 已启动实例继续遵循其平台 Definition Version。
- 新实例使用 V2，不影响旧实例的输入、分支和节点语义。
- Runtime 执行代码升级不会使旧实例无法恢复。
- 平台 Definition Version 与 Runtime Worker Build / Deployment Version 分别记录，禁止混为一个版本号。

Temporal 特别验证 Worker Versioning（Deployment Version、Pinned / Auto-Upgrade）；不得再使用旧版实验性 `useVersioning` / Build ID 作为新基线。若选择 Auto-Upgrade，仍须验证 Replay Compatibility；Pinned Workflow 必须继续由原兼容 Worker 版本承载。

PostgreSQL Runtime 必须验证旧 Node Executor 版本保留、显式迁移或兼容策略；仅固定图 JSON 不足以保证执行代码兼容。

### WF-07：Worker / Runtime 进程崩溃恢复

输入：分别在 Workflow Task / Node 状态提交前后、Activity 派发后、外部副作用完成后、结果写入后注入进程终止。

验收：
- 重启后从持久化状态恢复，不依赖进程内队列或内存对象。
- 已提交状态不会丢失；未确认外部副作用进入 Reconcile。
- Lease 过期后旧 Worker 的迟到结果不能覆盖新 Worker 的状态（fencing）。
- 重放不会重复创建 ArtifactVersion、Approval 或 TaskRun。
- Runtime History / 平台事件游标可检查缺口；事件缺口不能靠推测补写事实。

### WF-08：平台领域状态与 Runtime History 一致性

输入：执行包含节点开始、人工等待、审批、TaskRun 完成、Artifact 提交、Review 拒绝和重新执行的完整流程。

验收：
- 每个 Runtime 事件能关联到平台 WorkflowRun / NodeRun / TaskRun / Operation。
- 平台事实必须由领域服务事务提交；Runtime 事件只是执行证据或触发信号。
- Outbox 重复投递、Runtime 重复回调和迟到事件均幂等。
- 不能因 Runtime 显示 Completed 就自动把 Task / Artifact / Acceptance 标记为业务成功。

## 5. 对比指标与硬门槛

| 维度 | 比较内容 |
|---|---|
| 持久化恢复 | 等待、Timer、分支、Join、重试和 Worker 崩溃恢复 |
| 副作用安全 | Operation 幂等、unknown Reconcile、取消与补偿 |
| 并发正确性 | 节点竞争、Join 原子性、重复和迟到事件 |
| 版本兼容 | Definition Version 与 Worker Code Version 的双重绑定 |
| 平台集成 | PostgreSQL 事务、Outbox、Approval、Artifact 和 Audit 的边界 |
| 可观察性 | 历史、事件、运行路径、查询和人工介入 |
| 运维成本 | 组件数量、部署、备份、升级、告警和故障排查 |
| 开发维护成本 | 确定性约束、代码复杂度、迁移和长期兼容负担 |

硬门槛：
- WF-03、WF-04、WF-05、WF-07 必须通过。
- 任一候选如果只能在进程不重启、无并发的理想条件下通过，不得作为首发 Durable Workflow Runtime。
- 不允许把 exactly-once 作为验收承诺。
- 不允许将 Runtime 内部 Approval 或 History 当作平台授权和审计的唯一事实。

## 6. 当前基线与明确缺口

### PostgreSQL Runtime

已有基础：
- PostgreSQL 18 测试环境、事务封装、Outbox、Inbox、Worker Loop。
- Outbox 并发 Claim、Ack / Retry / Dead Letter、聚合顺序、租约续期、fencing 和幂等消费者基础。

尚未实现：
- WorkflowRun / WorkflowNodeRun 状态机和版本化 Definition。
- Timer Scheduler、持久化等待和 Signal / Update。
- 并行 / Join 原子推进、失败传播和补偿。
- Activity / Task 执行尝试与 Operation Reconcile。
- Worker 崩溃后 Workflow 级恢复和历史重建。

现有 Outbox / Worker 原型不代表 PostgreSQL Workflow Runtime 已经完成。

### Temporal

当前研究基线：
- TypeScript SDK：`@temporalio/*@1.28.0`，所有 SDK 子包必须统一版本。
- Node.js：官方支持 22 / 24 / 26；本项目按 Node.js 24 验证。
- Temporal Server：`1.33.0`。
- 自托管数据库候选：PostgreSQL；1.33.0 部署前需先应用 Visibility Schema v1.15。小型自托管部署可验证 PostgreSQL 同时承担 Persistence 与 Visibility，是否满足首发负载需实测。
- Worker Versioning 采用 Deployment Version 与 Workflow Pinning / Auto-Upgrade 新机制；不沿用已弃用的旧 Build ID / `useVersioning` 配置。

Temporal 具备完整的 Workflow History、Timer、Signal / Update、Activity Retry 和 Worker Versioning 机制，但这些能力仍须通过本平台统一场景验证。Temporal History 不替代平台领域事实；Activity 重试不自动保证外部副作用幂等。

安全基线：Temporal Server 1.33.0 是本轮研究的当前候选基线。2026-12-18 公告的 Server 安全问题影响若干 1.29–1.32 版本，修复版本包括 1.32.4 与 1.33.0；禁止把受影响版本作为新部署基线。

## 7. 原型实施顺序

1. 固定 Workflow Definition / Run / NodeRun / Operation 的平台无关测试契约和 Fixtures。
2. 先实现 PostgreSQL Runtime 的最小纵向切片：顺序节点、持久化等待、重启恢复、Operation 幂等。
3. 再实现 Temporal Adapter：Workflow / Activity 映射、Signal / Update、Activity Retry / Heartbeat、Worker Versioning。
4. 两端使用相同 Fixtures、相同 Operation Fake、相同故障注入与验收断言。
5. 完成 WF-01～WF-08 结果矩阵，记录实现复杂度和未通过项。
6. 形成 ADR 候选建议，用户裁定前不冻结 Runtime 依赖。

## 8. 官方资料

- Temporal TypeScript SDK：https://docs.temporal.io/develop/typescript
- TypeScript SDK Testing / Time Skipping：https://docs.temporal.io/develop/typescript/best-practices/testing-suite
- Workflow Versioning：https://docs.temporal.io/develop/typescript/workflows/versioning
- Worker Versioning：https://docs.temporal.io/production-deployment/worker-deployments/worker-versioning
- Workflow Signals / Updates：https://docs.temporal.io/develop/typescript/workflows/message-passing
- Workflow Cancellation：https://docs.temporal.io/develop/typescript/workflows/cancellation
- Activity Execution / Heartbeat / Idempotency：https://docs.temporal.io/activity-execution
- Activity Retry Policy：https://docs.temporal.io/encyclopedia/retry-policies
- Self-hosted Deployment：https://docs.temporal.io/self-hosted-guide/deployment
- Temporal Server Releases：https://github.com/temporalio/temporal/releases
- Temporal TypeScript SDK Releases：https://github.com/temporalio/sdk-typescript/releases
