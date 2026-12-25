# 可视化 Workflow 编辑与可靠执行设计研究

> 研究日期：2026-12-25
> 研究类型：跨项目能力主题研究
> 研究目标：为 AI-Native Game Studio 的可视化流程设计、编排执行和运行可观测性寻找成熟实践
> 适用基线：统一工作台优先；全域可视化；所见即所得；生产过程透明；人类保留最终裁定权

## 1. 结论摘要

本次研究围绕四类成熟开源实践展开：

- **React Flow（XYFlow）**：提供交互式节点图画布、可定制节点/连线和图数据保存恢复能力，解决的是可视化编辑层问题。
- **Node-RED**：提供成熟的 Flow 编辑器、节点消息传递、配置节点、上下文作用域和 Subflow，展示了可视化流程如何组织为可复用单元。
- **n8n**：将画布编辑、草稿与发布、手动/局部/生产执行、运行数据持久化、失败重试和人工等待结合起来，展示了可视化编排产品的完整交互闭环。
- **Temporal**：以持久化事件历史和确定性重放实现 Durable Execution，展示了长时间运行、进程崩溃、重试、等待和恢复应如何获得可靠语义。

核心结论：

**Workflow 画布、Workflow 定义、Workflow 执行引擎、Workflow 运行记录必须分层。**

画布是领域对象的可视化编辑入口，不是执行引擎；流程定义是可版本化的业务配置，不是一次运行状态；运行实例需要固定定义版本和输入快照；实际状态应来自执行事件和持久化记录，而不是来自画布组件或 Agent 自报。

当前产品定义已经具备 Workflow、WorkflowNode、WorkflowRun、WorkflowNodeRun、Task、TaskRun、ArtifactVersion 等核心对象。本次研究的价值主要是进一步明确这些对象的职责、交互和生命周期，不是新增一套与现有领域模型并行的工作流系统。

本研究不构成对上述项目的技术基座选型，也不意味着直接引入其代码或依赖。

## 2. 研究范围与证据边界

### 2.1 研究问题

本次重点回答：

1. 如何将复杂生产流程转化为可编辑、可复用、可校验的可视化定义？
2. 如何区分流程草稿、已发布定义和运行中的流程？
3. 如何支持试运行、局部执行、节点调试和生产执行？
4. 运行中的等待、失败、重试、取消、恢复应该具有什么语义？
5. 如何将真实执行记录呈现为可理解、可追溯、可干预的工作台界面？
6. 如何保证 Workflow、Task、Agent 和 Artifact 的职责不因图形化编排而混淆？

### 2.2 研究资料

| 项目 | 本次重点观察 | 主要资料 |
|---|---|---|
| React Flow / XYFlow | 节点图数据、定制节点、保存恢复 | [概念与术语](https://reactflow.dev/learn/concepts/terms-and-definitions)、[自定义节点](https://reactflow.dev/learn/customization/custom-nodes)、[保存与恢复示例](https://reactflow.dev/examples/interaction/save-and-restore) |
| Node-RED | Flow、Message、Context、Subflow | [核心概念](https://nodered.org/docs/user-guide/concepts.html)、[Flow 工作区](https://nodered.org/docs/user-guide/editor/workspace/flows)、[消息模型](https://nodered.org/docs/user-guide/messages)、[上下文](https://nodered.org/docs/user-guide/context) |
| n8n | 编辑与发布、手动/局部执行、执行引擎、持久化、重试 | [Workflow Execution 实现说明](https://github.com/n8n-io/n8n/blob/master/docs/backend/workflow-execution.md)、[执行类型](https://github.com/n8n-io/n8n-docs/blob/main/docs/build/understand-workflows/understand-executions/types-of-executions.md)、[查看和重试执行](https://github.com/n8n-io/n8n-docs/blob/main/docs/build/understand-workflows/understand-executions/view-all-executions.md) |
| Temporal | Durable Execution、Event History、Replay、Versioning | [Durable Execution](https://docs.temporal.io/durable-execution)、[Event History](https://docs.temporal.io/encyclopedia/event-history)、[Workflow Replay](https://docs.temporal.io/workflows)、[Workflow Versioning](https://docs.temporal.io/develop/typescript/workflows/versioning) |

### 2.3 证据边界

本研究以项目官方文档和公开源码说明为主，确认的是文档描述的机制和设计边界；未对四个项目进行完整部署、压力测试或独立安全审计。不能仅凭文档说明推断所有机制在任意规模和故障条件下都满足生产要求。具体技术适用性仍需在平台对应模块进入原型阶段时验证。

## 3. 四类方案分别解决什么问题

### 3.1 React Flow：可视化图编辑基础设施

React Flow 的基本抽象是 Nodes + Edges：

- Node 具备稳定 ID、位置和业务数据。
- Edge 表达两个节点之间的连接。
- Handle / Port 表达连线的具体输入输出位置。
- Custom Node / Custom Edge 可由 React 组件实现，节点内可以嵌入表单、图表和交互控件。
- 图数据可以通过实例导出，也可以由应用自身维护 Nodes / Edges 状态后持久化和恢复。

值得借鉴：

1. 节点的业务数据与画布坐标可以分开管理。
2. 节点外观不必受通用节点模板限制，可以按任务、审核、条件、等待等业务类型定制。
3. 画布只提供图形交互能力，节点的领域语义、校验、持久化和执行行为由宿主应用定义。

对我们的启示：

React Flow 一类库可以承担 Workflow Designer 的画布交互能力，但不能承担 Workflow Domain、调度器、运行状态存储或权限治理。画布库的 Node / Edge 只是表现与编辑结构，不能直接成为平台唯一的领域数据模型。

### 3.2 Node-RED：消息流、配置复用与子流程

Node-RED 的核心概念包括：

- **Node**：接收上一节点的消息或外部事件，执行处理后向下游发送消息。
- **Message**：在节点之间传递的对象，通常以 payload 承载主要数据。
- **Config Node**：保存可被多个普通节点共享的配置，不需要出现在主画布中。
- **Context**：提供 Node、Flow、Global 三种作用域，用于节点之间共享非消息状态；默认内存存储也可以替换为持久化存储。
- **Subflow**：将一组节点收纳成一个可复用的组合节点，既能降低画布复杂度，也能封装重复流程。

值得借鉴：

1. **执行节点与共享配置分离**：例如 Provider、引擎环境、凭据、资源库等不应在每个节点重复配置。
2. **子流程模块化**：将重复且边界清楚的生产环节封装成可复用 Workflow。
3. **消息/数据传递显式化**：节点之间需要明确知道自己接收什么数据、输出什么数据。

需要警惕：

- 松散的任意 JSON Message 容易导致节点契约不明确。
- Global Context 会形成不容易从画布上看出来的隐式耦合。
- 如果节点可以任意读写共享上下文，流程图就无法完整表达数据依赖，也难以分析变更影响。

对我们的启示：

生产 Workflow 不应只用一条任意对象消息在节点间传递所有内容。重要输入输出应使用结构化 Schema，并将 ArtifactVersion 作为正式交付引用。共享配置应该有独立身份、作用域、权限和版本，不应隐藏在不可见的全局变量里。

### 3.3 n8n：可视化编排与执行闭环

n8n 的实践覆盖了多个与我们直接相关的环节。

**定义和发布分离**

生产调用读取已发布版本，编辑中的草稿不会自动改变生产执行。手动测试可以使用草稿版本。这种做法使“正在编辑的定义”和“稳定运行的定义”不会互相污染。

**执行模式分离**

n8n 区分：

- Manual Execution：从画布手动发起，用于边编辑边观察执行结果。
- Partial Execution：只运行特定节点及为其准备输入所必需的前置路径。
- Production Execution：由触发器或计划触发已发布的流程。

手动执行支持固定节点输出数据（Data Pinning），便于在调试下游节点时避免重复请求外部服务；生产执行忽略这些固定数据。

**执行引擎与生命周期钩子分离**

n8n 的执行引擎维护待运行节点，执行节点并把后继节点加入调度结构。引擎通过生命周期钩子在节点和整个 Workflow 执行前后保存进度、结果、错误处理和编辑器进度，而不是由节点引擎直接承担所有数据库写入。

**执行记录与失败重试**

执行记录可以保存状态、模式、起止时间和节点数据；长时间等待可以持久化后再恢复。失败重试可以从已保存的执行状态继续，避免重新执行已经完成的前置节点。

值得借鉴：

1. 编辑草稿和生产发布版本隔离。
2. 全流程试跑和局部节点试跑并存。
3. 节点测试可使用固定输入/输出数据。
4. 节点生命周期事件与持久化、错误处理、UI 进度通知解耦。
5. 失败重试使用保存的执行输入和已完成结果，而不是简单从头再来。
6. 等待人类输入或审批可以作为真实的流程暂停点。

需要注意：

- 图形上的分支不自动意味着并发执行。n8n 的执行引擎有明确的节点调度顺序，旧版本还存在不同的分支执行顺序设置。我们的并行与汇合语义必须自己定义，不能由画布布局顺序推断。
- “从失败节点继续”仍然要求认真处理外部副作用、幂等性和执行输入快照；不能假设所有节点都可以安全重复执行。
- n8n 是自动化工作流产品，其节点消息模型不等于游戏研发的 Task / Artifact 领域契约。

### 3.4 Temporal：持久化执行和故障恢复

Temporal 的核心机制是 Durable Execution：

- Workflow Execution 的进度被持久化。
- 每个执行步骤通过 Event History 记录。
- Worker 故障后，新的 Worker 可以根据 Event History 重放 Workflow，重建执行状态。
- 已完成 Activity 的结果来自历史记录，不会因为重放而重复执行该 Activity。
- Activity Retry Policy 可以处理瞬时失败；永久失败则需要外部修复或人工介入。
- Workflow 可以等待 Timer、Signal 或其他消息，不要求执行进程一直占用内存。
- 长时间运行的 Workflow 必须考虑定义版本兼容；确定性重放要求执行逻辑变化时采用适当的 Versioning 方法。

值得借鉴：

1. **执行历史是事实来源**：当前状态可以从执行事件还原，而不是只保存一个会被不断覆盖的 status 字段。
2. **业务流程和运行 Worker 解耦**：进程停止不等于工作丢失。
3. **等待是持久状态**：等待人类审批、外部资源或特定时间，不需要长期占用一个运行中的进程。
4. **重试策略区分瞬时故障和永久故障**：不能将所有失败都转化为无限重试。
5. **运行定义版本兼容是硬问题**：长时间运行的实例必须知道自己基于什么定义版本启动。

需要注意：

Temporal 主要面向代码定义的 Workflow 和 Durable Runtime。它的确定性重放、Activity、Signal 等概念有很高参考价值，但不能直接替代我们需要的可视化生产 Workflow 编辑器、Artifact 依赖模型或人类工作台。

## 4. 对 AI-Native Game Studio 的关键设计启示

### 4.1 定义、编辑、运行分离

建议明确三个独立对象视角：

| 对象视角 | 职责 | 主要操作 |
|---|---|---|
| Workflow Definition | 表达一个可复用的流程定义及其版本 | 编辑、校验、比较版本、发布、废弃 |
| Workflow Designer | 对 Workflow Definition 的可视化编辑视图 | 增删节点、连线、设置参数、布局、预览 |
| WorkflowRun | 某个具体版本的一次运行 | 启动、观察、暂停/恢复、取消、重试、查看结果 |

Workflow Designer 不应自己维护另一份业务真相。画布修改最终应提交为领域命令，由领域层校验并保存 Workflow Definition。

WorkflowRun 创建时固定：

- Workflow Definition ID 和 Definition Version。
- 本次运行的输入参数与输入 ArtifactVersion。
- 触发来源、创建者、Iteration（如适用）。
- 运行策略、权限上下文和资源预算。
- 与运行有关的环境/工具配置版本或不可变引用。

运行过程中编辑 Workflow Definition，不得悄悄改变已有 WorkflowRun 的执行语义。新定义应作用于后续运行；已有运行如果需要迁移，必须显式执行迁移或重建决策，并保留原始运行基线。

### 4.2 图结构需要多种明确的关系语义

不能把所有连线都解释为“上一个节点完成后运行下一个节点”。

至少区分：

| 关系语义 | 表达内容 | 示例 |
|---|---|---|
| Control Dependency | 控制流前置关系 | A 成功后允许 B 启动 |
| Conditional Branch | 根据结构化条件选择路径 | 测试通过走发布分支，否则走修复分支 |
| Parallel / Join | 并行启动与汇合策略 | 多个专业任务并行生产，集成节点等待必需结果 |
| Artifact/Data Dependency | 对明确输入或交付物版本的依赖 | 程序任务消费玩法规格 v3 |
| Approval Gate | 审核或人类裁定门槛 | 交付物审核通过后继续 |
| Event / Wait | 外部事件或时间条件触发继续 | 等待人工试玩结论或构建完成 |

其中 Artifact/Data Dependency 应与 ArtifactDependency / ArtifactConsumption 体系保持一致。画布上的连线可以展示这种关系，但不能替代正式的版本引用和实际消费记录。

Task Dependency 与 Workflow Control Dependency 也不能混为一谈：一个 Task 可以被多个 Workflow 引用，而 Workflow 内的某个节点可以定义本流程特有的启动条件。

### 4.3 节点必须有输入输出契约

建议每类 WorkflowNode 至少定义：

- node_id、node_type、label、definition_version。
- inputs：输入端口、Schema、是否必需、输入来源。
- outputs：输出端口、Schema、产生条件。
- config：节点参数及其 Schema。
- execution_policy：超时、重试、失败传播、幂等和取消策略。
- permission_requirements：所需工具、资源和风险级别。
- references：Task、子 Workflow、Capability 或其他领域对象引用。

不同节点类型需要专属 Schema 和 Inspector，不要把所有配置都塞到一个自由 JSON 编辑框里。

Task 节点应引用既有 Task，不复制 Task 契约；其实际运行通过 WorkflowNodeRun 创建 TaskRun。TaskRun 的输出仍然是 ArtifactVersion，必须经过原有交付、审核和验证机制。

### 4.4 流程定义必须可静态校验

发布或运行前应有明确的静态校验阶段，至少检查：

1. 节点 ID 唯一，连线源/目标存在，端口类型有效。
2. 必需输入都有来源，或声明了合法默认值。
3. 条件表达式引用的字段存在且类型正确。
4. 分支和 Join 配置一致，不存在永远无法满足的汇合条件。
5. 无效循环、不可达节点、必需节点缺失等结构问题被识别。
6. Task 引用有效，Task 满足必要的 Ready 条件。
7. 输入 ArtifactVersion 已明确固定，依赖状态符合策略。
8. 所需 Capability、权限、预算、工具和执行环境可用。
9. 风险节点具有相应审核、人工授权或失败升级策略。

静态校验通过不代表运行成功；它只代表流程定义在结构和契约层面可以被接受。

### 4.5 手动调试必须与生产执行隔离

建议工作流编辑器支持三种调试方式：

- **全流程试跑**：使用测试输入执行整个草稿定义。
- **节点试跑**：选择某个节点，执行其所需的上游路径并观察输入输出。
- **局部路径试跑**：只运行特定分支或子图，便于验证局部逻辑。

为了避免重复调用外部服务，可以允许为特定节点固定测试输入或输出，或注入 Fixture / Mock。但这些数据必须明确标记为测试数据，不能被生产 WorkflowRun 隐式消费。

每次试跑应产生独立的测试运行记录，并标明它使用的是草稿版本、测试数据和模拟依赖还是实际外部服务。

### 4.6 执行事件是运行状态的事实来源

建议将运行事件作为追加式事实记录，例如：

- WorkflowRunCreated / Started。
- WorkflowNodeReady / Scheduled / Started。
- InputResolved / ArtifactConsumed。
- TaskRunCreated / Started / Succeeded / Failed。
- ArtifactVersionProduced。
- ReviewRequested / ReviewCompleted。
- HumanInputRequested / Received。
- NodeWaiting / Resumed / Retried / Cancelled。
- WorkflowRunCompleted / PartiallyCompleted / Failed。

事件应包含稳定 ID、所属 Project、WorkflowRun、WorkflowNodeRun / TaskRun、发生时间、来源主体、事件类型、相关对象引用和必要的结构化负载。

当前运行状态、时间线、Agent 进度、节点状态和统计指标应由事件及领域记录形成投影。不能仅保存 Agent 汇报的“完成百分比”作为权威进度。

事件本身不应承载大型 Sprite、音频、代码包和构建文件。它们应引用 ArtifactVersion 或外部 Blob；事件记录负责追溯“发生了什么、引用了什么、结果在哪里”。

### 4.7 重试、恢复与副作用必须明确

对失败节点进行重试前，平台至少应回答：

- 失败节点实际收到的输入是什么？
- 输入引用的 ArtifactVersion 是否仍有效？
- 哪些前置节点已经成功，哪些节点可以复用结果？
- 失败动作是否已经产生外部副作用？
- 重试是否幂等？如果不幂等，是否需要人工确认或补偿？
- 是否仍使用原来的 Agent / Model / Tool / Skill 版本？
- 是否需要重新创建 TaskRun / Attempt？
- 重试失败后何时升级为人工处理？

对我们的领域模型，Task 重试继续遵循现有规则：每次执行创建新的 TaskRun，并递增 attempt_no。不能把上一次 TaskRun 改成“重新运行”，也不能覆盖之前的日志、输入和输出。

WorkflowNodeRun 的重试记录也必须保留每次尝试。节点复用前置结果应基于明确的执行状态和输入快照，而不是简单跳过所有已显示为 completed 的节点。

### 4.8 子 Workflow 与专业模板复用

借鉴 Node-RED Subflow 的封装思想，但平台子流程必须保留独立领域身份和版本。

建议支持：

- 子 Workflow 作为一个可引用、可独立校验的 Workflow Definition。
- 父 Workflow 通过明确输入输出 Schema 调用子 Workflow。
- 每次调用创建可追踪的子 WorkflowRun，并关联父子关系。
- 子 Workflow 可以有自己的节点、TaskRun 和 Artifact 记录。
- 子 Workflow 新版本发布不应自动改变已有调用快照。
- 通用生产环节可以沉淀成项目内模板或跨项目模板，但使用方必须固定所采用的模板版本。

### 4.9 人类介入应是流程的一等能力

Human Input、Review / Approval、Wait 不应被当作普通 Task 节点的临时暂停技巧。

它们需要明确：

- 等待谁或等待什么决策。
- 需要人类查看的输入、交付物、风险和证据。
- 可选裁定及其业务后果。
- 超时、升级、撤回和重新打开策略。
- 谁拥有批准权，执行者与批准者是否冲突。
- 人类操作产生的 Decision、Review 或 Acceptance 记录。

AI 可以整理材料、提出建议和执行授权范围内的后续步骤，但不得自我批准其负责的最终交付。

## 5. 推荐的概念架构映射

不建议把上述项目的模块名称直接复制过来。结合现有领域模型，建议用以下能力边界组织实现：

| 能力 | 核心职责 | 依赖/关联的现有对象 |
|---|---|---|
| Workflow Designer | 画布、节点 Inspector、连线、布局、差异视图 | Workflow、WorkflowNode |
| Workflow Definition Registry | 定义版本、草稿、发布、模板与版本比较 | Workflow、Workflow Definition Version |
| Workflow Validator | 图结构、端口、Schema、条件和权限前置校验 | WorkflowNode、Task、ArtifactVersion |
| Workflow Coordinator | 节点就绪判断、调度、分支、并行、汇合 | WorkflowRun、WorkflowNodeRun、TaskRun |
| Node Executors | 执行 Task、Condition、Wait、Review、Subworkflow 等节点 | WorkflowNode、Task、Agent Runtime |
| Execution Event Store | 追加记录真实执行事件、支持查询和重建投影 | WorkflowRun、TaskRun、AgentRun、AuditEvent |
| Execution Projection | 形成画布运行覆盖层、时间线、Agent 面板和状态指标 | 事件记录与领域状态 |
| Artifact Integration | 固定输入版本、记录实际消费、关联产出 | ArtifactVersion、ArtifactConsumption、ArtifactDependency |
| Governance Integration | 权限、人工授权、Review、Acceptance 和审计 | Decision、Review、Acceptance、AuditEvent |

这里的能力边界不要求一开始都拆成独立部署服务。它们可以在同一应用内模块化实现，先保证职责和数据契约清楚。

## 6. 统一工作台的交互建议

Workflow 工作区不能只是一张静态流程图。建议至少包含以下视图与操作：

| 工作区区域 | 主要用途 |
|---|---|
| 节点面板 / Palette | 按专业能力和节点类型浏览可用节点 |
| Workflow Canvas | 编辑节点、端口、连线、分组和子流程 |
| Inspector | 配置所选节点的输入输出、Task 引用、策略和权限 |
| Validation Panel | 展示结构错误、契约错误、缺失输入和风险 |
| Definition History | 比较版本、查看变更、发布或回退到旧定义 |
| Run Selector | 在草稿试跑、历史运行和生产运行之间切换 |
| Runtime Overlay | 在节点和连线上叠加真实状态、耗时、阻塞和失败 |
| Execution Timeline | 按时间查看事件、工具调用、人工操作和交付物 |
| Artifact Panel | 查看节点实际消费与产生的 ArtifactVersion |
| Agent / TaskRun Panel | 观察执行者、Attempt、上下文、预算、工具和控制状态 |

建议把 Canvas 的编辑模式和运行观察模式视觉区分：

- **Edit Mode**：画布表达定义结构，节点位置和连线可编辑。
- **Run Mode**：画布表达某次 WorkflowRun，叠加真实执行状态和事件；不得把运行中的状态当成定义修改。
- **Compare Mode**：比较不同 Workflow Definition Version，或比较两次运行的路径、输入、输出和失败原因。

用户点击运行中的节点，应能直接定位到相关 WorkflowNodeRun、TaskRun、AgentRun、ArtifactVersion 和 Evidence，而不是只看到一个红/绿状态图标。

## 7. 不应照搬或过早决定的设计

1. **不把 React Flow 等画布库当成 Workflow 引擎。** 画布技术选择不能先于领域 Schema、编辑命令和运行协议。
2. **不把 Node-RED 的松散消息机制直接作为生产领域契约。** 游戏研发的 Task 输入、Artifact 依赖、验收条件和版本必须明确。
3. **不依赖全局共享 Context 传递生产事实。** 重要输入必须可见、可追溯、可版本化。
4. **不照搬 n8n 的节点调度顺序。** 平台需要定义自己的并行、分支、Join、失败传播和冲突规则。
5. **不把测试数据固定机制带入生产。** Manual / Partial Execution 必须与 Production Execution 隔离。
6. **不将 Temporal 的代码式 Workflow 视为可视化工作台的替代品。** 可借鉴 Durable Execution、Event History 和 Versioning 思想，不等于必须采用 Temporal。
7. **不把事件日志变成所有业务数据的存储。** 大型内容、代码和多媒体应由 Artifact/Blob 系统保存，事件引用其版本。
8. **不把重试等同于重新从头执行。** 必须有输入快照、幂等策略、副作用记录和 Attempt 历史。
9. **不让一个 Workflow 同时承担所有组织层级。** 产品生命周期、Workflow、Iteration 和 Task 各自解决不同问题；复杂流程应通过子 Workflow 组合，而非无限膨胀为单张巨型画布。

## 8. 借鉴优先级

### P0：进入第一阶段架构设计时必须明确

1. Workflow Definition 图结构 Schema 和稳定 ID。
2. 节点类型、端口 Schema、输入输出契约。
3. Control Dependency、Conditional Branch、Parallel/Join 与 Artifact Dependency 的语义边界。
4. Workflow Definition Version 与运行输入快照。
5. WorkflowRun / WorkflowNodeRun / TaskRun 的独立运行记录。
6. 静态校验与 Definition of Ready 的衔接。
7. Manual / Partial / Production Execution 的隔离。
8. 基于事件和领域记录形成真实运行投影。
9. 失败重试、Attempt、幂等和外部副作用规则。
10. 人工审批、等待和授权边界。

### P1：核心闭环可用后逐步补足

- Subworkflow 和可复用 Workflow Template。
- 持久化 Wait、外部事件唤醒和长时间运行恢复。
- Definition Version Diff、运行版本追溯和兼容性检查。
- 节点级输入输出调试、Fixture 管理和历史运行复现。
- 事件时间线、运行比较和影响分析。
- 调度队列、资源预算、优先级和并发公平性。
- 更细粒度的事件存储、投影重建与归档机制。

### P2：有明确规模需求后再考虑

- 任意脚本化节点和通用 BPMN 兼容。
- 跨组织、跨项目工作流市场和复杂权限共享。
- 多区域分布式调度与复杂高可用部署。
- 自动化的运行定义迁移和复杂补偿事务。
- 图形化事件重放、分支实验和高级调试工具。

## 9. 最小原型验证建议

不建议先搭建完整的通用 Workflow 平台。先用一个包含并行生产、人工审核、集成验证和返工的真实游戏研发流程，验证定义与执行是否分层正确。

建议原型流程：

1. 读取一份已确定版本的设计 Artifact。
2. 并行启动两个独立 Task：一个生成美术资源，一个准备实现所需的数据/配置。
3. 等待两个 Task 各自产生明确 ArtifactVersion。
4. 进入人工 Review 节点，用户可以接受、要求修改或拒绝。
5. 集成 Task 消费已审核版本，产生 Build Artifact。
6. 自动 Verification 节点执行验证；失败时创建 Issue / Defect。
7. 修复 Task 只针对失败问题执行，完成后重新验证，不重复生产已经有效的上游成果。

原型必须覆盖以下验证场景：

| 场景 | 验收重点 |
|---|---|
| 编辑草稿时已有 WorkflowRun 运行 | 运行实例继续使用创建时固定的定义版本和输入快照 |
| 从画布执行单个节点 | 仅运行必需的前置路径，输入数据可追溯 |
| 使用固定输出调试下游 | 测试固定数据不会进入生产运行 |
| 两个 Task 并行生产 | 结果独立保存，Join 按明确条件汇合 |
| 人工 Review 等待期间服务重启 | 等待状态不丢失，恢复后能继续 |
| 节点执行产生外部副作用后失败 | 重试前能够识别副作用并应用幂等或人工确认策略 |
| Task 重试 | 创建新 TaskRun / Attempt，历史记录和旧产物不被覆盖 |
| 上游 ArtifactVersion 更新 | 下游影响范围可计算，运行不会隐式切换输入版本 |
| Agent 汇报完成但没有有效输出 | 系统不把自报当作 TaskRun 成功或验收通过 |
| 执行者尝试批准自己的最终交付 | 权限与职责规则阻止自我批准 |

原型通过这些场景后，再决定是否引入独立 Durable Execution Engine、采用何种图编辑器或拆分部署服务。

## 10. 对现有产品定义的影响

本次研究与现有产品定义总体一致，不要求立即修改产品愿景、总体领域模型或核心生产流程。现有模型已经明确了 Workflow / WorkflowRun / WorkflowNode / WorkflowNodeRun / TaskRun / ArtifactVersion 的主要职责。

后续架构设计时需要把以下问题补充为明确的技术契约：

1. Workflow Definition 的 Schema、图结构版本和静态校验规则。
2. WorkflowNode 的输入输出端口、类型系统和配置 Schema。
3. 控制流边、数据/Artifact 依赖边以及实际消费记录的映射。
4. Definition Draft / Published / Retired 等生命周期语义。
5. WorkflowRun 输入快照和执行环境快照。
6. Execution Event 的分类、结构、持久化、查询和投影重建。
7. 节点重试、恢复、幂等、副作用和补偿协议。
8. 画布编辑命令与领域命令、权限校验之间的映射。

以上均为后续设计任务，不代表当前已经完成实现，也不在本次研究中直接修改现有领域定义。

## 11. 研究结论

对 AI-Native Game Studio 而言，真正值得吸收的不是某一个项目的整套 Workflow 实现，而是四类能力的组合：

- 从 React Flow 学习如何构建可定制、可编辑、可保存的流程画布。
- 从 Node-RED 学习子流程封装、共享配置和节点间数据传递的组织方式，同时避免隐藏共享状态。
- 从 n8n 学习草稿/发布隔离、节点级调试、运行记录和可视化执行闭环。
- 从 Temporal 学习事件历史、持久等待、故障恢复、重试策略和运行定义版本兼容。

最终应由平台自己的领域模型统一这些能力：

**Workflow 定义生产流程；WorkflowRun 记录一次运行；WorkflowNodeRun 记录节点事实；TaskRun 承载实际工作尝试；ArtifactVersion 承载可消费交付物；Review、Verification 和 Acceptance 决定成果是否满足质量与业务要求。**

画布负责让人类和 AI 看见并修改生产组织方式，执行引擎负责可靠运行，领域模型负责保证业务语义、版本和交付追溯不被工具实现取代。
