# AI-Native Game Studio AI 游戏美术与内容资产生产流水线研究

> 文档状态：技术研究
> 版本：0.1.0
> 研究日期：2026-12-25
> 研究范围：生成式内容生产、素材加工、资产规范、专业审核、版本管理、引擎集成与批量验证
> 产品基线：统一工作台优先；Agent、Task、Workflow 分离；Artifact / ArtifactVersion 为跨专业交付接口；引擎与专业工具通过 Adapter 接入

## 1. 研究结论

**AI 游戏美术生产不是“调用生图模型并保存图片”，而是一条从生产要求到可被游戏工程稳定消费的资产交付流水线。**

一张生成图不等于游戏资产。游戏资产通常还需要经过素材筛选、拆分 / 分层、尺寸与格式规范化、透明边缘处理、命名与元数据补齐、技术检查、专业审核、版本发布、引擎导入、运行时验证和构建集成。

本次研究的核心结论：

1. **资产应作为 Artifact 的专业类型，而不是独立于平台交付体系的另一套资产系统。** 资产仍使用 Artifact / ArtifactVersion 的身份、不可变版本、依赖和消费关系；美术工作台提供适合图像、动画、音频、字体、特效和场景内容的专业交互。
2. **生成结果先进入候选区，不应自动成为正式资产版本。** 一次生成可以产生多个候选；候选需要被筛选、加工和审核，只有经过明确发布动作后才形成可被下游引用的 ArtifactVersion。
3. **生成来源必须可追溯。** 记录生成模型与供应商、模型版本或可获取的模型摘要、工作流定义、节点 / 插件版本、提示词、参数、随机种子、参考输入、时间和执行主体。无法获取的信息应显式标记 unknown，不要用虚构元数据补齐。
4. **生成工作流与平台生产 Workflow 不同。** ComfyUI 节点图等是具体生成工具的执行配方；平台 Workflow 组织需求、Agent、Task、加工、审核、发布和引擎验证。生成节点图应作为可引用、可版本化的工具配置，由 Generator Adapter 执行。
5. **加工操作必须保留来源与坐标语义。** 拆分出的图层、遮罩、序列帧和图集应记录来源版本、变换关系、画布尺寸、偏移、Pivot / Anchor、帧序和对齐信息。不能只输出一堆 PNG 而丢失部件之间的结构关系。
6. **自动检查和专业审核不可互相替代。** 自动规则可以检查尺寸、格式、透明通道、命名、帧数、边界和资源预算；构图、风格一致性、动画观感、可读性和实际游戏表现仍需要专业审核或运行验证。
7. **引擎集成不是简单复制文件。** 不同引擎拥有自己的 Import Pipeline、GUID / UID、资源数据库、导入设置和运行时加载语义。平台应通过 Engine Adapter 完成预检查、导入预览、冲突处理、导入结果查询和运行验证。
8. **内容资产必须参与版本与构建闭环。** 已发布版本应被 TaskRun、Build、ArtifactBaseline 和 Verification 明确消费；上游资产变化应触发影响分析，而不是静默替换工程中的“最新资源”。

推荐将平台能力拆为：
- Generation Adapter：连接图像、音频、动画、视频和其他生成服务。
- Processing Adapter：调用裁切、分层、抠图、批处理、图集打包等专业工具。
- Asset Type & Rule System：提供按类型扩展的资产 Schema、元数据和检查规则。
- Preview & Review：提供多模态预览、版本比较、批注与审核。
- Artifact Publishing：把通过审核的资产发布为不可变 ArtifactVersion。
- Engine Import Adapter：接入引擎导入管线与资源数据库。
- Asset Dependency & Build Integration：追踪下游消费、构建和运行验证。

研究不要求第一阶段实现所有媒体类型，也不建议平台自己重写 ComfyUI、Aseprite、TexturePacker 或各游戏引擎已有的专业工具。

## 2. 研究对象与可确认实践

本次参考了以下开源项目、专业工具及官方文档：

| 项目 / 工具 | 可靠且可确认的实践 | 对平台的启发 |
|---|---|---|
| ComfyUI | 通过 HTTP API 提交工作流；服务端先校验并放入执行队列；返回 prompt ID；提供 WebSocket、队列、历史、模型信息和中断接口。 | 生成服务适配器可以把异步生成映射成可观察、可取消、可追踪的 TaskRun 活动。 |
| Kitsu | 将资产 / 镜头任务、版本化预览发布、评论和 Review Playlist 组织在制作流程中；支持逐帧查看、比较、注释和批量审阅。 | 资产审核应围绕明确版本和预览进行，支持成组审核、比较、批注和返修。 |
| OpenAssetIO | 为 DCC Host 与资产管理系统提供通用交互接口，涵盖资产引用解析、发布和关联发现；明确不提供数据库、存储、文件格式或资产管理系统本身。 | 可借鉴工具和管理系统之间的解耦思想，不必自行发明每一种专业工具的资产连接方式。 |
| Aseprite CLI | 支持批处理、图层 / Tag / Slice / Grid 拆分、帧导出、Sprite Sheet 和 JSON 元数据输出。 | 对结构化 2D 源文件优先利用原生图层和动画结构加工，减少图像识别推断。 |
| TexturePacker CLI | 可以在无 GUI 环境下执行 Sprite Sheet 打包，适合构建流程或批量项目处理。 | 图集生成应成为可复现、可验证的批处理步骤，而不应依赖人工重复点击。 |
| Unreal Interchange | 支持异步、可扩展、文件格式无关的导入框架；使用 Pipeline Stack 处理导入数据，Factory 生成引擎资产，并支持导入预览和 Reimport 冲突展示。 | 引擎导入应有 Pipeline 预览、配置版本和冲突处理，而不是简单覆盖资源。 |
| Unreal Data Validation | 支持自定义资产验证规则，可检查命名规范、空间 / 性能预算、依赖循环，并可通过命令行验证资产或整个项目。 | 资产检查既要支持单体，也要支持依赖和整个项目的批量验证；规则应可扩展。 |
| Unity Asset Pipeline | 提供 ScriptedImporter 扩展自定义文件导入；编辑器脚本的非确定性可能破坏构建可复现性，GUID 和导入顺序也需要稳定管理。 | 自定义资产类型可以通过引擎原生 Importer 接入；导入工具链和生成内容必须保持确定性。 |
| Godot Import Process | 将源文件放入项目并由引擎导入内部资源；内部导入文件存放在引擎管理目录，运行时应使用 ResourceLoader 等引擎资源访问机制。 | 平台要依赖引擎的资源加载语义，不应把内部缓存路径当作稳定资产地址。 |

## 3. 先区分四类对象

资产生产过程容易把“生成结果、工作文件、正式资产、引擎资源”混为一谈。建议平台始终区分：

| 对象 | 含义 | 示例 |
|---|---|---|
| Generation Candidate | 生成任务产出的候选文件，尚未确认成为正式交付 | 同一提示词生成的 4 张树木候选图 |
| Working Source | 可继续编辑或加工的源文件 | 分层 PSD、Aseprite 文件、矢量源文件、ComfyUI 工作流 |
| ArtifactVersion | 已发布、具有明确身份和版本、可供下游消费的正式交付 | 一套已审核的树木 Sprite、角色动画序列、音效文件 |
| Engine Resource | 通过特定引擎导入过程形成、在该引擎工程中可引用的资源 | Unity GUID 资产、Unreal UObject 资源、Godot Resource 引用 |

这些对象之间存在来源和派生关系，但不一定是同一个文件或同一个存储系统：

- Generation Candidate 可以被选择为 Working Source，或经过处理形成新的 Working Source。
- Working Source 经规范化和审核后发布为 ArtifactVersion。
- ArtifactVersion 被 Engine Import Adapter 导入后，形成或更新 Engine Resource。
- Engine Resource 的导入设置、GUID / UID、内部缓存和运行时行为由引擎适配器管理。
- 已发布 ArtifactVersion 不因引擎重新导入而被覆盖；引擎侧资源变化必须可映射回明确的输入版本和导入配置。

对外统一引用应落在平台的 Artifact / ArtifactVersion 上，不应让下游 Task 直接依赖生成目录里的临时文件路径。

## 4. 从生成任务到正式资产的完整流水线

推荐流程：

\`\`\`text
Asset Requirement / Art Direction
        |
        v
Generation Task
        |
        v
Generator Adapter ----> Generation Run / Provenance
        |
        v
Candidate Set
        |
        v
Selection / Curation
        |
        v
Processing / Decomposition
        |
        v
Normalization / Metadata
        |
        v
Automated Validation
        |
        v
Preview / Professional Review
        |
        v
ArtifactVersion Publish
        |
        v
Engine Import Preview / Apply
        |
        v
Engine Resource Validation
        |
        v
Build / Runtime Verification
        |
        v
ArtifactBaseline / Iteration
\`\`\`

这条链路不是所有类型资产都必须走相同节点。例如，音频可能需要响度与循环检查；Sprite 动画需要帧序和 Pivot 检查；字体可能需要字符集与授权检查；场景资源可能需要依赖和内存预算检查。平台提供统一外壳，各资产类型定义自己的处理步骤和规则。

### 4.1 资产需求与 Art Direction

生成任务不应只有一段自然语言 Prompt。至少需要有结构化的资产需求上下文：

- 资产所属 Project、Feature、场景或 Requirement。
- 资产逻辑类型与用途：角色、道具、环境、UI、图标、动画、音频、特效等。
- 目标视觉方向、风格参考、禁用元素和一致性约束。
- 目标引擎、平台、画面比例、尺寸区间、像素密度等技术要求。
- 透明背景、图层拆分、动画帧、Pivot / Anchor、遮罩等结构要求。
- 性能预算和资源约束。
- 参考素材的来源、权限和允许用途。
- 可接受的模型 / 服务、成本与生成时间限制。
- 审核和最终验收条件。

这些信息可由 Requirement、DesignArtifact、Production Standard 和 Task 契约组合提供，不应把平台所有领域事实复制到 Prompt 文本中。

### 4.2 生成执行与来源追溯

以 ComfyUI 为例，官方 Server API 支持将工作流提交到 \`/prompt\`，进行校验并加入执行队列，返回 \`prompt_id\`；可通过 WebSocket 接收实时消息，通过队列和历史接口查询执行状态，也支持中断当前工作流。它说明生成服务本身已经具备可被外部编排的执行入口。参考：[ComfyUI Server Routes](https://docs.comfy.org/development/comfyui-server/comms_routes)。

平台不应要求所有生成后端实现同一种内部节点图。Generator Adapter 应把通用生成请求映射为具体供应商 / 工具请求，并返回标准化的执行标识、进度、候选输出和来源信息。

生成来源至少建议记录：

| 类别 | 元数据 |
|---|---|
| 执行主体 | TaskRun、AgentRun、用户或服务账号 |
| 生成服务 | Provider、服务名、API / 服务版本、区域（适用时） |
| 模型 | 模型名称、可获得的版本标识 / 权重 Hash、模型授权信息 |
| 工作流 | 生成配方 ID、版本、内容摘要；工具原生工作流文件的引用 |
| 节点与插件 | Node / Extension 名称、版本和依赖 |
| 提示词 | Prompt、Negative Prompt、模板版本、结构化条件 |
| 采样参数 | Seed、Sampler、Steps、CFG、分辨率、批量数等适用参数 |
| 条件输入 | 参考图、Mask、Control 输入、图像预处理版本 |
| 时间与资源 | 请求、排队、开始、结束时间；运行设备 / 资源情况（可获得时） |
| 输出 | Candidate ID、内容摘要、预览引用、生成服务返回 ID |
| 权利信息 | 模型条款版本、参考输入来源、输出使用约束和审查状态 |

必须明确以下情况：

- 云端模型不提供权重 Hash 时，应记录供应商的模型版本标识或 unknown。
- 供应商可能更新底层模型，即使调用参数不变也未必能保证输出完全一致。
- Seed 不是完整的可复现性保证；模型权重、节点版本、采样实现和硬件等也可能影响结果。
- 生成记录应同时保留原始输入、最终解析后的请求摘要和输出 Hash。
- 模型和参考素材的许可 / 商用条款必须记录来源与检查状态；不能因为“AI 生成”就默认可自由商用。
- 不要把完整 Prompt、原始图片或供应商私有参数写进公开日志；需要有访问控制、脱敏和保留策略。

**平台 Workflow ≠ ComfyUI Workflow Graph。** ComfyUI 节点图是生成工具的执行配方；平台 Workflow 组织整个生产过程。平台可以把 ComfyUI Workflow 作为一个版本化的 Tool Recipe 被 Task 调用，但不能让 ComfyUI 的内部 Node ID、执行语义或状态成为平台领域事实。

### 4.3 候选集筛选与策展

一次生成可能产出多张图、多个变体、多个帧序列。候选集应允许：

- 网格化浏览、快速放大和背景切换。
- 按生成批次、Prompt、模型、参数、风格标签和人工标签过滤。
- 对候选做收藏、淘汰、比较和分组。
- 并排比较、叠加比较和局部区域对比。
- 将不同候选的优点作为下一轮生成条件，但保留每个候选的来源。
- 记录选中 / 淘汰理由，特别是风格偏差、结构缺陷和技术不适用原因。

生成候选不应直接替换正式资产。候选可以被引用为后续加工输入；选择结果仍然需要进入正式加工与审核流程。

### 4.4 拆分与加工

拆分方式应按源文件能力分级：

1. **优先使用源文件已有结构。** 如果输入本来包含图层、帧、Tag、Slice 或矢量对象，先通过源工具 API / CLI 导出，不要重新依赖图像模型推断。
2. **其次使用确定性图像处理。** 例如基于显式 Mask、颜色范围、边界框、切片网格和 Alpha 通道做裁切、抠图、分割和尺寸统一。
3. **语义拆分作为辅助。** 对扁平生成图进行主体分割、部件识别和遮罩生成时，结果应视为候选处理结果；必须允许人工修正 Mask、轮廓和层级关系。
4. **复杂结构必须有人审阅。** 例如角色身体部件、可换装部位、树木层片、阴影层、前后景或可着色部件，其分层质量直接影响运行时表现，不能仅凭自动分割成功就认定可用。

拆分产物应保存：

- 源 ArtifactVersion 或 Candidate 的引用。
- 分割工具 / 模型和版本、参数、规则及人工修改记录。
- 原始画布尺寸和坐标系。
- 每个部件的图层名称、类别、绘制顺序 / Z 顺序。
- 部件相对原画布的矩形、Offset、Pivot / Anchor。
- Mask 与图层的对应关系。
- 透明边缘 / Padding、重叠区域和拼接方式。
- 父子关系及内容摘要。

对于用户需要 Shader 季节换色、局部材质或明暗调节的 2D / 2.5D 资产，最好在资产需求阶段就声明可编辑层和 Mask 输出契约。不能指望后期从任意合并 PNG 中稳定恢复原始绘制意图。

### 4.5 规范化与标准化

规范化要把不同生成器和加工工具的输出，转换成项目可以消费的标准资产形态。

通用规范字段可以包括：

- Asset Type、稳定 ID、版本、名称、分类和标签。
- 源文件与交付文件引用、Hash、格式和大小。
- 像素尺寸、帧数、时长、帧率、色彩空间、Alpha / Premultiplied Alpha（适用时）。
- Pivot / Anchor、画布尺寸、Trim 边界、Padding、方向和坐标约定（适用时）。
- 图层 / Mask / Sprite / Audio Clip 等子对象信息。
- 生成、处理、审核和发布来源。
- 授权、版权和使用限制状态。
- 目标引擎与导入配置版本。
- 必需验证规则及其版本。

不要建立一个包含所有媒体字段的巨型通用 Manifest。推荐采用：

- **通用元数据层**：所有 ArtifactVersion 共用的身份、来源、版本、内容摘要、依赖和许可字段。
- **类型 Schema 层**：Sprite、Sprite Animation、Atlas、Audio、Font、VFX、Scene、UI 等各自定义字段。
- **引擎 Import Profile 层**：目标引擎、平台、压缩、过滤、采样、引用与构建设置。

### 4.6 自动检查与专业审核

自动检查至少分为：

**通用文件检查**
- 文件可读、格式符合要求、尺寸 / 大小在预算内。
- 内容 Hash 与来源记录一致。
- 透明通道存在且符合要求；空白图、全透明图、异常边缘可被识别。
- 命名、目录和 Manifest Schema 合法。
- 重复文件或高度疑似重复内容可被提示。

**Sprite 与动画检查**
- 帧数量、帧尺寸、帧序、帧率和 Tag / 动画名完整。
- Pivot / Anchor、画布和对齐符合约定。
- 是否存在意外空白帧、裁切溢出、边缘像素或部件错位。
- Atlas 元数据与真实图像位置一致，不能只检查 PNG 存在。

**音频检查**
- 编码格式、采样率、声道数、时长、峰值 / 响度（按类型配置）。
- 循环点与淡入淡出信息（适用时）。
- 是否存在静音、削波、异常尾音。

**模型 / 场景 / 特效检查**
- 文件格式、依赖、命名、资源引用和版本。
- 面数、纹理尺寸、材质数、包体大小或其他性能预算。
- 缺失依赖、循环依赖和导入失败。
- 目标平台的资源限制。

专业审核则关注风格统一、轮廓可读性、视觉层次、角色辨识度、动画节奏、音频观感、玩法适配和最终游戏画面中的实际表现。自动模型可以提供相似度或异常提示，但不能把一个未经确认的模型评分当作最终审核结论。

Unreal Data Validation 展示了项目自定义规则可以检查命名、资源预算和依赖，并可对单个资产、依赖或整个项目批量执行；命令行运行也能集成到 CI。参考：[Unreal Data Validation](https://dev.epicgames.com/documentation/unreal-engine/data-validation-in-unreal-engine?application_version=5.9)。

### 4.7 预览、审核与返修

Kitsu 的实践值得重点借鉴：发布给 Review 的是与任务绑定的版本预览；审核者可以对图片、视频或 3D 预览进行查看；Playlist 可以把多个资产 / 镜头版本汇总为一批次审阅，并提供播放、逐帧导航、比较、标注和评论。参考：[Kitsu Publishing](https://kitsu.cg-wire.com/guides/review-publishing/publish/) 与 [Kitsu Playlists](https://kitsu.cg-wire.com/guides/review-publishing/playlist/)。

对于游戏内容生产，专业工作台建议提供：

- 单资产 Preview：透明 / 深色 / 浅色背景切换，缩放、像素级检查、网格和边界显示。
- 动画 Preview：逐帧、循环、帧率调整、帧序和关键帧标记。
- 图层 Preview：单层显示、组合预览、层级和 Mask 检查。
- 游戏场景 Preview：在目标场景、目标缩放、目标光照和 UI 尺寸下查看。
- Diff：对比两个 ArtifactVersion，支持叠加、闪烁、并排、局部区域对比。
- Review Playlist：将一组候选或版本放入同一 Review Session 供人类集中审核。
- Annotation：在图片位置、动画帧、时间轴位置或 3D 空间位置上记录意见。
- Feedback-to-Task：拒绝或要求修订时，自动产生结构化反馈和后续 Task 输入，不只写一条评论。

**审核必须指向明确 ArtifactVersion。** 下一版资产提交后，旧版 Review 不应自动转移到新版。

## 5. Asset Publishing、版本与依赖

### 5.1 资产是 Artifact 的专业类型

不建议在平台核心中另建一个平行的 Asset / AssetVersion 体系。游戏美术资产是 Artifact 的一种类型：

- Artifact 表示资产逻辑身份。
- ArtifactVersion 表示某一次正式发布的不可变内容。
- Asset Type Schema 定义资产类型字段和验证契约。
- Previewer / Editor Adapter 为不同类型提供专业交互。
- ArtifactDependency 记录源文件、拆分部件、参考素材、规范、生成配方等明确依赖。
- ArtifactConsumption 记录哪些 TaskRun、Build 和下游工作实际消费了哪个版本。

资产浏览器是 Artifact 领域的专业视图，不是第二套事实存储。

### 5.2 派生关系要可追溯

示例：

\`\`\`text
Generation Candidate (source)
       |
       +-- mask / segmentation result
       |
       +-- body layer ---------+
       |                       |
       +-- shadow layer        +--> Sprite Composition ArtifactVersion
       |                       |
       +-- seasonal mask ------+
                                 |
                                 +--> Engine Import
                                         |
                                         +--> Runtime Asset
\`\`\`

每次处理产生新的派生版本并记录输入版本、工具版本和参数。对于需要保留编辑能力的源文件与运行时导出文件，应建立明确的 source / derived / export 关系。

如果树木的叶片、树干、阴影和季节 Mask 被分别调整，应能判断哪些合成资产、场景和 Build 依赖受到影响。

### 5.3 发布与暂存分离

候选文件、加工临时文件、审核预览和正式 ArtifactVersion 可以使用不同的存储生命周期：

- Candidate / Working：可反复变更，允许清理，但需符合留存和审计策略。
- Review Preview：对应某个待审 ArtifactVersion，供浏览和批注。
- Published ArtifactVersion：不可原位覆盖，按平台 Artifact 规则保留。
- Engine Import Cache：由引擎管理，不作为唯一原始来源。
- Build Output：与 Build 输入快照绑定，保持不可变。

OpenAssetIO 的思想很适合做参考：它在 DCC Host 与资产管理系统之间提供引用解析、发布和关联发现的共同接口，但明确不承担数据库、资产仓库、存储或生产追踪系统的职责。平台可以先定义自己的 Asset Adapter 协议，再视工具生态兼容需要评估 OpenAssetIO。参考：[OpenAssetIO Introduction](https://docs.openassetio.org/OpenAssetIO/)。

## 6. 工具链集成：调用现有能力，而不是重造工具

### 6.1 ComfyUI：生成后端 Adapter

ComfyUI 已有 HTTP / WebSocket 服务入口，可以提交工作流、查询队列、历史和中断运行。平台适配器主要负责：

- 将通用 Generation Request 转换为 ComfyUI API Prompt。
- 解析和版本化 ComfyUI Workflow / Custom Nodes 依赖。
- 追踪 prompt_id、实时事件、队列位置、执行历史和最终输出。
- 将 ComfyUI 输出映射为 Candidate Set 和来源 Manifest。
- 对模型文件、Custom Node、工作流版本进行可用性检查。
- 将工具不可用、工作流校验失败、任务取消和生成失败区分为不同执行结果。

不要让 ComfyUI 独自维护平台 Task、Artifact、Review 和项目状态；它是生成执行后端，不是 Studio 的产品中枢。

### 6.2 Aseprite：结构化 2D 加工

Aseprite CLI 支持批处理、图层导出、帧与 Tag 拆分、Sprite Sheet 及 JSON 元数据输出。比如可拆分源文件可见图层、按 Tag 导出动画，或将多个 Sprite 打包为 Atlas。参考：[Aseprite CLI](https://aseprite.org/docs/cli)。

推荐用途：

- 有原生图层的角色和道具资产拆分。
- 帧动画导出和 Sprite Sheet 生成。
- Tag / Slice / Grid 导出。
- 与导出 JSON 一起保存帧矩形和动画信息。
- 在资产入库或 Build 之前批量执行处理。

应将 Aseprite 原文件与导出 PNG / JSON 作为来源和派生产物分别追踪，而不是只保存 Sprite Sheet。

### 6.3 TexturePacker：Sprite Atlas 批处理

TexturePacker CLI 支持无 GUI 执行打包，适合构建流程、构建服务器和批量项目更新。参考：[TexturePacker CLI](https://www.codeandweb.com/texturepacker/documentation/commandline)。

它适合作为一种可替换的 Atlas Packing Adapter。平台应保存打包输入版本、图集参数、工具版本和导出描述文件；图集本身是派生 ArtifactVersion，不应替代原始 Sprite。

商业工具的许可和自动化使用条款需要单独核实，不能默认所有工具都适合无头构建或免费分发。

### 6.4 Unreal：Interchange + Data Validation

Unreal Interchange 以 Pipeline Stack 组织导入转换流程，能够对输入数据做中间表示处理、执行导入 Pipeline 并由 Factory 创建引擎资产，也提供导入预览和 Reimport 冲突提示。参考：[Unreal Interchange](https://dev.epicgames.com/documentation/en-us/unreal-engine/importing-assets-using-interchange-in-unreal-engine)。

Data Validation 可以运行项目自定义资产规则，并支持命令行整项目验证。二者组合后形成：

\`ArtifactVersion → Import Pipeline Preview → Import Apply → Engine Data Validation → Build Verification\`

### 6.5 Unity：自定义 Importer 与确定性

Unity ScriptedImporter 可以将自定义文件扩展名导入为 Unity Asset，适合把平台的复合资产描述、动画数据或自定义格式映射为引擎资源。参考：[Unity ScriptedImporter](https://docs.unity3d.com/ScriptReference/AssetImporters.ScriptedImporter.html)。

Unity 还特别提醒编辑器脚本可能破坏导入与构建确定性：资产收集顺序需要稳定，GUID 不应因无必要的删除和重新导入而变化，导入处理不应依赖随机值、机器路径或时间值。参考：[Unity Editor Script Determinism](https://docs.unity3d.com/Manual/build-deterministic-editor-scripts.html)。

### 6.6 Godot：尊重引擎资源导入和加载语义

Godot 会将项目内的源资源导入为引擎内部资源，并把内部导入文件放入引擎管理目录；运行时应使用 ResourceLoader 一类引擎资源接口，而不能把内部缓存路径当成稳定的业务资产路径。参考：[Godot Import Process](https://docs.godotengine.org/en/stable/tutorials/assets_pipeline/import_process.html)。

这再次说明平台应追踪源 ArtifactVersion 和 Engine Resource 引用，而不是依赖某个引擎内部缓存的物理路径。

## 7. 引擎导入契约

平台与引擎之间建议有一个统一的 Import Adapter 契约，避免每种资产类型都单独编写散乱的导入脚本。

### 输入

- Project 与目标 Engine / Engine Version。
- ArtifactVersion 和全部依赖版本。
- Asset Type Schema 与目标平台 Profile。
- 资产元数据、导入参数和资源引用策略。
- 是否允许创建新资源、更新现有资源或仅预览。

### 预检查 / Preview

- 目标引擎是否支持该资产类型和文件格式。
- 目标路径、资源 ID、GUID / UID 是否冲突。
- 导入设置是否完整，是否需要用户裁定。
- Reimport 会影响哪些既有资源和依赖。
- 预计生成哪些 Engine Resource。
- 是否会覆盖或失去既有人工编辑的引擎侧数据。

### Apply

- 在明确授权范围内创建 / 更新 Engine Resource。
- 固定 Importer 与 Pipeline 配置版本。
- 记录源 ArtifactVersion、引擎版本、工具版本和执行结果。
- 保存引擎生成的稳定资源引用及相关元数据。
- 产生可审计的 ImportRun 记录；概念上可由 TaskRun / Tool Execution 表达，是否新增独立实体以后再裁定。

### 输出

- 创建 / 更新资源的结果与失败项。
- 引擎资源 ID / GUID / UID 和实际路径。
- 导入日志、警告、冲突和修复建议。
- 可用于运行时验证的资源引用。
- 关联的 Evidence 与后续 Verification 请求。

导入时应支持 Preview / Apply / Reject 的治理模式。Import Preview 不是多余步骤：它让用户在覆盖工程资源前看到会发生什么，特别适合 AI 生成资产批量替换、重导入和图集更新。

## 8. 资产规范与批量验证模型

### 8.1 规则层次

建议分成四层：

1. **Platform Common Rules**：所有资产共有的基础规则，如内容完整、Hash、来源记录和版本引用。
2. **Asset Type Rules**：按 Sprite、Animation、Atlas、Audio、Font、VFX 等类型定义专业规则。
3. **Project Art Standard**：项目自己的风格、命名、画布、像素比例、Pivot、颜色、资源预算和目录规范。
4. **Engine Import Rules**：目标引擎、平台、Importer 设置、资源引用、压缩和构建约束。

规则需要版本化。项目规范更新后，不能反向改变已经发布的历史 ArtifactVersion 的审核依据；新一轮检查应明确采用的规则版本。

### 8.2 规则结果

每条验证规则至少返回：

- 规则 ID 与规则版本。
- 验证对象 ArtifactVersion 或 Engine Resource。
- 检查时间和执行主体 / 工具。
- 结果：passed、failed、warning、inconclusive、not_applicable。
- 错误 / 警告代码和可读说明。
- 诊断位置：文件、帧、图层、像素区域、时间段、资源路径或依赖边。
- 相关 Evidence 和建议动作。

不要让工具直接把资产审核状态改为 approved。验证器只能报告检查事实，Review 和 Gate 决策由相应领域对象记录。

### 8.3 资产批量验证

至少支持四种范围：

- 单个 ArtifactVersion：快速检查某个新交付。
- 一组资产：例如同一套角色、道具、环境图块或 UI 图标。
- 某个依赖闭包：检查一个资产及其所有直接 / 间接依赖。
- 整个 Project / Iteration / Engine Content：批量验证工程当前资源。

批量验证应支持增量运行：只有输入版本、规则版本或环境发生变化的部分需要重新执行；同时保留完整验证范围和跳过原因。依赖图变化、规则升级和目标引擎版本升级都可能使旧验证结果变成 stale。

## 9. 资产一致性、可复现性与许可治理

AI 资产生产有三个容易被忽略的风险。

### 9.1 同一批资产的风格与结构一致性

同一角色或场景批次可能由不同模型、Prompt 或工具生成，出现风格不一致、尺寸不一致、光源方向变化、视角漂移和锚点不一致。平台应支持：

- 基于同一 DesignArtifact / Art Direction 的生成任务共享参考上下文。
- 项目级资产规范和参考板作为版本化输入。
- 批量候选聚合 Review。
- 视觉相似性和异常检测提示。
- 人工确认风格基准，并允许版本化更新。
- 对已批准的基础资产生成派生变体时保留基准资产引用。

相似度评分只能用于发现离群候选，不应独立裁定视觉质量。

### 9.2 生成与加工可复现性

Unity 的导入确定性说明，如果导入脚本和构建时处理依赖随机数、时间、机器路径或非稳定遍历顺序，可能导致相同输入产生不同构建内容。对 AI 生产平台，应更进一步：

- 生成原始输出按内容 Hash 固定。
- 处理参数与工具版本被记录。
- 能确定性完成的图像处理、切片、裁切、规范化和图集打包必须尽量确定性。
- 非确定性模型生成应保留完整运行记录，但不要承诺必然重现完全相同的图片。
- 引擎导入与构建不应隐式重新生图或重新处理资产。
- Build 使用明确 ArtifactVersion 和导入配置快照，不读取未固定的最新工作区文件。

### 9.3 许可与来源

正式入库前应核对：

- 使用的模型、LoRA、插件、字体、纹理和参考素材的许可约束。
- 参考图、用户上传素材和外部资产的来源与授权范围。
- 供应商 API 条款、输出商业使用条款和地域 / 账户约束（适用时）。
- 第三方工具的自动化使用、批处理、再分发许可。
- 人工后期编辑或合成对来源声明的影响。

许可检查结果应是“有来源的声明或待核实状态”，不能由 Agent 根据文件看起来像原创就自行判定权利清晰。重要权利问题应成为 Review / Gate 条件或 Issue。

## 10. 与平台领域模型的映射

当前产品定义已经有足够的领域对象表达核心流程，不建议马上扩张核心领域实体。

| 现有对象 / 模块 | 资产流水线中的职责 |
|---|---|
| Requirement / DesignArtifact | 资产用途、视觉方向、技术约束和验收条件的来源 |
| Task / TaskRun | 定义和记录生成、加工、规范化、导入与验证工作 |
| Agent / Capability / Skill | 组织美术生成、加工、风格审核、技术检查等专业能力 |
| Tool / Tool Runtime | 连接 ComfyUI、图像处理程序、Aseprite、TexturePacker、引擎 CLI / Editor |
| ContextPackage | 提供 Art Direction、规范、参考素材、资产历史和依赖版本 |
| Artifact / ArtifactVersion | 统一表示正式发布的图像、动画、音频、字体、特效和场景资产 |
| ArtifactDependency | 表达源文件、分层部件、Mask、合成结果、生成配方和参考素材之间的派生 / 输入依赖 |
| ArtifactConsumption | 记录下游 TaskRun、Engine Import、Build 对指定资产版本的实际消费 |
| Review | 专业审核候选交付版本，记录批准、拒绝或返修意见 |
| Verification / VerificationRun | 执行资产规范检查、图集检查、引擎导入检查和运行时验证 |
| Evidence | 保存生成记录、检查报告、截图、预览、运行日志和授权声明 |
| Build / ArtifactBaseline | 固定本轮工程使用的资产与代码版本 |
| Issue / Defect | 记录资源缺失、视觉偏差、导入失败、性能超标和版本冲突 |
| Quality Gate | 判断资产是否可以交给下游、进入集成或纳入发布基线 |

### 10.1 可能的领域扩展，但暂不裁定

后续可能需要考虑的专业概念：

- Generation Recipe：模型、参数、工具节点和 Prompt 模板的可复用生成配方。
- Asset Type Schema：某种资产类型的标准字段与约束。
- Import Profile：目标引擎、平台和资源类型对应的导入配置版本。
- Candidate Set / Review Playlist：批量候选与审核批次。
- ImportRun：引擎导入活动和结果。

这些概念不代表一定需要新增独立领域实体：

- Generation Recipe 可以是版本化 Skill / Tool Configuration / Artifact。
- Asset Type Schema 可以属于专业能力注册表。
- Import Profile 可以属于 Engine Adapter 的项目配置。
- Candidate Set 可以由 TaskRun 输出集合与临时存储表达。
- Review Playlist 可以是 Review UI 对现有 ArtifactVersion 的视图 / 会话。
- ImportRun 可以用 TaskRun + Tool Execution + Evidence 表达。

应先通过端到端原型验证是否存在独立生命周期、权限、查询和审计需求，再决定建模。

## 11. 第一阶段最小原型建议

第一阶段应验证一条可交付、可集成、可追溯的 2D / 2.5D 美术资产生产链路，而不是先建设通用 DCC 平台。

建议选择一组包含以下内容的环境资产：

- 一棵树或一组树木 Sprite，具有独立树冠、树干和阴影 / 遮罩（以项目需要为准）。
- 至少一个可以从候选生成开始的完整素材。
- 一个明确可编辑的源文件或分层结构。
- 一份 Sprite / Composition 的正式 ArtifactVersion。
- 一个目标引擎工程中的导入资源和可运行场景预览。

### 11.1 原型链路

1. 用户确认一份资产 Brief：视觉参考、视角、尺寸、用途、透明背景、层次结构和验收条件。
2. Generator Adapter 调用 ComfyUI 或另一个后端生成多张 Candidate，并保存完整生成来源。
3. 工作台提供候选比较，人类选定一个候选。
4. Processing Adapter 对源图执行抠图 / Mask / 部件拆分；若无可靠源结构，自动分割只作为待审核结果。
5. 生成分层文件及结构 Manifest，保留原画布坐标、Pivot / Anchor 和层次关系。
6. 执行文件、尺寸、Alpha、命名、Mask 对齐和图层完整性检查。
7. 工作台中对比原图、分层预览和组合结果，人类 Review 并提交修订意见。
8. 审核通过后发布 ArtifactVersion，保存源文件、派生文件、依赖和 Hash。
9. Engine Import Adapter 预览目标引擎将创建 / 更新的资源，确认资源引用与设置后执行导入。
10. 在引擎内运行目标场景，检查透明边缘、排序、阴影、缩放和实际显示质量。
11. Build 固定该 ArtifactVersion；保存导入配置、运行验证和截图 Evidence。
12. 修改其中一个部件，生成新 ArtifactVersion，完成下游影响分析、重新导入和回归验证。

### 11.2 P0 验收标准

- 可追溯从资产需求、生成来源到正式 ArtifactVersion。
- 能看到并筛选一次生成产生的全部候选。
- 能保留原始图像和加工后的派生结构。
- 能在拆分或加工后保持部件坐标与层级关系。
- 能执行一组自动化资源规范检查，并定位失败原因。
- 人类能在工作台预览、比较、批注并批准 / 拒绝明确版本。
- 正式版本不可原位覆盖，源版本和派生关系完整。
- 能在至少一个真实游戏引擎工程中导入，并查看导入结果。
- 可运行场景能证明导入资源真实可用。
- 修改上游资产后能识别受影响的导出资源和 Build，不静默替换。
- 失败、重试、审核、导入和验证记录均可回溯。

### 11.3 不纳入第一阶段

- 覆盖所有图像 / 视频 / 音频 / 3D 模型生成模型。
- 通用 3D DCC 编辑器或完整 Blender 替代品。
- 自动从任意扁平图片恢复完美的可编辑多图层源文件。
- 端到端无人审查的正式资产自动发布。
- 大规模团队的复杂资产排期、供应商结算和外包门户。
- 全引擎、全设备的自动化资产回归农场。
- 自建通用对象存储、版本控制或完整 DAM 系统。

## 12. 不应照搬或避免的架构陷阱

1. **不要把 ComfyUI 变成 Studio 核心。** 它是一个很好的生成后端，但平台应支持不同的云端 / 本地生成模型和不同媒体类型。
2. **不要把 ComfyUI Node Graph 当作平台 Workflow。** 两者的粒度、语义、治理和生命周期不同。
3. **不要把候选输出当成正式资产。** 候选需要选定、加工、审核与发布。
4. **不要只存最终 PNG。** 必须保留必要的源文件、分层、Mask、帧序、元数据和派生关系。
5. **不要让 AI 分层结果直接进入生产。** 分割和部件识别会有不确定性，需要专业修正和结构检查。
6. **不要把所有媒体塞进同一套检查规则。** 按资产类型和项目规范扩展 Schema / Validator。
7. **不要将引擎资源缓存路径当成平台资产身份。** 引擎导入 ID 与 ArtifactVersion 必须分层。
8. **不要把引擎导入当作普通文件复制。** 需要预览、冲突提示、Importer 配置和资源引用校验。
9. **不要在构建阶段隐式再生成或再加工。** Build 应使用固定资产版本和确定性导入参数。
10. **不要把视觉模型评分当作人工专业审核。** 模型检测只能提供线索与辅助判断。
11. **不要忽视许可与来源。** 生成模型、节点插件、参考素材、字体和商业工具的权利约束都应可追溯。
12. **不要在平台核心过早引入 DCC 互通标准的全部能力。** OpenAssetIO 可以作为未来互操作参考，先验证是否有多 DCC / 多 DAM 协作的真实需求。

## 13. 下一步架构设计的待裁定问题

进入正式架构设计前，需要进一步讨论：

1. 第一阶段优先支持的资产类型是环境 Sprite、角色部件、UI 图标、动画还是音频？
2. Candidate 的暂存生命周期、存储费用和自动清理策略如何定义？
3. 通用 Artifact Manifest 与类型 Schema 的边界如何划分？
4. Generation Provenance 要求哪些字段必须存在，哪些供应商能力缺失时允许 unknown？
5. 对 AI 拆分结果，何种结构检查和人工审核满足发布要求？
6. Review 是按单个 ArtifactVersion、批量 Playlist，还是两种方式都支持？
7. Engine Import Adapter 的首发目标引擎和最小操作契约是什么？
8. 平台是否需要独立的 Asset Workspace，还是先作为统一工作台中的专业工作区？
9. 是否需要 OpenAssetIO 互操作，以及在何种工具和资产管理生态下才有价值？
10. 模型、参考素材、节点插件、字体、专业工具和最终输出的许可元数据与检查由谁负责？

本研究不直接裁定以上产品范围和技术选型。用户仍是最终决策者；后续应通过一个真实小规模资产原型验证生成、拆分、入库、引擎集成和返工闭环的成本与可靠性。

## 14. 参考资料

### 生成执行

- [ComfyUI - Server Routes (HTTP and WebSocket API)](https://docs.comfy.org/development/comfyui-server/comms_routes)

### 资产制作、发布与审核

- [Kitsu - Publishing](https://kitsu.cg-wire.com/guides/review-publishing/publish/)
- [Kitsu - Playlists](https://kitsu.cg-wire.com/guides/review-publishing/playlist/)
- [Kitsu - Task Configuration](https://kitsu.cg-wire.com/guides/task-configuration/)
- [OpenAssetIO - Introduction](https://docs.openassetio.org/OpenAssetIO/)
- [OpenAssetIO - Glossary](https://docs.openassetio.org/OpenAssetIO/glossary.html)

### 2D 素材加工

- [Aseprite - Command Line Interface](https://aseprite.org/docs/cli)
- [TexturePacker - Command Line Client](https://www.codeandweb.com/texturepacker/documentation/commandline)

### 游戏引擎导入与验证

- [Unreal Engine - Importing Assets Using Interchange](https://dev.epicgames.com/documentation/en-us/unreal-engine/importing-assets-using-interchange-in-unreal-engine)
- [Unreal Engine - Data Validation](https://dev.epicgames.com/documentation/unreal-engine/data-validation-in-unreal-engine?application_version=5.9)
- [Unity - ScriptedImporter API](https://docs.unity3d.com/ScriptReference/AssetImporters.ScriptedImporter.html)
- [Unity - Editor Script Determinism](https://docs.unity3d.com/Manual/build-deterministic-editor-scripts.html)
- [Godot - Import Process](https://docs.godotengine.org/en/stable/tutorials/assets_pipeline/import_process.html)

