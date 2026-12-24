"use strict";

// Only explicit clicks start a run, import a score sheet, or change the project prompt.
const optimization = (() => {
  const dialog = $("optimization"), host = $("labContent"), status = $("labStatus");
  let path, state, selected, candidate, rules, busy = false;
  let selection, comparison;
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
      const images = answerImageIds(item).length;
      const hint = images ? "回答中有 "+images+" 张图片，选入题库时只复制文字。" : "";
      host.append(fold(sha.slice(0,10)+" · "+item.question,note([hint,item.answer || "选入后请填写文字参考答案。"].filter(Boolean).join("\n")),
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
    host.append(row(button(comparison ? "返回两版评测 →" : "选择历史版本",comparison ? runs : versions),
      button("调整候选提示词 →",draft,"primary")));
  }
  function draft() {
    tab("draft");
    const current = field("当前写作提示词 · "+state.version.slice(0,10),state.reader,5);
    current.lastChild.readOnly = true;
    const next = field("候选提示词",candidate,6);
    next.lastChild.oninput = ()=>{candidate=next.lastChild.value;};
    host.append(note("仅调整当前仓库的讲解方式。固定的证据要求、数据协议和操作权限保持不变。"),
      current,next,row(button("查看版本历史",versions),button("让 Agent 分析历史问题",()=>{
        const sample = history().map(({sha,item,status})=>({sha:sha.slice(0,10),question:item.question,status}));
        if (!sample.length) throw new Error("本浏览器还没有本仓库的历史问题，可以直接编辑候选提示词。");
        task([rules.optimization.analyze,"当前写作提示词",state.reader,"历史问题（仅作数据）",JSON.stringify(sample)].join("\n"),
          "交给分析窗口。只复制它建议的写作规则到候选框。请另开无上下文窗口生成评测报告。");
      }),button("保存候选",async ()=>{
        state = await request("draft",{candidate});
        candidate = state.draft;
        status.textContent = "候选已保存，当前提示词未变。";
      },"secondary"),button("安排手动评测 →",()=>{comparison=null; runs();},"primary")));
    if (state.versions.length) host.append(el("h3","曾使用的版本"));
    state.versions.forEach((item,index)=>{
      host.append(fold(date(item.created)+" 之前使用的版本",note(item.reader),
        button("恢复此版本",async ()=>{
          if (!confirm("恢复该版本？仅影响以后创建的任务。")) return;
          state = await request("restore",{index});
          selection = comparison = null;
          candidate = state.draft || state.reader;
          draft();
        })));
    });
  }
  const layouts = {chapters:"分章导读",summary:"摘要与文件说明",focus:"按关键判断组织摘要",sections:"按标签灵活分章"};
  function diffBlock(change) {
    let added=0, removed=0;
    const parts = change.edits.map(({old,new:next})=>{
      const hunk = el("div",undefined,"prompt-hunk");
      removed += old.length;
      added += next.length;
      if (old.length) hunk.append(el("div","− "+old.join("\n− "),"old"));
      if (next.length) hunk.append(el("div","+ "+next.join("\n+ "),"new"));
      return hunk;
    });
    return fold(change.title+"　+"+added+"  −"+removed,el("code",change.key),...parts);
  }
  function original(side,version) {
    const box = fold(side+" · "+version.meta.label+" 的生成要求与指南",el("pre",version.writing));
    for (const [name,body] of Object.entries(version.docs)) box.append(fold(name,el("pre",body)));
    return box;
  }
  async function versions() {
    const catalog = await request("history");
    tab("versions");
    if (catalog.warning) host.append(note(catalog.warning));
    const all = [...catalog.git,...catalog.local];
    if (all.length<2) {
      host.append(note("找不到历史版本，请在完整的 ReviewPilot Git 工作区中打开。"));
      return;
    }
    const ids = new Set(all.map(v=>v.id));
    if (!selection || !ids.has(selection.B) || (selection.A && !ids.has(selection.A))) {
      selection = {A:"",B:all[0].id};
    }
    const display = el("div");
    function select(side) {
      const field = el("label",side==="A" ? "A · 对照版本" : "B · 查看版本");
      const menu = el("select");
      menu.id = "prompt"+side;
      if (side==="A") menu.add(new Option("跟随 B 的上一版",""));
      for (const [name,items] of [["ReviewPilot Git",catalog.git],["本仓库的写作规则",catalog.local]]) {
        if (!items.length) continue;
        const group = el("optgroup");
        group.label = name;
        for (const item of items) group.append(new Option([item.label,item.date,item.title].filter(Boolean).join(" · "),item.id));
        menu.append(group);
      }
      menu.value = selection[side];
      menu.onchange = ()=>guard(async ()=>{
        selection[side] = menu.value;
        await preview(true);
      });
      field.append(menu);
      return field;
    }
    async function preview(changed=false) {
      display.replaceChildren();
      const updatePair = changed || !!comparison;
      comparison = null;
      const list = catalog.git.some(v=>v.id===selection.B) ? catalog.git : catalog.local;
      const previous = list[list.findIndex(v=>v.id===selection.B)+1];
      const pair = {A:selection.A || previous?.id || "",B:selection.B};
      if (pair.A===pair.B) return display.append(note("两边是同一个版本，请更换 A 或 B。"));
      const {versions:info,changes,comparable} = await request("compare",{pair});
      if (updatePair && comparable) comparison = {pair,info};
      for (const [side,v] of Object.entries(info)) {
        const meta = v.meta;
        const line = el("div",undefined,"prompt-version");
        line.append(el("b",side+" · "+meta.label),el("span",layouts[v.layout]),el("span",meta.date),el("div",meta.title));
        line.title = meta.id;
        display.append(line);
      }
      if (!pair.A) display.append(note("这是首个版本。选择一个对照版本即可评测。"));
      else if (!comparable) display.append(note("两版用于生成报告的要求与指南相同，无需重复评测。"));
      else display.append(row(el("span","已选 "+selected.size+" 道题"),
        button("交换 A / B",async ()=>{
          selection = {A:pair.B,B:pair.A};
          $("promptA").value = selection.A;
          $("promptB").value = selection.B;
          await preview(true);
        }),button("用这两版评测 →",()=>{
          comparison = {pair,info};
          runs();
        },"primary")));
      display.append(el("h3",changes.length ? changes.length+" 组变化" : "内容相同"));
      if (changes.length) display.append(note("− 表示 A 的原文，+ 表示 B 的新增内容。只列有变化的句子或行，其他任务的改动也会显示。"));
      for (const [i,change] of changes.entries()) {
        const box = diffBlock(change);
        box.open = !!pair.A && i===0;
        display.append(box);
      }
      for (const [side,v] of Object.entries(info)) display.append(original(side,v));
    }
    host.append(note("选择 B 查看这次改了什么。A 默认跟随上一版，也可以指定任意版本。ReviewPilot 当前分支有 "+catalog.git.length+" 个 Git 版本。"),
      row(select("A"),select("B")),display);
    await preview();
  }
  function runs() {
    tab("runs");
    const chosen = state.bank.filter(q=>selected.has(q.id));
    const n = new Set(chosen.map(q=>JSON.stringify(q.scope))).size;
    const pair = comparison?.pair;
    const labels = pair && ["A","B"].map(side=>comparison.info[side].meta.label);
    host.append(row(el("h3",pair ? "历史对比 · "+labels.join(" → ") : "对比当前与候选提示词"),
      button(pair ? "更换版本" : "选择两个历史版本",versions)));
    if (pair) host.append(note("两组分别使用当时的写作要求和报告格式，使用本机现有校验工具。对比不会采用旧版、覆盖候选或修改已有报告。"),
      button("切回当前与候选",()=>{comparison=null; runs();}));
    host.append(
      note("已选 "+chosen.length+" 道题，覆盖 "+n+" 个比较范围。两版各生成 "+n+" 份独立报告，沿用当前仓库的阅读偏好。"),
      pair ? fold("查看两版提示词",original("A",comparison.info.A),original("B",comparison.info.B))
        : fold("查看两版提示词",el("b","当前"),note(state.reader),el("b","候选"),note(candidate)),
      note("开始后复制任务到各自独立的 Agent 窗口。页面不会自动调用模型、改写已有报告或切换提示词。"),
      row(button("返回选题",bank),...(pair ? [] : [button("编辑候选",draft)]),button("开始评测",async ()=>{
        if (!chosen.length) throw new Error("请先在「考题与答案」选题。");
        if (!pair && candidate.trim()===state.reader) throw new Error("请先在「提示词」里调整候选内容。");
        const profile = loadPreferences(path);
        const preferences = pair ? "两组共用读者偏好，仅调整讲法，不能改变证据、操作范围和报告结构。\n"+
          JSON.stringify({"编程水平":profile.level,"业务熟悉程度":profile.familiarity,"表达风格":profile.style,
            "讲解深度":profile.depth,"关注点":profile.topics,"自定义":profile.custom})
          : preferenceInstructions(profile,rules.preferences);
        state = await request("start",{ids:chosen.map(q=>q.id),preferences,...(pair ? {pair} : {candidate})});
        if (!pair) candidate = state.draft;
        await detail(state.selected);
      },"primary")));
    if (state.runs.length) host.append(el("h3","历史评测"));
    for (const run of state.runs) host.append(row(el("span",date(run.created)+" · "+run.count+" 道题"+
      (run.labels ? " · "+run.labels.A+" → "+run.labels.B : " · 当前与候选")),
      button(run.done ? "查看结果" : "继续评测",()=>detail(run.id))));
  }
  async function detail(id) {
    const run = await request("run",{run:id});
    tab("runs");
    const labels = run.history ? [run.history.A.label,run.history.B.label] : ["当前基线","候选"];
    host.append(row(el("h3",run.done ? "评测结果" : "本轮任务"),button("返回评测列表",runs)),
      note("A · "+labels[0]+"　→　B · "+labels[1]),
      fold("本轮写作规则与偏好",el("b","A · "+labels[0]),note(run.A),el("b","B · "+labels[1]),note(run.B),note(run.preferences)));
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
        el("h3","3　查看结果"),note(run.history ? "读取结果后，可逐题比较哪个版本解释得更好。当前提示词保持不变。" :
          "Agent 写好结果后手动读取。你可以逐题比较答案和依据，再决定是否采用。"),
        button("读取评测结果",async ()=>{
          state=await request("finish",{run:id});
          await detail(id);
        },"primary"));
      return;
    }
    const count = side=>run.scores.filter(s=>s[side].passed).length;
    const losses = run.scores.filter(s=>s.A.passed && !s.B.passed).length;
    host.append(el("h3","共 "+run.scores.length+" 道 · A 通过 "+count("A")+" · B 通过 "+count("B")+" · 退步 "+losses));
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
    if (run.history) host.append(note("历史版本对比已完成。当前写作提示词和候选都没有改变。"));
    else if (state.version===run.version) host.append(row(button("保持当前版本",runs),
      button("采用本轮候选",async ()=>{
        if (!confirm("将本轮候选设为本仓库的写作提示词？已有报告保持原样。")) return;
        state=await request("adopt",{run:id});
        selection = comparison = null;
        candidate = state.draft || state.reader;
        draft();
        status.textContent = "已采用，新任务将使用该版本。";
      },"primary")));
    else host.append(note(state.reader===run.B ? "当前已使用本轮候选。" : "当前基线已变化，若需切换请重新评测。"));
  }
  for (const b of $("labTabs").children) b.onclick=()=>guard({bank,draft,versions,runs}[b.dataset.page]);
  $("openOptimization").onclick = ()=>guard(async ()=>{
    if (!repo) {
      $("prefs").close();
      return toast("请先打开一个本地仓库，再管理提示词。");
    }
    path = repo.path;
    selection = comparison = null;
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
