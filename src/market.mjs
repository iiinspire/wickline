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

export function decide(point, entryPrice=0) {
  if (!point || point.sma===null || point.rsi===null) return {signal:'HOLD',reason:'Warming up the 200-bar trend filter.'};
  if (point.volume<=0) return {signal:'HOLD',reason:'No reported trading volume on the closed bar.'};
  if (entryPrice>0) {
    if (point.price<=entryPrice*0.97) return {signal:'SELL',reason:'Closing price crossed the 3% stop.'};
    if (point.rsi>70) return {signal:'SELL',reason:'RSI(2) recovered above 70. Close the spot position.'};
    return {signal:'HOLD',reason:'Position open. Neither exit threshold was reached.'};
  }
  if (point.price<=point.sma) return {signal:'HOLD',reason:'HSK closed below the 200-bar trend filter.'};
  if (point.rsi>=5) return {signal:'HOLD',reason:'Trend filter passed. Waiting for RSI(2) below 5.'};
  return {signal:'BUY',reason:'HSK is above SMA200 and RSI(2) closed below 5.'};
}

export function snapshot(points, entryPrice, now = Date.now()/1000) {
  const p=points.at(-1);
  const stale=!p || now-p.asOf>step+120;
  const decision=stale ? {signal:'HOLD',reason:'Latest closed market bar is stale. Execution suspended.'} : decide(p,entryPrice);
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
export function replay(bars, points=indicators(bars)) {
  const startingCash=1000, cost=0.0025, allocation=0.25;
  let cash=startingCash, amount=0, entry=0, basis=0, high=startingCash, drawdown=0, closedTrades=0;
  const trades=[],equityCurve=[];
  for (let i=200;i<bars.length;i++) {
    const [time,open, , ,close]=bars[i];
    const {signal,reason}=decide(points[i-1],entry);
    if (signal==='BUY') {
      basis=cash*allocation; amount=basis/(open*(1+cost)); cash-=basis; entry=open;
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
  const holdPct=bars.length>200 ? 100*(bars.at(-1)[4]/(bars[200][1]*(1+cost))-1) : 0;
  return {startingCash,equity,returnPct:100*(equity/startingCash-1),holdPct,closedTrades,maxDrawdownPct:drawdown,
    trades,equityCurve,openPosition:amount,positionAllocationPct:25,costPerSideBps:25,holdStartPrice:bars[200]?.[1]*(1+cost),from:bars[200]?.[0],to:bars.at(-1)?.[0]};
}
