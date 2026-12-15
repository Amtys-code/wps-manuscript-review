(function(){
  'use strict';
  window.ManuscriptControl={create:function(options){
    var enabled=false,known=false,disposed=false,visible=!document.hidden,refreshTimer=null,retryTimer=null,stream=null,refreshing=false,retry=2000,watchdog=null,initialized=false,after='',revision=0,generation=0;
    var bar=document.createElement('div');bar.className='power-bar';
    var label=document.createElement('span'),button=document.createElement('button');button.id='powerToggle';button.className='secondary-button';button.disabled=true;label.textContent='正在读取助手开关…';button.textContent='启用助手';bar.append(label,button);
    document.querySelector('.header').after(bar);
    function paint(){label.textContent=known?(enabled?'助手已启用 · 空闲时不刷新':'助手已暂停'):'正在连接本地助手…';button.textContent=enabled?'暂停助手':'启用助手';button.disabled=!known;button.setAttribute('aria-pressed',String(enabled));}
    function isVisible(){return !disposed&&visible&&!document.hidden;}
    function running(){return !disposed&&known&&enabled&&isVisible();}
    // Only an explicitly initiated sign-in may request polling. Idle chat does not.
    function schedule(){clearTimeout(refreshTimer);refreshTimer=null;if(running()&&options.pollingNeeded?.())refreshTimer=setTimeout(refresh,2000);}
    async function refresh(){if(!running()||refreshing)return;refreshing=true;try{await options.refresh();}catch(_){}finally{refreshing=false;schedule();}}
    function park(){
      try{sessionStorage.setItem('review-resume-page',location.pathname==='/pane.html'||location.pathname==='/'?'/pane.html':'/linked.html');}catch(_){}
      stop();
      (options.navigate||function(url){location.replace(url);})('/paused.html');
    }
    function power(value){
      if(disposed)return;
      var changed=!known||enabled!==value;known=true;enabled=value;paint();window.ManuscriptInputs?.setEnabled(enabled&&isVisible());
      if(changed)options.onChange?.(enabled);
      if(!enabled){park();return;}
      if(changed&&running())refresh();
    }
    function visibility(value){
      if(disposed||visible===value)return;visible=value;window.ManuscriptInputs?.setEnabled(enabled&&isVisible());
      clearTimeout(refreshTimer);refreshTimer=null;options.onVisibility?.(isVisible());if(running())refresh();
    }
    button.onclick=async function(){if(disposed)return;if(!known){initialize();return;}button.disabled=true;try{var result=await options.api('/api/power',{enabled:!enabled});power(result.enabled===true);}catch(e){label.textContent=e.message;button.disabled=!known;}};
    async function connect(){
      if(disposed)return;
      var ownGeneration=generation,ownStream=new AbortController(),ownReader=null,received=false;stream=ownStream;var ownWatchdog=setTimeout(function(){if(!received)ownStream.abort();},2500);watchdog=ownWatchdog;
      try{
        var response=await fetch('/api/control/stream?host='+encodeURIComponent(options.host||''),{headers:{'X-Review-Token':options.token},signal:ownStream.signal});
        if(!response.ok||!response.body)throw new Error('control unavailable');
        ownReader=response.body.getReader();var decoder=new TextDecoder(),pending='';retry=2000;
        while(!disposed){var part=await ownReader.read();pending+=decoder.decode(part.value||new Uint8Array(),{stream:!part.done});var lines=pending.split('\n');pending=lines.pop();for(var line of lines){if(!line||disposed||ownGeneration!==generation)continue;var event=JSON.parse(line);if(event.type==='power'){received=true;clearTimeout(ownWatchdog);power(event.enabled===true);}if(event.type==='capture'&&enabled)options.onCapture?.(event.capture);if(event.type==='visible')visibility(event.visible===true);}if(part.done)break;}
      }catch(_){}
      finally{
        if(ownReader){try{await ownReader.cancel();}catch(_){}}
        clearTimeout(ownWatchdog);if(!disposed&&ownGeneration===generation)fallback();
      }
    }
    async function fallback(){
      // Complete JSON responses also work in WebViews that buffer streaming fetch.
      if(disposed)return;var ownGeneration=generation,ownStream=new AbortController();stream=ownStream;
      try{
        var timer=setTimeout(function(){ownStream.abort();},24000);
        var r=await fetch('/api/control/next?host='+encodeURIComponent(options.host||'')+'&revision='+revision+'&after='+encodeURIComponent(after),{headers:{'X-Review-Token':options.token},signal:ownStream.signal});
        if(!r.ok)throw new Error('通知连接不可用');var state=await r.json();clearTimeout(timer);
        if(disposed||ownGeneration!==generation)return;revision=state.revision;power(state.enabled===true);
        if(state.capture&&enabled){after=state.capture.id;options.onCapture?.(state.capture);}
        retry=2000;if(!disposed)fallback();
      }catch(e){clearTimeout(timer);if(!disposed&&ownGeneration===generation){label.textContent='通知暂时中断 · 点击开关重连';button.disabled=false;known=false;retryTimer=setTimeout(fallback,retry);retry=Math.min(retry*2,30000);}}
    }
    async function initialize(){
      if(initialized||disposed)return;initialized=true;generation++;clearTimeout(retryTimer);stream?.abort();button.disabled=true;label.textContent='正在确认本地助手…';
      var init=new AbortController(),timeout=setTimeout(function(){init.abort();},3500);
      try{var r=await fetch('/api/power',{headers:{'X-Review-Token':options.token},signal:init.signal});var state=await r.json();if(!r.ok)throw new Error(state.error?.message||'连接未成功');if(!disposed){power(state.enabled===true);if(!disposed)connect();}}
      catch(e){if(!disposed){known=false;label.textContent=e.name==='AbortError'?'连接超时，请启动本地助手后重试':e.message;button.textContent='重试连接';button.disabled=false;}}
      finally{clearTimeout(timeout);initialized=false;}
    }
    function stop(){
      if(disposed)return;disposed=true;generation++;enabled=false;button.disabled=true;
      clearTimeout(refreshTimer);clearTimeout(retryTimer);clearTimeout(watchdog);stream?.abort();window.ManuscriptInputs?.setEnabled(false);
      window.removeEventListener('pagehide',stop);document.removeEventListener('visibilitychange',onVisibility);
    }
    function onVisibility(){visibility(!document.hidden);}
    window.addEventListener('pagehide',stop);
    document.addEventListener('visibilitychange',onVisibility);
    window.ManuscriptInputs?.setEnabled(false);initialize();
    return {enabled:function(){return !disposed&&known&&enabled;},visible:isVisible,refresh:refresh,stop:stop};
  }};
})();
