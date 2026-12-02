import path from 'node:path';
import os from 'node:os';
import {mkdirSync,chmodSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {defaults,configWith} from './market.mjs';

export const stateDir=()=>path.resolve(process.env.WICKLINE_STATE || path.join(os.homedir(),'.wickline'));
export class Profile {
  constructor(dir=stateDir()) {
    this.dir=dir;
    mkdirSync(dir,{recursive:true,mode:0o700});
    const file=path.join(dir,'terminal.sqlite');
    this.db=new DatabaseSync(file);
    chmodSync(file,0o600);
    this.db.exec('PRAGMA busy_timeout=4000; CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY,value TEXT NOT NULL); CREATE TABLE IF NOT EXISTS versions (id INTEGER PRIMARY KEY, at TEXT NOT NULL, config TEXT NOT NULL, note TEXT NOT NULL)');
    this.db.prepare("INSERT OR IGNORE INTO versions VALUES (1,datetime('now'),?,?)").run(JSON.stringify(defaults),'Initial pullback rules');
  }
  get(key,fallback=null) {
    const row=this.db.prepare('SELECT value FROM settings WHERE key=?').get(key);
    return row?JSON.parse(row.value):fallback;
  }
  put(key,value) {this.db.prepare('INSERT OR REPLACE INTO settings VALUES (?,?)').run(key,JSON.stringify(value));}
  history() { return this.db.prepare('SELECT * FROM versions ORDER BY id DESC').all().map(r=>({...r,config:JSON.parse(r.config)})); }
  current() {const r=this.db.prepare('SELECT * FROM versions ORDER BY id DESC LIMIT 1').get();return {...r,config:JSON.parse(r.config)};}
  async exclusive(key,operation) {
    this.db.exec('BEGIN IMMEDIATE');
    try{
      const pid=this.get(key);
      if(pid){
        let alive=true;
        try{process.kill(pid,0);}catch(e){if(e.code==='ESRCH')alive=false;else throw e;}
        if(alive)throw Error('Another operation is active for this profile.');
      }
      this.put(key,process.pid);this.db.exec('COMMIT');
    }catch(e){this.db.exec('ROLLBACK');throw e;}
    try{return await operation();}finally{this.put(key,null);}
  }
  checkLimits(config) {
    const cap=this.get('vault')?.cap;
    if(cap!==undefined && config.orderSize>Number(cap))throw Error('Order size exceeds your connected vault cap.');
    for(const [key,[min,max]] of Object.entries(this.get('limits',{}))){
      if(config[key]<min||config[key]>max)throw Error('Outside personal limits: '+key+' ['+min+', '+max+']');
    }
  }
  commit(config,base,note) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const active=this.current();
      if(active.id!==base)throw Error('Strategy changed. Compare again against the current version.');
      const valid=configWith(defaults,config);this.checkLimits(valid);
      for(const key of this.get('locks',[]))if(active.config[key]!==valid[key])throw Error('Locked field: '+key);
      this.db.prepare("INSERT INTO versions(at,config,note) VALUES(datetime('now'),?,?)").run(JSON.stringify(valid),note);
      this.db.exec('COMMIT');
      return this.current();
    } catch(e){this.db.exec('ROLLBACK');throw e;}
  }
}
