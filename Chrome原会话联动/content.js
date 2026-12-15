(function(){
  'use strict';
  const page=new window.ManuscriptOriginalPage(document),instanceId=crypto.randomUUID();
  let working=false,job=null;
  function canonical(){const m=location.pathname.match(/^\/(?:g\/(g-p-[a-f0-9]{32})(?:-[^/]+)?\/)?c\/([a-zA-Z0-9-]{10,100})\/?$/);return m?location.origin+'/'+(m[1]?'g/'+m[1]+'/':'')+'c/'+m[2]:'';}
  async function relay(message){const reply=await chrome.runtime.sendMessage({...message,instanceId,url:canonical()});if(!reply?.ok)throw new Error(reply?.error||'连接暂时不可用。');return reply.data;}
  async function event(type,fields={}){if(job)return relay({kind:'event',id:job.id,type,...fields});}
  async function fail(code){try{await event('error',{code});}finally{job=null;page.release();}}
  async function start(command){
    if(job || canonical()!==command.url)return;
    job={...command,begun:Date.now(),phase:'preparing',lastText:'',lastRich:'',lastProgress:'',changedAt:Date.now(),busySeen:false};
    try{
      if(command.kind==='latest'){
        job.phase='syncing';return;
      }
      job.baseline=page.prepare(command.prompt);
      for(let i=0;i<30;i++){
        if(canonical()!==command.url){await fail('conversation_changed');return;}
        const button=page.sendButton();
        if(button && !button.disabled && button.getAttribute('aria-disabled')!=='true'){
          const permission=await relay({kind:'poll',page:page.state()});
          if(permission.enabled===false||permission.cancelledId===job.id){job=null;page.release();return;}
          if(canonical()!==command.url){await fail('conversation_changed');return;}
          // One click only. Lost acknowledgements never cause an automatic resend.
          if(page.normalize(page.value(page.composer()))!==page.normalize(command.prompt)){await fail('send_not_confirmed');return;}
          job.phase='confirming';button.click();page.beginRead();return;
        }
        await new Promise(resolve=>setTimeout(resolve,100));
      }
      await fail('send_missing');
    }catch(e){await fail(e.code||(job?.phase==='preparing'?'prepare_failed':'send_not_confirmed'));}
  }
  async function monitor(){
    if(!job)return;
    if(canonical()!==job.url){await fail('conversation_changed');return;}
    const now=Date.now();
    if(now-job.begun>600000){await fail('generation_timeout');return;}
    const busy=page.busy();if(busy)job.busySeen=true;
    if(job.phase==='syncing'){
      const current=job,user=page.last('user');
      if(!current.baseline&&user)current.baseline={submittedUser:user,submittedUserId:page.identity(user),question:page.normalize(page.userText(user))};
      if(busy){current.idleSince=null;if(!current.reportedBusy){await event('sync_wait');current.reportedBusy=true;}return;}
      current.idleSince??=now;
      try{
        if(!current.baseline)throw Object.assign(new Error(),{code:'thread_unreadable'});
        await page.revealProgress(current.baseline);if(job!==current)return;
        if(canonical()!==current.url){await fail('conversation_changed');return;}
        page.beginRead();const snapshot=page.latest(current.baseline);
        if(current.reportedBusy){const key=JSON.stringify([snapshot.userId,snapshot.answerId,snapshot.text,snapshot.rich]);if(current.finalKey!==key){current.finalKey=key;return;}}
        await event('snapshot',snapshot);if(job===current){job=null;page.release();}
      }catch(e){
        if(job!==current)return;
        if(e.code==='page_busy')return;
        if(['answer_pending','thread_unreadable'].includes(e.code)&&now-current.idleSince<16000)return;
        await fail(e.code||'sync_read_failed');
      }
      return;
    }
    if(job.phase==='confirming'){
      if(page.submitted(job.baseline,job.prompt)){
        const result=await event('submitted');if(!result?.accepted){job=null;page.release();return;}
        job.phase='submitted';job.confirmedAt=now;
      }else if(now-job.begun>45000){await fail('send_not_confirmed');return;}
    }
    if(job?.phase!=='submitted')return;
    await page.revealProgress(job.baseline);
    if(canonical()!==job.url){await fail('conversation_changed');return;}
    const progress={...page.progress(job.baseline),elapsedMs:Math.min(600000,now-job.confirmedAt)};
    const progressKey=JSON.stringify({...progress,elapsedMs:0});
    if(progressKey!==job.lastProgress){
      const result=await event('progress',{progress});if(!result?.accepted){job=null;page.release();return;}job.lastProgress=progressKey;
    }
    const answer=page.answer(job.baseline);if(!answer)return;
    if(answer.error){await fail('answer_unavailable');return;}
    const richKey=JSON.stringify(answer.rich||null);
    if(answer.text!==job.lastText||richKey!==job.lastRich){
      const result=await event('update',{text:answer.text,rich:answer.rich});if(!result?.accepted){job=null;page.release();return;}
      job.lastText=answer.text;job.lastRich=richKey;job.changedAt=now;
    }
    if(answer.text && !busy && now-job.changedAt>=2500 && (job.busySeen||now-job.confirmedAt>=8000)){
      await event('progress',{progress:{...progress,phase:'complete'}});
      await event('done',{text:answer.text,rich:answer.rich});job=null;page.release();
    }
  }
  async function tick(){
    if(working)return false;working=true;
    try{
      const settings=await relay({kind:'settings'});
      if(!settings?.paired||canonical()!==settings.url){if(job)await fail('conversation_changed');return false;}
      if(settings.enabled===false||settings.active===false){job=null;page.release();return false;}
      page.beginRead();
      const result=await relay({kind:'poll',page:page.state()});
      if(job && result.cancelledId===job.id){job=null;page.release();}
      if(result.command)await start(result.command);
      await monitor();
      return true;
    }catch(_){return false;/* A network failure never repeats a delivered command or clicks send again. */}
    finally{working=false;}
  }
  chrome.runtime.onMessage.addListener((message,sender,reply)=>{
    if(sender.id!==chrome.runtime.id||sender.tab)return;
    if(message?.kind==='review-background-pause'){job=null;page.release();reply({protocol:9,connected:false});return;}
    if(message?.kind!=='review-background-tick')return;
    tick().then(connected=>reply({protocol:9,connected}));return true;
  });
  // The worker is the only scheduler. Merely opening a ChatGPT tab starts no loop.
  window.addEventListener('pagehide',function(){job=null;page.release();});
})();
