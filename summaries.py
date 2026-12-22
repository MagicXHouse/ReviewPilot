"""Persist paid commit summaries apart from Agent reports and selection lookups."""
from datetime import datetime, timezone
import json
import os
import re
import secrets
from tempfile import NamedTemporaryFile

from preferences import MODEL_ID
from protocol import require
import report
from repository import repository, ReviewError

ID = re.compile(r"[0-9a-f]{32}")
MAX_BYTES = 512_000


def folder(root, head):
    directory = report.folder(root, head) / "summaries"
    require(directory.resolve() == directory, "摘要目录不能使用链接。")
    return directory


def save(root, snapshot, expanded, reply):
    # Only persist the answer and display metadata. Never serialize the request.
    usage = reply.get("usage")
    tokens = usage.get("total_tokens") if isinstance(usage, dict) else None
    entry = dict(id=secrets.token_hex(16), sha=snapshot["sha"], digest=snapshot["digest"],
                 created=datetime.now(timezone.utc).isoformat(), expanded=expanded,
                 model=reply["model"], text=reply["text"], truncated=reply["truncated"],
                 usage={"total_tokens": tokens} if type(tokens) is int else {})
    temp = None
    try:
        directory = folder(root, entry["sha"])
        directory.mkdir(parents=True, exist_ok=True)
        target = directory / (entry["id"] + ".json")
        raw = json.dumps(entry, ensure_ascii=False, indent=2).encode()
        require(len(raw) <= MAX_BYTES, "摘要超过本地保存上限。")
        with NamedTemporaryFile(dir=directory, delete=False, suffix=".tmp") as stream:
            temp = stream.name
            stream.write(raw)
        os.replace(temp, target)
        temp = None
        entry["stamp"] = report.revision(target)
    except (OSError, ReviewError, ValueError):
        # A filesystem problem must not turn a completed API call into a lost answer.
        entry["saveError"] = "未能保存到本机，请先复制摘要，再检查报告目录的写入权限。"
    finally:
        if temp:
            try:
                os.unlink(temp)
            except OSError:
                pass
    return entry


def read(file, head):
    require(file.resolve() == file and file.is_file(), "摘要路径无效。")
    stamp = report.revision(file)
    with file.open("rb") as stream:
        raw = stream.read(MAX_BYTES + 1)
    require(len(raw) <= MAX_BYTES, "摘要文件过大。")
    entry = json.loads(raw.decode("utf-8-sig"))
    require(isinstance(entry, dict) and entry.get("id") == file.stem and entry.get("sha") == head
            and MODEL_ID.fullmatch(entry["model"]) and re.fullmatch(r"[0-9a-f]{64}", entry["digest"])
            and isinstance(entry["text"], str) and entry["text"].strip()
            and type(entry["expanded"]) is bool and type(entry["truncated"]) is bool
            and isinstance(entry["usage"], dict) and type(entry["usage"].get("total_tokens", 0)) is int
            and datetime.fromisoformat(entry["created"]).tzinfo, "摘要内容无效。")
    return {**entry, "stamp": stamp}


def listing(path, head):
    entries, skipped = [], 0
    directory = folder(repository(path), head)
    for file in directory.glob("*.json"):
        if not ID.fullmatch(file.stem):
            continue
        try:
            entries.append(read(file, head))
        except (ReviewError, OSError, KeyError, ValueError, TypeError, RecursionError):
            skipped += 1
    entries.sort(key=lambda e: (e["created"], e["id"]))
    return dict(entries=entries, skipped=skipped, directory=str(directory))


def delete(path, head, name, stamp):
    require(ID.fullmatch(name), "摘要版本无效。")
    target = folder(repository(path), head) / (name + ".json")
    require(target.resolve() == target, "摘要不能使用链接。")
    return report.delete_file(target, stamp)
