import test from 'node:test';
import assert from 'node:assert/strict';
import {installSavedTasks} from '../web/shell-agent-saved.js';

const summary = (slot,title,patch={}) => ({
  record:{slot:'private-'+slot,revision:'digest-'+slot},
  title,modified:0,limit:20,used:4,shortened:false,...patch,
});
const catalog = () => ({capacity:8,unavailable:1,saved:[
  summary('one','Build 任务'),
  summary('two','任务 BUILD',{used:20,shortened:true}),
  summary('three','Deploy\u202eservice',{shortened:true}),
  summary('four','Build 任务'),
]});
const ready = {locked:false,hasTurns:false,edited:false};

function fixture(data=catalog()) {
  const calls=[], elements=new Map();
  class Element {
    children=[]; listeners={}; attrs={}; value=''; hidden=false; disabled=false;
    addEventListener(event,fn){ this.listeners[event]=fn; }
    setAttribute(name,value){ this.attrs[name]=value; }
    append(...nodes){ this.children.push(...nodes); }
    replaceChildren(...nodes){ this.children=nodes; }
    focus(){ if(!this.disabled) document.activeElement=this; }
    emit(name,event={}){ return this.listeners[name]?.(event); }
    key(key,patch={}){
      const event={key,preventDefault(){ this.defaultPrevented=true; },...patch};
      this.emit('keydown',event);
      return !!event.defaultPrevented;
    }
  }
  const document={createElement:()=>new Element(),body:new Element()};
  document.activeElement=document.body;
  const get=id=>{
    if(!elements.has(id)) elements.set(id,new Element());
    return elements.get(id);
  };
  const panel=installSavedTasks(document,get,(...args)=>calls.push(args));
  panel.update(ready);
  panel.show(data);
  const query=get('saved-query'),kind=get('saved-state');
  const search=(text,event)=>{ query.value=text; query.emit('input',event); };
  const filter=value=>{ kind.value=value; kind.emit('change'); };
  const rows=()=>get('saved-items').children;
  const visible=()=>rows().filter(row=>!row.hidden);
  return {panel,calls,document,get,query,kind,search,filter,rows,visible};
}

test('search matches sanitized titles locally and intersects the native turn and history filters',()=>{
  const h=fixture(),[first,second,third,last]=h.rows();
  assert.equal(third.children[0].children[0].textContent,'Deploy\ufffdservice');
  assert.doesNotMatch(JSON.stringify(h.rows()),/private-|digest-/);
  h.search('  任务  ＢuIlＤ  ');
  assert.deepEqual(h.visible(),[first,second,last]);
  assert.match(h.get('saved-count').textContent,/3 of 4/);
  h.filter('remaining');
  assert.deepEqual(h.visible(),[first,last]);
  h.filter('limit');
  assert.deepEqual(h.visible(),[second]);
  h.filter('partial');
  assert.deepEqual(h.visible(),[second]);
  h.search('');
  assert.deepEqual(h.visible(),[second,third]);
  for(const term of ['private-two','digest-three','partial','turns','Deploy\u202eservice']){
    h.search(term);
    assert.deepEqual(h.visible(),[]);
    assert.match(h.get('saved-count').textContent,/No saved tasks match/);
  }
  h.get('saved-clear').emit('click');
  assert.equal(h.query.value,'');
  assert.equal(h.kind.value,'all');
  assert.equal(h.document.activeElement,h.query);
  assert.equal(h.visible().length,4);
  assert.match(h.get('saved-hint').textContent,/skipped/);
  assert.deepEqual(h.calls,[]);
});

test('Enter and arrows focus visible rows only, never Resume or Remove even when held',()=>{
  const h=fixture(),[first,,third,last]=h.rows();
  h.filter('remaining');
  for(const patch of [{isComposing:true},{keyCode:229},{ctrlKey:true},{shiftKey:true},{defaultPrevented:true},{repeat:true}]){
    h.query.key('Enter',patch);
    assert.equal(h.document.activeElement,h.query);
  }
  assert(h.query.key('Enter'));
  assert.equal(h.document.activeElement,first);
  first.key('ArrowDown');
  assert.equal(h.document.activeElement,third);
  third.key('End');
  assert.equal(h.document.activeElement,last);
  last.key('Home');
  assert.equal(h.document.activeElement,first);
  first.key('ArrowUp');
  assert.equal(h.document.activeElement,h.query);
  h.query.key('ArrowUp');
  assert.equal(h.document.activeElement,last);
  last.key('ArrowDown');
  assert.equal(h.document.activeElement,h.query);
  h.search('missing');
  h.query.key('Enter');
  assert.equal(h.document.activeElement,h.query);
  assert.deepEqual(h.calls,[]);
});

test('filtering retires deletion consent and detached or hidden controls cannot target another record',()=>{
  const data=catalog(),h=fixture(data);
  const [,resume,remove,cancel,confirm]=h.rows()[0].children;
  remove.emit('click');
  assert.equal(h.document.activeElement,cancel);
  resume.emit('click');
  h.filter('partial');
  for(const button of [resume,remove,confirm]) button.emit('click');
  h.filter('all');
  confirm.emit('click');
  remove.emit('click');
  h.search('Build');
  confirm.emit('click');
  remove.emit('click');
  h.panel.show(data);
  for(const button of [resume,remove,confirm]) button.emit('click');
  assert.deepEqual(h.calls,[]);
  assert.equal(h.query.value,'Build');
  assert.equal(h.visible().length,3);
  const [,,newRemove,,newConfirm]=h.visible().at(-1).children;
  newRemove.emit('click');
  newConfirm.emit('click');
  newConfirm.emit('click');
  assert.deepEqual(h.calls,[['delete',{record:data.saved.at(-1).record}]]);
});

test('Escape cancels removal, clears filters, then erases the catalog and ignores late refreshes',()=>{
  const h=fixture();
  h.search('Deploy');
  h.filter('partial');
  const [,,remove,,confirm]=h.visible()[0].children;
  remove.emit('click');
  assert(h.panel.close());
  assert.equal(h.document.activeElement,remove);
  assert.equal(h.query.value,'Deploy');
  assert(h.panel.close());
  assert.equal(h.query.value,'');
  assert.equal(h.kind.value,'all');
  assert.equal(h.document.activeElement,h.query);
  h.search('private query');
  h.get('saved-refresh').emit('click');
  h.panel.update({...ready,locked:true});
  assert(h.panel.close());
  h.panel.show(catalog());
  h.panel.update(ready);
  confirm.emit('click');
  assert.equal(h.panel.close(),false);
  assert.equal(h.get('saved').hidden,true);
  assert.equal(h.query.value,'');
  assert.equal(h.get('saved-count').textContent,'');
  assert.deepEqual(h.rows(),[]);
  h.get('saved-toggle').emit('click');
  h.panel.show(catalog());
  assert.equal(h.visible().length,4);
  assert.deepEqual(h.calls,[['saved'],['saved']]);
});

test('filtering cannot free a full catalog or bypass unsent edits and active conversation locks',()=>{
  const data=catalog();
  data.capacity=data.saved.length;
  const h=fixture(data),[,resume]=h.rows()[0].children;
  h.panel.update({...ready,hasTurns:true});
  h.search('missing');
  h.get('shelve').emit('click');
  assert.equal(h.get('shelve').disabled,true);
  assert.match(h.get('saved-hint').textContent,/full/);
  h.search('Build');
  resume.emit('click');
  h.panel.update({...ready,edited:true});
  resume.emit('click');
  h.panel.update({...ready,locked:true});
  resume.emit('click');
  assert.deepEqual(h.calls,[]);
  h.panel.update(ready);
  const original={...data.saved[0].record};
  data.saved[0].record.slot='changed';
  resume.emit('click');
  assert.deepEqual(h.calls,[['resume',{record:original}]]);
});

test('IME blur and empty preedit keep actions locked until commit and never outlive the list',t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const h=fixture(),[,resume,remove,,confirm]=h.rows()[0].children;
  remove.emit('click');
  h.query.emit('compositionstart');
  h.search('任务',{isComposing:true});
  h.query.emit('compositionend',{data:''});
  assert(h.panel.close());
  h.query.key('Enter');
  for(const button of [resume,remove,confirm,h.get('saved-refresh')]) button.emit('click');
  assert.equal(h.query.disabled,false);
  assert.equal(h.visible().length,4);
  h.query.emit('keyup',{isComposing:false});
  assert.equal(h.visible().length,3);
  confirm.emit('click');
  h.search('deploy',{isComposing:true});
  h.query.emit('blur');
  t.mock.timers.tick(179);
  assert.equal(h.visible().length,3);
  t.mock.timers.tick(1);
  assert.equal(h.visible().length,1);
  assert.equal(h.visible()[0].children[1].disabled,false);
  h.search('private query',{isComposing:true});
  h.query.emit('blur');
  h.panel.reset();
  t.mock.timers.tick(200);
  assert.equal(h.get('saved-toggle').disabled,false);
  assert.equal(h.query.value,'');
  assert.deepEqual(h.rows(),[]);
  assert.deepEqual(h.calls,[]);
});

test('invalid or duplicate records close the list and invalidate previous controls',()=>{
  const data=catalog(),item=data.saved[0];
  for(const invalid of [
    {...data,saved:[item,item]}, {...data,capacity:9}, {...data,unavailable:-1},
    ...[{limit:101},{used:-1},{used:21},{title:'x'.repeat(161)},{shortened:'false'},
      {record:{slot:11,revision:'r'}},{record:{slot:'hidden',revision:''}}]
      .map(patch=>({...data,saved:[{...item,...patch}]})),
  ]){
    const h=fixture(),[,resume]=h.rows()[0].children;
    assert.throws(()=>h.panel.show(invalid),/Invalid saved task list/);
    resume.emit('click');
    assert.deepEqual(h.calls,[]);
    assert.deepEqual(h.rows(),[]);
    assert.equal(h.get('saved').hidden,true);
  }
});
