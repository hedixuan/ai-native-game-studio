# Agent Runtime 对比验证原型

本目录是独立原型，不属于正式平台运行时，也不在根 pnpm workspace 中。

## 当前阶段

当前已建立平台无关的 Harness 契约、Fake Tool Runtime、工具输入 JSON Schema、Pi RPC JSONL 协议与子进程客户端，以及 OpenAI Agents SDK / Pi SDK 两种进程内 Adapter。Pi RPC 尚未接入真实 CLI，也没有 ToolInvoker IPC Bridge。Node.js 24.24.0 下类型检查通过，36 项测试全部通过（GitHub Actions Run `51875788130`）。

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
- `src/pi-rpc-process-client.ts`：通过无 Shell 的子进程启动方式管理 Pi RPC 进程、协议请求、运行完成等待和优雅退出；环境变量必须由调用方显式 allowlist。
- `src/openai-agents-adapter.ts`：仅注册显式传入的 Function Tools，所有执行委托给平台 ToolInvoker；关闭 SDK Tracing，不注册 Hosted Tools / MCP / Shell 等能力。
- `src/pi-sdk-adapter.ts`：使用空 ResourceLoader、内存 Settings / Session、平台 ModelRuntime 和显式 Tool Allowlist；仅将自定义工具桥接到 ToolInvoker。
- `tests/pi-rpc-framing.test.ts`：覆盖分块输入、Unicode、CRLF、非法记录、超长记录和截断输入。
- `tests/pi-rpc-router.test.ts`：覆盖并发响应乱序、命令错误、超时、连接关闭和未匹配响应。
- `tests/pi-rpc-process-client.test.ts`：通过 Node 假进程覆盖启动、命令响应、agent_settled、超时、关闭和异常退出。
- `tests/openai-agents-adapter.test.ts`：使用 SDK ScriptedModel 覆盖工具桥接、拒绝结果、名称冲突、Schema 根类型、取消和未知副作用异常。
- `tests/pi-sdk-adapter.test.ts`：使用 Faux Provider 覆盖空资源加载、工具桥接、内建工具隔离与未知副作用异常。
- `tests/`：基础契约测试。

## 重要限制

测试通过只证明平台契约、Scripted / Faux Harness 和假 RPC 子进程的行为正确，不代表真实 Pi CLI、真实模型、ToolInvoker IPC Bridge 或 Sandbox 已验证。
