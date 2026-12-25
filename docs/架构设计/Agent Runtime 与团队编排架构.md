# Agent Runtime 与团队编排架构

> 文档状态：子系统架构候选方案
> 版本：0.1.0
> 更新日期：2026-12-25
> 上位文档：业务能力与领域上下文候选地图.md、总体系统架构.md、统一工作台与前端交互架构.md、任务与工作流执行模型.md

## 1. 设计目标

Agent Runtime 是 AI-Native Game Studio 的专业执行能力，不是平台全部业务逻辑的承载者，也不是产品领域模型本身。

本架构需要回答：
- Agent 是什么，Agent Team 如何组织？
- Role、Capability、Model、Tool、Skill 分别承担什么职责？
- Workflow 如何请求 Agent 执行 Task？
- TaskRun、AgentRun、Session 和 Tool Invocation 如何关联？
- Agent 如何获得正确的项目上下文和权限？
- 多 Agent 如何委派、并行协作和汇总结果？
- 人类如何观察、介入、暂停、恢复和终止执行？
- Runtime 如何处理失败、恢复、资源释放和外部副作用？
- 不同 Agent Runtime 实现如何在不改变平台领域模型的前提下替换？

本文件定义逻辑架构和职责边界，不裁定具体开源 Harness、模型 SDK、Agent Framework 或运行位置。

## 2. 核心设计原则

1. **Agent 是执行主体，不是工作定义。** Task 定义工作目标和交付契约，Agent 负责在授权范围内执行。
2. **Agent 配置与 AgentRun 分离。** Agent 是可复用配置身份，AgentRun 是一次具体运行。
3. **TaskRun 与 AgentRun 分离。** 一次 TaskRun 可以由一个主 AgentRun 执行，也可以包含多个协作 AgentRun；AgentRun 也不等于一次模型调用。
4. **Workflow 与 Agent Team 分离。** Workflow 负责流程控制，Agent Team 负责执行主体组织。
5. **能力声明与具体实现分离。** 平台按 Capability 契约调度，不绑定某个模型或 Runtime。
6. **上下文按任务构建。** Agent 只能获得完成任务所需且被授权的信息，不默认读取整个 Project。
7. **工具操作受策略控制。** Tool 可用不代表 Agent 自动有权调用。
8. **运行事件与业务事实分离。** Agent 的文字报告不能替代平台确认的状态、Artifact 和 Evidence。
9. **执行结果必须可消费。** 重要 Task 必须提交结构化结果和 Artifact，而不只是自然语言总结。
10. **人类保留最终裁定权。** Agent 不批准自己的高风险操作、最终交付或项目决策。

## 3. Agent 执行模型

### 3.1 核心对象关系

| 对象 | 定义 | 生命周期 |
|---|---|---|
| Agent | 可复用的执行主体配置和身份 | 跨 Task 长期存在 |
| Agent Profile Version | Agent 的角色、指令、能力和配置版本 | 不可变版本 |
| AgentTeam | 多个 Agent 的组织和协作配置 | 项目或模板级 |
| Role | 职责和责任范围 | 可复用配置 |
| Capability | 可验证的执行能力声明 | 版本化声明 |
| Model Binding | Agent 可使用的模型策略和供应商绑定 | 可替换配置 |
| Tool Definition | 工具 Schema、用途和风险描述 | 版本化定义 |
| Skill | 专业知识、规则和方法 | 版本化内容 |
| TaskRun | Task 的一次执行尝试 | 每次 Attempt 独立 |
| AgentRun | 一个 Agent 在某次工作中的运行实例 | 每次运行独立 |
| Session | Runtime 内部持续交互和上下文状态 | 可持续、可恢复 |
| Tool Invocation | 一次工具调用记录 | 每次调用独立 |
| Context Snapshot | 本次运行实际使用的上下文引用和摘要 | 固定快照 |
| Execution Result | 结构化执行结果、状态和交付引用 | 运行结算时提交 |

### 3.2 TaskRun、AgentRun 与 Session

建议采用以下关系：

- WorkflowNodeRun 根据 Workflow 规则请求执行 Task。
- Planning & Workflow 创建或请求创建 TaskRun。
- Agent & Execution 为 TaskRun 选择执行计划和主 Agent。
- 一个 TaskRun 至少关联一个主 AgentRun。
- 主 Agent 可以创建子 AgentRun 执行委派任务。
- 子 AgentRun 共享父 TaskRun 的授权上限，但可以拥有更窄的任务和工具权限。
- AgentRun 可以使用一个或多个 Session；Session 是 Runtime 交互状态，不是平台 Task 的业务事实。
- 一个 Session 不应同时被无关 TaskRun 共享，除非明确的隔离、权限和上下文策略允许。
- TaskRun 结算时汇总 AgentRun 结果、工具事实、交付物和验证状态。

```mermaid
flowchart TB
    WR[WorkflowNodeRun]
    TR[TaskRun]
    AR1[主 AgentRun]
    AR2[协作 AgentRun]
    AR3[协作 AgentRun]
    S1[Session]
    S2[Session]
    T1[Tool Invocation]
    T2[Tool Invocation]
    A1[Artifact Candidate]
    RESULT[TaskRun Result]

    WR --> TR
    TR --> AR1
    AR1 --> AR2
    AR1 --> AR3
    AR1 --> S1
    AR2 --> S2
    S1 --> T1
    S2 --> T2
    AR1 --> A1
    AR2 --> A1
    A1 --> RESULT
```

该图表达一种允许的协作形态，不要求每个 TaskRun 都创建多个 AgentRun 或多个 Session。

### 3.3 Agent 不等于长期运行进程

Agent 是平台层的可配置身份和能力组合。它可以由不同 Runtime 实现，也可以在不同运行环境中启动。AgentRun 才代表一次运行实例。

平台不能把某个进程、容器、会话或 Harness 内部对象直接作为 Agent 的唯一身份。

## 4. Agent Profile 与团队模型

### 4.1 Agent Profile

Agent Profile 至少描述：
- 稳定 Agent ID 和名称。
- Profile Version。
- 目标职责和 Role。
- Capability 声明及其证据或验证状态。
- 可使用的 Model Policy。
- 可使用的 Tool / Skill 引用。
- 上下文策略。
- 预算、并发和超时策略。
- 安全策略和授权上限。
- 结构化输出契约。
- 默认 Runtime Provider / Execution Environment 约束（如需要）。

Agent Profile 不应直接存放供应商密钥或本地节点凭据。凭据由受控 Secret / Credential 系统管理。

### 4.2 Role 与 Capability

Role 表达“负责什么”，Capability 表达“能够做什么”。

例如：
- Role：Gameplay Programmer。
- Capability：Cocos TypeScript Implementation、Cocos Scene Integration、Runtime Debugging。
- Tool：文件读取、代码编辑、Cocos CLI、调试器。
- Skill：项目代码规范、Cocos 组件约定、性能优化方法。

一个 Role 可以要求多个 Capability；一个 Agent 可以承担多个 Role；一个 Capability 可以由不同 Agent 或工具组合提供。

Capability 声明不等于能力已经被验证。平台应区分声明、验证通过、验证失败和未知状态，并记录验证范围。

### 4.3 AgentTeam

AgentTeam 是任务执行主体的组织配置，不是 Workflow，也不是所有 Agent 的静态树形结构。

建议支持：
- 固定团队模板：项目长期使用的专业分工。
- 任务执行小组：围绕特定 TaskRun 临时组成。
- 主执行者与协作者：明确结果汇总责任。
- 委派关系：主 Agent 向子 Agent 分配边界明确的子工作。
- 共享资源和并发限制：避免团队内 Agent 无约束争抢同一文件或外部资源。

首发不要求动态 Agent 社会或复杂组织模拟。先支持一个主 Agent 加少量受控协作 Agent，并保证每个协作任务有明确输入、输出和责任归属。

## 5. Agent Runtime 逻辑架构

建议把 Agent Runtime 抽象为以下组件：

### 5.1 Runtime Provider

提供具体 Agent 执行能力的实现适配器。

职责：
- 创建 Agent Runtime Instance。
- 恢复支持持久化的 Session。
- 提交消息或执行请求。
- 获取结构化运行事件。
- 请求暂停、恢复、取消和终止。
- 等待运行静默或结算。
- 释放运行资源。
- 返回结构化执行结果和错误。

Provider 必须声明支持的能力和限制，例如是否支持暂停、恢复、Session 持久化、流式事件、工具调用拦截、子 Agent 和取消确认。

### 5.2 Runtime Host

Runtime Host 负责承载 Runtime Provider 并实施平台控制策略。

职责：
- 运行实例创建与所有权管理。
- 生命周期监督和资源回收。
- 并发、预算、超时和隔离。
- 上下文与工具策略注入。
- 事件标准化和持久化。
- 人工控制命令转发。
- 崩溃恢复和运行状态对账。

Runtime Host 不应把所有 Agent Runtime 内部状态强行映射为平台领域状态。平台只保存有明确业务意义、可恢复或需要审计的事实。

### 5.3 Context Builder

Context Builder 根据 TaskRun 输入和权限生成上下文。

建议按阶段构建：
1. 项目基础上下文：项目目标、引擎、技术和生产约束。
2. 任务上下文：Task 契约、完成判据和本次执行输入。
3. 相关设计与知识：被明确引用的 DesignArtifact、Specification 和 Skill。
4. 交付物上下文：指定 ArtifactVersion、依赖和历史版本。
5. 执行环境上下文：当前工作区、工具能力和环境信息。
6. 执行历史摘要：与本次任务相关的历史尝试和失败经验。

每一阶段都必须执行权限过滤、来源记录和 token / 内容预算控制。

Context Snapshot 应记录：
- 实际引用的对象 ID 和版本。
- 关键内容 Digest 或稳定引用。
- 过滤与裁剪规则版本。
- 组装时间和执行策略版本。
- 未纳入内容及原因（适用时）。

不要将整个项目数据库或所有历史会话直接塞入 Agent 上下文。

### 5.4 Model Gateway

Model Gateway 为 Runtime 提供统一模型调用能力。

职责：
- Provider 注册和模型能力声明。
- 模型选择和路由策略。
- 请求、流式响应和工具调用协议适配。
- 超时、重试、速率限制和成本统计。
- 凭据保护、数据策略和供应商错误归一化。

Model Gateway 不决定 Task 的业务状态，也不应把模型供应商特有字段扩散到领域模型。

### 5.5 Tool Runtime

Tool Runtime 负责工具注册、Schema 校验、授权检查和实际调用。

每个 Tool 至少声明：
- Tool ID、版本和描述。
- 输入输出 Schema。
- 所需 Capability 和权限。
- 风险等级与审批要求。
- 执行位置和目标资源范围。
- 超时、取消、幂等和副作用语义。
- 结果和 Evidence 生成方式。

工具调用必须经过服务端策略或可信执行节点的授权检查。模型输出的 Tool Call 是不可信请求，不是已经获得授权的命令。

### 5.6 Event & Result Collector

负责采集并规范化：
- Agent 状态变化。
- 模型请求和响应的可审计摘要。
- 工具调用开始、结果和错误。
- 子 Agent 创建、委派和汇总。
- 运行预算和耗时。
- 中间产物引用。
- 最终结构化结果和结算状态。

需要区分持久化执行事实与高频瞬时信号。流式 token、临时进度和心跳可以用于实时 UI，但不能代替最终执行记录和交付证据。

## 6. 执行位置与部署候选

Agent Runtime 不必与中心平台或项目执行节点绑定为同一进程。至少需要比较以下三种方案。

### 方案 A：中心托管 Runtime

Agent Runtime 运行在中心平台 Worker 环境，通过远程 Adapter 调用外部工具和项目执行节点。

优点：
- 执行管理和模型路由集中。
- 不依赖用户工作站持续运行 Agent 进程。
- 统一运维、监控和升级。

限制：
- 需要把本地工程操作委派给执行节点。
- 本地工具调用和远程 Runtime 的网络往返增加复杂度。
- 私有项目内容需要按授权传输给中心运行环境。

### 方案 B：项目节点本地 Runtime

Agent Runtime 运行在开发者工作站或受控构建机，由中心平台下发任务并接收结果。

优点：
- Agent 可以直接访问本地工程和工具。
- 工程文件不必为每次操作都跨网络传输。
- 本地工具链和执行环境更容易保持一致。

限制：
- 节点离线会影响 Agent 连续执行。
- 用户机器资源和安全隔离成为关键约束。
- Runtime 升级、模型凭据和运行监控需要节点侧管理。

### 方案 C：混合 Runtime

中心平台管理 Agent 身份、团队、调度、上下文授权和执行状态；根据任务敏感度和工具需求，将实际 Agent Runtime 或部分工具执行分配到中心 Worker 或本地执行节点。

优点：
- 可兼顾中心管理与本地工程访问。
- 不同任务可以选择合适执行位置。
- 为未来远程构建机和本地模型保留扩展空间。

限制：
- 运行位置选择、状态同步和恢复语义更复杂。
- 必须明确中心和节点之间的会话所有权、事件顺序和凭据传递。
- 首发不能同时把两种环境都做成完整独立平台。

### 当前建议

暂不冻结 A/B/C。先以中心控制面为确定约束，Agent Runtime 采用可替换 Provider 契约；首发验证时选择一个最小执行位置，并将需要本地工程操作的工具通过 Project Execution Node 执行。是否将完整 Runtime 下沉到节点，留待本地工具链、隐私和离线需求评估后裁定。

## 7. 多 Agent 委派与协作

### 7.1 委派不是简单启动另一个 Agent

一次委派必须形成结构化的子工作契约：
- 子任务目标和范围。
- 输入 ArtifactVersion 与上下文引用。
- 预期输出类型和 Schema。
- 完成判据。
- 可用 Tool / Skill / Model。
- 权限和资源预算。
- 超时、失败和取消策略。
- 结果回传和汇总责任。

子 Agent 不能自行扩大父 TaskRun 的目标和授权范围。

### 7.2 并行执行与隔离

并行 Agent 必须有明确写入边界：
- 只读共享输入可以复用。
- 每个并行生产者应拥有独立工作区、分支或隔离副本。
- 同一 Artifact 的并行写入需要冲突检测和合并策略。
- 不能仅依赖 Agent 之间的自然语言约定避免覆盖。
- 合并结果必须产生新的 ArtifactVersion，并保留来源关系。

隔离方式应根据内容类型选择：代码可以使用分支或 Worktree；图像、音频和结构化设计需要各自的工作副本和合并规则；Cocos 工程导入需要通过 Engine Adapter 的 Preview / Apply 机制。

### 7.3 结构化结果与汇总

子 Agent 应返回符合约定 Schema 的结果，包括：
- 结论和完成状态。
- 已完成工作。
- ArtifactVersion 引用。
- 未完成项和阻塞。
- 运行事实和关键 Evidence。
- 风险、假设和需要人类裁定的事项。

主 Agent 可以综合多个结果，但不能把子 Agent 的自报状态直接当成平台确认事实。平台应校验结果 Schema、交付引用和必要验证。

### 7.4 独立监督者

复杂或高风险任务可以配置独立 Reviewer / Advisor / Watchdog：
- Reviewer 检查交付质量和契约。
- Advisor 提供方案建议和风险分析。
- Watchdog 监控超时、循环、预算和异常状态。

监督者不能替代人类最终裁定，也不能仅凭模型自评作为质量证据。首发只在明确高价值场景中启用，不要求每个 TaskRun 都创建监督 Agent。

## 8. 人类控制与授权

Workbench 必须提供运行控制入口，但具体动作语义由 Runtime 能力决定。

| 操作 | 平台语义 | Runtime 要求 |
|---|---|---|
| Observe | 查看运行事实和实时信号 | 事件订阅与查询 |
| Steer | 补充信息或调整后续执行方向 | 明确输入注入时机和边界 |
| Pause | 请求暂停运行 | Provider 声明是否支持真正暂停 |
| Resume | 从受支持的暂停点继续 | 恢复能力和上下文一致性 |
| Cancel | 请求停止本次执行 | 协作式取消、确认和超时 |
| Terminate | 强制终止运行资源 | Host 负责资源回收和结果对账 |
| Approve | 授予明确操作权限 | 执行前重新校验授权 |
| Retry | 创建新的执行尝试 | 保留旧 Attempt 和输入快照 |

不能把不支持的底层能力伪装成已支持。例如 Runtime 不支持暂停时，平台应提供“请求停止”或“取消后重新执行”，而不是显示已暂停。

权限至少包含：
- 项目和 Workspace 范围。
- Tool / 操作范围。
- 文件路径和资源范围。
- 网络访问范围。
- 有效期和预算。
- 是否需要逐次审批。
- 是否允许委派，以及子 Agent 的权限上限。

默认拒绝未声明的高风险操作。审批记录必须绑定执行主体、TaskRun、具体操作、资源范围和有效期。

## 9. 生命周期、失败和恢复

### 9.1 AgentRun 生命周期

建议逻辑状态：

```text
created
  -> initializing
  -> active
  -> waiting / interrupted
  -> completing
  -> completed / failed / cancelled
```

状态机需要区分：
- Agent Runtime 正在初始化。
- 正在执行模型或工具操作。
- 等待外部输入或审批。
- 收到暂停/取消请求但尚未确认。
- 执行已静默，正在结算结果。
- 结果已提交平台并完成资源释放。

### 9.2 取消和资源释放

Runtime Host 必须拥有运行资源的所有权：
1. 记录取消请求。
2. 阻止新的工具调用和子 Agent 启动。
3. 向当前执行器和工具发送停止信号。
4. 等待执行器进入静默或达到超时。
5. 终止无法协作停止的受控进程。
6. 对已发起的外部副作用进行对账。
7. 释放 Session、子进程、连接和临时工作区。
8. 结算 TaskRun / AgentRun 状态并记录未完成结果。

取消不等于回滚。已经完成的外部副作用必须保留并明确记录。

### 9.3 恢复

恢复必须区分：
- Runtime Session 可恢复：使用持久化 Session 和兼容的 Runtime Provider 恢复。
- Runtime Session 不可恢复：基于固定输入快照创建新的 Attempt。
- 节点离线：等待节点重连并对账，不能默认任务未执行。
- 模型或工具请求结果未知：先查询或对账，不盲目重发。
- Agent 运行结束但交付未提交：允许从候选产物或执行记录恢复提交，但必须校验内容 Digest 和来源。

### 9.4 持久化与瞬时事件

必须持久化：
- AgentRun / TaskRun 的生命周期结算。
- 关键工具调用和外部副作用结果。
- 输入上下文快照引用。
- 交付物引用和结构化输出。
- 失败、取消、审批和资源使用等重要事实。

可以作为瞬时信号或按策略采样：
- 高频心跳。
- 临时 token 流。
- 不影响结算的瞬时 UI 进度。
- 可从持久化事实重新计算的临时展示数据。

具体事件保留周期、敏感信息脱敏和日志存储方案在数据与可观测架构中确定。

## 10. 安全边界

- Agent Profile 不直接携带明文密钥。
- Model Provider 凭据由受控凭据系统管理。
- Agent 只能访问 Context Builder 提供且授权的上下文。
- Tool Call 必须执行 Schema、权限、目标资源和风险检查。
- 高风险 Tool 默认拒绝或要求审批。
- 子 Agent 权限不得超过父 Agent 和 TaskRun 授权上限。
- Runtime 进程、工具进程和项目文件系统需要隔离。
- Agent 生成的脚本、代码和参数均视为不可信输入。
- 运行日志必须按权限过滤，避免跨项目或跨用户泄露内容。
- Runtime Provider 不能直接写入平台权威业务数据库。

## 11. 首发最小能力建议

首发不需要建设完整的 Agent 生态。建议先证明一个可用的专业执行闭环：

1. 可配置 Agent Profile、Role 和 Capability。
2. 支持一种稳定 Agent Runtime Provider。
3. 支持一个 TaskRun 的主 AgentRun。
4. 支持模型调用、受限 Tool 调用和 Skill 加载。
5. Context Builder 能按权限提供固定输入快照。
6. 支持结构化结果和 Artifact 提交。
7. 能观察运行事件、工具活动、错误和耗时。
8. 支持人工审批、取消和失败重试。
9. 对结果未知的外部操作提供对账入口。
10. 为未来多 Agent 委派保留契约，但首发不要求复杂动态团队。

首发 Agent 的实际专业能力由首发游戏项目和专业生产组合决定，不预设所有专业 Agent 同时上线。

## 12. 待裁定与待验证事项

### P0：进入 Agent Runtime 技术选型前解决

1. 首发 Agent Runtime 执行位置：中心 Worker、项目节点或混合模式。
2. 首发采用哪一个 Runtime Provider；需比较稳定性、可控性、可嵌入性、许可证和维护成本。
3. 首发主 Agent 是否支持少量子 Agent 委派，还是先单 Agent 执行。
4. Session 是否需要跨节点持久化恢复，首发的恢复边界是什么。
5. Tool 执行是否统一经中心 Tool Runtime，还是允许节点侧本地 Tool Adapter。
6. 模型密钥由中心平台持有还是允许用户本地凭据；数据出境和隐私策略如何表达。

### P1：实现阶段进一步验证

1. AgentTeam 静态模板与动态执行小组的模型。
2. 多 Agent 并行隔离与跨专业合并策略。
3. Context Snapshot 的存储粒度、压缩和复用。
4. Advisor / Watchdog 的实际收益和额外成本。
5. Agent Memory 与 Project Knowledge 的边界。
6. 运行事件保留、脱敏、检索和审计策略。
