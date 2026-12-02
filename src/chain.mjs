import {randomUUID} from 'node:crypto';
import {execFile,spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {readFile,writeFile,rename,mkdir} from 'node:fs/promises';
import path from 'node:path';
import {Interface,keccak256,toQuantity,formatEther,parseEther} from 'ethers';
import {setTimeout as sleep} from 'node:timers/promises';
import {net} from './network.mjs';
export const vault = new Interface([
 'function execute(bool,uint256,uint256,uint256,uint256,uint256)','function withdraw(address)','function setPaused(bool)','function sealReplay()',
 ...['position','lastSignalBar','entryReference','spent','cap','budget','expires'].map(n=>'function '+n+'() view returns(uint256)'),
 'function executor() view returns(address)','function owner() view returns(address)','function paused() view returns(bool)','function replayOpen() view returns(bool)',
 'function realized() view returns(int256)','event Fill(bool indexed buy,uint256 indexed bar,uint256 amountIn,uint256 amountOut,uint256 referencePrice)'
]);
export const token=new Interface(['function transfer(address,uint256) returns(bool)','function balanceOf(address) view returns(uint256)']);
const quote=new Interface(['function quoteExactInputSingle((address,address,uint256,uint24,uint160)) returns(uint256,uint160,uint32,uint256)']);
const curl=promisify(execFile);
export async function readUrl(url,signal){return JSON.parse((await curl('curl',['-fsS','--max-time','14',url],{maxBuffer:2e6,signal})).stdout);}
export async function post(url,body,headers=[]) {
  return new Promise((resolve,reject)=>{
    const proc=spawn('curl',['-fsS','--max-time','20','-H','Content-Type: application/json',...headers,'--data-binary','@-',url]);let data='',err='';
    proc.stdout.on('data',b=>data+=b);proc.stderr.on('data',b=>err+=b);proc.on('error',reject);
    proc.on('close',code=>code?reject(new Error(err.trim())):resolve(data));proc.stdin.on('error',()=>{});proc.stdin.end(JSON.stringify(body));
  });
}
export async function rpc(method,params){const reply=JSON.parse(await post(net.rpc,{jsonrpc:'2.0',id:1,method,params}));
  if(reply.error)throw new Error(reply.error.message);return reply.result;}
export async function read(to,abi,name,args=[],block='latest'){const result=await rpc('eth_call',[{to,data:abi.encodeFunctionData(name,args)},block]);
  return abi.decodeFunctionResult(name,result)[0];}
export async function state(address){
  const block=await rpc('eth_blockNumber',[]);
  const names=['position','lastSignalBar','entryReference','spent','cap','budget','expires','paused','replayOpen','executor','realized'];
  const vals=await Promise.all(names.map(n=>read(address,vault,n,[],block)));
  return Object.fromEntries(names.map((n,i)=>[n,vals[i]]));
}
export async function orderData(buy,input,point){
  const [a,b]=buy?[net.cash,net.asset]:[net.asset,net.cash];const block=await rpc('eth_blockNumber',[]);
  const out=await read(net.quoter,quote,'quoteExactInputSingle',[[a,b,input,net.fee,0]],block);
  const back=await read(net.quoter,quote,'quoteExactInputSingle',[[b,a,out,net.fee,0]],block);
  if(!out||back*10000n<input*9880n)throw new Error('DEX round-trip cost exceeds 1.20%.');
  const floor=(out*9980n+9999n)/10000n;
  return vault.encodeFunctionData('execute',[buy,input,floor,point.time,parseEther(point.price.toFixed(12)),Math.floor(Date.now()/1000)+180]);
}
export async function atomic(file,value){await mkdir(path.dirname(file),{recursive:true,mode:0o700});const tmp=file+'.'+randomUUID()+'.tmp';await writeFile(tmp,JSON.stringify(value,null,2)+'\n',{mode:0o600});await rename(tmp,file);}
export async function optional(file){try{return JSON.parse(await readFile(file,'utf8'));}catch(e){if(e.code==='ENOENT')return null;throw e;}}
export async function sendOnce(dir,label,signer,tx) {
  if(!/^[a-zA-Z0-9-]+$/.test(label))throw new Error('Invalid transaction ID');
  if(BigInt(await rpc('eth_chainId',[]))!==133n)throw new Error('Only HSK testnet is enabled');
  const file=path.join(dir,label+'.json'); let record=await optional(file);
  if(!record){
    const [nonce,gas,price]=await Promise.all([rpc('eth_getTransactionCount',[signer.address,'pending']),rpc('eth_estimateGas',[{...tx,from:signer.address}]),rpc('eth_gasPrice',[])]);
    const gasLimit=BigInt(gas)*125n/100n+5000n,gasPrice=BigInt(price);
    if(gasLimit*gasPrice>parseEther('0.015')||BigInt(tx.value??0)>parseEther('0.004'))throw new Error('Disposable testnet gas or transfer ceiling exceeded');
    const raw=await signer.signTransaction({...tx,chainId:133,type:0,nonce:Number(nonce),gasLimit,gasPrice});
    record={hash:keccak256(raw),raw}; await atomic(file,record);
  }
  let receipt=await rpc('eth_getTransactionReceipt',[record.hash]);
  if(!receipt){
    try{const accepted=await rpc('eth_sendRawTransaction',[record.raw]);if(accepted!==record.hash)throw new Error('Unexpected transaction hash');}
    catch(e){if(!/already known|nonce too low|known transaction/i.test(e.message))throw e;}
    for(let i=0;i<24&&!receipt;i++){await sleep(1200);receipt=await rpc('eth_getTransactionReceipt',[record.hash]);}
  }
  if(!receipt)throw new Error('Transaction still pending '+record.hash);
  if(BigInt(receipt.status)!==1n)throw new Error('Reverted transaction '+record.hash);
  return receipt;
}
export function fillEvent(receipt,address){
  for(const log of receipt.logs){if(log.address.toLowerCase()!==address.toLowerCase())continue;
    try {const event=vault.parseLog(log);if(event?.name==='Fill')return event.args;} catch{}}
  throw new Error('Confirmed transaction did not emit the expected vault Fill');
}
export function receiptInfo(label,receipt){return {label,hash:receipt.transactionHash,block:Number(receipt.blockNumber)};}
export function publicState(s){return {position:formatEther(s.position),positionSymbol:'WHSK',spent:formatEther(s.spent),spendSymbol:'test USDT',entryPrice:Number(formatEther(s.entryReference)),realized:formatEther(s.realized),lastBar:Number(s.lastSignalBar),paused:s.paused,expires:Number(s.expires)};}
