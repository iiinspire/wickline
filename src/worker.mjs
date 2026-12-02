// build.mjs inlines the public artifacts and market helpers for the Worker deployment.
let cachedMarket=null;
async function freshBars(now) {
  if(cachedMarket && now-cachedMarket.at<45)return cachedMarket.bars;
  const response=await fetch(marketUrl,{signal:AbortSignal.timeout(4500),headers:{Accept:'application/json'}});
  if(!response.ok)throw new Error('Market feed '+response.status);
  const bars=candlesFromGate(await response.json(),now);
  if(bars.length<201)throw new Error('Insufficient continuous market history');
  cachedMarket={at:now,bars};return bars;
}
async function loadBeat(env){try{const object=await env.BUCKET?.get('keeper/status.json');return object?await object.json():null;}catch{return null;}}
async function desk(env) {
  const now=Math.floor(Date.now()/1000);
  const [fresh,beat]=await Promise.all([freshBars(now).catch(()=>null),loadBeat(env)]);
  const candidates=[fresh,beat?.candles,cachedMarket?.bars,recording].filter(b=>Array.isArray(b)&&b.length>=201);
  const bars=candidates.sort((a,b)=>b.at(-1)[0]-a.at(-1)[0])[0];
  const points=indicators(bars);
  const active=beat&&now-beat.at>=0&&now-beat.at<180;
  const fallback={running:false,status:beat?'Heartbeat overdue':'Awaiting heartbeat',reason:beat?'Executor heartbeat is over three minutes old.':'Executor status has not been reported.',position:null,spent:null};
  const bot=active?beat.bot:{...beat?.bot,...fallback};
  const live=snapshot(points,active?beat.bot.entryPrice:0,now);
  if(!active&&!live.stale){live.signal='HOLD';live.reason='Executor position is unconfirmed. Waiting for a fresh heartbeat.';}
  return {candles:bars,live,replay:replay(bars,points),proof:{...proof,receipts:[...proof.receipts,...(beat?.receipts??[])]},bot,
    decisions:beat?.decisions??[],analogs:analogs(points),heartbeat:beat?.at??null,chain:networkConfig};
}
function json(data,status=200){return Response.json(data,{status,headers:{'cache-control':'no-store'}});}
export default {async fetch(request,env={}){
  const path=new URL(request.url).pathname;
  if(path==='/api/heartbeat' && request.method==='POST'){
    if(!env.HEARTBEAT_TOKEN||request.headers.get('authorization')!=='Bearer '+env.HEARTBEAT_TOKEN)return json({error:'Unauthorized'},401);
    if(!env.BUCKET)return json({error:'Storage unavailable'},503);
    const body=await request.text();if(body.length>240000)return json({error:'Payload too large'},413);
    let beat;try{beat=JSON.parse(body);}catch{return json({error:'Malformed payload'},400);}
    if(!beat?.bot||!Array.isArray(beat.candles)||!Number.isInteger(beat.at)||Math.abs(Date.now()/1000-beat.at)>180)return json({error:'Invalid heartbeat'},400);
    await env.BUCKET.put('keeper/status.json',body);return json({ok:true});
  }
  if(request.method!=='GET'&&request.method!=='HEAD')return new Response('Method not allowed',{status:405});
  if(path==='/api/desk')return json(await desk(env));
  if(path==='/api/vault')return json({proof,chain:networkConfig});
  const file=assets[path==='/'?'/index.html':path];if(!file)return new Response('Not found',{status:404});
  const bytes=Uint8Array.from(atob(file.body),s=>s.charCodeAt(0));
  return new Response(request.method==='HEAD'?null:bytes,{headers:{'content-type':file.mime,'x-content-type-options':'nosniff'}});
}};
