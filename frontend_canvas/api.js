import { writeCandidate, submitSearch, searchResult } from "./search.js";

export function datasetProgress(stage, goal) {
  const match = /^dataset\.optics:(\d+):(\d+):(\d+):(\d+)$/.exec(stage);
  if (!match) return "";
  const [, attempts, valid, elapsed, workers] = match.map(Number);
  if (!attempts || valid > attempts || !elapsed || !workers) return "";
  const rate = valid * 1000 / elapsed;
  const remaining = Math.ceil((goal - valid) / rate);
  const eta = valid >= goal ? "正在写入" : valid < 3 ? "估算中" :
    "约剩 " + (remaining < 60 ? remaining + " 秒" : Math.ceil(remaining / 60) + " 分钟");
  return workers + " 路并行 · 通过 " + valid + "/" + goal + " · 有效率 " +
    (100 * valid / attempts).toFixed(1) + "% · " + rate.toFixed(1) + " 条/秒 · " + eta;
}
/* Backend client for the existing FastAPI job envelopes. Only use same-origin routes. */
export async function api(route, body) {
  // Only replay reads. A lost POST response may already have created a job.
  const retryRead = body === undefined && route.startsWith("jobs/");
  let response;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      response = await fetch("/api/v1/" + route, {
        method: body === undefined ? "GET" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(120000),
      });
      if (!retryRead || ![502, 503, 504].includes(response.status) || attempt === 2) break;
    } catch (e) {
      if (!retryRead || attempt === 2) throw e;
    }
    await new Promise(resolve => setTimeout(resolve, 400 * (attempt + 1)));
  }
  let result;
  try {
    result = await response.json();
  } catch {
    throw Error("服务返回了无效响应，HTTP " + response.status);
  }
  if (!response.ok || result?.error) {
    const detail = Array.isArray(result?.detail)
      ? result.detail.map((d) => (d.loc || []).join(".") + " " + d.msg).join("，")
      : result?.detail;
    throw Error(
      result?.error?.message ||
        (typeof detail === "string" && detail) ||
        result?.message ||
        "请求失败 " + response.status,
    );
  }
  if (!result || result.data == null) throw Error("服务响应缺少数据");
  return result.data;
}

export async function loadProject() {
  const response = await fetch("/canvas-project", { cache: "no-store", signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw Error("无法读取示例项目");
  const sample = await response.json();
  if (sample?.project?.surfaces?.[2]?.metadata?.group_id !== "L2") throw Error("镜头结构与 L2 示例不匹配");
  return sample;
}

export function snapshot(sample, radius, candidate = {}) {
  const request = structuredClone(sample);
  request.request_id = crypto.randomUUID();
  request.project.surfaces[2].radius_mm = radius;
  writeCandidate(request.project, candidate);
  return request;
}

export async function submit(task, request) {
  if (task.seq && task.kind === "training")
    return api("canvas-bilstm/train", {dataset_id:task.datasetId, epochs:task.epochs, seed:task.seed});
  if (task.seq && task.kind === "optimization")
    return api("canvas-bilstm/ga", {dataset_id:task.datasetId,model_id:task.modelId,radius:task.radius,
      seed:task.seed,span:task.span,population:task.population,generations:task.generations,surrogate:task.surrogate??0});
  if (["shap", "optimization"].includes(task.kind)) return submitSearch(api, task, request);
  if (task.kind === "dataset") {
    const prepared = await api("datasets/generation/prepare", {
      project: request.project,
      options: {
        family: task.seq ? "sequence" : "tabular",
        ...(task.seq ? {variable_paths:[0,2,4,6].flatMap(i=>["radius_mm","distance_to_next_mm"].map(k=>"surfaces["+i+"]."+k))} : {}),
        lens_count: 4,
        include_conic: false,
        dataset_name: "Canvas-" + (task.nodeId + 1) + "-" + request.request_id,
        sample_count: task.count,
        target: "耦合效率",
        sampling: "Latin Hypercube",
        precision: "257×257",
        validation_ratio: 0.15,
        random_seed: task.seed,
      },
      simulation_options: request.options,
    });
    if (prepared.base_project?.surfaces?.[2]?.radius_mm !== task.radius)
      throw Error("数据集基准与当前系统不一致");
    return api("canvas-dataset/jobs", prepared);
  }
  if (task.kind === "training") {
    if (!task.datasetId) {
      if (!task.builtin) throw Error("未连接生成的数据集");
      const { items } = await api("headless-datasets?limit=200");
      const data = items.find(
        (d) =>
          d.status === "ready" &&
          d.dataset_layout === "tabular" &&
          ["内置·780 nm 四透镜（1185 样本）", "内置演示·780 nm 四透镜八变量耦合"].includes(d.dataset_name),
      );
      if (!data) throw Error("找不到内置四透镜训练数据集，请检查后端演示数据。");
      task.samples = data.sample_count;
      task.datasetId = data.dataset_id;
    }
    return api("training/joint/jobs", {
      dataset_id: task.datasetId,
      random_seed: 42,
      random_forest_hyperparameters: { n_estimators: 100 },
      xgboost_hyperparameters: { n_estimators: 100 },
    });
  }
  if (task.kind === "scan") {
    const prepared = await api("scan/prepare", {
      simulation: request,
      config: { points: task.points, response: "耦合效率", scan_mode: "一维扫描", scale: "线性采样" },
      variables: [{ path: "surfaces[2].radius_mm", lower: task.lower, upper: task.upper }],
    });
    return api("scan/jobs", prepared);
  }
  return api(task.quantitative ? "canvas-bilstm/verify" : "simulation/jobs", request);
}

export async function result(task, request, status) {
  const id = encodeURIComponent(task.id);
  if (task.kind === "simulation") {
    const [ray, spot] = await Promise.all(
      ["ray_layout", "spot"].map((kind) =>
        api("simulation/jobs/" + id + "/presentation", { kind, project: request.project }),
      ),
    );
    let m = status.metrics;
    if (
      !ray.plot?.rays?.length ||
      !spot.plot?.x?.length ||
      !Number.isFinite(m?.total_coupling_efficiency) ||
      !Number.isFinite(m?.coupling_efficiency) ||
      m.total_coupling_efficiency < 0 ||
      m.total_coupling_efficiency > 1 ||
      m.coupling_efficiency < 0 ||
      m.coupling_efficiency > 1
    )
      throw Error("后端未返回完整光路、点列或效率指标。");
    // The loaded DLL can fall back on individual optical systems.
    const summary = await api("jobs/" + id + "/result-summary").catch(() => null);
    const backends = summary?.metadata?.trace_backends;
    const trace = Array.isArray(backends)
      ? backends
          .map((k) => (k === "cpp_native" ? "C++" : k === "python_full" ? "Python" : String(k)))
          .join(" / ")
      : "";
    return {
      trace,
      ray: ray.plot,
      spot: spot.plot,
      total: m.total_coupling_efficiency,
      eff: m.coupling_efficiency,
    };
  }
  const data = await api("jobs/" + id + "/result");
  if (["shap", "optimization"].includes(task.kind)) return searchResult(task, data, request.project);
  if (task.kind === "dataset") {
    if (
      !data.dataset_id ||
      !data.valid_sample_count ||
      !data.design_variable_paths?.length ||
      !data.target_names?.includes("coupling_efficiency")
    )
      throw Error("生成结果缺少数据集编号、有效样本或设计变量");
    const splits = [data.train_ids, data.validation_ids, data.test_ids];
    if (
      !Number.isInteger(data.valid_sample_count) ||
      data.valid_sample_count < 1 ||
      !Number.isInteger(data.failed_sample_count) ||
      data.failed_sample_count < 0 ||
      !splits.every((s) => Array.isArray(s) && s.length > 0) ||
      splits.flat().length !== data.valid_sample_count ||
      new Set(splits.flat()).size !== data.valid_sample_count ||
      !Array.isArray(data.design_variable_paths) ||
      new Set(data.design_variable_paths).size !== data.design_variable_paths.length
    )
      throw Error("数据集样本计数、划分或变量不完整");
    return {
      datasetId: data.dataset_id,
      valid: data.valid_sample_count,
      elapsedMs: data.metadata?.canvas_elapsed_ms,
      workers: data.metadata?.batch_workers,
      failed: data.failed_sample_count,
      paths: data.design_variable_paths,
      split: [data.train_ids.length, data.validation_ids.length, data.test_ids.length],
    };
  }
  if (task.kind === "training") {
    if (task.seq) {
      const metrics = data.metrics?.coupling_efficiency;
      if (data.dataset_id !== task.datasetId || !data.model_id || !Number.isFinite(metrics?.r2) ||
          !Number.isFinite(metrics?.mae) || data.numeric_feature_names?.length !== 11)
        throw Error("BiLSTM 模型、数据集或测试指标不匹配");
      return {datasetId:task.datasetId,modelIds:[data.model_id],scores:[metrics.r2],metrics,splitCounts:data.split_counts,
        comparison:data.comparison,allowed:data.allowed,epochsRun:data.epochs_run,bestEpoch:data.best_epoch};
    }
    if (!data.dataset_id || (task.datasetId && data.dataset_id !== task.datasetId))
      throw Error("训练返回的数据集与上游不匹配");
    const models = [data.random_forest, data.xgboost];
    if (models.some((m) => !m?.model_id || m.dataset_id !== data.dataset_id))
      throw Error("模型来源与训练数据集不一致");
    const scores = [data.random_forest?.test_metrics?.r2, data.xgboost?.test_metrics?.r2];
    if (!scores.every(Number.isFinite)) throw Error("缺少测试集 R² 指标");
    return {
      scores,
      modelIds: models.map((m) => m.model_id),
      datasetId: data.dataset_id,
      targets: models.map((m) => m.metadata?.target_names?.[0]),
    };
  }
  let samples = data.parameter_grid
    .map(([x], i) => [x, data.response_values.coupling_efficiency[i]])
    .filter((pair) => pair.every(Number.isFinite));
  if (!samples.length) throw Error("扫描未返回有效样本");
  return { samples, best: samples.reduce((a, b) => (a[1] >= b[1] ? a : b)) };
}

// Inference is synchronous in FastAPI. Extract the same design variables used in the dataset.
export async function predict(task, request) {
  if (task.seq) {
    const model_id=task.modelIds[0];
    const d=await api("canvas-bilstm/predict",{model_id,dataset_id:task.datasetId,radius:task.radius});
    const value=d.predictions?.coupling_efficiency;
    if (d.model_id!==model_id || !Number.isFinite(value) || value<0 || value>1)
      throw Error("BiLSTM 预测无效或超出物理范围，请检查训练样本与轮数");
    if (d.comparison) {
      const estimates=["BiLSTM","RF","XGBoost"].map(name=>({name,value:d.comparison[name]}));
      if(estimates.some(e=>!Number.isFinite(e.value))) throw Error("三模型预测结果不完整");
      return {estimates};
    }
    return {estimates:[{value}],attention:d.attention};
  }
  if (!task.datasetId || !task.paths?.length || task.modelIds?.length !== 2) throw Error("缺少训练产物");
  const { features } = await api("models/project-features", {
    project: request.project,
    feature_paths: task.paths,
  });
  if (!task.paths.every((k) => Number.isFinite(features?.[k]))) throw Error("项目特征不完整");
  const estimates = [];
  for (const model_id of task.modelIds) {
    try {
      const d = await api("models/" + encodeURIComponent(model_id) + "/predict", { model_id, features });
      if (
        d.model_id !== model_id ||
        !Number.isFinite(d.predictions?.coupling_efficiency) ||
        d.predictions.coupling_efficiency < 0 ||
        d.predictions.coupling_efficiency > 1
      )
        throw Error("模型不匹配或缺少耦合效率");
      estimates.push({
        value: d.predictions.coupling_efficiency,
        domain: d.in_training_domain,
        warnings: d.warnings || [],
      });
    } catch (err) {
      estimates.push({ error: err.message });
    }
  }
  if (estimates.every((e) => e.error)) throw Error(estimates.map((e) => e.error).join("；"));
  return { estimates };
}
