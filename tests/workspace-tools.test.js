import test from 'node:test';
import assert from 'node:assert/strict';
import {installWorkspaceTools} from '../web/workspace-tools.js';

const settle=()=>new Promise(setImmediate);
const identity={task:'jterm:task:fixture',incarnation:'11111111-1111-4111-8111-111111111111',generation:1};
const anchor={conversation:identity.task,event_id:'test:fixture',revision:'r1'};
const hit={anchor,title:'Verification',snippet:'pass',truncated:false,source:'Validation evidence'};
const page=(changes={})=>({kind:'page',page:{generation:1,scope:null,query:'pass',hits:[hit],next_before:'10',coverage:'Complete',...changes}});
const evidence=(changes={})=>({kind:'document',generation:1,document:{anchor,source:hit.source,text:'pass\r\n🙂 Pass passed',truncated:false,...changes}});

function fixture(...replies){
  const fields=new Map(),calls=[];
  let task={identity};
  function element(tag=''){
    return {tag,tagName:tag.toUpperCase(),nodeType:1,dataset:{},value:'',checked:false,children:[],hidden:false,disabled:false,events:new Map(),
      get textContent(){return this.children.map(child=>child.textContent??child).join('');},
      set textContent(text){this.children=[text];},
      append(...nodes){this.children.push(...nodes);},replaceChildren(...nodes){this.children=nodes;},
      contains(el){return this===el||this.children.some(child=>child.contains?.(el));},
      querySelectorAll(tag){return this.children.flatMap(node=>node.tag===tag?[node]:node.querySelectorAll?.(tag)??[]);},
      addEventListener(name,callback){this.events.set(name,callback);},
      fire(name,options={}){return this.events.get(name)?.({target:this,preventDefault(){},stopPropagation(){},...options});},
      focus(){doc.activeElement=this;},select(){},scrollIntoView(){}};
  }
  const doc={...element(),body:element(),createElement:element,getElementById(id){
    if(!fields.has(id))fields.set(id,element());
    return fields.get(id);
  }};
  const get=id=>doc.getElementById('tools-'+id);
  const root=doc.getElementById('workspace-tools');
  root.open=true;
  const tools=installWorkspaceTools(doc,{source:()=>task,invoke:async(command,{request,choice})=>{
    assert.equal(command,'workspace_tools');
    calls.push(choice);
    const reply=replies.shift();
    return {request,value:typeof reply==='function'?await reply():reply};
  }});
  const type=(field,value,opts)=>{get(field).value=value;get(field).fire('input',opts);};
  const scope=()=>{get('scope').checked=true;get('scope').fire('change');};
  const button=()=>get('results').querySelectorAll('button')[0];
  const search=async()=>{get('search').fire('submit');await settle();};
  type('query','pass');
  return {get,doc,root,tools,type,calls,button,scope,search,
    change(next){task=next;tools.controls();},async open(){button().fire('click');await settle();}};
}

test('task-only evidence cannot silently turn into a workspace search when confirmation is lost',async()=>{
  const h=fixture(page({scope:identity.task}),evidence(),page({generation:2}));
  h.scope();await h.search();await h.open();
  assert.deepEqual(h.calls[0],{operation:'search',scope:identity,query:'pass',include_archived:false});
  h.change(null);
  assert.equal(h.get('scope').checked,true);
  assert.equal(h.get('scope').disabled,false);
  assert.equal(h.get('submit').disabled,true);
  assert.equal(h.get('document-text').textContent,'');
  assert.deepEqual(h.get('document-identity').dataset,{});
  await h.search();assert.equal(h.calls.length,2);
  h.get('scope').checked=false;h.get('scope').fire('change');await h.search();
  assert.equal(h.calls[2].scope,null);
});

test('IME preedit preserves the prior page but cannot submit, read or page until committed',async()=>{
  const h=fixture(page(),evidence(),page({generation:2,query:'通过'}));
  await h.search();await h.open();
  const query=h.get('query'),button=h.button();
  query.fire('compositionstart');h.type('query','tong');query.fire('change');
  assert.equal(h.button(),button);
  assert.equal(h.get('document-text').textContent,evidence().document.text);
  query.fire('compositionend',{data:''});h.type('query','通过');
  button.fire('click');h.get('more').fire('click');await h.search();
  assert.equal(h.calls.length,2);
  query.fire('keyup');assert.equal(h.button(),undefined);
  assert.equal(h.get('document').hidden,true);
  await h.search();assert.equal(h.calls[2].query,'通过');
});

test('an old button cannot open a repeated anchor on a newer page of the same search',async()=>{
  const h=fixture(page(),page({next_before:null}),evidence());
  await h.search();const old=h.button();
  h.get('more').fire('click');await settle();old.fire('click');await settle();
  assert.equal(h.calls.length,2);
  assert.deepEqual(h.calls[1],{operation:'more',generation:1,scope:null,before:'10'});
  await h.open();assert.equal(h.calls.length,3);
});

test('actions check current query, task and archive controls before their change handlers',async()=>{
  for(const edit of [h=>{h.get('query').value='other';},h=>{h.get('scope').checked=true;},h=>{h.get('archived').checked=true;}]){
    const h=fixture(page(),evidence());
    await h.search();const button=h.button();
    edit(h);button.fire('click');await settle();h.get('more').fire('click');await settle();
    assert.equal(h.calls.length,1);
  }
});

test('retiring a task during an open discards the document even if the task returns',async()=>{
  let done;
  const h=fixture(page({scope:identity.task}),()=>new Promise(resolve=>{done=resolve;}));
  h.scope();await h.search();h.button().fire('click');
  h.change({identity:{...identity,generation:2}});h.change({identity});done(evidence());await settle();
  assert.equal(h.get('document').hidden,true);
  assert.equal(h.get('document-text').textContent,'');
  assert.deepEqual(h.get('document-identity').dataset,{});
  assert.equal(h.get('more').disabled,true);
});

test('local Find and Go to preserve evidence bytes and identity with no extra host activity',async()=>{
  const h=fixture(page(),evidence({truncated:true}));
  await h.search();const button=h.button();await h.open();
  assert.equal(h.doc.activeElement,h.get('document-text'));
  assert.match(h.get('status').textContent,/excerpt/);
  h.type('find','pass');
  assert.match(h.get('find-status').textContent,/1 of 3/);
  h.get('whole-word').checked=true;h.get('whole-word').fire('change');
  h.get('find-next').fire('click');assert.match(h.get('find-status').textContent,/2 of 2 .*Line 2/);
  h.type('goto-line','2：1');h.get('goto').fire('click');
  const body=h.get('document-text');
  assert.equal(body.children.find(n=>n.tag==='mark').textContent,'🙂');
  assert.equal(body.textContent,evidence().document.text);
  assert.deepEqual(h.get('document-identity').dataset,{conversation:anchor.conversation,eventId:anchor.event_id,revision:anchor.revision});
  h.get('back').fire('click');assert.equal(h.doc.activeElement,button);
  assert.equal(h.get('find').value,'');assert.equal(h.get('document').hidden,true);
  assert.equal(body.textContent,'');assert.equal(h.calls.length,2);
});

test('result navigation, reader dismissal and held Enter never issue an implicit read',async()=>{
  const hits=Array.from({length:4},(_,i)=>({...hit,anchor:{...anchor,event_id:'record-'+i}}));
  const h=fixture(page({hits}),evidence({anchor:hits[0].anchor}));
  await h.search();
  const buttons=h.get('results').querySelectorAll('button');
  h.get('results').clientHeight=125;
  buttons.forEach((btn,i)=>btn.parentElement={offsetTop:[0,48,122,190][i]});
  const press=(target,key,opts={})=>{
    let blocked=false;
    h.root.fire('keydown',{target,key,...opts,preventDefault(){blocked=true;}});
    return blocked;
  };
  assert.ok(press(h.get('query'),'ArrowUp'));
  assert.equal(h.doc.activeElement,buttons[3]);
  press(buttons[3],'Home');assert.equal(h.doc.activeElement,buttons[0]);
  press(buttons[0],'PageDown');assert.equal(h.doc.activeElement,buttons[2]);
  press(buttons[2],'Escape');assert.equal(h.doc.activeElement,h.get('query'));
  await h.open();
  const code='Enter';
  press(h.get('back'),'Enter',{code});
  h.get('back').fire('click');
  assert.equal(h.doc.activeElement,buttons[0]);
  assert.ok(press(buttons[0],'Enter',{code,repeat:false}));
  h.doc.fire('keyup',{code});
  assert.equal(press(buttons[0],'Enter',{code}),false);
  assert.equal(h.calls.length,2);
});

test('a delayed search restores the query only if the user has not moved to another control',async()=>{
  for(const moved of [false,true]){
    let finish;
    const h=fixture(()=>new Promise(resolve=>{finish=resolve;}));
    h.get('query').focus();
    h.get('search').fire('submit');
    assert.ok(h.get('query').disabled);
    const other=h.doc.getElementById('center-heading');
    (moved?other:h.doc.body).focus();
    finish(page());await settle();
    assert.equal(h.doc.activeElement,moved?other:h.get('query'));
  }
});

test('older pages must advance and invalid or replaced records never open in the reader',async()=>{
  const h=fixture(page(),page({next_before:'11'}),evidence({anchor:{...anchor,revision:'changed'}}));
  await h.search();
  h.get('more').fire('click');await settle();
  assert.match(h.get('status').textContent,/cursor did not advance/);
  await h.open();
  assert.match(h.get('status').textContent,/different evidence revision/);
  assert.equal(h.get('document').hidden,true);
  assert.equal(h.get('document-text').textContent,'');
});
