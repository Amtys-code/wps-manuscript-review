import { readFile, access } from 'node:fs/promises';
import { join } from 'node:path';

export const REQUIRED_FILES = [
  'src/server.mjs', 'src/control.mjs', 'web/control.js', 'web/notice.html', 'web/notice.js', 'web/power.html', 'web/power.js', 'web/compat.js', 'web/paused.html', 'web/paused.js', 'web/ribbon-power.js', 'web/ribbon-power.html', 'src/clipboard.mjs', 'src/browser-link.mjs', 'src/rich-content.mjs', 'web/pane.html', 'web/app.js', 'web/linked.html', 'web/linked.js', 'web/rich-render.js', 'web/selection.js', 'web/input-guard.js', 'web/style.css', 'web/history.js', 'web/wps-adapter.js',
  'addin/index.html', 'addin/manifest.xml', 'addin/ribbon.xml', 'addin/bootstrap.js',
  'Chrome原会话联动/manifest.json', 'Chrome原会话联动/popup.html', 'Chrome原会话联动/popup.js', 'Chrome原会话联动/popup.css', 'Chrome原会话联动/background.js', 'Chrome原会话联动/page.js', 'Chrome原会话联动/content.js',
];

export async function checkPackageFiles(root) {
  for (const name of REQUIRED_FILES) {
    try { await access(join(root, name)); }
    catch { throw new Error('安装文件不完整，缺少 ' + name + '。请重新解压完整安装包后再升级。'); }
  }
  const manifest = JSON.parse(await readFile(join(root, 'Chrome原会话联动', 'manifest.json'), 'utf8'));
  if (manifest.action?.default_popup !== 'popup.html') throw new Error('浏览器扩展入口配置不正确，请重新解压完整安装包。');
}
