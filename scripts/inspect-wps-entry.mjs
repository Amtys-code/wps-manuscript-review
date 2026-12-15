// Read-only: never executes inspected JavaScript and never writes WPS files.
import { readFile, lstat, realpath } from 'node:fs/promises';
import { resolve, join, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { homedir } from 'node:os';
import { Script } from 'node:vm';

export async function inspectEntry(directory) {
  const base = resolve(directory);
  async function localFile(name) {
    try {
      const path = resolve(base, name), actual = await realpath(path), actualBase = await realpath(base);
      if (actual !== actualBase && !actual.startsWith(actualBase + sep)) return { exists: true, error: 'outside_addon' };
      const stat = await lstat(path);
      if (!stat.isFile() || stat.size > 2_000_000) return { exists: true, error: 'unsupported_file' };
      return { exists: true, text: await readFile(path, 'utf8'), bytes: stat.size };
    } catch (error) { return { exists: false, error: ['ENOENT', 'EACCES', 'EPERM'].includes(error.code) ? error.code : 'read_failed' }; }
  }
  function describe(file, javascript = false) {
    const result = { exists: file.exists };
    if (file.error) result.error = file.error;
    if (file.text !== undefined) {
      result.bytes = file.bytes;
      if (javascript) {
        try { new Script(file.text, { filename: 'inspected-entry.js' }); result.nodeSyntaxOK = true; }
        catch { result.nodeSyntaxOK = false; }
        const version = /WPS Manuscript Review (\d+\.\d+\.\d+)/.exec(file.text);
        result.version = version ? version[1] : null;
        result.declaresOpenCallback = /function\s+OnOpenReview\s*\(/.test(file.text);
        result.lineEndings = /\r\n/.test(file.text) ? 'CRLF' : 'LF';
      }
    }
    return result;
  }
  const [index, main, jsMain, ribbon, manifest] = await Promise.all(['index.html', 'main.js', 'js/main.js', 'ribbon.xml', 'manifest.xml'].map(localFile));
  const scripts = [];
  let inlineScripts = 0, inlineNodeSyntaxOK = true;
  if (index.text !== undefined) {
    const html = index.text.replace(/<!--[\s\S]*?-->/g, '');
    for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
      const src = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(match[1]);
      if (!src) {
        if (match[2].trim()) {
          inlineScripts++;
          try { new Script(match[2], { filename: 'inspected-inline.js' }); } catch { inlineNodeSyntaxOK = false; }
        }
        continue;
      }
      try {
        const url = new URL(src[1] ?? src[2] ?? src[3], pathToFileURL(join(base, 'index.html')));
        const hasParameters = !!(url.search || url.hash);
        if (url.protocol !== 'file:') { scripts.push({ source: 'non_file_script', hasParameters }); continue; }
        url.search = ''; url.hash = '';
        const name = relative(base, fileURLToPath(url));
        if (!name || name.startsWith('..') || !/^[A-Za-z0-9_./-]{1,160}$/.test(name)) { scripts.push({ source: 'outside_or_unrecognized_path' }); continue; }
        scripts.push({ source: name, hasParameters, ...describe(await localFile(name), /\.js$/i.test(name)) });
      } catch { scripts.push({ source: 'unrecognized_source' }); }
    }
  }
  return {
    check: 'WPS-ENTRY-1',
    index: { ...describe(index), scripts, inlineScripts, inlineNodeSyntaxOK },
    rootMain: describe(main, true), jsMain: describe(jsMain, true),
    ribbon: { ...describe(ribbon), openCallbackConfigured: /onAction\s*=\s*["']OnOpenReview["']/.test(ribbon.text || '') },
    manifest: { ...describe(manifest), referencesRootMain: /src\s*=\s*["']main\.js["']/.test(manifest.text || ''), referencesJsMain: /src\s*=\s*["']js\/main\.js["']/.test(manifest.text || '') },
  };
}

export async function runInspection() {
  if (process.platform !== 'darwin') { console.log('请在安装了助手的 Mac 上运行本检查。'); return; }
  const base = join(homedir(), 'Library/Containers/com.kingsoft.wpsoffice.mac/Data/.kingsoft/wps/jsaddons/manuscript-review_');
  const report = await inspectEntry(base);
  report.node = process.version;
  report.bridge = { reachable: false, entryCommunicationSeen: false, sidebarStage: null };
  try {
    const config = JSON.parse(await readFile(join(homedir(), 'Library/Application Support/ManuscriptReview/data/installation.json'), 'utf8'));
    const response = await fetch('http://127.0.0.1:58931/api/bridge/status', { headers: { 'X-Review-Token': config.bridgeToken }, signal: AbortSignal.timeout(3000) });
    if (response.ok) {
      const status = await response.json();
      report.bridge.reachable = true; report.bridge.entryCommunicationSeen = status.entryRunning === true;
      if (['entry_loaded', 'button_clicked', 'creating_pane', 'pane_visible', 'pane_error'].includes(status.sidebar?.stage)) report.bridge.sidebarStage = status.sidebar.stage;
    }
  } catch {}
  console.log('WPS 入口只读检查：请保持 WPS 打开。');
  console.log(JSON.stringify(report, null, 2));
  console.log('检查完成。Node 语法检查不会执行脚本，也不能证明 WPS 已加载脚本。');
  console.log('本检查没有修改插件，没有读取书稿，没有输出连接密钥。请将上面的完整结果发回。');
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  runInspection().catch(() => { console.log('入口检查未完成，请把此提示发回。'); process.exitCode = 1; });
}
