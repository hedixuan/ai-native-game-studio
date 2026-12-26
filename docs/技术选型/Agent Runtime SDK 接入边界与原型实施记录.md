# Agent Runtime SDK 接入边界与原型实施记录

> 文档状态：原型实施基线
> 版本：0.9.0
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
- `SessionManager.inMemory()` 可避免默认会话文件持久化。
- `session.subscribe()` 提供消息、工具、队列、压缩、重试和运行生命周期事件。
- `agent_end` 只表示低层 Agent Run 结束；需要以 `agent_settled` 判断 Pi 不会继续自动运行。
- `session.abort()` 中断当前操作；`session.dispose()` 会中止活动工作并释放扩展上下文和监听器。
- `cwd` 不只是工具路径，它还影响项目资源发现、上下文文件和会话分组。
- `customTools` / `defineTool()` 支持注入自定义工具；工具参数使用 JSON Schema，TypeBox 可用于构造 Schema。

**安全约束与待验证项：**
1. 必须关闭 Pi 内建工具，并且只允许显式声明的平台代理工具。不得使用默认工具集合。
2. 默认 ResourceLoader 会执行资源发现；项目级或用户级 Extension 可能运行任意宿主代码。不能把“禁用内建工具”误认为“禁用扩展执行”。
3. 正式实现前必须证明 ResourceLoader 能被完全替换为空资源加载器，或通过隔离配置确保不加载任何外部 Extension / Skill / Prompt / Package。仅设置 `cwd`、`SessionManager.inMemory()` 或工具 allowlist 不构成安全隔离。
4. SDK 在同一 Node 进程内运行，进程内 SDK 本身不提供 OS 级 Sandbox。即使资源加载被完全控制，也必须把它放在受控 Worker / Sandbox 边界内。
5. 需验证 SDK 1.11.0 的实际 TypeScript 声明与当前文档一致，再实现类型适配；不得只根据 latest 文档推断锁定版本 API。

当前判断：Pi SDK 可作为候选，但 ResourceLoader 的完全控制与运行进程隔离是接入前置门槛。未证明前不实现会访问真实工程的 Adapter。

## 4. Pi RPC 接入边界

Pi RPC 是长生命周期子进程，通过 stdin/stdout JSONL 交换命令、响应和事件。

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

## 6. 首轮实现顺序

1. 完成工具契约 Schema 化，并验证现有 Fake Harness 不受影响。
2. 实现与 SDK 无关的事件归一化、错误映射和 JSON Schema Fixture。
3. 实现 Pi RPC JSONL Framing 与 Response Router，并补充纯协议测试；完整子进程客户端仍未实现，不启动真实 Pi 进程。
4. 实现 OpenAI Agents SDK Adapter 的只读工具路径，并使用 SDK ScriptedModel 验证工具调用与取消。
5. 研究并验证 Pi SDK 1.11.0 的 ResourceLoader 完全控制，再决定是否实现 Pi SDK Adapter。
6. 最后接入真实模型 E2E；真实模型测试不得替代 Harness 机制测试。

## 7. 当前验证状态

| 项目 | 状态 |
|---|---|
| 统一工具输入 Schema 契约 | 已落盘；Node 24 CI 类型检查通过 |
| Fake Tool Runtime / Fake Harness | Node 24 CI 测试通过 |
| Pi SDK 1.11.0 API 研究 | 已完成初步官方文档核对；锁定版本声明仍需核验 |
| Pi SDK Adapter | 第一版已实现 EmptyResourceLoader、平台 ModelRuntime 注入、工具 allowlist 校验与 ToolInvoker 桥接；Scripted Faux Provider 测试通过 |
| Pi RPC Harness Adapter / ToolInvoker IPC Bridge | 假 CLI 完整桥接测试通过；真实 Pi CLI 1.11.0 启动、扩展加载与 IPC 握手在 Ubuntu / Windows 通过；真实模型 E2E 未验证 |
| OpenAI Agents SDK Adapter | 第一版工具桥接；Node 24 CI 类型检查与 ScriptedModel 测试通过 |
| 确定性模型测试 | SDK ScriptedModel 已执行并通过 |
| 真实模型 / 真实工程 / Sandbox 验证 | 未开始 |

## 8. 当前 Pi SDK Adapter 实现范围

原型文件：
- `prototypes/AgentRuntime对比验证/src/pi-sdk-adapter.ts`
- `prototypes/AgentRuntime对比验证/tests/pi-sdk-adapter.test.ts`

已实现：
- `EmptyPiResourceLoader` 不读取项目或用户目录中的 Extension、Skill、Prompt、Theme、Context File；资源 reload / extend 均为空操作。
- `SettingsManager.inMemory()` 与 `SessionManager.inMemory()`，并要求注入平台管理的 `ModelRuntime` 与模型；不回退到用户全局 Pi Agent 配置。
- `noTools: "builtin"` + 显式 `customTools`；创建 Session 后核对活动工具集合必须与平台 allowlist 完全一致。
- 自定义工具使用 TypeBox `Type.Unsafe` 承载平台 JSON Schema；执行回调只调用 ToolInvoker。
- 订阅 AgentSession 事件，映射文本增量、工具调用与运行生命周期；ToolInvoker 抛异常时中止 AgentRun 并按 unknown 副作用处理。
- Faux Provider 驱动确定性测试，不连接真实模型或项目。

明确限制：当前 Adapter 不支持 pause/resume、Session 持久化或进程隔离；取消仅为 best-effort。ToolInvoker 返回 unknown 后，模型仍可能自行提出重复工具调用，因此生产 Tool Runtime 必须提供 operation 幂等与 unknown 对账。SDK 本身仍运行在宿主 Node 进程内，不能替代 OS Sandbox。

## 9. 当前 OpenAI Adapter 实现范围

原型文件：
- `prototypes/AgentRuntime对比验证/src/openai-agents-adapter.ts`
- `prototypes/AgentRuntime对比验证/tests/openai-agents-adapter.test.ts`
- `prototypes/AgentRuntime对比验证/tests/openai-agents-real-model-mock.test.ts`

已实现：
- 只注册 HarnessRunRequest 显式提供的 Function Tools；将平台工具名转换为 SDK 允许的函数名，并拒绝转换冲突。
- 将 Draft JSON Schema 元数据与模型可见 Schema 分开；SDK 工具执行回调只调用平台 ToolInvoker。
- ToolInvoker 返回 rejected / failed / unknown 时将结构化结果交回模型；ToolInvoker 本身抛异常时，将副作用视为 unknown 并中止 AgentRun，避免 Harness 主动让模型继续重试。
- 禁用 SDK Tracing，避免原型测试隐式导出 Prompt / Tool 数据。
- 使用 ScriptedModel 覆盖正常工具调用、平台拒绝、Schema 约束、工具名冲突、取消和 ToolInvoker 异常。
- 使用 `OpenAIProvider({ baseURL, apiKey, useResponses: false })` 连接本地 Mock Server，验证 Chat Completions Streaming → Function Tool → ToolInvoker → Tool Result → Final Response 的完整往返。Adapter 通过 `Runner.run(..., { stream: true })` 和 `toTextStream()` 归一化输出增量，等待 `stream.completed` 后才返回最终结果。

明确限制：当前 Adapter 不支持 streaming、pause/resume、Session 持久化或进程隔离；取消仅标记为 best-effort。模型仍可能自行再次提出相同工具调用，因此生产 Tool Runtime 必须提供 operation 幂等与 unknown 状态对账。GitHub Actions 已在 Node.js 24.24.0 / pnpm 10.28.0 的 Ubuntu 与 Windows Runner 上完成类型检查与测试：两端均为 48 项通过（Run `51878751800`，Commit `67e73d367450a4eeb8670aab03a51505eff18353`）。Pi SDK 1.11.0、真实 Pi CLI 1.11.0 与 OpenAI Agents SDK TS 0.25.0 均已通过同一套本地 OpenAI-compatible Mock Server 完成工具调用往返；Pi 两种接入方式走 HTTP Streaming，OpenAI Agents SDK 使用 Chat Completions。Mock Server 是确定性协议测试，不是真实模型。尚未执行外部真实模型请求，也未验证 OS Sandbox。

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
