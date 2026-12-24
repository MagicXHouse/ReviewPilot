"""Queue local answers for the reader. Only the browser owns the question lists."""
import argparse
import json
from pathlib import Path
import re
import sys
import tempfile
import time

import report
from protocol import require
from repository import ReviewError, repository, resolve


SELECTORS = ("head", "question", "report", "number", "part", "createdAt", "quote")


def validate(rows, *, saved_at=None):
    require(isinstance(rows, list) and rows, "需要非空的回答数组。")
    result = {}
    for index, row in enumerate(rows, 1):
        error = f"第 {index} 条回答格式不对。"
        allowed = {*SELECTORS, "answer"}
        if saved_at is None:
            allowed.add("savedAt")
        require(isinstance(row, dict) and row.keys() <= allowed, error)
        timestamp = row.get("savedAt", saved_at)
        require(type(timestamp) is int and 0 < timestamp < 2**53, error)
        require(isinstance(row.get("head"), str) and
                re.fullmatch(r"[0-9a-f]{40}|[0-9a-f]{64}", row["head"]), error + "需要完整提交 SHA。")
        for key in ("question", "answer"):
            require(isinstance(row.get(key), str) and row[key].strip(), error + "问题和回答不能为空。")
        if "report" in row:
            name = row["report"]
            require(isinstance(name, str) and (name == "@pending" or report.NAME.fullmatch(name)), error)
        for key in ("number", "createdAt"):
            if key in row:
                require(type(row[key]) is int and 0 < row[key] < 2**53, error)
        if "part" in row:
            require(row["part"] in ("overall", "summary", "code", "description", "appendix"), error)
        if "quote" in row:
            require(isinstance(row["quote"], str), error)
        selector = tuple(row.get(k) for k in SELECTORS)
        require(selector not in result, f"第 {index} 条重复指定了同一个问题。")
        result[selector] = {**row, "answer": row["answer"].strip(), "savedAt": timestamp}
    return result


def answer_path(directory):
    # Question history spans every commit of one repository.
    path = Path(directory).parent / ".answers.json"
    require(path.resolve() == path, "回答文件不能是链接。")
    return path


def load(path):
    with path.open("rb") as stream:
        raw = stream.read(report.LIMIT + 1)
    require(len(raw) <= report.LIMIT, "本地回答文件过大。")
    return validate(json.loads(raw))


def pending(directory, previous):
    """Part of the existing guide poll. Never block reading reports on a damaged batch."""
    try:
        path = answer_path(directory)
        if not path.exists():
            return {}
        stamp = report.revision(path)
        if previous == stamp:
            return {"answerStamp": stamp}
        rows = load(path)
        return dict(answerStamp=stamp, answers=list(rows.values()))
    except (ReviewError, OSError, ValueError, RecursionError, RuntimeError):
        return {"answerError": "无法读取本地批量回答，请检查 .answers.json。"}


def save(root, rows):
    incoming = validate(rows, saved_at=time.time_ns() // 1_000_000)
    heads = {s[0] for s in incoming}
    for head in heads:
        require(resolve(root, head) == head, "提交不属于此仓库。")
    path = answer_path(report.folder(root, next(iter(heads))))
    path.parent.mkdir(parents=True, exist_ok=True)
    lock = path.with_suffix(".lock")
    try:
        lock.touch(exist_ok=False)
    except FileExistsError:
        raise ReviewError("本仓库的回答正在更新，请稍后重试。") from None
    try:
        existing = load(path) if path.exists() else {}
        for selector, row in incoming.items():
            if existing.get(selector, {}).get("answer") != row["answer"]:
                existing[selector] = row
        raw = json.dumps(list(existing.values()), ensure_ascii=False, indent=2).encode("utf-8")
        require(len(raw) <= report.LIMIT, f"合并后超过 {report.LIMIT} 字节，未写入。")
        stream = tempfile.NamedTemporaryFile(dir=path.parent, delete=False)
        temp = Path(stream.name)
        try:
            with stream:
                stream.write(raw)
            temp.replace(path)
        finally:
            temp.unlink(missing_ok=True)
        return path
    finally:
        lock.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description="为本机 ReviewPilot 历史问题批量补答")
    parser.add_argument("--repo", required=True, help="Git 仓库路径")
    parser.add_argument("--input", required=True, help="UTF-8 JSON 数组文件，- 表示标准输入")
    args = parser.parse_args()
    try:
        root = repository(args.repo)
        if args.input == "-":
            raw = sys.stdin.buffer.read(report.LIMIT + 1)
        else:
            with Path(args.input).open("rb") as stream:
                raw = stream.read(report.LIMIT + 1)
        require(len(raw) <= report.LIMIT, "输入文件过大。")
        rows = json.loads(raw.decode("utf-8-sig"))
        path = save(root, rows)
        print(f"已准备 {len(rows)} 条本地回答，阅读器仅补全唯一匹配的空白项。\n{path}")
    except (ReviewError, OSError, ValueError, RecursionError, RuntimeError) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()
