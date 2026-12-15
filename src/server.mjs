import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve, join } from 'node:path';
import { homedir } from 'node:os';
import { ChatGPTAuth, sameSecret } from './auth.mjs';
import { AccountStore, installationConfig } from './storage.mjs';
import { ReviewError, publicError } from './errors.mjs';
import { generate } from './inference.mjs';
import { HistoryStore } from './history.mjs';
import { BrowserLink } from './browser-link.mjs';
import { readClipboard, writeClipboard, checkCopyText } from './clipboard.mjs';
import { ReviewControl } from './control.mjs';

export const APP_ID = 'wps-manuscript-review';
export const PORT = 58931;
export const VERSION = '0.4.0';
export const DATA_DIRECTORY = join(homedir(), 'Library', 'Application Support', 'ManuscriptReview', 'data');
const WEB_DIRECTORY = resolve(dirname(fileURLToPath(import.meta.url)), '../web');
const assets = { '/': ['pane.html', 'text/html'], '/pane.html': ['pane.html', 'text/html'], '/linked.html': ['linked.html','text/html'], '/linked.js':['linked.js','text/javascript'], '/rich-render.js':['rich-render.js','text/javascript'], '/selection.js':['selection.js','text/javascript'], '/input-guard.js':['input-guard.js','text/javascript'], '/app.js': ['app.js', 'text/javascript'], '/history.js': ['history.js', 'text/javascript'], '/wps-adapter.js': ['wps-adapter.js', 'text/javascript'], '/style.css': ['style.css', 'text/css'] };
assets['/ribbon-power.html']=['ribbon-power.html','text/html'];
assets['/compat.js']=['compat.js','text/javascript'];
assets['/power.html']=['power.html','text/html'];
assets['/power.js']=['power.js','text/javascript'];
assets['/notice.html']=['notice.html','text/html'];
assets['/notice.js']=['notice.js','text/javascript'];
assets['/paused.html']=['paused.html','text/html'];
assets['/paused.js']=['paused.js','text/javascript'];
assets['/ribbon-power.js']=['ribbon-power.js','text/javascript'];
assets['/control.js']=['control.js','text/javascript'];
const validHost = value => /^[a-zA-Z0-9_-]{5,120}$/.test(value || '');
const selectionErrors = {
  empty_selection: '请先在 WPS 正文中选中一段文字。',
  selection_too_large: '所选内容超过 60000 字，请缩小选段。',
  context_unavailable: '附近上下文暂时无法读取，请取消勾选后重试。',
  wps_unavailable: 'WPS 文档读取接口暂时不可用。请在顶部“书稿审阅”点击“读取选中段落”，或使用框旁的“粘贴到此框”。',
  wps_read_error: '无法读取选段，请重新选中文字，或使用框旁的“粘贴到此框”。',
};
function checkedSelection(data) {
  if (!data || typeof data.text !== 'string' || data.text.length > 60000 || data.surrounding && (typeof data.surrounding !== 'string' || data.surrounding.length > 70000)) throw new ReviewError('wps_read_error', selectionErrors.wps_read_error);
  return { text: data.text, surrounding: data.surrounding || '', documentName: String(data.documentName || '当前文档').slice(0,200), documentKey: String(data.documentKey || '').slice(0,2048), ...(data.warning === 'context_unavailable' ? { warning: data.warning } : {}) };
}

async function readJSON(request) {
  const parts = []; let size = 0;
  for await (const part of request) {
    size += part.length;
    if (size > 2_000_000) throw new ReviewError('body_too_large', '本次提交的文本过长，请缩小选段。', 413);
    parts.push(part);
  }
  try { return JSON.parse(Buffer.concat(parts).toString('utf8') || '{}'); }
  catch { throw new ReviewError('invalid_json', '提交格式不正确。'); }
}

export function createReviewServer({ auth, bridgeToken, history, browserLink, control = new ReviewControl(null,{enabled:true}), clipboard = readClipboard, clipboardWrite = writeClipboard, generateResponse = generate, webDirectory = WEB_DIRECTORY, bridgeTimeout = 8000 }) {
  const waiting = new Map();
  const queues = new Map();
  const captures = new Map();
  const jobs = new Set();
  let lastBridgeHeartbeat = 0;
  let sidebarStatus = null;
  let clipboardWrites = Promise.resolve();
  let powerGeneration=0;
  const passiveWrites=new Set(['/api/history/save','/api/history/delete','/api/auth/cancel','/api/pane/visible']);
  const abortJobs = () => { for (const job of jobs) job.abort(); };
  if(browserLink)browserLink.onWake=()=>control.wake();
  const paused=()=>new ReviewError('assistant_paused','助手已暂停。请点击“启用助手”后再操作。',409);
  control.listeners.add(enabled=>{
    powerGeneration++;
    browserLink?.setEnabled(enabled);
    if(!enabled){abortJobs();auth.cancel();for(const item of waiting.values())item.reject(paused());queues.clear();captures.clear();}
  });

  const server = createServer(async (request, response) => {
    const port = server.address().port;
    const expectedHost = `127.0.0.1:${port}`;
    const expectedOrigin = `http://${expectedHost}`;
    const origin = request.headers.origin;
    const url = new URL(request.url, expectedOrigin);
    const extensionRoute = url.pathname.startsWith('/extension/');
    const extensionOrigin = /^chrome-extension:\/\/[a-p]{32}$/.test(origin || '');
    const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
    if (request.headers.host !== expectedHost || (extensionRoute ? !browserLink || origin && !extensionOrigin : origin && origin !== 'null' && origin !== expectedOrigin)) { response.writeHead(403, headers).end(); return; }
    if (origin === 'null' || origin === expectedOrigin) {
      headers['Access-Control-Allow-Origin'] = origin;
      headers.Vary = 'Origin';
      headers['Access-Control-Allow-Headers'] = 'Content-Type, X-Review-Token';
      headers['Access-Control-Allow-Private-Network']='true';
      headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
    }
    if(extensionRoute && extensionOrigin){
      headers['Access-Control-Allow-Origin']=origin; headers.Vary='Origin';
      headers['Access-Control-Allow-Headers']='Content-Type, X-Review-Browser-Token';
      headers['Access-Control-Allow-Methods']='GET, POST, OPTIONS';
      headers['Access-Control-Allow-Private-Network']='true';
    }
    if (request.method === 'OPTIONS') { response.writeHead(204, headers).end(); return; }
    const json = (body, status = 200) => { response.writeHead(status, { ...headers, 'Content-Type': 'application/json; charset=utf-8' }); response.end(JSON.stringify(body)); };
    try {
      await control.ready;
      const requestGeneration=powerGeneration;
      if(browserLink)browserLink.setEnabled(control.enabled);
      if(extensionRoute){
        if(!await browserLink.authorize(request.headers['x-review-browser-token'])){json({error:{code:'browser_pairing_required',message:'配对码无效，请从 WPS 原会话设置重新复制。'}},401);return;}
        if(request.method==='GET' && url.pathname==='/extension/state'){json({...await browserLink.state(),revision:control.revision});return;}
        if(request.method==='GET' && url.pathname==='/extension/wait'){
          const abort=new AbortController();response.on('close',()=>abort.abort());
          await control.wait(Number(url.searchParams.get('revision')),abort.signal,Number(url.searchParams.get('ms')));if(!response.destroyed)json({...await browserLink.state(),revision:control.revision});return;
        }
        if(request.method!=='POST' || !/^application\/json(?:;|$)/i.test(request.headers['content-type']||'')) throw new ReviewError('json_required','请求格式不正确。',415);
        const body=await readJSON(request);
        if(url.pathname==='/extension/background'){json(await browserLink.background(body));return;}
        if(url.pathname==='/extension/poll'){json(await browserLink.poll(body));return;}
        if(url.pathname==='/extension/event'){json(browserLink.event(body));return;}
        throw new ReviewError('not_found','没有这个操作。',404);
      }
      if (url.pathname === '/health' && request.method === 'GET') { json({ app: APP_ID, version: VERSION }); return; }
      if (url.pathname.startsWith('/api/')) {
        if (!sameSecret(request.headers['x-review-token'], bridgeToken)) { json({ error: { code: 'local_auth_required', message: '本地连接信息已失效，请重新打开 WPS 侧栏。' } }, 401); return; }
        if (request.method === 'POST' && !/^application\/json(?:;|$)/i.test(request.headers['content-type'] || '')) throw new ReviewError('json_required', '请使用正确的请求格式。', 415);
        if(url.pathname==='/api/power'){
          if(request.method==='GET'){json(control.state());return;}
          if(request.method==='POST'){json(await control.set((await readJSON(request)).enabled));return;}
        }
        if(request.method==='GET'&&url.pathname==='/api/control/next'){
          const host=url.searchParams.get('host')||'';if(host&&!validHost(host))throw new ReviewError('invalid_host','侧栏标识不正确。');
          const abort=new AbortController();response.on('close',()=>abort.abort());
          await control.wait(Number(url.searchParams.get('revision')),abort.signal,20000);
          const capture=captures.get(host);
          if(!response.destroyed)json({...control.state(),capture:control.enabled&&capture&&Date.now()-capture.createdAt<60000&&capture.id!==url.searchParams.get('after')?capture:null});return;
        }
        if(request.method==='GET'&&url.pathname==='/api/control/stream'){
          const host=url.searchParams.get('host')||'';if(host&&!validHost(host))throw new ReviewError('invalid_host','侧栏标识不正确。');
          response.writeHead(200,{...headers,'Content-Type':'application/x-ndjson; charset=utf-8','X-Accel-Buffering':'no'});response.flushHeaders();
          control.attach(response,host,url.searchParams.get('entry')==='1');return;
        }
        if(!control.enabled&&request.method==='POST'&&!passiveWrites.has(url.pathname))throw paused();
        if (request.method === 'GET' && url.pathname === '/api/state') { json({ ...(await auth.state()), version: VERSION }); return; }
        if (request.method === 'GET' && url.pathname === '/api/models') { json({ models: await auth.models(url.searchParams.get('refresh') === '1') }); return; }
        if(request.method==='GET' && browserLink && url.pathname==='/api/browser/state'){if(control.enabled&&browserLink.observe())control.wake();json(await (url.searchParams.get('wait')==='1'?browserLink.waitForBackground():browserLink.state()));return;}
        if(request.method==='GET' && browserLink && url.pathname==='/api/browser/pairing'){json(await browserLink.pairing());return;}
        if (request.method === 'GET' && history && url.pathname === '/api/history') { json({ threads: await history.list() }); return; }
        if (request.method === 'GET' && history && url.pathname === '/api/history/thread') { json({ thread: await history.get(url.searchParams.get('id')) }); return; }
        if (request.method === 'GET' && url.pathname === '/api/bridge/status') {
          json({ entryRunning: Array.from(control.clients).some(c=>c.entry)||!!lastBridgeHeartbeat&&Date.now()-lastBridgeHeartbeat<10_000, sidebar: sidebarStatus, enabled:control.enabled }); return;
        }
        if (request.method === 'GET' && url.pathname === '/api/selection/captured') {
          const hostId = url.searchParams.get('host');
          if (!validHost(hostId)) throw new ReviewError('invalid_host', 'WPS 会话标识不正确。');
          for (const [key, value] of captures) if (Date.now() - value.createdAt >= 60_000) captures.delete(key);
          const capture = captures.get(hostId);
          json({ capture: capture && capture.id !== url.searchParams.get('after') ? capture : null }); return;
        }
        if (request.method === 'GET' && url.pathname === '/api/bridge/poll') {
          const hostId = url.searchParams.get('host');
          if (!/^[a-zA-Z0-9_-]{5,120}$/.test(hostId || '')) throw new ReviewError('invalid_host', 'WPS 会话标识不正确。');
          const stage = url.searchParams.get('stage');
          if (stage !== null) {
            const errorCode = url.searchParams.get('code') || '';
            const api = url.searchParams.get('api') || 'none';
            if (!['entry_loaded', 'button_clicked', 'creating_pane', 'pane_visible', 'pane_error'].includes(stage) || !['', 'E101', 'E102', 'E103', 'E104'].includes(errorCode) || !['none', 'wps', 'Application', 'nativeApplication'].includes(api)) throw new ReviewError('invalid_diagnostic', '侧栏状态格式不正确。');
            // Only fixed enums are retained: no document text, paths, URLs or raw errors.
            sidebarStatus = { stage, errorCode, api };
          }
          lastBridgeHeartbeat = Date.now();
          const queue = queues.get(hostId) || [];
          const commands = control.enabled?queue.filter((command) => waiting.has(command.id)):[];
          queues.delete(hostId);
          json({ commands }); return;
        }
        if (request.method !== 'POST') { json({ error: { code: 'not_found', message: '没有这个操作。' } }, 404); return; }
        const body = await readJSON(request);
        if(!passiveWrites.has(url.pathname)&&(!control.enabled||requestGeneration!==powerGeneration))throw paused();
        if(url.pathname==='/api/pane/visible'){if(!validHost(body.hostId)||typeof body.visible!=='boolean')throw new ReviewError('invalid_host','侧栏标识不正确。');control.broadcast({type:'visible',visible:body.visible},body.hostId,false);json({ok:true});return;}
        if(url.pathname === '/api/selection/captured') {
          if (!validHost(body.hostId) || body.capture?.hostId !== body.hostId || !validHost(body.capture?.id)) throw new ReviewError('invalid_selection_capture', '选段传递标识不正确。');
          if (!Number.isSafeInteger(body.capture.createdAt) || Math.abs(Date.now() - body.capture.createdAt) >= 60000) throw new ReviewError('stale_selection_capture', '选段已过期，请重新读取。');
          const capture = { hostId: body.hostId, id: body.capture.id, createdAt: body.capture.createdAt, selection: checkedSelection(body.capture.selection) };
          if (captures.get(body.hostId)?.createdAt > capture.createdAt) { json({ ok: true }); return; }
          captures.delete(body.hostId); captures.set(body.hostId, capture);
          while (captures.size > 20) captures.delete(captures.keys().next().value);
          control.broadcast({type:'capture',capture},body.hostId,false);control.wake();
          json({ ok: true }); return;
        }
        if(url.pathname==='/api/clipboard/read'){json({text:await clipboard()});return;}
        if(url.pathname==='/api/clipboard/write'){
          const text = checkCopyText(body?.text);
          const writing = clipboardWrites.then(() => {if(!control.enabled||requestGeneration!==powerGeneration)throw paused();return clipboardWrite(text);});
          clipboardWrites = writing.catch(() => {});
          await writing; json({ok:true}); return;
        }
        if(browserLink && url.pathname==='/api/browser/configure'){json(await browserLink.configure(body));return;}
        if(browserLink && url.pathname==='/api/browser/revoke'){json(await browserLink.revoke());return;}
        if(browserLink && (url.pathname==='/api/browser/chat'||url.pathname==='/api/browser/latest')){
          control.wake();
          const controller=new AbortController();
          response.on('close',()=>controller.abort());
          response.writeHead(200,{...headers,'Content-Type':'application/x-ndjson; charset=utf-8','X-Accel-Buffering':'no'});response.flushHeaders();
          const send=(value)=>{if(!response.destroyed)response.write(JSON.stringify(value)+'\n');};
          try{if(url.pathname==='/api/browser/latest')await browserLink.latest({signal:controller.signal,onEvent:send});else await browserLink.start(body.prompt,{signal:controller.signal,onEvent:send});send({type:'done'});}
          catch(error){send({type:'error',...publicError(error)});}
          finally{response.end();}
          return;
        }
        if (history && url.pathname === '/api/history/save') { json({ thread: await history.put(body.thread) }); return; }
        if (history && url.pathname === '/api/history/delete') { json(await history.remove(body.id)); return; }
        if (url.pathname === '/api/auth/start') { abortJobs(); json(await auth.begin(body)); return; }
        if (url.pathname === '/api/auth/cancel') { auth.cancel(); json({ ok: true }); return; }
        if (url.pathname === '/api/auth/select') { abortJobs(); json(await auth.select(body.profileId)); return; }
        if (url.pathname === '/api/auth/logout') { abortJobs(); json(await auth.disconnect()); return; }
        if (url.pathname === '/api/auth/acknowledge') { await auth.acknowledge(); json({ ok: true }); return; }
        if (url.pathname === '/api/bridge/result') {
          const entry = waiting.get(body.id);
          if (entry && entry.hostId === body.hostId) {
            if (body.error) { const code = Object.hasOwn(selectionErrors, body.error) ? body.error : 'wps_read_error'; entry.reject(new ReviewError(code, selectionErrors[code])); }
            else { try { entry.resolve(checkedSelection(body.data)); } catch(error) { entry.reject(error); } }
          }
          json({ ok: true }); return;
        }
        if (url.pathname === '/api/selection') {
          if (!/^[a-zA-Z0-9_-]{5,120}$/.test(body.hostId || '')) throw new ReviewError('wps_unavailable', '请在 WPS 内打开侧栏，或手动粘贴原文。');
          if (waiting.size >= 20) throw new ReviewError('wps_busy', '选段读取正在进行，请稍后重试。', 429);
          const id = crypto.randomUUID();
          let timer;
          const result = new Promise((resolve, reject) => {
            waiting.set(id, { hostId: body.hostId, resolve, reject });
            timer = setTimeout(() => reject(new ReviewError('wps_timeout', '侧栏读取通道未响应。请在顶部“书稿审阅”点击“读取选中段落”，或使用框旁的“粘贴到此框”。', 504)), bridgeTimeout);
            queues.set(body.hostId, [...(queues.get(body.hostId) || []), { id, action: 'readSelection', includeSurrounding: body.includeSurrounding === true }]);
            control.broadcast({type:'selection',command:{id,action:'readSelection',includeSurrounding:body.includeSurrounding===true}},body.hostId,true);
          });
          try { json({ selection: await result }); }
          finally {
            clearTimeout(timer); waiting.delete(id);
            const remaining = (queues.get(body.hostId) || []).filter((command) => command.id !== id);
            if (remaining.length) queues.set(body.hostId, remaining); else queues.delete(body.hostId);
          }
          return;
        }
        if (url.pathname === '/api/chat') {
          if (jobs.size >= 2) throw new ReviewError('busy', '已有回答正在生成，请稍后重试。', 429);
          const controller = new AbortController(); jobs.add(controller);
          response.on('close', () => controller.abort());
          let credentials;
          try {
            const models = await auth.models();
            controller.signal.throwIfAborted();
            const selected = models.find((model) => model.slug === body.model);
            if (!selected) throw new ReviewError('model_required', '请选择当前账号可用的模型。');
            if (body.reasoningEffort && !selected.reasoningEfforts?.includes(body.reasoningEffort)) throw new ReviewError('invalid_reasoning_effort', '这个模型不支持所选思考强度，请重新选择。');
            credentials = await auth.credentials();
            controller.signal.throwIfAborted();
          } catch (error) { jobs.delete(controller); throw error; }
          response.writeHead(200, { ...headers, 'Content-Type': 'application/x-ndjson; charset=utf-8', 'X-Accel-Buffering': 'no' });
          response.flushHeaders();
          const send = (value) => { if (!response.destroyed) response.write(JSON.stringify(value) + '\n'); };
          try {
            await generateResponse({ accessToken: credentials.accessToken, model: body.model, reasoningEffort: body.reasoningEffort || '', messages: body.messages, rules: body.rules || '', signal: controller.signal, onDelta: (delta) => send({ type: 'delta', delta }) });
            send({ type: 'done' });
          } catch (error) { send({ type: 'error', ...publicError(error) }); }
          finally { jobs.delete(controller); response.end(); }
          return;
        }
        throw new ReviewError('not_found', '没有这个操作。', 404);
      }
      if (request.method === 'GET' && assets[url.pathname]) {
        const [file, mime] = assets[url.pathname];
        let content;
        try { content = await readFile(join(webDirectory, file)); }
        catch { throw new ReviewError('local_asset_missing', '侧栏页面文件不完整，请重新解压完整安装包，并运行新版升级助手。', 500); }
        response.writeHead(200, { ...headers, 'Content-Type': mime + '; charset=utf-8', 'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors " + (url.pathname==='/ribbon-power.html'?"'self' file: http://127.0.0.1:* http://localhost:*":"'none'") + "; form-action 'none'" });
        response.end(content); return;
      }
      json({ error: { code: 'not_found', message: '没有这个页面。' } }, 404);
    } catch (error) {
      if (!response.headersSent) json({ error: publicError(error) }, error.status || 500);
      else response.end();
    }
  });
  server.requestTimeout = 30_000;
  server.on('close', () => { control.close();abortJobs(); auth.cancel(); browserLink?.stop(); captures.clear(); for (const request of waiting.values()) request.reject(new ReviewError('server_closed', '本地服务已停止。')); });
  return server;
}

async function main() {
  const config = await installationConfig(DATA_DIRECTORY);
  const auth = new ChatGPTAuth({ store: new AccountStore(DATA_DIRECTORY), hostId: config.hostId });
  const server = createReviewServer({ auth, bridgeToken: config.bridgeToken, history: new HistoryStore(DATA_DIRECTORY), browserLink:new BrowserLink(DATA_DIRECTORY),control:new ReviewControl(DATA_DIRECTORY) });
  server.once('error', (error) => { console.error(error.code === 'EADDRINUSE' ? '启动失败：58931 端口已被占用。请先关闭另一份助手，或重新运行安装程序。' : '本地服务启动失败。请重新运行安装程序。'); process.exitCode = 1; });
  server.listen(PORT, '127.0.0.1', () => console.log(`书稿审阅助手 ${VERSION} 已启动，请在 WPS 中打开“书稿审阅”。`));
  for (const name of ['SIGINT', 'SIGTERM']) process.on(name, () => { auth.cancel(); server.close(); server.closeAllConnections(); });
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) main().catch((error) => { console.error(publicError(error).message); process.exitCode = 1; });
