import test from 'node:test';import assert from 'node:assert/strict';import {imeCaretGeometry} from '../web/ime-geometry.js';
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
test('unfocused, detached, hidden, ownerless or noncomposing views cannot publish geometry',()=>{
 for(const mutate of [f=>f.owner=null,f=>f.composing=false,f=>f.element.isConnected=false,f=>f.document.hidden=true,f=>f.document.activeElement={}]){
  const f=fixture();mutate(f);assert.equal(imeCaretGeometry(f),null);assert.deepEqual(f.count(),[0,0]);
 }
});
test('a failed Range measure removes its mirror',()=>{
 const f=fixture();f.document.createRange=()=>{throw Error('measurement');};assert.throws(()=>imeCaretGeometry(f),/measurement/);assert.deepEqual(f.count(),[1,1]);
});
