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
      removeChild(item){
        const at=this.children.indexOf(item);assert.notEqual(at,-1);
        this.children.splice(at,1);
      },
      insertBefore(item,next){
        const at=next===null?this.children.length:this.children.indexOf(next);
        assert.notEqual(at,-1);this.children.splice(at,0,item);
      },
      focus(){document.activeElement=this;},select(){this.selection=[0,this.value.length];},
      scrollIntoView(){},showModal(){this.open=true;},close(){this.open=false;this.events.close();},
      click(){this.events.click();}};
  }
  const document={...node(),defaultView:{...node(),ResizeObserver},createElement:node,querySelector(id){if(!nodes.has(id))nodes.set(id,node());return nodes.get(id);}};
  const control=name=>document.querySelector('#workspace-block-'+name);
  const search=installWorkspaceBlockSearch(document,{getPanes:()=>visible,
    scan:(targets,query,settings)=>new Promise((resolve,reject)=>scans.push({targets,query,settings,resolve,reject})),
    activate:(pane,hit,current)=>jumps.push({pane,hit,current}),report:message=>reports.push(message)});
  function key(key,extra={}){
    const event={key,target:control('query'),preventDefault(){this.defaultPrevented=true;},...extra};
    document.events.keydown(event);
    control('search').events.keydown(event);
    return event;
  }
  return {control,search,scans,jumps,reports,key,document,change:next=>{visible=next;}};
}

test('a workspace scan stopped in its first pane offers F5 instead of a negative result',async()=>{
  const h=harness(),status=h.control('status');
  h.search.open('ok');
  h.scans[0].resolve({...reply([]),scannedPanes:1,scanLimited:true});await tick();
  assert.match(status.textContent,/incomplete.*1 pane.*Scan limit.*F5/i);
  assert.doesNotMatch(status.textContent,/No matching commands/);
  h.key('Enter');await tick();
  assert.deepEqual(h.jumps,[]);
  h.key('F5');
  assert.equal(h.scans[1].query,'ok');
  h.scans[1].resolve(reply([]));await tick();
  assert.equal(status.textContent,'No matching commands across 2 panes.');
});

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

const numbered=(pane,sequence)=>({...hit(),target:{session:pane.session,epoch:pane.epoch},
  record:{sequence:String(sequence),revision:'b'.repeat(64)}});
const selected=h=>h.control('results').children.findIndex(row=>row.getAttribute('aria-selected')==='true');

function refine(h,value){
  const field=h.control('filter');
  field.value=value;field.events.input();
  return h.control('results').children.map(row=>row.children[0].children[1].textContent);
}

test('navigation starts a debounced workspace scan immediately and chooses once from its actual results',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const h=harness(),query=h.control('query'),list=h.control('results');
  const hits=panes.flatMap(pane=>[3,2,1].map(n=>numbered(pane,n)));
  h.search.open();
  h.scans[0].resolve(reply());await tick();
  query.value='needle';query.events.input();
  assert.equal(h.scans.length,1);
  for(const key of ['ArrowDown','ArrowDown','ArrowDown'])assert.ok(h.key(key).defaultPrevented);
  assert.equal(h.scans.length,2);
  assert.equal(h.scans[1].query,'needle');
  assert.equal(list.children.length,0);
  t.mock.timers.tick(150);
  h.scans[1].resolve(reply(hits));await tick();
  assert.equal(selected(h),3);
  assert.equal(h.control('pane-position').textContent,'2 / 2');
  assert.equal(h.document.activeElement,query);
  assert.equal(query.getAttribute('aria-activedescendant'),'workspace-match-3');
  assert.equal(h.scans.length,2);
  assert.equal(h.jumps.length,0);
  h.key('F5');
  h.key('n',{ctrlKey:true});
  h.scans[2].resolve(reply([numbered(panes[0],4),...hits]));await tick();
  assert.equal(selected(h),5,'move from the retained revision after newer records arrive');
  h.key('Enter');await tick();
  assert.equal(h.jumps[0].pane,panes[1]);
  assert.equal(h.jumps[0].hit.record.sequence,'2');
});

test('queued workspace navigation uses the committed filter, rendered page height and matching pane groups',async()=>{
  const h=harness(),field=h.control('filter'),list=h.control('results');
  const create=h.document.createElement,offsets=[0,45,105,320,380,445];
  h.document.createElement=tag=>{
    const node=create(tag);
    if(tag==='li')node.offsetTop=offsets.shift();
    return node;
  };
  list.clientHeight=120;
  const hits=panes.flatMap(pane=>[3,2,1].map(n=>numbered(pane,n)));
  h.search.open();
  h.key('l',{ctrlKey:true});
  refine(h,'exit:0');
  h.key('ArrowDown',{ctrlKey:true,target:field});
  h.key('PageDown',{target:field});
  h.scans[0].resolve(reply([{...numbered(panes[0],4),exit:1},...hits]));await tick();
  assert.equal(selected(h),4);
  assert.equal(h.document.activeElement,field);
  assert.equal(h.control('pane-position').textContent,'2 / 2');
  assert.equal(h.scans.length,1);
  assert.equal(h.jumps.length,0);
});

test('an edit, Enter, IME session, blur or field change retires pending workspace movement',async()=>{
  for(const cancel of [
    h=>h.key('Enter'),
    h=>h.key('l',{ctrlKey:true}),
    h=>h.control('search').events.focusout(),
    h=>h.document.defaultView.events.blur(),
    h=>refine(h,'exit:0'),
    h=>{
      const field=h.control('filter');
      field.events.compositionstart();
      field.events.compositionend({data:'文'});
    },
  ]){
    const h=harness();
    h.search.open('ok');
    assert.ok(h.key('ArrowDown',{ctrlKey:true}).defaultPrevented);
    cancel(h);
    h.scans[0].resolve(reply());await tick();
    assert.equal(selected(h),0);
    assert.equal(h.jumps.length,0);
    assert.ok(h.control('search').open);
  }
});

test('only the newest pending workspace request can apply keys, and a private pane retires them',async()=>{
  const h=harness(),query=h.control('query');
  h.search.open('first');
  for(const value of ['second','latest']){
    query.value=value;query.events.input();
    h.key('ArrowUp');
  }
  h.scans[0].resolve(reply());await tick();
  assert.deepEqual(h.scans.map(scan=>scan.query),['first','latest']);
  h.scans[1].resolve(reply());await tick();
  assert.equal(selected(h),1);
  h.key('F5');h.key('Home',{ctrlKey:true});
  h.change([panes[0]]);
  h.scans[2].resolve(reply());await tick();
  assert.equal(selected(h),-1);
  assert.match(h.control('status').textContent,/pane list changed/i);
  h.key('Enter');await tick();
  assert.equal(h.jumps.length,0);
});

test('workspace key repeats during loading are bounded by the maximum result count',async()=>{
  const h=harness();
  h.search.open();
  for(let i=0;i<200;i++)h.key('ArrowDown',{repeat:true});
  for(let i=0;i<200;i++)h.key('ArrowUp',{repeat:true});
  h.scans[0].resolve(reply([hit(),hit(1),numbered(panes[1],2)]));await tick();
  assert.equal(selected(h),2);
  assert.equal(h.scans.length,1);
  assert.equal(h.jumps.length,0);
});

test('local workspace filters combine bilingual labels, outcomes and exits without altering the native search',async()=>{
  const h=harness();
  const live=[{...panes[0],label:'Build A'},{...panes[1],label:'服务器 二'}];
  h.change(live);
  h.search.open('cmd:.*');
  h.control('regex').click();
  h.scans[0].resolve(reply());await tick();
  assert.equal(h.scans[1].query,'cmd:.*');
  assert.equal(h.scans[1].settings.regex,true);
  const hits=[
    {...numbered(live[0],1),label:'Cargo test --release',exit:0},
    {...numbered(live[0],2),label:'cargo build --release',exit:101},
    {...numbered(live[1],3),label:'cargo test --release',exit:130},
    {...numbered(live[1],4),label:'日志 回放',exit:148},
    {...numbered(live[1],5),label:'日志 同步',exit:null},
    {...numbered(live[1],6),label:'日志 上传',exit:-9},
  ];
  h.scans[1].resolve({...reply(hits),capped:true,scanLimited:true,unavailableOutputs:3});await tick();
  for(const [filter,ids] of [
    ['pane:"build a" cmd:"cargo test" is:success',[1]],
    ['命令：「日志 回放」 状态：挂起 窗格：『服务器 二』',[4]],
    ['“服务器 二” -状态：成功、失败 -cmd:日志',[3]],
    ['is:failure,interrupted exit:101,130,-9',[2,3,6]],
    ['-pane:Build 退出码：148，-9',[4,6]],
    ['命令：日志 -退出码：148、-9 状态：未知',[5]],
    ['is:succeeded,suspended',[1,4]],['is:failed',[2,6]],
    ['--release',[1,2,3]],['cmd:build',[2]],['build',[1,2]],
    ['aaaabbbb',[]],['b'.repeat(64),[]],['cmd:ok',[]],
  ])assert.deepEqual(refine(h,filter),ids.map(n=>'#'+n),filter);
  assert.match(h.control('status').textContent,/0 of 6 returned commands across 2 panes.*Result limit.*Scan limit.*outputs · 3/);
  assert.equal(refine(h,'').length,6);
  assert.equal(h.scans.length,2);
  assert.deepEqual(h.jumps,[]);
});

test('elapsed-time filters use exact integer milliseconds and never treat unavailable times as zero',async()=>{
  const h=harness();
  h.search.open();
  const hits=[0,1500,1501,60000,3600000,null,4294967295].map((durationMs,i)=>({...numbered(panes[0],i+1),durationMs}));
  h.scans[0].resolve(reply(hits));await tick();
  for(const [filter,ids] of [
    ['time:0ms',[1]],['耗时：1.5秒',[2]],['time:>1.5s time:<1m',[3]],
    ['time:>=1500ms 耗时：<=1分钟',[2,3,4]],['time:=1H',[5]],
    ['-time:>=0ms',[6]],['耗时：4294967295毫秒',[7]],['time:<0.001s',[1]],
  ])assert.deepEqual(refine(h,filter),ids.map(n=>'#'+n),filter);
  assert.equal(h.scans.length,1);
});

test('workspace refinement keeps only continuously visible rows and retires filtered click targets',async()=>{
  const h=harness(),list=h.control('results'),field=h.control('filter');
  const hits=[1,2,3,4,5].map(n=>({...numbered(panes[n<=2?0:1],n),exit:n%2}));
  h.search.open('ok');h.scans[0].resolve(reply(hits));await tick();
  const [first,second,third,fourth,last]=list.children;
  h.key('End',{ctrlKey:true});
  assert.deepEqual(refine(h,'exit:1'),['#1','#3','#5']);
  assert.equal(list.children[0],first);
  assert.equal(list.children[1],third);
  assert.equal(list.children[2],last);
  assert.equal(field.getAttribute('aria-activedescendant'),last.id);
  assert.deepEqual(refine(h,'pane:Second'),['#3','#4','#5']);
  assert.equal(list.children[0],third);
  assert.notEqual(list.children[1],fourth);
  assert.deepEqual(refine(h,''),['#1','#2','#3','#4','#5']);
  assert.equal(list.children[2],third);assert.equal(list.children[4],last);
  assert.deepEqual(list.children.map(r=>r.id),hits.map((_,i)=>'workspace-match-'+i));
  assert.deepEqual(list.children.filter(r=>r.getAttribute('aria-selected')==='true'),[last]);
  for(const old of [first,second,fourth])old.click();
  await tick();assert.equal(h.jumps.length,0);assert.equal(h.scans.length,1);
  third.click();await tick();
  assert.equal(h.jumps.length,1);assert.equal(h.jumps[0].hit.record.sequence,'3');
});

test('invalid or oversized result filters retire even clickable old rows and recover without a new scan',async()=>{
  const h=harness(),filter=h.control('filter');
  h.search.open();
  h.scans[0].resolve(reply());await tick();
  const retired=h.control('results').children[0];
  for(const value of ['is:', '状态：失败、假','-exit:2147483648','exit:-2147483649','exit:1,',
      'cmd:"oops','pane:“a”b','命令：「」','time:10','time:0.1ms','time:4294967296ms',
      'time:>NaNs','time:<-1s','x'.repeat(513),'ok '.repeat(17)]){
    assert.deepEqual(refine(h,value),[],value);
    assert.equal(filter.getAttribute('aria-invalid'),'true');
    assert.equal(filter.getAttribute('aria-activedescendant'),undefined);
    assert.ok(h.control('pane-navigation').hidden);
    h.key('Enter',{target:filter});retired.click();
  }
  assert.equal(refine(h,'exit:0').length,2);
  assert.equal(filter.getAttribute('aria-invalid'),'false');
  retired.click();await tick();
  assert.equal(h.jumps.length,0);
  assert.equal(h.scans.length,1);
});

test('navigation in both search fields follows visible pane groups and preserves the selected revision on refresh',async()=>{
  const h=harness(),field=h.control('filter'),query=h.control('query');
  const live=[...panes,{session:'c',epoch:7,label:'First'}];
  const hits=[numbered(live[0],1),{...numbered(live[1],2),exit:1},numbered(live[2],3)];
  h.change(live);h.search.open('ok');
  h.scans[0].resolve({...reply(hits),scannedPanes:3});await tick();
  h.key('End',{ctrlKey:true});
  for(const extra of [{repeat:true},{shiftKey:true},{metaKey:true},{altKey:true},{isComposing:true},{keyCode:229},
      {getModifierState:()=>true},{defaultPrevented:true}])h.key('l',{ctrlKey:true,...extra});
  assert.equal(h.document.activeElement,query);
  assert.ok(h.key('L',{ctrlKey:true,target:h.control('scope')}).defaultPrevented);
  assert.equal(h.document.activeElement,field);
  assert.deepEqual(refine(h,'is:success'),['#1','#3']);
  assert.equal(selected(h),1);
  assert.equal(field.getAttribute('aria-activedescendant'),'workspace-match-1');
  assert.equal(h.control('pane-position').textContent,'2 / 2');
  h.key('ArrowDown',{ctrlKey:true,target:field});
  assert.equal(h.document.activeElement,field);
  assert.equal(selected(h),0);
  h.key('ArrowDown',{target:field});
  h.key('F5',{target:field});
  h.scans[1].resolve({...reply([numbered(live[0],4),...hits]),scannedPanes:3});await tick();
  assert.equal(selected(h),2);
  assert.equal(field.value,'is:success');
  h.key('f',{ctrlKey:true,target:field});
  assert.equal(h.document.activeElement,query);
  assert.deepEqual(query.selection,[0,2]);
  h.key('l',{ctrlKey:true});
  assert.deepEqual(field.selection,[0,10]);
  h.key('Enter',{target:field,repeat:true});
  h.key('Enter',{target:field});await tick();
  assert.equal(h.jumps.length,1);
  assert.equal(h.jumps[0].pane,live[2]);
  assert.equal(h.jumps[0].hit.record.sequence,'3');
  assert.equal(field.value,'');
});

test('a scan completing during result-filter preedit waits for the GTK commit and clears private rows',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const h=harness(),field=h.control('filter'),list=h.control('results');
  h.search.open('ok');
  field.events.compositionstart();field.value='zhong';
  h.scans[0].resolve(reply());await tick();
  assert.equal(list.children.length,0);
  field.events.compositionend({data:''});
  field.value='窗格：Second';field.events.input({isComposing:false});
  h.key('Enter',{target:field});h.key('F5',{target:field});
  assert.equal(list.children.length,0);
  t.mock.timers.tick(180);
  assert.equal(list.children.length,1);
  assert.equal(h.scans.length,1);
  const retired=list.children[0];
  field.events.compositionstart();
  assert.equal(list.children.length,0);
  h.change([panes[0]]);
  h.document.events['aether-tab-privacy-changed']();
  assert.deepEqual(h.scans[1].targets,[hit().target]);
  h.scans[1].resolve(onePane(0));await tick();
  field.events.compositionend({data:'Second'});
  assert.equal(list.children.length,0);
  assert.equal(refine(h,'').length,1);
  retired.click();await tick();
  assert.equal(h.jumps.length,0);
  h.change([]);
  assert.deepEqual(refine(h,'exit:0'),[]);
  assert.match(h.control('status').textContent,/pane list changed/);
});

test('filter edits during main preedit only commit the final search to still-public panes',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  for(const scoped of [false,true]){
    const h=harness(),query=h.control('query'),field=h.control('filter'),list=h.control('results');
    const pane=h.control('pane');
    h.search.open('old');
    h.scans[0].resolve(reply());await tick();
    refine(h,'pane:Second');
    const retired=list.children[0];
    if(scoped)selectPane(h,'2');
    else h.key('F5');
    query.events.compositionstart();
    query.value='zhong';query.events.input({isComposing:true});
    // GTK may end an empty preedit on blur before sending the final input.
    query.events.compositionend({data:''});query.events.blur();
    field.focus();
    assert.deepEqual(refine(h,'exit:0'),[]);
    h.change([panes[0]]);
    h.document.events['aether-tab-privacy-changed']();
    assert.ok(pane.children.every(choice=>!choice.textContent.includes('Second')));
    assert.equal(pane.value,scoped?'missing':'');
    retired.click();h.key('Enter',{target:field});
    query.value='中文';query.events.input({isComposing:false});
    t.mock.timers.tick(180);
    t.mock.timers.tick(120);
    assert.equal(h.scans.length,2,'the previous read is still pending');
    h.scans[1].resolve(scoped?onePane(1):reply());await tick();
    assert.equal(list.children.length,0);
    assert.equal(field.getAttribute('aria-activedescendant'),undefined);
    assert.equal(query.getAttribute('aria-activedescendant'),undefined);
    if(scoped){
      assert.equal(h.scans.length,2,'do not automatically widen a missing target');
      assert.match(h.control('status').textContent,/Pane unavailable/);
      selectPane(h,'1');
    }
    assert.equal(h.scans.length,3);
    assert.equal(h.scans[2].query,'中文');
    assert.deepEqual(h.scans[2].targets,[hit().target]);
    assert.equal(Object.values(h.scans[2].settings).includes('exit:0'),false);
    h.scans[2].resolve(onePane(0));await tick();
    assert.equal(list.children.length,1);
    assert.equal(list.children[0].children[0].children[0].textContent,'First');
    retired.click();await tick();
    assert.deepEqual(h.jumps,[]);
  }
});

test('overlapping filter and main IME edits cannot revive a prior match after either field commits',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const h=harness(),query=h.control('query'),field=h.control('filter'),list=h.control('results');
  h.search.open('old');
  h.scans[0].resolve(reply());await tick();
  const stale=list.children[1];
  field.value='窗';field.events.input({isComposing:true});field.events.blur();
  query.events.compositionstart();
  query.value='新';query.events.input({isComposing:true});
  query.events.compositionend({data:'新'});
  t.mock.timers.tick(120);
  assert.deepEqual(h.scans.map(scan=>scan.query),['old','新']);
  const fresh=numbered(panes[1],7);
  h.scans[1].resolve(reply([hit(),fresh]));await tick();
  assert.equal(list.children.length,0);
  field.value='窗格：Second';field.events.input({isComposing:false});
  stale.click();h.key('Enter');await tick();
  assert.equal(list.children.length,0);
  t.mock.timers.tick(60);
  assert.equal(list.children.length,1);
  assert.equal(list.children[0].children[0].children[0].textContent,'Second');
  stale.click();await tick();
  assert.deepEqual(h.jumps,[]);
  h.key('Enter');await tick();
  assert.equal(h.jumps.length,1);
  assert.equal(h.jumps[0].pane,panes[1]);
  assert.deepEqual(h.jumps[0].hit.record,fresh.record);
  assert.equal(h.scans.length,2);
});

test('pane navigation wraps among matching PTYs, skipping empty panes and distinguishing identical titles',async()=>{
  const h=harness(),position=h.control('pane-position');
  const live=['a','b','c','d'].map((session,i)=>({session,epoch:i+1,label:'Build'}));
  h.change(live);
  h.search.open('ok');
  assert.equal(h.control('pane-navigation').hidden,true);
  const hits=[numbered(live[0],3),numbered(live[0],2),numbered(live[2],2),numbered(live[2],1),numbered(live[3],1)];
  h.scans[0].resolve({...reply(hits),scannedPanes:4,capped:true});await tick();
  assert.equal(position.textContent,'1 / 3');
  assert.equal(h.control('pane-navigation').hidden,false);
  h.key('ArrowDown');
  h.key('ArrowDown',{ctrlKey:true});
  assert.equal(selected(h),2);
  assert.equal(position.textContent,'2 / 3');
  h.control('pane-next').focus();
  h.control('pane-next').click();
  assert.equal(selected(h),4);
  assert.equal(h.document.activeElement,h.control('query'));
  h.key('ArrowDown',{ctrlKey:true});
  assert.equal(selected(h),0);
  h.key('ArrowUp',{ctrlKey:true});
  assert.equal(selected(h),4);
  h.control('pane-previous').click();
  assert.equal(selected(h),2);
  assert.equal(h.control('query').getAttribute('aria-activedescendant'),'workspace-match-2');
  assert.match(h.control('status').textContent,/Result limit/);
  assert.equal(h.scans.length,1);
  assert.equal(h.jumps.length,0);
  h.key('Enter');await tick();
  assert.equal(h.jumps[0].pane,live[2]);
  assert.equal(h.jumps[0].hit.record.sequence,'2');
  assert.equal(position.textContent,'');
});

test('a single matching pane leaves group navigation disabled and Ctrl shortcuts preserve the query',async()=>{
  const h=harness();
  h.search.open('needle');
  h.scans[0].resolve(reply([1,2,3].map(n=>numbered(panes[1],n))));await tick();
  assert.ok(h.control('pane-previous').disabled&&h.control('pane-next').disabled);
  assert.ok(h.control('pane-navigation').hidden);
  for(const [key,i] of [['p',2],['N',0],['End',2],['P',1],['ArrowUp',1],['Home',0]]){
    assert.ok(h.key(key,{ctrlKey:true}).defaultPrevented);
    assert.equal(selected(h),i);
  }
  assert.ok(!h.key('End').defaultPrevented);
  assert.ok(!h.key('Home',{ctrlKey:true,shiftKey:true}).defaultPrevented);
  assert.ok(!h.key('n',{ctrlKey:true,target:h.control('pane')}).defaultPrevented);
  assert.equal(h.control('query').value,'needle');
  assert.equal(h.scans.length,1);
});

test('Page Up and Page Down use the live list height, support tall rows and stop at the ends',async()=>{
  const h=harness(),list=h.control('results');
  h.search.open();
  const offsets=[0,45,105,190,590,655];
  h.scans[0].resolve(reply(offsets.map((_,i)=>numbered(panes[0],i+1))));await tick();
  list.children.forEach((row,i)=>row.offsetTop=offsets[i]);
  list.clientHeight=121;
  for(const index of [2,3,4,5,5]){
    h.key('PageDown');
    assert.equal(selected(h),index);
  }
  list.clientHeight=80;
  for(const index of [4,3,2,1,0,0]){
    h.key('PageUp');
    assert.equal(selected(h),index);
  }
  assert.equal(h.scans.length,1);
});

test('delayed GTK input and a missing compositionend each scan only the final text',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  for(const finish of ['blur','compositionend']){
    const h=harness(),query=h.control('query');
    h.search.open('old');
    h.scans[0].resolve(reply());await tick();
    query.events.compositionstart();
    query.value='中';
    query.events[finish]({data:''});
    let prevented=false;
    h.control('search').events.cancel({preventDefault(){prevented=true;}});
    assert.ok(prevented);
    assert.equal(h.control('results').children.length,0);
    assert.equal(h.control('pane-position').textContent,'');
    t.mock.timers.tick(135);
    query.value='中文';
    query.events.input({isComposing:false});
    h.key('Enter');h.key('F5');
    assert.equal(h.scans.length,1);
    t.mock.timers.tick(45);
    t.mock.timers.tick(120);
    assert.deepEqual(h.scans.map(scan=>scan.query),['old','中文']);
    h.scans[1].resolve(reply());await tick();
    h.key('ArrowDown');
    query.events.input();
    t.mock.timers.tick(500);
    assert.equal(h.scans.length,2);
    assert.equal(selected(h),1);
    assert.equal(h.jumps.length,0);
  }
});

test('an uncommitted field change cannot publish or open a stale command',async()=>{
  for(const change of [
    h=>h.control('query').value='replacing',
    h=>h.control('filter').value='not committed',
    h=>h.control('scope').value='output',
    h=>h.control('pane').value='2',
    h=>h.control('failed').setAttribute('aria-pressed','true'),
    h=>h.change([panes[0]]),
  ]){
    for(const waiting of [true,false]){
      const h=harness();
      h.search.open('old');
      if(waiting)change(h);
      h.scans[0].resolve(reply());await tick();
      if(!waiting)change(h);
      const first=h.control('results').children[0];
      h.key('Enter');first?.click();await tick();
      assert.equal(h.jumps.length,0);
      assert.equal(h.control('results').children.length,0);
      assert.equal(h.control('results').getAttribute('aria-busy'),'false');
      assert.equal(h.control('query').getAttribute('aria-activedescendant'),undefined);
      assert.equal(h.control('pane-navigation').hidden,true);
    }
  }
});

test('reopening during a pending IME blur or just after Enter cannot reach the earlier pane',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const h=harness(),query=h.control('query');
  h.search.open('old');
  h.scans[0].resolve(reply());await tick();
  query.events.compositionstart();query.events.blur();
  h.control('close').click();
  h.search.open('new');
  h.scans[1].resolve(reply());await tick();
  t.mock.timers.tick(500);
  assert.equal(h.scans.length,2);
  h.key('Enter');
  h.search.open('latest');
  await tick();
  assert.equal(h.jumps.length,0);
  assert.equal(query.value,'latest');
  assert.equal(h.scans.length,3);
});

test('refresh keeps the exact command across new arrivals, but never follows a reused sequence or epoch',async()=>{
  for(const change of ['unchanged','revision','epoch']){
    const h=harness();
    h.search.open('ok');
    h.scans[0].resolve(reply());await tick();
    h.key('ArrowDown',{ctrlKey:true});
    const old=h.control('results').children[1];
    const next=hit(1);
    if(change==='revision')next.record.revision='c'.repeat(64);
    if(change==='epoch')next.target.epoch++;
    const live=[panes[0],{...next.target,label:'Renamed'}];
    h.change(live);
    h.key('F5');
    assert.equal(h.control('results').children.length,0);
    old.click();
    h.control('refresh').click();
    h.scans[1].resolve(reply());await tick();
    assert.equal(h.control('results').children.length,0);
    h.scans[2].resolve(reply([numbered(live[0],2),hit(),numbered(live[1],2),next]));
    await tick();
    assert.equal(selected(h),change==='unchanged'?3:0);
    assert.equal(h.control('pane-position').textContent,change==='unchanged'?'2 / 2':'1 / 2');
    assert.equal(h.jumps.length,0);
  }
});

test('a refresh cannot redirect Enter to a replacement command until the user chooses again',async()=>{
  for(const lost of ['revision','epoch','private']){
    const h=harness();
    h.search.open('ok');
    h.scans[0].resolve(reply());await tick();
    h.key('ArrowDown');
    const changed=hit(1);
    if(lost==='revision')changed.record.revision='f'.repeat(64);
    if(lost==='epoch'){
      changed.target.epoch++;
      h.change([panes[0],{...panes[1],epoch:changed.target.epoch}]);
    }
    if(lost==='private'){
      h.change([panes[0]]);
      h.document.events['aether-tab-privacy-changed']();
    }else h.key('F5');
    const current=lost==='private'?onePane(0):reply([hit(),changed]);
    for(const i of [1,2]){
      if(i===2)h.key('F5');
      h.scans[i].resolve(current);await tick();
      assert.equal(selected(h),0);
      h.key('Enter');await tick();
      assert.equal(h.jumps.length,0);
      assert.match(h.control('status').textContent,/choose/i);
      assert.doesNotMatch(h.control('status').textContent,/Second/);
    }
    h.key('Home',{ctrlKey:true});
    assert.doesNotMatch(h.control('status').textContent,/choose/i);
    h.key('Enter');await tick();
    assert.equal(h.jumps.length,1);
    assert.equal(h.jumps[0].pane,panes[0]);
  }
});

test('hiding a different pane keeps the exact selected revision and a click chooses a new result',async()=>{
  const h=harness();
  const chosen=numbered(panes[1],3);
  h.search.open('ok');
  h.scans[0].resolve(reply([hit(),chosen]));await tick();
  h.key('ArrowDown');
  h.change([panes[1]]);
  h.document.events['aether-tab-privacy-changed']();
  h.scans[1].resolve({...reply([hit(1),chosen]),scannedPanes:1});await tick();
  assert.equal(selected(h),1);
  assert.equal(h.control('pane').children.some(row=>row.textContent.includes('First')),false);
  h.key('F5');
  h.scans[2].resolve(onePane(1));await tick();
  h.control('results').children[0].click();await tick();
  assert.equal(h.jumps.length,1);
  assert.equal(h.jumps[0].hit.record.sequence,'1');
});

test('refresh rechecks the active label filter when the retained pane was renamed',async()=>{
  const h=harness(),field=h.control('filter');
  h.search.open('ok');
  h.scans[0].resolve(reply());await tick();
  refine(h,'pane:s');
  field.focus();
  h.key('ArrowDown',{target:field});
  assert.equal(selected(h),1);
  h.change([panes[0],{...panes[1],label:'Build'}]);
  h.key('F5',{target:field});
  h.scans[1].resolve(reply());await tick();
  assert.equal(h.control('results').children.length,1);
  h.key('Enter',{target:field});await tick();
  assert.equal(h.jumps.length,0);
  assert.match(h.control('status').textContent,/choose/i);
  refine(h,'pane:Build');
  h.key('Enter',{target:field});await tick();
  assert.equal(h.jumps[0].pane.session,panes[1].session);
});

test('workspace Tab and reverse Tab wrap over the live controls during scans and pane changes',async()=>{
  const h=harness(),filter=h.control('filter'),close=h.control('close'),previous=h.control('pane-previous');
  h.search.open('ok');
  for(const first of [close,previous,close]){
    filter.focus();
    assert.ok(!h.key('Tab',{target:filter,ctrlKey:true}).defaultPrevented);
    assert.ok(h.key('Tab',{target:filter}).defaultPrevented);
    assert.equal(h.document.activeElement,first);
    assert.ok(h.key('ISO_Left_Tab',{target:first}).defaultPrevented);
    assert.equal(h.document.activeElement,filter);
    assert.ok(!h.key('Tab',{target:h.control('scope')}).defaultPrevented);
    if(!h.control('results').children.length){
      h.scans[0].resolve(reply());await tick();
    }else if(first===previous){
      previous.focus();
      h.key('F5',{target:previous});
      assert.equal(h.document.activeElement,h.control('query'));
      h.scans[1].resolve(reply([hit()]));await tick();
    }
  }
});

test('Tab in either direction includes a scrollable status only while it overflows',async()=>{
  const h=harness(),field=h.control('filter'),status=h.control('status'),first=h.control('pane-previous');
  h.search.open('ok');
  h.scans[0].resolve(reply());await tick();
  status.clientHeight=32;
  status.scrollHeight=48;
  field.focus();
  for(const [shiftKey,destination] of [[false,status],[false,first],[true,status],[true,field]]){
    assert.ok(h.key('Tab',{target:h.document.activeElement,shiftKey}).defaultPrevented);
    assert.equal(h.document.activeElement,destination);
    if(destination===status)assert.ok(!h.key('ArrowDown',{target:status}).defaultPrevented);
  }
  assert.equal(status.tabIndex,-1);
  status.scrollTop=16;
  refine(h,'cmd:printf');
  assert.equal(status.scrollTop,0);
  status.scrollHeight=32;
  h.key('Tab',{target:field});
  assert.equal(h.document.activeElement,first);
  assert.equal(selected(h),0);
});

test('Escape in a nonempty local filter restores the full list without scanning or losing selection',async()=>{
  const h=harness(),field=h.control('filter');
  h.search.open('ok');
  h.scans[0].resolve(reply());await tick();
  field.focus();
  refine(h,'pane:Second');
  const esc={key:'Escape',code:'Escape',target:field};
  h.key('Escape',esc);
  assert.equal(field.value,'');
  assert.equal(h.control('query').value,'ok');
  assert.equal(selected(h),1);
  assert.equal(h.scans.length,1);
  assert.equal(h.document.activeElement,field);
  h.key('Escape',{...esc,repeat:true});
  assert.ok(h.control('search').open);
  h.document.events.keyup(esc);
  h.key('Escape',esc);
  assert.ok(!h.control('search').open);
  const repeat={...esc,repeat:true,preventDefault(){this.blocked=true;}};
  h.document.events.keydown(repeat);
  assert.ok(repeat.blocked);
  h.document.events.keyup(esc);
  repeat.blocked=false;
  h.document.events.keydown(repeat);
  assert.equal(repeat.blocked,false);
});

test('workspace activation holds the same physical Enter across GTK modifier changes',async()=>{
  for(const code of ['Enter','NumpadEnter']){
    const h=harness();
    h.search.open('ok');
    h.scans[0].resolve(reply());await tick();
    h.key('Enter',{code,shiftKey:true});
    await tick();
    assert.equal(h.jumps.length,1);
    h.document.events.keyup({key:'Shift',code:'ShiftLeft'});
    const press={key:'Enter',code,repeat:false,preventDefault(){this.blocked=true;}};
    h.document.events.keydown(press);
    assert.ok(press.blocked);
    h.document.events.keyup(press);
    press.blocked=false;
    h.document.events.keydown(press);
    assert.equal(press.blocked,false);
  }
});

test('GTK candidate keys cannot activate workspace results after the empty composition end',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  for(const key of ['Enter','Escape']){
    const h=harness(),field=h.control('filter');
    h.search.open('ok');
    h.scans[0].resolve(reply());await tick();
    field.focus();
    refine(h,'pane:Second');
    field.events.compositionstart();
    h.key('Process',{target:field,code:key,keyCode:229,isComposing:true,shiftKey:true});
    field.events.compositionend({data:''});
    h.document.events.keyup({key:'Shift',code:'ShiftLeft'});
    t.mock.timers.tick(190);
    h.key(key,{target:field,code:key,repeat:false});
    await tick();
    assert.ok(h.control('search').open);
    assert.equal(h.jumps.length,0);
    assert.equal(field.value,'pane:Second');
    h.document.events.keyup({key:'Process',code:key});
    h.key(key,{target:field,code:key});
    await tick();
    if(key==='Enter')assert.equal(h.jumps[0].pane,panes[1]);
    else assert.equal(field.value,'');
  }
});

test('a blurred workspace or a privacy change cannot complete a stale jump after focus returns',async()=>{
  for(const change of ['blur','privacy']){
    const h=harness(),win=h.document.defaultView;
    h.search.open('ok');
    h.scans[0].resolve(reply());await tick();
    if(change==='blur'){
      win.events.blur();
      h.control('results').children[1].click();
      h.key('Enter');await tick();
      assert.equal(h.jumps.length,0);
      assert.ok(h.control('search').open);
      win.events.focus();
    }
    h.key('Enter');await tick();
    assert.equal(h.jumps.length,1);
    const {current}=h.jumps[0];
    assert.ok(current());
    if(change==='privacy'){
      h.change([panes[1]]);
      h.document.events['aether-tab-privacy-changed']();
      h.change(panes);
    }else{
      win.events.blur();
      win.events.focus();
    }
    assert.equal(current(),false);
  }
});

test('a pending move can confirm a replacement after refresh, but a pending Enter cannot',async()=>{
  for(const confirm of [true,false]){
    const h=harness();
    h.search.open('ok');
    h.scans[0].resolve(reply());await tick();
    h.key('End',{ctrlKey:true});
    h.key('F5');
    h.key('ArrowDown');
    if(!confirm)h.key('Enter');
    h.scans[1].resolve(reply([hit(),numbered(panes[1],4)]));await tick();
    assert.equal(selected(h),confirm?1:0);
    assert.equal(h.jumps.length,0);
    h.key('Enter');await tick();
    assert.equal(h.jumps.length,confirm?1:0);
    if(confirm)assert.equal(h.jumps[0].hit.record.sequence,'4');
  }
});
