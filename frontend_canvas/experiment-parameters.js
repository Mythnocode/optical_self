// Action validation and natural-language validation share these limits.
export const experimentRanges = {
  count:[20,2000,true], seed:[0,1000000000,true], epochs:[1,300,true],
  population:[4,100,true], generations:[1,100,true], span:[0.1,5],
  surrogate:[-1,2,true], probe:[3.5,5],
};
const labels = {count:"样本数",seed:"随机种子",epochs:"训练轮数",population:"种群大小",
  generations:"遗传代数",span:"搜索范围百分数",surrogate:"代理模型",probe:"预测半径"};
const words = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ");
const tens = {twenty:20,thirty:30,forty:40,fifty:50,sixty:60,seventy:70,eighty:80,ninety:90};
const englishToken = "(?:"+[...words,...Object.keys(tens),"hundred","thousand","million"].join("|")+")";
const englishPattern = new RegExp("\\b"+englishToken+"(?:[ -]+(?:and[ -]+)?"+englishToken+")*(?:[ -]+point(?:[ -]+(?:"+words.slice(0,10).join("|")+"))+)?\\b","g");

function englishInteger(parts) {
  for (const [scale,value] of [["million",1e6],["thousand",1e3],["hundred",100]]) {
    const i=parts.indexOf(scale);
    if (i<0) continue;
    if (i===0 || parts.lastIndexOf(scale)!==i) return NaN;
    const left=englishInteger(parts.slice(0,i));
    const tail=parts.slice(i+1);
    if (tail[0]==="and") tail.shift();
    const right=tail.length ? englishInteger(tail) : 0;
    if (left<=0 || left>=(scale==="hundred" ? 10 : 1000) || right>=value) return NaN;
    return left*value+right;
  }
  if (parts.length===1 && words.includes(parts[0])) return words.indexOf(parts[0]);
  if (parts.length===1 && parts[0] in tens) return tens[parts[0]];
  if (parts.length===2 && parts[0] in tens && words.slice(1,10).includes(parts[1]))
    return tens[parts[0]]+words.indexOf(parts[1]);
  return NaN;
}
function chineseNumber(token) {
  const [whole,fraction]=token.replace(/两/g,"二").replace(/[〇○]/g,"零").split("点");
  const digits="零一二三四五六七八九";
  let value=0;
  if (![...whole].some(c=>"十百千万亿".includes(c)))
    value=Number([...whole].map(c=>digits.indexOf(c)).join(""));
  else {
    let section=0, digit=0, last=Infinity;
    for (const c of whole) {
      const scale={十:10,百:100,千:1000,万:10000,亿:1e8}[c];
      if (!scale) {
        if (digit) return NaN;
        digit=digits.indexOf(c);
      } else if (scale<10000) {
        if (scale>=last) return NaN;
        section+=(digit || 1)*scale; digit=0; last=scale;
      } else {
        value+=(section+digit)*scale; section=0; digit=0; last=Infinity;
      }
    }
    value+=section+digit;
  }
  if (fraction!==undefined) value+=Number("0."+[...fraction].map(c=>digits.indexOf(c)).join(""));
  return value;
}
function normalized(question) {
  return question.normalize("NFKC").toLowerCase().replace(/−/g,"-")
    .replace(/百分之/g,"percent-prefix ")
    .replace(/[零〇○一二两三四五六七八九十百千万亿]+(?:点[零〇○一二两三四五六七八九]+)?/g, s=>{
      const n=chineseNumber(s);
      if (!Number.isFinite(n)) throw Error("中文数字表达不明确，请改用阿拉伯数字。");
      return String(n);
    })
    .replace(englishPattern,s=>{
      const [whole,fraction]=s.split(/ point /);
      const n=englishInteger(whole.split(/[ -]+/));
      if (!Number.isFinite(n)) throw Error("英文数字表达不明确，请改用阿拉伯数字。");
      return String(n)+(fraction ? "."+fraction.split(/[ -]+/).map(x=>words.indexOf(x)).join("") : "");
    })
    .replace(/percent-prefix\s*([+-]?\d+(?:\.\d+)?)/g,"$1%")
    .replace(/\bper\s+cent\b|\bpercent\b/g,"%");
}

const num="[+-]?(?:(?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?|\\.\\d+)(?:e[+-]?\\d+)?";
const change="(?:改为|改成|更正为|调整为|调整到|最终用|最终为|最终按|最终采用|change(?:d)? to|correct(?:ed)? to|instead use|finally use)";
const negative=/(?:不要|不是|不用|别用|不选|不使用|排除|\bnot|\bdo not use|\bdon't use|\binstead of|\brather than)\s*(?:用|使用|设为|选择|选)?\s*$/;
const join="\\s*(?:(?:"+change+"|设(?:置)?为|设成|设置成|为|是|取|用|使用|不要|不是|不用|不选|别用|不使用|不超过|至少|最多|最少|at least|at most|up to|more than|less than|of|is|to|at|not|do not use|instead of|rather than|=|:)\\s*)?";
const aliases={
  count:"(?:样本(?:总数|数量|数|量)|数据(?:集)?(?:大小|数量|条数)|dataset size|sample count|number of (?:valid )?samples|count)",
  seed:"(?:随机种子|种子|random seed|seed)",
  epochs:"(?:训练(?:轮数|轮次|上限)?|epochs?|training epochs?|train(?:ing)?(?: for)?)",
  population:"(?:种群(?:规模|数量|大小)?|population(?: size)?)",
  generations:"(?:遗传(?:算法)?(?:迭代)?(?:轮数|代数|代)?|迭代代数|ga (?:iterations|generations)|generations?)",
  span:"(?:搜索范围|扰动范围|优化范围|搜索幅度|范围|span|(?:search )?range)",
  probe:"(?:预测(?:半径)?(?:\\s*l2(?:半径)?)?|l2\\s*预测半径|probe(?: radius)?|prediction radius)",
};
const units={count:"(?:条(?:有效)?(?:数据|样本)?|个(?:有效)?样本|份样本|(?:valid )?samples?\\b)",
  epochs:"(?:轮|epochs?\\b)",generations:"(?:代|generations?\\b)"};

// Binding applies to complete sequence workflows. Questions retain the normal assistant path.
export function experimentContract(question) {
  const original=question.normalize("NFKC").toLowerCase();
  if (!/bilstm|三(?:个)?模型|three models|遗传|\bga\b|genetic/.test(original) ||
      !/全流程|完整实验|完整的.{0,18}实验|full (?:experiment|pipeline)|(?:遗传|\bga\b|genetic).*(?:验证|仿真|核实|verify)/s.test(original) ||
      /分别优化|沿用|复用|不要执行|不执行|如何|怎么|解释|how (?:do|to)/.test(original)) return null;
  const q=normalized(original), events=[];
  function add(key, pattern, suffix=false) {
    for (const m of q.matchAll(new RegExp(pattern,"g"))) {
      const offset=m.index+m[0].indexOf(m[1]);
      if (key==="span" && m[0].startsWith("范围") && /(?:效率|置信|目标)/.test(q.slice(0,m.index).split(/[,，。;；!\n]/).at(-1))) continue;
      // Do not accept the trailing part of a decimal, signed number or identifier.
      if (suffix && /[\w.+-]/.test(q[offset-1] || "")) continue;
      if (/[\d.]/.test(q[offset+m[1].length] || "")) continue;
      let field=key;
      if (suffix && key==="epochs" && /轮$/.test(m[0])) {
        const clause=q.slice(0,m.index).split(/[,，。;；!\n]/).at(-1);
        if (/(?:遗传(?:算法)?|\bga\b).{0,12}$/.test(clause) && !/训练|train/.test(clause)) field="generations";
        else if (/迭代\s*$/.test(clause) && !/训练|train/.test(clause))
          throw Error("迭代轮数用途不明确，请说明是训练轮数还是遗传代数。");
      }
      events.push({key:field,value:Number(m[1].replace(/,/g,"")),start:m.index,end:m.index+m[0].length,offset});
    }
  }
  for (const [key,alias] of Object.entries(aliases)) {
    const ending=key==="span" ? "\\s*%" : key==="probe" ? "\\s*(?:mm\\b|毫米)" : "";
    add(key,alias+join+(key==="span" ? "(?:±|\\+/-)?\\s*" : "")+"("+num+")"+ending+(units[key] ? "(?:\\s*"+units[key]+")?" : ""));
    if (units[key]) add(key,"("+num+")\\s*"+units[key],true);
  }
  add("span","(?:±|\\+/-)\\s*("+num+")\\s*%");
  const model="(?:bi[- ]?lstm|rf|随机森林|random forest|xgboost|xgb|自动(?:选择)?(?:最优|最佳)?(?:模型)?|auto(?:matic)?|best(?: model)?)";
  const modelValue=s=> /^(?:bi[- ]?lstm)$/.test(s) ? 0 : /^(?:rf|随机森林|random forest)$/.test(s) ? 1 : /^(?:xgb|xgboost)$/.test(s) ? 2 : -1;
  const modelPatterns=[
    "(?:代理模型|代理|遗传算法用|surrogate(?: model)?)"+join+"("+model+")(?![a-z])",
    "("+model+")\\s*(?:作为|做|当|用于|进行|as (?:the )?|for (?:the )?)(?:遗传算法的?)?(?:代理(?:模型)?|surrogate(?: model)?|遗传优化|遗传算法优化|genetic optimization|ga)",
    "(?:自动选择|自动选|自动挑选)(?:最优|最佳|最好|合格)?(?:的)?(?:代理)?模型",
  ];
  for (const pattern of modelPatterns)
    for (const m of q.matchAll(new RegExp(pattern,"g")))
      events.push({key:"surrogate",value:m[1] ? modelValue(m[1]) : -1,start:m.index,end:m.index+m[0].length,offset:m.index+(m[1] ? m[0].indexOf(m[1]) : 0)});
  // Corrections may omit the repeated parameter name or unit.
  for (const event of [...events]) {
    let end=event.end;
    for (let i=0;i<8;i++) {
      const token=event.key==="surrogate" ? model : num;
      const m=q.slice(end).match(new RegExp("^\\s*[,，]?\\s*"+change+"\\s*"+(event.key==="span" ? "(?:±|\\+/-)?\\s*" : "")+"("+token+")"));
      if (!m) break;
      const offset=end+m[0].lastIndexOf(m[1]);
      const after=q.slice(end+m[0].length);
      const unit=after.match(/^\s*(条|个样本|份样本|samples?\b|轮|epochs?\b|代|generations?\b|%|mm\b|毫米)/);
      if (unit) {
        const owner=/^(?:条|个样本|份样本|samples?)/.test(unit[1]) ? "count" :
          /^(?:轮|epochs?)/.test(unit[1]) ? "epochs" : /^(?:代|generations?)/.test(unit[1]) ? "generations" : unit[1]==="%" ? "span" : "probe";
        if (owner!==event.key && !(owner==="epochs" && event.key==="generations")) continue;
      }
      const next={key:event.key,value:event.key==="surrogate" ? modelValue(m[1]) : Number(m[1].replace(/,/g,"")),start:end,end:end+m[0].length+(unit?.[0].length || 0),offset,corrected:true};
      events.push(next); end=next.end;
    }
  }
  const args={}, excluded=new Set(), merged=new Map();
  for (const e of events) {
    const id=e.key+"/"+e.offset, old=merged.get(id);
    merged.set(id,old ? {...e,start:Math.min(old.start,e.start),end:Math.max(old.end,e.end),corrected:old.corrected || e.corrected} : e);
  }
  const unique=[...merged.values()].sort((a,b)=>a.offset-b.offset);
  for (const e of unique) {
    const before=q.slice(0,e.start).split(/[,，。;；!\n]/).at(-1);
    const inside=q.slice(e.start,e.offset);
    const prefix=before+inside;
    if (negative.test(prefix) || negative.test(before)) {
      excluded.add(e.key);
      if (args[e.key]===e.value) delete args[e.key];
      continue;
    }
    const tail=q.slice(e.end);
    if (new RegExp("^\\s*(?:到|至|或|或者|~|–|—|-(?![a-z])|to\\b|or\\b)\\s*"+num).test(tail) ||
        /(?:不超过|至少|最多|最少|大于|小于|不少于|不低于|不高于|at least|at most|up to|more than|less than)\s*$/.test(prefix) ||
        new RegExp(num+"\\s*(?:到|至|或|或者|~|–|—|-|to|or)\\s*$").test(prefix))
      throw Error(labels[e.key]+" 给出了范围、上下限或备选值，请明确本次参数。");
    const corrected=e.corrected || new RegExp(change+"\\s*(?:±|\\+/-)?\\s*$").test(prefix) ||
      new RegExp(change+"\\s*"+(aliases[e.key] || "(?:代理模型|surrogate(?: model)?)")+join+"$").test(prefix);
    if (e.key in args && args[e.key]!==e.value && !corrected)
      throw Error(labels[e.key]+" ("+e.key+") 有多个不同取值，请明确本次参数。");
    args[e.key]=e.value;
  }
  for (const key of excluded) if (!(key in args))
    throw Error(labels[key]+" 只给出了排除值，请说明要使用的值。");
  for (const [key,value] of Object.entries(args)) {
    const [min,max,integer]=experimentRanges[key];
    if (!Number.isFinite(value) || value<min || value>max || (integer && !Number.isInteger(value)))
      throw Error(labels[key]+" ("+key+") 须为 "+min+"–"+max+(integer ? " 的整数。" : " 之间的数值。"));
  }
  return args;
}
