# COCOS 4.0.0 验证资产复用与差异映射

> 文档状态：验证资产复用基线
> 版本：0.1.0
> 核对日期：2026-12-25
> 来源项目：Game-Agent-Harness
> 来源基线：main@4afbb8551911b26315833eca7786667d951bddde
> 目标项目：AI-Native Game Studio

## 1. 结论

**Game-Agent-Harness 已经完成大量真实 Cocos 4.0.0 引擎验证。AI-Native Game Studio 不应重新执行相同的引擎接入、资源导入演示、SpriteFrame 引用、构建和运行测试。**

Studio 应把 Harness 的代码、验证报告和证据作为既有工程资产，继承其中已经证实的引擎事实与版本约束；只补充 Studio 自己新增的 Artifact 生命周期、导入计划、授权、资源绑定和失败恢复语义。

本映射不表示 Harness 已经实现 Studio 的 Engine Import Adapter，也不表示 Harness 的代码可以不经边界审查直接复制。

## 2. 既有验证证据

核对基线为 Harness 当前 main 提交 4afbb8551911b26315833eca7786667d951bddde。以下记录按各自实际版本和验证范围引用。

| 验证主题 | Harness 证据 | 已经证明的事实 | Studio 处理 |
|---|---|---|---|
| 引擎接入与基础运行 | [引擎接入验证报告](https://github.com/hedixuan/Game-Agent-Harness/blob/4afbb8551911b26315833eca7786667d951bddde/文档/验证记录/引擎接入验证报告.md) | CLI / MCP 实测、项目创建、Web 构建、预览运行、真实节点 / 组件、日志与截图采集、停止和重建 | 继承引擎基础能力结论，不重做最小工程演示 |
| MCP 资源查询与 SpriteFrame | [P2-03 组件资源事件验证报告](https://github.com/hedixuan/Game-Agent-Harness/blob/4afbb8551911b26315833eca7786667d951bddde/文档/验证记录/P2-03组件资源事件验证报告.md) / [独立验收报告](https://github.com/hedixuan/Game-Agent-Harness/blob/4afbb8551911b26315833eca7786667d951bddde/文档/验证记录/P2-03独立验收报告.md) | assets-query-uuid、assets-query-asset-info；查询到 cc.SpriteFrame 子资源 UUID（@f9941）；场景 _spriteFrame 引用经刷新、重载和回读后与 UUID 一致 | 复用父资源 / 子资源身份区分和 SpriteFrame UUID 选择规则 |
| 资源与 Bundle 物化 | [P3-14 物化探针验证报告](https://github.com/hedixuan/Game-Agent-Harness/blob/4afbb8551911b26315833eca7786667d951bddde/文档/验证记录/P3-14物化探针验证报告.md) / [独立验收报告](https://github.com/hedixuan/Game-Agent-Harness/blob/4afbb8551911b26315833eca7786667d951bddde/文档/验证记录/P3-14独立验收报告.md) | AssetDB 对缺失 / 预置 / 冲突 .meta 和 UUID 的行为；资源导入、library 产物、脚本解析、跨 Bundle 引用、构建、运行、停止和重跑 | 复用 AssetDB 行为结论；不手工生成 .meta 或 UUID |
| 上游版本升级 | [P3-69 上游版本变更记录](https://github.com/hedixuan/Game-Agent-Harness/blob/4afbb8551911b26315833eca7786667d951bddde/文档/验证记录/P3-69上游版本变更记录.md) | CLI / Engine 版本升级、MCP loopback 绑定修复、命令面破坏性变化及旧证据适用性裁定 | 继承版本差异与安全边界；不可把旧版本证据混写为新版本实测 |
| 升级后运行通道 | [P3-70 独立验收报告](https://github.com/hedixuan/Game-Agent-Harness/blob/4afbb8551911b26315833eca7786667d951bddde/文档/验证记录/P3-70独立验收报告.md)；[端到端真实回归](https://github.com/hedixuan/Game-Agent-Harness/blob/4afbb8551911b26315833eca7786667d951bddde/文档/验证记录/P3-70运行证据/10-端到端真实回归.md) | beta.0 基线下真实引擎 start → running → 采集 → stop；独立集成复跑 2 passed；MCP 仅 loopback | 复用运行通道和安全验证，不重新建设或复测运行生命周期 |

### 2.1 已证实的关键引擎事实

- Cocos AssetDB 负责工程资源的导入产物、.meta 和 UUID 管理。
- 缺失 .meta 时 AssetDB 会生成 UUID；预置 UUID 可以保留；发生 UUID 冲突时可能改写后来者 UUID，进而破坏场景引用。因此平台不得自行制造 UUID，也不能把冲突当作无害重命名。需要保留版本限定：P3-14 早期探针观察到 no-meta 场景引用失配，但 P3-69 在 beta.0 基线抽样时未复现原报告的 UUID 漂移；“缺失 .meta 会触发引擎分配 UUID”可以继承，“每次缺失 .meta 都必然造成场景断链”不能作为普遍结论。
- PNG 图片可能同时产生父资源和类型化子资源。Harness 实测 assets-query-asset-info 可返回 cc.SpriteFrame（@f9941）和 cc.Texture2D（@6c48a）子资源；Sprite 组件应绑定正确的 SpriteFrame 子资源 UUID，而不是盲用父资源 UUID。
- MCP 对 spriteFrame 和 clickEvents 的部分写操作曾出现“返回成功但回读未改变”的静默失败。Harness 采用场景文件受控补丁、assets-refresh、重载和强制回读的方式验证实际结果。Studio 不应只凭 MCP 成功响应就认定副作用成功。
- Cocos 构建退出码不能作为唯一成功标准；Harness 记录过上游构建内部失败仍返回 0 的情况。需要检查预期产物和关键资源映射。

## 3. 版本基线与证据适用范围

Harness 的验证不是在一个从未变化的引擎版本上完成，必须按阶段区分：

| 阶段 | Cocos CLI | Cocos Engine | 证据用途 |
|---|---|---|---|
| P0 / P2-03 / P3-14 早期验证 | 0.0.1-alpha.43，早期提交 1d854e9 | 4.0.0-alpha.35，47ebc462e51dc768c6e7f005f29ccc577080de40 | 资源查询、SpriteFrame 引用和 AssetDB 行为的原始实测基线 |
| P3-69 升级后 | 0.2.0-beta.0，e683ccc80479aeda84365121f7bb5597f456c38f | 4.0.0-beta.0，d0a696cfe63fd8d19c70d7913ba11aa641c2e3c7 | 当前 Harness 运行链路基线；P3-69 裁定 P2-03、P3-14 主链路仍适用，但 no-meta UUID 漂移未复现 |
| P3-70 | 同上 | 同上 | beta.0 基线下真实运行通道集成与独立复跑 |

版本规则：

1. 引用每份证据时保留它实际运行的 CLI / Engine 版本，不把 alpha.35 的证据伪装成 beta.0 实测。
2. P3-69 已对升级前证据做适用性裁定；Studio 应沿用该裁定，而不是自行假设所有旧结论自动有效。
3. 本文档核对的官方 Cocos CLI main / Engine v4.0.0 研究快照，与 Harness 的 beta.0 运行基线不同。目标环境必须在能力发现时重新读取真实 SemVer、Commit、MCP 工具清单；浮动分支不能作为版本身份。
4. 若 Studio 采用的 CLI / Engine 与 Harness beta.0 基线一致，可继承已覆盖能力；若采用不同提交，先做差异分析，只对受影响能力补测，不触发全量重验。

## 4. Harness 与 Studio 的职责边界

Harness 已经有 Cocos CLI 命令适配、版本探测、进程管理、运行通道和 Runtime Builder。其 core/packages/cocos-adapter 是命令 / 进程 / 版本适配，不是 Studio 的 Artifact 导入系统。

Studio 需要管理的额外对象与语义：

- ArtifactVersion / Representation 到 Cocos Project 的导入请求。
- 受控 Staging、源文件 Hash 与目标路径约束。
- Import Plan、Plan Hash、Workspace Revision 和 Stale Plan。
- 用户授权、覆盖策略和冲突分类。
- Operation Ledger、幂等键、超时后的 unknown 状态及查询对账。
- 批量导入部分成功、逐项结果和安全恢复。
- ArtifactVersion 到 Cocos 父资源 UUID、子资源 UUID、db:// URL、Importer、Meta Digest 的 Engine Resource Binding。
- Binding 的 valid / stale / missing / conflict 状态及其对 ArtifactDependency、Build 和 Verification 的影响。

这些属于 Studio 的新增平台能力，不能因为 Harness 已经能操作 Cocos 工程就标记为已实现。

## 5. 最小补充验证集

不再建立新的完整 Cocos 演示项目，也不重新执行项目创建、完整构建、场景运行、截图和停止链路。只对 Studio 新增边界执行以下验证：

| 编号 | 补充验证 | 最小通过条件 |
|---|---|---|
| S-01 | 目标 CLI 能力发现 | 读取实际 CLI / Engine 版本、Commit、Project 身份和 MCP 工具清单；能力缺失时明确降级 |
| S-02 | 资源导入入口 | 若目标 MCP 暴露 assets-import-asset，用一张测试 Sprite 调用并回查；若没有，使用受控 Staging + 已验证的 assets-refresh 路径，不虚构工具能力 |
| S-03 | 资源身份映射 | 从 AssetInfo 结果读取父资源 UUID、Importer、subAssets；按真实类型映射 cc.SpriteFrame UUID；不从扩展名推测 |
| S-04 | Studio Binding 持久化 | 将 ArtifactVersion、Representation Hash、Project、db URL、父 / 子资源 UUID、引擎版本和 Operation 关联保存；重新读取后字段一致 |
| S-05 | Preview / Apply 保护 | Preview 不产生工程副作用；目标已存在时冲突可见；Preview 后 Workspace Revision 或目标资源变化则拒绝旧 Plan |
| S-06 | 未知状态对账 | 模拟 MCP 超时 / 断连；先查询目标资源与 Operation，再决定恢复；不得盲目重复导入 |
| S-07 | 部分成功与幂等 | 多资源请求逐项记录成功 / 失败；重复提交不产生重复导入或覆盖；恢复只处理未完成项 |
| S-08 | 最小消费冒烟 | 仅在 Studio 的导入入口与 Harness 已验证路径存在实质差异时，构建一次引用该 Sprite 的最小资源样例；不重复完整引擎运行验收 |

S-01～S-08 是 Studio Adapter 的集成验证，不是重新验证 Cocos 引擎本身。S-02 的具体调用方式必须以目标运行环境实际发现的工具为准。

## 6. 结论与执行约束

- Harness 已验证的 Cocos 引擎能力、AssetDB 行为、SpriteFrame UUID 规则和运行通道作为既有基线复用。
- 不再重复搭建最小 2D 工程，不重复跑完整创建 / 构建 / 运行 / 停止演示。
- 不把 Harness 的 Cocos Adapter 当作 Studio Engine Import Adapter 的现成实现；只复用适用的版本探测、命令执行、MCP 安全、进程管理和回读纪律。
- Studio 的开发与测试资源集中在 Artifact 导入、Preview / Apply、Operation 状态、Binding、冲突和恢复。
- 若发现 Harness 证据与目标 Cocos 版本存在差异，按影响范围补充验证，并保留版本和证据来源；不得用新测试覆盖或改写旧证据。