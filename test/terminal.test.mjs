import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import {mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {Profile} from '../src/profile.mjs';
import {defaults,configWith,decide,strategyPoints} from '../src/market.mjs';
import {recording,compare,verdict,runReplay} from '../src/research.mjs';
import {propose,applyCandidate} from '../src/tune.mjs';
import {chat,instruction,endpoint} from '../src/model.mjs';
import {artifact,matchingCode} from '../src/personal.mjs';

async function profileFor(t){
  const dir=await mkdtemp(path.join(os.tmpdir(),'wickline-test-')),p=new Profile(dir);
  t.after(async()=>{p.db.close();await rm(dir,{recursive:true,force:true});});return p;
}
test('breakout excludes the signal bar and follows the next open',()=>{
  const c=configWith(defaults,{strategy:'breakout'}),p=strategyPoints(recording,c);
  for(let i=200;i<p.length;i++){
    assert.equal(p[i].ceiling,Math.max(...recording.slice(i-20,i).map(b=>b[2])));
    assert.equal(p[i].floor,Math.min(...recording.slice(i-10,i).map(b=>b[3])));
  }
  const trades=runReplay(recording,c).trades;
  assert.ok(trades.length>0);
  for(const fill of trades)assert.equal(fill.time,fill.signalTime+900);
  assert.equal(decide({...p[300],price:10,sma:2,priorSma:3,ceiling:9,volume:1},0,{...c,risingSma:true}).signal,'HOLD');
});
test('locks, malformed changes and conflicting edits fail without a version change',async t=>{
  const p=await profileFor(t);
  p.put('locks',['orderSize']);assert.throws(()=>p.commit({...defaults,orderSize:.005},1,'test'),/Locked/);
  assert.throws(()=>configWith(defaults,{arbitrary:true}));assert.throws(()=>configWith(defaults,{stopPct:NaN}));
  assert.equal(p.commit({...defaults,strategy:'breakout'},1,'test').id,2);
  assert.throws(()=>p.commit(defaults,1,'stale'),/changed/);
});
test('model sees only training data, thin holdout retains version, manual adoption and rollback work',async t=>{
  const p=await profileFor(t),cut=Math.floor(.7*recording.length);
  const response={insight:'Compare range entries',goal:'higherReturn',locked:['orderSize'],candidates:[{changes:{strategy:'breakout'},reason:'Compare a range entry.'}]};
  const request=async(_s,_k,m)=>{
    const sent=JSON.parse(m[1].content);
    assert.equal(sent.training.latest.time,recording[cut-1][0]);assert.equal(sent.training.bars,cut);
    return JSON.stringify(response);
  };
  const args={profile:p,bars:recording,source:'recording',opinion:'keep the order size fixed',request};
  const proposal=await propose(args);
  assert.equal(proposal.candidates[0].result.baseline.trades,0);
  assert.throws(()=>applyCandidate(p,proposal,0),/Evidence limited/);
  const v=applyCandidate(p,proposal,0,true);assert.equal(v.config.strategy,'breakout');
  p.commit(p.history()[1].config,v.id,'Rollback');assert.equal(p.current().config.strategy,'pullback');
  response.candidates[0].changes.orderSize=.005;
  await assert.rejects(propose(args),/locked/);
});
test('eligible benchmark improves a specified metric and applies exactly once',async t=>{
  const p=await profileFor(t);
  const bars=Array.from({length:4000},(_,i)=>{
    const close=5+i*.001+.18*Math.sin(i*.17),open=5+(i-1)*.001+.18*Math.sin((i-1)*.17);
    return [i*900,open,Math.max(open,close)+.001,Math.min(open,close)-.001,close,100];
  });
  const result=compare(bars,defaults,{...defaults,orderSize:.005},'lowerDrawdown');
  assert.equal(result.reason,null);
  const report={base:1,candidates:[{config:{...defaults,orderSize:.005},result}]};
  assert.equal(applyCandidate(p,report,0).config.orderSize,.005);
  assert.throws(()=>applyCandidate(p,report,0),/changed/);
  assert.ok(verdict(result.baseline,result.baseline,'higherReturn'));
});
test('compatible provider routing, chunked answer, auth error and cancellation',async t=>{
  let calls=0;
  const server=createServer(async(req,res)=>{
    const chunks=[];for await(const c of req)chunks.push(c);
    const body=JSON.parse(Buffer.concat(chunks));
    if(req.headers.authorization!=='Bearer test'){res.writeHead(401).end();return;}
    calls++;
    if(body.stream){
      assert.match(body.messages[0].content,/HSK evidence/);
      res.writeHead(200,{'Content-Type':'text/event-stream'});
      res.write('data: {"choices":[{"delta":{"content":"Verified "}}]}\r\n\r\n');
      res.end('data: {"choices":[{"delta":{"content":"signal"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    }else res.end(JSON.stringify({choices:[{message:{content:'["market"]'}}]}));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>server.close());
  const s={provider:'custom',base:'http://127.0.0.1:'+server.address().port,model:'fixture'};
  let out='';
  assert.equal(await chat(s,'test',[],'status?',async names=>{assert.deepEqual(names,['market']);return 'HSK evidence';},s=>out+=s),'Verified signal');
  assert.equal(out,'Verified signal');assert.equal(calls,2);
  await assert.rejects(instruction(s,'bad',[]),/401/);
  await assert.rejects(instruction(s,'test',[],AbortSignal.abort()));
  assert.throws(()=>endpoint({...s,base:'http://example.com'}),/HTTPS/);
});
test('vault runtime verification rejects different bytecode',()=>{
  assert.ok(matchingCode(artifact.runtime));assert.equal(matchingCode('0x'),false);
  assert.equal(matchingCode('0x00'+artifact.runtime.slice(4)),false);
});
