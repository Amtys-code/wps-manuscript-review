(function(){
  'use strict';
  // Some WPS WebViews expose AbortController but lack newer AbortSignal helpers.
  if(typeof AbortSignal==='undefined'||typeof AbortController==='undefined')return;
  if(typeof AbortSignal.timeout!=='function')AbortSignal.timeout=function(ms){
    var c=new AbortController();setTimeout(function(){c.abort();},ms);return c.signal;
  };
  if(typeof AbortSignal.prototype.throwIfAborted!=='function')AbortSignal.prototype.throwIfAborted=function(){
    if(this.aborted)throw this.reason||new DOMException('已停止操作','AbortError');
  };
})();
