import test from "node:test";
import assert from "node:assert/strict";
import { input, read, validate, executionPlan, checkEdge, dataDefaults } from "./flow.js";
import { settings, searchResult, submitSearch } from "./search.js";
import { snapshot } from "./api.js";

const paths = ["surfaces[0].radius_mm", "surfaces[2].radius_mm"];
function trained() {
  const g = {
    n: [0, 7, 5, 10, 9, 1, 2, 4].map((t, id) => ({
      t,
      id,
      x: 0,
      y: 0,
      ...(t === 0
        ? { r: 4.088 }
        : t === 7
          ? dataDefaults
          : [9, 10].includes(t)
            ? { ...settings, top: 1 }
            : {}),
    })),
    e: [
      [0, 1],
      [1, 2],
      [2, 3],
      [3, 4],
      [4, 5],
      [5, 6],
      [5, 7],
    ],
  };
  validate(g);
  const out = new Map();
  const save = (id, data) => out.set(id, { ...input(g, id, out), id: "job-" + id, ...data });
  save(1, { datasetId: "D", valid: 160, paths });
  save(2, { modelIds: ["rf", "xgb"] });
  return { g, out, save };
}
test("shared verification reuses upstream jobs and invalidates only affected outputs", () => {
  const { g, out, save } = trained();
  const steps = () => executionPlan(g, [6, 7], out);
  assert.deepEqual(steps(), [3, 4, 5]);
  save(3, { ranks: paths.map((path, i) => ({ path, value: 2 - i })) });
  assert.deepEqual(steps(), [4, 5]);
  assert.deepEqual(input(g, 4, out).paths, [paths[0]]);
  save(4, { candidate: { [paths[0]]: 5.15 }, baseline: 0.5, eff: 0.9 });
  assert.deepEqual(steps(), [5]);
  assert.deepEqual(executionPlan(g, [4, 6], out), [4, 5]);
  assert.equal(input(g, 5, out).radius, 4.088);
  assert.equal(input(g, 5, out).candidate[paths[0]], 5.15);
  g.n[4].span = 3;
  assert.deepEqual(steps(), [4, 5]);
  g.n[3].model = 0;
  assert.deepEqual(steps(), [3, 4, 5]);
  assert.equal(input(g, 3, out).modelId, "rf");
  assert.equal(read(g, 4, out), undefined);
});
test("direct optimization uses all training paths and the selected model", () => {
  const { g, out } = trained();
  g.e[3] = [2, 4];
  g.n[4].model = 0;
  validate(g);
  assert.equal(input(g, 4, out).modelId, "rf");
  assert.deepEqual(input(g, 4, out).paths, paths);
  assert.throws(() => checkEdge(g, 1, 3), /不兼容/);
});

test("removing an old result at rerun start makes its entire downstream unavailable", () => {
  const { g, out, save } = trained();
  save(3, { ranks: paths.map((path, i) => ({ path, value: 2 - i })) });
  save(4, { candidate: { [paths[0]]: 5.15 }, baseline: 0.5, eff: 0.9 });
  save(5, { eff: 0.9 });
  assert.ok(read(g, 7, out));
  out.delete(3);
  assert.equal(read(g, 4, out), undefined);
  assert.equal(read(g, 5, out), undefined);
  assert.equal(read(g, 7, out), undefined);
  assert.deepEqual(executionPlan(g, [7], out), [3, 4, 5]);
  assert.ok(read(g, 2, out));
});
test("SHAP ranks must match training artifacts and cover every path once", () => {
  const { g, out } = trained();
  const task = input(g, 3, out);
  const data = {
    model_id: "xgb",
    dataset_id: "D",
    sample_count: 80,
    target_name: "coupling_loss_db",
    importance: paths.map((feature, i) => ({ feature, mean_abs: i })),
  };
  assert.equal(searchResult(task, data).ranks[0].path, paths[1]);
  for (const change of [
    { dataset_id: "other" },
    { model_id: "rf" },
    { sample_count: 0 },
    { target_name: "unknown" },
    { importance: Array(2).fill(data.importance[0]) },
  ])
    assert.throws(() => searchResult(task, { ...data, ...change }));
});
const project = { surfaces: [{ radius_mm: 5.11 }, {}, { radius_mm: 4.088, distance_to_next_mm: 2 }] };
test("optimizer bounds use precise project baseline and bind the selected model", async () => {
  const api = async (route, body) => {
    if (route === "optimization/presentation") return { variables: [{ path: paths[1], current: "4.09" }] };
    if (route === "optimization/prepare") {
      const [v] = body.variables;
      assert.equal(v.current, 4.088);
      assert.equal(v.lower, 4.088 - (4.088 * 2) / 100);
      assert.equal(body.config.surrogate_model_id, "xgb");
      return { opt_options: { mode: "ml_inverse_prediction", surrogate_model_id: "xgb" } };
    }
    assert.equal(route, "optimization/jobs");
    return "submitted";
  };
  assert.equal(
    await submitSearch(api, { modelId: "xgb", paths: [paths[1]], span: 2, budget: 60 }, { project }),
    "submitted",
  );
});
test("reject wrong model, incomplete, invalid and out-of-bounds candidates", () => {
  const task = { paths, modelId: "xgb", span: 2 };
  const metadata = {
    surrogate_model_id: "xgb",
    coarse_evaluation_source: "surrogate",
    baseline_metrics: { coupling_efficiency: 0.5 },
  };
  const best_variables = { [paths[0]]: 5.12, [paths[1]]: 4.09 };
  const data = { metadata, best_variables, best_metrics: { coupling_efficiency: 0.8 } };
  assert.deepEqual(searchResult(task, data, project).candidate, best_variables);
  for (const eff of [-0.1, 1.1, NaN])
    assert.throws(() => searchResult(task, { ...data, best_metrics: { coupling_efficiency: eff } }, project));
  assert.throws(() =>
    searchResult(task, { ...data, metadata: { ...metadata, surrogate_model_id: "rf" } }, project),
  );
  for (const bad of [
    { [paths[0]]: 5.1 },
    { ...best_variables, [paths[1]]: NaN },
    { ...best_variables, [paths[0]]: 6 },
  ])
    assert.throws(() => searchResult(task, { ...data, best_variables: bad }, project));
});
test("verification writes precise radii and thickness into a separate snapshot", () => {
  const candidate = {
    [paths[0]]: 5.123456789,
    [paths[1]]: 4.09456789,
    "surfaces[2].distance_to_next_mm": 2.012345,
  };
  const { surfaces } = snapshot({ project }, 4.088, candidate).project;
  assert.equal(surfaces[0].radius_mm, 5.123456789);
  assert.deepEqual(surfaces[2], { radius_mm: 4.09456789, distance_to_next_mm: 2.012345 });
  assert.equal(project.surfaces[2].radius_mm, 4.088);
  assert.equal(project.surfaces[2].distance_to_next_mm, 2);
});
