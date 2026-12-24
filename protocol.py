"""One source of truth for the exportable JSON Schema and the small validator."""
import re

from repository import ReviewError


def prose():
    # The document size is bounded by report.read_bytes. Body text may span paragraphs.
    return dict(type="string", minLength=1)


def text(limit=2000):
    return dict(prose(), maxLength=limit)


def one(*values):
    return {"enum": list(values)}


def obj(**fields):
    return dict(type="object", properties={k.rstrip("?"): v for k, v in fields.items()},
                required=[k for k in fields if not k.endswith("?")], additionalProperties=False)


def many(item, minimum=1, maximum=256):
    return dict(type="array", items=item, minItems=minimum, maxItems=maximum)


def nullable(schema):
    return dict(anyOf=[schema, dict(type="null")])


ID = dict(type="string", pattern=r"^[A-Za-z0-9_-]{1,64}$")
SHA = dict(type="string", pattern=r"^(?:[0-9a-f]{40}|[0-9a-f]{64})$")
SIDE = one("base", "head")
TABLE = obj(columns=many(text(160)), rows=many(many(prose())))
FLOW_NODE = dict(label=text(160), **{"detail?": prose()})
FLOW = many(obj(**FLOW_NODE, **{"branches?": many(obj(**FLOW_NODE), 2)}), 2)
LINKS = many(obj(claim=ID, label=text(160)))
RELATED = many(obj(ref=ID, why=prose()))
# A figure shares the claim's evidence, version and selection anchor.
CLAIM = obj(id=ID, kind=one("fact", "derivation", "inference", "open"),
            text=prose(), refs=many(ID, 0, 32), **{"materials?": many(text(700)),
            "table?": TABLE, "flow?": FLOW, "appendices?": many(ID),
            "links?": LINKS, "related?": RELATED,
            "searches?": many(obj(scope=prose(), query=prose(), result=prose()))})
APPENDIX = obj(id=ID, category=text(80), title=text(160), claims=many(ID))
SOURCE = obj(id=ID, side=SIDE, path=text(700),
             lines=many(dict(type="integer", minimum=1), 2, 2),
             **{"kind?": one("source", "test", "doc", "config"), "blob?": SHA,
                "changes?": many(ID, 0)})
NODE = obj(id=ID, label=text(70), before=nullable(ID), after=nullable(ID), **{"pageId?": ID})
EDGE = obj(**{"from": ID}, to=ID, side=SIDE, kind=one("call", "data", "order", "owns"), claim=ID)
BLOCKS = {
    "explain": dict(items=many(ID)),
    "aside": dict(title=text(120), items=many(ID)),
    "code": dict(ref=ID, focus=text()),
    "diff": dict(before=nullable(ID), after=nullable(ID), claim=ID),
    "related": dict(items=many(obj(ref=ID, label=text(100), focus=text()), 1, 24)),
    "trace": dict(setup=text(), columns=many(text(80), 1, 12),
                  rows=many(many(text(500), 1, 12), 1, 60), claim=ID),
    "check": dict(question=text(), action=text(), expect=text(), claim=ID,
                  **{"review?": obj(priority=one("high", "medium"), reason=text(160))}),
    "test": dict(refs=many(ID), limit=text(), claim=ID),
    "graph": dict(mode=one("base", "head", "compare"), nodes=many(NODE, 1, 12),
                  edges=many(EDGE, 0, 50)),
}
SHAPES = [obj(id=ID, type=one(name), **fields,
              **({} if "title" in fields else {"title?": text(160)}))
          for name, fields in BLOCKS.items()]
BACKGROUND = obj(scenario=prose(), **{"scope?": text(160)})
TERM = obj(term=text(48), definition=prose(),
           **{"example?": prose(), "aliases?": many(text(48), 1, 5), "appendix?": ID})
DESIGN = obj(problem=text(200), decision=ID, counterexample=ID, tradeoff=ID, **{"check?": ID})
CONTEXT = obj(role=text(120), audience=text(120), **{"skipTo?": ID})
PRIMER = obj(title=text(90), steps=many(obj(label=text(40), action=text(110)), 2, 5),
             example=text(200), claim=ID)
COUNT = dict(type="integer", minimum=0)
REVISION = obj(head=SHA, name=dict(type="string", pattern=r"^[A-Za-z0-9][A-Za-z0-9_-]{0,59}$"),
               version=dict(type="string", pattern=r"^[a-f0-9]{64}$"), files=COUNT, affected=COUNT,
               updates=many(obj(page=ID, claim=ID), 1, 16),
               **{"confirmed?": many(obj(ref=ID, reason=text(180)), 1, 800)})
PAGE = obj(id=ID, title=text(100), question=text(350),
           kind=one("overview", "architecture", "guide", "risk", "detail"),
           blocks=many(dict(anyOf=SHAPES), 1, 8), **{"handoff?": text(160), "design?": DESIGN,
                                                    "context?": CONTEXT, "primer?": PRIMER})
FILE_REVIEW = obj(path=text(700), **{"description?": prose(), "appendices?": many(ID), "links?": LINKS,
                  "priority?": one("high", "medium", "low"), "reason?": prose()})
OVERVIEW = obj(background=ID, knowledge=many(ID, 0), interfaces=ID, impact=ID, **{"verification?": ID})
READING_STEP = obj(pages=many(ID, 1, 80), bridge=text(160))
EXAMPLE = obj(input=prose(), claim=ID, **{"label?": text(160), "source?": text(700)})
FOCUS = obj(title=text(160), claim=ID, **{"suggestion?": prose(), "decision?": prose()})
BRIEF = obj(
    plan=many(obj(label=text(160), claim=ID), 0),
    **{"decisions?": many(obj(question=prose(), claim=ID, suggestion=prose(), **{"page?": ID}), 0),
       "focus?": many(FOCUS, 0)},
    **{"examples?": many(EXAMPLE, 0), "example?": EXAMPLE})
# Keep the old single example readable without changing published report bytes or draft structure.
BRIEF["oneOf"] = [{"required": ["examples"]}, {"required": ["example"]}]
BRIEF["allOf"] = [{"oneOf": [{"required": ["decisions"]}, {"required": ["focus"]}]}]
REPORT_STYLES = ("通俗直白", "专业简洁", "严谨学术")
COMMIT_TAGS = ("功能", "重构", "性能", "修复", "防护", "测试", "诊断", "工程")
COMMIT_PRIORITIES = {"high": "重点阅读", "medium": "一般阅读", "low": "快速浏览"}
CARD_LINE = dict(text(320), pattern=r"^[^\r\n]+$")
COMMIT_CARD = obj(summary=CARD_LINE, tag=one(*COMMIT_TAGS), priority=one(*COMMIT_PRIORITIES), reason=CARD_LINE)
SECTION = obj(title=text(160), claims=many(ID), **{"highlight?": dict(type="boolean"),
              "suggestion?": prose(), "decision?": prose()})
REPORT = obj(type=one("report"), title=text(160), lead=many(ID, 1, 10),
             **{"commitCard?": COMMIT_CARD},
             **{"sections?": many(SECTION, 0),
                "secondaryTags?": dict(many(one(*COMMIT_TAGS), 0, len(COMMIT_TAGS)-1), uniqueItems=True)},
             **{"generation?": obj(prompt=SHA, model=text(128))},
             claims=many(CLAIM, 1, 640), pages=many(PAGE, 0, 80),
             **{"style?": one(*REPORT_STYLES), "background?": BACKGROUND, "glossary?": many(TERM, 1, 80), "revision?": REVISION},
             **{"fileReviews?": many(FILE_REVIEW, 0, 5000), "readingPath?": many(READING_STEP, 1, 6),
                "brief?": BRIEF, "overview?": OVERVIEW, "appendices?": many(APPENDIX, 0)},
             gaps=many(obj(target=ID, reason=prose(), next=prose()), 0))
SCHEMA = obj(schemaVersion=one("1.0"),
             snapshot=obj(head=SHA, base=nullable(SHA),
                          **{"id?": text(), "repoId?": text(), "compareMode?": one("commit", "range")}),
             sources=many(SOURCE, 1, 800), report=REPORT, **{"changes?": many({"type":"object"}, 0, 5000)})


def brief_examples(brief):
    return brief["examples"] if "examples" in brief else [brief["example"]]


def require(ok, message):
    if not ok:
        raise ReviewError(message)


def shape(value, spec, path="$"):
    """Only the JSON Schema keywords used above, with errors local to the failed block."""
    if "anyOf" in spec:
        if spec["anyOf"] is SHAPES:
            kind = value.get("type") if isinstance(value, dict) else None
            require(isinstance(kind, str) and kind in BLOCKS, f"{path}.type 不支持该组件。")
            return shape(value, SHAPES[list(BLOCKS).index(kind)], path)
        if value is not None:
            shape(value, spec["anyOf"][0], path)
        return
    if "enum" in spec:
        require(value in spec["enum"], f"{path} 应为 {' / '.join(spec['enum'])}。")
        return
    kind = spec["type"]
    types = dict(object=dict, array=list, string=str, integer=int, boolean=bool)
    require(type(value) is types[kind], f"{path} 需要 {kind}。")
    if kind == "object" and "properties" in spec:
        for key in spec["required"]:
            require(key in value, f"{path} 缺少 {key}。")
        for group in ([spec] if "oneOf" in spec else []) + spec.get("allOf", []):
            keys = [option["required"][0] for option in group["oneOf"]]
            require(sum(key in value for key in keys) == 1,
                    f"{path} 需要且只能使用 {' 或 '.join(keys)} 之一。")
        for key, item in value.items():
            require(key in spec["properties"], f"{path} 不支持字段 {key[:80]}。")
            shape(item, spec["properties"][key], f"{path}.{key}")
    elif kind == "array":
        lo, hi = spec["minItems"], spec["maxItems"]
        require(lo <= len(value) <= hi, f"{path} 元素数量应为 {lo} 至 {hi}。")
        for index, element in enumerate(value):
            shape(element, spec["items"], f"{path}[{index}]")
        if spec.get("uniqueItems"):
            require(len(set(value)) == len(value), f"{path} 存在重复项。")
    elif kind == "string":
        require(value.strip() and "\0" not in value and
                ("maxLength" not in spec or len(value) <= spec["maxLength"]),
                f"{path} 为空或超出长度限制。")
        if "pattern" in spec:
            require(re.fullmatch(spec["pattern"], value), f"{path} 格式不正确。")
    elif kind == "integer":
        require(value >= spec["minimum"], f"{path} 不能小于 {spec['minimum']}。")


def indexed(items, label):
    lookup = {item["id"]: item for item in items}
    require(len(items) == len(lookup), f"{label} 中存在重复 ID。")
    return lookup


def require_file_priorities(reviews, paths):
    """Complete reports cover the Git inventory. Older reports can still be read."""
    missing = set(paths) - {item["path"] for item in reviews if item.get("priority")}
    require(not missing, "以下文件缺少阅读优先级 priority 和理由 reason " + "、".join(sorted(missing)[:8]))


def summary_claims(report):
    if "sections" in report:
        yield from report["lead"]
        for section in report["sections"]:
            yield from section["claims"]
        return
    overview, brief = report.get("overview"), report.get("brief")
    if overview:
        yield report["lead"][0]
        yield overview["background"]
        yield from overview["knowledge"]
        for field in ("interfaces", "impact", "verification"):
            if field in overview:
                yield overview[field]
    else:
        yield from report["lead"]
    if brief:
        for row in [*brief["plan"], *brief_examples(brief), *brief.get("focus", []), *brief.get("decisions", [])]:
            yield row["claim"]


def validate(data):
    shape(data, SCHEMA)
    report = data["report"]
    terms = set()
    for entry in report.get("glossary", []):
        for word in [entry["term"], *entry.get("aliases", [])]:
            require(word == word.strip() and not any(ch in word for ch in "\n\r"),
                    "glossary 词条不能换行或含首尾空格。")
            require(word not in terms, f"glossary 术语或别名重复：{word}")
            terms.add(word)
    paths = [item["path"] for item in report.get("fileReviews", [])]
    require(len(paths) == len(set(paths)), "fileReviews 中有重复的文件路径。")
    overview = report.get("overview")
    flexible = "sections" in report
    require(flexible or overview or report["pages"], "缺少摘要 sections 或旧版 overview。")
    if flexible:
        require(not {"overview", "brief", "background"}.intersection(report),
                "sections 不能与旧版 overview、brief、background 混用，请将有效内容迁入新摘要。")
        require("fileReviews" in report and len(report["lead"]) == 1, "sections 需要 fileReviews 和单条 lead。")
        if data["snapshot"].get("compareMode") == "range":
            require("commitCard" not in report, "区间报告不能给末次提交填写 commitCard。")
        else:
            require("commitCard" in report, "单提交新版摘要需要 commitCard。")
    if "secondaryTags" in report:
        require(flexible and "commitCard" in report, "secondaryTags 仅用于新版单提交报告。")
        require(report["commitCard"]["tag"] not in report["secondaryTags"], "secondaryTags 不能重复主标签。")
    if overview:
        require("brief" in report and "fileReviews" in report, "overview 需要 brief 和 fileReviews。")
    for item in report.get("fileReviews", []):
        require(("priority" in item) == ("reason" in item), "文件评级和理由必须同时提供。")
        require("description" in item or (not flexible and not overview and "reason" in item),
                f"fileReviews 缺少修改说明 description，文件 {item['path']}。")
    blocks = [b for page in report["pages"] for b in page["blocks"]]
    sources = indexed(data["sources"], "sources")
    claims = indexed(report["claims"], "claims")
    pages = indexed(report["pages"], "pages")
    if "readingPath" in report:
        route = [pid for step in report["readingPath"] for pid in step["pages"]]
        require(route == list(pages), "readingPath 要按精读顺序覆盖全部章节，每章恰好出现一次。")
    if flexible or "readingPath" in report or "brief" in report:
        intro = claims.get(report["lead"][0])
        require(intro and intro["kind"] != "open", "lead 首项应引用有依据的提交概述。")
    targets = {"root", *pages, *claims, *indexed(blocks, "blocks")}
    require(len(targets) == 1 + len(pages) + len(claims) + len(blocks),
            "章节、结论、内容块不可共用 ID 或使用 root。")
    gaps = {item["target"] for item in report["gaps"]}
    require(gaps <= targets, "gaps.target 引用了不存在的对象。")

    def source(ref, owner, side=None):
        require(ref in sources, f"{owner} 的源码引用 {ref} 不存在。")
        require(not side or sources[ref]["side"] == side, f"{owner} 的 {ref} 必须来自 {side}。")

    def claim(ref, owner, side=None):
        require(ref in claims, f"{owner} 引用了不存在的结论 {ref}。")
        if side:
            require(any(sources[s]["side"] == side for s in claims[ref]["refs"]),
                    f"{owner} 的结论 {ref} 缺少 {side} 版本的源码。")

    for cid, c in claims.items():
        for ref in c["refs"]:
            source(ref, cid)
        related = [item["ref"] for item in c.get("related", [])]
        require(len(set(related)) == len(related) and set(related) <= set(c["refs"]),
                f"{cid}.related 必须使用本结论的 refs 且不能重复。")
        if "table" in c:
            table = c["table"]
            require(all(len(row) == len(table["columns"]) for row in table["rows"]),
                    f"{cid}.table 每行需要与表头列数一致。")
        if "table" in c or "flow" in c:
            require(c["refs"], f"{cid} 的图表需要引用依据。")
        if c["kind"] == "open":
            require(cid in gaps, f"{cid} 待确认，须添加对应 gap。")
        else:
            require(c["refs"], f"{cid} 没有引用依据。")
    appendices = indexed(report.get("appendices", []), "appendices")
    for aid, appendix in appendices.items():
        refs = appendix["claims"]
        require(len(set(refs)) == len(refs), f"附录 {aid} 中存在重复结论。")
        for ref in refs:
            claim(ref, f"附录 {aid}")
    for entry in report.get("glossary", []):
        if "appendix" in entry:
            require(entry["appendix"] in appendices, f"术语 {entry['term']} 引用了不存在的附录。")
    for owner in [*claims.values(), *report.get("fileReviews", [])]:
        links = owner.get("appendices", [])
        require(len(set(links)) == len(links), "appendices 存在重复跳转。")
        for aid in links:
            require(aid in appendices, f"引用了不存在的附录 {aid}。")
    for ref in report["lead"]:
        claim(ref, "lead")
    for section in report.get("sections", []):
        for ref in section["claims"]:
            claim(ref, "sections")
            require(claims[ref]["kind"] != "open", f"sections 引用的 {ref} 需有依据。")
        require("decision" not in section or "suggestion" in section, "sections 提出取舍时需要给出建议和代价。")
    if overview:
        require("verification" in overview or "focus" in report["brief"], "旧版 overview 需要 verification。")
        for ref in [overview["background"], *overview["knowledge"], overview["interfaces"], overview["impact"]]:
            claim(ref, "overview")
        if "verification" in overview:
            claim(overview["verification"], "overview")
    if "brief" in report:
        brief = report["brief"]
        for item in [*brief["plan"], *brief_examples(brief), *brief.get("decisions", []), *brief.get("focus", [])]:
            ref = item["claim"]
            claim(ref, "brief")
            require(claims[ref]["kind"] != "open", f"brief 引用的 {ref} 需有依据。")
            require("page" not in item or item["page"] in pages, "brief 的查证入口应指向现有章节。")
        for item in brief.get("focus", []):
            require("decision" not in item or "suggestion" in item, "brief.focus 提出取舍时需要给出建议和代价。")
    visible = list(summary_claims(report))
    if "focus" in report.get("brief", {}):
        require(overview and len(report["lead"]) == 1, "brief.focus 需要 overview 和单条 lead。")
    if flexible or "focus" in report.get("brief", {}):
        homes = visible + [cid for a in appendices.values() for cid in a["claims"]]
        require(len(homes) == len(set(homes)), "每个结论只展开一次，其他位置请使用 links 或 appendices。")
    for owner in [*claims.values(), *report.get("fileReviews", [])]:
        targets = [link["claim"] for link in owner.get("links", [])]
        require(len(set(targets)) == len(targets) and owner.get("id") not in targets
                and all(visible.count(cid) == 1 for cid in targets), "links 只能跳到唯一的其他正文结论，不能重复。")
    if "background" in report:
        require(claims[report["lead"][0]]["kind"] != "open", "背景后应给出有依据的概述。")
    if "revision" in report:
        rev = report["revision"]
        require(rev["head"] != data["snapshot"]["head"], "继承来源不能是当前提交。")
        for update in rev["updates"]:
            require(update["page"] in pages or ((flexible or overview) and update["page"] == "summary"),
                    "revision.updates 应指向本版章节或新版摘要 summary。")
            claim(update["claim"], "revision.updates", "head")
            if flexible and update["page"] == "summary":
                require(update["claim"] in visible, "revision.updates 的 summary 结论必须出现在正文。")
        for item in rev.get("confirmed", []):
            source(item["ref"], "revision.confirmed")
    checks = {block["id"] for block in blocks if block["type"] == "check"}
    for page in pages.values():
        skip = page.get("context", {}).get("skipTo")
        if skip:
            require(skip in pages and skip != page["id"], "context.skipTo 需要指向其他章节。")
        if "primer" in page:
            ref = page["primer"]["claim"]
            claim(ref, "primer")
            require(claims[ref]["kind"] != "open", "primer 需要有依据的结论。")
        if "design" not in page:
            continue
        design = page["design"]
        for field in ("decision", "counterexample", "tradeoff"):
            ref = design[field]
            claim(ref, f"{page['id']}.design.{field}")
            require(claims[ref]["kind"] != "open", f"design.{field} 需要依据，未知项请列入 gaps。")
        require(claims[design["decision"]]["kind"] == "fact", "design.decision 需要源码事实。")
        require("check" not in design or design["check"] in checks, "design.check 应指向核查场景。")
    for block in blocks:
        key, kind = block["id"], block["type"]
        if "claim" in block:
            claim(block["claim"], key)
        if kind in ("explain", "aside"):
            for ref in block["items"]:
                claim(ref, key)
        elif kind == "code":
            source(block["ref"], key)
        elif kind == "test":
            for ref in block["refs"]:
                source(ref, key)
                require(sources[ref].get("kind") == "test", f"{key} 的 {ref} 需要标为 test。")
        elif kind == "related":
            for item in block["items"]:
                source(item["ref"], key)
        elif kind == "diff":
            require(block["before"] or block["after"], f"{key} 没有对照内容。")
            for field, side in (("before", "base"), ("after", "head")):
                if block[field]:
                    source(block[field], key, side)
        elif kind == "trace":
            require(all(len(row) == len(block["columns"]) for row in block["rows"]),
                    f"{key} 行列数量不一致。")
        elif kind == "graph":
            nodes = indexed(block["nodes"], key)
            sides = set()
            for n in nodes.values():
                require(n["before"] or n["after"], f"{key} 节点缺少结论。")
                require("pageId" not in n or n["pageId"] in pages, f"{key} 引用了不存在的章节。")
                for field, side in (("before", "base"), ("after", "head")):
                    if n[field]:
                        sides.add(side)
                        claim(n[field], key, side)
            require(sides == ({"base", "head"} if block["mode"] == "compare" else {block["mode"]}),
                    f"{key} 图的版本与 mode 不匹配。")
            for edge in block["edges"]:
                side = edge["side"]
                for ref in (edge["from"], edge["to"]):
                    require(ref in nodes and nodes[ref]["before" if side == "base" else "after"],
                            f"{key} 在 {side} 缺少节点 {ref}。")
                claim(edge["claim"], key, side)
