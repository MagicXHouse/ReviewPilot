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
import preferences
import report
import repository as repo


class GitTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory(prefix="review pilot ")
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name).resolve()
        self.path = str(self.root)
        # Use a separate temporary directory so tests never write to the user's reports.
        saved = tempfile.TemporaryDirectory(prefix="pilot summaries ")
        self.addCleanup(saved.cleanup)
        store = patch.object(report, "STORE", Path(saved.name).resolve())
        store.start()
        self.addCleanup(store.stop)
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
        stats = {f["path"]: f for f in data["changes"]}
        self.assertIsNone(stats["代码/data.bin"]["added"])
        self.assertEqual(stats["代码/.env.local"]["skipped"], "sensitive")
        self.assertEqual(stats["代码/main file.ts"]["status"], "A")
        self.assertIn("const old", data["content"])
        for value in ("NOT_FOR_MODEL", "UNCOMMITTED", "UNTRACKED", self.path):
            self.assertNotIn(value, data["content"])
        self.assertEqual(repo.history(str(source))["commits"][0]["sha"], sha)

    def test_per_file_stats_and_rename(self):
        (self.root / "before.txt").write_text("move me\n")
        (self.root / "gone.txt").write_text("gone\nbye\n")
        (self.root / "edit.txt").write_text("one\ntwo\n")
        self.commit("initial")
        (self.root / "before.txt").rename(self.root / "新 name.txt")
        (self.root / "gone.txt").unlink()
        (self.root / "added.txt").write_text("new\n")
        (self.root / "edit.txt").write_text("one\nthree\nfour\n")
        data = repo.preview(self.path, self.commit("mixed"))
        rows = {f["path"]: (f["status"], f["added"], f["deleted"], f["previous"])
                for f in data["changes"]}
        self.assertEqual(rows, {
            "added.txt": ("A", 1, 0, None), "gone.txt": ("D", 0, 2, None),
            "edit.txt": ("M", 2, 1, None), "新 name.txt": ("R", 0, 0, "before.txt")})
        self.assertEqual((data["added"], data["deleted"]), (3, 3))
        patches = {f["path"]: f["patch"] for f in data["files"]}
        self.assertIn("rename from before.txt", patches["新 name.txt"])
        self.assertIn("+three", patches["edit.txt"])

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

    def test_inventory_includes_files_outside_patch_budget(self):
        (self.root / ".env").write_text("NOT_FOR_MODEL\n")
        self.commit("setup")
        (self.root / ".env").rename(self.root / "config.txt")
        for number in range(151):
            (self.root / f"part-{number:03}.txt").write_text(f"value {number}\n")
        data = repo.preview(self.path, self.commit("over preview limit"))
        self.assertEqual(len(data["changes"]), 152)
        self.assertEqual(len(data["files"]), 150)
        self.assertEqual(data["changes"][-1]["skipped"], "large")
        self.assertEqual(data["changes"][-1]["added"], 1)
        self.assertEqual(data["changes"][0]["skipped"], "sensitive")
        self.assertNotIn("NOT_FOR_MODEL", data["content"])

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
                           key="test", model="deepseek-test")
            reply = {"choices": [{"message": {"content": "导读"}}]}
            with patch.object(deepseek, "request", return_value=reply) as remote:
                with self.assertRaises(repo.ReviewError):
                    app.handle("/api/explain", request, "")
                remote.assert_not_called()
                request["digest"] = full["digest"]
                response = app.handle("/api/explain", request, "")
                self.assertEqual(response["text"], "导读")
                self.assertEqual(remote.call_args.args[1]["messages"][1]["content"], full["content"])

    @patch("deepseek.request")
    def test_saved_summaries_delete_only_the_confirmed_version(self, remote):
        (self.root / "story.txt").write_text("PRIVATE_DIFF\n")
        head = self.commit("sample")
        params = dict(path=self.path, sha=head)
        remote.return_value = {"choices": [{"message": {"content": "saved answer"}}],
                               "usage": {"total_tokens": 42, "other": "PRIVATE_USAGE"}}
        def create(expanded):
            snapshot = repo.preview(self.path, head, expanded)
            return app.handle("/api/explain", dict(params, key="PRIVATE_KEY", model="test",
                              digest=snapshot["digest"], expanded=expanded), "")

        first, second = create(False), create(True)
        self.assertNotEqual(first["id"], second["id"])
        def history():
            return app.handle("/api/summaries", params, "")["entries"]

        self.assertEqual(history(), [first, second])
        self.assertEqual(report.listing(self.root, head)["entries"], [])
        stored = report.folder(self.root, head) / "summaries" / (first["id"] + ".json")
        self.assertNotIn("PRIVATE_", stored.read_text(encoding="utf-8"))
        (stored.parent / ("e"*32 + ".json")).write_text("{")
        self.assertEqual(app.handle("/api/summaries", params, "")["skipped"], 1)
        (self.root / "story.txt").write_text("different")
        other = self.commit("other")
        self.assertEqual(app.handle("/api/summaries", dict(params,sha=other), "")["entries"], [])
        target = dict(params, id=first["id"], stamp=first["stamp"])
        for invalid in (dict(id="../main"), dict(stamp="stale"), dict(sha=other)):
            with self.assertRaises(repo.ReviewError):
                app.handle("/api/summary/delete-permanently", {**target, **invalid}, "")
        for obsolete in ("/api/summary/delete", "/api/summary/restore"):
            with self.assertRaisesRegex(repo.ReviewError, "接口不存在"):
                app.handle(obsolete, target, "")
        others = set(stored.parent.iterdir()) - {stored}
        result = app.handle("/api/summary/delete-permanently", target, "")
        self.assertEqual(result, {"deleted": first["id"]})
        self.assertEqual(set(stored.parent.iterdir()), others)
        self.assertEqual(history(), [second])
        self.assertEqual(remote.call_count, 2)

    @patch("deepseek.request")
    def test_storage_failure_does_not_lose_or_repeat_answer(self, remote):
        (self.root / "file").write_text("sample")
        head = self.commit("sample")
        params = dict(path=self.path, sha=head, digest=repo.preview(self.path, head)["digest"],
                      key="unit-test", model="test")
        remote.return_value = {"choices": [{"message": {"content": "keep this answer"}}]}
        with patch("summaries.os.replace", side_effect=PermissionError):
            result = app.handle("/api/explain", params, "")
        self.assertIn("saveError", result)
        self.assertEqual(result["text"], "keep this answer")
        remote.assert_called_once()
        self.assertEqual(app.handle("/api/summaries", params, "")["entries"], [])

    def test_invalid_revision_and_empty_repo(self):
        with self.assertRaises(repo.ReviewError):
            repo.history(self.path)
        for invalid in ("--help", "HEAD~2", "aa", "0" * 40):
            with self.assertRaises(repo.ReviewError):
                repo.preview(self.path, invalid)

    def test_branch_browser_is_read_only_and_paged(self):
        file = self.root / "file"
        file.write_text("first")
        base = self.commit("first")
        self.git("checkout", "-b", "feature/test")
        file.write_text("feature")
        tip = self.commit("second")
        self.git("checkout", "main")
        self.git("update-ref", "refs/remotes/origin/topic", tip)
        self.git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/topic")
        file.write_text("uncommitted")
        with patch.object(repo, "PAGE", 1):
            info = repo.history(self.path)
            self.assertEqual(info["branchRef"], "refs/heads/main")
            self.assertNotIn("refs/remotes/origin/HEAD", info["branches"])
            for ref in ("refs/heads/feature/test", "refs/remotes/origin/topic"):
                page = app.handle("/api/history", {"path": self.path, "branchRef": ref}, "")
                self.assertEqual(page["commits"][0]["sha"], tip)
                self.assertEqual(page["branchRef"], ref)
                self.assertEqual(repo.history(self.path, 1, tip, ref)["commits"][0]["sha"], base)
        with self.assertRaises(repo.ReviewError):
            repo.history(self.path, branch_ref="--all")
        self.assertEqual(self.git("branch", "--show-current"), "main")
        self.assertEqual(file.read_text(), "uncommitted")
        file.write_text("first")
        self.git("checkout", "--detach", base)
        self.assertEqual(repo.history(self.path)["branchRef"], "HEAD")


class DeepSeekTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        mock_file = patch.object(preferences, "CONFIG", Path(temp.name) / "private" / "config.json")
        mock_file.start()
        self.addCleanup(mock_file.stop)

    @patch("preferences.os.environ", {})
    def test_local_preferences_and_clear(self):
        token = "unit-test-only-credential"
        saved = app.handle("/api/settings/save", {"key": token, "model": "current"}, "")
        self.assertTrue(saved["saved"])
        self.assertNotIn(token, json.dumps(saved))
        self.assertNotIn(token, json.dumps(app.handle("/api/config", {}, "")))
        self.assertEqual(preferences.get_key(""), token)
        self.assertEqual(preferences.get_key("temporary"), "temporary")
        if saved["protected"]:
            self.assertNotIn(token, preferences.CONFIG.read_text())
        else:
            self.assertEqual(preferences.CONFIG.stat().st_mode & 0o077, 0)
        preferences.save("", "changed")
        self.assertEqual(preferences.load(), (token, "changed"))
        self.assertFalse(app.handle("/api/settings/clear", {}, "")["hasKey"])
        self.assertFalse(preferences.CONFIG.exists())

    @patch("preferences.os.environ", {"DEEPSEEK_API_KEY": "env-only"})
    def test_environment_secret_is_never_copied(self):
        preferences.save("", "my-model")
        self.assertNotIn("env-only", preferences.CONFIG.read_text())
        self.assertEqual(preferences.get_key(""), "env-only")
        self.assertFalse(preferences.status()["hasStoredKey"])
        preferences.CONFIG.write_text("{")
        self.assertTrue(preferences.status()["configError"])
        self.assertTrue(preferences.clear()["hasKey"])

    @patch("deepseek.request")
    def test_lookup_uses_only_selection_and_no_history(self, remote):
        remote.return_value = {"choices": [{"message": {"content": "answer"}}]}
        for mode in ("syntax", "background"):
            extra = dict(sha="ignored", path="ignored", history="ignored", diff="ignored")
            app.handle("/api/lookup", dict(**extra, model="test", mode=mode, language="TypeScript",
                                           code="x ??= 3", question="why?"), "")
            messages = remote.call_args.args[1]["messages"]
            self.assertEqual([m["role"] for m in messages], ["system", "user"])
            self.assertEqual(json.loads(messages[1]["content"]),
                             dict(language="TypeScript", code="x ??= 3", question="why?"))
        for code in ("", " " * 5, "a" * 6001):
            with self.assertRaises(repo.ReviewError):
                app.handle("/api/lookup", dict(model="test", mode="syntax", code=code), "")
        self.assertEqual(remote.call_count, 2)

    @patch("deepseek.request")
    def test_models_come_only_from_discovery(self, remote):
        self.assertNotIn("model", app.handle("/api/config", {}, ""))
        remote.assert_not_called()
        remote.return_value = {"data": [{"id": "next-1"}, {"id": "next-1"}, {"id": "next-2"}]}
        self.assertEqual(app.handle("/api/models", {"key": "one"}, "")["models"],
                         ["next-1", "next-2"])
        remote.assert_called_once_with("one")
        for data in ([], None, [{"id": None}, {"id": ""}]):
            remote.return_value = {"data": data}
            with self.assertRaises(repo.ReviewError):
                app.handle("/api/models", {"key": "two"}, "")
        with self.assertRaises(repo.ReviewError):
            deepseek.explain("two", "", {"files": [{}], "content": "diff"})

    @patch("deepseek.request")
    def test_each_explanation_has_independent_messages(self, remote):
        remote.return_value = {"choices": [{"message": {"content": "previous answer"}}]}
        for model, material in (("first", "change A"), ("second", "change A"), ("second", "change B")):
            deepseek.explain("key", model, {"files": [{}], "content": material})
            payload = remote.call_args.args[1]
            self.assertEqual(payload["model"], model)
            self.assertEqual(payload["messages"], [
                {"role": "system", "content": deepseek.PROMPT},
                {"role": "user", "content": material},
            ])
        self.assertEqual(remote.call_count, 3)

    @patch("preferences.os.environ", {"DEEPSEEK_API_KEY": "unit-test-key"})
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
        with patch("preferences.os.environ", {}):
            with self.assertRaisesRegex(repo.ReviewError, "API Key"):
                deepseek.models("")
        opener.return_value.open.assert_called_once()


if __name__ == "__main__":
    unittest.main()
