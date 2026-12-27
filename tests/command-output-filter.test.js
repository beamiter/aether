import assert from 'node:assert/strict';
import test from 'node:test';
import {installOutputFilter,projectLines} from '../web/command-output-filter.js';

test('filter projection preserves terminal line boundaries and overlapping context',()=>{
  assert.deepEqual(projectLines('文\nb\n\nβ\n🧪', [[0,1],[2,3],[4,5]]),
    {matched:3,total:5,shown:3,text:'文\n\n🧪'});
  assert.deepEqual(projectLines('文\nb\n\nβ\n🧪', [[1,2],[3,4]],false,1),
    {matched:2,total:5,shown:5,text:'文\nb\n\nβ\n🧪'});
  assert.deepEqual(projectLines('a\nb\nc\n', [[1,2]],true),
    {matched:1,total:3,shown:2,text:'a\nc\n'});
  assert.equal(projectLines('\n'.repeat(262144),[[0,262144]],false,10).shown,262144);
  assert.equal(projectLines('row\n'.repeat(60000)+'完成',[[60000,60001]]).text,'完成');
  assert.throws(()=>projectLines('x'.repeat(262145),[]));
  assert.deepEqual(projectLines('',[]),{text:'',total:0,matched:0,shown:0});
  for(const ranges of [null,[[1,1]],[[2,1]],[[0,2],[1,2]],[[0,1],[1,2]],[[0,3]],[[0,0.5]],[[-1,0]],[[,1]],[[0,,]]]){
    assert.throws(()=>projectLines('one\ntwo',ranges));
  }
  for(const n of [1.5,-1,11,Infinity])assert.throws(()=>projectLines('a',[],false,n));
});

test('filtering and inverting every combination of nearby ranges preserves exact Unicode lines',()=>{
  for(const last of ['终','终\n']){
    const lines=['\n','中文\n','🧪\n','e\u0301\n','\n','x\ty\n',last];
    for(let mask=0;mask<1<<lines.length;mask++){
      const ranges=[],hits=lines.map((_,i)=>Boolean(mask&(1<<i)));
      for(const [i,hit] of hits.entries()){
        if(!hit)continue;
        if(hits[i-1])ranges.at(-1)[1]++;
        else ranges.push([i,i+1]);
      }
      for(const drop of [false,true])for(const context of [0,1,2,10]){
        const kept=lines.filter((_,i)=>hits.some((hit,j)=>hit!==drop&&Math.abs(i-j)<=context));
        assert.deepEqual(projectLines(lines.join(''),ranges,drop,context),
          {text:kept.join(''),matched:hits.filter(Boolean).length,total:lines.length,shown:kept.length});
      }
    }
  }
});

function fixture(text='one\ntwo\nthree',onCopy){
  const nodes=new Map();
  const make=()=>({
    events:{},hidden:false,value:'',dataset:{},open:false,isConnected:true,
    addEventListener(name,fn){this.events[name]=fn;},select(){},insertBefore(){},focus(){},
    append(){},contains(){return false;},querySelector(){return {scrollIntoView(){}};},
  });
  const node=key=>{if(!nodes.has(key))nodes.set(key,make());return nodes.get(key);};
  const document={querySelector:id=>node(id.slice('#block-lines-'.length))};
  const identity={sequence:'41',revision:'a'.repeat(64)},record={...identity,output:{text}};
  let owner={},retained=true;
  const card=make(),output=make(),pending=[],copies=[];
  card.querySelector=()=>output;
  const filter=installOutputFilter(document,{
    panel:make(),getOwner:()=>owner,cardFor:()=>retained?card:null,copy:text=>{copies.push(text);return onCopy?.();},
    scan:(_,selection,query,options)=>new Promise((resolve,reject)=>pending.push({selection,query,options,resolve,reject})),returnToTerminal(){},
  });
  const reply=(ranges=[[1,2]],id=identity)=>pending.shift().resolve({ranges,record:id});
  const submit=query=>{node('query').value=query;node('form').events.submit({preventDefault(){}});};
  function change(key,value){
    const field=node(key);
    if(key==='context')field.value=String(value);else field.checked=value;
    field.events.change();
  }
  return {node,pending,copies,identity,reply,submit,change,output,open:()=>filter.open(record,card),
    close:filter.close,expire:()=>{retained=false;filter.sync();},switch:()=>{owner={};filter.sync();},
    changeOwner:()=>{owner={};}};
}
const tick=()=>new Promise(resolve=>setTimeout(resolve,7));
const flush=()=>new Promise(resolve=>setImmediate(resolve));

test('numbered filtering keeps source positions and marks shared context without rescanning',async()=>{
  const h=fixture('a\n文\n\n🧪\ne\nf\ng\nh\ni\n終');
  h.open();h.submit('文|🧪|終');h.change('regex',true);await tick();
  h.change('context',1);h.change('numbers',true);await tick();
  assert.equal(h.pending.length,1);
  const ranges=[[1,2],[3,4],[9,10]];
  h.reply(ranges);await tick();
  const result=h.node('result');
  assert.equal(result.textContent,' 1- a\n 2: 文\n 3- \n 4: 🧪\n 5- e\n 9- i\n10: 終');
  h.change('context',0);
  assert.equal(result.textContent,' 2: 文\n 4: 🧪\n10: 終');
  h.change('drop',true);
  assert.equal(result.textContent,' 1: a\n 3: \n 5: e\n 6: f\n 7: g\n 8: h\n 9: i\n');
  h.change('context',1);
  assert.equal(result.textContent,' 1: a\n 2- 文\n 3: \n 4- 🧪\n 5: e\n 6: f\n 7: g\n 8: h\n 9: i\n10- 終');
  h.change('numbers',false);await tick();
  assert.equal(result.textContent,'a\n文\n\n🧪\ne\nf\ng\nh\ni\n終');
  assert.equal(h.pending.length,0);
  h.change('case',true);await tick();
  assert.equal(h.pending.length,1);
  assert.equal(h.node('copy').disabled,true);
  h.reply([]);await tick();
  assert.match(h.node('status').textContent,/0 matched/);
});

test('copy rechecks source rows, ignores obsolete projections and omits number prefixes',async()=>{
  const h=fixture('文\n文\n🧪');
  h.open();h.submit('文');await tick();h.reply();await tick();
  h.change('numbers',true);
  assert.equal(h.node('result').textContent,'2: 文\n');
  h.node('copy').events.click();h.reply([[0,1]]);await tick();
  assert.deepEqual(h.copies,[]);
  assert.match(h.node('status').textContent,/changed/);
  h.change('numbers',false);
  assert.equal(h.node('result').textContent,'');
  assert.equal(h.node('copy').disabled,true);
  await tick();h.reply();await tick();
  h.change('numbers',true);
  h.node('copy').events.click();h.change('context',1);h.reply();await tick();
  assert.deepEqual(h.copies,[]);
  h.node('copy').events.click();h.reply();await tick();
  assert.deepEqual(h.copies,['文\n文\n🧪']);
  h.close();h.open();await tick();
  assert.equal(h.node('numbers').checked,true);
  assert.equal(h.node('result').textContent,'');
  assert.equal(h.pending.length,1);
  h.reply();await tick();
  assert.equal(h.node('result').textContent,'1- 文\n2: 文\n3- 🧪');
});

test('dense blank lines keep their numbers across batches without a phantom final row',async()=>{
  const h=fixture('\n'.repeat(262144));
  h.open();await tick();h.reply([[0,262144]]);await tick();
  h.change('numbers',true);
  const result=h.node('result').textContent;
  assert.equal(result.length,9*262144);
  assert.ok(result.startsWith('     1: \n'));
  assert.ok(result.includes('  1024: \n  1025: \n'));
  assert.ok(result.endsWith('262144: \n'));
});

test('a late filter response never replaces a newer query or survives a pane switch',async()=>{
  const h=fixture();
  h.open();await tick();
  h.submit('one');await tick();
  h.submit('two');await tick();
  assert.equal(h.pending.length,1);
  h.reply([[0,3]]);await tick();
  assert.equal(h.node('result').textContent,'');
  assert.equal(h.pending[0].query,'two');
  h.reply();await tick();
  assert.equal(h.node('result').textContent,'two\n');
  assert.equal(h.output.hidden,true);
  const copy=h.node('copy').events.click();
  h.switch();h.reply();await copy;await tick();
  assert.equal(h.output.hidden,false);
  assert.equal(h.node('result').textContent,'');
  assert.equal(h.node('form').hidden,true);
  assert.deepEqual(h.copies,[]);
});

test('filter preedit retires the previous projection without saving or submitting candidate text',async()=>{
  const h=fixture(),query=h.node('query');
  h.open();h.submit('two');await tick();h.reply();await tick();
  assert.equal(h.node('copy').disabled,false);
  query.events.compositionstart?.();
  assert.equal(h.node('copy').disabled,true);
  assert.equal(h.node('result').textContent,'');
  query.value='zhong';query.events.input({isComposing:true});
  h.node('regex').events.change();
  h.submit('zhong');
  await tick();
  assert.equal(h.pending.length,0);
  h.close();h.open();
  query.events.compositionend();
  await tick();
  assert.equal(query.value,'two');
  assert.equal(h.pending[0].query,'two');

  query.events.compositionstart?.();
  h.reply();await tick();
  assert.equal(h.node('copy').disabled,true);
  query.value='中文';
  query.events.input({isComposing:false});
  query.events.compositionend();
  query.events.input({isComposing:false});
  await new Promise(resolve=>setTimeout(resolve,105));
  assert.deepEqual(h.pending.map(item=>item.query),['中文']);
  h.reply([]);await tick();
  assert.match(h.node('status').textContent,/0 of 3 lines/);
});

test('a missing IME end recovers on blur, waiting through a second preedit and coalescing late input',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const h=fixture('one\n中文\nthree'),query=h.node('query'),events=query.events;
  h.open();h.submit('one');t.mock.timers.tick(0);h.reply([[0,1]]);await flush();
  h.node('copy').events.click();
  events.compositionstart();
  query.value='zhong';events.input({isComposing:true});events.blur();
  h.reply([[0,1]]);await flush();
  assert.deepEqual(h.copies,[]);
  t.mock.timers.tick(120);
  events.compositionstart();
  query.value='zhongwen';events.input({isComposing:true});
  h.change('case',true);
  t.mock.timers.tick(400);
  assert.equal(h.pending.length,0);
  assert.equal(h.node('copy').disabled,true);
  events.blur();
  query.value='中文';events.input({isComposing:false});
  t.mock.timers.tick(179);
  assert.equal(h.pending.length,0);
  t.mock.timers.tick(1);t.mock.timers.tick(85);
  assert.deepEqual(h.pending.map(item=>item.query),['中文']);
  assert.equal(h.pending[0].options.matchCase,true);
  // The late commit and an unchanged input must not replace an in-flight
  // scan or invalidate the verified result once it has rendered.
  events.compositionend({data:'文'});events.input({isComposing:false});
  t.mock.timers.tick(100);
  h.reply();await flush();
  events.input({isComposing:false});t.mock.timers.tick(100);
  assert.equal(h.pending.length,0);
  assert.equal(h.node('result').textContent,'中文\n');
  assert.equal(h.node('copy').disabled,false);
});

test('GTK empty end waits for commit and implicit input pairs unblock a pending scan',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const h=fixture(),query=h.node('query'),events=query.events;
  h.open();t.mock.timers.tick(0);
  events.compositionstart();
  query.value='u4e2d';events.input({isComposing:true});
  query.value='';events.input({isComposing:true,inputType:'deleteCompositionText'});
  events.compositionend({data:''});
  h.reply([[0,3]]);await flush();t.mock.timers.tick(100);
  assert.equal(h.pending.length,0);
  assert.equal(h.node('result').textContent,'');
  query.value='中';events.input({isComposing:true,inputType:'insertFromComposition'});
  events.compositionend({data:'中'});events.keyup({isComposing:false});
  t.mock.timers.tick(100);
  assert.deepEqual(h.pending.map(item=>item.query),['中']);
  query.value='t';events.input({isComposing:true});
  query.value='two';events.input({isComposing:false});
  t.mock.timers.tick(100);
  h.pending.shift().reject(Error('obsolete scan'));await flush();
  assert.equal(h.node('status').textContent,'Filtering…');
  assert.deepEqual(h.pending.map(item=>item.query),['two']);
  h.reply();await flush();
  assert.equal(h.node('result').textContent,'two\n');
});

test('deferred blur never saves uncommitted text across a close or an owner change before sync',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  for(const delayedClose of [true,false]){
    const h=fixture(),query=h.node('query'),events=query.events;
    h.open();h.submit('two');t.mock.timers.tick(0);h.reply();await flush();
    events.compositionstart();
    query.value='uncommitted';events.input({isComposing:true});events.blur();
    if(delayedClose){h.changeOwner();t.mock.timers.tick(300);}
    h.close();h.open();
    t.mock.timers.tick(300);
    assert.equal(query.value,'two');
    assert.deepEqual(h.pending.map(item=>item.query),['two']);
    h.reply();await flush();
    assert.equal(h.node('result').textContent,'two\n');
  }
});

test('a scan or copy recheck cannot use controls that changed before their event arrived',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const h=fixture(),query=h.node('query');
  h.open();h.submit('two');t.mock.timers.tick(0);
  query.value='one';h.reply();await flush();
  assert.equal(h.node('result').textContent,'');
  assert.equal(h.node('copy').disabled,true);
  query.value='two';query.events.input();t.mock.timers.tick(100);h.reply();await flush();
  for(const field of ['context','drop','numbers','case','word','regex','query']){
    h.node('copy').events.click();
    const control=h.node(field);
    if(field==='context')control.value='1';
    else if(field==='query')control.value='three';
    else control.checked=true;
    h.reply();await flush();
    assert.deepEqual(h.copies,[],field);
    if(field==='query'){
      query.value='two';query.events.input();t.mock.timers.tick(100);
    }else control.events.change();
    t.mock.timers.tick(0);
    if(['context','drop','numbers'].includes(field))assert.equal(h.pending.length,0);
    else{h.reply();await flush();}
    assert.equal(h.node('copy').disabled,false,field);
  }
});

test('a clipboard completion cannot update a later preedit or the next copy operation',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const writes=[],h=fixture(undefined,()=>new Promise((resolve,reject)=>writes.push({resolve,reject})));
  h.open();h.submit('one');t.mock.timers.tick(0);h.reply([[0,1]]);await flush();
  h.node('copy').events.click();h.reply([[0,1]]);await flush();
  h.node('query').events.compositionstart();
  h.node('query').value='two';h.node('query').events.compositionend({data:'two'});
  t.mock.timers.tick(100);h.reply();await flush();
  h.node('copy').events.click();
  writes[0].reject(Error('expired write'));await flush();
  assert.equal(h.node('copy').disabled,true);
  assert.equal(h.node('status').textContent,'1 of 3 lines · 1 matched');
  h.reply();await flush();writes[1].resolve();await flush();
  assert.deepEqual(h.copies,['one\n','two\n']);
  assert.equal(h.node('status').textContent,'Copied 1 line.');
});

test('output copy verifies the same query, record, and projected text before writing',async()=>{
  const h=fixture();
  h.open();h.submit('two');await tick();h.reply();await tick();
  h.node('copy').events.click();h.reply([[0,1]]);await tick();
  assert.deepEqual(h.copies,[]);
  h.node('copy').events.click();h.reply();await tick();
  assert.deepEqual(h.copies,['two\n']);
  h.close();h.open();await tick();
  assert.equal(h.node('query').value,'two');
  h.reply([[1,2]],{...h.identity,sequence:'42'});await tick();
  assert.equal(h.node('copy').disabled,true);
  assert.match(h.node('status').textContent,/changed/);
  h.expire();
  assert.equal(h.node('form').hidden,true);
});
