/* Keep the hidden WPS entry usable without fetch, Promise or async functions. */
var reviewPane = null;
var reviewHostId = 'wps_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2);
var reviewEnabled = false, reviewPaneParked = false;
var reviewStage = 'entry_loaded';
var reviewErrorCode = '';
var reviewAPIName = 'none';

function reviewSidebarAPI() {
  // Add-in methods belong to wps; WpsApplication() may only expose document APIs.
  if (typeof wps !== 'undefined' && typeof wps.CreateTaskPane === 'function') return { owner: wps, name: 'wps' };
  if (typeof Application !== 'undefined' && typeof Application.CreateTaskPane === 'function') return { owner: Application, name: 'Application' };
  if (typeof wps !== 'undefined') {
    var nativeApp = typeof wps.WpsApplication === 'function' ? wps.WpsApplication() : typeof wps.Application === 'function' ? wps.Application() : wps.Application;
    if (nativeApp && typeof nativeApp.CreateTaskPane === 'function') return { owner: nativeApp, name: 'nativeApplication' };
  }
  throw new Error('E101');
}

function reviewRequest(path, body, callback) {
  var finished = false;
  function finish(error, data) { if (!finished) { finished = true; callback(error, data); } }
  try {
    if (typeof REVIEW_CONNECTION === 'undefined') throw new Error('configuration_missing');
    var url = REVIEW_CONNECTION.origin + path;
    if (typeof XMLHttpRequest !== 'undefined') {
      var request = new XMLHttpRequest();
      request.open(body ? 'POST' : 'GET', url, true);
      request.timeout = 4000;
      request.setRequestHeader('X-Review-Token', REVIEW_CONNECTION.token);
      if (body) request.setRequestHeader('Content-Type', 'application/json');
      request.onreadystatechange = function () {
        if (request.readyState !== 4 || finished) return;
        if (request.status < 200 || request.status >= 300) { finish(new Error(request.status ? 'HTTP '+request.status : 'network')); return; }
        var data;
        try { data = JSON.parse(request.responseText); }
        catch (error) { finish(new Error('local_service')); return; }
        finish(null, data);
      };
      request.onerror = request.ontimeout = request.onabort = function () { finish(new Error('local_service')); };
      request.send(body ? JSON.stringify(body) : null);
    } else if (typeof fetch === 'function') {
      var options = { method: body ? 'POST' : 'GET', headers: { 'X-Review-Token': REVIEW_CONNECTION.token } };
      if (body) { options.headers['Content-Type'] = 'application/json'; options.body = JSON.stringify(body); }
      fetch(url, options).then(function (response) {
        if (!response.ok) throw new Error('local_service');
        return response.json();
      }).then(function (data) { finish(null, data); }, function () { finish(new Error('local_service')); });
    } else finish(new Error('transport_unavailable'));
  } catch (error) { finish(new Error('local_service')); }
}

// Loading the add-in must not create a stream, timer, or native document call.
function OnReviewLoad() { return true; }
function reviewPaneURL() {
  return REVIEW_CONNECTION.origin + '/linked.html?v=0.4.0#token=' + encodeURIComponent(REVIEW_CONNECTION.token) + '&host=' + encodeURIComponent(reviewHostId);
}
function reviewParkPane() {
  if (!reviewPane) return;
  // Keep this WebView's sessionStorage (drafts), but unload every chat script.
  try { reviewPane.Navigate(REVIEW_CONNECTION.origin + '/paused.html'); reviewPaneParked = true; }
  catch (_) { /* The side pane also parks itself on the confirmed power event. */ }
  try { reviewPane.Visible = false; } catch (_) {}
}

function OnOpenReview() {
  reviewStage = 'button_clicked'; reviewErrorCode = '';
  try {
    if (typeof REVIEW_CONNECTION === 'undefined' || !REVIEW_CONNECTION.origin || !REVIEW_CONNECTION.token) throw new Error('E104');
    if (reviewPane) {
      try { if(reviewPaneParked){reviewPane.Navigate(reviewPaneURL());reviewPaneParked=false;}reviewPane.Visible = true; reviewStage = 'pane_visible'; reviewRequest('/api/pane/visible',{hostId:reviewHostId,visible:true},function(){});return true; }
      catch (stalePane) { reviewPane = null; }
    }
    var api = reviewSidebarAPI(); reviewAPIName = api.name;
    var url = reviewPaneURL();
    reviewStage = 'creating_pane';
    try { reviewPane = api.owner.CreateTaskPane(url, '书稿审阅'); }
    catch (createError) { throw new Error('E102'); }
    if (!reviewPane) throw new Error('E102');
    try { reviewPane.Width = 430; } catch (ignored) {}
    try { reviewPane.Visible = true; }
    catch (showError) { throw new Error('E103'); }
    reviewStage = 'pane_visible';
  } catch (error) {
    reviewPane = null; reviewStage = 'pane_error';
    reviewErrorCode = /^E10[1-4]$/.test(error.message) ? error.message : 'E103';
    var reasons = { E101: '当前 WPS 没有提供可用的侧栏接口。', E102: 'WPS 未能创建侧栏，可能与网页地址限制或版本兼容性有关。', E103: 'WPS 未能显示侧栏。', E104: '本地连接配置缺失，请重新运行修复程序。' };
    try { reviewShowNotice('侧栏未能打开（' + reviewErrorCode + '）。\n' + reasons[reviewErrorCode] + '\n请运行新版“诊断助手.command”，将结果发来。'); } catch (ignored) {}
  } finally { OnReviewLoad(); }
  return true;
}

window.OnReviewLoad = OnReviewLoad;
window.OnOpenReview = OnOpenReview;
// File-hosted WPS runtimes can reject a credentialed loopback XHR while the
// HTTP task pane works. A short-lived local relay performs the same authenticated
// POST on its own origin. No token is placed in a URL or sent to another origin.
var reviewPowerPending=false;
function reviewRelay(enabled,callback,capture){
  if(typeof document.createElement!=='function'||!document.body){callback(new Error('network'));return;}
  var origin=REVIEW_CONNECTION.origin,frame=document.createElement('iframe'),finished=false,timer;
  frame.hidden=true;frame.setAttribute('aria-hidden','true');
  function done(error,data){if(finished)return;finished=true;clearTimeout(timer);window.removeEventListener('message',receive);if(frame.parentNode)frame.parentNode.removeChild(frame);callback(error,data);}
  function receive(e){if(e.source!==frame.contentWindow||e.origin!==origin||!e.data||e.data.type!=='review-power-result')return;done((enabled===null||e.data.enabled===enabled)&&e.data.ok===true?null:new Error(e.data.reason||'network'),e.data);}
  window.addEventListener('message',receive);
  frame.onload=function(){if(!finished)frame.contentWindow.postMessage({type:'review-power',enabled:enabled,token:REVIEW_CONNECTION.token,hostId:reviewHostId,capture:capture||null},origin);};
  frame.onerror=function(){done(new Error('network'));};timer=setTimeout(function(){done(new Error('timeout'));},6500);
  frame.src=origin+'/ribbon-power.html';document.body.appendChild(frame);
}
// A real HTTP task pane has the same working origin as the chat sidebar.
// Use it when the file-hosted entry cannot make a local request; no hidden iframe.
function reviewOpenPowerPage(value){
  var url=REVIEW_CONNECTION.origin+'/power.html#token='+encodeURIComponent(REVIEW_CONNECTION.token)+'&host='+encodeURIComponent(reviewHostId)+'&enabled='+(value?'1':'0');
  try{
    if(reviewPane)reviewPane.Navigate(url);
    else{var api=reviewSidebarAPI();reviewPane=api.owner.CreateTaskPane(url,'书稿审阅');if(!reviewPane)throw new Error('pane_missing');try{reviewPane.Width=430;}catch(_){}}
    reviewPaneParked=!value;reviewPane.Visible=true;
  }catch(e){try{reviewShowNotice('未能打开助手开关页面。请保存书稿并重开 WPS；仍无法打开时运行“诊断助手.command”。');}catch(_){} }
}
function reviewSetPower(value){
  if(reviewPowerPending)return true;reviewPowerPending=true;
  function finish(error){
    reviewPowerPending=false;
    if(error){var detail=error.message==='HTTP 401'?'WPS 入口凭据已过期。保存书稿并完全退出 WPS，再运行“修复侧栏.command”。':error.message==='HTTP 404'?'后台与入口版本不同。请运行“升级助手.command”并重开 WPS。':/^HTTP 5/.test(error.message)?'后台无法保存开关。请运行“诊断助手.command”检查当前安装。':'WPS 入口无法连接本地助手。若侧栏已打开，可直接点侧栏开关；后台未启动时运行“启动助手.command”。';try{reviewShowNotice(detail);}catch(ignored){}return;}
    reviewEnabled=value;if(value){reviewPaneParked=!!reviewPane;OnOpenReview();}else reviewParkPane();
  }
  reviewRequest('/api/power',{enabled:value},function(error,result){
    if(!error&&result&&result.enabled===value){finish(null);return;}
    if(error&&/HTTP (401|404|5\d\d)/.test(error.message)){finish(error);return;}
    reviewPowerPending=false;reviewOpenPowerPage(value);
  });return true;
}
function OnEnableReview(){return reviewSetPower(true);}
function OnPauseReview(){return reviewSetPower(false);}
window.OnEnableReview=OnEnableReview;window.OnPauseReview=OnPauseReview;
var reviewSelectionPending=false;
function OnReadReviewSelection() {
  if(reviewSelectionPending)return true;
  reviewSelectionPending=true;
  // Leave the native Ribbon callback before entering the document bridge.
  setTimeout(function(){
    var selected;
    try{selected=ManuscriptWps.readSelection(false);}
    catch(error){reviewSelectionPending=false;reviewShowNotice(ManuscriptWps.errorMessage(error));return;}
    var capture={hostId:reviewHostId,id:'selection_'+Date.now().toString(36)+'_'+Math.random().toString(36).slice(2),createdAt:Date.now(),selection:selected};
    if(!ManuscriptWps.storeCapture(reviewHostId,capture)){
      reviewSelectionPending=false;reviewShowNotice('选段共享未完成，请重新打开侧栏后再读取。');return;
    }
    // A separate host turn completes the selection/storage calls before any
    // task-pane navigation. No file-page network, iframe, or clipboard access.
    setTimeout(function(){
      try{
        var url=reviewPaneURL()+'&capture='+encodeURIComponent(capture.id);
        if(reviewPane)reviewPane.Navigate(url);
        else{reviewPane=reviewSidebarAPI().owner.CreateTaskPane(url,'书稿审阅');if(!reviewPane)throw new Error('pane_missing');try{reviewPane.Width=430;}catch(_){}}
        reviewPaneParked=false;reviewPane.Visible=true;
      }catch(error){reviewShowNotice('选段已读取，侧栏未能显示。请重新打开侧栏后再读取。');}
      finally{reviewSelectionPending=false;}
    },0);
  },0);
  return true;
}
window.OnReadReviewSelection=OnReadReviewSelection;

// Never open a modal alert from a Ribbon callback. A modal locks the document
// and task pane even while background reply synchronization remains healthy.
function reviewShowNotice(message){
  window.reviewLastNotice=String(message);
  var url=REVIEW_CONNECTION.origin+'/notice.html#token='+encodeURIComponent(REVIEW_CONNECTION.token)+'&host='+encodeURIComponent(reviewHostId)+'&message='+encodeURIComponent(String(message));
  try{
    if(reviewPane)reviewPane.Navigate(url);
    else{reviewPane=reviewSidebarAPI().owner.CreateTaskPane(url,'书稿审阅');if(!reviewPane)return;try{reviewPane.Width=430;}catch(_){}}
    reviewPaneParked=true;reviewPane.Visible=true;
  }catch(e){if(typeof console!=='undefined'&&console.warn)console.warn('书稿审阅：'+String(message));}
}
