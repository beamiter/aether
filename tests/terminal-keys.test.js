import test from 'node:test';
import assert from 'node:assert/strict';
import {installTerminalKeys,physicalStamp} from '../web/terminal-keys.js';

function harness() {
  const queued = [], raw = [];
  let owner = {session:'initial'};
  const keys = installTerminalKeys({
    getOwner:()=>owner,
    send(event,receipt,permit=()=>true) {queued.push({event,receipt,permit});return true;},
    sendText:(text,attachment)=>raw.push({text,attachment}),
  });
  return {keys,queued,raw,owner:()=>owner,replaceOwner() {owner={session:'next'};}};
}
const a = {key:'a',code:'KeyA'};
const b = {key:'b',code:'KeyB'};

test('delayed trusted keys keep native event time in integer epoch milliseconds', t => {
  const h = harness();
  const at = Math.round(performance.timeOrigin + 12.25);
  t.mock.method(Date, 'now', () => at + 5000);
  h.keys.down({...a, isTrusted:true, timeStamp:12.25}, true);
  h.keys.text('a', h.owner());
  h.keys.up({...a, isTrusted:true, timeStamp:24.25});
  assert.deepEqual(h.queued.map(item => item.event.native_time), [at, at + 12]);
});

test('untrusted keys have no native time and bad clocks use dispatch time', t => {
  const h = harness();
  const now = Math.round(performance.timeOrigin) + 5000;
  t.mock.method(Date, 'now', () => now);
  h.keys.down({...a, isTrusted:false, timeStamp:1}, false);
  assert.equal(h.queued[0].event.native_time, null);
  for (const timeStamp of [undefined, NaN, Infinity, -1, 0, '1', now]) {
    h.keys.down({...b, isTrusted:true, timeStamp}, false);
    assert.equal(h.queued.at(-1).event.native_time, now);
  }
});

test('a future WebKit clock cannot spread one queued physical burst across the native match window', t => {
  const h=harness();
  const start=Math.round(performance.timeOrigin)+1000;
  let elapsed=0;
  t.mock.method(Date,'now',()=>start+elapsed);
  for(let index=0;index<64;index++){
    elapsed=index*12;
    const event={...a,isTrusted:true,timeStamp:1480+Math.floor(index/8)};
    h.keys.down(event,false);
    h.keys.up(event);
  }
  assert.equal(h.queued.length,128);
  assert.deepEqual(h.queued.map(item=>item.event.native_time),
    Array.from({length:128},(_,i)=>start+Math.floor(i/16)));
  // The gap before a later, unrelated keystroke remains intact.
  elapsed=1500;
  h.keys.down({...b,isTrusted:true,timeStamp:2300},false);
  assert.equal(h.queued.at(-1).event.native_time,start+1300);
});

test('a dispatch clock adjustment never crosses owners or outlives a short burst', t => {
  const start=Math.round(performance.timeOrigin)+1000;
  let elapsed;
  t.mock.method(Date,'now',()=>start+elapsed);
  for (const reason of ['owner','untrusted','stale','backwards']){
    const h=harness();
    elapsed=0;
    h.keys.down({...a,isTrusted:true,timeStamp:1480},false);
    if(reason==='owner')h.replaceOwner();
    if(reason==='untrusted')h.keys.down({...a,isTrusted:false,timeStamp:1481},false);
    elapsed=reason==='stale'?3000:600;
    const stamp=reason==='backwards'?1475:1485;
    h.keys.down({...b,isTrusted:true,timeStamp:stamp},false);
    assert.equal(h.queued.at(-1).event.native_time,start+stamp-1000,reason);
  }
});

test('clock correction is bounded by the first physical event and survives a text commit', t=>{
  const start=Math.round(performance.timeOrigin)+1000;
  let wall;
  t.mock.method(Date,'now',()=>wall);
  for(const [gap,elapsed,corrected] of [[64,2000,true],[65,2000,false],[64,2001,false],[19,900,false]]){
    const h=harness();
    wall=start;
    h.keys.down({...a,isTrusted:true,timeStamp:1480.25},true);
    h.keys.text('a',h.owner());
    h.keys.up({...a,isTrusted:true,timeStamp:1500.25});
    assert.equal(h.queued[0].event[physicalStamp],1480.25);
    assert.equal(h.queued[1].event[physicalStamp],1500.25);
    assert.equal(Object.getOwnPropertySymbols(JSON.parse(JSON.stringify(h.queued[0].event))).length,0);
    wall+=elapsed;
    h.keys.down({...b,isTrusted:true,timeStamp:1480.25+gap},true);
    h.keys.text('b',h.owner());
    assert.equal(h.queued.at(-1).event.native_time,
      corrected?start+gap:Math.round(performance.timeOrigin+1480.25+gap));
  }
});

test('a release reserves its original queue order and waits for the press receipt',()=>{
  const h=harness();
  assert.equal(h.keys.down(a,true),false);
  h.keys.text('a',h.owner());
  h.keys.up(a);
  h.keys.down(b,false);
  assert.deepEqual(h.queued.map(({event})=>[event.phase,event.code]),[
    ['press','KeyA'],['release','KeyA'],['press','KeyB'],
  ]);
  assert.equal(h.queued[0].event.text,'a');
  assert.equal(h.queued[1].permit(),false);
  h.queued[0].receipt(true);
  assert.equal(h.queued[1].permit(),true);
});

test('legacy keyups skip IPC and a release cannot follow a different pane',()=>{
  const h=harness();
  h.keys.down(a,false);
  h.keys.up(a);
  h.queued[0].receipt(false);
  assert.equal(h.queued[1].permit(),false);
  h.keys.down(b,false);
  h.keys.up(b);
  h.queued[2].receipt(true);
  assert.equal(h.queued[3].permit(),true);
  h.replaceOwner();
  assert.equal(h.queued[3].permit(),false);
});

test('a mismatched or retired keydown cannot become associated text',()=>{
  const h=harness();
  h.keys.down(a,true);
  h.keys.text('你',h.owner());
  h.keys.down(b,true);
  h.keys.clearText();
  h.keys.text('b',h.owner());
  h.keys.down(a,true);
  h.keys.reset();
  h.keys.up(a);
  assert.deepEqual(h.raw.map(x=>x.text),['你','b']);
  assert.deepEqual(h.queued,[]);
});

test('modifier releases include the effect of the remaining side',()=>{
  const h=harness();
  const left={key:'Shift',code:'ShiftLeft',shiftKey:false};
  const right={key:'Shift',code:'ShiftRight',shiftKey:true};
  h.keys.down(left,false);
  h.keys.down(right,false);
  h.queued[0].receipt(true);
  h.queued[1].receipt(true);
  h.keys.up(right);
  h.keys.up({...left,shiftKey:true});
  assert.deepEqual(h.queued.map(({event})=>[event.phase,event.shift]),[
    ['press',true],['press',true],['release',true],['release',false],
  ]);
});

test('Shift Space preserves matched physical text, while composition commits stay plain',()=>{
  const h=harness();
  const space={key:' ',code:'Space',shiftKey:true};
  assert.equal(h.keys.down(space,true),false);
  h.keys.text(' ',h.owner());
  assert.equal(h.queued.length,1);
  assert.deepEqual([h.queued[0].event.name,h.queued[0].event.code,h.queued[0].event.shift,h.queued[0].event.text],
    [' ','Space',true,' ']);
  h.keys.down(space,true);
  h.keys.clearText(); // app onCompose callback retires physical association.
  h.keys.text(' ',h.owner());
  assert.equal(h.queued.length,1);
  assert.equal(h.raw[0].text,' ');
});

test('physical reverse Tab keeps the logical key and Shift modifier through the terminal queue',()=>{
  const h=harness();
  const backtab={key:'Unidentified',code:'Tab',shiftKey:true};
  assert.equal(h.keys.down({...backtab,code:'KeyQ'},true),false);
  assert.equal(h.keys.down(backtab,true),true);
  h.queued[0].receipt(true);
  assert.equal(h.keys.down({...backtab,repeat:true},true),true);
  h.keys.up({...backtab,key:'Tab'});
  assert.ok(h.queued[2].permit());
  assert.deepEqual(h.queued.map(({event})=>[event.phase,event.name,event.code,event.shift,event.text]),[
    ['press','Tab','Tab',true,undefined],['repeat','Tab','Tab',true,undefined],['release','Tab','Tab',true,undefined],
  ]);
  assert.deepEqual(h.raw,[]);
});

test('extended function and system keys travel in the same queue as ordinary presses',()=>{
  const h=harness();
  for(const name of [...Array.from({length:23},(_,index)=>'F'+(13+index)),'ContextMenu','Pause','PrintScreen']){
    const event={key:name==='F24'?'Unidentified':name,code:name};
    assert.equal(h.keys.down(event,true),true);
    h.queued.at(-1).receipt(true);
    assert.equal(h.queued.at(-1).event.name,name);
    h.keys.up(event);
    assert.equal(h.queued.at(-1).event.phase,'release');
    assert.ok(h.queued.at(-1).permit());
  }
  for(const key of ['F0','F01','F36','F120'])assert.equal(h.keys.down({key,code:key},true),false);
});

test('only trusted unidentified function events may ask GDK for a symbol, fenced by focus',()=>{
  const h=harness();
  for(const code of ['Unidentified','BrowserSearch']){
    const event={key:'Unidentified',keyCode:0,code,isTrusted:true};
    assert.equal(h.keys.down({...event,isTrusted:false},true),false);
    assert.equal(h.keys.down({...event,keyCode:229},true),false);
    assert.equal(h.keys.down(event,true),true);
    h.keys.up(event);
    const release=h.queued.at(-1);
    assert.equal(release.event.phase,'release');
    assert.ok(release.permit());
    h.keys.reset();
    assert.equal(release.permit(),false);
  }
});
