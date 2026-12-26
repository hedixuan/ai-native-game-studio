# Agent Runtime 与模型接入技术选型

> 文档状态：推荐方案待裁定
> 版本：0.2.0
> 更新日期：2026-12-25

## 1. 选型目标

平台 Agent Runtime 必须支持：
- Agent、Role、Capability、TaskRun 和 AgentRun 的独立领域身份。
- 多模型供应商、结构化输出、工具调用、MCP、流式输出和多模态扩展。
- Context Builder、Skill、Tool Registry、权限策略和成本预算。
- 主 Agent、受控子 Agent 委派、结果汇总和运行事件采集。
- 暂停、恢复、取消、超时、重试和外部副作用 Reconcile。
- Agent 输出与平台权威事实分离；交付物必须经过 Artifact / Evidence 提交。
- 运行位置可在中心 Worker 或项目执行节点；具体位置由任务风险和能力决定。

核心判断：平台必须拥有 AgentRun / TaskRun 的业务控制权、权限决策和运行事实；第三方 Agent Harness 可以负责模型交互循环和工具执行机制，但不能成为平台业务状态的唯一来源。

## 2. 必须拆开的三个层次

### 2.1 Model Gateway / Provider Adapter

解决如何调用不同模型供应商：
- 统一请求 / 响应、流式协议、工具调用和结构化输出。
- 模型能力、上下文窗口、输入输出模态和价格元数据。
- 超时、限流、重试、Fallback、配额和成本统计。
- 凭据注入、供应商路由和数据策略。

### 2.2 Agent Harness

解决单个 Agent 如何完成一个执行回合：
- 构造模型上下文、调用模型、解析工具调用。
- 执行工具、回填结果、继续 Loop。
- 处理上下文压缩、会话、事件和模型特性。
- 可选子 Agent 委派、Guardrail、Human-in-the-loop。

### 2.3 Platform Agent Runtime

解决平台如何组织、授权和治理 Agent：
- 创建 AgentRun、绑定 TaskRun、选取 Harness 和 Model Profile。
- Context Builder 生成受权限过滤的上下文快照。
- Tool Runtime 在每次调用时独立判权。
- 记录事件、成本、工具调用、Artifact 提交和失败原因。
- 处理暂停、恢复、取消、重试和人类介入。
- 汇总结果并向 Task / Workflow / Artifact / Quality 领域提交事实。

不得把这三层合并成一个供应商 SDK 的 Agent 对象。

## 3. 候选方案比较

| 方案 | 主要定位 | 优势 | 主要限制 / 风险 | 适配判断 |
|---|---|---|---|---|
| 平台自研 Agent Harness | 自己实现完整模型 Loop 与工具系统 | 控制力强、领域集成直接、依赖少 | 需要长期维护 Provider 差异、流式协议、工具 Loop、上下文压缩和边界情况 | 不建议从零完整自研 |
| Pi SDK / Coding Agent | 可扩展编码 Agent Harness | TypeScript SDK、MIT、Extension / Skill / Prompt Template、RPC；轻量且可嵌入 | 更偏编码 Agent；默认不提供 Sub-agent / Plan Mode；不能代表所有专业 Agent | 首发代码类 Agent 的重要候选 |
| OpenAI Agents SDK TS | 轻量 Agent Loop / Handoff 框架 | TypeScript、MIT、工具、MCP、Guardrails、Sessions、Sandbox Agents、Handoff、Tracing | SDK 仍快速演进；Sandbox 及 Tracing 的数据边界需评估；业务 Workflow 仍需平台拥有 | 值得原型比较 |
| LangGraph JS | Stateful Agent Graph Runtime | 节点 / 状态图、Checkpoint、Human-in-the-loop、Fault Tolerance、Postgres Checkpointer | 与平台 Workflow 概念重叠；需要谨慎定义 Agent 内部 Graph 与业务 Workflow 的边界 | 复杂 Agent 内部流程候选，不作为默认总编排层 |
| Vercel AI SDK 7 | Provider / Tool / Streaming API 与 Harness Adapter | TypeScript 多 Provider、结构化输出、工具、流式；新增 HarnessAgent 可适配 Pi 等现有 Harness | 它不是平台权限系统或业务 Agent Runtime；需验证各 Provider / Harness 的功能覆盖和版本稳定性 | 优先评估为模型接入层 |

## 4. 当前推荐组合

<badge>推荐待裁定</badge>

**平台自有 Agent Runtime Control Plane + Vercel AI SDK 7 Provider Adapter + 可插拔 Agent Harness。**

首发优先验证：
- **通用模型调用**：Vercel AI SDK 7 Core 或自建 Provider Adapter；不依赖 Vercel AI Gateway 才能运行。
- **代码 Agent**：Pi SDK 作为本地 Node Harness 候选。
- **通用 Agent Loop**：对比 OpenAI Agents SDK TS，验证其 Provider 兼容、MCP、Guardrail、Session 和暂停恢复语义。
- **复杂 Agent 内部状态图**：仅在真实 Agent 任务需要时评估 LangGraph JS。

该组合不表示平台必须同时集成所有候选。首发应选择一个主 Harness，并为第二个 Harness 留出 Adapter 接口。

## 5. 为什么不建议完整自研 Harness

平台真正有差异化价值的是：
- 领域任务模型与交付物契约。
- Agent Team 的组织与职责。
- Context / Skill / Tool 的权限治理。
- 运行可观察、可控制、可恢复。
- Artifact / Evidence 的可信交付。
- 人类决策与质量验收。

模型供应商 API 的流式协议、工具调用解析、模型特性差异和会话处理属于高维护成本的基础设施。优先复用成熟 SDK，平台将差异封装在 Adapter。

但平台不能把第三方 Harness 的内部 Task、Session 或 Agent ID 当作权威业务 ID。它们只作为 Runtime Ref 被 AgentRun 引用。

## 6. 候选详细评估

### 6.1 Pi SDK

Pi 定位为可定制的 Agent Harness，支持交互式 CLI、自动化 JSON / Print 模式、RPC 和 TypeScript SDK。当前验证基线采用 npm 包 `@earendil-works/pi-coding-agent@1.11.0`（MIT）；官方 SDK 文档要求 Node.js / Bun 宿主，当前包安装要求 Node.js 22.19+。它提供 Extensions、Skills、Prompt Templates 和 Themes，适合围绕编码 Agent 构建自己的工作流。

优点：
- TypeScript / Node 生态，适合项目执行节点。
- MIT License。
- 结构相对精简，便于审查和裁剪。
- 可通过 Extension 注入项目专属工具和策略。
- 可以作为本地编码 Agent 的 Harness，而非平台所有 Agent 的统一模型。

限制：
- 默认不提供 Sub-agent 和 Plan Mode；这些能力需由平台或扩展实现。
- 需要验证 AgentRun 事件、会话恢复、取消、工具权限和工作区隔离的接入能力。
- 其默认工具集不能自动获得平台授权；必须通过 Node Tool Adapter / Tool Runtime 代理受控执行。

**判断：** 值得作为代码类 Agent 的首发候选，不宜直接承担平台全部 Agent Runtime。

### 6.2 OpenAI Agents SDK TypeScript

官方 SDK 提供 Agent Loop、Tools、MCP、Handoffs、Guardrails、Sessions、Human-in-the-loop、Sandbox Agents 和 Tracing。当前验证基线采用 npm 包 `@openai/agents@0.25.0`，MIT License。

优点：
- 原生 TypeScript，抽象相对少。
- 内置 Agent Loop、工具和委派机制。
- 具备 Guardrail、Session 和 Tracing。
- 可用 Sandbox Agent 表达具有文件工作区和命令能力的 Agent。

风险：
- 版本迭代快，正式采用前必须固定具体版本并评估破坏性变更。
- 内置 Tracing 的数据采集和外发策略必须关闭或替换为平台 OTel 管道，除非经过明确授权。
- Sandbox Agent 的工作区、文件和命令权限必须接入平台 Sandbox，不可因 SDK 提供 Sandbox Agent 就认定宿主隔离已满足。
- 平台仍需拥有 TaskRun、AgentRun、Approval、Artifact 和 Acceptance 状态。

**判断：** 是重要候选，需验证非 OpenAI Provider、MCP、事件生命周期和权限拦截能力。

### 6.3 LangGraph JS

LangGraph 定位为长时间运行、有状态的 Agent Graph Runtime。Checkpoint 可在每个 super-step 保存 Graph 状态，支持 Human-in-the-loop、Fault Tolerance 和时间回溯；官方提供 Postgres Checkpointer。

优点：
- 显式 Graph State、Node 和 Edge。
- 适合复杂多步骤 Agent 内部计划和动态分支。
- Checkpoint 与 Postgres 持久化选项明确。
- MIT License。

风险：
- 平台已有独立 Workflow Definition / Run 模型；若两者同时承担跨专业业务编排，容易出现两个 Workflow 真相源。
- Checkpoint State 不等于平台 Artifact、Approval 或 TaskRun。
- Durability 模式不同会改变崩溃恢复保证，必须明确使用 sync / async / exit 的范围。

**判断：** 仅作为复杂 Agent 内部图执行候选；不作为平台业务 Workflow 的默认引擎。

### 6.4 Vercel AI SDK 7

AI SDK 7 是 TypeScript AI 应用工具包，覆盖 Provider API、结构化输出、Tool Calling、Streaming、Harness Adapter 等。它可以不依赖 Vercel 部署运行，也可以直接使用 Provider 包连接供应商。

新增 Harness 抽象允许以统一接口接入 Pi、Codex、Claude Code 等完整 Agent Runtime。Provider 与 Harness 是不同层次：Provider 提供模型调用，Harness 提供 Agent Loop、工作区、工具、会话和权限流。

优点：
- 适合 Node.js / TypeScript 后端。
- Provider 与 Harness 两类接口都可用。
- Apache 2.0 License。
- 可减少平台自己处理模型协议和流式响应的工作量。

风险：
- 新主版本变化较快，需要锁定版本并检查 Provider / Harness Adapter 的成熟度。
- AI SDK Tool 的 execute 不能直接绕过平台 Tool Runtime；执行必须委托给服务端或 Node 的授权工具端口。
- 使用 AI Gateway 会增加外部服务依赖；平台可以选择 Provider 包直连供应商。

**判断：** 优先作为模型协议适配层进入原型验证；是否采用 Harness Adapter 要逐个验证。


### 6.5 AI SDK 7.1 的近期变化与采用边界

截至 2026-12-25，AI SDK 已发布 7.1。它增加了运行中 Agent steering、工具并发控制、流错误恢复、跨进程 Trace 关联、WorkflowAgent Durable Run，以及更多 Harness Adapter。其固定发布节奏为每月 minor、每年 major。

需要特别注意：
- Harness Adapter 属于较新的集成层，官方仍提示接口可能发生破坏性变化；2026-12-17 的迁移说明要求升级 Harness 与 Adapter v2，并指出 v1 Session 不能直接恢复到 v2。
- 因此，AI SDK 7.1 的 Provider / Core API 与 Harness Adapter 必须分开评估。前者可以作为模型协议层候选，后者暂不成为平台核心运行时契约。
- 即使采用 HarnessAgent，平台仍必须控制 AgentRun 生命周期、工具授权、Sandbox Profile、凭据注入、审计和 Artifact 提交。
- `WorkflowAgent` 提供的 Durable Run 也不能自动替代平台业务 Workflow；需要验证其恢复语义、外部副作用边界以及与平台 WorkflowRun 的映射。
- 不应仅凭适配器数量增加就推断任意 Harness 的事件、会话、取消和权限语义完全等价。

**更新后的判断：** AI SDK 7.1 作为 Provider / Core Adapter 的候选优先级保持；Harness Adapter 作为实验性互操作层，不作为首发架构依赖。首发仍只选一个主要 Harness，另一个仅作为对照原型。


### 6.6 Pi RPC 与 OpenAI Agents SDK 的运行边界

近期官方资料进一步明确了两类 Harness 的接入方式：

**Pi**
- 官方 RPC Mode 通过长生命周期子进程运行，以 stdin/stdout JSONL 传递命令、响应和事件；官方建议 Node.js / Bun 宿主优先使用 SDK，需要进程边界或跨语言集成时使用 RPC Client。
- 对平台 Node 而言，RPC 模式有利于将 Harness 进程与 Node Control Host 分离，但“子进程边界”本身不是 Sandbox。文件、网络、Secret、子进程和资源限制仍必须由 Node Sandbox Provider 实施。
- 原型必须比较 In-process SDK 与 RPC 两种接入方式，重点观察事件完整性、取消时的进程回收、Session 恢复、标准输出污染和异常退出后的状态对账。

**OpenAI Agents SDK TypeScript**
- 官方 TS SDK 提供 Agent Loop、Function Tools、MCP、Sessions、Handoffs、Guardrails、Tracing 和 Human-in-the-loop。
- HITL 工具审批会暂停 Run，返回可恢复的 RunState；应用可以序列化状态并在之后恢复同一 Run。这是可借鉴的执行机制，但平台 Approval 仍必须由 Governance & Identity 生成和裁定，不能直接信任 Harness 内部审批结果。
- SDK 内建 Tracing 默认可记录模型调用、工具调用、Handoff 和 Guardrail。平台必须明确关闭、过滤或接管数据导出，避免把 Prompt、工具参数、项目源码或 Secret 发送到未经批准的外部观测服务。
- MCP 支持 Hosted、Streamable HTTP 和 stdio；本地 / 私有 MCP 应由受控 Runtime 管理连接、过滤和审批，不让 Agent 任意创建网络连接。

**当前对比结论：** Pi 更适合作为可嵌入或独立子进程的本地编码 Harness 候选；OpenAI Agents SDK 更适合作为通用 Agent Loop 对照。二者都不能取代平台 Tool Runtime、Sandbox、Approval 和 Audit。是否采用必须由同一组任务和故障注入结果决定。

## 7. Model Gateway 选型

| 方案 | 优势 | 限制 | 适配判断 |
|---|---|---|---|
| 平台自建 Provider Adapter | 与权限、成本、模型 Profile 和数据策略直接整合 | 需要维护 Provider 适配和模型元数据 | 必须保留的平台边界 |
| Vercel AI SDK | TypeScript、结构化输出、Streaming、多 Provider | SDK 的抽象范围和 Provider 差异需要验证 | Node / TS 首选候选 |
| LiteLLM Gateway | 自托管 OpenAI 兼容入口、模型路由、虚拟 Key、预算和日志 | Python 服务独立部署；开源与 Enterprise 功能需区分 | 当模型供应商数量和路由复杂度增加时再评估 |
| 供应商原生 SDK | 新模型能力及时、类型定义完整 | 多供应商代码分散，Fallback / 统计重复建设 | 作为 Adapter 内部实现 |

首发建议不要为了“统一模型接口”立即部署独立 Gateway 服务。先用平台 Provider Adapter；当供应商数量、团队配额、预算和跨应用共享需求增长时，再评估 LiteLLM 等独立 Gateway。

## 8. 必须由平台控制的安全边界

- 每次 Model Call 绑定 Project、TaskRun、AgentRun、Model Profile 和预算。
- Agent 只拿到经过 Context Builder 授权过滤的输入。
- 每次 Tool Call 由 Tool Runtime 独立判权，不能信任 Harness 的工具白名单。
- 高风险工具调用绑定 Approval、Plan Hash 和 Workspace Snapshot。
- Tool 执行在受控 Node / Sandbox 中，不允许 Agent Harness 直接访问宿主任意路径。
- 模型输入、输出和 Trace 遵循项目数据策略；默认脱敏，不将敏感信息发往第三方追踪服务。
- Agent 输出的 Artifact / Evidence 必须通过平台交付接口提交，不能由 Harness 直接写正式领域状态。
- 暂停、恢复、取消和重试由 Platform Agent Runtime 负责协调，Harness 仅提供可用的中断 / 恢复能力。

## 9. 原型验证计划

| 用例 | 验证目标 | 通过标准 |
|---|---|---|
| AGENT-01 Provider Adapter | 至少两家 Provider 的文本、流式和 Tool Calling | 统一事件语义，原始供应商错误可追溯 |
| AGENT-02 Structured Output | Schema 约束与错误恢复 | 无效输出不进入正式领域对象 |
| AGENT-03 Tool Authorization | Agent 请求未授权工具或越权参数 | Tool Runtime 拒绝，不依赖 Prompt |
| AGENT-04 MCP Tool | MCP 工具发现、Schema 和调用 | 工具调用经过权限检查并完整记录 |
| AGENT-05 Pause / Resume | 运行中暂停与恢复 | 恢复不重复提交已确认副作用 |
| AGENT-06 Cancel | 取消模型 Loop 和外部 Tool | 外部结果未知时进入 Reconcile |
| AGENT-07 Sub-agent | 主从 Agent 授权上限与结果汇总 | 子 Agent 不扩大父 TaskRun 目标和权限 |
| AGENT-08 Session Recovery | 进程退出后恢复 AgentRun | Session 与平台 AgentRun 可对账 |
| AGENT-09 Harness Swap | 同一 TaskRun 替换 Harness | 领域输入输出契约不变 |
| AGENT-10 Telemetry | 事件、成本和 OTel Trace 关联 | 不泄露 Secret，不依赖供应商私有 Trace 才能诊断 |

## 10. 推荐结论与待裁定

| 事项 | 当前建议 | 状态 |
|---|---|---|
| 平台 Agent Runtime | 自有 Control Plane + Harness Adapter | 设计方向，待用户裁定 |
| 模型协议 | Vercel AI SDK 7 进入原型比较 | 推荐待裁定 |
| 编码 Agent Harness | Pi SDK 进入首发候选 | 候选 |
| 通用 Agent Harness | OpenAI Agents SDK TS 进入原型比较 | 候选 |
| Agent Graph | LangGraph JS 仅按需评估 | 暂缓 / 候选 |
| Model Gateway | 首发不独立部署 LiteLLM | 推荐待裁定 |
| 执行位置 | 中心 / Node / 混合仍需专题裁定 | 待裁定 |

## 11. 参考资料

- Vercel AI SDK：https://ai-sdk.dev/docs/introduction
- AI SDK Harnesses：https://ai-sdk.dev/docs/agents/harness
- AI SDK 7 发布说明：https://vercel.com/blog/ai-sdk-7
- Pi Monorepo：https://github.com/mitsuhiko/pi-mono
- Pi Coding Agent：https://github.com/mitsuhiko/pi-mono/tree/main/packages/coding-agent
- OpenAI Agents SDK TypeScript：https://openai.github.io/openai-agents-js/
- OpenAI Agents SDK npm：https://www.npmjs.com/package/@openai/agents
- LangGraph JS：https://docs.langchain.com/oss/javascript/langgraph/overview
- LangGraph Checkpointers：https://docs.langchain.com/oss/javascript/langgraph/checkpointers
- LiteLLM Gateway：https://docs.litellm.ai/docs/simple_proxy

- Pi SDK：https://docs.earendil.com/pi/latest/sdk\n- Pi RPC Mode：https://docs.earendil.com/pi/latest/rpc
- OpenAI Agents SDK TypeScript：https://openai.github.io/openai-agents-js/
- OpenAI Agents SDK Human-in-the-loop：https://openai.github.io/openai-agents-js/guides/human-in-the-loop/
- OpenAI Agents SDK MCP：https://openai.github.io/openai-agents-js/guides/mcp/
- OpenAI Agents SDK Tracing：https://developers.openai.com/api/docs/guides/agents/integrations-observability


## 10. 当前对比原型验证进展

截至 2026-12-26，统一原型位于 `prototypes/AgentRuntime对比验证/`，使用同一套 Harness Adapter / ToolInvoker 契约，首轮已完成机制级验证：

| 候选 | 已验证范围 | 尚未验证 |
|---|---|---|
| Pi SDK 1.11.0 | Empty ResourceLoader；平台 ModelRuntime 注入；Faux Provider 与本地 Mock Server 完整 SSE 工具调用往返；ToolInvoker AbortSignal | 外部真实模型、可持久化 Snapshot Pause/Resume、长时运行与真实 Workspace |
| Pi RPC 1.11.0 | 真实 CLI 在 Ubuntu / Windows 启动；真实 Extension 加载与 IPC readiness；本地 Mock Server 驱动真实 CLI 完成 ToolInvoker IPC 完整往返；IPC 取消传递 AbortSignal | 外部真实模型、可持久化 Snapshot Pause/Resume、异常断线后的真实操作对账 |
| OpenAI Agents SDK TS 0.25.0 | Function Tool 到 ToolInvoker 桥接；ScriptedModel 与 Mock Server；Streaming；RunState Snapshot Pause/Resume；R2-R4 Approval Gate | 外部真实模型、生产级 Snapshot 持久化与防重放服务 |

GitHub Actions Run `51891942337` 在 Node.js 24.24.0 下分别通过 Ubuntu 与 Windows Runner：两端均完成类型检查，66 项测试全部通过。AR-06 已验证 Pi RPC 子进程在工具派发后崩溃时，父进程仍保留 ToolInvoker 的 unknown 结果且不重试；Worker Host 重启后的持久化恢复尚未验证。AR-05 已验证三种 Harness 的运行中工具取消信号均可传递到 ToolInvoker，并保留 unknown 结果。AR-03 对抗测试在三种 Harness 上均验证：恶意文件内容诱导调用未注册的 shell_exec，工具列表未暴露该工具，调用未进入 ToolInvoker。OpenAI Agents SDK Adapter 已验证 RunState Snapshot Pause/Resume、R2-R4 工具审批暂停、批准 / 拒绝和缺少 approvalRef 时 fail-closed。ToolInvoker 增加协作式 AbortSignal；Pi SDK、Pi RPC 与 OpenAI Agents SDK 均将 Harness 取消信号传递给平台工具执行层。OpenAI Agents SDK Adapter 已使用 `Runner.run(..., { stream: true })` 和 `toTextStream()` 实现输出增量与完成态等待。三种候选均通过同一套本地 OpenAI-compatible Mock Server 完成工具调用往返：Pi SDK / Pi RPC 使用 HTTP Streaming，OpenAI Agents SDK 使用 Chat Completions。

**当前不作胜负裁定。** 当前 AR-03 确定性对抗测试已通过，但真实模型抵抗 Prompt Injection、跨 Workspace Scope 校验仍需真实任务验证。AR-05 的取消传播已通过，真实副作用查询、补偿和恢复仍待验证。新增验证确认 OpenAI RunState Snapshot 可由独立 Node.js Worker 进程恢复，也可被重复恢复；防止审批重放必须由平台一次性 approvalRef 消费和 Operation 幂等保证。Snapshot 的 Agent Definition Hash 必须绑定显式 Model Fingerprint，不能依赖 SDK Model 类名推断模型部署身份。当前最明确的能力差异是：OpenAI Agents SDK 提供可序列化 RunState，可实现暂停、服务端保存和审批后恢复；Pi SDK 与 Pi CLI 也支持持久化 JSONL 对话 Session，但这是对话历史 / 分支恢复，不等价于包含待审批工具调用的 in-flight RunState Snapshot。当前 Pi SDK Adapter 使用 in-memory SessionManager，Pi RPC Adapter 使用 `--no-session`。该差异值得纳入 P0 选型，但不能单独决定胜负，因为平台也可以在 Harness 外实现统一审批控制。Mock Server 并非真实模型，不代表推理质量、外部 Provider 兼容性、真实工程副作用或 OS Sandbox 安全性。尤其 Pi SDK 是进程内运行，Pi RPC 是子进程运行；二者都不能替代 Windows Sandbox。

下一阶段应在受控模型凭据与测试 Workspace 下执行真实模型 E2E，并按 AR-01～AR-06 统一验证：
- 工具 Schema 与 ToolInvoker 授权是否一致；
- 模型拒绝 / 失败 / unknown 结果下是否发生重复副作用；
- 用户取消、Worker / Harness 崩溃、进程断线后的状态对账；
- 长时运行、事件缺口和上下文恢复；
- 模型 Provider 与 Harness 的版本兼容和许可证边界。

在真实模型 E2E 和副作用恢复门槛通过前，Pi SDK / Pi RPC / OpenAI Agents SDK 均维持候选，不进入正式平台依赖冻结。
