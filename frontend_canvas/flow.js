import { validateSettings } from "./search.js";
export const surrogateNames = ["BiLSTM", "RF", "XGBoost"];
export function qualifiedSurrogates(fit) {
  const names = fit?.seq ? surrogateNames : ["RF", "XGBoost"];
  return names.filter((_,i) => fit?.allowed?.[i]).map(name => name + " 模型");
}
export function chooseSurrogate(n, fit) {
  if (n?.surrogate !== -1) return n?.surrogate ?? 0;
  const metrics = surrogateNames.map(name => fit?.comparison?.[name]?.test);
  return [0, 1, 2].filter(i => fit?.allowed?.[i] && Number.isFinite(metrics[i]?.r2)
    && Number.isFinite(metrics[i]?.mae))
    .sort((a,b) => metrics[b].r2 - metrics[a].r2 || metrics[a].mae - metrics[b].mae)[0] ?? -1;
}
export const kinds = {
  1: "simulation",
  3: "scan",
  5: "training",
  7: "dataset",
  8: "prediction",
  9: "optimization",
  10: "shap",
};
const accepts = { 1: [0, 3, 9], 2: [1], 3: [0], 4: [1], 7: [0], 5: [7], 8: [5], 9: [5, 10], 10: [5] };
export const defaults = { lower: 3.938, upper: 4.238, points: 7 };
export const node = (g, id) => g.n.find((n) => n.id === id);
export const parent = (g, id) => node(g, g.e.find((e) => e[1] === id)?.[0]);
export const children = (g, id) => g.e.filter((e) => e[0] === id).map((e) => node(g, e[1]));
export function ancestors(g, id) {
  const visited = new Set(),
    chain = [];
  for (let p = node(g, id); p; p = parent(g, p.id)) {
    if (visited.has(p.id)) throw Error("连线形成循环");
    visited.add(p.id);
    chain.unshift(p);
  }
  return chain;
}
export function root(g, id) {
  return ancestors(g, id)[0];
}
export function subtree(g, id) {
  const seen = new Set([id]);
  for (const next of seen) for (const child of children(g, next)) seen.add(child.id);
  return [...seen];
}
export function checkEdge(g, a, b) {
  const from = node(g, a),
    to = node(g, b);
  if (!from || !to || a === b) throw Error("请选择两个不同的节点");
  if (subtree(g, b).includes(a)) throw Error("不能形成循环连线");
  if (!accepts[to.t]?.includes(from.t))
    throw Error("不兼容：系统 → 数据集 → 训练 → SHAP 或优化 → 仿真；训练也可接预测");
  if ([5,8,9,10].includes(to.t) && !!from.seq !== !!to.seq)
    throw Error("BiLSTM 序列分支与表格分支不能混接");
  if (parent(g, b)) throw Error("已有输入，请先双击旧连线断开");
}
export function validate(g) {
  if (!g || !Array.isArray(g.n) || !Array.isArray(g.e)) throw Error("画布结构错误");
  const partial = { n: g.n, e: [] };
  const seen = new Set();
  for (const n of g.n) {
    if (
      !Number.isSafeInteger(n.id) ||
      n.id < 0 ||
      seen.has(n.id) ||
      !Number.isInteger(n.t) ||
      n.t < 0 ||
      n.t > 10
    )
      throw Error("节点编号或类型错误");
    seen.add(n.id);
    for (const k of ["x", "y", "width", "factor", "group"])
      if (n[k] != null && !Number.isFinite(n[k])) throw Error("节点布局错误");
    if ((n.width != null && n.width <= 0) || (n.factor != null && n.factor <= 0))
      throw Error("节点尺寸必须大于零");
    if (n.t === 0 && !(Number.isFinite(n.r) && n.r >= 3.5 && n.r <= 5)) throw Error("半径超出范围");
    if (n.t === 3) checkScan(n);
    if (n.t === 7) checkData(n);
    if (n.seq) checkSequence(n);
    if ([9, 10].includes(n.t)) validateSettings(n);
    if (n.t === 8 && n.probe != null && !(Number.isFinite(n.probe) && n.probe >= 3.5 && n.probe <= 5))
      throw Error("预测半径超出范围");
  }
  for (const edge of g.e) {
    if (!Array.isArray(edge) || edge.length !== 2) throw Error("连线格式错误");
    const [a, b] = edge;
    checkEdge(partial, a, b);
    partial.e.push([a, b]);
  }
}
export function checkScan({ lower, upper, points }) {
  if (!(
    Number.isFinite(lower) &&
    Number.isFinite(upper) &&
    lower >= 3.5 &&
    upper <= 5 &&
    lower < upper &&
    Number.isInteger(points) &&
    points >= 5 &&
    points <= 41
  ))
    throw Error("扫描范围 3.5–5 mm，下限小于上限，采样点数 5–41");
}
// Sources expand downstream. Target nodes require only their own upstream jobs.
export function plan(g, targets) {
  const jobs = new Set();
  for (const id of targets) {
    const n = node(g, id);
    if (!n || n.t === 6) continue;
    for (const target of n.t === 0 ? subtree(g, id) : [id]) {
      const chain = ancestors(g, target);
      if (chain[0].t !== 0 && !(chain[0].t === 5 && chain[0].builtin && chain.length === 1))
        throw Error("节点 #" + target + " 缺少输入，请先连接光学系统和相应的上游节点");
      for (const step of chain) if (kinds[step.t]) jobs.add(step.id);
    }
  }
  if (!jobs.size) throw Error("请先添加并连接计算节点");
  return [...jobs];
}
// A task is valid only for this exact path, parameter set and upstream result.
export function input(g, id, outputs) {
  const task = taskInput(g, id, outputs);
  if (task && g.context) task.signature = JSON.stringify([g.context, task.signature]);
  return task;
}
function taskInput(g, id, outputs) {
  const n = node(g, id);
  if (!n || !kinds[n.t]) return null;
  const path = ancestors(g, id),
    source = path[0],
    up = parent(g, id);
  if (source.t !== 0 && source.t !== 5) return null;
  if (n.t === 7) {
    checkData(n);
    const { count, seed } = n;
    return {
      nodeId: id,
      kind: "dataset",
      radius: source.r,
      count,
      seed,
      ...(n.seq ? {seq:true} : {}),
      signature: JSON.stringify([source.id, source.r, id, count, seed,...(n.seq?["sequence"]:[])]),
    };
  }
  if (n.t === 5 && !up && !n.builtin) return null;
  if (n.t === 5 && up) {
    const data = read(g, up.id, outputs);
    if (!data?.datasetId) return null;
    return {
      nodeId: id,
      kind: "training",
      radius: source.r,
      datasetId: data.datasetId,
      samples: data.valid,
      paths: data.paths,
      ...(n.seq ? {seq:true,epochs:n.epochs,seed:up.seed} : {}),
      signature: JSON.stringify([id, up.id, data.id, data.datasetId, data.signature,...(n.seq?[n.epochs]:[])]),
    };
  }
  if (n.t === 9 || n.t === 10) {
    validateSettings(n);
    const fit = read(g, path.find((p) => p.t === 5)?.id, outputs);
    if (source.t !== 0 || !fit?.paths?.length || !fit.modelIds?.length) return null;
    const shap = up?.t === 10 ? read(g, up.id, outputs) : null;
    if (up?.t === 10 && !shap) return null;
    const model = shap?.model ?? n.model,
      modelId = fit.modelIds[model];
    if (!modelId || (shap && shap.modelId !== modelId)) return null;
    const paths = shap ? shap.ranks.slice(0, n.top).map((r) => r.path) : fit.paths;
    const params = n.seq ? {seq:true,population:n.population,generations:n.generations,span:n.span,seed:fit.seed,surrogate:chooseSurrogate(n,fit)}
      : n.t === 9 ? { budget: n.budget, span: n.span, top: n.top } : {};
    return {
      kind: kinds[n.t],
      nodeId: id,
      radius: source.r,
      model,
      modelId,
      datasetId: fit.datasetId,
      paths,
      ...params,
      signature: JSON.stringify([id, up.id, fit.id, fit.signature, modelId, shap?.id, paths, params]),
    };
  }
  if (n.t === 1 && up?.t === 9) {
    const best = read(g, up.id, outputs);
    if (!best?.candidate) return null;
    return {
      kind: "simulation",
      nodeId: id,
      radius: best.candidate["surfaces[2].radius_mm"] ?? source.r,
      candidate: best.candidate,
      optimizationId: best.id,
      quantitative: !!best.seq,
      baseline: best.baseline,
      expected: best.eff,
      signature: JSON.stringify([id, up.id, best.id, best.signature, best.candidate]),
    };
  }
  if (n.t === 8) {
    const fit = read(g, up?.id, outputs);
    if (source.t !== 0 || !fit?.modelIds?.length || !fit.paths?.length) return null;
    const radius = n.probe ?? source.r;
    return {
      nodeId: id,
      kind: "prediction",
      ...(n.seq ? {seq:true} : {}),
      radius,
      datasetId: fit.datasetId,
      modelIds: fit.modelIds,
      paths: fit.paths,
      signature: JSON.stringify([id, radius, up.id, fit.id, fit.modelIds, fit.signature]),
    };
  }
  const config = n.t === 3 ? { lower: n.lower, upper: n.upper, points: n.points } : {};
  const scan = up?.t === 3 ? read(g, up.id, outputs) : null;
  if (up?.t === 3 && !scan) return null;
  const radius = scan?.best[0] ?? source.r ?? 4.088;
  const signature = JSON.stringify([path.map((p) => p.id), source.r, config, scan?.id]);
  return {
    kind: kinds[n.t],
    nodeId: id,
    radius,
    signature,
    ...config,
    ...(n.t === 5 ? { builtin: true } : {}),
  };
}
export function read(g, id, outputs) {
  const n = node(g, id);
  if (!n) return;
  if ([2, 4].includes(n.t)) return read(g, parent(g, id)?.id, outputs);
  const d = outputs.get(id);
  if (d && input(g, id, outputs)?.signature === d.signature) return d;
}
export function fork(g, id, next, offset) {
  const ids = subtree(g, id),
    map = new Map(ids.map((i) => [i, next()]));
  const copies = ids.map((i) => {
    const n = structuredClone(node(g, i));
    n.id = map.get(i);
    delete n.group;
    n.y += offset;
    return n;
  });
  const edges = g.e.filter(([, b]) => map.has(b)).map(([a, b]) => [map.get(a) ?? a, map.get(b)]);
  g.n.push(...copies);
  g.e.push(...edges);
  return map.get(id);
}

export const dataDefaults = { count: 160, seed: 42 };
export const sequenceDefaults = {epochs:80,population:24,generations:12};
export function checkSequence(n) {
  if(n.t===9 && ![-1,0,1,2].includes(n.surrogate??0)) throw Error("请选择有效的遗传算法代理模型");
  if (![7,5,8,9].includes(n.t) || n.builtin) throw Error("无效的序列节点");
  const check = (x,min,max)=>Number.isInteger(x)&&x>=min&&x<=max;
  if(n.t===5 && !check(n.epochs,1,300)) throw Error("训练轮数应为 1–300");
  if(n.t===9 && (n.model!==0 || !check(n.population,4,100) || !check(n.generations,1,100)))
    throw Error("种群应为 4–100，代数应为 1–100");
  if(n.t===7 && n.seed>1000000000) throw Error("序列随机种子不能超过 1000000000");
}
export function checkData(n) {
  if (
    !Number.isInteger(n.count) ||
    n.count < (n.seq ? 20 : 50) ||
    n.count > 2000 ||
    !Number.isInteger(n.seed) ||
    n.seed < 0 ||
    n.seed > 2147483647
  )
    throw Error("请输入 "+(n.seq?20:50)+"–2000 个样本及有效的随机种子");
  if(n.seq) checkSequence(n);
}
// Reuse only valid ML ancestors. Explicitly running a generator or trainer forces a fresh result.
export function executionPlan(g, targets, outputs) {
  const steps = [];
  for (const id of plan(g, targets)) {
    const n = node(g, id);
    if (
      [5, 7, 9, 10].includes(n.t) &&
      !targets.includes(id) &&
      !steps.includes(parent(g, id)?.id) &&
      read(g, id, outputs)
    )
      continue;
    steps.push(id);
  }
  return steps;
}
