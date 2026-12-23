"use strict";

// File paths are stable within the selected snapshot. Keep this local view out of report JSON.
function fileReadingModel(report) {
  const pages = (report.fileReviews || []).filter(f=>f.description).map(f=>({
    id:"file/"+f.path, path:f.path, description:f.description
  }));
  return {...report,pages};
}

// Bind only prose. Paths, IDs, ratings, references and the original claims stay immutable.
// A shared claim gets a separate display copy for each chapter that uses it.
function readingSheet(report, pageId, changes = []) {
  const fields = new Map(), claims = new Map();
  const original = pageId ? report.pages.find(p=>p.id===pageId) : report;
  const page = pageId ? structuredClone(original) : {
    title:report.title, overview:report.overview, brief:structuredClone(report.brief),
    background:structuredClone(report.background), readingPath:structuredClone(report.readingPath)
  };
  function add(owner, key, label, prefix = "") {
    if (typeof owner?.[key] !== "string") return;
    const id = prefix+key;
    fields.set(id,{id,label,before:owner[key],owner,key});
  }
  function claim(id, label) {
    if (!id || claims.has(id)) return;
    const c = report.claims.find(c=>c.id===id);
    if (!c) return;
    const local = {...c};
    claims.set(id,local);
    add(local,"text",label,"claim/"+id+"/");
  }
  add(page,"title",pageId ? "章节标题" : "摘要标题");
  page.note = "";
  add(page,"note","我的补充");
  if (!pageId) {
    claim(report.lead[0],"提交概述");
    if (page.overview) {
      const o = page.overview;
      claim(o.background,"业务背景");
      o.knowledge.forEach(id=>claim(id,"前置知识"));
      for (const [key,label] of [["interfaces","对外接口"],["impact","影响范围"],["verification","验证与局限"]]) {
        claim(o[key],label);
      }
    }
    if (page.brief) {
      const {plan,example,decisions} = page.brief;
      for (const item of plan) {
        add(item,"label","方案小标题","plan/"+item.claim+"/");
        claim(item.claim,item.label);
      }
      add(example,"input","例子","example/");
      claim(example.claim,"例子中的结果");
      for (const item of decisions) {
        const prefix = "decision/"+item.claim+"/";
        add(item,"question","需要人把关",prefix);
        claim(item.claim,"影响");
        add(item,"suggestion","建议",prefix);
      }
    }
    add(page.background,"scenario","背景");
    add(page.background,"scope","例子范围");
    report.lead.forEach(id=>claim(id,"提交概述"));
    page.readingPath?.forEach((step,i)=>add(step,"bridge","路线 "+(i+1),"route/"+step.pages.join(",")+"/"));
  } else if (page.path) {
    add(page,"description","修改说明");
  } else {
    add(page.context,"role","这一步");
    add(page.context,"audience","适合谁");
    add(page,"handoff","承接上章");
    add(page,"question","本章问题");
    add(page.primer,"title","入门图标题","primer/");
    page.primer?.steps.forEach((s,i)=>{
      add(s,"label","步骤 "+(i+1),"step/"+i+"/");
      add(s,"action",s.label,"step/"+i+"/");
    });
    add(page.primer,"example","换个条件");
    add(page.design,"problem","为什么这样设计");
    claim(page.design?.decision,"代码怎么做");
    claim(page.design?.counterexample,"反例");
    claim(page.design?.tradeoff,"取舍");
    for (const b of page.blocks) {
      const prefix = "block/"+b.id+"/";
      const label = b.title || "正文";
      add(b,"title","小标题",prefix);
      for (const [k,l] of Object.entries({focus:"阅读提示",question:"核查问题",action:"操作",expect:"预期",
        setup:"推演前提",limit:"覆盖边界"})) add(b,k,l,prefix);
      if (b.type==="related") b.items.forEach((v,i)=>{
        add(v,"label","关联标题",prefix+i+"/");
        add(v,"focus","阅读提示",prefix+i+"/");
      });
      if (b.type==="graph") b.nodes.forEach(n=>add(n,"label","流程步骤",prefix+n.id+"/"));
      if (b.type==="trace") b.rows.forEach((row,i)=>row.forEach((_,j)=>{
        add(row,j,"表格第 "+(i+1)+" 行 · "+b.columns[j],prefix+"row/"+i+"/");
      }));
      if (b.type==="explain" || b.type==="aside") b.items.forEach(id=>claim(id,label));
      claim(b.claim,label);
    }
  }
  const conflicts = [];
  for (const edit of changes) {
    if (edit.pageId!==pageId) continue;
    const f = fields.get(edit.id);
    if (!f || f.before!==edit.before) {
      conflicts.push(edit);
      continue;
    }
    f.owner[f.key] = edit.after;
    f.edit = edit;
    if (f.id.startsWith("claim/")) f.owner.editedBy = edit.by;
  }
  return {pageId,page,fields,claims,conflicts};
}

function adaptationScope(report, edits, marks, originals = new Map()) {
  const examples = edits.filter(e=>{
    if (e.by!=="user" || (e.pageId && !report.pages.some(p=>p.id===e.pageId))) return false;
    if (!originals.has(e.pageId)) originals.set(e.pageId,readingSheet(report,e.pageId).fields);
    return originals.get(e.pageId).get(e.id)?.before===e.before;
  });
  const pages = report.pages.filter(p=>!chapterStatus(marks,p.id).read &&
    !edits.some(e=>e.pageId===p.id && e.by==="user")).map(p=>p.id);
  return {examples,pages};
}

// Apply text only to the intersection of the original selection and today's unread chapters.
function importAdaptation(report, candidate, state, marks) {
  const scope = adaptationScope(report,state.edits,marks);
  const eligible = scope.pages.filter(id=>state.pending.pages.includes(id));
  const edits = state.edits.slice();
  let count = 0;
  for (const pageId of eligible) {
    if (!candidate.pages.some(p=>p.id===pageId)) continue;
    const original = readingSheet(report,pageId);
    const result = readingSheet(candidate,pageId);
    let changed = false;
    for (const f of original.fields.values()) {
      if (f.id.includes("/row/")) continue;
      const after = result.fields.get(f.id)?.before;
      if (!after || after===f.before) continue;
      const i = edits.findIndex(e=>e.pageId===pageId && e.id===f.id);
      if (i>=0 && (edits[i].by!=="agent" || edits[i].before!==f.before)) continue;
      const edit = {pageId,id:f.id,label:f.label,before:f.before,after,by:"agent"};
      if (i<0) edits.push(edit);
      else edits[i] = edit;
      changed = true;
    }
    if (changed) count++;
  }
  return {edits,count};
}

function selectedField(fields, {claimId,quote}) {
  const matches = [...fields.values()].filter(f=>
    (!claimId || f.id==="claim/"+claimId+"/text") && f.owner[f.key].includes(quote));
  if (matches.length!==1) return null;
  const f = matches[0], text = f.owner[f.key];
  return text.indexOf(quote)===text.lastIndexOf(quote) ? f.id : null;
}

function personalReader(storageKey, data, readMarks, repaint, send) {
  data = {...data,report:fileReadingModel(data.report)};
  const dialog = $("pageEditor");
  const visible = new Map();
  const originals = new Map();
  const scope = edits=>adaptationScope(data.report,edits,readMarks(),originals);
  let state = {edits:[]}, originalOnly = null, lastSaved = null;
  function load() {
    try {
      lastSaved = localStorage.getItem(storageKey);
      const saved = JSON.parse(lastSaved);
      state = Array.isArray(saved?.edits) ? saved : {edits:[]};
    } catch { /* Reading the original is still possible. */ }
  }
  load();
  function save(next) {
    try {
      if (lastSaved!==localStorage.getItem(storageKey)) {
        toast("另一个页面已更新个人版，请复制改动后重新打开编辑器。");
        return false;
      }
      const raw = JSON.stringify(next);
      localStorage.setItem(storageKey,raw);
      lastSaved = raw;
    }
    catch { toast("浏览器未能保存，请先复制你的修改。"); return false; }
    state = next;
    return true;
  }
  if (state.pending && state.pending.version!==data.version) {
    save({edits:state.edits});
    toast("原报告已更新，旧的个人改写任务已停止接收。");
  }
  function line(text,run) {
    const b = el("button",text,"link");
    b.onclick = run;
    return b;
  }
  function start(edits) {
    const {examples,pages} = scope(edits);
    if (!examples.length || !pages.length) return;
    const ticket = crypto.randomUUID().replaceAll("-","");
    if (!save({edits,pending:{ticket,version:data.version,pages}})) return;
    originalOnly = null;
    dialog.close();
    repaint();
    send({ticket,pages,examples});
  }
  function matchEdit(item) {
    const pageId = item.pageId || "";
    if (!visible.has(pageId) || originalOnly===pageId) return null;
    const id = selectedField(visible.get(pageId),item);
    return id ? ()=>editPage(pageId,id,item.quote) : null;
  }
  function editPage(pageId,focusId,quote) {
    load();
    const sheet = readingSheet(data.report,pageId,state.edits);
    const other = state.edits.filter(e=>e.pageId!==pageId);
    const rows = $("editFields"), entries = [];
    let only = false;
    rows.replaceChildren();
    $("editorTitle").textContent = pageId ? "编辑修改说明 · "+sheet.page.path : "编辑摘要";
    const draft = ()=>other.concat(entries.map(e=>e.value()).filter(Boolean));
    function status() {
      let count = 0;
      for (const e of entries) {
        const changed = !!e.value();
        if (changed) count++;
        e.row.hidden = (only || e.conflict) && !changed;
        e.row.classList.toggle("changed",changed);
      }
      $("editCount").textContent = count+" 处改动";
      $("changedOnly").textContent = only ? "显示全部" : "只看改动";
      $("changedOnly").setAttribute("aria-pressed",String(only));
      $("changedOnly").disabled = !only && !count;
      $("restorePage").disabled = !count;
      const {examples,pages} = scope(draft());
      $("copyEdits").disabled = !examples.length;
      const adapt = $("adaptPages");
      adapt.disabled = !examples.length || !pages.length || !!state.pending;
      adapt.textContent = state.pending ? "等待 Agent 改写" : "保存并让 Agent 调整未读文件 · "+pages.length;
      adapt.title = !examples.length ? "先改一处原文，作为示例" : "只发送你的改动，已读和手改过的文件保持原样";
    }
    for (const old of sheet.conflicts) {
      const row = el("section",undefined,"edit-conflict");
      const discard = line("移除旧修改",()=>{ keep = false; row.hidden = true; status(); });
      let keep = true;
      row.append(el("b","原文已变化，未套用旧修改"),el("p",old.before),el("p",old.after),discard);
      entries.push({row,conflict:true,value:()=>keep && old,reset:()=>{keep = false;}});
      rows.append(row);
    }
    let target;
    for (const f of sheet.fields.values()) {
      const row = el("section",undefined,"edit-row");
      const label = el("label",f.label);
      const input = el("textarea");
      input.id = "edit-text-"+entries.length;
      label.htmlFor = input.id;
      input.value = f.owner[f.key];
      if (focusId===f.id) target = input;
      input.rows = Math.max(1,Math.min(7,Math.ceil(input.value.length/38)));
      if (f.key==="note") input.placeholder = "可选，补一句自己的理解或例子";
      const reset = ()=>{ input.value=f.before; };
      const source = el("div",undefined,"edit-before");
      source.append(el("small",f.edit?.by==="agent" ? "原文 · Agent 曾改写" : "原文"),
        el("p",f.before || "（新增）"),line("还原",()=>{reset();status();}));
      input.oninput = status;
      row.append(label,source,input);
      rows.append(row);
      entries.push({row,reset,value:()=>{
        const after = input.value;
        if (after===f.before) return null;
        if (f.edit && f.edit.after===after) return f.edit;
        return {pageId,id:f.id,label:f.label,before:f.before,after,by:"user"};
      }});
    }
    $("changedOnly").onclick = ()=>{only = !only;status();};
    $("copyEdits").onclick = async ()=>{
      const {examples} = scope(draft());
      try {
        await navigator.clipboard.writeText(examples.map(e=>JSON.stringify(e)).join("\n"));
        $("editCount").textContent = "已复制 "+examples.length+" 处手改";
      } catch { $("editCount").textContent = "无法访问剪贴板"; }
    };
    $("restorePage").onclick = ()=>{for (const e of entries) e.reset(); only=false; status();};
    $("savePage").onclick = ()=>{
      if (!save({...state,edits:draft()})) return;
      originalOnly = null;
      dialog.close();
      repaint();
    };
    $("adaptPages").onclick = ()=>start(draft());
    const initial = JSON.stringify(draft());
    const dirty = ()=>JSON.stringify(draft())!==initial;
    const cancel = ()=>!dirty() || confirm("放弃还没有保存的修改？");
    dialog.oncancel = e=>{if (!cancel()) e.preventDefault();};
    $("cancelEdit").onclick = ()=>{if (cancel()) dialog.close();};
    status();
    dialog.showModal();
    rows.scrollTop = 0;
    if (target && target.value.includes(quote)) {
      const start = target.value.indexOf(quote);
      target.focus({preventScroll:true});
      target.setSelectionRange(start,start+quote.length);
      target.scrollIntoView({block:"center"});
    }
  }
  function show(pageId) {
    const original = originalOnly===pageId;
    const sheet = readingSheet(data.report,pageId,original ? [] : state.edits);
    if (pageId) for (const id of visible.keys()) if (id) visible.delete(id);
    visible.set(pageId,sheet.fields);
    const bar = el("div",undefined,"edition-bar");
    const changed = state.edits.some(e=>e.pageId===pageId);
    if (changed) {
      bar.append(el("small",original ? "原文" : sheet.conflicts.length ? "原文已更新 · 请核对旧修改" : "个人版"),
        line(original ? "看个人版" : "看原文",()=>{originalOnly=original ? null : pageId;repaint();}));
    }
    bar.append(line(pageId ? "编辑说明" : "编辑摘要",()=>editPage(pageId)));
    if (state.pending) {
      bar.append(line("等待 Agent · 取消接收",()=>{
        if (save({edits:state.edits})) repaint();
      }));
    } else if (state.edits.some(e=>e.by==="user")) {
      const {pages,examples} = scope(state.edits);
      if (pages.length && examples.length) bar.append(line("按我的改法调整未读文件 · "+pages.length,()=>start(state.edits)));
    }
    return {...sheet,bar};
  }
  async function poll(params,stillCurrent) {
    const job = state.pending;
    if (!job || dialog.open) return;
    const result = await api("guide/personal",{...params,version:job.version,ticket:job.ticket});
    if (!result.report || dialog.open || !stillCurrent()) return;
    load();
    if (state.pending?.ticket!==job.ticket) return;
    const {edits,count} = importAdaptation(data.report,fileReadingModel(result.report),state,readMarks());
    if (!save({edits})) return;
    originalOnly = null;
    repaint();
    toast(count ? "个人版已调整 "+count+" 个文件，原报告保留" : "没有可应用的改动，已读和手改文件已保留");
  }
  return {show,poll,matchEdit};
}
