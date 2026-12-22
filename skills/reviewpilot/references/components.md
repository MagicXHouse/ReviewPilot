# 组件选择与协议 1.0

以 [最小报告](minimal.json) 的字段为准。命令 `python report.py --schema` 输出可机读的 JSON Schema。校验器还会检查图和引用关系并从 Git 核实行号。所有 ID 用字母、数字、下划线、短横线，最多 64 字符。章节、块和结论不得共用 ID。

- `snapshot` 指定完整小写 SHA。commit 模式的 base 是第一父提交，初始提交为 null。range 模式允许指定更早的祖先，适合 PR。不要擅自扩大比较范围。
- `report.fileReviews` 是逐文件的人工检视建议。每项含 `path`（比较范围内的仓库相对路径，重命名取新路径，删除取旧路径）、`priority`（`high`、`medium` 或 `low`）和 `reason`（1 至 300 字的具体理由）。每份报告最多 5000 项，路径唯一。新报告应覆盖所有能评估的文件，旧报告可省略这个数组。未列出的文件显示为「未评估」。行数与变更类型由 Git 提供。
- `sources` 的 path 使用 Git 仓库相对路径和正斜杠。lines 为含首尾的正整数数组，每处最多 150 行。side 为 base 或 head。kind 默认为 source，测试必须标 test，另可用 doc、config。不要复制源码。引用未修改的调用者也可以。
- `claims` 每条只说明一件可独立核对的事。fact 直接可读，inference 有前提的推断，derivation 是按明确输入推演的结果。三者都要有 refs。跨版本判断给两侧证据。open 可以没有引用，但必须在 gaps 里补一条 `{"target":"该结论ID","reason":"缺什么","next":"具体如何验证"}`。其他 gap 可指向 root、页面或块。
- `lead` 填写结论 ID。新报告的首项是能独立读懂的整次提交概述，必须有依据，单段最多 260 字，不能用 open。后续结论可在精读第一章展开。
- `brief` 让读者在导读中看懂方案、例子和需要人把关的地方，旧报告可省略。见[提交概述和方案](#提交概述和方案)。
- `readingPath` 是导读和精读共用的路线。新建或优化导读时填写。未提供路线的旧报告仍可浏览章节目录。见[精读路线](#精读路线)。
- `pages` 的顺序就是「精读」顺序。kind 可以是 overview、architecture、guide、risk、detail。每章 1 至 8 个块。避免把每个章节都套进相同模板。

下列片段放进 blocks 数组。引用 ID 均为示意，需要关联本报告的真实对象。

## 解释与阅读顺序

读者只需要理解一句话时用 explain。希望他亲自看分支时，给出 code 和 focus。跨文件时用 related。概念补充放进折叠的 aside。

```json
[
  {"id":"b1","type":"explain","items":["c1"]},
  {"id":"b2","type":"code","title":"判定入口","ref":"s1","focus":"看等号归到哪一支，再看返回值由谁使用。"},
  {"id":"b3","type":"related","items":[{"ref":"s2","label":"追到调用方","focus":"返回 false 时，调用方还会更新界面吗？"}]},
  {"id":"b4","type":"aside","title":"为什么保留上次的值？","items":["c2"]}
]
```

## 业务背景、术语与设计原理

三个字段均可省略。没有它们的报告仍可阅读。完整示例见 [minimal.json](minimal.json)。

- `report.background` 的 `scenario` 最多 260 字，先说明谁想做什么、遇到什么问题。`scope` 可选，最多 160 字，标明示例假设和适用范围。有背景时，`lead[0]` 需有依据。
- `report.glossary` 有 1 至 80 项。每项包含 `term`（48 字内）、`definition`（220 字内）。可选 `example`（180 字内）和 `aliases`（1 至 5 个，每个 48 字内）。词条和别名全局唯一，按原文区分大小写。阅读器优先匹配长词，跳过源码和操作按钮。
- `page.design.problem` 最多 200 字，说明这条规则要解决什么问题。`decision` 引用一条 fact 的 ID，第一处引用指向决定结果的源码。`counterexample` 与 `tradeoff` 各引用一条有证据的非 open 结论。假设去掉规则的推断用 inference，给定输入可算出的结果用 derivation。可选的 `check` 是任一章节中 check 块的 ID。设计说明在正文前展示，不占用章节的 8 个块。

## 章节定位与入门图

`page.context` 可选。用 `role` 说明这一步怎样影响整体，`audience` 告诉谁值得读，各最多 120 字。`skipTo` 可选，必须是其他章 ID。填写时让 role 能独立承接上文，避免重复 handoff。

`page.primer` 在设计说明前显示。用 `title`（90 字）提出一个简单问题，`steps` 用 2 至 5 个有顺序的角色或动作表达关系，每步 `label` 最多 40 字、`action` 最多 110 字。`example` 给一个能观察的例子（200 字），`claim` 指向有证据的非 open 结论。见最小报告。按需使用，不为单个术语画图。

## 继承记录

仅继承时填写 `report.revision`。保留工具写入的旧提交 `head`、报告名 `name`、文件版本 `version`、两版间变化文件数 `files`、原位置内容变化的引用数 `affected`。这些统计用于安排复核，不能证明所有问题已经解决。旧报告如有 `readingPath`，应保留或按新版章节顺序同步更新。

- `updates` 写 1 至 16 项，例如 `[{"page":"threshold","claim":"boundary"}]`。指向新版章节和含 head 证据的结论，首个引用优先指向本次新证据。用一两句说清这次修订改变了哪项判断。
- 原位置内容已变化而重新核实后确需保留同一路径、同一行号时，在 `confirmed` 逐项说明，例如 `[{"ref":"new","reason":"比较符已变化，入口仍为该函数的第 8 至 10 行。"}]`。仅填写这些位置，每处一次。需要移动的引用必须重新定位。不要笼统确认。
## 前后变化

diff 的 before 和 after 用源码 ID。确有新增或删除时可以一侧为 null。图只在能够帮助定位执行阶段、分支或资源所有权时使用。节点引用结论 ID，before 对应 base，after 对应 head。比较图必须有两侧证据。单侧图 mode 选 head 或 base，另一侧填 null。节点按阅读顺序排列，pageId 可选。每图至多 12 个节点。边表示 call 调用、data 数据传递、order 先后顺序、owns 所有权，有条件的边要在结论里讲明条件。推断关系引用 inference。

```json
{
  "id":"flow","type":"graph","mode":"compare","title":"折扣计算发生在哪里",
  "nodes":[
    {"id":"order","label":"取得订单","before":"oldInput","after":"newInput"},
    {"id":"discount","label":"核对门槛","before":"oldRule","after":"newRule","pageId":"threshold"}
  ],
  "edges":[
    {"from":"order","to":"discount","side":"base","kind":"data","claim":"oldRule"},
    {"from":"order","to":"discount","side":"head","kind":"data","claim":"newRule"}
  ]
}
```

导读展开精读路线后显示首章或 overview 章中首张 head 或 compare 图的新版本。用节点的 `pageId` 指向相关章节，省略时定位到图所在章。精读会标出当前位置。章节可选填 `handoff`，最多 160 字，作为上一章末尾和本章开头的衔接提示。

## 推演和核查

trace 所有单元格写字符串，列数一致，setup 交代初始状态。test 写清断言和未验证的边界。check 写可动手复现的步骤。三者按需要选用。

「核查清单」收集所有 check。可给关键场景加 `review`，其中 `priority` 取 high 或 medium，`reason` 最多 160 字。评级场景优先，其余先列风险章节。此处的优先级独立于文件评级。

```json
[
  {"id":"cases","type":"trace","claim":"c3","setup":"不考虑运费和叠加优惠。","columns":["金额","旧版","新版"],"rows":[["99","否","否"],["100","否","是"]]},
  {"id":"tests","type":"test","refs":["test1"],"claim":"c4","limit":"用例没有覆盖先退款再结算。"},
  {"id":"manual","type":"check","claim":"c5","question":"满 100 元优惠的订单退款后还能打折吗？","action":"两笔 101 元的订单分别退 1 元和 2 元后结算。","expect":"按净额计算，100 元仍打折，99 元退出优惠分支。","review":{"priority":"high","reason":"按退款前的金额判断会让已低于门槛的订单继续享受优惠。"}}
]
```

## 提交概述和方案

下面是 `report` 中的字段。概述说清变化，方案说明做法，例子演示结果。需要人把关的条目只写取舍。没有取舍时用 `"decisions":[]`，不影响另写技术核查和证据缺口。

```json
{
  "lead": ["change"],
  "brief": {
    "plan": [{"label": "怎么算折扣", "claim": "rule"}],
    "example": {"input": "假设订单刚好满 100 元。", "claim": "orders"},
    "decisions": [{
      "question": "老订单退款时也按新门槛重算吗？",
      "claim": "refundImpact",
      "suggestion": "建议保留下单时的折扣，避免用户退款时意外少收钱。",
      "page": "refund"
    }]
  }
}
```

- 所有 `claim` 引用有依据的非 open 结论，单条最多 180 字。影响填在 claim，建议另写。首个 `lead` 仍遵守 260 字限制。
- `plan` 为 1 至 3 项，`label` 最多 24 字。`example.input` 最多 160 字。外部配套场景可用 `example.source` 写最多 100 字的文件名与位置，只写出处，不作为 Git 引用。
- `decisions` 为 0 至 3 项。每项的 `question` 最多 90 字，`suggestion` 最多 160 字，可用 `page` 指向已有精读章节。技术核查归入 `check`，不自动升级为产品取舍。

## 精读路线

`report.readingPath` 包含 1 至 6 步。每步 `pages` 填一组相邻章节的 ID，所有步骤展开后必须与 `report.pages` 的 ID 顺序完全一致。`bridge` 最多 160 字，导读和组内各章都会显示它。读者能从任意一步开始读，避免只写“接着看下一章”。只给阅读提示，关键判断及证据放在章节中。

以“100 元刚好可以打折”为例，若还有退款和结算章节，可以这样串联。

```json
[
  {"pages":["threshold"],"bridge":"从一笔正好 100 元的订单开始，先看哪一个条件决定它能否打折。"},
  {"pages":["refund","settlement"],"bridge":"订单原本够 100 元，现在退掉 1 元。沿着退款后的金额追到结算，看看打折时用的是哪一个数。"},
  {"pages":["tests"],"bridge":"知道结算读哪个金额后，用 99、100、101 元复核边界，再看测试有没有覆盖先退款后结算。"}
]
```
