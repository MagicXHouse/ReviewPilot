import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

import app
from repository import ReviewError


class MaterialsTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="ReviewPilot materials ")
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name).resolve() / "方案 v2"
        self.folder.mkdir()
        self.files = [self.folder / name for name in ("需求说明.md", "Alex's design.pdf")]
        for file in self.files:
            file.write_bytes(b"PRIVATE_CONTENT")

    def request(self, kind, **params):
        return app.handle("/api/materials", dict(kind=kind, **params), "")["items"]

    def test_native_picker_preserves_selected_names_and_folder_cancellation(self):
        tk = Mock()
        tk.filedialog.askopenfilenames.return_value = tuple(str(f) for f in self.files)
        tk.filedialog.askdirectory.return_value = ""
        for kind, expected in (("file", list(map(str, self.files))), ("folder", [])):
            with patch.dict(sys.modules, tkinter=tk), patch.object(sys, "argv", ["app.py", "--pick", kind]), \
                 patch.object(sys, "stdout", new_callable=io.StringIO) as output:
                app.main()
                self.assertEqual(json.loads(output.getvalue()), expected)

    @patch("app.subprocess.check_output")
    def test_multi_file_folder_and_cancel_return_only_paths(self, pick):
        pick.return_value = json.dumps([str(f) for f in self.files])
        self.assertEqual(self.request("file"), [dict(kind="file", path=str(f)) for f in self.files])
        self.assertEqual(pick.call_args.args[0][-2:], ["--pick", "file"])
        pick.return_value = json.dumps([str(self.folder)])
        self.assertEqual(self.request("folder"), [dict(kind="folder", path=str(self.folder))])
        self.assertEqual(pick.call_args.args[0][-2:], ["--pick", "folder"])
        self.assertEqual(app.handle("/api/pick", {}, "")["path"], str(self.folder))
        self.assertEqual(pick.call_args.args[0][-2:], ["--pick", "repo"])
        pick.return_value = "[]"
        self.assertEqual(self.request("file"), [])
        self.assertEqual(app.handle("/api/pick", {}, ""), {"path": ""})
        pick.side_effect = subprocess.TimeoutExpired("picker", 300)
        with self.assertRaisesRegex(ReviewError, "粘贴路径"):
            self.request("folder")

    def test_paste_detects_kind_without_reading_files_or_scanning_folders(self):
        with patch.object(Path, "open", side_effect=AssertionError), \
             patch.object(Path, "iterdir", side_effect=AssertionError):
            self.assertEqual(self.request("path", path=f'  "{self.files[1]}"  '),
                             [dict(kind="file", path=str(self.files[1]))])
            self.assertEqual(self.request("path", path=str(self.folder)),
                             [dict(kind="folder", path=str(self.folder))])
        for path in ("", "relative.txt", str(self.folder / "missing"), "\x00", 1):
            with self.subTest(path=path), self.assertRaises(ReviewError):
                self.request("path", path=path)
        with self.assertRaises(ReviewError):
            self.request("unknown")
