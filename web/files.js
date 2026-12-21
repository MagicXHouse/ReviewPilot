"use strict";

// Git owns the file list and line counts. Agent priorities are scoped to one report.
const changedFiles = (() => {
  const labels = {A:"新增", M:"修改", D:"删除", R:"重命名", T:"类型变化"};
  const priority = {high:"高", medium:"中", low:"低", unknown:"未评"};
  const order = {high:0, medium:1, low:2, unknown:3};
  const skip = {sensitive:"疑似敏感文件，已隐藏正文。", binary:"二进制文件，无文本行数。",
    large:"超过文本预览的文件数量或路径预算，下面仅展示统计。"};
  let entries = [], visible = [], patches = new Map(), ratings = new Map();
  let index = 0, filter = "all", range = false, manual = false, active = false;
  let drawn;

  function load(data, sameCommit) {
    entries = data.changes;
    patches = new Map(data.files.map(f=>[f.path,f]));
    if (!sameCommit) {
      filter = "all";
      $("fileFilter").value = "";
      ratings = new Map();
      manual = false;
      range = false;
    }
    rebuild(sameCommit);
  }
  function attach(guide) {
    ratings = new Map((guide?.report.fileReviews || []).map(item=>[item.path,item]));
    range = guide?.snapshot.compareMode==="range";
    if (!ratings.size && filter !== "unknown") filter = "all";
    rebuild(manual);
  }
  function show(value) {
    active = value;
    $("filePane").hidden = !value;
    document.body.classList.toggle("with-files",value);
    if (value) {
      $("changeCommit").hidden = false;
      $("changeCommit").lastChild.textContent = "切换提交";
      scrollActive();
    }
  }
  function key(f) { return ratings.get(f.path)?.priority || "unknown"; }
  function badge(f) {
    return el("span",priority[key(f)],"importance " + key(f));
  }
  function stats(f) {
    const row = el("span",undefined,"fileStats");
    row.append(el("span",labels[f.status] || f.status,"changeState " + f.status));
    if (f.added == null) row.append(el("small","二进制"));
    else row.append(el("b","+" + fmt(f.added),"insertions"), el("b","−" + fmt(f.deleted),"removals"));
    return row;
  }
  function card(f,i) {
    const button = el("button",undefined,"fileRow");
    const parts = f.path.split("/");
    const name = parts.pop();
    const dir = parts.join("/") || "根目录";
    const detail = el("div");
    detail.append(el("small",dir),stats(f));
    button.append(badge(f),el("strong",name),detail);
    button.title = [f.previous,f.path,ratings.get(f.path)?.reason].filter(Boolean).join("\n");
    button.onclick = ()=>pick(i);
    return button;
  }
  function rebuild(keep) {
    const previous = keep && visible[index]?.path;
    const term = $("fileFilter").value.trim().toLowerCase();
    const matches = entries.filter(f=>(f.path+"\n"+(f.previous||"")).toLowerCase().includes(term));
    const counts = {all:matches.length, high:0, medium:0, low:0, unknown:0};
    for (const item of matches) counts[key(item)]++;
    $("fileCount").textContent = "变更文件 · " + entries.length;
    $("priorityFilters").replaceChildren(...Object.keys(counts).map(value=>{
      const b = el("button",(priority[value] || "全部")+" "+counts[value]);
      b.setAttribute("aria-pressed", String(filter === value));
      b.onclick=()=>{filter=value;manual=false;rebuild(false);};
      return b;
    }));
    visible = matches.filter(f=>filter==="all" || filter===key(f))
      .sort((a,b)=>order[key(a)]-order[key(b)]);
    $("fileRows").replaceChildren(...visible.map(card));
    if (!visible.length) $("fileRows").append(el("p","没有匹配的文件","hint"));
    $("files").replaceChildren(...visible.map((f,i)=>
      new Option(f.path + (patches.get(f.path)?.clipped ? "  [片段]" : ""),String(i))));
    $("files").disabled = !visible.length;
    pick(Math.max(0,visible.findIndex(f=>f.path===previous)),false);
  }
  function scrollActive() {
    const row = $("fileRows").children[index];
    const list = $("fileRows");
    if (active && row && (row.offsetTop < list.scrollTop ||
        row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight)) {
      list.scrollTop = row.offsetTop - list.clientHeight/2;
    }
  }
  function pick(i, byUser=true) {
    if (byUser) manual=true;
    $("fileRows").querySelector(".current")?.classList.remove("current");
    index = i;
    const f = visible[i];
    $("prev").disabled = i<=0;
    $("next").disabled = i>=visible.length-1;
    $("position").textContent = (f ? i+1 : 0)+" / "+visible.length;
    $("files").selectedIndex = f ? i : -1;
    $("files").title = f?.path || "";
    const info = $("fileInfo");
    info.replaceChildren();
    if (!f) {
      info.append(el("span","切换重要度或清空文件搜索后继续。"));
      drawn = null;
      drawDiff(null);
      return;
    }
    $("fileRows").children[i].classList.add("current");
    scrollActive();
    info.append(badge(f),stats(f));
    if (f.previous) info.append(el("span","原路径　"+f.previous));
    if (range) info.append(el("span","重要度来自跨提交报告，行数仅统计当前提交。","rangeInfo"));
    info.append(el("span",ratings.get(f.path)?.reason || "当前报告没有对这个文件评级。","whyFile"));
    if (f.skipped) info.append(el("span",skip[f.skipped]));
    const patch = patches.get(f.path);
    // Keep the selected lines and scroll position when only the rating changes.
    if (!patch || patch !== drawn) drawDiff(patch);
    drawn = patch;
  }

  $("fileFilter").oninput = ()=>rebuild(true);
  $("files").onchange = ()=>pick($("files").selectedIndex);
  $("prev").onclick = ()=>pick(index-1);
  $("next").onclick = ()=>pick(index+1);
  return {show,load,attach, current:()=>visible[index]};
})();
