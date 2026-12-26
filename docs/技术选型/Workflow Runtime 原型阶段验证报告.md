# Workflow Runtime 原型阶段验证报告

> 文档状态：阶段性验证记录
> 更新时间：2026-12-26
> 选型结论：未裁定

## 1. 本阶段目标

以相同的平台领域边界比较 PostgreSQL 自研执行器与 Temporal Durable Execution。平台继续拥有 Workflow Definition / Run、NodeRun、TaskRun、Approval、Operation 和 Artifact 的权威身份；Runtime 只提供调度、等待、重试、恢复和执行历史能力。

## 2. 当前验证范围

| 领域 | 场景 | 目的 |
|---|---|---|
| PostgreSQL | 并发事件追加 | 同一 WorkflowRun 的事件序号无重复、无缺口 |
| PostgreSQL | 并发 NodeRun Claim | 多 Worker 同时竞争时只有一个 Lease 获得者 |
| PostgreSQL | Fencing | 过期 Worker 不得提交迟到结果 |
| PostgreSQL | 事务原子性 | NodeRun 状态与 WorkflowEvent 必须一起提交或一起回滚 |
| PostgreSQL | Approval + Operation | Plan Hash / Workspace Revision 绑定、一次性消费、Operation Key 幂等 |
| PostgreSQL | Unknown Operation | Lease 过期不能直接重发副作用，必须进入对账 |
| Temporal | 人工审批等待 | Workflow 等待后可由 Update 恢复 |
| Temporal | Activity 重试 | 副作用提交后 Worker 丢失，重试不得重复副作用 |
| Temporal | Worker 替换 | 等待中的 Workflow 可由兼容 Worker 接管 |
| Temporal | 并行分支 | 并行 Activity 完成后再汇合 |
| Temporal | 取消 | Workflow 取消等待 Activity 确认取消；不把取消误认为外部副作用回滚 |
| Temporal | Worker Versioning | Pinned 运行实例继续由原 Worker Deployment Version 执行，新运行实例使用新版本 |

## 3. 验证状态

- 提交 `83a1dde0734817a11eff02b9f01cb6a5776f708f` 的 TypeScript 检查已通过。
- 该提交的集成测试运行因后续提交触发并发取消而结束，不能记为测试通过或失败。
- 本报告新增的并发、事务原子性、Temporal 并行/取消/Worker Versioning 测试，须以本报告对应提交的 GitHub Actions 最终结果为准。
- 尚未完成真实 Temporal Server + PostgreSQL 部署、备份恢复、升级演练与真实多进程故障测试。

## 4. 关键边界与风险

1. PostgreSQL 原型不是完整 Workflow Executor。依赖就绪推进、条件分支、并行 Join、Timer Dispatcher、取消传播、补偿、恢复扫描和 Worker Host 仍未实现。
2. Temporal 的 Workflow History 不替代平台领域事实、Audit、Approval 和 Artifact 版本。
3. Approval 授权必须由平台 Governance 服务完成；Runtime 收到的是已验证的裁定结果。
4. Activity 至少一次执行语义要求 Operation Port 提供持久化幂等键和 Reconcile；不能承诺外部副作用 exactly-once。
5. Temporal TestWorkflowEnvironment 是真实 Worker/Workflow 集成测试，但不替代真实 Temporal Server 部署与 PostgreSQL 故障演练。
6. Temporal Worker Versioning 需要同时治理 Worker Deployment Version 与平台 Workflow Definition Version；二者不能混为一谈。
7. CI 使用 Java 运行 Temporal Test Server，可能增加下载与启动耗时；需以稳定运行数据评估维护成本。

## 5. 暂不裁定的事项

- 首发是否引入 Temporal Server。
- 是否由 PostgreSQL 自研完整 Durable Workflow Executor。
- Temporal 是否只负责长时复杂流程，短时流程由平台调度器执行。
- Workflow Definition 编辑后，运行实例的固定版本、迁移与终止策略。
- 自托管 Temporal 的实际资源占用、备份恢复和运维成本。

## 6. 下一阶段门槛

只有在并发、事务、取消、恢复和版本化测试均有可重复的成功结果后，才进入部署拓扑与成本对比。若某项测试因测试服务器能力或测试框架限制无法验证，必须明确记录 unsupported / not verified，不得以 Mock 结果代替。
