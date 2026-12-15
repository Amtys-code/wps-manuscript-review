(function (root) {
  'use strict';
  function messagesFrom(candidate) {
    if (candidate.mapping) {
      if (!candidate.current_node || !candidate.mapping[candidate.current_node]) throw new Error('这份记录没有当前分支标记，请复制所需对话后粘贴导入。');
      var result = [], id = candidate.current_node, seen = {};
      while (id) {
        if (seen[id] || !candidate.mapping[id]) throw new Error('对话分支不完整，无法导入。');
        seen[id] = true;
        var node = candidate.mapping[id], message = node.message;
        if (message && ['user', 'assistant'].indexOf(message.author && message.author.role) >= 0 && (!message.status || message.status === 'finished_successfully') && (!message.channel || message.channel === 'final') && !(message.metadata && message.metadata.is_visually_hidden_from_conversation)) {
          var parts = message.content && message.content.parts || [];
          var value = parts.filter(function (p) { return typeof p === 'string'; }).join('\n');
          if (value.trim()) result.push({ role: message.author.role, content: value });
        }
        id = node.parent;
      }
      return result.reverse();
    }
    if (Array.isArray(candidate.messages)) return candidate.messages.map(function (m) {
      if (!m || ['user', 'assistant'].indexOf(m.role) < 0 || typeof m.content !== 'string') throw new Error('仅支持含有用户和助手文本消息的记录。');
      return { role: m.role, content: m.content };
    });
    throw new Error('未识别到对话消息，请使用 JSON 对话记录，或粘贴旧对话。');
  }
  function candidates(text) {
    var value;
    try { value = JSON.parse(text.replace(/^\uFEFF/, '')); } catch (error) { throw new Error('JSON 文件无法解析。纯文本记录请粘贴到下方文本框。'); }
    var list = Array.isArray(value) ? value : [value];
    if (!list.length || !list.every(function (c) { return c && (c.mapping || Array.isArray(c.messages)); })) throw new Error('未识别到对话记录。支持 ChatGPT conversations.json 和本助手导出的 JSON。');
    return list;
  }
  root.ReviewHistory = { candidates: candidates, messagesFrom: messagesFrom };
})(typeof window !== 'undefined' ? window : this);
