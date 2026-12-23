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
vm.runInNewContext(fs.readFileSync(path.join(__dirname,"../web/personal.js"),"utf8"),context);
vm.runInNewContext(fs.readFileSync(path.join(__dirname,"../web/preferences.js"),"utf8"),context);
vm.runInNewContext(fs.readFileSync(path.join(__dirname,"../web/reader.js"),"utf8"),context);
const {chapterStatus,indexTerms} = context;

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

test("editing leaves the source intact, including shared claims and stale paragraphs",()=>{
  const report = JSON.parse(fs.readFileSync(path.join(__dirname,"legacy.json"))).report;
  const p = report.pages[0];
  const original = structuredClone(report);
  const edits = [{pageId:p.id,id:"question",before:p.question,after:"更短"},
    {pageId:p.id,id:"claim/boundary/text",before:report.claims[0].text,after:""},
    {pageId:p.id,id:"role",before:"旧文",after:"不可覆盖"},
    {pageId:"",id:"note",before:"",after:"补充"}];
  const sheet = context.readingSheet(report,p.id,edits);
  assert.equal(sheet.page.question,"更短");
  assert.equal(sheet.claims.get("boundary").text,"");
  assert.equal(sheet.conflicts.length,1);
  assert.equal(sheet.page.context.role,p.context.role);
  const intro = context.readingSheet(report,"",edits);
  assert.equal(intro.page.note,"补充");
  assert.equal(intro.claims.get("boundary").text,report.claims[0].text);
  assert.deepEqual(report,original);
});

test("selected text edits a unique matching field and never guesses between repeated words",()=>{
  const report = {claims:[{id:"reason",text:"这条规则何时生效？"}],
    pages:[{id:"one",title:"规则",question:"谁能领取？",blocks:[{id:"b",type:"explain",items:["reason"]}]}]};
  const {fields} = context.readingSheet(report,"one");
  assert.equal(context.selectedField(fields,{quote:"领取"}),"question");
  assert.equal(context.selectedField(fields,{quote:"规则"}),null);
  assert.equal(context.selectedField(fields,{quote:"规则",claimId:"reason"}),"claim/reason/text");
  assert.equal(context.selectedField(fields,{quote:"领取",claimId:"reason"}),null);
});

test("personal examples exclude AI edits and only still-unread, unedited chapters receive them",()=>{
  const pages = ["a","b","c","d","e","f"].map(id=>({id,title:id,question:"长句",blocks:[]}));
  const report = {pages,claims:[]};
  const hand = {pageId:"a",id:"question",before:"长句",after:"短句",by:"user"};
  const edits = [hand,{...hand,pageId:"b",by:"agent"}];
  const scope = context.adaptationScope(report,edits,{"p/c":"read","p/d":{flag:true}});
  assert.deepEqual(Array.from(scope.pages),["b","d","e","f"]);
  assert.deepEqual(Array.from(scope.examples),[hand]);
  const candidate = structuredClone(report);
  for (const page of candidate.pages) page.question = "Agent 简写";
  edits.push({...hand,pageId:"e"});
  const state = {pending:{pages:scope.pages},edits};
  const result = context.importAdaptation(report,candidate,state,{"p/b":{read:true},"p/f":"read"});
  assert.equal(result.count,1);
  assert.equal(result.edits.at(-1).pageId,"d");
  assert.equal(result.edits.at(-1).after,"Agent 简写");
  assert.deepEqual(result.edits.slice(0,3),edits);
});

test("guide edits cover the plan, example and decisions without rewriting the evidence",()=>{
  const report = JSON.parse(fs.readFileSync(path.join(__dirname,"legacy.json"),"utf8")).report;
  const original = structuredClone(report);
  const {plan,decisions} = report.brief;
  const changes = [
    ["claim/"+plan[0].claim+"/text","按折扣前的金额算。"],
    ["example/input","假设正好 100 元。"],
    ["decision/"+decisions[0].claim+"/suggestion","先对照已有订单。"]
  ].map(([id,after])=>({id,after,pageId:"",by:"user",before:context.readingSheet(report,"").fields.get(id).before}));
  const result = context.readingSheet(report,"",changes);
  assert.equal(result.claims.get(plan[0].claim).text,changes[0].after);
  assert.equal(result.page.brief.example.input,changes[1].after);
  assert.equal(result.page.brief.decisions[0].suggestion,changes[2].after);
  assert.deepEqual(report,original);
  report.brief.decisions = [];
  assert.equal(context.readingSheet(report,"",changes).conflicts.length,1);
  delete report.brief;
  assert.equal(context.readingSheet(report,"",changes).conflicts.length,3);
});

test("new reports use a short summary and per-file notes, not hidden chapters",()=>{
  const prompts = JSON.parse(fs.readFileSync(path.join(__dirname,"../web/tasks.json"),"utf8"));
  assert.ok(!prompts.audit);
  for (const field of ["report.lead[0]","report.overview","interfaces","impact","verification","report.brief","decisions"]) {
    assert.ok(prompts.create.brief.includes(field));
  }
  assert.match(prompts.create.detail,/description/);
  for (const field of ["priority","reason","high","medium","low"]) {
    assert.ok(prompts.create.priorities.includes(field));
  }
  assert.match(prompts.rate.action,/保留全部已有评级/);
  assert.match(prompts.answer.questions.format,/ranges.base/);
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

test("summary and per-file edits keep stable file paths, respect read marks and ignore stale descriptions",()=>{
  const example = JSON.parse(fs.readFileSync(path.join(__dirname,"../skills/reviewpilot/references/minimal.json"))).report;
  const report = context.fileReadingModel(example);
  assert.equal(example.pages.length,0);
  const intro = context.readingSheet(report,"");
  for (const id of ["why","api","effect","proof"]) assert.ok(intro.claims.has(id));
  const id = "file/src/discount.ts";
  const sheet = context.readingSheet(report,id);
  const item = sheet.fields.get("description");
  const edits = [{pageId:id,id:"description",before:item.before,after:"simpler",by:"user"}];
  assert.equal(context.readingSheet(report,id,edits).page.description,"simpler");
  assert.equal(context.adaptationScope(report,[],{["p/"+id]:"read"}).pages.length,0);
  report.pages[0].description = "new text";
  assert.equal(context.readingSheet(report,id,edits).conflicts.length,1);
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
  context.localStorage = {getItem:key=>data.get(key) ?? null, setItem:(k,v)=>data.set(k,v),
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
