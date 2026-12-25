import test from 'node:test';
import assert from 'node:assert/strict';
import {installLayoutDirectories} from '../web/layout-directories.js';
const owner={session:'a'.repeat(32),epoch:1,generation:1};
const tabs=[1,2,3].map(epoch=>({epoch,session:epoch.toString(16).padStart(32,'0')}));
const rows=tabs.map(tab=>({...tab,cwd:`/work/${tab.epoch}`}));
function harness(){
 let current=owner,retained=tabs,resolve;
 const changes=[],calls=[],scheduled=[];
 const service=installLayoutDirectories({getOwner:()=>current,getTabs:()=>retained,
  invoke:async(command,args)=>{calls.push({command,args});return await new Promise(done=>{resolve=done;});},
  onDirectories:value=>changes.push(value),interval(){},delay:fn=>scheduled.push(fn)});
 return {service,changes,calls,scheduled,answer:value=>resolve(value),
  owner:value=>{current=value;},tabs:value=>{retained=value;}};
}

test('all retained tab directories are checkpointed, including parked readonly views',async()=>{
 const h=harness();h.owner(null);
 const pending=h.service.refresh();h.answer(rows);await pending;
 assert.deepEqual(h.changes,[rows]);
 assert.deepEqual(h.calls[0].args.tabs,tabs);
 assert.equal(h.calls[0].args.owner,null);
});

test('retired owner or changed roster cannot overwrite the new checkpoint',async()=>{
 for(const change of [h=>h.owner({...owner,generation:2}),h=>h.tabs(tabs.slice(1))]){
  const h=harness(),pending=h.service.refresh();change(h);h.answer(rows);await pending;
  assert.deepEqual(h.changes,[]);
 }
});

test('directory probes debounce and malformed native metadata is refused',async()=>{
 const h=harness();h.service.request();h.service.request();assert.equal(h.scheduled.length,1);
 const pending=h.service.refresh();h.answer([{...rows[0],cwd:'relative'}]);await pending;
 assert.deepEqual(h.changes,[]);
});

test('title changes coalesce without probing on every frame and respect the active owner',async()=>{
 const h=harness();
 for(const invalid of ['2', -1, 0x100000000, undefined, {}, null])
   h.service.titleChanged(owner,invalid);
 h.service.titleChanged({...owner,generation:2},1);
 assert.equal(h.scheduled.length,0);
 h.service.titleChanged(owner,1);
 h.service.titleChanged(owner,2);
 h.service.titleChanged(owner,2);
 assert.equal(h.scheduled.length,1);
 h.scheduled.shift()();
 assert.equal(h.calls.length,1);
 h.service.titleChanged(owner,2);
 assert.equal(h.scheduled.length,0);
 h.answer(rows);
 await new Promise(resolve=>setImmediate(resolve));
 h.service.titleChanged(owner,3);
 assert.equal(h.scheduled.length,1);
 const next={...owner,generation:2};
 h.owner(next);
 h.scheduled.shift()();
 h.service.titleChanged(next,3);
 assert.equal(h.scheduled.length,1);
 h.answer(rows);
});
