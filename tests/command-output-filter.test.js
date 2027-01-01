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

function fixture(text='one\ntwo\nthree',onCopy,win){
  const nodes=new Map();
  const make=()=>({
    events:{},hidden:false,value:'',dataset:{},open:false,isConnected:true,
    addEventListener(name,fn){this.events[name]=fn;},select(){},insertBefore(){},focus(){document.activeElement=this;},
    scrollIntoView(){},setSelectionRange(start,end){this.selection=[start,end];},
    replaceChildren(...parts){
      this.mark=parts.find(part=>typeof part==='object');
      this.textContent=parts.map(part=>part.textContent??part).join('');
    },
    append(){},contains(){return false;},querySelector(){return {scrollIntoView(){}};},
  });
  const node=key=>{if(!nodes.has(key))nodes.set(key,make());return nodes.get(key);};
  const capture={};
  const document={defaultView:win,querySelector:id=>node(id.slice('#block-lines-'.length)),createElement:make,
    addEventListener(name,fn){capture[name]=fn;},hasFocus:()=>!document.blurred};
  const identity={sequence:'41',revision:'a'.repeat(64)},record={...identity,output:{text}};
  let owner={},retained=true;
  const card=make(),output=make(),pending=[],copies=[];
  output.value=text;
  node('form').contains=target=>[...nodes.values()].includes(target);
  node('form').querySelector=selector=>selector==='.block-lines-toolbar'?node('toolbar'):node('label');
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
  function key(key,extra={}){
    const event={key,target:document.activeElement,preventDefault(){this.handled=true;},
      stopPropagation(){},...extra};
    node('form').events.keydown(event);
    return !!event.handled;
  }
  return {node,pending,copies,identity,reply,submit,change,output,key,capture,document,focused:()=>document.activeElement,
    open:()=>filter.open(record,card),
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

test('F3 browses only kept lines and preserves the source line across numbering and shared context',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const text='one\n🧪文\n\n🧪文\nfive\nsix\nseven\neight\nnine\n终';
  const h=fixture(text),result=h.node('result'),position=h.node('position');
  h.open();h.submit('🧪文|终');t.mock.timers.tick(0);
  const ranges=[[1,2],[3,4],[9,10]];
  h.reply(ranges);await flush();
  assert.equal(h.node('navigation').hidden,false);
  assert.equal(h.node('go').disabled,true);
  assert(h.key('F3'));
  assert.equal(result.mark.textContent,'🧪文');
  assert.equal(position.textContent,'Line 2 · 1 / 3');
  h.node('next').events.click();
  h.change('numbers',true);
  h.change('context',1);
  assert.equal(position.textContent,'Line 4 · 2 / 3');
  assert.equal(result.mark.textContent,' 4: 🧪文');
  assert.equal(result.textContent,' 1- one\n 2: 🧪文\n 3- \n 4: 🧪文\n 5- five\n 9- nine\n10: 终');
  h.key('F3');
  assert.equal(result.mark.textContent,'10: 终');
  h.key('F3');
  assert.equal(position.textContent,'Line 2 · 1 / 3');
  h.node('prev').events.click();
  assert.equal(position.textContent,'Line 10 · 3 / 3');
  h.key('F3',{shiftKey:true});
  assert.equal(h.pending.length,0);
  assert.equal(h.focused(),h.node('query'));
  assert(h.key('Enter',{altKey:true}));
  assert.equal(h.node('go').disabled,true);
  assert.equal(h.node('copy').disabled,true);
  h.reply(ranges);await flush();
  const start=text.lastIndexOf('🧪文');
  assert.deepEqual(h.output.selection,[start,start+'🧪文'.length]);
  assert.equal(h.focused(),h.output);
  assert.equal(h.node('result').textContent,'');
  assert.equal(h.node('position').textContent,'');
  assert.deepEqual(h.copies,[]);
});

test('F3 and first/last navigation accumulate through debounce and a pending native scan',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const h=fixture(),query=h.node('query'),position=h.node('position');
  h.open();t.mock.timers.tick(0);
  query.value='e';query.events.input();
  assert(h.key('F3',{shiftKey:true}));
  t.mock.timers.tick(85);
  h.reply([[0,3]]);await flush();
  assert.equal(h.pending.length,1);
  assert.equal(h.pending[0].query,'e');
  h.reply([[0,1],[2,3]]);await flush();
  assert.equal(position.textContent,'Line 3 · 2 / 2');
  assert(h.key('Home',{ctrlKey:true}));
  assert.equal(position.textContent,'Line 1 · 1 / 2');
  assert(h.key('End',{ctrlKey:true}));
  assert.equal(position.textContent,'Line 3 · 2 / 2');
  assert(!h.key('Home',{ctrlKey:true,shiftKey:true}));
  assert(!h.key('End',{altKey:true}));
  assert.equal(h.pending.length,0);
  query.value='.';query.events.input();
  h.key('F3');
  assert.equal(h.pending.length,1,'explicit navigation should start the debounced scan now');
  h.key('End',{ctrlKey:true});h.key('F3');h.key('F3');
  t.mock.timers.tick(100);
  assert.equal(h.pending.length,1);
  h.reply([[0,3]]);await flush();
  assert.equal(position.textContent,'Line 2 · 2 / 3');
  assert.equal(h.focused(),query);
  assert.deepEqual(h.copies,[]);
});

test('queued navigation cannot move a new query, another filter mode or a background card',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  for(const action of ['edit','invert','focus','blur','return','preedit']){
    const h=fixture(),query=h.node('query');
    h.open();h.submit('two');t.mock.timers.tick(0);
    h.key('F3');
    if(action==='edit'){h.submit('one');t.mock.timers.tick(0);}
    if(action==='invert')h.change('drop',true);
    if(action==='focus')h.output.focus();
    if(action==='blur')h.document.blurred=true;
    if(action==='return')h.key('f',{ctrlKey:true});
    if(action==='preedit')query.events.compositionstart();
    h.reply();await flush();
    if(action==='edit'){h.reply([[0,1]]);await flush();}
    assert.equal(h.node('go').disabled,true,action);
    assert.doesNotMatch(h.node('position').textContent,/Line /,action);
    assert.equal(h.focused(),action==='focus'?h.output:query,action);
  }
});

test('Ctrl+F reveals and selects only the active filter without touching its results',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const h=fixture(),query=h.node('query'),result=h.node('result');
  h.open();h.submit('two');t.mock.timers.tick(0);h.reply();await flush();
  let selected=0,revealed=0;
  query.select=()=>selected++;
  query.scrollIntoView=()=>revealed++;
  h.key('F3');
  result.focus();
  for(const modifiers of [{ctrlKey:true,shiftKey:true},{ctrlKey:true,altKey:true},{ctrlKey:true,isComposing:true}]){
    assert(!h.key('f',modifiers));
  }
  assert.equal(h.focused(),result);
  assert(h.key('f',{ctrlKey:true}));
  assert.equal(h.focused(),query);
  assert.equal(selected,1);
  assert.equal(revealed,1);
  assert.equal(h.node('position').textContent,'Line 2 · 1 / 1');
  h.output.focus();
  assert(!h.key('f',{ctrlKey:true}));
  assert.equal(h.focused(),h.output);
  assert.equal(h.pending.length,0);
});

test('a new filter starts at the top and resizing respects manual scrolling after F3',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  let resize;
  const h=fixture(undefined,undefined,{ResizeObserver:class{
    constructor(fn){resize=fn;}
    observe(){}disconnect(){}
  }});
  const result=h.node('result'),list=h.node('list');
  const rect=(top,height)=>({top,bottom:top+height,left:0,width:20,height});
  h.node('form').closest=()=>list;
  h.node('form').getBoundingClientRect=()=>rect(10,250);
  list.getBoundingClientRect=()=>rect(0,300);
  list.scrollTop=64;list.clientHeight=300;list.scrollHeight=390;
  h.node('toolbar').getBoundingClientRect=()=>rect(0,80);
  result.getBoundingClientRect=()=>rect(80,150);
  result.clientHeight=150;result.clientWidth=200;result.scrollHeight=3000;
  h.open();h.submit('one');t.mock.timers.tick(0);h.reply([[0,1]]);await flush();
  result.scrollTop=500;result.scrollLeft=10;
  h.submit('two');t.mock.timers.tick(0);h.reply();await flush();
  assert.equal(result.scrollTop,0);assert.equal(result.scrollLeft,0);
  h.key('F3');
  result.mark.getBoundingClientRect=()=>rect(1000-result.scrollTop,18);
  resize();
  assert(result.scrollTop>0);
  const previous=result.scrollTop;
  // The outer list no longer overflows, so the browser clamps its offset.
  list.scrollHeight=300;list.scrollTop=0;
  result.mark.getBoundingClientRect=()=>rect(1500-result.scrollTop,18);
  resize();
  assert(result.scrollTop>previous);
  result.scrollTop=0;
  resize();
  assert.equal(result.scrollTop,0);
});

test('short Unified panes reveal the focused filter without following scrolled toolbar actions',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  let resize;
  const h=fixture(undefined,undefined,{ResizeObserver:class{
    constructor(fn){resize=fn;}
    observe(){}disconnect(){}
  }});
  const list=h.node('list'),pane=h.node('pane'),bar=h.node('toolbar'),result=h.node('result');
  const rect=(top,height)=>({top,bottom:top+height,left:0,width:20,height});
  h.node('form').closest=()=>list;
  h.node('form').getBoundingClientRect=()=>rect(6,250);
  list.closest=selector=>selector==='#active-pane[data-presentation="unified"]'?pane:null;
  list.getBoundingClientRect=()=>rect(0,120);
  list.scrollTop=0;
  const moves=[];
  list.scrollIntoView=opts=>moves.push(opts.block);
  pane.clientHeight=pane.scrollHeight=130;
  bar.getBoundingClientRect=()=>rect(3,48);
  h.node('actions').getBoundingClientRect=()=>rect(120,60);
  result.getBoundingClientRect=()=>rect(57,150);
  result.clientHeight=150;result.clientWidth=200;
  h.document.createElement=()=>({getBoundingClientRect:()=>rect(70,18)});
  h.open();
  assert.deepEqual(moves,[]);
  pane.scrollHeight=290;bar.scrollTop=85;
  h.submit('two');t.mock.timers.tick(0);
  assert.equal(bar.scrollTop,0);
  bar.scrollTop=100;
  h.reply();await flush();
  assert.equal(bar.scrollTop,100);
  assert.deepEqual(moves,['nearest']);
  h.key('F3');
  assert.equal(bar.scrollTop,0);
  assert.equal(list.scrollTop,0);
  assert.deepEqual(moves,['nearest','nearest']);
  bar.scrollTop=85;
  resize();
  assert.equal(bar.scrollTop,85);
  assert.equal(moves.length,2);
  h.node('next').focus();
  h.key('F3');
  assert.equal(bar.scrollTop,85);
  assert(h.key('f',{ctrlKey:true}));
  assert.equal(bar.scrollTop,0);
});

test('inverted navigation skips matching context, keeps blank lines and handles the last unterminated line',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const h=fixture('甲\nx\n\nx\nx\nx\n乙\n末');
  h.open();h.submit('x');t.mock.timers.tick(0);
  const ranges=[[1,2],[3,6]];
  h.reply(ranges);await flush();
  h.key('F3');
  h.change('drop',true);
  h.change('context',1);
  assert(h.node('go').disabled);
  h.key('F3',{shiftKey:true});
  assert.equal(h.node('result').mark.textContent,'末');
  h.key('F3');
  assert.equal(h.node('result').mark.textContent,'甲');
  h.key('F3');
  assert.equal(h.node('position').textContent,'Line 3 · 2 / 4');
  assert.equal(h.node('result').mark.textContent,'\n');
  h.key('F3');
  assert.equal(h.node('position').textContent,'Line 7 · 3 / 4');
  h.change('numbers',true);
  assert.equal(h.node('result').mark.textContent,'7: 乙');
  h.key('F3',{shiftKey:true});
  h.node('go').events.click();
  h.reply(ranges);await flush();
  assert.deepEqual(h.output.selection,[4,5]);
});

test('every line subset and its inverse map correctly through merged and disjoint contexts',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const lines=['🧪','中','e\u0301','','ab','末'];
  for(let mask=0;mask<1<<lines.length;mask++){
    const h=fixture(lines.join('\n')),ranges=[];
    const hits=lines.map((_,i)=>Boolean(mask&(1<<i)));
    for(const [i,hit] of hits.entries()){
      if(!hit)continue;
      if(hits[i-1])ranges.at(-1)[1]++;
      else ranges.push([i,i+1]);
    }
    h.open();h.submit('filter');t.mock.timers.tick(0);h.reply(ranges);await flush();
    for(const drop of [false,true]){
      h.change('drop',drop);
      const kept=lines.map((_,i)=>i).filter(i=>hits[i]!==drop);
      assert.equal(h.node('navigation').hidden,!kept.length);
      for(const context of [0,1,2,10])for(const numbered of [false,true]){
        h.change('context',context);
        h.change('numbers',numbered);
        for(const [rank,i] of kept.entries()){
          h.key('F3');
          assert.equal(h.node('position').textContent,'Line '+(i+1)+' · '+(rank+1)+' / '+kept.length);
          assert.equal(h.node('result').mark.textContent,(numbered?(i+1)+': ':'')+(lines[i]||'\n'));
        }
      }
      assert.equal(h.pending.length,0);
    }
  }
});

test('navigation remains local for a dense 256 KiB log and accepts a line at the byte boundary',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const h=fixture('\n'.repeat(262144));
  h.open();h.submit('^$');t.mock.timers.tick(0);h.reply([[0,262144]]);await flush();
  h.key('F3',{shiftKey:true});
  assert.equal(h.node('position').textContent,'Line 262144 · 262144 / 262144');
  assert.equal(h.pending.length,0);
  h.node('go').events.click();h.reply([[0,262144]]);await flush();
  assert.deepEqual(h.output.selection,[262143,262144]);
});

test('navigation ignores modified or composing keys and never jumps to stale or changed rows',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  for(const action of ['edit','cursor','return','find','refocus','blur','window','context','preedit','switch','expire','changed','output','revision']){
    const h=fixture('two\ntwo\ntwo'),ranges=[[0,2]];
    h.open();h.submit('two');t.mock.timers.tick(0);h.reply(ranges);await flush();
    for(const extra of [{ctrlKey:true},{altKey:true},{metaKey:true},{isComposing:true},
        {keyCode:229},{defaultPrevented:true},{getModifierState:()=>true}]){
      assert(!h.key('F3',extra));
    }
    assert(h.node('go').disabled);
    h.key('F3');
    h.key('Enter',{altKey:true,repeat:true});
    assert.equal(h.pending.length,0);
    h.node('go').events.click();h.node('go').events.click();h.node('copy').events.click();
    assert.equal(h.pending.length,1);
    if(action==='edit')h.node('query').value='three';
    if(action==='cursor')h.key('F3');
    if(action==='return'){h.key('F3');h.key('F3');}
    if(action==='find')h.key('f',{ctrlKey:true});
    if(action==='refocus')h.node('form').events.focusout();
    if(action==='blur')h.output.focus();
    if(action==='window')h.document.blurred=true;
    if(action==='context')h.change('context',1);
    if(action==='preedit')h.node('query').events.compositionstart();
    if(action==='switch')h.switch();
    if(action==='expire')h.expire();
    if(action==='output')h.output.value='two\ntwo\nchanged';
    h.reply(action==='changed'?[[1,3]]:ranges,action==='revision'?{...h.identity,revision:'f'.repeat(64)}:h.identity);
    await flush();
    assert.equal(h.output.selection,undefined,action);
    assert.deepEqual(h.copies,[],action);
    if(['changed','output','revision'].includes(action)){
      assert.match(h.node('status').textContent,/changed/);
      assert(h.node('go').disabled);
    }
  }
});

test('a dismissal key cannot repeat into the live terminal before the physical key is released',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  for(const [key,code] of [['Escape','Escape'],['Enter','NumpadEnter']]){
    const h=fixture();
    h.open();
    h.node('close').focus();
    assert(h.key(key,{code}));
    assert(h.node('form').hidden);
    let stopped=0;
    const event={key,code,repeat:true,preventDefault(){stopped++;}};
    h.capture.keydown(event);
    h.capture.keyup({code:'Enter'});
    h.capture.keydown(event);
    assert.equal(stopped,2);
    h.capture.keyup({code});
    h.capture.keydown(event);
    assert.equal(stopped,2);
  }
});

test('GTK modifier release cannot turn a held dismissal, IME key or output jump into terminal input',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  for(const action of ['close','jump','preedit']){
    const h=fixture(),query=h.node('query'),key=action==='jump'?'Enter':'Escape';
    h.open();h.submit('two');t.mock.timers.tick(0);h.reply();await flush();
    if(action==='close')h.key(key,{code:key,shiftKey:true});
    if(action==='jump'){
      h.key('F3');h.key(key,{code:key,altKey:true});h.reply();await flush();
      assert.equal(h.focused(),h.output);
    }
    if(action==='preedit'){
      query.events.compositionstart();
      h.key('Process',{code:key,isComposing:true,shiftKey:true,defaultPrevented:true});
      query.events.compositionend({data:''});
      t.mock.timers.tick(300);
    }
    const modifier=action==='jump'?'Alt':'Shift';
    h.capture.keyup({key:modifier,code:modifier+'Left'});
    let prevented=0;
    const event={key,code:key,repeat:false,preventDefault(){prevented++;}};
    h.capture.keydown(event);
    assert.equal(prevented,1,action);
    h.capture.keyup({key,code:key});
    h.capture.keydown(event);
    assert.equal(prevented,1,action);
  }
});
