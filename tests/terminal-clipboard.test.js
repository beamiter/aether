import test from 'node:test';
import assert from 'node:assert/strict';
import {installTerminalClipboard} from '../web/terminal-clipboard.js';
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function harness(saved=null,readSaved=null){
 const elements=new Map(),events=new Map(),calls=[],requests=[],entries=new Map();
 if(saved!==null)entries.set('aether.osc52-write.v1',saved);
 if(readSaved!==null)entries.set('aether.osc52-read.v1',readSaved);
 const el=id=>{if(!elements.has(id))elements.set(id,{checked:false,handlers:{},textContent:'',addEventListener(name,fn){this.handlers[name]=fn;},showModal(){this.open=true;},close(){this.open=false;}});return elements.get(id);};
 let owner={session:'a'.repeat(32),epoch:1,generation:1},sshView=null,writable=true,focused=true,interval;
 const document={querySelector:el,hidden:false,hasFocus:()=>focused,addEventListener(name,fn){events.set(name,fn);}};
 const invoke=async(name,args)=>{calls.push([name,args]);if(name==='begin_terminal_clipboard_scope')return 'f'.repeat(32);requests.push(args);return false;};
 const controller=installTerminalClipboard(document,{invoke,getOwner:()=>owner,getSshView:()=>sshView,canWrite:()=>writable,
  windowEvents:{addEventListener:(name,fn)=>events.set(name,fn)},storage:{getItem:key=>entries.get(key),setItem:(key,value)=>entries.set(key,value)},interval:fn=>{interval=fn;}});
 return {el,document,requests,entries,controller,interval:()=>interval(),focus(value){focused=value;events.get(value?'focus':'blur')?.();},
  readonly(){writable=false;controller.updateOwner();},replace(){owner={...owner,generation:2};controller.updateOwner();},
  selectSsh(view){sshView=view;controller.updateOwner();},
  applySsh(write,read){
   el('#terminal-clipboard-open').handlers.click();
   el('#terminal-clipboard-ssh-write').checked=write;
   el('#terminal-clipboard-ssh-read').checked=read;
   el('#terminal-clipboard-form').handlers.submit({preventDefault(){}});
  },
  save(value){el('#terminal-clipboard-enabled').checked=value;el('#terminal-clipboard-form').handlers.submit({preventDefault(){}});},
  read(value){el('#terminal-clipboard-read').checked=value;el('#terminal-clipboard-form').handlers.submit({preventDefault(){}});}};
}

test('OSC52 starts write-disabled and permission is an explicit persisted choice',async()=>{
 const h=harness();await tick();assert.equal(h.requests[0].enabled,false);
 h.save(true);await tick();assert.equal(h.requests.at(-1).enabled,true);
 assert.equal(h.entries.get('aether.osc52-write.v1'),'true');
 h.save(false);await tick();assert.equal(h.requests.at(-1).enabled,false);
 assert.ok(h.requests.at(-1).sequence>h.requests[0].sequence);
});

test('blur, read-only views and new owner generations refresh authorization without reading clipboard',async()=>{
 const h=harness('true');await tick();assert.equal(h.requests.at(-1).enabled,true);
 h.interval();await tick();assert.equal(h.requests.at(-1).refresh,false);
 h.focus(false);await tick();assert.equal(h.requests.at(-1).enabled,false);assert.equal(h.requests.at(-1).refresh,true);
 h.focus(true);await tick();assert.equal(h.requests.at(-1).enabled,true);
 h.replace();await tick();assert.equal(h.requests.at(-1).owner.generation,2);assert.equal(h.requests.at(-1).refresh,true);
 h.readonly();await tick();assert.equal(h.requests.at(-1).enabled,false);
 assert.ok(h.requests.every(request=>!Object.hasOwn(request,'text')));
});

test('a visibility boundary supersedes an in-flight allow request immediately',async()=>{
 const elements=new Map(),events=new Map(),requests=[];
 const el=id=>{if(!elements.has(id))elements.set(id,{addEventListener(){},textContent:''});return elements.get(id);};
 let writable=true;
 const document={querySelector:el,hidden:false,hasFocus:()=>true,addEventListener:(name,fn)=>events.set(name,fn)};
 installTerminalClipboard(document,{invoke:(command,args)=>{
  if(command==='begin_terminal_clipboard_scope')return Promise.resolve('a'.repeat(32));
  requests.push(args);return new Promise(()=>{});
 },getOwner:()=>({session:'b'.repeat(32),epoch:1,generation:1}),canWrite:()=>writable,
 storage:{getItem:()=> 'true'},interval(){},windowEvents:{}});
 await tick();assert.equal(requests.length,1);assert.equal(requests[0].enabled,true);
 writable=false;events.get('click')();
 assert.equal(requests.length,2);assert.equal(requests[1].enabled,false);
 assert.ok(requests[1].sequence>requests[0].sequence);
});


test('read consent is separately persisted and never follows write consent implicitly',async()=>{
 const h=harness();await tick();assert.equal(h.requests.at(-1).readEnabled,false);
 h.save(true);await tick();assert.equal(h.requests.at(-1).enabled,true);assert.equal(h.requests.at(-1).readEnabled,false);
 h.save(false);h.read(true);await tick();assert.equal(h.requests.at(-1).enabled,false);assert.equal(h.requests.at(-1).readEnabled,true);
 assert.equal(h.entries.get('aether.osc52-read.v1'),'true');assert.equal(h.entries.get('aether.osc52-write.v1'),'false');
 h.focus(false);await tick();assert.equal(h.requests.at(-1).readEnabled,false);
 h.focus(true);await tick();assert.equal(h.requests.at(-1).readEnabled,true);
 h.replace();await tick();assert.equal(h.requests.at(-1).refresh,true);
 h.readonly();await tick();assert.equal(h.requests.at(-1).readEnabled,false);
 assert.ok(h.requests.every(request=>!Object.hasOwn(request,'text')));
});

test('built-in SSH starts denied even with both local permissions and refreshes on exact view changes',async()=>{
 const h=harness('true','true');
 await tick();
 assert.equal(h.requests.at(-1).enabled,true);
 assert.equal(h.requests.at(-1).readEnabled,true);
 assert.equal(Object.hasOwn(h.requests.at(-1),'sshView'),false);

 const view='1'.repeat(32), other='2'.repeat(32);
 h.selectSsh(view);await tick();
 assert.equal(h.requests.at(-1).sshView,view);
 assert.equal(h.requests.at(-1).enabled,false);
 assert.equal(h.requests.at(-1).readEnabled,false);
 h.applySsh(true,false);await tick();
 assert.equal(h.requests.at(-1).enabled,true);
 assert.equal(h.requests.at(-1).readEnabled,false);
 h.applySsh(false,true);await tick();
 assert.equal(h.requests.at(-1).enabled,false);
 assert.equal(h.requests.at(-1).readEnabled,true);
 assert.equal(h.entries.get('aether.osc52-ssh-write.v1'),'false');
 assert.equal(h.entries.get('aether.osc52-ssh-read.v1'),'true');
 assert.equal(h.entries.get('aether.osc52-write.v1'),'true');
 assert.equal(h.entries.get('aether.osc52-read.v1'),'true');

 h.selectSsh(other);await tick();
 assert.equal(h.requests.at(-1).sshView,other);
 assert.equal(h.requests.at(-1).refresh,true);
 h.focus(false);await tick();
 assert.equal(h.requests.at(-1).readEnabled,false);
 h.selectSsh(null);h.focus(true);await tick();
 assert.equal(Object.hasOwn(h.requests.at(-1),'sshView'),false);
 assert.equal(h.requests.at(-1).enabled,true);
 assert.equal(h.requests.at(-1).readEnabled,true);
 assert.ok(h.requests.every(request=>!Object.hasOwn(request,'text')));
});
