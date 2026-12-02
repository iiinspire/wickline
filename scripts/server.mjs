import http from 'node:http';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import worker from '../dist/server/index.js';
const dir=process.env.WICKLINE_STATE;
const env={BUCKET:{async get(){if(!dir)return null;try{return {json:async()=>JSON.parse(await readFile(path.join(dir,'heartbeat.json'),'utf8'))};}catch{return null;}}}};
const server=http.createServer(async(req,res)=>{try{
  const result=await worker.fetch(new Request('http://127.0.0.1'+req.url,{method:req.method}),env);
  res.writeHead(result.status,Object.fromEntries(result.headers));res.end(Buffer.from(await result.arrayBuffer()));
}catch(e){res.writeHead(500);res.end(e.message);}});
server.listen(Number(process.env.PORT||4348),'127.0.0.1',()=>console.log('http://127.0.0.1:'+server.address().port));
