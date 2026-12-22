import test from "node:test";
import assert from "node:assert/strict";
import { node, validate, checkEdge, fork, input, read, plan, defaults } from "./flow.js";

function example() {
  return {
    n: [0, 1, 2, 3, 4, 5].map((t, id) => ({
      id,
      t,
      x: 0,
      y: 0,
      ...(t === 0 ? { r: 4.088 } : t === 3 ? defaults : {}),
    })),
    e: [
      [0, 1],
      [1, 2],
      [0, 3],
      [1, 4],
    ],
  };
}
test("targets follow incoming edges and share one optical job", () => {
  const g = example();
  assert.deepEqual(plan(g, [4, 2]), [1]);
  assert.deepEqual(plan(g, [0]), [1, 3]);
  assert.throws(() => plan(g, [5]), /缺少输入/);
  g.n[5].builtin = true;
  assert.deepEqual(plan(g, [5]), [5]);
  g.e.shift();
  assert.throws(() => plan(g, [2]), /缺少输入/);
  g.e.push([3, 1]);
  assert.deepEqual(plan(g, [4, 2, 0]), [3, 1]);
});
test("invalid wiring cannot silently fall back to the selected system", () => {
  const g = example();
  validate(g);
  assert.throws(() => checkEdge(g, 3, 1), /已有输入/);
  assert.throws(() => checkEdge(g, 4, 0), /循环/);
  assert.throws(() => checkEdge(g, 3, 5), /不兼容/);
  assert.throws(() => checkEdge(g, 0, 0));
  g.e = [];
  assert.equal(input(g, 1, new Map()), null);
  assert.throws(() => plan(g, [4]));
});
test("system forks have independent settings, edges, and outputs", () => {
  const g = example();
  let uid = 10;
  const next = fork(g, 0, () => uid++, 500);
  validate(g);
  assert.deepEqual(plan(g, [next]), [11, 12]);
  assert.deepEqual(plan(g, [0, next]), [1, 3, 11, 12]);
  const results = new Map();
  for (let id of [1, 3, 11, 12]) results.set(id, { ...input(g, id, results), id: "job-" + id });
  assert.equal(read(g, 13, results).id, "job-11");
  node(g, 12).points = 11;
  assert.equal(read(g, 12, results), undefined);
  assert.ok(read(g, 11, results));
  node(g, next).r = 4.14;
  assert.equal(read(g, 13, results), undefined);
  assert.equal(read(g, 2, results).radius, 4.088);
  assert.equal(read(g, 3, results).points, 7);
});
test("scan output drives validation without mutating the baseline", () => {
  const g = example(),
    cache = new Map();
  g.e[0] = [3, 1];
  assert.equal(input(g, 1, cache), null);
  cache.set(3, { ...input(g, 3, cache), id: "scan-a", best: [4.09, 0.94] });
  let task = input(g, 1, cache);
  assert.equal(task.radius, 4.09);
  assert.equal(node(g, 0).r, 4.088);
  cache.set(1, task);
  assert.equal(read(g, 4, cache).radius, 4.09);
  cache.get(3).id = "scan-b";
  assert.equal(read(g, 4, cache), undefined);
  g.e[0] = [0, 1];
  assert.equal(read(g, 2, cache), undefined);
});
test("copying a subbranch retains external input without sharing computed results", () => {
  const g = example();
  let uid = 20;
  fork(g, 1, () => uid++, 500);
  assert.deepEqual(plan(g, [21, 22]), [20]);
  assert.deepEqual(plan(g, [2, 21]), [1, 20]);
  const results = new Map([[1, input(g, 1, new Map())]]);
  assert.equal(read(g, 22, results), undefined);
});
import { executionPlan, dataDefaults } from "./flow.js";
function experiment() {
  const g = example();
  g.n.push({ t: 7, id: 6, ...dataDefaults, x: 0, y: 0 }, { t: 8, id: 7, x: 0, y: 0 });
  g.e.push([0, 6], [6, 5], [5, 7]);
  validate(g);
  return g;
}
test("prediction follows dataset and training identities and reuses valid parents", () => {
  const g = experiment(),
    out = new Map();
  assert.deepEqual(executionPlan(g, [7], out), [6, 5, 7]);
  assert.equal(input(g, 5, out), null);
  out.set(6, {
    ...input(g, 6, out),
    id: "gen",
    valid: 160,
    datasetId: "dataset-A",
    paths: ["surfaces[2].radius_mm"],
  });
  assert.equal(input(g, 5, out).datasetId, "dataset-A");
  assert.deepEqual(executionPlan(g, [7], out), [5, 7]);
  out.set(5, { ...input(g, 5, out), id: "train", modelIds: ["rf", "xgb"] });
  out.set(7, input(g, 7, out));
  assert.deepEqual(executionPlan(g, [7], out), [7]);
  assert.deepEqual(executionPlan(g, [6, 7], out), [6, 5, 7]);
  assert.deepEqual(executionPlan(g, [5, 7], out), [5, 7]);
  node(g, 7).probe = 4.11;
  assert.equal(read(g, 7, out), undefined);
  assert.deepEqual(input(g, 7, out).modelIds, ["rf", "xgb"]);
  assert.equal(input(g, 7, out).radius, 4.11);
  assert.equal(node(g, 0).r, 4.088);
  assert.deepEqual(executionPlan(g, [7], out), [7]);
  out.get(6).datasetId = "dataset-B";
  assert.deepEqual(executionPlan(g, [7], out), [5, 7]);
  assert.equal(read(g, 5, out), undefined);
  node(g, 6).seed++;
  assert.deepEqual(executionPlan(g, [7], out), [6, 5, 7]);
});
test("a disconnected ML branch cannot consume implicit data", () => {
  const g = experiment();
  g.e = g.e.filter(([from]) => from !== 6);
  assert.throws(() => plan(g, [7]), /缺少输入/);
  assert.equal(input(g, 5, new Map()), null);
  assert.throws(() => checkEdge(g, 0, 5), /不兼容/);
});
test("changing source or duplicating a system isolates generated datasets", () => {
  const g = experiment(),
    out = new Map([[6, { ...input(g, 6, new Map()), datasetId: "a", id: "a" }]]);
  let uid = 20;
  let other = fork(g, 0, () => uid++, 100);
  const newData = plan(g, [other]).find((id) => node(g, id).t === 7);
  assert(!read(g, newData, out));
  node(g, other).r = 4.19;
  assert.equal(input(g, newData, out).radius, 4.19);
  assert.equal(read(g, 6, out).datasetId, "a");
  node(g, 0).r = 4.05;
  assert(!read(g, 6, out));
});
