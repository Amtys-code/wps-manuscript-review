(function(){
  'use strict';let used=false;
  window.addEventListener('message',async function(e){
    if(used||parent===window||e.source!==parent||!(e.origin==='null'||/^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(e.origin)))return;
    const m=e.data;if(m?.type!=='review-power'||(typeof m.enabled!=='boolean'&&m.enabled!==null)||!/^[a-f0-9]{64}$/.test(m.token)||!/^[a-zA-Z0-9_-]{5,120}$/.test(m.hostId))return;
    used=true;let ok=false,reason='network',enabled=false;
    try{const r=await fetch('/api/power',{method:m.enabled===null?'GET':'POST',headers:{'Content-Type':'application/json','X-Review-Token':m.token},body:m.enabled===null?undefined:JSON.stringify({enabled:m.enabled}),signal:AbortSignal.timeout(5000)});reason='HTTP '+r.status;const state=await r.json();enabled=state.enabled===true;ok=r.ok&&typeof state.enabled==='boolean'&&(m.enabled===null||enabled===m.enabled);
      if(ok&&m.capture){if(!enabled)throw new Error('paused');const sent=await fetch('/api/selection/captured',{method:'POST',headers:{'Content-Type':'application/json','X-Review-Token':m.token},body:JSON.stringify({hostId:m.hostId,capture:m.capture}),signal:AbortSignal.timeout(5000)});ok=sent.ok;reason='HTTP '+sent.status;}
      if(ok&&m.enabled===true)await fetch('/api/pane/visible',{method:'POST',headers:{'Content-Type':'application/json','X-Review-Token':m.token},body:JSON.stringify({hostId:m.hostId,visible:true}),signal:AbortSignal.timeout(800)}).catch(()=>{});
    }catch(_){ok=false;}
    e.source.postMessage({type:'review-power-result',ok,enabled,reason},e.origin==='null'?'*':e.origin);
  });
})();
