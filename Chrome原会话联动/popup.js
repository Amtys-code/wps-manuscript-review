'use strict';
const $=id=>document.getElementById(id);
async function call(kind,extra={}){const result=await chrome.runtime.sendMessage({kind,...extra});if(!result?.ok)throw new Error(result?.error||'暂时无法连接。');return result.data;}
function show(state){$('status').textContent=state?('已配对：'+(state.project?state.project+' → ':'')+state.name+'\n'+(state.needsReload?'请在扩展页面重新加载本扩展，再刷新原会话网页。':state.connected?'原会话网页已连接':'请打开关联原会话，并刷新一次网页。')):'尚未配对';$('open').hidden=!state?.url;if(state?.url)$('open').href=state.url;}
$('connect').onclick=async()=>{try{$('connect').disabled=true;const result=await call('connect',{code:$('code').value});$('code').value='';show(result.state);}catch(e){$('status').textContent=e.message;}finally{$('connect').disabled=false;}};
$('disconnect').onclick=async()=>{try{await call('disconnect');show(null);}catch(e){$('status').textContent=e.message;}};
call('status').then(result=>show(result.state),error=>{$('status').textContent=error.message;});
