/* Backend client for the existing FastAPI job envelopes. Only use same-origin routes. */
export async function api(route, body) {
  const response = await fetch("/api/v1/" + route, {
    method: body === undefined ? "GET" : "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(120000),
  });
  const result = await response.json();
  if (!response.ok || result.error)
    throw Error(result.error?.message || result.message || "请求失败 " + response.status);
  return result.data;
}

export async function loadProject() {
  const response = await fetch("/canvas-project", { cache: "no-store" });
  if (!response.ok) throw Error("无法读取示例项目");
  const sample = await response.json();
  if (sample.project.surfaces[2]?.metadata?.group_id !== "L2") throw Error("镜头结构与 L2 示例不匹配");
  return sample;
}

export function snapshot(sample, radius) {
  const request = structuredClone(sample);
  request.request_id = crypto.randomUUID();
  request.project.surfaces[2].radius_mm = radius;
  return request;
}

export async function submit(task, request) {
  if (task.kind === "training") {
    const { items } = await api("headless-datasets?limit=200");
    const data = items.find(
      (d) =>
        d.status === "ready" &&
        d.dataset_layout === "tabular" &&
        ["内置·780 nm 四透镜（1185 样本）", "内置演示·780 nm 四透镜八变量耦合"].includes(d.dataset_name),
    );
    if (!data) throw Error("找不到内置四透镜训练数据集，请检查后端演示数据。");
    task.samples = data.sample_count;
    return api("training/joint/jobs", {
      dataset_id: data.dataset_id,
      random_seed: 42,
      random_forest_hyperparameters: { n_estimators: 50 },
      xgboost_hyperparameters: { n_estimators: 50 },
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
  return api("simulation/jobs", request);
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
      !Number.isFinite(m?.coupling_efficiency)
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
  if (task.kind === "training") {
    const scores = [data.random_forest?.test_metrics?.r2, data.xgboost?.test_metrics?.r2];
    if (!scores.every(Number.isFinite)) throw Error("缺少测试集 R² 指标");
    return { scores };
  }
  let samples = data.parameter_grid
    .map(([x], i) => [x, data.response_values.coupling_efficiency[i]])
    .filter((pair) => pair.every(Number.isFinite));
  if (!samples.length) throw Error("扫描未返回有效样本");
  return { samples, best: samples.reduce((a, b) => (a[1] >= b[1] ? a : b)) };
}
