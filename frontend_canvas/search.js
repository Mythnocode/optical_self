/** Paths accepted by the four-lens tabular dataset and by the optical solver. */
export function surfaceField(path) {
  const match = /^surfaces\[([0246])\]\.(radius_mm|distance_to_next_mm)$/.exec(path);
  if (!match) throw Error("不支持的镜头变量：" + path);
  return [+match[1], match[2]];
}
export function label(path) {
  const [index, key] = surfaceField(path);
  return "L" + (1 + index / 2) + (key === "radius_mm" ? " 半径" : " 厚度");
}
export function writeCandidate(project, values) {
  for (const [path, value] of Object.entries(values)) {
    const [index, key] = surfaceField(path);
    if (!Number.isFinite(value) || !project.surfaces[index] || value <= 0)
      throw Error("无效候选参数：" + path);
    project.surfaces[index][key] = value;
  }
}
export const settings = { model: 1, budget: 60, span: 2, top: 4 };
export function validateSettings(n) {
  if (![0, 1].includes(n.model)) throw Error("请选择随机森林或 XGBoost");
  if (
    n.t === 9 &&
    (!Number.isInteger(n.budget) ||
      n.budget < 30 ||
      n.budget > 500 ||
      !Number.isFinite(n.span) ||
      n.span < 0.1 ||
      n.span > 5 ||
      !Number.isInteger(n.top) ||
      n.top < 1 ||
      n.top > 8)
  )
    throw Error("搜索预算 30–500，范围 0.1%–5%，变量数 1–8");
}
export async function submitSearch(api, task, simulation) {
  if (!task.modelId) throw Error("上游模型未就绪");
  if (task.kind === "shap")
    return api("models/" + encodeURIComponent(task.modelId) + "/shap/design-variables/jobs", {
      max_samples: 80,
      background_sample_count: 80,
    });
  const { variables: catalog } = await api("optimization/presentation", simulation.project);
  const variables = task.paths.map((path) => {
    const [i, key] = surfaceField(path);
    const row = catalog.find((v) => v.path === path);
    // Presentation values are rounded strings. Preserve the exact project baseline.
    const current = simulation.project.surfaces[i][key];
    if (!row || !Number.isFinite(current) || current <= 0) throw Error("无效的优化变量：" + path);
    const delta = (current * task.span) / 100;
    return { ...row, current, lower: current - delta, upper: current + delta };
  });
  const config = {
    objective: "最大化耦合效率",
    evaluation_mode: "surrogate",
    surrogate_model_id: task.modelId,
    max_iterations: task.budget,
    evaluation_plane: "光纤模场",
    max_system_length_mm: 80,
    min_center_thickness_mm: 0.3,
    min_air_gap_mm: 0.1,
    aperture_within_mechanical: true,
    collimation_enabled: false,
  };
  const payload = await api("optimization/prepare", { simulation, variables, config });
  if (
    payload.opt_options?.surrogate_model_id !== task.modelId ||
    payload.opt_options.mode !== "ml_inverse_prediction"
  )
    throw Error("优化任务未绑定指定模型");
  return api("optimization/jobs", payload);
}
export function searchResult(task, data, project) {
  if (task.kind === "shap") {
    if (data.model_id !== task.modelId || data.dataset_id !== task.datasetId)
      throw Error("SHAP 返回的模型或数据集与上游不一致");
    if (
      !Number.isInteger(data.sample_count) ||
      data.sample_count < 1 ||
      !["coupling_efficiency", "coupling_loss_db"].includes(data.target_name)
    )
      throw Error("SHAP 缺少有效样本数或目标量");
    const ranks = (data.importance || [])
      .filter((r) => task.paths.includes(r.feature) && Number.isFinite(r.mean_abs) && r.mean_abs >= 0)
      .map((r) => ({ path: r.feature, value: r.mean_abs }))
      .sort((a, b) => b.value - a.value);
    if (
      !ranks.length ||
      ranks.length !== task.paths.length ||
      new Set(ranks.map((r) => r.path)).size !== ranks.length
    )
      throw Error("SHAP 变量贡献不完整");
    return { ranks, sampleCount: data.sample_count, target: data.target_name };
  }
  const meta = data.metadata;
  if (meta?.surrogate_model_id !== task.modelId || meta.coarse_evaluation_source !== "surrogate")
    throw Error("实际搜索未使用上游模型，停止验证");
  const candidate = data.best_variables,
    baseline = meta.baseline_metrics?.coupling_efficiency,
    eff = data.best_metrics?.coupling_efficiency;
  if (
    !Number.isFinite(baseline) ||
    !Number.isFinite(eff) ||
    baseline < 0 ||
    baseline > 1 ||
    eff < 0 ||
    eff > 1 ||
    !candidate ||
    Object.keys(candidate).length !== task.paths.length
  )
    throw Error("优化结果缺少完整候选或基准指标");
  const changes = task.paths.map((path) => {
    const [i, key] = surfaceField(path),
      from = project.surfaces[i][key],
      to = candidate[path];
    if (
      !Number.isFinite(from) ||
      from <= 0 ||
      !Number.isFinite(to) ||
      Math.abs(to - from) > (Math.abs(from) * task.span) / 100 + 1e-9
    )
      throw Error("候选超出搜索范围或不完整：" + path);
    return { path, from, to };
  });
  return {
    baseline,
    eff,
    candidate,
    changes,
    kept: !!meta.selected_best_is_baseline,
    surrogateName:meta.surrogate_name,
    selectedPrediction:meta.selected_prediction,
    calls: meta.surrogate_objective_calls ?? "—",
    warnings: data.warnings || [],
  };
}
