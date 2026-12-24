"""Short, commit-scoped reading notes. Manual overrides never change an Agent report."""
import argparse
import json
from pathlib import Path
import tempfile
import threading

import report
from protocol import COMMIT_CARD, COMMIT_PRIORITIES, COMMIT_TAGS, require, shape
from repository import PAGE, ReviewError, repository, resolve


LOCK = threading.Lock()
OVERRIDES = {**COMMIT_CARD, "required": []}


def config():
    return dict(tags=COMMIT_TAGS, priorities=COMMIT_PRIORITIES, cli=str(Path(__file__).resolve()), pageSize=PAGE)


def read(path, spec):
    if not path.is_file():
        return {}
    require(path.resolve() == path, "提交标注文件不能是链接。")
    value = json.loads(report.read_bytes(path))
    shape(value, spec, "标注")
    return value


def write(path, value):
    require(path.resolve() == path, "提交标注文件不能是链接。")
    if not value:
        path.unlink(missing_ok=True)
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as pending:
        temp = Path(pending.name)
        pending.write(json.dumps(value, ensure_ascii=False, indent=2).encode())
    try:
        temp.replace(path)
    finally:
        temp.unlink(missing_ok=True)


def automatic(directory, entries):
    # Use one stable source across report switches. A range ending here is not
    # evidence of what happened in this single commit.
    fallback = {}
    for entry in sorted(entries, key=lambda e: int(e["stamp"].split("-")[0]), reverse=True):
        metadata = report.report_metadata(directory / (entry["name"]+".json"), entry["stamp"])
        if metadata is None:
            continue
        _, card, title = metadata
        if card:
            return card, "报告 · " + (entry["label"] or entry["name"])
        if title and not fallback:
            fallback = {"summary": title}
    quick = read(directory / ".agent-card", COMMIT_CARD)
    if quick:
        return quick, "Agent 标注"
    return fallback, "旧报告标题" if fallback else ""


def get(root, sha, listing=None):
    try:
        directory = Path(listing["directory"]) if listing else report.folder(root, sha)
        if not directory.is_dir():
            return {}
        entries = (listing or report.listing(root, sha))["entries"]
        auto, source = automatic(directory, entries)
        manual = read(directory / ".manual-card", OVERRIDES)
        return dict(auto=auto, manual=manual, source=source) if auto or manual else {}
    except (ReviewError, OSError, ValueError, RecursionError):
        # Do not break repository browsing if a local sidecar is unreadable.
        return {"error": "无法读取本机标注，请检查该提交的标注文件。"}


def edit(path, sha, manual, previous):
    root = repository(path)
    require(resolve(root, sha) == sha, "请使用完整提交 SHA。")
    shape(manual, OVERRIDES, "人工标注")
    with LOCK:
        current = get(root, sha)
        require(not current.get("error"), "标注文件异常，未覆盖。")
        require(current == previous, "标注已变化，请重新打开编辑框。")
        write(report.folder(root, sha) / ".manual-card", manual)
        return get(root, sha)


def annotate(root, sha, card):
    require(resolve(root, sha) == sha, "请使用完整提交 SHA。")
    shape(card, COMMIT_CARD, "提交标注")
    write(report.folder(root, sha) / ".agent-card", card)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description="仅保存一条提交的 Agent 标注，不改写报告或人工标注")
    for name in ("repo", "head", "summary", "tag", "priority", "reason"):
        cli.add_argument("--"+name, required=True)
    args = cli.parse_args()
    try:
        annotate(repository(args.repo), args.head, {k: getattr(args, k) for k in COMMIT_CARD["required"]})
        print("已标注", args.head[:10])
    except (ReviewError, OSError) as exc:
        cli.error(str(exc))
