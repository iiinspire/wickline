export const step = 900;
export const marketUrl = 'https://api.gateio.ws/api/v4/spot/candlesticks?currency_pair=HSK_USDT&interval=15m&limit=1000';

export function candlesFromGate(rows, now = Date.now() / 1000) {
  if (!Array.isArray(rows)) throw new Error('Missing Gate candles');
  const bars = new Map();
  for (const [t, , c, h, l, o, volume, closed] of rows) {
    const bar = [t, o, h, l, c, volume].map(Number);
    if (![true,'true'].includes(closed) || bar.some(n => !Number.isFinite(n)) ||
        bar[0] % step || bar[0] + step > now || bar[3] <= 0 || bar[5] < 0 ||
        Math.min(bar[1],bar[4]) < bar[3] || Math.max(bar[1],bar[4]) > bar[2]) continue;
    bars.set(bar[0], bar);
  }
  const sorted = [...bars.values()].sort((a,b) => a[0] - b[0]);
  let start = 0;
  for (let i=1; i<sorted.length; i++) if (sorted[i][0] !== sorted[i-1][0]+step) start=i;
  return sorted.slice(start);
}

export function indicators(bars) {
  let gain=0, loss=0, sum=0;
  return bars.map((bar,i) => {
    const price=bar[4], change=i ? price-bars[i-1][4] : 0;
    const up=Math.max(0,change), down=Math.max(0,-change);
    if (i<=2) { gain+=up/2; loss+=down/2; }
    else { gain=(gain+up)/2; loss=(loss+down)/2; }
    sum+=price;
    if (i>=200) sum-=bars[i-200][4];
    const rsi=i<2 ? null : gain+loss===0 ? 50 : 100*gain/(gain+loss);
    return {time:bar[0],asOf:bar[0]+step,price,rsi,sma:i>=199 ? sum/200 : null,volume:bar[5]};
  });
}

export const defaults = Object.freeze({
  strategy:'pullback', entryRsi:5, exitRsi:70, stopPct:3, orderSize:0.01,
  breakoutBars:20, exitBars:10, risingSma:false
});

export const bounds = {entryRsi:[1,35], exitRsi:[45,95], stopPct:[0.25,15],
  orderSize:[0.000001,0.01], breakoutBars:[5,100], exitBars:[2,50]};

export function configWith(base, changes) {
  if (!changes || typeof changes !== 'object' || Array.isArray(changes)) throw Error('Expected a strategy configuration object.');
  const c = {...base};
  for (const [key,value] of Object.entries(changes)) {
    if (!Object.hasOwn(defaults,key)) throw Error('Unknown strategy field: '+key);
    c[key]=value;
  }
  if (!['pullback','breakout'].includes(c.strategy) || typeof c.risingSma!=='boolean') throw Error('Invalid strategy or trend filter.');
  for (const [key,[min,max]] of Object.entries(bounds)) {
    if (!Number.isFinite(c[key]) || c[key]<min || c[key]>max) throw Error(key+' must be between '+min+' and '+max);
  }
  if (![c.breakoutBars,c.exitBars].every(Number.isInteger) || c.exitBars>=c.breakoutBars) throw Error('Breakout windows must be whole bars with exitBars < breakoutBars.');
  if (Math.abs(c.orderSize*1e6-Math.round(c.orderSize*1e6))>1e-7) throw Error('Order size supports six decimals.');
  return c;
}

export function strategyPoints(bars, c=defaults) {
  const points=indicators(bars);
  return points.map((p,i)=>{
    const prior=bars.slice(Math.max(0,i-c.breakoutBars),i);
    const recent=bars.slice(Math.max(0,i-c.exitBars),i);
    return {...p,priorSma:points[i-4]?.sma??null,
      ceiling:prior.length===c.breakoutBars?Math.max(...prior.map(b=>b[2])):null,
      floor:recent.length===c.exitBars?Math.min(...recent.map(b=>b[3])):null};
  });
}

export function decide(point, entryPrice=0, c=defaults) {
  const wait=reason=>({signal:'HOLD',reason});
  const buy=reason=>({signal:'BUY',reason});
  const sell=reason=>({signal:'SELL',reason});
  if (!point || point.sma==null || point.rsi==null) return wait('Warming up the 200-bar trend filter.');
  if (point.volume<=0) return wait('No reported trading volume on the closed bar.');
  if (entryPrice>0) {
    if (point.price<=entryPrice*(1-c.stopPct/100)) return sell('Closing price crossed the '+c.stopPct+'% stop.');
    if (c.strategy==='breakout' && point.floor!=null && point.price<point.floor) return sell('Close below the previous '+c.exitBars+'-bar low.');
    if (c.strategy==='pullback' && point.rsi>c.exitRsi) return sell('RSI(2) recovered above '+c.exitRsi+'.');
    return wait('Position open. Neither exit threshold was reached.');
  }
  if (c.risingSma && (point.priorSma==null || point.sma<=point.priorSma)) return wait('Rising SMA filter blocked entry.');
  if (c.strategy==='breakout') {
    if (point.ceiling!=null && point.price>point.ceiling) return buy('Close above the previous '+c.breakoutBars+'-bar high.');
    return wait('Waiting for a close above the prior range.');
  }
  if (point.price<=point.sma) return wait('Close below the 200-bar trend filter.');
  if (point.rsi>=c.entryRsi) return wait('Trend passed. Waiting for RSI(2) below '+c.entryRsi+'.');
  return buy('HSK above SMA200 and RSI(2) below '+c.entryRsi+'.');
}

export function snapshot(points, entryPrice, now=Date.now()/1000, c=defaults) {
  const p=points.at(-1);
  const stale=!p || now-p.asOf>step+120;
  const decision=stale ? {signal:'HOLD',reason:'Latest closed market bar is stale. Execution suspended.'} : decide(p,entryPrice,c);
  return {...p,...decision,source:'Gate HSK/USDT',stale};
}

// A local nearest-neighbor model labels earlier patterns by the return four bars later.
// Candidates and their outcomes must both precede the query. Keep outcome windows disjoint.
export function analogs(points, i=points.length-1) {
  const features=j=>[points[j].rsi/100, Math.log(points[j].price/points[j].sma)/0.02,
    Math.log(points[j].price/points[j-4].price)/0.01];
  if(i<210 || points[i].sma===null)return null;
  const target=features(i), ranked=[];
  for(let j=199;j+4<i;j++){
    if(points[j].volume<=0)continue;
    const f=features(j);
    ranked.push({j,distance:f.reduce((n,v,k)=>n+(v-target[k])**2,0)});
  }
  ranked.sort((a,b)=>a.distance-b.distance);
  const selected=[];
  for(const {j} of ranked){
    if(selected.every(k=>Math.abs(k-j)>4))selected.push(j);
    if(selected.length===7)break;
  }
  if(selected.length<7)return null;
  const moves=selected.map(j=>100*(points[j+4].price/points[j].price-1)).sort((a,b)=>a-b);
  return {k:7,up:moves.filter(v=>v>0).length,medianPct:moves[3],asOf:points[i].asOf,
    windows:selected.map(j=>({from:points[j].time,to:points[j+4].time}))};
}

// Use the next opening price. Fees and slippage model the reference market only.
export function replay(bars, points, c=defaults, start=200) {
  points??=strategyPoints(bars,c);
  const startingCash=0.04, cost=0.0025;
  let cash=startingCash, amount=0, entry=0, basis=0, high=startingCash, drawdown=0, closedTrades=0;
  const trades=[],equityCurve=[];
  for (let i=Math.max(200,start);i<bars.length;i++) {
    const [time,open, , ,close]=bars[i];
    const {signal,reason}=decide(points[i-1],entry,c);
    if (signal==='BUY' && cash>=c.orderSize) {
      basis=c.orderSize; amount=basis/(open*(1+cost)); cash-=basis; entry=open;
      trades.push({time,signalTime:points[i-1].time,side:'BUY',price:open,amount,pnl:null,reason});
    } else if(signal==='SELL') {
      const proceeds=amount*open*(1-cost); cash+=proceeds;
      trades.push({time,signalTime:points[i-1].time,side:'SELL',price:open,amount,pnl:proceeds-basis,reason});
      entry=0; amount=0; closedTrades++;
    }
    const equity=cash+amount*close; high=Math.max(high,equity); drawdown=Math.max(drawdown,100*(1-equity/high));
    equityCurve.push([time,equity]);
  }
  const equity=equityCurve.at(-1)?.[1]??startingCash;
  const holdPct=bars.length>start ? 100*(bars.at(-1)[4]/(bars[start][1]*(1+cost))-1) : 0;
  return {startingCash,equity,returnPct:100*(equity/startingCash-1),holdPct,closedTrades,maxDrawdownPct:drawdown,
    trades,equityCurve,openPosition:amount,orderSize:c.orderSize,costPerSideBps:25,holdStartPrice:bars[start]?.[1]*(1+cost),from:bars[start]?.[0],to:bars.at(-1)?.[0]};
}
