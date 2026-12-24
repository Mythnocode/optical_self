import { dataDefaults, sequenceDefaults, chooseSurrogate, surrogateNames, read, parent } from "./flow.js";
import { settings } from "./search.js";

const defaults = {...dataDefaults, ...sequenceDefaults, span:settings.span, surrogate:-1};

export { experimentContract } from "./experiment-parameters.js";

export function checkExperiment(args, steps, done) {
  if (!args) return;
  if (done) {
    if (steps.length) throw Error("实验已完成，只能总结，steps 必须为空。");
    return;
  }
  const [step] = steps;
  if (!steps.length) return; // Preserve clarifying questions and refusals.
  if (steps.length !== 1 || step.action !== "bilstm_experiment")
    throw Error("完整实验只需一个 bilstm_experiment 步骤。");
  for (const [k,v] of Object.entries(args))
    if (step[k] !== v) throw Error("必须按指令提供 " + k + "=" + v);
  for (const k of Object.keys(step))
    if (k !== "action" && !(k in args) && step[k] !== defaults[k])
      throw Error("未指定 " + k + "，请省略，使用平台默认值。");
}

export function effectiveExperiment(step, radius) {
  return {...defaults, probe:radius, ...step};
}

export function auditExperiment(graph, plan, outputs, expected) {
  const opt = parent(graph,plan.selected);
  const train = parent(graph,opt.id);
  const data = parent(graph,train.id);
  const [ds, fit, pred, ga, sim] = [data.id,train.id,plan.predictionId,opt.id,plan.selected]
    .map(id => read(graph,id,outputs));
  const fail = reason => { throw Error("实验复核未通过 · " + reason); };
  if (!ds || !fit || !pred || !ga || !sim) fail("节点结果缺失或已失效");
  if (![fit,pred,ga].every(d=>d.datasetId===ds.datasetId) ||
      ga.modelId!==fit.modelIds[0] || pred.modelIds[0]!==ga.modelId ||
      sim.optimizationId!==ga.id || !sim.quantitative) fail("结果不属于同一条实验链");
  const actual = {count:ds.valid,seed:ds.seed,epochs:fit.epochs,probe:pred.radius,
    population:ga.population,generations:ga.generations,span:ga.span,
    surrogate:ga.surrogate};
  const target = {...expected,surrogate:chooseSurrogate(expected,fit)};
  for (const [key,v] of Object.entries(actual))
    if (target[key]!==v) fail(key+" 实际 "+v+"，要求 "+target[key]);
  if (!fit.allowed?.[ga.surrogate] || ga.surrogateName!==surrogateNames[ga.surrogate] ||
      !surrogateNames.every(name=>Number.isFinite(fit.comparison?.[name]?.test?.r2) &&
        pred.estimates?.some(e=>e.name===name && Number.isFinite(e.value)))) fail("模型或预测结果不完整");
  if (!Number.isFinite(sim.eff) || !Number.isFinite(ga.eff) || Math.abs(sim.eff-ga.eff)>1e-8)
    fail("独立仿真与候选核验不一致");
  return "复核通过 · "+ds.valid+" 条 · 种子 "+ds.seed+" · 训练上限 "+fit.epochs+" 轮 · 三模型预测 L2 "+
    pred.radius+" mm · "+ga.surrogateName+" · 种群 "+ga.population+" · "+ga.generations+
    " 代 · ±"+ga.span+"% · 高精度验证 "+(100*sim.eff).toFixed(2)+"%";
}
