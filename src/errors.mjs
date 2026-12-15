export class ReviewError extends Error {
  constructor(code, message, status = 400) { super(message); this.code = code; this.status = status; }
}

const messages = {
  sign_in_required: '请先登录 ChatGPT。',
  sharing_not_enabled: '账号已登录，但尚未授权使用会员额度。请在 ChatGPT 的用量设置中开启，再重新连接。',
  subscription_sharing_usage_limit_exceeded: '已达到会员额度或本助手的用量上限，请打开“管理用量”查看。',
  subscription_sharing_usage_unavailable: '这个账号或工作区目前不能提供会员额度，请查看“管理用量”或切换账号。',
  subscription_sharing_not_enabled: '请在 ChatGPT 的用量设置中允许本助手使用会员额度。',
  invalid_grant: '登录已过期或授权已撤销，请重新连接 ChatGPT。',
  invalid_token: '当前登录需要更新，请重新连接 ChatGPT。',
  access_denied: '本次授权未完成，你可以重新点击登录。',
  insufficient_quota: '当前账号的可用额度不足，请打开“管理用量”查看。',
  model_not_found: '这个模型当前不可用，请刷新模型列表后重新选择。',
  rate_limit_exceeded: '请求过于频繁，请稍后再试。',
  cancelled: '已停止生成。',
  stream_interrupted: '连接中断，回答尚未完成。你可以保留已显示的内容，再重新提问。',
  response_incomplete: '这次回答没有完整生成，请缩小问题范围或重新提问。',
  network_error: '未能连接 OpenAI，请检查网络。若使用代理，请确认本地程序也能通过代理联网。',
  account_mismatch: '返回的账号与所选账号不一致。请连接原账号，或选择“添加账号”。',
  invalid_id_token: '无法验证登录信息，请重新连接。',
  login_timeout: '登录等待已超时，请再次点击登录。',
  wps_timeout: '未收到 WPS 响应。请在 WPS 中打开“书稿审阅”侧栏后重试。',
};

export function remoteError(body, status = 400) {
  let detail = body?.error ?? body;
  if (typeof detail === 'string') detail = { code: detail };
  let code = typeof detail?.code === 'string' ? detail.code : 'request_failed';
  if (!/^[a-zA-Z0-9_.-]{1,100}$/.test(code)) code = 'request_failed';
  return new ReviewError(code, messages[code] || (status === 401 ? '登录需要更新，请重新连接 ChatGPT。' : `请求未完成（${status}）。请刷新模型列表或稍后重试。`), status >= 400 && status < 600 ? status : 400);
}

export function publicError(error) {
  if (error instanceof ReviewError) return { code: error.code, message: error.message };
  if (error?.name === 'AbortError') return { code: 'cancelled', message: messages.cancelled };
  if (error?.name === 'TimeoutError') return { code: 'network_error', message: messages.network_error };
  return { code: 'network_error', message: messages.network_error };
}

export async function fetchJSON(url, options = {}, fetcher = fetch) {
  let response;
  try {
    response = await fetcher(url, { ...options, redirect: 'error', signal: options.signal || AbortSignal.timeout(30_000) });
  } catch (error) {
    if (options.signal?.aborted) throw error;
    throw new ReviewError('network_error', messages.network_error, 502);
  }
  let data;
  try { data = await response.json(); } catch { throw new ReviewError('invalid_response', '服务返回了无法识别的数据，请稍后再试。', 502); }
  if (!response.ok) throw remoteError(data, response.status);
  return data;
}
