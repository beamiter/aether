import test from 'node:test';
import assert from 'node:assert/strict';
import {installCommandTimeline} from '../web/command-timeline.js';

function timeline(count=64) {
  const events={},attributes={},chosen=[],writes=[];
  const rect={left:0,right:640,top:10,bottom:30,width:640};
  let captured,reviewed=0,layouts=0,afterChoice;
  const observe=(target,name)=>new Proxy(target,{
    set(object,key,value){writes.push([name,key,value]);object[key]=value;return true;},
    deleteProperty(object,key){writes.push([name,key]);delete object[key];return true;},
  });
  const rail=observe({
    hidden:true,tabIndex:-1,offsetTop:10,offsetHeight:20,
    addEventListener(name,fn){events[name]=fn;},
    setAttribute(name,value){writes.push(['rail',name,value]);attributes[name]=value;},
    getAttribute(name){return attributes[name];},
    replaceChildren(...nodes){this.children=nodes;},
    getBoundingClientRect(){return {...rect};},
    setPointerCapture(id){captured=id;},hasPointerCapture(id){return captured===id;},
    releasePointerCapture(){captured=null;},focus(){},
  },'rail');
  const tip=observe({hidden:true,textContent:'',style:observe({},'style'),
    get offsetWidth(){layouts++;return 140;},
  },'tip');
  const doc={
    querySelector:id=>id==='#block-timeline'?rail:tip,
    createElement:()=>({dataset:observe({},'mark')}),
  };
  const api=installCommandTimeline(doc,{
    choose(...args){chosen.push(args);afterChoice?.(...args);},
    review(){reviewed++;},goLive(){},
  });
  const rows=Array.from({length:count},(_,i)=>({
    sequence:String(i+1),revision:'revision-'+i,failed:false,bookmarked:false,slow:false,
    record:{command:'echo '+i,exit:0},
  }));
  const pointer=(type,index,pointerId=1)=>events[type]({
    pointerId,button:0,shiftKey:false,clientX:(index+.5)*rect.width/count,clientY:15,preventDefault(){},
  });
  function key(key,options={}){
    let prevented=false;
    events.keydown({key,preventDefault(){prevented=true;},...options});
    return prevented;
  }
  const preview=()=>rail.children.flatMap(({dataset},index)=>dataset.preview?[index]:[]);
  api.update(rows,rows[0],new Set(),true);
  writes.length=0;
  return {rows,rail,tip,attributes,chosen,writes,rect,preview,pointer,key,update:api.update,
    onChoice(fn){afterChoice=fn;},get reviews(){return reviewed;},get layouts(){return layouts;}};
}

test('stable timeline refresh and same-tick hover avoid writes and tooltip remeasurement',()=>{
  const t=timeline(),{rows,writes,rail,update,pointer}=t;
  const original=rail.children;
  pointer('pointermove',32);
  assert.equal(t.layouts,1);
  writes.length=0;
  for(let i=0;i<100;i++){
    update([...rows],rows[0],new Set(),true);
    pointer('pointermove',32);
  }
  assert.deepEqual(writes,[]);
  assert.equal(t.layouts,1);
  assert.equal(rail.children,original);
  rows[32].bookmarked=true;
  update(rows,rows[0],new Set([rows[31].revision]),true);
  assert.match(t.tip.textContent,/Bookmarked/);
  assert.deepEqual(writes.filter(([name])=>name==='mark'),[
    ['mark','included','true'],['mark','bookmarked','true'],
  ]);
  pointer('pointerleave',32);
  assert.equal(t.tip.hidden,true);
  assert.equal(t.tip.textContent,'');
});

test('timeline dragging updates only crossed marks, survives unrelated pointers and retires the exact range',()=>{
  const {pointer,preview,writes,rows,chosen,tip}=timeline();
  pointer('pointerdown',20);
  pointer('pointermove',30);
  writes.length=0;
  pointer('pointermove',31);
  assert.equal(writes.filter(([name,key])=>name==='mark'&&key==='preview').length,1);
  pointer('pointermove',18);
  assert.deepEqual(preview(),[18,19,20]);
  assert.match(tip.textContent,/^3 selected/);
  pointer('pointermove',-2);
  assert.deepEqual(preview(),[]);
  assert.equal(tip.hidden,true);
  pointer('pointermove',21);
  pointer('pointercancel',15,2);
  pointer('lostpointercapture',15,2);
  assert.deepEqual(preview(),[20,21]);
  pointer('pointerup',21);
  assert.deepEqual(chosen,[[rows[21],rows[20],false,false]]);
  assert.deepEqual(preview(),[]);
  pointer('pointerdown',40);
  pointer('lostpointercapture',40);
  pointer('pointerup',41);
  assert.equal(chosen.length,1);
});

test('same-size snapshot replacement cancels drags even if the caller mutates its list in place',()=>{
  const {pointer,update,rows,rail,chosen,tip,preview}=timeline();
  const marks=rail.children;
  pointer('pointerdown',21);
  pointer('pointermove',24);
  rows[22]={...rows[22],failed:true,revision:'new',record:{command:'changed',exit:1}};
  update(rows,rows[0],new Set(),true);
  pointer('pointerup',24);
  assert.equal(chosen.length,0);
  assert.equal(rail.children,marks);
  assert.equal(marks[22].dataset.outcome,'failed');
  assert.deepEqual(preview(),[]);
  assert.equal(tip.hidden,true);
  pointer('pointerdown',21);
  update(rows,rows[0],new Set(),false);
  pointer('pointerup',25);
  assert.equal(chosen.length,0);
  assert.equal(rail.tabIndex,-1);
});

test('an evicted current record cannot be reviewed and a hidden timeline forgets its prior label',()=>{
  const t=timeline(4),{update,rows,key,attributes,chosen}=t;
  update(rows.slice(1),rows[0],new Set(),true);
  assert.equal(attributes['aria-valuenow'],'3');
  assert.match(attributes['aria-valuetext'],/^#4 /);
  assert.ok(key('Enter'));
  assert.equal(t.reviews,0);
  assert.equal(chosen[0][0],rows[3]);
  update(rows,rows[1],new Set(),true);
  key('Enter');
  assert.equal(t.reviews,1);
  update([],null,new Set(),false);
  assert.equal(attributes['aria-valuetext'],'');
  assert.equal(attributes['aria-disabled'],'true');
  assert.equal(key('PageDown'),false);
});

test('page jumps clamp to visible rows, preserve Shift selection and never label a replacement snapshot',()=>{
  const {rows,key,update,chosen,onChoice,tip}=timeline(24);
  onChoice(target=>update(rows,target,new Set(),true));
  assert.equal(key('PageDown',{isComposing:true}),false);
  assert.equal(key('PageDown',{ctrlKey:true}),false);
  assert.ok(key('PageDown',{shiftKey:true}));
  assert.deepEqual(chosen[0],[rows[10],null,true,true]);
  key('PageDown');
  key('PageDown');
  key('PageUp');
  assert.equal(chosen[2][0],rows[23]);
  assert.equal(chosen[3][0],rows[13]);
  assert.match(tip.textContent,/^#14 /);
  onChoice(()=>update(rows.slice(0,2),null,new Set(),true));
  key('PageUp');
  assert.equal(tip.hidden,true);
  assert.equal(tip.textContent,'');
});

test('same-tick motion after a resize repositions the tooltip and every reverse drag paints exactly its range',()=>{
  const {tip,pointer,rect,preview}=timeline(8);
  pointer('pointermove',4);
  assert.equal(tip.style.left,'290px');
  rect.width=rect.right=320;
  pointer('pointermove',4);
  assert.equal(tip.style.left,'110px');
  for(let start=0;start<8;start++){
    pointer('pointerdown',start);
    for(const finish of [1,5,2,3,7,6,0,start]){
      pointer('pointermove',finish);
      const first=Math.min(start,finish);
      const count=Math.abs(start-finish)+1;
      assert.deepEqual(preview(),Array.from({length:count},(_,i)=>first+i));
    }
    pointer('pointercancel',start);
    assert.deepEqual(preview(),[]);
  }
});
