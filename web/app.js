"use strict";

const $ = id => document.getElementById(id);
const icons = {
  clock:"M3 12a9 9 0 1 0 2-5.7L2 9m0-5v5h5m5-2v5l4 2",
  book:"M12 6Q7 3 2 5V19Q7 17 12 20Q17 17 22 19V5Q17 3 12 6V20",
  settings:"M10 3h4l1 2 2 1 2-.5 2 3.5-1.5 2v2L21 15l-2 3.5-2-.5-2 1-1 2h-4l-1-2-2-1-2 .5L3 15l1.5-2v-2L3 9l2-3.5L7 6l2-1z M15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0",
  folder:"M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z M3 10h18",
  arrow:"M5 12h14m-6-6 6 6-6 6", refresh:"M20 10a8 8 0 1 0-2 8M20 4v6h-6",
  search:"M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 1 1 13 0 M15.5 15.5 21 21",
  branch:"M6 3v12m3 3a3 3 0 1 1-6 0 3 3 0 1 1 6 0M18 9a3 3 0 1 1 0-6 3 3 0 1 1 0 6v1q0 6-9 7",
  copy:"M9 9h11v12H9z M5 15H3V3h11v2", person:"M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0 M4 21a8 7 0 0 1 16 0",
  diff:"M4 4h16v16H4z M8 9h8m-4-3v6m-4 4h8",
  spark:"M10 3q1 9 8 10-7 1-8 9-1-8-8-9 7-1 8-10ZM19 2v6m-3-3h6",
  shield:"M12 2 3 6v5q0 7 9 11 9-4 9-11V6z M8 12l3 3 5-6",
  file:"M5 3h9l5 5v13H5z M14 3v6h5 M9 13h6m-6 4h5",
  up:"M6 15l6-6 6 6", down:"M6 9l6 6 6-6", close:"M5 5l14 14M5 19 19 5"
};
for (const node of document.querySelectorAll("[data-icon]")) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const path = document.createElementNS(svg.namespaceURI, "path");
  for (const [name, value] of Object.entries({viewBox:"0 0 24 24", fill:"none", stroke:"currentColor",
    "stroke-width":"1.75", "stroke-linejoin":"round", "stroke-linecap":"round", "aria-hidden":"true"})) {
    svg.setAttribute(name, value);
  }
  path.setAttribute("d", icons[node.dataset.icon]);
  svg.append(path);
  node.replaceWith(svg);
}

let config, repo, snapshot, timer;
let version = 0, apiKey = "", model = "", models = [];
const fmt = n => n.toLocaleString("en-US");
function el(tag, text, cls) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (cls) node.className = cls;
  return node;
}
function toast(text) {
  clearTimeout(timer);
  $("toast").textContent = text;
  $("toast").hidden = false;
  timer = setTimeout(() => $("toast").hidden = true, 3500);
}
async function api(route, data = {}) {
  let response;
  try {
    response = await fetch("/api/" + route, {method:"POST", headers:{
      "Content-Type":"application/json", "X-ReviewPilot":"local"
    }, body:JSON.stringify(data)});
  } catch {
    throw new Error("无法连接本机服务，请检查 ReviewPilot 是否在运行。");
  }
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || "请求失败");
  return body;
}
async function copy(text) {
  try { await navigator.clipboard.writeText(text); toast("已复制"); }
  catch { toast("无法访问剪贴板，请手动复制。"); }
}

function showError(text = "") {
  $("repoError").hidden = !text;
  $("repoError").textContent = text;
}
function visibleCommits() {
  return filterCommits(repo.commits,snapshot,$("query").value,$("tagFilter").value,$("readFilter").value);
}
function list() {
  const term = $("query").value.trim().toLowerCase();
  const items = visibleCommits();
  reader.hideTerm();
  $("commits").replaceChildren(...items.map(commit => {
    const row = el("button", undefined, "commit");
    row.classList.toggle("current", commit.sha === snapshot?.sha);
    const title = el("strong",commit.title || "无提交说明");
    title.title = commit.title;
    const meta = el("div");
    const author = el("span",commit.author);
    author.title = commit.author;
    meta.append(el("code",commit.sha.slice(0,8)),author,el("time",commit.date));
    row.append(title,meta);
    const badges = commitBadges(commit,repo.cardConfig?.priorities);
    const status = badges.length>1 ? el("div",undefined,"commit-status") : meta;
    for (const entry of badges) {
      const badge = el("span",entry.term,entry.css);
      reader.bindTip(badge,entry);
      status.append(badge);
    }
    if (status!==meta) row.append(status);
    if (badges.length) row.setAttribute("aria-description",badges.map(b=>b.definition).join(" "));
    row.onclick = () => selectCommit(commit.sha);
    return row;
  }));
  $("listHint").hidden = items.length > 0;
  $("listHint").textContent = /^[0-9a-f]{7,64}$/.test(term)
    ? "按回车在仓库中查找此 SHA" : "已加载的记录中没有匹配项";
  $("more").hidden = !repo.more;
}
function showCard() {
  const card = snapshot.card || {}, info = commitDetails(card);
  $("commitCard").hidden = !repo.cardConfig;
  if (!repo.cardConfig) return;
  $("cardOrigin").hidden = !Object.keys(card.manual || {}).length;
  $("commitCard").classList.toggle("unrated",!info.tag && !info.priority && !info.summary);
  $("commitSummary").textContent = card.error || info.summary || "尚无一句话说明";
  $("commitSummary").title = card.source || "";
  $("commitReason").hidden = !info.reason;
  $("commitReason").textContent = info.reason || "";
  $("quickCard").hidden = !!(card.auto?.tag || card.error);
  $("editCard").disabled = !!card.error;
}
function updateCommitCard(sha,card,reportCount=snapshot?.reportCount) {
  const record = repo.commits.find(c=>c.sha===sha);
  if (record) Object.assign(record,{card,reportCount});
  if (snapshot?.sha===sha) {
    if (snapshot.reportCount===reportCount && JSON.stringify(snapshot.card)===JSON.stringify(card)) return;
    snapshot.reportCount = reportCount;
    snapshot.card = card;
    showCard();
  }
  list();
}
function populateCardOptions(select,first,choices,missing=false) {
  select.replaceChildren(new Option(first,""));
  for (const [value,label] of Object.entries(choices)) select.add(new Option(label,value));
  if (missing) select.add(new Option("未标注","none"));
}
function tagChoices() {
  return Object.fromEntries(repo.cardConfig.tags.map(tag=>[tag,tag]));
}
$("editCard").onclick = ()=>{
  const target = snapshot, previous = target.card || {}, {auto={},manual={}} = previous;
  const dialog = $("cardEditor"), config = repo.cardConfig;
  const summary = $("cardSummary"), tag = $("cardTag"), priority = $("cardPriority"), reason = $("cardReason");
  $("cardSource").textContent = [target.sha.slice(0,10),previous.source || "暂时没有自动标注",target.title].join(" · ");
  $("cardError").textContent = "";
  const label = text=>text ? "自动 · "+text : "自动";
  populateCardOptions(tag,label(auto.tag),tagChoices());
  populateCardOptions(priority,label(config.priorities[auto.priority]),config.priorities);
  summary.placeholder = "这个提交改变了什么？";
  reason.placeholder = "说明影响或值得核对的地方";
  function automaticReason() {
    return commitDetails({auto,manual:{priority:priority.value}}).reason || "";
  }
  priority.onchange = ()=>{
    if (!reason.value.trim() || reason.value===auto.reason) reason.value = automaticReason();
  };
  let initial;
  function fill(values) {
    initial = values;
    summary.value = values.summary || auto.summary || "";
    tag.value = values.tag || "";
    priority.value = values.priority || "";
    reason.value = values.reason || automaticReason();
  }
  fill(manual);
  $("resetCard").onclick = ()=>fill({});
  $("cardForm").onsubmit = async event=>{
    event.preventDefault();
    const values = {summary:summary.value.trim(),tag:tag.value,priority:priority.value,reason:reason.value.trim()};
    if (values.summary===auto.summary && !initial.summary) delete values.summary;
    if (values.reason===automaticReason() && !initial.reason) delete values.reason;
    if ([values.summary,values.reason].some(t=>/[\r\n]/.test(t))) {
      $("cardError").textContent = "说明和理由请分别写在一行。";
      return;
    }
    if (target!==snapshot) return dialog.close();
    $("saveCard").disabled = true;
    try {
      const edits = Object.fromEntries(Object.entries(values).filter(([,v])=>v));
      const result = await api("commit-card",{path:repo.path,sha:target.sha,manual:edits,previous});
      if (target===snapshot) updateCommitCard(target.sha,result);
      dialog.close();
    } catch (e) { $("cardError").textContent = e.message; }
    finally { $("saveCard").disabled = false; }
  };
  dialog.showModal();
};

function chooseCardRange(build) {
  const from = $("cardFrom"), to = $("cardTo"), more = $("moreCardCommits");
  let items, custom = false;
  function update() {
    const rows = taggingRange(items,from.value,to.value);
    const heads = rows.filter(c=>!c.skip).map(c=>c.sha);
    $("cardScope").textContent = rows.length
      ? "范围内 "+rows.length+" 条 · 将标注 "+heads.length+" 条 · 跳过 "+(rows.length-heads.length)+" 条"
      : "当前筛选没有匹配的提交，请调整筛选或加载更多。";
    $("cardRows").replaceChildren(...rows.map(c=>{
      const row = el("div");
      row.append(el("code",c.sha.slice(0,10)),el("span",c.title || "无提交说明"),
        el("small",c.skip ? "跳过 · "+c.skip : "待标注"));
      return row;
    }));
    build(heads);
  }
  function fill() {
    const start = from.value, end = to.value;
    items = visibleCommits();
    for (const menu of [from,to]) {
      menu.replaceChildren(...items.map(c=>new Option([c.sha.slice(0,10),c.date,c.title].join(" · "),c.sha)));
      menu.disabled = !items.length;
    }
    from.value = custom ? start : items[0]?.sha || "";
    to.value = custom ? end : items.at(-1)?.sha || "";
    more.hidden = !repo.more;
    update();
  }
  const change = ()=>{custom=true;update();};
  from.onchange = to.onchange = change;
  $("allCardCommits").onclick = ()=>{custom=false;fill();};
  more.onclick = async ()=>{
    more.disabled = true;
    try {
      await loadMoreCommits();
      if (from.onchange===change && $("cardTask").open) fill();
    } catch (e) { $("cardScope").textContent = e.message; }
    finally { more.disabled = false; }
  };
  fill();
  return update;
}

async function openCardTask(batch) {
  const target = repo, selected = snapshot;
  const dialog = $("cardTask"), text = $("cardPrompt"), purpose = $("cardPurpose");
  const copyButton = $("copyCardTask"), reload = $("reloadCards");
  let prompts, heads, refreshRange, reading = false;
  try {
    prompts = await (await fetch("/tasks.json",{cache:"no-store"})).json();
    if (target!==repo || selected!==snapshot) return;
  } catch { return toast("标注任务加载失败，请刷新后再试。"); }
  $("cardTaskTitle").textContent = batch ? "批量标注提交" : "标注当前提交";
  $("batchOptions").hidden = $("cardSelection").hidden = !batch;
  $("cardPreview").open = !batch;
  $("cardSelection").open = false;
  purpose.value = "";
  function build(selection) {
    heads = selection;
    text.value = heads.length ? taggingTask(prompts,target,heads,purpose.value) : "";
    copyButton.textContent = "复制任务";
    copyButton.disabled = $("cardPreview").hidden = !heads.length;
    reload.disabled = reading || !heads.length;
  }
  if (batch) {
    refreshRange = chooseCardRange(build);
    purpose.oninput = ()=>build(heads);
  } else {
    $("cardScope").textContent = selected.sha.slice(0,10)+" · 只生成一句话说明、主标签、阅读优先级和理由，保留人工修改。";
    build([selected.sha]);
  }
  copyButton.onclick = async ()=>{
    const task = text.value;
    try {
      await navigator.clipboard.writeText(task);
      if (task===text.value) copyButton.textContent = "已复制";
    } catch {
      $("cardPreview").open = true;
      text.select();
      copyButton.textContent = "请按 Ctrl+C";
    }
  };
  reload.onclick = async function readCards() {
    const size = target.cardConfig.pageSize, requested = heads;
    const active = ()=>repo===target && dialog.open && reload.onclick===readCards;
    reading = reload.disabled = true;
    try {
      const cards = {};
      for (let i=0;i<requested.length;i+=size) {
        Object.assign(cards,await api("commit-cards",{path:target.path,heads:requested.slice(i,i+size)}));
        if (!active() || requested!==heads) return;
      }
      for (const c of repo.commits) if (cards[c.sha]) c.card = cards[c.sha];
      if (snapshot && cards[snapshot.sha]) { snapshot.card = cards[snapshot.sha]; showCard(); }
      list();
      const done = requested.filter(sha=>cards[sha]?.auto?.tag).length;
      if (done===requested.length) return dialog.close();
      if (batch) refreshRange();
      $("cardScope").textContent = "本次读取到 "+done+" / "+requested.length+" 条标注。"+
        (batch ? $("cardScope").textContent : "请稍后再读取。");
    } catch (e) {
      if (active() && requested===heads) $("cardScope").textContent = e.message;
    } finally {
      reading = false;
      if (active()) reload.disabled = !heads.length;
    }
  };
  dialog.onclose = ()=>{
    text.value = purpose.value = "";
    purpose.oninput = copyButton.onclick = reload.onclick = null;
    $("cardFrom").onchange = $("cardTo").onchange = null;
    $("allCardCommits").onclick = $("moreCardCommits").onclick = null;
  };
  dialog.showModal();
}
$("quickCard").onclick = ()=>openCardTask(false);
$("batchCards").onclick = ()=>openCardTask(true);
function showBranches(page) {
  const picker = $("branchPicker");
  picker.replaceChildren();
  for (const remote of [false,true]) {
    const group = el("optgroup");
    group.label = remote ? "远程分支 · 本地记录" : "本地分支";
    for (const ref of page.branches) {
      if (ref.startsWith("refs/remotes/") !== remote) continue;
      const name = ref === "HEAD" ? "HEAD（分离状态）" : ref.split("/").slice(2).join("/");
      group.append(new Option(name + (ref===page.activeRef ? "  · 当前" : ""), ref, false, ref===page.branchRef));
    }
    if (group.children.length) picker.append(group);
  }
  picker.title = "只浏览历史，不会切换工作区 · " + page.branch;
  $("branches").hidden = false;
  picker.disabled = false;
}
async function openRepo(path, initialSha, branchRef = "") {
  // A history link also works when the service was started without --repo.
  if (!repo && !initialSha) {
    const params = new URLSearchParams(location.search);
    const sha = params.get("commit");
    if (params.get("view")==="history" && /^([a-f0-9]{40}|[a-f0-9]{64})$/.test(sha)) initialSha = sha;
  }
  const current = ++version;
  showError();
  repo = snapshot = null;
  reader.reset();
  $("branchPicker").disabled = true;
  if (!branchRef) $("branches").hidden = true;
  $("query").value = "";
  $("commitFilters").hidden = $("batchCards").hidden = true;
  $("tagFilter").value = $("readFilter").value = "";
  $("query").disabled = $("refresh").disabled = true;
  $("path").value = path;
  $("commits").replaceChildren();
  $("more").hidden = $("review").hidden = true;
  $("listHint").hidden = $("empty").hidden = false;
  $("listHint").textContent = "正在读取提交…";
  try {
    const page = await api("history", {path,branchRef});
    if (current !== version) return;
    repo = page;
    showBranches(page);
    if (page.cardConfig) {
      $("commitFilters").hidden = $("batchCards").hidden = false;
      populateCardOptions($("tagFilter"),"全部标签",tagChoices(),true);
      populateCardOptions($("readFilter"),"全部优先级",page.cardConfig.priorities,true);
    }
    $("path").value = $("path").title = page.path;
    $("query").disabled = $("refresh").disabled = false;
    list();
    $("commits").parentElement.scrollTop = 0;
    if (initialSha && !repo.commits.some(c=>c.sha.startsWith(initialSha))) $("query").value = initialSha;
    await selectCommit(initialSha || repo.commits[0].sha);
  } catch (e) {
    if (current !== version) return;
    $("branches").hidden = true;
    showError(e.message);
    $("listHint").textContent = "选择仓库后显示提交记录";
  }
}
$("open").onsubmit = e => { e.preventDefault(); openRepo($("path").value); };
$("branchPicker").onchange = () => openRepo(repo.path, null, $("branchPicker").value);
$("refresh").onclick = () => openRepo(repo.path, null, repo.branchRef);
$("browse").onclick = $("start").onclick = async () => {
  $("browse").disabled = $("start").disabled = true;
  try {
    const choice = await api("pick");
    if (choice.path) await openRepo(choice.path);
  } catch (e) { showError(e.message); }
  finally { $("browse").disabled = $("start").disabled = false; }
};
$("tagFilter").onchange = $("readFilter").onchange = $("query").oninput = () => { if (repo) list(); };
$("find").onsubmit = e => {
  e.preventDefault();
  if (!repo) return;
  const ref = $("query").value.trim();
  if (/^[0-9a-f]{7,64}$/i.test(ref)) selectCommit(ref);
  else $("commits").firstElementChild?.click();
};
async function loadMoreCommits() {
  const target = repo;
  if (!target?.more || $("more").disabled) return;
  $("more").disabled = true;
  try {
    const page = await api("history", {path:repo.path, offset:repo.commits.length,
      branchRef:repo.branchRef, tip:repo.commits[0].sha});
    if (target !== repo) return;
    repo.commits.push(...page.commits);
    repo.more = page.more;
    list();
  } finally { $("more").disabled = false; }
}
$("more").onclick = ()=>loadMoreCommits().catch(e=>showError(e.message));

async function selectCommit(sha) {
  const current = ++version;
  showError();
  try {
    const data = await api("preview", {path:repo.path, sha});
    if (version !== current) return;
    snapshot = data;
    const record = repo.commits.find(c=>c.sha===data.sha);
    snapshot.card = record?.card || {};
    snapshot.reportCount = record?.reportCount;
    showCard();
    list();
    $("empty").hidden = true;
    $("review").hidden = false;
    $("repoName").textContent = repo.name;
    $("branch").title = $("branch").textContent = repo.commits.some(c=>c.sha===data.sha) ? repo.branch : "按 SHA 定位";
    $("sha").textContent = data.sha.slice(0, 10);
    $("title").textContent = data.title;
    $("author").textContent = data.author;
    $("date").textContent = data.date;
    $("total").textContent = data.total + " 个文件";
    $("plus").textContent = "+" + fmt(data.added);
    $("minus").textContent = "−" + fmt(data.deleted);
    $("base").textContent = data.parents.length > 1 ? "合并提交 · 对比第一父提交" :
      data.parents.length ? "" : "初始提交";
    reader.open();
    if (matchMedia("(max-width: 740px)").matches) $("review").scrollIntoView();
  } catch (e) {
    if (current === version) {
      showError(e.message);
    }
  }
}
function drawDiff(file) {
  $("diffTools").hidden = true;
  const lines = el("div", undefined, "lines");
  let before = 0, after = 0, inHunk = false;
  for (const line of (file?.patch || "无可预览的文本改动").trimEnd().split("\n")) {
    const match = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    let left = "", right = "", type = "misc";
    if (match) {
      before = Number(match[1]); after = Number(match[2]); inHunk = true; type = "hunk";
    } else if (inHunk && /^[ +\-]/.test(line)) {
      type = line[0] === "+" ? "add" : line[0] === "-" ? "del" : "";
      if (type !== "add") left = String(before++);
      if (type !== "del") right = String(after++);
    } else if (file && /^(diff --git |index |--- |\+\+\+ )/.test(line)) continue;
    const row = el("div", line, "row " + type);
    if (left) row.dataset.old = left;
    if (right) row.dataset.new = right;
    row.dataset.nums = left.padStart(5) + right.padStart(5);
    lines.append(row);
  }
  if (file?.clipped) lines.append(el("div", "… 后续差异已省略", "row hunk"));
  $("code").replaceChildren(lines);
  $("code").scrollTo(0,0);
}
$("copySha").onclick = () => copy(snapshot.sha);

// Treat the model's reply as text. Only create the few formatting nodes we support.
function render(text, target) {
  const fragment = document.createDocumentFragment();
  let block;
  for (const line of text.split("\n")) {
    if (line.startsWith("```")) {
      if (block) block = null;
      else { block = el("pre", ""); fragment.append(block); }
    } else if (block) block.append(document.createTextNode(line + "\n"));
    else if (line.trim()) {
      const heading = /^#{1,6} /.test(line), bullet = /^[-*] /.test(line);
      const p = el(heading ? "h2" : "p", undefined, bullet ? "bullet" : "");
      for (const part of line.replace(/^#{1,6} /, "").replace(/^[-*] /, "• ").split(/(`[^`]+`|\*\*.+?\*\*)/g)) {
        if (part.startsWith("`") && part.endsWith("`")) p.append(el("code", part.slice(1,-1)));
        else if (part.startsWith("**") && part.endsWith("**")) p.append(el("strong", part.slice(2,-2)));
        else p.append(document.createTextNode(part));
      }
      fragment.append(p);
    }
  }
  target.replaceChildren(fragment);
}
// Keep the editable settings separate from the applied key and its model list.
// Invalidate outstanding requests whenever the key changes or the dialog closes.
let lookup = 0, fetchedKey = null, fetchedModels = [];
function showModels(names, selected = "", placeholder = "请选择模型") {
  const hint = new Option(placeholder, "");
  hint.disabled = true;
  $("model").replaceChildren(hint, ...names.map(name => new Option(name, name)));
  $("model").value = names.includes(selected) ? selected : "";
  $("model").disabled = !names.length;
  $("save").disabled = !$("model").value;
}
function resetLookup() {
  lookup++;
  fetchedKey = null;
  fetchedModels = [];
  const hasKey = !!$("key").value.trim() || config.hasKey;
  $("test").disabled = !hasKey;
  $("test").textContent = "获取模型";
  $("testNote").className = "";
  $("testNote").textContent = "获取模型只验证密钥并读取列表，不发送代码。";
  showModels([], "", hasKey ? "请先获取模型列表" : "请先填写 API Key");
}
function settings() {
  $("key").value = apiKey;
  $("keyNote").textContent = config.configError || (config.hasStoredKey
    ? "已保存本机密钥。留空继续使用，填写可以替换。"
    : config.hasKey ? "已配置 DEEPSEEK_API_KEY。留空使用环境变量，只保存模型名。"
    : "先填入 API Key，再获取这个账户可以使用的模型。");
  $("key").placeholder = config.hasKey ? "留空使用已配置的密钥" : "sk-…";
  $("remember").checked = !apiKey && (config.saved || config.protected);
  $("forget").hidden = !config.saved;
  saveNote();
  resetLookup();
  if (models.length) {
    fetchedKey = apiKey;
    fetchedModels = models;
    showModels(models, model);
    $("test").textContent = "刷新模型";
    $("testNote").textContent = "需要切换到其他模型时，可刷新模型列表。";
  }
  $("prefs").showModal();
}
function status() {
  $("connection").textContent = model || (config.hasKey ? "待选模型" : "未配置");
  $("settings").classList.toggle("ready", !!model);
  if ($("lookup").open) quick.refresh();
}
function saveNote() {
  const note = config.protected ? "Windows 当前账户加密" : "用户专用文件，明文保存";
  $("savedInfo").textContent = $("remember").checked
    ? (config.hasKey && !config.hasStoredKey && !$("key").value.trim() ? "仅保存模型" : note) + " · " + config.configPath
    : config.saved ? "本次修改仅限当前页。已有的本机配置保留，刷新后恢复。" : "仅限当前页，刷新后清空。";
}
$("remember").onchange = saveNote;
$("settings").onclick = settings;
$("key").oninput = () => { resetLookup(); saveNote(); };
$("prefs").onclose = () => {
  $("key").value = "";
  resetLookup();
};
for (const close of document.querySelectorAll("[data-close]")) {
  close.onclick = () => close.closest("dialog").close();
}
$("test").onclick = async () => {
  const id = ++lookup;
  const key = $("key").value.trim();
  const selected = $("model").value;
  fetchedKey = null;
  fetchedModels = [];
  $("test").disabled = true;
  $("testNote").className = "";
  $("testNote").textContent = "正在获取可用模型…";
  showModels([], "", "正在获取…");
  const current = () => id === lookup && $("prefs").open && key === $("key").value.trim();
  try {
    const data = await api("models", {key});
    if (!current()) return;
    fetchedKey = key;
    fetchedModels = data.models;
    showModels(fetchedModels, selected);
    $("test").textContent = "刷新模型";
    $("testNote").textContent = "已连接，获取到 " + fetchedModels.length + " 个可用模型。";
  } catch (e) {
    if (!current()) return;
    showModels([], "", "未获取到模型");
    $("testNote").className = "error";
    $("testNote").textContent = e.message;
  } finally {
    if (current()) $("test").disabled = false;
  }
};
$("model").onchange = () => {
  $("save").disabled = !fetchedModels.includes($("model").value);
};
async function updateSaved(clear, key, selected) {
  const controls = ["test", "save", "forget", "key", "model", "remember"].map($);
  const disabled = controls.map(node=>node.disabled);
  controls.forEach(node=>node.disabled=true);
  try {
    const info = clear ? await api("settings/clear") : await api("settings/save", {key,model:selected});
    Object.assign(config, info);
    return true;
  } catch (error) {
    $("testNote").className = "error";
    $("testNote").textContent = error.message;
    return false;
  } finally { controls.forEach((node,i)=>node.disabled=disabled[i]); }
}
$("forget").onclick = async () => {
  if (!await updateSaved(true)) return;
  apiKey = model = "";
  models = [];
  status();
  $("prefs").close();
  toast("已清除本机配置，环境变量未改动。");
};
$("save").onclick = async () => {
  if (fetchedKey !== $("key").value.trim() || !fetchedModels.includes($("model").value)) {
    resetLookup();
    return;
  }
  const key = fetchedKey, selected = $("model").value, available = fetchedModels;
  const persist = $("remember").checked;
  if (persist && !await updateSaved(false,key,selected)) return;
  apiKey = persist ? "" : key;
  model = selected;
  models = available;
  status();
  $("prefs").close();
};
async function init() {
  config = await api("config");
  model = config.savedModel || "";
  if (model) models = [model];
  $("settings").disabled = false;
  status();
  const commit = new URLSearchParams(location.search).get("commit") || "";
  if (config.repo) await openRepo(config.repo, /^[a-f0-9]{7,64}$/i.test(commit) ? commit : "");
}
window.addEventListener("DOMContentLoaded", () => init().catch(e => showError(e.message)));
