import { mkdir, readFile, writeFile, rename, cp, rm, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

export const ADDON_NAME = 'manuscript-review';
export const ADDON_FOLDER = 'manuscript-review_';
const ENTRY = '<jsplugin name="manuscript-review" type="wps" url="manuscript-review_/" enable="enable_dev"/>';

function invalid() { throw new Error('原有 WPS 加载列表无法安全解析，未修改该文件。请运行“诊断助手.command”后反馈结果。'); }

/** Locate XML nodes without reserializing unrelated plugins, comments, attributes or whitespace. */
export function parsePublish(text) {
  if (typeof text !== 'string' || text.length > 5_000_000 || /<!DOCTYPE|<!ENTITY/i.test(text)) invalid();
  const stack = [], entries = [];
  let root = null, cursor = 0;
  while (cursor < text.length) {
    const start = text.indexOf('<', cursor);
    if (start < 0) { if (!stack.length && !/^[\s\uFEFF]*$/.test(text.slice(cursor))) invalid(); break; }
    if (!stack.length && !/^[\s\uFEFF]*$/.test(text.slice(cursor, start))) invalid();
    if (text.startsWith('<!--', start)) { const end = text.indexOf('-->', start + 4); if (end < 0) invalid(); cursor = end + 3; continue; }
    if (text.startsWith('<?', start)) { const end = text.indexOf('?>', start + 2); if (end < 0) invalid(); cursor = end + 2; continue; }
    let quote = '', end = start + 1;
    for (; end < text.length; end++) {
      const character = text[end];
      if (quote) { if (character === quote) quote = ''; }
      else if (character === '"' || character === "'") quote = character;
      else if (character === '>') break;
      else if (character === '<') invalid();
    }
    if (end >= text.length || quote) invalid();
    const tag = text.slice(start, end + 1);
    const closing = /^<\/([A-Za-z_:][\w.:-]*)\s*>$/.exec(tag);
    if (closing) {
      const node = stack.pop();
      if (!node || node.tag !== closing[1]) invalid();
      node.end = end + 1; node.closeStart = start;
      cursor = end + 1; continue;
    }
    const opening = /^<([A-Za-z_:][\w.:-]*)([\s\S]*?)(\/?)>$/.exec(tag);
    if (!opening) invalid();
    const attrs = {}, attrText = opening[2];
    const attrPattern = /([A-Za-z_:][\w.:-]*)\s*=\s*("[^"]*"|'[^']*')/g;
    let match, consumed = 0;
    while ((match = attrPattern.exec(attrText))) {
      if (!/^\s*$/.test(attrText.slice(consumed, match.index)) || Object.hasOwn(attrs, match[1])) invalid();
      attrs[match[1]] = match[2].slice(1, -1); consumed = attrPattern.lastIndex;
    }
    if (!/^\s*$/.test(attrText.slice(consumed))) invalid();
    const node = { tag: opening[1], attrs, start, openEnd: end + 1, end: opening[3] ? end + 1 : null, closeStart: opening[3] ? start : null, selfClosing: !!opening[3] };
    if (!stack.length) { if (root || node.tag !== 'jsplugins') invalid(); root = node; }
    else if (stack.length === 1 && ['jsplugin', 'jspluginonline'].includes(node.tag)) entries.push(node);
    if (!node.selfClosing) stack.push(node);
    cursor = end + 1;
  }
  if (!root || stack.length || root.end === null) invalid();
  return { root, entries };
}

export function patchPublish(original, remove = false) {
  if (!original?.trim()) return remove ? original || '' : '<?xml version="1.0" encoding="UTF-8"?>\n<jsplugins>\n  ' + ENTRY + '\n</jsplugins>\n';
  const parsed = parsePublish(original);
  const owned = parsed.entries.filter((entry) => entry.attrs.name === ADDON_NAME);
  if (!remove && owned.length === 1 && owned[0].tag === 'jsplugin' && owned[0].attrs.type === 'wps' && owned[0].attrs.url === ADDON_FOLDER + '/' && owned[0].attrs.enable === 'enable_dev' && Object.keys(owned[0].attrs).length === 4) return original;
  let result = original;
  for (const entry of owned.reverse()) result = result.slice(0, entry.start) + result.slice(entry.end);
  if (remove) return result;
  const { root } = parsePublish(result);
  if (root.selfClosing) return result.slice(0, root.start) + result.slice(root.start, root.openEnd).replace(/\/\s*>$/, '>') + '\n  ' + ENTRY + '\n</jsplugins>' + result.slice(root.end);
  return result.slice(0, root.closeStart) + '  ' + ENTRY + '\n' + result.slice(root.closeStart);
}

export async function updatePublish(addonsDirectory, remove = false) {
  await mkdir(addonsDirectory, { recursive: true });
  const path = join(addonsDirectory, 'publish.xml');
  let original = '';
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error('WPS 加载列表不是普通文件，未作修改。');
    original = await readFile(path, 'utf8');
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const updated = patchPublish(original, remove);
  if (updated === original) return { changed: false };
  let backup;
  if (original) {
    backup = path + '.manuscript-review-backup-' + Date.now() + '-' + randomUUID().slice(0, 8);
    await writeFile(backup, original, { mode: 0o600, flag: 'wx' });
  }
  const temporary = path + '.' + randomUUID() + '.tmp';
  try { await writeFile(temporary, updated, { mode: 0o600, flag: 'wx' }); await rename(temporary, path); }
  catch (error) { await rm(temporary, { force: true }); throw error; }
  return { changed: true, backup };
}

export async function ensureWPSIndex(target, template, version=null) {
  if(version)template=template.replace('src="js/main.js"','src="js/main.js?v='+encodeURIComponent(version)+'"');
  const path = join(target, 'index.html');
  let original = '';
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 1_000_000) throw new Error('WPS 入口页不是可安全修复的普通文件，未修改该文件。');
    original = await readFile(path, 'utf8');
    // Keep the exact working entry generated by WPS, including its host setup.
    if (/<script\b[^>]*\bsrc\s*=\s*["'](?:\.\/)?(?:js\/)?main\.js(?:[?#][^"']*)?["']/i.test(original.replace(/<!--[\s\S]*?-->/g, ''))) {
      if(!version)return {changed:false};
      const updated=original.replace(/(<script\b[^>]*\bsrc\s*=\s*["'])((?:\.\/)?(?:js\/)?main\.js)(?:[?#][^"']*)?(["'])/gi,(_,a,b,c)=>a+b+'?v='+encodeURIComponent(version)+c);
      if(updated===original)return {changed:false};template=updated;
    }
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  let backup;
  if (original) {
    backup = path + '.manuscript-review-backup-' + Date.now() + '-' + randomUUID().slice(0, 8);
    await writeFile(backup, original, { mode: 0o600, flag: 'wx' });
  }
  const temporary = path + '.' + randomUUID() + '.tmp';
  try { await writeFile(temporary, template, { mode: 0o600, flag: 'wx' }); await rename(temporary, path); }
  catch (error) { await rm(temporary, { force: true }); throw error; }
  return { changed: true, backup };
}

export async function deployWPSAddon({ sourceDirectory, addonsDirectory, connection }) {
  // Check the packaged entry before mutating a previously installed add-on.
  const index = await readFile(join(sourceDirectory, 'addin', 'index.html'), 'utf8');
  // Validate existing configuration before copying or replacing anything.
  try { const existing = await readFile(join(addonsDirectory, 'publish.xml'), 'utf8'); if (existing.trim()) parsePublish(existing); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const target = join(addonsDirectory, ADDON_FOLDER);
  await mkdir(target, { recursive: true, mode: 0o700 });
  for (const name of ['manifest.xml', 'ribbon.xml']) await cp(join(sourceDirectory, 'addin', name), join(target, name));
  const adapter = await readFile(join(sourceDirectory, 'web', 'wps-adapter.js'), 'utf8');
  const bootstrap = await readFile(join(sourceDirectory, 'addin', 'bootstrap.js'), 'utf8');
  // The user's Mac-generated index.html loads js/main.js. Keep root main.js too
  // for hosts using that layout; a manifest entry alone does not load the script.
  const main = '/* WPS Manuscript Review 0.4.0 - generated local entry */\nvar REVIEW_CONNECTION = ' + JSON.stringify(connection) + ';\n' + adapter + '\n' + bootstrap;
  await mkdir(join(target, 'js'), { recursive: true, mode: 0o700 });
  await writeFile(join(target, 'js', 'main.js'), main, { mode: 0o600 });
  await writeFile(join(target, 'main.js'), main, { mode: 0o600 });
  await ensureWPSIndex(target, index, JSON.parse(await readFile(join(sourceDirectory,'package.json'),'utf8')).version);
  // Remove obsolete files from this add-on's own directory only.
  for (const name of ['connection.js', 'wps-adapter.js', 'bootstrap.js']) await rm(join(target, name), { force: true });
  await updatePublish(addonsDirectory);
  return target;
}
