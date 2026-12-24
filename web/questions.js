"use strict";

// Attach questions asked before the first report to the first valid report opened.
function attachPendingQuestions(prefix, name, legacy) {
  const pending = prefix+(legacy ? "main" : "@pending");
  const target = prefix+name;
  if (pending===target) return;
  try {
    const old = JSON.parse(localStorage.getItem(pending));
    if (!Array.isArray(old) || !old.length) return;
    const moving = old.filter(q=>!q.archivedAt && (!legacy || (q.part==="code" && q.version==="")));
    if (!moving.length) return;
    const items = JSON.parse(localStorage.getItem(target)) || [];
    let next = items.at(-1)?.number || 0;
    for (const q of moving) {
      next = Math.max(next+1,q.number);
      items.push({...q,number:next});
    }
    localStorage.setItem(target,JSON.stringify(items));
    const remaining = old.filter(q=>!moving.includes(q));
    if (remaining.length) localStorage.setItem(pending,JSON.stringify(remaining));
    else localStorage.removeItem(pending);
  } catch { toast("暂时无法接续之前的疑问，请检查浏览器存储。"); }
}

// Keep the original passage even if the report is later replaced.
function questionAnchor(text, start, end) {
  const quote = text.slice(start,end).trim();
  if (!quote) return null;
  start = text.indexOf(quote,start);
  const next = start+quote.length;
  return {quote,start,before:text.slice(Math.max(0,start-32),start),after:text.slice(next,next+32)};
}

function questionOffset(text, item, version) {
  if (item.part==="overall" || item.version!==version) return -1;
  const {start,before,quote,after} = item;
  const context = before+quote+after;
  if (start>=before.length && text.startsWith(context,start-before.length)) return start;
  const index = text.indexOf(context);
  return index<0 || index!==text.lastIndexOf(context) ? -1 : index+before.length;
}

function questionBatch(items, rewrite, version) {
  return items.filter(q=>!q.archivedAt && q.understood===rewrite).map(q=>{
    const item = {number:q.number,location:q.location,question:q.question,
      sourceVersion:q.version,reportChanged:q.version!==version};
    if (q.part==="overall") return {...item,part:q.part,base:q.base,head:q.head,compareMode:q.compareMode};
    return {...item,quote:q.quote,pageId:q.pageId,blockId:q.blockId,claimId:q.claimId,
      ...(q.figure && {figure:q.figure}),
      ...(q.part==="appendix" && {part:q.part,appendixId:q.appendixId,term:q.term}),
      ...(q.path && {path:q.path,previous:q.previous,part:q.part,head:q.head,base:q.base,ranges:q.ranges})};
  });
}

// Repeated values such as “0” need a location within the figure as well as a quote.
function figurePosition(element) {
  const cell = element.closest(".claim-table td,.claim-table th");
  if (cell) {
    const table = cell.closest("table"), row = cell.parentElement;
    const header = table.tHead.rows[0].cells[cell.cellIndex].textContent;
    return {type:"table",row:row.rowIndex,column:cell.cellIndex+1,header};
  }
  const node = element.closest(".flow-node");
  if (node) {
    const flow = node.closest(".claim-flow");
    const step = node.closest(".claim-flow > li");
    const position = {type:"flow",step:[...flow.children].indexOf(step)+1};
    const branches = node.closest(".flow-branches");
    if (branches) position.branch = [...branches.children].indexOf(node.parentElement)+1;
    return position;
  }
}

function figureLabel(figure) {
  if (figure.type==="table") {
    const row = figure.row ? "第 "+figure.row+" 行" : "表头";
    return row+" · 第 "+figure.column+" 列（"+figure.header+"）";
  }
  return "步骤 "+figure.step+(figure.branch ? " · 分支 "+figure.branch : "");
}

// Diff rows have independent line numbers. A selection may straddle a replacement or several hunks.
function diffRanges(rows) {
  const ranges = {};
  for (const [field,side] of [["old","base"],["new","head"]]) {
    const spans = [];
    for (const row of rows) {
      const n = Number(row.dataset[field]);
      if (!n) continue;
      const last = spans.at(-1);
      if (last && n===last[1]+1) last[1] = n;
      else spans.push([n,n]);
    }
    if (spans.length) ranges[side] = spans;
  }
  return ranges;
}

function remainingQuestions(items, receipt) {
  if (!receipt?.batch || !Array.isArray(receipt.numbers)) return items;
  return items.filter(q=>q.archivedAt || !q.understood || q.batch!==receipt.batch ||
    q.batchVersion!==receipt.source || !receipt.numbers.includes(q.number));
}

// Keep archived rows under the original report key. Changing status takes one storage write.
function archiveQuestions(items, select, rewritten, time = Date.now()) {
  return items.map(item=>{
    if (item.archivedAt || !select(item)) return item;
    const {batch,batchVersion,...saved} = item;
    return {...saved,archivedAt:time,rewritten};
  });
}

const readingQuestions = (() => {
  let key, version, items = [], current, pending, editing, jump, send, unsaved = false;
  let stored;
  const active = () => items.filter(q=>!q.archivedAt);
  const panel = $("questionList"), editor = $("questionEditor"), picker = $("textActions");
  const input = $("questionInput");

  // A large diff can emit many selection changes while the pointer moves.
  // drawDiff replaces the lines container whenever the patch changes.
  const codeIndexes = new WeakMap();
  // Ignore controls. Inline glossary terms are buttons, but part of the sentence.
  function indexText(root) {
    const lines = root===$("code") && root.firstElementChild;
    if (lines && codeIndexes.has(lines)) return codeIndexes.get(lines);
    const walker = document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
    const spans = [];
    let text = "", group;
    for (let node=walker.nextNode(); node; node=walker.nextNode()) {
      const parent = node.parentElement;
      if (!lines && parent.closest("button:not(.term),a,.badge,[hidden]")) continue;
      const block = lines ? parent : parent.closest("p,h2,h3,li,td,th,summary,pre") || parent;
      if (group && group!==block) text += "\n";
      group = block;
      spans.push({node,start:text.length,end:text.length+node.length});
      text += node.data;
    }
    const index = {text,spans};
    if (lines) {
      index.byNode = new Map(spans.map((item,i)=>[item.node,i]));
      codeIndexes.set(lines,index);
    }
    return index;
  }
  function questionRoot(item) {
    return item.view!=="diff" ? current.root : item.part==="code" ? $("code") : $("description");
  }
  function rangeFor(index,item) {
    // The selected Git lines survive a rewrite of the report for the same comparison.
    const start = questionOffset(index.text,item,item.part==="code" ? item.version : current.shownVersion);
    if (start<0) return null;
    const end = start+item.quote.length;
    const a = index.spans.find(s=>s.start<=start && start<s.end);
    const b = index.spans.find(s=>s.start<end && end<=s.end);
    if (!a || !b) return null;
    const range = new Range();
    range.setStart(a.node,start-a.start);
    range.setEnd(b.node,end-b.start);
    return range;
  }
  function sameView(q) {
    return current && q.part!=="overall" && q.view===current.place.view && q.pageId===current.place.pageId &&
      q.filter===current.place.filter && (q.view!=="diff" ||
        (q.path===current.place.path && q.base===current.place.base && q.head===current.place.head));
  }
  function highlight() {
    if (!globalThis.CSS?.highlights) return;
    CSS.highlights.delete("reading-question");
    const indexes = new Map(), ranges = [];
    for (const item of active().filter(sameView)) {
      const root = questionRoot(item);
      if (!indexes.has(root)) indexes.set(root,indexText(root));
      const range = rangeFor(indexes.get(root),item);
      if (range) ranges.push(range);
    }
    if (ranges.length) CSS.highlights.set("reading-question",new Highlight(...ranges));
  }
  function dismiss() {
    picker.hidden = true;
    pending = null;
  }
  function show(root,place,shownVersion = version) {
    dismiss();
    current = root ? {root,place,shownVersion} : null;
    highlight();
  }
  function selection() {
    dismiss();
    if (!current || !key || document.querySelector("dialog[open]")) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount!==1) return;
    const range = sel.getRangeAt(0);
    const {root,place} = current;
    if (!root.contains(range.commonAncestorContainer) || root.closest("[hidden]")) return;
    const area = place.view==="diff" ? [$("code"),$("description")].find(n=>n.contains(range.commonAncestorContainer)) : root;
    if (place.view==="diff" && area!==$("code")) $("diffTools").hidden = true;
    if (!area) return;
    const index = indexText(area);
    const a = index.byNode?.get(range.startContainer), b = index.byNode?.get(range.endContainer);
    const candidates = a===undefined || b===undefined ? index.spans : index.spans.slice(a,b+1);
    const nodes = candidates.filter(s=>range.intersectsNode(s.node) &&
      !(s.node===range.endContainer && range.endOffset===0) &&
      !(s.node===range.startContainer && range.startOffset===s.node.length));
    if (!nodes.length) return;
    const first = nodes[0], last = nodes.at(-1);
    const anchor = questionAnchor(index.text,
      first.start+(range.startContainer===first.node ? range.startOffset : 0),
      last.start+(range.endContainer===last.node ? range.endOffset : last.node.length));
    const rect = range.getClientRects()[0];
    if (!anchor || !rect) return;
    const parent = first.node.parentElement;
    pending = {...place,...anchor,version:current.shownVersion,understood:false,
      claimId:parent.closest("[data-claim]")?.dataset.claim,
      blockId:parent.closest("[data-block]")?.dataset.block};
    const figure = figurePosition(parent);
    if (figure) {
      pending.figure = figure;
      pending.location += " · "+figureLabel(figure);
    }
    if (place.view==="diff") {
      const code = area===$("code");
      pending.part = code ? "code" : "description";
      let detail = "修改说明";
      if (code) {
        const rows = nodes.map(s=>s.node.parentElement.closest(".row")).filter(Boolean);
        pending.ranges = diffRanges(rows);
        if (!Object.keys(pending.ranges).length) return dismiss();
        detail = Object.entries(pending.ranges).map(([side,spans])=>
          (side==="base" ? "旧 " : "新 ")+spans.map(([a,b])=>a===b ? "L"+a : "L"+a+"–"+b).join(",")).join(" · ");
      }
      pending.location = place.path+" · "+detail;
    }
    picker.hidden = false;
    picker.style.left = Math.max(8,Math.min(rect.left,innerWidth-picker.offsetWidth-8))+"px";
    const above = rect.top-picker.offsetHeight-7;
    picker.style.top = Math.max(8,Math.min(innerHeight-picker.offsetHeight-8,above>6 ? above : rect.bottom+7))+"px";
  }
  document.addEventListener("selectionchange",selection);
  document.addEventListener("scroll",dismiss,true);
  window.addEventListener("resize",dismiss);
  picker.onmousedown = e=>e.preventDefault();
  $("addQuestion").onclick = ()=>{
    if (!pending) return;
    const selected = pending;
    dismiss();
    window.getSelection().removeAllRanges();
    edit(selected);
  };

  function addOverall(context) {
    if (!key) return;
    dismiss();
    window.getSelection().removeAllRanges();
    edit({...context,part:"overall",location:questionSources.overall,understood:false});
  }

  function edit(item) {
    editing = item;
    const overall = item.part==="overall";
    $("questionEditTitle").textContent = item.question ? "编辑疑问" : overall ? "整体提问" : "添加疑问";
    $("questionLocation").textContent = overall ? overallLocation(item) : item.location;
    $("questionQuote").hidden = overall;
    $("questionQuote").textContent = item.quote || "";
    $("questionPrompt").textContent = overall ? "关于这次改动，你想弄清什么？" : "哪里没看懂？";
    input.placeholder = overall ? "例如，这套方案能发现哪些问题？还有哪些情况测不到？"
      : "例如，为什么要先清除深度？如果不清除，画面会怎样？";
    input.value = item.question || "";
    input.oninput();
    editor.showModal();
    input.focus();
  }
  input.oninput = ()=>$("saveQuestion").disabled = !input.value.trim();
  $("questionForm").onsubmit = e=>{
    e.preventDefault();
    if (!editing || !input.value.trim()) return;
    const adding = !items.includes(editing);
    if (adding) {
      editing.number = (items.at(-1)?.number || 0)+1;
      editing.createdAt = Date.now();
      items.push(editing);
    }
    if (editing.question!==input.value.trim()) delete editing.batch;
    editing.question = input.value.trim();
    editor.close();
    persist();
    if (panel.open && adding) $("questionCards").lastElementChild?.scrollIntoView({block:"nearest"});
    if (!panel.open) toast(unsaved ? "无法保存到本机，疑问仅在当前页保留" : "已添加到阅读疑问");
  };
  function readSaved() {
    try {
      const raw = localStorage.getItem(key);
      const saved = JSON.parse(raw) || [];
      if (!Array.isArray(saved)) throw new Error();
      stored = raw;
      items = saved;
      return true;
    } catch { unsaved = true; return false; }
  }
  function writeSaved(next) {
    if (localStorage.getItem(key)!==stored) throw new Error();
    const raw = JSON.stringify(next);
    localStorage.setItem(key,raw);
    stored = raw;
    unsaved = false;
  }
  function persist(statusOnly = false) {
    try { writeSaved(items); }
    catch { unsaved = true; }
    if (statusOnly) updateActions();
    else refresh();
  }
  function archive(select, rewritten = false) {
    const next = archiveQuestions(items,select,rewritten);
    const count = next.filter((q,i)=>q!==items[i]).length;
    if (!count) return false;
    try { writeSaved(next); }
    catch {
      toast("归档未保存，疑问仍在待处理列表。请检查浏览器存储或刷新后重试。");
      return false;
    }
    items = next;
    refresh();
    toast(count+" 条疑问"+(rewritten ? "已改写并归档" : "已归档"));
    return true;
  }
  function storageChanged(changedKey) {
    if (key && (!changedKey || key===changedKey) && !unsaved && !editor.open && readSaved()) refresh();
  }
  window.addEventListener("storage",event=>storageChanged(event.key));
  function refresh() {
    $("questionCount").textContent = active().length;
    highlight();
    if (panel.open) draw();
  }
  function link(label,action) {
    const btn = el("button",label,"link");
    btn.onclick = action;
    return btn;
  }
  function locate(item) {
    panel.close();
    if (item.view==="source" && jump(item)) return;
    if (!jump(item) || !sameView(item)) return toast("当前报告中已找不到原位置，原文快照仍保留在疑问中。");
    const range = rangeFor(indexText(questionRoot(item)),item);
    if (!range) return toast("原文位置已变化，请对照疑问中的原文快照。");
    const start = range.startContainer.parentElement;
    for (let p=start;p && p!==current.root;p=p.parentElement) if (p.tagName==="DETAILS") p.open = true;
    start.scrollIntoView({block:"center"});
  }
  function draw() {
    const cards = $("questionCards");
    cards.replaceChildren();
    const open = active();
    if (!open.length) cards.append(el("p","点「整体提问」直接问这次改动。想问具体内容时，选中摘要、附录、修改说明或代码，点「添加疑问」。","questions-empty"));
    for (const item of open) {
      const card = el("section",undefined,"question-card");
      const heading = "#"+item.number+"　"+item.location;
      if (item.part==="overall") {
        card.append(el("strong",heading));
      } else {
        card.append(link(heading,()=>locate(item)));
        if (item.part!=="code" && item.version!==version) card.append(el("small","报告已更新 · 以下为原文快照","old-quote"));
        card.append(el("blockquote",item.quote));
      }
      card.append(el("p",item.question));
      const actions = el("div",undefined,"question-actions");
      const label = el("label"), check = el("input");
      check.type = "checkbox";
      check.checked = item.understood;
      check.onchange = ()=>{
        delete item.batch;
        item.understood = check.checked;
        persist(true);
      };
      label.append(check,document.createTextNode("我已理解"));
      const remove = link("删除",()=>{
        if (remove.textContent==="删除") {
          remove.textContent = "确认删除";
          return;
        }
        const next = items.filter(q=>q!==item);
        try { writeSaved(next); }
        catch { return toast("疑问未删除，请刷新后再试。"); }
        items = next;
        discardAnswerImages(answerImageIds(item));
        refresh();
      });
      remove.onblur = ()=>{ remove.textContent = "删除"; };
      actions.append(label,link("编辑",()=>edit(item)),link("归档",()=>archive(q=>q===item)),remove);
      card.append(actions);
      cards.append(card);
    }
    updateActions();
  }
  function updateActions() {
    const open = active();
    const understood = open.filter(q=>q.understood).length, waiting = open.length-understood;
    $("askQuestions").textContent = "复制解答任务 · "+waiting;
    $("rewriteQuestions").textContent = "复制改写任务 · "+understood;
    $("askQuestions").disabled = !waiting;
    $("rewriteQuestions").disabled = !understood || !version || !$("guideError").hidden;
    $("clearUnderstood").hidden = !understood;
    $("questionStatus").textContent = unsaved ? "无法保存到本机，刷新后可能丢失。" :
      !$("guideError").hidden ? "当前报告校验失败，请先修复再改写。" :
      !version ? "可直接解答整体和代码疑问。生成报告后才能写回。" : "";
  }
  $("questions").onclick = ()=>{
    dismiss();
    draw();
    panel.showModal();
  };
  function batch(rewrite) {
    const questions = questionBatch(items,rewrite,version);
    if (!questions.length) return;
    panel.close();
    let batchId;
    if (rewrite) {
      batchId = crypto.randomUUID().replaceAll("-","");
      for (const q of active()) {
        if (q.understood) Object.assign(q,{batch:batchId,batchVersion:version});
      }
      persist();
    }
    send(rewrite,questions,batchId);
  }
  $("askQuestions").onclick = ()=>batch(false);
  $("rewriteQuestions").onclick = ()=>batch(true);
  $("clearUnderstood").onclick = ()=>{
    const count = active().filter(q=>q.understood).length;
    if (count && confirm("把已理解的 "+count+" 条疑问移到「历史问题」？归档后不再参与改写。")) {
      archive(q=>q.understood);
    }
  };
  function bind(reportKey,reportVersion,label,onJump,onSend,receipt) {
    $("questionTools").hidden = !reportKey;
    if (key!==reportKey) {
      panel.close();
      editor.close();
      editing = null;
      key = reportKey;
      unsaved = false;
      items = [];
      stored = null;
      if (key) readSaved();
    }
    show(null);
    version = reportVersion;
    jump = onJump;
    send = onSend;
    $("questionReport").textContent = label || "";
    if (key && receipt && !unsaved) {
      // Re-read before matching a receipt, since another tab may have edited or unchecked a question.
      if (readSaved()) {
        const remaining = new Set(remainingQuestions(items,receipt));
        if (remaining.size<items.length && archive(q=>!remaining.has(q),true)) return true;
      }
    }
    refresh();
  }
  function addSource(item) {
    if (key) edit({...item,view:"source",part:"code",understood:false});
  }
  return {bind,show,addOverall,addSource,storageChanged};
})();

const questionSources = {overall:"整体疑问",summary:"AI 摘要",appendix:"附录与术语",description:"修改说明",code:"代码"};
const questionStates = {waiting:"待解答",understood:"已理解",rewritten:"已改写",archived:"手动归档"};

function overallLocation(item) {
  const scope = item.compareMode==="range" && item.base ? item.base.slice(0,10)+" → "+item.head.slice(0,10)
    : item.head?.slice(0,10);
  return [scope,item.commitTitle].filter(Boolean).join(" · ") || questionSources.overall;
}

// Read existing lists directly so questions from older reports do not need migration or a second copy.
function historyEntries(storage, prefix, labels = new Map()) {
  const entries = [];
  let skipped = 0;
  for (let i=0;i<storage.length;i++) {
    const key = storage.key(i);
    if (!key?.startsWith(prefix)) continue;
    const match = /^([a-f0-9]{40}|[a-f0-9]{64})[\\/]([\w@-]+)$/.exec(key.slice(prefix.length));
    if (!match) continue;
    try {
      const list = JSON.parse(storage.getItem(key));
      for (const item of list) {
        if (typeof item?.question!=="string" || (item.part!=="overall" && typeof item.quote!=="string")) continue;
        const status = item.archivedAt ? item.rewritten ? "rewritten" : "archived" :
          item.understood ? "understood" : "waiting";
        const part = Object.hasOwn(questionSources,item.part) ? item.part : "summary";
        entries.push({key,sha:match[1],report:match[2],displayName:labels.get(key),item,status,part,time:item.archivedAt || item.createdAt || 0});
      }
    } catch { skipped++; }
  }
  entries.sort((a,b)=>b.time-a.time || b.item.number-a.item.number);
  return {entries,skipped};
}

function filterHistory(entries,{sha,part,status,query}) {
  const text = query.trim().toLowerCase();
  return entries.filter(row=>{
    if ((sha && sha!==row.sha) || (part && part!==row.part) || (status && status!==row.status)) return false;
    const q = row.item;
    return !text || [q.question,q.answer,q.quote,q.path,q.location,q.commitTitle,q.style,row.sha,row.report,row.displayName]
      .some(field=>typeof field==="string" && field.toLowerCase().includes(text));
  });
}

// Re-read the report's list so a different tab's changes to other questions survive.
function replaceHistoryItem(storage,row,next) {
  const records = JSON.parse(storage.getItem(row.key));
  if (!Array.isArray(records)) return false;
  const index = records.findIndex(q=>q?.number===row.item.number);
  if (index<0 || JSON.stringify(records[index])!==JSON.stringify(row.item)) return false;
  if (next===null) records.splice(index,1);
  else records[index] = next;
  storage.setItem(row.key,JSON.stringify(records));
  return true;
}

function answerImageIds(item) {
  return Array.isArray(item.answerImages) ? item.answerImages : [];
}

function withAnswer(item,text,images=answerImageIds(item)) {
  const next = {...item,answer:text.trim()};
  if (!next.answer) delete next.answer;
  if (images.length) next.answerImages = images;
  else delete next.answerImages;
  return next;
}

function needsAnswer({item}) {
  return !answerImageIds(item).length && (item.answer==null || (typeof item.answer==="string" && !item.answer.trim()));
}

// Store the original blobs separately. Question lists remain small and move between
// reports without copying images. Only open the database for an actual image.
function imageTransaction(mode,operation) {
  return new Promise((resolve,reject)=>{
    const open = indexedDB.open("reviewpilot-answer-images",1);
    open.onupgradeneeded = ()=>open.result.createObjectStore("images");
    open.onerror = ()=>reject(open.error);
    open.onsuccess = ()=>{
      const db = open.result;
      let tx;
      try {
        tx = db.transaction("images",mode);
        const request = operation(tx.objectStore("images"));
        tx.oncomplete = ()=>resolve(request?.result);
        tx.onabort = ()=>reject(tx.error);
      } catch (error) {
        tx?.abort();
        reject(error);
      } finally { db.close(); }
    };
  });
}

function discardAnswerImages(ids) {
  if (!ids.length) return;
  return imageTransaction("readwrite",store=>{
    for (const id of ids) store.delete(id);
  }).catch(()=>toast("部分图片未能从浏览器存储中清除。"));
}

// Publish the new IDs only after all blobs are durable. A stale edit or full
// localStorage must leave the previous answer and its images untouched.
async function saveHistoryAnswer(storage,row,next,files) {
  if (files.size) await imageTransaction("readwrite",store=>{
    for (const [id,file] of files) store.add(file,id);
  });
  let saved = false;
  try {
    saved = replaceHistoryItem(storage,row,next);
    return saved;
  } finally {
    const dropped = saved ? answerImageIds(row.item).filter(id=>!answerImageIds(next).includes(id)) : [...files.keys()];
    await discardAnswerImages(dropped);
  }
}

async function pictureCanvas(blob,limit=Infinity) {
  const bitmap = await createImageBitmap(blob);
  try {
    const canvas = el("canvas");
    const scale = Math.min(1,limit/Math.max(bitmap.width,bitmap.height));
    canvas.width = Math.max(1,Math.round(bitmap.width*scale));
    canvas.height = Math.max(1,Math.round(bitmap.height*scale));
    canvas.getContext("2d").drawImage(bitmap,0,0,canvas.width,canvas.height);
    return canvas;
  } finally { bitmap.close(); }
}

function viewAnswerImage(blob) {
  const dialog = $("answerViewer"), box = $("answerPicture"), zoom = $("answerZoom");
  box.classList.remove("original");
  box.textContent = "正在读取图片…";
  zoom.disabled = true;
  zoom.textContent = "原始尺寸";
  zoom.onclick = ()=>{
    zoom.textContent = box.classList.toggle("original") ? "适应窗口" : "原始尺寸";
  };
  dialog.onclose = ()=>box.replaceChildren();
  dialog.showModal();
  const placeholder = box.firstChild;
  pictureCanvas(blob).then(canvas=>{
    if (!placeholder.isConnected) return;
    box.replaceChildren(canvas);
    canvas.onclick = zoom.onclick;
    zoom.disabled = false;
  }).catch(()=>{
    if (placeholder.isConnected) box.textContent = "无法打开原图。";
  });
}

async function showAnswerImage(host,id,file,remove) {
  const tile = el("div",undefined,"answer-image");
  const preview = el("button","读取中…","answer-preview");
  preview.type = "button";
  preview.disabled = true;
  preview.title = "点击放大";
  preview.setAttribute("aria-label","查看回答图片");
  tile.append(preview);
  if (remove) {
    const del = el("button","×","answer-remove");
    del.type = "button";
    del.title = "移除图片";
    del.setAttribute("aria-label",del.title);
    del.onclick = ()=>{tile.remove();remove(id);};
    tile.append(del);
  }
  host.append(tile);
  try {
    const blob = file || await imageTransaction("readonly",store=>store.get(id));
    if (!blob || !tile.isConnected) throw new Error();
    const canvas = await pictureCanvas(blob,remove ? 264 : 1440);
    preview.replaceChildren(canvas);
    preview.disabled = false;
    preview.onclick = ()=>viewAnswerImage(blob);
  } catch {
    if (file) {
      tile.remove();
      throw new Error("无法读取图片，请重新截图或选择其他图片。");
    }
    preview.textContent = "图片已丢失或无法读取";
  }
}

function unansweredRows(entries) {
  return entries.filter(needsAnswer).map(({sha,report,part,item})=>({
    head:sha,report,number:item.number,part,createdAt:item.createdAt,
    question:item.question,quote:item.quote,answer:""
  }));
}

// A file can be selected without a server upgrade. Validate the complete batch
// before matching it, so even a misspelled selector cannot broaden the scope.
function parseAnswerFile(text,now=Date.now()) {
  const rows = JSON.parse(text);
  const allowed = new Set(["head","question","report","number","part","createdAt","quote","answer","savedAt"]);
  if (!Array.isArray(rows) || !rows.length) throw new Error("empty");
  return rows.map(row=>{
    if (!row || Object.keys(row).some(key=>!allowed.has(key)) ||
        typeof row.head!=="string" || !/^([a-f0-9]{40}|[a-f0-9]{64})$/.test(row.head) ||
        ["question","answer"].some(k=>typeof row[k]!=="string" || !row[k].trim()) ||
        ["number","createdAt","savedAt"].some(k=>k in row && (!Number.isSafeInteger(row[k]) || row[k]<1)) ||
        ("part" in row && !Object.hasOwn(questionSources,row.part)) ||
        ("report" in row && (typeof row.report!=="string" || !/^[\w@-]+$/.test(row.report))) ||
        ("quote" in row && typeof row.quote!=="string")) throw new Error("format");
    return {...row,savedAt:Math.min(row.savedAt ?? now,now)};
  });
}

// Match against the complete history, including answered rows. Filtering those out first
// could silently send a reply to the wrong report when two questions have identical text.
function importAnswers(storage,prefix,answers) {
  const {entries,skipped} = historyEntries(storage,prefix);
  const candidates = new Map(), changed = new Set();
  let ambiguous = 0, added = 0, failed = 0;
  for (const answer of answers) {
    const matches = entries.filter(({sha,report,part,item})=>
      sha===answer.head && item.question===answer.question &&
      (answer.report===undefined || answer.report===report) &&
      (answer.part===undefined || answer.part===part) &&
      ["number","createdAt","quote"].every(field=>answer[field]===undefined || item[field]===answer[field]));
    if (!matches.length) continue;
    if (matches.length!==1 || (skipped && !answer.report)) { ambiguous++; continue; }
    const row = matches[0];
    if (!needsAnswer(row) || row.item.createdAt>answer.savedAt ||
        row.item.answerClearedAt>=answer.savedAt) continue;
    const prior = candidates.get(row);
    if (prior && prior.answer!==answer.answer) {
      ambiguous++;
      candidates.set(row,null);
    } else if (!candidates.has(row)) candidates.set(row,answer);
  }
  for (const [row,answer] of candidates) {
    if (!answer) continue;
    try {
      if (!replaceHistoryItem(storage,row,withAnswer(row.item,answer.answer))) { failed++; continue; }
      added++;
      changed.add(row.key);
    } catch { failed++; }
  }
  return {added,ambiguous,failed,changed};
}

// Keep the editable answer as plain text. A rectangular spreadsheet paste can use
// the same accessible table as a claim, without interpreting Markdown or HTML.
function answerBlocks(text) {
  if (typeof text!=="string" || !text.includes("\t")) return [String(text)];
  return text.split(/\r?\n\r?\n/).map(part=>{
    const [columns,...rows] = part.split(/\r?\n/).map(line=>line.split("\t"));
    return columns.length>1 && rows.length && rows.every(row=>row.length===columns.length)
      ? {columns,rows} : part;
  });
}

function analysisPrompt(rules,entries,includeQuotes) {
  const samples = entries.map(({sha,item,part,status},i)=>JSON.stringify({
    number:i+1,commit:sha.slice(0,10),source:questionSources[part],status:questionStates[status],
    style:item.style,question:item.question,
    ...(includeQuotes && part!=="overall" && {quote:item.quote.length>500 ? item.quote.slice(0,500)+"…（截断）" : item.quote})
  }));
  return [rules.action,rules.method,rules.output,samples.join("\n")].join("\n\n");
}

const questionHistory = (() => {
  let prefix, head, entries = [], filtered = [], skipped = 0;
  const labels = new Map();
  const list = $("historyRecords"), query = $("historyQuery"), scope = $("historyScope");
  const source = $("historySource"), status = $("historyStatus");
  function remove(row) {
    const warning = row.item.archivedAt ? "" : "这条问题也会从阅读疑问中移除。";
    if (!confirm("永久删除这条问题、原文快照和回答（含图片）？"+warning+"此操作无法撤销。")) return;
    try {
      if (replaceHistoryItem(localStorage,row,null)) {
        discardAnswerImages(answerImageIds(row.item));
        readingQuestions.storageChanged(row.key);
      } else toast("这条问题已经变更，请重新确认。");
      refresh();
    } catch { toast("删除失败，请检查浏览器存储。"); }
  }
  function editAnswer(row,details) {
    const dialog = $("answerEditor"), input = $("answerInput"), error = $("answerError");
    const form = $("answerForm"), save = $("saveAnswer"), picker = $("answerImageFile"), gallery = $("answerImages");
    const original = row.item.answer || "", existing = answerImageIds(row.item);
    const kept = new Set(existing), files = new Map();
    let pending = 0, saving = false, closed = false;
    $("answerTitle").textContent = needsAnswer(row) ? "添加回答" : "编辑回答";
    $("answerQuestion").textContent = "#"+row.item.number+"　"+row.item.question;
    error.textContent = "";
    input.value = original;
    function update() {
      const changed = files.size || kept.size!==existing.length || input.value.trim()!==original;
      save.disabled = !!pending || saving || !changed;
      save.textContent = saving ? "保存中…" : pending ? "读取图片…" :
        changed && !input.value.trim() && !kept.size && !files.size ? "清除回答" : "保存回答";
    }
    function detach(id) {
      kept.delete(id);
      files.delete(id);
      update();
    }
    function attach(list) {
      if (saving) return;
      error.textContent = "";
      for (const file of list) {
        if (!["image/png","image/jpeg","image/webp"].includes(file.type)) {
          error.textContent = "请选择 PNG、JPEG 或 WebP 图片。";
          continue;
        }
        const id = crypto.randomUUID();
        files.set(id,file);
        pending++;
        showAnswerImage(gallery,id,file,detach).catch(e=>{
          files.delete(id);
          if (!closed) error.textContent = e.message;
        }).finally(()=>{
          pending--;
          if (!closed) update();
        });
      }
      update();
    }
    for (const id of kept) showAnswerImage(gallery,id,null,detach);
    input.oninput = update;
    $("addAnswerImage").onclick = ()=>picker.click();
    picker.onchange = ()=>{
      attach(picker.files);
      picker.value = "";
    };
    dialog.onpaste = event=>{
      const images = Array.from(event.clipboardData?.files || []).filter(file=>file.type.startsWith("image/"));
      if (!images.length) return;
      event.preventDefault();
      attach(images);
    };
    dialog.oncancel = e=>{ if (saving) e.preventDefault(); };
    dialog.onclose = ()=>{
      closed = true;
      gallery.replaceChildren();
      files.clear();
      dialog.onpaste = dialog.oncancel = dialog.onclose = null;
      picker.onchange = input.oninput = form.onsubmit = $("addAnswerImage").onclick = null;
    };
    update();
    form.onsubmit = async e=>{
      e.preventDefault();
      if (save.disabled) return;
      const next = withAnswer(row.item,input.value,[...kept,...files.keys()]);
      if (needsAnswer({item:next})) {
        if (!confirm("清除这条回答及图片？问题和原文快照会保留。")) return;
        next.answerClearedAt = Date.now();
      }
      saving = form.inert = true;
      update();
      try {
        if (!await saveHistoryAnswer(localStorage,row,next,files)) {
          error.textContent = "这条问题或回答已变更。请先复制你的文字，再重新打开核对。";
          return;
        }
      } catch {
        error.textContent = "回答未保存。请检查浏览器存储空间和权限，或移除图片后重试。";
        return;
      } finally {
        saving = form.inert = false;
        update();
      }
      dialog.close();
      readingQuestions.storageChanged(row.key);
      row.item = next;
      if (!details.isConnected || !filterHistory([row],{query:query.value}).length) return refresh();
      updateTotals();
      const updated = card(row);
      updated.open = true;
      details.replaceWith(updated);
      updated.querySelector("summary").focus({preventScroll:true});
    };
    dialog.showModal();
  }
  function card(row) {
    const {item:q,sha,report,part,status,time} = row;
    const details = el("details",undefined,"history-question");
    const top = el("summary");
    const label = el("span",questionStates[status],"question-state "+status);
    const meta = el("span",undefined,"history-meta");
    const commit = el("code",sha.slice(0,10));
    commit.title = sha;
    meta.append(el("b",questionSources[part]),commit);
    const answered = !needsAnswer(row);
    if (answered) meta.append(el("b","有回答","has-answer"));
    if (q.commitTitle) meta.append(el("span",q.commitTitle));
    if (time) meta.append(el("time",new Date(time).toLocaleString("zh-CN",{hour12:false})));
    top.append(label,el("strong",q.question),meta);
    const body = el("div",undefined,"history-passage");
    if (part==="overall") body.append(el("div",overallLocation(q)));
    else body.append(el("div",q.location || q.path || questionSources[part]),el("blockquote",q.quote));
    const answer = el("section",undefined,"history-answer");
    const heading = el("div"), edit = el("button",answered ? "编辑回答" : "添加回答","link");
    edit.onclick = ()=>editAnswer(row,details);
    heading.append(el("b","回答"),edit);
    answer.append(heading);
    if (!answered) answer.append(el("p","暂无回答"));
    for (const block of q.answer ? answerBlocks(q.answer) : []) {
      answer.append(typeof block==="string" ? el("p",block) : claimTable(block));
    }
    const ids = answerImageIds(q);
    if (ids.length) {
      const gallery = el("div",undefined,"answer-images");
      answer.append(gallery);
      details.ontoggle = ()=>{
        gallery.replaceChildren();
        if (details.open) for (const id of ids) showAnswerImage(gallery,id);
      };
    }
    body.append(answer);
    const foot = el("div",undefined,"history-foot");
    const name = report==="@pending" ? "提问时暂无报告" : report==="main" ? "历史报告" : report;
    const del = el("button","删除","link");
    del.onclick = ()=>remove(row);
    const reportName = row.displayName || [name,q.style].filter(Boolean).join(" · ");
    foot.append(el("span",reportName+" · #"+q.number),del);
    body.append(foot);
    details.append(top,body);
    return details;
  }
  function more(start) {
    const block = filtered.slice(start,start+40);
    list.append(...block.map(card));
    const next = start+block.length;
    if (next<filtered.length) {
      const button = el("button","加载更多问题","link history-more");
      button.onclick = ()=>{button.remove();more(next);};
      list.append(button);
    }
  }
  function updateTotals() {
    const count = new Set(filtered.map(r=>r.sha)).size;
    const missing = filtered.filter(needsAnswer).length;
    $("exportUnanswered").disabled = !missing;
    $("historyCount").textContent = filtered.length+" 条问题 · "+count+" 个提交"+
      " · "+missing+" 条待补回答"+
      (skipped ? " · "+skipped+" 份记录无法读取" : "");
  }
  function render() {
    filtered = filterHistory(entries,{query:query.value,part:source.value,status:status.value,
      sha:scope.value==="commit" ? head : ""});
    updateTotals();
    const hasFilters = query.value || source.value || status.value;
    $("historyReset").hidden = !hasFilters && scope.value==="commit";
    $("analyzeHistory").disabled = !filtered.length;
    list.replaceChildren();
    list.scrollTop = 0;
    if (!entries.length) {
      const empty = el("div",undefined,"history-empty");
      empty.append(el("h2","还没有历史问题"),el("p","在 AI 摘要或精读里点「整体提问」，或选中原文后点「添加疑问」。保存后就能在这里找到，改写成功后也会保留。"),
        el("p","问题多了，可以按来源筛选，点「分析提示词」整理给 Agent。"));
      list.append(empty);
    } else if (!filtered.length) {
      const hint = !hasFilters && scope.value==="commit"
        ? "当前提交还没有问题。切换到「本仓库」可查看其他提交的问题。"
        : "没有匹配的问题，试试其他关键词或重置筛选。";
      list.append(el("p",hint,"questions-empty"));
    } else more(0);
  }
  function refresh() {
    if (!prefix || $("questionHistory").hidden) return;
    try { ({entries,skipped} = historyEntries(localStorage,prefix,labels)); }
    catch {
      entries = filtered = [];
      $("historyCount").textContent = "无法读取历史问题，请检查浏览器本地存储权限。";
      $("exportUnanswered").disabled = true;
      $("analyzeHistory").disabled = true;
      list.replaceChildren();
      return;
    }
    render();
  }
  function resetFilters() {
    query.value = source.value = status.value = "";
    scope.value = "commit";
  }
  function open(directory,sha,options,onlyCommit=false) {
    const repoPrefix = "rp:questions:"+directory.slice(0,-sha.length);
    if (repoPrefix!==prefix) labels.clear();
    if (repoPrefix!==prefix || sha!==head) resetFilters();
    if (onlyCommit) scope.value = "commit";
    for (const option of options) labels.set("rp:questions:"+directory+"/"+option.value,option.text);
    prefix = repoPrefix;
    head = sha;
    refresh();
  }
  function syncAnswers(info,sha,previous) {
    if (info.answerError && info.answerError!==previous?.answerError) toast(info.answerError);
    if (!info.answers) return;
    if ($("answerEditor").open || $("questionEditor").open) {
      delete info.answerStamp; // Retry after editing, even if this poll started earlier.
      return;
    }
    applyAnswers("rp:questions:"+info.directory.slice(0,-sha.length),info.answers);
  }
  function applyAnswers(repoPrefix,answers,manual=false) {
    try {
      const result = importAnswers(localStorage,repoPrefix,answers);
      for (const key of result.changed) readingQuestions.storageChanged(key);
      if (result.added && prefix===repoPrefix) refresh();
      const notes = [];
      if (result.added) notes.push("已补全 "+result.added+" 条回答");
      if (result.ambiguous) notes.push(result.ambiguous+" 条匹配不唯一，已跳过");
      if (result.failed) notes.push(result.failed+" 条未保存，请检查存储后刷新");
      if (notes.length) toast(notes.join(" · "));
      else if (manual) toast("没有匹配的空白回答，已保留现有记录。");
    } catch { toast("批量补答未完成，请检查浏览器存储权限后刷新。"); }
  }
  $("importAnswers").onclick = ()=>$("answerFile").click();
  $("answerFile").onchange = async event=>{
    const file = event.target.files[0];
    event.target.value = "";
    if (!file || !prefix) return;
    if (file.size>2000000) return toast("回答文件超过 2 MB，请分批导入。");
    const target = prefix, commit = scope.value==="commit" ? head : "";
    let rows;
    try { rows = parseAnswerFile(await file.text()); }
    catch { return toast("无法读取回答，请检查 JSON 格式并填写每条回答。"); }
    if (target!==prefix || $("questionHistory").hidden || (commit && commit!==head) ||
        $("answerEditor").open || $("questionEditor").open) return toast("页面已切换，请重新导入。");
    if (commit) rows = rows.filter(row=>row.head===commit);
    if (!rows.length) return toast("文件里没有当前提交的回答。");
    applyAnswers(target,rows,true);
  };
  $("exportUnanswered").onclick = ()=>{
    const data = JSON.stringify(unansweredRows(filtered),null,2);
    const url = URL.createObjectURL(new Blob([data],{type:"application/json"}));
    const link = el("a");
    link.href = url;
    link.download = "reviewpilot-answers.json";
    link.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  };
  query.oninput = source.onchange = status.onchange = scope.onchange = render;
  $("historyReset").onclick = ()=>{resetFilters();render();};
  window.addEventListener("storage",event=>{
    if (prefix && (!event.key || event.key.startsWith(prefix))) refresh();
  });

  function analyze(rules) {
    if (!filtered.length) return;
    const recent = filtered.slice(0,50);
    const input = $("analysisText"), include = $("includeQuotes");
    $("analysisNote").textContent = (filtered.length>recent.length ? "取筛选结果中最近 50 条" : "包含筛选出的 "+recent.length+" 条问题")+
      "。请先检查内容，再复制给 Agent。页面不会自动发送数据或修改提示词。";
    include.checked = false;
    include.onchange = ()=>{
      input.value = analysisPrompt(rules,recent,include.checked);
      $("analysisStatus").textContent = "";
    };
    include.onchange();
    $("historyAnalysis").showModal();
  }
  $("copyAnalysis").onclick = async ()=>{
    try {
      await navigator.clipboard.writeText($("analysisText").value);
      $("analysisStatus").textContent = "已复制，粘贴到 Agent 窗口";
    } catch {
      $("analysisText").select();
      $("analysisStatus").textContent = "请按 Ctrl+C 复制";
    }
  };
  return {open,analyze,syncAnswers};
})();
