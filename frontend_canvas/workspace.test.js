import test from "node:test";
import assert from "node:assert/strict";
import { projectKey, restoreWorkspace } from "./workspace.js";
import { input, read } from "./flow.js";

function saved() {
  const g = {
    context: "template-A",
    n: [
      { id: 0, t: 0, r: 4.1 },
      { id: 1, t: 1 },
    ],
    e: [[0, 1]],
  };
  const task = { ...input(g, 1, new Map()), id: "job-1" };
  return {
    g,
    uid: null,
    mlVersion: 1,
    records: [[1, task]],
    queue: { ids: [1], signatures: ["fingerprint"], index: 0, current: task },
  };
}
test("workspace retains valid results and resumes submitted jobs for an unchanged template", () => {
  const stored = saved();
  const data = restoreWorkspace(stored, "template-A");
  assert.equal(data.uid, 2);
  assert.equal(data.records.length, 1);
  assert.equal(data.queue.current.id, "job-1");
  assert.ok(read(data.g, 1, new Map(data.records)));
  assert.notEqual(data.g, stored.g);
});
test("a changed template or simulation options invalidates saved results and running jobs", () => {
  const stored = saved();
  const data = restoreWorkspace(stored, "template-B");
  assert.deepEqual(data.g.n, stored.g.n);
  assert.deepEqual(data.records, []);
  assert.equal(data.queue, null);
  assert.equal(read(data.g, 1, new Map(stored.records)), undefined);
  assert.equal(data.resetResults, true);
  delete stored.g.context;
  assert.equal(restoreWorkspace(stored, "template-A").resetResults, true);
});
test("corrupt workspace data is rejected and cancelled or invalid queues never resume", () => {
  for (const data of [null, {}, { ...saved(), records: [null] }, { ...saved(), records: [[1, {}]] }])
    assert.throws(() => restoreWorkspace(data, "template-A"));
  for (const queue of [
    {},
    { ...saved().queue, index: 10 },
    { ...saved().queue, ids: [999] },
    { ...saved().queue, current: { ...saved().queue.current, cancel: true } },
  ])
    assert.equal(restoreWorkspace({ ...saved(), queue }, "template-A").queue, null);
  for (const modify of [(g) => (g.n[1].width = -1), (g) => (g.n[1].factor = 0), (g) => (g.e = [null])]) {
    const data = saved();
    modify(data.g);
    assert.throws(() => restoreWorkspace(data, "template-A"));
  }
});
test("template identity ignores object key order and request IDs but includes physical inputs", async () => {
  const a = {
    project: { surfaces: [{ radius_mm: 4 }], wavelength: 780 },
    options: { precision: 257 },
    request_id: "a",
  };
  const key = await projectKey(a);
  assert.equal(
    key,
    await projectKey({
      options: { precision: 257 },
      project: { wavelength: 780, surfaces: [{ radius_mm: 4 }] },
      request_id: "b",
    }),
  );
  assert.notEqual(key, await projectKey({ ...a, options: { precision: 513 } }));
  assert.notEqual(key, await projectKey({ ...a, project: { ...a.project, wavelength: 532 } }));
});
