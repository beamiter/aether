import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {installShellAgent} from '../web/shell-agent.js';

const tick = () => new Promise(setImmediate);
const ready = {task:'first',version:0,phase:'ready',used:0,limit:5,provider:'Local model',
  turns:[],message:null,retry:false};
const pending = {...ready,phase:'pending',version:1,turns:[{role:'user',text:'Question'}]};
const review = {...pending,phase:'review',version:2,used:1,
  turns:[...pending.turns,{role:'command',status:'pending',text:'git status'}],
  proposal:{command:'git status',risk:null}};
const retry = {...ready,version:2,retry:true,turns:[...pending.turns,{role:'error',text:'Request stopped.'}]};
const next = {...ready,task:'next'};
const version = {task:review.task,version:review.version};
const markup = readFileSync(new URL('../web/index.html',import.meta.url),'utf8');

function fixture(t, ...replies) {
  t.mock.timers.enable({apis:['setTimeout']});
  const calls = [], copies = [], controls = new Map();
  function element() {
    const listeners = {};
    return {open:false,value:'',dataset:{},children:[],classList:{toggle(){}},
      addEventListener(name,fn){ listeners[name] = fn; },
      emit(name,args={}){ return listeners[name]({target:this,preventDefault(){},stopPropagation(){},...args}); },
      append(...nodes){ this.children.push(...nodes); },replaceChildren(...nodes){this.children = nodes;},
      showModal(){ this.open = true; },close(){ this.open = false; },focus(){ document.activeElement = this; },
    };
  }
  const document = {...element(),createElement:element,querySelector(selector) {
    if (!controls.has(selector)) {
      assert.ok(markup.includes('id="'+selector.slice(1)+'"'),selector);
      controls.set(selector,element());
    }
    return controls.get(selector);
  }};
  const dialog = document.querySelector('#shell-agent');
  const get = name => document.querySelector('#shell-agent-'+name);
  const h = {owner:{session:'A',epoch:7},dialog,get,calls,copies,document,
    edit(name,text){ get(name).value = text; get(name).emit('input'); },
    click(name){ if (!get(name).disabled && !get(name).hidden) return get(name).emit('click'); },
    key(key,args={}){ dialog.emit('keydown',{target:get('input'),key,...args}); },
    async advance(ms){ t.mock.timers.tick(ms); await tick(); },
    kinds:() => calls.map(({action}) => action.kind),
  };
  h.panel = installShellAgent(document,{
    getOwner:() => h.owner,copy:async text => copies.push(text),
    matchesToggle:event => event.ctrlKey && event.altKey && event.key === (h.toggleKey || 'g'),
    focusTerminal:() => { document.activeElement = 'terminal'; },
    invoke:async (name,args) => {
      assert.equal(name,'shell_agent');
      calls.push(args);
      const result = replies.shift();
      if (result instanceof Error) throw result;
      return result;
    },
  });
  return h;
}

test('opening only reads local state and explains an unavailable provider or prompt',async t => {
  const h = fixture(t,{...ready,provider:null},Error('Start at a fresh prompt.'));
  await h.panel.toggle();
  assert.deepEqual(h.calls,[{owner:h.owner,action:{kind:'open'}}]);
  assert.match(h.get('status').textContent,/AETHER_AI_PROVIDER/);
  assert.equal(h.get('send').disabled,true);
  h.key('g',{ctrlKey:true,altKey:true,isComposing:true});
  assert.ok(h.dialog.open);
  h.key('g',{ctrlKey:true,altKey:true});
  assert.equal(h.dialog.open,false);
  await h.panel.toggle();
  assert.match(h.get('status').textContent,/fresh prompt/);
  assert.equal(h.get('composer').hidden,true);
  h.dialog.emit('cancel');
  h.owner = null;
  await h.panel.toggle();
  assert.equal(h.dialog.open,false);
  assert.deepEqual(h.kinds(),['open','open','discard']);
});

test('only an explicit send starts a request and pending refresh never submits a command',async t => {
  const h = fixture(t,ready,pending,pending,review);
  await h.panel.toggle();
  h.edit('input','Question');
  h.key('Enter');
  h.dialog.emit('compositionstart');
  h.key('Enter',{ctrlKey:true});
  h.dialog.emit('compositionend');
  for (const modifiers of [{isComposing:true},{keyCode:229},{repeat:true},{shiftKey:true},{altKey:true},{metaKey:true}]) {
    h.key('Enter',{ctrlKey:true,...modifiers});
  }
  assert.deepEqual(h.kinds(),['open']);
  h.key('Enter',{ctrlKey:true});
  h.click('send');
  await tick();
  assert.deepEqual(h.calls[1].action,{kind:'send',task:'first',version:0,text:'Question'});
  await h.advance(349);
  assert.deepEqual(h.kinds(),['open','send']);
  await h.advance(1);
  assert.deepEqual(h.calls[2].action,{kind:'refresh',task:'first',version:1});
  await h.advance(350);
  assert.equal(h.get('review').hidden,false);
  assert.equal(h.get('draft').value,'git status');
  h.key('Enter',{target:h.get('draft')});
  h.key('Enter',{target:h.get('draft'),ctrlKey:true});
  await h.advance(900);
  assert.deepEqual(h.kinds(),['open','send','refresh','refresh']);
});

test('edited drafts require the latest inspection, copy is local and insertion returns focus',async t => {
  let finish;
  const h = fixture(t,review,new Promise(resolve => {finish = resolve;}),{risk:'file replacement'},ready);
  await h.panel.toggle();
  h.edit('draft','first edit');
  await h.advance(180);
  h.edit('draft','latest edit');
  assert.equal(h.get('insert').disabled,true);
  await h.advance(180);
  finish({risk:null});
  await tick();
  assert.match(h.get('risk').textContent,/file replacement/);
  await h.click('copy');
  assert.deepEqual(h.copies,['latest edit']);
  h.key('Enter',{target:h.get('insert'),code:'Enter'});
  const insertion = h.click('insert');
  h.click('insert');
  await insertion;
  assert.deepEqual(h.kinds(),['open','inspect','inspect','insert']);
  assert.deepEqual(h.calls.at(-1),{owner:h.owner,action:{kind:'insert',...version,draft:'latest edit'}});
  assert.equal(h.dialog.open,false);
  assert.equal(h.document.activeElement,'terminal');
  assert.equal(h.get('draft').value,'');
  let blocked = 0;
  const repeated = {key:'Enter',code:'Enter',repeat:true,stopImmediatePropagation(){ blocked++; }};
  h.document.emit('keydown',repeated);
  h.document.emit('keyup',repeated);
  h.document.emit('keydown',repeated);
  assert.equal(blocked,1);
});

test('a stale proposal permits local review or replacement but never inserts',async t => {
  const h = fixture(t,{...review,proposal:{...review.proposal,stale:true},message:'Prompt changed'});
  await h.panel.toggle();
  assert.equal(h.get('insert').disabled,true);
  h.get('insert').emit('click');
  await h.click('copy');
  assert.deepEqual(h.copies,['git status']);
  assert.deepEqual(h.kinds(),['open']);
  assert.equal(h.get('reject').disabled,false);
  assert.equal(h.get('reset').disabled,false);
});

test('invalid edits and a changed prompt leave the draft available for review',async t => {
  const h = fixture(t,review,Error('Single line required'),Error('Prompt changed'));
  await h.panel.toggle();
  h.edit('draft','first\nsecond');
  await h.advance(180);
  assert.match(h.get('risk').textContent,/Single line/);
  assert.equal(h.get('insert').disabled,true);
  h.edit('draft',review.proposal.command);
  await h.click('insert');
  assert.match(h.get('status').textContent,/Prompt changed/);
  assert.equal(h.dialog.open,true);
  assert.equal(h.get('draft').value,review.proposal.command);
  assert.equal(h.get('draft').disabled,false);
});

test('rejection shares feedback without local edits and the turn limit allows a fresh task',async t => {
  const h = fixture(t,review,{...ready,phase:'limit',used:5,version:3},next);
  await h.panel.toggle();
  h.edit('draft','private edit');
  h.get('feedback').value = 'Suggest a different approach';
  await h.click('reject');
  await h.advance(1000);
  assert.deepEqual(h.calls[1].action,{kind:'reject',...version,feedback:'Suggest a different approach'});
  assert.equal(h.get('send').hidden,true);
  assert.match(h.get('status').textContent,/limit/i);
  await h.click('reset');
  assert.deepEqual(h.calls[2].action,{kind:'reset',task:'first',version:3});
  assert.equal(h.get('feedback').value,'');
  assert.equal(h.get('draft').value,'');
  assert.equal(h.get('input').value,'');
  assert.equal(h.document.activeElement,h.get('input'));
});

test('Stop wins over a late poll, Retry is explicit and closing stops only the running request',async t => {
  let finish;
  const h = fixture(t,pending,new Promise(resolve => {finish = resolve;}),retry,
    {...pending,version:3},{...retry,version:4},{...retry,version:4});
  await h.panel.toggle();
  await h.advance(350);
  await h.click('stop');
  finish(review);
  await h.advance(1000);
  assert.equal(h.get('review').hidden,true);
  assert.equal(h.get('retry').hidden,false);
  assert.deepEqual(h.kinds(),['open','refresh','stop']);
  await h.click('retry');
  await h.panel.close();
  assert.deepEqual(h.calls.at(-1).action,{kind:'stop',task:'first',version:3});
  await h.panel.toggle();
  assert.equal(h.get('retry').hidden,false);
  h.key('Escape');
  assert.deepEqual(h.kinds(),['open','refresh','stop','retry','stop','open']);
});

test('close before Send resolves still stops a newly started worker',async t => {
  let finish;
  const h = fixture(t,ready,new Promise(resolve => {finish = resolve;}),retry);
  await h.panel.toggle();
  h.edit('input','Question');
  const sent = h.click('send');
  h.panel.close();
  finish(pending);
  await sent;
  assert.deepEqual(h.calls.at(-1).action,{kind:'stop',task:'first',version:1});
  assert.equal(h.dialog.open,false);
});

test('a late Open cannot repaint a closed panel and still retires on an owner change',async t => {
  let finish;
  const h = fixture(t,new Promise(resolve => {finish = resolve;}),null);
  const target = h.owner;
  const opening = h.panel.toggle();
  h.key('Escape');
  finish(ready);
  await opening;
  assert.equal(h.dialog.open,false);
  assert.equal(h.get('composer').hidden,true);
  h.owner = null;
  await h.panel.updateOwner();
  assert.deepEqual(h.calls.at(-1),{owner:target,action:{kind:'discard',task:'first',version:0}});
});

test('a failed refresh stops polling and allows the user to start a new task',async t => {
  const h = fixture(t,pending,Error('Cannot refresh'),next);
  await h.panel.toggle();
  await h.advance(350);
  assert.match(h.get('status').textContent,/Cannot refresh/);
  assert.equal(h.get('reset').disabled,false);
  await h.advance(1000);
  await h.click('reset');
  assert.equal(h.get('status').textContent,'');
  assert.deepEqual(h.kinds(),['open','refresh','reset']);
});

test('the configured toggle preserves a local edit only for the same task and version',async t => {
  const h = fixture(t,review,review,{risk:null},next);
  h.toggleKey = 'k';
  await h.panel.toggle();
  h.edit('draft','local edit');
  h.key('g',{ctrlKey:true,altKey:true});
  h.key('k',{ctrlKey:true,altKey:true,defaultPrevented:true});
  assert.equal(h.dialog.open,true);
  h.key('k',{ctrlKey:true,altKey:true});
  assert.equal(h.dialog.open,false);
  await h.panel.toggle();
  assert.equal(h.get('draft').value,'local edit');
  assert.equal(h.get('insert').disabled,true);
  await h.advance(180);
  assert.equal(h.get('insert').disabled,false);
  await h.click('reset');
  assert.equal(h.get('draft').value,'');
  assert.deepEqual(h.kinds(),['open','open','inspect','reset']);
});

test('changing owners erases edits, discards the original task and ignores late replies',async t => {
  let finish;
  const h = fixture(t,review,new Promise(resolve => {finish = resolve;}),null,next);
  const previous = h.owner;
  await h.panel.toggle();
  h.edit('draft','local change');
  h.get('feedback').value = 'Private';
  await h.advance(180);
  h.owner = {...previous};
  await h.panel.updateOwner();
  assert.deepEqual(h.calls[2],{owner:previous,action:{kind:'discard',...version}});
  assert.equal(h.dialog.open,false);
  assert.equal(h.get('draft').value,'');
  assert.equal(h.get('feedback').value,'');
  assert.equal(h.get('turns').children.length,0);
  await h.panel.toggle();
  finish({risk:'old result'});
  await tick();
  assert.equal(h.get('risk').textContent,'');
  assert.equal(h.get('review').hidden,true);
  assert.equal(h.get('insert').disabled,true);
});

test('untrusted messages are literal text and completed tasks allow an explicit follow-up',async t => {
  const h = fixture(t,{...ready,phase:'completed',turns:[
    {role:'command',status:'inserted',text:'the original suggestion'},
    {role:'assistant',text:'<b>literal</b>\u202e'},
  ]},Error('Request failed'));
  await h.panel.toggle();
  const [command,reply] = h.get('turns').children;
  assert.match(command.children[0].textContent,/Sent to prompt for review/);
  assert.equal(reply.children[1].textContent,'<b>literal</b>\ufffd');
  h.edit('input','Follow-up');
  await h.click('send');
  assert.equal(h.get('input').value,'Follow-up');
  assert.equal(h.get('send').disabled,false);
  assert.match(h.get('status').textContent,/Request failed/);
});
