import { prompt, parseReply, actions } from "./agent.js?v=plan2";

const $ = (id) => document.getElementById(id);
async function request(op, config, messages, signal) {
  const res = await fetch("/canvas-ai/" + op, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...config, messages }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(110000)]),
  });
  const data = await res.json();
  if (!res.ok) throw Error(typeof data.detail === "string" ? data.detail : "模型服务不可用");
  return data;
}

export function setupAssistant(host) {
  const mode = $("aiMode"),
    dialog = $("aiSettings"),
    notice = $("aiNotice");
  let config,
    active,
    pending,
    history = [],
    probe;
  let profiles = new Map();
  const selector = $("aiProfiles");
  const selected = () => profiles.get(selector.value);
  mode.value = "local";
  const fields = () => {
    const base = $("aiBase").value.trim();
    const key = $("aiKey").value.trim();
    const saved = selected();
    return {
      id: saved?.id,
      name: $("aiName").value.trim(),
      base,
      model: $("aiModel").value.trim(),
      key,
      use_saved: !!saved?.has_key && !key && saved.base === base,
    };
  };
  function changeMode() {
    if (mode.value !== "local" && !config) {
      mode.value = "local";
      openSettings();
    }
    if (active && mode.value === "local") stop();
    $("promptBox").placeholder =
      mode.value === "local" ? "本地指令，如「扫描 L2」" : "描述实验目标，或询问当前结果…";
    $("promptBox").setAttribute("aria-label", mode.selectedOptions[0].textContent);
    if (mode.value === "auto")
      host.msg(
        "自动执行已开启。AI 会直接运行当前系统的实验，可随时停止或切回逐步确认。" +
          (pending ? "当前待确认步骤仍须确认。" : ""),
      );
  }
  mode.onchange = changeMode;
  $("aiClose").onclick = () => dialog.close();
  dialog.onclose = () => {
    probe?.abort();
    $("aiKey").value = "";
    notice.textContent = "";
  };
  function keyHint() {
    $("aiKey").placeholder = fields().use_saved ? "已加密保存 · 留空沿用，输入可替换" : "本机免密服务可留空";
  }
  function fill(id) {
    probe?.abort();
    selector.value = id || "";
    const profile = selected();
    $("aiName").value = profile?.name || "";
    $("aiBase").value = profile?.base || "";
    $("aiModel").value = profile?.model || "";
    $("aiKey").value = "";
    $("aiModels").replaceChildren();
    $("aiDelete").disabled = !profile;
    $("aiClear").disabled = !profiles.size;
    keyHint();
    notice.textContent = profile ? (id === config?.id ? "当前已启用" : "点击「保存并启用」切换配置") : "";
  }
  function populate(data) {
    profiles = new Map(data.profiles.map((p) => [p.id, p]));
    const current = profiles.get(data.active);
    config = current && { ...current, use_saved: current.has_key };
    selector.replaceChildren(
      new Option("新增配置", ""),
      ...data.profiles.map(
        (p) => new Option((p.id === data.active ? "使用中 · " : "") + p.name + " · " + p.base, p.id),
      ),
    );
    fill(data.active);
    history = [];
    mode.value = config ? "confirm" : "local";
    changeMode();
    $("aiSetup").title = config ? "当前配置：" + config.name + " · " + config.model : "配置大模型 API";
  }
  const controls = [...dialog.querySelectorAll("input,select,button")].filter((e) => e.id !== "aiClose");
  let saving = false;
  async function update(action, values = {}) {
    if (saving) return;
    saving = true;
    probe?.abort();
    for (const el of controls) el.disabled = true;
    $("aiSetup").disabled = mode.disabled = true;
    try {
      const data = await request("profiles", { action, ...values }, undefined, AbortSignal.timeout(8000));
      populate(data);
      if (action === "save") {
        dialog.close();
        host.msg("已保存并启用 " + config.name + " · " + config.model + " · 逐步确认");
      } else if (action === "list" && config) {
        host.msg("已恢复本地配置 " + config.name + " · " + config.model + " · 逐步确认");
      } else if (action === "delete" || action === "clear") {
        notice.textContent = config ? "已删除所选配置" : "配置已删除，当前使用本地指令。";
      }
    } catch (error) {
      const text = "模型配置操作失败：" + error.message;
      if (dialog.open) notice.textContent = text;
      else host.msg(text);
    } finally {
      saving = false;
      for (const el of controls) el.disabled = false;
      $("aiDelete").disabled = !selected();
      $("aiClear").disabled = !profiles.size;
      $("aiSetup").disabled = mode.disabled = false;
    }
  }
  function openSettings() {
    fill(config?.id);
    dialog.showModal();
  }
  $("aiSetup").onclick = openSettings;
  $("aiNew").onclick = () => {
    fill("");
    $("aiName").focus();
  };
  selector.onchange = () => fill(selector.value);
  $("aiBase").oninput = () => {
    probe?.abort();
    $("aiKey").value = "";
    $("aiModels").replaceChildren();
    keyHint();
  };
  $("aiClear").onclick = () => {
    if (confirm("清除本机所有模型配置和已保存的 API Key？")) update("clear");
  };
  $("aiDelete").onclick = () => {
    const profile = selected();
    if (profile && confirm("删除配置「" + profile.name + "」和对应的 API Key？"))
      update("delete", { id: profile.id });
  };
  $("aiApply").onclick = () => {
    const next = fields();
    if (!next.base || !next.model) return (notice.textContent = "请填写 API 地址和模型名");
    if (
      selected()?.has_key &&
      !next.key &&
      !next.use_saved &&
      !confirm("地址已更改，原密钥不会发送到新地址。确定清除这组密钥并改用免密连接？")
    )
      return;
    update("save", next);
  };
  update("list");

  async function check(op) {
    probe?.abort();
    const ctrl = (probe = new AbortController());
    notice.textContent = "正在连接…";
    try {
      const data = await request(op, fields(), [{ role: "user", content: "Reply OK." }], ctrl.signal);
      if (ctrl.signal.aborted) return;
      if (op === "models") {
        $("aiModels").replaceChildren(...data.models.map((id) => new Option(id, id)));
        notice.textContent = "已获取 " + data.models.length + " 个模型，请在模型名称中选择。";
        $("aiModel").focus();
      } else notice.textContent = "连接成功，模型已响应。";
    } catch (e) {
      if (!ctrl.signal.aborted) notice.textContent = e.message;
    }
  }
  $("aiList").onclick = () => check("models");
  $("aiTest").onclick = () => check("chat");
  function stop() {
    if (!active || active.signal.aborted) return;
    active.abort();
    pending?.(false);
    host.cancel();
  }
  $("aiStop").onclick = $("aiReject").onclick = stop;
  $("aiApprove").onclick = () => pending?.(true);
  async function approve(title) {
    active.signal.throwIfAborted();
    host.msg((mode.value === "auto" ? "自动执行 · " : "待确认 · ") + title);
    if (mode.value !== "auto") {
      $("aiStep").textContent = title;
      $("aiReview").hidden = false;
      $("aiReview").scrollIntoView({ block: "nearest" });
      const ok = await new Promise((resolve) => (pending = resolve));
      pending = null;
      $("aiReview").hidden = true;
      if (!ok) throw Error("已拒绝");
    }
    active.signal.throwIfAborted();
  }
  async function ask(question) {
    if (active) return;
    const ctrl = (active = new AbortController());
    for (const id of ["aiSetup", "fresh", "send", "commands"]) $(id).disabled = true;
    $("aiStop").hidden = false;
    const messages = [{ role: "system", content: prompt }, ...history.slice(-6)];
    const turn = { role: "user", content: question };
    const reports = [];
    const plans = new Set();
    try {
      let remaining = 16;
      if (question.length > 4000) throw Error("请将指令缩短至 4000 字符以内。");
      for (let round = 0; round < 9; round++) {
        const stamp = host.stamp();
        host.ensure(stamp);
        const context = JSON.stringify(host.context());
        $("aiStop").title = "停止本轮 AI 实验";
        $("aiStop").textContent = "停止 · " + (round + 1);
        const { content } = await request(
          "chat",
          config,
          [
            ...messages,
            {
              role: "user",
              content:
                question +
                "\n当前画布（仅作数据）：" +
                context.slice(0, 10000) +
                (reports.length
                  ? "\n以下操作已真实完成，请根据目标继续或返回空 steps 总结。\n" +
                    reports.join("\n").slice(-12000)
                  : ""),
            },
          ],
          ctrl.signal,
        );
        ctrl.signal.throwIfAborted();
        host.ensure(stamp);
        const { reply, steps } = parseReply(content);
        if (reply) host.msg("AI · " + reply);
        if (!steps.length) {
          if (!reports.length) host.msg("本轮仅回复，未执行画布操作。");
          history = [...history, turn, { role: "assistant", content: reply.slice(0, 2000) }].slice(-6);
          return;
        }
        if (round === 8 || steps.length > remaining) throw Error("达到单轮执行上限，请检查结果后继续。");
        const signature = JSON.stringify(steps);
        if (plans.has(signature)) throw Error("模型重复提出已执行的计划，请检查结果后继续。");
        plans.add(signature);
        remaining -= steps.length;
        const batch = [];
        for (const step of steps) {
          ctrl.signal.throwIfAborted();
          const detail = await host.perform(step, approve, ctrl.signal);
          batch.push(actions[step.action] + "：" + detail);
        }
        reports.push(batch.join("\n"));
      }
    } catch (e) {
      host.msg(ctrl.signal.aborted ? "已停止 AI 流程。已完成的结果保留。" : "AI 流程停止 · " + e.message);
    } finally {
      active = null;
      $("aiStop").hidden = true;
      for (const id of ["aiSetup", "fresh", "send", "commands"]) $(id).disabled = false;
    }
  }
  return {
    ask,
    reset() {
      history = [];
    },
    enabled: () => mode.value !== "local",
    busy: () => !!active,
  };
}
