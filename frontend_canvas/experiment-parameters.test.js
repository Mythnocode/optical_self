import test from "node:test";
import assert from "node:assert/strict";
import {experimentContract, experimentRanges} from "./experiment-parameters.js";
import {parseReply} from "./agent.js";

const cases = [
  ["两百条，训练八十轮，种群二十四，十二代，随机种子四十二", {count:200,epochs:80,population:24,generations:12,seed:42}],
  ["一千零二十四个样本，训练一百零五轮", {count:1024,epochs:105}],
  ["５００条样本，种子＝４２，训练６０轮", {count:500,seed:42,epochs:60}],
  ["1,000 samples, train for sixty epochs, population size twenty-four, ten generations", {count:1000,epochs:60,population:24,generations:10}],
  ["five hundred samples, seed forty-two, epochs eighty", {count:500,seed:42,epochs:80}],
  ["样本数量为500，训练轮数60，遗传代数10，种群大小20", {count:500,epochs:60,generations:10,population:20}],
  ["dataset size 500, training epochs 60, ga iterations 10", {count:500,epochs:60,generations:10}],
  ["目标效率95%，搜索范围百分之一点五，预测半径四点零八八毫米", {span:1.5,probe:4.088}],
  ["search range +/- one point five percent, probe radius four point zero eight eight mm", {span:1.5,probe:4.088}],
  ["目标95%，预测置信度99%", {}],
  ["500条，改成600条，训练60轮，改成80轮", {count:600,epochs:80}],
  ["样本数500，改成600，改成700", {count:700}],
  ["500条，最终用600条，训练60轮，最终按80轮", {count:600,epochs:80}],
  ["样本数不是500条，而是600条", {count:600}],
  ["不要500条，改成600条", {count:600}],
  ["不要60轮，训练80轮", {epochs:80}],
  ["代理模型不要RF，改成XGBoost", {surrogate:2}],
  ["不用RF做代理，用XGBoost做遗传优化", {surrogate:2}],
  ["代理模型RF，改成BiLSTM", {surrogate:0}],
  ["surrogate random forest, change to xgboost", {surrogate:2}],
  ["surrogate not RF, use XGBoost for genetic optimization", {surrogate:2}],
  ["代理模型自动选择最佳模型", {surrogate:-1}],
  ["自动选最优模型做GA", {surrogate:-1}],
  ["500条，500条样本，种群20，population size20", {count:500,population:20}],
  ["种子0，样本数20，训练1轮，种群4，1代，范围±0.1%，probe3.5mm", {seed:0,count:20,epochs:1,population:4,generations:1,span:.1,probe:3.5}],
  ["count2000，seed1000000000，epochs300，population100，generations100，span5%，probe5mm", {count:2000,seed:1e9,epochs:300,population:100,generations:100,span:5,probe:5}],
  ["训练60轮，改成训练80轮", {epochs:80}],
  ["训练轮数60，训练轮数改为80", {epochs:80}],
  ["搜索范围±2%，改成±1.5%", {span:1.5}],
  ["预测半径4mm，改成4.088mm", {probe:4.088}],
  ["训练六十轮，遗传算法迭代十轮", {epochs:60,generations:10}],
  ["遗传算法迭代十轮，训练六十轮", {epochs:60,generations:10}],
  ["样本数500，改成600条，改成700条", {count:700}],
  ["搜索范围百分之零点五", {span:.5}],
  ["span .5%, seed 1e3, count 5e2", {span:.5,seed:1000,count:500}],
  ["效率范围95%，搜索范围±1%", {span:1}],
];
for (const [question,expected] of cases) test("parameter extraction · "+question,()=> {
  const actual=experimentContract("三模型全流程，"+question);
  assert.deepEqual(actual,expected);
  parseReply(JSON.stringify({reply:"执行",steps:[{action:"bilstm_experiment",...actual}]}));
});

const rejected = [
  "100条和200条", "训练60轮，训练80轮", "代理模型RF，用XGBoost做遗传优化",
  "不要500条", "代理模型不要RF", "样本数19", "2001条", "训练301轮", "种群3", "101代",
  "seed -1", "种子1000000001", "span0%", "范围±5.1%", "probe3.49mm", "预测半径5.1毫米",
  "500.5条", "训练60.5轮", "population20.5", "seed4.2", "count-500",
  "500到600条", "500条到600条", "500或600条", "count500-600", "population20 to 30",
  "样本数至少500", "至少500条", "最多80轮", "population at least 20", "up to 600 samples",
  "迭代十轮", "代理模型RF，不用RF做代理", "样本数500，不要500条",
];
for (const question of rejected) test("ambiguous or invalid parameters · "+question,()=> {
  assert.throws(()=>experimentContract("三模型全流程，"+question));
});

test("shared limits match every sequence action",()=> {
  for (const [key,[min,max,integer]] of Object.entries(experimentRanges)) {
    for (const value of [min,max]) parseReply(JSON.stringify({reply:"执行",steps:[{action:"bilstm_experiment",[key]:value}]}));
    for (const value of [min-1,max+1,...(integer ? [min+.5] : [])])
      assert.throws(()=>parseReply(JSON.stringify({reply:"执行",steps:[{action:"bilstm_experiment",[key]:value}]})));
  }
});
