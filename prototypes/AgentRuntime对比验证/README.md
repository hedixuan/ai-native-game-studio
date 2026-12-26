# Agent Runtime 对比验证原型

本目录是独立原型，不属于正式平台运行时，也不在根 pnpm workspace 中。

## 当前阶段

当前已建立平台无关的 Harness 契约、Fake Tool Runtime、工具输入 JSON Schema、Pi RPC Harness Adapter / ToolInvoker IPC Bridge，以及 OpenAI Agents SDK / Pi SDK 两种进程内 Adapter。真实 Pi CLI 1.11.0 已在 Ubuntu 与 Windows Runner 完成受限启动、真实扩展加载和 IPC 工具清单握手。Node.js 24.24.0 下两端类型检查通过，均为 43 项测试全部通过（GitHub Actions Run `51877236564`）。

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
- `src/fake-tool-runtime.ts`：权限判定与副作用记录的确定性模拟。
- `src/fake-harness.ts`：用于验证平台契约的脚本化 Harness，不代表任何候选 SDK。
- `src/pi-rpc-framing.ts`：按 LF 字节边界解码 Pi RPC JSONL stdout，不把 U+2028 / U+2029 当作记录分隔符。
- `src/pi-rpc-router.ts`：按 request ID 关联异步命令响应，并将非响应记录转发为 Session Event。
- `src/pi-rpc-process-client.ts`：通过 `fork()` 管理 Pi RPC 子进程、独立 IPC 通道、协议请求、运行完成等待和优雅退出；环境变量必须由调用方显式 allowlist。
- `src/pi-rpc-tool-bridge.ts`：校验子进程工具调用是否在平台 allowlist 中，并通过 ToolInvoker 执行。
- `src/pi-rpc-harness-adapter.ts`：构造受限 CLI 参数、校验可信扩展 SHA-256 和工具清单握手，连接 RPC 与平台控制面。
- `extensions/platform-tools.js`：唯一显式加载的可信扩展，通过 Node IPC 将 Pi 工具调用交给父进程。
- `src/openai-agents-adapter.ts`：仅注册显式传入的 Function Tools，所有执行委托给平台 ToolInvoker；关闭 SDK Tracing，不注册 Hosted Tools / MCP / Shell 等能力。
- `src/pi-sdk-adapter.ts`：使用空 ResourceLoader、内存 Settings / Session、平台 ModelRuntime 和显式 Tool Allowlist；仅将自定义工具桥接到 ToolInvoker。
- `tests/pi-rpc-framing.test.ts`：覆盖分块输入、Unicode、CRLF、非法记录、超长记录和截断输入。
- `tests/pi-rpc-router.test.ts`：覆盖并发响应乱序、命令错误、超时、连接关闭和未匹配响应。
- `tests/pi-rpc-process-client.test.ts`：通过 Node 假进程覆盖启动、命令响应、agent_settled、超时、关闭和异常退出。
- `tests/pi-rpc-tool-bridge.test.ts`：覆盖 IPC 工具调用、ToolInvoker 返回和未授权工具拒绝。
- `tests/pi-rpc-harness-adapter.test.ts`：通过假 CLI 覆盖启动参数、工具清单握手、工具桥接与 fail-closed。
- `tests/openai-agents-adapter.test.ts`：使用 SDK ScriptedModel 覆盖工具桥接、拒绝结果、名称冲突、Schema 根类型、取消和未知副作用异常。
- `tests/pi-sdk-adapter.test.ts`：使用 Faux Provider 覆盖空资源加载、工具桥接、内建工具隔离与未知副作用异常。
- `tests/`：基础契约测试。

## 重要限制

真实 Pi CLI 验证目前只覆盖启动、CLI 参数、扩展加载和 IPC readiness；尚未执行真实模型请求，也未完成真实模型驱动的 ToolInvoker 调用。测试通过不代表 OS Sandbox 已验证。
