import test from "node:test";
import assert from "node:assert/strict";
import { parseReply, prepare } from "./agent.js";
import { input, read, validate } from "./flow.js";

function setup() {
  return { graph: { n: [{ id: 0, t: 0, x: 100, y: 50, r: 4.088 }], e: [] }, source: 0, uid: 1, bottom: 400 };
}

test("planner rejects unknown tools, injected keys, oversized plans and invalid numbers", () => {
  for (const bad of [
    '{"action":"execute_api"}',
    '{"action":"simulate","path":"/admin"}',
    '{"action":"radius","radius":3}',
    '{"action":"dataset","count":50.5}',
    '{"action":"scan","lower":4.8,"upper":4.1}',
    '{"action":"train","__proto__":{}}',
    '{"action":"verify","budget":"30"}',
    '{"action":"radius"}',
  ])
    assert.throws(() => parseReply('{"steps":[{"action":"fork"},' + bad + "]}"));
  assert.throws(() => parseReply(JSON.stringify({ steps: Array(11).fill({ action: "simulate" }) })));
  assert.deepEqual(parseReply("这里是分析。").steps, []);
  assert.equal(parseReply('```json\n{"steps":[{"action":"verify"}]}\n```').steps.length, 1);
});

test("experiment prepares a valid connected branch without modifying the original", () => {
  const state = setup();
  const plan = prepare(state, { action: "experiment", count: 50, model: 0, top: 3, budget: 30 }, new Map());
  assert.deepEqual(state, setup());
  validate(plan.graph);
  assert.deepEqual(
    plan.ids.map((id) => plan.graph.n[id].t),
    [7, 5, 10, 9, 1],
  );
  assert.equal(plan.graph.n[1].count, 50);
  assert.equal(plan.graph.n[3].model, 0);
  assert.equal(plan.graph.n[4].top, 3);
  const again = prepare({ ...state, ...plan }, { action: "verify" }, new Map());
  assert.equal(again.uid, plan.uid);
  assert.deepEqual(again.ids, plan.ids);
});

test("peak verification reuses only a matching scan and fork preserves the base", () => {
  const state = setup(),
    outputs = new Map();
  const scan = prepare(state, { action: "scan", points: 5 }, outputs);
  const task = input(scan.graph, scan.selected, outputs);
  outputs.set(scan.selected, { ...task, id: "scan", best: [4.2, 0.8] });
  const peak = prepare({ ...state, ...scan }, { action: "peak" }, outputs);
  assert.deepEqual(peak.ids, [peak.selected]);
  assert.equal(input(peak.graph, peak.selected, outputs).radius, 4.2);
  const updated = prepare({ ...state, ...peak }, { action: "peak", points: 11 }, outputs);
  assert.deepEqual(updated.ids, [scan.selected, peak.selected]);
  assert.equal(read(updated.graph, scan.selected, outputs), undefined);
  const copy = prepare({ ...state, ...peak }, { action: "fork" }, outputs);
  const changed = prepare(
    { ...state, ...copy, source: copy.selected },
    { action: "radius", radius: 4.1 },
    outputs,
  );
  assert.equal(changed.graph.n[0].r, 4.088);
  assert.equal(changed.graph.n[copy.selected].r, 4.1);
});
