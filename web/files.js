"use strict";

// Git owns the file list and line counts. Agent priorities are scoped to one report.
const changedFiles = (() => {
  const labels = {A:"新增", M:"修改", D:"删除", R:"重命名", T:"类型变化"};
  const priority = {high:"高", medium:"中", low:"低", unknown:"未评估"};
  const order = {high:0, medium:1, low:2, unknown:3};
  const skip = {sensitive:"疑似敏感文件，已隐藏正文。", binary:"二进制文件，无文本行数。",
    large:"超过文本预览的文件数量或路径预算，下面仅展示统计。"};
  let changes = [], entries = [], visible = [], patches = new Map(), ratings = new Map();
  let index = 0, filter = "all", range = false, manual = false, active = false;
  let drawn, expanded = false, hasReport = false;

  function load(data, sameCommit, wide = false) {
    expanded = wide;
    const {sensitive, binary, large} = data.skipped;
    const issues = [sensitive && "已隐藏 " + sensitive + " 个敏感文件",
      binary && binary + " 个二进制文件", large && large + " 个文件仅显示统计",
      data.partial && data.partial + " 个文件的差异被截断"].filter(Boolean);
    $("omissions").hidden = !issues.length;
    $("omissions").textContent = issues.join(" · ");
    $("expand").hidden = !wide && !data.partial;
    $("expand").textContent = wide ? "恢复精简范围" : "扩大预览范围";
    changes = data.changes;
    patches = new Map(data.files.map(f=>[f.path,f]));
    if (!sameCommit) {
      hasReport = false;
      $("priorityFilters").hidden = true;
      filter = "all";
      $("fileFilter").value = "";
      ratings = new Map();
      manual = false;
      range = false;
    }
    refreshFiles(sameCommit);
  }
  function attach(guide) {
    ratings = new Map((guide?.report.fileReviews || []).map(item=>[item.path,item]));
    range = guide?.snapshot.compareMode==="range";
    hasReport = !!guide;
    const ranked = [...ratings.values()].some(item=>item.priority);
    const missing = changes.some(f=>key(f)==="unknown");
    const described = changes.every(f=>ratings.get(f.path)?.description);
    const rateOnly = hasReport && missing && described;
    $("describeFiles").textContent = !hasReport ? "生成报告" : rateOnly ? "补充优先级" :
      missing ? "补充说明和优先级" : described ? "更新说明" : "补充说明";
    $("describeFiles").dataset.intent = rateOnly ? "rate" : "files";
    $("priorityFilters").hidden = !ranked;
    if (!ranked || !changes.some(f=>key(f)===filter)) filter = "all";
    refreshFiles(manual);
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
    const b = el("span",priority[key(f)],"importance " + key(f));
    b.hidden = !hasReport;
    b.title = ratings.get(f.path)?.reason || "报告尚未评估此文件";
    return b;
  }
  function stats(f) {
    const row = el("span",undefined,"fileStats");
    row.append(el("span",labels[f.status] || f.status,"changeState " + f.status));
    if (f.added == null) row.append(" ",el("small","二进制"));
    else row.append(" ",el("b","+" + fmt(f.added),"insertions")," ",el("b","−" + fmt(f.deleted),"removals"));
    return row;
  }
  function refreshFiles(keep) {
    // Keep every file accessible in the picker, even when the sidebar is filtered.
    entries = changes.slice().sort((a,b)=>order[key(a)]-order[key(b)]);
    const options = entries.map(f=>{
      const option = new Option("",f.path);
      const text = f.path + (patches.get(f.path)?.clipped ? "  [片段]" : "");
      if (hasReport) option.append(badge(f)," ");
      option.append(stats(f)," ",el("span",text,"filePath"));
      return option;
    });
    if (CSS.supports("appearance:base-select")) {
      const button = el("button");
      button.append(el("selectedcontent"));
      options.unshift(button);
    }
    $("files").replaceChildren(...options);
    $("files").disabled = !entries.length;
    rebuild(keep ? visible[index]?.path : null);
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
  function rebuild(previous) {
    const term = $("fileFilter").value.trim().toLowerCase();
    const matches = entries.filter(f=>(f.path+"\n"+(f.previous||"")).toLowerCase().includes(term));
    const counts = {all:matches.length, high:0, medium:0, low:0, unknown:0};
    for (const item of matches) counts[key(item)]++;
    $("fileCount").textContent = "变更文件 · " + entries.length;
    if (!counts.unknown && filter!=="unknown") delete counts.unknown;
    $("priorityFilters").replaceChildren(...Object.keys(counts).map(value=>{
      const b = el("button",(priority[value] || "全部")+" "+counts[value]);
      b.setAttribute("aria-pressed", String(filter === value));
      b.onclick=()=>{filter=value;manual=false;rebuild();};
      return b;
    }));
    visible = matches.filter(f=>filter==="all" || filter===key(f));
    $("fileRows").replaceChildren(...visible.map(card));
    if (!visible.length) $("fileRows").append(el("p","没有匹配的文件","hint"));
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
    $("files").value = f?.path || "";
    $("files").title = f?.path || "";
    const info = $("fileInfo");
    info.replaceChildren();
    if (!f) {
      info.append(el("span","切换重要度或清空文件搜索后继续。"));
      drawn = null;
      drawDiff(null);
      reader.showFile(null);
      return;
    }
    $("fileRows").children[i].classList.add("current");
    scrollActive();
    info.append(badge(f),stats(f));
    if (f.previous) info.append(el("span","原路径　"+f.previous));
    if (range) info.append(el("span","按报告指定的提交范围比较","rangeInfo"));
    const reason = ratings.get(f.path)?.reason;
    if (reason) info.append(el("span",reason,"whyFile"));
    if (f.skipped) info.append(el("span",skip[f.skipped]));
    const patch = patches.get(f.path);
    // Keep the selected lines and scroll position when only the rating changes.
    if (!patch || patch !== drawn) drawDiff(patch);
    drawn = patch;
    reader.showFile(f);
  }

  $("fileFilter").oninput = ()=>rebuild(visible[index]?.path);
  function selectPath(path) {
    const i = visible.findIndex(f=>f.path===path);
    if (i >= 0) return pick(i);
    manual = true;
    filter = "all";
    $("fileFilter").value = "";
    rebuild(path);
  }
  $("files").onchange = () => selectPath($("files").value);
  function openPath(path) {
    if (!entries.some(f=>f.path===path)) return;
    selectPath(path);
    reader.enter("diff");
    return true;
  }
  $("prev").onclick = ()=>pick(index-1);
  $("next").onclick = ()=>pick(index+1);
  return {show,load,attach,openPath, expanded:()=>expanded, current:()=>visible[index]};
})();
