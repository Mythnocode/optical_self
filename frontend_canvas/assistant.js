import { prompt, parseReply, actions } from "./agent.js";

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
  const profiles = new Map();
  mode.value = "local";
  const fields = () => ({
    base: $("aiBase").value.trim(),
    model: $("aiModel").value.trim(),
    key: $("aiKey").value.trim(),
  });
  function changeMode() {
    if (mode.value !== "local" && !config) {
      mode.value = "local";
      dialog.showModal();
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
  function fill(profile) {
    $("aiBase").value = profile?.base || "";
    $("aiModel").value = profile?.model || "";
    $("aiKey").value = profile?.key || "";
    $("aiModels").replaceChildren();
    notice.textContent = "";
  }
  $("aiProfiles").onchange = (e) => fill(profiles.get(e.target.value));
  $("aiSetup").onclick = () => {
    $("aiProfiles").replaceChildren(
      new Option("新增配置", ""),
      ...Array.from(profiles, ([id, p]) => new Option(p.model + " · " + p.base, id, false, p === config)),
    );
    $("aiProfiles").hidden = !profiles.size;
    fill(config);
    dialog.showModal();
  };
  $("aiBase").oninput = () => {
    $("aiKey").value = "";
    $("aiModels").replaceChildren();
  };
  $("aiClear").onclick = () => {
    config = null;
    profiles.clear();
    $("aiProfiles").replaceChildren();
    $("aiProfiles").hidden = true;
    history = [];
    for (const id of ["aiKey", "aiModel", "aiBase"]) $(id).value = "";
    $("aiModels").replaceChildren();
    mode.value = "local";
    changeMode();
    dialog.close();
  };
  $("aiApply").onclick = () => {
    const next = fields();
    if (!next.base || !next.model) return (notice.textContent = "请填写 API 地址和模型名");
    try {
      const url = new URL(next.base);
      if (
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        !(
          url.protocol === "https:" ||
          (url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))
        )
      )
        throw Error();
    } catch {
      return (notice.textContent = "请使用 HTTPS 或本机 HTTP 根地址，不要在地址中填写密钥。");
    }
    config = next;
    profiles.set(JSON.stringify([next.base, next.model]), next);
    history = [];
    mode.value = "confirm";
    changeMode();
    dialog.close();
    host.msg("已选择 " + config.model + " · 逐步确认。可在输入框上方切换执行模式。");
  };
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
