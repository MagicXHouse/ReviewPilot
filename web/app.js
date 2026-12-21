"use strict";

const $ = id => document.getElementById(id);
const icons = {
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

let config, repo, snapshot, result, job, timer;
const reports = new Map();
let version = 0, expanded = false, apiKey = "", model = "", verified = false;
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
function list() {
  const term = $("query").value.trim().toLowerCase();
  const items = repo.commits.filter(c => [c.sha, c.title, c.author].some(s => s.toLowerCase().includes(term)));
  if (snapshot && snapshot.sha.startsWith(term) && !repo.commits.some(c => c.sha === snapshot.sha)) {
    items.unshift(snapshot);
  }
  $("commits").replaceChildren(...items.map(commit => {
    const row = el("button", undefined, "commit");
    row.classList.toggle("current", commit.sha === snapshot?.sha);
    row.title = commit.title;
    const meta = el("div");
    meta.append(el("code", commit.sha.slice(0,8)), el("span", commit.author), el("time", commit.date));
    row.append(el("strong", commit.title || "无提交说明"), meta);
    row.onclick = () => selectCommit(commit.sha);
    return row;
  }));
  $("listHint").hidden = items.length > 0;
  $("listHint").textContent = /^[0-9a-f]{7,64}$/.test(term)
    ? "按回车在仓库中查找此 SHA" : "已加载的记录中没有匹配项";
  $("more").hidden = !repo.more;
}
async function openRepo(path) {
  const current = ++version;
  showError();
  repo = snapshot = null;
  $("query").value = "";
  $("query").disabled = $("refresh").disabled = true;
  $("path").value = path;
  $("commits").replaceChildren();
  $("more").hidden = $("review").hidden = true;
  $("listHint").hidden = $("empty").hidden = false;
  $("listHint").textContent = "正在读取提交…";
  try {
    const page = await api("history", {path});
    if (current !== version) return;
    repo = page;
    $("path").value = $("path").title = page.path;
    $("query").disabled = $("refresh").disabled = false;
    list();
    $("commits").parentElement.scrollTop = 0;
    await selectCommit(repo.commits[0].sha);
  } catch (e) {
    if (current !== version) return;
    showError(e.message);
    $("listHint").textContent = "选择仓库后显示提交记录";
  }
}
$("open").onsubmit = e => { e.preventDefault(); openRepo($("path").value); };
$("refresh").onclick = () => openRepo(repo.path);
$("browse").onclick = $("start").onclick = async () => {
  $("browse").disabled = $("start").disabled = true;
  try {
    const choice = await api("pick");
    if (choice.path) await openRepo(choice.path);
  } catch (e) { showError(e.message); }
  finally { $("browse").disabled = $("start").disabled = false; }
};
$("query").oninput = () => { if (repo) list(); };
$("find").onsubmit = e => {
  e.preventDefault();
  if (!repo) return;
  const ref = $("query").value.trim();
  if (/^[0-9a-f]{7,64}$/i.test(ref)) selectCommit(ref);
  else $("commits").firstElementChild?.click();
};
$("more").onclick = async () => {
  const target = repo;
  $("more").disabled = true;
  try {
    const page = await api("history", {path:repo.path, offset:repo.commits.length, tip:repo.commits[0].sha});
    if (target !== repo) return;
    repo.commits.push(...page.commits);
    repo.more = page.more;
    list();
  } catch (e) { showError(e.message); }
  finally { $("more").disabled = false; }
};

async function selectCommit(sha, wide = false) {
  const current = ++version;
  showError();
  $("explain").disabled = true;
  try {
    const data = await api("preview", {path:repo.path, sha, expanded:wide});
    if (version !== current) return;
    snapshot = data;
    expanded = wide;
    result = reports.get(data.digest);
    list();
    $("empty").hidden = true;
    $("review").hidden = false;
    $("repoName").textContent = repo.name;
    $("branch").title = $("branch").textContent = repo.branch;
    $("sha").textContent = data.sha.slice(0, 10);
    $("title").textContent = data.title;
    $("author").textContent = data.author;
    $("date").textContent = data.date;
    $("total").textContent = data.total + " 个文件";
    $("plus").textContent = "+" + fmt(data.added);
    $("minus").textContent = "−" + fmt(data.deleted);
    $("base").textContent = data.parents.length > 1 ? "合并提交 · 对比第一父提交" :
      data.parents.length ? "" : "初始提交";
    const {sensitive, binary, large} = data.skipped;
    const issues = [sensitive && "已排除 " + sensitive + " 个疑似敏感文件",
      binary && "已跳过 " + binary + " 个二进制文件", large && "文件数量或路径过长，已跳过 " + large + " 个文件",
      data.partial && data.partial + " 个文件仅展示并发送前段差异"].filter(Boolean);
    $("omissions").hidden = !issues.length;
    $("omissions").textContent = issues.join(" · ");
    $("expand").hidden = !wide && !data.partial;
    $("expand").textContent = wide ? "恢复精简范围" : "扩大范围至 65 万字符";
    $("scopeLabel").textContent = data.files.length
      ? "开始解读才会发送提交说明和差异 · " + fmt(data.content.length) + " 字符"
      : "没有可供解读的文本差异";
    $("files").replaceChildren(...data.files.map((file, i) =>
      new Option(file.path + (file.clipped ? "  [片段]" : ""), String(i))));
    $("files").disabled = !data.files.length;
    drawDiff(0);
    tab(!!result || job?.digest === data.digest);
    updateRun();
    if (matchMedia("(max-width: 740px)").matches) $("review").scrollIntoView();
  } catch (e) {
    if (current === version) {
      showError(e.message);
      updateRun();
    }
  }
}
function drawDiff(index) {
  const files = snapshot.files, file = files[index];
  $("prev").disabled = !index;
  $("next").disabled = index >= files.length - 1;
  $("files").selectedIndex = index;
  $("files").title = file?.path || "";
  $("position").textContent = (file ? index + 1 : 0) + " / " + files.length;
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
    row.dataset.nums = left.padStart(5) + right.padStart(5);
    lines.append(row);
  }
  if (file?.clipped) lines.append(el("div", "… 后续差异已省略", "row hunk"));
  $("code").replaceChildren(lines);
  $("code").scrollTo(0,0);
}
$("files").onchange = () => drawDiff($("files").selectedIndex);
$("prev").onclick = () => drawDiff($("files").selectedIndex - 1);
$("next").onclick = () => drawDiff($("files").selectedIndex + 1);
$("copySha").onclick = () => copy(snapshot.sha);
$("expand").onclick = () => selectCommit(snapshot.sha, !expanded);
$("payload").onclick = () => {
  $("size").textContent = "提交材料 · " + fmt(snapshot.content.length) + " 字符";
  $("material").textContent = snapshot.content;
  $("send").showModal();
  $("send").scrollTop = 0;
};

// Treat the model's reply as text. Only create the few formatting nodes we support.
function render(text) {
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
  $("answer").replaceChildren(fragment);
}
function tab(ai) {
  $("aiTab").setAttribute("aria-pressed", String(ai));
  $("diffTab").setAttribute("aria-pressed", String(!ai));
  $("diff").hidden = ai;
  $("analysis").hidden = !ai;
  if (!ai) return;
  $("modelName").textContent = result?.model || (job?.digest === snapshot.digest ? job.model : model);
  $("copyResult").hidden = !result?.text;
  $("usage").textContent = result?.usage?.total_tokens ? fmt(result.usage.total_tokens) + " tokens" : "";
  if (result?.text) render(result.text + (result.truncated ? "\n\n**模型输出达到长度上限，导读未完。**" : ""));
  else if (result?.error) $("answer").replaceChildren(el("p", result.error, "error"));
  else if (job?.digest === snapshot.digest) $("answer").replaceChildren(el("p", "DeepSeek 正在阅读提交差异…", "waiting"));
  else $("answer").replaceChildren(el("p", "点击「开始解读」，查看这次改动对使用场景的影响、推荐阅读顺序和需要验证的边界。"));
  $("answer").scrollTop = 0;
}
function updateRun() {
  $("explain").disabled = !!job || !snapshot?.files.length;
  $("runLabel").textContent = job ? "解读中…" : result?.text ? "重新解读" : "开始解读";
}
$("diffTab").onclick = () => tab(false);
$("aiTab").onclick = () => tab(true);
$("copyResult").onclick = () => copy(result.text);
$("explain").onclick = async () => {
  if (job || !snapshot) return;
  if ($("path").value !== repo.path) return showError("路径已修改，请按回车读取仓库后再解读。");
  if (!apiKey && !config.hasKey) return settings();
  const target = snapshot;
  job = {digest:target.digest, model};
  result = null;
  updateRun();
  tab(true);
  try {
    const reply = await api("explain", {path:repo.path, sha:target.sha, expanded,
      digest:target.digest, model, key:apiKey});
    reports.set(target.digest, reply);
    if (target.digest === snapshot?.digest) result = reply;
    else toast(target.sha.slice(0, 8) + " 解读已完成，选回该提交即可查看。");
  } catch (e) {
    if (target.digest === snapshot?.digest) {
      result = reports.get(target.digest) || {error:e.message};
      if (result.text) toast(e.message);
    } else toast(e.message);
  } finally {
    job = null;
    updateRun();
    if (target.digest === snapshot?.digest && !$("analysis").hidden) tab(true);
  }
};

function choices(names, selected) {
  $("model").replaceChildren(...names.map(name => new Option(name, name, false, name === selected)));
}
function settings() {
  $("key").value = apiKey;
  $("keyNote").textContent = config.hasKey
    ? "已检测到环境变量 DEEPSEEK_API_KEY。留空即可使用，填写后仅本页覆盖。"
    : "密钥仅在当前页面内存中使用，刷新后需重新填写。也可设置环境变量 DEEPSEEK_API_KEY。";
  $("testNote").className = "";
  $("testNote").textContent = "测试连接只获取模型列表，不会发送代码。";
  choices([...new Set([model, config.model, "deepseek-v4-pro"])], model);
  $("prefs").showModal();
}
function status() {
  $("connection").textContent = verified ? "已连接" : apiKey || config.hasKey ? "已配置" : "未配置";
  $("settings").classList.toggle("ready", verified);
}
let tested = null;
$("settings").onclick = settings;
$("key").oninput = () => {
  tested = null;
  $("testNote").className = "";
  $("testNote").textContent = "测试连接只获取模型列表，不会发送代码。";
};
$("prefs").onclose = () => { $("key").value = ""; tested = null; };
for (const close of document.querySelectorAll("[data-close]")) {
  close.onclick = () => close.closest("dialog").close();
}
$("test").onclick = async () => {
  const key = $("key").value.trim();
  $("test").disabled = true;
  $("testNote").className = "";
  $("testNote").textContent = "正在连接 DeepSeek…";
  try {
    const data = await api("models", {key});
    if (!$("prefs").open || key !== $("key").value.trim()) return;
    choices(data.models, $("model").value);
    tested = key;
    $("testNote").textContent = "已连接，获取到 " + data.models.length + " 个可用模型。";
  } catch (e) {
    tested = null;
    if (key === apiKey) { verified = false; status(); }
    $("testNote").className = "error";
    $("testNote").textContent = e.message;
  } finally { $("test").disabled = false; }
};
$("save").onclick = () => {
  const key = $("key").value.trim();
  verified = tested === key || (verified && key === apiKey);
  apiKey = key;
  model = $("model").value;
  status();
  $("prefs").close();
  if (!$("analysis").hidden && snapshot) tab(true);
};
async function init() {
  config = await api("config");
  model = config.model;
  $("prompt").textContent = config.prompt;
  status();
  if (config.repo) await openRepo(config.repo);
}
init().catch(e => showError(e.message));
