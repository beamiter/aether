import test from 'node:test';
import assert from 'node:assert/strict';
import {installPaneDrag,paneDropEdge} from '../web/pane-drag.js';

function harness(kind='tab',mixed=false,extension={}){
 const listeners=new Map(),moves=[],parks=[];
 const source={dataset:{paneDragSource:'2',paneDragKind:kind},closest(){return this;},setPointerCapture(){},hasPointerCapture:()=>false};
 const rectangle=(left,top,width,height)=>({left,top,width,height,right:left+width,bottom:top+height});
 const target={dataset:{},getBoundingClientRect:()=>rectangle(0,50,200,200)};
 const tabBar={dataset:{},getBoundingClientRect:()=>rectangle(0,0,200,30)};
 const remoteBar={dataset:{},getBoundingClientRect:()=>rectangle(250,0,200,30)};
 const document={addEventListener(name,fn){listeners.set(name,[...(listeners.get(name)??[]),fn]);}};
 let valid=true;
 const snapshot={epoch:2,kind};
 const controller=installPaneDrag(document,{capture:()=>snapshot,valid:()=>valid,tabBar,...(mixed?{tabBars:[tabBar,remoteBar]}:{}),
  targets:()=>[{element:target,epoch:1}],move:(...args)=>moves.push(args),park:value=>parks.push(value),...extension});
 const fire=(name,x,y,extra={})=>{
  const event={pointerId:7,button:0,target:source,clientX:x,clientY:y,preventDefault(){this.prevented=true;},stopImmediatePropagation(){},...extra};
  for(const fn of listeners.get(name)??[])fn(event);
  return event;
 };
 return {fire,target,tabBar,remoteBar,moves,parks,snapshot,controller,stale(){valid=false;}};
}

test('four pane edges have a central cancellation zone',()=>{
 const rect={left:10,top:20,right:210,bottom:220,width:200,height:200};
 for(const [x,y,expected] of [[11,100,'left'],[209,100,'right'],[100,21,'top'],[100,219,'bottom'],[110,120,null],[0,100,null]]){
  assert.equal(paneDropEdge(rect,x,y),expected);
 }
});

test('a real pointer gesture previews the target edge and commits the final edge once',()=>{
 const h=harness();h.fire('pointerdown',20,10);h.fire('pointermove',10,120);
 assert.equal(h.target.dataset.dropEdge,'left');
 h.fire('pointerup',190,120);
 assert.deepEqual(h.moves,[[h.snapshot,1,'right']]);
 assert.equal(h.target.dataset.dropEdge,undefined);
 h.fire('pointerup',190,120);assert.equal(h.moves.length,1);
});

test('center, drop-away, Escape and stale identities cancel without a move',()=>{
 for(const action of [h=>h.fire('pointerup',100,150),h=>h.fire('pointerup',500,500),
  h=>h.fire('keydown',0,0,{key:'Escape'}),h=>{h.stale();h.fire('pointerup',10,120);}]){
  const h=harness();h.fire('pointerdown',20,10);h.fire('pointermove',10,120);action(h);
  assert.deepEqual(h.moves,[]);assert.deepEqual(h.parks,[]);assert.equal(h.target.dataset.dropEdge,undefined);
 }
});

test('pane heading to tab bar promotes the retained leaf and a tab to tab bar cancels',()=>{
 for(const kind of ['pane','tab']){
  const h=harness(kind);h.fire('pointerdown',50,80);h.fire('pointermove',50,10);
  assert.equal(h.tabBar.dataset.paneDrop,kind==='pane'?'true':undefined);
  h.fire('pointerup',50,10);
  assert.deepEqual(h.parks,kind==='pane'?[h.snapshot]:[]);assert.deepEqual(h.moves,[]);
 }
});


test('the drop indication follows the tab strip currently under the pointer',()=>{
 const h=harness('pane',true);h.fire('pointerdown',50,80);h.fire('pointermove',50,10);
 assert.equal(h.tabBar.dataset.paneDrop,'true');
 assert.equal(h.remoteBar.dataset.paneDrop,undefined);
 h.fire('pointermove',300,10);
 assert.equal(h.tabBar.dataset.paneDrop,undefined);
 assert.equal(h.remoteBar.dataset.paneDrop,'true');h.fire('pointerup',300,10);
 assert.deepEqual(h.parks,[h.snapshot]);assert.equal(h.remoteBar.dataset.paneDrop,undefined);
});

test('a collapsed tab strip neither previews nor accepts a drop',()=>{
 const h=harness('pane');
 h.tabBar.getBoundingClientRect=()=>({left:0,top:0,right:0,bottom:0,width:0,height:0});
 h.fire('pointerdown',50,80);h.fire('pointermove',0,0);
 assert.equal(h.tabBar.dataset.paneDrop,undefined);
 h.fire('pointerup',0,0);
 assert.deepEqual(h.parks,[]);
});

function grouped(){
 const hover={dataset:{groupId:'b',pinned:'false'},getAttribute:()=>null,
  getBoundingClientRect:()=>({left:80,top:0,width:100,height:30,bottom:30,right:180})};
 const snapshot={epoch:2,kind:'tab',sourceId:'a',groupId:'a',pinned:false};
 const overlay={dataset:{},getBoundingClientRect:()=>({left:0,top:50,width:200,height:200,right:200,bottom:250})};
 const group={id:'b'},events=[],reordered=[];
 let valid=true;
 const h=harness('tab',false,{capture:()=>snapshot,groupTabs:()=>[hover],hoverDelay:0,
  reorder:(...args)=>reordered.push(args),
  previewGroup:(_,id)=>{
   events.push(id);
   return {targets:[{element:overlay,epoch:9}],group,valid:()=>valid,close:()=>events.push('closed')};
  }});
 h.fire('pointerdown',20,10);h.fire('pointermove',110,10);
 return {...h,snapshot,group,hover,overlay,events,reordered,retire:()=>{valid=false;}};
}
const dwell=()=>new Promise(resolve=>setTimeout(resolve,5));
test('dwelling on another tab previews geometry only and the final pointer position chooses the split',async()=>{
 const h=grouped();
 assert.equal(h.hover.dataset.previewGroup,'pending');await dwell();
 assert.deepEqual(h.events,['b']);assert.deepEqual(h.moves,[]);
 h.fire('pointermove',100,55);
 assert.equal(h.overlay.dataset.dropEdge,'top');assert.equal(h.target.dataset.dropEdge,undefined);
 h.fire('pointerup',100,248);
 assert.deepEqual(h.moves,[[h.snapshot,9,'bottom',h.group]]);
 assert.deepEqual(h.events,['b','closed']);assert.deepEqual(h.reordered,[]);
});
test('a stale preview, centre drop, lost capture or Escape never falls through to the active pane',async()=>{
 for(const cancel of [h=>h.retire(),h=>h.fire('pointerup',100,150),h=>h.fire('lostpointercapture',5,140),
   h=>h.fire('keydown',0,0,{key:'Escape'}),h=>h.controller.cancel()]){
  const h=grouped();await dwell();h.fire('pointermove',5,140);cancel(h);h.fire('pointerup',5,140);
  assert.deepEqual(h.events,['b','closed']);assert.deepEqual(h.moves,[]);assert.deepEqual(h.reordered,[]);
 }
});
test('quick tab drops reorder without opening a preview, respect pinning and cancel the timer',async()=>{
 const h=grouped();
 assert.equal(h.hover.dataset.insertSide,'before');
 h.fire('pointerup',160,10);await dwell();
 assert.deepEqual(h.events,[]);assert.deepEqual(h.reordered,[[h.snapshot,'b',false]]);
 const pinned=grouped();pinned.hover.dataset.pinned='true';
 pinned.fire('pointerup',110,10);await dwell();assert.deepEqual(pinned.reordered,[]);
});
