# Agent Runtime SDK 接入边界与原型实施记录

> 文档状态：原型实施基线
> 版本：1.6.0
> 更新日期：2026-12-26

## 1. 目标

在统一 Harness Adapter 契约下接入 Pi SDK、Pi RPC 与 OpenAI Agents SDK TS。验证重点是平台能否控制工具授权、运行生命周期、事件事实和恢复，而不是复刻候选 SDK 的全部功能。

本原型不得访问真实项目文件、执行宿主 Shell、连接未声明的 MCP Server 或读取用户机器上的默认 Agent 配置。

## 2. 统一工具契约

Harness 必须获得每个工具的：
- 名称、描述和 JSON Schema Draft 2020-12 输入 Schema；
- 平台侧解析 / 校验函数；
- 唯一执行入口 `ToolInvoker.invoke(context, toolName, input, signal?)`。signal 是协作式取消请求，不代表副作用已回滚；无法确认结果时仍必须返回 `unknown`。

`inputSchema` 只负责向模型描述工具参数，不能替代平台执行前的 `parseInput` 和 Tool Runtime 授权。Harness 的工具执行回调只能调用 ToolInvoker，不得直接执行文件、Shell、Git、网络或数据库操作。

契约已在 `prototypes/AgentRuntime对比验证/src/contracts.ts` 增加 `ToolInputSchema` 与 `ToolDefinition.inputSchema`；Fixture 已补充 Draft 2020-12 Schema。对应提交：`09920009af244bb6080ed3de9d9ad8b359e50519`、`ca4c63fd6d6f9b073272dfb5b15dfdad04e25976`。

## 3. Pi SDK 接入边界

当前 npm 基线：`@earendil-works/pi-coding-agent@1.11.0`，MIT。

已确认的官方 API / 语义：
- `createAgentSession()` 创建 AgentSession；`prompt()` 在本次 Agent 运行完成后 resolve。
- `SessionManager.inMemory()` 可避免默认会话文件持久化；SDK 也支持 `SessionManager.create()`、`continueRecent()`、`open()` 持久化和恢复 JSONL 对话会话。该能力恢复的是会话历史 / 分支，不等价于包含待审批工具调用与运行时控制状态的 RunState Snapshot；当前 Adapter 仍使用 in-memory。
- `session.subscribe()` 提供消息、工具、队列、压缩、重试和运行生命周期事件。
- `agent_end` 只表示低层 Agent Run 结束；需要以 `agent_settled` 判断 Pi 不会继续自动运行。
- `session.abort()` 中断当前操作；`session.dispose()` 会中止活动工作并释放扩展上下文和监听器。
- `cwd` 不只是工具路径，它还影响项目资源发现、上下文文件和会话分组。
- `customTools` / `defineTool()` 支持注入自定义工具；工具参数使用 JSON Schema，TypeBox 可用于构造 Schema。

**安全约束与验证结论：**
1. 关闭 Pi 内建工具，只注册显式声明的平台代理工具；创建 Session 后核对活动工具集合与平台 allowlist 完全一致。
2. 已实现并测试 `EmptyPiResourceLoader`，不读取项目或用户目录中的 Extension / Skill / Prompt / Theme / Context File；`reload` / `extendResources` 均为空操作。
3. 仅设置 `cwd`、`SessionManager.inMemory()` 或工具 allowlist 不构成安全隔离；必须同时控制 ResourceLoader、SettingsManager、SessionManager 和 ModelRuntime 来源。
4. SDK 在同一 Node 进程内运行，不提供 OS 级 Sandbox。生产环境仍需由 Worker / Sandbox 边界承载。
5. 已针对锁定的 1.11.0 依赖完成 TypeScript 编译和 Faux / Mock Provider 测试；真实外部 Provider 仍待验证。

当前判断：Pi SDK 进程内 Adapter 已完成机制、Mock HTTP 往返与运行中取消传播验证，仍是候选；进程内执行与取消语义限制使它不能替代独立 Sandbox。

## 4. Pi RPC 接入边界

Pi RPC 是长生命周期子进程，通过 stdin/stdout JSONL 交换命令、响应和事件。Pi CLI 本身支持 JSONL Session 持久化 / 继续会话；当前 Harness Adapter 显式传入 `--no-session`，避免把用户机器上的本地会话文件当作平台权威状态。即使启用 CLI Session，它也只是对话历史恢复，不等价于平台可验证的 in-flight RunState Snapshot。

完整客户端必须：
- stdout 仅作为协议通道，stderr 仅作为诊断通道；
- 按字节 LF 分帧，不把 U+2028 / U+2029 误判为记录边界；
- 使用唯一 request ID 关联并发命令与响应；
- 区分 prompt 命令被接受与 Agent Run 真正完成；
- 订阅并等待 `agent_settled`，不能把 prompt response 当成最终结果；
- 处理启动失败、子进程异常退出、协议解析失败、超时和取消；
- 优雅关闭时先关闭 stdin，等待进程自行完成清理，再按有界超时升级终止；
- 在异常退出后将未确认的运行和工具操作标记为待对账，不得猜测成功或失败。

RPC 子进程不等于 Sandbox。Pi CLI 的资源发现、Extension 执行、工具配置和环境变量仍须被隔离控制。首轮先实现独立的 JSONL framing / request correlation 单元测试，不启动真实 Pi 进程。

## 5. OpenAI Agents SDK TS 接入边界

当前 npm 基线：`@openai/agents@0.25.0`，MIT。

可用接入模式：
- 使用 `Agent` 声明 Agent；
- 使用 `tool()` 声明 Function Tool，`parameters` 可接收 raw JSON Schema；SDK 只解析 JSON，不做本地 Schema 校验，因此平台 Tool Runtime 必须再次校验。启用 `strict: true` 时，Schema 必须满足 strict 子集约束（对象字段全部 required、`additionalProperties: false`）；适配层应显式拒绝不兼容 Schema，不能静默改写业务语义；
- 每个 `execute` 回调只将参数交给平台 ToolInvoker；
- 使用 `Runner` 执行；SDK `ScriptedModel` 可直接作为 Agent 的 `model` 注入，提供确定性模型回合，不需要自建 ModelProvider；
- `Runner.run` 支持 AbortSignal；取消可中断模型请求，但不能据此推断正在执行的外部副作用一定已停止。
- RunState 支持序列化与恢复，`RunState.fromString(agent, serializedState)` 可重建暂停的执行。

安全约束：
1. 不注册 SDK Hosted Tools、Shell、Computer、Code Interpreter、Apply Patch、任意 MCP Server 或其他内建执行工具。
2. Function Tool 的 `execute` 仅调用 ToolInvoker；即使设置 `needsApproval`，它也只是 Harness 的交互机制，不是平台授权事实。
3. 平台 Approval、Plan Hash、Workspace Revision 和操作幂等仍由 Tool Runtime 独立验证。
4. RunState 包含工具参数、审批状态和应用 Context。只能保存到服务端可信存储；恢复前必须验证 AgentRun / Project 归属、完整性、版本兼容和防重放。不能接受浏览器直接提交的 Snapshot。
5. 禁止把 Secret 放入 RunState Context。Tracing 默认策略必须显式配置；原型需在初始化时关闭外部 Trace 导出，或配置受控的本地 Trace Processor，并测试无 Prompt / 工具参数外泄。
6. 必须通过 SDK 提供的 `ScriptedModel` 验证 Harness 机制；官方 testing 子路径提供 `assistantMessage`、`functionCall`、`modelResponder` 和 `assertComplete()`，可以确定性驱动 Agent Loop 与工具调用，不需要真实模型或自建 ModelProvider。

当前判断：OpenAI SDK 的 Function Tool 与 raw JSON Schema 适合接入统一工具契约；RunState 是可用的 Harness Snapshot，但不能替代平台运行状态和审批系统。

## 6. 首轮实现顺序与当前完成情况

1. 统一工具契约 Schema 化、Fake Tool Runtime 与基础 Harness 测试：已完成。
2. Pi RPC JSONL Framing、Response Router、子进程客户端与 IPC ToolInvoker Bridge：已完成。
3. Pi SDK 进程内 Adapter、Empty ResourceLoader 与平台 ModelRuntime 接入：已完成。
4. OpenAI Agents SDK Function Tool Adapter、ScriptedModel 测试与流式输出：已完成。
5. 三种候选通过同一套本地 OpenAI-compatible Mock Server 完成工具调用往返：已完成。
6. 下一步转向 AR-01～AR-06 的真实外部模型、故障恢复与副作用对账；Mock Server 机制测试不能替代真实模型验证。

## 7. 当前验证状态

| 项目 | 状态 |
|---|---|
| 统一工具输入 Schema 契约 | 已落盘；Node 24 CI 类型检查通过 |
| Fake Tool Runtime / Fake Harness | Node 24 CI 测试通过 |
| Pi SDK 1.11.0 API 与 ResourceLoader | 锁定版本类型检查通过；Empty ResourceLoader 已实现并验证 |
| Pi SDK Adapter | Faux Provider + 本地 Mock Server HTTP Streaming 工具往返通过；运行中 Session Abort 传递到 ToolInvoker；AR-03 恶意工具调用未进入 ToolInvoker |
| Pi RPC Harness Adapter / ToolInvoker IPC Bridge | 真实 CLI 1.11.0 在 Ubuntu / Windows 启动、Extension 加载与 IPC 握手通过；Mock Server 驱动真实 CLI 完成工具往返；IPC cancel 映射 AbortSignal；AR-03 未注册 shell_exec 未进入 ToolInvoker；AR-06 工具派发后子进程崩溃仍保留 unknown 结果且不重试 |
| OpenAI Agents SDK Adapter | ScriptedModel + Chat Completions Mock Server 通过；支持 Streaming、RunState Snapshot Pause/Resume、R2-R4 Approval Gate；AgentRun Abort 传递到 in-flight ToolInvoker；AR-03 未注册 shell_exec 未进入 ToolInvoker |
| 确定性模型测试 | ScriptedModel / Faux Provider / 本地 Mock Server 均已执行并通过 |
| 真实外部模型 / 真实工程 / Sandbox 验证 | 未开始 |

## 8. 当前 Pi SDK Adapter 实现范围

原型文件：
- `prototypes/AgentRuntime对比验证/src/pi-sdk-adapter.ts`
- `prototypes/AgentRuntime对比验证/tests/pi-sdk-adapter.test.ts`

已实现：
- `EmptyPiResourceLoader` 不读取项目或用户目录中的 Extension、Skill、Prompt、Theme、Context File；资源 reload / extend 均为空操作。
- `SettingsManager.inMemory()` 与 `SessionManager.inMemory()`，并要求注入平台管理的 `ModelRuntime` 与模型；不回退到用户全局 Pi Agent 配置。
- `noTools: "builtin"` + 显式 `customTools`；创建 Session 后核对活动工具集合必须与平台 allowlist 完全一致。
- 自定义工具使用 TypeBox `Type.Unsafe` 承载平台 JSON Schema；执行回调只调用 ToolInvoker，并将 Pi Tool AbortSignal 传递给 ToolInvoker。
- 订阅 AgentSession 事件，映射文本增量、工具调用与运行生命周期；ToolInvoker 抛异常时中止 AgentRun 并按 unknown 副作用处理。
- Faux Provider 测试与本地 OpenAI-compatible Mock Server HTTP Streaming 工具往返均通过。

明确限制：当前 Adapter 不支持 pause/resume、Session 持久化或进程隔离；取消仅为 best-effort。ToolInvoker 返回 unknown 后，模型仍可能自行提出重复工具调用，因此生产 Tool Runtime 必须提供 operation 幂等与 unknown 对账。SDK 本身仍运行在宿主 Node 进程内，不能替代 OS Sandbox。

## 9. 当前 OpenAI Adapter 实现范围

- 使用 Function Tool 将平台 JSON Schema 注册为模型可调用工具；执行回调只调用 ToolInvoker。
- R2 / R3 / R4 工具设置 SDK `needsApproval`，模型提出工具调用后先暂停，不会直接执行。
- 暂停时读取 `RunState`，生成服务端快照；快照绑定 AgentRun / TaskRun / Project / Workspace、Harness 版本、Agent Definition Hash、创建时间和待审批工具调用摘要。
- Adapter 强制调用方提供显式、非空的 Model Fingerprint，并将其纳入 Agent Definition Hash；不得用 SDK Model 类名作为部署身份。生产值应来自平台 Model Profile 的 Provider / Model / Deployment 版本标识，模型部署变更应使旧快照失效。
- 恢复时校验快照归属、有效期、Agent Definition Hash 与待审批调用集合；审批决策必须逐个匹配 toolCallId。
- 通过审批时必须携带平台生成的 approvalRef；恢复后 ToolInvoker 再次独立校验 approvalRef、planHash 和 workspaceRevision。拒绝时由 RunState.reject 将拒绝结果交还模型。
- SDK `needsApproval` 只是暂停机制，不是授权事实；平台 Approval 服务与 Tool Runtime 才是权威。
- Snapshot 是不透明的服务端状态，不得暴露给浏览器或接受客户端回传的任意状态字符串。Adapter 不承担 Snapshot 持久化、用户身份认证、审批人权限校验或防重放。
- 已验证同一 RunState Snapshot 可被重复恢复，SDK 不会自动将 Snapshot 标记为已消费。平台必须原子地一次性消费 approvalRef，并以 project/task/agent/toolCall 维度建立 Operation 幂等键；重放同一工具调用只能返回已记录结果，不得再次派发副作用。
- Fake Tool Runtime 已加入内存级 approvalRef 一次性消费和 toolCallId 幂等测试；该实现仅证明平台边界的行为契约，不具备跨进程持久化和并发事务保证。生产实现需由持久化 Approval / Operation 存储与事务边界承担。
- 通过 ScriptedModel 与 Chat Completions Mock Server 验证批准、拒绝、缺失 approvalRef fail-closed 三条路径。
- 已验证 RunState 快照序列化后可交给独立 Node.js Worker 进程恢复；恢复前仍会校验 Agent Definition Hash、Harness 版本、AgentRun / TaskRun / Project / Workspace 归属。测试使用本地 Mock Server，不代表生产数据库、跨主机存储或真实 Provider 已验证。

Pi SDK / Pi RPC 暂时没有在本原型中实现等价的可持久化 RunState Snapshot Pause/Resume；后续需判断是否由平台层通用 Approval Gate + Harness 特定恢复机制补齐，不能把保持进程和等待 Promise 误认为可恢复快照。

## 10. 官方资料

- [Pi SDK](https://docs.earendil.com/pi/latest/sdk)
- [Pi Model Runtime / Faux Provider](https://docs.earendil.com/pi/latest/ai)
- [Pi RPC Mode](https://docs.earendil.com/pi/latest/rpc)
- [Pi RPC Commands](https://docs.earendil.com/pi/latest/rpc-commands)
- [OpenAI Agents SDK - Tools](https://openai.github.io/openai-agents-js/guides/tools/)
- [OpenAI Agents SDK - Running Agents](https://openai.github.io/openai-agents-js/guides/running-agents/)
- [OpenAI Agents SDK - Human-in-the-loop](https://openai.github.io/openai-agents-js/guides/human-in-the-loop/)
- [OpenAI Agents SDK - Testing / ScriptedModel](https://openai.github.io/openai-agents-js/guides/testing/)
- [OpenAI Agents SDK - Schema validation](https://openai.github.io/openai-agents-js/guides/schemas/)
- [OpenAI Agents SDK - Running Agents / AbortSignal](https://openai.github.io/openai-agents-js/guides/running-agents/)
