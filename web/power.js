(function(){
  'use strict';
  var fragment=new URLSearchParams(location.hash.slice(1)),value=fragment.get('enabled');
  var token=fragment.get('token')||'',host=fragment.get('host')||'',busy=false;
  var title=document.getElementById('title'),status=document.getElementById('status'),retry=document.getElementById('retry'),help=document.getElementById('help');
  // Credentials stay in the fragment, then session storage; never in a request URL.
  if(location.hash)history.replaceState(null,'',location.pathname);
  async function run(){
    if(busy)return;busy=true;retry.hidden=true;help.hidden=true;
    if((value!=='1'&&value!=='0')||!token||!/^[a-zA-Z0-9_-]{5,120}$/.test(host)){
      title.textContent='请从 WPS 顶部操作';status.textContent='点击“书稿审阅 → 启用助手”或“暂停助手”。';busy=false;return;
    }
    var enabled=value==='1',cancel=new AbortController(),timedOut=false;
    var timer=setTimeout(function(){timedOut=true;cancel.abort();},8000);
    title.textContent=enabled?'正在启用助手…':'正在暂停助手…';status.textContent='正在通过侧栏确认本地开关。';
    try{
      sessionStorage.setItem('review-bridge',token);sessionStorage.setItem('review-host',host);
      var r=await fetch('/api/power',{method:'POST',headers:{'Content-Type':'application/json','X-Review-Token':token},body:JSON.stringify({enabled:enabled}),signal:cancel.signal});
      var result=await r.json();
      if(!r.ok)throw new Error(r.status===401?'入口凭据已过期，请保存书稿并退出 WPS，运行“修复侧栏.command”后重开。':result.error?.message||'本地开关更新失败（HTTP '+r.status+'）。');
      if(result.enabled!==enabled)throw new Error('本地开关未确认，请重试。');
      title.textContent=enabled?'助手已启用':'助手已暂停';status.textContent='正在打开侧栏…';
      location.replace(enabled?'/linked.html':'/paused.html');
    }catch(e){title.textContent='本次操作未完成';status.textContent=timedOut?'连接超过8秒，请确认本地助手已启动后重试。':e.message;retry.hidden=false;help.hidden=false;}
    finally{clearTimeout(timer);busy=false;}
  }
  retry.onclick=run;run();
})();
