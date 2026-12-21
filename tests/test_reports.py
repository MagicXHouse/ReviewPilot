import copy
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import app
import protocol
import report
from repository import ReviewError

EXAMPLE = report.HOME / "skills/reviewpilot/references/minimal.json"


def sample():
    return json.loads(EXAMPLE.read_text(encoding="utf-8"))


class ContractTests(unittest.TestCase):
    def test_example_and_cli_schema(self):
        protocol.validate(sample())
        self.assertEqual(json.loads(json.dumps(protocol.SCHEMA)), protocol.SCHEMA)

    def test_reject_broken_references_and_unsafe_content_types(self):
        invalid = []
        for field, value in (("lead", ["missing"]), ("pages", []), ("gaps", [
                {"target": "missing", "reason": "unknown", "next": "check"}])):
            doc = sample()
            doc["report"][field] = value
            invalid.append(doc)
        for field, value in (("type", "html"), ("before", "new"), ("claim", "missing"),
                             ("before", "absent"), ("id", "boundary")):
            doc = sample()
            doc["report"]["pages"][0]["blocks"][0][field] = value
            invalid.append(doc)
        doc = sample()
        doc["report"]["claims"][0]["kind"] = "open"
        invalid.append(doc)
        for item in invalid:
            with self.subTest(item=item), self.assertRaises(ReviewError):
                protocol.validate(item)

    def test_graph_and_table(self):
        doc = sample()
        blocks = doc["report"]["pages"][0]["blocks"]
        node = dict(id="n", before="boundary", after="boundary", label="比较门槛")
        edge = {"from": "n", "to": "n", "side": "base", "kind": "order", "claim": "boundary"}
        blocks.append(dict(id="flow", type="graph", mode="compare", nodes=[node], edges=[edge]))
        blocks.append(dict(id="values", type="trace", setup="优惠", columns=["值"],
                           rows=[["100"]], claim="boundary"))
        protocol.validate(doc)
        edge["to"] = "not-a-node"
        with self.assertRaises(ReviewError):
            protocol.validate(doc)
        edge["to"] = "n"
        blocks[-1]["rows"][0].append("extra")
        with self.assertRaises(ReviewError):
            protocol.validate(doc)


class ReaderTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="pilot reader ")
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        reports = patch.object(report, "STORE", self.root / "reports")
        reports.start()
        self.addCleanup(reports.stop)
        repo = self.root / "example"
        repo.mkdir()
        self.repo = repo

        def git(*args):
            return subprocess.run(["git", "-C", str(repo), *args], check=True, capture_output=True
                                  ).stdout.decode().strip()

        git("init", "-b", "main")
        git("config", "user.name", "Reader")
        git("config", "user.email", "test@example.org")
        git("config", "commit.gpgSign", "false")
        git("config", "core.hooksPath", ".no-hooks")
        self.doc = sample()
        file = repo / "src/discount.ts"
        file.parent.mkdir()
        for side, op in (("base", ">"), ("head", ">=")):
            file.write_text("\n"*7 + f"if (total {op} 100) " + "{\n  discount();\n}\n")
            git("add", ".")
            git("commit", "-m", side)
            self.doc["snapshot"][side] = git("rev-parse", "HEAD")
        file.write_text("local changes")
        self.sha = self.doc["snapshot"]["head"]
        self.output = report.location(repo, self.sha, "main")
        self.output.parent.mkdir(parents=True)

    def write(self, doc):
        self.output.write_text(json.dumps(doc), encoding="utf-8")

    def read(self):
        return app.handle("/api/guide", dict(path=str(self.repo), sha=self.sha, name="main"), "")

    def test_end_to_end(self):
        self.write(self.doc)
        index = app.handle("/api/guides", dict(path=str(self.repo), sha=self.sha), "")
        self.assertEqual(index["entries"][0]["name"], "main")
        first = self.read()
        self.assertIn("total > 100", "\n".join(first["snippets"]["old"]["lines"]))
        self.assertIn("total >= 100", "\n".join(first["snippets"]["new"]["lines"]))
        self.doc["report"]["title"] = "更新"
        self.write(self.doc)
        self.assertNotEqual(first["version"], self.read()["version"])
        self.output.write_text('{"report":')
        with self.assertRaisesRegex(ReviewError, "JSON"):
            self.read()

    def test_untrusted_locations_and_wrong_revisions(self):
        for name in ("..", "C:\\file", "a/b"):
            with self.assertRaises(ReviewError):
                report.location(self.repo, self.sha, name)
        for key, value in (("path", "../private"), ("path", ".env"), ("path", "file\nsrc"),
                           ("lines", [3, 400]), ("lines", [10, 12]), ("blob", "2"*40)):
            doc = copy.deepcopy(self.doc)
            doc["sources"][0][key] = value
            self.write(doc)
            with self.subTest(value=value), self.assertRaises(ReviewError):
                self.read()
        self.doc["snapshot"]["base"] = None
        self.write(self.doc)
        with self.assertRaisesRegex(ReviewError, "base"):
            self.read()
