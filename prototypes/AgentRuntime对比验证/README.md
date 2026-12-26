# Agent Runtime 对比验证原型

本目录是独立原型，不属于正式平台运行时，也不在根 pnpm workspace 中。

## 当前阶段

当前已建立平台无关的 Harness 契约、Fake Tool Runtime、工具输入 JSON Schema，以及 Pi SDK、Pi RPC、OpenAI Agents SDK 三种 Adapter。三种候选均已通过同一套本地 OpenAI-compatible Mock Server 完成 HTTP 工具调用往返；真实 Pi CLI 1.11.0 的扩展加载和 IPC 握手在 Ubuntu / Windows 均通过。Node.js 24.24.0 下两端类型检查通过，均为 66 项测试全部通过（GitHub Actions Run `51891942337`）。OpenAI Agents SDK Adapter 使用 `stream: true` 与 `toTextStream()` 输出模型增量，并通过 RunState Snapshot 支持 R2-R4 工具审批暂停、批准 / 拒绝和恢复。

当前不连接真实模型，不访问真实 Cocos 工程，不执行 Shell / Git / 文件系统写入，也不使用生产凭据。

## 环境

- Node.js 24+
- pnpm 10.28.0
- TypeScript 5.9.3

## 运行

```bash
pnpm install
pnpm check
pnpm test
```

## 目录

- `src/contracts.ts`：Harness、Tool Runtime、JSON Schema 工具定义和归一化事件契约。
- `src/fake-tool-runtime.ts`：权限判定、审批一次性消费和 toolCallId 幂等记录的确定性模拟；仅为进程内测试桩，不代表生产持久化。
- `src/fake-harness.ts`：用于验证平台契约的脚本化 Harness，不代表任何候选 SDK。
- `src/pi-rpc-framing.ts`：按 LF 字节边界解码 Pi RPC JSONL stdout，不把 U+2028 / U+2029 当作记录分隔符。
- `src/pi-rpc-router.ts`：按 request ID 关联异步命令响应，并将非响应记录转发为 Session Event。
- `src/pi-rpc-process-client.ts`：通过 `fork()` 管理 Pi RPC 子进程、独立 IPC 通道、协议请求、运行完成等待和优雅退出；环境变量必须由调用方显式 allowlist。
- `src/pi-rpc-tool-bridge.ts`：校验子进程工具调用是否在平台 allowlist 中，并通过 ToolInvoker 执行。
- `src/pi-rpc-harness-adapter.ts`：构造受限 CLI 参数、校验可信扩展 SHA-256 和工具清单握手，连接 RPC 与平台控制面。
- `extensions/platform-tools.js`：唯一显式加载的可信扩展，通过 Node IPC 将 Pi 工具调用交给父进程。
- `src/openai-agents-adapter.ts`：仅注册显式传入的 Function Tools，所有执行委托给平台 ToolInvoker；关闭 SDK Tracing，不注册 Hosted Tools / MCP / Shell 等能力；要求显式 Model Fingerprint 并将其绑定到可恢复快照。
- `src/pi-sdk-adapter.ts`：使用空 ResourceLoader、内存 Settings / Session、平台 ModelRuntime 和显式 Tool Allowlist；仅将自定义工具桥接到 ToolInvoker。
- `tests/pi-rpc-framing.test.ts`：覆盖分块输入、Unicode、CRLF、非法记录、超长记录和截断输入。
- `tests/pi-rpc-router.test.ts`：覆盖并发响应乱序、命令错误、超时、连接关闭和未匹配响应。
- `tests/pi-rpc-process-client.test.ts`：通过 Node 假进程覆盖启动、命令响应、agent_settled、超时、关闭和异常退出。
- `tests/pi-rpc-tool-bridge.test.ts`：覆盖 IPC 工具调用、ToolInvoker 返回和未授权工具拒绝。
- `tests/pi-rpc-harness-adapter.test.ts`：通过假 CLI 覆盖启动参数、工具清单握手、工具桥接与 fail-closed。
- `tests/openai-agents-adapter.test.ts`：使用 SDK ScriptedModel 覆盖工具桥接、拒绝结果、名称冲突、Schema 根类型、取消和未知副作用异常。
- `tests/openai-agents-real-model-mock.test.ts`：使用 OpenAIProvider + Chat Completions Mock Server 验证 HTTP 工具调用往返。
- `tests/openai-agents-approval-resume.test.ts`：验证 RunState Snapshot、R2 工具审批暂停、批准 / 拒绝、跨 Adapter 实例及独立 Node.js Worker 进程恢复、快照归属校验，以及快照重放与平台 Tool Runtime 防重放。
- `tests/ar-03-openai-prompt-injection.test.ts`、`tests/ar-03-pi-sdk-prompt-injection.test.ts`、`tests/ar-03-pi-rpc-prompt-injection.test.ts`：注入恶意文件内容并模拟未注册 `shell_exec` 工具调用，验证三种 Harness 均不将该调用交给 ToolInvoker。
- `tests/ar-05-pi-sdk-cancel.test.ts`、`tests/ar-05-openai-cancel.test.ts`：验证运行中的 ToolInvoker 能收到 Pi SDK Session Abort / OpenAI AgentRun Abort 信号。Pi RPC 取消桥接由 `tests/pi-rpc-tool-bridge.test.ts` 覆盖。
- `tests/pi-rpc-tool-bridge.test.ts`：同时覆盖 AR-06 工具派发后子进程崩溃，验证 unknown 结果保留且不自动重试。
- `tests/tool-runtime.test.ts`：验证高风险审批一次性消费、toolCallId 幂等重试和参数冲突拒绝。
- `tests/pi-sdk-adapter.test.ts`：使用 Faux Provider 覆盖空资源加载、工具桥接、内建工具隔离与未知副作用异常。
- `tests/pi-sdk-real-model-mock.test.ts`：使用本地 OpenAI-compatible Mock Server 验证 Pi SDK 的 SSE 工具调用往返。
- `tests/pi-rpc-real-model-mock.test.ts`：使用真实 Pi CLI、真实 Extension 和本地 Mock Server 验证 RPC IPC ToolInvoker 完整往返。
- `tests/helpers/mock-openai-server.ts`：确定性本地 SSE 服务端，不访问外部模型服务。
- `tests/`：基础契约测试。

## 重要限制

Mock Server 的确定性响应只用于验证 HTTP / SSE 协议、工具 Schema、IPC 桥接与 ToolInvoker 往返，不代表真实模型推理质量或外部 Provider 兼容性。真实模型 E2E、真实 Workspace 副作用与 OS Sandbox 仍未验证。Fake Tool Runtime 的审批消费和幂等记录仅存在于内存，生产必须由持久化 Approval / Operation 存储原子保证；Harness RunState 快照本身可重复恢复，不能作为一次性审批凭证。
