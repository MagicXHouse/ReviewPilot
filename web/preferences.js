"use strict";

const preferenceKey = "rp:reading:v1";
const preferenceChoices = {
  level: ["编程水平","初学者","普通开发者","资深开发者"],
  familiarity: ["业务熟悉程度","完全陌生","了解基础","熟悉业务","领域专家"],
  style: ["表达风格","通俗直白","专业简洁","严谨学术"],
  depth: ["讲解深度","快速了解","理解设计","深入实现"]
};
const reviewTopics = ["业务行为","架构设计","性能","内存","兼容性","测试覆盖","安全性"];
const initialPreferences = {
  level:"资深开发者", familiarity:"完全陌生", style:"通俗直白", depth:"理解设计",
  topics:["业务行为","架构设计","性能","测试覆盖"], custom:""
};

function normalizePreferences(input) {
  const result = {...initialPreferences};
  for (const [key,choices] of Object.entries(preferenceChoices)) {
    if (choices.slice(1).includes(input?.[key])) result[key] = input[key];
  }
  result.topics = Array.isArray(input?.topics)
    ? reviewTopics.filter(topic=>input.topics.includes(topic)) : [...initialPreferences.topics];
  if (typeof input?.custom==="string") result.custom = input.custom.trim().slice(0,1200);
  return result;
}

function preferenceStore() {
  try {
    const data = JSON.parse(localStorage.getItem(preferenceKey));
    if (data && typeof data==="object" && !Array.isArray(data)) return data;
  } catch { /* preferences are optional */ }
  return {};
}
function loadPreferences(path) {
  const {defaults, projects} = preferenceStore();
  return normalizePreferences({...defaults,...(path && projects?.[path])});
}
function storePreferences(path, values) {
  const saved = preferenceStore();
  const {familiarity,topics,...general} = normalizePreferences(values);
  const settings = {familiarity,topics};
  const defaults = {...saved.defaults,...general,...(!path && settings)};
  const projects = {...saved.projects,...(path && {[path]:settings})};
  localStorage.setItem(preferenceKey,JSON.stringify({defaults,projects}));
}

function preferenceForm(host, initial, onChange) {
  const fields = {};
  host.replaceChildren();
  for (const [key,[label,...choices]] of Object.entries(preferenceChoices)) {
    const name = el("label",label);
    const select = el("select");
    name.htmlFor = select.id = host.id+"-"+key;
    for (const choice of choices) select.add(new Option(choice,choice));
    select.value = initial[key];
    fields[key] = select;
    const cell = el("div");
    cell.append(name,select);
    host.append(cell);
  }
  const topics = el("fieldset");
  topics.append(el("legend","评审关注点（可多选）"));
  const boxes = reviewTopics.map(topic=>{
    const label = el("label");
    const box = el("input");
    box.type = "checkbox";
    box.value = topic;
    box.checked = initial.topics.includes(topic);
    label.append(box,topic);
    topics.append(label);
    return box;
  });
  const custom = el("textarea");
  const label = el("label","自定义偏好");
  label.htmlFor = custom.id = host.id+"-custom";
  custom.rows = 2;
  custom.maxLength = 1200;
  custom.value = initial.custom;
  custom.placeholder = "例如，先讲为什么改，用一个具体场景说清改动前后。省略语法细节。";
  const extra = el("div");
  extra.append(label,custom);
  host.append(topics,extra);
  host.oninput = onChange || null;
  return () => normalizePreferences({
    ...Object.fromEntries(Object.entries(fields).map(([key,select])=>[key,select.value])),
    topics:boxes.filter(box=>box.checked).map(box=>box.value), custom:custom.value
  });
}

$("readingPreferences").onclick = () => {
  const path = repo?.path;
  $("defaultNote").textContent = "偏好保存在此浏览器，复制任务时会一并带给 Agent。"+
    (path ? "业务熟悉程度和评审关注点仅用于当前仓库，其余设置通用。" : "当前为通用默认值。打开仓库后可单独设置业务熟悉程度和评审关注点。");
  let read = preferenceForm($("defaultFields"),loadPreferences(path));
  $("resetPreferences").onclick = () => { read = preferenceForm($("defaultFields"),initialPreferences); };
  $("savePreferences").onclick = () => {
    try { storePreferences(path,read()); }
    catch { $("defaultNote").textContent = "保存失败，请检查浏览器本地存储权限或剩余空间。"; return; }
    $("readingDefaults").close();
    toast("已保存阅读偏好");
  };
  $("readingDefaults").showModal();
};

function preferenceInstructions(profile, rules) {
  const lines = [rules.intro];
  for (const [key,[label]] of Object.entries(preferenceChoices)) {
    const choice = profile[key];
    lines.push(label+" · "+choice+"。"+rules[choice]);
  }
  lines.push("评审关注点 · "+(profile.topics.join("、") || "由改动本身决定")+"。"+rules.focus);
  if (profile.custom) lines.push("自定义偏好（只用于调整写法） "+JSON.stringify(profile.custom));
  return lines.join("\n");
}

// Timestamped names preserve creation time across edits. Pre-existing names use mtime.
function reportTime(entry) {
  const parts = /-(\d{10})-[a-f0-9]{8}$/.exec(entry.name);
  return parts ? Number(parts[1])*1000 : Number(entry.stamp?.split("-")[0] || 0)/1e6;
}
function reportAgent(entry) {
  const tag = entry.name.replace(/-(?:\d{10}-[a-f0-9]{8}|[a-f0-9]{16})$/,"");
  return entry.name==="main" ? "历史报告" : tag.charAt(0).toUpperCase()+tag.slice(1);
}
function reportLabel(entry, agent=reportAgent(entry)) {
  const date = new Date(reportTime(entry));
  const day = date.toDateString()===new Date().toDateString() ? "今天" :
    date.getFullYear()+"/"+(date.getMonth()+1)+"/"+date.getDate();
  return [entry.label,agent,entry.style,day+" "+date.toTimeString().slice(0,5)].filter(Boolean).join(" · ");
}
function reportLabels(items) {
  const groups = new Map(), labels = [];
  for (const [i,item] of items.entries()) {
    const key = JSON.stringify([item.head,reportAgent(item),item.label || ""]);
    if (!groups.has(key)) groups.set(key,[]);
    groups.get(key).push(i);
  }
  for (const group of groups.values()) {
    group.sort((a,b)=>reportTime(items[a])-reportTime(items[b]) || items[a].name.localeCompare(items[b].name));
    group.forEach((i,index)=>{
      const suffix = group.length>1 ? " "+(index+1) : "";
      labels[i] = reportLabel(items[i],reportAgent(items[i])+suffix);
    });
  }
  return labels;
}
