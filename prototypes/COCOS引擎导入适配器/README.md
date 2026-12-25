# COCOS 4.0.0 Engine Import Adapter 原型

> 状态：Studio 专属差异验证原型；Node.js 22.17+；生产语言裁定未作出。

本原型把 Game-Agent-Harness 已验证的 Cocos CLI / MCP / AssetDB 能力纳入 Studio 的 ArtifactVersion 交付语义，不重复引擎基础验收。

## 当前实现

- MCP Streamable HTTP：Initialize、Session ID、Tools List（分页）、Tools Call、JSON / SSE 响应解析。
- 能力发现：只根据运行时 tools/list 生成 Descriptor，未发现能力标记 unavailable。
- Staging：检查真实路径位于受控 Staging Root 内，并校验 SHA-256。
- 路径安全：只允许 Cocos assets/ 下相对路径；拒绝路径穿越、Windows 驱动器路径、隐藏目录、.meta、library、缓存目录和 assets 内符号链接逃逸。
- Preview：只读检查目标文件、.meta 摘要及可用 AssetDB 查询结果，生成 Workspace Snapshot / Plan Hash。
- Apply：要求绑定 Plan Hash 的明确授权；Apply 前复核 Snapshot；优先调用实际发现的 assets-import-asset，否则使用 Staging Copy + assets-refresh。
- Binding：通过 assets-query-asset-info 获取父 UUID、Importer、cc.SpriteFrame 子资源 UUID；不自行生成或修改 .meta / UUID。
- 幂等与恢复：相同 Key 返回原 Operation；超时或回查失败进入 unknown；Reconcile 只查询状态，不重新提交导入。
- 部分结果：逐项保留 imported / reused / conflict / unknown。

## 运行

\`\`\`bash
npm run check
npm test
\`\`\`

## 限制

1. Operation / Binding Store 是进程内存原型；生产环境必须使用平台持久化存储和数据库唯一约束。
2. 未连接真实用户 Cocos 工程；目标 Engine / CLI SemVer、Commit 和 Project 身份由宿主探测后注入；MCP Protocol Version 可配置，必须与目标 CLI 实际协商版本一致。
3. MCP 参数映射以运行时工具 Schema 为准；必需参数无法安全映射时拒绝调用。
4. 不提供 Cocos 事务回滚；unknown 必须先对账，不得盲目重试。
5. Snapshot 仅覆盖本次目标资源及 .meta，不等价于完整 Git Revision；生产环境还需项目锁或更强 Workspace Revision Provider。
6. 测试使用 Fixture MCP Gateway，只证明 Studio 新增适配语义，不是新的真实 Cocos 引擎集成验收。
