# Workflow Runtime 对比验证原型

本目录是独立对比原型，不属于正式平台运行时，也不在根 pnpm workspace 中。

## 当前阶段

已建立 PostgreSQL Runtime 与 Temporal 的统一验证契约、平台无关领域类型、三组固定 Workflow Fixture 和 Definition 静态校验器。当前尚未接入 PostgreSQL Runtime 或 Temporal Worker，不代表任何候选已通过运行语义验证。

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

- `src/contracts.ts`：Workflow Definition / Run / Node / Operation / Approval 与 Runtime Adapter 契约。
- `src/definition-validator.ts`：平台侧静态图定义校验，不依赖具体 Runtime。
- `src/fixtures.ts`：审批与重试、并行汇合、条件分支三组固定场景。
- `tests/definition-validator.test.ts`：校验器正反例测试。

## 当前限制

- 当前只完成平台无关契约与 Definition Validator。
- 不执行模型调用、外部工具、文件系统写入或真实副作用。
- 不连接 PostgreSQL、Temporal Server 或生产凭据。
- Fixture 不代表完整产品 Workflow Schema；首发不支持任意循环，复杂循环需要通过受控子流程或有限迭代节点表达。
