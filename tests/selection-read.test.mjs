import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
const code=await readFile(new URL('../web/selection.js',import.meta.url),'utf8');
function setup(){
  const timers=[],calls=[];let enabled=true,clickActive=false,failure='';
  const context={URLSearchParams,Date,Promise,sessionStorage:{getItem(){return null;},setItem(){}},setTimeout(fn){timers.push(fn);},
    ManuscriptWps:{readSelection(include){assert.equal(clickActive,false,'native bridge entered during click dispatch');calls.push(include);if(failure)throw Error(failure);return{text:'独立测试选段',surrounding:include?'虚构上下文':''};}}};
  context.window=context;vm.createContext(context);vm.runInContext(code,context);
  const selection=context.ManuscriptSelection.create({hostId:'test_host',isEnabled:()=>enabled,api:async()=>{throw Error('unexpected network');}});
  return{selection,timers,calls,click(fn){clickActive=true;try{return fn();}finally{clickActive=false;}},enable(value){enabled=value;},fail(value){failure=value;},run(){assert.ok(timers.length);timers.shift()();}};
}
test('sidebar read leaves click dispatch before calling the native bridge',async()=>{
  const s=setup();assert.equal(s.timers.length,0);
  const pending=s.click(()=>s.selection.read(true));
  assert.deepEqual(s.calls,[]);assert.equal(s.timers.length,1);
  s.run();const result=await pending;assert.equal(result.text,'独立测试选段');assert.equal(result.surrounding,'虚构上下文');
});
test('duplicate clicks share one read; another completed turn can read again',async()=>{
  const s=setup(),first=s.selection.read(false),second=s.selection.read(false);
  assert.equal(first,second);assert.equal(s.timers.length,1);s.run();await first;
  const third=s.selection.read(false);s.run();await third;assert.deepEqual(s.calls,[false,false]);
});
test('pausing after queueing prevents a native call',async()=>{
  const s=setup(),pending=s.selection.read(false),check=assert.rejects(pending,/助手已暂停/);
  s.enable(false);s.run();await check;assert.deepEqual(s.calls,[]);
});
test('a failed read releases the guard and preserves the selection error',async()=>{
  const s=setup();s.fail('empty_selection');
  const pending=s.selection.read(false),check=assert.rejects(pending,/empty_selection/);s.run();await check;
  s.fail('');const next=s.selection.read(false);s.run();assert.equal((await next).text,'独立测试选段');
});
test('unavailable bridge retains the existing recovery guidance',async()=>{
  const s=setup();s.fail('wps_unavailable');
  const pending=s.selection.read(false),check=assert.rejects(pending,/顶部“书稿审阅 → 读取选中段落”/);s.run();await check;
});
