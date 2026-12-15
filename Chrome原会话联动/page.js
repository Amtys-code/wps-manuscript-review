(function(){
  'use strict';
  class OriginalPage {
    constructor(doc){this.doc=doc;this.answers=new Map();this.turnCache=null;}
    beginRead(){this.turnCache={};}
    release(){for(const value of this.answers.values())value.observer.disconnect();this.answers.clear();this.turnCache=null;}
    visible(el){return !!el && !el.closest('[hidden],[aria-hidden="true"]') && el.getClientRects().length>0 && this.doc.defaultView.getComputedStyle(el).display!=='none';}
    first(selector){return Array.from(this.doc.querySelectorAll(selector)).find(el=>this.visible(el));}
    composer(){return this.first('main [data-composer-input] [contenteditable="true"],main [data-composer-markdown][contenteditable="true"],#prompt-textarea[contenteditable="true"],textarea#prompt-textarea')||Array.from(this.doc.querySelectorAll('main [contenteditable="true"][role="textbox"],main textarea')).filter(el=>this.visible(el)&&!el.closest('[role="region"]')).at(-1);}
    text(el){return String(el?.innerText||el?.textContent||'').trim();}
    userText(el){
      if(!el)return '';
      // The collapsed bubble still contains the complete question. Its surrounding
      // container also contains an ellipsis, “Show more”, and message controls.
      const bubble=el.matches('[data-user-message-bubble]')?el:el.querySelector('[data-user-message-bubble]');
      const body=bubble?.querySelector('[data-search-result-target]')||bubble?.querySelector('.whitespace-pre-wrap')||bubble||el.querySelector('.whitespace-pre-wrap,[data-message-content]')||el;
      return this.contentText(body);
    }
    contentText(el){
      if(!el)return '';
      const excluded='[class~="group/agent-activity"],[data-message-channel="analysis"],[data-channel="analysis"],[data-message-channel="reasoning"],[data-channel="reasoning"],button,[role="button"],script,style,[hidden],[aria-hidden="true"],[data-markdown-copy="exclude"],[data-thread-find-skip="true"],.sr-only';
      const blocks=/^(P|DIV|SECTION|ARTICLE|LI|UL|OL|H[1-6]|BLOCKQUOTE|PRE|TR|TABLE)$/;
      function read(node){
        if(node.nodeType===3)return node.nodeValue;
        if(node.nodeType!==1||node.matches(excluded))return '';
        // Writing blocks expose their full copy text independently of the editor controls.
        if(node.hasAttribute('data-markdown-copy-text'))return '\n'+node.getAttribute('data-markdown-copy-text')+'\n';
        if(node.localName==='math'){const tex=node.querySelector('annotation[encoding="application/x-tex"]');if(tex)return tex.textContent;}
        if(node.tagName==='BR')return '\n';
        const value=Array.from(node.childNodes,read).join('');
        return blocks.test(node.tagName)?'\n'+value+'\n':value;
      }
      return read(el).replace(/\n[ \t]*\n(?:[ \t]*\n)+/g,'\n\n').trim();
    }
    richContent(root){
      const tags=new Set('p div span section h1 h2 h3 h4 h5 h6 strong b em i s del u mark blockquote ul ol li pre code table thead tbody tfoot tr th td br hr a sub sup details summary figure figcaption'.split(' '));
      const mathTags=new Set('math mrow mi mn mo mtext mspace mfrac msqrt mroot msup msub msubsup munder mover munderover mtable mtr mtd menclose mpadded mphantom mstyle mmultiscripts mprescripts none semantics annotation'.split(' '));
      const mathAttrs='display mathvariant stretchy fence separator accent accentunder largeop movablelimits bevelled columnalign rowalign columnspacing rowspacing linethickness notation width height depth lspace encoding'.split(' ');
      const excluded='[class~="group/agent-activity"],[data-message-channel="analysis"],[data-channel="analysis"],[data-message-channel="reasoning"],[data-channel="reasoning"],button,[role="button"],script,style,noscript,template,[hidden],[aria-hidden="true"],[data-markdown-copy="exclude"],[data-thread-find-skip="true"],.sr-only';
      let count=0,chars=0;
      const budget=text=>{chars+=text.length;if(chars>220000)throw new Error('rich size');return text;};
      const text=value=>{if(++count>6000)throw new Error('rich nodes');return {text:budget(value)};};
      const element=(tag,children,attrs={},variant)=>{if(++count>6000)throw new Error('rich nodes');return {tag,children,...(Object.keys(attrs).length?{attrs}:{}),...(variant?{variant}:{})};};
      const children=(node,depth)=>Array.from(node.childNodes).flatMap(child=>read(child,depth+1));
      function math(node,depth){
        if(depth>40)throw new Error('rich depth');
        if(node.nodeType===3)return [text(node.nodeValue)];
        const tag=node.localName;if(node.nodeType!==1||!mathTags.has(tag))return [];
        const attrs={};for(const key of mathAttrs){const value=node.getAttribute(key);if(value&&value.length<=120&&/^[A-Za-z0-9 .,+%\-/]*$/.test(value))attrs[key]=budget(value);}
        if(tag==='math'&&node.closest('.katex-display'))attrs.display='block';
        return [element(tag,Array.from(node.childNodes).flatMap(child=>math(child,depth+1)),attrs)];
      }
      function read(node,depth){
        if(depth>40)throw new Error('rich depth');
        if(node.nodeType===3)return node.nodeValue?[text(node.nodeValue)]:[];
        if(node.nodeType!==1||node.matches(excluded)||node.ownerDocument.defaultView.getComputedStyle(node).display==='none')return [];
        const tag=node.localName.toLowerCase();
        if(tag==='math')return math(node,depth);
        if(node.matches('.katex')&&node.querySelector('math'))return math(node.querySelector('math'),depth);
        if(node.hasAttribute('data-markdown-copy-text')){
          const editor=node.querySelector('[contenteditable="true"]'),content=editor?children(editor,depth):[];
          return [element('section',content.length?content:[text(node.getAttribute('data-markdown-copy-text'))],{},'writing')];
        }
        if(tag==='pre'){
          const code=node.querySelector('code')||node,language=code.getAttribute('data-language')||code.className.match?.(/(?:^|\s)language-([\w.+#-]+)/)?.[1]||node.getAttribute('data-language')||'';
          const attrs=/^[\w.+#-]{1,40}$/.test(language)?{language}:{};
          return [element('pre',[element('code',[text(code.textContent||'')],attrs)])];
        }
        if(tag==='input')return node.type==='checkbox'?[text(node.checked?'☑ ':'☐ ')]:[];
        if(tag==='img'&&(node.closest('a[data-testid="chatgpt-citation"],a[data-citation-id]')||node.getAttribute('role')==='presentation'||Number(node.getAttribute('width'))>0&&Number(node.getAttribute('width'))<=32&&Number(node.getAttribute('height'))>0&&Number(node.getAttribute('height'))<=32))return [];
        if(['img','canvas','iframe','video','audio','object','embed'].includes(tag)||tag==='svg'&&(node.getAttribute('role')==='img'||/^graphics/.test(node.getAttribute('role')||'')||node.querySelector('text,foreignObject')||Number(node.getAttribute('width'))>100)){
          return [element('p',[text((node.getAttribute('alt')||node.getAttribute('aria-label')||'图片或交互内容')+'（请在原会话查看）')],{},'unsupported')];
        }
        if(tag==='svg')return [];
        const content=children(node,depth);if(!tags.has(tag))return content;
        const attrs={};let variant;
        if(tag==='a'){
          const raw=node.getAttribute('href');
          try{if(raw){const url=new URL(raw,node.ownerDocument.baseURI);if(/^https?:$/.test(url.protocol)&&!url.username&&!url.password&&url.href.length<=4000)attrs.href=budget(url.href);}}catch(_){}
          const title=node.getAttribute('title')||node.getAttribute('aria-label');if(title)attrs.title=budget(title.slice(0,1200));
          if(node.matches('[data-testid="chatgpt-citation"],[data-citation-id]'))variant='citation';
          if(!content.length)content.push(text(title||attrs.href||'原网页链接'));
          if(raw?.startsWith('sandbox:'))content.push(text('（附件请在原会话下载）'));
        }
        for(const key of tag==='ol'?['start']:tag==='li'?['value']:['th','td'].includes(tag)?['colspan','rowspan']:[]){const value=node.getAttribute(key);if(value!==null)attrs[key]=Number(value);}
        if(['th','td'].includes(tag)){const align=node.getAttribute('align')||node.style.textAlign;if(['left','center','right'].includes(align))attrs.align=align;}
        return [element(tag,content,attrs,variant)];
      }
      try{const nodes=read(root,0);return nodes.length?{version:1,nodes}:null;}catch(_){return null;}
    }
    identity(el){const owner=el?.closest('[data-chatgpt-selection-message-id],[data-chatgpt-search-message-ids],[data-message-id],[data-turn-id]');return el?.getAttribute('data-message-id')||el?.getAttribute('data-chatgpt-search-message-ids')||el?.getAttribute('data-chatgpt-selection-message-id')||el?.querySelector('[data-chatgpt-selection-message-id]')?.getAttribute('data-chatgpt-selection-message-id')||owner?.getAttribute('data-chatgpt-selection-message-id')||owner?.getAttribute('data-chatgpt-search-message-ids')||owner?.getAttribute('data-message-id')||owner?.getAttribute('data-turn-id')||el?.querySelector('[data-message-id]')?.getAttribute('data-message-id')||'';}
    value(el){return String(el && ('value' in el?el.value:el.innerText||el.textContent)||'').trim();}
    busy(){return !!this.first('main button[data-testid="stop-button"],main button[aria-label="停止"],main button[aria-label="停止生成"],main button[aria-label="Stop generating"],main button[aria-label="Stop streaming"]')||Array.from(this.doc.querySelectorAll('main [data-d-component="shimmer-text"]')).some(el=>this.visible(el)&&/^(Thinking|Working|Searching|正在思考|思考中|正在搜索|搜索中|正在处理)(?:\b|[.·…\s]|$)/i.test(this.text(el)));}
    sendButton(){return this.first('main button[data-testid="send-button"],main button[aria-label="发送"],main button[aria-label="发送提示"],main button[aria-label="发送消息"],main button[aria-label="Send prompt"],main button[aria-label="Send message"]');}
    turns(role){
      if(this.turnCache?.[role])return this.turnCache[role];
      const roleSelector='[data-message-author-role="'+role+'"],[data-turn="'+role+'"]';
      const excluded='[hidden],[aria-hidden="true"],[class~="group/agent-activity"],[data-message-channel="analysis"],[data-message-channel="reasoning"],[data-channel="analysis"],[data-channel="reasoning"],nav,aside,form,[contenteditable="true"]';
      const bodyMarker=role==='user'?'[data-user-message-bubble]':'[data-markdown-text-style="assistant-message"]';
      const root=this.doc.querySelector('main')||this.doc.querySelector('[role="main"]');
      if(!root)return [];
      const found=new Set();
      for(const el of root.querySelectorAll(roleSelector+','+bodyMarker+',h4,h5,h6,[role="heading"],[data-conversation-role="'+role+'"]')){
        if(el.closest(excluded))continue;
        let node=el;
        if(!el.matches(roleSelector+','+bodyMarker)){
          const labelled=el.getAttribute('data-conversation-role')===role;
          if(!labelled&&el.closest('.markdown,.prose,[data-markdown-text-style],[data-user-message-bubble],[data-message-content]'))continue;
          const label=(el.textContent||'').trim();
          if(!labelled&&!(role==='user'?/^(?:你說|你说|您说|您說|You said)\s*[:：]?$/i:/^(?:ChatGPT\s*(?:说|說)|ChatGPT said)\s*[:：]?$/i).test(label))continue;
          if(el.matches('h4,h5,h6,[role="heading"]')){
            node=el.nextElementSibling;
            while(node&&node.matches('.sr-only,[role="status"],[hidden],[aria-hidden="true"]'))node=node.nextElementSibling;
            if(!node||node.matches('h4,h5,h6,[role="heading"]')||node.closest(excluded))continue;
          }
        }
        const outer=node.closest(roleSelector);found.add(outer||node);
      }
      // A conversation can use different markup in old and newly mounted turns.
      // Merge in document order, then discard nested copies of the same turn.
      const turns=Array.from(found).filter(node=>{for(let parent=node.parentElement;parent&&parent!==root;parent=parent.parentElement)if(found.has(parent))return false;return true;})
        .sort((a,b)=>a===b?0:a.compareDocumentPosition(b)&4?-1:1);
      if(this.turnCache)this.turnCache[role]=turns;return turns;
    }
    last(role){return this.turns(role).at(-1)||null;}
    model(){const button=this.first('main button[data-testid="model-switcher-dropdown-button"],main button[aria-label="选择 ChatGPT 模型"],main button[aria-label="Model selector"]');return this.text(button).split('\n').map(s=>s.trim()).filter(Boolean).slice(0,2).join(' · ').slice(0,200);}
    state(){const composer=this.composer();return {protocol:9,composer:!!composer,draft:!!this.value(composer),busy:this.busy(),model:this.model()};}
    normalize(text){return text.replace(/[\u0000-\u0008\u000e-\u001f\u200b\u2060\ufeff]/g,'').replace(/\s+/g,' ').trim();}
    prepare(prompt){
      const field=this.composer();if(!field)throw Object.assign(new Error(),{code:'composer_missing'});
      if(this.value(field))throw Object.assign(new Error(),{code:'draft_present'});
      if(this.busy())throw Object.assign(new Error(),{code:'page_busy'});
      // Require recognizable public DOM markers before changing the webpage.
      if(!this.last('user'))throw Object.assign(new Error(),{code:'unrecognized_thread'});
      const users=this.turns('user'),assistants=this.turns('assistant');
      const baseline={user:users.at(-1),userText:this.userText(users.at(-1)),userIds:new Set(users.map(el=>this.identity(el)).filter(Boolean)),users:new Set(users),assistant:assistants.at(-1),assistantText:this.text(assistants.at(-1)),assistantIds:new Set(assistants.map(el=>this.identity(el)).filter(Boolean)),assistants:new Set(assistants)};
      field.focus();
      if(field.tagName==='TEXTAREA'){
        const setter=Object.getOwnPropertyDescriptor(this.doc.defaultView.HTMLTextAreaElement.prototype,'value').set;setter.call(field,prompt);field.dispatchEvent(new this.doc.defaultView.Event('input',{bubbles:true}));
      }else{
        const selection=this.doc.defaultView.getSelection(),range=this.doc.createRange();range.selectNodeContents(field);selection.removeAllRanges();selection.addRange(range);
        if(!this.doc.execCommand('insertText',false,prompt))throw Object.assign(new Error(),{code:'composer_missing'});
        field.dispatchEvent(new this.doc.defaultView.InputEvent('input',{bubbles:true,inputType:'insertText',data:prompt}));
      }
      if(this.normalize(this.value(field))!==this.normalize(prompt))throw Object.assign(new Error(),{code:'send_not_confirmed'});
      return baseline;
    }
    submitted(baseline,prompt){
      const users=this.turns('user'),matches=users.filter(user=>{
        const id=this.identity(user),known=id?baseline.userIds.has(id):baseline.users.has(user)||users.length<=baseline.users.size;
        return !known&&this.normalize(this.userText(user))===this.normalize(prompt);
      });
      if(matches.length!==1)return false;
      baseline.submittedUser=matches[0];baseline.submittedUserId=this.identity(matches[0]);return true;
    }
    response(user){
      if(!user?.isConnected)return null;
      const follows=(a,b)=>a.isConnected&&b.isConnected&&!!(a.compareDocumentPosition(b)&4);
      const next=this.turns('user').find(candidate=>follows(user,candidate));
      const answer=this.turns('assistant').filter(candidate=>follows(user,candidate)&&(!next||follows(candidate,next))).at(-1);
      if(!answer)return null;
      const body=answer, marker='[data-markdown-text-style="assistant-message"],.markdown,.prose,[data-message-content]';
      let cached=this.answers.get(body);
      if(!cached){
        for(const [node,value] of this.answers)if(!node.isConnected){value.observer.disconnect();this.answers.delete(node);}
        cached={dirty:true,observer:new this.doc.defaultView.MutationObserver(()=>{cached.dirty=true;})};
        cached.observer.observe(body,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['hidden','aria-hidden','class','style','href','data-markdown-copy-text']});this.answers.set(body,cached);
      }
      if(cached.observer.takeRecords().length)cached.dirty=true;
      if(cached.dirty){
        const skip='[class~="group/agent-activity"],[hidden],[aria-hidden="true"],[data-message-channel="analysis"],[data-message-channel="reasoning"],[data-channel="analysis"],[data-channel="reasoning"]';
        const blocks=body.matches(marker)?[body]:Array.from(body.querySelectorAll(marker)).filter(el=>!el.closest(skip)&&!(el.parentElement?.closest(marker)&&body.contains(el.parentElement.closest(marker))));
        if(!blocks.length)blocks.push(body);
        const fragments=blocks.map(el=>this.richContent(el));cached.rich=fragments.every(Boolean)?{version:1,nodes:fragments.flatMap(part=>part.nodes)}:null;
        const plain=node=>typeof node.text==='string'?node.text:node.children.map(plain).join('\n');
        cached.text=blocks.map(el=>this.contentText(el)).filter(Boolean).join('\n\n')||(cached.rich?cached.rich.nodes.map(plain).join('\n').trim():'');cached.dirty=false;
      }
      const {rich,text}=cached;
      return {node:answer,text,rich,error:Array.from(answer.querySelectorAll('[role="alert"],[data-testid="conversation-turn-error"]')).some(el=>this.visible(el)&&(el.hasAttribute('data-testid')||/出错|重试|something went wrong|error generating/i.test(this.text(el))))};
    }
    answer(baseline){
      const user=baseline.submittedUserId?this.turns('user').find(candidate=>this.identity(candidate)===baseline.submittedUserId):baseline.submittedUser;
      const answer=this.response(user);if(!answer)return null;
      const id=this.identity(answer.node);if(id?baseline.assistantIds.has(id):baseline.assistants.has(answer.node))return null;
      return answer;
    }
    progressScope(baseline){
      const user=baseline.submittedUserId?this.turns('user').find(candidate=>this.identity(candidate)===baseline.submittedUserId):baseline.submittedUser;
      if(!user?.isConnected)return null;
      const follows=(a,b)=>a.isConnected&&b.isConnected&&!!(a.compareDocumentPosition(b)&4);
      const next=this.turns('user').find(candidate=>follows(user,candidate));
      return {user,inTurn:el=>follows(user,el)&&(!next||follows(el,next))};
    }
    async revealProgress(baseline){
      const scope=this.progressScope(baseline);if(!scope)return;
      // Only the public Work activity disclosure shown as “用时 …” / “Worked for …”.
      // Never open tool details, reasoning panels, or unrelated conversation turns.
      baseline.openedProgress ||= new WeakSet();
      const button=Array.from(this.doc.querySelectorAll('main button[aria-expanded="false"]')).find(el=>scope.inTurn(el)&&this.visible(el)&&!baseline.openedProgress.has(el)&&el.parentElement.matches('[class~="text-size-chat"][class~="text-secondary"]')&&el.querySelector('.tabular-nums')&&/^(用时\s*\d|Worked for\s+\d)/i.test(this.text(el))&&!el.closest('[class~="group/agent-activity"],[data-message-channel="analysis"],[data-message-channel="reasoning"],[data-channel="analysis"],[data-channel="reasoning"]'));
      if(!button)return;
      baseline.openedProgress.add(button);
      await new Promise(resolve=>{
        let timer;
        const finish=()=>{observer.disconnect();this.doc.defaultView.clearTimeout(timer);resolve();};
        const observer=new this.doc.defaultView.MutationObserver(()=>{if(Array.from(this.doc.querySelectorAll('main [class~="group/agent-activity"]')).some(scope.inTurn))finish();});
        observer.observe(button.parentElement.parentElement,{childList:true,subtree:true});
        timer=this.doc.defaultView.setTimeout(finish,350);button.click();
      });
      this.beginRead();
    }
    progress(baseline){
      const scope=this.progressScope(baseline);
      if(!scope)return {phase:'waiting',label:'',summaries:[],entries:[]};
      const privateSelector='[data-message-channel="analysis"],[data-message-channel="reasoning"],[data-channel="analysis"],[data-channel="reasoning"]';
      const group='main [class~="group/agent-activity"]';
      // DOM order preserves commentary → tool activity → next commentary.
      const nodes=this.doc.querySelectorAll(group+' [data-markdown-text-style="assistant-message"],'+group+' [data-local-conversation-item-target-ids]');
      baseline.progressEntries ||= new Map();
      baseline.progressAliases ||= new Map();const seen=new Set();
      let ordinal=0;
      for(const node of nodes){
        if(!scope.inTurn(node)||!this.visible(node)||node.closest(privateSelector))continue;
        const activity=node.hasAttribute('data-local-conversation-item-target-ids');
        if(activity&&node.parentElement.closest('[data-local-conversation-item-target-ids]'))continue;
        if(!activity&&node.closest('[data-local-conversation-item-target-ids]'))continue;
        const button=activity?node.querySelector('button[data-d-component="pressable"][aria-label]'):null;
        if(activity&&(!button||!this.visible(button)))continue;
        // The activity button's accessible label is the same public summary as
        // its decorative text. Do not recurse into expanded tool outputs.
        const raw=activity?button.getAttribute('aria-label'):this.contentText(node);
        const text=String(raw||'').replace(/[\u2066-\u2069]/g,'').trim();if(!text)continue;
        const kind=activity?'activity':'commentary';
        const sourceId=(kind+':'+(node.getAttribute('data-local-conversation-item-target-ids')||node.getAttribute('data-selected-text-overlay-target')||this.identity(node)||ordinal)).slice(0,200);ordinal++;
        const value=text.length>6000?text.slice(0,5999)+'…':text;
        let id=baseline.progressAliases.get(sourceId)||sourceId;
        // Expanding completed Work activity can remount commentary with new
        // overlay IDs. Keep its already displayed row rather than duplicate it.
        if(!baseline.progressEntries.has(id))id=Array.from(baseline.progressEntries.values()).find(item=>!seen.has(item.id)&&item.kind===kind&&item.text===value)?.id||id;
        seen.add(id);baseline.progressAliases.set(sourceId,id);
        baseline.progressEntries.set(id,{id,kind,text:value});
      }
      let size=0;const entries=[];
      for(const item of Array.from(baseline.progressEntries.values()).slice(-80).reverse()){if(size+item.text.length>120000)break;size+=item.text.length;entries.unshift(item);}
      baseline.progressEntries=new Map(entries.map(item=>[item.id,item]));
      baseline.progressAliases=new Map(Array.from(baseline.progressAliases).filter(([,id])=>baseline.progressEntries.has(id)).slice(-240));
      const labels=Array.from(this.doc.querySelectorAll('main button[aria-expanded]')).filter(el=>scope.inTurn(el)&&this.visible(el)&&!el.closest(privateSelector)).map(el=>this.text(el)).filter(text=>text.length<=200&&/^(用时\s*\d|Worked for\s+\d)/i.test(text));
      return {phase:this.response(scope.user)?.text?'answering':this.busy()?'thinking':'waiting',label:labels.at(-1)||'',entries,summaries:entries.filter(item=>item.kind==='commentary').slice(-20).map(item=>item.text.slice(0,3000))};
    }
    latest(baseline){
      if(this.busy())throw Object.assign(new Error(),{code:'page_busy'});
      const user=this.last('user'),answer=this.response(user),question=this.userText(user);
      if(!user||!question)throw Object.assign(new Error(),{code:'thread_unreadable'});
      if(baseline?.submittedUser&&baseline.submittedUser!==user&&!(baseline.submittedUserId&&baseline.submittedUserId===this.identity(user)&&baseline.question===this.normalize(question)))throw Object.assign(new Error(),{code:'latest_changed'});
      if(answer?.error)throw Object.assign(new Error(),{code:'web_answer_error'});
      if(!answer?.text)throw Object.assign(new Error(),{code:'answer_pending'});
      return {question,text:answer.text,rich:answer.rich,progress:{...this.progress(baseline||{submittedUser:user}),phase:'complete',elapsedMs:0},userId:this.identity(user),answerId:this.identity(answer.node)};
    }
  }
  window.ManuscriptOriginalPage=OriginalPage;
})();
