# 资产管线契约验证原型

这是一个隔离的契约验证原型，不是 AI-Native Game Studio 的生产运行时，也不裁定平台使用 Python 作为实现语言。

## 目标

验证以下契约是否能够保持稳定且可扩展：

- Asset Type Schema：2D Sprite、Layered Sprite、Sprite Animation。
- Adapter Descriptor 与 Operation Event。
- Generation Adapter：候选输出、幂等和异步事件。
- Processing Adapter：明确输入、Plan 失效、派生关系和坐标映射。
- Engine Import Adapter：Preview / Apply、冲突、部分成功和 Workspace Revision。

## 目录

- schema/：JSON Schema Draft 2020-12 契约。
- fixtures/：有效和无效的输入样例。
- contract_harness.py：内存中的 Fixture Adapter 与共用执行语义。
- tests/：契约校验与 Adapter 行为测试。

## 运行

要求 Python 3.10 或更高版本。

~~~bash
python -m venv .venv
# Windows PowerShell
.venv\Scripts\Activate.ps1
# macOS / Linux
source .venv/bin/activate
pip install -r requirements.txt
python -m unittest discover -s tests -v
~~~

## 重要限制

- Fixture Generator 不调用任何真实图像模型。
- Fixture Processor 只模拟元数据派生与坐标映射，不处理真实像素。
- Fixture Engine Import Adapter 不连接 Unity、Unreal、Godot 或 Cocos。
- 通过本原型只证明 Schema 与契约状态语义可执行；不证明真实工具集成、质量表现或游戏运行结果。
- 真实引擎 Adapter 必须在首发引擎裁定后单独实现和验收。
