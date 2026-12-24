# AI 摘要与文件说明协议 1.0

[最小示例](minimal.json) 给出可校验的完整结构。命令 `python report.py --schema` 导出 JSON Schema。使用纯文本，ID 用字母、数字、下划线、短横线，最多 64 字符。

## 证据

- snapshot 填小写完整 SHA。commit 模式 base 是第一父提交，初始提交填 null。range 模式 base 必须是 head 的祖先。
- sources 只引用两个快照里的 Git 文件。path 为仓库相对路径，使用正斜杠。side 取 base 或 head，lines 为起止行号，含首尾，最长 150 行。kind 为 source、test、doc 或 config。外部资料不能当 Git 引用。
- report.claims 中每条结论有 id、kind、text、refs。fact 为直接事实，derivation 为输入推演，inference 为推断。三者都需引用 sources 的 ID。对比新旧时引用两边。open 表示证据缺口，可以没有引用，此时要在 gaps 里提供同一 target 的补证方法。
- 辅助资料的出处放在相关结论的可选 `materials` 字符串数组中，例如 `["促销方案.md · 满额条件"]`。页面在「依据」里显示，正文用自然的名称。这里只记录来源，不填本机路径，不代替 refs。

## 提交说明

新建、继承和完整更新单提交报告时填写 `report.commitCard`，旧版报告可缺省。区间报告省略，不把区间结论归给最后一个提交。四个字段一起提供。

| 字段 | 写法 |
|---|---|
| summary | 用一句话说明具体变化，单行 |
| tag | 只选一个主标签，取功能、重构、性能、修复、防护、测试、诊断、工程 |
| priority | 整个提交的阅读建议，high 重点阅读、medium 一般阅读、low 快速浏览 |
| reason | 单行说明实际影响及要核实的边界，或可快速浏览的理由 |

文件的评级仍单独写在 `fileReviews`。人工标注独立保存。任务给出人工主标签时优先按此标签组织，不能复制人工记录或修改其存储。

## 摘要字段

| report 下的字段 | 写法 |
| --- | --- |
| type、title | type 固定 report，title 概括主要变化 |
| style | 摘要表达风格，取通俗直白、专业简洁、严谨学术之一。旧报告可省略。仅润色文件说明时保持不变 |
| lead | 仅含一个有依据的开头结论 ID 的数组 |
| sections | 按阅读顺序自由分章。每项含 title 和非空的 claims 结论 ID 数组。只需开头即可讲清时填 [] |
| secondaryTags | 可选，仅单提交。从八类标签中选实际补充讲解的角度，不重复、不含主标签。例如主标签为重构，同时需要评估开销和基准时填 ["性能","测试"] |
| generation | 页面指定时按任务填 prompt 版本与 model，未知模型写“未知”。不记录私人偏好 |
| gaps | 数组。每项填 target、reason、next。target 为 root 或结论 ID，概括缺失证据与补证步骤 |
| pages | 新报告固定填空数组 |
| fileReviews | 与本次 Git 变更文件一一对应，详见下文 |

例如防护类摘要可以写 `"sections":[{"title":"哪种删除请求会被拦下？","claims":["stale","check"]},{"title":"正常删除还会生效吗？","claims":["valid"],"highlight":true}]`。这些标题只作示例，可以合并或省略。每个 ID 对应有依据的结论，场景和对照直接写入结论正文，可用 `\n\n` 分段。需要核实的章节可加布尔值 highlight。可选 suggestion 给建议，需要人取舍时才写 decision，并同时写含代价的 suggestion。写了 decision 会自动突出该章。

旧报告可继续使用 overview、brief、background，不与 sections 混用。润色时保留字段、标签、顺序、结论引用、图表和出处，可改章节标题、结论正文和已有建议、决定的措辞。可选 glossary 为词条数组，每个词条包含 term、definition，可加 example 和 aliases。

## 判断与关联代码

新版 lead 仅一个 ID。正文和附录不能重复展开同一结论。跨位置引用按需填写以下字段。

- claim 或 fileReviews 项可填 `"links":[{"label":"查看严格满额的影响","claim":"limit"}]`，目标是唯一展示的其他正文结论。附录仍用 appendices。
- claim 可填 `"related":[{"ref":"new","why":"这里决定门槛是否包含等号。"}]`。ref 必须来自本条 refs。按理解顺序列出直接影响判断的变更和未改源码，改动状态由阅读器按 Git 清单判断。
- claim 可填 `"searches":[{"scope":"head 结账模块","query":"discount","result":"查到一个结算入口，未核实运营配置。"}]`。填实际检索记录，不填可执行命令或整份输出。

## 附录、术语和图表

- `report.appendices` 可选。每项如 `{"id":"prices","category":"测试场景","title":"门槛两侧的结账结果","claims":["cases"]}`。分类按内容命名，目录自动分组。claims 按展示顺序填已有结论 ID，附录 ID 唯一，条目内不重复引用。附录内容同样通过结论的 refs 提供依据。
- 正文或附录结论、文件说明可加 `"appendices":["prices"]`，显示以条目标题命名的跳转。术语可加单个 `"appendix":"prices"`。术语名与 aliases 会在正文和文件说明中自动匹配。位置变更时保持稳定的 ID 和术语名。
- 任一有依据的结论均可带表格或流程。text 写读图要点，数据和标签用纯文本，不要把表格写进 text。表格如 `"table":{"columns":["订单金额","是否打折"],"rows":[["100 元","是"]]}`。每行的单元格数量与表头一致，数字也用带单位的字符串。
- 顺序流程如 `"flow":[{"label":"提交订单","detail":"读取订单金额"},{"label":"判断是否满额","branches":[{"label":"低于门槛","detail":"按原价"},{"label":"达到门槛","detail":"打折"}]}]`。步骤至少两个，每个步骤的 detail 可选。可选 branches 表示该步之后的多个分支，各分支写 label 和可选 detail。若有下一步，则各分支汇合后继续。图表与文字共用结论依据，假设和实测要区分。
- 以上字段可省略，旧报告无需迁移。完整可运行示例见 [minimal.json](minimal.json)。

## 文件修改说明

新报告每项填写 path、description、priority、reason。修改说明可分段，单独读也能明白它在方案中的作用。路径必须唯一，重命名取新路径，删除取旧路径。使用 Git 的完整清单，包括未预览或被截断的文件。只按可核实的证据描述。

阅读优先级 priority 取 high（建议先看）、medium（按需看）、low（通常可略过）。reason 用具体的条件和后果解释为何值得看或可以略过。旧报告允许两个字段都缺失，阅读器会显示「未评估」。生成、升级、补评时使用 `--require-priorities` 核对完整 Git 文件清单，继承发布会自动核对。

## 继承与旧报告

继承草稿保留工具产生的 revision 来源、版本和计数。updates 每项包含 page 和 claim。新摘要的 page 填 summary，claim 必须是正文已展示且引用 head 证据的结论。若旧行号内容改变而位置仍正确，用 revision.confirmed 写 ref 和 reason 说明重新核实的依据。不要自动确认。

旧报告可以保留原有 pages、readingPath、background、章节块和评级。页面按旧有概述和方案显示，精读统一呈现实际 Git 差异。升级时保留旧 ID 和引用，有效内容迁入 sections 后移除 overview、brief 和 background，补齐每个文件的 description。
