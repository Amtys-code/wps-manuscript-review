import { mkdir, access, cp, writeFile, rm, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { installationConfig } from '../src/storage.mjs';
import { deployWPSAddon, updatePublish, parsePublish, ADDON_NAME } from './wps-registration.mjs';
import { inspectEntry } from './inspect-wps-entry.mjs';
import { checkPackageFiles } from './package-files.mjs';

const exec = promisify(execFile);
const source = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const runtime = join(homedir(), 'Library', 'Application Support', 'ManuscriptReview');
const container = join(homedir(), 'Library', 'Containers', 'com.kingsoft.wpsoffice.mac');
const addin = join(container, 'Data', '.kingsoft', 'wps', 'jsaddons', 'manuscript-review_');
const addonsDirectory = dirname(addin);
const label = 'local.manuscript-review';
const plist = join(homedir(), 'Library', 'LaunchAgents', label + '.plist');
const log = join(homedir(), 'Library', 'Logs', 'ManuscriptReview.log');
const domain = 'gui/' + process.getuid?.();
const mode = process.argv[2];
const escapeXML = (value) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&apos;');
const launch = (...args) => exec('/bin/launchctl', args, { timeout: 15000, maxBuffer: 16384 });

try {
  if (process.platform !== 'darwin') throw new Error('这个安装程序仅用于 Mac。');
  if (Number(process.versions.node.split('.')[0]) < 24) throw new Error('需要 Node.js 24 或更高版本。请从 https://nodejs.org 安装 LTS 版后重试。');
  if (mode === '--disable-wps') {
    // Unregister only our add-in; preserve installed files, pairing and drafts.
    await updatePublish(addonsDirectory, true);
    await launch('disable', domain + '/' + label);
    await launch('bootout', domain + '/' + label).catch(async () => {
      let running = false;
      try { await launch('print', domain + '/' + label); running = true; } catch (_) {}
      if (running) throw new Error('WPS 插件注册已停用，但后台尚未退出。请运行诊断助手。');
    });
    console.log('已停用本助手的 WPS 注册与自动启动，安装资料和配对已保留。\n请保存书稿，按 ⌘Q 完全退出 WPS，再重新打开。重开后插件不再加载。\n恢复时运行同一安装包中的“恢复WPS插件.command”。');
  } else if (mode === '--uninstall') {
    await updatePublish(addonsDirectory, true);
    await launch('bootout', domain + '/' + label).catch(() => {});
    await rm(plist, { force: true });
    await rm(addin, { recursive: true, force: true });
    console.log('插件已移除，自启动已停止。请重新启动 WPS。\n本地登录记录和其他文件已保留；远端授权可在 ChatGPT 设置中管理。');
  } else if(mode==='--pause'||mode==='--enable'){
    const config=JSON.parse(await readFile(join(runtime,'data','installation.json'),'utf8'));
    const response=await fetch('http://127.0.0.1:58931/api/power',{method:'POST',headers:{'Content-Type':'application/json','X-Review-Token':config.bridgeToken},body:JSON.stringify({enabled:mode==='--enable'}),signal:AbortSignal.timeout(5000)});
    if(!response.ok)throw new Error('开关未能更新。请先升级并运行“启动助手.command”，再重试。');
    console.log(mode==='--pause'?'助手已暂停。可继续在 WPS 编辑正文；已发出的消息仍保留在原网页。':'助手已启用。请在 WPS 的“书稿审阅”中打开侧栏。');
  } else if (mode === '--start') {
    await access(plist).catch(() => { throw new Error('尚未安装，请先双击“安装助手.command”。'); });
    await launch('bootstrap', domain, plist).catch(() => {});
    await launch('kickstart', domain + '/' + label);
    let ready=false;
    for(let i=0;i<24;i++){try{const health=await (await fetch('http://127.0.0.1:58931/health',{signal:AbortSignal.timeout(900)})).json();if(health.app==='wps-manuscript-review'){if(health.version!=='0.4.0')throw new Error('old');ready=true;break;}}catch(e){if(e.message==='old')throw new Error('后台版本与安装包不同。请运行“升级助手.command”。');}await new Promise(r=>setTimeout(r,300));}
    if(!ready)throw new Error('后台启动后未通过连接检查，请运行“诊断助手.command”。');
    const cfg=JSON.parse(await readFile(join(runtime,'data','installation.json'),'utf8'));
    const r=await fetch('http://127.0.0.1:58931/api/power',{method:'POST',headers:{'Content-Type':'application/json','X-Review-Token':cfg.bridgeToken},body:JSON.stringify({enabled:true}),signal:AbortSignal.timeout(5000)});
    if(!r.ok||(await r.json()).enabled!==true)throw new Error('后台已启动，开关未生效（HTTP '+r.status+'）。请运行“诊断助手.command”。');
    console.log('助手已启动并启用。请在 WPS 的“书稿审阅”标签中打开对话侧栏。');
  } else if (mode === '--extension-folder') {
    await checkPackageFiles(runtime);
    await exec('/usr/bin/open', ['-R', join(runtime, 'Chrome原会话联动')], { timeout: 10000 });
    console.log('已在 Finder 选中安装后的固定扩展目录。\n请在 Chrome 扩展页面加载这个目录，避免使用下载或临时解压目录。\n在“加载已解压的扩展程序”窗口也可按 ⌘⇧G，粘贴下面一行：\n~/Library/Application Support/ManuscriptReview/Chrome原会话联动');
  } else if (mode === '--diagnose') {
    const result = { node: process.version, system: process.platform, installation: false, wpsIndexFile: false, wpsEntryFile: false, wpsRootEntryFile: false, wpsIndexScripts: [], wpsRibbonFile: false, wpsRegistered: false, sidebarFiles: {}, chromePopupFile: false, service: false, serviceVersion: null, wpsEntryRunning: false, assistantEnabled: null, wpsSidebar: null, browserLink: null, authStatus: null, wpsVersion: null };
    try { await access(plist); result.installation = true; } catch {}
    try {
      const entry = await inspectEntry(addin);
      result.wpsIndexFile = entry.index.exists && !entry.index.error;
      result.wpsEntryFile = entry.jsMain.exists && !entry.jsMain.error;
      result.wpsRootEntryFile = entry.rootMain.exists && !entry.rootMain.error;
      result.wpsIndexScripts = entry.index.scripts;result.wpsEntryVersion=entry.jsMain.version;
    } catch {}
    for (const name of ['linked.html', 'linked.js', 'rich-render.js', 'wps-adapter.js', 'selection.js', 'input-guard.js', 'control.js', 'style.css']) {
      try { await access(join(runtime, 'web', name)); result.sidebarFiles[name] = true; }
      catch { result.sidebarFiles[name] = false; }
    }
    try { await access(join(runtime, 'Chrome原会话联动', 'popup.html')); result.chromePopupFile = true; } catch {}
    try { await access(join(addin, 'ribbon.xml')); result.wpsRibbonFile = true; } catch {}
    try { result.wpsRegistered = parsePublish(await readFile(join(addonsDirectory, 'publish.xml'), 'utf8')).entries.some((entry) => entry.attrs.name === ADDON_NAME && entry.attrs.url === 'manuscript-review_/' && entry.attrs.type === 'wps' && entry.attrs.enable === 'enable_dev'); } catch {}
    try {
      const data = await (await fetch('http://127.0.0.1:58931/health', { signal: AbortSignal.timeout(2500) })).json();
      result.service = data.app === 'wps-manuscript-review'; result.serviceVersion = data.version || null;
      const config = JSON.parse(await readFile(join(runtime, 'data', 'installation.json'), 'utf8'));
      const bridge = await (await fetch('http://127.0.0.1:58931/api/bridge/status', { headers: { 'X-Review-Token': config.bridgeToken }, signal: AbortSignal.timeout(2500) })).json();
      result.wpsEntryRunning = bridge.entryRunning === true; result.assistantEnabled = bridge.enabled === true;
      result.wpsSidebar = bridge.sidebar || null;
      const browser = await (await fetch('http://127.0.0.1:58931/api/browser/state', { headers: { 'X-Review-Token': config.bridgeToken }, signal: AbortSignal.timeout(2500) })).json();
      result.browserLink = { configured: !!browser.url, connected: browser.connected === true, backgroundConnected: browser.backgroundConnected === true, backgroundStatus: browser.backgroundStatus || 'offline', needsReload: browser.needsReload === true, busy: browser.busy === true, composer: browser.page?.composer === true, draft: browser.page?.draft === true, pageBusy: browser.page?.busy === true };
      const authState = await (await fetch('http://127.0.0.1:58931/api/state', { headers: { 'X-Review-Token': config.bridgeToken }, signal: AbortSignal.timeout(2500) })).json();
      result.authStatus = { status: authState.status || null, stage: authState.stage || null, sharing: authState.sharing === true, errorCode: authState.error?.code || null };
    } catch {}
    try {
      const { stdout } = await exec('/usr/bin/mdfind', ['kMDItemCFBundleIdentifier == "com.kingsoft.wpsoffice.mac"'], { timeout: 3000, maxBuffer: 8192 });
      const application = stdout.split('\n').find((value) => value.endsWith('.app'));
      if (application) result.wpsVersion = (await exec('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleShortVersionString', join(application, 'Contents', 'Info.plist')], { timeout: 3000, maxBuffer: 1024 })).stdout.trim();
    } catch {}
    console.log(JSON.stringify(result, null, 2));
    console.log('诊断不包含书稿内容、账号或密钥。\nassistantEnabled：助手是否启用；wpsEntryRunning：旧入口通知连接是否运行（0.4.0不启动此连接，false为正常）；wpsSidebar：最近一次侧栏状态。\nentry_loaded：入口已运行；pane_visible：已调用显示；pane_error：调用失败。\nE101：无侧栏接口；E102：创建失败；E103：显示失败；E104：连接配置缺失。');
  } else {
    await checkPackageFiles(source);
    await access(container).catch(() => { throw new Error('未找到 Mac 版 WPS 的标准目录。请先安装并打开一次 WPS，再运行安装程序。'); });
    console.log(mode === '--repair' ? '正在修复 WPS 插件入口和侧栏…' : '正在安装书稿审阅助手…');
    await mkdir(runtime, { recursive: true, mode: 0o700 });
    // A fixed installed copy survives moving or deleting the downloaded zip folder.
    if (resolve(source) !== resolve(runtime)) {
      for (const name of ['src', 'web', 'scripts', 'addin', 'Chrome原会话联动']) await cp(join(source, name), join(runtime, name), { recursive: true });
      for (const name of ['package.json', 'README.md', '使用说明.html', 'LICENSE']) await cp(join(source, name), join(runtime, name));
    }
    await checkPackageFiles(runtime);
    const config = await installationConfig(join(runtime, 'data'));
    await deployWPSAddon({ sourceDirectory: source, addonsDirectory, connection: { origin: 'http://127.0.0.1:58931', token: config.bridgeToken } });
    const verifiedEntry=await inspectEntry(addin);
    if(verifiedEntry.jsMain.version!=='0.4.0'||verifiedEntry.rootMain.version!=='0.4.0'||!verifiedEntry.index.scripts.some(s=>s.source==='js/main.js'&&s.hasParameters&&s.nodeSyntaxOK))throw new Error('入口文件版本未通过核对，升级未完成。请保留此安装包并运行诊断助手。');
    await mkdir(dirname(plist), { recursive: true });
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${label}</string>
<key>ProgramArguments</key><array><string>${escapeXML(process.execPath)}</string><string>${escapeXML(join(runtime, 'src', 'launcher.mjs'))}</string></array>
<key>WorkingDirectory</key><string>${escapeXML(runtime)}</string>
<key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>ThrottleInterval</key><integer>15</integer>
<key>StandardOutPath</key><string>${escapeXML(log)}</string><key>StandardErrorPath</key><string>${escapeXML(log)}</string>
<key>ProcessType</key><string>Background</string>
</dict></plist>\n`;
    await writeFile(plist, xml, { mode: 0o600 });
    await launch('bootout', domain + '/' + label).catch(() => {});
    await launch('enable', domain + '/' + label);
    let launched = false;
    for (let attempt = 0; attempt < 3; attempt++) {
      try { await launch('bootstrap', domain, plist); launched = true; break; }
      catch { await new Promise((resolve) => setTimeout(resolve, 600)); }
    }
    if (!launched) throw new Error('插件已复制，但后台服务未能启动。请运行“启动助手.command”，或将“诊断助手.command”的结果发给我。');
    let ready = false;
    for (let attempt = 0; attempt < 120; attempt++) {
      try { const info = await (await fetch('http://127.0.0.1:58931/health', { signal: AbortSignal.timeout(1000) })).json(); if (info.app === 'wps-manuscript-review' && info.version === '0.4.0') { ready = true; break; } } catch {}
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    if (!ready) throw new Error('服务还未就绪，请运行“诊断助手.command”，并将结果发给我。');
    console.log('文件安装、入口版本核对、插件注册与后台服务启动已完成（0.4.0）。\n1. 请保存书稿，按 ⌘Q 完全退出 WPS，再重新打开。\n2. 在 Chrome 扩展页面重新加载“书稿原会话联动”，再刷新已关联的会话网页；已有配对无需重做。\n3. WPS 点击“书稿审阅”→“启用助手”；编辑正文时可点“暂停助手”，退出聊天页面；仍卡时使用“彻底停用WPS插件.command”并重开 WPS。侧栏页头应显示0.4.0；网页有回答而侧栏缺失时，点击“同步最新回答”，不会重新发送问题。\n若侧栏打不开，请运行“诊断助手.command”。\n\n当前结果仍需在 WPS 中验证。已有登录配置已保留，助手会随 Mac 登录启动。');
  }
} catch (error) { console.error(error.message || '操作未完成，请重试。'); process.exitCode = 1; }
