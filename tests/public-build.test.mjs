import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {BrowserLink} from '../src/browser-link.mjs';
import {checkPackageFiles} from '../scripts/package-files.mjs';
import {deployWPSAddon} from '../scripts/wps-registration.mjs';
import {VERSION} from '../src/server.mjs';
import {randomBytes} from 'node:crypto';

const root=fileURLToPath(new URL('../',import.meta.url));
async function sandbox(t){
  const path=await mkdtemp(join(tmpdir(),'review-test-'));
  t.after(()=>rm(path,{recursive:true,force:true}));
  return path;
}

test('fresh profiles have no target and cannot accept a poll for another chat',async t=>{
  const path=await sandbox(t);
  const link=new BrowserLink(path);
  assert.equal((await link.state()).url,'');
  const url='https://chatgpt.com/c/example-chat-test';
  await assert.rejects(link.poll({url}),{code:'wrong_conversation'});
  await assert.rejects(link.configure({url:'https://example.org/c/example-chat-test'}));
  await link.configure({url});
  const {code}=await link.pairing();
  const reloaded=new BrowserLink(path);
  assert.equal((await reloaded.state()).url,url);
  assert.equal(await reloaded.authorize(code),true);
  await reloaded.revoke();
  assert.equal(await reloaded.authorize(code),false);
});

test('a clean installation produces matching WPS entries and leaves source unconfigured',async t=>{
  const addonsDirectory=await sandbox(t);
  await checkPackageFiles(root);
  const token=randomBytes(32).toString('hex');
  const target=await deployWPSAddon({sourceDirectory:root,addonsDirectory,connection:{origin:'http://127.0.0.1:58931',token}});
  const entry=await readFile(join(target,'js/main.js'),'utf8');
  assert.equal(entry,await readFile(join(target,'main.js'),'utf8'));
  assert.ok(entry.includes(token));
  assert.ok(entry.includes('WPS Manuscript Review '+VERSION));
  assert.ok((await readFile(join(target,'index.html'),'utf8')).includes('js/main.js?v='+VERSION));
  for(const file of ['web/linked.html','web/linked.js','src/browser-link.mjs']){
    const source=await readFile(join(root,file),'utf8');
    assert.ok(!source.includes(token));
    assert.doesNotMatch(source,/chatgpt[.]com[/](?:g[/][^/]+[/])?c[/][a-zA-Z0-9-]{10}/);
  }
});
