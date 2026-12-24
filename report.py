"""Local report discovery and verification, shared by the reader and external agents."""
import argparse
from contextlib import suppress
from functools import lru_cache
import hashlib
import io
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import tempfile
import time

from protocol import (SCHEMA, brief_examples, require, require_file_priorities,
                      summary_claims, validate)
from repository import (RAW_LIMIT, SECRET_PATH, ReviewError, changes, git, git_process,
                        repository, resolve)

HOME = Path(__file__).resolve().parent
STORE = HOME / "reports"
SKILL = HOME / "skills" / "reviewpilot" / "SKILL.md"
NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,59}")
LIMIT = 2_000_000
LABEL_LIMIT = 80


def folder(root, head):
    require(re.fullmatch(r"[0-9a-f]{40}|[0-9a-f]{64}", head), "需要完整提交 SHA。")
    identity = os.path.normcase(str(Path(root).resolve()))
    tag = hashlib.sha256(identity.encode()).hexdigest()[:16]
    path = STORE / tag / head
    require(path.resolve() == path, "报告目录不能使用符号链接。")
    return path


def location(root, head, name):
    require(NAME.fullmatch(name), "报告名只能使用字母、数字、短横线或下划线。")
    target = folder(root, head) / (name + ".json")
    require(target.resolve() == target, "报告不能使用符号链接。")
    return target


def revision(file):
    stat = file.stat()
    return f"{stat.st_mtime_ns}-{stat.st_size}-{stat.st_ino}"


def label_path(target):
    # Keep the display name independent of report hashes, draft paths and reading progress.
    return target.with_name(f".{target.stem}.label")


def clean_label(value):
    value = value.strip()
    require(len(value) <= LABEL_LIMIT and value.isprintable(),
            f"报告名称请使用不超过 {LABEL_LIMIT} 个字符的单行文字。")
    return value


def read_label(target):
    path = label_path(target)
    if not path.is_file() or path.resolve() != path:
        return ""
    with suppress(OSError, UnicodeError, ReviewError):
        with path.open("rb") as fp:
            return clean_label(fp.read(4 * LABEL_LIMIT + 1).decode("utf-8"))
    return ""


def save_label(target, label):
    value = clean_label(label)
    path = label_path(target)
    require(path.resolve() == path, "报告名称文件不能是链接。")
    if not value:
        path.unlink(missing_ok=True)
    else:
        pending = tempfile.NamedTemporaryFile(dir=path.parent, delete=False)
        temp = Path(pending.name)
        try:
            with pending:
                pending.write(value.encode("utf-8"))
            temp.replace(path)
        finally:
            temp.unlink(missing_ok=True)
    return value


def rename(path, head, name, stamp, previous, label):
    target = location(repository(path), head, name)
    require(target.is_file() and revision(target) == stamp and read_label(target) == previous,
            "报告或名称已变化，请刷新后再重命名。")
    return dict(label=save_label(target, label))


def new_path(root, head, agent, label=""):
    require(NAME.fullmatch(agent) and len(agent) <= 40,
            "Agent 标识请使用 1 至 40 位英文字母、数字、短横线或下划线。")
    path = location(root, head, f"{agent}-{int(time.time())}-{secrets.token_hex(4)}")
    path.parent.mkdir(parents=True, exist_ok=True)
    require(not path.exists() and not label_path(path).exists(), "报告名发生冲突，请重新生成。")
    if label:
        save_label(path, label)
    return path


def delete(path, head, name, stamp):
    target = location(repository(path), head, name)
    result = delete_file(target, stamp)
    with suppress(OSError):
        label_path(target).unlink(missing_ok=True)
    return result


def delete_file(target, stamp):
    """Delete only the validated local version shown in the confirmation dialog."""
    try:
        require(target.is_file() and revision(target) == stamp, "文件已修改或不存在，请刷新后重新确认。")
        target.unlink()
        return {"deleted": target.stem}
    except OSError:
        raise ReviewError("删除失败，请检查目录权限或文件占用。") from None


@lru_cache(maxsize=256)
def report_metadata(path, stamp):
    # The reader polls this list. Parse each file version once, including invalid ones.
    try:
        data = decode_report(read_bytes(path))
        body, snap = data["report"], data["snapshot"]
        if snap["head"] != path.parent.name:
            return None
        single = snap.get("compareMode", "commit") == "commit"
        return body.get("style"), body.get("commitCard") if single else None, body["title"] if single else None
    except (ReviewError, ValueError, TypeError, RecursionError):
        return None


def listing(root, head):
    path = folder(root, head)
    entries = []
    count = 0
    try:
        for f in sorted(path.glob("*.json")):
            if NAME.fullmatch(f.stem) and not f.is_symlink() and f.is_file():
                stamp = revision(f)
                metadata = report_metadata(f, stamp)
                if metadata is not None:
                    count += 1
                entries.append(dict(name=f.stem, stamp=stamp, style=metadata[0] if metadata else None, label=read_label(f)))
    except OSError as exc:
        raise ReviewError("暂时无法读取报告目录。") from exc
    return dict(directory=str(path), entries=entries, reportCount=count, skill=str(SKILL), cli=str(HOME / "report.py"))


def batch(root, mode, objects):
    command, env = git_process(root, "cat-file", mode)
    try:
        proc = subprocess.run(command, env=env, timeout=25,
                              input=("\n".join(objects) + "\n").encode(),
                              stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise ReviewError("读取 Git 源码超时或失败。") from exc
    require(proc.returncode == 0, "Git 无法批量读取报告引用。")
    return proc.stdout


def excerpts(root, data, *, comparing=False):
    """Validate all referenced blobs in two Git processes, even for long guides."""
    snapshot = data["snapshot"]
    requests = {}
    for ref in data["sources"]:
        path = ref["path"]
        left, right = ref["lines"]
        version = snapshot[ref["side"]]
        if comparing and not version:
            continue
        require(version, f"{ref['id']} 的版本不存在。")
        require(not any(v in path for v in ("\r", "\n", "\\", ":"))
                and all(part not in ("", ".", "..", ".git") for part in path.split("/"))
                and not SECRET_PATH.search(path), f"{ref['id']} 的路径被拒绝。")
        require(left <= right < left + 150, f"{ref['id']} 需要一段连续的 1 至 150 行源码。")
        requests.setdefault(version + ":" + path, []).append(ref)
    if not requests:
        return {}
    headers = batch(root, "--batch-check", requests).splitlines()
    require(len(headers) == len(requests), "源码目录与 Git 对象数量不一致。")
    blobs = {}
    for header, refs in zip(headers, requests.values()):
        parts = header.split()
        if comparing and (len(parts) != 3 or parts[1] != b"blob"):
            continue
        require(len(parts) == 3 and parts[1] == b"blob", f"{refs[0]['id']} 找不到指定版本的文件。")
        oid = parts[0].decode("ascii")
        blobs[oid] = int(parts[2])
        for ref in refs:
            require(comparing or ref.get("blob", oid) == oid, f"{ref['id']} 的 blob 与 Git 不一致。")
            ref["blob"] = oid
    require(sum(blobs.values()) <= RAW_LIMIT, "引用文件总大小超过 16 MB，请拆分报告。")
    if not blobs:
        return {}
    stream = io.BytesIO(batch(root, "--batch", blobs))
    content = {}
    for oid, size in blobs.items():
        require(stream.readline().split() == [oid.encode(), b"blob", str(size).encode()],
                "读取源码时版本已变化，请重新加载。")
        raw = stream.read(size)
        require(stream.read(1) == b"\n", "读取源码失败。")
        if comparing and b"\0" in raw:
            continue
        require(b"\0" not in raw, "不能引用二进制文件。")
        content[oid] = raw.decode("utf-8", "replace").removesuffix("\n").split("\n") if raw else []
    result = {}
    budget = 2_000_000
    for ref in data["sources"]:
        if comparing and ref.get("blob") not in content:
            continue
        lines = content[ref["blob"]]
        first, last = ref["lines"]
        if comparing and last > len(lines):
            continue
        require(last <= len(lines), f"{ref['id']} 超出 {ref['path']} 的 {len(lines)} 行范围。")
        start, end = max(1, first - 5), min(last + 5, len(lines))
        snippet = [line.removesuffix("\r") for line in lines[start - 1:end]]
        budget -= sum(map(len, snippet))
        require(budget >= 0, "累计引用的源码片段超过 200 万字符，请缩小范围。")
        result[ref["id"]] = dict(start=start, lines=snippet)
    return result


def read_bytes(target):
    try:
        with target.open("rb") as fp:
            raw = fp.read(LIMIT + 1)
        require(len(raw) <= LIMIT, "报告超过 2 MB，请拆分。")
        return raw
    except OSError as exc:
        raise ReviewError("未读到报告，请检查文件路径。") from exc


BACKUP_TAG = re.compile(r"[0-9a-f]{16}")


def report_versions(target):
    """List pre-update backups without parsing all past documents on every open."""
    history = target.parent / ".history"
    versions = []
    try:
        if not history.is_dir() or history.resolve() != history:
            return []
        prefix = target.stem + "."
        for path in history.glob(prefix + "*.json"):
            tag = path.stem[len(prefix):]
            if path.name != prefix + tag + ".json" or not BACKUP_TAG.fullmatch(tag):
                continue
            with suppress(OSError, RuntimeError):
                if path.is_file() and path.resolve() == path:
                    stat = path.stat()
                    versions.append(dict(tag=tag, time=stat.st_mtime_ns // 1_000_000,
                                         stamp=revision(path)))
    except (OSError, RuntimeError):
        pass  # History can be unavailable without affecting the published report.
    return sorted(versions, key=lambda v: (v["time"], v["tag"]), reverse=True)


def load_backup(path, head, name, version, tag, stamp):
    root = repository(path)
    target = location(root, head, name)
    require(BACKUP_TAG.fullmatch(tag), "历史版本编号无效。")
    backup = target.parent / ".history" / f"{name}.{tag}.json"
    require(backup.resolve() == backup and backup.is_file() and revision(backup) == stamp,
            "该历史版本已变化或不存在，请刷新报告。")
    current = read_bytes(target)
    require(hashlib.sha256(current).hexdigest() == version, "当前报告已更新，请刷新后再选择历史版本。")
    # A backup owns its claims, Git references and snippets. Never replay its question receipt.
    data = verify_report(root, head, read_bytes(backup))
    require(data["snapshot"] == decode_report(current)["snapshot"], "历史版本与当前报告的比较范围不一致。")
    data["backup"] = tag
    return data


def load_report(path, head, name):
    root = repository(str(path))
    target = location(root, head, name)
    raw = read_bytes(target)
    data = verify_report(root, head, raw)
    data["versions"] = report_versions(target)
    origin = polish_origin(target, raw)
    if origin:
        _, source, original = origin
        data["original"] = dict(version=source, report=original)
    # Only a validated, published version can acknowledge a question batch.
    receipt = target.parent / ".history" / f"{name}.{data['version']}.resolved"
    if receipt.resolve() == receipt and receipt.is_file():
        with suppress(ReviewError, ValueError):
            data["resolved"] = json.loads(read_bytes(receipt))
    return data


def polish_origin(target, raw):
    """Only expose a verified pre-polish backup for this exact published version."""
    history = target.parent / ".history"
    marker = history / f"{target.stem}.{hashlib.sha256(raw).hexdigest()}.polished"
    if not marker.is_file() or marker.resolve() != marker:
        return None
    try:
        match = re.fullmatch(rb"([0-9a-f]{16}) ([0-9a-f]{64})", read_bytes(marker))
        if not match:
            return None
        tag, digest = (value.decode("ascii") for value in match.groups())
        backup = history / f"{target.stem}.{tag}.json"
        if backup.resolve() != backup:
            return None
        original = read_bytes(backup)
        if hashlib.sha256(original).hexdigest() != digest or original == raw:
            return None
        # Both versions must share the same claims, evidence, priorities and Git snapshot.
        document = decode_report(original)
        if polish_structure(original, "all") == polish_structure(raw, "all"):
            return tag, digest, document["report"]
    except (ReviewError, ValueError, RecursionError, OSError):
        pass  # A missing or corrupt backup must not prevent reading the current version.
    return None


def decode_report(raw):
    try:
        data = json.loads(raw.decode("utf-8-sig"))
        json.dumps(data, ensure_ascii=False, allow_nan=False).encode()
    except json.JSONDecodeError as exc:
        raise ReviewError(f"JSON 第 {exc.lineno} 行、第 {exc.colno} 列格式错误。") from exc
    except (ValueError, RecursionError) as exc:
        raise ReviewError("报告应为 UTF-8 编码的 JSON 对象。") from exc
    if isinstance(data, dict):
        data.pop("status", None)  # legacy renderer metadata, never trust it
    validate(data)
    return data


def verify_report(root, head, raw, *, require_priorities=False, require_card=False, require_sections=False):
    data = decode_report(raw)
    require(not require_sections or "sections" in data["report"], "请按新模板填写 report.sections，按需分章。")
    snap = data["snapshot"]
    require(snap["head"] == head == resolve(root, head), "报告 head 与当前提交不一致。")
    parents = git(root, "show", "-s", "--format=%P", "--no-show-signature", head, "--").split()
    base = snap["base"]
    first_parent = parents[0] if parents else None
    if snap.get("compareMode", "commit") == "commit":
        require(base == first_parent, "报告 base 必须为第一父提交，初始提交填 null。")
        require(not require_card or "commitCard" in data["report"],
                "请填写 report.commitCard 的一句话说明、主标签、阅读优先级和理由。")
    else:
        require(base and base != head and resolve(root, base) == base, "请指定有效的比较起点。")
        git(root, "merge-base", "--is-ancestor", base, head)
    ratings = data["report"].get("fileReviews", [])
    summary = "overview" in data["report"] or "sections" in data["report"]
    if require_priorities or ratings or summary:
        changed = {item["path"] for item in changes(root, head, base)}
        for item in ratings:
            require(item["path"] in changed, f"fileReviews 的 {item['path']} 不在报告比较范围内。")
        if require_priorities:
            require_file_priorities(ratings, changed)
        if summary:
            missing = changed - {item["path"] for item in ratings}
            require(not missing, "以下文件缺少修改说明 " + "、".join(sorted(missing)[:8]))
    snippets = excerpts(root, data)
    return dict(snapshot=snap, report=data["report"], sources=data["sources"], snippets=snippets,
                version=hashlib.sha256(raw).hexdigest())


def polish_structure(raw, scope):
    """Compare everything except displayed prose within the chosen scope."""
    document = json.loads(raw)
    body = document["report"]
    if scope in ("summary", "all"):
        body.pop("style", None)
        body.pop("title")
        ids = set(summary_claims(body))
        for section in body.get("sections", []):
            for key in ("title", "suggestion", "decision"):
                if key in section:
                    section[key] = ""
        if "overview" not in body and "background" in body:
            body["background"].pop("scenario")
        for appendix in body.get("appendices", []):
            ids.update(appendix["claims"])
        for term in body.get("glossary", []):
            term.pop("definition")
            if "example" in term:
                term["example"] = ""
        if brief := body.get("brief"):
            for item in brief["plan"]:
                item.pop("label")
                ids.add(item["claim"])
            for item in brief_examples(brief):
                item.pop("input")
                if "label" in item:
                    item["label"] = ""
                ids.add(item["claim"])
            for item in brief.get("focus", []):
                for key in ("title", "suggestion", "decision"):
                    if key in item:
                        item[key] = ""
            for item in brief.get("decisions", []):
                item.pop("question")
                item.pop("suggestion")
                ids.add(item["claim"])
        for claim in body["claims"]:
            if claim["id"] in ids:
                claim.pop("text")
    if scope in ("files", "all"):
        for file in body.get("fileReviews", []):
            if "description" in file:
                file["description"] = ""
    return document


def draft_purpose(polish):
    if polish is None:
        return ""
    require(polish in ("summary", "files", "all"), "请指定有效的润色范围。")
    return f"polish-{polish}."


def make_draft(target, expected, *, polish=None):
    raw = read_bytes(target)
    require(hashlib.sha256(raw).hexdigest() == expected, "当前报告已变化，请重新复制修改任务。")
    # Drafts are not .json files and never enter the reader's live report list.
    prefix = f".{target.stem}.{expected}."
    prefix += draft_purpose(polish)
    with tempfile.NamedTemporaryFile(dir=target.parent, prefix=prefix,
                                     suffix=".draft", delete=False) as draft:
        draft.write(raw)
    return Path(draft.name)


def apply_draft(root, head, name, draft, *, resolved=None, polish=None, require_priorities=False, require_card=False,
                require_sections=False):
    target = location(root, head, name)
    draft = Path(draft).absolute()
    purpose = re.escape(draft_purpose(polish))
    match = re.fullmatch(rf"\.{re.escape(name)}\.([0-9a-f]{{64}})\.{purpose}[\w-]+\.draft", draft.name)
    require(match and draft.parent == target.parent and draft.resolve() == draft and draft.is_file(),
            "请使用当前报告的 --draft 命令返回的草稿路径。")
    expected = match.group(1)
    raw = read_bytes(draft)
    data = verify_report(root, head, raw, require_priorities=require_priorities, require_card=require_card,
                         require_sections=require_sections)
    original = read_bytes(target)
    require(hashlib.sha256(original).hexdigest() == expected, "报告已被修改，未覆盖。")
    old = verify_report(root, head, original)
    require(old["snapshot"] == data["snapshot"], "草稿不能改变原报告的比较范围。")
    require("commitCard" not in old["report"] or "commitCard" in data["report"], "草稿不能移除已有的 commitCard。")
    # Even a partial update must never silently drop previously assigned priorities.
    require_file_priorities(data["report"].get("fileReviews", []),
                            (f["path"] for f in old["report"].get("fileReviews", []) if "priority" in f))
    if polish is not None:
        require(resolved is None, "润色不能清理疑问。")
        require(polish_structure(original, polish) == polish_structure(raw, polish),
                "润色超出了所选范围，仅可改写选中的正文和摘要风格，保留结构、引用和评级。")
    if resolved is not None:
        require(re.fullmatch(r"[a-f0-9]{32}:[1-9]\d{0,8}(,[1-9]\d{0,8})*", resolved),
                "请在批次号后填写实际改写的疑问编号，多个编号用英文逗号分隔。")
        require(old["report"] != data["report"], "正文未改动，不能清理疑问。")
        batch_id, numbers = resolved.split(":")
        receipt = dict(batch=batch_id, numbers=[int(n) for n in numbers.split(",")], source=expected)
    original_revision = old["report"].get("revision", {})
    revision_info = data["report"].get("revision", {})
    for key in ("head", "name", "version", "files", "affected"):
        require(original_revision.get(key) == revision_info.get(key), "不能改写报告的继承来源。")
    if "sections" not in data["report"]:
        require("sections" not in old["report"] and ("overview" not in old["report"] or "overview" in data["report"]),
                "草稿遗漏了 AI 摘要。")
    ids = {p["id"] for p in data["report"]["pages"]}
    require(all(p["id"] in ids for p in old["report"]["pages"]), "请保留原章节 ID，以便恢复阅读进度。")
    reviewed = {item["path"] for item in data["report"].get("fileReviews", [])}
    require(all(item["path"] in reviewed for item in old["report"].get("fileReviews", [])),
            "草稿遗漏了已有的文件评级。")
    history = target.parent / ".history"
    require(history.resolve() == history, "备份目录不能是链接。")
    history.mkdir(exist_ok=True)
    # Serialize competing upgrades. Publish only the exact bytes we verified.
    lock = history / (name + ".lock")
    try:
        lock.touch(exist_ok=False)
    except FileExistsError:
        raise ReviewError("该报告正在更新，请稍后重试。") from None
    try:
        tag = secrets.token_hex(8)
        backup = history / f"{name}.{tag}.json"
        with backup.open("xb") as fp:
            fp.write(original)
        pending = tempfile.NamedTemporaryFile(dir=target.parent, delete=False)
        temp = Path(pending.name)
        try:
            with pending:
                pending.write(raw)
            require(read_bytes(target) == original, "报告已被修改，未覆盖。")
            if polish and raw != original:
                # A second polish should still compare against the first original.
                prior = polish_origin(target, original)
                source_tag, source_version = prior[:2] if prior else (tag, expected)
                marker = history / f"{name}.{data['version']}.polished"
                require(marker.resolve() == marker, "润色记录不能使用链接。")
                marker.write_text(f"{source_tag} {source_version}", encoding="ascii")
            if resolved is not None:
                path = history / f"{name}.{data['version']}.resolved"
                require(path.resolve() == path, "疑问回执不能使用链接。")
                path.write_text(json.dumps(receipt), encoding="utf-8")
            temp.replace(target)
        finally:
            temp.unlink(missing_ok=True)
    finally:
        lock.unlink(missing_ok=True)
    # Publication has succeeded even if the editor still holds the draft open.
    with suppress(OSError, ReviewError):
        if read_bytes(draft) == raw:
            draft.unlink()
    return backup


def main():
    parser = argparse.ArgumentParser(description="ReviewPilot 报告校验器")
    parser.add_argument("--repo", help="目标仓库路径")
    parser.add_argument("--head", help="提交 SHA，至少 7 位")
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--name", help="报告名，不带 .json")
    group.add_argument("--new", metavar="AGENT", help="为新报告生成唯一路径，参数为 Agent 简称")
    parser.add_argument("--label", help="新报告在阅读器中的显示名称，不影响文件名")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--prepare", action="store_true", help="建立输出目录并打印目标路径")
    mode.add_argument("--draft", metavar="VERSION", help="按页面版本创建当前报告的修改草稿")
    mode.add_argument("--apply", metavar="DRAFT", help="校验草稿，备份并更新当前报告")
    result = parser.add_mutually_exclusive_group()
    result.add_argument("--resolved", metavar="BATCH:NUMBERS", help="仅清理本次成功改写的疑问")
    result.add_argument("--polish", choices=("summary", "files", "all"), help="仅润色摘要、文件说明或两者")
    parser.add_argument("--require-priorities", action="store_true", help="校验每个变更文件都有阅读优先级和理由")
    parser.add_argument("--require-card", action="store_true", help="单提交报告必须有一句话说明、主标签、阅读优先级和理由")
    parser.add_argument("--require-sections", action="store_true", help="完整报告使用按需分章的摘要")
    parser.add_argument("--schema", action="store_true", help="输出完整 JSON Schema")
    args = parser.parse_args()
    if args.schema:
        print(json.dumps(SCHEMA, ensure_ascii=False, indent=2))
        return
    if not args.repo or not args.head:
        parser.error("需要 --repo 和 --head")
    if args.name is None and args.new is None:
        parser.error("新建报告请指定 --new AGENT，已有报告请指定 --name NAME")
    if args.label is not None and args.new is None:
        parser.error("--label 仅用于 --new，已有报告请在阅读器里重命名")
    if (args.require_priorities or args.require_card or args.require_sections) and (args.new or args.prepare or args.draft):
        parser.error("--require-priorities、--require-card 和 --require-sections 用于校验报告或发布修改草稿")
    if args.polish and args.draft is None and args.apply is None:
        parser.error("--polish 只能配合 --draft 或 --apply 使用")
    if args.resolved is not None and args.apply is None:
        parser.error("--resolved 只能配合 --apply 使用")
    if args.new is not None and (args.draft is not None or args.apply is not None):
        parser.error("修改报告请指定 --name，不能使用 --new")
    try:
        root = repository(args.repo)
        head = resolve(root, args.head)
        if args.new is not None:
            print(new_path(root, head, args.new, args.label or ""))
            return
        target = location(root, head, args.name)
        if args.draft is not None:
            print(make_draft(target, args.draft, polish=args.polish))
            return
        if args.apply is not None:
            result = apply_draft(root, head, args.name, args.apply, resolved=args.resolved,
                                 polish=args.polish, require_priorities=args.require_priorities, require_card=args.require_card,
                                 require_sections=args.require_sections)
            print(f"已更新 {target}，旧版备份在 {result}")
            return
        if args.prepare:
            target.parent.mkdir(parents=True, exist_ok=True)
            print(target)
        else:
            data = verify_report(root, head, read_bytes(target), require_priorities=args.require_priorities,
                                 require_card=args.require_card, require_sections=args.require_sections)
            ratings = data["report"].get("fileReviews", [])
            ranked = sum("priority" in f for f in ratings)
            total = len(changes(root, head, data["snapshot"]["base"]))
            covered = sum("description" in f for f in ratings)
            print(f"OK · {len(data['sources'])} 处 Git 引用 · 修改说明 {covered}/{total} · 阅读优先级 {ranked}/{total}")
    except (OSError, ReviewError) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()
