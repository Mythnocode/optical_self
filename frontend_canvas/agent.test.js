import test from "node:test";
import assert from "node:assert/strict";
import { parseReply, prepare } from "./agent.js";
import { input, read, validate } from "./flow.js";

function setup() {
  return { graph: { n: [{ id: 0, t: 0, x: 100, y: 50, r: 4.088 }], e: [] }, source: 0, uid: 1, bottom: 400 };
}

test("prediction plan after prose reuses the selected trained branch and refreshes node #8", () => {
  const plan = '{"reply":"将对 L2 = 4.088 mm 做模型预测，并用基准仿真核对","steps":[{"action":"predict","probe":4.088},{"action":"simulate"}]}';
  const prefix = "我将用当前半径 L2 = 4.088 mm 做模型预测，并对同一参数做基准仿真以核对预测值。\n\n";
  const parsed = parseReply(prefix + plan);
  assert.deepEqual(parsed, JSON.parse(plan));
  assert.deepEqual(parseReply(prefix + "\x60\x60\x60json\n"+plan+"\n\x60\x60\x60"),parsed);
  const state = {...setup(), uid:8, data:6, train:5, prediction:7};
  const graph = state.graph;
  graph.n.push({id:6,t:7,count:1000,seed:42,x:0,y:400},{id:5,t:5,x:400,y:400},{id:7,t:8,x:800,y:400});
  graph.e = [[0,6],[6,5],[5,7]];
  const outputs = new Map();
  outputs.set(6,{...input(graph,6,outputs),id:"dataset-job",datasetId:"d",valid:1000,paths:["x"]});
  outputs.set(5,{...input(graph,5,outputs),id:"training-job",modelIds:["rf","xgb"]});
  outputs.set(7,{signature:"outdated"});
  const update = prepare(state,parsed.steps[0],outputs);
  assert.deepEqual(update.ids,[7]);
  const task = input(update.graph,7,outputs);
  assert.equal(task.radius,4.088);
  assert.deepEqual(task.modelIds,["rf","xgb"]);
  outputs.set(7,{...task,estimates:[{value:0.92},{value:0.91}]});
  const next = prepare({...state,...update},parsed.steps[1],outputs);
  assert.equal(read(next.graph,7,outputs).estimates[0].value,0.92);
});

test("mixed replies fail closed on malformed, ambiguous and unsupported plans", () => {
  const plan = '{"reply":"执行","steps":[{"action":"predict"}]}';
  for (const bad of [plan+plan, plan.slice(0,-1), plan+" 其他文字", "["+plan+"]",
    plan.replace("predict","execute_api"),plan.replace('"predict"','"predict","probe":9')])
    assert.throws(()=>parseReply("我将运行预测。\n"+bad));
  assert.deepEqual(parseReply("请先确认 L2 的值。").steps,[]);
  assert.deepEqual(parseReply("以下仅为示例，不要执行。\n"+plan).steps,[]);
});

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

test("BiLSTM experiment shares training, isolates tabular data and invalidates stale results", () => {
  const state = setup(), outputs = new Map();
  const rf = prepare(state, {action:"predict"}, outputs);
  const params = {action:"bilstm_experiment",count:50,epochs:6,population:6,generations:3};
  const {steps} = parseReply(JSON.stringify({steps:[params]}));
  const plan = prepare({...state,...rf},steps[0],outputs);
  const {graph,ids} = plan;
  assert.deepEqual(ids.map(id=>graph.n.find(n=>n.id===id).t),[7,5,8,9,1]);
  const [data,train,pred,ga] = ids;
  const put=(id,extra)=>outputs.set(id,{...input(graph,id,outputs),id:"job-"+id,...extra});
  put(data,{datasetId:"seq",valid:50,paths:["radius"]});
  put(train,{modelIds:["bilstm-123"]});
  put(pred,{estimates:[{value:0.9}]});
  assert.equal(input(graph,ga,outputs).modelId,"bilstm-123");
  const switched=prepare({...state,...plan},{action:"bilstm_verify",surrogate:2},outputs);
  assert.equal(input(switched.graph,ga,outputs).surrogate,2);
  assert.notEqual(input(switched.graph,ga,outputs).signature,input(graph,ga,outputs).signature);
  assert.deepEqual(switched.ids,ids.slice(3));
  assert.deepEqual(prepare({...state,...plan},{action:"bilstm_verify"},outputs).ids,ids.slice(3));
  assert.deepEqual(prepare({...state,...plan,data},{action:"predict"},outputs).ids,rf.ids);
  const changed=prepare({...state,...plan},{action:"bilstm_predict",epochs:7},outputs);
  assert.deepEqual(changed.ids,[train,pred]);
  assert.equal(read(changed.graph,pred,outputs),undefined);
  graph.e=graph.e.filter(e=>e[1]!==train);
  graph.e.push([rf.ids[0],train]);
  assert.throws(()=>validate(graph),/混接/);
});

test("generic optimize reuses the selected BiLSTM training branch", () => {
  const state = setup(), outputs = new Map();
  const experiment = prepare(state, {action:"bilstm_experiment",count:50,epochs:6,population:6,generations:3}, outputs);
  const data = experiment.ids[0], train = experiment.ids[1];
  const put = (id, extra) => outputs.set(id, {...input(experiment.graph,id,outputs), id:"job-"+id, ...extra});
  put(data, {datasetId:"seq",valid:50,paths:["radius"]});
  put(train, {modelIds:["bilstm-1"],paths:["radius"],comparison:{BiLSTM:{test:{r2:.9,mae:.1}},RF:{test:{r2:.8,mae:.2}},XGBoost:{test:{r2:.85,mae:.15}}},allowed:[true,true,true]});
  const selected = {...state,...experiment,train};
  const next = prepare(selected, {action:"optimize",span:1,budget:60}, outputs);
  assert.equal(next.graph.n.filter(n=>n.t===7).length,1);
  assert.equal(next.graph.n.filter(n=>n.t===5).length,1);
  assert.equal(next.graph.n.find(n=>n.t===9).span,1);
  assert.deepEqual(next.ids,[experiment.ids[3]]);
});
test("BiLSTM AI bounds are checked before editing",()=>{
  for(const args of [{count:19},{population:3},{generations:101},{epochs:301},{seed:-1},{surrogate:3}])
    assert.throws(()=>parseReply(JSON.stringify({steps:[{action:"bilstm_experiment",...args}]})),/范围/);
});

test("automatic GA excludes disqualified models and breaks R² ties on MAE", async () => {
  const {chooseSurrogate} = await import("./flow.js");
  const metric = (r2,mae) => ({test:{r2,mae}});
  const fit = {allowed:[true,false,true],comparison:{
    XGBoost:metric(.98,.02), RF:metric(.99,.01), BiLSTM:metric(.98,.04)
  }};
  assert.equal(chooseSurrogate({surrogate:-1}, fit),2);
  assert.equal(chooseSurrogate({surrogate:0}, fit),0);
  assert.equal(chooseSurrogate({surrogate:-1}, {...fit,allowed:[]}),-1);
});

test("clear_canvas removes experiment branches and keeps a clean optical system", () => {
  const first = prepare(setup(), {action:"bilstm_experiment",count:50,epochs:6}, new Map());
  const outputs = new Map([[first.selected,{id:"opt",signature:"stale"}]]);
  const state = {...setup(),...first};
  state.graph.context = "ctx";
  const cleared = prepare(state, {action:"clear_canvas"}, outputs);
  validate(cleared.graph);
  assert.equal(cleared.graph.n.length,1);
  assert.equal(cleared.graph.n[0].t,0);
  assert.deepEqual(cleared.graph.e,[]);
  assert.equal(cleared.ids.length,0);
  assert.equal(outputs.size,0);
  assert.equal(cleared.cleared,true);
  assert.equal(parseReply('{"reply":"清除画布","steps":[{"action":"clear_canvas"}]}').steps[0].action,"clear_canvas");
});
