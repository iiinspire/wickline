import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
const exec=promisify(execFile);
export const providers={
  deepseek:{provider:'deepseek',base:'https://api.deepseek.com',model:'deepseek-flash'},
  openai:{provider:'openai',base:'https://api.openai.com/v1',model:'gpt-4o-mini'}
};
export function endpoint(settings){
  const u=new URL(settings.base);
  const local=['localhost','127.0.0.1','[::1]'].includes(u.hostname);
  if((u.protocol!=='https:'&&!(local&&u.protocol==='http:'))||u.username||u.password||u.search||u.hash)throw Error('Use an HTTPS API base, or HTTP on localhost.');
  return u.href.replace(/\/$/,'')+'/chat/completions';
}
const account=s=>s.provider+'@'+endpoint(s);
export async function loadKey(s,session){
  const own=session.get(account(s));
  if(own)return own;
  const env=s.provider==='openai'?'OPENAI_API_KEY':s.provider==='deepseek'?'DEEPSEEK_API_KEY':'WICKLINE_MODEL_KEY';
  if(process.env[env])return process.env[env];
  if(process.platform==='darwin'){
    try{return (await exec('/usr/bin/security',['find-generic-password','-s','Wickline Model','-a',account(s),'-w'])).stdout.trim();}catch{}
  }
  return '';
}
export async function saveKey(s,key,session,persist=false){
  if(!key || /[\r\n\x00]/.test(key))throw Error('Invalid key.');
  if(persist){
    if(process.platform!=='darwin')throw Error('Keychain is available on macOS. Use session mode or an environment variable.');
    const quote=v=>'"'+v.replace(/["\\]/g,'\\$&')+'"';
    await new Promise((resolve,reject)=>{
      const child=spawn('/usr/bin/security',['-i'],{stdio:['pipe','ignore','ignore']});
      child.on('error',reject);child.on('exit',n=>n?reject(Error('Keychain write failed.')):resolve());
      child.stdin.on('error',reject);
      child.stdin.end('add-generic-password -U -s "Wickline Model" -a '+quote(account(s))+' -w '+quote(key)+'\n');
    });
  }
  session.set(account(s),key);
}
export const safeText=s=>String(s??'').replace(/\x1b\[[0-?]*[ -/]*[@-~]|[\x00-\x08\x0b-\x1f\x7f-\x9f]/g,'');
async function completion(settings,key,body,signal) {
  const response=await fetch(endpoint(settings),{method:'POST',redirect:'error',signal:AbortSignal.any([signal??new AbortController().signal,AbortSignal.timeout(90000)]),
    headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},body:JSON.stringify({model:settings.model,...body})});
  if(!response.ok)throw Error('Model service returned HTTP '+response.status+'. Check provider, model, key or quota.');
  return response;
}
export async function instruction(settings,key,messages,signal,format){
  const body={messages,stream:false};
  if(format)body.response_format=format;
  let r;
  try{r=await completion(settings,key,body,signal);}
  catch(e){
    if(!format||!/HTTP (400|422)/.test(e.message))throw e;
    delete body.response_format;r=await completion(settings,key,body,signal);
  }
  const content=(await r.json()).choices?.[0]?.message?.content;
  if(typeof content!=='string'||!content.trim())throw Error('Model returned an empty answer.');
  return content;
}
export async function streamAnswer(settings,key,messages,write,signal){
  const r=await completion(settings,key,{messages,stream:true},signal);
  if(r.headers.get('content-type')?.includes('application/json')){
    const text=safeText((await r.json()).choices?.[0]?.message?.content);
    if(!text)throw Error('Model returned no answer.');write(text);return text;
  }
  let pending='',answer='',finished=false;
  const onLine=line=>{
    if(!line.startsWith('data:'))return;
    const data=line.slice(5).trim();if(!data)return;
    if(data==='[DONE]'){finished=true;return;}
    const packet=JSON.parse(data);
    if(packet.error)throw Error('Model stream failed.');
    const c=packet.choices?.[0];
    if(c?.finish_reason)finished=true;
    const part=safeText(c?.delta?.content);
    if(part){write(part);answer+=part;}
  };
  for await(const chunk of r.body.pipeThrough(new TextDecoderStream())){
    const lines=(pending+chunk).split('\n');pending=lines.pop();
    for(const line of lines)onLine(line);
  }
  if(pending)onLine(pending);
  if(!finished || !answer.trim())throw Error('Model stream ended without a complete answer.');
  return answer;
}
export function jsonAnswer(raw){
  const trimmed=raw.trim().replace(/^\x60\x60\x60(?:json)?\s*/i,'').replace(/\s*\x60\x60\x60$/,'');
  try{return JSON.parse(trimmed);}catch{throw Error('Model returned invalid structured output. Configuration unchanged.');}
}
export async function chat(settings,key,messages,question,readData,write,signal){
  // The routing step exposes a closed list of read-only data sources, including for follow-up questions.
  const query={role:'user',content:question};
  const routing=await instruction(settings,key,[{role:'system',content:'Select the Wickline sources needed to answer the last message, including follow-ups. General questions need none. Return only JSON {sources:[...]}, selecting from market, portfolio, trades, strategy, replay. For a conceptual or unrelated question use {sources:[]}.'},...messages.slice(-6),query],signal,
    settings.provider==='deepseek'?{type:'json_object'}:{type:'json_schema',json_schema:{name:'research_sources',schema:{
      type:'object',additionalProperties:false,required:['sources'],properties:{sources:{type:'array',items:{enum:['market','portfolio','trades','strategy','replay']},maxItems:5}}
    }}});
  let names;
  try{const parsed=jsonAnswer(routing);names=Array.isArray(parsed)?parsed:parsed.sources;}catch{names=null;}
  // Smaller compatible models sometimes surround their route with commentary. Read public
  // evidence on an invalid route so ordinary conversation can still receive a grounded answer.
  if(!Array.isArray(names))names=['market','portfolio','trades','strategy'];
  const data=await readData([...new Set(names.filter(n=>['market','portfolio','trades','strategy','replay'].includes(n)))]);
  const system={role:'system',content:'You are Wickline. Answer open-ended questions in the user’s language. Source Wickline facts only from the supplied read-only data, give times or explorer links, distinguish historical simulations, historical-triggered test swaps and live test fills. Say when live news or other evidence is unavailable. Ordinary chat cannot apply changes. Use /tune for simulations. Data: '+JSON.stringify(data)};
  return streamAnswer(settings,key,[system,...messages.slice(-16),query],write,signal);
}
