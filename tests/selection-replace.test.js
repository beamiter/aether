import test from 'node:test';
import assert from 'node:assert/strict';
import {installSelectionReplace,validReplacement} from '../web/selection-replace.js';

const pair={text:'two two',count:2,marks:[[0,3,0,3],[4,7,4,7]]};
const tick=()=>new Promise(setImmediate);
function fixture(t,source='one one',prompt={generation:'7',input_revision:'0'}){
  t.mock.timers.enable({apis:['setTimeout']});
  const nodes=new Map(),reads=[],copies=[],inserts=[],reports=[],held=[];
  let owner={epoch:2,generation:5};
  function node(){
    return {events:{},value:'',checked:false,open:false,children:[],
      addEventListener(type,fn){this.events[type]=fn;},
      focus(){document.activeElement=this;},setAttribute(key,value){this[key]=value;},removeAttribute(key){delete this[key];},
      toggleAttribute(key,value){if(value)this[key]=true;else delete this[key];},
      set textContent(value){this.children=[value];},
      get textContent(){return this.children.map(part=>typeof part==='string'?part:part.textContent).join('');},
      replaceChildren(...children){this.children=children;},
      showModal(){this.open=true;},close(){this.open=false;},
      key(key,extra={}){return this.events.keydown({key,preventDefault(){},stopPropagation(){},...extra});},
    };
  }
  const get=id=>{
    if(!nodes.has(id))nodes.set(id,node());
    return nodes.get(id);
  };
  const document={querySelector:selector=>get(selector.replace(/^#replace-/,'')),createElement:node};
  const panel=installSelectionReplace(document,{
    getOwner:()=>owner,read:()=>source,stamp:()=>prompt,
    preview:request=>new Promise((resolve,reject)=>reads.push({request,resolve,reject})),
    copy:text=>copies.push(text),insert:(...args)=>inserts.push(args),
    report:message=>reports.push(message),restore(){},holdKey:event=>held.push(event.code),
  });
  const dialog=get('#selection-replace');
  const edit=(name,value,event={})=>{
    get(name).value=value;get(name).events.input(event);t.mock.timers.tick(100);
  };
  return {panel,dialog,get,reads,copies,inserts,reports,held,edit,owner,prompt,document,
    retire(){owner={...owner};panel.updateOwner();}};
}

test('paired UTF-16 marks respect emoji, empty replacements and unchanged text',()=>{
  assert.ok(validReplacement('🧪文',{text:'文',count:1,marks:[[0,2,0,0]]}));
  assert.ok(validReplacement('one one',pair));
  assert.ok(!validReplacement('🧪文',{text:'文',count:1,marks:[[0,1,0,0]]}));
  assert.ok(!validReplacement('one.one',pair));
  assert.ok(!validReplacement('one one',{...pair,marks:[[0,3,0,3],[2,7,4,7]]}));
  assert.ok(!validReplacement('one one',{...pair,count:3}));
  assert.ok(!validReplacement('one one',{...pair,text:'unverified'}));
  assert.ok(!validReplacement('one one',{...pair,text:'a'.repeat(262145)}));
});

test('preview coalesces changes and invalidates stale results before copy or insert',async t=>{
  const h=fixture(t);
  await h.panel.open();
  h.edit('find','試',{isComposing:true});
  assert.equal(h.reads.length,0);
  h.edit('find','one');
  h.edit('value','temporary');
  h.edit('value','two');
  assert.equal(h.reads.length,1);
  h.reads[0].resolve({text:'',count:0,marks:[]});await tick();
  assert.equal(h.reads.length,2);
  assert.equal(h.reads[1].request.replacement,'two');
  assert.equal(h.get('copy').disabled,true);
  h.reads[1].resolve(pair);await tick();
  assert.equal(h.get('copy').disabled,false);
  assert.equal(h.get('insert').disabled,false);
  assert.deepEqual(h.copies,[]);
  h.dialog.key('F3');assert.match(h.get('status').textContent,/2 \/ 2/);
  h.dialog.key('Enter',{ctrlKey:true,repeat:true});
  h.dialog.key('Enter',{ctrlKey:true,isComposing:true});
  assert.deepEqual(h.copies,[]);
  h.dialog.key('Enter',{ctrlKey:true});await tick();
  assert.deepEqual(h.copies,['two two']);
  h.edit('find','(');
  h.reads.at(-1).reject(Error('Invalid regular expression'));await tick();
  assert.equal(h.get('copy').disabled,true);
  assert.equal(h.get('insert').disabled,true);
  assert.match(h.get('status').textContent,/Invalid/);
  await h.get('insert').events.click();
  assert.deepEqual(h.inserts,[]);
});

test('only the dismissal key is held when a replacement preview closes over the terminal',async t=>{
  const h=fixture(t);
  await h.panel.open();h.edit('find','one');
  h.reads[0].resolve(pair);await tick();
  const press=(code,extra={})=>{
    let prevented=false;
    h.dialog.key(code==='Escape'?'Escape':'Enter',{target:h.get('close'),code,...extra,preventDefault(){prevented=true;}});
    return prevented;
  };
  assert.ok(press('Enter',{ctrlKey:true}));await tick();
  assert.deepEqual(h.copies,[pair.text]);
  assert.ok(press('Enter',{target:h.get('value')}));
  for(const code of ['Enter','NumpadEnter','Escape']){
    for(const guard of [{isComposing:true},{keyCode:229},{defaultPrevented:true}])press(code,guard);
    assert.ok(press(code,{repeat:true}));
    assert.deepEqual(h.held,[]);
    assert.equal(press(code,{shiftKey:true}),false);
    assert.deepEqual(h.held.splice(0),[code]);
  }
  h.get('find').events.compositionstart();
  assert.ok(press('Escape'));
  assert.deepEqual(h.held,[]);
});

test('insertion delivers one line to the opening attachment only after Return is released',async t=>{
  const h=fixture(t);
  await h.panel.open();h.edit('find','one');
  h.reads[0].resolve(pair);await tick();
  h.dialog.key('Enter',{target:h.get('insert')});
  h.dialog.key('Enter',{target:h.get('insert'),repeat:true});
  assert.deepEqual(h.inserts,[]);
  assert.deepEqual(h.held,[]);
  h.get('insert').events.keyup({key:'Enter'});await tick();
  assert.equal(h.inserts.length,1);
  assert.deepEqual(h.inserts[0].slice(0,3),[h.owner,h.prompt,'two two']);
  assert.equal(h.dialog.open,false);
  assert.equal(h.get('find').value,'');
  assert.equal(h.get('result').textContent,'');
});

test('a stray, modified or stale Return release cannot insert a replacement',async t=>{
  const h=fixture(t);
  await h.panel.open();h.edit('find','one');
  h.reads[0].resolve(pair);await tick();
  const button=h.get('insert');
  const press=extra=>h.dialog.key('Enter',{target:button,code:'Enter',...extra});
  const release=async(code='Enter')=>{button.events.keyup({key:'Enter',code});await tick();};
  await release();
  for(const flag of ['ctrlKey','metaKey','altKey','shiftKey','isComposing','repeat']){
    press({[flag]:true});await tick();await release();
  }
  press();button.events.blur();await release();
  press();await release('NumpadEnter');
  press();h.edit('value','two');
  h.reads.at(-1).resolve(pair);await tick();await release();
  assert.deepEqual(h.inserts,[]);
  assert.deepEqual(h.copies,['two two']);
  assert.equal(h.dialog.open,true);
});

test('multiline results stay copy-only and attachment changes drop late previews',async t=>{
  const h=fixture(t);
  await h.panel.open();h.edit('find','one');
  h.reads[0].resolve({text:'a\nb',count:1,marks:[[0,7,0,3]]});await tick();
  assert.equal(h.get('insert').disabled,true);
  assert.equal(h.get('copy').disabled,false);
  h.edit('find','t');h.retire();
  h.reads[1].resolve(pair);await tick();
  assert.equal(h.dialog.open,false);
  assert.equal(h.get('result').textContent,'');
  assert.deepEqual([...h.copies,...h.inserts],[]);
});

test('skip and restore use original UTF-16 spans for captures, deletions and zero-width matches',async t=>{
  const h=fixture(t,'🙂A:中B');
  await h.panel.open();h.edit('find','.');
  const proposed={text:'一:😀B!',count:4,marks:[[0,2,0,1],[2,3,1,1],[4,5,2,4],[6,6,5,6]]};
  h.reads[0].resolve(proposed);await tick();
  const result=h.get('result'),marks=result.children.filter(part=>typeof part!=='string');
  const toggle=()=>h.dialog.key('s',{altKey:true});
  h.dialog.key('F3',{shiftKey:true});
  toggle();
  assert.equal(result.textContent,'一:😀B');
  h.dialog.key('s',{altKey:true,repeat:true});
  h.dialog.key('s',{altKey:true,ctrlKey:true});
  assert.equal(h.get('skip').textContent,'Include change');
  h.dialog.key('F3');h.dialog.key('F3');
  h.get('skip').events.click();
  assert.equal(result.textContent,'一A:😀B');
  h.dialog.key('F3',{shiftKey:true});toggle();
  assert.equal(result.textContent,'🙂A:😀B');
  assert.equal(h.get('original').textContent,'🙂A:中B');
  assert.equal(marks[0]['data-skipped'],true);
  assert.match(h.get('status').textContent,/1 replacement · 3 skipped/);
  h.dialog.key('Enter',{ctrlKey:true});await tick();
  assert.deepEqual(h.copies,['🙂A:😀B']);
  h.dialog.key('F3');h.dialog.key('F3');toggle();
  assert.equal(result.textContent,'🙂A:中B');
  assert.equal(h.get('copy').disabled,true);
  assert.equal(h.get('insert').disabled,true);
  h.get('reset').events.click();
  assert.equal(result.textContent,proposed.text);
  assert.equal(h.get('reset').disabled,true);
  assert.ok(marks.every(mark=>!mark['data-skipped']));
  assert.equal(result.children[1],marks[0]);
  toggle();
  await h.get('insert').events.click();
  assert.equal(h.inserts[0][2],'一:中B!');
  assert.equal(h.reads.length,1);
  assert.equal(h.dialog.open,false);
});

test('a skipped change rechecks insertion limits and disarms a pending Return',async t=>{
  const h=fixture(t,'one\ntwo');
  await h.panel.open();h.edit('find','(one\\n|two)');
  h.reads[0].resolve({text:'12',count:2,marks:[[0,4,0,1],[4,7,1,2]]});await tick();
  const button=h.get('insert');
  h.dialog.key('Enter',{target:button,code:'Enter'});
  h.get('skip').events.click();
  assert.equal(h.get('result').textContent,'one\n2');
  assert.equal(button.disabled,true);
  assert.equal(h.get('copy').disabled,false);
  h.get('reset').events.click();
  assert.equal(button.disabled,false);
  button.events.keyup({key:'Enter',code:'Enter'});await tick();
  assert.equal(h.inserts.length,0);
  h.get('skip').events.click();
  h.edit('value','other');
  assert.equal(h.get('reset').disabled,true);
  assert.equal(h.get('skip').disabled,true);
  h.get('reset').events.click();
  assert.equal(h.get('result').textContent,'');
  h.retire();
  h.reads.at(-1).resolve({text:'12',count:2,marks:[[0,4,0,1],[4,7,1,2]]});await tick();
  assert.equal(h.get('original').textContent,'');
  assert.equal(h.get('result').textContent,'');
});

test('held Space and mouse gestures cannot deliver a changed review',async t=>{
  const h=fixture(t);
  await h.panel.open();h.edit('find','one');
  h.reads[0].resolve(pair);await tick();
  for(const button of [h.get('insert'),h.get('copy')]){
    const release=()=>button.events.keyup({key:' ',code:'Space'});
    const press=extra=>h.dialog.key(' ',{target:button,code:'Space',...extra});
    press({ctrlKey:true});release();
    press();h.dialog.key('s',{altKey:true});release();
    button.events.pointerdown();
    h.get('skip').events.click();
    await button.events.click({detail:1});
    assert.deepEqual([...h.copies,...h.inserts],[]);
  }
  const target=h.get('insert');
  h.dialog.key(' ',{target,code:'Space'});
  h.dialog.key(' ',{target,code:'Space',repeat:true});
  target.events.keyup({key:' ',code:'Space'});await tick();
  assert.equal(h.inserts.length,1);
  assert.equal(h.inserts[0][2],pair.text);
});

test('copy preserves keyboard focus and skips cannot leave it on a disabled action',async t=>{
  const h=fixture(t);
  await h.panel.open();h.edit('find','one');
  h.reads[0].resolve(pair);await tick();
  const value=h.get('value'),output=h.get('result');
  value.focus();
  h.dialog.key('Enter',{ctrlKey:true,target:value});
  assert.equal(h.document.activeElement,h.get('status'));
  await tick();
  assert.equal(h.document.activeElement,value);
  h.dialog.key('Enter',{ctrlKey:true,target:value});
  output.focus();await tick();
  assert.equal(h.document.activeElement,output);
  h.get('insert').focus();
  h.dialog.key('s',{altKey:true});h.dialog.key('F3');h.dialog.key('s',{altKey:true});
  assert.equal(h.document.activeElement,h.get('skip'));
  h.get('reset').focus();h.get('reset').events.click();
  assert.equal(h.document.activeElement,h.get('skip'));
});

test('mixed expansions cannot exceed the UTF-8 preview budget or leave a partial result',async t=>{
  const long='地'.repeat(70000),h=fixture(t,long+'!');
  await h.panel.open();h.edit('find','pattern');
  const expanded='文'.repeat(70000);
  h.reads[0].resolve({text:expanded,count:2,marks:[[0,70000,0,0],[70000,70001,0,70000]]});await tick();
  assert.equal(h.get('result')['data-long-line'],true);
  h.get('skip').events.click();
  assert.match(h.get('status').textContent,/exceed 256 KiB/);
  assert.equal(h.get('result').textContent,expanded);
  assert.equal(h.get('reset').disabled,true);
  await h.get('copy').events.click();
  assert.deepEqual(h.copies,[expanded]);
  h.get('next').events.click();h.get('skip').events.click();
  assert.equal(h.get('result').textContent,'!');
  assert.equal(h.get('result')['data-long-line'],undefined);
  assert.equal(h.get('insert').disabled,false);
});

test('exactly 200 changes can be reviewed individually, larger previews retain the entire native result',async t=>{
  const h=fixture(t,'a'.repeat(201));
  await h.panel.open();h.edit('find','a');
  const marks=Array.from({length:200},(_,i)=>[i,i+1,i,i+1]);
  h.reads[0].resolve({text:'b'.repeat(200)+'a',count:200,marks});await tick();
  h.dialog.key('F3',{shiftKey:true});
  h.get('skip').events.click();
  assert.equal(h.get('result').textContent,'b'.repeat(199)+'aa');
  h.edit('find','.');
  h.reads[1].resolve({text:'c'.repeat(201),count:201,marks});await tick();
  assert.equal(h.get('skip').disabled,true);
  h.dialog.key('s',{altKey:true});
  await h.get('copy').events.click();
  assert.deepEqual(h.copies,['c'.repeat(201)]);
});

test('overlapping IME edits retire review actions immediately and never preview preedit text',async t=>{
  const h=fixture(t);
  await h.panel.open();h.edit('find','one');
  h.reads[0].resolve(pair);await tick();
  const find=h.get('find').events,value=h.get('value').events;
  find.compositionstart();
  assert.equal(h.get('copy').disabled,true);
  assert.equal(h.get('skip').disabled,true);
  h.edit('find','preedit',{isComposing:true});
  find.compositionend({data:''});
  h.dialog.key('Enter',{ctrlKey:true});
  value.compositionstart();
  h.get('find').value='一';find.compositionend({data:'一'});
  h.edit('value','temp',{isComposing:true});
  assert.deepEqual(h.copies,[]);
  assert.equal(h.reads.length,1);
  h.get('value').value='二';value.blur();
  t.mock.timers.tick(180);
  assert.equal(h.reads.length,1);
  t.mock.timers.tick(100);
  assert.deepEqual(h.reads.map(row=>[row.request.find,row.request.replacement]),[['one',''],['一','二']]);
  h.retire();t.mock.timers.tick(500);
  assert.equal(h.reads.length,2);
});
