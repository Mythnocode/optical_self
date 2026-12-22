import { validate, node } from "./flow.js";

// Bind saved results to the actual server template and simulation options.
export async function projectKey(sample) {
  const canonical = (value) =>
    Array.isArray(value)
      ? value.map(canonical)
      : value && typeof value === "object"
        ? Object.fromEntries(
            Object.keys(value)
              .sort()
              .map((k) => [k, canonical(value[k])]),
          )
        : value;
  const bytes = new TextEncoder().encode(
    JSON.stringify(canonical({ project: sample.project, options: sample.options })),
  );
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function restoreWorkspace(stored, context) {
  const data = structuredClone(stored);
  if (!data?.g || !Array.isArray(data.records)) throw Error("画布记录格式错误");
  if (!data.mlVersion) for (const n of data.g.n || []) if (n.t === 5) n.builtin = true;
  validate(data.g);
  const matched = data.g.context === context;
  data.g.context = context;
  data.uid = Math.max(
    Number.isSafeInteger(data.uid) && data.uid >= 0 ? data.uid : 0,
    ...data.g.n.map((n) => n.id + 1),
  );
  for (const row of data.records)
    if (
      !Array.isArray(row) ||
      row.length !== 2 ||
      !Number.isSafeInteger(row[0]) ||
      !row[1] ||
      typeof row[1] !== "object" ||
      row[1].nodeId !== row[0] ||
      typeof row[1].signature !== "string"
    )
      throw Error("计算记录格式错误");
  data.records = matched ? data.records.filter(([id]) => node(data.g, id)) : [];
  const q = data.queue;
  data.queue =
    matched &&
    q &&
    Array.isArray(q.ids) &&
    Array.isArray(q.signatures) &&
    q.ids.length === q.signatures.length &&
    Number.isInteger(q.index) &&
    q.index >= 0 &&
    q.index < q.ids.length &&
    q.ids.every((id) => node(data.g, id)) &&
    q.signatures.every((s) => typeof s === "string") &&
    q.current?.nodeId === q.ids[q.index] &&
    typeof q.current.id === "string" &&
    !q.current.cancel
      ? q
      : null;
  data.resetResults = !matched;
  return data;
}
