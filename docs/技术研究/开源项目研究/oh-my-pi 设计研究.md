# oh-my-pi 设计研究

> 研究类型：开源项目架构、工程机制与产品交互研究  
> 研究对象：[can1357/oh-my-pi](https://github.com/can1357/oh-my-pi)  
> 研究基线：`3766207235cff9469925705895436938820722e6`  
> 研究日期：2026-12-25  
> 适用产品：AI-Native Game Studio  
> 结论性质：设计借鉴建议，不构成技术基座选型或技术采纳决策

## 1. 研究目的与结论摘要

本研究不是判断 oh-my-pi（下称 OMP）能否成为 AI-Native Game Studio 的技术基座，也不是对它与个人项目进行成熟度比较。

研究目的是识别 OMP 在 Coding Agent 产品和工程实践中已经形成的设计，分析它们对 AI-Native Game Studio 的价值，并区分：

- 值得直接借鉴的设计原则；
- 需要改造成游戏研发生产能力的机制；
- 只适用于 Coding Agent 或仍需进一步验证的实现。

**核心判断：OMP 最有价值的地方，是它把 Agent 的执行能力与真实软件工程环境深度结合，让 Agent 不只是生成代码，而是能够理解、修改、验证、调试和交付工程变更，并让人类持续观察和介入。**

对 AI-Native Game Studio，建议重点吸收以下六类经验：

1. **专业工具不是简单的工具数量**：读取、编辑、AST 修改、LSP、调试器、Shell、浏览器和持久化代码执行环境形成协同工具链。
2. **并行 Agent 必须有隔离与交付契约**：独立工作区、并发限制、结构化输出、生命周期管理和结果回收共同构成可靠的委派机制。
3. **修改操作应具备预览、校验和确认机制**：Hashline、AST Edit Preview/Resolve、LSP Rename Preview 等机制值得重点研究。
4. **执行过程应当可观察、可引导、可恢复**：Agent Hub、活动日志、实时 Transcript、Steer、Revive、Kill 和持久化 Session 共同构成控制面。
5. **上下文是需要持续维护的工程资产**：Session Tree、Compaction、Branch Summary、Skills、Memory 和 Advisor 解决不同层次的问题。
6. **Agent 应通过稳定的嵌入接口被产品编排**：SDK、RPC、事件协议、Host Tools 和 Extension 机制为独立产品工作台集成 Agent 提供了参考。

## 2. 项目定位与研究边界

OMP 是基于 Mario Zechner 的 Pi 演进而来的 Coding Agent，产品定位是“与 IDE 能力深度结合的 Coding Agent”。它采用 TypeScript/Bun 与 Rust Native 组件协作的工程结构。

本次读取的仓库基线中：

- README 自述支持 60+ 模型 Provider、31 个内置工具、14 类 LSP 操作、28 类 DAP 操作，Rust 核心约 80,000 行。
- `@oh-my-pi/pi-coding-agent` 包版本为 `19.8.14`，对应 2026-12-24 的发布记录。
- 仓库采用 MIT License。
- 仓库在 2026-12-25 仍有持续提交；同时 CHANGELOG 中仍有 Breaking Changes 和大量快速演进的功能修订。

这些信息说明它是一个功能范围广、持续演进、具有较大工程体量的开源项目，但不能单凭功能数量、代码规模或提交频率推断其所有机制都经过长期生产验证。

### 2.1 研究证据范围

本次研究主要依据：

- 仓库 README、包清单、CHANGELOG 和 LICENSE；
- `docs/` 下的架构与子系统设计文档；
- 关键工具、Task、Session、RPC、Extension 等模块的源码入口和实现说明。

本次没有完整运行项目、逐项执行其测试套件，也没有进行独立安全审计。因此本文将“源码和文档能够确认的机制”与“需要进一步验证的运行质量”分开描述。

### 2.2 主要一手资料

- [OMP 仓库](https://github.com/can1357/oh-my-pi/tree/3766207235cff9469925705895436938820722e6)
- [README](https://github.com/can1357/oh-my-pi/blob/3766207235cff9469925705895436938820722e6/README.md)
- [Development Guide](https://github.com/can1357/oh-my-pi/blob/3766207235cff9469925705895436938820722e6/packages/coding-agent/DEVELOPMENT.md)
- [Task Tool](https://github.com/can1357/oh-my-pi/blob/3766207235cff9469925705895436938820722e6/docs/tools/task.md)
- [Task Agent Discovery](https://github.com/can1357/oh-my-pi/blob/3766207235cff9469925705895436938820722e6/docs/task-agent-discovery.md)
- [Agent Hub](https://github.com/can1357/oh-my-pi/blob/3766207235cff9469925705895436938820722e6/docs/agent-hub.md)
- [Session Storage and Entry Model](https://github.com/can1357/oh-my-pi/blob/3766207235cff9469925705895436938820722e6/docs/session.md)
- [Session Tree Architecture](https://github.com/can1357/oh-my-pi/blob/3766207235cff9469925705895436938820722e6/docs/session-tree-plan.md)
- [Compaction and Branch Summaries](https://github.com/can1357/oh-my-pi/blob/3766207235cff9469925705895436938820722e6/docs/compaction.md)
- [Hashline Edit](https://github.com/can1357/oh-my-pi/blob/3766207235cff9469925705895436938820722e6/docs/tools/edit.md)
- [AST Edit](https://github.com/can1357/oh-my-pi/blob/3766207235cff9469925705895436938820722e6/docs/tools/ast-edit.md)
- [LSP Tool](https://github.com/can1357/oh-my-pi/blob/3766207235cff9469925705895436938820722e6/docs/tools/lsp.md)
- [Approval Mode](https://github.com/can1357/oh-my-pi/blob/3766207235cff9469925705895436938820722e6/docs/approval-mode.md)
- [Blob and Artifact Storage](https://github.com/can1357/oh-my-pi/blob/3766207235cff9469925705895436938820722e6/docs/blob-artifact-architecture.md)
- [RPC Protocol](https://github.com/can1357/oh-my-pi/blob/3766207235cff9469925705895436938820722e6/docs/rpc.md)
- [Extensions](https://github.com/can1357/oh-my-pi/blob/3766207235cff9469925705895436938820722e6/docs/extensions.md)
- [Skills](https://github.com/can1357/oh-my-pi/blob/3766207235cff9469925705895436938820722e6/docs/skills.md)
- [Collab](https://github.com/can1357/oh-my-pi/blob/3766207235cff9469925705895436938820722e6/docs/collab.md)

## 3. 值得借鉴的设计总览

| 设计方向 | OMP 的代表机制 | 对 AI-Native Game Studio 的价值 | 建议 |
|---|---|---|---|
| 专业工具链 | Read/Edit/Hashline/AST Edit/LSP/DAP/Shell/Eval/Browser | 让 Agent 具备真实生产与验证能力 | P0 深入研究 |
| 多 Agent 委派 | Task、Batch、Agent Definition、并行执行 | 组织专业 Agent 分工并行生产 | P0 深入研究 |
| 执行隔离 | Git Worktree、Patch、隔离后合并、资源限制 | 降低并行修改冲突和相互污染 | P0 深入研究 |
| 结构化交付 | Yield、Output Schema、类型化结果 | 让下游消费明确结果，而不是解析自然语言 | P0 深入研究 |
| 人类控制面 | Agent Hub、Transcript、Steer、Revive、Kill | 实现执行透明和人类随时介入 | P0 深入研究 |
| 修改安全 | Hashline、AST Preview/Resolve、LSP Preview | 降低错误修改、过期补丁和不可逆操作风险 | P0 深入研究 |
| Session 历史 | JSONL、Entry Tree、Branch、Compaction | 支持上下文重建、回退、恢复和追溯 | P1 吸收 |
| 上下文与知识 | Skills、Rules、Memory、Advisor | 让 Agent 按需加载知识并持续改进 | P1 吸收 |
| 运行时嵌入 | SDK、RPC、Host Tools、事件协议 | 将 Agent Runtime 集成进统一工作台 | P0 深入研究 |
| 权限治理 | Approval Tier、Policy、Restricted Folders | 对 Agent 工具操作实施分级授权 | P0 深入研究 |
| 产物存储 | Content-addressed Blob、Session Artifact | 管理执行日志、图片、Agent 输出和大文件 | P1 吸收 |
| 实时协作 | Collab、加密 Relay、只读/可写链接 | 为远程观察、协同和人工介入提供参考 | P2 场景驱动 |

## 4. 核心设计研究

### 4.1 专业工具链：让 Agent 获得真正的工程操作能力

这是 OMP 最鲜明的产品价值之一。

它并不是简单地给模型提供一个 Shell 和文件读写工具，而是围绕真实软件工程工作构建了专用工具链：

| 工具/能力 | 解决的问题 | 值得借鉴的机制 |
|---|---|---|
| Read | 理解工程文件和外部资料 | 多种资源统一读取入口、结构化内容、范围读取 |
| Grep / Glob | 定位代码与资源 | 专用快速搜索，而非全部交给 Shell |
| Edit / Hashline | 精确修改文件 | 基于读取快照的锚点修改，拒绝过期锚点 |
| AST Edit / AST Grep | 结构化代码查询和重写 | 基于语法树匹配，不依赖脆弱的字符串替换 |
| LSP | 理解语言和项目语义 | 定义、引用、符号、诊断、重命名和 Code Action |
| DAP Debug | 运行时调试 | 断点、线程、栈帧、变量和单步执行 |
| Bash | 通用执行 | 内嵌 Shell、PTY、后台任务、命名服务和超时控制 |
| Eval | 持久化 Python / JavaScript 执行 | 保留变量状态，并允许执行环境回调 Agent 工具 |
| Browser / Computer | 操作 Web 与桌面应用 | 将浏览器和桌面操作纳入 Agent 工作流 |

对 AI-Native Game Studio 的启发：

**专业 Agent 的能力不能只靠 System Prompt 描述，必须由真正可用的工具、数据接口和验证环境支撑。**

例如：

- 策划 Agent 需要需求、数值表、配置 Schema、原型预览和规则校验工具。
- 美术 Agent 需要生成服务、图像处理、图集拆分、资源规范检查、预览和入库工具。
- 程序 Agent 需要工程搜索、代码编辑、引擎 API、构建、运行和调试工具。
- 测试 Agent 需要场景启动、自动化操作、日志采集、截图比对和测试结果工具。

这些能力应形成专业工具集，而不是把所有 Agent 都配置成拥有同一套万能工具。

**特别值得借鉴：工具要贴近领域操作，而不是让模型每次都从低层 Shell 命令重新拼装。** 对游戏研发来说，导入 Sprite、检查 Atlas、运行场景、读取节点树、编辑 PNL、执行构建等操作，应逐步成为结构化工具。

### 4.2 Hashline：用内容锚点解决模型编辑的不可靠性

OMP 的 Hashline Edit 值得重点研究。

它不是简单地让模型传入文件路径和替换字符串，而是要求模型根据最近一次读取结果提供行锚点和快照标签。编辑请求使用对应快照的短 Hash 标识；如果文件已经发生变化，锚点失效，系统拒绝应用过期修改。

其价值：

- 防止模型依据旧上下文修改已经变化的文件。
- 降低字符串匹配失败和错误替换。
- 不需要每次重新传输完整文件。
- 将编辑请求绑定到明确的文件快照。
- 编辑结果可返回新的锚点，支持连续修改。

对平台的启发：

我们的 Artifact、配置文件、PNL、资源描述和工程文件都可能被多个 Agent 或人工同时修改。可以借鉴这种思路，为文件和结构化对象建立版本化修改契约：

`目标对象 + 基线版本 + 修改操作 + 预期结果`

如果基线版本已经过期，则拒绝直接应用，转入重新读取、冲突分析或人工解决。

注意：Hashline 是文件编辑层的快照保护，不等于完整的多 Agent 事务或 Artifact 依赖管理。

### 4.3 AST Edit：把“提出修改”与“实际落盘”分开

OMP 的 AST Edit 具有非常值得借鉴的人机协作设计：

1. Agent 提交结构化 AST Rewrite 规则。
2. 系统先执行 Dry Run。
3. 生成修改预览、命中数量、文件列表和解析问题。
4. 将预览登记为待处理 Proposal。
5. Agent 或人类通过 Resolve / Reject 决定应用或放弃。
6. 真正应用时再次执行受控修改流程。

这比“模型调用工具，工具立刻改文件”更可靠。

对 AI-Native Game Studio 的启发：

这一机制可以推广到各种高影响修改：

- 批量修改配置和数值。
- 修改 PNL / 场景结构。
- 批量替换资源引用。
- 调整项目目录或资源命名。
- 修改构建配置。
- 批量调整工作流或任务依赖。

建议平台逐步形成统一的 Change Proposal 模型：

- Proposal：变更提案。
- Target：受影响对象。
- Baseline：变更基线。
- Preview：变更预览和影响范围。
- Validation：预检查结果。
- Decision：接受、拒绝或要求修改。
- Application：实际应用记录。
- Rollback / Recovery：失败恢复或撤销策略。

不要把所有变更都直接提交给文件系统或领域数据库。

### 4.4 LSP：让 Agent 复用专业工具链的语义能力

OMP 的 LSP 不只是提供跳转定义和查找引用。它还将诊断、重命名、Code Action 和 Workspace Edit 等能力纳入工具系统。

特别值得关注的是文件重命名：

- 先调用相关语言服务器的 `workspace/willRenameFiles`。
- 收集跨文件引用修改。
- 可以先生成预览。
- 应用前校验编辑集合。
- 文件移动失败时回滚已应用的引用修改。
- 成功后通知语言服务器文件关闭和重命名事件。

这说明 Agent 的文件操作应尽可能复用 IDE / 工具链已经掌握的语义信息，而不是自行猜测所有引用关系。

对游戏研发平台的映射：

- Cocos / TypeScript 工程：LSP、编译诊断、符号和引用。
- 场景与 PNL：Schema、节点引用和结构化 Patch。
- 资源系统：资源 GUID、引用图、依赖关系和批量重命名。
- 配置系统：Schema 校验、字段引用和兼容性检查。
- 引擎适配：构建错误、脚本错误和资源导入错误。

**借鉴重点：将专业工具链的语义能力暴露给 Agent，并让变更操作经过同一套语义验证。**

### 4.5 Task / Subagent：委派不是简单地启动另一个 Agent

OMP 的 Task 系统值得作为多 Agent 执行机制的重要参考。

一个 Task 委派包含的不只是 prompt，还包括：

- Agent 类型和专业定义。
- 任务内容及可选步骤。
- 共享上下文。
- 可用工具范围。
- 模型与推理强度。
- 结构化输出 Schema。
- 是否隔离执行。
- 阻塞或后台执行方式。
- 结果唤醒和回传策略。

支持批量任务，每个任务项可拥有独立 Agent、输出 Schema 等设置。后台任务由 Async Job Manager 管理，支持并发限制、进度更新和结果回传。

在执行前，系统会进行参数、Agent 可用性、Schema 和 Spawn Policy 等预检查，避免无效请求已经开始执行后才暴露错误。

对平台的启发：

我们应把 Agent 委派设计成正式的执行契约，而不是把自然语言 prompt 当作唯一输入。

建议平台的 Agent Assignment 至少引用：

- Task ID / TaskRun ID。
- Agent Capability / Agent Definition。
- 任务目标和完成判据。
- 固定版本的输入 Artifact。
- 共享上下文与来源。
- 可用工具和授权范围。
- 输出 Artifact 契约。
- 资源预算、并发和超时限制。
- 结果回传及异常处理策略。

OMP 的 Task 机制是 Agent 委派和执行调度，不是完整的产品 Task Domain。平台仍需要自主维护 Task、TaskRun、Workflow、Artifact 和验收事实。

### 4.6 隔离工作区：并行生产的基础条件

OMP 的 Subagent Isolation 不只是创建独立 Session。它支持多种隔离后端，并在 Git 仓库中使用 Worktree、分支、Patch 等方式处理并行变更。

主要价值：

- 子 Agent 可以在独立工作区执行，避免直接污染主工作区。
- 执行结束后可以收集 Patch 或变更结果。
- 不同任务可以并行推进。
- 有并发限制和隔离资源上限。
- 隔离创建、合并和清理具有明确生命周期。
- 对不能安全隔离的情况，可以走非隔离路径或返回失败。

对平台的启发：

游戏研发生产中，不同 Agent 可能同时修改：

- 不同代码模块。
- 不同配置文件。
- 不同资源集合。
- 不同场景或 PNL 文件。
- 同一资源的不同版本。

建议平台区分几种隔离级别：

1. **逻辑隔离**：Agent 拥有独立上下文和权限，但共享工作区。
2. **文件/目录隔离**：为任务分配受限工作目录。
3. **Git Worktree 隔离**：适用于代码变更。
4. **资源版本隔离**：适用于美术、音频和其他二进制资产。
5. **运行环境隔离**：为构建、测试和工具执行分配独立环境。

不同类型任务不必都使用 Git Worktree。资源生产需要自己的版本和冲突处理机制。

同时，隔离完成不代表结果可以自动合入主项目。还必须经过 Artifact 登记、依赖校验、Review、集成和验证。

### 4.7 结构化 Subagent 输出：让下游拿到可消费结果

OMP 的 Task 支持 Output Schema 和结构化 Subagent。Agent 需要通过规定的 Yield 机制交付结果，运行时对输出进行 Schema 校验；缺少必要 Yield 时会产生明确警告或失败处理。

这比父 Agent 从一大段自然语言中猜测子 Agent 是否完成要可靠得多。

对平台的启发：

每种专业任务都应该定义交付契约。

例如：

- 策划任务：玩法规则、参数表、规则校验结果。
- 美术任务：资源文件、尺寸、格式、透明通道、命名、许可信息和预览。
- 程序任务：变更集、影响范围、构建结果和测试证据。
- 测试任务：测试用例、执行结果、复现步骤和缺陷记录。

结构化 JSON 只是交付物的索引或元数据，不能替代实际文件、版本、验证结果和证据。

**重要边界：Schema Validated Output 不等于 Artifact Verified。**

一个 Agent 可以正确返回 `status: completed`，但它声称产出的文件可能不存在、格式不合格、无法导入或没有通过测试。平台必须独立验证交付物。

### 4.8 Agent Hub：把 Agent 团队变成可观察、可操作的对象

OMP 的 Agent Hub 是非常值得研究的产品交互设计。

它提供：

- Agent 名单与父子关系。
- running / idle / parked / aborted 状态。
- 当前任务或活动。
- 模型、请求次数、工具调用、Token、耗时和成本。
- 当前工具和参数、上下文使用情况。
- 输出路径、Patch 和隔离分支信息。
- Agent 实时 Transcript。
- 向运行中的 Agent 发送 Steering Message。
- 恢复 Parked Agent。
- 终止 Agent 并释放资源。
- 统一活动日志。

而且 Agent Hub 不是只有一个静态列表。用户可以从主会话跳转到某个子 Agent 的 Transcript，直接继续观察或干预。

对 AI-Native Game Studio 的启发：

这与我们确定的“执行透明、用户随时可以介入”高度一致。

但游戏研发工作台不能只复制 Agent Hub 的 Agent 列表。应当将它扩展成跨 Workflow、Task、Agent、TaskRun 和 Artifact 的统一执行观察界面。

用户需要能回答：

- 当前生产流程走到哪里？
- 哪些 Task 正在执行、等待、阻塞或失败？
- 哪个 Agent 正在执行哪个 TaskRun？
- 它当前使用了什么上下文和工具？
- 它修改了哪些文件或资源？
- 它产出了什么中间成果？
- 它为什么等待或失败？
- 我能否调整目标、追加信息、重新分配或终止？
- 最终交付物是否经过独立验证？

还应区分系统事实、Agent 自述和系统推断，不能把模型生成的进度文字当成真实运行证据。

### 4.9 Advisor / Watchdog：让独立审查者持续监督执行者

OMP 提供 Advisor 机制，可以使用独立模型和独立上下文观察主 Agent 的执行过程，并在适当的回合边界给出 Concern、Note 或 Blocker。

它还允许通过项目内的 Watchdog 配置定义需要持续关注的风险、架构边界和质量标准。

这提供了一种不同于“任务完成后再找 Reviewer”的质量机制：

- 执行者负责完成工作。
- Advisor 负责持续观察并发现偏差。
- Advisor 使用自己的上下文，不必完全继承执行者的思维路径。
- Advisor 可以指出任务目标、用户验收条件或项目规范被忽略的情况。

对平台的启发：

我们可以为重要生产 Workflow 配置独立的质量观察者：

- 需求一致性观察者。
- 架构约束观察者。
- 美术规范观察者。
- 资源许可与来源观察者。
- 测试覆盖观察者。
- 交付质量观察者。

但 Advisor 的建议不能自动等于 Review 通过，也不能代替人类最终验收。尤其不能让执行 Agent 自己扮演最终独立裁定者。

### 4.10 Session Tree：会话历史不必是一条不可逆的直线

OMP 将 Session 持久化为 JSONL Entry Log，并在运行时投影成树结构：

- 每个 Entry 有 ID 和 Parent ID。
- 当前上下文位置由 Leaf 指针决定。
- 新 Entry 追加到当前 Leaf。
- 用户可以移动 Leaf，回到历史分支继续探索。
- 历史分支不必被直接删除或覆盖。
- Branch Summary 可以记录被放弃分支中仍有价值的信息。

这一机制使用户可以探索不同方案，而不必担心一次错误决策彻底破坏历史上下文。

对平台的启发：

不仅 Agent 对话需要分支，设计和生产过程也经常需要探索分支：

- 玩法方案 A / B。
- 美术风格候选。
- 不同技术实现路线。
- 不同任务拆解方案。
- 不同资源版本。
- 不同构建基线。

但不能直接把 Session Tree 等同于产品版本控制。平台需要将会话探索分支与 Requirement、Artifact、Workflow Definition、Iteration 和 Build 的版本关系分开管理。

### 4.11 Compaction 与 Branch Summary：上下文压缩必须保留可恢复性

OMP 将 Compaction 和 Branch Summary 作为 Session Entry 的一等类型持久化，而不是只在内存中临时生成摘要。

它还通过保留边界、摘要、后续历史重建等机制，支持从持久化记录恢复模型上下文。

值得借鉴的原则：

- 上下文压缩应当是有边界、有记录的操作。
- 摘要不是原始历史的替代品，必要时仍可追溯原始 Entry。
- 分支切换需要记录被放弃路径中的有用信息。
- 不同模型对压缩结果的可读性可能不同，需要考虑模型切换。
- 压缩、裁剪、重试和上下文重建都需要明确失败语义。

对平台的启发：

项目级上下文不应简单等于把全部文档塞进每个 Agent 的 Prompt。

应当按 Project、Requirement、Task、Artifact、Agent Role 等维度检索和组装上下文，并记录：

- 来源对象和版本。
- 注入理由。
- 选择与过滤规则。
- 压缩摘要及其对应原始材料。
- Token / 字节预算。
- 是否因上游变化而过期。

### 4.12 Skills / Extensions：专业知识、工具和运行时扩展应分层

OMP 的 Skills 是文件化的能力知识包，系统通常只向模型暴露轻量元数据，需要时再通过 `skill://` 读取完整内容。

Extensions 则能够注册工具、命令、事件处理器、快捷键和自定义消息呈现，并在运行时接入 Session、Agent 和 Tool 生命周期。

两者承担不同职责：

- Skill：告诉 Agent 如何完成某类工作，提供知识、流程、规范和参考资料。
- Tool：提供可执行操作。
- Extension：将工具、事件和交互能力接入 Agent Runtime。
- Agent Definition：定义专业 Agent 的角色、模型、工具范围、技能和委派策略。

对 AI-Native Game Studio 的启发：

我们已有独立 Skill 资产方向，应继续保持 Skill 与 Runtime Tool 的分离。

建议形成：

`专业能力包 = Skill（知识与方法）+ Tool（执行能力）+ Agent Definition（执行角色与策略）+ Evaluation（能力评测）`

同时为游戏研发领域建立统一的能力注册与发现机制，支持项目级、用户级、团队级和平台内置能力，并记录来源、版本、许可和兼容性。

### 4.13 Memory：区分长期知识、会话摘要和项目事实

OMP README 描述了 Agent 主动维护 Memory 的能力，例如记录事实、复用经验和跨 Session 回忆，并支持不同 Memory Backend。

值得研究的是：Memory 不应只是一份随意追加的文本文件，而应有作用域、来源和检索机制。

但平台不能把 Agent Memory 当作项目权威数据：

- 项目事实以领域数据和受版本控制的 Artifact 为准。
- Memory 是帮助 Agent 工作的辅助知识。
- Memory 需要记录来源、更新时间和适用范围。
- 重要事实发生冲突时，应回到权威来源确认。
- 不同项目、不同 Agent 和不同用户之间需要明确隔离。

### 4.14 Approval：分级权限、策略和安全覆盖

OMP 的工具审批不是只有“允许/拒绝”两个按钮。它将工具操作划分为 read、write、exec 等能力等级，并结合工具自身策略、用户策略、Restricted Folders 和安全覆盖规则进行判断。

还支持一次授权、记住授权、跨 Session 授权等不同生命周期。

值得借鉴：

- 工具必须声明操作风险等级。
- 未声明风险等级的工具采用保守默认值。
- 工具自身的 deny / prompt 规则不能被普通用户配置随意绕过。
- Restricted Folders 可以覆盖普通自动批准策略。
- 无交互界面的 Headless 场景不能因为没人响应就默认批准。
- 子 Agent 的权限边界应由父级委派授权和工具策略共同约束。

需要特别注意：OMP 的某些默认模式允许较高程度的自动执行；它的策略语义和具体工具覆盖规则非常复杂。AI-Native Game Studio 不应照搬其默认授权配置，而应根据我们的风险模型重新设计，默认拒绝高风险和外部副作用操作。

### 4.15 Blob / Artifact：区分内容寻址存储与会话局部产物

OMP 将两种不同形态的数据分开存储：

- Content-addressed Blob：使用 SHA-256 内容寻址，适合图片等二进制内容去重和稳定引用。
- Session-scoped Artifact：使用 Session 局部 ID，存放工具输出、Subagent 输出和日志等。

这个设计很值得借鉴，因为不同类型的产物具有不同的生命周期和访问模式。

对平台的启发：

游戏研发 Artifact 也应区分：

- 不可变、可寻址的二进制内容。
- 有业务身份和版本的产品 Artifact。
- 某次 TaskRun 的临时输出。
- 日志、诊断和大体积工具结果。
- Agent Transcript 和执行证据。

不要将所有文件都塞进一个 Session 目录，也不要把文件 Hash 直接当作产品 Artifact 的业务身份。

### 4.16 SDK / RPC：把 Agent Runtime 设计成可嵌入、可远程控制的服务

OMP 不只提供交互式 TUI，也提供 SDK 和 RPC Mode。

SDK 适合同进程集成，可以直接创建 Agent Session、订阅事件、配置模型、工具和 Session Manager。

RPC 则通过 JSONL 协议支持跨进程集成，包含：

- Prompt、Steer、Follow-up、Abort 等控制命令。
- 命令请求 ID 与响应关联。
- Session Event 和 Agent Event。
- Prompt Result 与 Session Settled 的区分。
- Subagent 生命周期、进度和事件订阅。
- Host Tools 和 Host URI 的注册、调用和结果回传。
- Extension UI 请求与响应。
- 大帧分块、传输背压和错误处理。

其中一个特别值得借鉴的语义是：

**Prompt 被接收、某次 Agent Loop 结束、整个 Session 已经 Settled，是三个不同的事实。**

这可以避免平台把“命令已接收”误认为“工作已完成”，或把一次 Agent 输出结束误认为整个 Workflow 已经结束。

对 AI-Native Game Studio 的启发：

产品工作台不应该直接依赖某个 Agent Runtime 的内部类。建议通过平台自己的 Agent Execution Contract 和事件协议集成 Runtime：

- Runtime 接收执行请求。
- Runtime 持续发布结构化事件。
- 产品层负责将事件映射到 TaskRun 和工作台视图。
- Runtime 返回执行结果和 Artifact 引用。
- 产品领域服务独立确认交付、验证和验收状态。

### 4.17 Collab：实时协作与权限边界

OMP 的 Collab 支持将正在运行的 Session 通过 Relay 分享给其他客户端，并提供读写与只读两类访问权限。其文档描述了端到端加密、Host 权威模型和 Guest 权限约束。

值得借鉴的产品思想：

- 远程参与者可以实时观察 Agent 工作。
- 可写参与者可以在授权范围内发送消息和中断 Agent。
- 只读参与者可以观察但不能控制。
- Host 保留执行权威，Guest 不直接执行本地工具。
- 远程审批请求也需要明确的权限和竞态处理。

对平台的启发：

未来可以支持策划、程序、美术、测试或项目负责人远程进入同一项目工作台，观察 Agent 执行和交付状态。

但实时共享 Session 不等于多人协作生产平台。真正的多人协作还需要项目成员权限、领域对象锁定/并发控制、Review、版本冲突和操作审计。

## 5. 对 AI-Native Game Studio 的架构映射

建议把 OMP 的机制转化为平台自己的能力边界，而不是直接照搬它的包结构。

| 平台能力域 | 应承担的职责 | 可借鉴 OMP 机制 |
|---|---|---|
| Agent Runtime Adapter | 创建、控制和观察 Agent 执行 | SDK、RPC、Agent Session Contract |
| Agent Capability System | 注册 Agent、工具、Skill 和专业能力 | Agent Discovery、Extensions、Skills |
| Tool Execution System | 统一工具 Schema、执行、结果和审批 | Tool Registry、Approval Tier、Tool Wrapper |
| Workspace / Change System | 文件、配置、场景和资源的安全修改 | Hashline、AST Edit、LSP、Preview/Resolve |
| Parallel Execution System | 并行调度、隔离、结果回收 | Task Batch、Semaphore、Worktree、Patch |
| Execution Observability | Agent/TaskRun 实时状态、Transcript、工具事件 | Agent Hub、Activity Log、RPC Events |
| Context System | 组装、压缩、追溯和恢复上下文 | Session Tree、Compaction、Branch Summary |
| Knowledge System | Skill、Memory、项目规则和专业知识 | Skills、Memory、Advisor |
| Artifact System | 版本、Blob、临时产物和执行证据 | Blob Store、Artifact Manager |
| Governance System | 身份、授权、审批和审计 | Approval Policy、Restricted Folders |
| Workbench UI | 项目级可视化生产与人工介入 | Agent Hub、Preview、Inspector、Collab |

必须保持的领域边界：

- OMP Session 不等于平台 Project。
- OMP Task/Subagent 不等于平台 Task / TaskRun。
- OMP Agent Hub 不等于平台 Workflow 工作台。
- OMP Agent Output 不等于平台 Artifact 验收通过。
- OMP Approval 不等于平台完整授权治理。
- OMP Session Tree 不等于产品版本与迭代历史。
- OMP Skill 不等于完整的专业能力评测和许可治理系统。

## 6. 不应直接照搬的部分

### 6.1 Coding Agent 的工具体系不能直接等于游戏研发工具体系

OMP 的工具高度围绕代码工程优化。游戏研发还涉及美术资产、动画、音频、场景、配置、构建、设备和运行时表现。

我们应借鉴它的工具设计方法，而不是照搬它的工具清单。

### 6.2 TUI Agent Hub 不能替代可视化生产工作台

OMP 的 Agent Hub 已经提供了很好的执行观察和控制能力，但它主要围绕 Session 和 Subagent 展开。

我们的工作台还必须管理需求、任务依赖、Workflow、Artifact、Build、Review、Acceptance 和版本迭代，并让多种视图共享同一领域事实。

### 6.3 Agent Task 不能替代产品 Task

OMP 的 Task 工具主要解决“如何启动一个子 Agent、如何执行、如何收集结果”。

平台 Task 还需要：

- Ready / Done 契约。
- 明确输入与输出 Artifact。
- 任务依赖和上游变更影响。
- TaskRun 独立执行尝试。
- Verification 和 Acceptance。
- 返工、重试、延期、风险接受和关闭条件。

### 6.4 Git Worktree 不能覆盖所有生产隔离需求

Worktree 非常适合代码变更，但不适合直接代表美术资源、音频、场景预览、外部生成服务和运行环境的完整隔离方案。

平台应抽象隔离能力，并按任务类型选择实现。

### 6.5 Advisor 不能成为最终裁定者

Advisor 是持续监督和提出风险的角色，不是最终验收主体。执行者、审查者和验收者必须有明确的职责分离。

### 6.6 Memory 不能替代权威领域数据

Agent 记忆可以提高效率，但不能成为项目事实的唯一来源。需求、规范、Artifact 版本、依赖和验收结果必须存在于可追溯的权威领域模型中。

### 6.7 高速演进的 API 不应未经封装直接暴露给产品层

OMP 的功能和 API 持续演进，CHANGELOG 仍记录 Breaking Changes。若未来确实复用其 SDK 或 RPC，应通过平台 Adapter 隔离版本变化，避免产品领域模块直接绑定 OMP 内部类型。

## 7. 借鉴优先级与验证建议

### P0：进入平台基础架构设计

1. **Agent Execution Contract**：接收请求、事件流、取消、Settled、结果回传。
2. **专业工具契约**：工具 Schema、权限声明、执行状态、产物和错误语义。
3. **并行执行与隔离**：任务批量调度、并发限制、独立工作区和结果合并。
4. **结构化交付**：输出 Schema、Yield、Artifact 引用和独立验证。
5. **人类控制面**：Agent/TaskRun 观察、Steer、Pause、Resume、Cancel、Revive。
6. **安全修改机制**：基线版本、Preview、Validation、Apply/Reject。
7. **分级授权**：工具风险等级、策略、受限资源、Headless Fail-Closed。

### P1：对应模块设计时吸收

1. Session Tree、Compaction 和 Branch Summary。
2. Skills / Extensions / Agent Definition 分层。
3. Advisor / Watchdog 独立监督机制。
4. Blob 与临时 Artifact 分层存储。
5. Memory 的来源、作用域和检索机制。
6. LSP / AST / Debugger 等专业工程能力集成。

### P2：由产品场景驱动

1. 远程 Session 实时共享和协同控制。
2. 复杂多 Agent Worker Thread 与运行时调度优化。
3. 多模型 Advisor 和自动化评审团队。
4. 跨平台 Native Toolchain 与深度桌面自动化。

### 7.1 建议的最小验证场景

| 验证主题 | 最小场景 | 通过标准 |
|---|---|---|
| Agent RPC | 平台启动 Agent、接收事件、取消执行 | 请求响应关联准确；接收、执行结束、Settled 语义不混淆 |
| 并行隔离 | 两个程序 Agent 修改不同文件并行执行 | 工作区互不污染；结果可独立回收；冲突可检测 |
| 结构化交付 | Agent 交付配置文件和 JSON 结果 | Schema 校验通过仍需独立检查文件存在、格式和内容 |
| 安全修改 | Agent 对 PNL 或配置提出批量变更 | 先预览和校验；用户可接受/拒绝；基线变化时拒绝过期修改 |
| Agent Hub | 多个 Agent 同时执行任务 | 能观察状态、当前工具、Transcript、成本、错误并实施干预 |
| 专业工具链 | 程序 Agent 修改 Cocos 工程 | 可调用 LSP、构建、测试和运行环境，结果形成可追溯证据 |
| 权限控制 | Agent 尝试写入受限资源或执行高风险操作 | 默认拒绝或请求授权；Headless 场景不绕过策略 |
| 上下文恢复 | 长任务压缩上下文、切换分支并恢复 | 恢复结果与选定历史分支一致，来源可追溯 |

验证应以可重复测试、明确输入输出和可检查证据为依据，不以一次演示成功代替工程结论。

## 8. 与 DeepSeek Harness 研究的互补关系

这两个项目值得同时研究，但重点不同。

| 研究维度 | DeepSeek Harness | oh-my-pi |
|---|---|---|
| 核心关注 | Agent 应用运行时与插件化能力组合 | 面向真实工程工作的 Coding Agent 产品 |
| 架构亮点 | Cordis、Context、Plugin Lifecycle、Service | 工具链、Task/Subagent、Session、RPC、IDE 集成 |
| 扩展方式 | 插件、服务和事件 | Extensions、Skills、Tools、Providers、SDK |
| 多 Agent | Subagent Tree、Team Task Board | Task Batch、Worktree Isolation、Agent Hub、IRC |
| 上下文 | Session/Event 与 Context Assembly | Session Tree、Compaction、Branch Summary、Memory |
| 人类控制 | Approval、Sandbox | Agent Hub、Steer、Revive、Kill、Preview/Resolve |
| 最值得吸收 | 可组合、可替换的 Agent Runtime 设计 | 可执行、可观察、可验证的 Agent 生产环境 |

两者并不是竞争关系。它们分别提供了 Agent Runtime 工程和 Agent 生产工具/交互方面的设计样本。

对于 AI-Native Game Studio，可以将它们的经验共同转化为：

- 可替换的 Agent Execution Runtime。
- 领域化的专业工具与能力系统。
- 可隔离、可恢复的并行生产机制。
- 可验证的交付物与变更提案。
- 可观察、可干预的统一工作台。
- 以人类授权和验收为核心的治理机制。

## 9. 最终研究结论

OMP 最值得学习的不是“它有多少工具、多少 Agent 或多少模型 Provider”，而是它展示了如何把 Agent 从一个模型循环，扩展为能够在真实工程环境中持续工作的生产系统。

其中最值得优先吸收的工程经验是：

1. Agent 必须拥有真正专业的工具，而不是只靠 Prompt 模拟专业能力。
2. 并行 Agent 必须配合隔离、并发控制和结构化交付。
3. 文件与结构化数据修改应绑定基线，并支持预览、校验和确认。
4. Agent 的实时状态、历史记录、执行结果和整个工作流完成状态必须区分。
5. 人类应能持续观察、引导、暂停、恢复和终止 Agent。
6. Skill、Tool、Agent Definition、Extension 和 Runtime 应有清晰职责边界。
7. Agent 的产出必须经过产品领域的 Artifact 登记、验证、Review 和 Acceptance。

**最终建议：把 OMP 作为 AI-Native Game Studio 在 Agent 工程化、专业工具系统、并行执行、交付机制和人机协作方面的重要参考项目。**

DeepSeek Harness 帮助我们研究如何组织和扩展 Agent Runtime；oh-my-pi 帮助我们研究如何让 Agent 在真实生产环境中可靠地工作。我们应从两者吸收经过验证的设计思想，再围绕游戏研发领域建立自己的生产模型和统一工作台。

本研究只形成设计借鉴结论，不意味着直接引入 OMP 代码或依赖。具体技术采纳应在对应模块进入架构设计和原型验证时单独裁定。
