"use strict";

// Figures contain plain text only. The enclosing claim supplies the source and question anchor.
function claimTable({columns,rows}) {
  const frame = el("div",undefined,"claim-table");
  const table = el("table");
  const header = table.createTHead().insertRow();
  for (const name of columns) {
    const cell = el("th",name);
    cell.scope = "col";
    header.append(cell);
  }
  const body = table.createTBody();
  for (const values of rows) {
    const row = body.insertRow();
    for (const value of values) row.insertCell().textContent = value;
  }
  frame.append(table);
  return frame;
}

function claimFlow(steps) {
  function node(step) {
    const box = el("div",undefined,"flow-node");
    box.append(el("strong",step.label));
    if (step.detail) box.append(el("p",step.detail));
    return box;
  }
  const flow = el("ol",undefined,"claim-flow");
  flow.setAttribute("aria-label","流程图");
  for (const step of steps) {
    const row = el("li");
    row.append(node(step));
    if (step.branches) {
      const branches = el("ul",undefined,"flow-branches");
      for (const branch of step.branches) {
        const path = el("li");
        path.append(node(branch));
        branches.append(path);
      }
      row.append(branches);
    }
    flow.append(row);
  }
  return flow;
}

function appendixEntries(report) {
  const entries = new Map();
  for (const a of report?.appendices || []) entries.set("appendix/"+a.id,{...a,appendixId:a.id});
  for (const word of report?.glossary || []) entries.set("term/"+word.term,
    {title:word.term,term:word.term,word,category:"专业概念"});
  return entries;
}

function createAppendices({button,definition,briefText,annotate,hideTerm,showQuestions,resume}) {
  const layer = $("appendixLayer"), content = $("appendixContent"), toggle = $("terms");
  let entries = new Map(), opener, page, outerY;
  const trail = [];
  function close(restore=true) {
    if (layer.hidden) return;
    hideTerm();
    layer.hidden = true;
    toggle.setAttribute("aria-expanded","false");
    $("summary").inert = $("diff").inert = false;
    content.replaceChildren();
    page = null;
    trail.length = 0;
    if (restore) {
      resume();
      (opener?.isConnected ? opener : toggle).focus({preventScroll:true});
      hideTerm();
      if (outerY!==window.scrollY) window.scrollTo(0,outerY);
    }
    opener = null;
  }
  function bind(report) {
    close(false);
    entries = appendixEntries(report);
    toggle.hidden = !entries.size;
    const counts = [report?.appendices?.length && report.appendices.length+" 篇附录",
      report?.glossary?.length && report.glossary.length+" 个术语"].filter(Boolean);
    toggle.textContent = counts.length===2 ? "附录与术语" : report?.appendices?.length ? "附录" : "术语表";
    toggle.title = counts.join(" · ");
  }
  function links(ids) {
    const row = el("div",undefined,"appendix-links");
    for (const id of ids) {
      const key = "appendix/"+id;
      if (key===page && !layer.hidden) continue;
      const entry = entries.get(key);
      if (entry) row.append(button(entry.title+" ›",()=>open(key),"appendix-link"));
    }
    return row;
  }
  function directory() {
    const groups = new Map();
    for (const [key,item] of entries) {
      if (!groups.has(item.category)) groups.set(item.category,[]);
      groups.get(item.category).push(button(item.title+" ›",()=>open(key),"index-link"));
    }
    for (const [category,buttons] of groups) {
      const group = el("section",undefined,"appendix-group");
      group.append(el("h3",category),...buttons);
      content.append(group);
    }
  }
  function open(key,previous) {
    const item = entries.get(key);
    if (!entries.size || (key && !item)) return false;
    if (layer.hidden) {
      opener = document.activeElement;
      outerY = window.scrollY;
    } else if (!previous && key && page && page!==key) {
      trail.push({key:page,scroll:content.scrollTop});
    }
    if (!key) trail.length = 0;
    hideTerm();
    page = key;
    layer.hidden = false;
    toggle.setAttribute("aria-expanded","true");
    $("summary").inert = $("diff").inert = true;
    $("appendixIndex").hidden = !item;
    $("appendixBack").hidden = !trail.length;
    $("appendixCategory").textContent = item?.category || toggle.title;
    content.replaceChildren();
    if (item) {
      if (item.word) {
        content.append(definition(item.word));
        if (item.word.appendix) content.append(links([item.word.appendix]));
      } else {
        content.append(el("h2",item.title));
        for (const ref of item.claims) content.append(briefText(ref));
        annotate(content);
      }
      showQuestions(content,{view:"appendix",part:"appendix",pageId:key,
        appendixId:item.appendixId,term:item.term,location:"附录 · "+item.category+" · "+item.title});
    } else {
      directory();
      readingQuestions.show(null);
    }
    content.scrollTop = previous?.scroll || 0;
    content.focus({preventScroll:true});
    const top = layer.getBoundingClientRect().top;
    if (top<0 || top>window.innerHeight/2) layer.scrollIntoView({block:"start"});
    return true;
  }
  toggle.onclick = ()=>layer.hidden ? open() : close();
  $("appendixBack").onclick = ()=>{
    const previous = trail.pop();
    if (previous) open(previous.key,previous);
  };
  $("appendixIndex").onclick = ()=>open();
  $("closeAppendix").onclick = ()=>close();
  layer.onclick = e=>{ if (e.target===layer) close(); };
  document.addEventListener("keydown",e=>{
    if (e.key==="Escape" && !layer.hidden && !document.querySelector("dialog[open]")) close();
  });
  function position() {
    return page && {key:page,scroll:content.scrollTop};
  }
  return {open,close,bind,links,position};
}
