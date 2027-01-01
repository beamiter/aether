import test from 'node:test';import assert from 'node:assert/strict';import {followsTerminalCaret,imeCaretGeometry} from '../web/ime-geometry.js';
function fixture(){
 const owner={session:'owned',epoch:1,generation:2};let removed=0,appended=0;
 const element={isConnected:true,getBoundingClientRect:()=>({left:69,top:322.5,width:72,height:24})};
 Object.defineProperty(element,'value',{get(){assert.fail('preedit must never be read');}});
 const document={hidden:false,activeElement:element,body:{append(){appended++;}},
  createElement:()=>({style:{},firstChild:{},remove(){removed++;}}),
  createRange:()=>({setStart(_,offset){assert.equal(offset,0);},collapse(value){assert.equal(value,true);},getBoundingClientRect:()=>({x:69,y:323.5,width:0,height:21})})};
 const window={innerWidth:1100,innerHeight:760,getComputedStyle:()=>({font:'18px / 24px monospace',letterSpacing:'normal'})};
 return {owner,element,document,window,layout:'42',composing:true,request:9,count:()=>[appended,removed]};
}
test('uses measured line caret rather than textarea CSS box and leaves preedit untouched',()=>{
 const f=fixture();assert.deepEqual(imeCaretGeometry(f),{owner:f.owner,layout:'42',request:9,rect:{x:69,y:323.5,width:1,height:21},viewport:{width:1100,height:760}});assert.deepEqual(f.count(),[1,1]);
});
test('unfocused, detached, hidden, ownerless or inactive views cannot publish geometry',()=>{
 for(const mutate of [f=>f.owner=null,f=>f.composing=false,f=>f.element.isConnected=false,f=>f.document.hidden=true,f=>f.document.body=null,f=>f.document.activeElement={}]){
  const f=fixture();mutate(f);assert.equal(imeCaretGeometry(f),null);assert.deepEqual(f.count(),[0,0]);
 }
});
test('a failed Range measure removes its mirror',()=>{
 const f=fixture();f.document.createRange=()=>{throw Error('measurement');};assert.throws(()=>imeCaretGeometry(f),/measurement/);assert.deepEqual(f.count(),[1,1]);
});

test('a focused local full-screen editor publishes its caret before the first IME update',()=>{
 const f=fixture(), frame={session:f.owner.session,epoch:f.owner.epoch,screen:'alternate',cursor_visible:true,layout:42};
 f.composing=false;
 const read=()=>imeCaretGeometry({...f,frame});
 assert.equal(imeCaretGeometry({...f,frame,layout:43}),null);
 assert.deepEqual(read().rect,{x:69,y:323.5,width:1,height:21});
 f.element.getBoundingClientRect=()=>({left:413,top:418,width:72,height:24});
 const create=f.document.createRange;
 f.document.createRange=()=>({...create(),getBoundingClientRect:()=>({x:413,y:419,width:0,height:21})});
 assert.deepEqual(read().rect,{x:413,y:419,width:1,height:21});
 f.document.activeElement={};
 assert.equal(read(),null);
 assert.deepEqual(f.count(),[2,2]);
});

test('a retired frame, primary shell or hidden caret cannot refresh idle IME geometry',()=>{
 const {owner}=fixture(), frame={session:owner.session,epoch:owner.epoch,screen:'alternate',cursor_visible:true,layout:42};
 assert.equal(followsTerminalCaret(null,frame),false);
 assert.equal(followsTerminalCaret(owner,null),false);
 for(const change of [{session:'other'},{epoch:2},{screen:'primary'},{cursor_visible:false},{layout:null}]){
  assert.equal(followsTerminalCaret(owner,{...frame,...change}),false);
 }
});

test('IME caret probes share one empty isolated host per connected body and remove even failed probes',()=>{
 const f=fixture();
 const hosts=[],children=new Set(),create=f.document.createElement;
 function replaceBody(){
  f.document.body={append(host){host.parentNode=this;hosts.push(host);}};
 }
 replaceBody();
 f.document.createElement=()=>{
  const node=create(),remove=node.remove;
  node.attachShadow=({mode})=>{
   assert.equal(mode,'closed');
   assert.equal(node.inert,true);
   assert.equal(node.style.display,'contents');
   return {host:node,append(probe){assert.equal(probe.textContent,'x');children.add(probe);}};
  };
  node.setAttribute=(name,value)=>assert.deepEqual([name,value],['aria-hidden','true']);
  node.remove=()=>{children.delete(node);remove();};
  return node;
 };
 const read=()=>{
  assert.deepEqual(imeCaretGeometry(f).rect,{x:69,y:323.5,width:1,height:21});
  assert.equal(children.size,0);
 };
 read();read();
 assert.equal(hosts.length,1);
 hosts[0].parentNode=null;
 read();read();
 assert.equal(hosts.length,2);
 replaceBody();
 read();
 assert.equal(hosts.length,3);
 f.document.createRange=()=>{throw Error('measurement');};
 assert.throws(()=>imeCaretGeometry(f),/measurement/);
 assert.equal(hosts.length,3);
 assert.equal(children.size,0);
 assert.deepEqual(f.count(),[0,6]);
});
