import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {installTerminalTabPicker} from '../web/terminal-tab-picker.js';
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const descriptor=(id,title,kind='local',extra={})=>({id,title,kind,current:false,available:true,...extra});
function setup(initial,selectTab,onSelected,listPanes){
 let rows=initial,windowFocused=true,geometry;const nodes=new Map(),selected=[];
 const element=()=>({value:'',open:false,disabled:false,dataset:{},children:[],handlers:{},attributes:{},
  addEventListener(name,fn){this.handlers[name]=fn;},setAttribute(name,value){this.attributes[name]=value;},
  getBoundingClientRect(){return geometry?.(this);},
  append(...children){this.children.push(...children);},replaceChildren(){
    if(this.children.some(item=>item.children.includes(document.activeElement)))document.activeElement=null;
    this.children=[];
  },showModal(){this.open=true;},
  close(){this.open=false;this.handlers.close?.();},focus(){this.focused=true;document.activeElement=this;this.handlers.focus?.();},
  scrollIntoView(options){this.scrolled=options;},select(){this.selection=[0,this.value.length];},
 });
 const document={...element(),defaultView:element(),hasFocus:()=>windowFocused,createElement:element,querySelector(selector){if(!nodes.has(selector))nodes.set(selector,element());return nodes.get(selector);}};
 document.defaultView.ResizeObserver=class {
  constructor(callback){this.callback=callback;}
  observe(node){node.resize=this.callback;}
 };
 const control=name=>document.querySelector(`#terminal-tab-picker${name?'-'+name:''}`);
 const picker=installTerminalTabPicker(document,{listTabs:()=>rows,listPanes,onSelected,selectTab:async (row,panes)=>{selected.push(row);return selectTab?.(row,panes);}});
 const buttons=()=>control('results').children.map(item=>item.children[0]);
 return {picker,selected,control,buttons,measure(fn){geometry=fn;},focused:()=>document.activeElement,rows(next){rows=next;},query(value){control('query').value=value;control('query').handlers.input();},
  key(key,extra={},inPicker=true){
    const event={key,currentTarget:control(''),stopPropagation(){},target:control('query'),preventDefault(){this.prevented=this.defaultPrevented=true;},...extra};
    document.defaultView.handlers.keydown(event);
    if(inPicker)control('').handlers.keydown(event);
    return event;
  },
  release(key,code){document.defaultView.handlers.keyup({key,code});},blur(){windowFocused=false;document.defaultView.handlers.blur();},
  focusWindow(){windowFocused=true;document.defaultView.handlers.focus();}};
}

test('a sidebar query starts in panes and is discarded on close',async()=>{
 const tab=descriptor('tab','Build','local',{current:true,split:true});
 const peer=descriptor('peer','Build · Pane 2/2','ssh',{split:true});
 const h=setup([tab],undefined,undefined,()=>[tab,peer]);
 h.picker.open(true,'类型：SSH 状态：分屏');
 assert.equal(h.control('query').value,'类型：SSH 状态：分屏');
 assert.equal(h.buttons().length,1);
 h.key('Enter');await tick();
 assert.deepEqual(h.selected,[peer]);
 h.picker.open();
 assert.equal(h.control('query').value,'');
 assert.equal(h.control('tabs').attributes['aria-pressed'],'true');
});

test('switching between tabs and panes keeps filters and retires the previous scope',async()=>{
 const tab=descriptor('build','Build','local',{target:{},current:true,split:true});
 const peer=descriptor('peer','Build · Pane 2/2','ssh',{target:{},split:true});
 const other=descriptor('other','Build alone','local',{target:{}});
 const chosen=[];
 const h=setup([tab,other],(row,panes)=>chosen.push([row,panes]),undefined,()=>[tab,peer,other]);
 h.picker.open();
 const query=h.control('query'),scope=h.control('panes');
 h.query('build 状态：分屏');
 const [stale]=h.buttons();
 assert.equal(h.buttons().length,1);
 assert(h.key('Tab',{ctrlKey:true}).defaultPrevented);
 assert.equal(scope.attributes['aria-pressed'],'true');
 assert.equal(h.buttons().length,2);
 assert.equal(query.value,'build 状态：分屏');
 await stale.handlers.click();
 assert.deepEqual(h.selected,[]);
 h.key('Tab',{ctrlKey:true,repeat:true});
 assert.equal(scope.attributes['aria-pressed'],'true');
 h.query('is:split -is:current type:ssh');
 assert.equal(h.buttons().length,1);
 const [button]=h.buttons();button.focus();
 assert(h.key('f',{target:button,ctrlKey:true}).defaultPrevented);
 assert.equal(h.focused(),query);
 assert.deepEqual(query.selection,[0,query.value.length]);
 h.key('Enter');await tick();
 assert.deepEqual(chosen,[[peer,true]]);
 assert.equal(query.value,'');
 h.picker.open();
 assert.equal(h.control('tabs').attributes['aria-pressed'],'true');
 assert.equal(h.buttons().length,2);
 assert(h.key('Tab',{ctrlKey:true,shiftKey:true}).defaultPrevented);
 assert.equal(h.buttons().length,3);
 h.control('tabs').handlers.click();
 assert.equal(h.buttons().length,2);
});

test('scope shortcuts track the chosen terminal, then a peer’s parent tab, without activating it',async()=>{
 const current=descriptor('a','Build A','local',{current:true,groupId:'a',target:{}});
 const other=descriptor('b','Build B','local',{groupId:'b',target:{}});
 const first={...current,id:'a/0'};
 const peer=descriptor('b/0','Build SSH','ssh',{groupId:'b',target:{}});
 const selected={...other,id:'b/1'};
 const h=setup([current,other],undefined,undefined,()=>[first,peer,selected]);
 h.picker.open();
 h.query('Build');
 h.key('ArrowDown');
 const stale=h.buttons()[1];
 h.key('Tab',{ctrlKey:true});
 assert.equal(h.buttons()[2].dataset.selected,'true','the exact terminal wins over its first sibling');
 await stale.handlers.click();
 h.key('ArrowUp');
 assert.equal(h.buttons()[1].dataset.selected,'true');
 assert(h.key('Unidentified',{code:'Tab',ctrlKey:true,shiftKey:true}).defaultPrevented);
 assert.equal(h.control('tabs').attributes['aria-pressed'],'true');
 assert.equal(h.focused(),h.control('query'));
 assert.equal(h.focused().value,'Build');
 assert.equal(h.buttons()[1].dataset.selected,'true');
 assert.deepEqual(h.selected,[]);
 h.key('Enter');await tick();
 assert.deepEqual(h.selected,[other]);
});

test('scope changes only retain available matches with a known target or group',()=>{
 const tab=descriptor('chosen','Public','local',{target:{},groupId:3});
 const other=descriptor('peer','Public','local',{target:{},groupId:3});
 const first=descriptor('first','Public');
 const current=descriptor('current','Public','local',{current:true});
 for(const peer of [{...other,available:false,target:tab.target},{...other,title:'Private pane',private:true},other]){
   const h=setup([tab],undefined,undefined,()=>[first,current,peer]);
   h.picker.open();h.query('Public');
   h.control('panes').handlers.click();
   assert.equal(h.buttons().find(b=>b.dataset.selected==='true').dataset.tabId,peer===other?'peer':'current');
 }
 const h=setup([descriptor('a','Public')],undefined,undefined,()=>[first,current]);
 h.picker.open();h.key('Tab',{ctrlKey:true});
 assert.equal(h.buttons()[1].dataset.selected,'true','absent group identifiers cannot match');
});

test('pane scope rejects replaced attachments and cannot change during IME or pending activation',async()=>{
 const row=descriptor(1,'SSH','ssh',{target:{},split:true});
 let panes=[row],release;
 const h=setup([],()=>new Promise(resolve=>release=resolve),undefined,()=>panes);
 h.picker.open(true);
 const query=h.control('query'),tabs=h.control('tabs');
 query.handlers.compositionstart();
 h.query('类型：SSH');
 assert(tabs.disabled);
 tabs.handlers.click();h.key('Tab',{ctrlKey:true});
 assert.equal(h.control('panes').attributes['aria-pressed'],'true');
 query.handlers.compositionend({data:'SSH'});
 const [button]=h.buttons();
 panes=[{...row,target:{}}];
 await button.handlers.click();
 assert.deepEqual(h.selected,[]);
 assert.match(h.control('status').textContent,/pane changed/);
 const choosing=h.buttons()[0].handlers.click();
 assert(tabs.disabled);tabs.handlers.click();
 assert.equal(h.control('panes').attributes['aria-pressed'],'true');
 release(false);await choosing;
 assert.match(h.control('status').textContent,/pane could not be selected/);
 assert(!tabs.disabled);
});

test('picker filters case-insensitive title and kind words and labels current/unavailable rows safely',()=>{
 const h=setup([descriptor('local','Build Café','local',{current:true}),descriptor('ssh','Production Café','ssh'),descriptor('gone','<script>offline</script>','ssh',{available:false})]);
 h.picker.open();assert(h.control('').open);assert(h.control('query').focused);
 assert.match(h.buttons()[0].attributes['aria-label'],/Local · Current/);assert.match(h.buttons()[2].attributes['aria-label'],/<script>offline<\/script> · SSH · Unavailable/);
 assert.equal(h.buttons()[2].children[0].textContent,'<script>offline</script>');
 assert.equal(h.buttons()[2].children[1].textContent,'SSH');
 assert.equal(h.buttons()[2].children[1].children[0].textContent,'Unavailable');
 assert(h.buttons()[2].disabled);
 h.query('SSH CAFÉ');assert.equal(h.buttons().length,1);assert.match(h.buttons()[0].attributes['aria-label'],/Production/);
 h.query('unknown');assert.equal(h.buttons().length,0);assert.match(h.control('status').textContent,/No matching tabs/);
});
test('picker finds the local shell number and current presentation after a title change',()=>{
 const tab=descriptor('local','~/projects','local',{localNumber:1,presentation:'unified'});
 const h=setup([tab, descriptor('other','~/projects','local',{localNumber:10,presentation:'chat'}),
   descriptor('remote','local shell 1','ssh',{localNumber:1,presentation:'unified'}),
   descriptor('private','Private tab 2','local')]);
 h.picker.open();
 for(const query of ['local shell 1','UNIFIED projects']){
   h.query(query);assert.equal(h.buttons().length,1);
   assert.match(h.buttons()[0].attributes['aria-label'],/projects · Unified · Local/);
 }
 h.query('local shell 2');assert.equal(h.buttons().length,0);
 h.query('');tab.presentation='block';h.picker.refresh();
 assert.match(h.buttons()[0].attributes['aria-label'],/projects · Block · Local/);
});
test('arrows skip unavailable rows, wrap, and Enter activates once while repeat is ignored',async()=>{
 const a=descriptor('a','A','local',{current:true}),b=descriptor('b','B','ssh',{available:false}),c=descriptor('c','C','ssh');
 let release,closedWhenFocused=false;
 const h=setup([a,b,c],()=>new Promise(resolve=>release=resolve),()=>{closedWhenFocused=!h.control('').open;});h.picker.open();
 h.key('ArrowDown');assert.equal(h.buttons()[2].dataset.selected,'true');
 assert.equal(h.control('selection').textContent,'C · SSH');
 h.key('ArrowDown');assert.equal(h.buttons()[0].dataset.selected,'true');
 h.key('ArrowUp');assert.equal(h.buttons()[2].dataset.selected,'true');
 h.key('Enter',{repeat:true});assert.equal(h.selected.length,0);
 h.key('Enter');h.key('Enter');assert.deepEqual(h.selected,[c]);assert(h.control('query').disabled);
 release(true);await tick();assert.equal(h.control('').open,false);assert.equal(closedWhenFocused,true);
 assert.equal(h.control('selection').textContent,'');
});
test('stale clicks cannot select removed, unavailable, replaced or ambiguously duplicated targets',async()=>{
 for(const change of [()=>[],()=>[descriptor('a','replacement')],a=>[{...a,available:false}],a=>[a,a]]){
  const original=descriptor('a','A'),h=setup([original]);h.picker.open();const button=h.buttons()[0];h.rows(change(original));
  await button.handlers.click();assert.equal(h.selected.length,0);assert(h.control('').open);
 }
});
test('a stable opaque target permits recreated descriptors and receives the fresh roster row',async()=>{
 const target={},first=descriptor('a','Old','ssh',{target}),h=setup([first]);h.picker.open();const button=h.buttons()[0];
 const latest={...first,title:'New',current:true};h.rows([latest]);await button.handlers.click();assert.deepEqual(h.selected,[latest]);
 const stale=setup([first]);stale.picker.open();const old=stale.buttons()[0];stale.rows([{...latest,target:{}}]);await old.handlers.click();assert.equal(stale.selected.length,0);
});
test('refresh preserves query/highlight and retires old rendered buttons; Escape retires old dialog identity',async()=>{
 const a=descriptor('a','Build one'),b=descriptor('b','Build two','local',{target:{}}),h=setup([a,b]);h.picker.open();h.query('build');h.key('ArrowDown');
 const old=h.buttons()[0];h.rows([a,{...b,title:'Build renamed'}]);h.picker.refresh();
 assert.equal(h.control('query').value,'build');assert.equal(h.buttons()[1].dataset.selected,'true');
 await old.handlers.click();assert.equal(h.selected.length,0);
 const stale=h.buttons()[1];h.key('Escape');h.picker.open();await stale.handlers.click();assert.equal(h.selected.length,0);
});
test('unchanged refresh keeps a focused result attached and its click selects the fresh descriptor',async()=>{
 const target={},row=descriptor('a','Original','local',{target}),h=setup([row]);h.picker.open();
 const button=h.buttons()[0];button.focus();
 const fresh={...row};h.rows([fresh]);h.picker.refresh();
 assert.equal(h.buttons()[0],button);
 assert.equal(h.focused(),button);
 await button.handlers.click();
 assert.equal(h.selected[0],fresh);
});
test('arrows move focused results without detaching them, and skip unavailable entries',async()=>{
 const a=descriptor('a','A'),b=descriptor('b','B','ssh',{available:false}),c=descriptor('c','C'),h=setup([a,b,c]);h.picker.open();
 const [first,,last]=h.buttons();last.focus();
 h.key('ArrowUp',{target:last});
 assert.equal(h.focused(),first);
 h.key('ArrowUp',{target:first});
 assert.equal(h.focused(),last);
 assert.equal(h.buttons()[2],last);
 assert.equal(last.dataset.selected,'true');
 assert.equal(h.key('Enter',{target:last}).prevented,undefined);
 await last.handlers.click();
 assert.deepEqual(h.selected,[c]);
});

test('Tab from the query reaches only the highlighted result, even after a live update',async()=>{
 const rows=Array.from({length:64},(_,i)=>descriptor(i,'Build '+i,'local',{available:i!==4,current:i===3}));
 const h=setup(rows);h.picker.open();h.query('build');
 const tabStops=()=>h.buttons().filter(b=>b.tabIndex===0&&!b.disabled);
 assert.deepEqual(tabStops(),[h.buttons()[3]]);
 assert(!h.key('Tab').defaultPrevented);
 h.key('End',{ctrlKey:true});
 assert.deepEqual(tabStops(),[h.buttons()[63]]);
 tabStops()[0].focus();
 h.key('ArrowUp',{target:h.focused()});
 assert.equal(h.focused(),h.buttons()[62]);
 assert.deepEqual(tabStops(),[h.focused()]);
 h.rows([...rows].reverse());h.picker.refresh();
 assert.equal(h.focused(),h.buttons()[1]);
 assert.deepEqual(tabStops(),[h.focused()]);
 assert(!h.key('Tab',{target:h.focused(),shiftKey:true}).defaultPrevented);
 h.control('query').focus();
 h.query('is:unavailable');
 assert.deepEqual(tabStops(),[]);
 h.query('title:build 1');
 const button=h.buttons()[3];button.focus();
 assert.deepEqual(tabStops(),[button],'a pointer can still focus any enabled result');
 await button.handlers.click();
 assert.deepEqual(h.selected,[rows[16]]);
});
test('Tab wraps at the picker edges while internal native focus and Ctrl+Tab keep their roles',()=>{
 const row=descriptor(1,'Build');
 for(const scopes of [false,true]){
  const h=setup([row],undefined,undefined,scopes?()=>[row]:undefined);
  h.picker.open();
  const query=h.control('query'),first=scopes?h.control('tabs'):query,close=h.control('close');
  for(const term of ['build','nothing']){
   h.query(term);
   assert(!h.key('Tab').defaultPrevented);
   close.focus();
   assert(h.key('Tab',{target:close}).defaultPrevented);
   assert.equal(h.focused(),first);
   assert(h.key('Tab',{target:first,shiftKey:true}).defaultPrevented);
   assert.equal(h.focused(),close);
   assert(!h.key('Tab',{target:close,shiftKey:true}).defaultPrevented);
   assert(!h.key('Tab',{target:close,isComposing:true}).defaultPrevented);
   assert(!h.key('Tab',{target:close,altKey:true}).defaultPrevented);
   assert(h.key('Unidentified',{target:close,code:'Tab'}).defaultPrevented);
   assert(h.key('ISO_Left_Tab',{target:first}).defaultPrevented);
   assert.equal(h.focused(),close);
   assert.equal(query.value,term);
   assert.deepEqual(h.selected,[]);
  }
  if(scopes){
   assert(h.key('Tab',{target:close,ctrlKey:true}).defaultPrevented);
   assert.equal(h.control('panes').attributes['aria-pressed'],'true');
   assert.equal(h.focused(),query);
  }
 }
});

test('pending activation holds focus in the picker and exposes only Close until retry',async()=>{
 let finish;
 const row=descriptor(1,'Build');
 const h=setup([row],()=>new Promise(done=>finish=done),undefined,()=>[row]);
 const dialog=h.control(''),query=h.control('query'),close=h.control('close');
 h.picker.open();
 h.key('Enter');
 assert(query.disabled);
 assert.equal(h.focused(),dialog);
 assert(h.key('Tab',{target:dialog}).defaultPrevented);
 assert.equal(h.focused(),close);
 for(const shiftKey of [true,false]){
  assert(h.key('Tab',{target:close,shiftKey}).defaultPrevented);
  assert.equal(h.focused(),close);
 }
 assert.deepEqual(h.selected,[row]);
 finish(false);await tick();
 assert.equal(h.focused(),query);
 assert(!query.disabled);
 assert.match(h.control('status').textContent,/could not be selected/);
});

test('opening, filtering and reordering the picker reveal the active keyboard choice',()=>{
 const a=descriptor('a','Dev'),b=descriptor('b','Build','ssh',{current:true});
 const h=setup([a,b]);h.picker.open();
 assert.equal(h.buttons()[1].scrolled.block,'nearest');
 h.query('dev');assert.equal(h.buttons()[0].scrolled.block,'nearest');
 h.query('');h.buttons()[0].focus();h.rows([b,a]);h.picker.refresh();
 assert.equal(h.focused(),h.buttons()[1]);
 assert.equal(h.buttons()[1].scrolled.block,'nearest');
});
test('resizing reveals the selected result without moving query focus or scrolling a busy or closed picker',async()=>{
 const h=setup([descriptor(1,'One'),descriptor(2,'Two')],()=>false);
 h.picker.open();
 const results=h.control('results');
 h.key('End',{ctrlKey:true});
 const last=h.buttons()[1];
 last.scrolled=null;
 results.clientHeight=40;
 results.resize();
 assert.equal(last.scrolled.block,'nearest');
 assert.equal(h.focused(),h.control('query'));
 assert.deepEqual(h.selected,[]);
 h.key('Enter');
 results.resize();
 assert.equal(h.buttons()[1].scrolled,undefined);
 await tick();
 const retry=h.buttons()[1];
 retry.scrolled=null;
 h.control('').open=false; // Native close events are queued.
 results.resize();
 assert.equal(retry.scrolled,null);
 h.control('').handlers.close();
 results.resize();
 assert.deepEqual(h.buttons(),[]);
});
test('Page keys use the visible list height, skip unavailable rows, and stop at the ends',async()=>{
 const rows=Array.from({length:8},(_,i)=>descriptor(i,'Host '+i,'ssh',{available:i!==3&&i!==7}));
 const h=setup(rows);h.picker.open();
 h.control('results').clientHeight=60;
 const buttons=h.buttons();
 // A wrapped title takes two lines. Disabled results still occupy space.
 buttons.forEach((button,i)=>{button.offsetTop=[0,20,60,80,100,120,140,160][i];});
 const choice=()=>buttons.findIndex(button=>button.dataset.selected==='true');
 assert(h.key('PageDown').defaultPrevented);assert.equal(choice(),2);
 assert.equal(h.focused(),h.control('query'));
 h.key('PageDown',{repeat:true});assert.equal(choice(),5);
 h.key('PageDown');h.key('PageDown');assert.equal(choice(),6);
 h.key('PageUp');assert.equal(choice(),4);
 h.control('results').clientHeight=15;
 h.key('PageUp');assert.equal(choice(),2);
 assert.equal(buttons[2].scrolled.block,'nearest');
 h.key('Enter');await tick();assert.deepEqual(h.selected,[rows[2]]);
});
test('Home and End navigate enabled results only while a row has focus and leave query editing intact',()=>{
 const h=setup(Array.from({length:5},(_,i)=>descriptor(i,'Tab '+i,'local',{available:i>0&&i<4})));
 h.picker.open();const buttons=h.buttons();
 for(const key of ['Home','End'])assert(!h.key(key).defaultPrevented);
 for(const extra of [{target:h.control('close')},{ctrlKey:true},{altKey:true},{shiftKey:true},{isComposing:true},{keyCode:229}])
   assert(!h.key('PageDown',extra).defaultPrevented);
 buttons[2].focus();assert(h.key('End',{target:buttons[2]}).defaultPrevented);
 assert.equal(h.focused(),buttons[3]);
 h.key('Home',{target:buttons[3]});assert.equal(h.focused(),buttons[1]);
 h.key('PageUp',{target:buttons[1]});assert.equal(h.focused(),buttons[1]);
 h.query('none');h.key('PageDown');h.key('Enter');assert.deepEqual(h.selected,[]);
});
test('a changed roster restores focus by target, and returns to the query if the target is replaced',async()=>{
 const a=descriptor('a','A'),b=descriptor('b','B','ssh',{target:{}}),h=setup([a,b]);h.picker.open();
 const old=h.buttons()[1];old.focus();h.rows([{...b,title:'Renamed SSH'},a]);h.picker.refresh();
 const current=h.buttons()[0];
 assert.notEqual(current,old);
 assert.equal(h.focused(),current);
 await old.handlers.click();
 assert.equal(h.selected.length,0);
 h.rows([a,{...b,target:{}}]);h.picker.refresh();
 assert.equal(h.focused(),h.control('query'));
 assert.equal(h.buttons()[0].dataset.selected,'true');
});
test('Enter cannot silently switch targets after a live removal or attachment replacement',async()=>{
 const a=descriptor(1,'Build A'),b=descriptor(2,'Build B','ssh',{target:{}});
 for(const rows of [[a],[a,{...b,available:false}],[{...b,target:{}}],[a,{...b,title:'Private',private:true}]]){
  const h=setup([a,b]);h.picker.open();h.query('Build');h.key('ArrowDown');
  h.rows(rows);h.picker.refresh();
  h.query('Build');h.key('Enter');await tick();
  assert.deepEqual(h.selected,[]);
  assert.match(h.control('status').textContent,/choose again/i);
  assert.equal(h.control('selection').textContent,'');
  // Explicitly reselecting the single available target works too.
  h.key('ArrowDown');
  assert.doesNotMatch(h.control('status').textContent,/choose again/i);
  h.key('Enter');await tick();
  assert.deepEqual(h.selected,[rows[0]]);
 }
});

test('lost choice survives an empty roster until focusing a result or committing a new search or scope',async()=>{
 const a=descriptor(1,'First'),b=descriptor(2,'Second','ssh');
 for(const intent of ['focus','search','scope']){
  const h=setup([a,b],undefined,undefined,()=>[a]);
  h.picker.open();h.key('ArrowDown');
  h.rows([]);h.picker.refresh();h.key('ArrowDown');
  h.rows([a]);h.picker.refresh();h.key('Enter');await tick();
  assert.deepEqual(h.selected,[]);
  if(intent==='focus'){h.buttons()[0].focus();h.key('f',{ctrlKey:true,target:h.buttons()[0]});}
  if(intent==='search')h.query('First');
  if(intent==='scope')h.key('Tab',{ctrlKey:true});
  h.key('Enter');await tick();assert.deepEqual(h.selected,[a]);
 }
});

test('a refused switch retries the chosen tab or pane after the entire roster was busy',async()=>{
 const a=descriptor(1,'First','local',{target:{}}),b=descriptor(2,'Second','ssh',{target:{}});
 const current=descriptor(3,'Current','local',{current:true,target:{}});
 for(const [panes,query] of [[false,''],[false,'-is:active'],[true,'-is:active']]){
  let rows=[a,b,current],finish;
  const h=setup(rows,()=>h.selected.length===1?new Promise(resolve=>finish=resolve):true,undefined,()=>rows);
  h.picker.open(panes,query);
  if(panes)h.buttons()[1].handlers.click(); // A pointer click need not focus the button.
  else{if(query)h.key('End',{ctrlKey:true});else h.key('ArrowUp');h.key('Enter');}
  assert.deepEqual(h.selected,[b]);
  rows=rows.map(row=>({...row,available:false}));h.rows(rows);h.picker.refresh();
  assert(h.buttons().every(button=>button.disabled));
  assert.equal(h.buttons()[1].dataset.selected,'true');
  h.key('Enter');h.key('ArrowUp');
  const fresh={...b,title:'Renamed'};
  rows=[a,current,fresh];h.rows(rows);h.picker.refresh();
  finish(false);await tick();
  assert.equal(h.focused(),h.control('query'));
  assert.equal(h.buttons().at(-1).dataset.selected,'true');
  assert.equal(h.buttons().at(-1).scrolled.block,'nearest');
  h.key('Enter');await tick();
  assert.deepEqual(h.selected,[b,fresh]);
 }
});

test('a failed switch never retries a removed, replaced or filtered target on another terminal',async()=>{
 const a=descriptor(1,'Build A'),b=descriptor(2,'Build B','ssh',{target:{}});
 for(const next of [[a],[a,{...b,target:{}}],[a,{...b,available:false}],[a,{...b,title:'Private'}]]){
  let fail;
  const h=setup([a,b],()=>h.selected.length===1?new Promise((resolve,reject)=>fail=reject):true);
  h.picker.open(false,'Build');h.key('ArrowDown');h.key('Enter');
  h.rows([]);h.picker.refresh();h.rows(next);h.picker.refresh();
  fail(Error('Tab is unavailable.'));await tick();
  h.key('Enter');await tick();assert.deepEqual(h.selected,[b]);
  assert.match(h.control('status').textContent,/choose again/i);
  h.key('Home',{ctrlKey:true});h.key('Enter');await tick();
  assert.deepEqual(h.selected,[b,a]);
 }
});

test('a late failure cannot select a previous result over a new search or a reopened picker',async()=>{
 const a=descriptor(1,'First'),b=descriptor(2,'Second');
 for(const reopen of [false,true]){
  let finish;
  const h=setup([a,b],()=>h.selected.length===1?new Promise(resolve=>finish=resolve):true);
  h.picker.open();h.key('ArrowDown');h.key('Enter');
  if(reopen){h.picker.close();h.picker.open(false,'First');}
  else h.query('First');
  finish(false);await tick();
  assert.equal(h.control('query').value,'First');
  if(!reopen){
   h.key('Enter');assert.deepEqual(h.selected,[b],'an uncommitted field change cannot retry the old target');
   h.query('First');
  }
  h.key('Enter');await tick();assert.deepEqual(h.selected,[b,a]);
 }
});

test('async failure stays open, while a late completion cannot close a newly opened picker',async()=>{
 const row=descriptor('a','A'),h=setup([row],()=>false);h.picker.open();await h.buttons()[0].handlers.click();
 assert(h.control('').open);assert.match(h.control('status').textContent,/could not be selected/);
 let release,focused=false;
 const pending=setup([row],()=>new Promise(resolve=>release=resolve),()=>{focused=true;});pending.picker.open();
 const selection=pending.buttons()[0].handlers.click();pending.picker.close();pending.picker.open();
 assert(pending.control('query').disabled);await pending.buttons()[0].handlers.click();assert.equal(pending.selected.length,1);
 release(true);await selection;
 assert(pending.control('').open);assert.equal(pending.control('query').disabled,false);assert.equal(focused,false);
});
test('native button Enter is not intercepted and all-unavailable rosters cannot be selected',async()=>{
 const h=setup([descriptor('a','A','ssh',{available:false,current:true})]);h.picker.open();
 assert.match(h.control('status').textContent,/No tabs are currently available/);
 h.key('ArrowDown');h.key('Enter');assert.equal(h.selected.length,0);
 const event=h.key('Enter',{target:h.control('close')});assert.equal(event.prevented,undefined);
 h.control('close').handlers.click();assert.equal(h.control('').open,false);
});

test('picker Enter and Escape cannot repeat into the terminal after it takes focus',async()=>{
 const h=setup([descriptor('a','A')]);h.picker.open();
 h.key('Enter',{code:'NumpadEnter'});await tick();
 assert.equal(h.control('').open,false);
 assert(h.key('Enter',{code:'NumpadEnter',repeat:true},false).defaultPrevented);
 assert(!h.key('Enter',{code:'Enter',repeat:true},false).defaultPrevented);
 h.release('Enter','NumpadEnter');
 assert(!h.key('Enter',{code:'NumpadEnter',repeat:true},false).defaultPrevented);
 h.picker.open();h.key('Escape',{code:'Escape'});
 assert.equal(h.control('').open,false);
 assert(h.key('Escape',{code:'Escape',repeat:true},false).defaultPrevented);
 h.blur();assert(!h.key('Escape',{code:'Escape',repeat:true},false).defaultPrevented);
});

test('releasing a modifier cannot leak a held picker action into the terminal when GTK resets repeat',async()=>{
 for(const [key,code] of [['Enter','Enter'],['Enter','NumpadEnter'],['Escape','Escape']]){
  const h=setup([descriptor(1,'First')]);
  h.picker.open();
  h.key(key,{code,shiftKey:true});await tick();
  assert(!h.control('').open);
  h.release('Shift','ShiftLeft');
  h.key('Shift',{code:'ShiftLeft',shiftKey:true},false);
  assert(h.key(key,{code,shiftKey:true,repeat:false},false).defaultPrevented);
  h.release('Shift','ShiftLeft');
  assert(h.key(key,{code,repeat:false},false).defaultPrevented);
  assert(h.key(key,{code,repeat:true},false).defaultPrevented);
  h.release(key,code);
  assert(!h.key(key,{code},false).defaultPrevented);
 }
});

test('a held IME Enter cannot choose the fallback selection after the preedit timer finishes',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const h=setup([descriptor(1,'First'),descriptor(2,'Second')]),q=h.control('query');
 h.picker.open();h.key('ArrowDown');
 q.handlers.compositionstart();q.handlers.compositionend({data:''});
 assert(!h.key('Enter',{code:'Enter',shiftKey:true}).defaultPrevented);
 t.mock.timers.tick(240);
 h.release('Shift','ShiftLeft');
 assert(h.key('Enter',{code:'Enter',repeat:false}).defaultPrevented);
 assert(h.key('Enter',{code:'Enter',repeat:true}).defaultPrevented);
 assert.deepEqual(h.selected,[]);
 h.release('Enter','Enter');
 h.key('Enter',{code:'Enter'});await tick();
 assert.equal(h.selected[0].id,2);
});

test('native result and close buttons retain their first Enter and own its repeats',async()=>{
 for(const target of ['result','close']){
   const h=setup([descriptor('a','A')]);h.picker.open();
   const button=target==='result'?h.buttons()[0]:h.control('close');
   assert(!h.key('Enter',{target:button,code:'Enter'}).defaultPrevented);
   await button.handlers.click();assert.equal(h.control('').open,false);
   assert(h.key('Enter',{code:'Enter',repeat:true},false).defaultPrevented);
   assert(!h.key('Enter',{code:'Enter'},false).defaultPrevented);
   assert(!h.key('Enter',{code:'Enter',repeat:true},false).defaultPrevented);
 }
});

test('typed filters and Chinese lists intersect without matching similarly named titles',async()=>{
 const h=setup([
  descriptor('local','SSH deploy','local',{presentation:'unified',current:true,pinned:true,marked:true}),
  descriptor('ssh','Unified deploy','ssh',{presentation:'unified',marked:true}),
  descriptor('docker','Docker deploy','docker',{available:false}),
  descriptor('remote','SSH local','remote',{pinned:true}),
  descriptor('shell','Shell','local',{presentation:'shell'}),
  descriptor('chat','Chat','local',{presentation:'chat'}),
  descriptor('block','Block','local',{presentation:'block'}),
 ]);
 h.picker.open();
 const ids=()=>h.buttons().map(button=>button.dataset.tabId);
 assert.match(h.buttons()[0].attributes['aria-label'],/Current · Pinned · Marked/);
 for(const [query,expected] of [
   ['TYPE:local,SSH deploy -is:current',['ssh']],
   ['类型：本地、ssh　模式：统一，聊天',['local','chat']],
   ['类型：远程、容器 -状态：不可用',['remote']],
   ['is:marked,pinned -类型：远程',['local','ssh']],
   ['状态：置顶 状态:标记',['local']],
   ['type:local -mode:unified,chat 模式：终端,块',['shell','block']],
   ['is:available type:docker',[]],
   ['状态：不可用',['docker']],
   ['type:local type:ssh',[]],
   ['SSH deploy',['local','ssh']],
 ]){
   h.query(query);assert.deepEqual(ids(),expected,query);
 }
 h.query('is:unavailable');h.key('Enter');assert.deepEqual(h.selected,[]);
 h.query('type:docker,remote');h.key('Enter');await tick();
 assert.equal(h.selected[0].id,'remote');
});

test('dir matches only a complete visible local path, preserving case, whitespace and filter-like text',()=>{
 const directory='/work/Client A/type:ssh';
 const h=setup([
   descriptor(1,'Client','local',{directory}),
   descriptor(2,directory,'ssh'),
   descriptor(3,'Client','local',{directory:directory+'/sub'}),
   descriptor(4,'Client','local',{directory:directory.toLowerCase()}),
   descriptor(5,'Private tab 5','local',{target:{directory,presentation:'chat',session:'secret',localNumber:5}}),
 ]);
 h.picker.open();
 for(const query of ['dir:"'+directory+'"','目录：「'+directory+'」 类型:本地','目录：『'+directory+'』']){
   h.query(query);assert.deepEqual(h.buttons().map(button=>button.dataset.tabId),['1'],query);
 }
 h.query('-dir:“'+directory+'”');assert.equal(h.buttons().length,4);
 h.query('"type:ssh" type:ssh');assert.equal(h.buttons().length,1);
 for(const q of ['secret','mode:chat','local shell 5','Private dir:"'+directory+'"']){
   h.query(q);assert.equal(h.buttons().length,0,q);
 }
 h.query('Private');assert.equal(h.buttons()[0].attributes['aria-label'],'Private tab 5 · Local');
});

test('incomplete filters and exclusions retire old choices and never expand the roster',async()=>{
 const h=setup([descriptor('a','type:ssh'),descriptor('b','unknown','ssh')]);
 h.picker.open();
 for(const query of ['type:','type:local,bad','-类型：容器、','-MODE:typo','is:constructor','-状态：当前、、标记',
   '-dir:','-dir:relative','dir:/work”','目录：「/项目 甲','"unclosed','“ ”','"x"y',' '.repeat(512)+'x']){
   h.query('type:ssh');const stale=h.buttons()[0];
   h.query(query);assert.equal(h.buttons().length,0,query);
   assert.match(h.control('status').textContent,/Invalid|absolute|quotes|limited/);
   h.key('Enter');await stale.handlers.click();assert.deepEqual(h.selected,[]);
 }
 h.query('“type:ssh”');h.key('Enter');await tick();assert.equal(h.selected[0].id,'a');
});

test('a live directory, presentation, flag or privacy change invalidates a pending choice',async()=>{
 const original=descriptor(1,'Project','local',{target:{},presentation:'unified',directory:'/dev',marked:true});
 for(const [query,change] of [['dir:/dev',{directory:'/prod'}],['mode:unified',{presentation:'shell'}],
   ['is:marked',{marked:false}],['Project',{title:'Private tab 1',directory:'',presentation:null}]]){
   const h=setup([original]);h.picker.open();h.query(query);
   const button=h.buttons()[0];button.focus();
   h.rows([{...original,...change}]);
   await button.handlers.click();
   assert.deepEqual(h.selected,[]);assert.equal(h.buttons().length,0);
   assert.equal(h.focused(),h.control('query'));assert.match(h.control('status').textContent,/changed/);
 }
 const h=setup([original]);h.picker.open();
 const button=h.buttons()[0];button.focus();h.rows([{...original,pinned:true}]);h.picker.refresh();
 assert.equal(h.focused(),h.buttons()[0]);assert.match(h.buttons()[0].attributes['aria-label'],/Pinned/);
 await button.handlers.click();assert.deepEqual(h.selected,[]);
});

test('IME candidates never switch a tab and a canceled preedit preserves the keyboard choice',async()=>{
 const h=setup([descriptor('a','A'),descriptor('b','B','ssh')]);h.picker.open();
 const input=h.control('query');h.key('ArrowDown');
 input.handlers.compositionstart();h.query('类型：本地');
 assert(h.buttons().every(button=>button.disabled));
 input.value='';input.handlers.compositionend({data:''});
 h.key('Enter');await h.buttons()[0].handlers.click();assert.deepEqual(h.selected,[]);
 input.handlers.keyup({isComposing:false});input.handlers.input();
 assert.equal(h.buttons()[1].dataset.selected,'true');
 input.value='类';input.handlers.input({isComposing:true});h.picker.refresh();
 input.value='';input.handlers.compositionend({data:''});
 input.value='类型：本地';input.handlers.input({isComposing:true});h.key('Enter');
 assert.deepEqual(h.selected,[]);
 input.handlers.compositionend({data:'本地'});
 assert.equal(h.buttons().length,1);
 h.key('Enter');await tick();assert.equal(h.selected[0].id,'a');
});

test('Ctrl+N/P and Ctrl+Home/End navigate available tabs while preserving query focus and editing',async()=>{
 const rows=Array.from({length:7},(_,i)=>descriptor(i,'Tab '+i,'local',{current:i===3,available:i%2===1}));
 const h=setup(rows);h.picker.open();h.query('tab');
 const query=h.control('query'),buttons=h.buttons();
 for(const [key,selected] of [['n',5],['n',1],['p',5],['Home',1],['End',5],['P',3]]){
   assert(h.key(key,{ctrlKey:true}).defaultPrevented);
   assert.equal(h.focused(),query);
   assert.equal(buttons[selected].dataset.selected,'true');
   assert.equal(query.value,'tab');
 }
 for(const extra of [{isComposing:true},{keyCode:229},{shiftKey:true},{altKey:true},{metaKey:true},
   {target:h.control('close')},{getModifierState:name=>name==='AltGraph'}]){
   assert(!h.key('n',{ctrlKey:true,...extra}).defaultPrevented);
 }
 assert(!h.key('Home').defaultPrevented);
 assert(!h.key('End').defaultPrevented);
 buttons[3].focus();
 h.key('p',{ctrlKey:true,target:buttons[3]});
 assert.equal(h.focused(),buttons[1]);
 await buttons[1].handlers.click();
 assert.deepEqual(h.selected,[rows[1]]);
});

test('a refresh before input cannot commit an intermediate query or activate the old selection',async()=>{
 const rows=[descriptor(1,'Build one'),descriptor(2,'Build two','ssh')];
 const h=setup(rows);h.picker.open();h.query('Build');
 const first=h.buttons()[0],field=h.control('query');
 field.value='two';
 h.picker.refresh();
 assert.equal(h.buttons()[0],first);
 assert.equal(h.buttons().length,2);
 h.key('ArrowDown');h.key('Enter');
 await first.handlers.click();
 assert.deepEqual(h.selected,[]);
 field.handlers.input();
 assert.equal(h.buttons().length,1);
 await first.handlers.click();
 assert.deepEqual(h.selected,[]);
 h.key('Enter');await tick();
 assert.deepEqual(h.selected,[rows[1]]);
 assert.equal(field.value,'');assert.equal(h.buttons().length,0);
 assert.equal(h.control('status').textContent,'');
});

test('lost compositionend recovers on blur and an implicit commit does not require keyup',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const rows=[descriptor(1,'本地'),descriptor(2,'远程','ssh')];
 const h=setup(rows);h.picker.open();
 const field=h.control('query');
 field.handlers.compositionstart();
 h.query('yuan');field.handlers.blur();h.query('远程');
 t.mock.timers.tick(179);
 h.control('').handlers.cancel({preventDefault(){}});
 assert(h.control('').open);
 assert(h.buttons().every(button=>button.disabled));
 h.key('Enter');assert.deepEqual(h.selected,[]);
 t.mock.timers.tick(1);
 assert.equal(h.buttons().length,1);assert(!h.buttons()[0].disabled);
 field.value='ben';field.handlers.input({isComposing:true});
 h.picker.refresh();assert(h.buttons()[0].disabled);
 field.value='本地';field.handlers.input({isComposing:false});
 assert(!h.buttons()[0].disabled);
 h.key('Enter');await tick();assert.deepEqual(h.selected,[rows[0]]);
});

test('canceled preedit and duplicate commits preserve button identity and the active result',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const h=setup([descriptor(1,'Build one'),descriptor(2,'Build two')]);
 h.picker.open();h.query('Build');h.key('ArrowDown');
 const button=h.buttons()[1],field=h.control('query');
 field.handlers.compositionstart();h.query('');
 field.handlers.compositionend({data:''});
 field.value='Build';field.handlers.input({isComposing:true});
 t.mock.timers.tick(180);field.handlers.input();
 assert.equal(h.buttons()[1],button);
 assert.equal(button.dataset.selected,'true');
 assert(!button.disabled);
 await button.handlers.click();assert.equal(h.selected[0].id,2);
});

test('canceling preedit rechecks title privacy before re-enabling matching buttons',async()=>{
 const row=descriptor(1,'Client','local',{target:{},directory:'/work/Client'});
 const h=setup([row]);h.picker.open();h.query('Client');
 const old=h.buttons()[0],field=h.control('query');
 field.handlers.compositionstart();h.query('candidate');
 h.rows([{...row,title:'Private tab 1',directory:''}]);
 field.value='Client';field.handlers.compositionend({data:'Client'});
 assert.equal(h.buttons().length,0);
 await old.handlers.click();
 assert.deepEqual(h.selected,[]);
});

test('a late IME timer and a queued native close cannot affect a newly opened picker',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const h=setup([descriptor(1,'Local'),descriptor(2,'Remote','ssh')]);
 h.picker.open();h.query('local');
 const previous=h.buttons()[0],field=h.control('query'),dialog=h.control('');
 field.handlers.compositionstart();field.handlers.blur();
 dialog.open=false;
 h.picker.open();dialog.handlers.close();
 assert.equal(field.value,'');
 assert.equal(h.buttons().length,2);
 h.query('remote');const current=h.buttons()[0];
 t.mock.timers.tick(250);
 assert.equal(h.buttons()[0],current);assert(!current.disabled);
 await previous.handlers.click();assert.deepEqual(h.selected,[]);
 await current.handlers.click();assert.equal(h.selected[0].id,2);
});

test('a closed native dialog cannot switch again or redirect focus when a selection resolves',async()=>{
 let resolve,focused=false;
 const h=setup([descriptor(1,'One')],()=>new Promise(done=>{resolve=done;}),()=>{focused=true;});
 h.picker.open();
 const selection=h.buttons()[0].handlers.click();
 const dialog=h.control('');dialog.open=false;
 resolve(true);await selection;
 assert.equal(focused,false);
 dialog.handlers.close();
 assert.equal(h.buttons().length,0);
 h.picker.open();
 assert(!h.control('query').disabled);
 assert.equal(h.selected.length,1);
});

test('private and active aliases use explicit public flags and never infer from titles or targets',()=>{
 const secret='/work/secret-project';
 const h=setup([
  descriptor(1,'Private tab 1','local',{target:{directory:secret,presentation:'chat',private:false},private:true,paneCount:3,split:true,current:true}),
  descriptor(2,'Private documentation','local',{private:false,paneCount:1,pinned:true}),
  descriptor(3,'Build','ssh',{private:false,paneCount:2,split:true,marked:true}),
 ]);
 h.picker.open();
 for(const [q,expected] of [
  ['is:private',[1]],['状态：私密',[1]],['状态：隐藏标题',[1]],['-is:private',[2,3]],
  ['is:active',[1]],['is:current',[1]],['状态：当前',[1]],['-is:active is:split',[3]],
  ['is:private,pinned',[1,2]],['is:pinned is:marked',[]],['secret-project',[]],
  ['dir:/work/secret-project',[]],['mode:chat',[]],
 ]){
  h.query(q);assert.deepEqual(h.buttons().map(b=>Number(b.dataset.tabId)),expected,q);
 }
 h.query('is:private');
 assert.match(h.buttons()[0].attributes['aria-label'],/Private.*3 panes/);
 assert(!h.buttons()[0].attributes['aria-label'].includes(secret));
});

test('title: searches the displayed title suffix without interpreting filters or reading directories',()=>{
 const h=setup([
  descriptor(1,'Build is:split','local',{paneCount:1}),
  descriptor(2,'Worker','local',{paneCount:2,directory:'/tmp/build is:split'}),
  descriptor(3,'Private tab','local',{paneCount:2,private:true,target:{title:'Build is:split'}}),
 ]);
 h.picker.open();
 for(const [q,ids] of [
  ['TITLE:build is:split',[1]],['窗格数：1 标题： is:split',[1]],
  ['panes:2 title:build is:split',[]],['is:private title:private',[3]],['title:　',[]],
 ]){
  h.query(q);assert.deepEqual(h.buttons().map(b=>Number(b.dataset.tabId)),ids,q);
 }
});

test('pane counts use closed decimal ranges and the whole parent tab in both scopes',()=>{
 const rows=[1,2,3,4,4294967295].map(n=>descriptor(n,'Tab '+n,'local',{paneCount:n,split:n>1}));
 const h=setup(rows,undefined,undefined,()=>rows.map(r=>({...r,id:'pane-'+r.id,maximized:true})));
 h.picker.open();
 for(const [q,expected] of [
  ['panes:2',[2]],['panes:2+',[2,3,4,4294967295]],['窗格数：2-4',[2,3,4]],
  ['-panes:2',[1,3,4,4294967295]],['panes:2+ -panes:4+',[2,3]],
  ['panes:2-4 panes:3+',[3,4]],['panes:3 panes:2',[]],['panes:0002',[2]],
  ['panes:4294967295',[4294967295]],['panes:1-4294967295',[1,2,3,4,4294967295]],
 ]){
  h.query(q);assert.deepEqual(h.buttons().map(b=>Number(b.dataset.tabId)),expected,q);
 }
 h.query('panes:3');h.key('Tab',{ctrlKey:true});
 assert.deepEqual(h.buttons().map(b=>b.dataset.tabId),['pane-3'],'maximized pane retains its full tab count');
});

test('invalid and oversized pane conditions retire every old choice instead of switching a shortened prefix',async()=>{
 const row=descriptor(1,'Split','local',{target:{},paneCount:3,split:true});
 const h=setup([row]);h.picker.open();
 for(const q of ['panes:','-panes:','panes:0','panes:+2','panes:-2','panes:1.0','panes:2-1','panes:2-',
  'panes:２','panes:1e2','panes:4294967296','panes:1-4294967296','panes:2++','panes:2-3-4',
  'panes:18446744073709551615','窗格数：零','panes:2+,3','panes:3'+' '.repeat(505)+'🌙 -panes:3']){
  h.query('panes:3');const stale=h.buttons()[0];h.query(q);
  assert.equal(h.buttons().length,0,q);
  h.key('Enter');await stale.handlers.click();assert.deepEqual(h.selected,[],q);
 }
});

test('live pane counts and explicit private flags invalidate stale filtered buttons',async()=>{
 const initial=descriptor(1,'Private tab','local',{target:{},private:true,paneCount:3});
 for(const [query,change] of [['panes:3',{paneCount:2}],['is:private',{private:false}],['-is:private',{private:true}]]){
  const row=query==='-is:private'?{...initial,private:false}:initial;
  const h=setup([row]);h.picker.open();h.query(query);const stale=h.buttons()[0];
  h.rows([{...row,...change}]);await stale.handlers.click();
  assert.deepEqual(h.selected,[]);assert.equal(h.buttons().length,0);
 }
 const h=setup([initial]);h.picker.open();const old=h.buttons()[0];old.focus();
 h.rows([{...initial,paneCount:4}]);h.picker.refresh();
 assert.match(h.buttons()[0].attributes['aria-label'],/4 panes/);
 assert.equal(h.focused(),h.buttons()[0]);await old.handlers.click();assert.deepEqual(h.selected,[]);
});

test('blur blocks old pointer and keyboard activation, and late switches cannot steal focus',async()=>{
 const h=setup([descriptor(1,'Local','local',{paneCount:1})]);h.picker.open();
 const old=h.buttons()[0];h.blur();
 assert(old.disabled);h.key('Enter');await old.handlers.click();assert.deepEqual(h.selected,[]);
 h.focusWindow();assert(!h.buttons()[0].disabled);h.key('Enter');await tick();assert.equal(h.selected.length,1);
 let resolve,returned=false;
 const pending=setup([descriptor(2,'Remote','ssh',{paneCount:2})],()=>new Promise(done=>resolve=done),()=>returned=true);
 pending.picker.open();pending.key('Enter');pending.blur();resolve(true);await tick();
 assert.equal(returned,false,'a completed asynchronous switch does not restore focus to a blurred terminal');
 assert.equal(pending.control('').open,false);
});

test('held navigation and editing stop repeating when the picker returns to the PTY',()=>{
 for(const key of ['ArrowDown','PageUp','Tab','Delete',' ']){
  const h=setup([descriptor(1,'First'),descriptor(2,'Second')]),code=key===' '?'Space':key;
  h.picker.open();
  const query=h.control('query'),target={};
  h.control('').contains=node=>node===query||h.buttons().includes(node);
  h.key(key,{code});
  if(key==='ArrowDown')assert.equal(h.buttons()[1].dataset.selected,'true');
  h.key(key,{code,repeat:true});
  if(key==='ArrowDown')assert.equal(h.buttons()[0].dataset.selected,'true');
  h.key('Escape',{code:'Escape'});h.release('Escape','Escape');
  assert(h.key(key,{code,repeat:true,target},false).defaultPrevented);
  h.release(key,code);
  assert(!h.key(key,{code,target},false).defaultPrevented);
 }
});

test('Enter cannot repeat out of an empty result or a pending switch closed with its button',async()=>{
 for(const code of ['Enter','NumpadEnter']){
  const empty=setup([descriptor(1,'First')]);
  empty.picker.open();empty.query('missing');
  assert(empty.key('Enter',{code}).defaultPrevented);
  empty.key('Escape',{code:'Escape'});
  assert(empty.key('Enter',{code,repeat:true,target:{}},false).defaultPrevented);
  assert.deepEqual(empty.selected,[]);
  let finish;
  const busy=setup([descriptor(1,'First')],()=>new Promise(resolve=>finish=resolve));
  busy.picker.open();const pending=busy.buttons()[0].handlers.click();
  const close=busy.control('close');
  assert(!busy.key('Enter',{code,target:close}).defaultPrevented);
  close.handlers.click();finish(true);await pending;
  assert(busy.key('Enter',{code,repeat:true,target:{}},false).defaultPrevented);
  busy.release('Enter',code);
  assert(!busy.key('Enter',{code,target:{}},false).defaultPrevented);
 }
});

test('IME Process owns a physical Enter even when GTK omits keyCode 229',async()=>{
 const h=setup([descriptor(1,'First')]),code='NumpadEnter';
 h.picker.open();
 assert(!h.key('Process',{code,shiftKey:true}).defaultPrevented);
 h.release('Shift','ShiftLeft');
 assert(h.key('Enter',{code,repeat:false}).defaultPrevented);
 assert.deepEqual(h.selected,[]);
 h.release('Enter',code);
 h.key('Enter',{code});await tick();
 assert.equal(h.selected.length,1);
});

test('Ctrl+N/P repeat inside the picker without typing when Ctrl comes up first',()=>{
 const rows=Array.from({length:7},(_,i)=>descriptor(i,'Tab '+i,'local',{current:i===3}));
 for(const [key,step] of [['n',1],['p',-1]]){
  const h=setup(rows);h.picker.open();h.query('Tab');
  const query=h.control('query'),dialog=h.control(''),code='Key'+key.toUpperCase();
  dialog.contains=target=>target===query||h.buttons().includes(target);
  const repeat={ctrlKey:true,code,repeat:true};
  h.key(key,{ctrlKey:true,code});h.key(key,repeat);
  const choice=h.buttons()[3+2*step];
  assert.equal(choice.dataset.selected,'true');
  assert(h.key(key,{...repeat,target:{}},false).defaultPrevented,'repeats cannot follow focus to another tool');
  h.release('Control','ControlLeft');
  assert(h.key(key,{code,repeat:false}).defaultPrevented);
  h.key(key,{ctrlKey:true,code,repeat:false});
  assert.equal(choice.dataset.selected,'true');
  h.release(key,code);
  assert(!h.key(key,{code}).defaultPrevented);
 }
});

test('Ctrl+F, scope and result edges keep held keys away from native query editing',()=>{
 const rows=[descriptor(1,'Tab'),descriptor(2,'Tab 2')];
 for(const [key,code] of [['f','KeyF'],['Tab','Tab'],['Home','Home'],['End','End']]){
  const h=setup(rows,undefined,undefined,()=>rows);
  h.picker.open();h.query('Tab');
  assert(h.key(key,{code,ctrlKey:true}).defaultPrevented);
  h.release('Control','ControlLeft');
  assert(h.key(key,{code,repeat:false}).defaultPrevented);
  assert(h.key(key,{code,repeat:true}).defaultPrevented);
  h.release(key,code);
  assert(!h.key(key,{code}).defaultPrevented);
  assert.equal(h.focused(),h.control('query'));
  if(key==='f')assert.deepEqual(h.focused().selection,[0,3]);
  if(key==='Tab')assert.equal(h.control('panes').attributes['aria-pressed'],'true');
 }
});

test('live title changes preserve a manually scrolled row until keyboard navigation resumes',()=>{
 const rows=Array.from({length:12},(_,i)=>descriptor(i,'Host '+i,'ssh',{current:i===11}));
 const h=setup(rows);h.picker.open();
 const list=h.control('results');
 list.scrollTop=65;
 h.measure(node=>{
   if(node===list)return {top:100,bottom:160,height:60};
   const top=100+h.buttons().indexOf(node)*20-list.scrollTop;
   return {top,bottom:top+20,height:20};
 });
 rows[1].title='Host renamed';h.picker.refresh();
 assert.equal(list.scrollTop,65);
 assert.equal(h.buttons().at(-1).scrolled,undefined);
 h.rows([descriptor(99,'Added'),...rows]);h.picker.refresh();
 assert.equal(list.scrollTop,85,'the partly visible first row retains its offset');
 assert.equal(h.buttons().at(-1).dataset.selected,'true');
 h.key('ArrowUp');
 assert.equal(h.buttons().at(-2).scrolled.block,'nearest');
 assert.equal(h.focused(),h.control('query'));
});

test('label ellipsis keeps duplicate numbering visible and retires public tooltips with private titles',()=>{
 const name='部署'.repeat(90),title=name+' · 2',directory='/project';
 const row=descriptor(2,title,'local',{directory,target:{}});
 const h=setup([row]);h.picker.open();
 const result=h.buttons()[0],label=result.children[0];
 assert.equal(result.title,directory);
 assert.equal(label.title,title+'\n'+directory);
 assert.equal(label.children[0].children[0].textContent,name);
 assert.equal(label.children[0].children[1],' · 2');
 assert(result.attributes['aria-label'].includes(title));
 h.query('title: · 2');
 h.rows([{...row,title:'Private tab 2',directory:'',private:true}]);h.picker.refresh();
 assert.equal(h.buttons().length,0);
 h.query('');
 assert(!h.buttons()[0].children[0].title);
 assert(!h.buttons()[0].title);
});

test('live picker updates do not require a full-window backdrop blur',()=>{
 const css=readFileSync(new URL('../web/style.css',import.meta.url),'utf8');
 const rule=css.match(/#terminal-tab-picker::backdrop\b[^{]*\{([^}]+)\}/)?.[1]??'';
 assert.match(rule,/\bbackdrop-filter:\s*none\b/);
});
