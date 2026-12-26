# Workflow Runtime 对比验证原型

本目录是独立对比原型，不属于正式平台运行时，也不在根 pnpm workspace 中。

## 当前阶段

原型同时包含平台无关 Workflow 契约、PostgreSQL 持久化原语和 Temporal Worker / Workflow 最小集成。它用于比较 Durable Execution 语义，不代表首发 Runtime 已经裁定，也不是可直接部署的生产服务。

### 已实现

- 平台无关 Definition / Run / Node / Operation / Approval 类型与静态定义校验。
- 固定 Fixture：审批与重试、并行汇合、条件分支。
- PostgreSQL Schema：WorkflowRun、NodeRun、依赖、Timer、Approval、Operation、WorkflowEvent。
- PostgreSQL Store 原型：创建运行快照、事件序号、NodeRun Lease + fencing、Approval 绑定 Plan Hash / Workspace Revision、Operation Key 去重、过期 Operation 转为 unknown、审批消费与 Operation 创建事务。
- Temporal SDK 1.28.0：Durable Workflow、Approval Update、状态 Query、Activity Heartbeat / Cancellation Signal、Activity Retry。
- Temporal 集成测试：审批等待、Activity 副作用提交后丢失与幂等重试、Worker 替换恢复、并行 Activity 汇合、Activity 取消等待、Pinned Worker Version 升级隔离。

## 环境与验证

- Node.js 24+
- pnpm 10.28.0
- TypeScript 5.9.3
- PostgreSQL 18（CI 集成测试服务）
- Temporal TypeScript SDK 1.28.0
- Temporal TestWorkflowEnvironment（CI 使用 Java 21）

运行命令：pnpm install、pnpm check、pnpm test。

CI 执行 TypeScript 检查、Definition Validator 测试、PostgreSQL 集成测试和 Temporal Worker 集成测试。以 GitHub Actions 对应 commit 的最终结论作为验证依据。

## 重要边界

- PostgreSQL Store 是持久化原语原型，不是完整自研 Workflow Executor：当前未实现完整的依赖就绪推进、并行 Join 调度、Timer Dispatcher、取消传播、补偿编排、恢复扫描和生产级 Worker Host。
- Temporal 集成仅覆盖固定场景，不代表完整业务 Workflow Definition 已可编译执行。并行、取消和 Worker Versioning 的新增测试仍须以对应提交的 CI 最终结果为准。
- Temporal Update 中的 Approval 字段仅用于验证消息与持久化流程；生产授权必须由平台 Governance 服务完成身份、权限、审批者、Plan Hash、Workspace Revision、过期和撤销校验，再将已裁定结果通知 Runtime。
- FakeOperationPort 只模拟副作用去重，不连接真实外部系统。真实 Operation Adapter 必须有持久化幂等键、对账接口和未知状态处置能力。
- Temporal TestWorkflowEnvironment 不替代真实 Temporal Server + PostgreSQL 的部署、升级、备份恢复、Worker Versioning 和故障演练。
- 当前不接入真实 Agent、模型、Cocos 工程、Shell、文件系统写入或生产凭据。
- Fixture 不代表完整产品 Workflow Schema；首发不支持任意循环，复杂循环需通过受控子流程或有限迭代节点表达。

## 目录

- src/contracts.ts：平台无关 Workflow / Operation / Approval 契约。
- src/definition-validator.ts：静态图定义校验。
- src/fixtures.ts：固定 Workflow 场景。
- src/postgres-workflow-store.ts：PostgreSQL 持久化原语。
- src/temporal-workflows.ts：Temporal Durable Workflow。
- src/temporal-activities.ts：Temporal Activity 到 Operation Port 的桥接。
- src/fake-operation-port.ts：测试用幂等副作用模拟器。
- sql/001_workflow_runtime.sql：原型数据库 Schema。
- tests/：契约、PostgreSQL 和 Temporal 集成测试。
