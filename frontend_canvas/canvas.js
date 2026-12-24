import {
  chooseSurrogate, surrogateNames,
  checkSequence,
  sequenceDefaults,
  kinds,
  defaults,
  parent,
  children,
  ancestors,
  root,
  subtree,
  checkEdge,
  checkScan,
  validate,
  executionPlan,
  checkData,
  dataDefaults,
  input,
  read,
  fork,
  qualifiedSurrogates,
} from "./flow.js";
import { label, settings, validateSettings } from "./search.js";
import { auditExperiment, effectiveExperiment } from "./experiment.js";
import { prepare, actions } from "./agent.js?v=plan2";
import { setupAssistant } from "./assistant.js?v=1.1-profiles-plan2";
import { shapPlot, searchPlot } from "./charts.js";
import icons from "./icons.js";
const $ = (id) => document.getElementById(id),
  I = (k) => icons[k] || "",
  B = (icon, title, attr = "") => '<button title="' + title + '" ' + attr + ">" + I(icon) + "</button>",
  seq = (n, f) => Array.from({ length: n }, (_, i) => f(i)).join(""),
  clamp = (x, a, b) => Math.max(a, Math.min(b, x));
document.querySelectorAll("i").forEach((i) => (i.outerHTML = I(i.textContent)));
const types = [
    "光学系统",
    "光路仿真",
    "点列图",
    "参数扫描",
    "耦合效率",
    "模型训练",
    "文本备注",
    "数据集生成",
    "模型预测",
    "智能优化",
    "SHAP 分析",
  ],
  sym = [
    "axis-3d",
    "scan-line",
    "chart-scatter",
    "activity",
    "chart-no-axes-column",
    "layers",
    "type",
    "grid",
    "activity",
    "workflow",
    "chart-no-axes-column",
  ];
let g = {
    n: [
      [0, 130, 163],
      [1, 555, 125],
      [2, 904, 135],
      [3, 555, 456],
      [4, 904, 473],
      [5, 555, 728],
      [7, 165, 728],
      [8, 904, 728],
    ].map(([t, x, y], id) => ({
      id,
      t,
      x,
      y,
      ...(t === 0 ? { r: 4.088 } : t === 3 ? defaults : t === 7 ? dataDefaults : {}),
    })),
    e: [
      [0, 1],
      [1, 2],
      [0, 3],
      [1, 4],
      [0, 6],
      [6, 5],
      [5, 7],
    ],
  },
  sel = 0,
  mode = 0,
  u = [],
  v = [],
  z = 1,
  X = 0,
  Y = 0,
  base = 1,
  drag,
  space = false,
  job,
  link = null,
  tid,
  uid = 10;
const original = JSON.stringify(g),
  get = (id) => g.n.find((n) => n.id === id),
  el = (id) => $("n" + id),
  esc = (s) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;"),
  svg = (w, h, s) => '<svg viewBox="0 0 ' + w + " " + h + '">' + s + "</svg>",
  path = (d, c = "#222", w = 1) =>
    '<path d="' + d + '" stroke="' + c + '" stroke-width="' + w + '" fill="none"/>',
  txt = (x, y, s) => '<text x="' + x + '" y="' + y + '" font-size="12" text-anchor="middle">' + s + "</text>";
import { api, loadProject, snapshot, submit, result, predict, datasetProgress } from "./api.js";
import { projectKey, restoreWorkspace } from "./workspace.js";
import { datasetPlot, lens, rays, spots, scanPlot, bars, percentText, empty } from "./charts.js";
let sample;
let connecting = false;

const outputs = new Map(),
  records = new Map();
let queue = null,
  sourceId = 0,
  scanId = 3;
const titles = {
  simulation: "光学仿真",
  scan: "参数扫描",
  training: "联合训练",
  dataset: "数据集生成",
  prediction: "模型预测",
  optimization: "智能优化",
  shap: "SHAP 分析",
};
const active = (n) =>
  !!job && (job.nodeId === n.id || ([2, 4].includes(n.t) && parent(g, n.id)?.id === job.nodeId));
function tag(n) {
  const src = root(g, n.id);
  return src?.t === 0 ? "系统 " + (src.id + 1) : n.t === 5 && n.builtin ? "内置训练" : "未连接";
}
function name(n) {
  return (n.seq ? ({7:"序列数据集",5:"BiLSTM 训练",8:"BiLSTM 预测",9:"遗传算法优化"})[n.t] : types[n.t]) + " #" + (n.id + 1);
}
function persist() {
  if (!sample || connecting) return;
  remember("workspace", {
    g,
    uid,
    sourceId,
    scanId,
    mlId,
    searchId,
    mlVersion: 1,
    records: [...records].filter(([id]) => get(id)),
    queue: queue?.current?.id ? queue : null,
  });
}
window.addEventListener("pagehide", persist);
let mlId,
  mlNodes = {},
  lastSelected;
function showMode(ml) {
  $("searchControls").hidden = ml !== "search";
  $("searchTab").classList.toggle("tab", ml === "search");
  $("mlControls").hidden = ml !== true;
  $("optControls").hidden = ml;
  $("optTab").classList.toggle("tab", !ml);
  $("mlTab").classList.toggle("tab", ml === true);
}
$("searchTab").onclick = () => showMode("search");
$("optTab").onclick = () => showMode(false);
$("mlTab").onclick = () => showMode(true);
function syncModels() {
  const current = get(sel);
  if (lastSelected !== sel) {
    lastSelected = sel;
    if ([5, 7, 8].includes(current?.t)) showMode(true);
    if (current?.t === 3) showMode(false);
    if (ancestors(g, sel).some((n) => [9, 10].includes(n.t))) showMode("search");
  }
  const paths = [];
  for (const data of children(g, sourceId).filter((n) => n.t === 7)) {
    const trains = children(g, data.id);
    if (!trains.length) paths.push({ data });
    for (const train of trains) {
      const predictions = children(g, train.id).filter((n) => n.t === 8);
      if (!predictions.length) paths.push({ data, train });
      for (const prediction of predictions) paths.push({ data, train, prediction });
    }
  }
  const end = (p) => p.prediction ?? p.train ?? p.data;
  const selected = paths.filter((p) => Object.values(p).includes(current) || (p.train && ancestors(g,sel).includes(p.train) && current?.t!==8));
  const choices = selected.length ? selected : paths;
  mlNodes = choices.find((p) => end(p).id === mlId) ?? choices[0] ?? {};
  mlId = end(mlNodes)?.id;
  $("mlBranch").replaceChildren(
    ...paths.map(
      (p) =>
        new Option(
          (p.data.seq?"BiLSTM · ":"RF/XGB · ")+Object.values(p)
            .map((n) => ["", "", "", "", "", "训练", "", "数据", "预测"][n.t] + (n.id + 1))
            .join(" → "),
          end(p).id,
        ),
    ),
  );
  $("mlBranch").value = mlId ?? "";
  $("mlBranch").hidden = !paths.length;
  $("newML").disabled = sourceId == null || !!job;
  $("newSeq").disabled = $("newML").disabled;
  $("mlForm").hidden = !paths.length;
  const { data, train, prediction } = mlNodes;
  for (let id of ["count", "seed", "probe", "generate", "train", "predict"]) $(id).disabled = !!job || !data;
  $("train").disabled = !!job || !train;
  $("predict").disabled = $("probe").disabled = !!job || !prediction;
  if (!data) return;
  $("seqForm").hidden = !data.seq;
  $("epochs").disabled = $("seqGA").disabled = !!job || !train;
  $("epochs").value = train?.epochs ?? "";
  $("count").min = data.seq ? 20 : 50;
  $("count").value = data.count;
  $("seed").value = data.seed;
  $("probe").value = prediction?.probe ?? get(sourceId).r;
  const d = read(g, data.id, outputs),
    t = read(g, train?.id, outputs);
  $("mlHint").textContent = !train
    ? "请连接训练节点"
    : !prediction
      ? "请连接预测节点"
      : t
        ? "将复用模型 · " + d.datasetId
        : d
          ? "已生成 " + d.valid + " 条 · 预测前自动训练"
          : "运行预测会先生成数据并训练 · 8 个设计变量";
}
$("mlBranch").onchange = (e) => {
  mlId = +e.target.value;
  canvas();
  focus(get(mlId));
};
$("newSeq").onclick = () => {
  if (job || !get(sourceId)) return;
  const plan=prepare({graph:g,uid,source:sourceId,newSeq:true,bottom:Math.max(...g.n.map(n=>n.y+box(n).h))},{action:"bilstm_predict"},outputs);
  save();
  g=plan.graph;
  uid=plan.uid;
  sel=mlId=plan.selected;
  canvas();
  render();
  fit();
  persist();
  msg("已连接 BiLSTM 序列分支。运行预测会自动生成数据并训练，进入遗传算法优化可调整种群和代数。");
};
$("seqGA").onclick = () => {
  showMode("search");
  if(searchNodes.opt) focus(searchNodes.opt);
};
$("epochs").onchange = e => {
  const n=mlNodes.train;
  if(!n?.seq || job) return;
  try {
    const epochs=e.target.valueAsNumber;
    checkSequence({...n,epochs});
    save(); n.epochs=epochs; refresh();
  } catch(err) { toast(err.message); syncModels(); }
};
$("newML").onclick = () => {
  if (!get(sourceId)) return;
  save();
  const y = Math.max(...g.n.map((n) => n.y + box(n).h)) + 145;
  const data = { t: 7, id: uid++, x: 155, y, ...dataDefaults },
    train = { t: 5, id: uid++, x: 540, y },
    prediction = { t: 8, id: uid++, x: 925, y };
  g.n.push(data, train, prediction);
  g.e.push([sourceId, data.id], [data.id, train.id], [train.id, prediction.id]);
  sel = mlId = prediction.id;
  canvas();
  render();
  fit();
  msg("已添加 " + tag(data) + " 的模型分支。点击运行预测即可执行完整流程。");
};
for (const id of ["count", "seed", "probe"]) {
  $(id).onchange = (e) => {
    const n = id === "probe" ? mlNodes.prediction : mlNodes.data;
    if (!n) return;
    try {
      const v = e.target.valueAsNumber;
      if (id === "probe") {
        if (!Number.isFinite(v) || v < 3.5 || v > 5) throw Error("预测半径范围 3.5–5 mm");
      } else checkData({ ...n, [id]: v });
      save();
      if (id === "probe") {
        if (v === get(sourceId).r) delete n.probe;
        else n.probe = +v.toFixed(3);
      } else n[id] = v;
      refresh();
    } catch (err) {
      toast(err.message);
      syncModels();
    }
  };
}
for (const [button, key] of [
  ["generate", "data"],
  ["train", "train"],
  ["predict", "prediction"],
]) {
  $(button).onclick = () => {
    const n = mlNodes[key];
    if (!n) return toast("请先添加模型分支");
    showMode(true);
    run([n.id]);
  };
}

let searchId,
  searchNodes = {};
function analysisChains() {
  const chains = [];
  for (const train of g.n.filter((n) => n.t === 5 && root(g, n.id)?.id === sourceId && sourceId != null)) {
    const starts = children(g, train.id).filter((n) => [9, 10].includes(n.t));
    if (!starts.length) chains.push({ train });
    for (const start of starts) {
      const shap = start.t === 10 ? start : null;
      const opts = shap ? children(g, start.id) : [start];
      if (!opts.length) chains.push({ train, shap });
      for (const opt of opts) {
        const sims = children(g, opt.id);
        if (!sims.length) chains.push({ train, shap, opt });
        for (const sim of sims) chains.push({ train, shap, opt, sim });
      }
    }
  }
  return chains;
}
const tail = (path) => path.sim ?? path.opt ?? path.shap ?? path.train;
function syncSearch() {
  const chains = analysisChains();
  const ancestry = ancestors(g, sel);
  const current = ancestry.findLast(
    (n) => [10, 9, 5].includes(n.t) || (n.t === 1 && parent(g, n.id)?.t === 9),
  );
  const matches = chains.filter((p) => current && Object.values(p).includes(current));
  const linked = chains.filter(p=>p.train===mlNodes.train);
  const pool = matches.length ? matches : linked.length ? linked : chains;
  searchNodes =
    pool.find((p) => tail(p).id === searchId) ?? pool.find((p) => p.train === mlNodes.train) ?? pool[0] ?? {};
  searchId = tail(searchNodes)?.id;
  $("searchBranch").replaceChildren(
    ...chains.map(
      (p) =>
        new Option(
          (p.train.seq?"BiLSTM #":"训练 #") +
            (p.train.id + 1) +
            (p.shap ? " → SHAP" : "") +
            (p.opt ? " → 优化 #" + (p.opt.id + 1) : "") +
            (p.sim ? " → 验证 #" + (p.sim.id + 1) : ""),
          tail(p).id,
        ),
    ),
  );
  $("searchBranch").value = searchId ?? "";
  $("searchBranch").hidden = !chains.length;
  const { train, shap, opt, sim } = searchNodes,
    control = shap || opt;
  const seq=!!train?.seq;
  $("engineModel").hidden=$("explain").hidden=seq;
  $("surrogate").hidden=!seq;
  $("surrogate").value=opt?.surrogate??0;
  $("surrogate").disabled=!!job||!opt;
  for(const key of ["topK","budget"]) $(key).parentElement.hidden=seq;
  for(const key of ["population","generations"]) {
    $(key).parentElement.hidden=!seq;
    $(key).disabled=!!job || !opt;
    $(key).value=opt?.[key] ?? "";
  }
  $("optimize").textContent=seq?"遗传优化":"优化";
  $("newSearch").disabled = !!job || !train;
  $("newSearch").textContent = sim ? "＋ 分支" : control ? "补齐验证分支" : "＋ 验证分支";
  $("searchForm").hidden = !control;
  $("searchHint").textContent = !train
    ? "先在模型实验中添加数据集和训练节点。"
    : !control
      ? train.seq ? "添加遗传算法优化与仿真验证分支" : "添加分支，按 SHAP 排名选择变量，优化后用独立光学仿真验证。"
      : !sim
        ? "补齐分支后可独立验证候选方案。"
        : shap
          ? "最大化耦合效率 · 按平均 |SHAP| 排序 · 不覆盖原系统"
          : "最大化耦合效率 · 搜索全部设计变量";
  if (!control) return;
  const fit = read(g, train.id, outputs);
  if(seq && fit && !fit.allowed?.[chooseSurrogate(opt,fit)])
    $("searchHint").textContent="模型缺少合格的验证指标，优化已锁定。请重新训练或切换模型。";
  if (seq && opt?.surrogate === -1 && chooseSurrogate(opt,fit) >= 0)
    $("searchHint").textContent = "自动选用 " + surrogateNames[chooseSurrogate(opt,fit)] + " · 合格模型中测试 R² 最高";
  $("modelRef").textContent = fit?.modelIds?.[control.model] ?? "运行时自动训练";
  $("engineModel").value = control.model;
  $("engineModel").disabled = !!job;
  for (const [field, key] of [
    ["topK", "top"],
    ["span", "span"],
    ["budget", "budget"],
  ]) {
    $(field).value = opt?.[key] ?? "";
    $(field).disabled = !!job || !opt || (!shap && field === "topK");
  }
  $("explain").disabled = !!job || !shap;
  $("optimize").disabled = !!job || !opt;
  $("verify").disabled = !!job || !sim;
  if(seq && fit && !fit.allowed?.[chooseSurrogate(opt,fit)]) $("optimize").disabled=$("verify").disabled=true;
  const checked = read(g, sim?.id, outputs);
  if (checked?.optimizationId) $("searchHint").textContent = verification(checked);
}
function verification(d) {
  const delta = (d.eff - d.baseline) * 100;
  return (
    "原始 " +
    percentText(d.baseline) +
    " → 验证 " +
    percentText(d.eff) +
    "（" +
    (delta > 0 ? "+" : "") +
    delta.toFixed(2) +
    " 个百分点）"
  );
}
$("searchBranch").onchange = (e) => {
  searchId = +e.target.value;
  canvas();
  focus(get(searchId));
  showMode("search");
};
$("newSearch").onclick = () => {
  const { train, shap, opt, sim } = searchNodes;
  if (!train || job) return;
  save();
  const y = Math.max(...g.n.map((n) => n.y + box(n).h)) + 145;
  function attach(t, origin, x, dy = 0) {
    const n = { id: uid++, t, x, y: y + dy, ...([9, 10].includes(t) ? settings : {}) };
    g.n.push(n);
    g.e.push([origin.id, n.id]);
    return n;
  }
  const explain = train.seq ? null : sim || (!opt && !shap) ? attach(10, train, 135) : shap;
  const best = !sim && opt ? opt : attach(9, explain ?? train, 500);
  if(train.seq && best!==opt) Object.assign(best,{seq:true,model:0,surrogate:-1,population:sequenceDefaults.population,generations:sequenceDefaults.generations});
  const verify = attach(1, best, 865);
  attach(4, verify, 1230);
  attach(2, verify, 1230, 270);
  searchId = sel = verify.id;
  canvas();
  render();
  const rect = extent([explain, best, verify, ...children(g, verify.id)].filter(Boolean).map(box));
  z = Math.min(1.15, (board.clientWidth - 130) / rect.w, (board.clientHeight - 215) / rect.h);
  X = (board.clientWidth + 62 - z * rect.w) / 2 - rect.x * z;
  Y = (board.clientHeight - z * rect.h) * 0.6 - rect.y * z;
  view();
  showMode("search");
  msg("已连接训练 #" + (train.id + 1) + "。点击「仿真验证」即可按顺序完成缺少的步骤。");
};
for (const [field, key] of [
  ["population","population"], ["generations","generations"], ["surrogate","surrogate"],
  ["engineModel", "model"],
  ["topK", "top"],
  ["span", "span"],
  ["budget", "budget"],
]) {
  $(field).onchange = (e) => {
    const n = key === "model" ? searchNodes.shap || searchNodes.opt : searchNodes.opt;
    if (!n) return;
    const value = +e.target.value;
    try {
      if(n.seq) checkSequence({...n,[key]:value});
      validateSettings({ ...n, [key]: value });
      save();
      n[key] = value;
      refresh();
    } catch (err) {
      toast(err.message);
      syncSearch();
    }
  };
}
for (const [button, key] of [
  ["explain", "shap"],
  ["optimize", "opt"],
  ["verify", "sim"],
]) {
  $(button).onclick = () => {
    const n = searchNodes[key];
    if (!n) return toast("请先添加验证分支");
    showMode("search");
    run([n.id]);
  };
}

function syncPanel() {
  const current = get(sel),
    src = root(g, sel);
  if (src?.t === 0) sourceId = src.id;
  if (get(sourceId)?.t !== 0) sourceId = g.n.find((n) => n.t === 0)?.id;
  const systems = g.n.filter((n) => n.t === 0);
  $("systems").replaceChildren(
    ...systems.map((n) => new Option(tag(n) + " · " + n.r.toFixed(3) + " mm", n.id)),
  );
  $("systems").value = sourceId ?? "";
  const scans = children(g, sourceId).filter((n) => n.t === 3);
  let branch = src?.t === 0 ? ancestors(g, sel).find((n) => n.t === 3) : null;
  scanId = branch?.id ?? scans.find((n) => n.id === scanId)?.id ?? scans[0]?.id;
  $("scanList").replaceChildren(...scans.map((n) => new Option("扫描 #" + (n.id + 1), n.id)));
  $("scanList").value = scanId;
  $("scanList").hidden = scans.length < 2;
  $("fork").disabled = sourceId == null;
  const target = get(scanId);
  for (let [field, key] of [
    ["low", "lower"],
    ["high", "upper"],
    ["points", "points"],
  ]) {
    let control = $(field);
    control.value = target?.[key] ?? "";
    control.disabled = !target || !!job;
  }
  $("validatePeak").disabled = !target || !!job;
  $("validatePeak").textContent =
    target && children(g, target.id).length ? "定位峰值验证" : "添加峰值验证分支";
  $("scan").disabled = !target || !!job;
  syncModels();
  syncSearch();
  $("all").disabled = !!job;
  if (!job)
    $("run").innerHTML =
      I("play") +
      (sel === -1 ? "运行选区" : current?.t === 0 ? "运行分支" : current ? "运行节点" : "运行全部");
  persist();
}
function addValidation() {
  const scan = get(scanId);
  if (!scan || !parent(g, scan.id)) return toast("请连接光学系统和扫描节点");
  const existing = children(g, scan.id).find((n) => n.t === 1);
  if (existing) {
    canvas();
    focus(existing);
    return;
  }
  save();
  const y = Math.max(...g.n.map((n) => n.y + box(n).h)) + 130;
  const sim = { t: 1, id: uid++, x: scan.x + box(scan).w + 110, y };
  const spot = { t: 2, id: uid++, x: sim.x + 385, y };
  const efficiency = { t: 4, id: uid++, x: spot.x, y: y + 300 };
  g.n.push(sim, spot, efficiency);
  g.e.push([scan.id, sim.id], [sim.id, spot.id], [sim.id, efficiency.id]);
  sel = sim.id;
  canvas();
  render();
  fit();
  msg("已添加峰值验证分支。运行 " + name(sim) + " 将先扫描，再用采样峰值对应的半径仿真。原系统保持不变。");
}
$("validatePeak").onclick = addValidation;
function cloneBranch(id) {
  let a = subtree(g, id).map((i) => box(get(i)));
  let dy =
    Math.max(...g.n.map((n) => n.y + box(n).h + (n.t === 0 ? 120 : 0))) +
    125 -
    Math.min(...a.map((n) => n.y));
  save();
  sel = fork(g, id, () => uid++, dy);
  canvas();
  render();
  let r = extent(subtree(g, sel).map((i) => box(get(i))));
  z = Math.min(1, (board.clientWidth - 105) / (r.w + 30), (board.clientHeight - 80) / (r.h + 135));
  X = (board.clientWidth + 70 - r.w * z) / 2 - r.x * z;
  Y = (board.clientHeight - r.h * z) / 2 - r.y * z;
  view();
  toast("已复制分支 · " + tag(get(sel)));
}
$("fork").onclick = () => cloneBranch(sourceId);
$("systems").onchange = (e) => {
  canvas();
  focus(get(+e.target.value));
};
$("scanList").onchange = (e) => {
  canvas();
  focus(get(+e.target.value));
};
for (let [field, key] of [
  ["low", "lower"],
  ["high", "upper"],
  ["points", "points"],
]) {
  $(field).onchange = (e) => {
    const n = get(scanId);
    if (!n) return;
    let data = { ...n, [key]: +e.target.value };
    try {
      checkScan(data);
      save();
      n[key] = data[key];
      refresh();
    } catch (err) {
      toast(err.message);
      e.target.value = n[key];
    }
  };
}
function reference(d) {
  const system = root(g, d.nodeId);
  if (!system || system.r !== d.radius) return;
  return children(g, system.id)
    .filter((p) => p.t === 1)
    .map((p) => read(g, p.id, outputs))
    .find((x) => x?.radius === d.radius)?.eff;
}
function graphic(n) {
  if (n.t === 6)
    return (
      '<div style="white-space:pre-wrap;overflow-wrap:anywhere;text-align:left;min-height:68px">' +
      esc(n.note || "双击编辑备注") +
      "</div>"
    );
  if (!sample) return empty("等待连接光学引擎");
  if (n.t === 0) return lens(sample.project, n.r);
  if (active(n)) return empty(titles[job.kind] + " · 计算中");
  const d = read(g, n.id, outputs);
  if (!(n.t === 5 && n.builtin) && root(g, n.id)?.t !== 0) return empty("未连接 · 请拖入上游输出");
  if (!d && outputs.has([2, 4].includes(n.t) ? parent(g, n.id)?.id : n.id))
    return empty("输入已改变 · 请重新运行");
  if (!d)
    return empty(
      [
        "",
        "运行仿真后显示光路",
        "运行仿真后显示点列",
        "点击右侧「扫描 L2」",
        "等待光学仿真",
        n.builtin ? "内置数据集 · 点击运行" : "等待上游数据集",
        "",
        n.count + " 条样本 · 拉丁超立方采样",
        "等待训练模型",
        "等待上游模型 · 最大化耦合效率",
        "设计变量 · 全局贡献排名",
      ][n.t],
    );

  if (n.t === 9) return searchPlot(d);
  if (n.t === 10) return shapPlot(d);
  if (n.t === 1) return rays(d.ray);
  if (n.t === 4 && d.optimizationId)
    return bars(
      [
        ["原始", d.baseline, percentText(d.baseline)],
        ["候选", d.expected, percentText(d.expected)],
        ["仿真验证", d.eff, percentText(d.eff)],
      ],
      "耦合效率 · " + (d.trace || "独立验证"),
    );
  if (n.t === 2) return spots(d.spot);
  if (n.t === 3) return scanPlot(d);
  if (n.t === 4)
    return bars(
      [
        ["耦合效率", d.eff, percentText(d.eff)],
        ["总耦合效率", d.total, percentText(d.total)],
      ],
      "L2 = " + d.radius.toFixed(3) + " mm" + (d.trace ? " · " + d.trace : ""),
    );
  if (n.t === 7) return datasetPlot(d);
  if (n.t === 8) {
    const rows = d.estimates.map((e, i) => [
      d.seq ? e.name??"BiLSTM" : i ? "XGBoost" : "随机森林",
      e.value ?? 0,
      e.error ? "不可用" : percentText(e.value),
    ]);
    if (d.seq && d.estimates.length===1) {
      const system = root(g, n.id);
      const matches = g.n.filter(p => p.t === 8 && !p.seq && root(g, p.id) === system)
        .map(p => read(g, p.id, outputs)).filter(p => p?.radius === d.radius);
      if (matches.length === 1) {
        matches[0].estimates.forEach((e,i) => {
          if (!e.error) rows.push([i ? "XGBoost" : "随机森林", e.value, percentText(e.value)]);
        });
      }
    }
    const eff = reference(d);
    if (eff != null) rows.push([d.seq?"普通仿真":"仿真对照", eff, percentText(eff)]);
    return bars(
      rows,
      "耦合效率 · L2 " +
        d.radius.toFixed(3) +
        " mm" +
        (d.estimates.some((e) => e.domain === false) ? " · 超域" : ""),
    );
  }
  if (n.t===5 && d.comparison)
    return bars(Object.entries(d.comparison).map(([key,item])=>[key,item.test.r2,item.test.r2.toFixed(4)]),
      "同一测试集 R² · "+d.samples+" 条序列");
  if (n.t === 5 && d.seq)
    return bars(
      [
        ["测试 R²", d.scores[0], d.scores[0].toFixed(4)],
        ["MAE", d.metrics.mae, d.metrics.mae.toFixed(4)],
      ],
      d.samples + " 条序列 · " + (d.scores[0] <= 0 ? "未优于均值基准" : "最多 " + d.epochs + " 轮"),
    );
  if (n.t === 5)
    return bars(
      d.scores.map((v, i) => [
        (i ? "XGB" : "RF") + " · " + (d.targets[i] === "coupling_loss_db" ? "损耗" : "效率"),
        v,
        v.toFixed(4),
      ]),
      "测试集 R² · " + (d.builtin ? "内置 " : "") + d.samples + " 条样本",
    );
}
function statusLights() {
  for (let n of g.n) {
    let card = el(n.id),
      lamp = card.querySelector(".head .dot"),
      d = read(g, n.id, outputs);
    card.dataset.source = tag(n);
    card.querySelector(".head").title = ancestors(g, n.id).map(name).join(" → ");
    let ready = n.t === 0 ? !!sample : !!d;
    lamp.style.background = active(n) ? "#2563eb" : ready ? "#30b862" : "#ccc";
    lamp.title = active(n) ? "运行中" : ready ? "就绪" : "未计算或已过期";
    card.classList.toggle("busy", !!active(n));
  }
}
const head = (n) =>
    '<div class="head">' +
    I(sym[n.t]) +
    '<span class="grow">' +
    name(n) +
    '</span><span class="dot"></span>' +
    B("ellipsis", "节点菜单", 'data-a="menu"') +
    "</div>",
  body = (n) => '<div class="graphic">' + graphic(n) + "</div>";

const normalWidth = (n) => (n.t === 0 ? 330 : 274);
function handles(n) {
  return ["nw", "ne", "sw", "se"]
    .map(
      (c) =>
        '<button class="grip ' +
        c +
        '" data-corner="' +
        c +
        '" title="拖动缩放 · 双击恢复默认尺寸"></button>',
    )
    .join("");
}
function resetSize(n) {
  if (n.width || n.factor) {
    save();
    delete n.factor;
    delete n.width;
    render();
  }
}
let shown;
function preview(n) {
  shown = n;
  $("chartTitle").textContent = name(n);
  $("largeChart").innerHTML = graphic(n).replaceAll("glass" + n.id, "largeLens");
  $("viewer").showModal();
}
$("closeView").onclick = () => $("viewer").close();
$("viewer").onclick = (e) => {
  if (e.target === $("viewer")) $("viewer").close();
};
$("imageCopy").onclick = () => exportChart(shown, true);
$("imageSave").onclick = () => exportChart(shown, false);
async function png(n) {
  const root = el(n.id).querySelector(".graphic"),
    src = root.querySelector("svg"),
    v = src.viewBox.baseVal;
  const w = Math.max(1800, Math.ceil((n.width || normalWidth(n)) * 2)),
    h = Math.round((w * v.height) / v.width),
    pad = Math.round(w * 0.04);
  const label =
    root.textContent &&
    [...root.childNodes]
      .filter((i) => i.nodeType === 3)
      .map((i) => i.textContent)
      .join("")
      .trim();
  const svgCopy = src.cloneNode(true);
  svgCopy.setAttribute("width", w);
  svgCopy.setAttribute("height", h);
  svgCopy.style.fontFamily = "Segoe UI, Microsoft YaHei, sans-serif";
  let image = new Image();
  image.src =
    "data:image/svg+xml;charset=utf-8," + encodeURIComponent(new XMLSerializer().serializeToString(svgCopy));
  await image.decode();
  let canvas = document.createElement("canvas");
  canvas.width = w + 2 * pad;
  canvas.height = h + pad * (label ? 3.5 : 2);
  let ctx = canvas.getContext("2d");
  ctx.fillStyle = "white";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, pad, pad, w, h);
  if (label) {
    ctx.fillStyle = "#222";
    ctx.font = Math.round(w * 0.045) + 'px "Segoe UI","Microsoft YaHei",sans-serif';
    ctx.textAlign = "center";
    ctx.fillText(label, canvas.width / 2, h + 2.3 * pad);
  }
  return new Promise((ok, no) => canvas.toBlob((b) => (b ? ok(b) : no(Error("PNG"))), "image/png"));
}
async function exportChart(n, copy) {
  try {
    const blob = await png(n);
    if (copy) {
      try {
        await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
        toast("已复制图片，可以直接粘贴");
        return;
      } catch {
        toast("浏览器未允许复制，请使用下载 PNG");
        return;
      }
    }
    let a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = types[n.t] + "-" + (n.id + 1) + ".png";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
    toast("已导出 PNG");
  } catch (e) {
    console.error(e);
    toast("图片导出失败，请重试");
  }
}

let many = [],
  groupNo = 0;
const chosen = () => (sel === -1 ? many : sel == null ? [] : [sel]);
const expandGroup = (id) =>
  get(id)?.group ? g.n.filter((n) => n.group === get(id).group).map((n) => n.id) : [id];
function choose(ids) {
  many = [...new Set(ids)].filter((id) => get(id));
  sel = many.length > 1 ? -1 : (many[0] ?? null);
  render();
}
function extent(a) {
  let x = Math.min(...a.map((p) => p.x)),
    y = Math.min(...a.map((p) => p.y));
  return { x, y, w: Math.max(...a.map((p) => p.x + p.w)) - x, h: Math.max(...a.map((p) => p.y + p.h)) - y };
}
function position(r, p = 0) {
  return (
    "left:" +
    (r.x - p) +
    "px;top:" +
    (r.y - p) +
    "px;width:" +
    (r.w + p * 2) +
    "px;height:" +
    (r.h + p * 2) +
    "px"
  );
}
function groups() {
  let m = new Map();
  for (let n of g.n)
    if (n.group) {
      if (!m.has(n.group)) m.set(n.group, []);
      m.get(n.group).push(box(n));
    }
  return [...m].filter(([, a]) => a.length > 1);
}
function overlay() {
  $("groupframes").innerHTML = groups()
    .map(
      ([k, a]) =>
        '<div class="groupframe" style="' +
        position(extent(a), 15) +
        '"><span data-group="' +
        k +
        '">分组 ' +
        k +
        "</span></div>",
    )
    .join("");
  let frame = $("selection"),
    bar = $("batch");
  frame.hidden = bar.hidden = sel !== -1;
  if (sel !== -1) return;
  let a = many.map((id) => box(get(id))),
    r = extent(a);
  frame.style.cssText = position(r, 10 / z);
  if (!frame.children.length)
    frame.innerHTML = ["nw", "ne", "sw", "se"]
      .map((c) => '<button title="等比缩放选区" data-bulk="' + c + '" class="grip ' + c + '"></button>')
      .join("");
  for (let h of frame.children) h.style.transform = "scale(" + 1 / z + ")";
  let grouped = a.every((n) => n.group && n.group === a[0].group);
  let key = many.join(",") + "-" + a.map((n) => n.group).join(",");
  if (bar.dataset.key !== key) {
    bar.dataset.key = key;
    bar.innerHTML =
      '<span data-move="1" title="拖动选区">' +
      a.length +
      " 个节点</span>" +
      [
        ["align-horizontal-justify-start", "对齐", "align", "对齐与等间距分布"],
        ...(!grouped ? [["group", "组合", "group", "Ctrl+G"]] : []),
        ...(a.some((n) => n.group) ? [["ungroup", "取消组合", "ungroup", "Ctrl+Shift+G"]] : []),
        ["copy", "复制图片", "copy", "Ctrl+C"],
        ["download", "导出 PNG", "png", "Ctrl+Shift+E"],
      ]
        .map(
          ([i, t, k, h]) =>
            '<button data-task="' +
            k +
            '" title="' +
            t +
            " · " +
            h +
            '" class="' +
            (k === "png" ? "black" : "") +
            '">' +
            I(i) +
            '<b style="font-weight:500">' +
            t +
            "</b></button>",
        )
        .join("");
  }
  let left = X + (r.x + r.w / 2) * z - bar.offsetWidth / 2,
    top = Y + r.y * z - 69;
  bar.style.left = clamp(left, 5, board.clientWidth - bar.offsetWidth - 5) + "px";
  bar.style.top = clamp(top < 5 ? Y + (r.y + r.h) * z + 20 : top, 6, board.clientHeight - 56) + "px";
}
function bulk(task) {
  if (sel !== -1) return;
  if (task === "png" || task === "copy") return exportSet(task === "copy");
  save();
  if (task === "delete") {
    g.n = g.n.filter((n) => !many.includes(n.id));
    g.e = g.e.filter((e) => !e.some((id) => many.includes(id)));
    choose([]);
    return;
  }
  let k = task === "group" ? ++groupNo : 0;
  for (let id of many) {
    if (task === "group") get(id).group = k;
    else delete get(id).group;
  }
  render();
  toast(task === "group" ? "已组合 · 点击任一成员即可选择整组" : "已取消组合");
}
$("batch").onclick = (e) => {
  let b = e.target.closest("[data-task]");
  if (b) {
    if (b.dataset.task === "align") layoutMenu(b);
    else bulk(b.dataset.task);
  }
};

const layouts = [
  ["left", "左对齐", "align-horizontal-justify-start", "x", 0],
  ["centerX", "水平居中", "align-horizontal-justify-center", "x", 0.5],
  ["right", "右对齐", "align-horizontal-justify-end", "x", 1],
  ["top", "顶部对齐", "align-vertical-justify-start", "y", 0],
  ["centerY", "垂直居中", "align-vertical-justify-center", "y", 0.5],
  ["bottom", "底部对齐", "align-vertical-justify-end", "y", 1],
  ["spaceX", "水平等间距分布", "align-horizontal-space-between", "x"],
  ["spaceY", "垂直等间距分布", "align-vertical-space-between", "y"],
];
function layoutItems() {
  let nodes = many.map((id) => box(get(id))),
    sets = new Map();
  for (let n of nodes) {
    let key = n.group ? "g" + n.group : "n" + n.id;
    if (!sets.has(key)) sets.set(key, []);
    sets.get(key).push(n);
  }
  let parts = sets.size === 1 ? nodes.map((n) => [n]) : [...sets.values()];
  return parts.map((members) => ({ ...extent(members), members }));
}
function layoutMenu(btn) {
  let m = $("menu"),
    b = btn.getBoundingClientRect(),
    items = layoutItems();
  m.classList.add("layout");
  m.replaceChildren();
  for (let [idx, [key, name, icon]] of layouts.entries()) {
    if (idx === 0 || idx === 6) {
      let heading = document.createElement("small");
      heading.textContent =
        idx === 0 ? "对齐选区" : items.length < 3 ? "分布 · 至少选择 3 个对象" : "等间距分布";
      m.append(heading);
    }
    let button = document.createElement("button");
    button.dataset.layout = key;
    button.innerHTML = I(icon) + name;
    button.disabled = idx >= 6 && items.length < 3;
    button.onclick = () => {
      m.hidden = true;
      applyLayout(key);
    };
    m.append(button);
  }
  m.hidden = false;
  m.style.left = clamp(b.left - 6, 6, innerWidth - m.offsetWidth - 6) + "px";
  m.style.top =
    clamp(
      b.bottom + 8 + m.offsetHeight < innerHeight ? b.bottom + 8 : b.top - 8 - m.offsetHeight,
      6,
      innerHeight - m.offsetHeight - 6,
    ) + "px";
}
function applyLayout(key) {
  if (sel !== -1) return;
  let [, name, , axis, f] = layouts.find((a) => a[0] === key),
    dim = axis === "x" ? "w" : "h",
    items = layoutItems(),
    r = extent(items);
  if (f === undefined && items.length < 3) return;
  save();
  let move = (item, pos) => {
    for (let n of item.members) get(n.id)[axis] = n[axis] + pos - item[axis];
  };
  if (f !== undefined) {
    for (let item of items) move(item, r[axis] + (r[dim] - item[dim]) * f);
  } else {
    items.sort((a, b) => a[axis] - b[axis] || a[axis === "x" ? "y" : "x"] - b[axis === "x" ? "y" : "x"]);
    let gap = (r[dim] - items.reduce((sum, item) => sum + item[dim], 0)) / (items.length - 1);
    if (gap < 0) gap = 32;
    let pos = r[axis];
    for (let item of items) {
      move(item, pos);
      pos += item[dim] + gap;
    }
  }
  render();
  let rect = extent(many.map((id) => box(get(id))));
  if (
    rect.x * z + X < 0 ||
    rect.y * z + Y < 0 ||
    (rect.x + rect.w) * z + X > board.clientWidth ||
    (rect.y + rect.h) * z + Y > board.clientHeight
  )
    fit();
  toast("已" + name);
}
function clearGuides() {
  $("guides").replaceChildren();
}
function magnetic(d, dx, dy, alt) {
  clearGuides();
  if (alt || d.corner) return [dx, dy];
  let base = d.rect || { ...box(d.n), x: d.ox, y: d.oy };
  if (!d.targets) {
    let ids = new Set(d.multi ? d.multi.map((p) => p.id) : [d.n.id]);
    d.targets = g.n.filter((n) => !ids.has(n.id)).map(box);
    for (let [, members] of groups())
      if (members.every((p) => !ids.has(p.id))) d.targets.push(extent(members));
  }
  let r = { ...base, x: base.x + dx, y: base.y + dy },
    matches = [];
  for (let axis of ["x", "y"]) {
    let dim = axis === "x" ? "w" : "h",
      best = null;
    for (let t of d.targets) {
      for (let [a, b] of [
        [0, 0],
        [1, 1],
        [0.5, 0.5],
        [0, 1],
        [1, 0],
      ]) {
        let at = t[axis] + b * t[dim],
          diff = at - (r[axis] + a * r[dim]);
        if (Math.abs(diff) * z <= 6 && (!best || Math.abs(diff) < Math.abs(best.diff)))
          best = { axis, t, at, diff, b };
      }
    }
    if (best) {
      r[axis] += best.diff;
      matches.push(best);
    }
  }
  let html = "";
  for (let { axis, at, b } of matches) {
    let vertical = axis === "x",
      other = vertical ? "y" : "x",
      size = vertical ? "h" : "w",
      dim = vertical ? "w" : "h";
    let aligned = d.targets.filter((t) =>
      (b === 0.5 ? [0.5] : [0, 1]).some((k) => Math.abs(t[axis] + k * t[dim] - at) < 0.01),
    );
    let all = [r, ...aligned],
      lo = Math.min(...all.map((t) => t[other])) - 9 / z,
      hi = Math.max(...all.map((t) => t[other] + t[size])) + 9 / z;
    let x = vertical ? at : lo,
      y = vertical ? lo : at,
      x2 = vertical ? at : hi,
      y2 = vertical ? hi : at;
    html +=
      '<line x1="' +
      x +
      '" y1="' +
      y +
      '" x2="' +
      x2 +
      '" y2="' +
      y2 +
      '" ' +
      (b === 0.5 ? 'stroke-dasharray="5 3"' : "") +
      '/><circle cx="' +
      x +
      '" cy="' +
      y +
      '" r="' +
      3 / z +
      '"/><circle cx="' +
      x2 +
      '" cy="' +
      y2 +
      '" r="' +
      3 / z +
      '"/>';
  }
  $("guides").innerHTML = html;
  return [r.x - base.x, r.y - base.y];
}
function beginMulti(e, corner) {
  let a = many.map((id) => box(get(id)));
  drag = { multi: a, rect: extent(a), corner, x: e.clientX, y: e.clientY };
  e.preventDefault();
}
function transformSet(d, dx, dy) {
  if (!d.moved) save();
  let r = d.rect,
    k = 1,
    ax = 0,
    ay = 0;
  if (d.corner) {
    let left = d.corner.endsWith("w"),
      up = d.corner.startsWith("n");
    ax = r.x + (left ? r.w : 0);
    ay = r.y + (up ? r.h : 0);
    k = 1 + ((left ? -dx : dx) * r.w + (up ? -dy : dy) * r.h) / (r.w * r.w + r.h * r.h);
    k = clamp(
      k,
      Math.max(...d.multi.map((p) => 0.42 / (p.factor || 1))),
      Math.min(...d.multi.map((p) => 5 / (p.factor || 1))),
    );
    dx = dy = 0;
  }
  for (let p of d.multi) {
    let n = get(p.id);
    n.x = ax + (p.x - ax) * k + dx;
    n.y = ay + (p.y - ay) * k + dy;
    n.factor = (p.factor || 1) * k;
    Object.assign(el(n.id).style, {
      left: n.x + "px",
      top: n.y + "px",
      transform: "scale(" + n.factor + ")",
    });
  }
  d.moved = true;
  lines();
  view();
}
function mark(d, e) {
  let p = point(e),
    r = {
      x: Math.min(d.p.x, p.x),
      y: Math.min(d.p.y, p.y),
      w: Math.abs(d.p.x - p.x),
      h: Math.abs(d.p.y - p.y),
    };
  $("marquee").hidden = false;
  $("marquee").style.cssText = position(r);
  let ids = g.n
    .map(box)
    .filter((n) => n.x < r.x + r.w && n.x + n.w > r.x && n.y < r.y + r.h && n.y + n.h > r.y)
    .flatMap((n) => expandGroup(n.id));
  d.ids = [...new Set([...d.before, ...ids])];
  d.moved = true;
  for (let n of g.n) el(n.id).classList.toggle("picked", d.ids.includes(n.id));
}

async function exportSet(copy) {
  let ids = many.slice(),
    a = ids.map((i) => box(get(i))),
    r = extent(a);
  let curves = [];
  g.e.forEach(([from, to], i) => {
    if (!ids.includes(from) || !ids.includes(to)) return;
    let edge = $("edges").querySelector('[data-edge="' + i + '"]'),
      b = edge.getBBox();
    curves.push({ x: b.x, y: b.y, w: b.width, h: b.height });
  });
  r = extent([...a, ...curves]);
  let margin = 28,
    w = r.w + margin * 2,
    h = r.h + margin * 2,
    scale = Math.min(3, 8000 / w, 8000 / h, Math.sqrt(28000000 / (w * h)));
  let out = document.createElement("canvas");
  out.width = Math.ceil(w * scale);
  out.height = Math.ceil(h * scale);
  let c = out.getContext("2d");
  c.scale(scale, scale);
  c.fillStyle = "#fff";
  c.fillRect(0, 0, w, h);
  c.translate(margin - r.x, margin - r.y);
  try {
    for (let [i, [from, to]] of g.e.entries()) {
      if (!ids.includes(from) || !ids.includes(to)) continue;
      let d = $("edges")
        .querySelector('[data-edge="' + i + '"]')
        .getAttribute("d");
      c.strokeStyle = "#777";
      c.lineWidth = 1.6;
      c.stroke(new Path2D(d));
    }
    let cards = a.map((n) => {
      let root = el(n.id),
        v = root.querySelector(".graphic svg"),
        factor = n.factor || 1;
      let card = { n, factor, width: root.offsetWidth, height: root.offsetHeight };
      if (v) {
        let svg = v.cloneNode(true),
          w = svg.viewBox.baseVal.width,
          h = svg.viewBox.baseVal.height;
        svg.setAttribute("width", Math.ceil((card.width - 30) * factor * scale));
        svg.setAttribute("height", Math.ceil(((card.width - 30) * factor * scale * h) / w));
        svg.style.fontFamily = "Segoe UI,Microsoft YaHei,sans-serif";
        card.img = new Image();
        card.img.src =
          "data:image/svg+xml;charset=utf-8," +
          encodeURIComponent(new XMLSerializer().serializeToString(svg));
        card.ratio = h / w;
        card.label = [...v.parentElement.childNodes]
          .filter((t) => t.nodeType === 3)
          .map((t) => t.textContent)
          .join("")
          .trim();
      }
      return card;
    });
    await Promise.all(cards.filter((t) => t.img).map((t) => t.img.decode()));
    for (let { n, img, factor, width, height, ratio, label } of cards) {
      c.save();
      c.translate(n.x, n.y);
      c.scale(factor, factor);
      c.beginPath();
      c.roundRect(0, 0, width, height, 13);
      c.fillStyle = "white";
      c.fill();
      c.strokeStyle = "#bbb";
      c.lineWidth = 1;
      c.stroke();
      c.clip();
      c.fillStyle = "#191919";
      c.font = '600 17px "Microsoft YaHei",sans-serif';
      c.fillText(name(n), 17, 30);
      c.fillStyle = "#eee";
      c.fillRect(1, 46, width - 2, 1);
      c.fillStyle = "#222";
      c.font = '16px "Microsoft YaHei",sans-serif';
      if (img) {
        let size = width - 30;
        c.drawImage(img, 15, 59, size, size * ratio);
        if (label) {
          c.textAlign = "center";
          c.fillText(label, width / 2, height - 19);
        }
      } else {
        let line = "",
          y = 76;
        for (let ch of (n.note || "双击编辑备注") + "\n") {
          if (ch === "\n" || c.measureText(line + ch).width > width - 30) {
            c.fillText(line, 15, y);
            line = "";
            y += 21;
          }
          if (ch !== "\n") line += ch;
        }
      }
      c.restore();
    }
    let blob = await new Promise((ok, no) => out.toBlob((b) => (b ? ok(b) : no(Error("png"))), "image/png"));
    if (copy) {
      try {
        await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
        toast("已将 " + a.length + " 个节点复制为一张图片");
      } catch {
        toast("浏览器未允许复制，请使用导出 PNG");
      }
      return;
    }
    let link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = "光学画布-" + a.length + "个节点.png";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    toast("已导出 " + a.length + " 个节点 · " + out.width + " × " + out.height);
  } catch (err) {
    console.error(err);
    toast("导出失败，请缩小选区重试");
  }
}
function render() {
  if ($("menu").classList.contains("layout")) $("menu").hidden = true;
  $("nodes").innerHTML = g.n
    .map(
      (n) =>
        '<article id="n' +
        n.id +
        '" data-id="' +
        n.id +
        '" class="' +
        (sel === n.id ? "sel " : sel === -1 && many.includes(n.id) ? "picked " : "") +
        (active(n) ? "busy" : "") +
        '" style="transform:scale(' +
        (n.factor || 1) +
        ");left:" +
        n.x +
        "px;top:" +
        n.y +
        "px;width:" +
        (n.width || normalWidth(n)) +
        'px">' +
        head(n) +
        body(n) +
        handles(n) +
        ([1, 2, 3, 4, 5, 7, 8, 9, 10].includes(n.t)
          ? '<button class="port in" title="输入 · 拖回上游输出"></button>'
          : "") +
        ([0, 1, 3, 5, 7, 9, 10].includes(n.t)
          ? '<button class="port out" title="输出 · 拖到下游节点"></button>'
          : "") +
        (sel === n.id
          ? '<div class="tools">' +
            [
              ...(n.t === 6 ? [] : [["play", "运行", "run"]]),
              ["copy", "复制节点", "copy"],
              ...(n.t === 6
                ? []
                : [
                    ["expand", "放大查看", "preview"],
                    ["copy-plus", "复制图片 Ctrl+C", "photo"],
                    ["download", "下载 PNG", "download"],
                  ]),
              ["trash-2", "删除", "delete"],
              ["ellipsis", "更多", "menu"],
            ]
              .map(([i, t, a]) => B(i, t, 'data-a="' + a + '"'))
              .join("") +
            "</div>" +
            (n.t === 0
              ? '<div class="pop"><div class="row"><span class="grow">L2 曲率半径</span><input type="number" id="radius" min="3.5" max="5" step=".001" value="' +
                n.r.toFixed(3) +
                '">mm</div><input id="slider" type="range" min="3.5" max="5" step=".001" value="' +
                n.r +
                '"></div>'
              : "")
          : "") +
        "</article>",
    )
    .join("");
  if ($("slider")) {
    const system = get(sel);
    let s = $("slider"),
      r = $("radius");
    s.onpointerdown = () => save();
    s.onkeydown = () => save();
    s.oninput = () => {
      system.r = +s.value;
      r.value = system.r.toFixed(3);
      graphs();
      lines();
      view();
    };
    r.onchange = () => {
      save();
      system.r = +clamp(+r.value, 3.5, 5).toFixed(3);
      s.value = system.r;
      r.value = system.r.toFixed(3);
      graphs();
      lines();
      view();
    };
  }
  graphs();
  lines();
  view();
  $("undo").disabled = !u.length;
  $("redo").disabled = !v.length;
}
function graphs() {
  syncPanel();
  statusLights();
  g.n.forEach((n) => (el(n.id).querySelector(".graphic").innerHTML = graphic(n)));
  if (!$("desk").hidden)
    $("grid").innerHTML = g.n
      .map((n) => '<div data-id="' + n.id + '">' + head(n) + body(n) + "</div>")
      .join("");
}
function save() {
  u.push(JSON.stringify(g));
  if (u.length > 80) u.shift();
  v = [];
  $("undo").disabled = false;
  $("redo").disabled = true;
}
function historyStep(a, b) {
  if (!a.length) return;
  b.push(JSON.stringify(g));
  g = JSON.parse(a.pop());
  sel = null;
  render();
}
function box(n) {
  let e = el(n.id);
  return { ...n, w: e.offsetWidth * (n.factor || 1), h: e.offsetHeight * (n.factor || 1) };
}
function bounds() {
  let a = g.n.map(box);
  if (!a.length) return [0, 0, 1200, 800];
  return [
    Math.min(...a.map((n) => n.x)),
    Math.min(...a.map((n) => n.y - 65)),
    Math.max(...a.map((n) => n.x + n.w)),
    Math.max(...a.map((n) => n.y + n.h + (n.t === 0 ? 120 : 0))),
  ];
}
function lines() {
  let ss = "";
  function wire(a, b, idx) {
    let p = box(get(a)),
      q = b.id != null ? box(b) : b,
      x = p.x + p.w,
      y = p.y + p.h / 2,
      h = q.y + (q.h || 0) / 2,
      d = Math.max(58, Math.abs(q.x - x) * 0.45),
      s = "M" + x + " " + y + " C" + (x + d) + " " + y + " " + (q.x - d) + " " + h + " " + q.x + " " + h;
    if (
      ((q.t === 7 && p.t === 0) || ([9, 10].includes(q.t) && p.t === 5)) &&
      q.x < x &&
      q.y > p.y + p.h + 140
    ) {
      const middle = q.y - 45;
      s =
        "M" +
        x +
        " " +
        y +
        " Q" +
        (x + 42) +
        " " +
        y +
        " " +
        (x + 42) +
        " " +
        (y + 42) +
        " V" +
        (middle - 20) +
        " Q" +
        (x + 42) +
        " " +
        middle +
        " " +
        (x + 22) +
        " " +
        middle +
        " H" +
        (q.x - 12) +
        " Q" +
        (q.x - 32) +
        " " +
        middle +
        " " +
        (q.x - 32) +
        " " +
        (middle + 20) +
        " V" +
        (h - 24) +
        " Q" +
        (q.x - 32) +
        " " +
        h +
        " " +
        q.x +
        " " +
        h;
    }
    ss += path(s, idx == null ? "#356aff" : "#777", 1.6);
    if (idx != null) {
      ss +=
        '<path d="' +
        s +
        '" stroke="transparent" stroke-width="14" fill="none" data-edge="' +
        idx +
        '" style="cursor:pointer"><title>双击断开连线</title></path>';
      if (active(q))
        ss +=
          '<circle r="4" fill="#2059ff" style="filter:drop-shadow(0 0 4px #306aff)"><animateMotion dur="2.4s" repeatCount="indefinite" path="' +
          s +
          '"/></circle>';
    }
  }
  g.e.forEach(([a, b], i) => wire(a, get(b), i));
  if (link?.reverse) {
    const q = box(get(link.id));
    ss += path("M" + link.pos.x + " " + link.pos.y + " L" + q.x + " " + (q.y + q.h / 2), "#356aff", 1.6);
  } else if (link) wire(link.id, link.pos);
  $("edges").innerHTML = ss;
}
let mini;
function view() {
  overlay();
  let b = $("board"),
    w = b.clientWidth,
    h = b.clientHeight;
  $("world").style.transform = "translate(" + X + "px," + Y + "px) scale(" + z + ")";
  b.style.backgroundSize = 18 * z + "px " + 18 * z + "px";
  b.style.backgroundPosition = X + "px " + Y + "px";
  $("percent").textContent = Math.round((z / base) * 100) + "%";
  let [l, t, r, d] = bounds();
  l = Math.min(l, -X / z);
  t = Math.min(t, -Y / z);
  r = Math.max(r, (w - X) / z);
  d = Math.max(d, (h - Y) / z);
  let m = Math.min(134 / (r - l), 82 / (d - t)),
    ox = 72 - ((r + l) * m) / 2,
    oy = 46 - ((d + t) * m) / 2;
  mini = { m, ox, oy };
  let rect = (x, y, w, h, c) =>
    '<rect rx="2" x="' +
    (x * m + ox) +
    '" y="' +
    (y * m + oy) +
    '" width="' +
    w * m +
    '" height="' +
    h * m +
    '" ' +
    c +
    "/>";
  $("map").innerHTML =
    g.n
      .map(box)
      .map((n) => rect(n.x, n.y, n.w, n.h, 'fill="#eee" stroke="' + (n.id === sel ? "#111" : "#bbb") + '"'))
      .join("") + rect(-X / z, -Y / z, w / z, h / z, 'fill="none" stroke="#aaa"');
}
let board = $("board");
function fit(all = true) {
  let w = board.clientWidth,
    h = board.clientHeight;
  base = Math.min(w / 1228, h / 872);
  let [l, t, r, b] = bounds();
  z = all && g.n.length ? Math.min((w - 98) / (r - l + 40), (h - 75) / (b - t + 30), 1.55) : base;
  X = all ? (w + 64 - z * (r + l)) / 2 : (w - 1228 * z) / 2;
  Y = all ? (h - 44 - z * (t + b)) / 2 : (h - 872 * z) / 2;
  view();
}
function zoom(q, x = board.clientWidth / 2, y = board.clientHeight / 2) {
  let a = clamp(z * q, base * 0.18, base * 4);
  X = x - ((x - X) * a) / z;
  Y = y - ((y - Y) * a) / z;
  z = a;
  view();
}
function point(e) {
  let p = board.getBoundingClientRect();
  return { x: (e.clientX - p.left - X) / z, y: (e.clientY - p.top - Y) / z };
}
function focus(n) {
  if (!n) return;
  sel = n.id;
  z = Math.min(
    Math.max(base, 1),
    (board.clientWidth - 120) / box(n).w,
    (board.clientHeight - 160) / box(n).h,
  );
  X = board.clientWidth / 2 - (n.x + box(n).w / 2) * z;
  Y = board.clientHeight / 2 - (n.y + box(n).h / 2) * z;
  render();
}
function toast(s) {
  ($("viewer").open ? $("viewer") : document.body).append($("toast"));
  $("toast").textContent = s;
  $("toast").hidden = false;
  clearTimeout(tid);
  tid = setTimeout(() => ($("toast").hidden = true), 2300);
}
function menu(e, items) {
  let m = $("menu");
  m.classList.remove("layout");
  m.replaceChildren();
  items.forEach(([name, fn]) => {
    let b = document.createElement("button");
    b.textContent = name;
    b.onclick = () => {
      m.hidden = true;
      fn();
    };
    m.append(b);
  });
  m.hidden = false;
  m.style.left = clamp(e.clientX, 6, innerWidth - m.offsetWidth - 8) + "px";
  m.style.top = clamp(e.clientY, 6, innerHeight - m.offsetHeight - 8) + "px";
}
document.addEventListener("pointerdown", (e) => {
  if (!e.target.closest("#menu")) $("menu").hidden = true;
});
function add(t, p, copy) {
  save();
  let n = {
    ...copy,
    t,
    x: p ? p.x : (board.clientWidth / 2 - X) / z - 130,
    y: p ? p.y : (board.clientHeight / 2 - Y) / z - 80,
    id: uid++,
  };
  delete n.group;
  if (t === 0 && !copy) n.r = sample?.project.surfaces[2].radius_mm ?? 4.088;
  if (t === 3 && !copy) Object.assign(n, defaults);
  if (t === 7 && !copy) Object.assign(n, dataDefaults);
  if ([9, 10].includes(t) && !copy) Object.assign(n, settings);
  g.n.push(n);
  const upstream = copy && parent(g, copy.id);
  if (upstream) g.e.push([upstream.id, n.id]);
  sel = n.id;
  render();
  if (t === 6 && !copy) edit(n);
}
function edit(n) {
  let s = prompt("输入备注", n.note || "");
  if (s != null) {
    save();
    n.note = s;
    render();
  }
}
function action(a, id, e) {
  let n = get(id);
  if (!n) return;
  if (a === "preview") preview(n);
  if (a === "photo" || a === "download") exportChart(n, a === "photo");
  if (a === "delete") {
    save();
    g.n = g.n.filter((i) => i !== n);
    g.e = g.e.filter((i) => !i.includes(id));
    sel = null;
    render();
  }
  if (a === "copy") add(n.t, { x: n.x + 45, y: n.y + 65 }, n);
  if (a === "run") run([id]);
  if (a === "menu")
    menu(e, [
      ...(n.t === 6
        ? []
        : [
            ["放大查看", () => preview(n)],
            ["复制图片", () => exportChart(n, true)],
            ["下载 PNG", () => exportChart(n, false)],
          ]),
      ["恢复默认尺寸", () => resetSize(n)],
      ["定位节点", () => focus(n)],
      ["复制节点", () => action("copy", id)],
      ...([0, 1, 3, 5, 7, 9, 10].includes(n.t) ? [["复制实验分支", () => cloneBranch(n.id)]] : []),
      [
        "断开全部连线",
        () => {
          save();
          g.e = g.e.filter((i) => !i.includes(id));
          render();
        },
      ],
      ["删除节点", () => action("delete", id)],
    ]);
}
function selectTool(i) {
  mode = i;
  board.classList.toggle("hand", !!i);
  [...$("rail").children].forEach((b, j) => b.classList.toggle("black", j === i));
}
$("rail").innerHTML = [
  ["mouse-pointer-2", "选择 / 框选 V · Shift 加选 · 空格平移"],
  ["hand", "平移 H"],
  ["plus", "添加节点"],
  ["workflow", "自动整理"],
  ["type", "添加备注"],
  ["layers", "节点列表"],
]
  .map((a) => B(...a))
  .join("");
selectTool(0);
[...$("rail").children].forEach(
  (b, i) =>
    (b.onclick = (e) => {
      if (i < 2) selectTool(i);
      if (i === 2)
        menu(
          e,
          types.map((s, t) => [s, () => add(t)]),
        );
      if (i === 3) arrange();
      if (i === 4) add(6);
      if (i === 5)
        menu(
          e,
          g.n.length
            ? g.n.map((n) => [types[n.t] + " · " + (n.id + 1), () => focus(n)])
            : [["添加光学系统", () => add(0)]],
        );
    }),
);
board.onwheel = (e) => {
  if (e.target.closest("#desk,#menu")) return;
  e.preventDefault();
  zoom(Math.exp(-e.deltaY * 0.0014), e.clientX, e.clientY - board.getBoundingClientRect().top);
};
board.onpointerdown = (e) => {
  if (e.button === 2) return;
  if (e.target.dataset.bulk || e.target.dataset.move) {
    beginMulti(e, e.target.dataset.bulk);
    return;
  }
  if (e.target.closest("#batch")) return;
  if (e.target.dataset.group) {
    choose(g.n.filter((n) => n.group === +e.target.dataset.group).map((n) => n.id));
    beginMulti(e);
    return;
  }
  if (e.target.closest(".panel,#desk,#map,.pop,.tools") || e.button === 2) return;
  let a = e.target.closest("article"),
    n = a && get(+a.dataset.id);
  if (n && !mode && !space && e.button === 0 && !e.target.closest("button,input,.pop")) {
    let ids = expandGroup(n.id);
    if (e.shiftKey || e.ctrlKey || e.metaKey) {
      let old = chosen();
      choose(old.includes(n.id) ? old.filter((i) => !ids.includes(i)) : [...old, ...ids]);
      return;
    }
    if (sel === -1 && many.includes(n.id)) {
      beginMulti(e);
      return;
    }
    if (ids.length > 1) {
      choose(ids);
      beginMulti(e);
      return;
    }
  }
  if (e.target.dataset.corner) {
    let corner = e.target.dataset.corner;
    drag = {
      n,
      x: e.clientX,
      y: e.clientY,
      ox: n.x,
      oy: n.y,
      corner,
      w: a.offsetWidth,
      h: a.offsetHeight,
      ratio: n.t === 6 ? 0 : (a.offsetHeight - 72) / (a.offsetWidth - 30),
    };
    if (sel !== n.id) {
      sel = n.id;
      render();
    }
    e.preventDefault();
    return;
  }
  if (e.target.closest(".port")) {
    link = { id: n.id, pos: point(e), reverse: e.target.classList.contains("in") };
    return;
  }
  if (e.target.closest("button")) return;
  let pan = space || mode || e.button === 1;
  if (!pan && !n && e.target.dataset.edge == null) {
    let before = e.shiftKey ? chosen() : [];
    drag = { marquee: true, before, x: e.clientX, y: e.clientY, p: point(e) };
    board.classList.add("boxing");
    return;
  }
  if (!pan && sel !== (n ? n.id : null) && !e.target.dataset.edge) {
    sel = n ? n.id : null;
    render();
  }
  drag = { x: e.clientX, y: e.clientY, n: pan ? null : n, X, Y, ox: n?.x, oy: n?.y };
  board.classList.add("moving");
};
window.onpointermove = (e) => {
  if (link) {
    link.pos = point(e);
    lines();
    return;
  }
  if (!drag) return;
  let d = drag,
    dx = e.clientX - d.x,
    dy = e.clientY - d.y;
  if (!d.moved && Math.hypot(dx, dy) < 3) return;
  if (d.multi) {
    transformSet(d, ...magnetic(d, dx / z, dy / z, e.altKey));
    return;
  }
  if (d.marquee) {
    mark(d, e);
    return;
  }
  if (d.n) {
    if (!d.moved) save();
    if (d.corner) {
      let west = d.corner.endsWith("w"),
        north = d.corner.startsWith("n");
      let delta =
        ((west ? -dx : dx) + d.ratio * (north ? -dy : dy)) /
        (z * (d.n.factor || 1) * (1 + d.ratio * d.ratio));
      let w = clamp(Math.round(d.w + delta), 220, 1800);
      d.n.width = w;
      let card = el(d.n.id);
      card.style.width = w + "px";
      d.n.x = d.ox + (west ? (d.w - w) * (d.n.factor || 1) : 0);
      d.n.y = d.oy + (north ? (d.h - card.offsetHeight) * (d.n.factor || 1) : 0);
    } else {
      let [mx, my] = magnetic(d, dx / z, dy / z, e.altKey);
      d.n.x = d.ox + mx;
      d.n.y = d.oy + my;
    }
    let s = el(d.n.id).style;
    s.left = d.n.x + "px";
    s.top = d.n.y + "px";
    lines();
  } else {
    X = d.X + dx;
    Y = d.Y + dy;
  }
  d.moved = true;
  view();
};
window.onpointerup = (e) => {
  if (drag?.moved) persist();
  clearGuides();
  if (drag?.marquee) {
    $("marquee").hidden = true;
    board.classList.remove("boxing");
    choose(drag.ids || drag.before);
  }
  drag = null;
  board.classList.remove("moving");
  if (link) {
    let a = e.target.closest("article"),
      id = a ? +a.dataset.id : null;

    if (a && id !== link.id) {
      const edge = link.reverse ? [id, link.id] : [link.id, id];
      try {
        checkEdge(g, ...edge);
        save();
        g.e.push(edge);
        if (get(edge[1]).t === 5) delete get(edge[1]).builtin;
        graphs();
        toast(name(get(edge[0])) + " → " + name(get(edge[1])));
      } catch (err) {
        toast(err.message);
      }
    }
    link = null;
    lines();
  }
};
board.onclick = (e) => {
  let b = e.target.closest("[data-a]");
  if (b) action(b.dataset.a, +b.closest("article").dataset.id, e);
};
board.ondblclick = (e) => {
  if (e.target.dataset.corner) {
    resetSize(get(+e.target.closest("article").dataset.id));
    return;
  }
  if (e.target.closest("button,input,.panel,.pop,#desk")) return;
  let a = e.target.closest("article");
  if (e.target.dataset.edge != null) {
    save();
    g.e.splice(+e.target.dataset.edge, 1);
    render();
  } else if (a) {
    let n = get(+a.dataset.id);
    n.t === 6 ? edit(n) : preview(n);
  } else if (e.target === board)
    menu(
      e,
      types.map((s, t) => [s, () => add(t, point(e))]),
    );
};
board.oncontextmenu = (e) => {
  e.preventDefault();
  if (sel === -1 && many.includes(+e.target.closest("article")?.dataset.id)) {
    menu(e, [
      ["组合", () => bulk("group")],
      ["取消组合", () => bulk("ungroup")],
      ["复制为一张图片", () => bulk("copy")],
      ["导出为一张 PNG", () => bulk("png")],
    ]);
    return;
  }
  let a = e.target.closest("article");
  if (a) action("menu", +a.dataset.id, e);
  else
    menu(
      e,
      types.map((s, t) => ["添加" + s, () => add(t, point(e))]),
    );
};
$("map").onclick = (e) => {
  let { ox, oy, m } = mini;
  X = board.clientWidth / 2 - ((e.clientX - $("map").getBoundingClientRect().left - ox) * z) / m;
  Y = board.clientHeight / 2 - ((e.clientY - $("map").getBoundingClientRect().top - oy) * z) / m;
  view();
};
function arrange() {
  // For an ungrouped graph, keep each optical system and its descendants in one band.
  if (!groups().length && g.n.length) {
    save();
    let top = 115;
    const sources = g.n.filter((n) => !parent(g, n.id));
    for (const source of sources) {
      const layers = [];
      for (const id of subtree(g, source.id)) {
        const depth = ancestors(g, id).length - 1;
        (layers[depth] ??= []).push(get(id));
      }
      let x = 120,
        height = 0;
      for (const layer of layers) {
        let y = top,
          width = 0;
        for (const n of layer) {
          const { w, h } = box(n);
          n.x = x;
          n.y = y;
          width = Math.max(width, w);
          y += h + 95 + (n.t === 0 ? 105 : 0);
        }
        height = Math.max(height, y - top);
        x += width + 105;
      }
      top += height + 65;
    }
    render();
    fit();
    return;
  }

  if (groups().length) {
    save();
    let x = 125,
      y = 100,
      h = 0,
      seen = new Set();
    for (let n of g.n) {
      if (seen.has(n.id)) continue;
      let a = expandGroup(n.id).map((i) => box(get(i))),
        r = extent(a);
      if (x > 125 && x + r.w > 1550) {
        x = 125;
        y += h + 140;
        h = 0;
      }
      for (let p of a) {
        seen.add(p.id);
        get(p.id).x = p.x + x - r.x;
        get(p.id).y = p.y + y - r.y;
      }
      x += r.w + 100;
      h = Math.max(h, r.h);
    }
    render();
    fit();
    return;
  }
}
$("arrange").onclick = arrange;
$("minus").onclick = () => zoom(0.85);
$("plus").onclick = () => zoom(1 / 0.85);
$("percent").onclick = () => fit(false);
$("fit").onclick = () => fit();
$("undo").onclick = () => historyStep(u, v);
$("redo").onclick = () => historyStep(v, u);
function canvas() {
  $("desk").hidden = true;
  $("canvastab").className = "tab";
  $("worktab").className = "";
}
$("worktab").onclick = () => {
  $("desk").hidden = false;
  $("canvastab").className = "";
  $("worktab").className = "tab";
  graphs();
};
$("canvastab").onclick = canvas;
$("grid").onclick = (e) => {
  let a = e.target.closest("[data-id]");
  if (a) {
    canvas();
    focus(get(+a.dataset.id));
  }
};
let chat = $("chat");
function msg(text, user = false) {
  let p = document.createElement("p");
  p.textContent = text;
  if (user) p.className = "user";
  chat.append(p);
  chat.scrollTop = chat.scrollHeight;
}
const status = $("status"),
  meter = $("bar");
function refresh() {
  graphs();
  lines();
  view();
  if (job) $("run").innerHTML = I("square") + "取消";
  $("run").disabled = !!job && !job.id && job.kind !== "prediction";
}
function progressText(text, value = 0) {
  $("datasetRate").hidden = true;
  status.textContent = text;
  meter.style.width = clamp(100 * value, 0, 100) + "%";
}
function summary(d) {
  if (d.seq && d.kind === "training") {
    const split = d.splitCounts;
    if(d.comparison) return "共用训练 / 验证 / 测试 " + [split.train,split.validation,split.test].join(" / ") +
      " · BiLSTM 最佳轮次 "+d.bestEpoch+"/"+d.epochsRun+"\n"+
      Object.entries(d.comparison).map(([key,m],i)=>key+" · 测试 R² "+m.test.r2.toFixed(4)+
        " · MAE "+(m.test.mae*100).toFixed(2)+" 个百分点 · 训练 "+m.fit_seconds.toFixed(3)+" 秒"+
        (d.allowed[i]?"":" · 禁止 GA")).join("\n");
    return "BiLSTM · " + d.modelIds[0] + " · " + d.samples + " 条序列" +
      (split ? "\n训练 / 验证 / 测试 " + [split.train,split.validation,split.test].join(" / ") : "") +
      "\n测试 R² " + d.scores[0].toFixed(4) + " · MAE " + d.metrics.mae.toFixed(5) +
      (d.scores[0] <= 0 ? "\n模型未优于均值基准，请增加样本或调整轮数，并用仿真核验。" : "");
  }
  if (d.kind === "shap")
    return (
      d.modelId +
      " · " +
      d.sampleCount +
      " 个样本 · 平均 |SHAP|（" +
      (d.target === "coupling_loss_db" ? "损耗 dB" : "耦合效率") +
      "）\n" +
      d.ranks.map((r, i) => i + 1 + ". " + label(r.path) + "　" + r.value.toPrecision(4)).join("\n")
    );
  if (d.kind === "optimization")
    return (
      (d.surrogateName ? d.surrogateName+" · 高精度核验 · 所选方案预测 "+percentText(d.selectedPrediction)+"\n" : "") +
      d.modelId +
      " · " +
      (d.kept ? "保留基准方案" : "候选方案") +
      " · 耦合效率 " +
      percentText(d.baseline) +
      " → " +
      percentText(d.eff) +
      "\n" +
      d.changes.map((c) => label(c.path) + "　" + c.from + " → " + c.to + " mm").join("\n") +
      (d.warnings.length ? "\n" + d.warnings.join("；") : "")
    );
  if (d.kind === "simulation" && d.optimizationId)
    return (
      (d.quantitative ? "与训练一致的高精度仿真 · " : "") +
      verification(d) +
      "\n验证来源 " +
      d.optimizationId +
      " · " +
      Object.keys(d.candidate).length +
      " 项参数 · " +
      d.trace +
      "\n验证与候选效率差 " +
      Math.abs(d.eff - d.expected).toExponential(2)
    );

  if (d.kind === "dataset")
    return (
      d.datasetId +
      (d.elapsedMs > 0 ? "\n" + d.workers + " 路并行 · " + (d.elapsedMs / 1000).toFixed(2) +
        " 秒 · " + (1000 * d.valid / d.elapsedMs).toFixed(2) + " 条/秒 · 有效率 " +
        (100 * d.valid / (d.valid + d.failed)).toFixed(1) + "%\n" : " · ") +
      d.valid +
      " 条有效，" +
      d.failed +
      " 条失败。训练 / 验证 / 测试：" +
      d.split.join(" / ") +
      "。"
    );
  if (d.kind === "prediction")
    return (
      (reference(d) == null ? "" : (d.seq?"普通仿真（与训练采样不同） ":"同参数仿真耦合效率 ") + percentText(reference(d)) + "\n") +
      "L2 " +
      d.radius.toFixed(3) +
      " mm · 预测耦合效率\n" +
      d.estimates
        .map(
          (e, i) =>
            (d.seq ? e.name??"BiLSTM" : i ? "XGBoost" : "随机森林") +
            " · " +
            d.modelIds[d.seq?0:i] +
            "\n" +
            (e.error || percentText(e.value) + (e.domain === false ? " · 超出训练域" : "")),
        )
        .join("\n") +
      "\n" +
      [...new Set(d.estimates.flatMap((e) => e.warnings || []))].join("；")
    );
  if (d.kind === "simulation")
    return (
      "L2 " +
      d.radius.toFixed(3) +
      " mm · " +
      d.spot.key_metrics.map((m) => m.label + " " + m.value).join(" · ") +
      "。总耦合效率 " +
      percentText(d.total) +
      "。" +
      (d.trace ? "追迹引擎 · " + d.trace : "")
    );
  if (d.kind === "scan")
    return (
      "扫描 " +
      d.samples.length +
      " 个有效采样点。采样峰值 " +
      percentText(d.best[1]) +
      "，L2 = " +
      d.best[0].toFixed(3) +
      " mm。"
    );
  return (
    (d.builtin ? "内置 · " : "") +
    d.datasetId +
    " · " +
    d.samples +
    " 条样本\n" +
    d.scores
      .map(
        (v, i) =>
          (d.seq ? "BiLSTM" : i ? "XGBoost" : "随机森林") +
          " · " +
          d.modelIds[i] +
          "\n" +
          (d.targets[i] === "coupling_loss_db" ? "损耗 (dB)" : "耦合效率") +
          " 测试 R² " +
          v.toFixed(4),
      )
      .join("\n")
  );
}
function fingerprint(id) {
  return JSON.stringify(
    ancestors(g, id).map(
      ({ id, t, r, lower, upper, points, count, seed, probe, model, top, span, budget,seq,epochs,population,generations,surrogate }) => [
        id,
        t,
        r,
        lower,
        upper,
        points,
        count,
        seed,
        probe,
        model,
        top,
        span,
        budget,
        ...(seq?[seq,epochs,population,generations,surrogate]:[]),
      ],
    ),
  );
}
async function run(
  targets = sel == null ? g.n.filter((n) => n.t === 0).map((n) => n.id) : chosen(),
  resume = null,
) {
  if (connecting || job || queue) return toast("请等待当前任务完成");
  if (!sample) return connect();
  try {
    if (!resume) {
      const ids = executionPlan(g, targets, outputs);
      if (!ids.length) return toast("当前结果已就绪");
      queue = { ids, signatures: ids.map(fingerprint), index: 0, current: null };
    } else queue = resume;
    msg(
      "执行顺序 · " +
        queue.ids
          .slice(queue.index)
          .map((i) => (get(i) ? name(get(i)) : "已删除"))
          .join(" → "),
    );
    for (; queue.index < queue.ids.length; queue.index++) {
      const id = queue.ids[queue.index];
      if (queue.signatures[queue.index] !== fingerprint(id)) throw Error("分支已变化，已停止本次执行");
      const spec = input(g, id, outputs);
      if (!spec || (queue.current && queue.current.signature !== spec.signature))
        throw Error("上游结果不可用，请重新执行分支");
      const task = queue.current || spec;
      const prefix = queue.index + 1 + "/" + queue.ids.length + " · " + tag(get(id)) + " · ";
      await execute(task, prefix);
      queue.current = null;
    }
    progressText("已完成 · " + queue.ids.length + " 个计算任务", 1);
    toast("计算完成");
    return true;
  } catch (err) {
    progressText("执行停止");
    if (resume?.aiRetry && err.retryable) throw err;
    msg(err.message + (job?.id ? " · " + job.id : ""));
    toast(err.message);
  } finally {
    queue = null;
    job = null;
    refresh();
  }
}
async function execute(task, prefix) {
  const { kind, radius } = task;
  if (task.seq && task.surrogate === -1) throw Error("没有通过验证且测试指标完整的代理模型，已停止优化。");
  const request = snapshot(sample, radius, task.candidate);
  // A failed rerun must not leave its previous output eligible for downstream reuse.
  outputs.delete(task.nodeId);
  records.delete(task.nodeId);
  job = task;
  refresh();
  progressText(prefix + titles[kind]);
  if (kind === "prediction") {
    const values = await predict(task, request);
    if (task.cancel) throw Error("任务已取消");
    if (input(g, task.nodeId, outputs)?.signature !== task.signature)
      throw Error("预测参数已变化，结果已丢弃");
    const d = { ...task, ...values };
    records.set(task.nodeId, d);
    outputs.set(task.nodeId, d);
    msg(prefix + name(get(task.nodeId)) + " · " + d.datasetId + "\n" + summary(d));
    return;
  }
  if (!task.id) {
    const reply = await submit(task, request);
    if (!reply.job_id) throw Error("任务编号为空");
    task.id = reply.job_id;
    if (task.cancel) {
      await api("jobs/" + encodeURIComponent(task.id) + "/cancel", {});
      throw Error("任务已取消");
    }
  }
  queue.current = task;
  persist();
  $("run").disabled = false;
  msg(
    (get(task.nodeId) ? name(get(task.nodeId)) : titles[kind]) +
      " · " +
      task.id +
      (task.modelId
        ? "\n上游模型 · " + task.modelId
        : kind === "training"
          ? "\n训练数据 · " + task.datasetId
          : kind === "scan"
            ? "\n" + task.lower + " – " + task.upper + " mm · " + task.points + " 点"
            : "\nL2 = " + radius.toFixed(3) + " mm"),
  );
  let state, rateText = "";
  while (true) {
    state = await api("jobs/" + encodeURIComponent(task.id));
    let frac = state.progress || 0;
    progressText(
      prefix +
        titles[kind] +
        " · " +
        (task.cancel ? "取消中" : state.status === "queued" ? "排队中" : Math.round(frac * 100) + "%"),
      frac,
    );
    if (kind === "dataset" && state.status === "running" && !task.cancel) {
      rateText = datasetProgress(state.stage, task.count) || rateText;
      $("datasetRate").textContent = state.stage === "dataset.writing" ? "正在保存数据集…" : rateText;
      $("datasetRate").hidden = !$("datasetRate").textContent;
    }
    if (["completed", "cancelled", "failed"].includes(state.status)) break;
    await new Promise((resolve) => setTimeout(resolve, 800));
  }

  if (state.status !== "completed") {
    const error = Error(state.status === "cancelled" ? "任务已取消" : state.error?.message || String(state.error || "计算失败"));
    error.retryable = state.status === "failed" && /timeout|temporar|worker.*(exit|crash)|超时|暂时不可用/i.test(error.message);
    throw error;
  }
  const d = { ...task, ...(await result(task, request, state)) };

  if (task.cancel) throw Error("任务已取消");
  if (input(g, task.nodeId, outputs)?.signature !== task.signature) throw Error("输入已变化，已丢弃旧结果");
  outputs.set(task.nodeId, d);
  records.set(task.nodeId, task);
  msg(prefix + name(get(task.nodeId)) + " · " + summary(d));
}
function remember(key, task) {
  try {
    if (task) localStorage.setItem("canvas.v1." + key, JSON.stringify(task));
    else localStorage.removeItem("canvas.v1." + key);
  } catch {}
}
function last(key) {
  let raw;
  try {
    raw = localStorage.getItem("canvas.v1." + key);
    return JSON.parse(raw);
  } catch {
    if (key === "workspace" && raw) {
      remember("workspace.backup", { raw });
      msg("本地画布记录无法解析，已尝试备份并恢复默认画布。");
    }
    return null;
  }
}

async function connect() {
  if (connecting) return;
  connecting = true;
  $("run").disabled = true;
  let resume;
  try {
    sample = await loadProject();
    const context = await projectKey(sample);
    let stored = last("workspace");
    if (stored) {
      try {
        stored = restoreWorkspace(stored, context);
        if (stored.resetResults) msg("项目模板或仿真设置已变化，已保留画布并清除旧计算引用，请重新运行。");
      } catch (err) {
        remember("workspace.backup", stored);
        stored = null;
        msg("本地画布记录损坏，已备份并恢复默认画布。" + err.message);
      }
    }
    g.context = context;
    if (stored) {
      mlId = stored.mlId;
      searchId = stored.searchId;
      validate(stored.g);
      g = stored.g;
      uid = Math.max(stored.uid, ...g.n.map((n) => n.id + 1));
      groupNo = Math.max(0, ...g.n.map((n) => n.group || 0));
      sourceId = stored.sourceId;
      scanId = stored.scanId;
      sel = sourceId ?? null;
      resume = stored.queue;
      for (const [id, task] of stored.records) if (get(id)) records.set(id, task);
    } else {
      const previous = last("simulation"),
        scan = last("scan");
      g.n[0].r = previous?.radius ?? scan?.radius ?? sample.project.surfaces[2].radius_mm;
      if (scan) Object.assign(get(3), { lower: scan.lower, upper: scan.upper, points: scan.points });
      for (const id of [1, 3]) {
        const task = last(kinds[get(id).t]);
        if (task?.id && task.context === context && task.radius === get(0).r)
          records.set(id, { ...task, ...input(g, id, outputs) });
      }
    }
    const runtime = await fetch("/canvas-runtime", { signal: AbortSignal.timeout(5000) })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
    $("connection").textContent = runtime?.native_loaded ? "C++ 内核已加载" : "本地光学引擎";
    progressText("已连接 · " + g.n.filter((n) => n.t === 0).length + " 个系统");
    msg(
      "在「模型实验」中选择分支并运行预测。缺少数据或模型时，会先生成数据集并训练。调整预测 L2 可复用模型，原系统参数保持不变。",
    );
    render();
    fit();
    for (const [id, task] of [...records].sort(
      ([a], [b]) => ancestors(g, a).length - ancestors(g, b).length,
    )) {
      if (input(g, id, outputs)?.signature !== task.signature) continue;
      try {
        if (task.kind === "prediction") {
          if ((task.seq?[1,3]:[2]).includes(task.estimates?.length)) outputs.set(id, task);
          continue;
        }
        const state = await api("jobs/" + encodeURIComponent(task.id));
        if (state.status === "completed")
          outputs.set(id, {
            ...task,
            ...(await result(task, snapshot(sample, task.radius, task.candidate), state)),
          });
      } catch {
        msg("无法恢复 " + name(get(id)) + "，请重新运行。");
      }
    }
  } catch (err) {
    msg("加载失败：" + err.message);
    progressText("请检查本地服务");
    sample = null;
  } finally {
    connecting = false;
  }
  if (resume && sample) return run([], resume);
  refresh();
}
$("run").onclick = async () => {
  if (!job) return run();
  let task = job;
  if (task.kind === "prediction") {
    task.cancel = true;
    persist();
    return toast("已取消预测，等待当前请求结束，不会写入结果");
  }
  if (!task.id || task.cancel) return;
  try {
    task.cancel = true;
    persist();
    await api("jobs/" + encodeURIComponent(task.id) + "/cancel", {});
  } catch (err) {
    task.cancel = false;
    toast(err.message);
  }
};
$("all").onclick = () => run(g.n.filter((n) => n.t === 0).map((n) => n.id));
$("scan").onclick = () => (scanId != null ? run([scanId]) : toast("请先连接扫描节点"));
// AI can only invoke typed graph edits and the same queue used by the canvas.
let aiRunning = false;
function aiStamp() {
  return JSON.stringify([g, sourceId, scanId, mlId, searchId, sel, [...outputs].map(([id,d]) => [id,d.id,d.signature])]);
}
function ensureCanvas(stamp) {
  if (!sample || connecting || job || queue) throw Error("请等待画布连接和当前任务完成。");
  if (aiStamp() !== stamp) throw Error("画布或当前分支已变化，请重新发送指令。");
}
function aiContext() {
  const src = get(sourceId);
  if (!src) throw Error("请先添加或选择光学系统。");
  const selectedTrain = ancestors(g, sel).findLast((n) => n.t === 5 && n.seq);
  const selectedFit = selectedTrain && read(g, selectedTrain.id, outputs);
  const selectedData = selectedTrain && parent(g, selectedTrain.id);
  const selectedPrediction = selectedTrain && children(g, selectedTrain.id).find((n) => n.t === 8 && n.seq);
  return {
    activeModel: selectedTrain ? "BiLSTM" : mlNodes.data?.seq ? "BiLSTM" : "RF/XGB",
    selectedBranch: selectedTrain ? {
      data: selectedData ? name(selectedData) : null,
      train: name(selectedTrain),
      prediction: selectedPrediction ? name(selectedPrediction) : null,
      datasetReady: !!(selectedData && read(g, selectedData.id, outputs)),
      trainingReady: !!selectedFit,
      modelIds: selectedFit?.modelIds || [],
      allowedModels: qualifiedSurrogates(selectedFit),
      qualificationNote: "仅 allowedModels 中的模型通过验证集准入，其他模型不得用于遗传优化",
      comparison: selectedFit?.comparison || null,
    } : null,
    system: tag(src), radius: src.r, selected: sel == null ? null : sel + 1,
    nodes: subtree(g,src.id).filter(id => kinds[get(id).t]).map(id => {
      const n = get(id), d = read(g,id,outputs);
      const { lower,upper,points,count,seed,probe,model,top,span,budget } = n;
      return { node:name(n),seq:n.seq,surrogate:n.surrogate,epochs:n.epochs,population:n.population,generations:n.generations, upstream:parent(g,id).id+1, lower,upper,points,count,seed,probe,model,top,span,budget,
        result:d ? summary(d).slice(0,950) : null, efficiency:d?.eff };
    }),
  };
}
function stepText(n) {
  const details = {
    3: n.lower+"–"+n.upper+" mm，"+n.points+" 点",
    7: n.count+" 条样本，种子 "+n.seed,
    8: n.probe ? "预测 L2 "+n.probe+" mm" : "跟随系统半径",
    5:n.seq?n.epochs+" 轮":"",
    9: n.seq?(n.surrogate===-1?"自动选模（测试 R²）":surrogateNames[n.surrogate??0])+" · 种群 "+n.population+"，"+n.generations+" 代，±"+n.span+"%":"前 "+n.top+" 项，±"+n.span+"%，预算 "+n.budget,
    10: n.model ? "XGBoost" : "随机森林",
  };
  return name(n) + (details[n.t] ? " · "+details[n.t] : "");
}
async function perform(step,approve,signal,contract) {
  const stamp = aiStamp();
  ensureCanvas(stamp);
  const search = ["shap","verify","optimize","experiment"].includes(step.action) &&
    (ancestors(g,sel).some(n => [9,10].includes(n.t)) || !$("searchControls").hidden);
  const train = search ? searchNodes.train : mlNodes.train;
  const state = {graph:g,uid,source:sourceId,scan:scanId,
    data:train ? parent(g,train.id)?.id : mlNodes.data?.id, train:train?.id,
    prediction:mlNodes.prediction?.id, shap:searchNodes.shap?.id, opt:searchNodes.opt?.id,
    bottom:Math.max(...g.n.map(n=>n.y+box(n).h))};
  const expected = contract && step.action === "bilstm_experiment"
    ? effectiveExperiment(step, get(sourceId).r) : null;
  const plan = prepare(state,expected || step,outputs);
  const find = id => plan.graph.n.find(n => n.id === id);
  const title = plan.cleared ? actions[step.action] : tag(get(sourceId))+" · "+actions[step.action]+" · L2 "+find(sourceId).r+" mm";
  const sequence = plan.ids.map(id=>stepText(find(id)));
  const changes = plan.graph.n.length - g.n.length;
  await approve(title + (changes ? " · 新增 "+changes+" 个节点" : "") +
    (sequence.length ? "\n"+sequence.join(" → ") : "") +
    (sequence.length > 1 ? "\n本步执行 "+sequence[0] : ""));
  signal.throwIfAborted();
  ensureCanvas(stamp);
  if (step.action === "arrange") { arrange(); return "已整理"; }
  if (JSON.stringify(g) !== JSON.stringify(plan.graph)) {
    save();
    g = plan.graph;
    uid = plan.uid;
  }
  if (plan.cleared) {
    mlId = searchId = scanId = null;
    mlNodes = searchNodes = {};
    records.clear();
    outputs.clear();
  }
  sel = plan.selected;
  if (plan.cleared) {
    render();
    fit(false);
    persist();
    return "已清除画布上的实验节点和计算结果，保留基础光学系统。可使用撤销恢复。";
  }
  canvas();
  render();
  if (changes) fit();
  persist();
  const results = [];
  for (const [index,id] of plan.ids.entries()) {
    const before = aiStamp();
    if (index) await approve(tag(get(sourceId))+" · "+stepText(get(id)));
    signal.throwIfAborted();
    ensureCanvas(before);
    const branch = JSON.stringify([g,sourceId,scanId,mlId,searchId,sel]);
    aiRunning = true;
    try {
      const signature = fingerprint(id);
      let ok;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          ok = await run([], {ids:[id], signatures:[signature], index:0, current:null, aiRetry:attempt === 0});
          break;
        } catch (error) {
          if (!error.retryable || attempt) throw error;
          signal.throwIfAborted();
          ensureCanvas(before);
          await approve("重试当前节点 · " + stepText(get(id)) + " · " + error.message);
          signal.throwIfAborted();
          ensureCanvas(before);
        }
      }
      signal.throwIfAborted();
      const d = read(g,id,outputs);
      if (!ok || !d) throw Error("任务未完成，已停止后续步骤。");
      if (branch !== JSON.stringify([g,sourceId,scanId,mlId,searchId,sel]))
        throw Error("实验过程中画布已更改。");
      results.push(stepText(get(id))+" "+summary(d)+(d.eff == null ? "" : " 耦合效率="+d.eff));
    } finally { aiRunning = false; }
  }
  if (expected) {
    const audit = auditExperiment(g, plan, outputs, expected);
    msg(audit);
    results.push(audit);
  }
  const report = results.join("\n") || tag(get(sourceId))+" · 已完成，L2 "+get(sourceId).r+" mm";
  if (!results.length) msg(report);
  persist();
  return report;
}
const assistant = setupAssistant({
  msg, perform, stamp:aiStamp, context:aiContext, ensure:ensureCanvas,
  cancel() {
    if (!aiRunning || !job) return;
    if (!job.id && job.kind !== "prediction") job.cancel = true;
    else $("run").click();
  },
});
function send(s) {
  if (assistant.busy()) return toast("请先停止当前 AI 实验");
  s = s.trim();
  if (!s) return;
  $("promptBox").value = "";
  msg(s, true);
  canvas();
  const query = s.match(/^(?:联网搜索|\/搜索)[：:\s]*(.*)$/s);
  if (query) return assistant.search(query[1]);
  const clearRequested = /^(?:请|帮我)?(?:清除|清空|清理)(?:一下|干净)?(?:整个)?画布(?:上的节点和结果)?[。！!]?$/.test(s);
  if (clearRequested) return assistant.clearCanvas();
  if (assistant.enabled()) return assistant.ask(s);
  let match = s.match(/(?:半径|改为|设为|调整到)[^0-9-]*(-?\d+(?:\.\d+)?)/);
  if (match) {
    let r = +match[1];
    if (r < 3.5 || r > 5) return msg("示例半径范围是 3.5–5 mm。");
    save();
    if (!get(sourceId)) return msg("请添加光学系统");
    get(sourceId).r = +r.toFixed(3);
    sel = sourceId;
    render();
    msg("已更改半径，运行仿真后更新结果。");
  } else if (/整理|排版/.test(s)) arrange();
  else if (/扫描/.test(s)) $("scan").click();
  else if (/SHAP|解释/i.test(s)) $("explain").click();
  else if (/验证/.test(s)) $("verify").click();
  else if (/优化/.test(s)) $("optimize").click();
  else if (/预测/.test(s)) $("predict").click();
  else if (/数据集/.test(s)) $("generate").click();
  else if (/训练/.test(s)) $("train").click();
  else if (/仿真/.test(s)) {
    const sim = children(g, sourceId).find((n) => n.t === 1);
    if (sim) run([sim.id]);
    else msg("请先连接光路仿真节点");
  } else if (/运行/.test(s)) run();
  else
    msg(
      "本地指令支持运行仿真、扫描 L2、生成数据集、联合训练、模型预测、SHAP 分析、智能优化、仿真验证、半径改为 4.1 mm、整理画布。",
    );
}
$("send").onclick = () => send($("promptBox").value);
$("promptBox").onkeydown = (e) => {
  if (!e.isComposing && e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    $("send").click();
  }
};
$("fresh").onclick = () => {
  assistant.reset();
  chat.replaceChildren();
  $("promptBox").focus();
};
$("commands").onclick = (e) =>
  menu(
    e,
    [
      "运行仿真",
      "扫描 L2",
      "生成数据集",
      "联合训练",
      "模型预测",
      "SHAP 分析",
      "智能优化",
      "仿真验证",
      "半径改为 4.1 mm",
      "整理画布",
    ].map((s) => [s, () => send(s)]),
  );

$("more").onclick = (e) =>
  menu(e, [
    [
      "操作提示",
      () =>
        msg(
          "拖动节点四角缩放，双击图表放大，Ctrl+C 复制图片。滚轮缩放，拖动空白处框选，Shift 加选，按住空格拖动平移。多选后点击「对齐」排列节点。拖动自动吸附，按住 Alt 暂停。Ctrl+G 组合，Ctrl+Shift+G 取消组合。拖动圆点到另一节点即可连线，双击连线断开。F 查看全部，Ctrl+Z 撤销。",
        ),
    ],
    ["收起助手", () => $("toggle").click()],
    [
      "恢复示例画布",
      () => {
        save();
        g = { ...JSON.parse(original), context: g.context };
        sel = 0;
        canvas();
        render();
        fit(false);
      },
    ],
  ]);
$("toggle").onclick = () => {
  $("side").hidden = !$("side").hidden;
  fit(false);
};
window.onresize = () => fit(false);
window.onkeydown = (e) => {
  if ($("viewer").open || $("aiSettings").open) return;
  if (e.target.tagName === "SELECT") return;
  if (e.key === "Escape" && !$("menu").hidden) {
    $("menu").hidden = true;
    return;
  }
  if (e.key === "Alt" && drag) {
    e.preventDefault();
    clearGuides();
  }
  if (!/INPUT|TEXTAREA/.test(e.target.tagName) && $("desk").hidden) {
    let key = e.key.toLowerCase(),
      ctrl = e.ctrlKey || e.metaKey;
    if (ctrl && key === "a" && !window.getSelection().toString()) {
      e.preventDefault();
      choose(g.n.map((n) => n.id));
      return;
    }
    if (sel === -1) {
      if (ctrl && key === "g") {
        e.preventDefault();
        bulk(e.shiftKey ? "ungroup" : "group");
        return;
      }
      if (ctrl && (key === "c" || (key === "e" && e.shiftKey)) && !window.getSelection().toString()) {
        e.preventDefault();
        bulk(key === "c" ? "copy" : "png");
        return;
      }
      if (key === "delete" || key === "backspace") {
        e.preventDefault();
        bulk("delete");
        return;
      }
    }
  }
  if (
    (e.ctrlKey || e.metaKey) &&
    e.key.toLowerCase() === "c" &&
    !/INPUT|TEXTAREA/.test(e.target.tagName) &&
    !window.getSelection().toString() &&
    get(sel) &&
    get(sel).t !== 6
  ) {
    e.preventDefault();
    exportChart(get(sel), true);
    return;
  }
  if (/INPUT|TEXTAREA/.test(e.target.tagName)) return;
  let k = e.key.toLowerCase();
  if (k === "escape") {
    sel = null;
    $("menu").hidden = true;
    canvas();
    render();
  }
  if (k === " ") space = true;
  if (k === "h" || k === "v") selectTool(k === "h" ? 1 : 0);
  if (k === "f") fit();
  if (k === "delete" || k === "backspace") action("delete", sel);
  if (e.ctrlKey || e.metaKey) {
    if (["z", "y", "d"].includes(k)) e.preventDefault();
    if (k === "z" && !e.shiftKey) $("undo").click();
    if (k === "y" || (k === "z" && e.shiftKey)) $("redo").click();
    if (k === "d") action("copy", sel);
  }
};
window.onkeyup = (e) => {
  if (e.key === " ") space = false;
};
window.onpointercancel = () => window.onblur();
window.onblur = () => {
  clearGuides();
  $("marquee").hidden = true;
  board.classList.remove("boxing", "moving");
  space = false;
  drag = null;
  link = null;
  lines();
};
$("side").hidden = innerWidth < 800;
render();
fit(false);
connect();
