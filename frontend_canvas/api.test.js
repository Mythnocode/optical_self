import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { snapshot, submit, result } from "./api.js";
import { scanPlot, spots } from "./charts.js";

const sample = JSON.parse(
  readFileSync(new URL("../frontend_web/src/domain/default-simulation.json", import.meta.url)),
);
test("changing L2 leaves the source and other surfaces intact", () => {
  const payload = snapshot(sample, 4.122);
  assert.notEqual(payload.request_id, sample.request_id);
  assert.equal(payload.project.surfaces[2].radius_mm, 4.122);
  payload.project.surfaces[2].radius_mm = 4.088;
  assert.deepEqual(payload.project, sample.project);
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
