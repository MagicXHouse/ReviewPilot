"""Read ReviewPilot's own prompt history as text. Never check out or execute old code."""
from difflib import SequenceMatcher
from functools import lru_cache
import io
import json
import re
from datetime import datetime

import report
from protocol import COMMIT_TAGS, require
from repository import ReviewError, git

TASKS = "web/tasks.json"
GUIDE = "skills/reviewpilot/"
CORE_DOCS = ("SKILL.md", "references/components.md", "references/minimal.json")
ANGLES = {f"references/angles/{tag}.md": tag for tag in COMMIT_TAGS}
DOCS = (*CORE_DOCS, *ANGLES)
FILES = (TASKS, *(GUIDE + name for name in DOCS))
TITLES = {
    "create.routing": "按标签选择讲解重点", "tagHints": "已有标注与自动分类",
    **{path: f"{tag}类讲解" for path, tag in ANGLES.items()},
    "create.card": "提交说明与阅读优先级", "tagging": "独立标注提交",
    "create.reader": "讲解方式", "create.brief": "方案与场景", "create.action": "生成任务",
    "create.detail": "精读说明", "create.priorities": "阅读优先级", "clarity": "表述要求",
    "create.materialPolicy": "辅助资料", "create.withMaterials": "使用资料",
    "preferences": "阅读偏好", "inline": "早期页面的写作要求", "SKILL.md": "作者指南",
    "references/components.md": "组件说明", "references/minimal.json": "报告示例",
    "create.allocate": "报告命名", "create.label": "任务名称", "upgrade": "更新报告与疑问写回",
    "inherit": "继承旧报告", "answer": "回答疑问", "history": "分析历史问题",
    "polish": "润色", "rate": "优先级", "files": "更新文件说明", "optimization": "优化提示词",
    "audit": "核查清单", "summary": "摘要", "correct": "修正报告", "source": "选区解答",
    "independent": "独立评审", "plain": "换个例子", "graph": "补流程图", "boundary": "推演边界",
}


def catalogue(state):
    # Limit the Git query to the tool checkout. A user's target repository may itself
    # have a web/tasks.json or an entirely unrelated history.
    versions = []
    warning = ""
    try:
        if not (report.HOME / ".git").exists():
            raise ReviewError("此 ReviewPilot 安装没有 Git 记录。")
        log = git(report.HOME, "log", "--first-parent", "--format=%H%x09%cs%x09%s",
                  "--no-show-signature", "HEAD", "--", *FILES)
        for line in log.splitlines():
            sha, date, title = line.split("\t", 2)
            versions.append(dict(id=sha, label=sha[:8], date=date, title=title))
    except ReviewError as exc:
        warning = f"无法读取 ReviewPilot 的 Git 版本。{exc}"
    local = [dict(id="current", label="当前生效", date="", title="本仓库当前使用的写作规则")]
    for index, version in enumerate(state["versions"]):
        date = datetime.fromtimestamp(version["created"]).strftime("%Y-%m-%d %H:%M")
        local.append(dict(id=f"local:{index}", label=f"本地 #{len(state['versions'])-index}",
                          date=date, title="切换前保存的写作规则，搭配当前作者指南"))
    return dict(git=versions, local=local, warning=warning)


@lru_cache(maxsize=48)
def git_files(home, sha):
    # Only reached for full object ids from catalogue(). Fetch all files in one process.
    files = {}
    paths = (*FILES, "web/reader.js")
    response = io.BytesIO(report.batch(home, "--batch", [sha + ":" + p for p in paths]))
    for path in paths:
        header = response.readline().split()
        if header and header[-1] == b"missing":
            continue
        require(len(header) == 3 and header[1] == b"blob", "无法读取指定版本的提示词。")
        raw = response.read(int(header[2]))
        require(response.read(1) == b"\n", "历史提示词内容不完整。")
        files[path] = raw.decode("utf-8-sig").replace("\r\n", "\n")
    # Two generation rules used to be hard-coded in the reader, alongside unrelated JS.
    reader = files.pop("web/reader.js", "")
    files["inline"] = "\n".join(re.findall(
        r'instruction\.push\("((?:同一份 JSON 中，report\.lead|按作者指南写整体流程)[^"\n]+)"\)', reader))
    return files


def load(meta, state, current):
    key = meta["id"]
    if key == "current" or key.startswith("local:"):
        files = {p: (report.HOME / p).read_text(encoding="utf-8-sig") for p in FILES}
        reader = current["reader"] if key == "current" else state["versions"][int(key[6:])]["reader"]
    else:
        files = git_files(report.HOME, key)
        reader = None
    try:
        tasks = json.loads(files[TASKS])
        create = tasks["create"]
        if reader is not None:
            create["reader"] = reader
        docs = {name: files[GUIDE + name] for name in CORE_DOCS}
        docs.update({name: files[GUIDE + name] for name in ANGLES if GUIDE + name in files})
        sample = json.loads(docs["references/minimal.json"])["report"]
        if "sections" in sample:
            require(ANGLES.keys() <= docs.keys(), "该版本的标签专项指南不完整。")
            layout = "sections"
        elif "focus" in sample.get("brief", {}):
            layout = "focus"
        elif "overview" in sample:
            layout = "summary"
        else:
            layout = "chapters"
        parts = [create["action"], tasks.get("clarity"), create.get("routing"), create.get("reader"), files.get("inline"),
                 create.get("brief"), create.get("detail"), create.get("card"), create.get("priorities")]
        require(all(isinstance(s, str) for s in parts if s), "历史写作提示词格式不兼容。")
        return dict(meta=meta, tasks=tasks, docs=docs, layout=layout, inline=files.get("inline", ""),
                    writing="\n\n".join(filter(None, parts)))
    except (KeyError, ValueError, TypeError, AttributeError) as exc:
        raise ReviewError(f"{meta['label']} 缺少可用的生成模板或指南，无法还原。") from exc


def pair(data, state, current, *, first=False):
    options = catalogue(state)
    lookup = {item["id"]: item for group in ("git", "local") for item in options[group]}
    require(isinstance(data, dict) and set(data) == {"A", "B"} and
            all(isinstance(v, str) and (v in lookup or (k == "A" and first and not v))
                for k, v in data.items()), "请选择列表中的两个提示词版本。")
    require(data["A"] != data["B"], "请选择不同的提示词版本。")
    return {k: load(lookup[v], state, current) if v else None for k, v in data.items()}


def sections(version):
    if not version:
        return {}
    tasks = version["tasks"]
    items = {"create." + k: v for k, v in tasks["create"].items()}
    items.update({k: v for k, v in tasks.items() if k != "create"})
    if version["inline"]:
        items["inline"] = version["inline"]
    items.update(version["docs"])
    items["references/minimal.json"] = json.loads(items["references/minimal.json"])
    result = {}
    for key, value in items.items():
        if not isinstance(value, str):
            value = json.dumps(value, ensure_ascii=False, indent=2, sort_keys=True)
        elif key not in DOCS:
            value = re.sub(r"(?<=[。！？])(?=[^\n])", "\n", value)
        result[key] = value.splitlines()
    return result


def compare(versions):
    before, after = (sections(versions[k]) for k in ("A", "B"))
    changes = []
    for key in dict.fromkeys([*TITLES, *after, *before]):
        old, new = before.get(key, []), after.get(key, [])
        if old == new:
            continue
        edits = [dict(old=old[i:j], new=new[k:l]) for op, i, j, k, l in
                 SequenceMatcher(None, old, new, autojunk=False).get_opcodes() if op != "equal"]
        changes.append(dict(key=key, title=TITLES.get(key, key), edits=edits))
    a, b = versions["A"], versions["B"]
    comparable = bool(a and any(a[k] != b[k] for k in ("writing", "docs")))
    return dict(changes=changes, comparable=comparable,
                versions={k: dict(meta=v["meta"], writing=v["writing"], layout=v["layout"], docs=v["docs"])
                          for k, v in versions.items() if v})
