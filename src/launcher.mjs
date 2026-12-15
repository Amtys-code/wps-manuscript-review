import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
const exec = promisify(execFile);
const environment = { ...process.env };

if (process.platform === 'darwin' && !environment.HTTPS_PROXY && !environment.https_proxy) {
  try {
    const { stdout } = await exec('/usr/sbin/scutil', ['--proxy'], { timeout: 5000, maxBuffer: 16384 });
    const field = (name) => stdout.match(new RegExp('(?:^|\\n)\\s*' + name + '\\s*:\\s*([^\\n]+)'))?.[1]?.trim();
    for (const protocol of ['HTTPS', 'HTTP']) {
      const host = field(protocol + 'Proxy'), port = field(protocol + 'Port');
      if (field(protocol + 'Enable') === '1' && /^[a-zA-Z0-9.:[\]_-]+$/.test(host || '') && /^\d{1,5}$/.test(port || '')) {
        environment.HTTPS_PROXY = `http://${host}:${port}`;
        environment.HTTP_PROXY = environment.HTTPS_PROXY;
        break;
      }
    }
  } catch { /* Direct networking remains available if no system proxy is configured. */ }
}
environment.NO_PROXY = [environment.NO_PROXY || environment.no_proxy || '', '127.0.0.1', 'localhost', '::1'].filter(Boolean).join(',');
const flags = process.allowedNodeEnvironmentFlags.has('--use-env-proxy') ? ['--use-env-proxy'] : [];
const child = spawn(process.execPath, [...flags, fileURLToPath(new URL('./server.mjs', import.meta.url))], { env: environment, stdio: 'inherit' });
child.on('error', () => { console.error('助手启动失败，请重新运行安装程序。'); process.exitCode = 1; });
child.on('exit', (code) => { process.exitCode = code || 0; });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
