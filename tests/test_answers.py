from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import answers
import app
import report
from repository import ReviewError


class AnswerTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.store = self.root / "reports"
        self.start_patch(patch.object(report, "STORE", self.store))
        self.sha = "a" * 40
        self.row = dict(head=self.sha, number=3, report="r1", question="原问题", answer="解释\n\n举例")
        self.start_patch(patch.object(answers, "resolve", return_value=self.sha))

    def start_patch(self, change):
        change.start()
        self.addCleanup(change.stop)

    def poll(self, **params):
        return app.handle("/api/guides", dict(path=str(self.root), sha="b"*40, **params), "")

    def test_batch_visible_across_commits_but_not_repositories_or_other_requests(self):
        self.assertNotIn("answers", self.poll(answerStamp=""))
        saved = answers.save(self.root, [self.row])
        self.assertNotIn("answers", self.poll())
        first = self.poll(answerStamp="")
        self.assertEqual(first["entries"], [])
        self.assertEqual(first["answers"][0]["answer"], self.row["answer"])
        self.assertNotIn("answers", self.poll(answerStamp=first["answerStamp"]))
        other = report.folder(self.root / "other", self.sha)
        self.assertFalse(answers.pending(other, ""))
        self.assertEqual(saved.parent, Path(first["directory"]).parent)
        answers.save(self.root, [self.row, dict(self.row, number=4, question="新问题")])
        second = self.poll(answerStamp=first["answerStamp"])
        self.assertEqual(len(second["answers"]), 2)
        self.assertEqual(first["answers"][0], second["answers"][0])

    def test_reject_invalid_batch_before_changing_file(self):
        path = answers.save(self.root, [self.row])
        original = path.read_bytes()
        for change in [dict(head="bad"), dict(head="b"*40), dict(report="../x"), dict(number=True),
                       dict(answer=" "), dict(createdAt=-1), dict(part="x"), dict(extra=True),
                       dict(question=None), dict(quote=42), dict(savedAt=999)]:
            with self.subTest(change=change), self.assertRaises(ReviewError):
                answers.save(self.root, [dict(self.row, **change)])
        with self.assertRaises(ReviewError):
            answers.save(self.root, [self.row, self.row])
        with patch.object(report, "LIMIT", 5), self.assertRaises(ReviewError):
            answers.save(self.root, [self.row])
        self.assertEqual(path.read_bytes(), original)

    def test_damage_or_busy_writer_does_not_break_reports(self):
        path = answers.save(self.root, [self.row])
        lock = path.with_suffix(".lock")
        lock.touch()
        with self.assertRaises(ReviewError):
            answers.save(self.root, [self.row])
        self.assertTrue(lock.exists())
        lock.unlink()
        path.write_bytes(b"[")
        self.assertIn("answerError", self.poll(answerStamp=""))
        with self.assertRaises(ValueError):
            answers.save(self.root, [self.row])
        self.assertEqual(path.read_bytes(), b"[")

    def test_does_not_follow_sidecar_symlinks(self):
        directory = report.folder(self.root, self.sha)
        path = answers.answer_path(directory)
        path.parent.mkdir(parents=True)
        try:
            path.symlink_to(self.root / "outside")
        except OSError:
            self.skipTest("Symlinks unavailable")
        self.assertIn("answerError", self.poll(answerStamp=""))
        with self.assertRaises(ReviewError):
            answers.save(self.root, [self.row])
        self.assertFalse((self.root / "outside").exists())
