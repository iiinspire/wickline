import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {open,readFile} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {Wallet} from 'ethers';
import {marketUrl,candlesFromGate,defaults,bounds,configWith,strategyPoints,snapshot,analogs} from './market.mjs';
import {history,proof,recording,stamp,runReplay,stats,compare} from './research.mjs';
import {optional,readUrl,atomic} from './chain.mjs';
import {net} from './network.mjs';
import {providers,endpoint,loadKey,saveKey,chat,instruction,safeText} from './model.mjs';
import {propose,applyCandidate} from './tune.mjs';
import {owner,provision,inspect,connect,executor,ownerAction,vaultDir} from './personal.mjs';

const commands=[
  ['/status','Market, active signal and portfolio'],['/trades','Historical proof and personal live receipts'],
  ['/strategy','View, set, lock, adopt or roll back rules'],['/replay','Simulate or compare strategy changes'],
  ['/model','Connect a model with your own key'],['/tune','Ask AI to compare and optionally apply changes'],
  ['/vault','Set up and control a personal testnet vault'],['/keeper','Start, stop or inspect the executor']
];
const normalized=x=>x.replace(/[\x00-\x1f]/g,' ').trim();
function assignments(args){
  const result={};
  for(const token of args){
    const [key,raw,...rest]=token.split('=');
    if(!Object.hasOwn(defaults,key)||rest.length||!raw)throw Error('Expected field=value, for example strategy=breakout.');
    result[key]=raw==='true'?true:raw==='false'?false:key==='strategy'?raw:Number(raw);
  }
  return result;
}
export function terminal({profile,offline=false,ask,secret,write,color=false}){
  const style=(n,s)=>color?'\x1b['+n+'m'+s+'\x1b[0m':s;
  const line=(s='')=>write(s+'\n');
  const row=(k,v)=>{
    const text=safeText(v);
    let tone='0';
    if(['Connected','Applied','Added','BUY','Saved'].includes(k)||text.startsWith('BUY'))tone='32';
    if(['Removed','SELL'].includes(k)||text.startsWith('SELL'))tone='31';
    if(['Retained','Auto apply','Locked'].includes(k)||text.startsWith('HOLD'))tone='33';
    line('  '+style('36',k.padEnd(15))+' '+style(tone,text));
  };
  const title=s=>line('\n'+style('1;36',s));
  const data=x=>{for(const [k,v] of Object.entries(x))row(k,String(v));};
  const conversations=[],sessionKeys=new Map();
  const selected=()=>profile.get('model',process.env.OPENAI_API_KEY?providers.openai:providers.deepseek);
  async function auth(){const s=selected(),key=await loadKey(s,sessionKeys);if(!key)throw Error('Use /model or set a provider API key.');return {settings:s,key};}
  async function bars(signal){
    if(!offline){
      try{const value=candlesFromGate(await readUrl(marketUrl,signal));if(value.length>=201)return {bars:value,source:'Gate HSK/USDT'};}catch(e){signal?.throwIfAborted();}
    }
    return {bars:recording,source:'Bundled historical recording'};
  }
  async function records(){
    const personal=profile.get('vault');
    const fills=personal?(await optional(path.join(vaultDir(profile.dir,personal.vault),'live-fills.json'))??[]):[];
    return [...proof.receipts.filter(x=>x.side).map(x=>({...x,provenance:'Historical signal / real testnet swap'})),
      ...fills.map(x=>({...x,provenance:'Live signal / personal testnet swap'}))].map(x=>({...x,url:net.explorer+'/tx/'+x.hash}));
  }
  async function account(){
    const personal=profile.get('vault');
    if(!personal)return {mode:'Observe',referenceVault:proof.vault,realizedTestUSDT:proof.realized,asOf:'Historical demo snapshot',expires:stamp(proof.expires)};
    if(offline)return {...personal,mode:'Offline · current position unavailable'};
    return inspect(personal.vault);
  }
  async function liveInfo(signal){
    const {bars:b,source}=await bars(signal),active=profile.current(),v=profile.get('vault');
    let c=active.config,entry=0,confirmed=!v;
    if(v&&!offline){
      try{const s=await inspect(v.vault);
        if(Number(s.position)>0){const pinned=await optional(path.join(vaultDir(profile.dir,v.vault),'position-version.json'));
          if(!pinned||pinned.bar!==s.lastBar)throw Error('Entry config unavailable');c=pinned.config;entry=s.entryPrice;}
        confirmed=true;
      }catch{confirmed=false;}
    }
    const pts=strategyPoints(b,c),live=snapshot(pts,entry,Date.now()/1000,c);
    if(!confirmed){live.signal='HOLD';live.reason='Personal position is unconfirmed.';}
    return {source,time:stamp(live.asOf),price:live.price,rsi:live.rsi,sma:live.sma,signal:live.signal,reason:live.reason,stale:live.stale,analogs:analogs(pts)};
  }
  function showReplay(r){
    row('Window',r.from+' → '+r.to);row('Closed trades',r.trades);
    row('Simulated net',r.net.toFixed(8)+' reference USDT');row('Return',r.returnPct.toFixed(3)+'%');row('Max drawdown',r.drawdownPct.toFixed(3)+'%');
  }
  function showComparison(r){title('Current · holdout');showReplay(r.baseline);title('Candidate · holdout');showReplay(r.proposed);
    row('Changed fills','+'+r.added.length+' / −'+r.removed.length);
    for(const [name,list] of [['Added',r.added],['Removed',r.removed]])for(const trade of list)row(name,trade.time+' '+trade.side+' @ '+trade.price);
    row('Auto apply',r.reason??'Eligible');}
  const confirm=async text=>{line(text);if((await ask('Type YES to confirm')).trim()!=='YES')throw Error('Cancelled.');};
  async function run(input,signal){
    let text=input.trim();if(!text)return;
    if(!text.startsWith('/')){
      if(/^(?:帮我调整并应用|调整并应用|tune and apply)\s*[:：,， ]/i.test(text))text='/tune --apply '+text;
      else {
        const {settings,key}=await auth();
        const answer=await chat(settings,key,conversations,text,async names=>{
          const evidence={};
          for(const name of names){
            row('Reading',name);
            try{
            if(name==='market')evidence.market=await liveInfo(signal);
            if(name==='portfolio')evidence.portfolio=await account();
            if(name==='trades')evidence.trades=(await records()).slice(-12);
            if(name==='strategy')evidence.strategy={active:profile.current().config,locked:profile.get('locks',[])};
            if(name==='replay'){const h=await history(profile.dir,{offline,signal});evidence.replay={source:h.source,...stats(runReplay(h.bars,profile.current().config))};}
            }catch(e){signal?.throwIfAborted();evidence[name]={unavailable:true,reason:'The requested data source could not be read.'};}
          }return evidence;
        },write,signal);
        line();conversations.push({role:'user',content:text},{role:'assistant',content:answer});return;
      }
    }
    const [cmd,...args]=text.slice(1).split(/\s+/),[action,...rest]=args;
    if(['exit','quit'].includes(cmd))return 'exit';
    if(cmd==='help'){title('WICKLINE  /  COMMANDS');for(const [k,v] of commands)row(k,v);row('/exit','Close this session');return;}
    if(cmd==='status'){
      const m=await liveInfo(signal);title('MARKET  /  HSK–USDT');row('Data',m.source+' · '+m.time);row('Close',m.price);
      row('RSI(2)',m.rsi?.toFixed(2));row('Signal',m.signal+' · '+m.reason);
      title('PORTFOLIO  /  HASHKEY TESTNET');data(await account());return;
    }
    if(cmd==='trades'){title('HSKSWAP  /  VERIFIED RECEIPTS');for(const t of await records()){row(t.side,t.provenance);row('In → out',t.side==='BUY'?t.amountIn+' test USDT → '+t.amountOut+' WHSK':t.amountIn+' WHSK → '+t.amountOut+' test USDT');row('Rule version',t.version?'v'+t.version:'Original pullback deployment');row('Receipt',t.url);}return;}
    const active=profile.current();
    if(cmd==='strategy'){
      if(!action){title('STRATEGY  /  VERSION '+active.id);data(active.config);row('Locked',profile.get('locks',[]).join(', ')||'none');row('Limits',JSON.stringify(profile.get('limits',{})));line('  set field=value · lock/unlock FIELD · limit FIELD MIN MAX · history · adopt N · rollback');return;}
      if(action==='proposal'){
        const saved=profile.get('proposal');if(!saved){line('No saved proposal. Use /tune with an objective.');return;}
        row('Goal',saved.goal);row('Base','v'+saved.base);row('Source',saved.source);line(safeText(saved.insight));
        for(const [i,c] of saved.candidates.entries()){title('CANDIDATE '+(i+1));for(const [k,a,b] of c.diff)row(k,a+' → '+b);showComparison(c.result);}return;
      }
      if(action==='history'){for(const x of profile.history())row('v'+x.id,x.at+' · '+x.config.strategy+' · '+x.note);return;}
      if(action==='limit'){
        const [name,lo,hi]=rest, hard=bounds[name], min=Number(lo),max=Number(hi);
        if(!Object.hasOwn(bounds,name)||rest.length!==3||!Number.isFinite(min)||!Number.isFinite(max)||min>max||min<hard[0]||max>hard[1])throw Error('Choose a valid numeric field and bounds inside its built-in range.');
        if(active.config[name]<min||active.config[name]>max)throw Error('Set the current value inside this range first.');
        profile.put('limits',{...profile.get('limits',{}),[name]:[min,max]});row('Limits',name+' ['+min+', '+max+']');return;
      }
      if(['lock','unlock'].includes(action)){
        if(!rest.length||rest.some(k=>!Object.hasOwn(defaults,k)))throw Error('Choose valid strategy fields.');
        const locks=new Set(profile.get('locks',[]));for(const k of rest)action==='lock'?locks.add(k):locks.delete(k);
        profile.put('locks',[...locks]);row('Locked',[...locks]);return;
      }
      let version;
      if(action==='set'&&rest.length)version=profile.commit(configWith(active.config,assignments(rest)),active.id,'Manual '+rest.join(' '));
      else if(action==='rollback'){const prev=profile.history()[1];if(!prev)throw Error('No previous version.');version=profile.commit(prev.config,active.id,'Rollback to v'+prev.id);}
      else if(action==='adopt'){
        if(!/^[12]$/.test(rest[0]??''))throw Error('Use /strategy adopt 1 or 2.');
        version=applyCandidate(profile,profile.get('proposal'),Number(rest[0])-1,true);
      }else throw Error('Use /strategy for options.');
      row('Saved','v'+version.id+' · effective on next entry');return;
    }
    if(cmd==='replay'){
      const h=await history(profile.dir,{offline,signal});title('REPLAY  /  REFERENCE MARKET');row('Source',h.source+' · '+h.bars.length+' closed bars');
      if(args.length){const config=configWith(active.config,assignments(args));showComparison(compare(h.bars,active.config,config,'manual'));}
      else{const r=runReplay(h.bars,active.config);showReplay(stats(r));for(const t of r.trades.slice(-8))row(t.side,stamp(t.time)+' @ '+t.price);}
      return;
    }
    if(cmd==='model'){
      if(action==='status'){const s=selected();row('Provider',s.provider+' / '+s.model);row('Key',await loadKey(s,sessionKeys)?'available':'missing');return;}
      const pick=action??(await ask('Provider (deepseek/openai/custom)')).trim();
      if(!['deepseek','openai','custom'].includes(pick))throw Error('Unknown provider.');
      const base=pick==='custom'?normalized(await ask('API base URL')):providers[pick].base;
      const suggested=providers[pick]?.model??'';
      const model=rest[0]??((await ask('Model ID ['+suggested+']')).trim()||suggested);
      if(!model)throw Error('Model ID required.');
      const settings={provider:pick,base,model};endpoint(settings);
      const key=(await secret('API key (Enter uses configured environment/keychain)'))||await loadKey(settings,sessionKeys);
      if(!key)throw Error('Model key required.');
      await instruction(settings,key,[{role:'user',content:'Reply OK.'}],signal);
      const persist=process.platform==='darwin'&&(await ask('Save in macOS Keychain? [y/N]')).trim().toLowerCase()==='y';
      await saveKey(settings,key,sessionKeys,persist);profile.put('model',settings);conversations.length=0;row('Connected',pick+' / '+model);return;
    }
    if(cmd==='tune'){
      const apply=action==='--apply',opinion=(apply?rest:args).join(' ');
      if(!opinion)throw Error('Use /tune [--apply] YOUR OBJECTIVE.');
      const authInfo=await auth(),h=await history(profile.dir,{offline,signal});
      row('Study',h.source+' · '+h.bars.length+' bars · 70/30 chronological split');
      const report=await propose({profile,bars:h.bars,source:h.source,opinion,...authInfo,signal});
      line(safeText(report.insight));
      for(const [i,c] of report.candidates.entries()){title('CANDIDATE '+(i+1));line(safeText(c.reason));for(const [k,a,b] of c.diff)row(k,a+' → '+b);showComparison(c.result);}
      if(apply){
        const index=report.candidates.findIndex(c=>!c.result.reason);
        if(index>=0){const v=applyCandidate(profile,report,index);row('Applied','v'+v.id+' · next entry');}
        else row('Retained','v'+active.id+' · no eligible candidate');
      }
      if(report.candidates.length)line('  /strategy adopt N explicitly adopts a reviewed candidate.');
      return;
    }
    if(cmd==='vault'){
      if(!action||action==='status'){data(await account());line('  /vault init | connect ADDRESS | import-executor | pause | resume | withdraw USDT/WHSK');return;}
      if(offline)throw Error('Vault operations require online mode.');
      if(action==='init'){const signer=await owner(profile.dir,secret);data(await provision(profile,signer,confirm));return;}
      if(action==='connect'){data(await connect(profile,rest[0]));return;}
      if(action==='import-executor'){
        if(profile.get('vault'))throw Error('Use a new profile before importing another executor.');
        const signer=new Wallet(await secret('Dedicated TESTNET executor private key'));
        const file=path.join(profile.dir,'executor.json');
        if(await optional(file))throw Error('An executor already exists in this profile.');
        await atomic(file,{privateKey:signer.privateKey});row('Executor',signer.address);return;
      }
      if(action==='executor'){row('Executor',(await executor(profile.dir)).address);return;}
      if(['pause','resume','withdraw'].includes(action)){line(await ownerAction(profile,action,rest[0],await owner(profile.dir,secret),confirm));return;}
      throw Error('Unknown vault action.');
    }
    if(cmd==='keeper'){
      const pid=profile.get('keeperPid');
      let alive=false;if(pid)try{process.kill(pid,0);alive=true;}catch{}
      if(!action||action==='status'){row('Process',alive?'Running · PID '+pid:'Stopped');const v=profile.get('vault');
        if(v){const beat=await optional(path.join(vaultDir(profile.dir,v.vault),'heartbeat.json'));if(beat){row('Heartbeat',stamp(beat.at));row('Last action',beat.bot.lastAction+' · '+beat.bot.reason);}}return;}
      if(action==='stop'){profile.put('stopKeeper',true);row('Keeper','Stop requested');return;}
      if(action!=='start'||offline||!profile.get('vault'))throw Error('Connect an online personal vault, then use /keeper start.');
      if(alive)throw Error('Keeper is already running.');
      const file=await open(path.join(profile.dir,'keeper.log'),'a',0o600);
      try{const child=spawn(process.execPath,[fileURLToPath(new URL('../scripts/keeper.mjs',import.meta.url)),'--personal'],
        {detached:true,stdio:['ignore',file.fd,file.fd],env:{...process.env,WICKLINE_STATE:profile.dir}});child.unref();row('Starting','PID '+child.pid+' · /keeper status');}
      finally{await file.close();}return;
    }
    throw Error('Unknown command. Use /help.');
  }
  function dispatch(input,signal){
    if(/^\/vault\s+(init|connect|import-executor|pause|resume|withdraw|executor)\b/.test(input.trim()))return profile.exclusive('vaultOperation',()=>run(input,signal));
    return run(input,signal);
  }
  return {run:dispatch,welcome(){line(style('1;36','W I C K L I N E')+'   '+style('2','2.0.0  /  HSK SPOT TERMINAL'));
    line('  HashKey Chain testnet · '+(offline?'offline recording':'observation / personal vault'));line('  /status   /replay   /strategy   /model   /help');}};
}
