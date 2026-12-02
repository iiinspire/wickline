// Replay-triggered integration run; only the disposable HSK test network is supported.
import path from 'node:path';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {Wallet,ContractFactory,parseEther,formatEther,toQuantity} from 'ethers';
import {net} from '../src/network.mjs';
import {replay,indicators,decide} from '../src/market.mjs';
import {atomic,optional,read,rpc,sendOnce,vault,token,state,orderData,fillEvent,receiptInfo,publicState} from '../src/chain.mjs';
const dir=process.env.WICKLINE_STATE;
const ownerAddress=process.env.WICKLINE_OWNER;
if(!dir||!ownerAddress||!process.env.OWNER_KEYSTORE||!process.env.OWNER_PASSWORD_FILE)throw new Error('Specify state directory and test owner keystore settings.');
await mkdir(dir,{recursive:true,mode:0o700});
const archive=JSON.parse(await readFile(process.env.OWNER_KEYSTORE,'utf8'));
archive.address=ownerAddress.slice(2).toLowerCase();
const owner=await Wallet.fromEncryptedJson(JSON.stringify(archive),await readFile(process.env.OWNER_PASSWORD_FILE,'utf8'));
if(owner.address.toLowerCase()!==ownerAddress.toLowerCase())throw new Error('Unexpected owner address');
const keyFile=path.join(dir,'executor.json');
if(!await optional(keyFile)) await atomic(keyFile,{privateKey:Wallet.createRandom().privateKey});
const keeper=new Wallet((await optional(keyFile)).privateKey);
const cap=parseEther('0.01'),budget=parseEther('0.04');
const setupFile=path.join(dir,'setup.json');let setup=await optional(setupFile);
if(!setup){setup={expires:Math.floor(Date.now()/1000)+48*3600};await atomic(setupFile,setup);}
const compiled=JSON.parse(await readFile('dist/contract/combined.json','utf8')).contracts['contracts/WicklineVault.sol:WicklineVault'];
const factory=new ContractFactory(compiled.abi,'0x'+compiled.bin);
const deployment=await factory.getDeployTransaction(keeper.address,net.cash,net.asset,net.quoter,net.router,cap,budget,setup.expires);
const deploy=await sendOnce(dir,'deploy',owner,{data:deployment.data});
const address=deploy.contractAddress;
const send=(label,signer,tx)=>sendOnce(dir,label,signer,tx);
console.log('Vault',address,'deployment',deploy.transactionHash);
await send('fund-executor',owner,{to:keeper.address,value:toQuantity(parseEther('0.003'))});
await send('fund-vault',owner,{to:net.cash,data:token.encodeFunctionData('transfer',[address,budget])});
const bars=JSON.parse(await readFile('data/candles.json','utf8')), points=indicators(bars);
const trades=replay(bars,points).trades;
let pair;
for(let i=1;i<trades.length;i++)if(trades[i].side==='SELL'&&trades[i-1].side==='BUY')pair=trades.slice(i-1,i+1);
if(!pair)throw new Error('No historical entry and exit in the bundled recording');
const receipts=[receiptInfo('Deploy strategy vault',deploy)];
for (const trade of pair){
  const buy=trade.side==='BUY',label=buy?'entry':'exit';
  const point=points.find(p=>p.time===trade.signalTime);
  let tx=await optional(path.join(dir,label+'.json'));
  if(!tx){const s=await state(address);
    if(decide(point,Number(formatEther(s.entryReference))).signal!==trade.side)throw new Error('Replay strategy and vault disagree');
    tx={to:address,data:await orderData(buy,buy?cap:s.position,point)};
  }
  const receipt=await send(label,keeper,tx), fill=fillEvent(receipt,address);
  if(fill.buy!==buy||Number(fill.bar)!==trade.signalTime)throw new Error('Vault event mismatch');
  const mined=await rpc('eth_getBlockByNumber',[receipt.blockNumber,false]);
  receipts.push({...receiptInfo('Replay-triggered '+(buy?'buy':'sell'),receipt),signalTime:trade.signalTime,executedAt:Number(mined.timestamp),
    amountIn:formatEther(fill.amountIn),amountOut:formatEther(fill.amountOut),side:trade.side});
  console.log(label,receipt.transactionHash);
}
await send('seal-replay',owner,{to:address,data:vault.encodeFunctionData('sealReplay')});
const s=await state(address);if(s.replayOpen||s.position!==0n||s.spent!==cap)throw new Error('Vault verification failed');
const probe=await rpc('eth_getBlockByNumber',['latest',false]);const now=Number(probe.timestamp),bar=Math.floor(now/900)*900-900;
let rejected=false;
try {await rpc('eth_call',[{from:keeper.address,to:address,data:vault.encodeFunctionData('execute',[true,cap+1n,1n,bar,1n,now+120])},'latest']);}
catch(e){if(!/budget/.test(e.message))throw e;rejected=true;}
if(!rejected)throw new Error('Oversized order was not rejected');
const proof={vault:address,owner:owner.address,executor:keeper.address,network:'HashKey Chain testnet · 133',demoPool:net.pool,poolFee:3000,
  cap:formatEther(cap),budget:formatEther(budget),...publicState(s),finalCash:formatEther(await read(net.cash,token,'balanceOf',[address])),
  summary:'Historical signals triggered two real testnet swaps. An oversized entry reverted in a read-only check. The vault now accepts only fresh closed bars.',
  receipts,rejection:{mode:'eth_call',reason:'budget',block:Number(probe.number)}};
await writeFile('data/proof.json',JSON.stringify(proof,null,2)+'\n');
console.log('Verified:',proof.realized,'test USDT realised before gas, next mandate expiry',new Date(proof.expires*1000).toISOString());
