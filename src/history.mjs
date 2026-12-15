import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { atomicJSON } from './storage.mjs';
import { ReviewError } from './errors.mjs';

const text = (value, limit) => {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' || value.length > limit) throw new ReviewError('invalid_history', '对话中的内容过长或格式不正确，未覆盖历史记录。');
  return value;
};
export function cleanThread(input) {
  if (!input || typeof input !== 'object') throw new ReviewError('invalid_history', '对话记录格式不正确。');
  const state = input.state || {};
  const baseMessages = (Array.isArray(state.baseMessages) ? state.baseMessages : []).map((m) => {
    if (!m || !['user', 'assistant'].includes(m.role) || typeof m.content !== 'string') throw new ReviewError('invalid_history', '导入记录中含有不支持的消息。');
    return { role: m.role, content: m.content };
  });
  const turns = (Array.isArray(state.turns) ? state.turns : []).map((t) => ({ question: text(t.question, 160_000), prompt: text(t.prompt, 200_000), answer: text(t.answer, 2_000_000), complete: t.complete === true, error: text(t.error, 2000), sourceLength: Number(t.sourceLength) || 0 }));
  const source = state.source || {};
  const output = {
    id: /^[a-zA-Z0-9_-]{8,100}$/.test(input.id || '') ? input.id : randomUUID(),
    title: text(input.title, 100) || turns[0]?.question?.slice(0, 36) || '未命名对话',
    updatedAt: new Date().toISOString(),
    state: { turns, baseMessages, importedContext: text(state.importedContext, 160_000), sourceText: text(state.sourceText, 60_000), question: text(state.question, 160_000), model: text(state.model, 200), reasoningEffort: text(state.reasoningEffort, 20), contextTurns: [0, 10, 20].includes(state.contextTurns) ? state.contextTurns : 0, rules: text(state.rules, 12_000), source: { documentName: text(source.documentName, 500), documentKey: text(source.documentKey, 2000), surrounding: text(source.surrounding, 70_000) } },
  };
  if (baseMessages.length > 2000 || turns.length > 1000 || Buffer.byteLength(JSON.stringify(output)) > 1_500_000) throw new ReviewError('history_too_large', '这份对话过长，请导出保留，或在导入时选择较小的范围。');
  return output;
}

export class HistoryStore {
  constructor(directory) { this.directory = directory; this.tail = Promise.resolve(); }
  run(operation) { const task = this.tail.then(operation, operation); this.tail = task.catch(() => {}); return task; }
  async read() {
    try {
      const value = JSON.parse(await readFile(join(this.directory, 'conversations.json'), 'utf8'));
      if (!Array.isArray(value.threads)) throw new Error();
      return value;
    } catch (error) { if (error.code === 'ENOENT') return { threads: [] }; throw new ReviewError('history_unavailable', '本地历史记录无法读取，原文件已保留。', 500); }
  }
  list() { return this.run(async () => (await this.read()).threads.map(({ id, title, updatedAt }) => ({ id, title, updatedAt })).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))); }
  get(id) { return this.run(async () => { const thread = (await this.read()).threads.find((t) => t.id === id); if (!thread) throw new ReviewError('history_not_found', '找不到这份对话。', 404); return thread; }); }
  async put(input) {
    const thread = cleanThread(input);
    return this.run(async () => {
      const saved = await this.read();
      const index = saved.threads.findIndex((t) => t.id === thread.id);
      if (index < 0) saved.threads.push(thread); else saved.threads[index] = thread;
      if (saved.threads.length > 100 || Buffer.byteLength(JSON.stringify(saved)) > 30_000_000) throw new ReviewError('history_full', '本地历史记录已满，请先导出并删除不需要的对话。');
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      await atomicJSON(join(this.directory, 'conversations.json'), saved);
      return thread;
    });
  }
  remove(id) { return this.run(async () => { const saved = await this.read(); saved.threads = saved.threads.filter((t) => t.id !== id); await atomicJSON(join(this.directory, 'conversations.json'), saved); return { ok: true }; }); }
}
