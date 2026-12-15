(function(){
  'use strict';
  // No work at startup: only this explicit button makes a request.
  var button=document.getElementById('resume'),status=document.getElementById('status');
  button.onclick=async function(){
    if(button.disabled)return;button.disabled=true;status.textContent='正在启用…';
    try{
      var token=sessionStorage.getItem('review-bridge')||'';
      if(!token)throw new Error('请点击 WPS 顶部“书稿审阅 → 启用助手”。');
      var r=await fetch('/api/power',{method:'POST',headers:{'Content-Type':'application/json','X-Review-Token':token},body:JSON.stringify({enabled:true}),signal:AbortSignal.timeout(6000)});
      if(!r.ok||(await r.json()).enabled!==true)throw new Error('未能启用，请运行“启动助手.command”后重试。');
      location.replace(sessionStorage.getItem('review-resume-page')==='/pane.html'?'/pane.html':'/linked.html');
    }catch(e){status.textContent=e.message;button.disabled=false;}
  };
})();
