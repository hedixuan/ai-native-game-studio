# Workflow 与任务调度架构

> 文档状态：子系统架构候选方案
> 版本：0.1.0
> 更新日期：2026-12-25
> 上位文档：任务与工作流执行模型.md、业务能力与领域上下文候选地图.md、总体系统架构.md、Agent Runtime 与团队编排架构.md

## 1. 设计目标

Workflow 与任务调度子系统负责把已确认的生产计划转换为可持续推进、可观察、可恢复的执行过程。

必须支持：
- Workflow Definition 版本化和静态校验。
- WorkflowRun 固定绑定定义版本和输入快照。
- WorkflowNode 引用独立 Task，不复制 Task 定义。
- 根据控制流依赖和业务就绪条件调度节点。
- 创建、跟踪和结算 TaskRun。
- 支持顺序、并行、条件分支、汇合、人工等待和子流程。
- 管理超时、重试、取消、部分成功、失败恢复和人工介入。
- 将流程状态与 Agent Runtime 的内部执行状态分离。
- 对所有执行请求保留可追溯的输入、授权、版本和结果。

本文件定义逻辑运行模型和职责，不裁定具体 Workflow 引擎、队列或调度技术。

## 2. 核心职责边界

| 组件 | 负责什么 | 不负责什么 |
|---|---|---|
| Planning & Workflow Domain | Requirement、Task、Workflow 定义及版本、运行控制事实 | Agent 内部循环和外部工具实际执行 |
| Workflow Runtime | 解释 Workflow、推进节点、管理流程状态 | 定义 Task 业务目标、运行模型推理 |
| Task Scheduler | 检查就绪条件、能力、资源、权限和冲突，选择执行时机 | 改写 Task 契约和验收规则 |
| Task Execution Coordinator | 创建 TaskRun、提交执行请求、接收结果和协调结算 | 执行 Agent 内部 Loop |
| Agent Runtime | 执行 AgentRun、模型和工具调用 | 决定 Workflow 控制流 |
| Worker Host | 承载异步作业、租约、重试、恢复和后台处理 | 拥有业务领域状态 |
| Governance & Identity | 身份、授权、审批和策略判定 | 执行 Task 或推进 Workflow |

Workflow Runtime 与 Task Scheduler 可以是同一运行时中的逻辑组件，但它们的职责必须可区分。

## 3. 定义与运行模型

### 3.1 Workflow Definition

Workflow Definition 是可复用的流程定义，必须版本化。

定义内容包括：
- Workflow 身份、名称、用途和版本。
- 节点类型和节点配置。
- 节点间控制流依赖。
- 节点引用的 Task ID 和允许的 Task 契约版本范围。
- 条件分支和结构化输入表达式。
- 并行与 Join 规则。
- 人工输入、审核和审批节点。
- 超时、重试、失败传播和补偿策略。
- 运行输入 Schema 和输出 Schema。
- 必需节点、可跳过节点和成功判定规则。

已创建 WorkflowRun 必须固定 Workflow Definition Version。更新定义产生新版本，不改变正在运行或已完成的历史实例。

### 3.2 Workflow Node

首发候选节点类型：

| 类型 | 行为 |
|---|---|
| Task | 引用并启动一个 TaskRun |
| Human Input | 等待用户提供结构化输入 |
| Review | 等待交付物审核结论 |
| Approval | 等待授权或风险裁定 |
| Condition | 根据结构化数据选择分支 |
| Parallel | 启动多个并行分支 |
| Join | 根据指定汇合策略等待分支 |
| Wait | 等待事件、外部状态或时间条件 |
| Subworkflow | 启动固定版本的子 Workflow |

节点配置必须可静态校验。首发不开放任意脚本执行作为流程控制方式；复杂逻辑通过受控条件表达式或专用 Task 实现。

### 3.3 WorkflowRun

WorkflowRun 是一次流程执行实例，至少固定：
- Workflow ID 和 Definition Version。
- Project 与可选 Iteration。
- 创建者、触发来源和时间。
- 输入参数及其版本。
- 运行策略、权限上下文和执行环境约束。
- 运行状态、当前节点和结束原因。
- 关联的 WorkflowNodeRun、TaskRun 和 ArtifactVersion。

### 3.4 Task 与 TaskRun

Task 是独立工作定义，属于 Planning & Workflow。
TaskRun 是一次实际执行尝试，属于 Agent & Execution。

WorkflowNode 引用 Task；WorkflowNodeRun 在满足执行条件时请求创建 TaskRun。Workflow 不直接运行 Agent，也不直接把 Task 状态写成成功。

一次 TaskRun 的执行结果至少包括：
- Attempt 身份和 Task 契约版本。
- 输入 ArtifactVersion 和 Context Snapshot 引用。
- 执行主体、AgentRun 和授权上下文。
- 结构化结果与 ArtifactVersion。
- 验证状态和 Evidence 引用。
- 失败、取消或部分完成原因。

## 4. 控制流与数据流分离

Workflow 至少存在两类依赖：

1. **控制流依赖**：决定节点何时具备运行资格，例如前置节点成功、条件分支命中或人工审批完成。
2. **Artifact 数据依赖**：决定节点需要消费哪些明确版本的 ArtifactVersion。

两者不能混为一类。

一个节点可能在控制流上已就绪，但因为必需 ArtifactVersion 尚未提交而不能启动；也可能已经有数据输入，但必须等待 Review 或 Approval 才能继续。

每个 TaskRun 的实际输入必须固定到明确 ArtifactVersion，禁止运行中隐式解析为“最新版本”。

## 5. Workflow Runtime 组件

### 5.1 Definition Validator

负责 Workflow Definition 的静态校验：
- 节点 ID 唯一。
- 引用的 Task / Subworkflow 存在且版本范围合法。
- 控制流依赖没有不允许的环。
- 条件表达式引用有效字段。
- Parallel / Join 结构完整。
- 必需输入和输出 Schema 兼容。
- 超时、失败和取消策略完整。
- 高风险节点声明授权要求。

校验失败的定义不得发布为可执行版本。

### 5.2 Run Planner

负责创建 WorkflowRun 时：
- 固定 Definition Version。
- 固定输入参数和引用版本。
- 建立节点运行实例。
- 计算初始可执行节点。
- 记录运行策略和权限快照。

Run Planner 不执行节点本身。

### 5.3 Node Evaluator

根据节点类型、依赖和运行状态判断：
- 是否满足控制流前置条件。
- 是否需要等待输入、审批或外部事件。
- 是否满足 Artifact 数据依赖。
- 是否可以跳过或进入失败状态。
- 是否满足 Join 策略。

节点判定必须可重复、可追溯，不依赖无结构的自然语言判断。

### 5.4 Task Scheduler

Task Scheduler 将已就绪的 Task 转化为执行请求。

调度前检查：
1. Task Definition of Ready。
2. Task 契约版本与 Workflow 引用兼容。
3. 所有必需输入 ArtifactVersion 存在且有效。
4. Capability、Agent、Model、Tool 和执行节点可用。
5. 授权、预算、并发槽位和环境约束满足。
6. 资源互斥和并发写入冲突已解决。
7. 该 Task 没有违反项目级调度策略。

调度结果可能是：
- 立即执行。
- 排队等待资源。
- 等待人类补充信息。
- 等待授权。
- 被阻塞并返回结构化原因。
- 被拒绝执行。

### 5.5 Task Execution Coordinator

负责：
- 创建 TaskRun 请求。
- 将 TaskRun 请求交给 Agent & Execution。
- 记录关联的 WorkflowNodeRun。
- 接收执行事件和结算结果。
- 校验交付引用和结果 Schema。
- 通知 Node Evaluator 重新计算流程状态。
- 处理重复结果、迟到结果和状态未知。

它不执行模型调用，也不允许 Agent 直接更新 WorkflowRun。

### 5.6 Run State Manager

负责持久化 WorkflowRun / WorkflowNodeRun 的状态迁移和版本。
- 每次状态迁移必须经过合法性校验。
- 使用并发版本或等效机制避免多个 Worker 同时推进同一节点。
- 重复事件必须幂等处理。
- 迟到结果不能覆盖已取消、已超时或已被替代的运行状态。
- 状态迁移应产生可追溯的运行事件。

### 5.7 Recovery Coordinator

负责扫描并恢复：
- Worker 崩溃后未完成的节点。
- 运行租约过期的执行请求。
- 等待超时的人工节点。
- 结果未知的外部操作。
- 需要重新计算的流程状态。
- 已达到重试上限或需要人工处置的死信任务。

恢复不应盲目重新执行外部副作用。对状态未知的操作，必须先调用相应 Adapter 对账。

## 6. 调度执行链路

```mermaid
sequenceDiagram
    participant User as 用户
    participant API as Platform API
    participant WF as Workflow Runtime
    participant Scheduler as Task Scheduler
    participant Exec as Task Execution Coordinator
    participant Agent as Agent Runtime
    participant Artifact as Artifact Domain

    User->>API: 启动 WorkflowRun
    API->>WF: 创建固定版本运行实例
    WF->>WF: 初始化 NodeRun 并计算就绪节点
    WF->>Scheduler: 请求调度 Task Node
    Scheduler->>Scheduler: 检查输入、依赖、权限和资源
    Scheduler->>Exec: 提交 TaskRun 请求
    Exec->>Agent: 创建执行尝试
    Agent-->>Exec: 执行事件与结构化结果
    Agent->>Artifact: 提交交付候选
    Artifact-->>Exec: ArtifactVersion 引用
    Exec-->>WF: TaskRun 结算结果
    WF->>WF: 更新 NodeRun 并推进后续节点
    WF-->>API: WorkflowRun 状态变化
    API-->>User: 实时状态与结果
```

该链路为逻辑交互顺序。实际系统可以通过同步命令、持久化消息和异步事件组合实现。

## 7. 并行、冲突与资源调度

### 7.1 并行原则

只有在输入、输出和写入范围明确时才允许并行。

- 只读输入可以共享。
- 独立 Artifact 可以并行生产。
- 共享文件或工程目录的写操作必须通过隔离工作区、锁或合并流程保护。
- 同一 Task 的多个并行实例必须显式定义多实例语义。
- 多个 WorkflowRun 引用同一 Task 时必须执行冲突策略检查。

### 7.2 资源维度

调度器至少考虑：
- Agent / Runtime 并发槽位。
- 模型供应商速率和预算。
- Tool 并发与调用配额。
- 项目执行节点能力、负载和在线状态。
- 工作区互斥锁和资源占用。
- Build / Test 环境资源。
- 人工审批和验收容量。

首发可以采用简单的优先级队列和有限并发，不需要一开始实现复杂全局优化调度器。

### 7.3 冲突策略

当两个任务争用同一资源时，按资源类型选择：
- 排队串行执行。
- 独立工作区并行后合并。
- 乐观并发控制并在提交时检测冲突。
- 明确互斥锁和超时释放。
- 由人类选择保留或合并结果。

不能将文件级冲突检测当成所有 Artifact 类型的通用合并方案。

## 8. 失败、超时、重试和取消

### 8.1 失败分类

至少区分：
- Task 业务结果不符合契约。
- Agent Runtime 执行失败。
- Model Provider / Tool / Node 外部依赖失败。
- 权限或策略拒绝。
- 输入版本失效或冲突。
- 运行状态未知。
- 人工拒绝或主动取消。

不同错误类型对应不同策略，不能统一无限重试。

### 8.2 重试

- TaskRun 每次重试创建新的 Attempt。
- WorkflowNodeRun 保留每次 TaskRun 的关联和结果。
- 重试策略包含最大次数、退避、错误分类和人工升级条件。
- 重试前重新检查输入版本、权限和资源。
- 运行结果未知时先对账，不直接重放外部副作用。
- 更换 Agent、模型或工具时记录配置版本变化。

### 8.3 超时

区分：
- 节点等待超时。
- TaskRun 执行超时。
- AgentRun 超时。
- 外部 Tool 调用超时。
- WorkflowRun 总体期限。

超时表示达到策略定义的等待或执行期限，不等于外部操作必然未发生。超时后需要取消、终止或对账。

### 8.4 取消

取消 WorkflowRun 时：
1. 停止创建新的 TaskRun。
2. 根据策略取消未启动节点。
3. 向运行中的 TaskRun 发送取消请求。
4. 等待执行器确认或达到终止超时。
5. 对已发生的外部副作用进行对账。
6. 记录无法撤销的结果和部分成功。
7. 释放调度资源并结算 WorkflowRun。

取消不等于事务回滚。流程必须明确哪些节点可以安全取消，哪些需要补偿或人工处置。

### 8.5 部分成功

Workflow 可以按定义允许部分成功，但必须明确：
- 哪些节点为必需节点。
- 哪些输出可以独立消费。
- 未完成节点对整体结果的影响。
- 是否允许创建部分 Build 或部分交付。
- 后续是否需要补跑、补偿或新 WorkflowRun。

## 9. 人工节点与审批

Human Input、Review 和 Approval 必须有不同语义：

- Human Input：补充业务输入或选择方案。
- Review：检查指定交付版本是否满足约定规格。
- Approval：对明确操作或风险范围授予授权。

节点进入等待状态时必须记录：
- 等待原因和所需输入。
- 责任人或可处理角色。
- 目标对象及固定版本。
- 截止时间和超时策略。
- 可选决策和输入 Schema。
- 完成后的下一步条件。

人工节点不能只依赖前端页面状态。其等待和完成结果必须持久化在平台。

## 10. 状态与一致性

### 10.1 状态所有权

- WorkflowRun / WorkflowNodeRun 由 Planning & Workflow 管理。
- Task 定义由 Planning & Workflow 管理。
- TaskRun / AgentRun 由 Agent & Execution 管理。
- ArtifactVersion 由 Artifact & Content 管理。
- Review / Verification / Acceptance 由 Build & Quality 管理。
- Approval / Authorization 由 Governance & Identity 管理。

跨上下文状态变化通过公开命令和事件协作，不允许一个模块直接修改另一个模块的表。

### 10.2 结果结算

TaskRun 返回结果时，Workflow Runtime 不应只检查一个 succeeded 字符串。至少检查：
- TaskRun 是否属于当前 WorkflowNodeRun。
- Attempt 是否仍是允许结算的有效尝试。
- 输出 Schema 是否符合 Task 契约。
- ArtifactVersion 引用是否存在且属于正确 Project。
- 必需输入依赖和来源是否完整。
- 需要的局部验证是否已执行。
- 是否存在未处理的人工审批或风险。

只有符合 Workflow 成功策略，NodeRun 才能进入 succeeded。

### 10.3 幂等与迟到结果

- 每个执行请求具有稳定 Operation / Idempotency Identity。
- 重复消息不能重复创建有效 TaskRun。
- 同一 Attempt 的重复结算必须幂等。
- 被取消、超时或替代的 Attempt 迟到结果不得覆盖当前权威状态。
- 外部副作用需要 Adapter 级幂等键或 Reconcile。
- 事件乱序时按对象版本和状态迁移规则处理，不能简单按到达顺序覆盖。

## 11. 与 Agent Runtime 的协作契约

Workflow Runtime 向 Agent & Execution 提交的执行请求至少包含：
- Task ID 和 Task Contract Version。
- WorkflowRun / WorkflowNodeRun 来源。
- 固定输入 ArtifactVersion。
- 完成判据和输出 Schema。
- Required Capability。
- 执行环境和 Workspace 约束。
- Context Snapshot 构建请求。
- 授权范围、审批要求和有效期。
- 超时、重试和取消策略。
- Idempotency Key。

Agent & Execution 返回：
- TaskRun / Attempt 身份。
- AgentRun 关系。
- 执行状态和结算原因。
- 结构化结果。
- ArtifactVersion 引用。
- Verification / Evidence 引用（如适用）。
- 外部操作和副作用摘要。
- 未完成项、阻塞和风险。

该契约是两个上下文的稳定边界，不应暴露某个 Agent Runtime 的内部 Session 或私有事件格式。

## 12. 首发最小能力建议

首发只实现足以支撑核心生产闭环的流程能力：
1. Workflow Definition 版本化、静态校验和发布。
2. Task 与 WorkflowNode 独立建模。
3. WorkflowRun 固定定义版本和输入快照。
4. 顺序、有限并行、条件分支和人工等待。
5. TaskRun 调度、有限并发和就绪条件检查。
6. 失败分类、有限重试、取消和部分成功。
7. 执行事件、节点状态和结果可视化。
8. 人工启动、暂停/取消请求、审批和恢复入口。
9. WorkflowRun / TaskRun / ArtifactVersion / Evidence 之间可追溯。
10. 运行状态在 Worker 重启后可恢复或进入明确的对账状态。

首发暂不要求任意脚本节点、复杂循环图、动态流程自修改、跨组织排程和复杂 BPMN 兼容。

## 13. Workflow 技术选型前的关键问题

后续需要比较：
- 自研持久化 Workflow Runtime。
- 采用成熟 Durable Execution / Workflow Engine。
- 将流程控制与 Agent Runtime 组合成混合方案。

评估标准：
- 长时间运行和持久化恢复能力。
- 状态机和图结构表达能力。
- 并行、条件、等待、人工节点和子流程。
- 取消、超时、重试和补偿语义。
- TypeScript / Node.js 生态与嵌入能力。
- 可观察、可调试和可视化编辑支持。
- 版本兼容、迁移和历史运行可重现性。
- 部署复杂度、运行成本和许可证。
- 是否会把平台领域模型绑定到供应商或框架私有状态。

不能仅因某个框架支持 Durable Workflow 就默认它能直接承担游戏研发生产 Workflow；必须验证它与平台 Task、Artifact、Approval 和人类验收模型的边界。

## 14. 待裁定与待验证事项

1. 首发 Workflow 的图结构和节点类型是否按本文件裁剪。
2. WorkflowRun 是否必须支持跨平台重启恢复，恢复目标和保留期限是什么。
3. 首发是否支持 Subworkflow。
4. Task 被多个 Workflow 引用时，首发是否允许并发执行。
5. 首发调度是否需要跨项目资源池，还是仅限单 Project。
6. Workflow Runtime 采用自研、成熟引擎或混合方案。
7. 人工审批、Review、Acceptance 节点是否共享统一的交互容器，但保持不同领域语义。
