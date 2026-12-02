#!/usr/bin/env node
import {createInterface} from 'node:readline/promises';
import {Writable} from 'node:stream';
import {Profile} from '../src/profile.mjs';
import {terminal} from '../src/terminal.mjs';

const argv=process.argv.slice(2);
if(argv.includes('--version')){console.log('2.0.0');process.exit(0);}
const offline=argv.includes('--offline');
const args=argv.filter(a=>a!=='--offline');
const tty=!!(process.stdin.isTTY&&process.stdout.isTTY);
const profile=new Profile();
let rl,muted=false,controller,quitting=false;
const output=new Writable({write(chunk,enc,done){if(!muted)process.stdout.write(chunk);done();}});
const prompts=()=>rl??=createInterface({input:process.stdin,output,terminal:tty,historySize:0});
async function ask(label){
  if(!tty)throw Error('Interactive terminal required for '+label+'.');
  return prompts().question(label+'  › ',{signal:controller?.signal});
}
async function secret(label){
  if(!tty)throw Error('Use an interactive terminal for secret input.');
  process.stdout.write(label+'  › ');
  muted=true;
  try{return await prompts().question('',{signal:controller?.signal});}
  finally{muted=false;process.stdout.write('\n');}
}
const app=terminal({profile,offline,ask,secret,write:s=>process.stdout.write(s),color:tty&&!process.env.NO_COLOR});
async function dispatch(line,single=false){
  controller=new AbortController();
  try{return await app.run(line,controller.signal);}
  catch(e){
    process.stderr.write((controller.signal.aborted?'Cancelled':String(e.shortMessage??e.message).replace(/[\x00-\x1f\x7f]/g,' '))+'\n');
    if(single)process.exitCode=1;
  }finally{controller=null;}
}
try{
  if(args.length){
    const [cmd,...tail]=args;
    const line=cmd==='ask'?tail.join(' '):'/'+(cmd==='--help'?'help':cmd.replace(/^\//,''))+' '+tail.join(' ');
    const interrupt=()=>controller?.abort();process.once('SIGINT',interrupt);
    await dispatch(line,true);process.removeListener('SIGINT',interrupt);
  }else{
    app.welcome();
    const input=prompts();
    input.on('SIGINT',()=>{if(controller)controller.abort();else{quitting=true;input.close();}});
    if(tty){
      while(!quitting){
        let s;try{s=await input.question('\nwickline › ');}catch{break;}
        if(await dispatch(s)==='exit')break;
      }
    }else for await(const line of input){if(await dispatch(line)==='exit')break;}
  }
}finally{rl?.close();profile.db.close();}
