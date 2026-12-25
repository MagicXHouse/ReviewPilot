"use strict";

// No browser dependencies. Load the reader without starting its refresh timer.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
const events = {addEventListener(){}};
const context = {$:()=>({}),setTimeout(){},document:events,window:events,structuredClone};
vm.runInNewContext(fs.readFileSync(path.join(__dirname,"../web/questions.js"),"utf8"),context);
vm.runInNewContext(fs.readFileSync(path.join(__dirname,"../web/preferences.js"),"utf8"),context);
vm.runInNewContext(fs.readFileSync(path.join(__dirname,"../web/appendices.js"),"utf8"),context);
vm.runInNewContext(fs.readFileSync(path.join(__dirname,"../web/reader.js"),"utf8"),context);
const {chapterStatus,indexTerms} = context;

test("source questions retain the exact version and side even outside the diff",()=>{
  const item={number:3,view:"source",part:"code",pageId:"source/caller",blockId:"caller",
    path:"src/old.ts",base:"prev",head:"next",ranges:{base:[[8,10]]},quote:"return value;",
    understood:false,version:"one",question:"还有哪些入口？"};
  const [copy]=context.questionBatch([item],false,"two");
  assert.equal(copy.blockId,"caller");
  assert.equal(copy.base,"prev");
  assert.equal(copy.ranges.base[0][0],8);
  assert.equal(copy.reportChanged,true);
});

test("question anchors retain their original selection and reject stale or ambiguous matches",()=>{
  const text = "第一次读到  满额优惠  和第二次满额优惠";
  const start = text.indexOf("  ");
  const item = {...context.questionAnchor(text,start,start+8),version:"v1"};
  assert.equal(item.quote,"满额优惠");
  assert.equal(context.questionOffset(text,item,"v1"),start+2);
  assert.equal(context.questionOffset("引言"+text,item,"v1"),start+4);
  assert.equal(context.questionOffset("引言"+text+text,item,"v1"),-1);
  assert.equal(context.questionOffset(text,item,"v2"),-1);
  assert.equal(context.questionAnchor(text,start,start+2),null);
});

test("only explicitly understood questions are eligible for the rewrite task",()=>{
  const sample = {location:"第 1 章",pageId:"intro",claimId:"limit",quote:"100 元",version:"v1"};
  const items = [{...sample,number:1,question:"为何等于也打折？",understood:false},
    {...sample,number:2,question:"99 元呢？",understood:true,version:"v2"}];
  const answers = context.questionBatch(items,false,"v2");
  const edits = context.questionBatch(items,true,"v2");
  assert.equal(answers.length,1);
  assert.equal(answers[0].reportChanged,true);
  assert.equal(answers[0].question,items[0].question);
  assert.equal(edits.length,1);
  assert.equal(edits[0].number,2);
  assert.equal(edits[0].question,items[1].question);
  assert.equal(edits[0].claimId,"limit");
  assert.equal(edits[0].reportChanged,false);
  items[1].understood = false;
  assert.equal(context.questionBatch(items,true,"v2").length,0);
  assert.equal(context.questionBatch(items,false,"v2").length,2);
});

test("a publication clears only matching, still-understood questions from the exact batch",()=>{
  const q = {batch:"task",batchVersion:"v1",understood:true};
  const list = [q,{...q,understood:false},{...q,batch:"older"},{...q,batchVersion:"other"},
    {...q,batch:undefined},q].map((item,i)=>({...item,number:i+1}));
  assert.equal(context.remainingQuestions(list,undefined),list);
  const receipt = {batch:"task",source:"v1",numbers:[1,2,3,4,5]};
  const kept = context.remainingQuestions(list,receipt);
  assert.deepEqual(kept.map(q=>q.number),[2,3,4,5,6]);
  assert.deepEqual(context.remainingQuestions(kept,receipt),kept);
});

test("file coverage counts described paths, not reports or versions",()=>{
  const report = {fileReviews:[{path:"a",description:"说明"},{path:"b",priority:"high"}]};
  assert.equal(context.fileCoverage(report,2),"已说明 1 / 2 个文件");
  report.fileReviews[1].description = "另一份说明";
  assert.equal(context.fileCoverage(report,2),"已说明 2 / 2 个文件");
  assert.equal(context.fileCoverage({},2),"已说明 0 / 2 个文件");
});

test("historical choices describe when a backup was made and distinguish same-second copies",()=>{
  const entry = {time:new Date(2026,11,23,15,54,59).getTime()};
  assert.match(context.backupLabel(entry,0),/上一版.*2026-12-23 15:54:59 更新前/);
  assert.notEqual(context.backupLabel(entry,1),context.backupLabel(entry,0));
});

test("published polish and its original take precedence over legacy drafts",()=>{
  const original = {version:"v1",report:{title:"原文"}};
  const data = {version:"v2",report:{title:"新版"},original};
  const versions = context.reportEditions(data,{edits:[{pageId:"",id:"title",before:"新版",after:"旧稿"}]});
  assert.equal(versions.original,original);
  assert.equal(versions.polished,data);
  assert.equal(versions.polished.report.title,"新版");
});

test("pre-existing browser drafts remain readable without rewriting source, evidence or ratings",()=>{
  const report = JSON.parse(fs.readFileSync(path.join(__dirname,"legacy-summary.json"))).report;
  report.brief.example = report.brief.examples[0];
  delete report.brief.examples;
  const data = {report,version:"v"};
  const original = structuredClone(data);
  const c = report.claims[0], f = report.fileReviews[0];
  const edits = [
    {pageId:"",id:"claim/"+c.id+"/text",before:c.text,after:"先解释原因。",by:"user"},
    {pageId:"",id:"example/input",before:report.brief.example.input,after:"输入 100 元。"},
    {pageId:"file/"+f.path,id:"description",before:f.description,after:"文件用途。",by:"agent"},
    {pageId:"file/"+f.path,id:"priority",before:f.priority,after:"low"},
    {pageId:"",id:"title",before:"失效的原文",after:"错误的覆盖"}
  ];
  const saved = {edits,pending:{ticket:"stale"}};
  const {polished} = context.reportEditions(data,saved);
  assert.equal(polished.report.claims[0].text,"先解释原因。");
  assert.equal(polished.report.brief.example.input,"输入 100 元。");
  assert.equal(polished.report.fileReviews[0].description,"文件用途。");
  assert.equal(polished.report.fileReviews[0].priority,f.priority);
  assert.equal(polished.report.title,report.title);
  assert.deepEqual(polished.report.claims[0].refs,c.refs);
  assert.notEqual(polished.version,data.version);
  assert.deepEqual(data,original);
  assert.equal(saved.pending.ticket,"stale");
  assert.equal(context.reportEditions(data,{edits:edits.slice(3)}).polished,undefined);
  assert.equal(context.reportEditions(data,null).polished,undefined);
});

test("multiple examples retain their order and legacy edits cannot affect a second example",()=>{
  const report = JSON.parse(fs.readFileSync(path.join(__dirname,"legacy-summary.json"))).report;
  const examples = context.briefExamples(report.brief);
  assert.equal(examples.length,2);
  assert.equal(context.briefExamples({example:examples[0]})[0],examples[0]);
  const data = {report,version:"v"};
  const edits = [{pageId:"",id:"example/input",before:examples[0].input,after:"旧版示例"}];
  const updated = context.reportEditions(data,{edits}).polished.report.brief;
  assert.equal(updated.examples[0].input,edits[0].after);
  assert.deepEqual(updated.examples[1],examples[1]);
  report.brief.examples = [];
  assert.equal(context.briefExamples(report.brief).length,0);
  assert.equal(context.reportEditions(data,{edits}).polished,undefined);
});

test("new reports use a standalone summary and per-file notes, not hidden chapters",()=>{
  const prompts = JSON.parse(fs.readFileSync(path.join(__dirname,"../web/tasks.json"),"utf8"));
  assert.ok(!prompts.audit);
  for (const field of ["report.lead[0]","report.sections","report.secondaryTags","claims",
    "highlight","links","related","searches"]) {
    assert.ok(prompts.create.brief.includes(field));
  }
  assert.match(prompts.create.detail,/description/);
  for (const field of ["priority","reason","high","medium","low"]) {
    assert.ok(prompts.create.priorities.includes(field));
  }
  assert.match(prompts.rate.action,/保留全部已有评级/);
  assert.match(prompts.answer.questions.format,/ranges.base/);
});

test("commit cards keep a single tag separate from reading priority and respect manual overrides",()=>{
  const auto = {tag:"测试",priority:"low",summary:"增加对照用例。",reason:"已有覆盖"};
  const one = {sha:"aaaa",title:"unit test",card:{auto,manual:{priority:"high"}}};
  const two = {sha:"bbbb",title:"修复崩溃",card:{auto,manual:{tag:"修复",reason:"检查空指针"}}};
  const old = {sha:"cccc",title:"older"};
  const filter = (query,tag="",priority="")=>Array.from(context.filterCommits([one,two,old],one,query,tag,priority),c=>c.sha);
  assert.equal(context.commitDetails(one.card).reason,undefined);
  assert.equal(context.commitDetails(two.card).reason,"检查空指针");
  assert.deepEqual(filter("对照","测试","high"),["aaaa"]);
  assert.deepEqual(filter("","修复","high"),[]);
  assert.deepEqual(filter("空指针","修复"),["bbbb"]);
  assert.deepEqual(filter("","none"),["cccc"]);
  assert.deepEqual(filter("unit test"),["aaaa"]);
  const p = JSON.parse(fs.readFileSync(path.join(__dirname,"../web/tasks.json"),"utf8"));
  const task = context.taggingTask(p,{path:"D:\\my repo",cardConfig:{cli:"D:\\commit_cards.py"}},[one.sha]);
  assert.ok(task.includes(one.sha) && !task.includes(two.sha));
  assert.match(task,/--repo 'D:\\my repo' --head HEAD_SHA/);
  assert.match(task,/commitCard/);
  assert.match(task,/验收口径/);
  assert.doesNotMatch(task,/--new AGENT/);
});

test("history explains each commit label and shows the current reason alongside report status",()=>{
  const priorities = {high:"重点阅读",medium:"一般阅读",low:"快速浏览"};
  for (const tag of ["功能","重构","性能","修复","防护","测试","诊断","工程"]) {
    const [label] = context.commitBadges({card:{auto:{tag}}},priorities);
    assert.equal(label.term,tag);
    assert.ok(label.definition);
  }
  for (const priority of Object.keys(priorities)) {
    const auto = {tag:"测试",priority,reason:"改变计时范围"};
    const badges = context.commitBadges({card:{auto},reportCount:3},priorities);
    assert.deepEqual(Array.from(badges,b=>b.term),["测试",priorities[priority],"有报告"]);
    assert.ok(badges[1].definition);
    assert.equal(badges[1].example,auto.reason);
    assert.match(badges[2].definition,/3 份/);
  }
  const card = {auto:{tag:"修复",priority:"high",reason:"旧原因"},manual:{tag:"防护",priority:"low"}};
  const badges = context.commitBadges({card,reportCount:0},priorities);
  assert.deepEqual(Array.from(badges,b=>b.term),["防护","快速浏览","无报告"]);
  assert.equal(badges[1].example,undefined);
  card.manual.reason = "只影响异常路径";
  assert.equal(context.commitBadges({card},priorities)[1].example,card.manual.reason);
  assert.deepEqual(Array.from(context.commitBadges({reportCount:0}),b=>b.term),["无报告"]);
  assert.equal(context.commitBadges({}).length,0);
});

test("batch tagging selects both ends in filtered history order and skips existing labels",()=>{
  const items = [
    {sha:"a",title:"outside"},
    {sha:"b",title:"render legacy",card:{auto:{summary:"只有摘要"}}},
    {sha:"c",title:"hidden"},
    {sha:"d",title:"render tests",card:{auto:{tag:"测试"}}},
    {sha:"e",title:"render manually tagged",card:{manual:{tag:"防护"}}},
    {sha:"f",title:"render invalid",card:{error:"读取失败"}},
    {sha:"g",title:"render new"},
    {sha:"h",title:"render outside"}
  ];
  const visible = context.filterCommits(items,null,"render","","");
  const range = (from,to)=>Array.from(context.taggingRange(visible,from,to),c=>[c.sha,c.skip]);
  const expected = [["b",""],["d","已标注"],["e","已标注"],["f","标注异常"],["g",""]];
  assert.deepEqual(range("b","g"),expected);
  assert.deepEqual(range("g","b"),expected);
  assert.deepEqual(range("g","g"),[["g",""]]);
  assert.deepEqual(range("c","g"),[]);
  assert.deepEqual(range("b",""),[]);
});

test("a reading goal is optional quoted context and does not extend the commit list",()=>{
  const p = JSON.parse(fs.readFileSync(path.join(__dirname,"../web/tasks.json"),"utf8"));
  const repo = {path:"D:\\repo",cardConfig:{cli:"D:\\commit_cards.py"}};
  const heads = ["a".repeat(40),"b".repeat(40)];
  const goal = '  判断「性能」是否可比，重点看"计时"\n'+"c".repeat(40)+"  ";
  const task = context.taggingTask(p,repo,heads,goal);
  assert.deepEqual(task.match(/^[0-9a-f]{40}$/gm),heads);
  assert.ok(task.includes(p.tagging.purpose+"\n"+JSON.stringify(goal.trim())));
  assert.ok(task.includes(p.create.card) && task.includes(p.tagging.save));
  const plain = context.taggingTask(p,repo,heads);
  assert.equal(context.taggingTask(p,repo,heads," \n "),plain);
  assert.ok(!plain.includes(p.tagging.purpose));
});

test("full report tasks use the target's manual label first, or classify from evidence in one task",()=>{
  const p = JSON.parse(fs.readFileSync(path.join(__dirname,"../web/tasks.json"),"utf8"));
  const tags = ["功能","重构","性能","修复","防护","测试","诊断","工程"];
  const hint = (card,scope={})=>context.reportTagHint(p.tagHints,scope,card,tags);
  const card = {manual:{tag:"防护"},auto:{tag:"测试"}};
  assert.match(hint(card),/人工.*防护/);
  assert.doesNotMatch(hint(card),/测试/);
  assert.match(hint({auto:card.auto,manual:{priority:"low"}}),/自动.*测试.*核实/);
  assert.match(hint({auto:{summary:"只有摘要"}}),/自行|先分析/);
  assert.equal(hint(null),p.tagHints.unknown);
  assert.equal(hint({manual:{tag:"../other"}}),p.tagHints.unknown);
  assert.equal(hint(card,{compareMode:"range"}),p.tagHints.range);
  for (const kind of ["create","inherit","upgrade"]) {
    const rules = context.writingInstructions(p,kind,null,hint(card));
    assert.ok(rules.includes(hint(card)) && rules.indexOf(p.create.routing)<rules.indexOf(p.create.brief));
    assert.match(rules.join("\n"),/references\/angles\/.*\.md/);
  }
  for (const kind of ["files","rate","polish"]) {
    const rules = context.writingInstructions(p,kind,null,hint(card));
    assert.ok(!rules.includes(p.create.routing) && !rules.includes(hint(card)));
  }
  assert.ok(!context.writingInstructions(p,"upgrade",[{}],hint(card)).includes(hint(card)));
  assert.ok(!context.taggingTask(p,{path:"repo",cardConfig:{cli:"tool"}},["abc"]).includes(p.create.routing));
});

test("generation, inheritance and updates share the same explanation rules",()=>{
  const prompts = JSON.parse(fs.readFileSync(path.join(__dirname,"../web/tasks.json"),"utf8"));
  const {reader,brief,detail} = prompts.create;
  for (const kind of ["create","inherit","upgrade"]) {
    const rules = context.writingInstructions(prompts,kind,null);
    assert.equal(rules.pop(),prompts.create.card);
    assert.deepEqual([...rules],[prompts[kind].action,prompts.clarity,prompts.create.routing,reader,brief,detail]);
    assert.doesNotMatch(rules.join("\n"),/分钟|\d+ 字|一句话|每个文件一段|字段上限/);
  }
  assert.match(prompts.clarity,/统计对象.*单位.*条件/);
  assert.match(prompts.clarity,/易混术语/);
  assert.match(brief,/谁要开启或适配/);
  assert.match(brief,/谁在什么场景做了什么/);
  assert.match(detail,/新增文件.*为什么/);
  assert.match(detail,/可分段/);
  assert.match(prompts.create.materialPolicy,/claim\.materials/);
  assert.match(prompts.polish.summary,/examples/);
  assert.deepEqual([...context.writingInstructions(prompts,"files",null)],
    [prompts.files.action,prompts.clarity,detail]);
});

test("answers and rewrites keep context without asking for a full report",()=>{
  const prompts = JSON.parse(fs.readFileSync(path.join(__dirname,"../web/tasks.json"),"utf8"));
  for (const kind of ["answer","upgrade"]) {
    const rules = context.writingInstructions(prompts,kind,[{number:1}]);
    assert.deepEqual([...rules],[prompts[kind].questions.action,prompts.clarity]);
  }
  assert.match(prompts.upgrade.questions.action,/场景.*条件.*原因.*反例/);
  assert.match(prompts.upgrade.questions.action,/上一步.*下一步/);
  assert.match(prompts.answer.questions.action,/触发条件.*结果/);
  assert.match(prompts.upgrade.questions.action,/独立核实/);
  assert.match(prompts.polish.action,/不得补造/);
  for (const kind of ["polish","rate"]) {
    assert.deepEqual([...context.writingInstructions(prompts,kind,null)],[prompts[kind].action]);
  }
});

test("summary guidance survives a custom reader rule and stays out of partial tasks",()=>{
  const p = JSON.parse(fs.readFileSync(path.join(__dirname,"../web/tasks.json"),"utf8"));
  assert.match(p.create.reader,/数量关系.*上一步.*验证/);
  assert.match(p.create.reader,/只读正文自检.*未验证.*不输出自检清单/);
  assert.match(p.clarity,/业务对象.*字母/);
  p.create.reader = "仓库已采用的讲解方式";
  for (const kind of ["create","inherit","upgrade"]) {
    const rules = context.writingInstructions(p,kind,null);
    assert.ok(rules.includes(p.create.reader));
    assert.match(rules.join("\n"),/report\.lead.*问题.*怎么解决.*适用范围.*局限/);
    assert.match(rules.join("\n"),/操作前后.*对象身份.*存放位置/);
  }
  for (const [kind,questions] of [["files"],["rate"],["polish"],["answer",[{}]],["upgrade",[{}]]]) {
    const rules = context.writingInstructions(p,kind,questions);
    assert.ok(!rules.includes(p.create.reader) && !rules.includes(p.create.brief));
  }
});

test("whole-change questions share a batch with selections without fabricating a quote",()=>{
  const base = "a".repeat(40), head = "b".repeat(40);
  const overall = {part:"overall",number:1,location:"整体疑问",version:"v1",understood:false,
    question:"为什么这次只加测试？",base,head,compareMode:"range",commitTitle:"变更",answer:"私下记录"};
  const local = {number:2,question:"什么含义？",quote:"一次",claimId:"why",version:"v2",understood:false};
  const [first,second] = context.questionBatch([overall,local],false,"v2");
  assert.equal(first.part,"overall");
  assert.equal(first.compareMode,"range");
  assert.equal(first.base,base);
  assert.equal(first.head,head);
  assert.equal(first.reportChanged,true);
  assert.equal(context.overallLocation(overall),"aaaaaaaaaa → bbbbbbbbbb · 变更");
  assert.equal(context.questionOffset("任意文本",overall,"v1"),-1);
  for (const field of ["answer","path","ranges","quote","claimId","pageId"]) assert.ok(!(field in first));
  assert.equal(second.claimId,"why");
  assert.equal(second.quote,"一次");
  Object.assign(overall,{understood:true,batch:"b",batchVersion:"v2"});
  const rewrite = context.questionBatch([overall,local],true,"v2");
  assert.equal(rewrite.length,1);
  assert.equal(rewrite[0].part,"overall");
  const items = [overall,local];
  const keep = context.remainingQuestions(items,{batch:"b",source:"v2",numbers:[1]});
  const saved = context.archiveQuestions(items,q=>!keep.includes(q),true,100);
  assert.ok(saved[0].rewritten && saved[0].archivedAt);
  assert.equal(saved[1],local);
  assert.equal(context.questionBatch(saved,true,"v2").length,0);
});

test("whole-change questions are searchable, answerable and archivable before a report exists",()=>{
  const data = memoryStorage(), prefix = "rp:questions:repo/", sha = "b".repeat(40);
  const scope = prefix+sha+"/", key = scope+"@pending";
  const q = {part:"overall",head:sha,version:"",number:1,question:"谁要改配置？",understood:false};
  data.set(key,JSON.stringify([q,{...q,number:2,question:"如何验证？"}]));
  const rows = ()=>context.historyEntries(context.localStorage,prefix).entries;
  const first = rows().find(r=>r.item.number===1);
  assert.equal(first.part,"overall");
  assert.ok(context.replaceHistoryItem(context.localStorage,first,context.withAnswer(q,"本地回答")));
  const archived = context.archiveQuestions(JSON.parse(data.get(key)),item=>item.number===1,false,100);
  data.set(key,JSON.stringify(archived));
  context.attachPendingQuestions(scope,"published",false);
  assert.equal(rows().length,2);
  assert.equal(rows().find(r=>r.status==="waiting").report,"published");
  const result = context.filterHistory(rows(),{part:"overall",query:"本地回答",status:"archived"});
  assert.equal(result.length,1);
  assert.equal(result[0].key,key);
  const prompts = JSON.parse(fs.readFileSync(path.join(__dirname,"../web/tasks.json"),"utf8"));
  const sample = JSON.parse(context.analysisPrompt(prompts.history,result,true).split("\n").at(-1));
  assert.equal(sample.source,"整体疑问");
  assert.equal(sample.question,q.question);
  assert.ok(!("quote" in sample) && !("answer" in sample));
  assert.match(prompts.answer.questions.format,/overall/);
  assert.match(prompts.upgrade.questions.action,/整体疑问.*摘要/);
});

test("question batches retain old and new line segments and the renamed path",()=>{
  const rows = [{old:5,new:10},{old:6},{new:11},{new:23}].map(dataset=>({dataset}));
  const ranges = context.diffRanges(rows);
  assert.deepEqual(JSON.parse(JSON.stringify(ranges)),{base:[[5,6]],head:[[10,11],[23,23]]});
  const q = {number:2,part:"code",path:"new.ts",previous:"old.ts",head:"h",base:"b",ranges,understood:false};
  const [code,description] = context.questionBatch([q,{...q,path:"other.ts",part:"description",ranges:undefined}],false,"");
  assert.equal(code.previous,"old.ts");
  assert.equal(code.ranges.head[1][0],23);
  assert.equal(description.path,"other.ts");
  assert.equal(description.part,"description");
});

test("local materials stay optional and have task-specific verification instructions",()=>{
  const prompts = JSON.parse(fs.readFileSync(path.join(__dirname,"../web/tasks.json"),"utf8"));
  const items = [{kind:"file",path:"D:\\方案 v2\\需求.md"},{kind:"folder",path:"/tmp/docs 'v2'"}];
  for (const [kind,focus] of [["create","业务问题"],["upgrade","当前报告"],["inherit","旧版"]]) {
    assert.equal(context.materialInstructions([],prompts,kind).length,0);
    const [list,policy,action] = context.materialInstructions(items,prompts,kind);
    assert.deepEqual(list.split("\n").slice(1).map(line=>JSON.parse(line)),
      [{"文件":items[0].path},{"文件夹":items[1].path}]);
    for (const key of ["设计意图","Git 快照","设计偏差","sources","无法读取"]) assert.ok(policy.includes(key));
    assert.ok(action.includes(focus));
    assert.ok(!context.materialInstructions(items.slice(1),prompts,kind).join("\n").includes("需求.md"));
  }
});

test("figure selections keep row and column or branch in both task types",()=>{
  const table={type:"table",row:2,column:3,header:"实际更新"};
  const flow={type:"flow",step:5,branch:2};
  assert.match(context.figureLabel(table),/第 2 行.*第 3 列.*实际更新/);
  assert.equal(context.figureLabel(flow),"步骤 5 · 分支 2");
  const q={location:"摘要",version:"v1",question:"这里怎么理解？",claimId:"load"};
  const items=[{...q,number:1,quote:"5000",figure:table,understood:false},
    {...q,number:2,quote:"计时",figure:flow,understood:true}];
  assert.equal(context.questionBatch(items,false,"v1")[0].figure,table);
  assert.equal(context.questionBatch(items,true,"v1")[0].figure,flow);
});

test("appendix and glossary targets remain distinct and travel with the exact question",()=>{
  const entries = context.appendixEntries({appendices:[{id:"batch",title:"合批过程",category:"原理",claims:["merge"]}],
    glossary:[{term:"batch",definition:"一批",appendix:"batch"}]});
  assert.equal(entries.get("appendix/batch").title,"合批过程");
  assert.equal(entries.get("term/batch").word.appendix,"batch");
  assert.equal(context.appendixEntries({}).size,0);
  const prefix="rp:questions:D:/demo/";
  const key=prefix+"a".repeat(40)+"/report";
  const questions = [...entries].map(([pageId,entry],i)=>({view:"appendix",part:"appendix",pageId,
    appendixId:entry.appendixId,term:entry.term,quote:"原文",number:i+1,location:entry.title,
    version:"v1",understood:false,question:"什么意思？",claimId:i ? undefined : "merge"}));
  const batch=context.questionBatch(questions,false,"v2");
  assert.equal(batch[0].appendixId,"batch");
  assert.equal(batch[0].claimId,"merge");
  assert.equal(batch[1].term,"batch");
  assert.equal(batch[1].reportChanged,true);
  const storage={length:1,key:()=>key,getItem:()=>JSON.stringify(questions)};
  const {entries:history}=context.historyEntries(storage,prefix);
  assert.equal(context.filterHistory(history,{part:"appendix",query:""}).length,2);
  assert.equal(context.filterHistory(history,{part:"summary",query:""}).length,0);
});

test("prompts explain when to use structured figures and where to integrate answers",()=>{
  const p=JSON.parse(fs.readFileSync(path.join(__dirname,"../web/tasks.json"),"utf8"));
  assert.match(p.create.reader,/原有能力.*缺口.*本次/);
  for (const name of ["table","flow","glossary","appendices"]) assert.ok(p.create.brief.includes(name));
  assert.match(p.answer.questions.action,/原编号.*整体疑问/);
  assert.match(p.answer.questions.format,/appendixId.*term/);
  assert.match(p.upgrade.questions.action,/正文.*glossary.*附录.*fileReviews/);
  assert.match(p.clarity,/参数.*选择依据/);
});

test("glossary prefers the longest literal term and respects identifier boundaries",()=>{
  const scale = {term:"相机倍率",aliases:["screenScale","scale.x"]};
  const {pattern,words} = indexTerms([{term:"相机"},scale,{term:"C++"}]);
  assert.deepEqual(Array.from("相机倍率与相机 screenScale myscreenScale scale.x scaleAx C++".matchAll(pattern),m=>m[0]),
    ["相机倍率","相机","screenScale","scale.x","C++"]);
  assert.equal(words.get("screenScale"),scale);
  assert.equal(indexTerms(),null);
});

test("preserve legacy progress and distinguish reading from review",()=>{
  const status = value=>({...chapterStatus({"p/a":value},"a")});
  assert.deepEqual(status("read"),{read:true,flag:false});
  assert.deepEqual(status("flag"),{read:false,flag:true});
  assert.deepEqual(status({read:true,flag:true}),{read:true,flag:true});
  assert.deepEqual(status(undefined),{read:false,flag:false});
});

function memoryStorage() {
  const data = new Map();
  context.localStorage = {get length(){return data.size;}, key:i=>[...data.keys()][i],
    getItem:key=>data.get(key) ?? null, setItem:(k,v)=>data.set(k,v),
    removeItem:key=>data.delete(key)};
  return data;
}

test("language defaults follow the reader while business knowledge follows the repository",()=>{
  memoryStorage();
  const a = context.loadPreferences("alpha");
  assert.equal(a.level,"资深开发者");
  assert.equal(a.familiarity,"完全陌生");
  context.storePreferences("alpha",{...a,style:"专业简洁",familiarity:"领域专家",topics:["内存","内存","未知"]});
  const b = context.loadPreferences("beta");
  assert.equal(b.style,"专业简洁");
  assert.equal(b.familiarity,"完全陌生");
  assert.ok(!b.topics.includes("内存"));
  context.storePreferences("beta",{...b,custom:"只讲必要背景",topics:[]});
  const restored = context.loadPreferences("alpha");
  assert.equal(restored.familiarity,"领域专家");
  assert.deepEqual([...restored.topics],["内存"]);
  assert.equal(restored.custom,"只讲必要背景");
  assert.equal(context.loadPreferences("beta").topics.length,0);
  restored.topics.push("性能");
  assert.equal(context.loadPreferences("alpha").topics.length,1);
  assert.equal(context.normalizePreferences({style:"unknown"}).style,"通俗直白");
});

test("each choice has writing guidance and custom text stays quoted",()=>{
  const prompts = JSON.parse(fs.readFileSync(path.join(__dirname,"../web/tasks.json"),"utf8"));
  const choices = vm.runInNewContext("preferenceChoices",context);
  for (const [key,[label,...values]] of Object.entries(choices)) {
    for (const option of values) {
      const result = context.preferenceInstructions(context.normalizePreferences({
        [key]:option,custom:"a\n\"b"
      }),prompts.preferences);
      assert.ok(result.includes(label+" · "+option) && result.includes(prompts.preferences[option]));
      assert.ok(!result.includes("undefined"));
      assert.ok(result.includes(JSON.stringify("a\n\"b")));
    }
  }
  assert.equal(prompts.independent,undefined);
  assert.equal(prompts.answer.action,undefined);
  assert.ok(prompts.answer.questions && prompts.polish);
});

test("new labels survive an edit, legacy labels stay readable and duplicates are distinct",()=>{
  const item = {name:"codex-1751234567-1234abcd",stamp:"1770000000000000000-1-1",style:"专业简洁"};
  assert.match(context.reportLabel(item),/^Codex · 专业简洁 · /);
  assert.equal(context.reportLabel(item),context.reportLabel({...item,stamp:"1711111111111111111-0-1"}));
  assert.match(context.reportLabel({...item,name:"main"}),/^历史报告 · /);
  assert.match(context.reportLabel({...item,name:"claude-0123456789abcdef"}),/^Claude · /);
  const pair = context.reportLabels([item,{...item,name:"codex-1751234567-abcdef12"}]);
  assert.notEqual(pair[0],pair[1]);
  assert.match(pair[0],/^Codex 1 · /);
  assert.match(pair[1],/^Codex 2 · /);
});

test("display names distinguish agents and do not change their stable IDs",()=>{
  const first = {name:"codex-1751234567-1234abcd",style:"专业简洁",head:"a"};
  const second = {...first,name:"codex-1751234587-01234567",style:"通俗直白"};
  const labels = context.reportLabels([second,first,{...second,head:"b"}]);
  assert.match(labels[0],/^Codex 2 · 通俗直白/);
  assert.match(labels[1],/^Codex 1 · 专业简洁/);
  assert.match(labels[2],/^Codex · /);
  const names = context.reportLabels([{...first,label:"性能评审"},{...second,label:"业务讲解"}]);
  assert.match(names[0],/^性能评审 · Codex · /);
  assert.match(names[1],/^业务讲解 · Codex · /);
  assert.equal(first.name,"codex-1751234567-1234abcd");
  const twins = context.reportLabels([{...first,label:"性能"},{...second,label:"性能"}]);
  assert.match(twins[1],/^性能 · Codex 2 · /);
  assert.equal(context.reportLabelOption("  ",true),"");
  assert.equal(context.reportLabelOption(" O'Brien 评审 ",true)," --label='O''Brien 评审'");
  assert.equal(context.reportLabelOption("O'Brien",false)," --label='O'\\''Brien'");
});

test("unbound code questions attach only once without moving legacy report questions",()=>{
  const data = memoryStorage();
  const old = {number:1,version:"v1",part:"description"};
  const pending = {number:2,version:"",part:"code"};
  data.set("q/main",JSON.stringify([old,pending]));
  context.attachPendingQuestions("q/","@pending",true);
  assert.deepEqual(JSON.parse(data.get("q/main")),[old]);
  data.set("q/first",JSON.stringify([{number:3}]));
  context.attachPendingQuestions("q/","first",false);
  context.attachPendingQuestions("q/","second",false);
  assert.deepEqual(JSON.parse(data.get("q/first")),[{number:3},{...pending,number:4}]);
  assert.ok(!data.has("q/second") && !data.has("q/@pending"));
});

test("a rewrite archives its exact batch once, with the original question and quote intact",()=>{
  const item = {number:1,question:"为什么？",quote:"原文",batch:"batch",batchVersion:"a",
    understood:true,createdAt:10,ranges:{head:[[8,10]]}};
  const items = [item,{...item,number:2,understood:false},{...item,number:3,batch:"other"}];
  const receipt = {batch:"batch",source:"a",numbers:[1,2,3]};
  const keep = context.remainingQuestions(items,receipt);
  const saved = context.archiveQuestions(items,q=>!keep.includes(q),true,20);
  assert.equal(saved[0].quote,item.quote);
  assert.equal(saved[0].createdAt,10);
  assert.equal(saved[0].archivedAt,20);
  assert.equal(saved[0].rewritten,true);
  assert.equal(saved[0].batch,undefined);
  assert.deepEqual(saved[0].ranges,item.ranges);
  assert.equal(saved[1],items[1]);
  assert.equal(saved[2],items[2]);
  assert.equal(context.remainingQuestions(saved,receipt).length,3);
  const manual = context.archiveQuestions(saved,()=>true,false,30);
  assert.equal(manual[0],saved[0]);
  assert.equal(manual[1].rewritten,false);
  assert.equal(context.questionBatch(manual,true,"b").length,0);
  assert.equal(context.questionBatch(manual,false,"b").length,0);
  assert.equal(items[0].archivedAt,undefined);
});

test("history starts and resets at the current commit while allowing repository-wide browsing",()=>{
  const data = memoryStorage(), nodes = new Map();
  const el = ()=>({append(){},replaceChildren(){}});
  const $ = id=>{
    if (!nodes.has(id)) nodes.set(id,el());
    return nodes.get(id);
  };
  const page = {$,el,document:events,window:events,localStorage:context.localStorage};
  const history = vm.runInNewContext(fs.readFileSync(path.join(__dirname,"../web/questions.js"),"utf8")+
    "\nquestionHistory",page);
  const first = "a".repeat(40), second = "b".repeat(40);
  for (const sha of [first,second]) {
    data.set("rp:questions:repo/"+sha+"/r",JSON.stringify([{number:1,question:"为什么？",quote:"原文"}]));
  }
  const open = sha=>history.open("repo/"+sha,sha,[]);
  const scope = $("historyScope"), reset = $("historyReset");
  open(first);
  assert.equal(scope.value,"commit");
  assert.match($("historyCount").textContent,/^1 条问题 · 1 个提交/);
  assert.equal(reset.hidden,true);
  scope.value = "repo";
  scope.onchange();
  open(first);
  assert.match($("historyCount").textContent,/^2 条问题 · 2 个提交/);
  assert.equal(reset.hidden,false);
  reset.onclick();
  assert.equal(scope.value,"commit");
  assert.equal(reset.hidden,true);
  scope.value = "repo";
  open(second);
  assert.equal(scope.value,"commit");
  assert.match($("historyCount").textContent,/^1 条问题 · 1 个提交/);
});

test("history groups old and new report lists by repository and filters by commit, status, source and quote",()=>{
  const data = memoryStorage();
  const prefix = "rp:questions:D:\\reports\\project\\";
  const first = "a".repeat(40), second = "b".repeat(64);
  const q = {number:1,question:"为什么？",quote:"满 100 元",location:"AI 摘要",understood:true};
  data.set(prefix+first+"/main",JSON.stringify([q]));
  data.set(prefix+first+"/codex-123",JSON.stringify([{...q,part:"code",path:"src/a.ts",archivedAt:20,rewritten:true}]));
  data.set(prefix+second+"/@pending",JSON.stringify([{...q,part:"description",createdAt:30,understood:false}]));
  data.set(prefix+second+"/broken","not json");
  data.set("rp:questions:D:\\reports\\other\\"+first+"/main",JSON.stringify([q]));
  const {entries,skipped} = context.historyEntries(context.localStorage,prefix);
  assert.equal(skipped,1);
  assert.equal(entries.length,3);
  assert.deepEqual(Array.from(entries,e=>e.status),["waiting","rewritten","understood"]);
  assert.equal(context.filterHistory(entries,{query:"100",sha:first}).length,2);
  assert.equal(context.filterHistory(entries,{query:"SRC",part:"code",status:"rewritten"})[0].report,"codex-123");
  assert.equal(context.filterHistory(entries,{query:"",part:"summary",sha:second}).length,0);
});

test("answers belong to one report and question, stay searchable after archiving and can be cleared separately",()=>{
  const data = memoryStorage(), prefix = "repo/", head = "a".repeat(40), key = prefix+head+"/one";
  const q = {number:1,question:"谁负责？",quote:"原文",understood:false,createdAt:1};
  const other = {...q,number:2,question:"另一条"};
  data.set(key,JSON.stringify([q,other]));
  data.set(prefix+head+"/two",JSON.stringify([q]));
  const entries = ()=>context.historyEntries(context.localStorage,prefix).entries;
  const first = ()=>entries().find(r=>r.key===key && r.item.number===1);
  const text = "分两步\n\n保留换行 <img> & ABC";
  const row = first(), next = context.withAnswer(row.item,"  "+text+"\n");
  assert.ok(context.replaceHistoryItem(context.localStorage,row,next));
  assert.equal(row.item.answer,undefined);
  assert.deepEqual(JSON.parse(data.get(key)),[{...q,answer:text},other]);
  assert.equal(first().status,"waiting");
  assert.equal(context.questionBatch([next],false,"")[0].answer,undefined);
  const archived = context.archiveQuestions(JSON.parse(data.get(key)),item=>item.number===1,false,2);
  data.set(key,JSON.stringify(archived));
  const results = context.filterHistory(entries(),{query:"abc",status:"archived"});
  assert.equal(results.length,1);
  assert.equal(results[0].key,key);
  assert.equal(results[0].item.answer,text);
  const edit = context.withAnswer(first().item,"补充说明");
  assert.ok(context.replaceHistoryItem(context.localStorage,first(),edit));
  assert.equal(first().item.answer,"补充说明");
  assert.ok(context.replaceHistoryItem(context.localStorage,first(),context.withAnswer(edit,"  \n")));
  assert.deepEqual(JSON.parse(data.get(key)),[{...q,archivedAt:2,rewritten:false},other]);
  assert.deepEqual(JSON.parse(data.get(prefix+head+"/two")),[q]);
});

test("an image-only answer survives archiving and is excluded from batch answers and Agent prompts",()=>{
  const data = memoryStorage(), prefix = "repo/", head = "c".repeat(40), key = prefix+head+"/r";
  const original = {number:1,question:"为什么？",part:"overall",understood:false};
  const item = context.withAnswer(original,"  ",["private-image-id"]);
  assert.equal(item.answer,undefined);
  assert.equal(context.needsAnswer({item}),false);
  assert.equal(context.withAnswer(item,"解释").answerImages[0],"private-image-id");
  const archived = context.archiveQuestions([item],()=>true,false,10);
  data.set(key,JSON.stringify(archived));
  const rows = context.historyEntries(context.localStorage,prefix).entries;
  assert.equal(context.unansweredRows(rows).length,0);
  const result = context.importAnswers(context.localStorage,prefix,[{head,question:item.question,answer:"补答",savedAt:20}]);
  assert.equal(result.added,0);
  assert.deepEqual(JSON.parse(data.get(key))[0].answerImages,["private-image-id"]);
  assert.equal(context.questionBatch([item],false,"")[0].answerImages,undefined);
  assert.ok(!context.analysisPrompt({},rows,true).includes("private-image-id"));
  const clear = context.withAnswer(item,"",[]);
  assert.equal(clear.answerImages,undefined);
  assert.equal(context.needsAnswer({item:clear}),true);
});

test("saving new answer images cleans up after a stale edit or storage error and keeps the prior originals",async ()=>{
  const data = memoryStorage(), key = "repo/test", storage = context.localStorage;
  const item = {number:1,question:"截图？",answerImages:["old","keep"]};
  const row = {key,item}, blobs = new Map([["old","first"],["keep","second"]]);
  const page = {$:()=>({}),document:events,window:events};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,"../web/questions.js"),"utf8"),page);
  page.imageTransaction = async (mode,operation)=>{
    assert.equal(mode,"readwrite");
    operation({add:(blob,id)=>blobs.set(id,blob),delete:id=>blobs.delete(id)});
  };
  const next = page.withAnswer(item,"文字",["keep","new"]);
  const save = ()=>page.saveHistoryAnswer(storage,row,next,new Map([["new","third"]]));
  data.set(key,JSON.stringify([{...item,answer:"其他窗口的回答"}]));
  assert.equal(await save(),false);
  assert.deepEqual([...blobs.keys()],["old","keep"]);
  data.set(key,JSON.stringify([item]));
  const write = storage.setItem;
  storage.setItem = ()=>{throw new Error("quota");};
  await assert.rejects(save(),/quota/);
  assert.deepEqual([...blobs.keys()],["old","keep"]);
  storage.setItem = write;
  assert.equal(await save(),true);
  assert.deepEqual([...blobs.keys()],["keep","new"]);
  assert.deepEqual(JSON.parse(data.get(key))[0].answerImages,["keep","new"]);
  assert.equal(JSON.parse(data.get(key))[0].answer,"文字");
});

test("bulk answers fill only matching blanks and leave the history state intact",()=>{
  const data=memoryStorage(), prefix="rp:questions:repo/", head="a".repeat(40), key=prefix+head+"/main";
  const a={number:1,question:"数据在哪？",quote:"位置",archivedAt:40,rewritten:true,createdAt:20};
  const b={number:2,question:"下一步？",part:"overall",understood:true,batch:"abc",createdAt:31};
  const c={number:3,question:"手写？",quote:"x",answer:"我的回答"};
  data.set(key,JSON.stringify([a,b,c]));
  const other="rp:questions:other/"+head+"/main";
  data.set(other,JSON.stringify([a]));
  const history=()=>context.historyEntries(context.localStorage,prefix).entries;
  const rows=context.unansweredRows(history());
  assert.equal(rows.length,2);
  const records=rows.map(row=>({...row,answer:"  内容\n\n"+row.number+"  ",savedAt:90}));
  records.push({head,question:c.question,answer:"替换",savedAt:90});
  const fill=()=>context.importAnswers(context.localStorage,prefix,records);
  assert.equal(fill().added,2);
  assert.equal(fill().added,0);
  assert.deepEqual(JSON.parse(data.get(key)),[{...a,answer:"内容\n\n1"},{...b,answer:"内容\n\n2"},c]);
  assert.deepEqual(JSON.parse(data.get(other)),[a]);
  assert.equal(context.unansweredRows(history()).length,0);
  assert.equal(context.filterHistory(history(),{query:"内容",status:"rewritten"}).length,1);
  data.set(key,JSON.stringify([{...a,answerClearedAt:99},{...b,question:"改题"},c]));
  assert.equal(fill().added,0);
});

test("bulk answers reject duplicates, wrong versions and newly recreated questions",()=>{
  const data=memoryStorage(), prefix="repo/", head="b".repeat(40), key=prefix+head+"/one";
  const q={number:5,question:"谁？",part:"code",quote:"model",createdAt:25};
  const answer={head,question:q.question,answer:"模型",savedAt:50};
  const fill=(...replies)=>context.importAnswers(context.localStorage,prefix,replies);
  data.set(key,JSON.stringify([q]));
  data.set(prefix+head+"/two",JSON.stringify([{...q,answer:"原答案"}]));
  assert.equal(fill(answer).ambiguous,1);
  const exact={...answer,report:"one",number:5};
  for (const changes of [{quote:"不同原文"},{number:6},{createdAt:27},{head:"c".repeat(40)},
                         {part:"summary"},{savedAt:10},{question:"谁"}]) {
    assert.equal(fill({...exact,...changes}).added,0);
  }
  assert.equal(fill(answer,exact,{...exact,answer:"冲突"}).added,0);
  assert.equal(fill(exact).added,1);
  assert.equal(JSON.parse(data.get(key))[0].answer,answer.answer);
  data.delete(key);
  assert.equal(fill(exact).added,0);
  assert.ok(!data.has(key));
});

test("bulk import rechecks storage and reports unavailable writes",()=>{
  const data=memoryStorage(), store=context.localStorage, prefix="repo/", head="a".repeat(40);
  const q={number:1,question:"谁？",part:"overall"};
  const row={head,question:q.question,answer:"模型",savedAt:2};
  data.set(prefix+head+"/one",JSON.stringify([q]));
  store.setItem=()=>{throw new Error("quota");};
  assert.equal(context.importAnswers(store,prefix,[row]).failed,1);
  let reads=0;
  store.getItem=()=>JSON.stringify([++reads===1 ? q : {...q,answer:"已手工回答"}]);
  store.setItem=()=>assert.fail("must not overwrite newer answer");
  assert.equal(context.importAnswers(store,prefix,[row]).failed,1);
});

test("manual import validates the whole file and keeps answer timestamps",()=>{
  const row = {head:"f".repeat(40),report:"report",question:"哪里",answer:"这里",part:"summary"};
  const parse = (...rows)=>context.parseAnswerFile(JSON.stringify(rows),100);
  assert.equal(parse(row)[0].savedAt,100);
  assert.equal(parse({...row,savedAt:35})[0].savedAt,35);
  assert.equal(parse({...row,savedAt:200})[0].savedAt,100);
  for (const invalid of [{number:0},{head:"a"},{answer:" "},{qoute:"引用"},{part:"test"},{quote:5}]) {
    assert.throws(()=>parse(row,{...row,...invalid}));
  }
  assert.throws(()=>parse());
});

test("reader retries after editing and shows the missing count for the linked commit only",async ()=>{
  const nodes = new Map(), messages = [];
  const element=()=>({append(){},replaceChildren(){}});
  const $=id=>{
    if (!nodes.has(id)) nodes.set(id,element());
    return nodes.get(id);
  };
  const page = {$,el:element,document:events,window:events,toast:text=>messages.push(text)};
  const history = vm.runInNewContext(fs.readFileSync(path.join(__dirname,"../web/questions.js"),"utf8")+
    "\nquestionHistory",page);
  const data = memoryStorage();
  page.localStorage = context.localStorage;
  const head = "a".repeat(40), directory = "repo/"+head, key = "rp:questions:"+directory+"/r";
  const other = "rp:questions:repo/"+"b".repeat(40)+"/r";
  const q = {number:1,question:"在哪？",part:"overall",archivedAt:12};
  for (const k of [key,other]) data.set(k,JSON.stringify([q]));
  const info = {directory,answerStamp:"stamp",answers:[{head,question:q.question,answer:"这里",savedAt:15}]};
  history.open(directory,head,[],true);
  assert.equal($("historyCount").textContent,"1 条问题 · 1 个提交 · 1 条待补回答");
  $("answerEditor").open = true;
  const waiting = {...info};
  history.syncAnswers(waiting,head);
  assert.equal(waiting.answerStamp,undefined);
  assert.deepEqual(JSON.parse(data.get(key)),[q]);
  $("answerEditor").open = false;
  history.syncAnswers(info,head,waiting);
  assert.equal($("historyCount").textContent,"1 条问题 · 1 个提交 · 0 条待补回答");
  assert.ok($("exportUnanswered").disabled);
  assert.deepEqual(messages,["已补全 1 条回答"]);
  assert.deepEqual(JSON.parse(data.get(key)),[{...q,answer:"这里"}]);
  assert.deepEqual(JSON.parse(data.get(other)),[q]);
  data.set(key,JSON.stringify([q]));
  const text=async ()=>JSON.stringify([...info.answers,{...info.answers[0],head:"b".repeat(40)}]);
  await $("answerFile").onchange({target:{files:[{text,size:400}]}});
  assert.deepEqual(JSON.parse(data.get(key)),[{...q,answer:"这里"}]);
  assert.deepEqual(JSON.parse(data.get(other)),[q]);
});

test("tabular answers stay editable as text and malformed rows remain prose",()=>{
  const blocks=context.answerBlocks("示例\n\n模型\t坐标\nA\t10\nB\t20\n\n结束");
  assert.equal(blocks.length,3);
  assert.equal(blocks[1].columns[1],"坐标");
  assert.equal(blocks[1].rows[1][0],"B");
  assert.equal(context.answerBlocks("x\ty\nz")[0],"x\ty\nz");
});

test("stale answer edits cannot replace or resurrect a changed question, and preserve changes to other rows",()=>{
  const data = memoryStorage(), key = "report";
  const item = {number:1,question:"原问题",quote:"原文",archivedAt:10,rewritten:true};
  const row = {key,item}, answer = context.withAnswer(item,"回答");
  const other = {...item,number:2,answer:"在另一个标签页添加"};
  data.set(key,JSON.stringify([other,item]));
  assert.ok(context.replaceHistoryItem(context.localStorage,row,answer));
  assert.equal(context.replaceHistoryItem(context.localStorage,row,context.withAnswer(item,"过期")),false);
  assert.equal(context.replaceHistoryItem(context.localStorage,row,null),false);
  assert.deepEqual(JSON.parse(data.get(key)),[other,{...item,answer:"回答"}]);
  assert.ok(context.replaceHistoryItem(context.localStorage,{key,item:answer},null));
  assert.equal(context.replaceHistoryItem(context.localStorage,row,answer),false);
  assert.deepEqual(JSON.parse(data.get(key)),[other]);
  data.set(key,JSON.stringify([{...item,question:"同编号的新问题"}]));
  assert.equal(context.replaceHistoryItem(context.localStorage,row,answer),false);
  assert.throws(()=>context.replaceHistoryItem({getItem:()=>JSON.stringify([item]),
    setItem(){throw new Error("quota");}},row,answer),/quota/);
  assert.equal(item.answer,undefined);
});

test("manual archives made before report generation stay in history and out of its active list",()=>{
  const data = memoryStorage();
  const archived = {number:1,part:"code",archivedAt:17,rewritten:false};
  const open = {number:2,part:"code"};
  data.set("q/@pending",JSON.stringify([archived,open]));
  context.attachPendingQuestions("q/","tag",false);
  assert.deepEqual(JSON.parse(data.get("q/@pending")),[archived]);
  assert.deepEqual(JSON.parse(data.get("q/tag")),[open]);
});

test("analysis shares only the filtered questions by default, with optional bounded quotes",()=>{
  const rules = JSON.parse(fs.readFileSync(path.join(__dirname,"../web/tasks.json"),"utf8")).history;
  const sha = "b".repeat(40);
  const row = {sha,key:"private-dir",report:"internal-tag",status:"archived",part:"code",
    item:{question:'解释 "A"\n与 B',answer:"private-answer",quote:"private code"+"a".repeat(600)+"END",path:"private-file",version:"private-version"}};
  const text = context.analysisPrompt(rules,[row],false);
  assert.match(text,/不修改文件/);
  assert.doesNotMatch(text,/private|internal-tag/);
  const sample = JSON.parse(text.split("\n").at(-1));
  assert.equal(sample.question,row.item.question);
  assert.equal(sample.status,"手动归档");
  const withText = context.analysisPrompt(rules,[row],true);
  assert.match(withText,/private code/);
  assert.doesNotMatch(withText,/END|private-file|private-dir|private-answer/);
});
