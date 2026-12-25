# COCOS 4.0.0 适配器原型实现说明

> 文档状态：可执行原型说明
> 版本：0.1.0
> 目标分支：feat/cocos-studio-import-adapter-prototype
> 运行基线：Node.js 22.17.0+
> 生产运行时与最终实现语言：未裁定

## 1. 本轮交付

本原型把 Harness 已验证的 Cocos 引擎能力接入 Studio 的 ArtifactVersion 交付边界。它不重做项目创建、SpriteFrame 场景引用、完整构建、运行、停止和重跑。

代码位于 `prototypes/COCOS引擎导入适配器/`：

- `src/mcp-client.mjs`：MCP Streamable HTTP 客户端。
- `src/cocos-adapter.mjs`：Cocos Engine Import Adapter 原型。
- `tests/adapter.test.mjs`：Fixture MCP Gateway 与行为测试。
- `package.json`：Node 原生测试脚本，无第三方运行时依赖。
- `.github/workflows/cocos-adapter-prototype.yml`：Node 22.17 CI。

## 2. 运行时结构

```text
Studio ArtifactVersion + Representation
              |
              v
     Controlled Staging Root
              |
              v
     CocosEngineImportAdapter
       |        |         |
   Discover   Preview    Apply
       |        |         |
    tools/list  |     Approval + Plan Hash
                |         |
         Workspace Snapshot
                |         |
        AssetDB read-only  |
                |         v
                +---- Cocos MCP tools/call
                          |
                    AssetDB Import
                          |
                    AssetInfo Query
                          |
                          v
                 Engine Resource Binding
                          |
                 Operation / Reconcile
```

MCP Client 负责传输与协议；Adapter 负责平台契约、路径约束、Preview/Apply、资源身份映射和操作状态。Cocos AssetDB 仍是 UUID、Importer、Meta 与子资源的权威来源。

## 3. S-01～S-07 覆盖情况

| 编号 | 原型实现 | 自动化验证 |
|---|---|---|
| S-01 能力发现 | Initialize、tools/list 分页、按真实工具清单生成 Descriptor；Engine Target 由宿主注入 | MCP 会话与工具发现 |
| S-02 导入入口 | 优先调用实际发现的 assets-import-asset；缺失时受控 Staging Copy + assets-refresh | 两条路径均有 Fixture 测试 |
| S-03 资源身份映射 | AssetInfo 父 UUID、Importer、cc.SpriteFrame 子资源 UUID 解析 | SpriteFrame UUID Fixture |
| S-04 Binding | 绑定 ArtifactVersion、Representation Hash、Engine / Project、db URL、UUID、Meta Digest 和 Operation | 字段断言 |
| S-05 Preview / 冲突 | Preview 只读；冲突逐项显示；无替换授权时跳过，不覆盖 | 只读与冲突测试 |
| S-06 Stale Plan | Apply 前重算本次目标资源与 Meta 的 Workspace Snapshot | 变化后拒绝旧 Plan |
| S-07 幂等 / unknown / 恢复 | 相同 Key 返回原 Operation；超时进入 unknown；Reconcile 只回查，不重发导入；保留部分结果 | 幂等与未知状态恢复测试 |

路径安全还覆盖 Staging Root 越界、目标路径穿越、Windows 驱动器路径、隐藏目录、Cocos 内部目录和 assets 目录内的符号链接逃逸。

## 4. 明确的能力边界

### 已实现并由 CI Fixture 验证

- MCP JSON-RPC Initialize、Session ID、Tools List、Tools Call。
- JSON 与 SSE 响应解析。
- 工具 Schema 驱动的参数映射；必需字段无法映射时拒绝调用。
- Staging 内容 Hash 校验与目标路径约束。
- Preview Snapshot / Plan Hash、Apply 授权和 Stale Plan 拒绝。
- AssetInfo 父资源与 SpriteFrame 子资源 UUID 解析。
- 进程内幂等账本、unknown 对账与部分结果表达。

### 尚未真实集成验证

- 未连接用户本机或专用测试 Cocos Project。
- 未执行本机 cocos doctor，也未从真实 CLI 读取 Engine / CLI SemVer 与 Commit；这些身份信息当前由宿主注入。
- 未确认目标 Cocos CLI MCP Server 实际协商的 Protocol Version 和各 Tool Input Schema。协议版本可配置，运行时必须按目标服务验证。
- 未调用真实 assets-import-asset / assets-refresh / AssetInfo Tool。
- 未验证真实导入后的 Meta / Importer / UUID 结构。
- 未执行 Studio 导入结果的构建冒烟；只有导入路径与 Harness 已验证路径存在实质差异时才需要。

因此，CI 通过只表示原型代码和 Fixture 行为通过，不表示真实 Cocos 集成验收完成。

## 5. 生产化前必须补齐

1. **持久化 Operation / Binding Store**：将进程内 Map 替换为平台领域存储；幂等键使用数据库唯一约束，处理多进程并发与服务重启恢复。
2. **Workspace Revision Provider**：当前 Snapshot 只覆盖本次目标文件、Meta 和可用 AssetDB 查询结果；生产环境需要 Git Revision、资源集合摘要与项目锁的组合策略。
3. **真实 MCP 兼容性**：验证目标 CLI 的 Protocol Version、Session 行为、工具 Schema、错误结构和结果封套；禁止基于工具名称猜测参数。
4. **导入对账策略**：区分请求未发出、已受理、结果未知、部分成功；对未知操作只能查询和对账，不能自动盲重试。
5. **资源类型约束**：根据 Asset Type Schema / Import Profile 定义必需的子资源类型；缺少 cc.SpriteFrame 时不能把 Sprite Binding 标为完整有效。
6. **并发与路径竞态**：当前符号链接检查能阻止常见路径逃逸，但检查与写入之间仍有 TOCTOU 窗口；生产环境需要受控项目锁和更强的文件访问边界。
7. **授权服务接入**：当前 approval 是原型参数；生产环境必须验证授权主体、目标 Project、Plan Hash、允许动作和过期时间，不能由调用方自行构造授权对象。
8. **条件性构建冒烟**：只有当 Studio 导入入口与 Harness 已验证路径存在实质差异时，使用既有 Harness 工程补做一次资源消费构建，不重做完整引擎演示。

## 6. 执行结论

本原型已建立 Studio 专属的 Cocos Adapter 可执行边界。下一阶段不扩展成完整 Cocos 工具链，也不复制 Harness 的 Runtime Builder；优先把持久化 Operation、授权服务、Workspace Revision 和真实 MCP 兼容性接入平台现有领域模型。
