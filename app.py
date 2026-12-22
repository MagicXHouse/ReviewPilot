"""ReviewPilot local web server. Run with Python 3.10+ and Git."""
import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import subprocess
import sys
import webbrowser

import deepseek
import inheritance
import preferences
import report
import summaries
from repository import ReviewError, history, preview, repository

WEB = Path(__file__).resolve().parent / "web"
ASSETS = {"/": ("index.html", "text/html"), "/app.js": ("app.js", "text/javascript"),
          "/style.css": ("style.css", "text/css"), "/reader.css": ("reader.css", "text/css"),
          "/reader.js": ("reader.js", "text/javascript"),
          "/lookup.js": ("lookup.js", "text/javascript"),
          "/summaries.js": ("summaries.js", "text/javascript"),
          "/questions.js": ("questions.js", "text/javascript"),
          "/personal.js": ("personal.js", "text/javascript"),
          "/files.js": ("files.js", "text/javascript"), "/files.css": ("files.css", "text/css"),
          "/tasks.json": ("tasks.json", "application/json")}


def pick_paths(kind):
    # Run Tk's event loop on the main thread of its own short-lived process.
    try:
        output = subprocess.check_output(
            [sys.executable, "-X", "utf8", str(Path(__file__).resolve()), "--pick", kind],
            stderr=subprocess.DEVNULL, timeout=300, text=True, encoding="utf-8",
        )
        return json.loads(output)
    except (OSError, subprocess.SubprocessError, ValueError) as exc:
        raise ReviewError("无法打开系统选择器，请直接粘贴路径。") from exc


def material_path(value):
    """Check one local selection without reading file contents or scanning directories."""
    path = Path(value)
    if not path.is_absolute():
        raise ReviewError("请填写文件或文件夹的绝对路径。")
    try:
        path = path.resolve(strict=True)
        if path.is_file():
            return dict(kind="file", path=str(path))
        if path.is_dir():
            return dict(kind="folder", path=str(path))
    except (OSError, ValueError, RuntimeError):
        pass
    raise ReviewError("找不到这份资料，请检查路径和访问权限。")


def handle(route, data, initial):
    def field(name):
        value = data.get(name, "")
        if not isinstance(value, str) or "\0" in value:
            raise ReviewError("请求参数错误。")
        return value

    if route == "/api/config":
        return dict(repo=initial, prompt=deepseek.PROMPT, **preferences.status())
    if route == "/api/settings/save":
        return preferences.save(field("key"), field("model"))
    if route == "/api/settings/clear":
        return preferences.clear()
    if route == "/api/lookup":
        return deepseek.lookup(field("key"), field("model"), field("mode"), field("code"),
                               field("question"), field("language"))
    if route == "/api/pick":
        return {"path": next(iter(pick_paths("repo")), "")}
    if route == "/api/materials":
        kind = field("kind")
        if kind == "path":
            value = field("path").strip()
            if len(value) >= 2 and value[0] == value[-1] and value[0] in ("\"", "'"):
                value = value[1:-1]
            paths = [value]
        elif kind in ("file", "folder"):
            paths = pick_paths(kind)
        else:
            raise ReviewError("请选择文件或文件夹。")
        return {"items": [material_path(path) for path in paths]}
    if route == "/api/models":
        return deepseek.models(field("key"))
    if route == "/api/guide/candidates":
        return inheritance.candidates(field("path"), field("sha"), field("previous"))
    if route == "/api/guide/compare":
        return inheritance.inspect_source(field("path"), field("sha"), field("previous"), field("name"))
    if route == "/api/guides":
        return report.listing(field("path"), field("sha"))
    if route == "/api/summaries":
        return summaries.listing(field("path"), field("sha"))
    # Old tabs promise undo. Their requests must never trigger permanent deletion.
    if route == "/api/summary/delete-permanently":
        return summaries.delete(field("path"), field("sha"), field("id"), field("stamp"))
    if route == "/api/guide":
        return report.load_report(field("path"), field("sha"), field("name"))
    if route == "/api/guide/personal":
        return report.personal_result(field("path"), field("sha"), field("name"),
                                      field("version"), field("ticket"))
    if route == "/api/guide/delete-permanently":
        return report.delete(field("path"), field("sha"), field("name"), field("stamp"))
    if route == "/api/history":
        offset = data.get("offset", 0)
        if type(offset) is not int or not 0 <= offset <= 1_000_000:
            raise ReviewError("提交页码无效。")
        return history(field("path"), offset, field("tip"), field("branchRef"))
    if route in ("/api/preview", "/api/explain"):
        snapshot = preview(field("path"), field("sha"), data.get("expanded") is True)
        if route == "/api/preview":
            return snapshot
        if snapshot["digest"] != field("digest"):
            raise ReviewError("发送内容已变化，请重新选择提交并检查差异。")
        root = repository(field("path"))
        reply = deepseek.explain(field("key"), field("model"), snapshot)
        return summaries.save(root, snapshot, data.get("expanded") is True, reply)
    raise ReviewError("接口不存在。")


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass  # Do not print paths, request bodies or credentials.

    def reply(self, status, value, mime="application/json"):
        if not isinstance(value, bytes):
            value = json.dumps(value, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", mime + "; charset=utf-8")
        self.send_header("Content-Length", str(len(value)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Security-Policy",
                         "default-src 'self'; object-src 'none'; base-uri 'none'; "
                         "frame-ancestors 'none'; form-action 'none'")
        self.end_headers()
        self.wfile.write(value)

    def allowed(self):
        host = f"127.0.0.1:{self.server.server_port}"
        return (self.headers.get("Host") == host
                and self.headers.get("Origin", "http://" + host) == "http://" + host)

    def do_GET(self):
        path = self.path.partition("?")[0]
        if not self.allowed() or path not in ASSETS:
            return self.reply(404, {})
        filename, mime = ASSETS[path]
        self.reply(200, (WEB / filename).read_bytes(), mime)

    def do_POST(self):
        if (not self.allowed() or self.headers.get("X-ReviewPilot") != "local"
                or self.headers.get_content_type() != "application/json"):
            return self.reply(403, {"error": "仅允许本机页面访问。"})
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= 65536:
                raise ValueError
            data = json.loads(self.rfile.read(size))
            if not isinstance(data, dict):
                raise ValueError
            result = handle(self.path, data, self.server.initial)
        except ReviewError as exc:
            return self.reply(400, {"error": str(exc)})
        except (ValueError, UnicodeError):
            return self.reply(400, {"error": "请求内容无效。"})
        except Exception:
            return self.reply(500, {"error": "操作失败，请检查本地仓库或稍后重试。"})
        self.reply(200, result)


def main():
    parser = argparse.ArgumentParser(description="ReviewPilot")
    parser.add_argument("--repo", help="启动时打开的 Git 项目路径")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--no-browser", action="store_true")
    parser.add_argument("--pick", choices=("repo", "file", "folder"), nargs="?", const="repo",
                        help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.pick:
        import tkinter as tk
        from tkinter import filedialog
        window = tk.Tk()
        window.withdraw()
        window.attributes("-topmost", True)
        if args.pick == "file":
            paths = filedialog.askopenfilenames(parent=window, title="选择辅助资料（可多选）")
        else:
            title = "选择本地 Git 仓库" if args.pick == "repo" else "选择辅助资料文件夹"
            folder = filedialog.askdirectory(parent=window, mustexist=True, title=title)
            paths = [folder] if folder else []
        print(json.dumps(list(paths)))
        window.destroy()
        return
    with ThreadingHTTPServer(("127.0.0.1", args.port), Handler) as server:
        server.initial = str(Path(args.repo).resolve()) if args.repo else ""
        url = f"http://127.0.0.1:{server.server_port}/"
        print(f"ReviewPilot  {url}  (Ctrl+C to stop)", flush=True)
        if not args.no_browser:
            webbrowser.open(url)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
