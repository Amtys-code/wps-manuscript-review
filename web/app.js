(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var demo = window.REVIEW_DEMO === true || new URLSearchParams(location.search).get('demo') === '1';
  var fragment = new URLSearchParams(location.hash.slice(1));
  var storage = {
    read: function (key, fallback) { try { return sessionStorage.getItem(key) || fallback; } catch (_) { return fallback; } },
    write: function (key, value) { try { sessionStorage.setItem(key, value); } catch (_) {} },
  };
  var token = fragment.get('token') || storage.read('review-bridge', '');
  var hostId = fragment.get('host') || storage.read('review-host', '');
  if (token) storage.write('review-bridge', token);
  if (hostId) storage.write('review-host', hostId);
  if (location.hash && /^https?:$/.test(location.protocol)) { try { history.replaceState(null, '', location.pathname + location.search); } catch (_) {} }
  var state = { status: 'disconnected', sharing: false, profiles: [], identity: null };
  var source = { documentName: '', documentKey: '', surrounding: '' };
  var turns = [], models = [], activeController = null, loadingModels = false, lastStateKey = '', lastErrorKey = '', lastProfile = null;
  var demoConnected = false, sourceRevision = 0, sourceEditedAt = 0, questionRevision = 0;
  var power=null,lastStreamPaint=0;
  var savedRules = '';
  var threadId = '', threadTitle = '', baseMessages = [], importedContext = '', contextTurns = 0;
  var historyTimer = null, archiveTail = Promise.resolve(), stateLoading = false, hadSessionDraft = false, importCandidates = [];
  function dialogOpen(id) { var element = $(id); if (element.open) return; if (typeof element.showModal === 'function') element.showModal(); else element.setAttribute('open', ''); }
  function dialogClose(id) { var element = $(id); if (typeof element.close === 'function') element.close(); else element.removeAttribute('open'); }
  function makeThreadId() { return 'review_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2); }
  function snapshotThread() { return { id: threadId || (threadId = makeThreadId()), title: threadTitle || turns[0] && turns[0].question.slice(0, 36) || '未命名对话', state: { turns: turns, baseMessages: baseMessages, importedContext: importedContext, contextTurns: contextTurns, source: source, sourceText: $('sourceText').value, question: $('questionText').value, model: $('modelSelect').value, reasoningEffort: $('effortSelect').value, rules: savedRules } }; }
  function hasDraft() { return !!(turns.length || baseMessages.length || importedContext || $('sourceText').value || $('questionText').value); }
  function persistCurrent() {
    clearTimeout(historyTimer);
    if (!hasDraft()) return Promise.resolve();
    var thread = JSON.parse(JSON.stringify(snapshotThread()));
    $('historySaveStatus').textContent = '正在保存…';
    var task = archiveTail.catch(function () {}).then(async function () {
      if (demo) { var records = JSON.parse(localStorage.getItem('review-demo-history') || '{}'); records[thread.id] = thread; localStorage.setItem('review-demo-history', JSON.stringify(records)); }
      else await api('/api/history/save', { thread: thread });
      try { localStorage.setItem('review-last-thread', thread.id); } catch (_) {}
      $('historySaveStatus').textContent = '已保存到本机';
    });
    archiveTail = task;
    task.catch(function (error) { $('historySaveStatus').textContent = '未保存：' + error.message; });
    return task;
  }
  var presets = {
    logic: '请检查这段论述的前提、因果关系和推理衔接，指出具体的逻辑跳步，并说明应该补充什么。',
    clarity: '请站在第一次阅读的读者角度，找出这段可能引起疑惑或多种理解的地方，具体说明缺少的前提、定义或解释。',
    terms: '请解释这段中的关键概念，检查概念是否混用，并指出哪些概念需要先向读者说明。',
    rewrite: '请在保留原意的基础上改写这段，交代必要前提，消除歧义，让读者能够顺畅理解。先简要指出主要问题，再给出完整改写。',
  };

  function notify(message, error) { $('notice').textContent = message || ''; $('notice').classList.toggle('error', !!error); }
  function save() {
    storage.write('review-thread', JSON.stringify(snapshotThread()));
    clearTimeout(historyTimer);
    historyTimer = setTimeout(function () { persistCurrent().catch(function () {}); }, 600);
  }
  function restore() {
    try {
      var previous = JSON.parse(storage.read('review-thread', '{}'));
      if (previous.state) { hadSessionDraft = true; threadId = previous.id; threadTitle = previous.title; previous = previous.state; }
      if (Array.isArray(previous.turns)) turns = previous.turns.filter(function (t) { return t && typeof t.question === 'string' && typeof t.prompt === 'string' && typeof t.answer === 'string'; });
      if (previous.source) source = previous.source;
      baseMessages = previous.baseMessages || []; importedContext = previous.importedContext || ''; contextTurns = previous.contextTurns || 0;
      if (previous.model) storage.write('review-model', previous.model);
      if (previous.model) storage.write('review-effort-' + previous.model, previous.reasoningEffort || '');
      $('sourceText').value = previous.sourceText || '';
      $('questionText').value = previous.question || '';
      turns.forEach(function (turn) { if (!turn.complete && !turn.error) turn.error = '此前的生成尚未完成，不会作为后续对话依据。'; });
    } catch (_) {}
    try { savedRules = localStorage.getItem('review-rules') || ''; } catch (_) {}
    $('rulesText').value = savedRules;
    $('contextSelect').value = String(contextTurns);
  }
  function escapeHTML(text) { return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  function renderText(element, text) { element.innerHTML = escapeHTML(text).replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>').replace(/`([^`\n]+)`/g, '<code>$1</code>'); }
  function scrollEnd() { $('conversation').scrollTop = $('conversation').scrollHeight; }
  function renderMessages() {
    $('messages').textContent = '';
    $('emptyState').hidden = turns.length > 0 || baseMessages.length > 0 || !!importedContext;
    $('threadTitle').textContent = threadTitle || '审阅对话';
    $('importedDetails').hidden = !baseMessages.length && !importedContext;
    $('importedLabel').textContent = '已导入的旧对话' + (baseMessages.length ? ' · ' + baseMessages.length + ' 条消息' : ' · 历史背景');
    $('importedPreview').textContent = importedContext || baseMessages.map(function (m) { return (m.role === 'user' ? '你：' : '助手：') + '\n' + m.content; }).join('\n\n');
    turns.forEach(function (turn) {
      var user = document.createElement('article'); user.className = 'message user';
      var userMeta = document.createElement('div'); userMeta.className = 'message-meta'; userMeta.textContent = '你' + (turn.sourceLength ? ' · 带入原文 ' + turn.sourceLength + ' 字' : '');
      var userBody = document.createElement('div'); userBody.className = 'message-body'; userBody.textContent = turn.question;
      user.append(userMeta, userBody); $('messages').append(user);
      var answer = document.createElement('article'); answer.className = 'message assistant';
      var meta = document.createElement('div'); meta.className = 'message-meta'; meta.textContent = demo ? '审阅助手 · 演示示例' : '审阅助手';
      if (turn.answer) {
        var copy = document.createElement('button'); copy.type = 'button'; copy.className = 'text-button'; copy.textContent = '复制回答';
        copy.onclick = function () { copyText(turn.answer); }; meta.append(copy);
      }
      var body = document.createElement('div'); body.className = 'message-body';
      if (turn.answer) renderText(body, turn.answer);
      else { body.textContent = turn.error ? '' : '正在思考…'; body.className += ' thinking'; }
      answer.append(meta, body);
      if (turn.error) { var partial = document.createElement('div'); partial.className = 'incomplete'; partial.textContent = turn.error; answer.append(partial); }
      $('messages').append(answer);
    });
  }
  function sourceStatus() {
    var count = $('sourceText').value.length;
    $('sourceCount').textContent = count ? count.toLocaleString() + ' 字' : '未带入';
    $('sourceInfo').textContent = source.documentName ? source.documentName + (source.surrounding ? ' · 已带入附近上下文' : ' · 已带入选段') : count ? '手动粘贴的原文' : '只带入你选择的材料。';
    $('surroundingDetails').hidden = !source.surrounding;
    $('surroundingText').textContent = source.surrounding || '';
  }
  function busy(value) {
    $('sendButton').hidden = value; $('stopButton').hidden = !value;
    ['newChatButton', 'readSelectionButton', 'profileSelect', 'reconnectButton', 'addAccountButton', 'logoutButton', 'historyButton', 'importButton', 'contextSelect'].forEach(function (id) { $(id).disabled = value; });
    $('modelSelect').disabled = value || !state.sharing || !models.length;
    $('effortSelect').disabled = value || !state.sharing || $('effortSelect').options.length <= 1;
    if(power&&!power.enabled()){$('sendButton').disabled=true;$('readSelectionButton').disabled=true;}
  }
  async function api(path, payload) {
    if (demo) return demoAPI(path, payload);
    if (!token) throw new Error('请在 WPS 中打开“书稿审阅”侧栏。这里也可以查看界面演示。');
    var options = { headers: { 'X-Review-Token': token }, cache: 'no-store' };
    if (payload !== undefined) { options.method = 'POST'; options.headers['Content-Type'] = 'application/json'; options.body = JSON.stringify(payload); }
    var response, result, controller = new AbortController(), timer = setTimeout(function () { controller.abort(); }, 8000);
    options.signal = controller.signal;
    try { response = await fetch(path, options); result = await response.json(); } catch (_) { throw new Error('本地助手未响应，请点“刷新连接状态”重试；仍未连接时运行“启动助手.command”。'); }
    finally { clearTimeout(timer); }
    if (!response.ok) throw new Error(result.error && result.error.message || '操作未完成，请稍后重试。');
    return result;
  }
  async function demoAPI(path) {
    if (path === '/api/state') return { status: demoConnected ? 'connected' : 'disconnected', sharing: demoConnected, profileId: demoConnected ? 'demo' : null, profiles: demoConnected ? [{ id: 'demo', label: '演示连接', identity: { name: '演示账户' } }] : [], identity: demoConnected ? { name: '演示账户' } : null, welcomeSeen: true };
    if (path.indexOf('/api/models') === 0) return { models: [{ slug: 'demo-example', displayName: '示例模型 · 仅演示', reasoningEfforts: ['low', 'medium', 'high'] }] };
    if (path === '/api/auth/start') { demoConnected = true; return { started: true }; }
    if (path === '/api/auth/logout') { demoConnected = false; return {}; }
    return {};
  }
  function showState() {
    var connecting = state.status === 'connecting';
    var stages = { preparing: '正在准备登录…', awaiting_browser: '等待浏览器授权…', saving_registration: '正在保存授权登记，请留意系统钥匙串提示…', exchanging_code: '已收到回调，正在兑换授权…', validating_identity: '正在校验账号身份…', saving_credentials: '正在保存登录信息，请留意系统钥匙串提示…' };
    $('connectCard').hidden = state.sharing && !connecting;
    $('modelBar').hidden = false;
    $('connectionStatus').textContent = connecting ? stages[state.stage] || '正在连接…' : state.sharing ? '已连接 · ' + (state.identity && (state.identity.email || state.identity.name) || 'ChatGPT') : state.status === 'connected' ? '已登录，会员额度未启用' : '尚未连接';
    $('connectionError').hidden = !state.error;
    $('connectionError').textContent = state.error ? state.error.message + '（' + state.error.code + '）' : '';
    $('signInButton').disabled = connecting;
    $('signInButton').textContent = connecting ? '正在等待浏览器授权…' : 'Continue with ChatGPT';
    $('cancelLoginButton').hidden = !connecting;
    $('loginStatus').textContent = connecting ? stages[state.stage] || '正在连接…' : state.error ? '连接没有完成，具体原因见上方提示。' : state.status === 'connected' ? '已登录，但尚未授权使用会员额度。可在“管理用量”中开启后重新连接。' : '首次使用需授权本助手使用会员额度。';
    $('planLabel').textContent = state.sharing ? 'Using ChatGPT plan · 使用会员额度' : '连接后使用会员额度';
    if (!state.sharing) { models = []; $('modelSelect').innerHTML = '<option value="">连接成功后加载模型</option>'; $('modelStatus').textContent = '连接后可选择账号可用的模型和受支持的思考强度。'; updateEfforts(); }
    busy(!!activeController);
    $('accountInfo').textContent = state.identity ? (state.identity.email || state.identity.name || '已连接的账号') + (state.sharing ? ' · 使用会员额度' : ' · 未授权会员额度') : '尚未连接';
    $('profileSelect').textContent = '';
    (state.profiles.length ? state.profiles : [{ id: '', label: '尚无连接' }]).forEach(function (profile) {
      var option = document.createElement('option'); option.value = profile.id; option.textContent = profile.label + (profile.identity && profile.identity.email ? ' · ' + profile.identity.email : '') + (profile.pending ? ' · 尚未完成' : ''); $('profileSelect').append(option);
    });
    $('profileSelect').value = state.profileId || '';
    if (state.sharing && !state.welcomeSeen) dialogOpen('welcomeDialog');
  }
  async function refreshState() {
    if(power&&!power.enabled())return;
    if (stateLoading) return;
    stateLoading = true;
    try {
      var next = await api('/api/state');
      if(power&&!power.enabled())return;
      var changed = next.profileId !== lastProfile;
      if (lastProfile && changed) { await persistCurrent(); resetThread(); notify('已切换账号，原对话已保存在本机。'); }
      lastProfile = next.profileId;
      state = next;
      $('connectionError').hidden = !state.error;
      $('connectionError').textContent = state.error ? state.error.message + '（' + state.error.code + '）' : '';
      var key = JSON.stringify([state.status, state.stage, state.error, state.sharing, state.profileId, state.profiles, state.welcomeSeen]);
      if (key !== lastStateKey) { showState(); lastStateKey = key; if (state.sharing) await refreshModels(); }
      if (state.error && JSON.stringify(state.error) !== lastErrorKey) { lastErrorKey = JSON.stringify(state.error); notify(state.error.message, true); }
    } catch (error) { $('connectionError').hidden = false; $('connectionError').textContent = error.message; }
    finally { stateLoading = false; }
  }
  function updateEfforts(preferred) {
    var model = models.filter(function (m) { return m.slug === $('modelSelect').value; })[0];
    var efforts = model && model.reasoningEfforts || [], prior = preferred === undefined ? $('effortSelect').value || storage.read('review-effort-' + $('modelSelect').value, '') : preferred;
    $('effortSelect').innerHTML = '<option value="">模型默认</option>';
    var labels = { none: '不额外思考', minimal: '最少', low: '低', medium: '中', high: '高', xhigh: '很高', max: '最高' };
    efforts.forEach(function (effort) { var option = document.createElement('option'); option.value = effort; option.textContent = (labels[effort] || effort) + ' · ' + effort; $('effortSelect').append(option); });
    $('effortSelect').value = efforts.indexOf(prior) >= 0 ? prior : '';
    $('effortSelect').disabled = !!activeController || !state.sharing || !efforts.length;
    if (model) $('modelStatus').textContent = efforts.length ? '思考强度已接入请求参数；较高强度通常需要更长时间。' : '这个模型未提供已确认的可调强度，使用模型默认设置。';
  }
  async function refreshModels(force) {
    if (loadingModels || !state.sharing) return;
    loadingModels = true; $('refreshModelsButton').disabled = true;
    try {
      var prior = $('modelSelect').value || storage.read('review-model', '');
      models = (await api('/api/models' + (force ? '?refresh=1' : ''))).models;
      $('modelSelect').textContent = '';
      models.forEach(function (model) { var option = document.createElement('option'); option.value = model.slug; option.textContent = model.displayName; $('modelSelect').append(option); });
      if (models.some(function (model) { return model.slug === prior; })) $('modelSelect').value = prior;
      $('modelSelect').disabled = !!activeController || !models.length;
      updateEfforts();
      if (!models.length) notify('这个账号没有返回可用模型，请查看用量与授权设置。', true);
    } catch (error) { $('modelStatus').textContent = '模型加载失败：' + error.message; notify(error.message, true); }
    finally { loadingModels = false; $('refreshModelsButton').disabled = false; }
  }
  async function signIn(newProfile) {
    dialogClose('settingsDialog'); notify('正在打开系统浏览器…');
    try { await api('/api/auth/start', { newProfile: !!newProfile, profileId: newProfile ? undefined : state.profileId || undefined }); if(power)await power.refresh();else await refreshState(); if (!state.error) notify(demo ? '已进入演示状态，不会使用真实会员额度。' : state.sharing ? 'ChatGPT 已连接。' : '浏览器授权完成后，侧栏会自动更新；也可点上方“刷新连接状态”。'); }
    catch (error) { notify(error.message, true); }
  }
  async function applySelection(selected, fromRibbon) {
    var revision = ++sourceRevision;
    if (source.documentKey && selected.documentKey && selected.documentKey !== source.documentKey && hasDraft()) {
      await persistCurrent(); if (revision !== sourceRevision) return;
      resetThread();
    }
    source = selected; $('sourceText').value = selected.text; sourceStatus(); save();
    notify(selected.warning === 'context_unavailable' ? '选段已带入；附近上下文暂时无法读取，本次仅带入选段。' : fromRibbon ? '已从顶部功能区带入选段，未读取附近上下文。' : '已带入选段，输入问题即可。');
  }
  var selections = window.ManuscriptSelection.create({ hostId: hostId, isEnabled:function(){return !power||power.enabled();}, api: api, getEditedAt: function () { return sourceEditedAt; }, onStale: function () { notify('原文框已编辑，本次未覆盖；请重新读取。', true); }, onCapture: async function (selected) {
    if (activeController) { notify('回答生成中，完成后请重新读取选段。'); return; }
    try { await applySelection(selected, true); } catch (error) { notify('选段未带入：' + error.message, true); }
  } });
  async function readSelection() {
    if(power&&!power.enabled()){notify('助手已暂停，请先启用。');return;}
    var revision = ++sourceRevision;
    $('readSelectionButton').disabled = true; notify('正在读取选中段落…');
    try {
      var selected;
      if (demo) selected = { documentName: '示例书稿.docx', documentKey: 'demo', text: '企业可以记录对象的每一次状态变化，并关联相应的业务依据。使用者因此能够了解当前状态是怎样形成的。', surrounding: $('includeContext').checked ? '本节讨论支持对象、事件及其关联记录的信息系统。企业可以记录对象的每一次状态变化，并关联相应的业务依据。使用者因此能够了解当前状态是怎样形成的。' : '' };
      else selected = await selections.read($('includeContext').checked);
      if (revision !== sourceRevision) { notify('原文框已发生变化，本次未覆盖；请重新读取。', true); return; }
      await applySelection(selected, false);
    } catch (error) {
      if (revision !== sourceRevision) return;
      notify(/^(empty_selection|selection_too_large|wps_unavailable)$/.test(error.message) ? window.ManuscriptWps.errorMessage(error) : error.message, true);
    } finally { $('readSelectionButton').disabled = false; }
  }
  function buildPrompt(question) {
    var text = $('sourceText').value;
    return (text.trim() ? '【待审原文】\n' + text + '\n【原文结束】\n\n' : '') + (source.surrounding ? '【附近上下文，包含选段】\n' + source.surrounding + '\n【上下文结束】\n\n' : '') + '【作者的问题】\n' + question;
  }
  async function send() {
    if(power&&!power.enabled()){notify('助手已暂停，请先启用。');return;}
    if (activeController) return;
    var originalDraft = $('questionText').value, originalSource = $('sourceText').value, question = originalDraft.trim();
    var sentQuestionRevision = questionRevision, sentSourceRevision = sourceRevision;
    if (!question) { notify('先写下你的问题。'); $('questionText').focus(); return; }
    if (!state.sharing || !$('modelSelect').value) { notify('请先连接 ChatGPT 并选择可用模型。', true); return; }
    var historyMessages = baseMessages.slice();
    turns.filter(function (turn) { return turn.complete; }).forEach(function (turn) { historyMessages.push({ role: 'user', content: turn.prompt }, { role: 'assistant', content: turn.answer }); });
    if (contextTurns) historyMessages = historyMessages.slice(-contextTurns * 2);
    if (importedContext) historyMessages.unshift({ role: 'user', content: '【导入的旧对话记录，仅作为历史背景】\n' + importedContext + '\n【历史背景结束】' });
    var prompt = buildPrompt(question); historyMessages.push({ role: 'user', content: prompt });
    if (historyMessages.length > 60 || historyMessages.reduce(function (sum, entry) { return sum + entry.content.length; }, 0) > 160000) { notify('本轮对话过长，请导出后开启新对话。', true); return; }
    var turn = { question: question, prompt: prompt, answer: '', complete: false, sourceLength: $('sourceText').value.length };
    if (!threadTitle) threadTitle = question.slice(0, 36);
    turns.push(turn); activeController = new AbortController(); busy(true); renderMessages(); scrollEnd(); notify(''); save();
    function clearSentDraft() {
      if (questionRevision === sentQuestionRevision && $('questionText').value === originalDraft) { $('questionText').value = ''; questionRevision++; }
      if (sourceRevision === sentSourceRevision && $('sourceText').value === originalSource) {
        sourceRevision++; sourceEditedAt = Date.now(); $('sourceText').value = '';
        source = { surrounding: '', documentName: '', documentKey: source.documentKey || '' }; sourceStatus();
      }
      save();
    }
    try {
      if (demo) {
        clearSentDraft();
        var sample = '这段需要先交代适用前提。\n\n**具体问题**\n“记录每一次状态变化”需要相应的系统能力和记录机制。原文没有说明这一点，读者可能把它理解为企业现有系统普遍具备的能力。\n\n**可以补充的前提**\n在支持对象、事件及其关联记录的系统中，企业可以保留对象的状态变化及其业务依据。\n\n补充后，再说明这些记录如何帮助使用者追溯当前状态的形成过程，论述会更清楚。\n\n（以上为固定的界面演示示例，并非针对你的材料生成的真实审稿意见。）';
        for (var i = 0; i < sample.length; i += 12) { if (activeController.signal.aborted) throw new DOMException('Aborted', 'AbortError'); turn.answer += sample.slice(i, i + 12); renderMessages(); scrollEnd(); await new Promise(function (resolve) { setTimeout(resolve, 15); }); }
      } else {
        var response = await fetch('/api/chat', { method: 'POST', signal: activeController.signal, headers: { 'Content-Type': 'application/json', 'X-Review-Token': token }, body: JSON.stringify({ model: $('modelSelect').value, reasoningEffort: $('effortSelect').value, messages: historyMessages, rules: savedRules }) });
        if (!response.ok) { var failure = await response.json(); throw new Error(failure.error && failure.error.message || '请求未完成，请稍后再试。'); }
        if (!response.body) throw new Error('当前 WPS 的网页组件不支持流式读取，请更新 WPS 后重试。');
        clearSentDraft();
        var reader = response.body.getReader(), decoder = new TextDecoder(), buffer = '', done = false;
        function consume(line) {
          if (!line.trim()) return;
          var event = JSON.parse(line);
          if (event.type === 'delta') turn.answer += event.delta;
          if (event.type === 'done') done = true;
          if (event.type === 'error') throw new Error(event.message);
        }
        while (true) {
          var part = await reader.read();
          if (part.done) break;
          buffer += decoder.decode(part.value, { stream: true });
          var lines = buffer.split('\n'); buffer = lines.pop(); lines.forEach(consume);
          if((!power||power.visible())&&Date.now()-lastStreamPaint>=500){
            var answerBody=$('messages').lastElementChild?.querySelector('.message-body');
            var follow=$('conversation').scrollHeight-$('conversation').scrollTop-$('conversation').clientHeight<90;
            if(answerBody)renderText(answerBody,turn.answer);lastStreamPaint=Date.now();if(follow)scrollEnd();
          }
        }
        buffer += decoder.decode(); if (buffer.trim()) consume(buffer);
        if (!done) throw new Error('连接中断，回答尚未完成。你可以重新提问。');
      }
      turn.complete = true; notify(demo ? '演示回答已完成。' : '回答已完成，可以继续追问。');
    } catch (error) {
      turn.error = error.name === 'AbortError' ? '已停止。未完成的回答不会作为后续对话依据。' : error.message || '连接中断，请检查网络后重试。'; notify(turn.error, true);
    } finally { if (activeController) activeController.abort(); activeController = null; busy(false);if(!power||power.visible()){renderMessages();scrollEnd();}save();if(power&&!power.enabled()){$('sendButton').disabled=true;$('readSelectionButton').disabled=true;} }
  }
  async function copyText(text) {
    try {
      if (window.ManuscriptInputs) await window.ManuscriptInputs.copyText(text);
      else if (navigator.clipboard && window.isSecureContext) await navigator.clipboard.writeText(text);
      else { var area = document.createElement('textarea'); area.value = text; area.style.position = 'fixed'; area.style.left = '-9999px'; document.body.append(area); area.select(); var copied = document.execCommand('copy'); area.remove(); if (!copied) throw new Error(); }
      notify('回答已复制。');
    } catch (error) { notify(error.message || '本次复制未成功，请使用右键复制。', true); }
  }
  function resetThread() { threadId = makeThreadId(); threadTitle = ''; turns = []; baseMessages = []; importedContext = ''; contextTurns = 0; $('contextSelect').value = '0'; $('questionText').value = ''; renderMessages(); save(); }
  async function newChat() { if (activeController) return; try { await persistCurrent(); resetThread(); notify('已开启新对话，旧对话可在“历史对话”中继续。'); } catch (error) { notify('旧对话尚未保存：' + error.message, true); } }
  function applyThread(thread) {
    var previous = thread.state;
    threadId = thread.id; threadTitle = thread.title; turns = previous.turns || []; baseMessages = previous.baseMessages || []; importedContext = previous.importedContext || ''; contextTurns = previous.contextTurns || 0;
    source = previous.source || { surrounding: '', documentName: '', documentKey: '' };
    $('sourceText').value = previous.sourceText || ''; $('questionText').value = previous.question || ''; $('contextSelect').value = String(contextTurns);
    if (typeof previous.rules === 'string') { savedRules = previous.rules; $('rulesText').value = savedRules; }
    if (previous.model) {
      storage.write('review-model', previous.model); storage.write('review-effort-' + previous.model, previous.reasoningEffort || '');
      if (models.some(function (m) { return m.slug === previous.model; })) { $('modelSelect').value = previous.model; updateEfforts(previous.reasoningEffort || ''); }
    }
    turns.forEach(function (turn) { if (!turn.complete && !turn.error) turn.error = '此前的生成未完成，不作为后续对话依据。'; });
    sourceStatus(); renderMessages(); save();
  }
  async function listHistory() {
    var threads = demo ? Object.values(JSON.parse(localStorage.getItem('review-demo-history') || '{}')) : (await api('/api/history')).threads;
    $('historySelect').textContent = '';
    threads.forEach(function (thread) { var option = document.createElement('option'); option.value = thread.id; option.textContent = thread.title + (thread.updatedAt ? ' · ' + new Date(thread.updatedAt).toLocaleString() : ''); $('historySelect').append(option); });
    if (threads.some(function (t) { return t.id === threadId; })) $('historySelect').value = threadId;
    else if (threads.length) $('historySelect').selectedIndex = 0;
    $('openHistoryButton').disabled = !threads.length; $('deleteHistoryButton').disabled = !threads.length;
  }
  async function showHistory() { try { await persistCurrent(); await listHistory(); dialogOpen('historyDialog'); } catch (error) { notify(error.message, true); } }
  async function openHistory() {
    var id = $('historySelect').value; if (!id) return;
    try { await persistCurrent(); var thread = demo ? JSON.parse(localStorage.getItem('review-demo-history') || '{}')[id] : (await api('/api/history/thread?id=' + encodeURIComponent(id))).thread; applyThread(thread); dialogClose('historyDialog'); notify('已打开历史对话，新的问题会带入所选范围的旧消息。'); }
    catch (error) { notify(error.message, true); }
  }
  async function restoreHistory() {
    try {
      var id = localStorage.getItem('review-last-thread');
      if (hadSessionDraft || hasDraft() || !id) return;
      var thread = demo ? JSON.parse(localStorage.getItem('review-demo-history') || '{}')[id] : (await api('/api/history/thread?id=' + encodeURIComponent(id))).thread;
      if (thread && !hasDraft()) applyThread(thread);
    } catch (error) { $('historySaveStatus').textContent = '历史记录暂未恢复，可点“历史对话”重试。'; }
  }
  async function deleteHistory() {
    var id = $('historySelect').value; if (!id || !window.confirm('确定删除所选对话？建议先导出需要保留的记录。')) return;
    try {
      if (demo) { var records = JSON.parse(localStorage.getItem('review-demo-history') || '{}'); delete records[id]; localStorage.setItem('review-demo-history', JSON.stringify(records)); }
      else await api('/api/history/delete', { id: id });
      if (id === threadId) { clearTimeout(historyTimer); source = { surrounding: '', documentName: '', documentKey: '' }; $('sourceText').value = ''; resetThread(); }
      await listHistory();
    } catch (error) { notify(error.message, true); }
  }
  function selectedImportMessages() {
    if (!importCandidates.length) return [];
    var messages = window.ReviewHistory.messagesFrom(importCandidates[Number($('importConversationSelect').value) || 0]);
    var scope = Number($('importScope').value); return scope ? messages.slice(-scope) : messages;
  }
  function previewImport() {
    $('importError').hidden = true;
    try { var messages = selectedImportMessages(); $('importInfo').textContent = messages.length ? '将导入所选范围的 ' + messages.length + ' 条文本消息，共 ' + messages.reduce(function (sum, m) { return sum + m.content.length; }, 0).toLocaleString() + ' 字。' : ''; }
    catch (error) { $('importError').hidden = false; $('importError').textContent = error.message; }
  }
  async function readImportFile() {
    var file = $('importFile').files[0]; if (!file) return;
    try {
      if (file.size > 50_000_000) throw new Error('文件超过50MB，请提取需要的对话，或粘贴所需内容。');
      var text = await new Promise(function (resolve, reject) { var reader = new FileReader(); reader.onload = function () { resolve(reader.result); }; reader.onerror = function () { reject(new Error('文件读取失败，请重试。')); }; reader.readAsText(file); });
      importCandidates = window.ReviewHistory.candidates(text); $('importText').value = ''; $('importConversationSelect').textContent = '';
      importCandidates.forEach(function (item, index) { var option = document.createElement('option'); option.value = String(index); option.textContent = String(item.title || '对话 ' + (index + 1)); $('importConversationSelect').append(option); });
      $('importConversationSelect').disabled = false; $('importName').value = String(importCandidates[0].title || '导入的旧对话').slice(0, 80); previewImport();
    } catch (error) { importCandidates = []; $('importConversationSelect').disabled = true; $('importError').hidden = false; $('importError').textContent = error.message; }
  }
  async function confirmImport() {
    $('confirmImportButton').disabled = true;
    try {
      var messages = selectedImportMessages(), context = $('importText').value.trim();
      if (!messages.length && !context) throw new Error('请先选择对话文件，或粘贴旧对话。');
      if (messages.length > 55 || messages.reduce(function (sum, m) { return sum + m.content.length; }, 0) > 140000) throw new Error('这份旧对话过长，请选择最近20或40条消息，或粘贴所需部分。原文件不会被修改。');
      await persistCurrent(); resetThread();
      baseMessages = messages; importedContext = context; threadTitle = $('importName').value.trim() || '导入的旧对话';
      source = { surrounding: '', documentName: '', documentKey: '' }; $('sourceText').value = ''; sourceStatus(); renderMessages(); save();
      await persistCurrent(); dialogClose('importDialog'); notify('旧对话已导入并保存。输入新问题，即可基于这些内容继续讨论。');
    } catch (error) { $('importError').hidden = false; $('importError').textContent = error.message; }
    finally { $('confirmImportButton').disabled = false; }
  }
  function exportJSON() {
    var messages = baseMessages.slice();
    if (importedContext) messages.unshift({ role: 'user', content: '【导入的历史背景】\n' + importedContext });
    turns.filter(function (t) { return t.complete; }).forEach(function (t) { messages.push({ role: 'user', content: t.prompt }, { role: 'assistant', content: t.answer }); });
    var value = { type: 'wps-review-conversation', version: 1, title: threadTitle || '书稿审阅对话', messages: messages };
    var url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: 'application/json;charset=utf-8' }));
    var link = document.createElement('a'); link.href = url; link.download = '审稿对话-' + new Date().toISOString().slice(0, 10) + '.json'; link.click(); setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }
  function exportChat() {
    if (!turns.length && !baseMessages.length && !importedContext) { notify('还没有可导出的对话。'); return; }
    var old = importedContext || baseMessages.map(function (m) { return (m.role === 'user' ? '你：' : '助手：') + '\n' + m.content; }).join('\n\n');
    var content = '书稿审阅对话\n' + (demo ? '界面演示，非真实模型回答\n' : '') + new Date().toLocaleString() + '\n\n' + (old ? '导入的旧对话\n' + old + '\n\n' : '') + turns.map(function (turn) { return '作者提问与材料\n' + turn.prompt + '\n\n审阅助手' + (turn.complete ? '' : '（未完成）') + '\n' + turn.answer + (turn.error ? '\n状态：' + turn.error : ''); }).join('\n\n————————————\n\n');
    var url = URL.createObjectURL(new Blob(['\uFEFF' + content], { type: 'text/plain;charset=utf-8' })); var link = document.createElement('a'); link.href = url; link.download = '审稿对话-' + new Date().toISOString().slice(0, 10) + '.txt'; link.click(); setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  $('settingsButton').onclick = function () { $('rulesText').value = savedRules; dialogOpen('settingsDialog'); };
  $('closeSettingsButton').onclick = function () { dialogClose('settingsDialog'); };
  $('refreshStateButton').onclick = async function () { await refreshState(); if (state.sharing) await refreshModels(true); };
  $('signInButton').onclick = function () { signIn(false); };
  $('reconnectButton').onclick = function () { signIn(false); };
  $('addAccountButton').onclick = function () { signIn(true); };
  $('cancelLoginButton').onclick = async function () { try { await api('/api/auth/cancel', {}); await refreshState(); notify('已取消这次登录。'); } catch (error) { notify(error.message, true); } };
  $('logoutButton').onclick = async function () { try { var result = await api('/api/auth/logout', {}); await refreshState(); notify(result.warning || '已退出登录。'); } catch (error) { notify(error.message, true); } };
  $('profileSelect').onchange = async function () { if (!$('profileSelect').value) return; try { await api('/api/auth/select', { profileId: $('profileSelect').value }); await refreshState(); } catch (error) { notify(error.message, true); } };
  $('saveRulesButton').onclick = function () { savedRules = $('rulesText').value; try { localStorage.setItem('review-rules', savedRules); } catch (_) {} dialogClose('settingsDialog'); save(); notify('审阅要求已保存。'); };
  $('acknowledgeButton').onclick = async function () { try { await api('/api/auth/acknowledge', {}); state.welcomeSeen = true; dialogClose('welcomeDialog'); } catch (error) { notify(error.message, true); } };
  $('refreshModelsButton').onclick = function () { refreshModels(true); };
  $('modelSelect').onchange = function () { storage.write('review-model', $('modelSelect').value); updateEfforts(''); save(); };
  $('effortSelect').onchange = function () { storage.write('review-effort-' + $('modelSelect').value, $('effortSelect').value); save(); };
  $('contextSelect').onchange = function () { contextTurns = Number($('contextSelect').value); save(); notify(contextTurns ? '之后发送时，旧消息只带入最近' + contextTurns * 2 + '条；本机完整记录仍保留。' : '之后发送时会带入完整对话，超出长度会提示。'); };
  $('historyButton').onclick = showHistory; $('openHistoryButton').onclick = openHistory; $('deleteHistoryButton').onclick = deleteHistory; $('exportJsonButton').onclick = exportJSON;
  $('closeHistoryButton').onclick = function () { dialogClose('historyDialog'); };
  $('importButton').onclick = function () { $('importError').hidden = true; dialogOpen('importDialog'); };
  $('closeImportButton').onclick = function () { dialogClose('importDialog'); };
  $('importFile').onchange = readImportFile; $('importScope').onchange = previewImport;
  $('importConversationSelect').onchange = function () { $('importName').value = String(importCandidates[Number($('importConversationSelect').value)].title || '导入的旧对话').slice(0, 80); previewImport(); };
  $('importText').oninput = function () { if ($('importText').value.trim()) { importCandidates = []; $('importFile').value = ''; $('importConversationSelect').disabled = true; $('importInfo').textContent = '粘贴内容将作为历史背景带入。'; } };
  $('confirmImportButton').onclick = confirmImport;
  $('readSelectionButton').onclick = readSelection;
  $('clearSourceButton').onclick = function () { sourceRevision++; sourceEditedAt = Date.now(); $('sourceText').value = ''; source = { surrounding: '', documentName: '', documentKey: '' }; sourceStatus(); save(); };
  $('sourceText').oninput = function () { sourceRevision++; sourceEditedAt = Date.now(); source.surrounding = ''; source.documentName = ''; sourceStatus(); save(); };
  $('includeContext').onchange = function () { if (!$('includeContext').checked) { source.surrounding = ''; sourceStatus(); save(); } else notify('请再次点击读取，以带入附近上下文。'); };
  $('questionText').oninput = function () { questionRevision++; save(); };
  $('questionText').onkeydown = function (event) { if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && !event.isComposing) { event.preventDefault(); send(); } };
  document.querySelectorAll('[data-preset]').forEach(function (button) { button.onclick = function () { questionRevision++; $('questionText').value = presets[button.dataset.preset]; $('questionText').focus(); save(); }; });
  $('sendButton').onclick = send;
  $('stopButton').onclick = function () { if (activeController) activeController.abort(); };
  $('newChatButton').onclick = newChat;
  $('exportButton').onclick = exportChat;
  $('demoBanner').hidden = !demo;
  restore(); sourceStatus(); renderMessages();restoreHistory();
  if(demo){window.ManuscriptInputs?.setEnabled(true);refreshState();}
  else power=window.ManuscriptControl.create({token:token,host:hostId,api:api,refresh:refreshState,pollingNeeded:function(){return state.status==='connecting';},onCapture:function(capture){selections.accept(capture);},onChange:function(enabled){if(!enabled){activeController?.abort();activeController=null;clearTimeout(historyTimer);storage.write('review-thread',JSON.stringify(snapshotThread()));$('sendButton').disabled=true;$('readSelectionButton').disabled=true;}else{$('sendButton').disabled=false;$('readSelectionButton').disabled=false;selections.poll();}},onVisibility:function(visible){if(visible)renderMessages();}});
  window.addEventListener('pagehide', function () { persistCurrent().catch(function () {}); });
})();
