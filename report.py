"""Local report discovery and verification, shared by the reader and external agents."""
import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import re
import subprocess

from protocol import SCHEMA, require, validate
from repository import (RAW_LIMIT, SECRET_PATH, ReviewError, git, git_process,
                        repository, resolve)

HOME = Path(__file__).resolve().parent
STORE = HOME / "reports"
SKILL = HOME / "skills" / "reviewpilot" / "SKILL.md"
NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,59}")
LIMIT = 2_000_000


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


def listing(root, head):
    path = folder(root, head)
    entries = []
    try:
        for f in sorted(path.glob("*.json")):
            if NAME.fullmatch(f.stem) and not f.is_symlink() and f.is_file():
                stat = f.stat()
                entries.append(dict(name=f.stem, stamp=f"{stat.st_mtime_ns}-{stat.st_size}"))
    except OSError as exc:
        raise ReviewError("暂时无法读取报告目录。") from exc
    return dict(directory=str(path), entries=entries, skill=str(SKILL), cli=str(HOME / "report.py"))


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


def excerpts(root, data):
    """Validate all referenced blobs in two Git processes, even for long guides."""
    snapshot = data["snapshot"]
    requests = {}
    for ref in data["sources"]:
        path = ref["path"]
        left, right = ref["lines"]
        version = snapshot[ref["side"]]
        require(version, f"{ref['id']} 的版本不存在。")
        require(not any(v in path for v in ("\r", "\n", "\\", ":"))
                and all(part not in ("", ".", "..", ".git") for part in path.split("/"))
                and not SECRET_PATH.search(path), f"{ref['id']} 的路径被拒绝。")
        require(left <= right < left + 150, f"{ref['id']} 需要一段连续的 1 至 150 行源码。")
        requests.setdefault(version + ":" + path, []).append(ref)
    headers = batch(root, "--batch-check", requests).splitlines()
    require(len(headers) == len(requests), "源码目录与 Git 对象数量不一致。")
    blobs = {}
    for header, refs in zip(headers, requests.values()):
        parts = header.split()
        require(len(parts) == 3 and parts[1] == b"blob", f"{refs[0]['id']} 找不到指定版本的文件。")
        oid = parts[0].decode("ascii")
        blobs[oid] = int(parts[2])
        for ref in refs:
            require(ref.get("blob", oid) == oid, f"{ref['id']} 的 blob 与 Git 不一致。")
            ref["blob"] = oid
    require(sum(blobs.values()) <= RAW_LIMIT, "引用文件总大小超过 16 MB，请拆分报告。")
    stream = io.BytesIO(batch(root, "--batch", blobs))
    content = {}
    for oid, size in blobs.items():
        require(stream.readline().split() == [oid.encode(), b"blob", str(size).encode()],
                "读取源码时版本已变化，请重新加载。")
        raw = stream.read(size)
        require(b"\0" not in raw and stream.read(1) == b"\n", "不能引用二进制文件。")
        content[oid] = raw.decode("utf-8", "replace").removesuffix("\n").split("\n") if raw else []
    result = {}
    budget = 2_000_000
    for ref in data["sources"]:
        lines = content[ref["blob"]]
        first, last = ref["lines"]
        require(last <= len(lines), f"{ref['id']} 超出 {ref['path']} 的 {len(lines)} 行范围。")
        start, end = max(1, first - 5), min(last + 5, len(lines))
        snippet = [line.removesuffix("\r") for line in lines[start - 1:end]]
        budget -= sum(map(len, snippet))
        require(budget >= 0, "累计引用的源码片段超过 200 万字符，请缩小范围。")
        result[ref["id"]] = dict(start=start, lines=snippet)
    return result


def load_report(path, head, name):
    root = repository(str(path))
    target = location(root, head, name)
    try:
        with target.open("rb") as fp:
            raw = fp.read(LIMIT + 1)
        require(len(raw) <= LIMIT, "报告超过 2 MB，请拆分。")
        data = json.loads(raw.decode("utf-8-sig"))
        json.dumps(data, ensure_ascii=False, allow_nan=False).encode()
    except json.JSONDecodeError as exc:
        raise ReviewError(f"JSON 第 {exc.lineno} 行、第 {exc.colno} 列格式错误。") from exc
    except (ValueError, RecursionError) as exc:
        raise ReviewError("报告应为 UTF-8 编码的 JSON 对象。") from exc
    except OSError as exc:
        raise ReviewError("未读到报告，请检查文件路径。") from exc
    if isinstance(data, dict):
        data.pop("status", None)  # legacy renderer metadata, never trust it
    validate(data)
    snap = data["snapshot"]
    require(snap["head"] == head == resolve(root, head), "报告 head 与当前提交不一致。")
    parents = git(root, "show", "-s", "--format=%P", "--no-show-signature", head, "--").split()
    base = snap["base"]
    first_parent = parents[0] if parents else None
    if snap.get("compareMode", "commit") == "commit":
        require(base == first_parent, "报告 base 必须为第一父提交，初始提交填 null。")
    else:
        require(base and base != head and resolve(root, base) == base, "请指定有效的比较起点。")
        git(root, "merge-base", "--is-ancestor", base, head)
    snippets = excerpts(root, data)
    return dict(snapshot=snap, report=data["report"], sources=data["sources"], snippets=snippets,
                version=hashlib.sha256(raw).hexdigest())


def main():
    parser = argparse.ArgumentParser(description="ReviewPilot 报告校验器")
    parser.add_argument("--repo", help="目标仓库路径")
    parser.add_argument("--head", help="提交 SHA，至少 7 位")
    parser.add_argument("--name", default="main", help="报告名，不带 .json")
    parser.add_argument("--prepare", action="store_true", help="建立输出目录并打印目标路径")
    parser.add_argument("--schema", action="store_true", help="输出完整 JSON Schema")
    args = parser.parse_args()
    if args.schema:
        print(json.dumps(SCHEMA, ensure_ascii=False, indent=2))
        return
    if not args.repo or not args.head:
        parser.error("需要 --repo 和 --head")
    try:
        root = repository(args.repo)
        head = resolve(root, args.head)
        target = location(root, head, args.name)
        if args.prepare:
            target.parent.mkdir(parents=True, exist_ok=True)
            print(target)
        else:
            data = load_report(root, head, args.name)
            print(f"OK · {len(data['report']['pages'])} 个章节 · {len(data['sources'])} 处 Git 引用")
    except (OSError, ReviewError) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()
