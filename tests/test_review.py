import io
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch
from urllib.error import HTTPError

import app
import deepseek
import repository as repo


class GitTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory(prefix="review pilot ")
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name).resolve()
        self.path = str(self.root)
        self.git("init", "-b", "main")
        self.git("config", "user.name", "Tester")
        self.git("config", "user.email", "test@example.org")
        self.git("config", "commit.gpgSign", "false")
        self.git("config", "core.hooksPath", ".disabled-hooks")

    def git(self, *args):
        proc = subprocess.run(["git", "-C", self.path, *args], capture_output=True)
        self.assertEqual(proc.returncode, 0, proc.stderr.decode("utf-8", "replace"))
        return proc.stdout.decode().strip()

    def commit(self, message):
        self.git("add", "-A")
        self.git("commit", "-m", message)
        return self.git("rev-parse", "HEAD")

    def test_root_subdirectory_and_ignored_material(self):
        source = self.root / "代码"
        source.mkdir()
        (source / "main file.ts").write_text("const old = 3")
        (source / ".env.local").write_text("NOT_FOR_MODEL")
        (source / "data.bin").write_bytes(b"\x00NOT_FOR_MODEL")
        sha = self.commit("初始提交")
        (source / "main file.ts").write_text("UNCOMMITTED")
        (source / "untracked.txt").write_text("UNTRACKED")
        data = repo.preview(str(source), sha[:10])
        self.assertEqual(data["parents"], [])
        self.assertEqual(data["title"], "初始提交")
        self.assertEqual(data["total"], 3)
        self.assertEqual(data["skipped"], dict(sensitive=1, binary=1, large=0))
        self.assertIn("const old", data["content"])
        for value in ("NOT_FOR_MODEL", "UNCOMMITTED", "UNTRACKED", self.path):
            self.assertNotIn(value, data["content"])
        self.assertEqual(repo.history(str(source))["commits"][0]["sha"], sha)

    def test_merge_uses_first_parent_and_history_paging(self):
        (self.root / "base").write_text("base")
        self.commit("initial")
        self.git("checkout", "-b", "topic")
        (self.root / "topic").write_text("topic-code")
        self.commit("topic")
        self.git("checkout", "main")
        (self.root / "trunk").write_text("main-code")
        parent = self.commit("main")
        self.git("merge", "topic", "-m", "merge")
        log = repo.history(self.path)
        data = repo.preview(self.path, log["commits"][0]["sha"])
        self.assertEqual(len(data["parents"]), 2)
        self.assertEqual(data["parents"][0], parent)
        self.assertNotIn("main-code", data["content"])
        self.assertIn("topic-code", data["content"])
        with patch.object(repo, "PAGE", 2):
            first = repo.history(self.path)
            second = repo.history(self.path, 2, first["commits"][0]["sha"])
            self.assertTrue(first["more"])
            self.assertFalse(second["more"])
            self.assertEqual(first["commits"] + second["commits"], log["commits"])

    def test_truncation_and_exact_preview(self):
        (self.root / "a.py").write_text("line\n" * 400)
        (self.root / "b.py").write_text("bbb")
        sha = self.commit("two files")
        with patch.object(repo, "PATCH_LIMIT", 500):
            short = repo.preview(self.path, sha)
            full = repo.preview(self.path, sha, True)
            self.assertEqual(short["partial"], 1)
            self.assertEqual(full["partial"], 0)
            self.assertIn("+bbb", short["content"])
            request = dict(path=self.path, sha=sha, digest=short["digest"], expanded=True,
                           key="test", model=deepseek.DEFAULT_MODEL)
            reply = {"choices": [{"message": {"content": "导读"}}]}
            with patch.object(deepseek, "request", return_value=reply) as remote:
                with self.assertRaises(repo.ReviewError):
                    app.handle("/api/explain", request, "")
                remote.assert_not_called()
                request["digest"] = full["digest"]
                response = app.handle("/api/explain", request, "")
                self.assertEqual(response["text"], "导读")
                self.assertEqual(remote.call_args.args[1]["messages"][1]["content"], full["content"])

    def test_invalid_revision_and_empty_repo(self):
        with self.assertRaises(repo.ReviewError):
            repo.history(self.path)
        for invalid in ("--help", "HEAD~2", "aa", "0" * 40):
            with self.assertRaises(repo.ReviewError):
                repo.preview(self.path, invalid)


class DeepSeekTests(unittest.TestCase):
    @patch("deepseek.os.environ", {"DEEPSEEK_API_KEY": "unit-test-key"})
    @patch("deepseek.urllib.request.build_opener")
    def test_official_request_shape_and_env_key(self, opener):
        send = opener.return_value.open
        send.return_value = io.BytesIO(b'{"data":[{"id":"deepseek-flash"}]}')
        self.assertEqual(deepseek.models("")["models"], ["deepseek-flash"])
        req = send.call_args.args[0]
        self.assertEqual(req.full_url, "https://api.deepseek.com/models")
        self.assertEqual(req.get_header("Authorization"), "Bearer unit-test-key")
        self.assertIsNone(req.data)
        send.return_value = io.BytesIO(
            b'{"choices":[{"message":{"content":"ok"},"finish_reason":"length"}]}')
        response = deepseek.explain("tab-key", "deepseek-flash", {"content": "diff", "files": [{}]})
        req = send.call_args.args[0]
        self.assertEqual(req.full_url, "https://api.deepseek.com/chat/completions")
        self.assertEqual(req.get_header("Authorization"), "Bearer tab-key")
        self.assertEqual(json.loads(req.data)["messages"][1]["content"], "diff")
        self.assertTrue(response["truncated"])
        self.assertNotIn("unit-test-key", str(app.handle("/api/config", {}, "")))

    @patch("deepseek.urllib.request.build_opener")
    def test_errors_do_not_echo_secrets(self, opener):
        opener.return_value.open.side_effect = HTTPError("test", 401, "private", {}, io.BytesIO())
        with self.assertRaisesRegex(repo.ReviewError, "401") as caught:
            deepseek.models("private")
        self.assertNotIn("private", str(caught.exception))
        with patch("deepseek.os.environ", {}):
            with self.assertRaisesRegex(repo.ReviewError, "API Key"):
                deepseek.models("")
        opener.return_value.open.assert_called_once()


if __name__ == "__main__":
    unittest.main()
