# AI-Native Game Studio COCOS 4.0.0 引擎资源导入适配器设计

> 文档状态：架构设计提案
> 版本：0.1.0
> 更新日期：2026-12-25
> 首发引擎：COCOS 4.0.0 系列
> 首选集成入口：官方 COCOS CLI 的 Assets API / MCP Server

## 1. 目标与决策

本设计将 COCOS 4.0.0 确定为 AI-Native Game Studio 内容资产管线的首发引擎目标。

选择 COCOS 的原因是项目负责人长期使用 Cocos，沿用熟悉的引擎和工程工作流能够降低理解、调试与日常使用成本。本平台不会为了引擎无关性而牺牲首发体验；引擎无关性通过 Adapter 边界实现，而不是要求所有引擎一开始就得到同等支持。

**首发适配器的目标不是重写 Cocos 资源导入，而是把平台 ArtifactVersion 安全、可追溯地交给 COCOS CLI / AssetDB，由 Cocos 自己完成资源识别、导入、UUID 与元数据维护。**

### 1.1 首发范围

第一阶段围绕 2D / 2.5D 内容资产：

- 静态 Sprite / Image。
- 分层 Sprite 与其部件 / Mask。
- Sprite Animation / Sprite Sheet。
- 后续再扩展 Audio、Font、Particle、Material、Scene / Prefab 等类型。

首发引擎适配工作应先保证资产导入、资源身份回查、运行时所需子资源引用、构建验证和变更追溯，而不立即实现复杂场景 / Prefab 自动编辑。

### 1.2 核心设计原则

1. Cocos 原生 AssetDB 是工程内资源导入与 UUID 管理的权威来源。
2. 平台 Artifact / ArtifactVersion 是跨项目、跨引擎的业务身份。
3. Cocos UUID、db:// URL、Importer、subAssets、.meta 是引擎侧引用和元数据，不取代 ArtifactVersion。
4. 通过 Cocos CLI 官方 API / MCP 调用资源操作，不直接写 .meta、library、AssetDB 缓存或内部数据库。
5. 导入前执行平台侧只读 Plan；导入后回查 AssetDB 并验证结果。
6. 覆盖、删除、Reimport 等会产生副作用的动作必须受授权和冲突策略控制。
7. 引擎版本和 CLI 版本都必须固定到具体版本与 Commit；不能仅记录“COCOS 4”或浮动分支名。
8. 当前 Cocos MCP 能力存在边界，Adapter 必须如实声明，不以自建模拟能力冒充 Cocos 原生能力。

## 2. COCOS 4.0 的架构背景

### 2.1 引擎与编辑器能力拆分

COCOS 4 官方项目将 COCOS 作为引擎本身，原先 Cocos Creator 中与项目管理、资源管理、编辑器功能相关的能力逐步向 CLI 和独立组件演进。官方 cocos-cli 是首发适配器要对接的核心工具链之一。

这意味着本平台不应将旧 Creator Editor 的内部 IPC、Electron Renderer API 或历史 Editor.assetdb 实现作为 COCOS 4 的适配器基础。应优先使用当前 COCOS CLI 提供的公开命令、CocosAPI / MCP 与 AssetDB 接口。

### 2.2 研究基线与版本固定

本设计的代码研究基线：

| 组件 | 仓库 / Ref | 研究时观察到的信息 |
|---|---|---|
| COCOS Engine | cocos/cocos4，分支 v4.0.0 | 分支 HEAD：ef4cc1a240a5d91bfde0538103a0b800cab5a7ef |
| COCOS Engine package metadata | 同上 | 根 package.json 当前 version 字段为 4.0.0-beta.4；creator.version 为 3.8.8 |
| COCOS CLI | cocos/cocos-cli，分支 main | 研究时 HEAD：1ad5d116ac3fea7857b9ba9f9f36d562ac3f962a |
| COCOS CLI package | 同上 | cocos-cli package version：0.2.0-beta.4 |
| CLI Engine Compatibility | engine-compatibility.json | 稳定版本范围 ~4.0.0；同时声明 4.0.0-beta.N 等受支持预发布系列 |
| CLI Node 环境 | docs/zh/quick-start.md | Node.js 22.17.0 或更高版本 |

**重要版本口径：**

- 用户裁定的是平台首发引擎系列为 COCOS 4.0.0。
- 官方仓库分支名 v4.0.0 不是不可变版本快照；研究时该分支仍在持续提交。
- 当前分支根 package.json 的 version 字段实际报告 4.0.0-beta.4，不要仅凭分支名把它误记为 SemVer 稳定版 4.0.0。
- 当前官方 CLI 的兼容策略明确接受稳定 ~4.0.0，并单独接受声明的 4.0.0-beta 预发布序列。运行时仍应通过具体 CLI 的兼容检查和 cocos doctor --json 验证实际 SDK。
- 上表 Commit 是本次研究快照，不表示该提交是用户本机已安装的版本，也不将浮动分支自动设为项目依赖。

平台每个 Engine SDK Profile 必须分别保存：

- engineFamily：COCOS。
- engineVersion：从实际 SDK / CLI 检测到的 SemVer 字符串。
- engineRevision：Git Commit 或发行 SDK 的 revision。
- engineSourceRef：tag / branch / package / local SDK 来源。
- cocosCliVersion 与 cocosCliRevision。
- Node.js 版本、目标平台、必要的 SDK / 编译工具版本。
- projectEngineConfigDigest：项目引擎配置摘要。

**构建和导入记录绑定实际检测到的版本及 revision，不根据项目的目标名称覆盖 SDK 自己报告的版本。**

### 2.3 既有 Game-Agent-Harness 验证基线

本平台复用项目负责人已有的 Game-Agent-Harness（以下简称 Harness）真实 Cocos 验证成果，不重复搭建相同的引擎演示工程。详细证据映射见《COCOS 4.0.0 验证资产复用与差异映射》。

已覆盖的能力包括：

- Cocos 项目创建、CLI 命令实测、Web 构建、运行、停止与重跑。
- Cocos MCP Streamable HTTP 调用、资源刷新与 AssetDB 资源查询。
- .meta / UUID 生成、预置 UUID 保留、UUID 冲突行为及其风险。
- assets-query-asset-info 的子资源查询，以及 cc.SpriteFrame 子资源 UUID（@f9941）识别。
- Sprite 组件资源引用写入、刷新、重载、回读与真实构建验证。
- 新版 Cocos CLI 命令面变更后的运行通道适配及真实引擎集成复跑。

这些证据证明 Cocos 引擎能力和 Harness 的接入链路曾在真实环境中成立；它们不自动证明 AI-Native Game Studio 的 Artifact / Operation / Preview / Apply / Resource Binding 实现正确。新平台只补齐其新增边界，不重做已覆盖的引擎基础验证。
## 3. 官方 Cocos CLI 资源能力

本次源码研究确认，官方 CLI 已包含独立的 AssetDB workspace 包，以及上层 Assets Domain。

### 3.1 AssetDB 负责底层资源生命周期

官方 CLI 的 packages/asset-db README 将 AssetDB 定义为无界面资源数据库运行时，负责：

- 磁盘资源、.meta、UUID 与资源对象索引。
- 资源扫描、导入、重导入、刷新与删除。
- Importer 注册和执行。
- 资源依赖、关联文件、缓存数据与变更事件。
- 查询、刷新和文件系统 Provider 接口。

AssetDB 不负责 CLI 命令、HTTP / MCP、UI、项目配置和跨领域业务编排。

因此平台不能直接把私有的 @cocos/asset-db workspace 包作为长期公开集成 API，也不应从平台进程中直接构造 AssetDB 实例。

### 3.2 Cocos CLI Assets Domain 提供的操作

研究时 src/lib/assets/assets.ts 暴露了以下能力：

| API | 用途 | 适配器用途 |
|---|---|---|
| importAsset(source, target, options) | 从外部路径导入资源到项目目标位置，并执行导入流程 | 主要导入入口 |
| refresh(dir) | 扫描外部新增 / 修改的资源并更新 AssetDB | 外部文件已被受控放置后同步 |
| queryAssetInfo(urlOrUUIDOrPath) | 查询资源信息 | 导入结果确认、UUID / 类型 / 子资源查询 |
| queryAssetMeta(urlOrUUIDOrPath) | 查询 .meta 元数据 | 读取 Importer 和用户导入设置 |
| queryAssetInfos(options) | 按类型、Importer、路径 Pattern、扩展名等批量查询 | 导入前冲突探测、批量检查 |
| reimportAsset(pathOrUrlOrUUID) | 使用当前文件和导入配置重新执行导入 | 导入设置变更后的重导入 |
| updateUserData(...) | 更新特定资源的用户数据 | 有明确 Schema 时管理受支持的自定义导入配置 |
| queryUUID / queryPath / queryUrl | 资源地址与 UUID 映射 | 资源引用解析 |
| queryAssetDependencies / queryAssetUsers | 依赖和使用者查询 | 下游影响分析候选 |

对于图片等可能产生子资源的文件，queryAssetInfo 返回的 subAssets 可以提供类型化子资源信息。组件需要 cc.SpriteFrame 时，不应默认使用父级 ImageAsset UUID，而应从子资源列表中选择对应类型的 UUID。

### 3.3 CLI MCP 对外工具

官方 CLI 的 cocos start-mcp-server --project <path> 启动项目 MCP 服务，默认端口为 9527，服务地址为：

~~~text
http://127.0.0.1:9527/mcp
~~~

当前源码采用 MCP Streamable HTTP Transport。MCP 工具由 AssetsApi 等 API 类通过 @tool 装饰器注册。

本次源码中与首发导入链直接相关的已注册工具：

| MCP Tool | 功能 | 首发用途 |
|---|---|---|
| assets-import-asset | 从外部源路径导入到 Cocos 项目目标路径，执行 Importer 并生成 .meta / library 内容 | 正式导入 |
| assets-refresh | 刷新指定资源目录 | 外部文件变化后的同步 |
| assets-query-asset-info | 查询资源详情，包含 subAssets | 获取 Cocos UUID、Importer、类型和子资源 |
| assets-query-asset-meta | 查询 .meta 内容 | 核实导入设置与元数据 |
| assets-reimport-asset | 强制重导入 | 设置变更或资源修复 |
| assets-query-uuid | 根据 URL 或路径查询 UUID | 基础资源引用查询 |
| assets-query-path | UUID / URL 到路径查询 | 定位资源 |
| assets-query-url | UUID / 路径到 db:// URL 查询 | 平台映射维护 |
| assets-preflight-move-asset | 移动资源前的冲突检查 | 未来资源整理 |
| assets-move-asset | 移动资源 | 未来资源整理 |

还存在 assets-create-asset-by-type、assets-update-asset-user-data、assets-query-property-schema 等可用工具，但第一阶段不是必须依赖。

### 3.4 已发现的能力缺口

虽然 AssetsApi 实现了 queryAssetDependencies 和 queryAssetUsers，但本次检查的 MCP 源码中，这两个工具的 @tool 注册目前被注释：

- assets-query-asset-dependencies
- assets-query-asset-users

因此 Adapter 不能假设当前 MCP Server 已经公开这两个调用。

首发 Adapter 应：

- 先使用 assets-query-asset-info 能够返回的资源信息和字段。
- 能够读取到资源依赖字段时，记录其具体来源和完整性。
- 对当前 MCP 未公开的反向依赖查询声明 dependencyInspection=partial / unsupported。
- 后续如确实需要完整依赖分析，再通过官方扩展点增加受控工具或经评审的 CLI Adapter API；不要绕过 Cocos AssetDB 私有结构直接读取缓存数据库。

### 3.5 与 Game-Agent-Harness 的能力复用边界

Harness 的真实验证已覆盖资源导入底层行为和 SpriteFrame 引用链路，但与本设计目标并非完全相同的入口：

| 能力 | Harness 既有证据 | 本适配器处理 |
|---|---|---|
| Cocos CLI / Engine 版本、项目创建、构建、运行与进程清理 | P0-01～P0-05、P3-69、P3-70 | 复用证据和环境约束；不重复做基础引擎验证 |
| AssetDB 扫描、导入、.meta / UUID 与资源冲突行为 | P3-14 物化探针 | 复用引擎行为结论；不重写导入器 |
| AssetDB 资源查询、SpriteFrame 子资源 UUID | P2-03 | 复用 UUID / subAsset 识别结论 |
| SpriteFrame 场景引用、刷新、重载、回读、真实构建 | P2-03 | 复用引擎引用行为；不重复搭建相同场景演示 |
| 新版 CLI 运行链路、真实引擎集成 | P3-69 / P3-70 | 复用当前版本基线与运行通道证据 |
| Studio 的 assets-import-asset 调用和 assets-query-asset-meta 回查 | Harness 现有证据未明确证明这两个工具调用 | 仅在目标 CLI 确实暴露时做一次最小调用验证；否则采用受控 Staging + assets-refresh |
| Preview / Apply、Plan Hash、ArtifactVersion 绑定、Operation Ledger、unknown 对账、部分成功恢复 | Harness 不负责 Studio 的 Artifact 生命周期 | 新平台必须验证 |
| Studio 授权边界、目标路径约束、Workspace Revision 与 Stale Plan | Harness 的既有引擎验证不能替代平台策略 | 新平台必须验证 |

**版本继承规则：** Harness P0 / P2 / P3-14 的早期证据使用 Cocos CLI 0.0.1-alpha.43 / Engine 4.0.0-alpha.35；P3-69 将运行基线升级为 CLI 0.2.0-beta.0（e683ccc80479aeda84365121f7bb5597f456c38f）与 Engine 4.0.0-beta.0（d0a696cfe63fd8d19c70d7913ba11aa641c2e3c7），P3-70 在升级后基线完成真实引擎集成复跑。引用早期证据时必须保留其原始版本，不得将它们误写成 beta.0 的直接实测；当前目标 CLI 若再升级，先做版本差异核对，不自动要求重跑全部测试。

Harness 的 core/packages/cocos-adapter 主要承担 CLI 命令、版本检测和进程调用适配，不等同于本平台的 Engine Import Adapter。可复用其版本探测、命令参数验证、进程与端口安全经验；不应将其当作已实现 Studio Artifact 导入、Preview / Apply 或资源绑定的现成模块。
## 4. 推荐适配架构

### 4.1 主要调用链

~~~text
AI-Native Game Studio
        |
        v
Cocos 4.0 Engine Import Adapter
        |
        +--> Engine Profile / Version Check
        |
        +--> Local Staging Content
        |
        +--> Import Plan / Conflict Check
        |
        +--> MCP Client (Streamable HTTP)
                  |
                  v
          COCOS CLI MCP Server
                  |
          +-------+--------+
          |                |
          v                v
      AssetsApi         Project API
          |
          v
   Cocos Asset Manager
          |
          v
   @cocos/asset-db
          |
          v
    Cocos Project assets/
          |
       .meta / UUID /
     importer / library
~~~

平台只管理 ArtifactVersion 与 Engine Resource Binding；Cocos CLI / AssetDB 负责引擎项目资源的导入和内部身份。

### 4.2 集成入口优先级

首发推荐使用 Cocos CLI MCP Server，理由：

- 它是 CLI 提供的明确对外工具边界。
- 可以在不把 Cocos 内部 TypeScript 代码复制进平台的情况下操作真实工程。
- 与未来 Agent / Tool Runtime 的 MCP 能力模型一致。
- 资源操作有输入 Schema、结果结构和统一错误响应。
- MCP Server 的工具注册和 API 对应关系可审计。

备选：当平台需要更低延迟、明确事务语义或 MCP 当前没有暴露的能力时，可以增加 Cocos CLI 本地 Adapter Host / CLI Extension。它必须继续调用官方 Assets Domain / AssetDB 能力，不应另建私有导入器。

不推荐：

- 平台自行生成或修改 Cocos .meta 文件。
- 平台直接写 library/、AssetDB 缓存或内部数据库。
- 使用旧 Cocos Creator 2.x IPC API 作为 4.0 资源导入路径。
- 通过直接复制文件后假设 AssetDB 已经同步。

## 5. Engine Import Adapter 能力声明

### 5.1 Engine Profile

建议 Cocos Engine Profile 包含：

- engineId = "cocos"。
- engineFamily = "COCOS 4.0"。
- 实际 engineVersion。
- 实际 engineRevision。
- cocosCliVersion、cocosCliRevision。
- nodeVersion。
- projectRef 与项目目录的受控 Workspace Ref。
- projectEngineConfigDigest。
- MCP endpoint、连接模式和服务进程身份。
- 目标平台和导入 Profile Version。

Endpoint 仅允许本机可信连接。不可把默认 MCP 服务端口暴露到公网，也不可把 MCP Session / Authorization 信息写入持久化日志。

### 5.2 Capability Snapshot

建议当前 Cocos Adapter 先按以下能力状态声明：

| 能力 | 第一阶段状态 | 说明 |
|---|---|---|
| assetImport | 运行时待探测 | 最新研究快照包含 assets-import-asset；Harness beta.0 证据未明确覆盖该工具调用 |
| assetRefresh | supported | assets-refresh |
| assetReimport | supported | assets-reimport-asset |
| assetInfoQuery | supported | assets-query-asset-info |
| assetMetaQuery | 运行时待探测 | 最新研究快照包含 assets-query-asset-meta；Harness 既有证据未明确覆盖该工具调用 |
| typedSubAssetLookup | supported | 通过 subAssets 选择指定 Cocos 类型 |
| nativeDryRun | unsupported | MCP Import API 当前未提供原生导入 Dry Run |
| adapterPreview | adapter-managed | Adapter 自行做只读检查和冲突计划 |
| dependencyQuery | partial | 当前 MCP 的 dependency / users 工具没有注册 |
| transactionRollback | unsupported | 不将多文件导入假定为事务 |
| cancellation | unsupported / best-effort | 当前 Import 工具无专门取消入口；不能把 HTTP 请求中断说成底层导入已停止 |
| fineGrainedProgress | not guaranteed | 普通 MCP 工具调用不保证向客户端传递逐文件进度 |
| conflictDetection | adapter-managed | 先查 AssetDB 和目标路径，Apply 时由 Cocos 再做冲突校验 |
| engineBuild | supported | cocos build --project ... --platform ... |
| environmentDoctor | supported | cocos doctor --json |

Descriptor 应按真实 CLI / MCP 运行版本动态探测。若当前环境缺少某个工具或接口，必须缩减 capability，而不是沿用静态“全支持”清单。

## 6. Cocos Import Plan / Preview

### 6.1 为什么必须由 Adapter 自己做 Preview

当前官方 MCP 提供导入、刷新、查询和重导入，但未看到独立的只读导入 Plan API。平台需要在 Apply 之前构建自己的只读计划。

Preview 不应产生任何工程文件变化，也不应提前创建 UUID 或 .meta。

### 6.2 Import Request

每个请求绑定：

- Project Ref 与 Workspace Revision / Git 状态摘要。
- Cocos Engine Profile ID 和实际 SDK revision。
- ArtifactVersion Ref。
- Asset Type Schema Version。
- 内容 Representation 与 Hash。
- 暂存目录中的受控源文件引用。
- Cocos 目标 db://assets/... URL。
- 是否创建、更新或仅检查。
- Import Profile Version。
- 更新策略与授权范围。

目标目录的默认约束：

- 只允许 db://assets/...。
- 首阶段不写 db://internal/...。
- 不允许任意绝对目标路径绕过项目资源根目录。
- 路径规范化后检查目录越界、符号链接和大小写冲突。

### 6.3 Preview 执行步骤

1. 校验目标 Engine Profile，调用 cocos doctor --json 或等价检查。
2. 确认 MCP Server 对应的是请求中的 Project，而不是其他已打开工程。
3. 确认 AssetVersion / Representation 的文件 Hash 与平台存储一致。
4. 查询目标 db://assets/... 的当前 Asset Info / Meta。
5. 计算每个目标项的动作：
   - create：目标不存在。
   - unchanged：目标存在，来源版本、Hash 和导入配置都一致。
   - update：目标存在，且更新策略明确允许替换。
   - conflict：目标存在但来源或本地修改不匹配。
   - unsupported：目标类型或导入能力不支持。
6. 记录当前目标资源的 UUID、Importer、Meta 摘要、源文件摘要及项目工作区摘要。
7. 计算 Plan Hash 和有效期，返回给工作台审核。

Preview 不能保证与 Apply 之间不存在外部并发修改。Apply 必须重新查询并比较关键状态；发现变化时返回 stale_plan，要求重新 Preview。

### 6.4 更新策略

| 策略 | 行为 |
|---|---|
| create_only | 只允许创建不存在的目标；目标存在即冲突 |
| update_if_unchanged | 目标来源、内容摘要、Meta / Import Profile 与预期基线一致时才允许更新 |
| replace_with_approval | 允许覆盖，但必须展示 Diff / 冲突并获得明确授权 |
| rename_on_conflict | 允许 Cocos 按自己的规则生成新名称，但结果必须回写新 URL 与 UUID；不适合作为默认替换策略 |

Cocos AssetOperationOption 的 overwrite / rename 行为必须被 Adapter 显式映射。默认不传 overwrite；若目标已存在，Cocos 应报冲突。不能把 overwrite 设为全局默认值。

## 7. Apply / Import 执行

### 7.1 首选调用序列

以一张 Sprite PNG 为例：

1. 将 ArtifactVersion 的正式 Representation 复制到受控 Staging Workspace，验证 SHA256。
2. 使用 assets-import-asset，从外部源路径导入到目标 db://assets/<project-folder>/...。
3. 等待 MCP 工具调用返回；工具成功只表示导入调用完成，不代表质量审核或最终验收通过。
4. 使用 assets-query-asset-info 查询导入结果。
5. 核对 imported=true、invalid=false、Importer、文件 URL、UUID 和子资源信息。
6. 使用 assets-query-asset-meta 读取 Meta，确认 Importer 与预期配置。
7. 从 subAssets 中定位 cc.SpriteFrame 等目标类型子资源，并记录其 UUID。
8. 根据需要执行 assets-refresh 或 assets-reimport-asset；常规 assets-import-asset 已经触发导入时，不要无理由重复 Refresh / Reimport。
9. 将结果写入平台 Engine Resource Binding，关联 ArtifactVersion、Cocos Project、db URL、父资源 UUID、子资源 UUID、Importer、Meta 摘要、CLI / Engine Revision 和 Import Operation。

### 7.2 资源身份映射

建议 CocosResourceBinding 至少保存：

- artifactVersionRef。
- representationRef。
- cocosProjectRef。
- assetDbUrl，如 db://assets/environment/trees/oak.png。
- sourceAssetUuid。
- sourceAssetType，如 cc.ImageAsset。
- importer。
- subAssets[]：子资源 UUID / Cocos Type / id / name。
- metaDigest。
- sourceContentDigest。
- importedContentDigest（能够从工程文件或内容映射校验时）。
- engineVersion、engineRevision。
- cocosCliVersion、cocosCliRevision。
- importProfileVersion。
- lastImportOperationRef。
- bindingState：valid / stale / missing / conflict。

对于 PNG 纹理，父资源 UUID 不一定是 Sprite 组件最终使用的资源 UUID；需要从子资源列表取 cc.SpriteFrame UUID。所有类型转换都必须依据 Cocos Asset Info 查询结果，而不是根据文件扩展名自行猜测。

### 7.3 .meta 和 UUID 管理

Cocos AssetDB 是 .meta 与 UUID 的维护方：

- 新资产导入时由 Cocos 生成 .meta 和导入库文件。
- Reimport 时由 Cocos 按现有 Meta 和 Importer 设置重建导入产物。
- 平台只读取并记录必要信息，不自行生成 UUID。
- 不用文件名或路径哈希冒充 Cocos UUID。
- 不直接写入或修改 .meta 内容；如需修改支持的 Importer 用户配置，使用 Assets Domain 的受支持 User Data / Import Config API，并由 Cocos 执行重导入。

## 8. 失败恢复、并发和权限

### 8.1 幂等与对账

当前 Cocos Import API 本身没有平台定义的 idempotencyKey。Adapter 应通过自身 Operation Ledger 实现调用去重：

- 同一 TaskRun / ArtifactVersion / 目标 URL / Hash 的重复请求先查询既有 Operation / Binding。
- 若资源已存在且来源与内容摘要一致，返回已绑定结果，不重复导入。
- MCP 请求超时或连接断开时，状态标记为 unknown；先查询目标 AssetDB 和文件状态，对账后决定是否重试。
- 禁止对未知结果盲目重复调用 Import。
- 同一目标 URL 同一时间只允许一个写入操作。

### 8.2 部分成功

批量导入不视为原子事务：

- 每个文件必须单独记录结果。
- Cocos 返回成功后逐项查询 Asset Info。
- 如果请求失败但部分文件已被导入，Adapter 应通过目标 URL、Hash、Importer 和来源 Manifest 对账。
- 成功项生成 Binding；失败项保留错误与恢复建议。
- 重试只针对未成功或需要明确 Reimport 的文件，不重放整个批次。

### 8.3 取消和回滚

当前 Assets MCP 导入工具没有专门的取消接口，也不能假设它可以撤销已经产生的文件写入。

- 调用方中断等待不等于 Cocos 已停止导入。
- 取消返回应先标记 cancel_requested / unknown，并查询目标状态。
- 不支持原生事务回滚时声明 rollback=unsupported。
- 补偿操作（删除新导入资产、恢复备份、重新导入旧版本）需要独立的授权、Preview 和 Audit Event。
- 不通过自动删除目标目录实现“回滚”。

### 8.4 外部修改与 Workspace Revision

Cocos MCP Import Plan 不提供原生项目 Revision。因此 Adapter 使用组合快照：

- Git HEAD、工作区 Dirty 状态和受影响文件摘要（项目在 Git 下时）。
- Cocos Project Engine Config / Import Profile 摘要。
- 目标 db:// URL 下 Asset Info / Meta 的摘要。
- 目标源文件当前 Hash 和 Staging 内容 Hash。

如果项目不在 Git 管理下，使用受影响资产集合的内容摘要和 Meta 摘要，明确这不是完整的工程 Revision。Apply 前重新计算并比较；变化即 stale_plan。

## 9. 引擎验证与 Build

导入完成后至少进行两层验证：

### 9.1 AssetDB 验证

- 资源可以通过 Cocos CLI Assets API 查询。
- Importer 正确，imported=true，invalid=false。
- .meta 可读取，UUID 合法且稳定。
- subAssets 包含业务需要的类型资源。
- 导入目录没有意外重复或残留资源。
- 可以在当前工程再次查询同一 db:// URL 并得到相同 UUID / 子资源绑定。

### 9.2 运行与构建验证

Harness 已有真实 Cocos 构建、SpriteFrame 引用、运行与停止证据，Studio 不重复执行完整引擎验收。Studio 只在自己的导入入口与 Harness 已验证路径存在实质差异时，追加一次最小构建冒烟测试，确认新导入资源能被目标工程消费。

- 能力发现阶段读取实际 CLI / Engine SDK 版本和工具清单；不把研究代码中的命令或 MCP 工具假定为目标环境必然存在。
- 如需构建冒烟，检查预期产物、导入失败日志和资源引用缺失；不能只看进程退出码。
- 不把最小构建冒烟扩展为重复的场景运行、截图、停止和重跑验收。
- Build 成功不代表画面质量或 Art Review 通过；资产透明边缘、图层组合、Mask 和视觉质量仍由资产验证与专业审核负责。

第一版树木 Sprite 原型重点验证资产自身的 PNG Importer 结果、SpriteFrame UUID、图层组合数据、Mask 表示与 Shader 资源引用、透明边缘；运行时 SpriteFrame 加载能力复用 Harness 已有证据。

## 10. 第一阶段真实集成原型

### 10.1 前置环境

- 优先复用 Harness 已验证的 COCOS 4.0 工程结构和可用测试工程；不重新执行项目创建验证。
- 固定本次目标 Engine SDK / Cocos CLI 的实际 SemVer 与 Commit；与 Harness 的 beta.0 基线不同则先做版本差异核对。
- Node.js / 构建工具链版本固定。
- 可通过本机 MCP Endpoint 访问目标 Project，并确认 MCP Server 与 Project 身份一致。
- 受控的测试 Staging Workspace。
- 项目启用版本控制，或至少提供资产集合快照能力。

### 10.2 原型资产

1. 一张静态 Sprite PNG，验证 Studio 导入入口和 Binding 持久化。
2. 一组同名目标资源冲突 Fixture。
3. 同一资产的两个 ArtifactVersion，用于验证版本更新与 Stale Binding。
4. 如目标 Schema / Import Profile 涉及分层 Sprite 或 Mask，再增加对应资产；不为重复验证 SpriteFrame 运行时能力而扩充场景样例。

### 10.3 Studio 差异验证用例

| 编号 | 场景 | 通过条件 |
|---|---|---|
| COCOS-01 | 目标环境能力发现 | 读取实际 Engine / CLI SemVer、Commit、Project 身份和 MCP 工具清单；缺失能力不伪报 |
| COCOS-02 | Studio 资源导入入口 | 仅验证目标环境实际提供的导入工具；若无 assets-import-asset，采用受控 Staging + assets-refresh |
| COCOS-03 | 资源身份回查 | 读取 AssetInfo 的父资源、Importer 和 subAssets；正确识别 cc.SpriteFrame UUID |
| COCOS-04 | Studio Binding 持久化 | ArtifactVersion、源 Hash、Project、db URL、父 / 子资源 UUID 和 Operation 关联可保存并准确回读；当前原型只验证 Binding 结构，持久化由平台存储层补齐 |
| COCOS-05 | Preview 无副作用与冲突 | Preview 不改工程；目标已存在时报告冲突，未经授权不得覆盖 |
| COCOS-06 | Stale Plan | Preview 后目标资源或 Workspace Snapshot 变化，Apply 必须拒绝旧 Plan |
| COCOS-07 | 幂等与未知状态对账 | 重复请求不重复导入；MCP 超时后先查询目标状态，不盲目重试 |
| COCOS-08 | 部分成功与恢复 | 批量结果逐项记录；恢复只处理未完成项，不破坏已成功项 |
| COCOS-09 | 条件性构建冒烟 | 仅当 Studio 导入路径与 Harness 已验证路径存在实质差异时，构建一次引用该 Sprite 的最小样例 |

以下能力直接引用《COCOS 4.0.0 验证资产复用与差异映射》中的 Harness 证据，不作为 Studio 的重复验收项：项目创建、通用 CLI 构建、场景运行、截图采集、停止 / 重跑、SpriteFrame 子资源识别与场景引用回读。

Studio 专属可执行原型已落地于 `prototypes/COCOS引擎导入适配器/`，实现 S-01～S-07 的 Fixture 语义验证。实现范围、CI 结果与生产化差距见《COCOS 4.0.0 适配器原型实现说明》。当前原型不连接真实 Cocos 工程，不代表 COCOS-01～COCOS-09 真实引擎集成验收全部通过。

### 10.4 通过标准

- 首发 Cocos Adapter 只依赖官方 Cocos CLI / MCP 公开入口。
- 没有自行生成、修改或删除 Cocos .meta / AssetDB 缓存。
- 每个导入资源都可以追溯到明确 ArtifactVersion 和源内容 Hash。
- SpriteFrame 等子资源引用通过 Cocos Asset Info 获取。
- 冲突、覆盖、Reimport、删除均有独立授权。
- 重复操作、请求超时和部分成功可以安全恢复。
- Build / Runtime Verification 结果绑定实际 Engine / CLI / Project Revision。
- Studio 原型已使用 Fixture MCP Gateway 验证一张 Sprite 的导入入口、ArtifactVersion Binding 结构和 AssetInfo 回查；真实 Cocos MCP / Project 集成尚未执行。场景运行验证复用 Harness 既有证据，仅在导入路径存在实质差异时追加一次构建冒烟。

## 11. 现有通用接口契约的 Cocos 映射

| 通用契约 | Cocos 4 实现 |
|---|---|
| Engine Profile | Engine SDK、CLI SDK、版本、Revision、Project Config |
| Adapter Descriptor | MCP Tool List、CLI 版本、支持 Asset Type / 操作能力 |
| Content Ref | 平台 Staging Content / ContentAccessGrant |
| Import Plan | Adapter 自己查询 AssetDB、计算目标 URL / 冲突 / 快照 |
| Apply | 优先使用目标 MCP 实际暴露的 assets-import-asset；若未暴露，使用受控 Staging + assets-refresh |
| Refresh | assets-refresh |
| Reimport | assets-reimport-asset |
| Resource Binding | Cocos Asset Info / .meta 中读取的 UUID、URL、Importer、subAssets |
| Operation Event | MCP 请求生命周期、调用记录与平台 Operation Ledger |
| Verification | Cocos Build、资源查询、场景运行测试 |
| Evidence | Build Log、Asset Info / Meta 快照、场景截图、运行日志 |

## 12. 待后续验证，不应提前假定的能力

1. 选定实际 Cocos CLI 构建 / 发行版本后，需要在 Windows 目标环境上验证 Streamable HTTP MCP 兼容性和具体工具 Schema。
2. 需要确认 COCOS 4.0.0 系列首发目标对应的实际 SDK SemVer / Commit，不能根据分支名推断版本。
3. 需要用真实 PNG / Sprite / Animation 文件核实各 Importer 产物、Meta 结构和子资源 UUID 稳定性。
4. 当前 MCP 未公开依赖 / users 工具；是否扩展官方 CLI API 应根据实际影响分析需求决定。
5. Cocos Import 工具不提供原生 Preview / Rollback；平台实现的是只读预览和受控补偿，不可声称是 Cocos 事务保证。
6. 是否需要 Cocos Scene / Prefab 的批量创建与更新，留待资产导入原型完成后再单独建模。

## 13. 参考资料与源码入口

### COCOS Engine

- [cocos/cocos4 - COCOS 4](https://github.com/cocos/cocos4)
- [COCOS 4 v4.0.0 branch](https://github.com/cocos/cocos4/tree/v4.0.0)
- [COCOS 4 中文 README](https://github.com/cocos/cocos4/blob/v4.0.0/README.zh-CN.md)

### Cocos CLI

- [cocos/cocos-cli](https://github.com/cocos/cocos-cli)
- [Cocos CLI 中文命令文档](https://github.com/cocos/cocos-cli/blob/main/docs/zh/commands.md)
- [Cocos CLI Quick Start](https://github.com/cocos/cocos-cli/blob/main/docs/zh/quick-start.md)
- [Engine Compatibility](https://github.com/cocos/cocos-cli/blob/main/engine-compatibility.json)
- [CLI 与 Engine 环境配置](https://github.com/cocos/cocos-cli/blob/main/docs/dev/environment-setup.md)
- [Assets API](https://github.com/cocos/cocos-cli/blob/main/src/api/assets/assets.ts)
- [Assets MCP Contribution](https://github.com/cocos/cocos-cli/blob/main/src/api/assets/mcp.ts)
- [Assets Domain](https://github.com/cocos/cocos-cli/blob/main/src/lib/assets/assets.ts)
- [AssetDB package README](https://github.com/cocos/cocos-cli/blob/main/packages/asset-db/README.md)
- [AssetDB public entry](https://github.com/cocos/cocos-cli/blob/main/packages/asset-db/source/index.ts)
- [Asset Import Metadata](https://github.com/cocos/cocos-cli/blob/main/src/core/assets/@types/public.d.ts)
