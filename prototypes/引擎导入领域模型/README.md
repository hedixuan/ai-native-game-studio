# 引擎导入领域模型原型

本目录是平台领域模型与应用服务的可执行契约原型，不是生产持久化实现，也不依赖 Cocos、MCP、数据库或 ORM。

- src/domain.mjs：Operation、Item、Binding、状态机与资源身份键。
- src/ports.mjs：Adapter、Repository、Unit of Work、Workspace Revision、Lock、Authorization、Evidence、Outbox 端口。
- src/service.mjs：Prepare / Apply / Reconcile 应用服务编排。
- tests/domain.test.mjs：状态机、幂等、Stale Plan、Binding、端口和对账测试。

运行要求：Node.js 22.17.0 或更高版本。执行 npm run check 与 npm test。

## 明确边界

1. Repository、Unit of Work、Lock、Authorization、Evidence 和 Outbox 由测试 Fake 提供；没有生产数据库实现。
2. 真实 Cocos Tool Schema、MCP 行为和工程状态尚未在本原型中验证。
3. 生产化仍需数据库唯一约束、乐观锁、租约 fencing token、事务 Outbox、崩溃恢复和并发集成测试。
4. Operation 输入快照在语义上不可变；生产存储须以不可变快照引用、约束和审计事件落实。
5. unknown 操作保留锁引用供恢复流程使用；生产锁必须提供租约和 fencing token，锁超时不代表外部操作已停止。
6. Build 的 ArtifactConsumption 仍由既有 Build / Artifact Domain Service 管理；导入成功不创建虚假的消费记录。
7. Review、Verification、Acceptance 和风险接受仍由现有质量治理领域管理。

测试只验证领域代码和 Fake Port 行为，不代表真实 Cocos 集成或生产可靠性验收。
