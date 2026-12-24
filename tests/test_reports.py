import copy
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import app
import commit_cards
import evaluation
import prompt_history
import inheritance
import protocol
import report
from repository import ReviewError

EXAMPLE = Path(__file__).with_name("legacy-summary.json")
CURRENT = report.HOME / "skills/reviewpilot/references/minimal.json"


def sample():
    return json.loads(Path(__file__).with_name("legacy.json").read_text(encoding="utf-8"))


class ContractTests(unittest.TestCase):
    def test_tagged_sections_are_optional_in_number_but_must_be_grounded(self):
        doc = json.loads(CURRENT.read_text(encoding="utf-8"))
        body = doc["report"]
        body["secondaryTags"] = ["性能", "防护"]
        protocol.validate(doc)
        self.assertEqual(list(protocol.summary_claims(body)), ["boundary", "orders", "rule", "limit"])
        for tags in (["功能"], ["试验"], ["诊断","诊断"]):
            with self.subTest(tags=tags), self.assertRaisesRegex(ReviewError, "secondaryTags"):
                protocol.validate({**doc, "report": dict(body, secondaryTags=tags)})
        for change, error in (({"claims":[]}, "claims"), ({"claims":["missing"]}, "不存在"),
                              ({"claims":["boundary"]}, "只展开一次"), ({"highlight":"true"}, "boolean"),
                              ({"claims":["cases"]}, "只展开一次"), ({"decision":"选择哪种？"}, "建议")):
            invalid = copy.deepcopy(doc)
            invalid["report"]["sections"][0].update(change)
            with self.subTest(change=change), self.assertRaisesRegex(ReviewError, error):
                protocol.validate(invalid)
        with self.assertRaisesRegex(ReviewError,"混用"):
            protocol.validate({**doc, "report":dict(body,background={"scenario":"旧版"})})
        doc["snapshot"]["compareMode"] = "range"
        with self.assertRaisesRegex(ReviewError, "末次提交"):
            protocol.validate(doc)
        del body["commitCard"], body["secondaryTags"]
        protocol.validate(doc)
        body["sections"] = []
        body["claims"] = [body["claims"][0]]
        del body["fileReviews"][0]["links"], body["appendices"], body["glossary"]
        protocol.validate(doc)
        self.assertEqual(list(protocol.summary_claims(body)), ["boundary"])

    def test_tag_guides_are_part_of_current_template_and_history(self):
        rules, _ = evaluation.template()
        version = prompt_history.load({"id":"current"}, {}, {"reader":rules["create"]["reader"]})
        self.assertEqual(version["layout"], "sections")
        self.assertIn(rules["create"]["routing"], version["writing"])
        for tag in protocol.COMMIT_TAGS:
            name = f"references/angles/{tag}.md"
            self.assertIn(name, version["docs"]["SKILL.md"])
            self.assertIn(tag, version["docs"][name])
        prior = copy.deepcopy(version)
        prior["docs"]["references/angles/防护.md"] = "上次的防护提示词"
        changes = prompt_history.compare({"A":prior, "B":version})
        self.assertTrue(changes["comparable"])
        self.assertEqual(changes["changes"][0]["title"], "防护类讲解")

    def test_focus_rejects_orphans_and_duplicate_homes(self):
        doc = json.loads(EXAMPLE.read_text(encoding="utf-8"))
        for field, value, error in (
                ("links", [{"claim": "cases", "label": "附录"}], "links"),
                ("links", [{"claim": "limit", "label": "自身"}], "links"),
                ("related", [{"ref": "old", "why": "不属于本结论"}], "related")):
            bad = copy.deepcopy(doc)
            next(c for c in bad["report"]["claims"] if c["id"] == "limit")[field] = value
            with self.assertRaisesRegex(ReviewError, error):
                protocol.validate(bad)
        body = doc["report"]
        body["appendices"][0]["claims"].append("limit")
        with self.assertRaisesRegex(ReviewError, "只展开一次"):
            protocol.validate(doc)
        body["appendices"][0]["claims"].pop()
        focus = body["brief"]["focus"][0]
        previous = report.polish_structure(json.dumps(doc), "summary")
        focus.update(title="边界条件", decision="是否保留两种优惠？")
        self.assertEqual(previous, report.polish_structure(json.dumps(doc), "summary"))
        focus.pop("suggestion")
        with self.assertRaisesRegex(ReviewError, "建议"):
            protocol.validate(doc)

    def test_example_and_cli_schema(self):
        protocol.validate(sample())
        protocol.validate(json.loads(EXAMPLE.read_text(encoding="utf-8")))
        protocol.validate(json.loads(CURRENT.read_text(encoding="utf-8")))
        self.assertEqual(json.loads(json.dumps(protocol.SCHEMA)), protocol.SCHEMA)

    def test_reading_path_matches_the_complete_chapter_order(self):
        doc = sample()
        body = doc["report"]
        check = body["pages"][0]["blocks"].pop()
        body["pages"].append(dict(id="test", kind="risk", title="验证",
                                  question="门槛以外会变化吗？", blocks=[check]))
        for order in (["threshold"], ["test", "threshold"], ["threshold", "threshold"],
                      ["threshold", "other"]):
            body["readingPath"][0]["pages"] = order
            with self.subTest(order=order), self.assertRaisesRegex(ReviewError, "readingPath"):
                protocol.validate(doc)
        body["readingPath"].append(dict(pages=["test"], bridge="再验证前后边界。"))
        body["readingPath"][0]["pages"] = ["threshold"]
        protocol.validate(doc)
        body["claims"][0]["text"] = "分段\n摘要"
        protocol.validate(doc)
        del body["readingPath"], body["brief"]  # Existing reports need no migration.
        protocol.validate(doc)

    def test_brief_separates_product_decisions_from_optional_checks(self):
        doc = sample()
        body = doc["report"]
        brief = body["brief"]
        decision = brief["decisions"].pop()
        protocol.validate(doc)  # Technical checks can exist without a product decision.
        for field, value in (("claim", "unknown"), ("page", "missing"), ("suggestion", " ")):
            brief["decisions"] = [{**decision, field: value}]
            with self.subTest(field=field), self.assertRaisesRegex(ReviewError, "brief"):
                protocol.validate(doc)
        brief["decisions"] = [decision] * 4
        protocol.validate(doc)
        brief["decisions"] = []
        for item in [brief["plan"][0], brief["example"]]:
            old = item["claim"]
            item["claim"] = "bad"
            with self.assertRaisesRegex(ReviewError, "brief"):
                protocol.validate(doc)
            item["claim"] = old
        body["claims"][-1]["text"] = "长" * 181
        protocol.validate(doc)
        body["claims"][-1].update(kind="open", text="未确认")
        body["gaps"].append(dict(target="orders", reason="缺证据", next="核实"))
        with self.assertRaisesRegex(ReviewError, "brief"):
            protocol.validate(doc)

    def test_appendix_links_table_columns_and_flow_branches_are_checked(self):
        doc = json.loads(EXAMPLE.read_text(encoding="utf-8"))
        body = doc["report"]
        claims = {c["id"]: c for c in body["claims"]}
        body["fileReviews"][0]["appendices"] = ["prices"]
        protocol.validate(doc)
        for item, key, invalid in [
            (body, "appendices", body["appendices"] * 2),
            (body["appendices"][0], "claims", ["missing"]),
            (body["glossary"][0], "appendix", "missing"),
            (body["fileReviews"][0], "appendices", ["missing"]),
            (claims["rule"], "appendices", ["prices", "prices"]),
            (claims["rule"], "appendices", ["missing"]),
            (claims["cases"]["table"], "rows", [["100 元"]]),
            (claims["rule"]["flow"][1], "branches", [{"label":"仅一个"}]),
            (claims["rule"]["flow"][0], "label", "  "),
        ]:
            old = item[key]
            with self.subTest(field=key), self.assertRaises(ReviewError):
                item[key] = invalid
                protocol.validate(doc)
            item[key] = old

    def test_appendix_polish_only_changes_explanatory_text(self):
        doc = json.loads(EXAMPLE.read_text(encoding="utf-8"))
        body = doc["report"]
        def structure(scope="summary"):
            return report.polish_structure(json.dumps(doc), scope)
        summary = structure()
        files = structure("files")
        cases = next(c for c in body["claims"] if c["id"] == "cases")
        cases["text"] = "只有满额这一种结果变化。"
        body["glossary"][0]["definition"] = "最低消费金额"
        self.assertEqual(summary, structure())
        self.assertNotEqual(files, structure("files"))
        cases["table"]["rows"][0][0] = "199 元"
        self.assertNotEqual(summary, structure())

    def test_summary_and_file_prose_can_explain_complex_cases_across_paragraphs(self):
        doc = json.loads(EXAMPLE.read_text(encoding="utf-8"))
        body = doc["report"]
        brief = body["brief"]
        prose = "触发条件。\n\n" + "原因和可见结果。" * 350
        for claim in body["claims"]:
            claim.update(text=prose, materials=["示例方案.md · 适用范围"])
        brief["plan"] = [dict(label="步骤"+str(i), claim=c["id"]) for i,c in enumerate(body["claims"])]
        # Legacy summaries could display a claim in several places.
        brief["decisions"] = [dict(claim=brief.pop("focus")[0]["claim"])]
        body["overview"]["verification"] = body["lead"][0]
        for file in body["fileReviews"]:
            file.pop("links", None)
        for claim in body["claims"]:
            claim.pop("links", None)
        brief["examples"][1].update(input=prose, source="外部样例 · 第 2 节")
        brief["decisions"][0].update(question=prose, suggestion=prose)
        body["fileReviews"][0].update(description=prose)
        body["overview"]["knowledge"] = [c["id"] for c in body["claims"]]
        protocol.validate(doc)
        for item, key in [(brief["examples"][1], "input"), (body["claims"][0], "text"),
                          (body["fileReviews"][0], "description")]:
            for invalid in [" \n ", "空\0字节"]:
                item[key] = invalid
                with self.subTest(key=key), self.assertRaises(ReviewError):
                    protocol.validate(doc)
            item[key] = prose

    def test_examples_require_an_unambiguous_format_and_evidence_for_each_result(self):
        doc = json.loads(EXAMPLE.read_text(encoding="utf-8"))
        body = doc["report"]
        brief = body["brief"]
        examples = brief["examples"]
        brief["example"] = examples[0]
        with self.assertRaisesRegex(ReviewError, "examples"):
            protocol.validate(doc)
        del brief["examples"]
        protocol.validate(doc)
        del brief["example"]
        with self.assertRaisesRegex(ReviewError, "examples"):
            protocol.validate(doc)
        brief.update(plan=[], examples=[])
        protocol.validate(doc)
        brief["examples"] = examples
        second = examples[1]
        original = second["claim"]
        second["claim"] = "missing"
        with self.assertRaisesRegex(ReviewError, "brief"):
            protocol.validate(doc)
        second["claim"] = original
        result = next(c for c in body["claims"] if c["id"] == original)
        result.update(materials=["活动方案.md · 规则"], refs=[])
        with self.assertRaisesRegex(ReviewError, "没有引用依据"):
            protocol.validate(doc)
        result["kind"] = "open"
        body["gaps"].append(dict(target=original, reason="缺资料", next="查方案"))
        with self.assertRaisesRegex(ReviewError, "brief"):
            protocol.validate(doc)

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

    def test_handoff_and_review_are_optional_and_bounded(self):
        doc = sample()
        page = doc["report"]["pages"][0]
        check = page["blocks"][-1]
        check["review"]["priority"] = "medium"
        protocol.validate(doc)
        del check["review"], page["handoff"]
        protocol.validate(doc)
        page["handoff"] = "长" * 161
        with self.assertRaises(ReviewError):
            protocol.validate(doc)
        del page["handoff"]
        for value in ({"priority": "high"}, {"priority": "low", "reason": "原因"},
                      {"priority": "medium", "reason": " "}, {"priority": "high", "reason": "长"*161}):
            check["review"] = value
            with self.subTest(value=value), self.assertRaises(ReviewError):
                protocol.validate(doc)

    def test_reading_aids_are_optional_and_validate_their_references(self):
        doc = sample()
        body = doc["report"]
        design = body["pages"][0]["design"]
        for field, wrong in (("decision", "edge"), ("decision", "missing"),
                             ("tradeoff", "new"), ("counterexample", "threshold"),
                             ("check", "comparison"), ("check", "bad"), ("problem", " ")):
            original = design[field]
            design[field] = wrong
            with self.subTest(field=field, wrong=wrong), self.assertRaises(ReviewError):
                protocol.validate(doc)
            design[field] = original
        for term in ("优惠门槛", "门槛金额", " 带空格", "换\n行"):
            body["glossary"].append(dict(term=term, definition="说明"))
            with self.subTest(term=term), self.assertRaisesRegex(ReviewError, "glossary"):
                protocol.validate(doc)
            body["glossary"].pop()
        del body["glossary"], body["background"], body["pages"][0]["design"]
        protocol.validate(doc)

    def test_chapter_context_and_primer(self):
        doc = sample()
        page = doc["report"]["pages"][0]
        page["context"]["skipTo"] = page["id"]
        with self.assertRaisesRegex(ReviewError, "skipTo"):
            protocol.validate(doc)
        del page["context"]["skipTo"]
        page["primer"]["claim"] = "missing"
        with self.assertRaisesRegex(ReviewError, "primer"):
            protocol.validate(doc)
        del page["context"], page["primer"]
        protocol.validate(doc)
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
        self.git = git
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

    def test_commit_card_compatibility_and_validation(self):
        raw = json.dumps(self.doc).encode()
        report.verify_report(self.repo, self.sha, raw)
        with self.assertRaisesRegex(ReviewError, "commitCard"):
            report.verify_report(self.repo, self.sha, raw, require_card=True)
        card = dict(tag="测试", priority="high", summary="重新定义通过条件。", reason="会漏报回归。")
        for change in [dict(tag="其他"), dict(priority="P0"), dict(summary=" "), dict(reason="跨\n行"), dict(extra=True)]:
            self.doc["report"]["commitCard"] = dict(card, **change)
            with self.assertRaises(ReviewError):
                protocol.validate(self.doc)
        self.doc["report"]["commitCard"] = card
        self.write(self.doc)
        draft = report.make_draft(self.output, self.read()["version"])
        draft.write_bytes(raw)
        with self.assertRaisesRegex(ReviewError,"commitCard"):
            report.apply_draft(self.repo,self.sha,"main",draft)

    def test_history_report_status_is_independent_of_annotations_and_backups(self):
        params = dict(path=str(self.repo), sha=self.sha)
        def count():
            current = app.handle("/api/history",params,"")["commits"][0]
            poll = app.handle("/api/guides",dict(params,includeCard=True),"")
            self.assertEqual(current["reportCount"], poll["reportCount"])
            self.assertEqual(current["title"], "head")
            return current["reportCount"]
        self.assertEqual(count(),0)
        commit_cards.annotate(self.repo,self.sha,dict(tag="测试",priority="low",summary="测试优惠。",reason="补充用例。"))
        app.handle("/api/commit-card",dict(params,previous=commit_cards.get(self.repo,self.sha),
                                          manual={"summary":"人工填写的说明"}),"")
        self.output.with_suffix(".draft").write_text("draft")
        self.output.with_name("broken.json").write_text("{")
        wrong = copy.deepcopy(self.doc)
        wrong["snapshot"]["head"] = "f"*40
        self.write(wrong)
        self.assertEqual(count(),0)
        self.write(self.doc)
        self.assertEqual(count(),1)
        second = self.output.with_name("other.json")
        second.write_bytes(self.output.read_bytes())
        self.assertEqual(count(),2)
        self.output.unlink()
        second.rename(second.with_suffix(".backup"))
        self.assertEqual(count(),0)

    def test_commit_cards_follow_reports_and_keep_manual_edits_separate(self):
        params = dict(path=str(self.repo), sha=self.sha)
        def edit(previous, **manual):
            return app.handle("/api/commit-card", dict(params, previous=previous, manual=manual), "")
        def card():
            return app.handle("/api/guides", dict(params,includeCard=True), "")["card"]
        self.assertEqual(card(), {})
        self.write(self.doc)
        legacy = card()
        self.assertEqual(legacy["auto"], {"summary":self.doc["report"]["title"]})
        original = self.output.read_bytes()
        changed = edit(legacy, priority="high")
        self.assertEqual(changed["manual"], {"priority":"high"})
        self.assertEqual(original,self.output.read_bytes())
        with self.assertRaisesRegex(ReviewError,"已变化"):
            edit(legacy, tag="诊断")
        quick = dict(tag="诊断",priority="low",summary="记录计时开销。",reason="仅在调试时生效。")
        commit_cards.annotate(self.repo,self.sha,quick)
        self.assertEqual(card()["auto"],quick)
        self.assertEqual(card()["manual"],changed["manual"])
        # A multi-commit report should never supply the final commit's tag.
        self.doc["snapshot"]["compareMode"] = "range"
        self.doc["report"]["commitCard"] = {**quick,"tag":"重构"}
        self.write(self.doc)
        self.assertEqual(card()["auto"],quick)
        self.doc["snapshot"]["compareMode"] = "commit"
        self.write(self.doc)
        active = card()
        self.assertEqual(active["auto"]["tag"],"重构")
        self.assertEqual(active["manual"],changed["manual"])
        history = app.handle("/api/history",params,"")
        self.assertEqual(history["commits"][0]["card"],active)
        self.assertEqual(history["commits"][1]["card"],{})
        self.assertEqual(app.handle("/api/commit-cards",dict(params,heads=[self.sha]),"")[self.sha],active)
        self.assertEqual(len(history["cardConfig"]["tags"]),8)
        for invalid in [dict(summary="\n"),dict(tag="unknown"),dict(priority="random"),dict(other=True)]:
            with self.assertRaises(ReviewError):
                edit(active,**invalid)
        self.assertFalse(edit(active)["manual"])
        self.output.unlink()
        self.assertEqual(card()["auto"],quick)
        self.assertFalse(report.listing(self.repo,self.sha)["entries"])

    def test_git_prompt_pair_keeps_each_guide_and_reads_old_chapters(self):
        # A separate tool checkout proves that revisions are not resolved in the project under review.
        tool = self.root / "ReviewPilot"
        tool.mkdir()
        def commit(title):
            def git(*args):
                return subprocess.check_output(["git", "-C", str(tool), "-c", "user.name=Test",
                    "-c", "user.email=test@example.org", "-c", "commit.gpgSign=false",
                    "-c", "core.hooksPath=.no-hooks", *args], stderr=subprocess.DEVNULL).decode().strip()
            if not (tool / ".git").exists():
                git("init")
            git("add", ".")
            git("commit", "-m", title)
            return git("rev-parse", "HEAD")

        def act(action, **fields):
            return evaluation.handle(action, dict(path=str(self.repo), revision=state.get("revision"), **fields))

        state = {}
        state = act("read")
        state = act("save", head=self.sha, question="不泄露的考题", answer="保密答案")
        state = act("draft", candidate="未采用的草稿")
        settings = dict(ids=[state["bank"][0]["id"]], preferences="相同偏好")
        docs = tool / prompt_history.GUIDE
        (docs / "references").mkdir(parents=True)
        (tool / "web").mkdir()
        tasks = tool / "web/tasks.json"
        evaluation.save(tasks, {"create":{"action":"写分章导读"}})
        (docs / "SKILL.md").write_text("旧版作者指南", encoding="utf-8")
        (docs / "references/components.md").write_text("组件", encoding="utf-8")
        evaluation.save(docs / "references/minimal.json", self.doc)
        a = commit("第一版")
        (tool / "unrelated").write_text("unrelated")
        unrelated = commit("不影响提示词")
        (docs / "SKILL.md").write_text("改进分章说明", encoding="utf-8")
        middle = commit("只调整作者指南")
        new_doc = json.loads(EXAMPLE.read_text(encoding="utf-8"))
        new_doc["snapshot"] = self.doc["snapshot"]
        evaluation.save(tasks, {"create":{"action":"写判断", "reader":"新版规则", "priorities":"有优先级"}})
        (docs / "SKILL.md").write_text("新的作者指南", encoding="utf-8")
        evaluation.save(docs / "references/minimal.json", new_doc)
        b = commit("新版")
        pair = {"A":a, "B":b}
        current = evaluation.template()
        with patch.object(report, "HOME", tool), patch.object(evaluation, "template", return_value=current):
            (docs / "SKILL.md").write_text("未提交的改动", encoding="utf-8")
            self.assertEqual([v["id"] for v in act("history")["git"]], [b,middle,a])
            changes = act("compare", pair={"A":a, "B":middle})
            self.assertEqual(changes["changes"], [dict(key="SKILL.md", title="作者指南",
                edits=[dict(old=["旧版作者指南"], new=["改进分章说明"])])])
            self.assertTrue(changes["comparable"])
            for bad in (unrelated, b, "", "../not-allowed", "HEAD", self.sha, None):
                with self.assertRaises(ReviewError):
                    act("start", pair={"A":bad, "B":b}, **settings)
            state = act("start", pair=pair, **settings)
        rid = state["selected"]
        self.assertEqual(state["draft"], "未采用的草稿")
        self.assertFalse(state["active"])
        path, run = evaluation.load_run(self.repo, rid)
        info = act("run", run=rid)
        self.assertEqual(info["history"]["B"]["id"], b)
        self.assertIn("写分章导读", info["tasks"]["A"])
        self.assertNotIn("新版规则", info["tasks"]["A"])
        self.assertIn("新版规则", info["tasks"]["B"])
        for side, guide in [("A","旧版作者指南"), ("B","新的作者指南")]:
            skill = path / side / "guide/SKILL.md"
            self.assertEqual(skill.read_text(encoding="utf-8"), guide)
            self.assertIn(str(skill), info["tasks"][side])
            self.assertNotIn("保密答案", info["tasks"][side])
            self.assertNotIn("不泄露的考题", info["tasks"][side])
        evaluation.save(path / "A/0.json", new_doc)
        evaluation.save(path / "B/0.json", new_doc)
        with self.assertRaisesRegex(ReviewError,"分章"):
            act("prepare", run=rid)
        claims = self.doc["report"]["claims"]
        claims.append(dict(claims[0], id="hidden", text="没有出现在正文中的结论"))
        evaluation.save(path / "A/0.json", self.doc)
        act("prepare", run=rid)
        paper = evaluation.read(path / "paper.json")
        self.assertEqual(paper["reports"]["A"][0]["pages"], self.doc["report"]["pages"])
        self.assertNotIn("hidden", [claim["id"] for claim in paper["reports"]["A"][0]["claims"]])
        self.assertTrue(paper["reports"]["B"][0]["brief"]["focus"])
        grade = dict(passed=True, answer="回答", reason="标题提及", quote="满额优惠")
        evaluation.save(path / "result.json", dict(token=paper["token"],
            results=[dict(id=settings["ids"][0], A=grade, B=grade)]))
        state = act("finish", run=rid)
        self.assertTrue(act("run", run=rid)["done"])
        with self.assertRaisesRegex(ReviewError,"仅供评测"):
            act("adopt", run=rid)
        self.assertFalse(act("read")["active"])
        self.assertEqual(act("read")["draft"], "未采用的草稿")
        (path / "A/guide/SKILL.md").write_text("edited")
        with self.assertRaisesRegex(ReviewError, "快照"):
            evaluation.verify_side(self.repo, path, run, "A")

    def test_manual_evaluation_separates_generation_grading_and_adoption(self):
        def call(action, state=None, **fields):
            return app.handle("/api/optimization/" + action,
                              dict(path=str(self.repo), revision=(state or {}).get("revision"), **fields), "")

        initial = call("read")
        self.assertFalse(evaluation.directory(self.repo).exists())
        state = call("save", initial, head=self.sha, question="题目123", answer="秘密答案456")
        qid = state["bank"][0]["id"]
        with self.assertRaisesRegex(ReviewError, "已变化"):
            call("delete", initial, id=qid)
        candidate = "用合适的例子先说明旧规则。"
        state = call("draft", state, candidate=candidate)
        self.assertEqual(call("active")["reader"], initial["reader"])
        state = call("start", state, candidate=candidate, preferences="深入实现", ids=[qid])
        rid = state["selected"]
        state = call("save", state, id=qid, head=self.sha, question="修订题", answer="修订答案")
        run = call("run", run=rid)
        self.assertEqual(run["questions"][0]["question"], "题目123")
        self.assertNotIn(candidate, run["tasks"]["A"])
        self.assertIn(candidate, run["tasks"]["B"])
        for task in run["tasks"].values():
            self.assertNotIn("题目123", task)
            self.assertNotIn("秘密答案456", task)
        with self.assertRaisesRegex(ReviewError, "未完成"):
            call("adopt", state, run=rid)
        with self.assertRaisesRegex(ReviewError, "等待"):
            call("prepare", state, run=rid)
        path = evaluation.run_dir(self.repo, rid)
        doc = json.loads(CURRENT.read_text(encoding="utf-8"))
        doc["snapshot"] = self.doc["snapshot"]
        for side in ("A", "B"):
            evaluation.save(path / side / "0.json", doc)
        self.assertEqual(report.listing(self.repo, self.sha)["entries"], [])
        call("prepare", state, run=rid)
        paper = evaluation.read(path / "paper.json")
        self.assertEqual(paper["questions"][0]["answer"], "秘密答案456")
        result = dict(token=paper["token"], results=[])
        def finish():
            evaluation.save(path / "result.json", result)
            return call("finish", state, run=rid)
        with self.assertRaisesRegex(ReviewError, "不完整"):
            finish()
        good = dict(answer="可以", passed=True, reason="包含等号", quote="不存在的引文")
        bad = dict(answer="不知道", passed=False, reason="未说明", quote="")
        result["results"].append(dict(id=qid, A=good, B=bad))
        with self.assertRaisesRegex(ReviewError, "引文"):
            finish()
        good["quote"] = doc["report"]["title"]
        changed = copy.deepcopy(doc)
        changed["report"]["title"] = "新标题"
        evaluation.save(path / "B" / "0.json", changed)
        with self.assertRaisesRegex(ReviewError, "不属于本轮"):
            finish()
        evaluation.save(path / "B" / "0.json", doc)
        state = finish()
        self.assertFalse(call("run", run=rid)["scores"][0]["B"]["passed"])
        self.assertEqual(call("active")["reader"], initial["reader"])
        state = call("adopt", state, run=rid)
        self.assertEqual(call("active")["reader"], candidate)
        local = call("history", state)["local"]
        self.assertEqual([v["id"] for v in local], ["current", "local:0"])
        delta = call("compare", state, pair={"A":local[1]["id"], "B":local[0]["id"]})
        self.assertTrue(delta["comparable"])
        self.assertEqual([item["key"] for item in delta["changes"]], ["create.reader"])
        self.assertIn(candidate, delta["versions"]["B"]["writing"])
        state = call("restore", state, index=0)
        self.assertEqual(call("active")["reader"], initial["reader"])
        self.assertFalse(call("delete", state, id=qid)["bank"])

    def test_evaluation_cannot_use_mutated_prompt_or_other_project(self):
        data = dict(path=str(self.repo))
        def act(action, **extra):
            return app.handle("/api/optimization/"+action, {**data, **extra}, "")
        data["revision"] = act("read")["revision"]
        state = act("save", head=self.sha, question="测试题", answer="答案")
        data["revision"] = state["revision"]
        state = act("start", ids=[state["bank"][0]["id"]], candidate="更具体", preferences="默认")
        data.update(run=state["selected"], revision=state["revision"])
        path, run = evaluation.load_run(self.repo, data["run"])
        run["B"] = "偷偷换掉候选"
        evaluation.save(path / "run.json", run)
        with self.assertRaisesRegex(ReviewError, "快照"):
            act("adopt")
        with self.assertRaisesRegex(ReviewError, "没有这轮"):
            act("run", run="../other")
        self.assertNotEqual(act("active")["reader"], run["B"])

    def test_upgrade_to_sections_and_polish_keep_old_backup_and_current_structure(self):
        old = json.loads(EXAMPLE.read_text(encoding="utf-8"))
        old["snapshot"] = self.doc["snapshot"]
        self.write(old)
        draft = report.make_draft(self.output, self.read()["version"])
        with self.assertRaisesRegex(ReviewError,"report.sections"):
            report.apply_draft(self.repo, self.sha, "main", draft, require_sections=True)
        doc = json.loads(CURRENT.read_text(encoding="utf-8"))
        doc["snapshot"] = self.doc["snapshot"]
        doc["report"]["secondaryTags"] = ["测试","防护"]
        draft.write_text(json.dumps(doc))
        backup = report.apply_draft(self.repo, self.sha, "main", draft, require_sections=True, require_card=True)
        self.assertEqual(json.loads(backup.read_bytes()), old)
        version = self.read()["version"]
        updated = report.make_draft(self.output, version, polish="summary")
        sections = doc["report"]["sections"]
        sections[0]["title"] = "哪些金额能打折？"
        sections[1]["suggestion"] = "分开配置规则，要多维护一项配置。"
        doc["report"]["claims"][1]["text"] = "顾客凑到 100 元也能打折。"
        sections.reverse()
        updated.write_text(json.dumps(doc))
        with self.assertRaisesRegex(ReviewError,"润色"):
            report.apply_draft(self.repo,self.sha,"main",updated,polish="summary")
        sections.reverse()
        updated.write_text(json.dumps(doc))
        report.apply_draft(self.repo,self.sha,"main",updated,polish="summary")
        self.assertEqual(self.read()["report"]["sections"], sections)
        doc["report"]["fileReviews"] = []
        with self.assertRaisesRegex(ReviewError, "修改说明"):
            report.verify_report(self.repo, self.sha, json.dumps(doc).encode())

    def test_summary_without_chapters_requires_bound_claims_and_complete_descriptions(self):
        doc = json.loads(EXAMPLE.read_text(encoding="utf-8"))
        doc["snapshot"] = self.doc["snapshot"]
        self.write(doc)
        self.assertEqual(self.read()["report"]["pages"], [])
        for key in ("knowledge", "background", "interfaces", "impact", "verification"):
            invalid = copy.deepcopy(doc)
            invalid["report"]["overview"][key] = ["missing"] if key=="knowledge" else "missing"
            with self.assertRaisesRegex(ReviewError, "overview"):
                protocol.validate(invalid)
        for items in ([], [dict(path="src/discount.ts", priority="low", reason="旧版")],
                      [dict(path="src/discount.ts", description=" ")], [dict(path="wrong", description="wrong")]):
            invalid = copy.deepcopy(doc)
            invalid["report"]["fileReviews"] = items
            self.write(invalid)
            with self.assertRaises(ReviewError):
                self.read()
        del doc["report"]["overview"]
        with self.assertRaisesRegex(ReviewError,"overview"):
            protocol.validate(doc)

    def test_legacy_notes_can_be_read_and_rated_but_ratings_cannot_disappear(self):
        doc = json.loads(EXAMPLE.read_text(encoding="utf-8"))
        doc["snapshot"] = self.doc["snapshot"]
        item = doc["report"]["fileReviews"][0]
        rating = {key: item.pop(key) for key in ("priority", "reason")}
        self.write(doc)
        unranked = self.output.read_bytes()
        version = self.read()["version"]
        with self.assertRaisesRegex(ReviewError, "priority.*discount.ts"):
            report.verify_report(self.repo, self.sha, unranked, require_priorities=True)
        draft = report.make_draft(self.output, version)
        with self.assertRaisesRegex(ReviewError, "priority"):
            report.apply_draft(self.repo, self.sha, "main", draft, require_priorities=True)
        self.assertEqual(self.output.read_bytes(), unranked)
        item.update(rating)
        draft.write_text(json.dumps(doc))
        backup = report.apply_draft(self.repo, self.sha, "main", draft, require_priorities=True)
        self.assertEqual(backup.read_bytes(), unranked)
        rated = self.read()
        self.assertEqual(rated["report"]["fileReviews"], [item])
        draft = report.make_draft(self.output, rated["version"])
        draft.write_bytes(unranked)
        with self.assertRaisesRegex(ReviewError, "priority"):
            report.apply_draft(self.repo, self.sha, "main", draft)
        self.assertEqual(self.read()["version"], rated["version"])

    def test_repeated_polish_preserves_the_original_until_a_content_update(self):
        doc = json.loads(EXAMPLE.read_text(encoding="utf-8"))
        doc["snapshot"] = self.doc["snapshot"]
        self.write(doc)
        first = self.read()
        self.assertNotIn("original", first)
        doc["report"]["title"] = "门槛金额也享受优惠"
        draft = report.make_draft(self.output, first["version"], polish="summary")
        draft.write_text(json.dumps(doc))
        report.apply_draft(self.repo, self.sha, "main", draft, polish="summary")
        second = self.read()
        self.assertEqual(second["original"], dict(version=first["version"], report=first["report"]))
        draft = report.make_draft(self.output, second["version"], polish="files")
        doc["report"]["fileReviews"][0]["description"] = "满额即可享受折扣。"
        draft.write_text(json.dumps(doc))
        report.apply_draft(self.repo, self.sha, "main", draft, polish="files")
        third = self.read()
        self.assertEqual(third["original"], second["original"])
        self.assertEqual(third["report"], doc["report"])
        self.assertEqual(len(report.listing(self.repo, self.sha)["entries"]), 1)
        draft = report.make_draft(self.output, third["version"])
        doc["report"]["title"] = "新的报告内容"
        draft.write_text(json.dumps(doc))
        report.apply_draft(self.repo, self.sha, "main", draft)
        self.assertNotIn("original", self.read())

    def test_versions_include_polish_and_question_rewrites_without_replaying_receipts(self):
        doc = json.loads(EXAMPLE.read_text(encoding="utf-8"))
        doc["snapshot"] = self.doc["snapshot"]
        self.write(doc)
        first = self.read()
        self.assertEqual(first["versions"], [])
        draft = report.make_draft(self.output, first["version"])
        doc["report"]["title"] = "回答了读者的问题"
        doc["report"]["fileReviews"][0]["priority"] = "medium"
        draft.write_text(json.dumps(doc))
        report.apply_draft(self.repo, self.sha, "main", draft, resolved="b"*32+":2")
        second = self.read()
        self.assertEqual(second["resolved"]["numbers"], [2])
        draft = report.make_draft(self.output, second["version"], polish="summary")
        doc["report"]["title"] = "润色后的报告"
        draft.write_text(json.dumps(doc))
        report.apply_draft(self.repo, self.sha, "main", draft, polish="summary")
        live = self.read()
        self.assertEqual(len(live["versions"]), 2)
        for item, expected in zip(live["versions"], [second, first]):
            result = app.handle("/api/guide/backup", dict(path=str(self.repo), sha=self.sha,
                                name="main", version=live["version"], **item), "")
            for field in ("report", "sources", "snippets", "version"):
                self.assertEqual(result[field], expected[field])
            self.assertNotIn("resolved", result)
            self.assertNotIn("original", result)
        self.assertEqual(self.read(), live)

    def test_old_backups_are_isolated_and_validated_before_display(self):
        self.write(self.doc)
        history = self.output.parent / ".history"
        history.mkdir()
        backup = history / "main.0123456789abcdef.json"
        prior = copy.deepcopy(self.doc)
        prior["report"]["title"] = "功能上线前已经存在的备份"
        backup.write_text(json.dumps(prior))
        for filename in ("other.0123456789abcdef.json", "main.partial.json",
                         "main.0123456789abcdef.draft", "main.0123456789abcdef.resolved"):
            (history / filename).write_bytes(backup.read_bytes())
        live = self.read()
        self.assertEqual(len(live["versions"]), 1)
        params = dict(path=str(self.repo), sha=self.sha, name="main", version=live["version"], **live["versions"][0])
        route = "/api/guide/backup"
        self.assertEqual(app.handle(route, params, "")["report"], prior["report"])
        for invalid in (dict(tag="../other"), dict(tag="0000000000000000"),
                        dict(name="../main"), dict(stamp="old"), dict(version="0"*64)):
            with self.subTest(invalid=invalid), self.assertRaises(ReviewError):
                app.handle(route, {**params, **invalid}, "")
        prior["sources"][0]["lines"] = [900, 901]
        backup.write_text(json.dumps(prior))
        with self.assertRaises(ReviewError):
            app.handle(route, {**params, "stamp":report.revision(backup)}, "")
        backup.write_text("corrupt")
        with self.assertRaises(ReviewError):
            app.handle(route, {**params, "stamp":report.revision(backup)}, "")
        self.assertEqual(self.read()["version"], live["version"])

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

    def test_agent_ratings_require_valid_paths_and_unique_priorities(self):
        self.doc["report"].pop("fileReviews", None)
        self.write(self.doc)
        self.assertNotIn("fileReviews", self.read()["report"])
        rating = dict(path="src/discount.ts", priority="high", reason="核查门槛金额。")
        for items in ([rating, rating], [dict(rating, priority="unknown")],
                      [dict(rating, path="unchanged.ts")], [dict(rating, reason="")]):
            self.doc["report"]["fileReviews"] = items
            self.write(self.doc)
            with self.subTest(items=items), self.assertRaises(ReviewError):
                self.read()

    def test_update_only_selected_report_and_reject_stale_draft(self):
        self.write(self.doc)
        other = report.location(self.repo, self.sha, "other")
        original = self.output.read_bytes()
        other.write_bytes(original)
        version = self.read()["version"]
        draft = report.make_draft(other, version)
        stale = report.make_draft(other, version)
        self.assertEqual(len(report.listing(self.repo, self.sha)["entries"]), 2)
        self.doc["report"]["title"] = "新模板"
        draft.write_text(json.dumps(self.doc), encoding="utf-8")
        with self.assertRaises(ReviewError):
            report.apply_draft(self.repo, self.sha, "main", draft)
        backup = report.apply_draft(self.repo, self.sha, "other", draft)
        self.assertEqual(backup.read_bytes(), original)
        self.assertEqual(self.output.read_bytes(), original)
        self.assertFalse(draft.exists())
        with self.assertRaisesRegex(ReviewError, "修改"):
            report.apply_draft(self.repo, self.sha, "other", stale)
        with self.assertRaisesRegex(ReviewError, "变化"):
            report.make_draft(other, version)
        self.assertEqual(report.load_report(self.repo, self.sha, "other")["report"]["title"], "新模板")

    def test_rewrite_receipt_requires_changed_published_version(self):
        self.write(self.doc)
        version = self.read()["version"]
        draft = report.make_draft(self.output, version)
        batch = "a" * 32
        for value in [batch + ":1,3", batch + ":NUMBERS", "../:1"]:
            with self.assertRaises(ReviewError):
                report.apply_draft(self.repo, self.sha, "main", draft, resolved=value)
        self.assertNotIn("resolved", self.read())
        self.doc["report"]["pages"][0]["question"] = "刚好满额会怎样？"
        draft.write_text(json.dumps(self.doc), encoding="utf-8")
        report.apply_draft(self.repo, self.sha, "main", draft, resolved=batch + ":1,3")
        self.assertEqual(self.read()["resolved"], dict(batch=batch, source=version, numbers=[1, 3]))
        self.doc["report"]["title"] = "其他修改"
        self.write(self.doc)
        self.assertNotIn("resolved", self.read())

    def test_polish_never_exposes_an_unrelated_or_damaged_backup(self):
        self.doc["status"] = "legacy"
        self.write(self.doc)
        initial = self.read()
        draft = report.make_draft(self.output, initial["version"], polish="summary")
        self.doc["report"]["title"] = "改写后的标题"
        draft.write_text(json.dumps(self.doc))
        backup = report.apply_draft(self.repo, self.sha, "main", draft, polish="summary")
        published = self.read()
        self.assertEqual(published["original"]["version"], initial["version"])
        backup.write_text("corrupt")
        self.assertNotIn("original", self.read())
        marker = backup.parent / f"main.{published['version']}.polished"
        marker.write_text("../other " + initial["version"])
        self.assertNotIn("original", self.read())
        self.assertEqual(self.read()["report"], self.doc["report"])

    def test_bad_draft_keeps_original_and_can_be_fixed(self):
        self.write(self.doc)
        original = self.output.read_bytes()
        draft = report.make_draft(self.output, self.read()["version"])
        draft.write_text("{")
        with self.assertRaisesRegex(ReviewError, "JSON"):
            report.apply_draft(self.repo, self.sha, "main", draft)
        for field in ("page", "snapshot", "ratings", "evidence"):
            doc = copy.deepcopy(self.doc)
            if field == "page":
                doc["report"]["pages"][0]["id"] = "other"
                doc["report"].pop("readingPath", None)
            elif field == "snapshot":
                doc["snapshot"]["compareMode"] = "range"
            elif field == "ratings":
                del doc["report"]["fileReviews"]
            else:
                doc["sources"][0]["lines"] = [1, 99999]
            draft.write_text(json.dumps(doc))
            with self.subTest(field=field), self.assertRaises(ReviewError):
                report.apply_draft(self.repo, self.sha, "main", draft)
            self.assertEqual(self.output.read_bytes(), original)
            self.assertTrue(draft.exists())

    def rewrite(self):
        self.write(self.doc)
        version = self.read()["version"]
        file = self.repo / "src/discount.ts"
        file.write_text("\n"*7 + "if (total >= 90) {\n  discount();\n}\n")
        self.git("add", ".")
        self.git("commit", "--amend", "-m", "revised")
        head = self.git("rev-parse", "HEAD")
        params = dict(path=str(self.repo), sha=head)
        result = app.handle("/api/guide/candidates", params, "")
        self.assertEqual([(v["head"], v["name"]) for v in result["items"]], [(self.sha, "main")])
        details = app.handle("/api/guide/compare", dict(params, previous=self.sha, name="main"), "")
        self.assertEqual(details["origin"]["version"], version)
        self.assertEqual(details["affected"], ["new"])
        self.assertIn("boundary", details["claims"])
        self.assertEqual(details["delta"]["total"], 1)
        return head, details, report.location(self.repo, head, "main")

    def test_permanently_delete_inheritance_candidate_only(self):
        head, _, current = self.rewrite()
        current.parent.mkdir(parents=True, exist_ok=True)
        current.write_bytes(b"current report")
        sibling = self.output.with_name("another.json")
        sibling.write_bytes(b"another report")
        params = dict(path=str(self.repo), sha=head)

        def candidates(previous=""):
            result = app.handle("/api/guide/candidates", dict(params, previous=previous), "")
            return {item["name"]: item for item in result["items"]}

        item = candidates()["main"]
        old = dict(path=params["path"], sha=item["head"], name=item["name"], stamp=item["stamp"])
        self.output.write_bytes(self.output.read_bytes() + b"\n")
        original = self.output.read_bytes()
        with self.assertRaisesRegex(ReviewError, "刷新"):
            app.handle("/api/guide/delete-permanently", old, "")
        self.assertEqual(self.output.read_bytes(), original)
        old["stamp"] = candidates(self.sha)["main"]["stamp"]
        app.handle("/api/guide/delete-permanently", old, "")
        self.assertEqual(set(candidates()), {"another"})
        self.assertEqual(set(candidates(self.sha)), {"another"})
        self.assertEqual(list(self.output.parent.iterdir()), [sibling])
        self.assertEqual(current.read_bytes(), b"current report")
        self.assertEqual(sibling.read_bytes(), b"another report")

    def test_inherit_into_sections_checks_summary_links_and_target_evidence(self):
        head, info, target = self.rewrite()
        old = self.read()
        draft = inheritance.prepare(target, info, old)
        rev = json.loads(draft.read_bytes())["report"]["revision"]
        rev["confirmed"] = [dict(ref="new", reason="门槛变成 90，仍在第 8 行。")]
        rev["updates"] = [dict(page="summary", claim="cases")]
        doc = json.loads(CURRENT.read_text(encoding="utf-8"))
        doc["snapshot"] = info["snapshot"]
        doc["report"]["revision"] = rev
        draft.write_text(json.dumps(doc))
        with self.assertRaisesRegex(ReviewError, "正文"):
            inheritance.publish(target, draft, self.repo, info, old, require_sections=True)
        rev["updates"][0]["claim"] = "boundary"
        updated = json.dumps(doc, ensure_ascii=False).replace("100 元", "90 元").replace("99 元", "89 元")
        draft.write_text(updated.replace("101 元", "91 元"), encoding="utf-8")
        inheritance.publish(target, draft, self.repo, info, old, require_sections=True)
        self.assertEqual(report.load_report(self.repo, head, "main")["report"]["revision"], rev)

    def test_inherit_requires_review_and_never_overwrites(self):
        head, info, target = self.rewrite()
        original = self.output.read_bytes()
        old = self.read()
        draft = inheritance.prepare(target, info, old)
        doc = json.loads(draft.read_bytes())
        self.assertEqual([s["id"] for s in doc["sources"]], ["old"])
        self.assertEqual(report.listing(self.repo, head)["entries"], [])
        rev = doc["report"]["revision"]
        rev["updates"] = [dict(page="threshold", claim="boundary")]
        doc["sources"].append(self.doc["sources"][1])
        draft.write_text(json.dumps(doc))
        with self.assertRaisesRegex(ReviewError, "旧行号"):
            inheritance.publish(target, draft, self.repo, info, old)
        self.assertFalse(target.exists())
        rev["confirmed"] = [dict(ref="new", reason="门槛改为 90，条件仍在第 8 行。")]
        doc["report"]["claims"][0]["text"] = "条件改成了满 90 元。"
        doc["report"]["readingPath"] = [dict(pages=["stale"], bridge="旧路线")]
        with self.assertRaisesRegex(ReviewError, "readingPath"):
            protocol.validate(doc)
        doc["report"]["readingPath"][0]["pages"] = ["threshold"]
        draft.write_text(json.dumps(doc))
        pending = inheritance.prepare(target, info, old)
        pending.write_bytes(draft.read_bytes())
        inheritance.publish(target, draft, self.repo, info, old)
        self.assertFalse(draft.exists())
        self.assertEqual(report.load_report(self.repo, head, "main")["report"]["revision"], rev)
        with self.assertRaisesRegex(ReviewError, "已有同名"):
            inheritance.publish(target, pending, self.repo, info, old)
        self.assertTrue(pending.exists())
        self.assertEqual(self.output.read_bytes(), original)

    def test_inherit_rejects_stale_source_and_wrong_target(self):
        head, info, target = self.rewrite()
        old = self.read()
        draft = inheritance.prepare(target, info, old)
        doc = json.loads(draft.read_bytes())
        doc["report"]["revision"]["updates"] = [dict(page="threshold", claim="boundary")]
        doc["sources"].append(dict(self.doc["sources"][1], lines=[8, 9]))
        correct = json.dumps(doc)
        doc["snapshot"]["head"] = self.sha
        draft.write_text(json.dumps(doc))
        with self.assertRaises(ReviewError):
            inheritance.publish(target, draft, self.repo, info, old)
        self.doc["report"]["title"] = "changed"
        self.write(self.doc)
        draft.write_text(correct)
        with self.assertRaisesRegex(ReviewError, "旧报告已变化"):
            inheritance.publish(target, draft, self.repo, info, old)
        with self.assertRaisesRegex(ReviewError, "旧报告已变化"):
            inheritance.compare(self.repo, head, self.sha, "main", old["version"])
        self.assertFalse(target.exists())

    def test_inheritance_checks_both_sides_when_rebased(self):
        self.write(self.doc)
        self.git("commit", "--allow-empty", "-m", "another commit")
        head = self.git("rev-parse", "HEAD")
        result = inheritance.candidates(str(self.repo), head, self.sha)
        self.assertFalse(result["items"][0]["sameBase"])
        info, _ = inheritance.compare(self.repo, head, self.sha, "main")
        self.assertEqual(info["affected"], ["old"])
        self.assertEqual(info["origin"]["files"], 0)
        with self.assertRaises(ReviewError):
            inheritance.inspect_source(str(self.repo), head, head, "main")
        with self.assertRaises(ReviewError):
            inheritance.inspect_source(str(self.repo), head, self.sha, "../main")
    def test_polish_scope_backup_and_labels(self):
        doc = json.loads(EXAMPLE.read_text(encoding="utf-8"))
        doc["snapshot"] = self.doc["snapshot"]
        body = doc["report"]
        examples = body["brief"]["examples"]
        examples[1]["source"] = "配套说明 · 第 2 节"
        body["claims"][0]["materials"] = ["活动方案.md · 规则"]
        self.write(doc)
        version = self.read()["version"]
        original = self.output.read_bytes()
        self.assertEqual(report.listing(self.repo, self.sha)["entries"][0]["style"], "通俗直白")
        draft = report.make_draft(self.output, version, polish="summary")
        examples[1].update(input="另一场活动要求超过门槛。\n\n顾客消费正好 100 元。", label="严格门槛")
        next(c for c in body["claims"] if c["id"] == examples[1]["claim"])["text"] = "两版的实际折扣不同。"
        body["style"] = "专业简洁"
        body["title"] = "满额折扣包含临界值"
        body["brief"]["plan"][0]["label"] = "边界判断"
        body["claims"][0]["text"] = "订单达到活动门槛即享受折扣。"
        draft.write_text(json.dumps(doc))
        for scope in (None, "files", "all"):
            with self.assertRaisesRegex(ReviewError, "草稿路径"):
                report.apply_draft(self.repo, self.sha, "main", draft, polish=scope)
        for field, key, value in [(body["fileReviews"][0], "description", "不能动文件说明"),
                                  (body["brief"], "examples", examples[:1]),
                                  (body["brief"], "examples", examples[::-1]),
                                  (examples[1], "source", "替换来源"),
                                  (body["claims"][0], "materials", ["换份资料"]),
                                  (body["claims"][0], "kind", "inference"),
                                  (body["claims"][0], "refs", ["old"])]:
            previous = field[key]
            field[key] = value
            draft.write_text(json.dumps(doc))
            with self.assertRaisesRegex(ReviewError, "润色超出"):
                report.apply_draft(self.repo, self.sha, "main", draft, polish="summary")
            field[key] = previous
        self.assertEqual(self.output.read_bytes(), original)
        draft.write_text(json.dumps(doc))
        backup = report.apply_draft(self.repo, self.sha, "main", draft, polish="summary")
        self.assertEqual(backup.read_bytes(), original)
        self.assertEqual(report.listing(self.repo, self.sha)["entries"][0]["style"], "专业简洁")
        self.assertEqual(self.read()["report"], body)

    def test_file_only_polish_cannot_relabel_or_edit_summary(self):
        doc = json.loads(EXAMPLE.read_text(encoding="utf-8"))
        doc["snapshot"] = self.doc["snapshot"]
        self.write(doc)
        draft = report.make_draft(self.output, self.read()["version"], polish="files")
        doc["report"]["fileReviews"][0]["description"] = "满足门槛即可享有折扣。"
        invalid = copy.deepcopy(doc)
        invalid["report"]["style"] = "严谨学术"
        draft.write_text(json.dumps(invalid))
        with self.assertRaisesRegex(ReviewError, "润色超出"):
            report.apply_draft(self.repo, self.sha, "main", draft, polish="files")
        draft.write_text(json.dumps(doc))
        report.apply_draft(self.repo, self.sha, "main", draft, polish="files")
        self.assertEqual(self.read()["report"], doc["report"])

    def test_report_tags_and_invalid_reports_remain_discoverable(self):
        self.output.write_text("bad JSON")
        self.assertIsNone(report.listing(self.repo, self.sha)["entries"][0]["style"])
        doc = copy.deepcopy(self.doc)
        doc["report"]["style"] = "unknown"
        with self.assertRaises(ReviewError):
            protocol.validate(doc)
        path = report.new_path(self.repo, self.sha, "x"*40)
        self.assertRegex(path.stem, r"^x{40}-\d{10}-[a-f0-9]{8}$")
        with patch("sys.argv", ["report.py", "--repo", str(self.repo), "--head", self.sha]), \
                patch("sys.stderr"), self.assertRaises(SystemExit):
            report.main()

    def test_new_reports_get_distinct_agent_names(self):
        def submit(priority):
            file = report.new_path(self.repo, self.sha, "same-agent")
            doc = copy.deepcopy(self.doc)
            doc["report"]["fileReviews"] = [
                dict(path="src/discount.ts", priority=priority, reason="比较金额边界")]
            with file.open("x", encoding="utf-8") as stream:
                json.dump(doc, stream)
            return file.stem

        priorities = ["high", "low"]
        with ThreadPoolExecutor(max_workers=2) as workers:
            names = list(workers.map(submit, priorities))
        listed = report.listing(self.repo, self.sha)["entries"]
        self.assertEqual(sorted(names), [e["name"] for e in listed])
        for name, priority in zip(names, priorities):
            doc = report.load_report(self.repo, self.sha, name)
            self.assertEqual(priority, doc["report"]["fileReviews"][0]["priority"])
        with self.assertRaises(ReviewError):
            report.new_path(self.repo, self.sha, "../elsewhere")

    def test_display_label_is_separate_from_the_report_and_edit_version(self):
        path = report.new_path(self.repo, self.sha, "codex", "  性能评审  ")
        path.write_text(json.dumps(self.doc))
        before = path.read_bytes()
        version = report.load_report(self.repo, self.sha, path.stem)["version"]
        draft = report.make_draft(path, version)
        def entry():
            return report.listing(self.repo, self.sha)["entries"][0]

        self.assertEqual(entry()["label"], "性能评审")
        params = dict(path=str(self.repo), sha=self.sha, name=path.stem, stamp=entry()["stamp"],
                      previous="性能评审", label="业务讲解")
        app.handle("/api/guide/rename", params, "")
        self.assertEqual(entry()["label"], "业务讲解")
        self.assertEqual(entry()["stamp"], params["stamp"])
        self.assertEqual(path.read_bytes(), before)
        with self.assertRaisesRegex(ReviewError, "刷新"):
            app.handle("/api/guide/rename", params, "")
        for label in ["a\nb", "x"*81]:
            with self.assertRaises(ReviewError):
                report.save_label(path, label)
        params.update(previous="业务讲解", label="")
        app.handle("/api/guide/rename", params, "")
        self.assertEqual(entry()["label"], "")
        self.assertFalse(report.label_path(path).exists())
        self.doc["report"]["title"] = "改写之后"
        draft.write_text(json.dumps(self.doc))
        report.apply_draft(self.repo, self.sha, path.stem, draft)
        with self.assertRaisesRegex(ReviewError, "刷新"):
            app.handle("/api/guide/rename", params, "")

    def test_new_report_label_cli_and_deletion(self):
        with patch("sys.argv", ["report.py", "--repo", str(self.repo), "--head", self.sha,
                                "--new", "codex", "--label=性能评审"]), patch("builtins.print") as output:
            report.main()
        path = Path(output.call_args.args[0])
        self.assertEqual(report.read_label(path), "性能评审")
        self.assertEqual(report.listing(self.repo, self.sha)["entries"], [])
        path.write_text(json.dumps(self.doc))
        report.delete(str(self.repo), self.sha, path.stem, report.revision(path))
        self.assertFalse(report.label_path(path).exists())

    def test_permanent_delete_checks_revision_and_requires_new_confirmation(self):
        self.write(self.doc)
        params = dict(path=str(self.repo), sha=self.sha, name="main")
        def entries():
            return report.listing(self.repo, self.sha)["entries"]

        params["stamp"] = entries()[0]["stamp"]
        self.doc["report"]["title"] = "replaced by another writer"
        self.write(self.doc)
        with self.assertRaisesRegex(ReviewError, "刷新"):
            app.handle("/api/guide/delete-permanently", params, "")
        params["stamp"] = entries()[0]["stamp"]
        with self.assertRaises(ReviewError):
            app.handle("/api/guide/delete-permanently", dict(params, name="../main"), "")
        for obsolete in ("/api/guide/delete", "/api/guide/restore"):
            with self.assertRaisesRegex(ReviewError, "接口不存在"):
                app.handle(obsolete, params, "")
        self.assertEqual(self.read()["report"]["title"], "replaced by another writer")
        result = app.handle("/api/guide/delete-permanently", params, "")
        self.assertEqual(result, {"deleted": "main"})
        self.assertEqual(list(self.output.parent.iterdir()), [])
        with self.assertRaisesRegex(ReviewError, "刷新"):
            app.handle("/api/guide/delete-permanently", params, "")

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
