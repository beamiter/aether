import test from 'node:test';
import assert from 'node:assert/strict';
import {installSelectionReplace,validReplacement} from '../web/selection-replace.js';

const pair={text:'two two',count:2,marks:[[0,3,0,3],[4,7,4,7]]};
const tick=()=>new Promise(setImmediate);
function fixture(t,source='one one',prompt={generation:'7',input_revision:'0'}){
  t.mock.timers.enable({apis:['setTimeout']});
  const nodes=new Map(),reads=[],copies=[],inserts=[],reports=[];
  let owner={epoch:2,generation:5};
  function node(){
    return {events:{},value:'',checked:false,open:false,children:[],
      addEventListener(type,fn){this.events[type]=fn;},
      focus(){},setAttribute(){},removeAttribute(){},
      replaceChildren(...children){this.children=children;},
      showModal(){this.open=true;},close(){this.open=false;},
      key(key,extra={}){return this.events.keydown({key,preventDefault(){},stopPropagation(){},...extra});},
    };
  }
  const get=id=>{
    if(!nodes.has(id))nodes.set(id,node());
    return nodes.get(id);
  };
  const panel=installSelectionReplace({querySelector:selector=>get(selector.replace(/^#replace-/,'')),createElement:node},{
    getOwner:()=>owner,read:()=>source,stamp:()=>prompt,
    preview:request=>new Promise((resolve,reject)=>reads.push({request,resolve,reject})),
    copy:text=>copies.push(text),insert:(...args)=>inserts.push(args),
    report:message=>reports.push(message),restore(){},
  });
  const dialog=get('#selection-replace');
  const edit=(name,value,event={})=>{
    get(name).value=value;get(name).events.input(event);t.mock.timers.tick(100);
  };
  return {panel,dialog,get,reads,copies,inserts,reports,edit,owner,prompt,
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

test('insertion delivers one line to the opening attachment only after Return is released',async t=>{
  const h=fixture(t);
  await h.panel.open();h.edit('find','one');
  h.reads[0].resolve(pair);await tick();
  h.dialog.key('Enter',{target:h.get('insert')});
  h.dialog.key('Enter',{target:h.get('insert'),repeat:true});
  assert.deepEqual(h.inserts,[]);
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
