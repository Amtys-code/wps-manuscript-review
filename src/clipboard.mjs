import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { ReviewError } from './errors.mjs';

const run = promisify(execFile);
export async function readClipboard({ platform = process.platform, execute = run } = {}) {
  if (platform !== 'darwin') throw new ReviewError('clipboard_unavailable', '当前环境无法读取 Mac 剪贴板，请使用输入框的右键粘贴。', 409);
  let text;
  try {
    const result = await execute('/usr/bin/pbpaste', ['-Prefer', 'txt'], { encoding: 'utf8', timeout: 3000, maxBuffer: 2_000_000, env: { ...process.env, LC_CTYPE: 'UTF-8' } });
    text = result.stdout;
  } catch { throw new ReviewError('clipboard_unavailable', '暂时无法读取剪贴板，请重新复制后点击“粘贴到此框”。', 503); }
  if (typeof text !== 'string' || text.length > 200_000) throw new ReviewError('clipboard_too_large', '剪贴板文字过长，请缩小复制范围。', 413);
  return text.replace(/\r\n?/g, '\n');
}

export function checkCopyText(text) {
  if (typeof text !== 'string' || !text.length) throw new ReviewError('clipboard_text_required', '请先选中需要复制的文字。', 400);
  if (text.length > 200_000) throw new ReviewError('clipboard_too_large', '所选文字过长，请缩小复制范围。', 413);
  return text;
}

export async function writeClipboard(text, { platform = process.platform, launch = spawn } = {}) {
  checkCopyText(text);
  if (platform !== 'darwin') throw new ReviewError('clipboard_unavailable', '当前环境无法使用 Mac 复制，请使用右键复制。', 409);
  try {
    await new Promise((resolve, reject) => {
      // Text goes only to stdin: it must never become shell code or process arguments.
      const child = launch('/usr/bin/pbcopy', [], { stdio: ['pipe', 'ignore', 'ignore'], env: { ...process.env, LC_CTYPE: 'UTF-8' } });
      let settled = false;
      const finish = (error) => {
        if (settled) return;
        settled = true; clearTimeout(timer);
        if (error) { try { child.kill(); } catch {} reject(error); }
        else resolve();
      };
      const timer = setTimeout(() => finish(new Error('clipboard timeout')), 3000);
      child.once('error', finish);
      child.once('close', code => finish(code === 0 ? null : new Error('clipboard process failed')));
      child.stdin.once('error', finish);
      try { child.stdin.end(text, 'utf8'); } catch (error) { finish(error); }
    });
  } catch { throw new ReviewError('clipboard_unavailable', '本次复制未成功，请重新选中文字后重试，或使用右键复制。', 503); }
}
