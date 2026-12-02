import path from 'node:path';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {ContractFactory,Interface,Wallet,formatEther,getAddress,parseEther,toQuantity} from 'ethers';
import {net} from './network.mjs';
import {atomic,optional,read,rpc,sendOnce,state,publicState,token,vault} from './chain.mjs';
export const artifact=JSON.parse(await readFile(new URL('../data/vault-artifact.json',import.meta.url)));
const abi=new Interface(artifact.abi);
const cap=parseEther('0.01'),budget=parseEther('0.04');
export function vaultDir(dir,address){return path.join(dir,'vaults',getAddress(address));}
export function matchingCode(code){
  const mask=hex=>{
    const bytes=Buffer.from(hex.slice(2),'hex');
    for(const {start,length} of artifact.immutableSlots)bytes.fill(0,start,start+length);
    // Strip compiler metadata. Compare all executable bytes with immutable slots normalized.
    const metadataSize=bytes.readUInt16BE(bytes.length-2);
    if(metadataSize+2>=bytes.length)throw Error('Invalid contract metadata.');
    return bytes.subarray(0,bytes.length-metadataSize-2);
  };
  if(code.length<100)return false;
  return mask(code).equals(mask(artifact.runtime));
}
export async function inspect(address){
  address=getAddress(address);
  if(BigInt(await rpc('eth_chainId',[]))!==133n)throw Error('HSK testnet required.');
  if(!matchingCode(await rpc('eth_getCode',[address,'latest'])))throw Error('Unrecognized vault bytecode.');
  const names=['owner','cash','asset','router','quoter','fee'];
  const [s,...values]=await Promise.all([state(address),...names.map(n=>read(address,abi,n,[]))]);
  const fields=Object.fromEntries(names.map((n,i)=>[n,values[i]]));
  for(const n of ['cash','asset','router','quoter'])if(getAddress(fields[n])!==getAddress(net[n]))throw Error('Unexpected vault '+n);
  if(fields.fee!==BigInt(net.fee))throw Error('Unexpected pool fee.');
  const balance=await read(net.cash,token,'balanceOf',[address]);
  return {...publicState(s),vault:address,owner:fields.owner,executor:s.executor,cap:formatEther(s.cap),budget:formatEther(s.budget),cashBalance:formatEther(balance),replayOpen:s.replayOpen};
}
async function createPrivate(file,data){
  try{await writeFile(file,JSON.stringify(data)+'\n',{flag:'wx',mode:0o600});}
  catch(e){if(e.code!=='EEXIST')throw e;}
}
export async function executor(dir){
  await mkdir(dir,{recursive:true,mode:0o700});
  const file=path.join(dir,'executor.json');
  if(!await optional(file))await createPrivate(file,{privateKey:Wallet.createRandom().privateKey});
  return new Wallet((await optional(file)).privateKey);
}
export async function owner(dir,askSecret){
  const file=process.env.OWNER_KEYSTORE??path.join(dir,'owner-keystore.json');
  let json=await optional(file);
  if(!json&&process.env.OWNER_KEYSTORE)throw Error('Owner keystore does not exist.');
  const pass=process.env.OWNER_PASSWORD_FILE?(await readFile(process.env.OWNER_PASSWORD_FILE,'utf8')).trimEnd():await askSecret(json?'Owner keystore password':'Choose a password for the new owner keystore');
  if(!pass)throw Error('A keystore password is required.');
  if(!json){
    if(pass.length<8)throw Error('Choose a password of at least eight characters.');
    const encrypted=await Wallet.createRandom().encrypt(pass);
    await createPrivate(file,JSON.parse(encrypted));json=await optional(file);
  }
  return Wallet.fromEncryptedJson(JSON.stringify(json),pass);
}
export async function connect(profile,address){
  const s=await inspect(address);
  const key=await optional(path.join(profile.dir,'executor.json'));
  if(!key||new Wallet(key.privateKey).address!==getAddress(s.executor))throw Error('Vault executor does not match this profile. Import its dedicated executor with /vault import-executor.');
  const localOwner=await optional(process.env.OWNER_KEYSTORE??path.join(profile.dir,'owner-keystore.json'));
  if(localOwner?.address && getAddress('0x'+localOwner.address.replace(/^0x/i,''))!==getAddress(s.owner))throw Error('The configured owner keystore does not own this vault.');
  if(s.replayOpen)throw Error('Personal vault must be sealed for live-only execution.');
  if(profile.get('vault') && profile.get('vault').vault!==s.vault)throw Error('Use a separate WICKLINE_STATE directory for another vault.');
  profile.put('vault',{vault:s.vault,executor:s.executor,owner:s.owner,cap:s.cap,budget:s.budget,expires:s.expires});return s;
}
export async function provision(profile,signer,confirm){
  const existing=profile.get('vault');if(existing)return inspect(existing.vault);
  const dir=path.join(profile.dir,'deployment'),keeper=await executor(profile.dir);
  let setup=await optional(path.join(dir,'setup.json'));
  if(setup && (setup.owner!==signer.address||setup.executor!==keeper.address))throw Error('Deployment identity mismatch.');
  const hasDeploy=await optional(path.join(dir,'deploy.json'));
  if(!hasDeploy){
    const [gas,cash]=await Promise.all([rpc('eth_getBalance',[signer.address,'latest']),read(net.cash,token,'balanceOf',[signer.address])]);
    if(BigInt(gas)<parseEther('0.003') || cash<budget)throw Error('Fund owner '+signer.address+' with 0.04 test USDT and test HSK for gas plus 0.003 test HSK for its executor. Then repeat /vault init.');
  }
  await confirm('Deploy, seal and fund personal chain-133 vault: 0.04 test USDT, 0.003 test HSK to executor, 0.01 per order, 48h. Owner '+signer.address);
  if(!setup){setup={owner:signer.address,executor:keeper.address,expires:Math.floor(Date.now()/1000)+48*3600};await atomic(path.join(dir,'setup.json'),setup);}
  const factory=new ContractFactory(artifact.abi,artifact.bytecode);
  const tx=await factory.getDeployTransaction(keeper.address,net.cash,net.asset,net.quoter,net.router,cap,budget,setup.expires);
  const receipt=await sendOnce(dir,'deploy',signer,{data:tx.data}),address=receipt.contractAddress;
  await sendOnce(dir,'seal',signer,{to:address,data:vault.encodeFunctionData('sealReplay')});
  if(setup.expires<=Date.now()/1000)throw Error('This deployment mandate has expired. Create a fresh profile for a new vault.');
  await sendOnce(dir,'fund-keeper',signer,{to:keeper.address,value:toQuantity(parseEther('0.003'))});
  await sendOnce(dir,'fund-vault',signer,{to:net.cash,data:token.encodeFunctionData('transfer',[address,budget])});
  return connect(profile,address);
}
export async function ownerAction(profile,action,asset,signer,confirm){
  const address=profile.get('vault')?.vault;
  if(!address)throw Error('Connect a personal vault first.');
  const info=await inspect(address);
  if(getAddress(info.owner)!==signer.address)throw Error('This keystore does not own the selected vault.');
  const withdraw=action==='withdraw';
  if(withdraw && !['USDT','WHSK'].includes(asset))throw Error('Choose USDT or WHSK.');
  const data=withdraw?vault.encodeFunctionData('withdraw',[asset==='USDT'?net.cash:net.asset]):vault.encodeFunctionData('setPaused',[action==='pause']);
  await confirm(action+' '+(asset||'')+' · '+address+' · HSK testnet');
  const dir=vaultDir(profile.dir,address),file=path.join(dir,'pending-owner.json');
  const pending=await optional(file)??{label:'owner-'+Date.now(),data};
  if(pending.data!==data)throw Error('Complete the previous owner action first.');
  await atomic(file,pending);
  let receipt;
  try{receipt=await sendOnce(dir,pending.label,signer,{to:address,data});}
  catch(e){
    if(e.message.startsWith('Reverted transaction')||!await optional(path.join(dir,pending.label+'.json')))await atomic(file,null);
    throw e;
  }
  await atomic(file,null);return net.explorer+'/tx/'+receipt.transactionHash;
}
