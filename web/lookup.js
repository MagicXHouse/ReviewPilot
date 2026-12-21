"use strict";

// This dialog has no access to commit data. The caller supplies only visible code
// and a language hint. Sending is always a separate, explicit action.
const quick = (() => {
  const box = $("lookup");
  let language, mode, request = 0, pending = false;

  function selected(parts) {
    const selection = window.getSelection();
    if (!selection?.rangeCount || selection.isCollapsed) return "";
    const range = selection.getRangeAt(0);
    const lines = [];
    for (const part of parts) {
      if (!range.intersectsNode(part)) continue;
      const slice = document.createRange();
      slice.selectNodeContents(part);
      if (part.contains(range.startContainer)) slice.setStart(range.startContainer,range.startOffset);
      if (part.contains(range.endContainer)) slice.setEnd(range.endContainer,range.endOffset);
      let text = slice.toString();
      if (part.classList.contains("row") && text === part.textContent) text = text.replace(/^[ +\-]/,"");
      lines.push(text);
    }
    return lines.join("\n");
  }
  function refresh() {
    const code = $("snippet").value;
    $("quickSize").textContent = [language, fmt(code.length) + " / 6,000 字符"].filter(Boolean).join(" · ");
    $("quickSize").classList.toggle("error",code.length>6000);
    $("quickModel").textContent = model || "设置 DeepSeek";
    $("quickSend").textContent = pending ? "查询中…" : !model ? "设置 DeepSeek" : "发送查询";
    $("quickSend").disabled = pending || !code.trim() || code.length>6000;
    for (const id of ["syntaxMode","contextMode","snippet","quickQuestion","quickModel"]) {
      $(id).disabled = pending;
    }
  }
  function choose(next) {
    mode = next;
    $("syntaxMode").setAttribute("aria-pressed", String(mode==="syntax"));
    $("contextMode").setAttribute("aria-pressed", String(mode==="background"));
    $("quickQuestion").placeholder = mode==="syntax" ? "例如，这里的 ??= 什么时候赋值？" : "例如，为什么清除深度时要保留颜色？";
    $("quickAnswer").hidden = true;
  }
  function open(kind, text, path) {
    const extension = path.split(".").at(-1).toLowerCase();
    const names = new Map(Object.entries({ts:"TypeScript",tsx:"TSX",js:"JavaScript",jsx:"JSX",
      mjs:"JavaScript",py:"Python",cpp:"C++",cc:"C++",hpp:"C++",h:"C/C++",c:"C",cs:"C#",
      java:"Java",kt:"Kotlin",rs:"Rust",swift:"Swift",go:"Go",rb:"Ruby",lua:"Lua",
      glsl:"GLSL",wgsl:"WGSL",vert:"GLSL",frag:"GLSL",effect:"GLSL",css:"CSS",sql:"SQL",
      html:"HTML",json:"JSON",sh:"Shell",md:"Markdown",vue:"Vue",php:"PHP"}));
    language = names.get(extension) || "";
    $("snippet").value = text;
    $("quickQuestion").value = "";
    $("quickAnswer").replaceChildren();
    choose(kind);
    refresh();
    box.showModal();
    box.scrollTop = 0;
    $("snippet").scrollTop = 0;
  }
  $("snippet").oninput = () => { $("quickAnswer").hidden=true; refresh(); };
  $("quickQuestion").oninput = () => $("quickAnswer").hidden=true;
  $("syntaxMode").onclick = () => choose("syntax");
  $("contextMode").onclick = () => choose("background");
  $("quickModel").onclick = settings;
  box.onclose = () => {
    request++;
    pending = false;
    $("snippet").value = $("quickQuestion").value = "";
    $("quickAnswer").replaceChildren();
  };
  $("quickSend").onclick = async () => {
    if (pending) return;
    if (!model) return settings();
    const serial = ++request;
    pending = true;
    refresh();
    const answer = $("quickAnswer");
    answer.hidden = false;
    answer.replaceChildren(el("p","DeepSeek 正在阅读选区…"));
    try {
      const reply = await api("lookup", {key:apiKey, model, language, mode,
        code:$("snippet").value, question:$("quickQuestion").value.trim()});
      if (!box.open || serial!==request) return;
      render(reply.text,answer);
      const stats = reply.usage?.total_tokens ? " · " + fmt(reply.usage.total_tokens) + " tokens" : "";
      answer.prepend(el("small",reply.model + stats + (reply.truncated ? " · 回答达到长度上限" : "")));
    } catch (error) {
      if (box.open && serial===request) answer.replaceChildren(el("p",error.message,"error"));
    } finally {
      if (serial===request) {
        pending = false;
        refresh();
        answer.scrollIntoView({block:"nearest"});
      }
    }
  };
  return {open,selected,refresh};
})();
