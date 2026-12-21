"""Read committed Git objects without touching the index or the working tree."""
import hashlib
import os
from pathlib import Path
import re
import subprocess
import threading

PAGE = 50
PATCH_LIMIT = 120_000
EXPANDED_LIMIT = 650_000
RAW_LIMIT = 16_000_000
SECRET_PATH = re.compile(
    r"(^|/)(\.env(?:\..*)?|\.npmrc|\.netrc|\.pypirc|id_(?:rsa|ed25519|ecdsa|dsa)"
    r"|credentials?(?:\..*)?|secrets?(?:\..*)?|[^/]*\.(?:pem|p12|pfx|key|jks))$", re.I,
)


class ReviewError(Exception):
    """A message safe to show in the local UI."""


def git_process(folder, *args):
    command = [
        "git", "--no-pager", "--literal-pathspecs", "-c", "core.quotepath=false",
        "-c", "core.fsmonitor=false", "-C", str(folder), *args,
    ]
    env = {k: v for k, v in os.environ.items()
           if k not in ("DEEPSEEK_API_KEY", "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE")}
    env.update(GIT_OPTIONAL_LOCKS="0", GIT_TERMINAL_PROMPT="0", GIT_NO_LAZY_FETCH="1")
    return command, env


def git(folder, *args):
    command, env = git_process(folder, *args)
    try:
        with subprocess.Popen(command, env=env, stdin=subprocess.DEVNULL,
                              stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as process:
            timer = threading.Timer(25, process.kill)
            timer.start()
            try:
                raw = process.stdout.read(RAW_LIMIT + 1)
                if len(raw) > RAW_LIMIT:
                    process.kill()
                    raise ReviewError("提交差异超过 16 MB，请先选一个较小的提交。")
                if process.wait():
                    raise ReviewError("Git 读取失败，请确认仓库可读、提交存在且历史完整。")
            finally:
                timer.cancel()
    except OSError as exc:
        raise ReviewError("无法运行 Git，请检查安装和仓库路径。") from exc
    return raw.decode("utf-8", "replace")


def repository(path):
    folder = Path(path.strip().strip('"')).expanduser()
    if not folder.is_absolute() or not folder.is_dir():
        raise ReviewError("请填写本机已有的 Git 项目目录的绝对路径。")
    try:
        root = git(folder, "rev-parse", "--show-toplevel").rstrip("\r\n")
    except ReviewError as exc:
        raise ReviewError("没有找到可读的 Git 仓库，请检查目录和访问权限。") from exc
    return Path(root)


def resolve(root, ref):
    if not re.fullmatch(r"[a-fA-F0-9]{7,64}", ref):
        raise ReviewError("请输入至少 7 位的提交哈希。")
    try:
        sha = git(root, "rev-parse", "--verify", "--end-of-options", ref + "^{commit}").strip()
    except ReviewError as exc:
        raise ReviewError("找不到唯一对应的提交，请检查哈希或补全更多位。") from exc
    if not sha.startswith(ref.lower()):
        raise ReviewError("请输入提交本身的哈希。")
    return sha


def history(path, offset=0, tip="", branch_ref=""):
    root = repository(path)
    refs = git(root, "for-each-ref", "--sort=refname",
               "--format=%(refname)%00%(objectname)%00%(HEAD)%00%(symref)%00%(objecttype)",
               "refs/heads", "refs/remotes")
    branches = {}
    active = ""
    for line in refs.splitlines():
        ref, sha, marker, target, kind = line.split("\0")
        if target or kind != "commit":
            continue
        if marker == "*":
            active = ref
        branches[ref] = sha
    if not active:
        try:
            branches["HEAD"] = git(root, "rev-parse", "--verify", "HEAD^{commit}").strip()
            active = "HEAD"
        except ReviewError:
            if not branches:
                raise ReviewError("仓库还没有可读的提交。") from None
            active = next(iter(branches))

    # Only a known full ref can select a branch. No checkout or network fetch.
    selected = branch_ref or active
    if selected not in branches:
        raise ReviewError("分支不存在或已删除，请重新载入仓库。")
    start = resolve(root, tip) if tip else branches[selected]
    log = git(root, "log", "-z", "--format=%H%x00%an%x00%as%x00%s", "--no-show-signature",
              f"--skip={offset}", f"-n{PAGE + 1}", start, "--").split("\0")
    commits = [dict(zip(("sha", "author", "date", "title"), log[i:i+4]))
               for i in range(0, len(log) - 1, 4)]
    name = selected.removeprefix("refs/heads/").removeprefix("refs/remotes/")
    return dict(path=str(root), name=root.name, branch=name, branchRef=selected,
                branches=list(branches), activeRef=active,
                commits=commits[:PAGE], more=len(commits) > PAGE)


def diff_args(sha, parent):
    if parent:
        base, revisions = ["diff"], [parent, sha]
    else:
        base, revisions = ["diff-tree", "--root", "--no-commit-id", "-r"], [sha]
    base += ["--find-renames=50%", "--no-ext-diff", "--no-textconv", "--no-color",
             "--ignore-submodules=none"]
    return base, revisions


def changes(root, sha, parent):
    # --raw gives A/M/D/R/T even for empty files. --numstat shares its order,
    # but renamed paths occupy a separate pair of NUL-delimited fields.
    base, revisions = diff_args(sha, parent)
    raw = git(root, *base, "--raw", "--numstat", "-z", *revisions, "--")
    parts = raw.split("\0")
    records, i = [], 0
    while i < len(parts) and parts[i].startswith(":"):
        code = parts[i].rsplit(" ", 1)[1][0]
        old = parts[i+1] if code == "R" else None
        i += 2 if old else 1
        records.append(dict(path=parts[i], previous=old, status=code))
        i += 1
    for entry in records:
        plus, minus, name = parts[i].split("\t", 2)
        i += 1
        if not name:
            if parts[i] != entry["previous"]:
                raise ReviewError("重命名记录不一致，请重新读取提交。")
            name = parts[i+1]
            i += 2
        if name != entry["path"]:
            raise ReviewError("无法对应 Git 文件统计。")
        entry.update(added=int(plus) if plus != "-" else None,
                     deleted=int(minus) if minus != "-" else None)
    return records


def patch_parts(root, sha, parents, expanded):
    parent = parents[0] if parents else None
    base, revisions = diff_args(sha, parent)
    entries = changes(root, sha, parent)
    paths, skipped = [], {"sensitive": 0, "binary": 0, "large": 0}
    selected = []
    added = deleted = path_size = 0
    for entry in entries:
        added += entry["added"] or 0
        deleted += entry["deleted"] or 0
        names = [entry["path"]]
        if entry["previous"]:
            names.append(entry["previous"])
        length = sum(map(len, names))
        if any(SECRET_PATH.search(name) for name in names):
            reason = "sensitive"
        elif entry["added"] is None:
            reason = "binary"
        elif len(selected) >= 150 or path_size + length > 18000:
            reason = "large"
        else:
            paths.extend(names)
            path_size += length
            selected.append(entry)
            continue
        skipped[reason] += 1
        entry["skipped"] = reason
    files = []
    if paths:
        raw = git(root, *base, "--patch", "--unified=3", "--src-prefix=a/", "--dst-prefix=b/",
                  *revisions, "--", *paths)
        blocks = re.split(r"(?m)(?=^diff --git )", raw)[1:]
        # Type changes may have separate removal and creation patches.
        if len(blocks) != len(selected) and len(blocks) == len(selected) + sum(
                f["status"] == "T" for f in selected):
            chunks = iter(blocks)
            blocks = [next(chunks) + (next(chunks) if f["status"] == "T" else "") for f in selected]
        if len(blocks) != len(selected):
            raise ReviewError("无法可靠匹配差异与文件，请选择其他提交。")
        # Give short files their full diff and share the remaining space among large ones.
        budget, limits = EXPANDED_LIMIT if expanded else PATCH_LIMIT, {}
        for i, index in enumerate(sorted(range(len(blocks)), key=lambda k: len(blocks[k]))):
            limits[index] = min(len(blocks[index]), budget // (len(blocks) - i))
            budget -= limits[index]
        for i, (entry, block) in enumerate(zip(selected, blocks)):
            clipped = limits[i] < len(block)
            text = block[:limits[i]]
            if clipped and "\n" in text:
                text = text.rsplit("\n", 1)[0] + "\n"
            files.append(dict(path=entry["path"], patch=text, clipped=clipped))
    return dict(files=files, added=added, deleted=deleted, skipped=skipped,
                total=len(entries), changes=entries)


def preview(path, ref, expanded=False):
    root = repository(path)
    sha = resolve(root, ref)
    meta = git(root, "show", "-s", "--no-show-signature", "--format=%P%x00%an%x00%as%x00%B",
               sha, "--").split("\0", 3)
    parents, author, date, message = meta
    parents = parents.split()
    info = patch_parts(root, sha, parents, expanded)
    message = message.strip()
    if len(message) > 3000:
        message = message[:3000] + "\n[提交说明已截断]"
    banner = "相对第一父提交" if parents else "初始提交，相对空目录"
    missing = info["total"] - len(info["files"])
    partial = sum(f["clipped"] for f in info["files"])
    content = (f"提交 {sha}（{banner}）\n{message}\n\n"
               f"共 {info['total']} 个文件，省略 {missing} 个，截断 {partial} 个。\n"
               + "\n".join(f["patch"] + ("[该文件后续差异已省略]\n" if f["clipped"] else "")
                           for f in info["files"]))
    return dict(**info, sha=sha, parents=parents, author=author, date=date,
                title=message.split("\n", 1)[0] or "无提交说明", content=content,
                digest=hashlib.sha256(content.encode()).hexdigest(), partial=partial)
