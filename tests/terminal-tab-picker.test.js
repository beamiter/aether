import test from 'node:test';
import assert from 'node:assert/strict';
import {installTerminalTabPicker} from '../web/terminal-tab-picker.js';
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const descriptor=(id,title,kind='local',extra={})=>({id,title,kind,current:false,available:true,...extra});
function setup(initial,selectTab,onSelected){
 let rows=initial;const nodes=new Map(),selected=[];
 const element=()=>({value:'',open:false,disabled:false,dataset:{},children:[],handlers:{},attributes:{},
  addEventListener(name,fn){this.handlers[name]=fn;},setAttribute(name,value){this.attributes[name]=value;},
  append(child){this.children.push(child);},replaceChildren(){
    if(this.children.some(item=>item.children.includes(document.activeElement)))document.activeElement=null;
    this.children=[];
  },showModal(){this.open=true;},
  close(){this.open=false;this.handlers.close?.();},focus(){this.focused=true;document.activeElement=this;this.handlers.focus?.();},
  scrollIntoView(options){this.scrolled=options;},
 });
 const document={...element(),defaultView:element(),createElement:element,querySelector(selector){if(!nodes.has(selector))nodes.set(selector,element());return nodes.get(selector);}};
 const control=name=>document.querySelector(`#terminal-tab-picker${name?'-'+name:''}`);
 const picker=installTerminalTabPicker(document,{listTabs:()=>rows,onSelected,selectTab:async row=>{selected.push(row);return selectTab?.(row);}});
 const buttons=()=>control('results').children.map(item=>item.children[0]);
 return {picker,selected,control,buttons,focused:()=>document.activeElement,rows(next){rows=next;},query(value){control('query').value=value;control('query').handlers.input();},
  key(key,extra={},inPicker=true){
    const event={key,target:control('query'),preventDefault(){this.prevented=this.defaultPrevented=true;},...extra};
    document.handlers.keydown(event);
    if(inPicker)control('').handlers.keydown(event);
    return event;
  },
  release(key,code){document.handlers.keyup({key,code});},blur(){document.defaultView.handlers.blur();}};
}

test('picker filters case-insensitive title and kind words and labels current/unavailable rows safely',()=>{
 const h=setup([descriptor('local','Build Café','local',{current:true}),descriptor('ssh','Production Café','ssh'),descriptor('gone','<script>offline</script>','ssh',{available:false})]);
 h.picker.open();assert(h.control('').open);assert(h.control('query').focused);
 assert.match(h.buttons()[0].textContent,/Local · Current/);assert.match(h.buttons()[2].textContent,/<script>offline<\/script> · SSH · Unavailable/);
 assert(h.buttons()[2].disabled);
 h.query('SSH CAFÉ');assert.equal(h.buttons().length,1);assert.match(h.buttons()[0].textContent,/Production/);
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
   assert.match(h.buttons()[0].textContent,/projects · Unified · Local/);
 }
 h.query('local shell 2');assert.equal(h.buttons().length,0);
 h.query('');tab.presentation='block';h.picker.refresh();
 assert.match(h.buttons()[0].textContent,/projects · Block · Local/);
});
test('arrows skip unavailable rows, wrap, and Enter activates once while repeat is ignored',async()=>{
 const a=descriptor('a','A','local',{current:true}),b=descriptor('b','B','ssh',{available:false}),c=descriptor('c','C','ssh');
 let release,closedWhenFocused=false;
 const h=setup([a,b,c],()=>new Promise(resolve=>release=resolve),()=>{closedWhenFocused=!h.control('').open;});h.picker.open();
 h.key('ArrowDown');assert.equal(h.buttons()[2].dataset.selected,'true');
 h.key('ArrowDown');assert.equal(h.buttons()[0].dataset.selected,'true');
 h.key('ArrowUp');assert.equal(h.buttons()[2].dataset.selected,'true');
 h.key('Enter',{repeat:true});assert.equal(h.selected.length,0);
 h.key('Enter');h.key('Enter');assert.deepEqual(h.selected,[c]);assert(h.control('query').disabled);
 release(true);await tick();assert.equal(h.control('').open,false);assert.equal(closedWhenFocused,true);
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
test('opening, filtering and reordering the picker reveal the active keyboard choice',()=>{
 const a=descriptor('a','Dev'),b=descriptor('b','Build','ssh',{current:true});
 const h=setup([a,b]);h.picker.open();
 assert.equal(h.buttons()[1].scrolled.block,'nearest');
 h.query('dev');assert.equal(h.buttons()[0].scrolled.block,'nearest');
 h.query('');h.buttons()[0].focus();h.rows([b,a]);h.picker.refresh();
 assert.equal(h.focused(),h.buttons()[1]);
 assert.equal(h.buttons()[1].scrolled.block,'nearest');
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
