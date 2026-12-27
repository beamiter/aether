import test from 'node:test';
import assert from 'node:assert/strict';
import {installWorkspaceBlockSearch,workspaceResults} from '../web/workspace-block-search.js';
import {openBlockHit} from '../web/command-block-search.js';

const panes=[{session:'a',epoch:9,label:'First'},{session:'b',epoch:12,label:'Second'}];
const hit=(index=0)=>({target:{session:panes[index].session,epoch:panes[index].epoch},record:{sequence:'1',revision:'a'.repeat(64)},
  surface:'output',before:'🧪文 ',after:' 😃',label:'printf',text:'ok',start:4,end:6,bookmarked:false,exit:0,durationMs:151});
const reply=(hits=[hit(),hit(1)])=>({hits,scannedPanes:2,scanLimited:false,capped:false,unavailableOutputs:0});
const tick=()=>new Promise(resolve=>setImmediate(resolve));

test('workspace results bind a revision to an explicitly requested session, epoch and UTF-16 range',()=>{
  assert.deepEqual(workspaceResults(reply(),panes).map(row=>[row.pane.label,row.elapsed]),[['First','151 ms'],['Second','151 ms']]);
  assert.throws(()=>workspaceResults(reply([hit(),hit()]),panes));
  assert.throws(()=>workspaceResults({...reply(),scannedPanes:1,scanLimited:true},panes));
  assert.throws(()=>workspaceResults({...reply(),scannedPanes:3},panes));
  for(const patch of [{target:{session:'a',epoch:12}},{exit:NaN},{durationMs:-1},{before:'x'.repeat(89)},
    {after:'x'.repeat(145)},{text:'nope'},{start:4,end:7},{surface:'clipboard'},{label:1},{record:{sequence:'0',revision:'a'.repeat(64)}}]){
    assert.throws(()=>workspaceResults(reply([{...hit(),...patch}]),panes));
  }
});

test('opening a workspace hit never selects a changed projection or splits a surrogate pair',()=>{
  const calls=[];
  const textarea={value:'🧪文 ok 😃',focus(){calls.push('focus');},setSelectionRange(a,b){calls.push([a,b]);},scrollIntoView(){calls.push('scroll');}};
  const card={open:false,querySelector:()=>textarea};
  assert.equal(openBlockHit({},card,{...hit(),text:'ab'}),null);
  assert.equal(openBlockHit({},card,{...hit(),start:1,end:2,text:textarea.value[1]}),null);
  assert.equal(card.open,false);
  assert.deepEqual(calls,[]);
  assert.equal(openBlockHit({},card,hit()),textarea);
  assert.deepEqual(calls,['focus',[4,6],'scroll']);
});

function harness({ResizeObserver}={}){
  const nodes=new Map(),scans=[],jumps=[],reports=[];
  let visible=panes;
  function node(tag){
    return {tag,events:{},attributes:{},dataset:{},children:[],value:'',open:false,
      setAttribute(key,value){this.attributes[key]=value;},getAttribute(key){return this.attributes[key];},
      removeAttribute(key){delete this.attributes[key];},addEventListener(key,fn){this.events[key]=fn;},
      append(...children){this.children.push(...children);},replaceChildren(...children){this.children=children;},
      focus(){},scrollIntoView(){},showModal(){this.open=true;},close(){this.open=false;this.events.close();},
      click(){this.events.click();}};
  }
  const document={...node(),defaultView:{...node(),ResizeObserver},createElement:node,querySelector(id){if(!nodes.has(id))nodes.set(id,node());return nodes.get(id);}};
  const control=name=>document.querySelector('#workspace-block-'+name);
  const search=installWorkspaceBlockSearch(document,{getPanes:()=>visible,
    scan:(targets,query,settings)=>new Promise((resolve,reject)=>scans.push({targets,query,settings,resolve,reject})),
    activate:(pane,hit,current)=>jumps.push({pane,hit,current}),report:message=>reports.push(message)});
  function key(key,extra={}){
    const event={key,target:control('query'),preventDefault(){this.defaultPrevented=true;},...extra};
    control('search').events.keydown(event);
    return event;
  }
  return {control,search,scans,jumps,reports,key,document,change:next=>{visible=next;}};
}

test('long workspace previews keep literal RTL context separate from the exact Unicode match',async()=>{
  const h=harness(),before='日志 <b> עברית\u202e 🧪 ',text='🧪'.repeat(121),after=' </b> & "🧪"';
  const result={...hit(),before,after,text,start:before.length,end:before.length+text.length};
  h.search.open('🧪+');
  h.scans[0].resolve(reply([result]));await tick();
  const row=h.control('results').children[0];
  const [prefix,mark,suffix]=row.children.at(-1).children;
  assert.equal(prefix.children[0].tag,'bdi');
  assert.equal(prefix.children[0].textContent,'日志 <b> עברית  🧪 ');
  assert.equal(mark.tag,'mark');
  assert.equal(mark.textContent,'🧪'.repeat(120)+'…');
  assert.equal(suffix.textContent,after);
  h.key('Enter');await tick();
  assert.equal(h.jumps[0].hit.text,text);
  assert.equal(h.jumps[0].hit.start,before.length);
  assert.equal(h.jumps[0].hit.end,before.length+text.length);
});

test('workspace reflow keeps the active hit visible and cannot reveal retired results',async()=>{
  let resize;
  const h=harness({ResizeObserver:class{
    constructor(callback){resize=callback;}
    observe(target){this.target=target;}
  }});
  const list=h.control('results'),scrolls=[];
  h.search.open('ok');
  h.scans[0].resolve(reply());await tick();
  const second=list.children[1],mark=second.children.at(-1).children[1];
  second.scrollIntoView=()=>scrolls.push('row');
  mark.scrollIntoView=()=>scrolls.push('mark');
  list.clientHeight=120;second.offsetHeight=90;
  h.key('ArrowDown');
  resize();
  list.clientHeight=60;
  resize();
  assert.deepEqual(scrolls,['row','row','mark']);
  assert.equal(h.control('query').getAttribute('aria-activedescendant'),second.id);
  assert.equal(h.scans.length,1);
  h.key('Escape');resize();
  assert.equal(scrolls.length,3);
});

test('search coalesces rapid changes, discards late results, handles errors and never activates retired nodes',async()=>{
  const h=harness(),list=h.control('results');
  h.search.open('ok');
  assert.deepEqual(h.scans[0].targets,panes.map(({session,epoch})=>({session,epoch})));
  h.control('failed').click();h.control('regex').click();
  assert.equal(h.scans.length,1);
  h.scans[0].resolve(reply());await tick();
  assert.equal(list.children.length,0);
  assert.equal(h.scans.length,2);
  assert.equal(h.scans[1].settings.failed,true);
  assert.equal(h.scans[1].settings.regex,true);
  h.scans[1].reject(Error('Invalid regular expression'));await tick();
  assert.match(h.control('status').textContent,/Invalid regular expression/);
  h.key('F5');h.scans[2].resolve(reply());await tick();
  const old=list.children[0];
  assert.equal(old.getAttribute('aria-selected'),'true');
  h.key('Escape');
  assert.equal(h.control('query').value,'');
  assert.equal(list.children.length,0);
  old.click();await tick();
  assert.equal(h.jumps.length,0);
});

test('workspace Enter is explicit, IME-safe and guarded against repeats after switching panes',async()=>{
  const h=harness();
  h.search.open('ok');
  h.scans[0].resolve(reply());await tick();
  h.key('ArrowDown');h.key('Enter',{isComposing:true});h.key('Enter',{repeat:true});
  assert.equal(h.jumps.length,0);
  assert.ok(h.key('Enter').defaultPrevented);
  await tick();
  assert.equal(h.jumps.length,1);
  assert.equal(h.jumps[0].pane,panes[1]);
  assert.ok(h.jumps[0].current());
  const event={key:'Enter',repeat:true,preventDefault(){this.prevented=true;}};
  h.document.events.keydown(event);
  assert.ok(event.prevented);
  h.document.events.keyup(event);
  event.prevented=false;h.document.events.keydown(event);assert.equal(event.prevented,false);
  h.change([panes[0]]);
  assert.equal(h.jumps[0].current(),false);
});

test('workspace composition blocks stale results, option scans and Enter until text is committed',async()=>{
  const h=harness(),query=h.control('query'),list=h.control('results');
  h.search.open('ok');
  h.scans[0].resolve(reply());await tick();
  const old=list.children[0];
  query.events.compositionstart?.();
  assert.equal(list.children.length,0);
  old.click();
  query.value='zhong';query.events.input({isComposing:true});
  h.control('failed').click();
  h.document.events['aether-tab-privacy-changed']();
  h.key('F5');h.key('Enter');
  assert.equal(h.scans.length,1);
  assert.equal(h.jumps.length,0);
  query.value='中文';
  query.events.input({isComposing:false});
  query.events.compositionend();
  query.events.input({isComposing:false});
  await new Promise(resolve=>setTimeout(resolve,140));
  assert.deepEqual(h.scans.map(item=>item.query),['ok','中文']);
  assert.equal(h.scans[1].settings.failed,true);
  query.events.compositionstart?.();
  h.scans[1].resolve(reply());await tick();
  assert.equal(list.children.length,0);
  h.control('close').click();
  h.search.open('new');
  query.events.compositionend();
  assert.equal(h.scans[2].query,'new');
  h.scans[2].resolve(reply());await tick();
  assert.equal(list.children.length,2);
});

test('changed privacy and replaced sessions clear results even with pending native work',async()=>{
  const h=harness();
  h.search.open('private');
  h.change([panes[1]]);
  h.scans[0].resolve(reply());await tick();
  assert.equal(h.control('results').children.length,0);
  h.document.events['aether-tab-privacy-changed']();
  assert.deepEqual(h.scans[1].targets,[{session:'b',epoch:12}]);
  h.scans[1].resolve({...reply([hit(1)]),scannedPanes:1});await tick();
  assert.equal(h.control('results').children.length,1);
  h.change([]);
  h.key('Enter');await tick();
  assert.equal(h.jumps.length,0);
  assert.equal(h.control('results').children.length,0);
  assert.equal(h.search.available(),false);
});

function selectPane(h,value){
  const picker=h.control('pane');
  picker.value=value;picker.events.change();
}
const onePane=index=>({...reply([hit(index)]),scannedPanes:1});

test('scoping a workspace scan targets one live PTY before applying the result cap',async()=>{
  const h=harness(),picker=h.control('pane');
  h.search.open('ok');
  assert.deepEqual(picker.children.map(o=>[o.value,o.textContent]),[['','All panes'],['1','1 · First'],['2','2 · Second']]);
  h.scans[0].resolve({...reply(),capped:true});await tick();
  const stale=h.control('results').children[0];
  selectPane(h,'2');
  stale.click();
  assert.deepEqual(h.scans[1].targets,[hit(1).target]);
  assert.equal(h.scans[1].query,'ok');
  assert.equal(h.control('results').children.length,0);
  h.scans[1].resolve(onePane(1));await tick();
  assert.match(h.control('status').textContent,/1 command in 1 pane/);
  assert.doesNotMatch(h.control('status').textContent,/limit/);
  assert.deepEqual(h.jumps,[]);
  h.key('Enter');await tick();
  assert.equal(h.jumps[0].pane,panes[1]);
  assert.equal(picker.children.length,0);
  h.search.open('next');
  assert.equal(picker.value,'');
  assert.equal(h.scans[2].targets.length,2);
});

test('pane selection follows session and epoch across duplicate names, renames and reordering',async()=>{
  const h=harness(),picker=h.control('pane');
  h.change(panes.map(pane=>({...pane,label:'Build'})));
  h.search.open();
  selectPane(h,'2');
  h.scans[0].resolve(reply());await tick();
  assert.deepEqual(h.scans[1].targets,[hit(1).target]);
  h.change([{...panes[1],label:'New\u202etitle'},panes[0]]);
  h.scans[1].resolve(onePane(1));await tick();
  assert.equal(h.control('results').children.length,0);
  assert.equal(picker.value,'1');
  assert.equal(picker.children[1].textContent,'1 · New title');
  h.key('F5');
  assert.deepEqual(h.scans[2].targets,[hit(1).target]);
  h.scans[2].resolve(onePane(0));await tick();
  assert.match(h.control('status').textContent,/Invalid workspace/);
  assert.equal(h.control('results').children.length,0);
});

test('replacing a queued target never sends its query or falls back to another pane',async()=>{
  const h=harness(),picker=h.control('pane');
  h.search.open('private');
  selectPane(h,'2');
  h.change([panes[0],{...panes[1],epoch:99}]);
  h.scans[0].resolve(reply());await tick();
  assert.equal(h.scans.length,1);
  assert.equal(picker.value,'missing');
  assert.match(h.control('status').textContent,/unavailable/);
  assert.equal(h.control('results').getAttribute('aria-busy'),'false');
  h.key('F5');h.key('Enter');h.control('failed').click();
  assert.equal(h.scans.length,1);
  selectPane(h,'1');
  assert.equal(picker.children.length,3);
  assert.deepEqual(h.scans[1].targets,[hit().target]);
  assert.ok(h.scans[1].settings.failed);
  h.scans[1].resolve(onePane(0));await tick();
  selectPane(h,'');
  assert.equal(h.scans[2].targets.length,2);
});

test('a privacy change removes pane labels even during preedit and requires an explicit new selection',async()=>{
  const h=harness(),query=h.control('query'),picker=h.control('pane');
  h.search.open();
  h.scans[0].resolve(reply());await tick();
  selectPane(h,'2');
  query.events.compositionstart();
  h.change([panes[0]]);
  h.document.events['aether-tab-privacy-changed']();
  assert.equal(picker.value,'missing');
  assert.ok(picker.children.every(o=>!o.textContent.includes('Second')));
  h.scans[1].resolve(onePane(1));await tick();
  query.value='新';
  query.events.compositionend();
  assert.equal(h.control('results').children.length,0);
  h.change(panes);
  h.key('F5');
  assert.equal(h.scans.length,2);
  selectPane(h,'');
  assert.equal(h.scans[2].query,'新');
  assert.equal(h.scans[2].targets.length,2);
});

test('a failed read of a retired pane also removes its title and retires the target',async()=>{
  const h=harness(),picker=h.control('pane');
  h.search.open();
  h.scans[0].resolve(reply());await tick();
  selectPane(h,'2');
  h.change([panes[0]]);
  h.scans[1].reject(Error('Old label: Second'));await tick();
  assert.equal(picker.value,'missing');
  assert.ok(picker.children.every(o=>!o.textContent.includes('Second')));
  assert.match(h.control('status').textContent,/Pane unavailable/);
  h.key('F5');
  assert.equal(h.scans.length,2);
});
