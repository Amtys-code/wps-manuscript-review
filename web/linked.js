(function(){
  'use strict';
  var $=function(id){return document.getElementById(id);};
  var fragment=new URLSearchParams(location.hash.slice(1));
  var token=fragment.get('token')||sessionStorage.getItem('review-bridge')||'';
  var host=fragment.get('host')||sessionStorage.getItem('review-host')||'';
  if(token)sessionStorage.setItem('review-bridge',token);
  if(host)sessionStorage.setItem('review-host',host);
  if(location.hash)history.replaceState(null,'',location.pathname+location.search);
  $('openChat').hidden=true;
  var state=null,controller=null,starting=false,refreshing=null,surrounding='',setupDirty=false,wasConnected=false,sourceRevision=0,sourceEditedAt=0,questionRevision=0;
  var draftKey='review-original-draft';
  var snapshotView=null;
  var ribbonCapture=fragment.get('capture')||'',power=null,pendingViews=new Set(),lastStateView='';
  try{var draft=JSON.parse(sessionStorage.getItem(draftKey)||'{}');$('source').value=draft.source||'';$('question').value=draft.question||'';surrounding=draft.surrounding||'';}catch(_){}
  function sourceCount(){var n=$('source').value.length;$('sourceToggle').textContent='待审原文 · '+n+' 字 '+($('sourcePanel').hidden?'▾':'▴');}
  function saveDraft(){sourceCount();sessionStorage.setItem(draftKey,JSON.stringify({source:$('source').value,question:$('question').value,surrounding:surrounding}));}
  function showSource(visible){$('sourcePanel').hidden=!visible;$('sourceToggle').setAttribute('aria-expanded',String(visible));sourceCount();}
  $('sourceToggle').onclick=function(){showSource($('sourcePanel').hidden);};
  $('clearSource').onclick=function(){$('source').value='';$('source').dispatchEvent(new Event('input'));$('sourceInfo').textContent='';showSource(false);};
  document.querySelectorAll('[data-review]').forEach(function(btn){btn.onclick=function(){var q=$('question');q.value+=(q.value.trim()?'\n':'')+btn.dataset.review;q.dispatchEvent(new Event('input'));q.focus();};});
  sourceCount();
  function syncStatus(text,bad){var el=$('syncStatus');el.hidden=!text;el.textContent=text||'';el.classList.toggle('error',!!bad);}
  function notice(text,bad){$('notice').textContent=text||'';$('notice').classList.toggle('error',!!bad);}
  function error(text){$('error').textContent=text||'';$('error').hidden=!text;}
  async function api(path,body,signal){
    var cancel=new AbortController(),parent=signal||controller?.signal;
    function abort(){cancel.abort();}
    if(parent?.aborted)abort();else parent?.addEventListener('abort',abort,{once:true});
    var timeout=setTimeout(abort,10000);
    try{
      var response=await fetch(path,{method:body?'POST':'GET',headers:{'X-Review-Token':token,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{}),signal:cancel.signal});
      var result=await response.json();if(!response.ok)throw new Error(result.error?.message||'本地服务暂时不可用。');return result;
    }finally{clearTimeout(timeout);parent?.removeEventListener('abort',abort);}
  }
  function controls(){
    $('selection').disabled=!!power&&!power.enabled();
    $('send').disabled=starting||!!controller||!!power&&!power.enabled();
    $('stop').hidden=!controller;$('saveLink').disabled=starting||!!controller;$('revoke').disabled=starting||!!controller;
    $('syncLatest').disabled=starting||!!controller||!!power&&!power.enabled();
    if(power&&!power.enabled()){$('send').disabled=true;$('selection').disabled=true;}
  }
  function available(){return (!power||power.enabled())&&!!state?.url&&state.enabled!==false&&(state.connected||state.backgroundConnected&&['ready','waiting'].includes(state.backgroundStatus));}
  function ready(){return available()&&!state.needsReload&&!state.busy&&(!state.connected||!!state.page?.composer&&!state.page?.busy&&!state.page?.draft);}
  function refresh(){
    if(power&&!power.enabled())return Promise.resolve();
    if(refreshing)return refreshing;
    refreshing=loadState().finally(function(){refreshing=null;controls();});return refreshing;
  }
  async function loadState(){
    try{
      var status=await api('/api/power');if(!status.enabled){state=null;notice('助手已暂停，请先启用。',true);return;}state=await api('/api/browser/state?wait=1');error('');
      if(power&&!power.enabled()){state=null;return;}
      var stateView=JSON.stringify(state);if(stateView===lastStateView)return;lastStateView=stateView;
      if(!state.url)$('setup').open=true;
      $('openChat').hidden=!state.url;
      if(state.url){
        if(!setupDirty){$('url').value=state.url;$('project').value=state.project;$('name').value=state.name;}
        $('openChat').href=state.url;$('target').textContent=(state.project?state.project+' → ':'')+state.name;
        $('send').textContent='发送 ↑';$('send').title='发送到「'+state.name+'」';
      }
      var message=!state.url?'请先保存原会话关联':state.needsReload?'请重新加载 Chrome 扩展，再刷新原会话网页':!state.connected?(state.backgroundStatus==='page_missing'?'原会话标签页已关闭，请打开一次原会话':state.backgroundStatus==='page_sleeping'?'原会话已休眠，请唤醒 Chrome 后重试':state.backgroundConnected?'浏览器后台已连接，可直接发送并检查原会话':'等待 Chrome 扩展与原会话连接'):state.page?.draft?'原会话有未发送的草稿':state.page?.busy?'原会话正在生成回答':!state.page?.composer?'原会话输入框不可用，请检查网页':'原会话已连接 · 支持后台收发';
      $('linkStatus').textContent=message;
      $('webModel').textContent=(state.page?.model?'原网页模型：'+state.page.model+'。':'')+'模型与思考强度沿用原会话，请在原网页模型菜单中调整。';
      if(state.connected&&!wasConnected&&!setupDirty)$('setup').open=false;
      wasConnected=state.connected;
    }catch(e){if(e.name==='AbortError')throw e;error(e.message);$('linkStatus').textContent='本地服务未连接';state=null;}
  }
  $('refresh').onclick=async function(){notice('正在检查本地助手与原会话…');await refresh();await selections.poll();notice(state?'连接检查完成。':'连接未恢复，请查看上方提示。',!state);};
  ['url','name','project'].forEach(function(id){$(id).oninput=function(){setupDirty=true;};});
  $('saveLink').onclick=async function(){try{state=await api('/api/browser/configure',{url:$('url').value.trim(),project:$('project').value.trim(),name:$('name').value.trim()});setupDirty=false;notice('原会话已保存，请打开对应网页并配对扩展。');await refresh();}catch(e){error(e.message);}};
  $('copyPair').onclick=async function(){try{
    var result=await api('/api/browser/pairing');
    $('pairCode').value=result.code;$('pairCode').hidden=false;$('pairLabel').hidden=false;
    try{if(window.ManuscriptInputs)await window.ManuscriptInputs.copyText(result.code);else await navigator.clipboard.writeText(result.code);notice('配对码已复制，请粘贴到 Chrome 的“书稿原会话联动”扩展中。');}
    catch(_){var field=document.createElement('textarea');field.value=result.code;document.body.append(field);field.select();var copied=document.execCommand('copy');field.remove();if(!copied)throw new Error('无法自动复制，请使用系统浏览器打开侧栏后再复制配对码。');notice('配对码已复制。');}
  }catch(e){error(e.message);}};
  $('revoke').onclick=async function(){try{await api('/api/browser/revoke',{});$('pairCode').value='';$('pairCode').hidden=true;$('pairLabel').hidden=true;notice('浏览器配对已撤销，旧配对码已失效。');await refresh();}catch(e){error(e.message);}};
  $('source').oninput=function(){sourceRevision++;sourceEditedAt=Date.now();surrounding='';$('surroundingDetails').hidden=true;saveDraft();};$('question').oninput=function(){questionRevision++;saveDraft();};
  $('includeContext').onchange=function(){if(!this.checked){surrounding='';$('surroundingDetails').hidden=true;saveDraft();}};
  function applySelection(selected,fromRibbon){
    sourceRevision++;$('source').value=selected.text||'';showSource(false);surrounding=selected.surrounding||'';
    $('surrounding').textContent=surrounding;$('surroundingDetails').hidden=!surrounding;
    $('sourceInfo').textContent=(selected.documentName||'当前文档')+' · 已带入 '+$('source').value.length+' 字';saveDraft();
    notice(selected.warning==='context_unavailable'?'选段已带入；附近上下文暂时无法读取，本次仅带入选段。':fromRibbon?'已从顶部功能区带入选段，未读取附近上下文。':'本次原文已带入。');
  }
  var selections=window.ManuscriptSelection.create({hostId:host,api:api,isEnabled:function(){return !power||power.enabled();},getEditedAt:function(){return sourceEditedAt;},onStale:function(){notice('原文框已更新，本次未覆盖；请重新读取。',true);},onCapture:function(selected){applySelection(selected,true);}});
  function acceptRibbonCapture(){
    if(!ribbonCapture||power&&!power.enabled())return;
    var id=ribbonCapture;ribbonCapture='';setTimeout(function(){var captured=window.ManuscriptWps.takeCapture(host);
    if(captured&&captured.id===id)selections.accept(captured);
    else {showSource(true);$('sourceInfo').textContent='当前 WPS 未能交接选段，请复制正文后点“粘贴到此框”。';notice('选段未送达；可直接粘贴，不影响继续操作。',true);}
    },0);
  }
  window.addEventListener('hashchange',function(){
    var next=new URLSearchParams(location.hash.slice(1));
    if(next.get('host')===host&&next.get('token')===token&&next.get('capture')){
      ribbonCapture=next.get('capture');history.replaceState(null,'',location.pathname+location.search);acceptRibbonCapture();
    }
  });
  $('selection').onclick=async function(){
    if(power&&!power.enabled())return;
    var revision=++sourceRevision;
    $('selection').disabled=true;$('selection').textContent='正在读取…';notice('正在读取所选文字…');
    try{var selected=await selections.read($('includeContext').checked);if(revision!==sourceRevision){notice('原文框已发生变化，本次未覆盖；请重新读取。',true);return;}applySelection(selected,false);}
    catch(e){if(revision!==sourceRevision)return;showSource(true);$('sourceInfo').textContent=e.message;notice(/^(empty_selection|selection_too_large|wps_unavailable)$/.test(e.code||e.message)?window.ManuscriptWps.errorMessage(e):e.message,true);}
    finally{$('selection').textContent='读取选段';$('selection').disabled=!!power&&!power.enabled();}
  };
  function message(who,text){$('intro').hidden=true;var article=document.createElement('article');article.className='message '+(who==='你'?'user':'assistant');var meta=document.createElement('div');meta.className='message-meta';meta.textContent=who;var body=document.createElement('div');body.className='message-body';body.textContent=text;article.append(meta,body);$('messages').append(article);return {article:article,body:body,meta:meta,text:text};}
  function questionCard(who,prompt,question,sourceText){
    var divider='\n\n本次待审原文：\n',at=prompt.indexOf(divider);
    var user=message('你',question||((at<0)?prompt:prompt.slice(0,at)));user.meta.textContent=who;
    var material=sourceText===undefined?(at<0?'':prompt.slice(at+divider.length)):sourceText;
    if(material){var box=document.createElement('details'),sum=document.createElement('summary'),body=document.createElement('div');box.className='sent-material';sum.textContent='随附原文 · '+material.length+' 字';body.textContent=material;box.append(sum,body);user.article.append(box);}
    return user;
  }
  function renderAnswer(answer,text,rich){answer.text=text;if(power&&!power.visible()){answer.pendingReply={text:text,rich:rich};pendingViews.add(answer);return;}if(window.ManuscriptRichRender)window.ManuscriptRichRender.render(answer.body,text,rich);else answer.body.textContent=text;}
  function renderProgress(answer,progress){
    if(!progress)return;
    if(power&&!power.visible()){answer.pendingProgress=progress;pendingViews.add(answer);return;}
    var items=Array.isArray(progress.entries)?progress.entries:(progress.summaries||[]).map(function(text,i){return {id:'legacy:'+i,kind:'commentary',text:text};});
    if(!items.length)return;
    if(!answer.progress){
      var panel=document.createElement('details');panel.className='public-progress';panel.open=true;
      var summary=document.createElement('summary'),entries=document.createElement('div');entries.className='progress-entries';
      panel.append(summary,entries);answer.article.insertBefore(panel,answer.body);answer.progress={panel:panel,summary:summary,entries:entries,rows:new Map()};
    }
    var view=answer.progress;
    view.summary.textContent=/^(用时\s*\d|Worked for\s+\d)/i.test(progress.label||'')?progress.label:'处理进度';
    var keep=new Set();
    items.forEach(function(item,index){
      keep.add(item.id);var row=view.rows.get(item.id);
      if(!row){row=document.createElement('p');view.rows.set(item.id,row);}
      row.className=item.kind==='activity'?'progress-activity':'progress-commentary';
      if(row.textContent!==item.text)row.textContent=item.text;
      if(view.entries.children[index]!==row)view.entries.insertBefore(row,view.entries.children[index]||null);
    });
    view.rows.forEach(function(row,id){if(!keep.has(id)){row.remove();view.rows.delete(id);}});
    if(!answer.text)answer.body.textContent='';
  }
  function addCopy(answer){var copy=document.createElement('button');copy.className='text-button';copy.textContent='复制回答';copy.onclick=async function(){try{if(window.ManuscriptInputs)await window.ManuscriptInputs.copyText(answer.text);else await navigator.clipboard.writeText(answer.text);notice('回答已复制。');}catch(e){error(e.message||'本次复制未成功，请使用右键复制。');}};answer.meta.append(copy);}
  $('syncLatest').onclick=async function(){
    if(controller||starting)return;
    starting=true;controller=new AbortController();controls();syncStatus('正在检查连接…');
    try{
      await refresh();
      if(!state?.url||state.needsReload){syncStatus($('linkStatus').textContent,true);return;}
      controller.signal.throwIfAborted();starting=false;controls();error('');syncStatus('正在同步最新回答…');$('syncLatest').textContent='同步中…';
      var response=await fetch('/api/browser/latest',{method:'POST',headers:{'Content-Type':'application/json','X-Review-Token':token},body:'{}',signal:controller.signal});
      if(!response.ok){var failed=await response.json();throw new Error(failed.error?.message||'读取最新回答失败。');}
      var snapshot=null,done=false;
      var reader=response.body.getReader(),decoder=new TextDecoder(),pending='';
      function consume(line){if(!line.trim())return;var item=JSON.parse(line);if(item.type==='error')throw new Error(item.message);if(item.type==='status')syncStatus(item.message);if(item.type==='snapshot')snapshot=item;if(item.type==='done')done=true;}
      for(;;){var part=await reader.read();pending+=decoder.decode(part.value||new Uint8Array(),{stream:!part.done});var lines=pending.split('\n');pending=lines.pop();lines.forEach(consume);if(part.done)break;}if(pending.trim())consume(pending);
      if(!snapshot||!done)throw new Error('最新回答尚未同步，请回到原网页后再点“同步最新回答”。');
      var key=snapshot.userId&&snapshot.answerId?snapshot.userId+'/'+snapshot.answerId:snapshot.question+'\n'+snapshot.text;
      if(!snapshotView||snapshotView.key!==key){
        var user=questionCard('你 · 原网页最新问题',snapshot.question);
        var answer=message((state?.name||'审稿回复')+' · 从原网页同步',snapshot.text);renderAnswer(answer,snapshot.text,snapshot.rich);renderProgress(answer,snapshot.progress);addCopy(answer);snapshotView={key:key,answer:answer};
      }else{renderAnswer(snapshotView.answer,snapshot.text,snapshot.rich);renderProgress(snapshotView.answer,snapshot.progress);}
      snapshotView.answer.article.scrollIntoView?.({block:'start'});syncStatus('已同步最新回答 · '+new Date().toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'}));
    }catch(e){syncStatus(e.name==='AbortError'?'已停止同步。':e.message,true);}
    finally{$('syncLatest').textContent='同步最新回答';starting=false;controller=null;controls();refresh();}
  };
  async function send(){
    if(power&&!power.enabled())return;
    if(controller||starting)return;
    var originalDraft=$('question').value,originalSource=$('source').value,question=originalDraft.trim(),source=originalSource.trim();
    var sentQuestionRevision=questionRevision,sentSourceRevision=sourceRevision;
    if(!question){notice('请先填写本次问题。',true);return;}
    var prompt=question;
    if(source)prompt+='\n\n本次待审原文：\n'+source;
    if(surrounding&&$('includeContext').checked)prompt+='\n\n附近上下文：\n'+surrounding;
    if(prompt.length>100_000){notice('本次内容过长，请缩小选段。',true);return;}
    syncStatus('');starting=true;controller=new AbortController();controls();notice('正在检查原会话，尚未发送…');
    var answer=null,user=null,completed=false,submitted=false,hasAnswer=false;
    function confirmSubmission(){
      if(submitted)return;submitted=true;
      // Clear only the submitted inputs; edits made while sending belong to the next turn.
      if(questionRevision===sentQuestionRevision&&$('question').value===originalDraft){$('question').value='';questionRevision++;}
      if(sourceRevision===sentSourceRevision&&$('source').value===originalSource){
        sourceRevision++;sourceEditedAt=Date.now();$('source').value='';surrounding='';
        $('surrounding').textContent='';$('surroundingDetails').hidden=true;
        $('sourceInfo').textContent='仅发送本次选段和问题，不重复发送历史聊天。';
      }
      saveDraft();
      user.meta.textContent='你 · 已发送';
      if(!hasAnswer)answer.body.textContent='原会话已收到问题，正在生成回答…';
    }
    try{
      await refresh();if(!ready()){notice($('linkStatus').textContent,true);return;}
      controller.signal.throwIfAborted();starting=false;controls();error('');notice('正在送往原会话…');
      user=questionCard('你 · 待确认',prompt,question,source+(surrounding&&$('includeContext').checked?'\n\n附近上下文：\n'+surrounding:''));user.article.className='message user';
      answer=message(state.name,'正在确认原网页是否已发送…');
      answer.text='';
      var response=await fetch('/api/browser/chat',{method:'POST',headers:{'Content-Type':'application/json','X-Review-Token':token},body:JSON.stringify({prompt:prompt}),signal:controller.signal});
      if(!response.ok){var failed=await response.json();throw new Error(failed.error?.message||'发送失败。');}
      if(!response.body)throw new Error('当前 WPS 无法读取回答流，请更新 WPS 后重试。');
      var reader=response.body.getReader(),decoder=new TextDecoder(),pending='';
      function event(item){
        var follow=(!power||power.visible())&&$('conversation').scrollHeight-$('conversation').scrollTop-$('conversation').clientHeight<90;
        if(item.type==='status'){
          if(item.stage==='submitted')confirmSubmission();
          else if(!submitted&&!hasAnswer)answer.body.textContent=item.message;
          notice(item.message);
        }
        if(item.type==='replace'&&item.text.trim()){confirmSubmission();hasAnswer=true;renderAnswer(answer,item.text,item.rich);}
        if(item.type==='progress'){confirmSubmission();renderProgress(answer,item.progress);}
        if(item.type==='done'){confirmSubmission();completed=true;}
        if(item.type==='error')throw Object.assign(new Error(item.message),{code:item.code});
        if(follow)$('conversation').scrollTop=$('conversation').scrollHeight;
      }
      while(true){var chunk=await reader.read();pending+=decoder.decode(chunk.value||new Uint8Array(),{stream:!chunk.done});var lines=pending.split('\n');pending=lines.pop();for(var line of lines)if(line.trim())event(JSON.parse(line));if(chunk.done)break;}
      if(pending.trim())event(JSON.parse(pending));
      if(!completed)throw new Error('连接已中断，请在原会话查看实际结果；不要直接重发。');
      notice('已在原会话完成回答。');
      addCopy(answer);
    }catch(e){
      var explanation=e.name==='AbortError'?'已停止接收。网页可能继续生成，请到原会话查看。':e.message;
      if(answer){
        if(!hasAnswer)answer.body.textContent='';
        if(!submitted)user.meta.textContent=['unrecognized_thread','prepare_failed','draft_present','page_busy','composer_missing','browser_offline'].includes(e.code)?'你 · 尚未发送':'你 · 发送待核对';
        var note=document.createElement('p');note.className='notice error';note.textContent=explanation;answer.article.append(note);
        var link=document.createElement('a');link.className='text-button';link.href=$('openChat').href;link.target='_blank';link.rel='noopener noreferrer';link.textContent='查看原会话中的实际结果 ↗';answer.article.append(link);
      }
      notice(answer?'':explanation,true);
    }
    finally{starting=false;controller=null;controls();refresh();}
  }
  $('send').onclick=send;$('stop').onclick=function(){controller?.abort();};
  $('question').onkeydown=function(e){if((e.metaKey||e.ctrlKey)&&e.key==='Enter'&&!e.isComposing){e.preventDefault();send();}};
  window.addEventListener('beforeunload',function(e){saveDraft();});
  power=window.ManuscriptControl.create({token:token,host:host,api:api,refresh:refresh,onCapture:function(capture){selections.accept(capture);},onChange:function(enabled){
    if(!enabled){controller?.abort();controller=null;state=null;lastStateView='';$('linkStatus').textContent='助手已暂停';saveDraft();}
    else {
      selections.poll();notice('助手已启用，正在恢复原会话连接。');
      acceptRibbonCapture();
    }
    controls();
  },onVisibility:function(visible){if(visible){pendingViews.forEach(function(answer){if(answer.pendingReply){var reply=answer.pendingReply;answer.pendingReply=null;renderAnswer(answer,reply.text,reply.rich);}if(answer.pendingProgress){var progress=answer.pendingProgress;answer.pendingProgress=null;renderProgress(answer,progress);}});pendingViews.clear();}}});
  controls();
})();
