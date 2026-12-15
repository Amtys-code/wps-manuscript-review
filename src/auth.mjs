import { createServer } from 'node:http';
import { randomBytes, createHash, timingSafeEqual, createPublicKey, verify, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ReviewError, fetchJSON, publicError, remoteError } from './errors.mjs';
import { reasoningEfforts } from './models.mjs';

const ISSUER = 'https://auth.openai.com';
const RESOURCE = 'https://api.openai.com/v1';
const SCOPES = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct';
const exec = promisify(execFile);

export function sameSecret(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false;
  const a = Buffer.from(left), b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function createPKCE() {
  const verifier = randomBytes(48).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

export function validateIDToken(token, keys, { clientId, nonce, now = Date.now() }) {
  try {
    const parts = token.split('.');
    if (parts.length !== 3 || token.length > 100_000) throw new Error();
    const header = JSON.parse(Buffer.from(parts[0], 'base64url'));
    if (header.alg !== 'RS256' || typeof header.kid !== 'string') throw new Error();
    const jwk = keys?.keys?.find((key) => key.kid === header.kid && key.kty === 'RSA' && (!key.alg || key.alg === 'RS256') && (!key.use || key.use === 'sig'));
    if (!jwk) throw new Error();
    const valid = verify('RSA-SHA256', Buffer.from(parts[0] + '.' + parts[1]), createPublicKey({ key: jwk, format: 'jwk' }), Buffer.from(parts[2], 'base64url'));
    if (!valid) throw new Error();
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url'));
    const audience = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    if (payload.iss !== ISSUER || !audience.includes(clientId) || (audience.length > 1 && payload.azp !== clientId)) throw new Error();
    const seconds = now / 1000;
    if (!Number.isFinite(payload.exp) || payload.exp < seconds - 60 || (payload.nbf && payload.nbf > seconds + 60) || (payload.iat && payload.iat > seconds + 60)) throw new Error();
    if (nonce !== undefined && !sameSecret(payload.nonce, nonce)) throw new Error();
    if (typeof payload.sub !== 'string' || !payload.sub || payload.sub.length > 500) throw new Error();
    return { subject: payload.sub, identity: { email: typeof payload.email === 'string' ? payload.email.slice(0, 300) : '', name: typeof payload.name === 'string' ? payload.name.slice(0, 300) : '' } };
  } catch { throw new ReviewError('invalid_id_token', '无法验证登录信息，请重新连接 ChatGPT。', 401); }
}

function tokensFrom(data, previous) {
  if (typeof data.access_token !== 'string' || !data.access_token || data.token_type?.toLowerCase() !== 'bearer' || !Number.isFinite(data.expires_in) || data.expires_in <= 0) throw new ReviewError('invalid_token_response', '登录服务返回的信息不完整，请重新连接。', 502);
  const scopes = typeof data.scope === 'string' ? data.scope.split(/\s+/).filter(Boolean) : previous?.scopes || [];
  const refreshToken = typeof data.refresh_token === 'string' && data.refresh_token ? data.refresh_token : previous?.refreshToken;
  if (scopes.includes('offline_access') && !refreshToken) throw new ReviewError('invalid_token_response', '登录服务没有返回续期信息，请重新连接。', 502);
  return { accessToken: data.access_token, refreshToken, expiresAt: Date.now() + data.expires_in * 1000, scopes, ...(data.earliest_refresh_at !== undefined ? { earliestRefreshAt: data.earliest_refresh_at } : {}) };
}

export class ChatGPTAuth {
  constructor({ store, hostId, fetcher = fetch, openBrowser = async (url) => { await exec('/usr/bin/open', [url], { timeout: 10_000 }); } }) {
    this.store = store; this.hostId = hostId; this.fetcher = fetcher; this.openBrowser = openBrowser;
    this.pending = null; this.lastError = null; this.catalog = new Map();
    this.snapshot = { profiles: [], activeId: null };
  }

  async discovery() {
    if (this.config && this.configUntil > Date.now()) return this.config;
    const config = await fetchJSON(ISSUER + '/.well-known/openid-configuration', {}, this.fetcher);
    if (config.issuer !== ISSUER) throw new ReviewError('invalid_discovery', '登录服务信息无法验证。', 502);
    for (const name of ['authorization_endpoint', 'token_endpoint', 'jwks_uri', 'revocation_endpoint']) {
      let url; try { url = new URL(config[name]); } catch { throw new ReviewError('invalid_discovery', '登录服务信息不完整。', 502); }
      if (url.origin !== ISSUER || url.username || url.password) throw new ReviewError('invalid_discovery', '登录服务地址无法验证。', 502);
    }
    this.config = config; this.configUntil = Date.now() + 3_600_000;
    return config;
  }

  async verifyIdentity(token, options) {
    const config = await this.discovery();
    // Fetching current keys supports rotations. No token is ever sent to this endpoint.
    const keys = await fetchJSON(config.jwks_uri, {}, this.fetcher);
    return validateIDToken(token, keys, options);
  }

  publicState(saved) {
      const active = saved.profiles.find((p) => p.id === saved.activeId);
      return {
        status: this.pending ? 'connecting' : active?.accessToken ? 'connected' : 'disconnected',
        stage: this.pending?.stage || (this.lastError ? 'failed' : active?.accessToken ? 'connected' : 'idle'),
        sharing: !!active?.accessToken && active.scopes?.includes('chatgpt.tokens.use.direct'),
        profileId: active?.id || null, identity: active?.identity || null,
        profiles: saved.profiles.map((p, index) => ({ id: p.id, label: `连接 ${index + 1}`, identity: p.identity || null, connected: !!p.accessToken, pending: !p.subject })),
        welcomeSeen: !!active?.welcomeSeen,
        error: this.lastError,
      };
  }

  async state() {
    // A Keychain prompt may hold the store lock. Keep progress polling responsive.
    if (this.pending) return this.publicState(this.snapshot);
    try {
      return await this.store.run(async () => { this.snapshot = await this.store.read(); return this.publicState(this.snapshot); });
    } catch (error) {
      return { ...this.publicState(this.snapshot), status: 'error', sharing: false, stage: 'failed', error: publicError(error) };
    }
  }

  async begin({ profileId, newProfile = false } = {}) {
    if (this.pending) throw new ReviewError('connection_busy', '请先完成正在进行的登录。');
    const pending = { ...createPKCE(), state: randomBytes(32).toString('base64url'), nonce: randomBytes(32).toString('base64url'), consumed: false, cancelled: false, stage: 'preparing' };
    this.pending = pending; this.lastError = null;
    try {
      const saved = await this.store.run(() => this.store.read());
      this.snapshot = saved;
      if (pending.cancelled) throw new ReviewError('cancelled', '已取消这次登录。');
      const existing = !newProfile ? saved.profiles.find((p) => p.id === (profileId || saved.activeId)) || (!profileId && saved.profiles.findLast((p) => !p.subject)) : null;
      if (profileId && !existing) throw new ReviewError('profile_not_found', '找不到所选连接，请重新选择。');
      pending.existing = existing; pending.id = existing?.id || randomUUID();
      const config = await this.discovery();
      if (pending.cancelled) throw new ReviewError('cancelled', '已取消这次登录。');
      const server = createServer((req, res) => {
        const url = new URL(req.url, `http://127.0.0.1:${server.address()?.port}`);
        const origin = `127.0.0.1:${server.address()?.port}`;
        if (req.method !== 'GET' || req.headers.host !== origin || url.pathname !== '/auth/callback' || pending.consumed || this.pending !== pending) { res.writeHead(404).end(); return; }
        if (!sameSecret(url.searchParams.get('state'), pending.state)) { res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' }).end('登录校验失败。请回到 WPS 重新连接。'); return; }
        pending.consumed = true;
        clearTimeout(pending.timer);
        server.close();
        const reply = (title, message, status) => {
          if (res.destroyed) return;
          const escape = (text) => String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
          res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'" });
          res.end('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>书稿审阅连接结果</title><body style="font:16px system-ui;max-width:560px;margin:15vh auto;padding:24px;line-height:1.8"><h1>' + escape(title) + '</h1><p>' + escape(message) + '</p></body></html>');
        };
        // Report success only after exchange, identity validation and durable save.
        this.finish(pending, url.searchParams).then((sharing) => {
          if (this.pending === pending) this.pending = null;
          reply(sharing ? 'ChatGPT 已连接并保存' : '已登录，会员额度尚未启用', sharing ? '可以关闭此页。回到 WPS，点击“刷新连接状态”，即可选择模型和思考强度。' : '请在 ChatGPT 用量设置中授权本助手使用会员额度，然后重新连接。', 200);
        }, (error) => {
          const detail = publicError(error);
          if (this.pending === pending) { this.pending = null; this.lastError = detail; }
          reply('连接未完成', detail.message + '（' + detail.code + '）请回到 WPS 重试。', error.status || 400);
        });
      });
      pending.server = server;
      await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
      if (pending.cancelled) { server.close(); throw new ReviewError('cancelled', '已取消这次登录。'); }
      pending.redirect = `http://127.0.0.1:${server.address().port}/auth/callback`;
      const params = new URLSearchParams({
        client_id: existing?.clientId || 'dynamic_agent_client', ext_agent_host_id: this.hostId,
        response_type: 'code', redirect_uri: pending.redirect, scope: SCOPES, resource: RESOURCE,
        state: pending.state, nonce: pending.nonce, code_challenge_method: 'S256', code_challenge: pending.challenge,
      });
      if (!existing) params.set('agent_name_hint', 'WPS Manuscript Review');
      if (existing?.idToken) params.set('id_token_hint', existing.idToken);
      if (existing?.identity?.email) params.set('login_hint', existing.identity.email);
      pending.timer = setTimeout(() => { this.cancel(); this.lastError = { code: 'login_timeout', message: '登录等待已超时，请再次点击登录。' }; }, 600_000);
      pending.timer.unref();
      pending.stage = 'awaiting_browser';
      await this.openBrowser(config.authorization_endpoint + '?' + params);
      return { started: true };
    } catch (error) { if (this.pending === pending) this.cancel(); throw error; }
  }

  async finish(pending, params) {
    if (pending.cancelled) throw new ReviewError('cancelled', '已取消这次登录。');
    if (params.get('error')) throw remoteError({ error: { code: params.get('error') } });
    const code = params.get('code');
    const suppliedId = params.get('client_id');
    const clientId = pending.existing?.clientId || suppliedId;
    if (!code || !clientId || clientId === 'dynamic_agent_client' || !/^[a-zA-Z0-9._-]{4,200}$/.test(clientId)) throw new ReviewError('registration_incomplete', '授权信息不完整，请重新连接。');
    if (pending.existing && suppliedId && suppliedId !== clientId) throw new ReviewError('account_mismatch', '返回的连接与所选账号不一致。');
    pending.stage = 'saving_registration';
    // Retain an issued registration even if code exchange fails; later login can reuse it.
    await this.store.run(async () => {
      const saved = await this.store.read();
      if (!saved.profiles.some((p) => p.id === pending.id)) {
        saved.profiles.push({ id: pending.id, clientId, scopes: [] });
        if (!saved.activeId) saved.activeId = pending.id;
        await this.store.write(saved);
      }
    });
    pending.stage = 'exchanging_code';
    const config = await this.discovery();
    const data = await fetchJSON(config.token_endpoint, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', client_id: clientId, code, code_verifier: pending.verifier, redirect_uri: pending.redirect, resource: RESOURCE }) }, this.fetcher);
    if (typeof data.id_token !== 'string') throw new ReviewError('invalid_id_token', '登录服务没有返回可验证的身份信息。');
    pending.stage = 'validating_identity';
    const identity = await this.verifyIdentity(data.id_token, { clientId, nonce: pending.nonce });
    if (pending.existing?.subject && identity.subject !== pending.existing.subject) throw new ReviewError('account_mismatch', '返回的账号与原连接不一致，请选择“添加账号”。');
    const tokens = tokensFrom(data);
    if (pending.cancelled) throw new ReviewError('cancelled', '已取消这次登录。');
    pending.stage = 'saving_credentials';
    await this.store.run(async () => {
      if (pending.cancelled) throw new ReviewError('cancelled', '已取消这次登录。');
      const saved = await this.store.read();
      saved.profiles = saved.profiles.map((p) => p.id === pending.id ? { ...p, ...identity, ...tokens, idToken: data.id_token, welcomeSeen: !!p.welcomeSeen } : p);
      saved.activeId = pending.id;
      await this.store.write(saved);
    });
    this.catalog.clear(); this.lastError = null;
    return tokens.scopes.includes('chatgpt.tokens.use.direct');
  }

  cancel() {
    if (!this.pending) return;
    this.pending.cancelled = true;
    clearTimeout(this.pending.timer);
    this.pending.server?.close();
    this.pending = null;
  }

  async select(profileId) {
    if (this.pending) throw new ReviewError('connection_busy', '请先完成或取消登录。');
    await this.store.run(async () => {
      const saved = await this.store.read();
      if (!saved.profiles.some((p) => p.id === profileId)) throw new ReviewError('profile_not_found', '找不到这个连接。');
      saved.activeId = profileId; await this.store.write(saved);
    });
    this.lastError = null; this.catalog.clear();
    return this.state();
  }

  async acknowledge() {
    await this.store.run(async () => { const saved = await this.store.read(); const active = saved.profiles.find((p) => p.id === saved.activeId); if (active) { active.welcomeSeen = true; await this.store.write(saved); } });
  }

  async credentials() {
    if (this.pending) throw new ReviewError('connection_busy', '请先完成登录。');
    return this.store.run(async () => {
      const saved = await this.store.read();
      let active = saved.profiles.find((p) => p.id === saved.activeId);
      if (!active?.accessToken) throw new ReviewError('sign_in_required', '请先登录 ChatGPT。', 401);
      if (!active.scopes?.includes('chatgpt.tokens.use.direct')) throw new ReviewError('sharing_not_enabled', '账号尚未授权使用会员额度，请打开“管理用量”查看。', 403);
      if (active.rotation || active.expiresAt <= Date.now() + 60_000) {
        if (!active.rotation) {
          if (!active.refreshToken) throw new ReviewError('sign_in_required', '登录已过期，请重新连接。', 401);
          const earliest = typeof active.earliestRefreshAt === 'number' ? active.earliestRefreshAt * 1000 : Date.parse(active.earliestRefreshAt || '');
          if (Number.isFinite(earliest) && earliest > Date.now()) {
            if (active.expiresAt > Date.now()) return { accessToken: active.accessToken, profileId: active.id };
            throw new ReviewError('refresh_not_ready', '当前连接尚未到续期时间，请稍后重试。', 401);
          }
          const config = await this.discovery();
          let data;
          try {
            data = await fetchJSON(config.token_endpoint, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'refresh_token', client_id: active.clientId, refresh_token: active.refreshToken, resource: RESOURCE }) }, this.fetcher);
          } catch (error) {
            if (error.code === 'invalid_grant') { delete active.accessToken; delete active.refreshToken; delete active.idToken; active.scopes = []; await this.store.write(saved); }
            throw error;
          }
          active.rotation = { tokens: tokensFrom(data, active), idToken: data.id_token, receivedAt: Date.now() };
          await this.store.write(saved);
        }
        // Checkpointing protects a rotating refresh token if JWKS retrieval is temporarily unavailable.
        const rotation = active.rotation;
        if (rotation.idToken !== undefined) {
          const identity = await this.verifyIdentity(rotation.idToken, { clientId: active.clientId, now: rotation.receivedAt });
          if (identity.subject !== active.subject) throw new ReviewError('account_mismatch', '续期返回的账号与当前连接不一致，请重新登录。', 401);
        }
        Object.assign(active, rotation.tokens);
        if (rotation.idToken) active.idToken = rotation.idToken;
        delete active.rotation;
        await this.store.write(saved);
      }
      if (!active.scopes?.includes('chatgpt.tokens.use.direct')) throw new ReviewError('sharing_not_enabled', '会员额度授权已关闭，请打开“管理用量”查看。', 403);
      if (active.expiresAt <= Date.now()) throw new ReviewError('sign_in_required', '连接已恢复，请再试一次以完成续期。', 401);
      return { accessToken: active.accessToken, profileId: active.id };
    });
  }

  async models(force = false) {
    const { accessToken, profileId } = await this.credentials();
    const cached = this.catalog.get(profileId);
    if (!force && cached && cached.until > Date.now()) return cached.models;
    const body = await fetchJSON(RESOURCE + '/models', { headers: { Authorization: `Bearer ${accessToken}` } }, this.fetcher);
    if (!Array.isArray(body.models)) throw new ReviewError('invalid_model_catalog', '没有收到可用的模型列表，请刷新或重新连接。', 502);
    const models = body.models.filter((m) => m.visibility === 'list').map((m) => {
      if (typeof m.slug !== 'string' || !m.slug || m.slug.length > 200 || typeof m.display_name !== 'string' || !m.display_name) throw new ReviewError('invalid_model_catalog', '模型列表不完整，请重新连接。', 502);
      return { slug: m.slug, displayName: m.display_name.slice(0, 200), reasoningEfforts: reasoningEfforts(m) };
    });
    this.catalog.set(profileId, { models, until: Date.now() + 60_000 });
    return models;
  }

  async disconnect() {
    this.cancel();
    let warning = '';
    await this.store.run(async () => {
      const saved = await this.store.read();
      const active = saved.profiles.find((p) => p.id === saved.activeId);
      if (!active) return;
      const token = active.rotation?.tokens.refreshToken || active.refreshToken;
      if (token) {
        try {
          const config = await this.discovery();
          const response = await this.fetcher(config.revocation_endpoint, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000), headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token, token_type_hint: 'refresh_token', client_id: active.clientId }) });
          if (!response.ok) throw new Error();
        } catch { warning = '已在本机退出，但未确认远端授权已撤销。可在 ChatGPT 的用量设置中断开本助手。'; }
      }
      for (const key of ['accessToken', 'refreshToken', 'idToken', 'rotation', 'expiresAt']) delete active[key];
      active.scopes = [];
      await this.store.write(saved);
    });
    this.lastError = null; this.catalog.clear();
    return { warning };
  }
}
