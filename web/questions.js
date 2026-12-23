"use strict";

// Attach questions asked before the first report to the first valid report opened.
function attachPendingQuestions(prefix, name, legacy) {
  const pending = prefix+(legacy ? "main" : "@pending");
  const target = prefix+name;
  if (pending===target) return;
  try {
    const old = JSON.parse(localStorage.getItem(pending));
    if (!Array.isArray(old) || !old.length) return;
    const moving = old.filter(q=>!legacy || (q.part==="code" && q.version===""));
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
  } catch { toast("暂时无法接续之前的代码疑问，请检查浏览器存储。"); }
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
  if (item.version!==version) return -1;
  const {start,before,quote,after} = item;
  const context = before+quote+after;
  if (start>=before.length && text.startsWith(context,start-before.length)) return start;
  const index = text.indexOf(context);
  return index<0 || index!==text.lastIndexOf(context) ? -1 : index+before.length;
}

function questionBatch(items, rewrite, version) {
  return items.filter(q=>q.understood===rewrite).map(q=>({
    number:q.number, location:q.location, pageId:q.pageId, blockId:q.blockId, claimId:q.claimId,
    ...(q.path && {path:q.path,previous:q.previous,part:q.part,head:q.head,base:q.base,ranges:q.ranges}),
    quote:q.quote, question:q.question, sourceVersion:q.version, reportChanged:q.version!==version
  }));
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
  return items.filter(q=>!q.understood || q.batch!==receipt.batch ||
    q.batchVersion!==receipt.source || !receipt.numbers.includes(q.number));
}

const readingQuestions = (() => {
  let key, version, items = [], current, pending, editing, jump, send, unsaved = false;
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
      if (!lines && parent.closest("button:not(.term),a,.badge,[hidden],.edition-bar")) continue;
      const block = lines ? parent : parent.closest("p,h2,h3,li,td,summary,pre") || parent;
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
    const start = questionOffset(index.text,item,item.part==="code" ? item.version : version);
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
    return current && q.view===current.place.view && q.pageId===current.place.pageId &&
      q.filter===current.place.filter && (q.view!=="diff" ||
        (q.path===current.place.path && q.base===current.place.base && q.head===current.place.head));
  }
  function highlight() {
    if (!globalThis.CSS?.highlights) return;
    CSS.highlights.delete("reading-question");
    const indexes = new Map(), ranges = [];
    for (const item of items.filter(sameView)) {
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
  function show(root,place,matchEdit) {
    dismiss();
    current = root ? {root,place,matchEdit} : null;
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
    pending = {...place,...anchor,version,understood:false,
      claimId:parent.closest("[data-claim]")?.dataset.claim,
      blockId:parent.closest("[data-block]")?.dataset.block};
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
    const editPassage = pending.part!=="code" && !parent.closest("pre,code") && current.matchEdit?.(pending);
    $("editSelection").hidden = !editPassage;
    $("editSelection").onclick = ()=>{
      dismiss();
      window.getSelection().removeAllRanges();
      editPassage();
    };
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

  function edit(item) {
    editing = item;
    $("questionEditTitle").textContent = item.question ? "编辑疑问" : "添加疑问";
    $("questionLocation").textContent = item.location;
    $("questionQuote").textContent = item.quote;
    input.value = item.question || "";
    input.oninput();
    editor.showModal();
    input.focus();
  }
  input.oninput = ()=>$("saveQuestion").disabled = !input.value.trim();
  $("questionForm").onsubmit = e=>{
    e.preventDefault();
    if (!editing || !input.value.trim()) return;
    if (!items.includes(editing)) {
      editing.number = (items.at(-1)?.number || 0)+1;
      items.push(editing);
    }
    if (editing.question!==input.value.trim()) delete editing.batch;
    editing.question = input.value.trim();
    editor.close();
    persist();
    if (!panel.open) toast(unsaved ? "无法保存到本机，疑问仅在当前页保留" : "已添加到阅读疑问");
  };
  function persist(statusOnly = false) {
    try { localStorage.setItem(key,JSON.stringify(items)); unsaved = false; }
    catch { unsaved = true; }
    if (statusOnly) updateActions();
    else refresh();
  }
  function refresh() {
    $("questionCount").textContent = items.length;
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
    if (!items.length) cards.append(el("p","选中 AI 摘要、文件修改说明或代码，点「添加疑问」。","questions-empty"));
    for (const item of items) {
      const card = el("section",undefined,"question-card");
      card.append(link("#"+item.number+"　"+item.location,()=>locate(item)));
      if (item.part!=="code" && item.version!==version) card.append(el("small","报告已更新 · 以下为原文快照","old-quote"));
      card.append(el("blockquote",item.quote),el("p",item.question));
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
        items = items.filter(q=>q!==item);
        persist();
      });
      remove.onblur = ()=>{ remove.textContent = "删除"; };
      actions.append(label,link("编辑",()=>edit(item)),remove);
      card.append(actions);
      cards.append(card);
    }
    updateActions();
  }
  function updateActions() {
    const understood = items.filter(q=>q.understood).length, waiting = items.length-understood;
    $("askQuestions").textContent = "复制解答任务 · "+waiting;
    $("rewriteQuestions").textContent = "复制改写任务 · "+understood;
    $("askQuestions").disabled = !waiting;
    $("rewriteQuestions").disabled = !understood || !version || !$("guideError").hidden;
    $("clearUnderstood").hidden = !understood;
    $("questionStatus").textContent = unsaved ? "无法保存到本机，刷新后可能丢失。" :
      !$("guideError").hidden ? "当前报告校验失败，请先修复再改写。" :
      !version ? "可直接解答代码疑问。生成报告后才能改写文件说明。" : "";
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
      for (const q of items) {
        if (q.understood) Object.assign(q,{batch:batchId,batchVersion:version});
      }
      persist();
    }
    send(rewrite,questions,batchId);
  }
  $("askQuestions").onclick = ()=>batch(false);
  $("rewriteQuestions").onclick = ()=>batch(true);
  $("clearUnderstood").onclick = ()=>{
    const count = items.filter(q=>q.understood).length;
    if (!count || !confirm("删除已勾选的 "+count+" 条疑问？未勾选的会保留。此操作无法撤销。")) return;
    items = items.filter(q=>!q.understood);
    persist();
  };
  function bind(reportKey,reportVersion,label,onJump,onSend,receipt) {
    $("questions").hidden = !reportKey;
    if (key!==reportKey) {
      panel.close();
      editor.close();
      editing = null;
      key = reportKey;
      unsaved = false;
      items = [];
      if (key) {
        try {
          const saved = JSON.parse(localStorage.getItem(key));
          if (Array.isArray(saved)) items = saved;
        } catch { unsaved = true; }
      }
    }
    show(null);
    version = reportVersion;
    jump = onJump;
    send = onSend;
    $("questionReport").textContent = label || "";
    if (key && receipt && !unsaved) {
      // Another tab might have edited, unchecked or added a question while the Agent was working.
      try {
        const saved = JSON.parse(localStorage.getItem(key));
        if (Array.isArray(saved)) items = saved;
      } catch { unsaved = true; }
      const remaining = remainingQuestions(items,receipt);
      if (!unsaved && remaining.length<items.length) {
        const count = items.length-remaining.length;
        items = remaining;
        persist();
        toast(unsaved ? "疑问清理未保存" : "已移除 "+count+" 条改写完成的疑问");
        return true;
      }
    }
    refresh();
  }
  return {bind,show};
})();
