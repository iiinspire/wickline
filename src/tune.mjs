import {defaults,bounds,configWith} from './market.mjs';
import {brief,compare} from './research.mjs';
import {instruction,jsonAnswer} from './model.mjs';
const changeFields=Object.fromEntries(Object.entries(bounds).map(([field,[min,max]])=>[field,{type:['breakoutBars','exitBars'].includes(field)?'integer':'number',minimum:min,maximum:max}]));
const proposalFormat={type:'json_schema',json_schema:{name:'wickline_proposal',schema:{
  type:'object',additionalProperties:false,required:['insight','goal','locked','candidates'],
  properties:{insight:{type:'string'},goal:{enum:['fewerTrades','lowerDrawdown','higherReturn','manual']},
    locked:{type:'array',items:{enum:Object.keys(defaults)}},candidates:{type:'array',maxItems:2,items:{
      type:'object',additionalProperties:false,required:['reason','changes'],properties:{reason:{type:'string'},
        changes:{type:'object',minProperties:1,additionalProperties:false,properties:{strategy:{enum:['pullback','breakout']},risingSma:{type:'boolean'},...changeFields}}}}}}
}}};
export async function propose({profile,bars,source,opinion,settings,key,signal,request=instruction}) {
  const active=profile.current(), cut=Math.floor(bars.length*.7);
  const locks=profile.get('locks',[]);
  const training=brief(bars.slice(0,cut),active.config);
  const system='You are a strategy researcher. Return only JSON {insight:string,goal:"fewerTrades"|"lowerDrawdown"|"higherReturn"|"manual",locked:string[],candidates:[{changes:object,reason:string}]}. Give zero to two candidates. Use manual unless the user specified a measurable objective. Identify all fields the user wants unchanged. Do not change locked values. Implemented strategy is pullback or breakout, optional risingSma is boolean. All numeric bounds '+JSON.stringify(bounds)+'. Each changes object is a nonempty patch containing ONLY the exact changed fields. For example, if asked to raise a breakout lookback from 20 to 25, use {\"breakoutBars\":25}. If recommending no change, use candidates: []. Evaluate only the supplied training data. No claims about future returns.';
  const response=jsonAnswer(await request(settings,key,[{role:'system',content:system},{role:'user',content:JSON.stringify({opinion,config:active.config,locks,limits:profile.get('limits',{}),training})}],signal,settings?.provider==='deepseek'?{type:'json_object'}:proposalFormat));
  if(typeof response.insight!=='string'||!['fewerTrades','lowerDrawdown','higherReturn','manual'].includes(response.goal)||!Array.isArray(response.locked)||!Array.isArray(response.candidates)||response.candidates.length>2)throw Error('Invalid research proposal.');
  const fixed=new Set([...locks,...response.locked]);
  if(/(金额|仓位|单笔).{0,8}(别动|不变|别改|不改|保持)|(?:keep|lock|unchanged).{0,20}(?:size|amount)|(?:size|amount).{0,12}unchanged/i.test(opinion))fixed.add('orderSize');
  for(const name of fixed)if(!Object.hasOwn(defaults,name))throw Error('Unknown locked field.');
  const candidates=response.candidates.map(({changes,reason})=>{
    if(typeof reason!=='string')throw Error('Missing change rationale.');
    const config=configWith(active.config,changes);profile.checkLimits(config);
    for(const name of fixed)if(config[name]!==active.config[name])throw Error('Candidate violates locked field: '+name);
    const diff=Object.entries(config).filter(([k,v])=>active.config[k]!==v).map(([k,v])=>[k,active.config[k],v]);
    if(!diff.length)return null;
    return {config,diff,reason,result:compare(bars,active.config,config,response.goal,cut)};
  }).filter(Boolean);
  const report={base:active.id,source,opinion,training:training.baseline,goal:response.goal,insight:response.insight,locks:[...fixed],candidates};
  profile.put('proposal',report);
  return report;
}
export function applyCandidate(profile,report,index,manual=false){
  const candidate=report?.candidates?.[index];
  if(!candidate)throw Error('Candidate not found.');
  if(!manual&&candidate.result.reason)throw Error(candidate.result.reason);
  return profile.commit(candidate.config,report.base,JSON.stringify({opinion:report.opinion,source:report.source,goal:report.goal,
    evidence:candidate.result,reason:candidate.reason,manual}));
}
