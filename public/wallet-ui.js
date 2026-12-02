const mount=document.querySelector('#wallet-controls');
let config,wallet,account,paused;
const element=(name,content)=>{const tag=document.createElement(name);tag.textContent=content;return tag;};
function explorer(path,label){const a=element('a',label);a.href=config.chain.explorer+path;a.target='_blank';a.rel='noopener noreferrer';return a;}
function action(label,handler){
 const button=element('button',label);button.type='button';button.className='btn';
 button.onclick=async()=>{button.disabled=true;try{await handler();}catch(e){message(e.shortMessage||e.message||'Wallet request failed.');}finally{button.disabled=false;}};
 return button;
}
function message(text){const p=mount.querySelector('[role=status]');if(p)p.textContent=text;}
async function chainCheck(){
 const network=await wallet.request({method:'eth_chainId'});
 if(BigInt(network)!==133n)throw new Error('Switch your wallet to HashKey Chain testnet (133) to use owner controls.');
}
async function loadPause(){await chainCheck();return BigInt(await wallet.request({method:'eth_call',params:[{to:config.proof.vault,data:config.chain.selectors.paused},'latest']}))!==0n;}
async function transact(label,data){
 await chainCheck();
 const [current]=await wallet.request({method:'eth_accounts'});
 if(current?.toLowerCase()!==config.proof.owner.toLowerCase())throw new Error('Connect the vault owner account.');
 const hash=await wallet.request({method:'eth_sendTransaction',params:[{from:current,to:config.proof.vault,data,value:'0x0'}]});
 const p=mount.querySelector('[role=status]');p.replaceChildren(document.createTextNode(label+' submitted. '),explorer('/tx/'+hash,'View transaction'));
 for(let i=0;i<24;i++){await new Promise(r=>setTimeout(r,1700));const receipt=await wallet.request({method:'eth_getTransactionReceipt',params:[hash]});
   if(receipt){paused=await loadPause();draw();const state=mount.querySelector('[role=status]');state.replaceChildren(document.createTextNode(BigInt(receipt.status)===1n?label+' confirmed. ':'Transaction reverted. '),explorer('/tx/'+hash,'View receipt'));return;}}
}
function draw(){
 mount.replaceChildren();const {proof,chain}=config;
 const summary=element('p','Single buy limit '+proof.cap+' test USDT · Lifetime buy budget '+proof.budget+' test USDT · Permission expires '+new Date(proof.expires*1000).toISOString().slice(0,16).replace('T',' ')+' UTC.');
 const links=element('p','');links.append(explorer('/address/'+proof.vault,'Vault contract'),document.createTextNode(' · '),explorer('/address/'+proof.executor,'Executor'),document.createTextNode(' · '),explorer('/address/'+proof.demoPool,'HSKSwap pool'));
 const buttons=element('div','');buttons.className='wallet-actions';
 const status=element('p','');status.setAttribute('role','status');mount.append(summary,links,buttons,status);
 if(!account){buttons.append(action('Connect wallet',async()=>{
   wallet=window.ethereum;if(!wallet)throw new Error('Open this page in a browser with an EVM wallet to access owner controls.');
   [account]=await wallet.request({method:'eth_requestAccounts'});paused=null;draw();
   if(account?.toLowerCase()===proof.owner.toLowerCase()){paused=await loadPause();draw();}
 }));return;}
 if(account.toLowerCase()!==proof.owner.toLowerCase()){message('Connected for viewing. Only the designated owner can change this demo vault.');return;}
 if(paused===null||paused===undefined){buttons.append(action('Read vault status',async()=>{paused=await loadPause();draw();}));return;}
 const word=x=>x.replace(/^0x/,'').padStart(64,'0');
 buttons.append(action(paused?'Resume mandate':'Pause mandate',()=>transact(paused?'Resume':'Pause',chain.selectors.setPaused+word(paused?'0':'1'))));
 for(const [label,token] of [['test USDT',chain.cash],['WHSK',chain.asset]])buttons.append(action('Withdraw '+label,()=>transact('Withdraw '+label,chain.selectors.withdraw+word(token))));
 message('Withdrawals return the selected balance to the owner and pause trading.');
}
window.ethereum?.on?.('accountsChanged',()=>{account=null;paused=null;if(config)draw();});
window.ethereum?.on?.('chainChanged',()=>{paused=null;if(config)draw();});
fetch('/api/vault').then(r=>{if(!r.ok)throw new Error();return r.json();}).then(data=>{config=data;draw();}).catch(()=>mount.textContent='Vault settings could not be loaded. Refresh the page to try again.');
