import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createServer} from 'node:net';
import {setTimeout as wait} from 'node:timers/promises';
import {Wallet,Interface,parseEther,toQuantity,formatEther} from 'ethers';
import {net} from '../src/network.mjs';
import {Profile} from '../src/profile.mjs';
import {provision,ownerAction,executor,inspect} from '../src/personal.mjs';
import {rpc,orderData,sendOnce,fillEvent} from '../src/chain.mjs';

const coinFile=new URL('../out/Vault.t.sol/MockCoin.json',import.meta.url);
const ready=existsSync(coinFile)&&spawnSync('anvil',['--version']).status===0;
test('personal vault provisioning, sealed execution, buy/sell and owner controls on isolated chain 133',{skip:!ready,timeout:60000},async t=>{
  const dir=await mkdtemp(path.join(os.tmpdir(),'wickline-anvil-')),p=new Profile(dir);
  const socket=createServer();await new Promise(r=>socket.listen(0,'127.0.0.1',r));
  const port=socket.address().port;await new Promise(r=>socket.close(r));
  const old=net.rpc;net.rpc='http://127.0.0.1:'+port;
  const proc=spawn('anvil',['--host','127.0.0.1','--port',String(port),'--chain-id','133','--silent'],{stdio:'ignore'});
  t.after(async()=>{proc.kill();net.rpc=old;p.db.close();await rm(dir,{recursive:true,force:true});});
  for(let i=0;i<80;i++){try{await rpc('eth_chainId',[]);break;}catch{await wait(50);}}
  const coin=JSON.parse(await readFile(coinFile));
  const pool=JSON.parse(await readFile(new URL('../out/Vault.t.sol/MockPool.json',import.meta.url)));
  for(const [where,code] of [[net.cash,coin],[net.asset,coin],[net.router,pool],[net.quoter,pool]]){
    await rpc('anvil_setCode',[where,code.deployedBytecode.object]);
  }
  const signer=Wallet.createRandom();await rpc('anvil_setBalance',[signer.address,toQuantity(parseEther('1'))]);
  const setup=async(label,to,iface,method,args)=>sendOnce(dir,label,signer,{to,data:new Interface(iface).encodeFunctionData(method,args)});
  await setup('mint',net.cash,coin.abi,'mint',[signer.address,parseEther('1')]);
  for(const [i,a] of [net.router,net.quoter].entries())await setup('rate-'+i,a,pool.abi,'setRate',[9990]);
  const allow=async()=>{};
  const v=await provision(p,signer,allow);
  assert.equal(v.cashBalance,'0.04');assert.equal(v.cap,'0.01');assert.equal(v.replayOpen,false);
  assert.equal((await provision(p,signer,allow)).vault,v.vault);
  const robot=await executor(dir);
  let block=await rpc('eth_getBlockByNumber',['latest',false]);
  let bar=Math.floor(Number(block.timestamp)/900)*900-900;
  const point={time:bar,price:.08};
  const buy=await sendOnce(dir,'buy',robot,{to:v.vault,data:await orderData(true,parseEther('0.005'),point)});
  const bought=fillEvent(buy,v.vault);assert.equal(formatEther(bought.amountIn),'0.005');
  assert.equal((await inspect(v.vault)).spent,'0.005');
  // Advance test-chain time and use its clock for the second transaction deadline.
  await rpc('evm_increaseTime',[900]);await rpc('evm_mine',[]);
  block=await rpc('eth_getBlockByNumber',['latest',false]);const now=Number(block.timestamp);
  const iface=new Interface(['function execute(bool,uint256,uint256,uint256,uint256,uint256)']);
  const sell=iface.encodeFunctionData('execute',[false,bought.amountOut,bought.amountOut*9975n/10000n,bar+900,parseEther('0.08'),now+180]);
  const sold=await sendOnce(dir,'sell',robot,{to:v.vault,data:sell});assert.equal(fillEvent(sold,v.vault).buy,false);
  for(const action of ['pause','resume','withdraw'])await ownerAction(p,action,'USDT',signer,allow);
  const final=await inspect(v.vault);assert.equal(final.paused,true);assert.equal(final.cashBalance,'0.0');
});
