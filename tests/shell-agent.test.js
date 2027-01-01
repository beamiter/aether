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
    canPark:target=>h.parkable===target,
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

const record={slot:'test-slot',revision:'checked-revision'};
const saved={saved:[{record,title:'git\u202estatus',modified:1,used:1,limit:5}],capacity:8,unavailable:0};
const emptyCatalog={...saved,saved:[]};

test('saving for later requires an explicit action and cannot silently drop a local edit',async t=>{
  const h=fixture(t,review,emptyCatalog,next);
  await h.panel.toggle();
  h.edit('draft','git status --short');
  await h.click('saved-toggle');
  assert.equal(h.get('shelve').disabled,true);
  h.edit('draft',review.proposal.command);
  h.edit('feedback','pending feedback');
  assert.equal(h.get('shelve').disabled,true);
  h.edit('feedback','');
  await h.click('shelve');
  assert.deepEqual(h.kinds(),['open','saved','shelve']);
  assert.deepEqual(h.calls.at(-1).action,{kind:'shelve',...version});
  assert.equal(h.get('saved').hidden,true);
  assert.equal(h.get('draft').value,'');
  assert.equal(h.get('turns').hidden,true);
});

test('resuming a saved proposal never reauthorizes insert, confirmation or provider input',async t=>{
  const resumed={...review,task:'resumed',proposal:{...review.proposal,stale:true}};
  const h=fixture(t,ready,saved,resumed);
  await h.panel.toggle('unsent');
  await h.click('saved-toggle');
  const [body,resume]=h.get('saved-items').children[0].children;
  assert.equal(body.children[0].textContent,'git\ufffdstatus');
  assert.equal(resume.disabled,true);
  h.edit('input','');
  assert.equal(resume.disabled,false);
  await resume.emit('click');
  assert.deepEqual(h.kinds(),['open','saved','resume']);
  assert.deepEqual(h.calls.at(-1).action,{kind:'resume',record,task:ready.task,version:0});
  assert.equal(h.get('draft').value,'git status');
  assert.equal(h.get('insert').disabled,true);
  assert.equal(h.get('confirm').disabled,true);
  assert.equal(h.get('copy').disabled,false);
});

test('saved task removal requires a second click and stale list rows cannot affect a new catalog',async t=>{
  const h=fixture(t,ready,saved,{...saved},emptyCatalog);
  await h.panel.toggle();
  await h.click('saved-toggle');
  const [,,old,undo,oldConfirm]=h.get('saved-items').children[0].children;
  old.emit('click');
  assert.equal(h.document.activeElement,undo);
  undo.emit('click');
  oldConfirm.emit('click');
  assert.deepEqual(h.kinds(),['open','saved']);
  await h.click('saved-refresh');
  old.emit('click');oldConfirm.emit('click');
  assert.deepEqual(h.kinds(),['open','saved','saved']);
  const [,,remove,,confirm]=h.get('saved-items').children[0].children;
  remove.emit('click');
  await confirm.emit('click');
  assert.deepEqual(h.calls.at(-1).action,{kind:'delete',record,task:ready.task,version:0});
  assert.deepEqual(h.get('saved-items').children,[]);
  h.key('Escape');
  assert.equal(h.dialog.open,true);
  assert.equal(h.get('saved').hidden,true);
});

test('late saved task catalogs are cleared when the owner changes',async t=>{
  let resolve;
  const h=fixture(t,ready,new Promise(done=>{resolve=done;}));
  await h.panel.toggle();
  const pending=h.click('saved-toggle');
  h.owner=null;
  h.panel.updateOwner();
  resolve(saved);
  await pending;
  assert.equal(h.dialog.open,false);
  assert.deepEqual(h.get('saved-items').children,[]);
});

test('a palette request stays unsent, preserves an existing draft, and cannot overwrite a proposal',async t=>{
  const h=fixture(t,ready,ready,review);
  await h.panel.toggle('  list modified files  ');
  assert.equal(h.get('input').value,'list modified files');
  assert.equal(h.get('offer').hidden,true);
  h.panel.close();
  await h.panel.toggle('只读');
  assert.equal(h.get('input').value,'list modified files');
  assert.equal(h.get('query').textContent,'只读');
  assert.equal(h.get('offer').hidden,false);
  h.click('append');
  assert.equal(h.get('input').value,'list modified files\n只读');
  h.panel.close();
  await h.panel.toggle('other instructions');
  assert.equal(h.get('draft').value,'git status');
  assert.equal(h.get('append').disabled,true);
  assert.deepEqual(h.kinds(),['open','open','open']);
  h.panel.close();
  assert.equal(h.get('query').textContent,'');
});

test('a late open never applies the previous palette request to a replacement PTY',async t=>{
  let release;
  const h=fixture(t,new Promise(resolve=>{release=resolve;}),next,ready);
  const opening=h.panel.toggle('previous private draft');
  h.owner={session:'B',epoch:9};
  h.panel.updateOwner();
  await h.panel.toggle('new request');
  release(ready);await opening;
  assert.equal(h.get('input').value,'new request');
  assert.equal(h.get('query').textContent,'');
  assert.equal(h.kinds().includes('send'),false);
});

test('switching a retained local PTY parks only its task identity and discards private or closed panes',async t=>{
  const h=fixture(t,review,null,next,null,null);
  const first=h.owner;
  h.parkable=first;
  await h.panel.toggle();
  h.edit('draft','unsent local edit');
  h.owner={session:'B',epoch:9};
  await h.panel.updateOwner();
  assert.deepEqual(h.calls.at(-1),{owner:first,action:{kind:'park',...version}});
  assert.equal(h.get('draft').value,'');
  await h.panel.toggle();
  assert.equal(h.get('turns').children.length,0);
  h.parkable=null;
  await h.panel.updateOwner();await tick();
  assert.deepEqual(h.calls.at(-1),{owner:first,action:{kind:'discard',...version}});
  assert(!JSON.stringify(h.calls).includes('unsent local edit'));
});

const selection={sequence:'1',revision:'a'.repeat(64)};
const outcome={...ready,result:{selection,exit:1,duration_ms:1300,preview:true}};
const preview={selection,review_id:'review-1',redacted:true,truncated:false,text:'Local-only preview\n'};
for(const optIn of [false,true])test('result preview requires explicit one-message permission · '+optIn,async t=>{
  const h=fixture(t,outcome,preview,pending);
  await h.panel.toggle();
  assert.equal(h.get('result').hidden,false);
  assert.match(h.get('outcome').textContent,/Exit 1.*1\.3 s/);
  assert.equal(h.get('output').textContent,'');
  await h.click('preview');
  assert.equal(h.get('output').textContent,preview.text);
  assert.equal(h.get('include').checked,false);
  h.get('include').checked=optIn;
  h.edit('input','Follow up');
  await h.click('send');
  assert.deepEqual(h.calls.at(-1).action,{kind:'send',task:'first',version:0,text:'Follow up',...(optIn?{review:'review-1'}:{})});
  assert.equal(h.get('output').textContent,'');
  assert.equal(h.get('include').checked,false);
  assert(!JSON.stringify(h.calls).includes('Local-only'));
});

test('closing or changing an owner always retires late result previews and permission',async t=>{
  let finish;
  const h=fixture(t,outcome,new Promise(resolve=>{finish=resolve;}),outcome,{...preview,selection:{...selection,sequence:'2'}});
  await h.panel.toggle();
  const pending=h.click('preview');
  h.panel.close();
  finish(preview);
  await pending;
  assert.equal(h.get('output').textContent,'');
  await h.panel.toggle();
  await h.click('preview');
  assert.equal(h.get('include').disabled,true);
  assert.equal(h.get('output').textContent,'');
  assert.match(h.get('status').textContent,/changed/);
});

test('a model request is bound to the displayed provider revision',async t=>{
  const h=fixture(t,{...ready,provider_version:'first-provider'},Error('AI settings changed.'));
  await h.panel.toggle();
  h.edit('input','What changed?');
  await h.click('send');
  assert.deepEqual(h.kinds(),['open','send']);
  assert.equal(h.calls.at(-1).action.provider_version,'first-provider');
  assert.equal(h.get('input').value,'What changed?');
  assert.match(h.get('status').textContent,/settings changed/);
});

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

test('native review cancellation keeps the exact edit and confirmation sends no execute flag',async t=>{
  const h=fixture(t,review,{risk:null},{cancelled:true},{...ready,version:3});
  await h.panel.toggle();
  h.edit('draft','echo local');
  h.click('confirm');
  assert.deepEqual(h.kinds(),['open']);
  await h.advance(180);
  assert.equal(h.get('confirm').disabled,false);
  await h.click('confirm');
  assert.deepEqual(h.calls.at(-1).action,{kind:'confirm',...version,draft:'echo local'});
  assert.equal(h.get('draft').value,'echo local');
  assert.equal(h.dialog.open,true);
  assert.match(h.get('status').textContent,/Cancelled/);
  assert.equal(h.get('confirm').disabled,false);
  await h.click('confirm');
  assert.equal(h.dialog.open,false);
  assert.deepEqual(h.kinds(),['open','inspect','confirm','confirm']);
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

test('releasing Shift before Return cannot run the newly inserted draft',async t=>{
  const h=fixture(t,review,ready,review,ready);
  for(const code of ['Enter','NumpadEnter']){
    await h.panel.toggle();
    h.key('Enter',{target:h.get('insert'),code,shiftKey:true});
    await h.click('insert');
    assert.equal(h.document.activeElement,'terminal');
    h.document.emit('keyup',{key:'Shift',code:'ShiftLeft'});
    let blocked=0;
    const press={key:'Enter',code,repeat:false,stopImmediatePropagation(){blocked++;}};
    h.document.emit('keydown',press);
    h.document.emit('keyup',press);
    h.document.emit('keydown',press);
    assert.equal(blocked,1);
  }
  assert.deepEqual(h.kinds(),['open','insert','open','insert']);
});

test('Escape stays with Shell Agent while text editing and composition keep their own keys',async t=>{
  const h=fixture(t,review);
  await h.panel.toggle();
  let blocked=0;
  const down=(key,target,extra={})=>h.document.emit('keydown',{
    key,code:key,target,repeat:true,stopImmediatePropagation(){blocked++;},...extra,
  });
  for(const target of [h.get('draft'),h.get('input')]){
    h.key('Enter',{target,code:'Enter'});
    down('Enter',target);
    h.document.emit('keyup',{key:'Enter',code:'Enter'});
  }
  for(const flags of [{isComposing:true},{keyCode:229},{defaultPrevented:true}]){
    h.key('Escape',{code:'Escape',...flags});
    down('Escape',h.get('draft'));
    assert(h.dialog.open);
  }
  assert.equal(blocked,0);
  h.key('Escape',{code:'Escape'});
  assert.equal(h.document.activeElement,'terminal');
  down('Escape','terminal');
  h.document.emit('keyup',{key:'Escape',code:'Escape'});
  down('Escape','terminal');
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
