# ReviewPilot

收到生成或修改导读的任务时，先读 [导读作者指南](skills/reviewpilot/SKILL.md)。如果任务指定了输出位置，直接使用它。报告保存在 Git 忽略的 reports 目录，禁止提交用户的源码、评审数据和密钥。

开发阅读器时，web/tasks.json 管理操作对应的文字，web/reader.js 负责渲染和组装任务，protocol.py 是结构和引用规则的来源，report.py 从 Git 读取证据。协议变化时同步更新指南、示例和测试。运行 `python -m unittest discover -s tests -v` 验证。
