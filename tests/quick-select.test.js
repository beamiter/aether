import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {installQuickSelect,quickSelectGrid,quickSelectItems} from '../web/quick-select.js';
import {CELL_CONCEALED} from '../web/frames-v4.js';

const tick=()=>new Promise(resolve=>setImmediate(resolve));
const results={limited:false,scanned:1,items:[
  {kind:'Path',value:'./中 文',sequence:null},
  {kind:'URL',value:'https://example.test/a?b',sequence:'2'},
  {kind:'Path',value:'./a.rs:42',sequence:'2'},
]};

test('grid snapshots join soft wraps and discard clipped or concealed logical lines in full',()=>{
  const rows=['./first ','./secon ','d','./hidden','/temp','./new','./last'].map(text=>
    [...text.padEnd(8)].map(ch=>({width:1,text:ch})));
  rows[3][6].style=CELL_CONCEALED;
  const frame={rows,cols:8,row_wrapped:[false,true,false,true,false,false,true],wrap_copy_ends:[8,7]};
  const canvas={left:0,top:0,width:80,height:140};
  const read=opts=>quickSelectGrid(frame,canvas,{...canvas,...opts});
  assert.deepEqual(read({}),{grid:'./first\n./second\n./new',limited:true,exhausted:false});
  assert.equal(read({top:40,height:100}).grid,'./new');
  assert.equal(read({top:20,height:20}).grid,'');
  assert.equal(read({width:75}).grid,'');
  assert.equal(read({height:0}).grid,'');
  rows[1][2].text='界'.repeat(50000);
  assert.deepEqual(read({}),{grid:'./new',limited:true,exhausted:true});
});

test('copy candidates reject duplicate, foreign, malformed and oversized data as a unit',()=>{
  assert.equal(quickSelectItems(results,true)[2].value,'./a.rs:42');
  assert.throws(()=>quickSelectItems(results,false));
  assert.throws(()=>quickSelectItems({...results,scanned:33},true));
  for(const patch of [{},{kind:'Other',value:'./x'},{sequence:'0',value:'./foo'},
    {value:'./x\nx'},{value:'\udc00'},{value:'中'.repeat(683)},{value:'foo\u202ex'}]){
    assert.throws(()=>quickSelectItems({...results,items:[...results.items,{...results.items[0],...patch}]},true));
  }
});

function harness(onCopy,options={}){
  const nodes=new Map(),reads=[],writes=[],messages=[];
  let owner={epoch:1},focused,resize,windowFocused=true;
  function node(){
    return {events:{},attributes:{},children:[],value:'',open:false,
      get textContent(){return this.children.length?this.children.map(n=>n.textContent).join(''):this.text??'';},
      set textContent(value){this.text=value;this.children=[];},
      setAttribute(key,value){this.attributes[key]=value;},removeAttribute(key){delete this.attributes[key];},
      addEventListener(key,fn){this.events[key]=fn;},append(...children){this.children.push(...children);},
      replaceChildren(...children){this.children=children;},focus(){focused=this;},
      select(){this.selection=[0,this.value.length];},scrollIntoView(){this.shown=(this.shown??0)+1;},
      showModal(){this.open=true;},close(){this.open=false;this.events.close();},click(){this.events.click();}};
  }
  const document={...node(),defaultView:node(),createElement:node,hasFocus:()=>windowFocused,get activeElement(){return focused;},
    querySelector(id){if(!nodes.has(id))nodes.set(id,node());return nodes.get(id);}};
  document.defaultView.ResizeObserver=class{constructor(fn){resize=fn;}observe(){}};
  const get=(name='')=>document.querySelector('#quick-select'+name);
  const picker=installQuickSelect(document,{
    getOwner:()=>owner,capture:()=>({owner}),scan:()=>new Promise(resolve=>reads.push(resolve)),
    copy:value=>{writes.push(value);return onCopy?.(value);},report:text=>messages.push(text),restore(){},
    ...options,
  });
  function key(key,extra={}){
    const event={key,target:get('-query'),preventDefault(){this.defaultPrevented=true;},...extra};
    document.events.keydown(event);
    if(get().open)get().events.keydown(event);
    return event;
  }
  function filter(value){get('-query').value=value;get('-query').events.input();}
  return {get,key,picker,filter,reads,writes,messages,focus:()=>focused,resize:()=>resize(),retire:()=>{owner={epoch:2};picker.updateOwner();},
    release:(key,code)=>document.events.keyup({key,code}),blur:()=>document.defaultView.events.blur(),
    windowFocus:active=>{windowFocused=active;}};
}

test('type and query filtering are local and stale nodes cannot copy newly selected items',async()=>{
  const h=harness();
  h.picker.open();
  h.reads[0](results);await tick();
  const first=h.get('-items').children[0];
  h.filter('?');
  assert.equal(h.get('-detail').textContent,'https://example.test/a?b');
  first.click();assert.deepEqual(h.writes,[]);
  h.filter('PATH');
  h.key('PageDown');assert.equal(h.get('-detail').textContent,'./a.rs:42');
  h.key('Enter',{isComposing:true});h.key('Enter',{repeat:true});
  h.key('1',{altKey:true,getModifierState:()=>true});
  assert.deepEqual(h.writes,[]);
  h.key('Enter',{ctrlKey:true});await tick();
  assert.deepEqual(h.writes,['./中 文\n./a.rs:42']);
  assert.equal(h.reads.length,1);
  assert.equal(h.get().open,false);
  assert.equal(h.get('-items').children.length,0);
});

test('closing and changing the owner retire all pending reads, while Alt shortcuts follow the filtered list',async()=>{
  const h=harness();
  h.picker.open();h.key('Escape');h.picker.open();
  h.reads[0](results);await tick();
  assert.equal(h.get('-items').children.length,0);
  h.reads[1](results);await tick();
  h.get('-type').value='Path';h.get('-type').events.change();
  h.key('2',{altKey:true});await tick();
  assert.deepEqual(h.writes,['./a.rs:42']);
  h.picker.open();h.retire();h.reads[2](results);await tick();
  assert.equal(h.get().open,false);
  assert.equal(h.get('-items').children.length,0);
});

test('Shift+Enter copies the filtered original values in snapshot order as one JSON array',async()=>{
  const h=harness();
  const values=['./源码/"报价".RS:7:4','C:\\开发\\测试.rs#L2-L7'];
  const items=values.map(value=>({kind:'Path',value,sequence:null}));
  items.splice(1,0,{kind:'URL',value:'https://host/file.rs',sequence:null},results.items[0]);
  h.picker.open();h.reads[0]({...results,items});await tick();
  h.get('-type').value='Path';h.get('-type').events.change();
  h.filter('文件名：*.rs');h.key('ArrowDown');
  assert.equal(h.get('-detail').textContent,values[1]);
  for(const extra of [{isComposing:true},{keyCode:229},{repeat:true},{ctrlKey:true},{altKey:true},
    {metaKey:true},{defaultPrevented:true},{getModifierState:()=>true},{target:h.get('-type')}]){
    h.key('Enter',{shiftKey:true,...extra});
  }
  assert.deepEqual(h.writes,[]);
  assert.equal(h.key('ArrowUp',{shiftKey:true}).defaultPrevented,undefined);
  assert.equal(h.key('Enter',{shiftKey:true}).defaultPrevented,true);
  await tick();
  assert.deepEqual(h.writes,[JSON.stringify(values)]);
  assert.equal(h.get().open,false);
});

test('only plain F5 refreshes and old rows cannot act on a reused slot',async()=>{
  const h=harness();
  h.picker.open();h.reads[0](results);await tick();
  h.get('-type').value='Path';
  h.filter('line:42');
  const stale=h.get('-items').children[0];
  assert.ok(stale);
  for(const extra of [{repeat:true},{shiftKey:true},{altKey:true},{ctrlKey:true},{metaKey:true},
      {isComposing:true},{keyCode:229}])h.key('F5',extra);
  assert.equal(h.reads.length,1);
  h.key('F5');h.key('F5');h.get('-refresh').click();
  assert.equal(h.reads.length,2);
  assert.equal(h.get('-items').children.length,0);
  assert.equal(h.get('-query').value,'line:42');
  assert.equal(h.get('-type').value,'Path');
  stale.click();h.key('Enter');assert.deepEqual(h.writes,[]);
  h.reads[1]({...results,items:[
    {kind:'Path',value:'./new.rs:42',sequence:null},
    {kind:'Path',value:'./old.rs:21',sequence:null},
    {kind:'URL',value:'https://example.test/a#L42',sequence:null},
  ]});await tick();
  stale.click();assert.deepEqual(h.writes,[]);
  h.key('Enter',{ctrlKey:true});await tick();
  assert.deepEqual(h.writes,['./new.rs:42']);
});

test('F5 restores query focus before disabling a focused action',async()=>{
  for(const name of ['-refresh','-json','-all','-type','-close']){
    const h=harness(),target=h.get(name);
    h.picker.open();h.reads[0](results);await tick();
    target.focus();
    h.key('F5',{target,repeat:true});
    assert.equal(h.focus(),target);
    h.key('F5',{target});
    assert.equal(h.focus(),h.get('-query'));
    h.reads[1](results);await tick();
    h.key('ArrowDown',{target:h.focus()});
    assert.equal(h.get('-detail').textContent,results.items[1].value);
  }
});

test('Tab wraps inside the picker both while loading and after filtering',async()=>{
  const h=harness(),close=h.get('-close');
  h.picker.open();
  for(const name of ['-type','-all','-refresh']){
    if(name==='-all'){h.reads[0](results);await tick();}
    if(name==='-refresh')h.filter('missing');
    const last=h.get(name);
    assert.equal(h.key('Tab',{target:last}).defaultPrevented,true);
    assert.equal(h.focus(),close);
    assert.equal(h.key('Tab',{target:close,shiftKey:true}).defaultPrevented,true);
    assert.equal(h.focus(),last);
    assert.equal(h.key('Tab',{target:last,ctrlKey:true}).defaultPrevented,undefined);
  }
});

test('the picker shortcut cannot activate a focused copy, close or refresh button',async()=>{
  const h=harness();
  h.picker.open();h.reads[0](results);await tick();
  for(const name of ['-json','-all','-refresh','-close']){
    const target=h.get(name);
    assert.equal(h.key(' ',{target,ctrlKey:true,shiftKey:true}).defaultPrevented,true);
    assert.equal(h.key(' ',{target}).defaultPrevented,undefined);
  }
  assert.equal(h.key(' ',{ctrlKey:true,shiftKey:true,isComposing:true}).defaultPrevented,undefined);
});

test('a failed button copy restores its retry target without stealing focus',async()=>{
  let fail;
  const h=harness(()=>new Promise((resolve,reject)=>{fail=reject;}));
  h.picker.open();h.reads[0](results);await tick();
  for(const name of ['-all','-json']){
    const action=h.get(name);
    action.focus();action.click();
    assert.equal(h.focus(),h.get());
    if(name==='-json')h.get('-query').focus();
    fail(Error('busy'));await tick();
    assert.equal(h.focus(),name==='-json'?h.get('-query'):action);
  }
});

test('long paths keep their exact values and reveal the selection after reflow',async()=>{
  const h=harness(),detail=h.get('-detail'),list=h.get('-items');
  const values=['/源码/'+('深层目录/').repeat(65)+'<img>.rs:120:8',
    'C:\\开发\\'+('路径\\').repeat(60)+'שם.cpp(42,8)','https://example.test/entry?next=/a/leaf#L141'];
  detail.scrollHeight=800;detail.clientHeight=64;
  h.picker.open();h.reads[0]({...results,items:values.map((value,i)=>({
    value,kind:i===2?'URL':'Path',sequence:'18446744073709551615',
  }))});await tick();
  assert.deepEqual(list.children.map(row=>row.children[1].textContent),values);
  assert.deepEqual(list.children.map(row=>row.children[1].attributes['aria-label']),values);
  h.key('ArrowDown');
  const selected=list.children[1];
  assert.equal(detail.textContent,values[1]);
  // A queued scroll from the previous layout can arrive after wrapping
  // changes but before the ResizeObserver notification for the new size.
  detail.scrollHeight=1600;detail.events.scroll();h.resize();
  assert.equal(detail.scrollTop,1600);assert.equal(selected.shown,2);
  detail.scrollTop=20;detail.events.scroll();h.resize();
  assert.equal(detail.scrollTop,20);
  h.key('Enter',{ctrlKey:true});await tick();
  assert.deepEqual(h.writes,[values.join('\n')]);
  h.resize();assert.equal(selected.shown,3);
});

test('preedit blocks click, bulk copy and refresh even if the snapshot arrives mid-composition',async()=>{
  for(const beforeLoad of [true,false]){
    const h=harness(),query=h.get('-query');
    h.picker.open();
    if(beforeLoad)query.events.compositionstart();
    h.reads[0](results);await tick();
    if(!beforeLoad)query.events.compositionstart();
    h.filter('a');
    h.get('-items').children[0]?.click();
    for(const name of ['-all','-json','-refresh']){
      assert.equal(h.get(name).disabled,true);
      h.get(name).click();
    }
    h.key('F5');h.key('Enter');h.key('1',{altKey:true});
    assert.equal(h.reads.length,1);
    assert.deepEqual(h.writes,[]);
    query.value='中';query.events.compositionend();
    assert.equal(h.get('-detail').textContent,'./中 文');
    assert.equal(h.get('-all').disabled,false);
    h.get('-all').click();await tick();
    assert.deepEqual(h.writes,['./中 文']);
  }
});

test('GTK deleting a preedit keeps old matches locked through the following commit',async()=>{
  const h=harness(),query=h.get('-query');
  h.picker.open();h.reads[0](results);await tick();
  const stale=h.get('-items').children[1];
  query.events.compositionstart();
  query.value='u4e2d';query.events.input({isComposing:true});
  query.value='';query.events.input({isComposing:true,inputType:'deleteCompositionText'});
  query.events.compositionend({data:''});
  for(const name of ['-all','-json','-refresh']){
    assert.equal(h.get(name).disabled,true);
    h.get(name).click();
  }
  stale.click();h.key('Enter',{ctrlKey:true});h.key('2',{altKey:true});h.key('F5');
  assert.deepEqual(h.writes,[]);assert.equal(h.reads.length,1);
  query.value='中';query.events.input({isComposing:true,inputType:'insertFromComposition'});
  assert.equal(h.get('-all').disabled,true);
  query.events.compositionend({data:'中'});
  stale.click();h.key('Enter',{ctrlKey:true});await tick();
  assert.deepEqual(h.writes,['./中 文']);
});

test('canceling an IME candidate preserves the selected path and ignores a duplicate input',async()=>{
  const h=harness(),query=h.get('-query');
  h.picker.open();h.reads[0](results);await tick();
  h.filter('type:path');h.key('ArrowDown');
  query.events.compositionstart();
  query.value='type:path u65';query.events.input({isComposing:true});
  query.value='type:path';query.events.compositionend({data:''});
  query.events.keyup({key:'Escape',isComposing:false});
  query.events.input({isComposing:false});
  assert.equal(h.get('-detail').textContent,'./a.rs:42');
  assert.equal(query.attributes['aria-activedescendant'],'quick-select-option-1');
  h.key('Enter');await tick();
  assert.deepEqual(h.writes,['./a.rs:42']);
});

test('an IME Shift+Enter cannot copy when GTK resets repeat after the empty preedit fallback',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const h=harness(),query=h.get('-query');
  h.picker.open();h.reads[0](results);await tick();
  h.filter('type:path');h.key('ArrowDown');
  query.events.compositionstart();
  h.key('Enter',{code:'Enter',shiftKey:true,isComposing:true});
  h.release('Shift','ShiftLeft');
  query.events.compositionend({data:''});
  t.mock.timers.tick(240);
  assert.equal(h.get('-all').disabled,false);
  h.key('Enter',{code:'Enter',repeat:false});await tick();
  assert.deepEqual(h.writes,[]);
  assert.equal(h.get().open,true);
  h.release('Enter','Enter');
  h.key('Enter',{code:'Enter'});await tick();
  assert.deepEqual(h.writes,['./a.rs:42']);
  assert.equal(h.get().open,false);
});

test('Escape during IME cancellation leaves the search and dialog intact until a fresh press',async()=>{
  const h=harness(),query=h.get('-query'),dialog=h.get();
  function cancel(){
    const event=new Event('cancel',{cancelable:true});
    dialog.events.cancel(event);
    return event.defaultPrevented;
  }
  h.picker.open();h.reads[0](results);await tick();
  h.filter('type:path');h.key('ArrowDown');
  query.events.compositionstart();
  assert.equal(h.key('Escape',{isComposing:true}).defaultPrevented,true);
  assert.equal(cancel(),true);
  query.events.compositionend({data:''});
  assert.equal(h.key('Escape',{repeat:true}).defaultPrevented,true);
  assert.equal(cancel(),true);
  query.events.keyup({key:'Escape',isComposing:false});
  assert.equal(dialog.open,true);
  assert.equal(query.value,'type:path');
  assert.equal(h.get('-detail').textContent,'./a.rs:42');
  assert.equal(cancel(),false);
  h.key('Escape');
  assert.equal(dialog.open,false);
});

test('preedit from input alone and a late cancel cannot expose a reopened snapshot',async()=>{
  const h=harness(),query=h.get('-query');
  h.picker.open();h.reads[0](results);await tick();
  query.value='中';query.events.input({isComposing:true});
  h.key('Enter',{ctrlKey:true});assert.deepEqual(h.writes,[]);
  query.value='';query.events.compositionend({data:''});
  h.retire();h.picker.open();h.reads[1](results);await tick();
  h.key('ArrowDown');
  query.events.compositionend({data:'中'});
  assert.equal(h.get('-detail').textContent,results.items[1].value);
  query.events.compositionstart();
  await new Promise(resolve=>setTimeout(resolve,220));
  assert.equal(h.get('-all').disabled,true);
  query.value='中';query.events.compositionend({data:'中'});
  h.key('1',{altKey:true});await tick();
  assert.deepEqual(h.writes,['./中 文']);
});

test('a renewed composing input cancels the fallback for an earlier empty end',async()=>{
  const h=harness(),query=h.get('-query');
  h.picker.open();h.reads[0](results);await tick();
  query.events.compositionstart();
  query.events.compositionend({data:''});
  query.value='中';query.events.input({isComposing:true});
  await new Promise(resolve=>setTimeout(resolve,220));
  h.key('Enter',{ctrlKey:true});h.key('F5');
  assert.deepEqual(h.writes,[]);assert.equal(h.reads.length,1);
  query.events.compositionend({data:'中'});
  h.key('Enter');await tick();
  assert.deepEqual(h.writes,['./中 文']);
});

test('an input-only preedit unlocks on the final input without copying the interim selection',async()=>{
  const h=harness(),query=h.get('-query');
  h.picker.open();h.reads[0](results);await tick();
  query.value='zh';query.events.input({isComposing:true});
  query.value='zhong';query.events.input({isComposing:true});
  h.key('Enter');h.get('-all').click();
  assert.deepEqual(h.writes,[]);
  query.value='中';query.events.input({isComposing:false});
  assert.equal(h.get('-items').attributes['aria-busy'],'false');
  assert.equal(h.get('-all').disabled,false);
  h.key('Enter',{ctrlKey:true});await tick();
  assert.deepEqual(h.writes,['./中 文']);
});

test('GTK can finish with insertFromComposition and keyup instead of a second compositionend',async()=>{
  const h=harness(),query=h.get('-query');
  h.picker.open();h.reads[0](results);await tick();
  query.events.compositionstart();
  query.events.compositionend({data:''});
  query.value='中';
  query.events.input({inputType:'insertFromComposition',isComposing:true});
  h.key('Enter');assert.deepEqual(h.writes,[]);
  query.events.keyup({key:'Enter',isComposing:false});
  assert.equal(h.get('-all').disabled,false);
  h.key('Enter',{ctrlKey:true});await tick();
  assert.deepEqual(h.writes,['./中 文']);
});

test('blur without compositionend settles the current filter after a scan and retires on close',async()=>{
  const h=harness(),query=h.get('-query');
  h.picker.open();
  query.events.compositionstart();
  h.filter('中');query.events.blur?.();
  h.reads[0](results);await tick();
  h.get('-all').click();assert.deepEqual(h.writes,[]);
  await new Promise(resolve=>setTimeout(resolve,220));
  assert.equal(h.get('-items').children.length,1);
  assert.equal(h.get('-all').disabled,false);
  query.events.compositionstart();h.filter('other');query.events.blur?.();
  h.retire();h.picker.open();h.reads[1](results);await tick();
  h.key('ArrowDown');
  query.events.compositionstart();
  await new Promise(resolve=>setTimeout(resolve,220));
  assert.equal(h.get('-all').disabled,true);
  query.events.compositionend({data:'ok'});
  h.key('Enter');await tick();
  assert.deepEqual(h.writes,[results.items[1].value]);
});

test('an unapplied query or type change blocks marking, shortcuts and copies until the filter catches up',async()=>{
  for(const field of ['-query','-type']){
    const h=harness();
    h.picker.open();h.reads[0](results);await tick();
    h.get(field).value='URL';
    h.key('Insert');h.key('2',{altKey:true});
    h.get('-items').children[0].click();
    h.get('-json').click();h.get('-all').click();h.key('Enter');
    assert.deepEqual(h.writes,[]);
    assert.equal(h.get('-review').hidden,true);
    assert.equal(h.get('-detail').textContent,results.items[0].value);
    if(field==='-type')h.get(field).events.change();else h.get(field).events.input();
    h.key('Enter',{ctrlKey:true});await tick();
    assert.deepEqual(h.writes,[results.items[1].value]);
  }
});

test('late scan results cannot treat an uncommitted field edit as an approved filter',async()=>{
  const h=harness(),query=h.get('-query');
  h.picker.open();
  query.value='URL';
  h.reads[0](results);await tick();
  h.key('Enter',{ctrlKey:true});h.get('-json').click();
  assert.deepEqual(h.writes,[]);
  query.events.input();
  h.key('Enter');await tick();
  assert.deepEqual(h.writes,[results.items[1].value]);
});

test('Quick Select pages by row positions, including partial rows, and remeasures after resize',async()=>{
  const h=harness(),list=h.get('-items'),query=h.get('-query');
  const items=Array.from({length:8},(_,i)=>({kind:'Path',value:'./project/'+i,sequence:null}));
  h.picker.open();h.reads[0]({...results,items});await tick();
  function check(key,index){
    assert.equal(h.key(key).defaultPrevented,true);
    assert.equal(query.attributes['aria-activedescendant'],'quick-select-option-'+index);
    assert.equal(h.get('-detail').textContent,items[index].value);
    assert.equal(h.focus(),query);
  }
  list.children.forEach((row,i)=>row.offsetTop=[0,25,62,89,144,263,289,315][i]);
  list.clientHeight=84;
  check('PageDown',2);check('PageDown',4);check('PageDown',5);
  list.clientHeight=48;
  check('PageDown',6);check('PageUp',5);check('PageUp',4);
  list.clientHeight=150;
  check('PageUp',0);
  assert.equal(h.reads.length,1);
  assert.deepEqual(h.writes,[]);
});

test('Ctrl+N/P and Ctrl+Home/End navigate Quick Select without remapping ordinary field edits or marks',async()=>{
  const h=harness(),query=h.get('-query');
  h.picker.open();h.reads[0](results);await tick();
  for(const key of ['Home','End','n','p'])assert.equal(h.key(key).defaultPrevented,undefined);
  for(const mod of [{shiftKey:true},{altKey:true},{metaKey:true},{keyCode:229},{target:h.get('-type')},
      {getModifierState:()=>true},{isComposing:true}]){
    assert.equal(h.key('n',{ctrlKey:true,...mod}).defaultPrevented,undefined);
  }
  const move=(key,index)=>{
    assert.equal(h.key(key,{ctrlKey:true}).defaultPrevented,true);
    assert.equal(query.attributes['aria-activedescendant'],'quick-select-option-'+index);
    assert.equal(h.focus(),query);
  };
  move('p',0);move('N',1);h.key('Insert');
  move('End',2);move('n',2);h.key('Insert');
  move('Home',0);move('n',1);move('P',0);
  h.key('Enter',{shiftKey:true});await tick();
  assert.deepEqual(h.writes,[JSON.stringify(results.items.slice(1).map(item=>item.value))]);
});

test('JSON copy is unavailable while loading, with no matches, invalid filters or a retired snapshot',async()=>{
  const h=harness(),json=h.get('-json');
  const blocked=()=>{
    assert.equal(json.disabled,true);
    h.key('Enter',{shiftKey:true});json.click();
    assert.deepEqual(h.writes,[]);
  };
  h.picker.open();blocked();
  h.reads[0](results);await tick();
  for(const query of ['no matches','name:','type:typo','-ext:','“unfinished']){
    h.filter(query);blocked();
  }
  h.filter('');assert.equal(json.disabled,false);
  h.key('F5');blocked();
  h.retire();h.reads[1](results);await tick();blocked();
});

test('JSON button locks out duplicate copies, then retries the current singleton as an array',async()=>{
  let reject;
  const h=harness(()=>h.writes.length===1?new Promise((_,fail)=>{reject=fail;}):undefined);
  const json=h.get('-json');
  h.picker.open();h.reads[0](results);await tick();
  json.click();h.filter('type:url');
  for(const id of ['-json','-all','-refresh'])assert.equal(h.get(id).disabled,true);
  json.click();h.key('Enter',{shiftKey:true});h.key('Enter',{ctrlKey:true});h.key('Enter');
  assert.deepEqual(h.writes,[JSON.stringify(results.items.map(item=>item.value))]);
  reject(Error('clipboard busy'));await tick();
  assert.equal(h.get().open,true);
  assert.match(h.get('-status').textContent,/clipboard/i);
  assert.equal(json.disabled,false);
  json.click();await tick();
  assert.equal(h.writes[1],JSON.stringify([results.items[1].value]));
  assert.equal(h.get().open,false);
});

test('an old JSON write cannot dismiss or announce success in a new terminal snapshot',async()=>{
  let finish;
  const h=harness(()=>new Promise(resolve=>{finish=resolve;}));
  h.picker.open();h.reads[0](results);await tick();
  h.get('-json').click();h.retire();
  h.picker.open();h.reads[1](results);await tick();
  h.filter('type:url');finish();await tick();
  assert.equal(h.get().open,true);
  assert.equal(h.get('-detail').textContent,results.items[1].value);
  assert.equal(h.get('-json').disabled,false);
  assert.deepEqual(h.messages,[]);
});

test('a delayed copy keeps later typing, type changes and IME candidates in the picker',async()=>{
  for(const edit of ['query','type','preedit','uncommitted','reverted']){
    let finish;
    const h=harness(()=>h.writes.length===1?new Promise(resolve=>{finish=resolve;}):undefined);
    const query=h.get('-query'),type=h.get('-type');
    h.picker.open();h.reads[0](results);await tick();
    h.key('ArrowDown');
    h.key('Enter',{code:'NumpadEnter'});
    h.release('Enter','NumpadEnter');
    if(edit==='type'){type.value='Path';type.events.change();}
    else if(edit==='preedit')query.events.compositionstart();
    else if(edit==='uncommitted')query.value='中';
    else{h.filter('中');if(edit==='reverted')h.filter('');}
    finish();await tick();
    assert.equal(h.get().open,true,edit);
    assert.equal(h.focus(),query);
    assert.deepEqual(h.writes,[results.items[1].value]);
    assert.deepEqual(h.messages,[]);
    assert.match(h.get('-status').textContent,/previous selection/i);
    if(edit==='preedit'){
      h.key('Enter');assert.equal(h.writes.length,1);
      query.value='中';query.events.compositionend({data:'中'});
    }
    if(edit==='uncommitted')query.events.input();
    assert.equal(h.get('-detail').textContent,'./中 文');
    h.key('Enter');await tick();
    assert.deepEqual(h.writes,[results.items[1].value,'./中 文']);
    assert.equal(h.get().open,false);
  }
});

test('a duplicate input during copy still returns to the terminal',async()=>{
  let finish;
  const h=harness(()=>new Promise(resolve=>{finish=resolve;}));
  h.picker.open();h.reads[0](results);await tick();
  h.filter('中');h.key('Enter');h.filter('中');
  finish();await tick();
  assert.equal(h.get().open,false);
  assert.deepEqual(h.writes,['./中 文']);
});

test('a failed copy while filtering preserves the new filter error',async()=>{
  let fail;
  const h=harness(()=>new Promise((_,reject)=>{fail=reject;}));
  h.picker.open();h.reads[0](results);await tick();
  const button=h.get('-json');
  button.focus();button.click();
  h.filter('type:');
  fail(Error('busy'));await tick();
  assert.match(h.get('-status').textContent,/Invalid type/);
  assert.match(h.get('-status').textContent,/clipboard/i);
  assert.equal(h.get('-query').attributes['aria-invalid'],'true');
  assert.equal(button.disabled,true);
});

test('Escape suppresses repeats after dismissal and releases the next independent keypress',async()=>{
  const h=harness();
  h.picker.open();h.reads[0](results);await tick();
  assert.equal(h.key('Escape',{code:'Escape'}).defaultPrevented,true);
  assert.equal(h.get().open,false);
  assert.equal(h.key('Escape',{code:'Escape',repeat:true}).defaultPrevented,true);
  h.release('Escape','Escape');
  assert.equal(h.key('Escape',{code:'Escape'}).defaultPrevented,undefined);
});

test('held Enter stays out of the terminal when WebKit resets repeat on modifier release',async()=>{
  for(const [code,other,modifier,chord] of [
    ['NumpadEnter','Enter','Shift',{shiftKey:true}],['Enter','NumpadEnter','Control',{ctrlKey:true}],
  ]){
    const h=harness();
    h.picker.open();h.reads[0](results);await tick();
    h.key('Enter',{code,...chord});await tick();
    assert.equal(h.get().open,false);
    h.release('Enter',other);
    assert.equal(h.key('Enter',{code:other,repeat:true}).defaultPrevented,undefined);
    assert.equal(h.key('Enter',{code,...chord,repeat:true}).defaultPrevented,true);
    h.release(modifier,modifier+'Left');
    // A modifier can be released and re-pressed between two repeat events.
    h.key(modifier,{code:modifier+'Left',...chord});
    assert.equal(h.key('Enter',{code,...chord,repeat:false}).defaultPrevented,true);
    h.release(modifier,modifier+'Left');
    assert.equal(h.key('Enter',{code,repeat:false}).defaultPrevented,true);
    h.release('Enter',code);
    assert.equal(h.key('Enter',{code}).defaultPrevented,undefined);
  }
});

test('Enter tracking recovers after blur, missed releases and soft keyboard presses without a code',async()=>{
  for(const code of ['Enter','Unidentified',undefined]){
    const h=harness();
    h.picker.open();h.reads[0](results);await tick();
    h.key('Enter',{code,shiftKey:true});await tick();
    assert.equal(h.key('Enter',{code,shiftKey:true,repeat:true}).defaultPrevented,true);
    assert.equal(h.key('Enter',{code,shiftKey:code==='Enter'}).defaultPrevented,undefined);
    assert.equal(h.key('Enter',{code,repeat:true}).defaultPrevented,undefined);
    h.picker.open();h.reads[1](results);await tick();
    h.key('Enter',{code,ctrlKey:true});await tick();h.blur();
    assert.equal(h.key('Enter',{code,repeat:true}).defaultPrevented,undefined);
  }
});

test('native buttons keep their first Enter and suppress held repeats after moving focus',async()=>{
  for(const id of ['-json','-all','-close','-refresh']){
    const h=harness(),target=h.get(id),code='Enter';
    h.picker.open();h.reads[0](results);await tick();
    assert.equal(h.key('Enter',{target,code}).defaultPrevented,undefined);
    target.click();await tick();
    assert.equal(h.get().open,id==='-refresh');
    assert.equal(h.key('Enter',{code,repeat:true}).defaultPrevented,true);
    h.release('Enter',code);
    if(!h.get().open)assert.equal(h.key('Enter',{code}).defaultPrevented,undefined);
  }
});

test('exact type terms combine with keywords and the dropdown without refreshing',async()=>{
  const h=harness();
  h.picker.open();
  h.reads[0](results);await tick();
  h.filter('  :42   TyPe:Path  .RS ');
  assert.equal(h.get('-detail').textContent,'./a.rs:42');
  h.get('-type').value='URL';h.get('-type').events.change();
  assert.equal(h.get('-items').children.length,0);
  h.filter('type:url type:path');
  assert.equal(h.get('-items').children.length,0);
  h.filter('  ?b  type:URL');
  h.key('Enter',{ctrlKey:true});await tick();
  assert.deepEqual(h.writes,['https://example.test/a?b']);
  assert.equal(h.reads.length,1);
});

test('type lists keep snapshot order and reject incomplete or unknown types before bulk copy',async()=>{
  const h=harness();
  h.picker.open();h.reads[0](results);await tick();
  for(const invalid of ['type:path,','type:,url','type:path,,url','type:url,typo']){
    h.filter(invalid);
    assert.equal(h.get('-items').children.length,0);
    assert.equal(h.get('-all').disabled,true);
  }
  h.filter('type:hash,path type:url,path');
  assert.equal(h.get('-items').children.length,2);
  h.filter('TyPe:URL,Path,url');
  h.get('-type').value='URL';h.get('-type').events.change();
  assert.equal(h.get('-items').children.length,1);
  h.get('-type').value='';h.get('-type').events.change();
  h.key('Enter',{ctrlKey:true});await tick();
  assert.deepEqual(h.writes,[results.items.map(item=>item.value).join('\n')]);
  assert.equal(h.reads.length,1);
});

test('Chinese type lists, exclusions and the dropdown intersect without retargeting a copy',async()=>{
  const h=harness();
  h.picker.open();
  const uuid='550e8400-e29b-41d4-a716-446655440000';
  h.reads[0]({...results,items:[...results.items,
    {kind:'Address',value:'127.0.0.1',sequence:null},
    {kind:'Hash',value:'deadbeef',sequence:null},
    {kind:'UUID',value:uuid,sequence:null}]});
  await tick();
  h.filter('类型：路径，网址、URL -type:Url');
  const first=h.get('-items').children[0];
  assert.equal(h.get('-items').children.length,2);
  h.key('ArrowDown');
  h.filter('type:path');
  assert.equal(h.get('-items').children[0],first);
  assert.equal(h.get('-detail').textContent,'./中 文');
  h.filter('-类型:路径,链接 -type：哈希');
  first.click();
  assert.deepEqual(h.writes,[]);
  assert.equal(h.get('-items').children.length,2);
  h.get('-type').value='Address';h.get('-type').events.change();
  assert.equal(h.get('-detail').textContent,'127.0.0.1');
  h.filter('-type:address');
  assert.equal(h.get('-all').disabled,true);
  assert.doesNotMatch(h.get('-status').textContent,/Invalid/);
  h.get('-type').value='';h.get('-type').events.change();
  for(const invalid of ['-type:','-类型：地址，','type:url -type:path,typo','类型：、路径']){
    h.filter(invalid);
    assert.match(h.get('-status').textContent,/Invalid/);
    assert.equal(h.get('-all').disabled,true);
    h.key('Enter',{ctrlKey:true});
    assert.deepEqual(h.writes,[]);
  }
  h.filter('type:地址、标识符 -类型：地址');
  assert.doesNotMatch(h.get('-status').textContent,/Invalid/);
  h.key('Enter',{ctrlKey:true});await tick();
  assert.deepEqual(h.writes,[uuid]);
  assert.equal(h.reads.length,1);
});

test('phrases match contiguous value text and an unfinished filter blocks every copy route',async()=>{
  const h=harness();
  h.picker.open();
  const values=['./SRC/年度 报告 1.pdf','./src/报告 年度.pdf','./src/年度  报告.pdf','./type:path','./plain'];
  h.reads[0]({...results,items:values.map(value=>({kind:'Path',value,sequence:null}))});
  await tick();
  h.filter('报告 年度');
  assert.equal(h.get('-items').children.length,3);
  h.filter('"src/年度" 「年度  报告」 -type:url');
  assert.equal(h.get('-detail').textContent,values[2]);
  h.filter('"type:path"');
  assert.equal(h.get('-detail').textContent,values[3]);
  h.filter('「path ./plain」');
  assert.equal(h.get('-items').children.length,0);
  h.filter('『plain』');
  const stale=h.get('-items').children[0];
  for(const query of ['"','""','类型：路径 “年度','「报告”','『  』','“src”pdf']){
    h.filter(query);
    assert.match(h.get('-status').textContent,/Invalid phrase/);
    assert.equal(h.get('-all').disabled,true);
    assert.equal(h.get('-detail').textContent,'');
    h.key('Enter');h.key('1',{altKey:true});h.key('Enter',{ctrlKey:true});
    stale.click();
    assert.deepEqual(h.writes,[]);
  }
  h.filter('类型：路径 “年度 报告” src');
  h.get('-type').value='URL';h.get('-type').events.change();
  assert.equal(h.get('-all').disabled,true);
  h.get('-type').value='Path';h.get('-type').events.change();
  h.key('Enter',{ctrlKey:true});await tick();
  assert.deepEqual(h.writes,[values[0]]);
  assert.equal(h.reads.length,1);
});

test('extension groups inspect filenames, intersect type filters and copy original locations',async()=>{
  const h=harness();
  const items=[
    ['Path','src/main.RS:12:4'],['Path','README.md#L2-L7'],['Path','C:\\My Files\\mod.rs'],
    ['Path','./spec.test.rs'],['URL','https://host.rs/release/A.TAR.GZ?src=code.rs#L7'],
    ['URL','https://host.rs?src=/fake.rs'],['Path','./.rs'],['Path','./src.rs/other'],
    ['Path','./file.rs#not-a-line'],['Path','./file.rs:next'],['Path','./file.rs/'],
    ['Address','127.0.0.1'],['Hash','deadbeef'],['Path','./ext:rs'],['Path','./日志.记录'],
    ['Path','sandbox:/mnt/data/table%201.CSV'],['Path','./dir#part/a.rs'],
    ['Path','sandbox:/mnt/data/table.csv#ref/new.rs'],['Path','sandbox:/mnt/data/报告.pdf#page=3'],
    ['Path','./sample.İ'],['Path','./note.e\u0301'],['Path','./x.rs#L0'],
    ['Path','./x.rs#L5-L2'],['Path','./x.rs#L4294967296'],
  ].map(([kind,value])=>({value,kind,sequence:null}));
  h.picker.open();h.reads[0]({...results,items});await tick();
  const check=(query,...indices)=>{
    h.filter(query);
    assert.equal(h.get('-items').children.length,indices.length,query);
    assert.equal(h.get('-detail').textContent,items[indices[0]]?.value??'',query);
  };
  check('Ext:.RS,md -后缀：test.rs',0,1,2,16);
  check('ext:rs ext:test.rs,md',3);
  check('扩展名：tar.gz，CSV、记录 -类型：路径',4);
  check('type:Path 扩展名:csv,记录',14,15,17);
  check('ext:pdf',18);
  check('ext:İ,e\u0301',19,20);
  check('type:address,hash -ext:1,rs',11,12);
  check('ext:.rs “my files”',2);
  check('「ext:rs」',13);
  const stale=h.get('-items').children[0];
  for(const query of ['ext:','-后缀：','ext:.','-ext:rs,','ext:rs..ts','-ext:..rs',
    'ext:tar.gz、，gz','-ext:*.ts','ext:/rs','type:url -扩展名：rs,','ext:rs:42']){
    check(query);
    assert.match(h.get('-status').textContent,/Invalid extension/);
    assert.equal(h.get('-all').disabled,true);
    h.key('Enter');h.key('1',{altKey:true});h.key('Enter',{ctrlKey:true});stale.click();
    assert.deepEqual(h.writes,[]);
  }
  check('后缀：.rs、gz -ext:test.rs',0,2,4,16);
  h.get('-type').value='URL';h.get('-type').events.change();
  assert.equal(h.get('-items').children.length,1);
  h.key('Enter',{ctrlKey:true});await tick();
  assert.deepEqual(h.writes,[items[4].value]);
  assert.equal(h.reads.length,1);
});

test('compiler positions affect neither filename filters nor the original copy payload',async()=>{
  const h=harness();
  const values=['Program.cs(8,3)','index.ts(5,6)','主程序.cs(23)','src\\Lib.cs(3,1)',
    'C:/src/Main.cpp(42)','C:/项目 甲/源.cpp(12,7)','\\\\server\\share\\readme.txt',
    './x.cs(0)','./x.cs(2,3,4)','./x.cs(backup)','https://host/x.cs(7)','./src/值.cs(4294967295,9)',
    './x.cs(4294967296)','./x.cs(+1)','./x.cs(1,0)','./x.cs(,1)','sandbox:/mnt/data/x.cs(3)'];
  const items=values.map(value=>({kind:value.startsWith('https:')?'URL':'Path',value,sequence:null}));
  h.picker.open();h.reads[0]({...results,items});await tick();
  for(const [query,indices] of [
    ['name:main.cpp',[4]],['文件名：源.cpp',[5]],['后缀：cpp，ts',[1,4,5]],
    ['name:x.cs(*)',[7,8,9,10,12,13,14,15,16]],['ext:cs',[0,2,3,11]],
  ]){
    h.filter(query);
    assert.equal(h.get('-items').children.length,indices.length,query);
    assert.equal(h.get('-detail').textContent,values[indices[0]],query);
  }
  h.key('Enter',{shiftKey:true});await tick();
  assert.deepEqual(h.writes,[JSON.stringify([values[0],values[2],values[3],values[11]])]);
});

test('filename masks are anchored, intersect other filters and preserve copy destinations',async()=>{
  const h=harness();
  const items=[
    ['Path','src/Main.RS:7:2'],['Path','./main.rs/sub.rs'],['Path','./spec.test.rs'],
    ['Path','README.md#L2-L7'],['Path','C:\\My Files\\年度 报告.PDF'],
    ['URL','https://主机/Main.rs?file=other.rs#L7'],['URL','https://main.rs?file=/Main.rs'],
    ['Path','sandbox:/mnt/data/年度.pdf#ref/other.rs'],['Path','./Main.rs/'],
    ['Address','127.0.0.1'],['Hash','deadbeef'],['Path','./.env'],['Path','./name:main.rs'],['Path','./İ.rs'],
  ].map(([kind,value])=>({kind,value,sequence:null}));
  h.picker.open();h.reads[0]({...results,items});await tick();
  const check=(query,...indices)=>{
    h.filter(query);
    assert.equal(h.get('-items').children.length,indices.length,query);
    assert.equal(h.get('-detail').textContent,items[indices[0]]?.value??'',query);
  };
  check('NAME:main.rs',0,5);
  check('name:main.rs -类型：链接',0);
  check('文件名：年* 报告 ext:pdf',4);
  check('文件名：“年度 报告.*”',4);
  check('name:"年度 报告.pdf" type:path',4);
  check('name:年**度* -name:「* 报告*」',7);
  check('name:r*me*md',3);
  check('name:*ub* name:*.rs',1);
  check('name:.*',11);
  check('name:i\u0307.*',13);
  check('type:address,hash -name:*',9,10);
  for(const query of ['name:main','name:other.rs','name:*.rs*rs','name:main.rs*.rs',
    'name:deadbeef','name:*.pdf -文件名：年*']){
    check(query);
    assert.match(h.get('-status').textContent,/No matches/);
  }
  check('「name:main.rs」',12);
  const stale=h.get('-items').children[0];
  for(const query of ['name:','-文件名：','name:「」','-name:『  』','name:src/*.rs','-name:a\\b',
    'type:url -name:?','name:"foo','-name:“年度 报告','name:「x」rs','name:foo”']){
    check(query);
    assert.match(h.get('-status').textContent,/Invalid filename/);
    assert.equal(h.get('-all').disabled,true);
    h.key('Enter');h.key('1',{altKey:true});h.key('Enter',{ctrlKey:true});stale.click();
    assert.deepEqual(h.writes,[]);
  }
  check('文件名：main.* ext:rs',0,5);
  h.get('-type').value='URL';h.get('-type').events.change();
  h.key('Enter',{ctrlKey:true});await tick();
  assert.deepEqual(h.writes,[items[5].value]);
  assert.equal(h.reads.length,1);
});

test('source filters use the retained item origin and intersect type, line and dropdown filters',async()=>{
  const h=harness();
  h.picker.open();h.reads[0](results);await tick();
  const values=()=>h.get('-items').children.map(row=>row.children[1].textContent);
  for(const query of ['source:grid','SOURCE:SCREEN','来源：网格','来源:屏幕','-来源：历史']){
    h.filter(query);assert.deepEqual(values(),['./中 文'],query);
  }
  for(const query of ['来源：历史','source:history','-来源:屏幕','source:grid、history -source:grid']){
    h.filter(query);assert.deepEqual(values(),['https://example.test/a?b','./a.rs:42'],query);
  }
  h.filter('来源：历史，屏幕');assert.deepEqual(values(),results.items.map(item=>item.value));
  h.get('-type').value='Path';h.get('-type').events.change();
  assert.deepEqual(values(),['./中 文','./a.rs:42']);
  h.filter('source:grid source:history');assert.deepEqual(values(),[]);
  assert.match(h.get('-status').textContent,/No matches/);
  h.filter('source:history type:path line:42');
  h.key('Enter',{shiftKey:true});await tick();
  assert.deepEqual(h.writes,['["./a.rs:42"]']);
  assert.equal(h.reads.length,1);
});

test('unknown or unfinished source exclusions cannot expand a copy or revive stale clicks',async()=>{
  const h=harness();
  h.picker.open();h.reads[0](results);await tick();
  const stale=h.get('-items').children[0];
  for(const query of ['source:','-source:history,','来源：空','source:grid -来源：屏幕、未知',
      'source:grid source:history -source:xx']){
    h.filter(query);
    assert.match(h.get('-status').textContent,/Invalid source/,query);
    assert.equal(h.get('-all').disabled,true);
    assert.equal(h.get('-json').disabled,true);
    stale.click();h.key('Enter');h.get('-all').click();h.get('-json').click();
    assert.deepEqual(h.writes,[]);
  }
  h.filter('"source:grid"');assert.match(h.get('-status').textContent,/No matches/);
  h.filter('来源：网格');h.key('Enter');await tick();
  assert.deepEqual(h.writes,['./中 文']);
});

test('line filters overlap real source spans and preserve original copy order',async()=>{
  const h=harness();
  const items=[
    ['Path','src/İtem.RS:12:4'],['Path','README.md#L7-L12'],['Path','Program.cs(8,3)'],
    ['Path','C:\\My Files\\主程序.cs(21)'],['URL','https://host:12/src/Main.rs?x=3#L20-L30'],
    ['Path','sandbox:/mnt/data/table.csv#L5'],['Address','127.0.0.1:12'],['Path','./test.rs'],
    ['Path','./src/main.rs:0007'],['Path','./last.rs:4294967295:1'],['Path','./line:word'],
  ].map(([kind,value])=>({kind,value,sequence:null}));
  h.picker.open();h.reads[0]({...results,items});await tick();
  const check=(query,...indices)=>{
    h.filter(query);
    assert.doesNotMatch(h.get('-status').textContent,/Invalid/,query);
    assert.deepEqual(h.get('-items').children.map(row=>row.children[1].textContent),
      indices.map(i=>items[i].value),query);
    assert.equal(h.get('-detail').textContent,items[indices[0]]?.value??'',query);
  };
  check('LiNe:12',0,1);
  check('行号：8',1,2);
  check('line:4-7,21 -类型：网址',1,3,5,8);
  check('行号：5、8-12，30 -line:10',0,2,4,5);
  check('line:20-25 line:28-31 ext:rs',4);
  check('line:12 name:i\u0307tem.rs',0);
  check('type:path name:*.rs -行号：7-12',7,9);
  check('-line:1-4294967295',6,7,10);
  check('line:4294967295',9);
  check('line:007 ext:RS',8);
  check('「line:word」',10);
  check('line:3');
  check('line:4');
  check('line:12 -line:12');
  check('line:12,21',0,1,3,4);
  h.get('-type').value='Path';h.get('-type').events.change();
  h.key('Enter',{shiftKey:true});await tick();
  assert.deepEqual(h.writes,[JSON.stringify([items[0].value,items[1].value,items[3].value])]);
  assert.equal(h.reads.length,1);
});

test('invalid line ranges disable all copy paths and cannot revive a stale result',async()=>{
  const h=harness();
  h.picker.open();h.reads[0](results);await tick();
  const stale=h.get('-items').children[0];
  for(const query of ['line:','-行号：','line:-5','line:7-','line:8-7','line:0','line:1-0',
    'line:+7','line:1-+7','-line:7,','行号：7、、8','-line:7-8-9','line:7:2',
    'line:4294967296','line:1-4294967296','line:７','type:url type:path -line:bad']){
    h.filter(query);
    assert.match(h.get('-status').textContent,/Invalid line/,query);
    assert.equal(h.get('-items').children.length,0);
    assert.equal(h.get('-all').disabled,true);
    assert.equal(h.get('-json').disabled,true);
    assert.equal(h.get('-detail').textContent,'');
    h.key('Enter');h.key('1',{altKey:true});h.key('Enter',{ctrlKey:true});
    h.key('Enter',{shiftKey:true});stale.click();
    assert.deepEqual(h.writes,[]);
  }
  h.filter('行号：42');
  h.key('1',{altKey:true});await tick();
  assert.deepEqual(h.writes,['./a.rs:42']);
});

test('malformed locations and unrelated URL numbers never supply source lines',async()=>{
  const h=harness();
  const items=[
    './x.rs:0','./x.rs:4:0','./x.rs:0:5','./x.rs:4:5:6','./x.rs::5','./x.rs:+4:5',
    './x.rs:4294967296:5','./x.rs:4:4294967296','./x.rs#L0','./x.rs#L7-L5',
    './x.rs#L4294967296','./x.rs#L8-L9-L10','./x.rs#file:7','./dir/:7',
    './x.cs(0,7)','./x.cs(7,0)','./x.cs(1,2,3)','https://host:7','https://host#L7',
    'https://host/?x=other.rs#L7','https://host/src.rs:7','https://host/a#page=7',
    'https://host/a?line=7','https://host/a#L1-L5?x=7','https://host/a#ref#L7',
    'sandbox:/mnt/data/table.csv#page=7','./ok.rs:7:1',
  ].map(value=>({kind:value.startsWith('https:')?'URL':'Path',value,sequence:null}));
  h.picker.open();h.reads[0]({...results,items});await tick();
  h.filter('name:x.rs ext:rs');
  assert.deepEqual(h.get('-items').children.map(row=>row.children[1].textContent),
    ['./x.rs:0','./x.rs:4:0','./x.rs:0:5','./x.rs:4294967296:5','./x.rs:4:4294967296']);
  h.filter('line:1-4294967295');h.key('Enter',{ctrlKey:true});await tick();
  assert.deepEqual(h.writes,['./ok.rs:7:1']);
});

test('marks across filters require review before bulk copy and keep the original snapshot order',async()=>{
  for(const json of [false,true]){
    const h=harness(),list=h.get('-items'),query=h.get('-query'),type=h.get('-type');
    h.picker.open();h.reads[0](results);await tick();
    h.filter('line:42');
    assert.equal(h.key('Insert').defaultPrevented,true);
    const stale=list.children[0];
    assert.equal(stale.attributes['aria-selected'],'true');
    h.filter('');
    type.value='URL';type.events.change();
    stale.events.click({shiftKey:true});
    const url=list.children[0];
    url.events.click({target:url.children[0].children[0]});
    assert.equal(h.focus(),query);
    assert.match(h.get('-status').textContent,/2 marked \(1 hidden\)/);
    for(const name of ['-all','-json']){
      assert.equal(h.get(name).disabled,true);
      h.get(name).click();
    }
    h.key('Enter',{ctrlKey:true});h.key('Enter',{shiftKey:true});
    assert.deepEqual(h.writes,[]);
    h.get('-review').click();
    assert.equal(type.value,'');assert.equal(query.value,'is:marked');
    assert.equal(h.focus(),query);
    assert.deepEqual(list.children.map(row=>row.attributes['aria-selected']),['true','true']);
    assert.equal(h.get('-all-label').textContent,'Copy marked');
    assert.equal(h.get('-json-label').textContent,'Marked JSON');
    h.key('Enter',json?{shiftKey:true}:{ctrlKey:true});await tick();
    const values=results.items.slice(1).map(item=>item.value);
    assert.deepEqual(h.writes,[json?JSON.stringify(values):values.join('\n')]);
    assert.equal(h.reads.length,1);
  }
});

test('marking preserves active navigation and a plain Enter still copies only the current row',async()=>{
  const h=harness(),list=h.get('-items');
  h.picker.open();h.reads[0](results);await tick();
  list.children[0].events.click({shiftKey:true});
  h.key('ArrowDown');
  assert.equal(list.children[0].attributes['aria-selected'],'true');
  assert.equal(list.children[1].attributes['aria-selected'],'false');
  assert.equal(list.children[1].attributes['data-active'],'true');
  h.key('Enter');await tick();
  assert.deepEqual(h.writes,[results.items[1].value]);
});

test('Mark shown adds the entire filtered set, preserves hidden marks and only copies after review',async()=>{
  const h=harness(),mark=h.get('-mark'),list=h.get('-items');
  h.picker.open();h.reads[0](results);await tick();
  h.key('ArrowDown');h.key('Insert');
  h.filter('type:path');h.key('ArrowDown');
  assert.equal(h.get('-all').disabled,true);
  assert.equal(h.key('A',{ctrlKey:true,shiftKey:true}).defaultPrevented,true);
  assert.equal(mark.disabled,true);
  assert.equal(h.get('-detail').textContent,'./a.rs:42');
  assert.deepEqual(list.children.map(row=>row.attributes['aria-selected']),['true','true']);
  mark.click();h.key('Enter',{shiftKey:true});h.key('Enter',{ctrlKey:true});
  assert.deepEqual(h.writes,[]);
  assert.match(h.get('-status').textContent,/3 marked \(1 hidden\)/);
  h.key('m',{ctrlKey:true});
  assert.equal(h.get('-query').value,'is:marked');
  assert.equal(h.get('-back').hidden,false);
  assert.equal(h.get('-review').hidden,true);
  assert.equal(list.children.length,3);
  h.key('Enter',{shiftKey:true});await tick();
  assert.deepEqual(h.writes,[JSON.stringify(results.items.map(item=>item.value))]);
  assert.equal(h.reads.length,1);
});

test('Back restores dropdown, filter and item identity even after the unmarked list grows',async()=>{
  const h=harness(),query=h.get('-query'),type=h.get('-type'),detail=h.get('-detail');
  h.picker.open();h.reads[0](results);await tick();
  h.key('Insert');h.key('ArrowDown');h.key('Insert');
  h.filter('状态：未标记');
  type.value='Path';type.events.change();
  const stale=h.get('-items').children[0];
  assert.equal(detail.textContent,'./a.rs:42');
  h.get('-review').click();
  assert.equal(detail.textContent,'./中 文');
  assert.equal(type.value,'');
  h.key('Insert');
  h.get('-back').click();
  assert.equal(query.value,'状态：未标记');
  assert.equal(type.value,'Path');
  assert.equal(h.focus(),query);
  assert.equal(h.get('-items').children.length,2);
  assert.equal(detail.textContent,'./a.rs:42');
  assert.equal(query.attributes['aria-activedescendant'],'quick-select-option-1');
  stale.click();
  assert.deepEqual(h.writes,[]);
  h.key('m',{ctrlKey:true});h.get('-clear').click();
  assert.equal(h.get('-items').children.length,0);
  assert.equal(h.get('-back').hidden,false);
  h.key('Enter',{ctrlKey:true});assert.deepEqual(h.writes,[]);
  h.key('m',{ctrlKey:true});
  assert.equal(h.get('-back').hidden,true);
  assert.equal(detail.textContent,'./a.rs:42');
  assert.equal(h.get('-all-label').textContent,'Copy all');
});

test('mark filters update immediately, including negation, literal text and invalid states',async()=>{
  const h=harness(),list=h.get('-items'),mark=h.get('-mark');
  const literal={kind:'Path',value:'./is:unmarked',sequence:null};
  h.picker.open();h.reads[0]({...results,items:[...results.items,literal]});await tick();
  h.filter('"is:unmarked"');assert.equal(list.children.length,1);
  h.filter('类型：路径 -状态：已标记');h.key('Insert');
  assert.equal(list.children.length,2);
  assert.equal(h.get('-detail').textContent,'./a.rs:42');
  mark.click();assert.equal(list.children.length,0);
  assert.match(h.get('-status').textContent,/3 marked \(3 hidden\)/);
  for(const query of ['IS:MARKED','状态:已标记','-is:unmarked','-状态：未标记']){
    h.filter(query);assert.equal(list.children.length,3);
    assert.equal(mark.disabled,true);
    assert.equal(h.get('-all').disabled,false);
    assert.equal(h.get('-review').hidden,true);
    h.key('m',{ctrlKey:true});assert.equal(h.get('-query').value,query);
  }
  h.filter('is:unmarked');
  assert.equal(h.get('-detail').textContent,results.items[1].value);
  const stale=list.children[0];
  for(const query of ['is:', '-状态：', 'is:marked,unknown', '状态：已', 'is:unmarked 状态：已标记', 'x'.repeat(2049)]){
    h.filter(query);
    assert.equal(h.get('-query').attributes['aria-invalid'],'true');
    assert.equal(list.children.length,0);
    assert.equal(mark.disabled,true);
    stale.click();mark.click();h.key('1',{altKey:true});h.key('Enter',{ctrlKey:true});
    assert.deepEqual(h.writes,[]);
  }
  h.filter('-is:marked');
  assert.equal(h.get('-query').attributes['aria-invalid'],'false');
  h.get('-clear').click();
  assert.equal(list.children.length,4);
  assert.equal(h.get('-review').hidden,true);
  h.filter('状态：已标记');
  assert.match(h.get('-status').textContent,/Remove the mark filter/);
});

test('review return point survives canceled composition and expires on edit, refresh or owner change',async()=>{
  const h=harness(),query=h.get('-query'),back=h.get('-back');
  h.picker.open();h.reads[0](results);await tick();
  h.filter('line:42');h.key('Insert');h.get('-review').click();
  query.events.compositionstart();h.filter('zhong');
  h.key('m',{ctrlKey:true});back.click();
  query.value='is:marked';query.events.compositionend({data:''});
  query.events.keyup({key:'Escape'});
  assert.equal(back.hidden,false);
  h.filter('type:url');back.click();
  assert.equal(query.value,'type:url');
  assert.equal(back.hidden,true);
  h.get('-review').click();h.key('F5');
  h.reads[1](results);await tick();
  back.click();assert.equal(query.value,'is:marked');
  assert.equal(h.get('-items').children.length,0);
  h.filter('type:path');h.get('-mark').click();h.get('-review').click();
  h.retire();h.picker.open();h.reads[2](results);await tick();
  back.click();assert.equal(query.value,'');
  assert.equal(h.get('-items').children.length,3);
  assert.deepEqual(h.writes,[]);
});

test('mark and review shortcuts respect IME, held keys, pending copies and uncommitted filters',async()=>{
  let release;
  const h=harness(()=>new Promise(resolve=>release=resolve));
  const query=h.get('-query'),mark=h.get('-mark');
  h.picker.open();mark.click();h.reads[0](results);await tick();
  h.key('Insert');
  for(const extra of [{isComposing:true},{keyCode:229},{metaKey:true},{altKey:true},
      {defaultPrevented:true},{repeat:true},{getModifierState:()=>true}]){
    h.key('a',{ctrlKey:true,shiftKey:true,...extra});h.key('m',{ctrlKey:true,...extra});
  }
  assert.equal(h.key('a',{ctrlKey:true}).defaultPrevented,undefined,'plain Ctrl+A selects query text');
  query.value='draft';mark.click();h.key('m',{ctrlKey:true});assert.equal(query.value,'draft');
  query.value='';query.events.compositionstart();mark.click();h.get('-review').click();
  query.events.compositionend({data:'ok'});
  assert.equal(query.value,'');
  assert.match(h.get('-status').textContent,/1 marked/);
  h.key('Enter');mark.click();h.key('m',{ctrlKey:true});
  assert.equal(query.value,'');
  assert.equal(mark.disabled,true);
  release();await tick();
  assert.deepEqual(h.writes,['./中 文']);
});

test('Quick Select keyboard focus wraps through the available mark and review actions',async()=>{
  const h=harness(),query=h.get('-query'),mark=h.get('-mark'),back=h.get('-back');
  h.picker.open();h.reads[0](results);await tick();
  h.key('Insert');h.filter('type:url');
  h.key('Tab',{target:mark});assert.equal(h.focus(),h.get('-review'));
  h.key('Tab',{target:h.focus(),shiftKey:true});assert.equal(h.focus(),mark);
  h.key('f',{ctrlKey:true,target:mark});assert.equal(h.focus(),query);
  assert.deepEqual(query.selection,[0,8]);
  h.key('m',{ctrlKey:true});
  h.key('Tab',{target:h.get('-all')});assert.equal(h.focus(),back);
  h.key('Tab',{target:back,shiftKey:true});assert.equal(h.focus(),h.get('-all'));
});

test('removing marks in a review never widens the copy, even when no marks remain',async()=>{
  const h=harness(),list=h.get('-items');
  h.picker.open();h.reads[0](results);await tick();
  h.key('Insert');h.key('ArrowDown');h.key('Insert');h.key('ArrowDown');h.key('Insert');
  h.filter('IS:marked type:path');
  assert.equal(list.children.length,2);
  h.key('Enter',{ctrlKey:true});
  h.get('-review').click();h.key('ArrowDown');h.key('Insert');
  assert.equal(h.get('-detail').textContent,results.items[2].value);
  assert.equal(list.children.length,2);
  h.get('-clear').click();
  assert.equal(list.children.length,0);
  assert.match(h.get('-status').textContent,/Remove is:marked/);
  assert.equal(h.get('-review').hidden,true);
  h.key('Enter',{shiftKey:true});h.key('Enter',{ctrlKey:true});
  assert.deepEqual(h.writes,[]);
  h.filter('');
  assert.equal(h.get('-all-label').textContent,'Copy all');
  assert.equal(h.get('-all').disabled,false);
});

test('Insert ignores modifiers, repeats, IME and retired snapshots, and refresh drops all marks',async()=>{
  const h=harness(),query=h.get('-query'),review=h.get('-review'),list=h.get('-items');
  h.picker.open();h.reads[0](results);await tick();
  const stale=list.children[0];
  for(const extra of [{ctrlKey:true},{shiftKey:true},{altKey:true},{metaKey:true},{isComposing:true},
        {keyCode:229},{target:h.get('-type')},{repeat:true},{getModifierState:()=>true}])h.key('Insert',extra);
  assert.equal(review.hidden,true);
  h.key('Insert');
  h.key('Tab',{target:h.get('-all')});assert.equal(h.focus(),review);
  h.key('Tab',{target:review,shiftKey:true});assert.equal(h.focus(),h.get('-all'));
  query.events.compositionstart();
  h.key('Insert');review.click();h.get('-clear').click();
  list.children[1].events.click({shiftKey:true});
  query.events.compositionend({data:'中'});
  assert.equal(query.value,'');
  assert.match(h.get('-status').textContent,/1 marked/);
  h.key('F5',{target:review});h.reads[1](results);await tick();
  stale.events.click({shiftKey:true});
  assert.equal(review.hidden,true);
  h.key('Insert');h.retire();h.picker.open();
  h.reads[2](results);await tick();
  assert.equal(review.hidden,true);
  h.key('Enter',{ctrlKey:true});await tick();
  assert.deepEqual(h.writes,[results.items.map(item=>item.value).join('\n')]);
});

test('a failed marked write keeps the exact subset for retry and unlocks clear marks',async()=>{
  let fail;
  const h=harness(()=>h.writes.length===1?new Promise((_,reject)=>{fail=reject;}):undefined);
  h.picker.open();h.reads[0](results);await tick();
  h.key('Insert');h.key('PageDown');h.key('Insert');
  h.key('Enter',{shiftKey:true});
  h.key('Insert');h.get('-clear').click();h.get('-review').click();
  assert.equal(h.get('-clear').disabled,true);
  fail(Error('busy'));await tick();
  assert.equal(h.get('-clear').disabled,false);
  h.get('-json').click();await tick();
  const payload=JSON.stringify([results.items[0].value,results.items[2].value]);
  assert.deepEqual(h.writes,[payload,payload]);
});

test('a failed refresh clears stale copy labels along with the marks',async()=>{
  const h=harness();
  h.picker.open();h.reads[0](results);await tick();
  h.key('Insert');h.key('F5');
  h.reads[1](null);await tick();
  assert.equal(h.get('-all-label').textContent,'Copy all');
  assert.equal(h.get('-json-label').textContent,'Copy JSON');
  assert.equal(h.get('-review').hidden,true);
  assert.equal(h.get('-all').disabled,true);
  assert.match(h.get('-status').textContent,/invalid/);
});

test('columns respect the requested source lines, spans and explicit positions',async()=>{
  const h=harness();
  const values=[
    'src/İtem.RS:12:04','Program.cs(8,3)','README.md#L7C2',
    'https://example.test:7/x.rs?q=4#L7C8-L9C3','sandbox:/mnt/data/a.csv#L5C4',
    './src/main.rs:7','./log.rs:8-17','./log.rs#L8-17','./last.rs:1:4294967295',
    './#️⃣.rs#L8C7','./*️⃣.rs:8:7','./1️⃣.rs:8:7',
  ];
  const items=values.map(value=>({kind:value.startsWith('https:')?'URL':'Path',value,sequence:null}));
  h.picker.open();h.reads[0]({...results,items});await tick();
  const check=(query,...indices)=>{
    h.filter(query);
    assert.doesNotMatch(h.get('-status').textContent,/Invalid/,query);
    assert.deepEqual(h.get('-items').children.map(row=>row.children[1].textContent),
      indices.map(i=>values[i]),query);
  };
  check('line:7 col:2',2);
  check('line:7 -col:2',3,5);
  check('列号：8 行号：7',3);
  check('column:1-4 line:9',3);
  check('列：4 行号：8 ext:rs',3);
  check('col:5 line:9');
  check('line:12 ext:rs -col:4',6,7);
  check('name:i\u0307tem.rs col:4',0);
  check('col:4,3 -type:url',0,1,4);
  check('line:1 col:4294967295',8);
  check('name:#️⃣.rs line:8 col:7',9);
  check('name:*️⃣.rs line:8 col:7',10);
  check('line:8 col:7 -type:url',9,10,11);
  h.key('Enter',{shiftKey:true});await tick();
  assert.deepEqual(h.writes,[JSON.stringify(values.slice(9))]);
});

test('invalid column exclusions suspend marking and all copy routes, including stale clicks',async()=>{
  const h=harness();
  h.picker.open();h.reads[0](results);await tick();
  const stale=h.get('-items').children[0];
  for(const query of ['col:','-column:','列号：0','col:-5','-col:2-','列：-1','col:9-8',
      'col:1-4294967296','col:1、,3','col:2:7','type:url -列号：４','-column:+1']){
    h.filter(query);
    assert.match(h.get('-status').textContent,/Invalid column/,query);
    assert.equal(h.get('-items').children.length,0);
    assert.equal(h.get('-all').disabled,true);
    assert.equal(h.get('-json').disabled,true);
    assert.equal(h.get('-mark').disabled,true);
    stale.click();h.key('Enter');h.key('Enter',{ctrlKey:true});h.key('Enter',{shiftKey:true});
    h.key('1',{altKey:true});assert.deepEqual(h.writes,[]);
  }
  h.filter('line:42 -col:1-5');
  h.key('Enter');await tick();
  assert.deepEqual(h.writes,['./a.rs:42']);
});

test('ports, malformed anchors and ambiguous endpoints never supply coordinates',async()=>{
  const h=harness();
  const items=['https://host:7/path:7:2?q=2','https://host:7/#L7C2','./bad.rs:7:0',
    './bad.rs#L7C2-L8','./bad.rs#L7-L8C2','./bad.rs#L7C3-L7C2','./bad.rs#L7C3-L6C4',
    './bad.rs:8-9#L7C2','./bad.rs#L8#L7C2','127.0.0.1:7:2','./bad.rs(7,0)',
    'example.test:7-8','//example.test:443/x.rs:7-8','./good.rs:7:2']
    .map(value=>({kind:value.startsWith('https:')?'URL':'Path',value,sequence:null}));
  h.picker.open();h.reads[0]({...results,items});await tick();
  h.filter('line:7');h.key('Enter',{ctrlKey:true});await tick();
  assert.deepEqual(h.writes,['./good.rs:7:2']);
});

test('parentheses in path stems are distinct from explicit compiler locations',async()=>{
  const h=harness();
  const values=['./note(1):8-10','./note.rs(1):8-10','./note.rs(0):8-10','./#L8','./note(3,1):8-10'];
  const items=values.map(value=>({kind:'Path',value,sequence:null}));
  h.picker.open();h.reads[0]({...results,items});await tick();
  h.filter('line:8');
  assert.deepEqual(h.get('-items').children.map(row=>row.children[1].textContent),
    [values[0],values[2],values[4]]);
  h.filter('name:*');
  assert.deepEqual(h.get('-items').children.map(row=>row.children[1].textContent),
    [values[0],values[1],values[2],values[4]]);
});

function pathResults(){
  const file=(base,name,location='',fragment='')=>({
    kind:'Path',value:base+name+fragment+location,sequence:null,
    path:{end:base.length+name.length+fragment.length,name:name?[base.length,base.length+name.length]:null},
  });
  return {...results,items:[
    file('./İ/','🦀中.rs',':5:6'),results.items[1],file('./İ/','🦀中.rs','#L7'),
    file('C:\\a b\\','🦀中.rs','(10,4)'),file('sandbox:/mnt/data/','图.png','','#ref/other'),
    file('./folder/',''),file('./','a.rs:0'),
  ]};
}

test('copy offsets reject malformed ranges and broken surrogate pairs as one snapshot',()=>{
  const item=pathResults().items[0],end=item.path.end;
  const check=patch=>quickSelectItems({...results,items:[results.items[1],{...item,...patch}]},true);
  assert.equal(check({})[1].value,item.value);
  for(const path of [null,{},[],{end:0,name:null},{end:-1,name:null},{end:5,name:null},
    {end:item.value.length+1,name:null},{end:1.5,name:null},{end,name:[]},{end,name:[4,4]},
    {end,name:[5,end]},{end,name:[4,5]},{end,name:[4,end+1]},{end,name:[0,1,2]},
    {end,name:[-1,2]},{end,name:['1',3]},{end,name:[end,0]}]){
    assert.throws(()=>check({path}),/snapshot is invalid/);
  }
  assert.throws(()=>check({kind:'URL'}),/snapshot is invalid/);
});

test('paths and names copy original spellings once in snapshot order, including accented and astral text',async()=>{
  for(const [id,key,chord,expected] of [
    ['-paths','Enter',{shiftKey:true,ctrlKey:true},['./İ/🦀中.rs','C:\\a b\\🦀中.rs',
      'sandbox:/mnt/data/图.png#ref/other','./folder/','./a.rs:0']],
    ['-names','N',{altKey:true},['🦀中.rs','图.png','a.rs:0']],
  ]){
    for(const button of [false,true]){
      const h=harness();
      h.picker.open();h.reads[0](pathResults());await tick();
      assert.equal(h.get(id).disabled,false);
      if(button)h.get(id).click();
      else assert.equal(h.key(key,chord).defaultPrevented,true);
      await tick();
      assert.deepEqual(h.writes,[expected.join('\n')]);
      assert.equal(h.get().open,false);
      assert.match(h.messages[0],new RegExp('Copied '+expected.length+' '));
    }
  }
});

test('path actions require a visible marked set and never fall back to another clipboard format',async()=>{
  const h=harness();
  h.picker.open();h.reads[0](pathResults());await tick();
  h.filter('type:url');
  h.key('Enter',{ctrlKey:true,shiftKey:true,target:h.get('-all')});h.key('n',{altKey:true});
  assert.equal(h.get('-paths').disabled,true);
  h.filter('folder');
  assert.equal(h.get('-paths').disabled,false);
  assert.equal(h.get('-names').disabled,true);
  h.get('-names').click();
  h.filter('图.png');h.key('Insert');
  h.filter('🦀中.rs');h.key('Insert');
  for(const id of ['-names','-paths']){
    assert.equal(h.get(id).disabled,true);
    h.get(id).click();
  }
  h.key('n',{altKey:true});
  assert.deepEqual(h.writes,[]);
  h.key('m',{ctrlKey:true});
  h.key('n',{altKey:true});await tick();
  assert.deepEqual(h.writes,['🦀中.rs\n图.png']);
});

test('projection buttons preserve focus on retry and respect composition, uncommitted edits and refresh',async()=>{
  const h=harness(()=>Promise.reject(new Error('clipboard busy')));
  h.picker.open();h.reads[0](pathResults());await tick();
  const names=h.get('-names'),query=h.get('-query');
  query.events.compositionstart();
  names.click();h.key('n',{altKey:true});
  assert.equal(names.disabled,true);
  query.events.compositionend({data:'x'});
  query.value='./İ';
  h.get('-paths').click();h.key('Enter',{ctrlKey:true,shiftKey:true});
  assert.deepEqual(h.writes,[]);
  query.events.input();
  names.focus();names.click();names.click();
  assert.equal(names.disabled,true);await tick();
  assert.equal(h.focus(),names);
  assert.equal(names.disabled,false);
  assert.match(h.get('-status').textContent,/clipboard/);
  assert.deepEqual(h.writes,['🦀中.rs']);
  h.key('F5');names.click();
  h.reads[1](results);await tick();
  assert.equal(names.disabled,true);
  h.filter('');h.key('n',{altKey:true});
  assert.deepEqual(h.writes,['🦀中.rs']);
});

test('held Alt shortcuts isolate physical keys after focus returns and modifier release resets repeat',async()=>{
  for(const [key,code,other] of [['1','Digit1','Numpad1'],['1','Numpad1','Digit1'],['n','KeyN','KeyM']]){
    const h=harness();
    h.picker.open();h.reads[0](pathResults());await tick();
    h.key(key,{code,altKey:true,repeat:true});
    h.key(key,{code,altKey:true,isComposing:true});
    h.key(key,{code,altKey:true,getModifierState:()=>true});
    assert.deepEqual(h.writes,[]);
    h.key(key,{code,altKey:true});await tick();
    assert.equal(h.get().open,false);
    h.release('Alt','AltLeft');
    assert.equal(h.key(key,{code:other,repeat:true}).defaultPrevented,undefined);
    assert.equal(h.key(key,{code,repeat:false}).defaultPrevented,true);
    assert.equal(h.key(key,{code,repeat:true}).defaultPrevented,true);
    h.release(key==='1'?'!':'N',code);
    assert.equal(h.key(key,{code,repeat:true}).defaultPrevented,undefined);
    assert.equal(h.writes.length,1);
  }
});

function endpointResults(){
  const url=value=>({kind:'URL',value,sequence:null});
  const address=value=>({kind:'Address',value,sequence:'2'});
  return {...results,items:[
    url('https://Api.Example.org:443/src/lib.rs#L8'),
    url('https://example.org/a?port=443#L8'),
    url('git+ssh://build@cdn.api.example.org.:2222/repo'),
    url('http://[2001:0db8::1]:8080/health'),
    address('192.0.2.7:8080'),address('[::1]:0'),address('2001:db8::443'),
    url('file:///work/src/main.rs'),url('wss://测试.示例:65535/events'),
    {kind:'Path',value:'./log.rs:443',sequence:'2'},
    url('https://badexample.org/path/api.example.org:443'),
    url('https://api.example.org@public.test/report#api.example.org:443'),
    url('ftp://127.0.0.1:00080/payload'),
  ]};
}

test('scheme, host and explicit port filters compose without inspecting the URL path or inferring defaults',async()=>{
  const data=endpointResults(),h=harness();
  h.picker.open();h.reads[0](data);await tick();
  for(const [query,indices] of [
    ['scheme:https,git+ssh HOST:*.EXAMPLE.ORG',[0,2]],
    ['协议：HTTPS、HTTP 主机：example.org，*.example.org',[0,1]],
    ['host:api.example.org',[0]],['host:example.org.',[1]],['host:public.test',[11]],
    ['scheme:git+ssh host:*.example.org:2222',[2]],
    ['port:443',[0]],['端口：443，8080-8100 -端口：8081',[0,3,4]],
    ['host:[2001:db8::1]:8080,::1',[3,5]],['host:2001:db8::443',[6]],
    ['主机：测试.示例 端口：65535',[8]],['port:0',[5]],['port:00080',[12]],
    ['-scheme:file -port:0-65535',[1,6,9,10,11]],['scheme:file name:main.rs',[7]],
    ['source:history port:8080',[4]],['host:*.example.org line:8 ext:rs',[0]],
    ['type:address -host:[::1]:0',[4,6]],['"api.example.org:443" scheme:https',[0,10,11]],
  ]){
    h.filter(query);
    assert.deepEqual(h.get('-items').children.map(row=>row.children[1].textContent),
      indices.map(i=>data.items[i].value),query);
    assert.equal(h.get('-query').attributes['aria-invalid'],'false');
  }
  h.filter('port:443,8080 host:*.example.org,192.0.2.7');
  h.key('Enter',{ctrlKey:true});await tick();
  assert.deepEqual(h.writes,[[0,4].map(i=>data.items[i].value).join('\n')]);
  assert.equal(h.reads.length,1);
});

test('malformed endpoint exclusions block marking, stale rows and all clipboard actions',async()=>{
  const h=harness();
  h.picker.open();h.reads[0](endpointResults());await tick();
  h.key('Insert');const stale=h.get('-items').children[0];
  for(const query of [
    '-port:', '-端口：1，', '-port:+80', '-port:0x50', '-port:65536','-port:80-79','-port:8-9-10',
    'port:0,70000','scheme:file,', '-scheme:https,smtps','-协议：ftp://','-scheme:+http',
    '-主机：', 'host:1.2.3.256','-host:*.127.0.0.1','-host:*','-host:*.','-host:a..b','-host:foo-',
    '-host:foo?port=1','-host:foo@bar','-host:/foo','-host:a:b','-host:[]','-host:[::1]:',
    '-host:localhost:65536','-host:[1.2.3.4]','-host:api.example.org,::g','-host:[::1]evil',
  ]){
    h.filter(query);
    assert.equal(h.get('-query').attributes['aria-invalid'],'true',query);
    assert.equal(h.get('-items').children.length,0,query);
    assert.equal(h.get('-all').disabled,true,query);
    assert.equal(h.get('-mark').disabled,true,query);
    stale.click();
    h.key('Enter');h.key('Enter',{shiftKey:true});h.key('n',{altKey:true});
    assert.deepEqual(h.writes,[],query);
  }
  h.filter('host:example.org');
  assert.equal(h.get('-all').disabled,true);
  h.key('m',{ctrlKey:true});h.key('Enter',{ctrlKey:true});await tick();
  assert.deepEqual(h.writes,[endpointResults().items[0].value]);
});

test('ambiguous authorities cannot supply a host or a port, and IPv6 matching never assumes an implicit port',async()=>{
  const h=harness();
  h.picker.open();h.reads[0]({...results,items:[
    'https://a@b@server.test:123/x','https://x\\@server.test:123/x','https://::1:123/x',
    'https://[::1]:123z/x','https://[::1]extra:123/x','file://x:123/x','https://server.test:+123/x',
    'https://[::123]/x','https://server.test/path:123',
  ].map(value=>({kind:'URL',value,sequence:null}))});await tick();
  h.filter('port:123');
  assert.equal(h.get('-items').children.length,0);
  h.filter('host:server.test');
  assert.equal(h.get('-items').children.length,1);
  assert.equal(h.get('-detail').textContent,'https://server.test/path:123');
  h.filter('host:::123');
  assert.equal(h.get('-detail').textContent,'https://[::123]/x');
});

test('complete parent and subtree scopes use native filename boundaries without rewriting values',async()=>{
  const h=harness(), path=(dir,leaf='a.rs',suffix='')=>({
    kind:'Path',value:dir+leaf+suffix,sequence:null,
    path:{end:dir.length+leaf.length,name:[dir.length,dir.length+leaf.length]},
  });
  const items=[path('src/','a.rs',':7:2'),path('src/ui/','b.rs','#L8'),path('src-old/'),
    path('./src/'),path('/'),path('\\\\host\\share\\'),path('C:\\My Project\\'),
    path('./İ/🦀/'),{kind:'URL',value:'https://example.org/src/lib.rs',sequence:null},
    path('sandbox:/mnt/data/','file.rs','#ref/other'),path('src/历史/')];
  h.picker.open();h.reads[0]({...results,items});await tick();
  for(const [filter,ids] of [
    ['PARENT:SrC/ line:7 col:2',[0]],['目录树：src -父目录：src -tree:src/ui',[10]],
    ['tree:src',[0,1,10]],['parent:./src',[3]],['tree:/',[4]],['父目录：//host/share',[5]],
    ['tree:"C:/my project"',[6]],['parent:./İ/🦀',[7]],['-tree:src type:url',[8]],
    ['tree:sandbox:/mnt/data',[9]],['tree:src -tree:src',[]],
  ]){
    h.filter(filter);
    assert.deepEqual(h.get('-items').children.map(row=>row.children[1].textContent),ids.map(i=>items[i].value),filter);
  }
  for(const bad of ['-tree:', '-父目录：『src', 'tree:src//ui','parent:c:', '-tree:src/*','tree://host/..','-tree:https://host/src']){
    h.filter(bad);
    assert.match(h.get('-status').textContent,/Invalid directory path/,bad);
    assert.ok(h.get('-all').disabled&&h.get('-paths').disabled&&h.get('-json').disabled);
    assert.equal(h.get('-items').children.length,0);
  }
  h.filter('tree:src -parent:src');
  h.get('-all').click();await tick();
  assert.deepEqual(h.writes,[items[1].value+'\n'+items[10].value]);
});

test('directory exports preserve explicit roots, UNC, Unicode and first-seen original parents',async()=>{
  const file=(dir,name='a.rs',suffix='')=>({kind:'Path',value:dir+name+suffix,sequence:null,
    path:{end:dir.length+name.length,name:[dir.length,dir.length+name.length]}});
  const items=[file('/','root.rs'),file('C:\\','drive.cs',':7'),file('\\\\host\\share\\','f.rs'),
    file('./İ/🦀/','a.rs',':5:6'),file('./İ/🦀/','b.rs','#L8'),file('src/','lib.rs'),
    file('src/','main.rs'),file('','sibling.rs',':4'),
    {kind:'URL',value:'https://host/src/a.rs#L3',sequence:null},
    {kind:'Path',value:'./folder/',sequence:null,path:{end:9,name:null}},
    file('sandbox:/mnt/data/','图.png','#ref/other')];
  for(const button of [true,false]){
    const h=harness();h.picker.open();h.reads[0]({...results,items});await tick();
    assert.equal(h.get('-directories').disabled,false);
    if(button)h.get('-directories').click();else h.key('d',{altKey:true});await tick();
    assert.deepEqual(h.writes,['/\nC:\\\n\\\\host\\share\n./İ/🦀\nsrc\nsandbox:/mnt/data']);
    assert.equal(h.get().open,false);assert.equal(h.messages[0],'Copied 6 directories.');
  }
});

test('directory copy shares marks, owner, composition, retry and held shortcut boundaries',async()=>{
  let fail=true;
  const h=harness(()=>fail?Promise.reject(Error('busy')):undefined);
  h.picker.open();h.reads[0](pathResults());await tick();
  const directories=h.get('-directories');
  h.get('-query').events.compositionstart();h.key('d',{altKey:true});directories.click();
  assert.equal(directories.disabled,true);assert.deepEqual(h.writes,[]);
  h.get('-query').events.compositionend({data:'x'});
  h.filter('./İ');h.key('Insert');h.filter('C:');
  assert.equal(directories.disabled,true);h.key('d',{altKey:true});assert.deepEqual(h.writes,[]);
  h.filter('./İ');directories.focus();directories.click();await tick();
  assert.equal(h.focus(),directories);assert.equal(h.get().open,true);assert.equal(directories.disabled,false);
  assert.deepEqual(h.writes,['./İ']);
  fail=false;h.key('d',{code:'KeyD',altKey:true});await tick();
  assert.deepEqual(h.writes,['./İ','./İ']);assert.equal(h.get().open,false);
  h.release('Alt','AltLeft');assert.equal(h.key('d',{code:'KeyD',repeat:false}).defaultPrevented,true);
  h.release('D','KeyD');assert.equal(h.key('d',{code:'KeyD',repeat:true}).defaultPrevented,undefined);
  const stale=harness();stale.picker.open();stale.reads[0](pathResults());await tick();stale.retire();
  stale.get('-directories').click();stale.key('d',{altKey:true});assert.deepEqual(stale.writes,[]);
});

test('presence clauses use validated source locations, explicit local parents and AND exclusions',async()=>{
  const h=harness();
  const path=(dir,name,suffix='')=>({kind:'Path',value:dir+name+suffix,sequence:null,
    path:{end:dir.length+name.length,name:[dir.length,dir.length+name.length]}});
  const items=[path('src/','a.rs',':7:3'),path('','b.rs',':8'),path('src/','c.rs'),
    path('./','d.rs',':0'),{kind:'URL',value:'https://host/src/e.rs#L3C2-L5C4',sequence:null},
    {kind:'URL',value:'https://host/src/f.rs#L9',sequence:null},
    {kind:'URL',value:'https://host:443/src/g.rs?line=8',sequence:null},
    path('./','has:line'),{kind:'Address',value:'127.0.0.1:80',sequence:null}];
  h.picker.open();h.reads[0]({...results,items});await tick();
  for(const [query,ids] of [
    ['has:line',[0,1,4,5]],['HAS:COLUMN',[0,4]],['有：行',[0,1,4,5]],['有：列',[0,4]],['has:col',[0,4]],['有：父目录',[0,2,3,7]],
    ['has:line -has:column',[1,5]],['has:parent has:column',[0]],['-有：父目录 有：行号',[1,4,5]],
    ['has:column line:4',[4]],['has:line -has:line',[]],['"has:line"',[7]],
  ]){
    h.filter(query);assert.deepEqual(h.get('-items').children.map(r=>r.children[1].textContent),ids.map(i=>items[i].value),query);
  }
  const stale=h.get('-all');
  for(const query of ['has:','-has:','有：','has:row','has:line,column','has:"line"','-has:missing','有：路径']){
    h.filter(query);assert.match(h.get('-status').textContent,/Invalid presence filter/,query);
    assert.equal(h.get('-items').children.length,0);assert.ok(h.get('-directories').disabled);
    stale.click();h.key('Enter',{ctrlKey:true});assert.deepEqual(h.writes,[]);
  }
  h.filter('has:line -has:column');h.get('-all').click();await tick();assert.deepEqual(h.writes,[items[1].value+'\n'+items[5].value]);
});

function argumentResults(){
  const files=[
    ["./My App/it's.rs",':4:2'],
    ['./$(printf BAD)/`echo nope`.txt',':8'],
    ['./trailing space /file .txt',''],
    ['--project/file',''],
    ['C:\\Temp Folder\\a.rs',':9'],
    ["./My App/it's.rs",':5'],
  ];
  return {limited:false,scanned:1,items:[...files.map(([path,suffix])=>({
    kind:'Path',value:path+suffix,sequence:null,path:{end:path.length,name:null},
  })),{kind:'URL',value:'https://example.test/ignored',sequence:null}]};
}

test('Args exports distinct original paths as literal POSIX shell words with no command or newline',async()=>{
  const expected=["./My App/it's.rs",'./$(printf BAD)/`echo nope`.txt','./trailing space /file .txt','--project/file','C:\\Temp Folder\\a.rs'];
  const quoted="'./My App/it'\"'\"'s.rs' './$(printf BAD)/`echo nope`.txt' './trailing space /file .txt' '--project/file' 'C:\\Temp Folder\\a.rs'";
  for(const button of [true,false]){
    const h=harness();h.picker.open();h.reads[0](argumentResults());await tick();
    assert.equal(h.get('-args').disabled,false);
    if(button)h.get('-args').click();else assert.equal(h.key('a',{altKey:true}).defaultPrevented,true);
    await tick();assert.deepEqual(h.writes,[quoted]);
    assert.equal(h.get().open,false);
    assert.match(h.messages[0],/5 POSIX shell arguments/);
    const roundtrip=spawnSync('/bin/sh',['-c',"printf '%s\\0' "+h.writes[0]],{encoding:'utf8'});
    assert.equal(roundtrip.status,0,roundtrip.stderr);
    assert.deepEqual(roundtrip.stdout.split('\0').slice(0,-1),expected);
  }
});

test('Args follows visible marks and refuses hidden marks, nonpaths, IME, blur and stale owners',async()=>{
  const h=harness();h.picker.open();h.reads[0](argumentResults());await tick();
  h.key('Insert');h.filter('type:url');
  assert.equal(h.get('-args').disabled,true);h.get('-args').click();h.key('a',{altKey:true});
  assert.deepEqual(h.writes,[]);
  h.key('m',{ctrlKey:true});
  const query=h.get('-query');query.events.compositionstart();
  h.get('-args').click();h.key('a',{altKey:true});assert.deepEqual(h.writes,[]);
  query.events.compositionend({data:'x'});
  h.windowFocus(false);h.get('-args').click();h.key('a',{altKey:true});assert.deepEqual(h.writes,[]);
  h.windowFocus(true);h.get('-args').click();await tick();
  assert.deepEqual(h.writes,["'./My App/it'\"'\"'s.rs'"]);
  h.picker.open();h.reads[1](argumentResults());await tick();
  const old=h.get('-args');h.retire();old.click();h.key('a',{altKey:true});
  assert.equal(h.writes.length,1);
});

test('Args leaves a configured Alt+A binding unclaimed and preserves retry focus',async()=>{
  const h=harness(()=>Promise.reject(Error('busy')),{allowArgsShortcut:()=>false});
  h.picker.open();h.reads[0](argumentResults());await tick();
  assert.equal(h.key('a',{altKey:true}).defaultPrevented,undefined);
  assert.deepEqual(h.writes,[]);
  const button=h.get('-args');button.focus();button.click();button.click();await tick();
  assert.equal(h.writes.length,1);assert.equal(h.focus(),button);
  assert.equal(button.disabled,false);assert.match(h.get('-status').textContent,/clipboard/);
});

test('overflow queries with surrogate pairs cannot expose a valid prefix to any batch copy',async()=>{
  for(const text of ['type:path'+' '.repeat(2048)+' -type:path','type:path'+' '.repeat(2038)+'🌙 -type:path']){
    const h=harness();h.picker.open();h.reads[0](argumentResults());await tick();
    h.filter(text);
    assert.equal(h.get('-items').children.length,0);
    for(const name of ['-args','-paths','-names','-directories','-all','-json']){
      assert.equal(h.get(name).disabled,true);h.get(name).click();
    }
    h.key('a',{altKey:true});h.key('Enter',{ctrlKey:true});await tick();
    assert.deepEqual(h.writes,[]);
    assert.match(h.get('-status').textContent,/2,048/);
  }
});

test('path properties use the original projection without expanding tildes or counting URL paths',async()=>{
  const h=harness();
  const path=(text,suffix='')=>({kind:'Path',value:text+suffix,sequence:null,
    path:{end:text.length,name:[Math.max(text.lastIndexOf('/'),text.lastIndexOf('\\'))+1,text.length]}});
  const items=[path('/work/Project A/İ.rs',':7:2'),path('./docs/用户 甲.md',':17'),path('~/draft.md'),
    path('./local.rs',':9'),path('/opt/app.rs'),path('C:\\My Project\\b.rs','(42,2)'),
    path('\\\\server\\share\\main.rs'),{kind:'URL',value:'https://site.org/a.rs#L7',sequence:null},
    {kind:'Address',value:'127.0.0.1',sequence:null},path('C:relative.rs',':2'),path('sandbox:/mnt/data/a.rs')];
  h.picker.open();h.reads[0]({...results,items});await tick();
  for(const [query,ids] of [
    ['has:space -has:absolute',[1]],['有：绝对路径 有：空格 has:line',[0,5]],
    ['HAS:ABSOLUTE -有：空格',[4,6]],['has:space parent:"/work/project a"',[0]],
    ['-has:absolute type:url',[7]],['type:path -has:absolute -has:space',[2,3,9,10]],
    ['has:space -has:space',[]],['type:url has:absolute',[]],['has:absolute -has:absolute',[]],
  ]){
    h.filter(query);
    assert.deepEqual(h.get('-items').children.map(row=>row.children[1].textContent),ids.map(i=>items[i].value),query);
  }
  h.filter('-has:absolut');assert.match(h.get('-status').textContent,/Invalid presence filter/);
  h.key('a',{altKey:true});await tick();assert.deepEqual(h.writes,[]);
  h.filter('has:space has:absolute');h.key('a',{altKey:true});await tick();
  assert.deepEqual(h.writes,["'/work/Project A/İ.rs' 'C:\\My Project\\b.rs'"]);
});

test('IME switches and replayed preedit keys cannot copy, refresh or close Quick Select',async()=>{
  const h=harness();
  h.picker.open();h.reads[0](results);await tick();
  for(const id of ['-all','-refresh','-close']){
    const target=h.get(id);
    target.focus();
    assert(h.key(' ',{target,code:'Space',ctrlKey:true}).defaultPrevented);
    h.release('Control','ControlLeft');
    assert(h.key(' ',{target,code:'Space'}).defaultPrevented);
    h.release(' ','Space');
    assert(!h.key(' ',{target,code:'Space'}).defaultPrevented);
  }
  for(const [key,code,extra] of [['Enter','Enter',{}],['1','Digit1',{altKey:true}],['n','KeyN',{altKey:true}]]){
    assert(!h.key('Process',{code,...extra}).defaultPrevented);
    assert(h.key(key,{code,...extra}).defaultPrevented);
    h.release(key,code);
  }
  h.key('Dead',{code:'Digit1',altKey:true,getModifierState:()=>true});
  assert(!h.key('1',{code:'Digit1'}).defaultPrevented);
  assert.deepEqual(h.writes,[]);
  assert.equal(h.reads.length,1);
  assert(h.get().open);
  h.key('Enter',{code:'Enter'});await tick();
  assert.deepEqual(h.writes,[results.items[0].value]);
});

test('button focus respects the declared batch shortcut and retries that exact format',async()=>{
  const values=results.items.map(item=>item.value);
  for(const [id,mod,retry,text] of [
    ['-refresh',{ctrlKey:true},'-all',values.join('\n')],
    ['-all',{shiftKey:true},'-json',JSON.stringify(values)],
    ['-close',{shiftKey:true},'-json',JSON.stringify(values)],
  ]){
    let fail=true;
    const h=harness(()=>{if(fail)throw Error('busy');}),target=h.get(id);
    h.picker.open();h.reads[0](results);await tick();
    target.focus();
    assert(h.key('Enter',{target,code:'Enter',...mod}).defaultPrevented);
    h.release('Enter','Enter');await tick();
    assert.equal(h.focus(),h.get(retry));
    fail=false;h.focus().click();await tick();
    assert.deepEqual(h.writes,[text,text]);
    assert.equal(h.reads.length,1);
  }
  const h=harness();
  h.picker.open();h.reads[0](results);await tick();
  h.key('Insert');h.filter('type:url');
  assert(h.key('Enter',{target:h.get('-refresh'),shiftKey:true}).defaultPrevented);
  assert.deepEqual(h.writes,[]);
  assert.equal(h.reads.length,1);
});

test('clicking a result keeps its highlighted value available for Enter after a failed copy',async()=>{
  const h=harness(()=>{throw Error('busy');});
  h.picker.open();h.reads[0](results);await tick();
  h.get().focus();
  h.get('-items').children[1].click();await tick();
  assert.equal(h.focus(),h.get('-query'));
  h.key('Enter',{target:h.focus()});await tick();
  assert.deepEqual(h.writes,[results.items[1].value,results.items[1].value]);
});

test('Tab reaches the detail only when it scrolls and skips the combobox-owned list',async()=>{
  const h=harness(),detail=h.get('-detail'),refresh=h.get('-refresh'),mark=h.get('-mark');
  detail.clientHeight=detail.scrollHeight=60;
  h.picker.open();h.reads[0](results);await tick();
  h.key('Tab',{target:refresh});assert.equal(h.focus(),mark);
  detail.scrollHeight=220;h.resize();
  h.key('ISO_Left_Tab',{target:mark});assert.equal(h.focus(),detail);
  h.key('Tab',{target:detail,shiftKey:true});assert.equal(h.focus(),refresh);
  h.key('Tab',{target:refresh});assert.equal(h.focus(),detail);
  assert(!h.key('Home',{target:detail}).defaultPrevented);
  h.key('Tab',{target:detail});assert.equal(h.focus(),mark);
  detail.clientHeight=220;h.resize();
  h.key('Tab',{target:mark,shiftKey:true});assert.equal(h.focus(),refresh);
  assert.deepEqual(h.writes,[]);
});

test('escaped Unix spaces stay in the native filename without merging distinct parents',async()=>{
  const h=harness();
  const path=(dir,name,suffix='')=>({kind:'Path',value:dir+name+suffix,sequence:null,
    path:{end:dir.length+name.length,name:[dir.length,dir.length+name.length]}});
  const items=[
    path('./my\\ folder/','report\\ final.rs',':14:4'),path('./my/ folder/','report final.rs'),
    path('./my folder/','report final.rs'),path('./my\\  folder/','report\\  final.rs'),
    path('./my\\ folder/İ/','🧪\\ 例子.ts','#L4'),path('C:/src\\ lib/',' report.rs'),
    path('\\\\host\\share\\ lib\\','report.rs'),path('./my\\ folder/','report\\ bad.rs:0'),
  ];
  h.picker.open();h.reads[0]({...results,items});await tick();
  for(const [text,ids] of [
    ['name:report* line:14 col:4',[0]],['name:"report\\ final.rs"',[0]],
    ['name:"report final.rs"',[1,2]],['name:"report\\  final.rs"',[3]],
    ['parent:"./my\\ folder"',[0,7]],['parent:"./my/ folder"',[1]],['parent:"./my folder"',[2]],
    ['tree:"./my\\ folder" -name:report*',[4]],['parent:"./my\\  folder"',[3]],
    ['name:🧪* line:4',[4]],['parent:"c:/src/ lib" name:" report.rs"',[5]],
    ['parent:"//host/share/ lib"',[6]],['parent:"//host/share\\ lib"',[6]],
    ['parent:"\\\\host\\share\\ lib"',[6]],['name:report* ext:rs -has:line',[1,2,3,6,7]],
  ]){
    h.filter(text);
    const matches=h.get('-items').children.map(row=>row.children[1].textContent);
    assert.deepEqual(matches,ids.map(i=>items[i].value),text);
  }
  h.filter('-name:"C:\\ folder"');
  assert.equal(h.get('-all').disabled,true);
  h.filter('tree:"./my\\ folder"');
  h.get('-names').click();await tick();
  assert.deepEqual(h.writes,['report\\ final.rs\n🧪\\ 例子.ts\nreport\\ bad.rs:0']);
});

test('releasing Ctrl first cannot replace a filter or change its caret through a held shortcut',async()=>{
  for(const [key,code] of [['f','KeyF'],['m','KeyM'],['a','KeyA'],[' ','Space'],['n','KeyN'],
    ['p','KeyP'],['Home','Home'],['End','End']]){
    const h=harness(),query=h.get('-query');
    h.picker.open();h.reads[0](results);await tick();
    if(key==='m')h.key('Insert');
    if(key==='p'){h.key('End',{ctrlKey:true,code:'End'});h.release('End','End');}
    const chord={code,ctrlKey:true,shiftKey:key==='a'};
    assert.equal(!!h.key(key,chord).defaultPrevented,key!==' ',code);
    const first=query.attributes['aria-activedescendant'];
    h.key(key,{...chord,repeat:true});
    if(key==='n'||key==='p')assert.notEqual(query.attributes['aria-activedescendant'],first);
    if(key==='a')h.release('Shift','ShiftLeft');
    h.release('Control','ControlLeft');
    assert.equal(h.key(key,{code,repeat:true}).defaultPrevented,true,code);
    assert.equal(h.key(key,{code,repeat:false}).defaultPrevented,true,code);
    h.release(key,code);
    assert.equal(h.key(key,{code}).defaultPrevented,undefined,code);
    assert.deepEqual(h.writes,[]);
  }
});
