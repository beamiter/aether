import test from 'node:test';
import assert from 'node:assert/strict';
import {validateChatStatus} from '../web/terminal-chat.js';
import {installRunningCommand, runningTime} from '../web/terminal-running.js';

const job = {program:'sleep',started_at_ms:1700000000000,token:'a'.repeat(64)};
const running = {surface:'running',running:job,prompt:null,newest_completed:null};
const next = {...running,running:{...job,token:'b'.repeat(64)}};
const prompt = {surface:'prompt',prompt:'1',newest_completed:null};

test('a running status can omit its foreground identity, but never mix it with another surface',()=>{
  validateChatStatus(running);
  validateChatStatus({...running,running:undefined});
  for (const patch of [{token:'x'.repeat(64)},{token:'a'.repeat(65)},{program:'bad\nname'},
    {program:'\u202ethis'},{program:'/bin/bash'},{started_at_ms:'1000'},{started_at_ms:0}]){
    assert.throws(()=>validateChatStatus({...running,running:{...job,...patch}}),/foreground/);
  }
  assert.throws(()=>validateChatStatus({...prompt,running:job}),/foreground/);
  assert.throws(()=>validateChatStatus({...running,surface:'fullscreen'}),/foreground/);
});

test('elapsed time tolerates wall-clock correction and hour boundaries',()=>{
  assert.equal(runningTime(10000,5000),'00:00');
  assert.equal(runningTime(1000,62000),'01:01');
  assert.equal(runningTime(1000,3600000),'59:59');
  assert.equal(runningTime(1000,3610000),'1:00:09');
});

function fixture(t) {
  const timers = new Map(), messages=[], signals=[];
  let sequence=0;
  t.mock.method(globalThis,'setInterval',fn=>{timers.set(++sequence,fn);return sequence;});
  t.mock.method(globalThis,'clearInterval',id=>timers.delete(id));
  const buttons = new Map();
  function get(selector){
    if (!buttons.has(selector)) buttons.set(selector,{
      handlers:{},hidden:true,textContent:'',disabled:false,
      addEventListener(type,fn){this.handlers[type]=fn;},
      fire(type='click',event={}){return this.handlers[type](event);},
    });
    return buttons.get(selector);
  }
  const owner = {session:'a',epoch:7},stop=get('#running-stop');
  const state={owner,ready:true,resolve:null};
  const view=installRunningCommand({querySelector:get,activeElement:stop},{
    getOwner:()=>state.owner,canSend:()=>state.ready,focusTerminal:()=>messages.push('focus'),
    revealCursor:()=>messages.push('live'),announce:text=>messages.push(text),
    interrupt:(target,token)=>{signals.push({target,token});return new Promise(resolve=>{state.resolve=resolve;});},
  });
  return {timers,stop,state,signals,messages,owner,get,update:status=>view.update(state.owner,status)};
}

test('live cursor is available without a token and no timer survives a mode change',t=>{
  const h=fixture(t);
  h.update({...running,running:undefined});
  h.get('#running-live').fire();
  assert.deepEqual(h.messages,['live','focus']);
  assert.ok(h.stop.hidden);
  h.update(running);
  h.update(running);
  assert.equal(h.timers.size,1);
  assert.equal(h.get('#running-name').textContent,'sleep');
  h.update(null);
  assert.equal(h.timers.size,0);
  assert.ok(h.stop.hidden);
  assert.equal(h.get('#running-name').textContent,'');
});

test('Stop owns one immutable job even across a pointer or keyboard gesture',async t=>{
  const h=fixture(t);
  h.update(running);
  h.stop.fire('pointerdown');h.update(next);await h.stop.fire();
  h.stop.fire('keydown',{key:' '});h.update(running);await h.stop.fire();
  h.state.ready=false;
  await h.stop.fire();
  assert.equal(h.signals.length,0);
  h.state.ready=true;
  const wait=h.stop.fire();
  await h.stop.fire();
  assert.deepEqual(h.signals,[{target:h.owner,token:job.token}]);
  h.state.owner={...h.owner,epoch:8};
  h.update(next);
  h.state.resolve(true);await wait;
  assert.equal(h.stop.disabled,false);
  assert.deepEqual(h.messages,['focus']);
});

test('an unconfirmed interrupt never retries automatically, an accepted one is consumed',async t=>{
  const h=fixture(t);
  h.update(running);
  const old=h.stop.fire();
  h.state.resolve(false);await old;
  assert.match(h.messages.at(-1),/not sent/);
  assert.equal(h.stop.disabled,false);
  const live=h.stop.fire();
  h.state.resolve(true);await live;
  assert.equal(h.messages.at(-1),'Ctrl+C sent to sleep.');
  h.update(running);
  assert.equal(h.stop.disabled,true);
  await h.stop.fire();
  assert.equal(h.signals.length,2);
  h.update(prompt);
  assert.equal(h.stop.hidden,true);
});
