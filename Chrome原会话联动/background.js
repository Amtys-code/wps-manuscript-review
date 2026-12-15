'use strict';
const ORIGIN='http://127.0.0.1:58931';
let cached=null,cacheTime=0;
const PAGE_PROTOCOL=9,WAKE_ALARM='manuscript-background-check';
let backgroundTimer=null,backgroundRun=null,preferredTab=null,heldTabs=null,pagesStopped=false;
const storageReady=chrome.storage.local.setAccessLevel({accessLevel:'TRUSTED_CONTEXTS'});
function canonical(value){try{const u=new URL(value),m=u.pathname.match(/^\/(?:g\/(g-p-[a-f0-9]{32})(?:-[^/]+)?\/)?c\/([a-zA-Z0-9-]{10,100})\/?$/);if(u.origin==='https://chatgpt.com'&&m)return u.origin+'/'+(m[1]?'g/'+m[1]+'/':'')+'c/'+m[2];}catch(_){}return '';}
async function config(){await storageReady;return chrome.storage.local.get(['code','clientId']);}
async function request(path,body,code){
  const response=await fetch(ORIGIN+path,{method:body?'POST':'GET',headers:{'X-Review-Browser-Token':code,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(path.startsWith('/extension/wait?')?30000:7000),redirect:'error'});
  const result=await response.json();if(!response.ok)throw new Error(result.error?.message||'本地助手暂时无法连接。');return result;
}
// The worker is the only scheduler; content pages have no polling timer.
// Alarms recreate this loop after worker termination or browser restart.
async function protectTabs(tabs,active){
  if(!heldTabs)heldTabs=(await chrome.storage.session.get('reviewHeldTabs')).reviewHeldTabs||{};
  const wanted=new Set(active?tabs.map(tab=>String(tab.id)):[]);let changed=false;
  for(const id of Object.keys(heldTabs))if(!wanted.has(id)){
    try{await chrome.tabs.update(Number(id),{autoDiscardable:true});}catch(_){}
    delete heldTabs[id];changed=true;
  }
  for(const tab of tabs)if(active&&tab.autoDiscardable!==false&&!heldTabs[tab.id]){
    // Record before changing, so another worker instance can restore the flag.
    heldTabs[tab.id]=true;await chrome.storage.session.set({reviewHeldTabs:heldTabs});
    try{await chrome.tabs.update(tab.id,{autoDiscardable:false});}catch(_){delete heldTabs[tab.id];}
    changed=true;
  }
  if(changed)await chrome.storage.session.set({reviewHeldTabs:heldTabs});
}
function scheduleBackground(delay){
  clearTimeout(backgroundTimer);backgroundTimer=null;
  if(delay)backgroundTimer=setTimeout(backgroundTick,delay);
}
function backgroundTick(){
  if(backgroundRun)return backgroundRun;
  clearTimeout(backgroundTimer);backgroundTimer=null;
  let delay=0;
  backgroundRun=(async()=>{
    const c=await config();if(!c.code||!c.clientId){await protectTabs([],false);return;}
    delay=15000;
    const state=await request('/extension/state',null,c.code);cached=state;cacheTime=Date.now();
    const active=state.enabled!==false&&(state.sidebarActive||state.busy);
    if(!active){
      if(!pagesStopped){
        if(!heldTabs)heldTabs=(await chrome.storage.session.get('reviewHeldTabs')).reviewHeldTabs||{};
        const ids=new Set(Object.keys(heldTabs).map(Number));if(preferredTab!==null)ids.add(preferredTab);
        for(const id of ids)try{await chrome.tabs.sendMessage(id,{kind:'review-background-pause'},{frameId:0});}catch(_){}
        pagesStopped=true;
      }
      await protectTabs([],false);
      // Keep the local bridge aware of this worker, without querying tabs or
      // reading a page while the author edits in WPS.
      if(state.enabled!==false)await request('/extension/background',{clientId:c.clientId,status:'waiting'},c.code);
      await request('/extension/wait?revision='+state.revision+'&ms=25000',null,c.code);delay=100;return;
    }
    pagesStopped=false;
    const tabs=(await chrome.tabs.query({url:['https://chatgpt.com/*']})).filter(tab=>canonical(tab.url)===state.url).sort((a,b)=>Number(b.id===preferredTab)-Number(a.id===preferredTab));
    await protectTabs(tabs,state.busy);
    let status=tabs.length?'page_sleeping':'page_missing';
    for(const tab of tabs){
      if(tab.discarded||tab.frozen)continue;
      let timer;
      try{
        const reply=await Promise.race([chrome.tabs.sendMessage(tab.id,{kind:'review-background-tick'},{frameId:0}),new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('page_timeout')),5000);})]);
        if(reply?.protocol===PAGE_PROTOCOL){
          status='waiting';if(reply.connected){status='ready';preferredTab=tab.id;break;}continue;
        }
        status='script_missing';
      }catch(error){if(/Receiving end does not exist|Could not establish connection/i.test(error.message||''))status='script_missing';}
      finally{clearTimeout(timer);}
    }
    await request('/extension/background',{clientId:c.clientId,status},c.code);
    await request('/extension/wait?revision='+state.revision+'&ms='+(state.busy?4000:15000),null,c.code);delay=100;
  })().catch(async()=>{await protectTabs([],false).catch(()=>{});}).finally(()=>{backgroundRun=null;scheduleBackground(delay);});
  return backgroundRun;
}
async function initializeBackground(){
  if(!await chrome.alarms.get(WAKE_ALARM))await chrome.alarms.create(WAKE_ALARM,{periodInMinutes:0.5});
  return backgroundTick();
}
async function handle(message,sender){
  const popup=sender.id===chrome.runtime.id && !sender.tab && sender.url===chrome.runtime.getURL('popup.html');
  if(popup && message.kind==='connect'){
    const code=String(message.code||'').trim();if(!/^[a-f0-9]{64}$/.test(code))throw new Error('请从 WPS 侧栏复制完整的浏览器配对码。');
    const state=await request('/extension/state',null,code);
    if(!state.url)throw new Error('请先在 WPS 中保存原会话关联，再连接扩展。');
    const old=await config();const bytes=crypto.getRandomValues(new Uint8Array(16));
    const clientId=old.clientId||Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
    await chrome.storage.local.set({code,clientId});cached=state;cacheTime=Date.now();backgroundTick();return {state};
  }
  if(popup && message.kind==='disconnect'){await chrome.storage.local.remove(['code']);cached=null;await protectTabs([],false);backgroundTick();return {ok:true};}
  if(popup && message.kind==='status'){const c=await config();return {paired:!!c.code,state:c.code?await request('/extension/state',null,c.code):null};}
  // Page scripts cannot invoke this handler: there is no externally_connectable route.
  // Content scripts may request only these fixed operations, never arbitrary URLs.
  if(sender.id!==chrome.runtime.id || !sender.tab || sender.frameId!==0 || !String(sender.url||'').startsWith('https://chatgpt.com/'))throw new Error('来源不符合关联要求。');
  const c=await config();if(!c.code)return {paired:false};
  if(message.kind==='settings'){
    if(!cached||Date.now()-cacheTime>5000){cached=await request('/extension/state',null,c.code);cacheTime=Date.now();}
    return {paired:true,url:cached.url,enabled:cached.enabled!==false,active:cached.enabled!==false&&(cached.sidebarActive||cached.busy)};
  }
  if(message.kind!=='poll' && message.kind!=='event')throw new Error('不支持这个操作。');
  const tab=await chrome.tabs.get(sender.tab.id),url=canonical(tab.url);
  const leaving=message.kind==='event' && message.type==='error' && message.code==='conversation_changed';
  if(!cached?.url || !leaving && (!url || url!==cached.url || canonical(message.url)!==url))throw new Error('当前标签页不是已关联的原会话。');
  const body={url:leaving?cached.url:url,clientId:c.clientId,instanceId:message.instanceId};
  if(message.kind==='poll')body.page=message.page;
  else{
    body.id=message.id;body.type=message.type;
    if(typeof message.text==='string')body.text=message.text;
    if(typeof message.code==='string')body.code=message.code;
    if(['update','done','snapshot'].includes(message.type)&&message.rich&&typeof message.rich==='object')body.rich=message.rich;
    if(['progress','snapshot'].includes(message.type)&&message.progress&&typeof message.progress==='object')body.progress=message.progress;
    if(message.type==='snapshot')for(const key of ['question','userId','answerId'])if(typeof message[key]==='string')body[key]=message[key];
  }
  const result=await request(message.kind==='poll'?'/extension/poll':'/extension/event',body,c.code);
  if(message.kind==='poll')preferredTab=sender.tab.id;
  return result;
}
chrome.runtime.onMessage.addListener((message,sender,reply)=>{
  handle(message||{},sender).then(data=>reply({ok:true,data}),error=>reply({ok:false,error:error.message||'连接暂时不可用。'}));return true;
});
chrome.alarms.onAlarm.addListener(alarm=>{if(alarm.name===WAKE_ALARM)backgroundTick();});
chrome.runtime.onStartup.addListener(()=>{initializeBackground().catch(()=>{});});
chrome.runtime.onInstalled.addListener(()=>{initializeBackground().catch(()=>{});});
chrome.storage.onChanged.addListener((changes,area)=>{if(area==='local'&&(changes.code||changes.clientId)){cached=null;backgroundTick();}});
chrome.tabs.onUpdated.addListener((id,change,tab)=>{if(canonical(tab.url)===cached?.url&&(change.status==='complete'||change.discarded===false||change.frozen===false))backgroundTick();});
initializeBackground().catch(()=>{});
