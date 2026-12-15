import { randomBytes, randomUUID, createCipheriv, createDecipheriv } from 'node:crypto';
import { mkdir, readFile, writeFile, rename, chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { ReviewError } from './errors.mjs';

const exec = promisify(execFile);

export async function atomicJSON(path, value) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  await writeFile(temporary, JSON.stringify(value), { mode: 0o600 });
  await rename(temporary, path);
  await chmod(path, 0o600);
}

export async function installationConfig(directory) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await chmod(directory, 0o700);
  const path = join(directory, 'installation.json');
  try {
    const config = JSON.parse(await readFile(path, 'utf8'));
    if (!/^urn:uuid:[0-9a-f-]{36}$/.test(config.hostId) || !/^[0-9a-f]{64}$/.test(config.bridgeToken)) throw new Error('invalid');
    return config;
  } catch (error) {
    if (error.code !== 'ENOENT') throw new ReviewError('storage_error', '本地配置无法读取。请保留现有文件，并重新运行安装程序。', 500);
    const config = { hostId: `urn:uuid:${randomUUID()}`, bridgeToken: randomBytes(32).toString('hex') };
    await atomicJSON(path, config);
    return config;
  }
}

export function sealJSON(value, key) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  const data = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return { version: 1, nonce: nonce.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') };
}

export function unsealJSON(envelope, key) {
  if (envelope?.version !== 1) throw new Error('Unknown credential format');
  const cipher = createDecipheriv('aes-256-gcm', key, Buffer.from(envelope.nonce, 'base64'));
  cipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
  return JSON.parse(Buffer.concat([cipher.update(Buffer.from(envelope.data, 'base64')), cipher.final()]).toString('utf8'));
}

/** The random encryption key lives in the macOS login Keychain, never beside the credentials. */
export async function keychainKey(create = true) {
  if (process.platform !== 'darwin') throw new ReviewError('mac_required', '正式登录需要在 Mac 上运行，以使用系统钥匙串保护凭据。', 500);
  const account = 'manuscript-review-local';
  const service = 'local.manuscript-review.credentials.v1';
  try {
    const { stdout } = await exec('/usr/bin/security', ['find-generic-password', '-a', account, '-s', service, '-w'], { timeout: 60_000, maxBuffer: 8192 });
    const value = stdout.trim();
    if (!/^[0-9a-f]{64}$/.test(value)) throw new Error('invalid key');
    return Buffer.from(value, 'hex');
  } catch (error) {
    if (error.code !== 44 || !create) throw new ReviewError('keychain_unavailable', '系统钥匙串暂时不可用。请解锁登录钥匙串后重试。', 500);
  }
  const value = randomBytes(32).toString('hex');
  // The key travels over stdin rather than a command-line argument or environment variable.
  await new Promise((resolve, reject) => {
    const child = spawn('/usr/bin/security', ['-i'], { stdio: ['pipe', 'ignore', 'pipe'] });
    let errorOutput = '';
    const timer = setTimeout(() => child.kill(), 60_000);
    child.stderr.on('data', (part) => { if (errorOutput.length < 10000) errorOutput += part; });
    child.on('error', reject);
    child.on('close', (code) => { clearTimeout(timer); code === 0 && !/SecKeychain.*error|failed/i.test(errorOutput) ? resolve() : reject(new ReviewError('keychain_unavailable', '无法将登录保护密钥保存到系统钥匙串。', 500)); });
    child.stdin.end(`add-generic-password -U -a ${account} -s ${service} -w ${value}\nquit\n`);
  });
  // Verify persistence before saving any renewable credentials.
  const persisted = await keychainKey(false);
  if (!persisted.equals(Buffer.from(value, 'hex'))) throw new ReviewError('keychain_unavailable', '钥匙串保存校验未通过，请重试。', 500);
  return persisted;
}

export class AccountStore {
  constructor(directory, getKey = keychainKey) {
    this.directory = directory; this.tail = Promise.resolve(); this.key = null;
    this.getKey = async (create) => { if (!this.key) this.key = await getKey(create); return this.key; };
  }
  run(operation) {
    const task = this.tail.then(operation, operation);
    this.tail = task.catch(() => {});
    return task;
  }
  async read() {
    let bytes;
    try { bytes = await readFile(join(this.directory, 'accounts.enc.json'), 'utf8'); }
    catch (error) { if (error.code === 'ENOENT') return { profiles: [], activeId: null }; throw error; }
    try { return unsealJSON(JSON.parse(bytes), await this.getKey(false)); }
    catch (error) { if (error instanceof ReviewError) throw error; throw new ReviewError('storage_error', '登录记录无法解密，请检查系统钥匙串。原有文件已保留。', 500); }
  }
  async write(state) {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    await atomicJSON(join(this.directory, 'accounts.enc.json'), sealJSON(state, await this.getKey(true)));
  }
}
