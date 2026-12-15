(function (root) {
  'use strict';
  function applications() {
    var result = [];
    function add(value) { if (value && result.indexOf(value) < 0) result.push(value); }
    try { add(root.Application); } catch (_) {}
    try { add(root.wps); } catch (_) {}
    if (root.wps) {
      try { if (typeof root.wps.WpsApplication === 'function') add(root.wps.WpsApplication()); } catch (_) {}
      try { add(typeof root.wps.Application === 'function' ? root.wps.Application() : root.wps.Application); } catch (_) {}
    }
    return result;
  }

  function readSelection(includeSurrounding) {
    var candidates = [function(){return root.Application;},function(){return root.wps;},function(){return root.wps&&typeof root.wps.WpsApplication==='function'?root.wps.WpsApplication():null;},function(){return root.wps&&(typeof root.wps.Application==='function'?root.wps.Application():root.wps.Application);}], doc = null, range = null, text = null;
    // Some hosts expose add-in methods on Application and document methods only
    // on WpsApplication(). A truthy Application is not enough to choose a host.
    for (var i = 0; i < candidates.length; i++) {
      try {
        var app=candidates[i]();if(!app)continue;var selection = app.Selection;
        var candidate = selection && (selection.Range || selection);
        var value = candidate && candidate.Text;
        if (typeof value !== 'string') continue;
        range = candidate; text = value;
        try { doc = app.ActiveDocument || null; } catch (_) {}
        break;
      } catch (_) {}
    }
    if (!range) throw new Error('wps_unavailable');
    if (!text.replace(/[\s\r\u0007]/g, '')) throw new Error('empty_selection');
    if (text.length > 60000) throw new Error('selection_too_large');
    var name = '', key = '';
    try { name = String(doc && doc.Name || ''); key = String(doc && (doc.FullName || doc.Name) || ''); } catch (_) {}
    var result = { text: text.replace(/\r\n?/g, '\n').replace(/\u0007/g, ''), documentName: name || '当前文档', documentKey: key, surrounding: '' };
    if (includeSurrounding) {
      try {
        var start = Number(range.Start), end = Number(range.End), docEnd = Number(doc.Content.End);
        if (!isFinite(start) || !isFinite(end) || !isFinite(docEnd) || start < 0 || end < start || docEnd < end) throw new Error('context_unavailable');
        var context = doc.Range(Math.max(0, start - 1200), Math.min(docEnd, end + 1200));
        if (!context || typeof context.Text !== 'string' || context.Text.length > 70000) throw new Error('context_unavailable');
        result.surrounding = context.Text.replace(/\r\n?/g, '\n').replace(/\u0007/g, '');
      } catch (_) { result.warning = 'context_unavailable'; }
    }
    return result;
  }
  function storage() {
    try { if(root.wps?.PluginStorage)return root.wps.PluginStorage; } catch(_){}
    try { if(root.Application?.PluginStorage)return root.Application.PluginStorage; } catch(_){}
    return null;
  }
  function storeCapture(host, capture) {
    try { var ps = storage(); if (!ps) return false; ps.setItem('manuscript-selection-' + host, JSON.stringify(capture)); return true; } catch (_) { return false; }
  }
  function takeCapture(host) {
    try {
      var ps = storage(); if (!ps) return null;
      var key = 'manuscript-selection-' + host, value = ps.getItem(key);
      if (!value) return null;
      var capture = JSON.parse(value);
      if (typeof ps.removeItem === 'function') ps.removeItem(key);
      return capture;
    } catch (_) { return null; }
  }
  function errorMessage(error) {
    var messages = { empty_selection: '请先在 WPS 正文中选中一段文字。', selection_too_large: '所选内容超过 60000 字，请缩小选段。', context_unavailable: '选段已读取，附近上下文暂时无法读取。', wps_unavailable: '当前侧栏未获得文档读取接口。请点 WPS 顶部“书稿审阅 → 读取选中段落”，或使用“粘贴到此框”。' };
    return messages[error && (error.code || error.message)] || 'WPS 暂时无法读取当前选区，请重新选择文字后重试，或使用“粘贴到此框”。';
  }
  root.ManuscriptWps = { readSelection: readSelection, storeCapture: storeCapture, takeCapture: takeCapture, errorMessage: errorMessage };
})(typeof window !== 'undefined' ? window : this);
