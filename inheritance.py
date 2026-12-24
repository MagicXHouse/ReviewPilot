"""Compare one local report with a rewritten commit and publish a separate edition."""
import argparse
from contextlib import suppress
import hashlib
import json
import os
from pathlib import Path
import re
import tempfile

import report
from protocol import require
from repository import ReviewError, changes, git, patch_parts, repository, resolve


def metadata(root, head):
    parents, subject = git(root, "show", "-s", "--no-show-signature", "--format=%P%x00%s",
                           head, "--").rstrip("\n").split("\0", 1)
    return (parents.split() or [None])[0], subject


def candidates(path, sha, previous=""):
    """Suggest, never select automatically. A SHA entered explicitly can have a new title/base."""
    root = repository(path)
    head = resolve(root, sha)
    base, title = metadata(root, head)
    store = report.folder(root, head).parent
    if previous:
        heads = [resolve(root, previous)]
        require(heads[0] != head, "请选择其他提交作为来源。")
    else:
        folders = [f for f in store.glob("*") if re.fullmatch(r"[0-9a-f]{40}|[0-9a-f]{64}", f.name)
                   and f.name != head and f.resolve() == f and f.is_dir()]
        heads = [f.name for f in sorted(folders, key=lambda d: d.stat().st_mtime_ns, reverse=True)[:50]]
    items = []
    current = None
    for old in heads:
        try:
            entries = report.listing(root, old)["entries"]
            if not entries:
                continue
            parent, subject = metadata(root, old)
            reason = "指定的提交"
            if not previous:
                if title and title == subject:
                    reason = "提交标题相同"
                elif base == parent:
                    if current is None:
                        current = {c["path"] for c in changes(root, head, base)}
                    prior = {c["path"] for c in changes(root, old, parent)}
                    if not current or 2 * len(prior & current) < len(prior | current):
                        continue
                    reason = "父提交相同，改动文件重合"
                else:
                    continue
            for entry in sorted(entries, key=lambda e: int(e["stamp"].split("-")[0]), reverse=True):
                items.append(dict(head=old, **entry, title=subject[:180], reason=reason,
                                  sameBase=parent == base))
        except (ReviewError, OSError, ValueError):
            if previous:
                raise
            # Unreachable commits can be pruned independently of the local reports.
    return dict(items=items, cli=str(Path(__file__).resolve()))


def selected_lines(snippets, ref):
    snippet = snippets.get(ref["id"])
    if not snippet:
        return None
    start, end = ref["lines"]
    return snippet["lines"][start-snippet["start"]:end-snippet["start"]+1]


def compare(root, head, previous, name, expected=None):
    require(head != previous, "继承需要两个不同的提交。")
    target = report.location(root, previous, name)
    raw = report.read_bytes(target)
    version = hashlib.sha256(raw).hexdigest()
    require(not expected or version == expected, "旧报告已变化，请重新选择来源。")
    old = report.verify_report(root, previous, raw)
    require(old["snapshot"].get("compareMode", "commit") == "commit", "仅支持单提交报告，区间报告请单独评审。")
    base, _ = metadata(root, head)
    snapshot = dict(head=head, base=base, compareMode="commit")
    refs = [{k: v for k, v in s.items() if k != "blob"} for s in old["sources"]]
    snippets = report.excerpts(root, dict(snapshot=snapshot, sources=refs), comparing=True)
    affected = [r["id"] for r in refs
                if selected_lines(old["snippets"], r) != selected_lines(snippets, r)]
    touched = set(affected)
    claims = [c["id"] for c in old["report"]["claims"] if touched.intersection(c["refs"])]
    delta = patch_parts(root, head, [previous], False)
    origin = dict(head=previous, name=name, version=version, files=delta["total"], affected=len(affected))
    info = dict(origin=origin, snapshot=snapshot, oldBase=old["snapshot"]["base"],
                title=old["report"]["title"], affected=affected, claims=claims, delta=delta)
    return info, old


def inspect_source(path, sha, previous, name):
    root = repository(path)
    return compare(root, resolve(root, sha), resolve(root, previous), name)[0]


def prepare(target, info, old):
    # Keeping only verified, unchanged excerpts prevents accidental SHA-only migrations.
    touched = set(info["affected"])
    refs = [dict(s) for s in old["sources"] if s["id"] not in touched]
    for ref in refs:
        ref.pop("blob", None)
        ref.pop("changes", None)
    body = dict(old["report"], revision=dict(info["origin"], updates=[]))
    draft = dict(schemaVersion="1.0", snapshot=info["snapshot"], sources=refs, report=body)
    target.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=target.parent, delete=False,
                                     prefix=f".{target.stem}.", suffix=".inherit") as fp:
        json.dump(draft, fp, ensure_ascii=False, indent=2)
    return Path(fp.name)


def publish(target, draft, root, info, old, *, require_card=False, require_sections=False):
    draft = Path(draft).absolute()
    require(draft.parent == target.parent and draft.resolve() == draft and draft.is_file()
            and re.fullmatch(rf"\.{re.escape(target.stem)}\.[\w-]+\.inherit", draft.name),
            "请选择本次继承生成的草稿。")
    raw = report.read_bytes(draft)
    data = report.verify_report(root, info["snapshot"]["head"], raw, require_priorities=True,
                                require_card=require_card or "commitCard" in old["report"],
                                require_sections=require_sections or "sections" in old["report"])
    require(data["snapshot"] == info["snapshot"], "草稿的目标提交或父提交不正确。")
    origin = info["origin"]
    rev = data["report"].get("revision", {})
    require(all(rev.get(k) == v for k, v in origin.items()), "继承来源或统计不一致。")

    def position(ref):
        return ref["side"], ref["path"], tuple(ref["lines"])

    touched = set(info["affected"])
    stale = {position(s) for s in old["sources"] if s["id"] in touched}
    same = {s["id"] for s in data["sources"] if position(s) in stale}
    confirmed = [item["ref"] for item in rev.get("confirmed", [])]
    require(same == set(confirmed) and len(same) == len(confirmed),
            "变动引用仍使用旧行号，请重新定位。确需保留原位置时，用 revision.confirmed 逐项说明：" +
            ", ".join(sorted(same)))
    reviewed = {item["path"] for item in data["report"].get("fileReviews", [])}
    previous = {item["path"] for item in old["report"].get("fileReviews", [])}
    scope = {item["path"] for item in changes(root, info["snapshot"]["head"], info["snapshot"]["base"])}
    require(previous.intersection(scope) <= reviewed, "遗漏了仍属于本次改动的文件评级。")
    source = report.location(root, origin["head"], origin["name"])
    with tempfile.NamedTemporaryFile(dir=target.parent, delete=False) as fp:
        temp = Path(fp.name)
    try:
        temp.write_bytes(raw)
        require(hashlib.sha256(report.read_bytes(source)).hexdigest() == origin["version"],
                "旧报告已变化，未发布。")
        try:
            os.link(temp, target)  # Atomic, exclusive publication even with competing writers.
        except FileExistsError:
            raise ReviewError("已有同名报告，未覆盖。") from None
    finally:
        temp.unlink(missing_ok=True)
    with suppress(OSError, ReviewError):
        if report.read_bytes(draft) == raw:
            draft.unlink()


def main():
    parser = argparse.ArgumentParser(description="从另一提交的本地报告生成独立新报告")
    for arg in ("repo", "head", "from-head", "from-name", "version", "name"):
        parser.add_argument("--" + arg, required=True)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--prepare", action="store_true")
    mode.add_argument("--publish", type=Path)
    parser.add_argument("--require-card", action="store_true")
    parser.add_argument("--require-sections", action="store_true")
    args = parser.parse_args()
    try:
        root = repository(args.repo)
        head = resolve(root, args.head)
        target = report.location(root, head, args.name)
        require(not target.exists(), "已有同名报告，未覆盖，请另选名称。")
        require(re.fullmatch("[0-9a-f]{64}", args.version), "需要旧报告的完整版本号。")
        info, old = compare(root, head, resolve(root, args.from_head), args.from_name, args.version)
        if args.prepare:
            draft = prepare(target, info, old)
            print(json.dumps(dict(draft=str(draft), source=str(report.location(root, info["origin"]["head"],
                                                                               args.from_name)),
                                  target=str(target), oldBase=info["oldBase"], snapshot=info["snapshot"],
                                  affected=info["affected"], claims=info["claims"]), ensure_ascii=False))
        else:
            publish(target, args.publish, root, info, old, require_card=args.require_card,
                    require_sections=args.require_sections)
            print(f"已校验并发布 {target}，保留旧报告。")
    except (ReviewError, OSError) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()
