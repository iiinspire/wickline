import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {candlesFromGate,marketUrl,step,replay,strategyPoints,analogs} from './market.mjs';
import {atomic,optional,readUrl} from './chain.mjs';

export const recording=JSON.parse(await readFile(new URL('../data/candles.json',import.meta.url)));
export const proof=JSON.parse(await readFile(new URL('../data/proof.json',import.meta.url)));
export const stamp=t=>Number.isFinite(t)?new Date(t*1000).toISOString().slice(0,16)+'Z':'unknown';

export async function history(dir,{offline=false,days=60,signal}={}) {
  if(offline)return {bars:recording,source:'Bundled historical recording'};
  const file=path.join(dir,'gate-history.json');
  const cached=await optional(file)??[];
  const end=Math.floor(Date.now()/1000/step)*step;
  const start=end-days*86400;
  const rows=new Map(cached.filter(b=>b[0]>=start && b[0]<end).map(b=>[b[0],b]));
  try {
    for(let t=start;t<end;t+=900*step){
      signal?.throwIfAborted();
      const until=Math.min(end,t+900*step);
      let missing=t;
      while(missing<until&&rows.has(missing))missing+=step;
      if(missing===until)continue;
      const url=new URL(marketUrl);url.searchParams.delete('limit');
      url.searchParams.set('from',String(missing));url.searchParams.set('to',String(until-1));
      const result=await readUrl(url.href,signal);
      for(const bar of candlesFromGate(result,end))rows.set(bar[0],bar);
    }
    const sorted=[...rows.values()].sort((a,b)=>a[0]-b[0]);
    let first=sorted.length-1;
    while(first>0&&sorted[first][0]-sorted[first-1][0]===step)first--;
    const bars=sorted.slice(Math.max(0,first));
    if(bars.length<201)throw Error('Insufficient continuous bars');
    await atomic(file,bars);
    return {bars,source:'Gate HSK/USDT'};
  } catch(e){
    signal?.throwIfAborted();
    return {bars:cached.length>=201?cached:recording,source:(cached.length?'Cached Gate history':'Bundled historical recording')+' · live request unavailable'};
  }
}
export function stats(result) {
  return {from:stamp(result.from),to:stamp(result.to),trades:result.closedTrades,
    returnPct:result.returnPct,drawdownPct:result.maxDrawdownPct,net:result.equity-result.startingCash};
}
export function runReplay(bars,c,start=200){return replay(bars,strategyPoints(bars,c),c,start);}
export function brief(bars,c){
  const p=strategyPoints(bars,c);
  return {bars:bars.length,latest:p.at(-1),analogs:analogs(p),baseline:stats(replay(bars,p,c))};
}
const metrics={fewerTrades:'trades',lowerDrawdown:'drawdownPct',higherReturn:'returnPct'};
export function verdict(base,next,goal) {
  if(Math.min(base.trades,next.trades)<5)return 'Evidence limited: fewer than five closed trades on one side.';
  if(!Object.hasOwn(metrics,goal))return 'Objective needs manual review.';
  const metric=metrics[goal], delta=next[metric]-base[metric];
  if(!(goal==='higherReturn'?delta>1e-10:delta< -1e-10))return 'Held-out objective did not improve.';
  return null;
}
export function compare(bars,current,candidate,goal,cut=Math.floor(bars.length*0.7)){
  const left=runReplay(bars,current,cut),right=runReplay(bars,candidate,cut);
  const key=t=>t.side+'@'+t.time;
  const difference=(a,b)=>{const known=new Set(b.map(key));return a.filter(t=>!known.has(key(t))).map(t=>({time:stamp(t.time),side:t.side,price:t.price}));};
  const baseline=stats(left),proposed=stats(right);
  return {baseline,proposed,added:difference(right.trades,left.trades),removed:difference(left.trades,right.trades),
    holdoutBars:bars.length-cut,reason:verdict(baseline,proposed,goal)};
}
