import { readFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { atomicJSON } from './storage.mjs';
import { ReviewError } from './errors.mjs';

// One idle stream per WPS surface; no periodic calls into the document host.
export class ReviewControl {
  constructor(directory=null,{enabled=false}={}) {
    this.directory=directory;this.enabled=enabled;this.revision=1;this.clients=new Set();this.waiters=new Set();this.listeners=new Set();this.tail=Promise.resolve();
    this.ready=this.load();this.ready.catch(()=>{});
  }
  async load(){
    if(!this.directory)return;
    try{const data=JSON.parse(await readFile(join(this.directory,'power.json'),'utf8'));if(typeof data.enabled!=='boolean')throw new Error('bad power');this.enabled=data.enabled;}
    catch(e){if(e.code!=='ENOENT')throw new ReviewError('power_config','助手开关配置无法读取。请运行诊断助手。',500);}
  }
  state(){return {enabled:this.enabled,revision:this.revision};}
  async set(enabled){
    if(typeof enabled!=='boolean')throw new ReviewError('invalid_power','开关状态不正确。');
    const run=async()=>{
      await this.ready;
      if(this.enabled===enabled)return this.state();
      if(this.directory){await mkdir(this.directory,{recursive:true,mode:0o700});await atomicJSON(join(this.directory,'power.json'),{enabled});}
      if(this.enabled!==enabled){this.enabled=enabled;for(const fn of this.listeners)fn(enabled);this.wake();this.broadcast({type:'power',...this.state()});}
      return this.state();
    };
    const next=this.tail.then(run,run);this.tail=next.catch(()=>{});return next;
  }
  wake(){this.revision++;for(const wake of Array.from(this.waiters))wake();}
  wait(revision,signal,ms=25000){
    if(revision!==this.revision||signal.aborted)return Promise.resolve();
    return new Promise(resolve=>{
      const finish=()=>{clearTimeout(timer);this.waiters.delete(finish);signal.removeEventListener('abort',finish);resolve();};
      const timer=setTimeout(finish,Math.max(500,Math.min(25000,ms||25000)));timer.unref?.();this.waiters.add(finish);signal.addEventListener('abort',finish,{once:true});
    });
  }
  attach(response,host,entry){
    const client={response,host,entry};this.clients.add(client);response.on('close',()=>this.clients.delete(client));
    this.send(client,{type:'power',...this.state()});return client;
  }
  send(client,event){if(client.response.destroyed)return;if(client.response.writableLength>128000){client.response.end();return;}client.response.write(JSON.stringify(event)+'\n');}
  broadcast(event,host=null,entry=null){for(const c of this.clients)if((host===null||host===c.host)&&(entry===null||entry===c.entry))this.send(c,event);}
  hasEntry(host){return Array.from(this.clients).some(c=>c.entry&&c.host===host);}
  close(){for(const c of this.clients)c.response.end();this.clients.clear();for(const wake of Array.from(this.waiters))wake();}
}
