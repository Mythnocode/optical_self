import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { snapshot, submit, result, api, datasetProgress } from "./api.js";
import { scanPlot, spots } from "./charts.js";

test("dataset live rate counts valid optical samples, not repeated attempts", () => {
  const text = datasetProgress("dataset.optics:10:8:4000:4", 50);
  assert.match(text, /8\/50.*80\.0%.*2\.0 条\/秒.*21 秒/);
  assert.match(datasetProgress("dataset.optics:10:0:4000:4", 50), /估算中/);
  assert.equal(datasetProgress("dataset.preparing", 50), "");
  assert.equal(datasetProgress("dataset.optics:4:5:10:2", 50), "");
});

const sample = JSON.parse(
  readFileSync(new URL("./default-simulation.json", import.meta.url)),
);
test("changing L2 leaves the source and other surfaces intact", () => {
  const payload = snapshot(sample, 4.122);
  assert.notEqual(payload.request_id, sample.request_id);
  assert.equal(payload.project.surfaces[2].radius_mm, 4.122);
  payload.project.surfaces[2].radius_mm = 4.088;
  assert.deepEqual(payload.project, sample.project);
});

test("API errors show validation details and tolerate non-JSON gateway failures", async (t) => {
  const responses = [
    Response.json({ detail: [{ loc: ["body", "span"], msg: "must be positive" }] }, { status: 422 }),
    new Response("<html>Unavailable</html>", { status: 503 }),
    Response.json({ data: null }),
    Response.json(null),
  ];
  t.mock.method(globalThis, "fetch", async () => responses.shift());
  await assert.rejects(api("test"), /body.span must be positive/);
  await assert.rejects(api("test"), /503/);
  await assert.rejects(api("test"), /缺少数据/);
  await assert.rejects(api("test"), /缺少数据/);
});

test("datasets require disjoint complete splits and finite physical results", async (t) => {
  let data = {
    dataset_id: "D",
    valid_sample_count: 3,
    failed_sample_count: 0,
    design_variable_paths: ["surfaces[2].radius_mm"],
    target_names: ["coupling_efficiency"],
    train_ids: ["a"],
    validation_ids: ["b"],
    test_ids: ["c"],
  };
  t.mock.method(globalThis, "fetch", async () => Response.json({ data }));
  assert.equal((await result({ kind: "dataset", id: "a" }, sample, {})).valid, 3);
  for (const bad of [
    { test_ids: ["a"] },
    { test_ids: [] },
    { valid_sample_count: 4 },
    { failed_sample_count: -1 },
    { design_variable_paths: ["surfaces[2].radius_mm", "surfaces[2].radius_mm"] },
  ]) {
    const previous = data;
    data = { ...data, ...bad };
    await assert.rejects(result({ kind: "dataset", id: "a" }, sample, {}), /不完整/);
    data = previous;
  }
});
test("scan prepares an L2 job and ignores missing samples when choosing the peak", async (t) => {
  const responses = [
    { prepared: true },
    { job_id: "scan-1" },
    { parameter_grid: [[4], [4.1], [4.2]], response_values: { coupling_efficiency: [0.54, null, 0.91] } },
  ];
  const fetcher = t.mock.method(globalThis, "fetch", async () => Response.json({ data: responses.shift() }));
  const task = { kind: "scan", lower: 4, upper: 4.2, points: 7 };
  const d = await submit(task, sample);
  assert.deepEqual(JSON.parse(fetcher.mock.calls[0].arguments[1].body).variables, [
    { path: "surfaces[2].radius_mm", lower: 4, upper: 4.2 },
  ]);
  assert.equal(fetcher.mock.calls[1].arguments[0], "/api/v1/scan/jobs");
  const output = await result({ ...task, id: d.job_id }, sample, {});
  assert.deepEqual(output.best, [4.2, 0.91]);
  assert.match(scanPlot({ ...task, ...output }), /91.00%/);
});
test("simulation keeps coupling and total coupling distinct", async (t) => {
  t.mock.method(globalThis, "fetch", async (_, options) =>
    options.method === "GET"
      ? Response.json({ data: { metadata: { trace_backends: ["cpp_native"] } } })
      : Response.json({
          data: {
            plot:
              JSON.parse(options.body).kind === "spot" ? { x: [0], y: [0], key_metrics: [] } : { rays: [{}] },
          },
        }),
  );
  const state = { metrics: { coupling_efficiency: 0.95, total_coupling_efficiency: 0.91 } };
  const out = await result({ kind: "simulation", id: "sim" }, sample, state);
  assert.equal(out.eff, 0.95);
  assert.equal(out.total, 0.91);
  assert.equal(out.trace, "C++");
  assert.doesNotMatch(spots(out.spot), /NaN|Infinity/);
  await assert.rejects(result({ kind: "simulation", id: "sim" }, sample, {}), /完整/);
});
import { predict } from "./api.js";
test("training uses the upstream dataset, rejects mismatched output and never lists demos", async (t) => {
  const calls = t.mock.method(globalThis, "fetch", async () => Response.json({ data: { job_id: "train" } }));
  await assert.rejects(submit({ kind: "training" }, sample), /未连接/);
  const task = { kind: "training", datasetId: "generated" };
  await submit(task, sample);
  assert.equal(calls.mock.callCount(), 1);
  let [url, opts] = calls.mock.calls[0].arguments;
  assert.equal(url, "/api/v1/training/joint/jobs");
  assert.equal(JSON.parse(opts.body).dataset_id, "generated");
  await assert.rejects(result(task, sample, {}), /不匹配/);
});
test("inference extracts project features at the probe radius and uses only upstream model IDs", async (t) => {
  const path = "surfaces[2].radius_mm";
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    let body = JSON.parse(opts.body);
    requests.push(body);
    if (url.endsWith("project-features"))
      return Response.json({ data: { features: { [path]: body.project.surfaces[2].radius_mm } } });
    return Response.json({
      data: {
        model_id: body.model_id,
        predictions: { coupling_efficiency: 0.44 },
        in_training_domain: false,
      },
    });
  });
  const out = await predict(
    { datasetId: "gen", paths: [path], modelIds: ["a", "b"] },
    snapshot(sample, 4.14),
  );
  assert.deepEqual(requests[0].feature_paths, [path]);
  assert.deepEqual(
    requests.slice(1).map((r) => [r.model_id, r.features[path]]),
    [
      ["a", 4.14],
      ["b", 4.14],
    ],
  );
  assert.equal(out.estimates[0].domain, false);
});

test("transient job reads recover without replaying submissions", async t => {
  let calls = 0;
  t.mock.method(globalThis,"fetch",async () => ++calls === 2 ?
    Response.json({data:{status:"completed"}}) : new Response("busy",{status:503}));
  assert.equal((await api("jobs/a")).status,"completed");
  await assert.rejects(api("jobs/a/cancel",{}),/503/);
  assert.equal(calls,3);
});
