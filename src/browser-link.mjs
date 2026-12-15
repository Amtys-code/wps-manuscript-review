import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { atomicJSON } from './storage.mjs';
import { sameSecret } from './auth.mjs';
import { ReviewError } from './errors.mjs';
import { checkedRichContent } from './rich-content.mjs';

export const BROWSER_PAGE_PROTOCOL = 9;

// Only public progress labels and commentary are accepted; never HTML or internal traces.
export function checkedProgress(value) {
  if(!value || !['waiting','thinking','answering','complete'].includes(value.phase) || !Array.isArray(value.summaries) || value.summaries.length>20 || value.summaries.some(text=>typeof text!=='string'||text.length>3000) || typeof value.label!=='string' || value.label.length>200 || !Number.isFinite(value.elapsedMs) || value.elapsedMs<0 || value.elapsedMs>600_000)return null;
  const result={phase:value.phase,label:value.label,elapsedMs:Math.floor(value.elapsedMs),summaries:value.summaries.map(text=>text.trim()).filter(Boolean)};
  if(value.entries!==undefined){
    if(!Array.isArray(value.entries)||value.entries.length>80)return null;
    let size=0;const ids=new Set();result.entries=[];
    for(const entry of value.entries){
      if(!entry||!['commentary','activity'].includes(entry.kind)||typeof entry.id!=='string'||!entry.id||entry.id.length>200||ids.has(entry.id)||typeof entry.text!=='string'||entry.text.length>6000)return null;
      ids.add(entry.id);size+=entry.text.length;if(size>120000)return null;
      if(entry.text.trim())result.entries.push({id:entry.id,kind:entry.kind,text:entry.text.trim()});
    }
  }
  return result;
}

export function conversationURL(value) {
  let url;
  try { url = new URL(value); } catch {}
  const match=url?.pathname.match(/^\/(?:g\/(g-p-[a-f0-9]{32})(?:-[^/]+)?\/)?c\/([a-zA-Z0-9-]{10,100})\/?$/);
  if (!url || url.origin !== 'https://chatgpt.com' || url.username || url.password || !match) throw new ReviewError('conversation_url', '请填写 ChatGPT 原对话的地址栏链接，不能使用分享链接或项目首页。');
  return url.origin + '/' + (match[1]?'g/'+match[1]+'/':'')+'c/'+match[2];
}

const errors = {
  composer_missing: '没有找到原会话输入框。请确认网页已登录并完整加载。',
  draft_present: '原会话中有未发送的草稿。请先处理该草稿，再从 WPS 发送。',
  page_busy: '原会话正在生成回答。请等它完成后再发送。',
  send_missing: '未找到可用的网页发送按钮。问题已留在网页草稿中，请检查网页。',
  send_not_confirmed: '未确认网页是否已经发送。请查看原会话；助手不会自动重发，以免重复。',
  conversation_changed: '浏览器已离开关联的原会话。本次操作已停止，请回到原会话检查。',
  unrecognized_thread:'网页中的提问位置尚未识别，本次没有点击发送；问题和选段已保留。',
  prepare_failed:'网页输入准备未完成，本次没有点击发送；请检查原会话输入框。',
  thread_unreadable:'同步未完成：当前页面尚未显示可识别的提问。请确认关联的是已关联的会话。',
  latest_changed:'同步期间网页的最新提问发生了变化。请再点一次“同步最新回答”。',
  web_answer_error:'原网页为这一轮显示了生成错误，请打开原会话处理。',
  answer_pending:'已找到最新提问，暂未读到对应的回答正文。可稍后再点同步。',
  sync_read_failed:'读取最新回答时连接中断，可再点同步；不会重新发送问题。',
  answer_unavailable: '未能确认完整回答。请到原会话查看实际结果。',
  generation_timeout: '等待网页回答超时。请到原会话查看；助手不会自动重发。',
  browser_upgrade_required: '原会话网页仍在运行旧扩展脚本。请在 Chrome 扩展页面重新加载“书稿原会话联动”，再刷新原会话网页。',
};

export class BrowserLink {
  constructor(directory, { now = Date.now, timeout = 600_000 } = {}) {
    this.directory = directory; this.now = now; this.timeout = timeout;
    this.config = null; this.peer = null; this.job = null; this.cancelled = null; this.lastResult = null;this.backgroundPeer=null;this.pageWaiters=new Set();this.observedUntil=0;
    this.enabled=true;this.powerRevision=0;this.onWake=null;this.backgroundWaiters=new Set();
    this.ready = this.load(); this.ready.catch(()=>{}); this.tail = Promise.resolve();
  }
  async load() {
    try {
      const value = JSON.parse(await readFile(join(this.directory, 'browser-link.json'), 'utf8'));
      if (!/^[a-f0-9]{64}$/.test(value.token) || value.url && conversationURL(value.url) !== value.url) throw new Error('invalid');
      this.config = { token: value.token, url: value.url || '', name: String(value.name || '原会话').slice(0,100), project: String(value.project || '').slice(0,100) };
    } catch (error) {
      if (error.code !== 'ENOENT') throw new ReviewError('browser_config_error', '原会话关联配置无法读取，请保留文件并运行诊断。', 500);
      this.config = { token: randomBytes(32).toString('hex'), url: '', name: '原会话', project: '' };
      await this.persist();
    }
  }
  async persist() { await mkdir(this.directory, { recursive: true, mode:0o700 }); await atomicJSON(join(this.directory,'browser-link.json'), this.config); }
  async state() {
    await this.ready;
    const connected = !!this.peer && this.now() - this.peer.seen < 12_000 && this.peer.url === this.config.url;
    const backgroundConnected=!!this.backgroundPeer&&this.now()-this.backgroundPeer.seen<45_000&&this.backgroundPeer.url===this.config.url;
    const knownPage=this.peer?.url===this.config.url?this.peer.page:null;
    return { enabled:this.enabled,url:this.config.url, name:this.config.name, project:this.config.project, connected:this.enabled&&connected, backgroundConnected, backgroundStatus:backgroundConnected?this.backgroundPeer.status:'offline', sidebarActive:this.enabled&&this.now()<this.observedUntil, needsReload:!!knownPage&&knownPage.protocol!==BROWSER_PAGE_PROTOCOL||backgroundConnected&&this.backgroundPeer.status==='script_missing', busy:!!this.job, page:connected&&this.enabled ? knownPage : null, lastResult:this.lastResult };
  }
  setEnabled(value){if(this.enabled===value)return;this.enabled=value;this.powerRevision++;if(!value){this.stop();this.observedUntil=0;this.peer=null;for(const wake of Array.from(this.pageWaiters))wake();}this.onWake?.();}
  observe(){if(!this.enabled)return false;const wasActive=this.now()<this.observedUntil;this.observedUntil=this.now()+8_000;return !wasActive;}
  async waitForBackground(ms=5000){
    const state=await this.state();
    if(!state.enabled||state.connected||state.backgroundConnected)return state;
    // Bounded wait after an explicit sidebar action, never an idle refresh loop.
    await new Promise(resolve=>{
      const finish=()=>{clearTimeout(timer);this.backgroundWaiters.delete(finish);resolve();};
      const timer=setTimeout(finish,ms);this.backgroundWaiters.add(finish);
    });
    return this.state();
  }
  async background(body){
    await this.ready;
    if(!/^[a-f0-9]{32}$/.test(body.clientId||'')||!['ready','waiting','page_missing','page_sleeping','script_missing'].includes(body.status))throw new ReviewError('invalid_browser','浏览器后台状态不正确。');
    this.backgroundPeer={clientId:body.clientId,url:this.config.url,status:body.status,seen:this.now()};
    if(['page_missing','page_sleeping','script_missing'].includes(body.status)&&this.peer?.clientId===body.clientId)this.peer.seen=Math.min(this.peer.seen,this.now()-12_000);
    for(const wake of Array.from(this.backgroundWaiters))wake();
    return this.state();
  }
  async freshState(signal){
    let state=await this.state();const expectedURL=state.url,powerRevision=this.powerRevision;signal?.throwIfAborted();
    if(!this.enabled)throw new ReviewError('assistant_paused','助手已暂停，请先启用。',409);
    if(!state.connected&&state.backgroundConnected&&!state.needsReload){
      this.observe();
      await new Promise((resolve,reject)=>{
        const finish=error=>{clearTimeout(timer);this.pageWaiters.delete(wake);signal?.removeEventListener('abort',abort);error?reject(error):resolve();};
        const wake=()=>finish();const abort=()=>finish(new ReviewError('cancelled','已停止连接原会话。'));
        const timer=setTimeout(()=>finish(new ReviewError('browser_offline','浏览器后台已连接，但原会话暂未响应。请确认 Chrome 未退出或休眠；本次问题尚未发送。',409)),12_000);
        this.pageWaiters.add(wake);signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
      });
      state=await this.state();
    }
    if(state.url!==expectedURL)throw new ReviewError('browser_offline','关联会话已变化，本次问题尚未发送。',409);
    if(!this.enabled||powerRevision!==this.powerRevision)throw new ReviewError('assistant_paused','助手已暂停，本次问题未发送。',409);
    return state;
  }
  async configure(body) {
    const run = async () => {
      await this.ready;
      if (this.job) throw new ReviewError('browser_busy','请先结束当前提问，再更换原会话。',409);
      const url=conversationURL(body.url);
      if (this.config.url !== url) { this.peer=null; this.lastResult=null;this.backgroundPeer=null;for(const wake of this.pageWaiters)wake(); }
      this.config={...this.config,url,name:String(body.name||'原会话').slice(0,100),project:String(body.project||'').slice(0,100)};
      await this.persist(); return this.state();
    };
    const next=this.tail.then(run,run); this.tail=next.catch(()=>{}); return next;
  }
  async pairing() { await this.ready; return { code:this.config.token }; }
  async revoke() {
    await this.ready;
    this.stop(); this.config.token=randomBytes(32).toString('hex'); this.peer=null;this.backgroundPeer=null;for(const wake of this.pageWaiters)wake();
    await this.persist(); return this.state();
  }
  async authorize(value) { await this.ready; return sameSecret(value,this.config.token); }
  async poll(body) {
    await this.ready;
    if(!this.enabled)return {command:null,cancelledId:this.cancelled,url:this.config.url,enabled:false};
    const url=conversationURL(body.url);
    if (!this.config.url || url!==this.config.url) throw new ReviewError('wrong_conversation','当前网页不是 WPS 关联的原会话。',409);
    if (!/^[a-f0-9]{32}$/.test(body.clientId||'') || !/^[a-zA-Z0-9-]{16,80}$/.test(body.instanceId||'')) throw new ReviewError('invalid_browser','浏览器连接标识不正确。');
    const same=this.peer?.clientId===body.clientId && this.peer?.instanceId===body.instanceId;
    if (this.peer && !same && (this.job || this.now()-this.peer.seen<12_000)) throw new ReviewError('duplicate_tab','另一个原会话标签页正在连接，请只保留一个关联标签页。',409);
    const p=body.page||{};
    this.peer={url,clientId:body.clientId,instanceId:body.instanceId,seen:this.now(),page:{protocol:p.protocol===BROWSER_PAGE_PROTOCOL?BROWSER_PAGE_PROTOCOL:0,composer:p.composer===true,draft:p.draft===true,busy:p.busy===true,model:String(p.model||'').slice(0,200)}};
    for(const wake of this.pageWaiters)wake();
    let command=null;
    if(this.job?.status==='queued' && this.job.instanceId===body.instanceId && this.job.clientId===body.clientId){
      this.job.status='delivered';
      command={ id:this.job.id, url:this.config.url, kind:this.job.kind, ...(this.job.kind==='latest'?{}:{prompt:this.job.prompt}) };
      this.job.onEvent({type:'status',stage:'delivered',message:this.job.kind==='latest'?'正在读取原网页最新一轮问答…':'浏览器已接收，正在确认原网页发送…'});
    }
    return {command,cancelledId:this.cancelled,url:this.config.url};
  }
  async start(prompt,{signal,onEvent}) {
    await this.ready;
    if(typeof prompt!=='string'||!prompt.trim()||prompt.length>100_000) throw new ReviewError('invalid_question','请填写问题，单次原文和问题合计不能超过10万字。');
    if(this.job) throw new ReviewError('browser_busy','已有问题正在发送到原会话，请稍后。',409);
    const state=await this.freshState(signal);
    if(this.job) throw new ReviewError('browser_busy','已有问题正在发送到原会话，请稍后。',409);
    if(state.url!==this.config.url || !this.peer || this.peer.url!==this.config.url) throw new ReviewError('browser_offline','原会话连接已变化，请刷新后重试。',409);
    if(!state.connected) throw new ReviewError('browser_offline','原会话尚未连接。请在 Chrome 打开它，并在扩展中完成配对。',409);
    if(state.needsReload) throw new ReviewError('browser_upgrade_required',errors.browser_upgrade_required,409);
    if(!state.page.composer) throw new ReviewError('composer_missing',errors.composer_missing,409);
    if(state.page.draft) throw new ReviewError('draft_present',errors.draft_present,409);
    if(state.page.busy) throw new ReviewError('page_busy',errors.page_busy,409);
    signal?.throwIfAborted();
    return this.enqueue({prompt,kind:'send',signal,onEvent});
  }
  async latest({signal,onEvent}) {
    await this.ready;
    if(this.job)throw new ReviewError('browser_busy','请先结束当前接收，再同步最新回答。',409);
    const state=await this.freshState(signal);
    if(this.job)throw new ReviewError('browser_busy','已有操作正在进行，请稍后。',409);
    if(!state.connected)throw new ReviewError('browser_offline','原会话尚未连接，请回到对应的 Chrome 原会话网页。',409);
    if(state.needsReload)throw new ReviewError('browser_upgrade_required',errors.browser_upgrade_required,409);

    signal?.throwIfAborted();
    return this.enqueue({kind:'latest',signal,onEvent});
  }
  enqueue({prompt,kind,signal,onEvent}) {
    if(!this.enabled)throw new ReviewError('assistant_paused','助手已暂停，请先启用。',409);
    return new Promise((resolve,reject)=>{
      const id=randomUUID();
      const abort=()=>this.finish(new ReviewError('cancelled','已停止接收。已送达网页的问题和回答仍保留在原会话中。'));
      const timer=setTimeout(()=>this.finish(new ReviewError('generation_timeout',kind==='latest'?'读取最新回答超时，请回到原会话网页后再同步；本次没有重新发送问题。':errors.generation_timeout,504)),this.timeout);
      this.job={id,prompt,kind,status:'queued',clientId:this.peer.clientId,instanceId:this.peer.instanceId,onEvent,resolve,reject,timer,signal,abort};
      this.onWake?.();
      signal?.addEventListener('abort',abort,{once:true});
      onEvent({type:'status',stage:'queued',message:kind==='latest'?'正在连接原网页读取最新回答…':'等待原会话网页接收…'});
    });
  }
  event(body) {
    const job=this.job;
    if(!job || body.id!==job.id || body.clientId!==job.clientId || body.instanceId!==job.instanceId || conversationURL(body.url)!==this.config.url) return {accepted:false};
    if(job.status==='queued') throw new ReviewError('browser_order','网页尚未接收这次问题。',409);
    if(job.kind==='latest'&&body.type==='sync_wait'){job.onEvent({type:'status',stage:'sync_wait',message:'原会话正在生成，完成后会自动同步。'});return {accepted:true};}
    if(job.kind==='latest'&&body.type==='snapshot'){
      if(typeof body.question!=='string'||!body.question.trim()||body.question.length>100_000||typeof body.text!=='string'||!body.text.trim()||body.text.length>180_000||typeof body.userId!=='string'||body.userId.length>500||typeof body.answerId!=='string'||body.answerId.length>500)throw new ReviewError('browser_answer','原网页问答格式不正确。');
      const rich=checkedRichContent(body.rich);
      const progress=checkedProgress(body.progress);
      job.onEvent({type:'snapshot',question:body.question,text:body.text,...(rich?{rich}:{}),...(progress?{progress}:{}),userId:body.userId,answerId:body.answerId});
      this.finish();return {accepted:true};
    }
    if(job.kind==='latest'&&body.type!=='error')throw new ReviewError('browser_order','本次同步只读取原网页问答。',409);
    if(body.type==='submitted'){
      if(job.status!=='submitted'){job.status='submitted';job.onEvent({type:'status',stage:'submitted',message:'已发送到原会话，正在等待回答…'});}
    }
    else if(body.type==='progress'){
      if(job.status!=='submitted')throw new ReviewError('browser_order','尚未确认原会话已经发送。',409);
      const progress=checkedProgress(body.progress);if(!progress)throw new ReviewError('browser_progress','网页进度格式不正确。');
      job.onEvent({type:'progress',progress});
    }
    else if(body.type==='update'||body.type==='done'){
      if(job.status!=='submitted') throw new ReviewError('browser_order','尚未确认原会话已经发送。',409);
      if(typeof body.text!=='string'||body.text.length>180_000||body.type==='done'&&!body.text.trim()) throw new ReviewError('browser_answer','网页回答格式不正确。');
      const rich=checkedRichContent(body.rich);
      job.onEvent({type:'replace',text:body.text,...(rich?{rich}:{})});
      if(body.type==='done'){this.lastResult={id:job.id,completedAt:new Date(this.now()).toISOString()};this.finish();}
    } else if(body.type==='error') this.finish(new ReviewError(errors[body.code]?body.code:'answer_unavailable',errors[body.code]||errors.answer_unavailable));
    else throw new ReviewError('browser_event','网页事件格式不正确。');
    return {accepted:true};
  }
  finish(error) {
    const job=this.job; if(!job)return;
    this.job=null; this.cancelled=job.id;
    clearTimeout(job.timer);job.signal?.removeEventListener('abort',job.abort);
    error?job.reject(error):job.resolve();
  }
  stop(){this.finish(new ReviewError('cancelled','已停止接收。请到原会话查看网页实际状态。'));for(const wake of Array.from(this.backgroundWaiters))wake();}
}
