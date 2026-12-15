(function(){
  'use strict';var f=new URLSearchParams(location.hash.slice(1));
  if(f.get('token'))sessionStorage.setItem('review-bridge',f.get('token'));
  if(f.get('host'))sessionStorage.setItem('review-host',f.get('host'));
  document.getElementById('message').textContent=(f.get('message')||'请返回侧栏重试。').slice(0,2000);
  if(location.hash)history.replaceState(null,'',location.pathname);
})();
