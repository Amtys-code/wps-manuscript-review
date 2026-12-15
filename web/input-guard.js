(function () {
  'use strict';
  var fragment = new URLSearchParams(location.hash.slice(1));
  var token = fragment.get('token') || sessionStorage.getItem('review-bridge') || '';
  var owner = null, selectionOwner = null, pending = false, enabled=false;
  var copyQueue = Promise.resolve(), lastCopy = null;
  var notice = document.createElement('p'); notice.className = 'input-edit-status'; notice.setAttribute('role', 'status');
  var container = document.querySelector('.composer-area') || document.body; container.appendChild(notice);
  function report(text, bad) { notice.textContent = text; notice.classList.toggle('error', !!bad); }
  function textField(element) {
    return element && element.nodeType === 1 && !element.disabled && (element.tagName === 'TEXTAREA' || element.tagName === 'INPUT' && /^(text|search|url|email|password|tel)$/.test(element.type));
  }
  function focus(field) {
    if (!enabled||!textField(field)) return;
    if (document.activeElement !== field) { try { field.focus({ preventScroll: true }); } catch (_) { field.focus(); } }
    owner = field; selectionOwner = null;
  }
  function release() { owner = null; selectionOwner = null; }
  function owned() { return enabled&&textField(owner) && document.activeElement === owner && !owner.readOnly; }
  function snapshot(field) { return { field: field, value: field.value, start: field.selectionStart, end: field.selectionEnd }; }
  function insert(saved, text) {
    var field = saved.field;
    if (!owned() || owner !== field || field.value !== saved.value || field.selectionStart !== saved.start || field.selectionEnd !== saved.end) {
      report('输入位置已变化，本次未粘贴；请在目标框重新点击粘贴。', true); return false;
    }
    field.setRangeText(text, saved.start, saved.end, 'end');
    field.dispatchEvent(new Event('input', { bubbles: true }));
    report('已粘贴到当前输入框。'); return true;
  }
  async function paste(field, directText) {
    if (!enabled || pending || !textField(field) || field.readOnly) return;
    focus(field); var saved = snapshot(field); pending = true;
    try {
      var text = directText;
      if (typeof text !== 'string') {
        var response = await fetch('/api/clipboard/read', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Review-Token': token }, body: '{}', signal: AbortSignal.timeout(6000) });
        var result = await response.json();
        if (!response.ok) throw new Error(result.error && result.error.message || '剪贴板读取失败，请重新复制后重试。');
        text = result.text;
      }
      if (typeof text !== 'string' || text.length > 200000) throw new Error('剪贴板文字过长，请缩小复制范围。');
      if (!text) { report('剪贴板里没有可粘贴的文字。'); return; }
      insert(saved, text.replace(/\r\n?/g, '\n'));
    } catch (error) { report(error.message || '本次未粘贴，请重试。', true); }
    finally { pending = false; }
  }
  function selectAll(field) { if(!enabled)return;focus(field); field.select(); report('已全选当前输入框中的文字。'); }
  function stop(event) { event.preventDefault(); event.stopPropagation(); if (event.stopImmediatePropagation) event.stopImmediatePropagation(); }

  function copyRoot(element) {
    if (element && element.nodeType !== 1) element = element.parentElement;
    return element && element.closest('.conversation, #surrounding, #surroundingText');
  }
  function focusSelection(root) {
    if(!enabled)return;
    owner = null; selectionOwner = root;
    if (!root.hasAttribute('tabindex')) root.setAttribute('tabindex', '-1');
    try { root.focus({ preventScroll: true }); } catch (_) { root.focus(); }
  }
  function selectionFocused() { return selectionOwner && (document.activeElement === document.body || selectionOwner.contains(document.activeElement)); }
  function copySelection() {
    if(!enabled)return null;
    var active = document.activeElement;
    if (textField(active)) {
      if (owner !== active || active.type === 'password') return null;
      return typeof active.selectionStart === 'number' ? active.value.slice(active.selectionStart, active.selectionEnd) : '';
    }
    if (!selectionOwner || !selectionOwner.isConnected || !selectionFocused()) return null;
    var selected = window.getSelection();
    if (!selected || selected.isCollapsed || !selected.rangeCount) return '';
    if (!selectionOwner.contains(selected.anchorNode) || !selectionOwner.contains(selected.focusNode)) return null;
    for (var i = 0; i < selected.rangeCount; i++) {
      var range = selected.getRangeAt(i);
      if (!selectionOwner.contains(range.startContainer) || !selectionOwner.contains(range.endContainer)) return null;
    }
    return selected.toString();
  }
  function copyText(text) {
    if(!enabled)return Promise.reject(new Error('助手已暂停，请先启用。'));
    if (typeof text !== 'string' || !text.length) return Promise.reject(new Error('请先选中需要复制的文字。'));
    if (text.length > 200000) return Promise.reject(new Error('所选文字过长，请缩小复制范围。'));
    var writing = copyQueue.then(async function () {
      var response = await fetch('/api/clipboard/write', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Review-Token': token }, body: JSON.stringify({ text: text }), signal: AbortSignal.timeout(6000) });
      var result = await response.json();
      if (!response.ok || result.ok !== true) throw new Error(result.error && result.error.message || '本次复制未成功，请重试或使用右键复制。');
      return true;
    });
    copyQueue = writing.catch(function () {});
    return writing;
  }
  function copySelected(text, source, supplied) {
    if (!text) return;
    // One shortcut can produce both a key event and a DOM copy event.
    if (lastCopy && lastCopy.text === text && !lastCopy.sources[source] && Date.now() - lastCopy.time < 400) {
      lastCopy.sources[source] = true; lastCopy.supplied = lastCopy.supplied || supplied; return lastCopy.promise;
    }
    var action = { text: text, time: Date.now(), sources: {}, supplied: supplied }; action.sources[source] = true; lastCopy = action;
    action.promise = copyText(text).then(function () { if (lastCopy === action) report('所选文字已复制。'); }, function (error) { if (lastCopy === action) report(action.supplied ? '所选文字已复制。' : error.message, !action.supplied); });
    return action.promise;
  }

  document.addEventListener('mousedown', function (event) {
    if (textField(event.target)) focus(event.target);
    else if (!event.target.closest('.input-edit-tools')) {
      var root = copyRoot(event.target);
      if (root && !event.target.closest('button,input,textarea,select,summary')) focusSelection(root);
      else release();
    }
  }, true);
  document.addEventListener('focusin', function (event) {
    if (enabled&&textField(event.target)) { owner = event.target; selectionOwner = null; }
    else if (!selectionFocused()) release();
  }, true);
  document.addEventListener('focusout', function () {
    setTimeout(function () { if (!textField(document.activeElement) && !selectionFocused() && !document.activeElement?.closest('.input-edit-tools')) release(); }, 0);
  }, true);
  window.addEventListener('blur', release);
  document.addEventListener('keydown', function (event) {
    if(!enabled)return;
    var field = event.target;
    if (event.isComposing || !(event.metaKey || event.ctrlKey) || event.altKey) return;
    var key = String(event.key || '').toLowerCase();
    if (key === 'c') {
      if (event.shiftKey) return;
      var text = copySelection();
      if (text !== null) { stop(event); copySelected(text, 'key'); }
      return;
    }
    if (!textField(field)) return;
    if (!/^[acvxzy]$/.test(key)) return;
    // Only the actual input receives these actions; buttons and document text do not.
    event.stopPropagation();
    if (key === 'a') { stop(event); selectAll(field); }
    else if (key === 'v') { stop(event); if (!field.readOnly) paste(field); }
    // X/Z/Y keep the browser's native editing behavior inside the focused field.
  }, true);
  document.addEventListener('copy', function (event) {
    var text = copySelection();
    if (text === null) return;
    // Preserve the working context-menu copy path when the host supplies clipboardData.
    var supplied = false;
    if (text && event.clipboardData) { try { event.clipboardData.setData('text/plain', text); supplied = true; } catch (_) {} }
    stop(event);
    copySelected(text, 'copy', supplied);
  }, true);
  document.addEventListener('paste', function (event) {
    if(!enabled)return;
    if (!textField(event.target)) return;
    stop(event);
    if (!event.target.readOnly) paste(event.target, event.clipboardData ? event.clipboardData.getData('text/plain') : undefined);
  }, true);

  document.querySelectorAll('textarea,input[type="text"],input[type="url"],input:not([type])').forEach(function (field) {
    if (field.readOnly || field.hidden) return;
    var tools = document.createElement('div'); tools.className = 'input-edit-tools';
    [['粘贴到此框', function () { return paste(field); }], ['全选此框', function () { selectAll(field); }]].forEach(function (action) {
      var button = document.createElement('button'); button.type = 'button'; button.className = 'text-button'; button.textContent = action[0];
      button.onmousedown = function (event) { event.preventDefault(); focus(field); };
      button.onclick = action[1]; tools.appendChild(button);
    });
    field.parentNode.insertBefore(tools, field);
  });

  // DOM events belong only to this page. Never subscribe to the WPS document
  // event bus: those callbacks can run on every native focus/edit operation.
  window.ManuscriptInputs = { paste: paste, selectAll: selectAll, copyText: copyText, release: release,
    setEnabled: function(value) { enabled = value === true; if (!enabled) release(); }
  };
})();
