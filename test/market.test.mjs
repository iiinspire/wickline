import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {analogs,candlesFromGate,decide,indicators,replay,snapshot} from '../src/market.mjs';
const data=JSON.parse(await readFile(new URL('../data/candles.json',import.meta.url)));
test('local model only uses disjoint, fully observed past outcomes',()=>{
 const p=indicators(data);const i=500;const result=analogs(p,i);
 assert.deepEqual(result,analogs(p.slice(0,i+1)));
 assert.equal(result.k,7);
 for(const w of result.windows){assert.ok(w.to<p[i].time);assert.equal(w.to-w.from,3600);
   assert.equal(result.windows.filter(v=>v.from<=w.to&&v.to>=w.from).length,1);}
});
test('ingestion trims gaps, deduplicates and drops unfinished Gate bars',()=>{
 const row=(t,closed='true')=>[String(t),'1','10','11','9','10','1',closed];
 const result=candlesFromGate([row(0),row(1800),row(2700),row(1800),row(3600,'false')],5400);
 assert.deepEqual(result.map(x=>x[0]),[1800,2700]);});
test('flat RSI is neutral and moving average needs 200 bars',()=>{
 const flat=Array.from({length:200},(_,i)=>[900*i,2,2,2,2,1]);const p=indicators(flat);
 assert.equal(p.at(-1).rsi,50);assert.equal(p[198].sma,null);assert.equal(p[199].sma,2);});
test('filters, position and stale data override entry',()=>{
 const p={time:900,asOf:1800,price:2,sma:1,rsi:4,volume:2};
 assert.equal(decide(p).signal,'BUY');assert.equal(decide({...p,volume:0}).signal,'HOLD');assert.equal(decide(p,2).signal,'HOLD');
 assert.equal(decide({...p,price:1.9},2).signal,'SELL');assert.equal(snapshot([p],0,10000).signal,'HOLD');});
test('fills follow the signal and replay prefixes match historical outcomes',()=>{
 const result=replay(data);assert.ok(result.closedTrades>0);
 for(const t of result.trades){assert.equal(t.time,t.signalTime+900);assert.equal(t.price,data.find(b=>b[0]===t.time)[1]);}
 const cutoff=Math.floor(data.length*0.8);assert.deepEqual(replay(data.slice(0,cutoff)).trades,result.trades.filter(t=>t.time<=data[cutoff-1][0]));
 assert.ok(result.maxDrawdownPct>=0);assert.ok(result.equityCurve.length);});
