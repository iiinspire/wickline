import path from 'node:path';
import {proof as demoProof} from '../src/research.mjs';
import {Profile} from '../src/profile.mjs';
import {vaultDir} from '../src/personal.mjs';
import {setTimeout as sleep} from 'node:timers/promises';
import {Wallet,formatEther,parseEther} from 'ethers';
import {candlesFromGate,strategyPoints,snapshot,marketUrl,defaults} from '../src/market.mjs';
import {atomic,optional,readUrl,state,orderData,sendOnce,fillEvent,receiptInfo,publicState} from '../src/chain.mjs';
const root=process.env.WICKLINE_STATE;
if(!root)throw new Error('Set WICKLINE_STATE to the dedicated testnet executor directory.');
const profile=new Profile(root);
const personal=profile.get('vault');
if(!personal && process.argv.includes('--personal'))throw Error('Connect a personal vault first.');
const proof=personal??demoProof;
const dir=personal?vaultDir(root,proof.vault):root;
const key=await optional(path.join(root,'executor.json'));
const signer=new Wallet(key.privateKey);
profile.db.exec('BEGIN IMMEDIATE');
try {
  const previous=profile.get('keeperPid');
  if(previous){
    let alive=true;
    try{process.kill(previous,0);}catch(e){if(e.code==='ESRCH')alive=false;else throw e;}
    if(alive)throw Error('Another keeper is running for this profile.');
  }
  profile.put('keeperPid',process.pid);profile.put('stopKeeper',false);profile.db.exec('COMMIT');
}catch(e){profile.db.exec('ROLLBACK');throw e;}
process.on('exit',()=>{if(profile.get('keeperPid')===process.pid)profile.put('keeperPid',null);});

if(signer.address.toLowerCase()!==proof.executor.toLowerCase())throw new Error('Executor mismatch');
const once=process.argv.includes('--once');
const statusFile=path.join(dir,'heartbeat.json'), ledgerFile=path.join(dir,'live-fills.json');
async function report(beat){
  await atomic(statusFile,beat);
  if(personal)return;
  const origin=process.env.WICKLINE_SITE || (await optional(path.join(dir,'service.json')))?.origin;
  if(!origin)return;
  const secret=(await optional(path.join(dir,'service.json')))?.token;
  if(!secret)throw new Error('Heartbeat token unavailable.');
  const response=await fetch(new URL('/api/heartbeat',origin),{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+secret},
    body:JSON.stringify(beat),signal:AbortSignal.timeout(10000)});
  if(!response.ok)throw new Error('Status delivery returned '+response.status);
}
async function tick(){
  const now=Math.floor(Date.now()/1000),s=await state(proof.vault);
  if(s.replayOpen || s.executor.toLowerCase()!==signer.address.toLowerCase())throw new Error('Unsafe or unexpected vault configuration');
  const fills=await optional(ledgerFile)??[];
  const failedFile=path.join(dir,'failed-bar.json');
  const failed=await optional(failedFile);
  // Reconcile an acknowledged transaction after a restart before making a new decision.
  const pendingFile=path.join(dir,'pending-order.json');
  async function settle(order){
    let receipt;
    try{receipt=await sendOnce(dir,order.label,signer,{to:proof.vault,data:order.data});}
    catch(e){
      const signed=await optional(path.join(dir,order.label+'.json'));
      if(!signed || e.message.startsWith('Reverted transaction')){
        await atomic(failedFile,{bar:Number(order.label.slice(5)),reason:e.message});
        await atomic(pendingFile,null);
      }
      throw e;
    }
    const fill=fillEvent(receipt,proof.vault);
    if(!fills.some(f=>f.hash===receipt.transactionHash)){
      fills.push({...receiptInfo('Live '+(fill.buy?'buy':'sell'),receipt),bar:Number(fill.bar),amountIn:formatEther(fill.amountIn),
        amountOut:formatEther(fill.amountOut),side:fill.buy?'BUY':'SELL',version:order.version??1});await atomic(ledgerFile,fills);
    }
    await atomic(path.join(dir,'position-version.json'),fill.buy?{config:order.config??defaults,version:order.version??1,bar:Number(fill.bar)}:null);
    await atomic(pendingFile,null);
  }
  const pending=await optional(pendingFile);
  if(pending){await settle(pending);return tick();}
  const active=profile.current();
  const pinned=await optional(path.join(dir,'position-version.json'));
  if(personal && s.position>0n && (!pinned || BigInt(pinned.bar)!==s.lastSignalBar))throw Error('Open position has no matching entry configuration; owner review required.');
  const c=s.position>0n?(pinned?.config??defaults):active.config;
  const version=s.position>0n?(pinned?.version??1):active.id;
  const bars=candlesFromGate(await readUrl(marketUrl),now);
  const live=snapshot(strategyPoints(bars,c),Number(formatEther(s.entryReference)),now,c);
  let lastAction=live.signal,reason=live.reason;
  if(now>=Number(s.expires)||s.paused){lastAction='DISABLED';reason=s.paused?'Owner paused the vault.':'The trading mandate has expired.';}
  else if(failed?.bar===live.time){lastAction='REJECT';reason=failed.reason;}
  else if(s.lastSignalBar>=BigInt(live.time??0)){lastAction='HOLD';reason='This signal bar was already processed by the vault.';}
  else if(!live.stale && ['BUY','SELL'].includes(live.signal)){
    const buy=live.signal==='BUY',input=buy?parseEther(String(c.orderSize)):s.position;
    if(buy && input>s.cap){lastAction='REJECT';reason='Single order exceeds vault cap.';}
    else if(buy&&s.spent+input>s.budget){lastAction='REJECT';reason='Lifetime entry budget reached.';}
    else {
      let order;
      try{order={label:'live-'+live.time,config:c,version,data:await orderData(buy,input,live)};}
      catch(e){lastAction='REJECT';reason=e.message;}
      if(order){
        await atomic(pendingFile,order);await settle(order);reason='Confirmed HSKSwap '+live.signal.toLowerCase()+' on HSK testnet.';
      }
    }
  }
  const current=lastAction==='BUY'||lastAction==='SELL'?await state(proof.vault):s;
  const previous=await optional(statusFile);
  const decisions=(previous?.decisions??[]).filter(x=>x.bar!==live.time);
  decisions.push({bar:live.time,at:now,action:lastAction,reason,version});
  const beat={at:now,bot:{...publicState(current),running:!current.paused&&now<Number(current.expires),status:lastAction==='DISABLED'?'Disabled':'Watching',lastAction,reason},decisions:decisions.slice(-32),receipts:fills.slice(-50),candles:bars};
  await report(beat);console.log(new Date().toISOString(),lastAction,reason);
  return now>=Number(current.expires);
}
do{
  if(profile.get('stopKeeper'))break;
  try{if(await tick())break;}
  catch(e){console.error(new Date().toISOString(),e.message);if(once)process.exitCode=1;}
  if(!once)for(let i=0;i<60&&!profile.get('stopKeeper');i++)await sleep(1000);
}while(!once);
