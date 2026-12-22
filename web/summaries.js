"use strict";

// Saved versions belong to a repository and commit. A digest identifies the preview used.
window.summaryHistory = (() => {
  let entries = [], active, job, requestId = 0, loading = false, deleting = false;
  let directory = "", warning = "";
  const unsaved = new Map();
  const target = () => ({path:repo.path, sha:snapshot.sha});
  const same = t => t && repo?.path === t.path && snapshot?.sha === t.sha;
  const key = t => JSON.stringify([t.path,t.sha]);
  const label = entry => [
    new Date(entry.created).toLocaleString("zh-CN",{hour12:false}),
    entry.model, entry.expanded ? "扩大预览" : "普通预览"
  ].join(" · ");

  function reset() {
    requestId++;
    entries = [];
    active = null;
    loading = false;
    warning = directory = "";
    $("deleteSummary").close();
  }
  function updateRun() {
    const busy = !!job || loading || deleting;
    $("explain").disabled = busy || !snapshot?.files.length;
    $("runLabel").textContent = job ? "生成中…" : active ? "重新生成" : "生成摘要";
    $("explain").title = model ? "使用 "+model+" 生成新版本，保留已有摘要" : "先设置 DeepSeek 模型";
    $("deleteResult").disabled = busy;
    $("editions").disabled = busy;
  }
  function draw(error = "") {
    updateRun();
    const waiting = same(job);
    const showVersions = !!active && entries.length > 1;
    $("modelName").hidden = showVersions;
    $("modelName").textContent = active?.model || model || "DeepSeek";
    $("editions").hidden = !showVersions;
    $("editions").replaceChildren(...entries.map((item,i)=>
      new Option((i+1)+" · "+label(item),item.id,false,item===active)));
    $("usage").textContent = active?.usage.total_tokens ? fmt(active.usage.total_tokens)+" tokens" : "";
    $("savedState").textContent = active?.stamp ? "已保存到本机 · " +
      (showVersions ? entries.length+" 份" : (active.expanded ? "扩大预览" : "普通预览")) : "";
    $("savedState").title = active?.stamp ? label(active)+"\n"+directory : "";
    $("copyResult").hidden = !active;
    $("deleteResult").hidden = !active?.stamp;
    const mismatch = active && active.digest !== snapshot.digest;
    const note = [error,warning,active?.saveError,
      mismatch ? "这份摘要基于另一份差异预览，内容范围可能与当前预览不同。" : ""].filter(Boolean).join(" ");
    $("historyNote").textContent = note;
    $("historyNote").hidden = !note;
    if (waiting || loading) $("answer").replaceChildren(el("p",waiting ?
      "DeepSeek 正在整理提交摘要…" : "正在读取本机摘要…","waiting"));
    else if (active) render(active.text + (active.truncated ? "\n\n**模型输出达到长度上限，摘要不完整。**" : ""));
    else $("answer").replaceChildren(el("p", snapshot.files.length
      ? "点击「生成摘要」，快速了解这次提交改了什么、影响谁，以及最值得验证的一个场景。"
      : "当前提交没有可用于生成摘要的文本差异。"));
    $("answer").scrollTop = 0;
  }
  async function load() {
    const token = ++requestId;
    const t = target();
    const digest = snapshot.digest;
    loading = true;
    draw();
    try {
      const data = await api("summaries",t);
      if (token !== requestId || !same(t)) return;
      directory = data.directory;
      warning = data.skipped ? "有 "+data.skipped+" 份本地摘要无法读取，已跳过。" : "";
      entries = data.entries.concat(unsaved.get(key(t)) || []);
      active = entries.find(e=>e.id===active?.id && e.digest===digest)
        || entries.filter(e=>e.digest===digest).at(-1) || entries.at(-1);
    } catch (e) {
      if (token !== requestId || !same(t)) return;
      warning = "本地摘要读取失败。"+e.message;
    } finally {
      if (token === requestId) {
        loading = false;
        if (same(t)) draw();
      }
    }
  }
  $("editions").onchange = () => {
    active = entries.find(entry=>entry.id===$("editions").value);
    draw();
  };
  $("copyResult").onclick = () => copy(active.text);
  $("explain").onclick = async () => {
    if (job || deleting || loading || !snapshot) return;
    if ($("path").value !== repo.path) return showError("路径已修改，请按回车读取仓库后再生成摘要。");
    if (!model) return settings();
    const t = target();
    job = t;
    draw();
    let failure;
    try {
      const reply = await api("explain",{...t,expanded,digest:snapshot.digest,model,key:apiKey});
      if (reply.saveError) {
        unsaved.set(key(t),[...(unsaved.get(key(t)) || []),reply]);
        toast(reply.saveError);
      }
      if (same(t)) {
        requestId++;
        loading = false;
        entries = [...entries.filter(e=>e.id!==reply.id),reply];
        active = reply;
      } else toast(t.sha.slice(0,8)+" 摘要已生成，选回该提交即可查看。");
    } catch (e) {
      failure = e.message;
      if (!same(t) || $("analysis").hidden) toast(failure);
    } finally {
      job = null;
      if (same(t)) draw(failure);
      else updateRun();
    }
  };
  $("deleteResult").onclick = () => {
    if (!active?.stamp) return;
    const t = {...target(),id:active.id,stamp:active.stamp};
    $("summaryTarget").textContent = repo.name+" / "+t.sha.slice(0,10)+" / "+label(active);
    $("confirmSummary").onclick = ()=>deleteSummary(t);
    $("deleteSummary").showModal();
  };
  async function deleteSummary(t) {
    if (deleting || !same(t)) return;
    $("deleteSummary").close();
    deleting = true;
    updateRun();
    try {
      await api("summary/delete-permanently",t);
      if (!same(t)) return;
      entries = entries.filter(entry=>entry.id!==t.id);
      active = null;
      await load();
    } catch (e) {
      if (same(t)) await load();
      toast(e.message);
    } finally {
      deleting = false;
      updateRun();
    }
  }
  return {reset,load,updateRun};
})();
