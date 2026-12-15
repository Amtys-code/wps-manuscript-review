(function () {
  'use strict';
  function create(options) {
    var lastId = '', lastTime = 0, polling = false, pendingRead = null;
    var storageKey = 'review-last-selection-' + options.hostId;
    try { var prior = JSON.parse(sessionStorage.getItem(storageKey) || 'null'); if (prior) { lastId = prior.id || ''; lastTime = prior.createdAt || 0; } } catch (_) {}
    function read(includeContext) {
      if (pendingRead) return pendingRead;
      if(options.isEnabled&&!options.isEnabled())return Promise.reject(new Error('助手已暂停，请先启用。'));
      // A native selection getter must not run inside the task pane's click
      // dispatch. Finish that event before entering the synchronous WPS bridge.
      pendingRead = new Promise(function(resolve,reject){
        setTimeout(function(){
          try {
            if(options.isEnabled&&!options.isEnabled())throw new Error('助手已暂停，请先启用。');
            resolve(window.ManuscriptWps.readSelection(includeContext));
          } catch (error) {
            reject(error.message === 'wps_unavailable'
              ? new Error('当前侧栏无法直接读取 WPS 选区。请点击顶部“书稿审阅 → 读取选中段落”，或使用“粘贴到此框”。')
              : error);
          }
        },0);
      }).finally(function(){pendingRead=null;});
      return pendingRead;
    }
    function valid(capture) {
      return capture && capture.hostId === options.hostId && /^[a-zA-Z0-9_-]{5,120}$/.test(capture.id || '') && typeof capture.createdAt === 'number' && Math.abs(Date.now() - capture.createdAt) < 60000 && typeof capture.selection?.text === 'string' && capture.selection.text.length <= 60000 && (!capture.selection.surrounding || typeof capture.selection.surrounding === 'string' && capture.selection.surrounding.length <= 70000);
    }
    async function poll() {
      if (polling || !options.hostId) return;
      polling = true;
      try {
        // These are snapshots produced only by an explicit Ribbon click. Polling
        // does not read the live document or the clipboard.
        var capture = (await options.api('/api/selection/captured?host=' + encodeURIComponent(options.hostId) + '&after=' + encodeURIComponent(lastId))).capture;
        await accept(capture);
      } catch (_) { /* An unavailable fallback does not replace the author's draft. */ }
      finally { polling = false; }
    }
    async function accept(capture){
        if(options.isEnabled&&!options.isEnabled())return;
        if (!valid(capture) || capture.id === lastId || capture.createdAt < lastTime) return;
        lastId = capture.id; lastTime = capture.createdAt;
        try { sessionStorage.setItem(storageKey, JSON.stringify({ id: lastId, createdAt: lastTime })); } catch (_) {}
        if (options.getEditedAt && options.getEditedAt() > capture.createdAt) { options.onStale?.(); return; }
        await options.onCapture(capture.selection);
    }
    return { read: read, poll: poll, accept: accept };
  }
  window.ManuscriptSelection = { create: create };
})();
