import test from "node:test";
import assert from "node:assert/strict";
import {experimentContract, checkExperiment, effectiveExperiment, auditExperiment} from "./experiment.js";
import {prepare} from "./agent.js";
import {input} from "./flow.js";

const action = "bilstm_experiment";
test("complete experiment binds explicit GA settings, distinguishes goals and parameters", () => {
  const args = experimentContract("五百条样本跑三模型全流程，目标95%，用XGBoost做遗传优化，种群20，迭代10代，搜索范围±1%");
  assert.deepEqual(args,{count:500,surrogate:2,population:20,generations:10,span:1});
  for (const key of Object.keys(args)) {
    const bad = {action,...args};
    delete bad[key];
    assert.throws(()=>checkExperiment(args,[bad],false),new RegExp(key));
    bad[key]=args[key]+1;
    assert.throws(()=>checkExperiment(args,[bad],false),new RegExp(key));
  }
  checkExperiment(args,[{action,...args}],false);
  assert.throws(()=>checkExperiment(args,[{action,...args}],true),/总结/);
});
test("defaults are enforced, explicit model and training limit are preserved", () => {
  const args=experimentContract("BiLSTM 全流程，500条样本，训练60轮，遗传算法用随机森林做代理");
  assert.deepEqual(args,{count:500,epochs:60,surrogate:1});
  const en=experimentContract("Full experiment with 500 valid samples. Train BiLSTM, RF and XGBoost, then genetic optimization.");
  assert.deepEqual(en,{count:500});
  assert.throws(()=>checkExperiment(en,[{action,count:500,epochs:300,span:1}],false),/epochs/);
  assert.equal(experimentContract("如何运行三模型全流程？"),null);
  assert.equal(experimentContract("预测 L2"),null);
  assert.throws(()=>experimentContract("三模型全流程，100条和200条"),/多个/);
});
test("audit detects a wrong surrogate, wrong population and stale simulation", () => {
  const expected=effectiveExperiment({action,count:500},4.088);
  const outputs=new Map();
  const plan=prepare({graph:{n:[{t:0,id:0,x:0,y:0,r:4.088}],e:[]},source:0,uid:1,bottom:300},expected,outputs);
  const g=plan.graph;
  const [ds,train,pred,ga,sim]=plan.ids;
  const put=(id,extra)=>outputs.set(id,{...input(g,id,outputs),id:"job"+id,...extra});
  put(ds,{datasetId:"ds",valid:500,paths:["radius"]});
  const names=["BiLSTM","RF","XGBoost"];
  put(train,{modelIds:["m"],allowed:[true,true,true],comparison:Object.fromEntries(names.map((n,i)=>[n,{test:{r2:.9+i/100,mae:.03}}]))});
  put(pred,{estimates:names.map(name=>({name,value:.92}))});
  put(ga,{candidate:{"surfaces[2].radius_mm":4.1},surrogateName:"XGBoost",eff:.95});
  put(sim,{eff:.95});
  const check=()=>auditExperiment(g,plan,outputs,expected);
  assert.match(check(),/复核通过/);
  outputs.get(ga).population=31;
  assert.throws(check,/population/);
  outputs.get(ga).population=24;
  outputs.get(ga).surrogateName="RF";
  assert.throws(check,/模型/);
  outputs.get(ga).surrogateName="XGBoost";
  outputs.get(sim).eff=.88;
  assert.throws(check,/不一致/);
});
