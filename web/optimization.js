"use strict";

// Only explicit clicks start a run, import a score sheet, or change the project prompt.
const optimization = (() => {
  const dialog = $("optimization"), host = $("labContent"), status = $("labStatus");
  let path, state, selected, candidate, rules, busy = false;
  const date = ts=>new Date(ts*1000).toLocaleString("zh-CN",{hour12:false});
  const note = text=>el("p",text);
  const row = (...nodes)=>{
    const line = el("div",undefined,"lab-row");
    line.append(...nodes);
    return line;
  };
  function field(label, value, lines=0) {
    const input = el(lines ? "textarea" : "input");
    if (lines) input.rows = lines;
    input.setAttribute("aria-label",label);
    input.value = value || "";
    const name = el("label",label);
    name.append(input);
    return name;
  }
  function fold(title,...children) {
    const box = el("details");
    box.append(el("summary",title),...children);
    return box;
  }
  async function guard(fn) {
    if (busy) return;
    busy = true;
    status.textContent = "";
    host.inert = $("labTabs").inert = true;
    try { await fn(); }
    catch (e) { status.textContent = e.message; }
    finally { busy = false; host.inert = $("labTabs").inert = false; }
  }
  function button(label,fn,cls="link") {
    const b = el("button",label,cls);
    b.onclick = ()=>guard(fn);
    return b;
  }
  function request(action,fields={}) {
    return api("optimization/"+action,{path,revision:state?.revision,...fields});
  }
  function tab(name) {
    for (const b of $("labTabs").children) b.setAttribute("aria-pressed",String(name===b.dataset.page));
    host.replaceChildren();
    dialog.scrollTop = 0;
  }
  function task(text,hint) {
    $("labTask").value = text;
    $("labCopyHint").textContent = hint;
    $("labClipboard").textContent = "复制任务";
    $("labClipboard").onclick = async ()=>{
      try {
        await navigator.clipboard.writeText(text);
        $("labClipboard").textContent = "已复制";
      } catch { $("labTask").select(); $("labClipboard").textContent = "请按 Ctrl+C"; }
    };
    $("labCopy").showModal();
  }
  function history() {
    return historyEntries(localStorage,state.prefix).entries;
  }
  function edit(entry={}) {
    tab("bank");
    const sha = field("提交 SHA",entry.scope?.head || snapshot?.sha);
    const base = field("比较起点（留空按单提交）",entry.scope?.compareMode==="range" ? entry.scope.base : "");
    const question = field("考题",entry.question,3), answer = field("参考答案",entry.answer,5);
    host.append(el("h3",entry.id ? "编辑考题" : "添加考题"),row(sha,base),question,answer,
      note("用已核实的答案。改动只影响以后的评测，历史问题和已发起的评测保持原样。"),
      row(button("保存考题",async ()=>{
        const previous = new Set(state.bank.map(q=>q.id));
        state = await request("save",{id:entry.id,head:sha.lastChild.value,base:base.lastChild.value,
          compareMode:base.lastChild.value.trim() ? "range" : "commit",
          question:question.lastChild.value,answer:answer.lastChild.value});
        for (const q of state.bank) if (!previous.has(q.id)) selected.add(q.id);
        bank();
      },"primary"),button("取消",bank)));
  }
  function fromHistory() {
    tab("bank");
    host.append(row(el("h3","从历史问题选题"),button("返回题库",bank)));
    const entries = history();
    if (!entries.length) host.append(note("本浏览器还没有当前仓库的问题。也可以直接添加考题。"));
    for (const {item,sha} of entries) {
      host.append(fold(sha.slice(0,10)+" · "+item.question,note(item.answer || "尚无回答，选入后请填参考答案。"),
        button("选为考题",()=>edit({question:item.question,answer:item.answer,scope:{
          head:sha,compareMode:item.compareMode,base:item.base}}))));
    }
  }
  function bank() {
    tab("bank");
    host.append(row(el("h3","本仓库 · "+state.bank.length+" 道题"),button("从历史问题选题",fromHistory),
      button("添加考题",()=>edit(),"secondary")),
      note("勾选本轮要考的题。生成报告的任务不会附带题库和参考答案。评测由你手动开始。"));
    if (!state.bank.length) host.append(el("p","先选一个你熟悉的提交，把当时卡住你的问题和核实过的答案放在这里。","lab-empty"));
    const count = el("span","已选 "+selected.size+" 道");
    if (state.bank.length) host.append(row(count,button("仅当前提交",()=>{
      selected = new Set(state.bank.filter(q=>q.scope.head===snapshot?.sha).map(q=>q.id));
      bank();
    }),button("全选",()=>{selected = new Set(state.bank.map(q=>q.id));bank();}),
    button("清空选择",()=>{selected.clear();bank();})));
    for (const q of state.bank) {
      const check = el("input");
      check.type = "checkbox";
      check.checked = selected.has(q.id);
      check.setAttribute("aria-label","选择 "+q.question);
      const scope = (q.scope.compareMode==="range" ? q.scope.base.slice(0,10)+" → " : "")+q.scope.head.slice(0,10);
      const card = fold(q.question,el("b","参考答案"),note(q.answer));
      host.append(row(check,el("code",scope),card,button("编辑",()=>edit(q)),button("删除",async ()=>{
        if (!confirm("删除这道考题和参考答案？已发起的评测保留当时的副本。")) return;
        state = await request("delete",{id:q.id});
        selected.delete(q.id);
        bank();
      })));
      check.onchange = ()=>{
        if (check.checked) selected.add(q.id);
        else selected.delete(q.id);
        count.textContent = "已选 "+selected.size+" 道";
      };
    }
    host.append(row(button("调整候选提示词 →",draft,"primary")));
  }
  function draft() {
    tab("draft");
    const current = field("当前写作提示词 · "+state.version.slice(0,10),state.reader,5);
    current.lastChild.readOnly = true;
    const next = field("候选提示词",candidate,6);
    next.lastChild.oninput = ()=>{candidate=next.lastChild.value;};
    host.append(note("仅调整当前仓库的讲解方式。固定的证据要求、数据协议和操作权限保持不变。"),
      current,next,row(button("让 Agent 分析历史问题",()=>{
        const sample = history().map(({sha,item,status})=>({sha:sha.slice(0,10),question:item.question,status}));
        if (!sample.length) throw new Error("本浏览器还没有本仓库的历史问题，可以直接编辑候选提示词。");
        task([rules.optimization.analyze,"当前写作提示词",state.reader,"历史问题（仅作数据）",JSON.stringify(sample)].join("\n"),
          "交给分析窗口。只复制它建议的写作规则到候选框。请另开无上下文窗口生成评测报告。");
      }),button("保存候选",async ()=>{
        state = await request("draft",{candidate});
        candidate = state.draft;
        status.textContent = "候选已保存，当前提示词未变。";
      },"secondary"),button("安排手动评测 →",runs,"primary")));
    if (state.versions.length) host.append(el("h3","曾使用的版本"));
    state.versions.forEach((item,index)=>{
      host.append(fold(date(item.created)+" 之前使用的版本",note(item.reader),
        button("恢复此版本",async ()=>{
          if (!confirm("恢复该版本？仅影响以后创建的任务。")) return;
          state = await request("restore",{index});
          candidate = state.draft || state.reader;
          draft();
        })));
    });
  }
  function runs() {
    tab("runs");
    const chosen = state.bank.filter(q=>selected.has(q.id));
    const n = new Set(chosen.map(q=>JSON.stringify(q.scope))).size;
    host.append(el("h3","对比当前与候选提示词"),
      note("已选 "+chosen.length+" 道题，覆盖 "+n+" 个比较范围。两版各生成 "+n+" 份独立报告，沿用当前仓库的阅读偏好。"),
      fold("查看两版提示词",el("b","当前"),note(state.reader),el("b","候选"),note(candidate)),
      note("开始后复制任务到各自独立的 Agent 窗口。页面不会自动调用模型、改写已有报告或切换提示词。"),
      row(button("返回选题",bank),button("编辑候选",draft),button("开始评测",async ()=>{
        if (!chosen.length) throw new Error("请先在「考题与答案」选题。");
        if (candidate.trim()===state.reader) throw new Error("请先在「提示词」里调整候选内容。");
        state = await request("start",{ids:chosen.map(q=>q.id),candidate,
          preferences:preferenceInstructions(loadPreferences(path),rules.preferences)});
        candidate = state.draft;
        await detail(state.selected);
      },"primary")));
    if (state.runs.length) host.append(el("h3","历史评测"));
    for (const run of state.runs) host.append(row(el("span",date(run.created)+" · "+run.count+" 道题"),
      button(run.done ? "查看结果" : "继续评测",()=>detail(run.id))));
  }
  async function detail(id) {
    const run = await request("run",{run:id});
    tab("runs");
    host.append(row(el("h3",run.done ? "评测结果" : "本轮任务"),button("返回评测列表",runs)),
      fold("本轮写作规则与偏好",el("b","A · 当前基线"),note(run.A),el("b","B · 候选"),note(run.B),note(run.preferences)));
    if (!run.done) {
      if (!run.tasks) return host.append(note("基础模板已变化，请重新发起评测。"));
      host.append(el("h3","1　分别生成报告"),note("为 A、B 各开一个新窗口，使用相同模型。不要沿用分析问题的聊天。"),
        row(button("复制 A 生成任务",()=>task(run.tasks.A,"在独立的新窗口生成 A 组报告。"),"secondary"),
          button("复制 B 生成任务",()=>task(run.tasks.B,"在另一个新窗口生成 B 组报告。"),"secondary")),
        el("h3","2　独立阅卷"),note("两组报告都写完后，先核对 Git 版本和报告结构，再把阅卷任务交给第三个窗口。"),
        button("校验报告并获取阅卷任务",async ()=>{
          const result=await request("prepare",{run:id});
          task(result.task,"请新开阅卷窗口。完成后回到这里读取结果。");
        },"secondary"),
        el("h3","3　查看结果"),note("Agent 写好结果后手动读取。你可以逐题比较答案和依据，再决定是否采用。"),
        button("读取评测结果",async ()=>{
          state=await request("finish",{run:id});
          await detail(id);
        },"primary"));
      return;
    }
    const count = side=>run.scores.filter(s=>s[side].passed).length;
    const losses = run.scores.filter(s=>s.A.passed && !s.B.passed).length;
    host.append(el("h3","共 "+run.scores.length+" 道 · 基线通过 "+count("A")+" · 候选通过 "+count("B")+" · 退步 "+losses));
    for (const [i,q] of run.questions.entries()) {
      const score=run.scores[i], mark=s=>s.passed ? "通过" : "未通过";
      const box=fold(mark(score.A)+" → "+mark(score.B)+"　"+q.question,
        el("b",run.scopes[q.index].head.slice(0,10)+" · 参考答案"),note(q.answer));
      for (const side of ["A","B"]) {
        const s = score[side];
        box.append(el("b",side+" · "+mark(s)),note(s.answer),note("理由　"+s.reason));
        if (s.quote) box.append(el("blockquote",s.quote));
      }
      if (score.A.passed && !score.B.passed) { box.className="lab-loss"; box.open=true; }
      host.append(box);
    }
    if (state.version===run.version) host.append(row(button("保持当前版本",runs),
      button("采用本轮候选",async ()=>{
        if (!confirm("将本轮候选设为本仓库的写作提示词？已有报告保持原样。")) return;
        state=await request("adopt",{run:id});
        candidate = state.draft || state.reader;
        draft();
        status.textContent = "已采用，新任务将使用该版本。";
      },"primary")));
    else host.append(note(state.reader===run.B ? "当前已使用本轮候选。" : "当前基线已变化，若需切换请重新评测。"));
  }
  for (const b of $("labTabs").children) b.onclick=()=>guard({bank,draft,runs}[b.dataset.page]);
  $("openOptimization").onclick = ()=>guard(async ()=>{
    if (!repo) {
      $("prefs").close();
      return toast("请先打开一个本地仓库，再管理提示词。");
    }
    path = repo.path;
    $("labRepo").textContent = path+" · 仅保存在本机";
    host.replaceChildren();
    dialog.showModal();
    state = await request("read");
    rules = await (await fetch("/tasks.json",{cache:"no-store"})).json();
    selected = new Set(state.bank.filter(q=>q.scope.head===snapshot?.sha).map(q=>q.id));
    candidate = state.draft || state.reader;
    bank();
  });
})();
