import {readFile,writeFile,mkdir,readdir} from 'node:fs/promises';
import path from 'node:path';
import {id} from 'ethers';
import {net} from '../src/network.mjs';
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.woff2':'font/woff2','.webp':'image/webp','.png':'image/png','.txt':'text/plain'};
const artifacts={};
for(const file of await readdir('public',{recursive:true,withFileTypes:true})){
  if(!file.isFile())continue;const f=path.join(file.parentPath,file.name),name='/'+path.relative('public',f);
  artifacts[name]={mime:types[path.extname(f)]??'application/octet-stream',body:(await readFile(f)).toString('base64')};
}
const binds={assets:artifacts,recording:JSON.parse(await readFile('data/candles.json','utf8')),proof:JSON.parse(await readFile('data/proof.json','utf8')),
 networkConfig:{...net,selectors:Object.fromEntries(['setPaused(bool)','withdraw(address)','paused()','position()','spent()','realized()'].map(s=>[s.split('(')[0],id(s).slice(0,10)]))}};
const constants=Object.entries(binds).map(([k,v])=>'const '+k+'='+JSON.stringify(v)+';').join('\n');
const market=(await readFile('src/market.mjs','utf8')).replace(/^export /gm,'');
await mkdir('dist/server',{recursive:true});
await writeFile('dist/server/index.js',[constants,market,await readFile('src/worker.mjs','utf8')].join('\n'));
