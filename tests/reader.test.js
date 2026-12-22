"use strict";

// No browser dependencies. Load the reader without starting its refresh timer.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
const events = {addEventListener(){}};
const context = {$:()=>({}),setTimeout(){},document:events,window:events};
vm.runInNewContext(fs.readFileSync(path.join(__dirname,"../web/questions.js"),"utf8"),context);
vm.runInNewContext(fs.readFileSync(path.join(__dirname,"../web/reader.js"),"utf8"),context);
const {indexGuide,chapterStatus,flowLayers,indexTerms} = context;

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

test("a single chapter off the main flow still shows its neighbours",()=>{
  const chapters = ["a","b","c","d"].map(id=>({id}));
  const route = [{pages:["a","b"]},{pages:["c"]},{pages:["d"]}];
  assert.deepEqual([...context.nearbyChapters(chapters,chapters[2],route)],["b","c","d"]);
  assert.deepEqual([...context.nearbyChapters(chapters,chapters[0],route)],["a","b"]);
});

test("glossary prefers the longest literal term and respects identifier boundaries",()=>{
  const scale = {term:"相机倍率",aliases:["screenScale","scale.x"]};
  const {pattern,words} = indexTerms([{term:"相机"},scale,{term:"C++"}]);
  assert.deepEqual(Array.from("相机倍率与相机 screenScale myscreenScale scale.x scaleAx C++".matchAll(pattern),m=>m[0]),
    ["相机倍率","相机","screenScale","scale.x","C++"]);
  assert.equal(words.get("screenScale"),scale);
  assert.equal(indexTerms(),null);
});

test("design evidence and cross-chapter checks remain discoverable",()=>{
  const guide = {id:"intro",blocks:[],design:{decision:"why",counterexample:"input",tradeoff:"cost",check:"verify"}};
  const detail = {id:"checks",blocks:[{id:"verify",type:"check",claim:"input"}]};
  const {owners,checks} = indexGuide({pages:[guide,detail]});
  assert.deepEqual([...owners.get("input")],[guide,detail]);
  assert.deepEqual([...owners.get("cost")],[guide]);
  assert.equal(checks.find(c=>c.block.id===guide.design.check).page,detail);
});

test("intro diagrams and revision notes link back to the relevant chapters",()=>{
  const page = {id:"start",primer:{claim:"basics"},blocks:[]};
  const {owners} = indexGuide({pages:[page],revision:{updates:[{claim:"update",page:"start"}]}});
  assert.deepEqual([...owners.get("basics")],[page]);
  assert.deepEqual([...owners.get("update")],[page]);
});
test("preserve legacy progress and distinguish reading from review",()=>{
  const status = value=>({...chapterStatus({"p/a":value},"a")});
  assert.deepEqual(status("read"),{read:true,flag:false});
  assert.deepEqual(status("flag"),{read:false,flag:true});
  assert.deepEqual(status({read:true,flag:true}),{read:true,flag:true});
  assert.deepEqual(status(undefined),{read:false,flag:false});
});

test("rank explicit checks first, keep unranked risk checks and shared evidence",()=>{
  const check = (id,priority)=>({id,type:"check",claim:"c",review:priority && {priority}});
  const a = {id:"a",kind:"guide",blocks:[check("one"),check("two","medium")]};
  const b = {id:"b",kind:"risk",blocks:[check("three"),check("four","high")]};
  const {owners,checks,flow} = indexGuide({pages:[a,b]});
  assert.equal(flow,undefined);
  assert.deepEqual(Array.from(checks,c=>c.block.id),["four","two","three","one"]);
  assert.deepEqual([...owners.get("c")],[a,b]);
  assert.deepEqual([...owners.get("three")],[b]);
  assert.deepEqual([...owners.get("a")],[a]);
});

test("use only head nodes of the overview diagram, retain both sides for gaps",()=>{
  const graph = {id:"g",type:"graph",mode:"compare",nodes:[
    {id:"gone",before:"old"},{id:"in",before:"first",after:"new"},{id:"out",after:"result"}
  ],edges:[
    {side:"base",from:"gone",to:"in",claim:"past"},
    {side:"head",from:"in",to:"out",claim:"now"}
  ]};
  const guide = {id:"start",blocks:[{...graph,id:"before",mode:"base"}]};
  const detail = {id:"detail",blocks:[{...graph,id:"other"}]};
  const overview = {id:"overview",kind:"overview",blocks:[graph]};
  const {owners,flow} = indexGuide({pages:[guide,detail,overview]});
  assert.equal(flow.page,overview);
  assert.deepEqual(flow.nodes.map(n=>n.id),["in","out"]);
  assert.equal(flow.edges.length,1);
  assert.ok(owners.get("past").has(overview));
  assert.ok(owners.get("new").has(overview));
});

test("preserve branches and fall back to an edge list for loops and shortcuts",()=>{
  const nodes = ["join","left","right","end"].map(id=>({id}));
  const edges = [{from:"left",to:"join"},{from:"right",to:"join"},{from:"join",to:"end"}];
  assert.deepEqual(Array.from(flowLayers({nodes,edges}),c=>c.map(n=>n.id)),
    [["left","right"],["join"],["end"]]);
  for (const [from,to] of [["left","end"],["end","left"],["join","join"]]) {
    assert.equal(flowLayers({nodes,edges:[...edges,{from,to}]}),null);
  }
});
