# Agent Runtime 对比验证原型

本目录是独立原型，不属于正式平台运行时，也不在根 pnpm workspace 中。

## 当前阶段

当前已建立平台无关的 Harness 契约、Fake Tool Runtime、工具输入 JSON Schema，以及 Pi RPC JSONL 分帧解码器与协议边界测试。Pi SDK、Pi RPC 子进程客户端和 OpenAI Agents SDK 的完整 Adapter 尚未实现。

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
- `tests/pi-rpc-framing.test.ts`：覆盖分块输入、Unicode、CRLF、非法记录、超长记录和截断输入。
- `tests/pi-rpc-router.test.ts`：覆盖并发响应乱序、命令错误、超时、连接关闭和未匹配响应。
- `tests/`：基础契约测试。

## 重要限制

测试通过只证明平台契约和 Fake Runtime 的行为正确，不代表 Pi / OpenAI SDK 已完成集成，更不代表 Sandbox 或真实 Agent 安全验证通过。
