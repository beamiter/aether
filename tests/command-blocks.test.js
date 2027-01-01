import test from 'node:test';
import assert from 'node:assert/strict';
import {readingCommandAtViewport,capturedFileReferences,installCommandBlocks,commandDuration,materializeCommandWindow,validateCommandBlockSnapshot,validateFrozenReview} from '../web/command-blocks.js';
import {commandExitLabel,commandOutcome,commandFailed} from '../web/command-outcome.js';
import {comparisonTarget,comparisonDetails,comparisonChanges,installComparisonNavigation} from '../web/command-comparison.js';
import {installTerminalShell} from '../web/terminal-shell.js';

const owner={session:'a'.repeat(32),epoch:3,generation:2};
const block={
  sequence:'4',revision:'a'.repeat(64),execution_id:'execution-2',shell_session:null,shell_sequence:'2',
  command:'printf 文',cwd:'/tmp',exit:null,provenance:'shell_reported',
  output:{kind:'text',text:'文\n'},
};
const snapshot={owner,enabled:true,blocks:[block],bookmarked:[]};

test('job stops and interrupted commands are neutral everywhere and preserve the shell exit code',()=>{
  for(const [kind,codes] of Object.entries({unknown:[null],success:[0],failure:[1,42,137,139,146,151,255],
      interrupted:[130,141,143],suspended:[147,148,149,150]})){
    for (const code of codes) {
      assert.equal(commandOutcome(code),kind);
      assert.equal(commandFailed(code),kind==='failure');
      if(code!==null)assert.ok(commandExitLabel(code).startsWith('Exit '+code));
      if(['interrupted','suspended'].includes(kind))assert.ok(commandExitLabel(code).includes(kind));
    }
  }
});

test('64 ordered command cards carry optional live, validated elapsed times',()=>{
  const records=Array.from({length:65},(_,i)=>({...block,sequence:String(65-i)}));
  assert.throws(()=>validateCommandBlockSnapshot({...snapshot,blocks:records},owner));
  validateCommandBlockSnapshot({...snapshot,blocks:records.slice(1),durations_ms:{64:0,1:1250}},owner);
  for(const time of [null,[],'1',{5:100},{4:1.2},{4:-1},{4:2**32}]){
    assert.throws(()=>validateCommandBlockSnapshot({...snapshot,durations_ms:time},owner));
  }
  assert.throws(()=>validateCommandBlockSnapshot({...snapshot,restored:['4'],durations_ms:{4:1}},owner));
  assert.deepEqual([undefined,0,500,1050,59999,79999,3600000].map(commandDuration),
    ['','<1 ms','500 ms','1.0 s','59.9 s','1m 19s','1h 0m']);
});

test('a command window retains exact unchanged records and refuses a torn, duplicated or foreign delta',()=>{
  const record=sequence=>({...block,sequence,revision:sequence.repeat(64)});
  const [a,b,c,d,e]=['1','2','3','4','5'].map(record);
  const previous=[a,b,c,d];
  const reply={...snapshot,blocks:[e,c],reused:['4','2'],bookmarked:['4'],durations_ms:{2:200}};
  const merged=materializeCommandWindow(reply,owner,previous);
  assert.deepEqual(merged.blocks,[e,d,c,b]);
  assert.equal(merged.blocks[1],d);
  assert.equal(merged.durations_ms[2],200);
  assert.deepEqual(merged.bookmarked,['4']);
  assert.throws(()=>validateCommandBlockSnapshot(reply,owner));
  assert.throws(()=>materializeCommandWindow(reply,{...owner,generation:4},previous));
  for(const reused of [null,'4',['4','4'],['2','4'],['4','3'],['6'],['02']]){
    assert.throws(()=>materializeCommandWindow({...reply,reused},owner,previous));
  }
  assert.throws(()=>materializeCommandWindow({...reply,blocks:[c,e]},owner,previous));
  assert.throws(()=>materializeCommandWindow({...reply,durations_ms:{1:1}},owner,previous));
  assert.deepEqual(materializeCommandWindow({...snapshot,blocks:[c]},owner,previous).blocks,[c]);
});

test('only current captured literal command output exposes bounded file spans',()=>{
  const output={kind:'text',text:'[x](<Read Me.md>)\n"文 档.md":3:2\nRead Me.md\n'};
  const source={byte_start:'64',byte_end:'190',start_event:'8',end_event:'9',
    start_size:[80,24],end_size:[80,24],resized:false,stream_id:'1'.repeat(32),execution_id:'2'.repeat(64)};
  const admitted={...block,output,output_source:source};
  const spans=capturedFileReferences(admitted,false);
  assert.deepEqual(spans.map(({start,end})=>output.text.slice(start,end)),['Read Me.md','文 档.md']);
  assert.deepEqual(capturedFileReferences(admitted,true),[]);
  for(const change of [
    {output_source:undefined},{output_source:{...source,stream_id:undefined,execution_id:undefined}},
    {output_source:{...source,byte_end:'65'}},{output_source:{...source,resized:true}},
    {output_annotations:{spans:[],links:[]}},
    {output:{...output,text:output.text+'\t'}},{output:{...output,text:output.text+'\ufffd'}},
    {output:{kind:'screen_operation'}},{provenance:'journal_recovered'},
  ])assert.deepEqual(capturedFileReferences({...admitted,...change},false),[]);
});

test('command block records require exact attachment identity and bounded ordered observations',()=>{
  assert.doesNotThrow(()=>validateCommandBlockSnapshot(snapshot,owner));
  for(const change of [
    {owner:{...owner,generation:1}},
    {owner:{...owner,session:'b'.repeat(32)}},
    {owner:{...owner,epoch:4}},
    {enabled:false},
    {blocks:[block,block]},
    {blocks:[block,{...block,sequence:'6'}]},
    {blocks:[{...block,revision:'4'}]},
    {blocks:[{...block,provenance:'journal_recovered'}]},
    {blocks:[{...block,exit:2147483648}]},
    {blocks:[{...block,command:'文'.repeat(5462)}]},
    {blocks:[{...block,output:{kind:'text',text:'文'.repeat(87382)}}]},
    {blocks:[{...block,output:{kind:'text',text:'ok',truncated:'true'}}]},
    {blocks:[{...block,output:{kind:'screen_operation',truncated:true}}]},
  ])assert.throws(()=>validateCommandBlockSnapshot({...snapshot,...change},owner));
});

test('command sources preserve raw 64-bit offsets and ordered marker events',()=>{
  const source={
    byte_start:'18446744073709551604',byte_end:'18446744073709551615',
    start_event:'3',end_event:'4',start_size:[80,24],end_size:[80,24],resized:false,
  };
  const read=output_source=>validateCommandBlockSnapshot({
    ...snapshot,blocks:[{...block,output_source}],
  },owner);
  assert.doesNotThrow(()=>read(source));
  const identity={stream_id:'b'.repeat(32),execution_id:'c'.repeat(64)};
  assert.doesNotThrow(()=>read({...source,...identity}));
  for(const override of [
    {byte_start:Number(source.byte_start)},{byte_end:'18446744073709551616'},
    {byte_end:'18446744073709551603'},{end_event:'3'},{start_event:'0'},
    {end_size:[81,24]},{start_size:[80,0]},
    {stream_id:identity.stream_id},{execution_id:identity.execution_id},
    {...identity,stream_id:'shell-reported-id'},{...identity,execution_id:'7'},
  ])assert.throws(()=>read({...source,...override}));
  assert.doesNotThrow(()=>read({...source,end_size:[81,24],resized:true}));
});

test('command bookmarks reference only retained records and contain no duplicates',()=>{
  const blocks=[{...block,sequence:'5'},block];
  assert.doesNotThrow(()=>validateCommandBlockSnapshot({...snapshot,blocks,bookmarked:['4']},owner));
  for(const bookmarked of [['3'],[4],['4','4'],['4','5','3']]){
    assert.throws(()=>validateCommandBlockSnapshot({...snapshot,blocks,bookmarked},owner));
  }
});

test('styled output uses UTF-8 byte ranges independent of the displayed characters',()=>{
  const output_annotations={spans:[{bytes:{start:0,end:3},colors:[0x021fabc1,0,0],flags:65}],links:[]};
  const check=overrides=>validateCommandBlockSnapshot({
    ...snapshot,blocks:[{...block,output_annotations,...overrides}],
  },owner);
  assert.doesNotThrow(()=>check({}));
  assert.throws(()=>check({output:{kind:'screen_operation'}}));
  for(const span of [
    {bytes:{start:1,end:3},colors:[0,0,0],flags:0},
    {bytes:{start:0,end:3},colors:[0x01000107,0,0],flags:0},
    {bytes:{start:0,end:3},colors:[0,0,0],flags:384},
  ])assert.throws(()=>check({output_annotations:{spans:[span],links:[]}}));
});

test('frozen output receipts bind to the exact local attachment',()=>{
  const receipt={owner,reviewId:'87dea754-7433-48a5-9c44-bcaf5137a207',
    complete:true,summary:'+1 added',comparison:'-old\n+new\n'};
  assert.doesNotThrow(()=>validateFrozenReview(receipt,owner));
  for(const changes of [{owner:{...owner,epoch:4}},{owner:{...owner,generation:3}},
    {reviewId:'local'},{comparison:'x'.repeat(512*1024+1)}]){
    assert.throws(()=>validateFrozenReview({...receipt,...changes},owner));
  }
});

test('bulk output folding validates the entire exact pane and revision selection before presentation changes',async()=>{
  const {setSelectedOutputOpen}=await import('../web/command-blocks.js');
  const second={...block,sequence:'5',revision:'b'.repeat(64)};
  const card=record=>({dataset:{sequence:record.sequence,revision:record.revision},open:true});
  const firstCard=card(block),secondCard=card(second);
  const cards=new Map([[block.sequence,firstCard],[second.sequence,secondCard]]);
  const selected=[block,second];
  assert.equal(setSelectedOutputOpen(owner,owner,selected,cards,false),2);
  assert.equal(firstCard.open,false);assert.equal(secondCard.open,false);
  assert.equal(setSelectedOutputOpen(owner,owner,selected,cards,true),2);
  assert.equal(firstCard.open,true);assert.equal(secondCard.open,true);
  for(const [current,selection,retained] of [
    [{...owner,generation:owner.generation+1},selected,cards],
    [{...owner},selected,cards],
    [null,selected,cards],
    [owner,[],cards],
    [owner,[block,block],cards],
    [owner,selected,new Map([[block.sequence,firstCard]])],
    [owner,[block,{...second,revision:'c'.repeat(64)}],cards],
    [owner,[block,{...second,sequence:'6'}],cards],
  ]){
    assert.throws(()=>setSelectedOutputOpen(owner,current,selection,retained,false));
    assert.equal(firstCard.open,true,'invalid selection must not partially fold earlier cards');
    assert.equal(secondCard.open,true);
  }
  assert.deepEqual(selected,[block,second],'folding preserves captured record content and selection');
});

function commandBlockDom(){
  const elements=new Map();
  let focused=null;
  const create=(tag='div')=>({
    tagName:tag.toUpperCase(),children:[],dataset:{},events:{},value:'',textContent:'',hidden:false,disabled:false,open:false,isConnected:true,
    append(...items){for(const item of items){
      const child=typeof item==='string'?{textContent:item,querySelector:()=>null}:item;
      child.parent=this;this.children.push(child);
    }},
    prepend(child){child.parent=this;this.children.unshift(child);},
    insertBefore(child,next){child.parent=this;this.children.splice(next?this.children.indexOf(next):this.children.length,0,child);},
    replaceChildren(...items){this.children=[];this.append(...items);},
    replaceWith(other){this.parent.insertBefore(other,this);this.remove();},
    addEventListener(name,fn){this.events[name]=fn;},
    attributes:{},setAttribute(name,value){this.attributes[name]=value;},removeAttribute(name){delete this.attributes[name];},
    focus(){focused=this;},scrollIntoView(options){this.lastScroll=options;},
    showModal(){this.open=true;},close(){this.open=false;this.events.close?.();},
    querySelector(selector){
      const matches=node=>selector.startsWith('.')?node.className===selector.slice(1):node.tagName===selector.toUpperCase();
      for(const child of this.children){if(matches(child))return child;const found=child.querySelector(selector);if(found)return found;}
      return null;
    },
    remove(){this.isConnected=false;if(this.parent)this.parent.children=this.parent.children.filter(child=>child!==this);},
    click(){if(!this.disabled)return this.events.click?.();},
  });
  const get=selector=>{if(!elements.has(selector))elements.set(selector,create());return elements.get(selector);};
  return {get,document:{querySelector:get,createElement:create},focused:()=>focused};
}

test('holding Enter on Insert command cannot repeat into the button or the refocused prompt',async()=>{
  const {get,document,focused}=commandBlockDom(),recalled=[],keys={};
  const input=get('#ime-input');
  const blocks=installCommandBlocks(document,{
    getOwner:()=>owner,read:async()=>snapshot,returnToTerminal(){},holdKey:event=>shell.holdKey(event),
    recall:record=>recalled.push(record.command),
  });
  document.addEventListener=(name,fn)=>{keys[name]=fn;};
  const shell=installTerminalShell(document,{actions:[],isComposing:()=>false,keyboardScope:()=>false});
  blocks.updateOwner();blocks.setChatPresentation(true,true,'4','block');
  await new Promise(setImmediate);
  const insert=get('#command-block-list').querySelector('.command-block-recall');
  insert.focus();
  const down=(extra={})=>{
    const event={key:'Enter',code:'Enter',target:focused(),preventDefault(){this.defaultPrevented=true;},...extra};
    keys.keydown(event);
    event.target.events.keydown?.(event);
    if(!event.defaultPrevented&&event.target===insert)insert.click();
    return !!event.defaultPrevented;
  };
  assert.equal(down(),false);
  assert.equal(down({repeat:true}),true);
  assert.deepEqual(recalled,[block.command]);
  input.focus();
  assert.equal(down({repeat:true}),true);
  assert.equal(down({code:'NumpadEnter'}),false);
  keys.keyup({key:'Shift',code:'ShiftLeft'});
  assert.equal(down(),true,'GTK may reset repeat after a modifier release');
  keys.keyup({key:'Enter',code:'Enter'});
  assert.equal(down(),false);
  insert.click();
  assert.deepEqual(recalled,[block.command,block.command]);
});

test('long blocks show and copy the retained end without warning text or stale scroll resets',async()=>{
  const {get,document}=commandBlockDom(),copied=[];
  const text='x'.repeat(256*1024-7)+'完成\n';
  const tail={...block,exit:1,output:{kind:'text',text,truncated:true}};
  const full={...block,sequence:'3',revision:'3'.repeat(64),output:{kind:'text',text:'12345\n'.repeat(6000)}};
  const blocks=installCommandBlocks(document,{
    getOwner:()=>owner,read:async()=>({...snapshot,blocks:[tail,full]}),
    copyText:text=>copied.push(text),returnToTerminal(){},askBlock(){},analyzeFailure(){},correct(){},
  });
  blocks.updateOwner();
  blocks.setChatPresentation(true,true,'4','block');
  await new Promise(setImmediate);
  const [first,latest]=get('#command-block-list').children;
  assert.equal(first.querySelector('textarea').value,full.output.text);
  assert.equal(first.querySelector('.command-block-truncated'),null);
  const output=latest.querySelector('textarea');
  assert.equal(output.value,text);
  assert.equal(output.rows,18);
  assert.match(latest.querySelector('.command-block-truncated').textContent,/Earlier output omitted/);
  for(const name of ['ask','eva-failure','correction'])assert.equal(latest.querySelector('.command-block-'+name),null);
  await latest.querySelector('.command-block-copy').click();
  assert.deepEqual(copied,[text]);
  Object.assign(output,{scrollTop:90,scrollHeight:1500});
  await get('#command-block-refresh').click();
  assert.equal(output.scrollTop,90);
  blocks.setChatPresentation(true,true,'4','unified');
  assert.equal(latest.querySelector('pre').textContent,text);
});

function outputReadingFixture(){
  const {get,document,focused}=commandBlockDom();
  const list=get('#command-block-list'),create=document.createElement;
  Object.assign(list,{clientHeight:250,scrollHeight:250,getBoundingClientRect:()=>({top:10})});
  Object.defineProperty(list,'scrollTop',{get:()=>0,set(){}});
  document.createElement=tag=>{
    const node=create(tag);
    if(tag==='details')node.getBoundingClientRect=()=>({top:10,bottom:260});
    if(tag==='textarea')Object.assign(node,{scrollHeight:1800,clientHeight:180,
      getBoundingClientRect:()=>({top:42,bottom:222})});
    return node;
  };
  let current=null,records;
  const record={...block,output:{kind:'text',text:'line\n'.repeat(100)+'tail'}};
  const ui=installCommandBlocks(document,{
    getOwner:()=>current,read:async()=>({...snapshot,owner:current,blocks:records}),returnToTerminal(){},
  });
  const fields=()=>list.children.map(card=>card.querySelector('textarea'));
  async function activate(next,rows=[record]){
    current=next;records=rows;
    ui.updateOwner();ui.setChatPresentation(true,true,rows[0].sequence,'block');
    await new Promise(setImmediate);
    return fields();
  }
  return {ui,activate,focused,record,list,get,document};
}

test('Live follows both the list and the latest output, keeping older reading points',async()=>{
  const {ui,activate,record,list,get}=outputReadingFixture();
  const next={...record,sequence:'5',revision:'5'.repeat(64)};
  const [older,latest]=await activate(owner,[next,record]);
  const live=get('#block-live'),count=get('#block-count');
  const scroll=(target,top)=>{target.scrollTop=top;list.events.scroll({target});};
  scroll(older,60);
  assert.equal(live.hidden,true);
  assert.equal(count.textContent,'Live · 2 commands');
  scroll(latest,0);
  assert.equal(live.hidden,false);
  assert.equal(count.textContent,'History · 2 commands');
  scroll(latest,1619);
  assert.equal(live.hidden,true,'a fractional pixel at the tail counts as Live');
  scroll(latest,720);
  assert.equal(live.hidden,false);
  ui.followOnSubmit();
  assert.equal(latest.scrollTop,720);
  live.click();
  assert.equal(count.textContent,'Live · 2 commands');
  assert.equal(live.hidden,true);
  assert.deepEqual([older.scrollTop,latest.scrollTop],[60,1620]);
  scroll(latest,230);
  assert.equal(ui.pageTranscript({key:'End',ctrlKey:true}),true);
  assert.deepEqual([older.scrollTop,latest.scrollTop],[60,1620]);
  assert.equal(live.hidden,true);
});

test('only the current visible output controls Live, including a restored reading point',async()=>{
  const {activate,list,get}=outputReadingFixture();
  const [a]=await activate(owner);
  a.scrollTop=240;
  const [b]=await activate({...owner,session:'b'.repeat(32)});
  list.events.scroll({target:a});
  const live=get('#block-live');
  assert.equal(live.hidden,true);
  b.scrollTop=340;
  const [again]=await activate(owner);
  assert.equal(again.scrollTop,240);
  assert.equal(live.hidden,false);
  const card=list.children[0];
  card.open=false;card.events.toggle();
  assert.equal(live.hidden,true);
  card.open=true;card.events.toggle();
  assert.equal(live.hidden,false);
  live.click();
  assert.equal(again.scrollTop,1620);
  assert.equal(b.scrollTop,340);
});

test('filtered results keep their label and Live resumes the newest unfiltered output',async()=>{
  const {activate,record,list,get}=outputReadingFixture();
  const next={...record,exit:0,sequence:'5',revision:'5'.repeat(64)};
  const [failed,latest]=await activate(owner,[next,{...record,exit:1}]);
  const control=get('#block-filter'),count=get('#block-count');
  latest.scrollTop=920;
  control.value='failed';control.events.change();
  failed.scrollTop=495;list.events.scroll({target:failed});
  assert.equal(count.textContent,'Failed · 1 command');
  get('#block-live').click();
  assert.equal(control.value,'all');
  assert.equal(count.textContent,'Live · 2 commands');
  assert.deepEqual([failed.scrollTop,latest.scrollTop],[495,1620]);
});

test('continuous scrolling within a long output checks geometry without rereading the capture',async()=>{
  const {activate,list,get}=outputReadingFixture();
  const [field]=await activate(owner);
  Object.defineProperty(field,'value',{get(){assert.fail('read the entire output');}});
  for(let top=1620;top>=0;top-=10){
    field.scrollTop=top;
    list.events.scroll({target:field});
    assert.equal(get('#block-live').hidden,top===1620);
  }
});

test('a trailing blank textarea row does not hide the first output line on Live',async()=>{
  const {activate,list,get,document,ui}=outputReadingFixture();
  document.defaultView={getComputedStyle:()=>({lineHeight:'18px'})};
  const [area]=await activate(owner);
  Object.assign(area,{scrollTop:0,scrollHeight:198,value:'first line\n'});
  list.events.scroll({target:list});
  assert.equal(get('#block-live').hidden,true);
  ui.goLive();
  assert.equal(area.scrollTop,0);
});

test('independent block output positions survive switching panes and a newly completed command',async()=>{
  const f=outputReadingFixture(),peer={...owner,session:'b'.repeat(32)};
  const [a]=await f.activate(owner);assert.equal(a.scrollTop,1620);
  a.scrollTop=370;
  const [b]=await f.activate(peer);assert.equal(b.scrollTop,1620);
  b.scrollTop=740;
  const newer={...f.record,sequence:'5',revision:'5'.repeat(64)};
  const [restored,latest]=await f.activate({...owner,generation:3},[newer,f.record]);
  assert.equal(restored.scrollTop,370);
  assert.equal(latest.scrollTop,1620);
  restored.scrollTop=0;
  latest.scrollTop=900;
  assert.equal((await f.activate(peer))[0].scrollTop,740);
  assert.deepEqual((await f.activate(owner,[newer,f.record])).map(node=>node.scrollTop),[0,900]);
  assert.equal(f.focused(),null);
});

test('block output positions expire on close, replacement, epoch changes and leaving the retained panes',async()=>{
  for(const reason of ['close','revision','epoch','capacity','live']){
    const f=outputReadingFixture(),[area]=await f.activate(owner);
    area.scrollTop=380;
    if(reason==='live')area.scrollTop=1620;
    for(let i=0;i<(reason==='capacity'?8:1);i++){
      const [other]=await f.activate({...owner,session:String(i).repeat(32)});
      other.scrollTop=140;
    }
    if(reason==='close')f.ui.forget(owner);
    const target=reason==='epoch'?{...owner,epoch:owner.epoch+1}:owner;
    const record=reason==='revision'?{...f.record,revision:'c'.repeat(64)}:f.record;
    const [current]=await f.activate(target,[record]);
    assert.equal(current.scrollTop,1620,reason);
  }
});

test('Unified has selectable continuous output and filters only allow visible records in a batch',async()=>{
  const {get,document}=commandBlockDom();
  const records=[7,6,5,4].map(sequence=>({...block,sequence:String(sequence),revision:String(sequence).repeat(64),
    exit:sequence===5?1:sequence===6?130:0,command:'test '+sequence}));
  const blocks=installCommandBlocks(document,{
    getOwner:()=>owner,read:async()=>({...snapshot,blocks:records,bookmarked:['7'],durations_ms:{4:1250,6:999}}),
    returnToTerminal(){},
  });
  blocks.updateOwner();
  blocks.setChatPresentation(true,true,'7','unified');
  await new Promise(resolve=>setImmediate(resolve));
  const list=get('#command-block-list'),control=get('#block-filter');
  const visible=()=>list.children.filter(item=>!item.hidden).map(item=>item.dataset.sequence);
  const filter=value=>{control.value=value;control.events.change();};
  assert.deepEqual(visible(),['4','5','6','7']);
  const first=list.children[0];
  assert.equal(first.querySelector('pre').textContent,block.output.text);
  assert.equal(first.querySelector('textarea'),null);
  assert.equal(first.querySelector('.command-block-outcome').dataset.duration,'1.2 s');
  blocks.navigateCommandBlocks('select-all');
  filter('failed');
  const checked=()=>get('#command-record-export-options').children.filter(label=>label.children[0].checked);
  assert.equal(checked().length,0);
  assert.deepEqual(visible(),['5']);
  blocks.navigateCommandBlocks('select-all');
  assert.equal(checked().length,1);
  filter('slow');assert.deepEqual(visible(),['4']);
  filter('bookmarked');assert.deepEqual(visible(),['7']);
  get('#block-live').click();
  assert.equal(control.value,'all');
  blocks.setChatPresentation(true,true,'7','block');
  assert.equal(list.children[0],first);
  assert.equal(first.querySelector('textarea').value,block.output.text);
  assert.equal(first.querySelector('pre'),null);
});

test('Unified starts at the latest command, steps back to Live, then navigates measured headings after manual scroll',async()=>{
  const {get,document}=commandBlockDom();
  const rows=[7,6,5,4].map(sequence=>({...block,sequence:String(sequence),revision:String(sequence).repeat(64)}));
  let live=0;
  const blocks=installCommandBlocks(document,{
    getOwner:()=>owner,read:async()=>({...snapshot,blocks:rows}),
    returnToTerminal(){live++;},
  });
  blocks.updateOwner();blocks.setChatPresentation(true,true,'7','unified');
  await new Promise(resolve=>setImmediate(resolve));
  const list=get('#command-block-list'),previous=get('#block-older'),next=get('#block-newer');
  const active=()=>list.children.find(node=>node.dataset.current==='true')?.dataset.sequence;
  assert.equal(next.disabled,true);
  previous.click();assert.equal(active(),'7');
  assert.equal(next.disabled,false);
  next.click();assert.equal(live,1);assert.equal(active(),undefined);
  Object.assign(list,{scrollTop:158,scrollHeight:740,clientHeight:250,getBoundingClientRect:()=>({top:100})});
  for(const [index,card] of list.children.entries()){
    card.querySelector('summary').getBoundingClientRect=()=>({top:100+100*index-list.scrollTop,height:22});
  }
  list.events.scroll();
  previous.click();assert.equal(active(),'5');
  list.events.wheel({deltaY:14,ctrlKey:true});assert.equal(active(),'5');
  list.events.wheel({deltaY:14});assert.equal(active(),undefined);
  next.click();assert.equal(active(),'6');
  list.events.wheel({deltaY:-50});
  list.scrollTop=0;list.events.scroll();
  previous.click();assert.equal(active(),'4');
  assert.equal(previous.disabled,true);
});

test('rerun reviews only one exact live revision and a cancelled or late review never moves focus',async()=>{
  const {get,document}=commandBlockDom();
  const rows=[7,6,5].map(n=>({...block,sequence:String(n),revision:String(n).repeat(64),
    command:n===6?'two\nlines':block.command}));
  const calls=[];
  let live=0,active=owner,resolve,allowed=true;
  const blocks=installCommandBlocks(document,{
    getOwner:()=>active,read:async()=>({...snapshot,blocks:rows,restored:['5']}),
    canRerun:()=>allowed,returnToTerminal(){live++;},
    reviewRerun:(...args)=>{calls.push(args);return new Promise(done=>{resolve=done;});},
  });
  blocks.updateOwner();blocks.setChatPresentation(true,true,'7','unified');
  await new Promise(done=>setImmediate(done));
  const [old,multi,latest]=get('#command-block-list').children;
  assert.equal(old.querySelector('.command-block-rerun'),null);
  assert.equal(multi.querySelector('.command-block-rerun'),null);
  const button=latest.querySelector('.command-block-rerun');
  const key=extra=>latest.querySelector('summary').events.keydown({
    key:'Enter',ctrlKey:true,preventDefault(){},...extra,
  });
  key();assert.equal(calls.length,0);
  blocks.navigateCommandBlocks('previous');
  key({isComposing:true});key({repeat:true});key({altKey:true});key({shiftKey:true});
  allowed=false;key();assert.equal(blocks.canReviewRerun(),false);
  allowed=true;
  assert.equal(calls.length,0);
  key();key();button.click();
  assert.equal(button.disabled,true);
  assert.deepEqual(calls,[[owner,{sequence:'7',revision:rows[0].revision}]]);
  resolve(false);await new Promise(done=>setImmediate(done));
  assert.equal(live,0);assert.equal(button.disabled,false);
  blocks.navigateCommandBlocks('select-all');
  button.click();key();assert.equal(calls.length,1);
  blocks.goLive();button.click();
  resolve(true);await new Promise(done=>setImmediate(done));
  assert.equal(live,2);
  button.click();active=null;blocks.updateOwner();
  resolve(true);await new Promise(done=>setImmediate(done));
  assert.equal(live,2);assert.equal(calls.length,3);
});

test('a focused heading supports Ctrl+arrows and typing returns the first character to the original prompt',async()=>{
  const {get,document}=commandBlockDom();
  const rows=[block,{...block,sequence:'3',revision:'b'.repeat(64)}];
  const typed=[];
  let live=0;
  const blocks=installCommandBlocks(document,{
    getOwner:()=>owner,read:async()=>({...snapshot,blocks:rows}),
    returnToTerminal(){live++;},
    typeAtPrompt:(target,event)=>{typed.push([target,event.key]);return true;},
  });
  blocks.updateOwner();blocks.setChatPresentation(true,true,'4','unified');
  await new Promise(done=>setImmediate(done));
  blocks.navigateCommandBlocks('previous');
  const [old,latest]=get('#command-block-list').children;
  const key=(card,key,extra={})=>card.querySelector('summary').events.keydown({key,preventDefault(){},...extra});
  key(latest,'ArrowUp',{ctrlKey:true});assert.equal(old.dataset.current,'true');
  key(old,'ArrowDown',{ctrlKey:true});assert.equal(latest.dataset.current,'true');
  key(latest,' ');key(latest,'Dead');key(latest,'p',{isComposing:true});
  key(latest,'r',{repeat:true});key(latest,'q',{ctrlKey:true});key(old,'x');key(latest,'文');
  assert.deepEqual(typed,[[owner,'文']]);assert.equal(live,1);
});

test('the first Shift+PageUp extends from the live timeline cursor and keeps its anchor',async()=>{
  const {get,document}=commandBlockDom();
  const rows=Array.from({length:24},(_,i)=>({...block,sequence:String(24-i),revision:(24-i).toString(16).padStart(64,'0')}));
  const blocks=installCommandBlocks(document,{getOwner:()=>owner,read:async()=>({...snapshot,blocks:rows}),returnToTerminal(){}});
  blocks.updateOwner();blocks.setChatPresentation(true,true,'24','unified');
  await new Promise(resolve=>setImmediate(resolve));
  const rail=get('#block-timeline');
  const extend=key=>rail.events.keydown({key,shiftKey:true,preventDefault(){}});
  const selected=()=>rail.children.flatMap((mark,i)=>mark.dataset.included==='true'?[i+1]:[]);
  assert.equal(rail.attributes['aria-valuenow'],'24');
  extend('PageUp');
  assert.deepEqual(selected(),[14,15,16,17,18,19,20,21,22,23,24]);
  extend('ArrowRight');
  assert.deepEqual(selected(),[15,16,17,18,19,20,21,22,23,24]);
});

test('timeline selects exact chronological ranges, verifies clipboard bytes and compares the two chosen outputs',async()=>{
  const {get,document,focused}=commandBlockDom();
  const rows=[7,6,5,4].map(sequence=>({...block,sequence:String(sequence),revision:String(sequence).repeat(64),
    exit:sequence===5?1:0,command:'test '+sequence}));
  const copies=[],comparisons=[];
  let retained=rows;
  const blocks=installCommandBlocks(document,{
    getOwner:()=>owner,read:async()=>({...snapshot,blocks:retained}),
    copyText:text=>copies.push(text),returnToTerminal(){},
    compare:async(_owner,before,after)=>{
      comparisons.push([before.sequence,after.sequence]);
      return {owner,reviewId:'87dea754-7433-48a5-9c44-bcaf5137a207',complete:true,summary:'changed',comparison:'-old\n+new\n'};
    },
  });
  blocks.updateOwner();blocks.setChatPresentation(true,true,'7','unified');
  await new Promise(resolve=>setImmediate(resolve));
  const rail=get('#block-timeline');
  rail.getBoundingClientRect=()=>({top:0,bottom:15,left:0,right:400,width:400});
  const pointer=(type,x)=>rail.events[type]({clientX:x,clientY:8,pointerId:6,button:0,preventDefault(){}});
  assert.equal(rail.hidden,false);assert.equal(rail.children.length,4);
  assert.equal(rail.children[1].dataset.outcome,'failed');
  pointer('pointerdown',360);pointer('pointermove',240);
  assert.match(get('#block-timeline-tip').textContent,/2 selected/);
  pointer('pointerup',240);
  assert.equal(get('#block-compare').disabled,false);
  await get('#block-copy-command').click();
  assert.deepEqual(copies,['test 6\ntest 7']);
  await blocks.copyCommands(true);
  assert.deepEqual(copies,['test 6\ntest 7','test 6']);
  await get('#block-compare').click();
  assert.deepEqual(comparisons,[['6','7']]);
  assert.equal(focused(),get('#command-review-diff'));
  retained=rows.slice(1);
  await blocks.copyCommands();
  assert.equal(copies.length,2,'eviction rejects the entire copy');
  pointer('pointerdown',50);
  const filter=get('#block-filter');filter.value='failed';filter.events.change();
  pointer('pointerup',340);
  assert.equal(rail.hidden,true);
  assert.equal(blocks.canCopyCommands(),false,'filter changes retire pending drags');
  filter.value='all';filter.events.change();
  rail.events.keydown({key:'Home',preventDefault(){}});
  rail.events.keydown({key:'ArrowRight',shiftKey:true,preventDefault(){}});
  await blocks.copyCommands();
  assert.deepEqual(copies,['test 6\ntest 7','test 6','test 4\ntest 5']);
  blocks.setChatPresentation(true,true,'7','block');assert.equal(rail.hidden,true);
});

test('one repeated command finds the exact prior run without passing an unavailable closer match',()=>{
  const rows=[1,2,3,4,5].map(i=>{
    const record={...block,sequence:String(i),revision:String(i).repeat(64),execution_id:'run-'+i};
    if(i===4)record.command+=' ';
    if(i===3)record.cwd+='/another';
    return {...record,record};
  });
  const resolve=(chosen=[rows[4]],visible=()=>true)=>comparisonTarget(rows,chosen,visible);
  assert.deepEqual(resolve().records.map(r=>r.sequence),['2','5']);
  assert.deepEqual(resolve([rows[4],rows[2]]).records.map(r=>r.sequence),['3','5']);
  for(const stale of [[],[rows[4],rows[0],rows[1]],[{...rows[4],revision:'0'.repeat(64)}],[rows[0]]]){
    assert.ok(resolve(stale).reason);
  }
  assert.match(resolve(undefined,r=>r.sequence!=='2').reason,/#2.*hidden/);
  for(const kind of ['byte_limit','screen_operation']){
    rows[1].record.output={kind};
    assert.match(resolve().reason,/No text capture for #2/);
  }
  for(const cwd of [null,'','  ']){
    rows[4].record.cwd=rows[0].record.cwd=cwd;
    assert.match(resolve().reason,/folder is unknown/);
  }
});

test('frozen run details quote command controls and carry the comparison bounds',()=>{
  const record={...block,command:'echo 文\n\t\u202erevision',cwd:'\u2028/path',exit:143};
  const other={...block,sequence:'5',revision:'f'.repeat(64),exit:0};
  const result=comparisonDetails([{...record,restored:true},{...other,elapsed:'331 ms'}],[record,other],
    {complete:false,summary:'limit',comparison:'-a\n+b\n'});
  assert.equal(result.title,'#4 · Exit 143 · interrupted → #5 · Exit 0');
  assert.ok(result.report.includes('echo 文\\n\\t\\u{202e}revision'));
  assert.doesNotMatch(result.report,/[\u2028\u202e]/);
  assert.match(result.report,/restored[\s\S]*observed 331 ms[\s\S]*limit · partial comparison\n\n-a\n\+b\n$/);
});

const comparisonHeader='--- Earlier retained output\n+++ Later retained output\n';

// Exercise the single-mark fallback with real text boundaries and colored
// lines, even on Node where CSS Custom Highlight is not available.
function comparisonFixture(text,before='',after=''){
  const {document,get,focused}=commandBlockDom();
  const review=id=>get('#command-review-'+id);
  const create=document.createElement;
  function body(node){
    Object.defineProperty(node,'textContent',{
      set(value){this.children=[value];},
      get(){return this.children.map(child=>typeof child==='string'?child:child.textContent).join('');},
    });
    node.replaceChildren=function(...children){this.children=children;};
    node.nodeType=1;
    return node;
  }
  document.createElement=tag=>body(create(tag));
  for(const id of ['diff','left','right'])body(review(id));
  const navigation=installComparisonNavigation(document),query=review('query');
  const render=(diff,a=before,b=after)=>navigation.render(diff,...[a,b].map(value=>({...block,output:{kind:'text',text:value}})));
  render(text);
  query.select=()=>{query.selected=true;};
  const key=(key,flags={})=>{
    let prevented=false;
    navigation.keydown({key,target:query,preventDefault(){prevented=true;},stopPropagation(){},...flags});
    return prevented;
  };
  const search=value=>{query.value=value;query.events.input();};
  const count=()=>review('matches').textContent;
  const marks=()=>['diff','left','right'].flatMap(id=>review(id).children.flatMap(node=>
    node?.tagName==='SPAN'?node.children:node)).filter(node=>node?.tagName==='MARK').map(node=>node.textContent);
  return {review,navigation,query,key,search,count,marks,render,focused};
}

test('comparison find respects literal Unicode and preserves colored changes and exact diff text',()=>{
  const text=comparisonHeader+'@@ -1,2 +1,2 @@\n-🧪.[TEST]\n+文.[test]\n same\n';
  const h=comparisonFixture(text);
  assert.equal(h.key('f',{ctrlKey:true,target:h.review('diff')}),true);
  assert.equal(h.focused(),h.query);
  assert.equal(h.query.selected,true);
  h.search('.[test]');
  assert.equal(h.count(),'1 / 2 · Line 4');
  assert.deepEqual(h.marks(),['.[TEST]']);
  h.key('Enter');
  assert.deepEqual(h.marks(),['.[test]']);
  h.search('.[test]');
  h.key('F7');
  assert.equal(h.count(),'2 / 2 · Line 5');
  assert.equal(h.review('diff').children[4].dataset.current,'true');
  assert.deepEqual(h.marks(),['.[test]']);
  h.key('F3',{shiftKey:true});
  assert.deepEqual(h.marks(),['.[TEST]']);
  assert.equal(h.review('diff').textContent,text);
  h.search('missing');
  assert.equal(h.count(),'No matches');
  assert.ok(h.review('find-next').disabled);
  assert.deepEqual(h.marks(),[]);
  assert.equal(h.review('diff').textContent,text);
});

test('Both outputs searches the captures independently and returns focus to the active side on Escape',()=>{
  const h=comparisonFixture(' identical 文\n','old\n文','文\nnew');
  assert.equal(h.review('changes').hidden,true);
  h.search('文');
  assert.equal(h.count(),'1 / 1 · Line 1');
  h.review('source').click();
  assert.equal(h.count(),'1 / 2 · Before 2');
  h.review('find-prev').click();
  assert.equal(h.count(),'2 / 2 · After 1');
  h.review('find-next').click();
  assert.equal(h.count(),'1 / 2 · Before 2');
  h.key('Enter',{shiftKey:true});
  assert.equal(h.key('Escape'),true);
  assert.equal(h.focused(),h.review('right'));
  assert.equal(h.count(),'');
  assert.deepEqual(h.marks(),[]);
  assert.equal(h.query.value,'');
  h.search('文文');
  assert.equal(h.count(),'No matches');
  h.search(block.command);
  assert.equal(h.count(),'No matches');
  assert.equal(h.review('left').textContent,'old\n文');
  assert.equal(h.review('right').textContent,'文\nnew');
});

test('dense comparison hits are bounded per view and keep the second capture reachable',()=>{
  const text='a\n'.repeat(8192),h=comparisonFixture(text,text,'a');
  h.search('A');
  assert.equal(h.count(),'1 / 4096+ · Line 1');
  h.key('F3',{shiftKey:true});
  assert.equal(h.count(),'4096 / 4096+ · Line 4096');
  assert.equal(h.review('diff').children.length,3);
  assert.equal(h.review('diff').textContent,text);
  h.review('source').click();
  h.key('F3',{shiftKey:true});
  assert.equal(h.count(),'4097 / 4097+ · After 1');
  assert.deepEqual(h.marks(),['a']);
  assert.equal(h.review('left').textContent,text);
  h.render('unrelated');
  assert.equal(h.query.value,'');
  assert.equal(h.count(),'');
  assert.deepEqual(h.marks(),[]);
  assert.equal(h.review('outputs').hidden,true);
});

test('comparison IME commits on keyup without navigating stale matches or switching views',()=>{
  const h=comparisonFixture('中中\n文');
  h.search('中');
  h.query.events.compositionstart();
  h.query.value='拼';
  h.query.events.input({isComposing:true});
  h.query.events.compositionend({data:''});
  h.query.value='文';
  h.query.events.input();
  for(const key of ['Enter','F3','F7','Escape'])assert.equal(h.key(key),false);
  h.review('find-next').click();
  h.review('source').click();
  assert.ok(h.review('outputs').hidden);
  assert.ok(h.review('find-prev').disabled);
  assert.equal(h.count(),'1 / 2 · Line 1');
  h.query.events.keyup({key:'Enter'});
  assert.equal(h.count(),'1 / 1 · Line 2');
  assert.deepEqual(h.marks(),['文']);
  h.query.value='中';
  h.key('F3');
  assert.equal(h.count(),'1 / 1 · Line 2');
  h.query.events.input();
  for(const flags of [{repeat:true},{keyCode:229},{ctrlKey:true},{altKey:true},{metaKey:true},{defaultPrevented:true}])h.key('F3',flags);
  assert.equal(h.count(),'1 / 2 · Line 1');
});

test('comparison blur fallback and late input cannot restore a retired query',async()=>{
  const h=comparisonFixture('中中\n文');
  h.query.value='文';
  h.query.events.input({isComposing:true});
  h.query.events.blur();
  await new Promise(resolve=>setTimeout(resolve,210));
  assert.equal(h.count(),'1 / 1 · Line 2');
  h.query.events.compositionstart();
  h.query.events.compositionend({data:''});
  h.navigation.reset();
  h.search('中');
  await new Promise(resolve=>setTimeout(resolve,210));
  assert.equal(h.query.value,'');
  assert.equal(h.count(),'');
  assert.deepEqual(h.marks(),[]);
  assert.ok(h.review('find-next').disabled);
});

test('closing a comparison keeps WebKit preedit private and cancels any delayed navigation',async()=>{
  const {get,document}=commandBlockDom();
  const rows=[7,6].map(n=>({...block,sequence:String(n),revision:String(n).repeat(64)}));
  const api=installCommandBlocks(document,{
    getOwner:()=>owner,read:async()=>({...snapshot,blocks:rows}),returnToTerminal(){},
    compare:async()=>({owner,reviewId:'87dea754-7433-48a5-9c44-bcaf5137a207',complete:true,summary:'identical',comparison:'文'}),
  });
  api.updateOwner();api.setChatPresentation(true,true,'7','unified');
  await new Promise(setImmediate);
  get('#command-block-previous').click();
  await api.openFromCommand('compare');
  const tools=get('#command-block-tools'),field=get('#command-review-query'),review=get('#command-review');
  field.closest=()=>tools.open?null:tools;
  field.value='private';
  field.events.input();
  assert.equal(get('#command-review-matches').textContent,'No matches');
  field.events.compositionstart();
  field.events.compositionend({data:''});
  review.events.keydown({key:'Escape',target:field});
  assert.equal(tools.open,true);
  get('#command-review-close').click();
  assert.equal(tools.open,false);
  assert.equal(field.value,'');
  field.value='late private text';
  field.events.input();
  assert.equal(field.value,'');
  assert.equal(get('#command-review-matches').textContent,'');
});

test('change groups count native rows independently of headings, repeated text and missing newlines',()=>{
  const diff=comparisonHeader+'[Earlier output is partial: capture or comparison input limit reached.]\n'+
    '@@ -1,5 +1,5 @@\n same\n+same\n same\n-same\n same\n--- 文\n\\ No newline at end of compared text\n+++ 文\n';
  const groups=comparisonChanges(diff);
  assert.deepEqual(groups.map(({start,end,first,last,before,after,removed,added})=>
    [diff.slice(start,end),first,last,before,after,removed,added]),[
    ['+same\n',5,5,1,1,0,1],
    ['-same\n',7,7,2,3,1,0],
    ['--- 文\n\\ No newline at end of compared text\n+++ 文\n',9,11,4,4,1,1],
  ]);
});

test('change navigation stops at display limits and ignores empty or unsupported reports',()=>{
  const diff=comparisonHeader+'@@ -0,0 +1,4 @@\n+🧪\n+trunc\n[Comparison display clipped]\n+unseen\n';
  const [group]=comparisonChanges(diff);
  assert.equal(diff.slice(group.start,group.end),'+🧪\n+trunc\n');
  assert.equal(group.added,2);
  for(const body of ['','-a\n+b\n','@@ -1,1 +1,1 @@\n same\n[Identical]\n',
    '@@ -0,0 +1,4097 @@\n'+'+x\n'.repeat(4097)]){
    assert.deepEqual(comparisonChanges(comparisonHeader+body),[]);
  }
});

test('frozen change navigation wraps across both outputs and leaves the original copy intact',async()=>{
  const {get,document}=commandBlockDom(),copies=[];
  const rows=[7,6].map(n=>({...block,sequence:String(n),revision:String(n).repeat(64),
    output:{kind:'text',text:n===7?'same\nnew\nend\n':'old\nother\nsame\nend\n'}}));
  const diff=comparisonHeader+'@@ -1,4 +1,3 @@\n-old\n-other\n same\n+new\n end\n';
  let active=owner;
  const blocks=installCommandBlocks(document,{
    getOwner:()=>active,read:async()=>({...snapshot,blocks:rows}),returnToTerminal(){},copyText:text=>copies.push(text),
    compare:async()=>({owner,reviewId:'87dea754-7433-48a5-9c44-bcaf5137a207',complete:true,summary:'changes',comparison:diff}),
  });
  blocks.updateOwner();blocks.setChatPresentation(true,true,'7','unified');
  await new Promise(resolve=>setImmediate(resolve));
  get('#command-block-previous').click();
  await blocks.openFromCommand('compare');
  const review=id=>get('#command-review-'+id);
  const current=()=>review('diff').children.filter(line=>line.dataset.current).map(line=>line.textContent);
  function press(options={}){
    let prevented=false;
    get('#command-review').events.keydown({key:'F7',...options,preventDefault(){prevented=true;},stopPropagation(){}});
    return prevented;
  }
  assert.equal(review('position').textContent,'2 changes');
  for(const options of [{isComposing:true},{keyCode:229},{ctrlKey:true},{altKey:true},{metaKey:true},{defaultPrevented:true}]){
    assert.equal(press(options),false);
  }
  assert.deepEqual(current(),[]);
  assert.equal(press({shiftKey:true}),true);
  assert.equal(review('position').textContent,'2 / 2 · Before — · After 2');
  assert.deepEqual(current(),['+new\n']);
  review('next').click();
  assert.deepEqual(current(),['-old\n','-other\n']);
  review('source').click();
  assert.equal(review('position').textContent,'1 / 2 · Before 1–2 · After —');
  assert.deepEqual(current(),[]);
  assert.equal(review('left').textContent,rows[1].output.text);
  assert.equal(review('right').textContent,rows[0].output.text);
  press();
  review('source').click();
  assert.deepEqual(current(),['+new\n']);
  review('previous').click();
  await review('copy').click();await review('report').click();
  assert.equal(copies[0],diff);
  assert.ok(copies[1].endsWith(diff));
  active=null;blocks.updateOwner();
  assert.equal(review('changes').hidden,true);
  assert.equal(review('position').textContent,'');
  assert.equal(press(),false);
});

test('large plain comparisons navigate without allocating one span per line and reset on replacement',()=>{
  const {get,document}=commandBlockDom();
  const navigation=installComparisonNavigation(document);
  const diff=comparisonHeader+'@@ -1,4095 +1,4096 @@\n'+' same\n'.repeat(4095)+'+尾\n';
  const run={...block,output:{kind:'text',text:'same\n'.repeat(4095)}};
  navigation.render(diff,run,{...run,output:{kind:'text',text:run.output.text+'尾\n'}});
  const body=get('#command-review-diff');
  assert.equal(body.textContent,diff);
  assert.equal(body.children.length,0);
  get('#command-review-next').click();
  assert.equal(get('#command-review-position').textContent,'1 / 1 · Before — · After 4096');
  get('#command-review-source').click();
  navigation.render(comparisonHeader+'@@ -1,1 +1,1 @@\n 文\n',block,block);
  assert.equal(get('#command-review-changes').hidden,true);
  assert.equal(get('#command-review-outputs').hidden,true);
  assert.equal(body.hidden,false);
});

test('single selection freezes a verified repeated run and never accepts a delayed result for another selection',async()=>{
  const {get,document}=commandBlockDom();
  const rows=[7,6,5].map(n=>({...block,sequence:String(n),revision:String(n).repeat(64),exit:n===7?0:1}));
  const pairs=[],copies=[];
  let release;
  const blocks=installCommandBlocks(document,{
    getOwner:()=>owner,read:async()=>({...snapshot,blocks:rows,durations_ms:{7:274}}),
    returnToTerminal(){},copyText:text=>copies.push(text),
    compare:(_owner,before,after)=>{
      pairs.push([before.sequence,after.sequence]);
      return new Promise(done=>{release=()=>done({owner,reviewId:'87dea754-7433-48a5-9c44-bcaf5137a207',
        complete:true,summary:'one change',comparison:'-a\n+b\n'});});
    },
  });
  blocks.updateOwner();blocks.setChatPresentation(true,true,'7','unified');
  await new Promise(resolve=>setImmediate(resolve));
  const previous=get('#command-block-previous'),quick=get('#block-compare');
  previous.click();
  assert.equal(quick.hidden,false);assert.match(quick.title,/previous run #6/);
  const pending=quick.click();
  previous.click();release();await pending;
  assert.match(get('#command-review-status').textContent,/changed/);
  assert.equal(get('#command-review').dataset.reviewId,undefined);
  const second=blocks.openFromCommand('compare');
  release();await second;
  assert.deepEqual(pairs,[['6','7'],['5','6']]);
  await get('#command-review-copy').click();await get('#command-review-report').click();
  assert.equal(copies[0],'-a\n+b\n');
  assert.match(copies[1],/#5 · Exit 1[\s\S]*#6 · Exit 1[\s\S]*-a\n\+b\n$/);
  assert.doesNotMatch(copies[1],/#7/);
});

test('a held record button cannot act on a selection expanded before release',async()=>{
  const {get,document}=commandBlockDom(),calls=[];
  const next={...block,sequence:'5',revision:'b'.repeat(64),command:'second'};
  const record=(...args)=>calls.push(args);
  const blocks=installCommandBlocks(document,{
    getOwner:()=>owner,read:async()=>({...snapshot,blocks:[next,block],visibility_revision:'1',can_undo_clear:false}),
    changeVisibility:record,prepareBatch:record,insertBatch:record,exportRecords:record,copyText:record,
    returnToTerminal(){},
  });
  blocks.updateOwner();blocks.setChatPresentation(true,true,'5','block');await new Promise(setImmediate);
  const list=get('#command-block-list');
  for(const id of ['command-record-export-json','command-record-export-markdown','command-record-collapse',
    'command-record-expand','command-record-batch-review','block-review','block-copy-command','block-remove']){
    const open=id!=='command-record-expand';
    const summary=list.children[0].querySelector('summary');
    summary.events.click({detail:1,preventDefault(){}});
    summary.events.click({ctrlKey:true,preventDefault(){}});
    for(const card of list.children)card.open=open;
    const button=get('#'+id);
    assert.equal(button.disabled,false,id);
    button.events.pointerdown();
    button.events.keydown({key:' '});
    blocks.navigateCommandBlocks('select-all');
    button.events.keydown({key:' ',repeat:true});
    let cancelled=false;
    button.events.keyup({key:' ',preventDefault(){cancelled=true;}});
    assert.ok(cancelled,id);
    await button.events.click({detail:1});
    assert.deepEqual(calls,[],id);
    assert.equal(get('#block-clear-review').open,false,id);
    assert.ok(list.children.every(card=>card.open===open),id);
  }
  const copy=get('#block-copy-command');
  list.children[0].querySelector('summary').events.click({detail:1,preventDefault(){}});
  copy.events.pointerdown();
  blocks.navigateCommandBlocks('newest');
  await copy.events.click({detail:1});
  assert.deepEqual(calls,[],'the number of targets is unchanged but the current record changed');
  copy.events.pointerdown();await copy.events.click({detail:1});
  assert.deepEqual(calls,[[next.command]]);
});

test('record presses check exact targets while keeping fresh keyboard and pointer activations',async()=>{
  const {get,document}=commandBlockDom(),writes=[];
  let active=owner;
  const blocks=installCommandBlocks(document,{
    getOwner:()=>active,read:async()=>({...snapshot,owner:active}),returnToTerminal(){},
    exportRecords:async(attachment,records)=>{
      writes.push([attachment,records]);return {count:records.length,path:'records.json'};
    },
  });
  const button=get('#command-record-export-json'),press=()=>button.events.pointerdown();
  const release=async(detail=1)=>{button.events.click({detail});await new Promise(setImmediate);};
  async function load(){
    blocks.updateOwner();blocks.openFromCommand('browse');await new Promise(setImmediate);
  }
  await load();
  press();blocks.navigateCommandBlocks('select-all');await release();
  press();button.events.pointercancel();await release();
  press();button.events.keydown({key:' '});
  active={...owner,generation:4};
  await load();blocks.navigateCommandBlocks('select-all');
  await release();
  let cancelled=false;
  button.events.keyup({key:' ',preventDefault(){cancelled=true;}});
  assert.ok(cancelled);
  assert.deepEqual(writes,[]);
  press();await get('#command-block-refresh').click();await release();
  button.events.keydown({key:' '});
  button.events.keyup({key:' ',preventDefault(){assert.fail('unchanged native Space activation');}});
  await release(0);
  const expected=[active,[{sequence:block.sequence,revision:block.revision}]];
  assert.deepEqual(writes,[expected,expected]);
});

test('record filter finds a long literal suffix without hiding selections or exporting a different revision',async()=>{
  const {get,document,focused}=commandBlockDom();
  Object.defineProperty(document,'activeElement',{get:focused});
  const prefix='x'.repeat(128)+'中🚀'+'a'.repeat(90);
  const older={...block,command:prefix+'echo [old].* 雪'};
  const newer={...block,sequence:'5',revision:'b'.repeat(64),command:prefix+'echo [new].* 雪'};
  const writes=[];
  let reads=0;
  const blocks=installCommandBlocks(document,{
    getOwner:()=>owner,read:async()=>{reads++;return {...snapshot,blocks:[newer,older]};},
    exportRecords:async(attachment,records,format)=>{
      writes.push({attachment,records,format});return {count:records.length,path:'records.json'};
    },returnToTerminal(){},
  });
  blocks.updateOwner();blocks.openFromCommand('browse');await new Promise(setImmediate);
  const [first,second]=get('#command-record-export-options').children;
  const [a,description]=first.children,[b]=second.children;
  assert(!description.textContent.includes('new'));
  assert(!/[\uD800-\uDBFF]…/.test(description.textContent),'never split an astral character');
  const input=get('#command-record-filter'),count=get('#command-record-count');
  const type=value=>{input.value=value;input.events.input();};
  const key=key=>input.events.keydown({key,preventDefault(){},stopPropagation(){}});
  type('[OLD].*');
  assert(first.hidden&&!second.hidden);
  assert.equal(second.querySelector('mark').textContent,'[old].*');
  key('Enter');assert.equal(focused(),b);
  b.checked=true;b.events.change();
  type('NEW');
  assert(!first.hidden&&!second.hidden);
  assert.match(count.textContent,/1 match · 1 selected · 1 selected outside results/);
  assert.equal(first.querySelector('mark').textContent,'new');
  key('ArrowDown');assert.equal(focused(),a);
  a.checked=true;a.events.change();
  type('nothing here');key('Enter');
  assert.equal(focused(),input,'Enter cannot activate a checked row outside the search');
  assert.match(count.textContent,/0 matches · 2 selected/);
  assert.equal(reads,1);assert.equal(writes.length,0);
  get('#command-record-export-json').click();await new Promise(setImmediate);
  assert.deepEqual(writes,[{attachment:owner,format:'json',records:[older,newer].map(({sequence,revision})=>({sequence,revision}))}]);
  b.focus();b.checked=false;b.events.change();
  assert(second.hidden);assert.equal(focused(),input);
  key('Escape');assert.equal(input.value,'');assert(!second.hidden);
  assert(a.checked&&!b.checked);
  assert.equal(first.children[0],a);assert.equal(a.dataset.revision,newer.revision);
});

test('Select matches respects the timeline, maintains mixed state and leaves other revisions checked',async()=>{
  const {get,document}=commandBlockDom();
  const records=[5,4,3,2].map(n=>({...block,sequence:String(n),revision:String(n).repeat(64),
    exit:n===3?0:1,command:n===4?'pwd':'test [abc]'}));
  const blocks=installCommandBlocks(document,{
    getOwner:()=>owner,read:async()=>({...snapshot,blocks:records}),returnToTerminal(){},
  });
  blocks.updateOwner();blocks.openFromCommand('browse');await new Promise(setImmediate);
  const filter=get('#block-filter'),input=get('#command-record-filter'),all=get('#command-record-matches');
  const labels=get('#command-record-export-options').children;
  const checked=()=>labels.filter(label=>label.children[0].checked).map(label=>label.children[0].dataset.revision[0]);
  const toggle=(box,value)=>{box.checked=value;box.events.change();};
  assert(get('#command-record-match-label').hidden&&all.disabled);
  filter.value='failed';filter.events.change();
  toggle(labels[1].children[0],true);
  input.value='[ABC]';input.events.input();
  assert(!get('#command-record-match-label').hidden&&!all.disabled&&!all.checked&&!all.indeterminate);
  toggle(labels[3].children[0],true);
  assert(all.indeterminate&&!all.checked);
  toggle(all,true);
  assert.deepEqual(checked(),['5','4','2']);assert(all.checked&&!all.indeterminate);
  assert.equal(get('#command-record-count').textContent,'2 matches · 3 selected · 1 selected outside results');
  toggle(all,false);
  assert.deepEqual(checked(),['4']);assert(!all.indeterminate&&!all.checked);
  input.events.compositionstart();assert(all.disabled);
  input.value='未提交';toggle(all,true);
  assert.deepEqual(checked(),['4']);
  input.events.compositionend({data:'未提交'});assert(all.disabled);
  input.value='pwd';input.events.input();assert(all.checked&&!all.disabled);
  get('#command-record-filter-clear').click();
  assert(get('#command-record-match-label').hidden&&all.disabled);
  assert.deepEqual(checked(),['4']);
});

test('filtered selection is atomic at the retention limit and only explicit cleanup drops unavailable choices',async()=>{
  const {get,document}=commandBlockDom();
  const make=n=>({...block,sequence:String(n),revision:String(n).padStart(64,'0'),command:'test '+n});
  let records=[make(2),make(1)],finish;
  const blocks=installCommandBlocks(document,{
    getOwner:()=>owner,read:async()=>({...snapshot,blocks:records}),returnToTerminal(){},
    exportRecords:(_owner,chosen)=>new Promise(resolve=>{
      assert.deepEqual(chosen.map(record=>record.sequence),records.map(record=>record.sequence));
      finish=()=>resolve({count:64,path:'batch.md'});
    }),
  });
  blocks.updateOwner();blocks.openFromCommand('browse');await new Promise(setImmediate);
  const input=get('#command-record-filter'),all=get('#command-record-matches');
  const stale=get('#command-record-uncheck-retired'),save=get('#command-record-export-markdown');
  const options=get('#command-record-export-options');
  const selected=()=>options.children.filter(label=>label.children[0].checked).length;
  const select=()=>{all.checked=true;all.events.change();};
  input.value='test';input.events.input();select();
  assert.equal(selected(),2);assert(stale.hidden);
  records=Array.from({length:64},(_,index)=>make(66-index));
  await get('#command-block-refresh').click();
  assert(save.disabled&&!stale.hidden&&!all.checked&&!all.indeterminate);
  const first=options.children[2].children[0];
  first.checked=true;first.events.change();
  assert(all.indeterminate);
  select();
  assert.equal(selected(),3);assert(!all.checked&&all.indeterminate);
  assert.match(get('#command-record-export-status').textContent,/64 commands/);
  stale.click();
  assert(stale.hidden&&!save.disabled);
  assert.equal(selected(),1);assert.equal(options.children[0].children[0],first);
  select();assert.equal(selected(),64);
  const exporting=save.click();
  assert(all.disabled);
  all.checked=false;all.events.change();
  assert(all.checked&&selected()===64);
  finish();await exporting;
  assert(!all.disabled&&all.checked);
  all.checked=false;all.events.change();
  assert.equal(selected(),0);assert(save.disabled);
});

test('a CRLF query result stays visible after eviction and unchecking the last record focuses Refresh',async()=>{
  const {get,document,focused}=commandBlockDom();
  Object.defineProperty(document,'activeElement',{get:focused});
  let retained=[{...block,command:'echo one\r\ntwo\tthree'}];
  const blocks=installCommandBlocks(document,{
    getOwner:()=>owner,read:async()=>({...snapshot,blocks:retained}),returnToTerminal(){},exportRecords(){},
  });
  blocks.updateOwner();blocks.openFromCommand('browse');await new Promise(setImmediate);
  const input=get('#command-record-filter'),options=get('#command-record-export-options');
  input.value='one two three';input.events.input();
  assert.equal(options.querySelector('mark').textContent,input.value);
  const checkbox=options.querySelector('input');
  checkbox.checked=true;checkbox.events.change();
  retained=[];
  const refresh=get('#command-block-refresh');
  await refresh.click();
  const retired=options.querySelector('input');
  assert.notEqual(retired,checkbox);assert(retired.checked);assert(!retired.parent.hidden);
  assert(get('#command-record-export-json').disabled);
  retired.focus();retired.checked=false;retired.events.change();
  assert(get('#command-record-export').hidden);
  assert.equal(focused(),refresh);
});

test('the record filter waits for IME and discards its query and stale controls on owner change',async()=>{
  const {get,document}=commandBlockDom();
  let current=owner;
  const blocks=installCommandBlocks(document,{
    getOwner:()=>current,read:async()=>({...snapshot,owner:current}),returnToTerminal(){},exportRecords(){},
  });
  blocks.updateOwner();blocks.openFromCommand('browse');await new Promise(setImmediate);
  const input=get('#command-record-filter'),options=get('#command-record-export-options');
  const retired=options.children[0];
  input.events.compositionstart();
  input.value='未提交';input.events.input({isComposing:true});
  input.events.keydown({key:'Enter',preventDefault(){assert.fail('IME owns Enter');}});
  assert(!retired.hidden);
  input.events.compositionend({data:'未提交'});
  assert(retired.hidden);
  get('#command-record-filter-clear').click();
  assert(!retired.hidden);
  input.value='秘密';input.events.input();
  current={...owner,generation:3};
  blocks.updateOwner();blocks.openFromCommand('browse');await new Promise(setImmediate);
  assert.equal(input.value,'');assert(!options.children[0].hidden);
  retired.children[0].checked=true;retired.children[0].events.change();
  assert.equal(get('#command-record-export-json').disabled,true);
  assert.match(get('#command-record-count').textContent,/0 selected/);
});

test('selected-card controls and palette folding preserve capture and retire stale pane selections',async()=>{
  const {get,document,focused}=commandBlockDom();
  let active=owner;
  const second={...block,sequence:'5',revision:'b'.repeat(64),command:'second',output:{kind:'text',text:'second output\n'}};
  let retained=[second,block],reads=0,writes=0;
  const blocks=installCommandBlocks(document, {
    getOwner:()=>active,read:async attachment=>{reads++;return {owner:attachment,enabled:true,blocks:retained,bookmarked:[]};},
    exportRecords:()=>{writes++;},recall:()=>{writes++;},returnToTerminal:()=>{writes++;},
  });
  blocks.updateOwner();
  const tick=()=>new Promise(resolve=>setImmediate(resolve));
  blocks.openFromCommand('expand');await tick();
  const options=get('#command-record-export-options');
  assert.equal(focused(),options.children[0].children[0]);
  assert.match(get('#command-record-export-status').textContent,/Select retained/);
  const choose=()=>{for(const label of options.children){const checkbox=label.children[0];checkbox.checked=true;checkbox.events.change();}};
  choose();
  const cards=get('#command-block-list').children;
  assert.equal(get('#command-record-expand').disabled,false);
  get('#command-record-expand').click();
  assert.ok(cards.every(card=>card.open));
  assert.equal(cards.find(card=>card.dataset.sequence===block.sequence).querySelector('textarea').value,block.output.text);
  get('#command-record-collapse').click();
  assert.ok(cards.every(card=>!card.open));
  blocks.openFromCommand('expand');await tick();
  assert.ok(cards.every(card=>card.open),'palette acts on the selected exact retained records');
  retained=[second];
  blocks.openFromCommand('collapse');await tick();
  assert.equal(get('#command-record-collapse').disabled,true);
  assert.equal(cards.find(card=>card.dataset.sequence===second.sequence).open,true,'stale selection must not partially fold a retained card');
  assert.match(get('#command-record-export-status').textContent,/changed|retained/);
  active={...owner,generation:owner.generation+1};
  get('#command-record-expand').events.click();
  assert.equal(writes,0,'folding never sends input or requests an export');
  blocks.updateOwner();
  assert.equal(get('#command-record-export').hidden,true);
  assert.equal(get('#command-record-expand').disabled,true);
  assert.ok(reads>=3);
});

test('clear retires the selected cards, undo merges newer rows, and late mutations cannot paint a replacement pane',async()=>{
  const {get,document}=commandBlockDom();
  let active=owner,native={...snapshot,visibility_revision:'1',can_undo_clear:false,bookmarked:['4']};
  let reply;
  const calls=[];
  const blocks=installCommandBlocks(document,{
    getOwner:()=>active,read:async()=>native,
    changeVisibility:(attachment,action)=>{calls.push([attachment,action]);return new Promise(resolve=>{reply=resolve;});},
    returnToTerminal(){},
  });
  blocks.updateOwner();
  const tick=()=>new Promise(resolve=>setImmediate(resolve));
  const list=get('#command-block-list'),clear=get('#command-block-clear'),undo=get('#command-block-undo-clear');
  blocks.openFromCommand('browse');await tick();
  assert.equal(clear.disabled,false);assert.equal(undo.hidden,true);
  const option=get('#command-record-export-options').children[0].children[0];
  option.checked=true;option.events.change();
  const clearing=clear.click();
  assert.equal(clear.disabled,true);
  native={...native,blocks:[],bookmarked:[],visibility_revision:'2',can_undo_clear:true};
  reply(native);await clearing;
  assert.equal(list.children.length,0);
  assert.equal(get('#command-record-export-options').children.length,0);
  assert.equal(clear.disabled,true);assert.equal(undo.disabled,false);
  assert.match(get('#command-block-status').textContent,/cleared/);
  const newBlock={...block,sequence:'5',revision:'b'.repeat(64),command:'new completion'};
  native={...native,blocks:[newBlock]};
  await get('#command-block-refresh').click();
  assert.deepEqual(list.children.map(card=>card.dataset.sequence),['5']);
  const undoing=undo.click();
  native={...native,blocks:[newBlock,block],bookmarked:['4'],visibility_revision:'3',can_undo_clear:false};
  reply(native);await undoing;
  assert.deepEqual(list.children.map(card=>card.dataset.sequence),['5','4']);
  assert.equal(list.children[1].dataset.bookmarked,'true');
  assert.equal(undo.hidden,true);
  const stale=clear.click();
  active={...owner,generation:owner.generation+1};blocks.updateOwner();
  reply({...native,blocks:[],bookmarked:[],visibility_revision:'4',can_undo_clear:true});await stale;
  assert.equal(undo.hidden,true);assert.equal(list.children.length,0);
  assert.deepEqual(calls,[[owner,'clear'],[owner,'undo-clear'],[owner,'clear']]);
});

function loadingCommandSearch(options={}){
  const {get,document,focused}=commandBlockDom(),reads=[],scans=[];
  Object.defineProperty(document,'activeElement',{get:focused});
  const query=get('#command-block-query'),form=get('#command-block-search');
  const matches=get('#command-block-matches'),terminal=get('#ime-input');
  form.contains=target=>target===query;
  matches.contains=()=>false;
  const hit={record:{sequence:block.sequence,revision:block.revision},surface:'output',
    start:0,end:1,text:'文',label:'fixture',bookmarked:false};
  let active=owner;
  const blocks=installCommandBlocks(document,{
    getOwner:()=>active,
    read:()=>new Promise((resolve,reject)=>reads.push({resolve,reject})),
    find:async(attachment,value)=>{
      scans.push([attachment,value]);
      return {hits:[hit],scanIncomplete:false};
    },
    returnToTerminal:()=>terminal.focus(),
    ...options,
  });
  const press=key=>get('#command-block-panel').events.keydown({key,target:query,preventDefault(){}});
  terminal.focus();blocks.updateOwner();
  return {get,document,focused,blocks,query,form,matches,terminal,hit,press,reads,scans,
    changeOwner(next){active=next;blocks.updateOwner();}};
}

test('search owns typing immediately, including Escape and reopening during a single card read',async()=>{
  const {blocks,focused,terminal,query,form,matches,press,reads,scans}=loadingCommandSearch();
  blocks.setChatPresentation(true,true,'4','unified');
  blocks.toggleSearch();
  assert.equal(focused(),query);
  assert.equal(form.hidden,false);
  query.events.compositionstart();
  query.value='文';await query.events.compositionend({data:'文'});
  press('F3');await form.events.submit({preventDefault(){}});
  assert.equal(scans.length,0);
  reads[0].resolve(snapshot);await new Promise(setImmediate);
  assert.deepEqual(scans,[[owner,'文']]);
  const stale=matches.children[0].children[0];
  press('Escape');assert.equal(focused(),terminal);
  blocks.toggleSearch();press('Escape');blocks.toggleSearch();
  assert.equal(focused(),query);
  assert.equal(query.value,'文');
  assert.equal(matches.children.length,0);
  query.value='文2';await query.events.input();
  stale.click();press('F3');await form.events.submit({preventDefault(){}});
  assert.equal(reads.length,2);
  assert.equal(scans.length,1);
  press('Escape');
  reads[1].resolve(snapshot);await new Promise(setImmediate);
  assert.equal(focused(),terminal);
  assert.equal(form.hidden,true);
  assert.equal(matches.children.length,0);
  assert.equal(scans.length,1);
});

test('failed and replaced card reads cannot capture the next query or terminal',async()=>{
  const {blocks,focused,terminal,query,reads,scans,changeOwner}=loadingCommandSearch();
  blocks.setChatPresentation(true,false,null,'block');
  blocks.toggleSearch();
  assert.equal(focused(),terminal,'a running command has no visible search');
  blocks.setChatPresentation(true,true,'4','block');
  blocks.toggleSearch();
  query.value='draft';await query.events.input();
  reads[0].reject(Error('read failed'));await new Promise(setImmediate);
  assert.equal(focused(),query);
  assert.equal(query.value,'draft');
  assert.equal(scans.length,0);
  blocks.toggleSearch();blocks.toggleSearch();
  const other={session:'b'.repeat(32),epoch:4,generation:1};
  changeOwner(other);terminal.focus();
  reads[1].resolve(snapshot);await new Promise(setImmediate);
  assert.equal(focused(),terminal);
  blocks.toggleSearch();
  assert.equal(query.value,'','the new pane starts with its own draft');
  terminal.focus();reads[2].resolve({...snapshot,owner:other});await new Promise(setImmediate);
  assert.equal(focused(),terminal,'finishing a search must not refocus it');
});

test('a failed command read offers F5 in the open search and keeps its draft through retry',async()=>{
  const {get,blocks,focused,query,matches,press,reads,scans}=loadingCommandSearch();
  const status=get('#command-block-search-status');
  blocks.setChatPresentation(true,true,'4','unified');
  blocks.toggleSearch();press('Escape');blocks.toggleSearch();
  query.value='文';await query.events.input();
  reads[0].reject(Error('private path'));await new Promise(setImmediate);
  assert.equal(status.textContent,'Load failed. Press F5 to retry.');
  assert.equal(focused(),query);
  assert.equal(query.value,'文');
  assert.equal(matches.children.length,0);
  press('F5');await new Promise(setImmediate);
  assert.match(status.textContent,/Refreshing/);
  reads[1].resolve(snapshot);await new Promise(setImmediate);
  assert.equal(focused(),query);
  assert.deepEqual(scans,[[owner,'文']]);
  assert.equal(matches.children.length,1);
  assert.match(status.textContent,/1 match in/);
});

test('a read failure during preedit neither submits nor erases uncommitted text',async()=>{
  const {blocks,query,reads,scans,press}=loadingCommandSearch();
  blocks.setChatPresentation(true,true,'4','unified');
  blocks.toggleSearch();query.events.compositionstart();
  query.value='wen';await query.events.input({isComposing:true});
  reads[0].reject(Error('unavailable'));await new Promise(setImmediate);
  press('F5');await new Promise(setImmediate);
  assert.equal(query.value,'wen');
  assert.equal(reads.length,1);
  assert.equal(scans.length,0);
  query.value='文';await query.events.compositionend({data:'文'});
  assert.deepEqual(scans,[[owner,'文']]);
});

test('workspace jumps reveal the hit unless focus already moved to a different control',async()=>{
  for(const moved of [false,true]){
    const {get,blocks,hit,reads,focused}=loadingCommandSearch();
    blocks.setChatPresentation(true,true,'4','block');
    reads[0].resolve(snapshot);await new Promise(setImmediate);
    const output=get('#command-block-list').children[0].querySelector('textarea');
    output.setSelectionRange=(start,end)=>{output.selection=[start,end];};
    blocks.openFromCommand('reveal',{hit,current:()=>true});
    const field=get('#history-find-query');
    if(moved)field.focus();
    reads[1].resolve(snapshot);await new Promise(setImmediate);
    assert.equal(focused(),moved?field:output);
    assert.deepEqual(output.selection,moved?undefined:[0,1]);
  }
});

test('delayed navigation respects Find, Escape and a newer click but survives a rebuilt card',async()=>{
  for(const target of ['same','rebuilt','history-find-query','ime-input','other-card']){
    const {get,document,focused,blocks,reads}=loadingCommandSearch();
    document.body=get('body');
    blocks.setChatPresentation(true,true,'4','block');
    const initial=get('#prior-card');initial.focus();
    blocks.navigateCommandBlocks('previous');
    if(target==='rebuilt'){initial.isConnected=false;document.body.focus();}
    else if(target!=='same')get('#'+target).focus();
    reads[0].resolve(snapshot);await new Promise(setImmediate);
    const summary=get('#command-block-list').children[0].querySelector('summary');
    assert.equal(focused(),target==='same'||target==='rebuilt'?summary:get('#'+target),target);
  }
});

test('late comparison and record pickers leave focus in Find without cancelling a selected export',async()=>{
  const rows=[7,6].map(n=>({...block,sequence:String(n),revision:String(n).repeat(64)}));
  for(const action of ['compare','markdown','json','expand','collapse','export']){
    const exports=[];
    const {get,focused,blocks,reads}=loadingCommandSearch({
      compare:async()=>assert.fail('no comparison was selected'),
      exportRecords:async(target,records,format)=>{
        exports.push([target,records.length,format]);return {count:records.length,path:'output.md'};
      },
    });
    blocks.setChatPresentation(true,true,'7','block');
    reads[0].resolve({...snapshot,blocks:rows});await new Promise(setImmediate);
    if(action==='export'){
      const box=get('#command-record-export-options').children[0].children[0];
      box.checked=true;box.events.change();
    }
    blocks.openFromCommand(action==='export'?'markdown':action);
    const field=get('#history-find-query');field.focus();
    reads[1].resolve({...snapshot,blocks:rows});await new Promise(setImmediate);
    assert.equal(focused(),field,action);
    assert.deepEqual(exports,action==='export'?[[owner,1,'markdown']]:[],action);
  }
});

test('a finished comparison is retained but only focuses its diff if the reader stayed',async()=>{
  const rows=[7,6].map(n=>({...block,sequence:String(n),revision:String(n).repeat(64)}));
  for(const moved of [false,true]){
    let finish;
    const {get,focused,blocks,reads}=loadingCommandSearch({compare:()=>new Promise(resolve=>{finish=resolve;})});
    blocks.setChatPresentation(true,true,'7','unified');
    reads[0].resolve({...snapshot,blocks:rows});await new Promise(setImmediate);
    get('#command-block-previous').click();
    const comparing=blocks.openFromCommand('compare');
    const field=get('#history-find-query');
    if(moved)field.focus();
    const reviewId='87dea754-7433-48a5-9c44-bcaf5137a207';
    finish({owner,reviewId,complete:true,summary:'identical',comparison:'文'});
    await comparing;
    assert.equal(get('#command-review').dataset.reviewId,reviewId);
    assert.equal(focused(),moved?field:get('#command-review-diff'));
    assert.equal(get('#command-block-tools').dataset.comparison,moved?undefined:'true');
  }
});

test('a disabled quick comparison can blur to the body before its reply reaches WebKit',async()=>{
  const rows=[7,6].map(n=>({...block,sequence:String(n),revision:String(n).repeat(64)}));
  for(const moved of [false,true]){
    let finish;
    const {get,document,focused,blocks,reads}=loadingCommandSearch({compare:()=>new Promise(resolve=>{finish=resolve;})});
    document.body=get('body');
    blocks.setChatPresentation(true,true,'7','unified');
    reads[0].resolve({...snapshot,blocks:rows});await new Promise(setImmediate);
    get('#command-block-previous').click();
    const button=get('#block-compare');
    button.focus();
    const comparing=button.click();
    assert.equal(button.disabled,true);
    assert.equal(focused(),button);
    document.body.focus();
    if(moved)get('#history-find-query').focus();
    finish({owner,reviewId:'87dea754-7433-48a5-9c44-bcaf5137a207',complete:true,summary:'one change',comparison:'-a\n+b\n'});
    await comparing;
    assert.equal(focused(),get(moved?'#history-find-query':'#command-review-diff'));
    assert.equal(get('#command-block-tools').dataset.comparison,moved?undefined:'true');
  }
});

test('repeated hits keep command controls stable and reset the navigation range at the selected record',async()=>{
  const {get,document}=commandBlockDom();
  const records=[4,3,2].map(sequence=>({...block,sequence:String(sequence),revision:String(sequence).repeat(64),
    output:{kind:'text',text:'x x'}}));
  const hit=(index,start)=>({
    record:{sequence:records[index].sequence,revision:records[index].revision},
    surface:'output',text:'x',start,end:start+1,label:'fixture',bookmarked:false,
  });
  const blocks=installCommandBlocks(document,{
    getOwner:()=>owner,read:async()=>({...snapshot,blocks:records}),
    find:async()=>({hits:[hit(0,0),hit(0,2),hit(1,0)],scanIncomplete:false}),
    recall:()=>assert.fail('search navigation wrote shell input'),returnToTerminal(){},
  });
  blocks.updateOwner();blocks.toggleSearch();await new Promise(setImmediate);
  const list=get('#command-block-list'),matches=get('#command-block-matches');
  const card=sequence=>list.children.find(item=>item.dataset.sequence===String(sequence));
  for(const item of list.children){
    const output=item.querySelector('textarea');
    output.setSelectionRange=(start,end)=>{output.selection=[start,end];};
  }
  const comparison=get('#block-compare');
  let labels=0;
  const set=comparison.setAttribute.bind(comparison);
  comparison.setAttribute=(key,value)=>{if(key==='aria-label')labels++;set(key,value);};
  const select=index=>matches.children[index].children[0].click();
  const extend=sequence=>card(sequence).querySelector('summary').events.click({shiftKey:true,preventDefault(){}});
  const checked=()=>get('#command-record-export-options').children.map(label=>label.children[0].checked);
  select(0);
  assert.equal(card(4).dataset.current,'true');
  assert.ok(labels>0);
  labels=0;select(1);
  assert.equal(labels,0);
  assert.deepEqual(card(4).querySelector('textarea').selection,[2,3]);
  select(2);
  assert.ok(labels>0);
  assert.equal(card(3).dataset.current,'true');
  select(0);extend(3);
  assert.deepEqual(checked(),[true,true,false]);
  select(2);extend(2);
  assert.deepEqual(checked(),[false,true,true]);
});

test('navigation follows exact visible records, wraps bookmarks and extends selections without writing input',async()=>{
  const {get,document,focused}=commandBlockDom();
  const records=[7,6,5,4].map((sequence,index)=>({...block,sequence:String(sequence),revision:String(index+1).repeat(64),
    exit:sequence===5?1:sequence===6?130:0,command:`record ${sequence}`}));
  const marked=new Set(['7','4']),writes=[];
  const blocks=installCommandBlocks(document,{
    getOwner:()=>owner,read:async()=>({owner,enabled:true,blocks:records,bookmarked:[...marked]}),
    bookmark:async(attachment,record,value)=>{writes.push([attachment,record,value]);if(value)marked.add(record.sequence);else marked.delete(record.sequence);},
    recall:()=>assert.fail('Navigation sent shell input'),returnToTerminal:()=>{},
  });
  const tick=()=>new Promise(resolve=>setImmediate(resolve));
  const list=get('#command-block-list'),control=action=>get(`#command-block-${action}`);
  const current=()=>list.children.find(card=>card.dataset.current==='true');
  const card=sequence=>list.children.find(item=>item.dataset.sequence===String(sequence));
  blocks.updateOwner();blocks.navigateCommandBlocks('previous');await tick();
  assert.equal(current(),card(7));assert.equal(focused(),card(7).querySelector('summary'));
  assert.equal(current().querySelector('summary').attributes['aria-current'],'true');
  assert.equal(control('next').disabled,true);
  control('previous-failed').click();assert.equal(current(),card(5),'a conventional SIGINT result is skipped');
  control('next-bookmark').click();assert.equal(current(),card(7));
  control('next-bookmark').click();assert.equal(current(),card(4),'bookmark traversal wraps');
  control('previous-bookmark').click();assert.equal(current(),card(7));
  const output=card(7).querySelector('textarea');output.scrollHeight=120;
  control('bottom').click();assert.equal(output.scrollTop,120);assert.equal(current(),card(7));
  control('top').click();assert.equal(output.scrollTop,0);assert.equal(current(),card(7));
  output.tagName='PRE';output.className='command-block-annotated-output';output.scrollTop=60;
  control('bottom').click();assert.equal(output.scrollTop,120);
  control('top').click();assert.equal(output.scrollTop,0);
  let prevented=false;
  card(5).querySelector('summary').events.click({shiftKey:true,preventDefault(){prevented=true;}});
  assert.equal(prevented,true);assert.equal(current(),card(5));
  const checked=()=>get('#command-record-export-options').children.map(label=>label.children[0].checked);
  assert.deepEqual(checked(),[true,true,true,false]);
  control('select-all').click();assert.deepEqual(checked(),[true,true,true,true]);
  const query=get('#command-record-filter'),matches=get('#command-record-matches');
  query.value='record';query.events.input();
  control('next-bookmark').click();blocks.navigateCommandBlocks('toggle-bookmark');
  assert(matches.disabled);
  await tick();
  assert(!matches.disabled&&matches.checked,'finishing the bookmark write restores filtered selection');
  assert.deepEqual(writes,[[owner,{sequence:'7',revision:records[0].revision},false]]);
  control('next-bookmark').click();assert.equal(current(),card(4));
  control('next-bookmark').click();assert.equal(current(),card(4),'singleton bookmark remains selected');
  control('bookmarked').click();control('select-all').click();assert.deepEqual(checked(),[false,false,false,true]);
});

test('a click during a refresh retargets bookmarks only if that exact revision survives',async()=>{
  const [first,clicked]=[23,18].map((n,i)=>({...block,sequence:String(n),revision:String(i+1).repeat(64)}));
  for(const reply of ['same','changed','removed','both rebuilt']){
    const writes=[];
    const {blocks,get,document,reads,focused}=loadingCommandSearch({bookmark:async(...args)=>writes.push(args)});
    blocks.setChatPresentation(true,true,'23','unified');
    reads[0].resolve({...snapshot,blocks:[first,clicked]});await new Promise(setImmediate);
    const list=get('#command-block-list');
    list.getBoundingClientRect=()=>({top:0});
    for(const [i,card] of list.children.entries())card.getBoundingClientRect=()=>({top:i*100,bottom:i*100+100});
    const summary=row=>list.children.find(card=>card.dataset.sequence===row.sequence).querySelector('summary');
    const click=node=>{node.focus();node.events.click({detail:1,preventDefault(){}});};
    click(summary(first));
    const loading=get('#command-block-refresh').click();
    blocks.navigateCommandBlocks('previous');
    click(summary(clicked));
    assert.equal(summary(first).attributes['aria-current'],undefined);
    assert.equal(summary(clicked).attributes['aria-current'],'true');
    assert.equal(blocks.hasCurrentCommandBlock(),false,'actions remain disabled during the read');
    blocks.navigateCommandBlocks('toggle-bookmark');
    const replaced=reply==='both rebuilt';
    if(replaced){
      summary(first).isConnected=false;
      document.body=get('body');document.body.focus();
    }
    const refreshed=replaced?{...first,revision:'8'.repeat(64)}:first;
    const retained=reply==='removed'?[]:[reply==='same'?clicked:{...clicked,revision:'9'.repeat(64)}];
    reads[1].resolve({...snapshot,blocks:[refreshed,...retained]});await loading;
    assert.match(get('#command-block-status').textContent,/Showing completed commands/);
    assert.deepEqual(writes,[],'a disabled shortcut cannot run later');
    assert.equal(blocks.hasCurrentCommandBlock(),reply==='same',reply);
    if(reply==='same')assert.equal(focused(),summary(clicked));
    blocks.navigateCommandBlocks('toggle-bookmark');await new Promise(setImmediate);
    assert.deepEqual(writes,reply==='same'?[[owner,{sequence:clicked.sequence,revision:clicked.revision},true]]:[],reply);
  }
});

test('modifier clicks during a read leave the selection and subsequent Find focus intact',async()=>{
  const rows=[7,6,5].map(n=>({...block,sequence:String(n),revision:String(n).repeat(64)}));
  const {blocks,get,reads,focused}=loadingCommandSearch();
  blocks.setChatPresentation(true,true,'7','block');
  const data={...snapshot,blocks:rows};
  reads[0].resolve(data);await new Promise(setImmediate);
  const summaries=get('#command-block-list').children.map(card=>card.querySelector('summary'));
  const checked=()=>get('#command-record-export-options').children.filter(label=>label.children[0].checked).length;
  summaries[0].events.click({ctrlKey:true,preventDefault(){}});
  summaries[1].events.click({shiftKey:true,preventDefault(){}});
  assert.equal(checked(),2);
  const loading=get('#command-block-refresh').click();
  summaries[2].events.click({ctrlKey:true,preventDefault(){}});
  summaries[2].events.click({shiftKey:true,preventDefault(){}});
  const find=get('#history-find-query');find.focus();
  reads[1].resolve(data);await loading;
  assert.equal(focused(),find);
  assert.equal(checked(),2);
});

test('native read fencing prevents pending navigation crossing owners with overlapping sequences',async()=>{
  const {get,document}=commandBlockDom();
  const other={...owner,session:'b'.repeat(32)};
  const second={...block,revision:'b'.repeat(64),command:'another pane'};
  let active=owner,release;
  const blocks=installCommandBlocks(document,{
    getOwner:()=>active,read:attachment=>attachment===owner?new Promise(resolve=>{release=resolve;}):
      Promise.resolve({owner:other,enabled:true,blocks:[second],bookmarked:[]}),returnToTerminal:()=>{},
  });
  blocks.updateOwner();blocks.navigateCommandBlocks('previous-bookmark');
  active=other;blocks.updateOwner();blocks.navigateCommandBlocks('previous');
  release({owner,enabled:true,blocks:[block],bookmarked:[block.sequence]});
  await new Promise(resolve=>setImmediate(resolve));
  const list=get('#command-block-list');
  assert.deepEqual(list.children.map(card=>[card.dataset.revision,card.dataset.current]),[[second.revision,'true']]);
  assert.equal(get('#command-block-previous-bookmark').disabled,true);
});

test('pending batch review respects Find, Escape and other dialogs while allowing native button blur',async()=>{
  for(const target of ['find','clear','modal','blur','pane','shortcut','toolbar','tools']){
    let finish;
    const {get,document,focused,blocks,reads,changeOwner}=loadingCommandSearch({
      prepareBatch:(attachment,records)=>new Promise(resolve=>{
        finish=()=>resolve({owner:attachment,records,commands:[block.command],text:block.command,
          ticket:'fixture',canInsert:target!=='tools'});
      }),
      insertBatch:()=>assert.fail('reviewing a batch must not insert it'),
    });
    document.body=get('body');
    blocks.setChatPresentation(true,true,'4','block');
    reads[0].resolve(snapshot);await new Promise(setImmediate);
    blocks.navigateCommandBlocks('oldest');
    blocks.navigateCommandBlocks('select-all');
    const button=target==='tools'?get('#command-record-batch-review'):
      ['toolbar','find','modal'].includes(target)?get('#block-review'):null;
    button?.focus();
    const pending=button?button.click():blocks.reviewCommandBatch();
    if(button){
      assert.ok(button.disabled);
      document.body.focus(); // WebKit can blur this disabled button a frame later.
    }
    if(target==='find')get('#history-find-query').focus();
    if(target==='clear')get('#block-clear-selection').click();
    if(target==='modal')get('dialog:modal').open=true;
    if(target==='blur')document.hasFocus=()=>false;
    if(target==='pane')changeOwner({...owner,generation:9});
    const focus=focused();
    finish();await pending;
    const opens=['shortcut','toolbar','tools'].includes(target);
    assert.equal(get('#command-block-batch-review').open,opens,target);
    assert.equal(focused(),opens?get('#command-block-batch-review-close'):focus,target);
    assert.equal(get('#command-block-batch-review-commands').value,opens?block.command:'',target);
    if(opens)assert.equal(get('#command-block-batch-review-insert').disabled,target==='tools');
  }
});

test('a selected batch opens with verified chronological records and copy checks native retention again',async()=>{
  const {get,document}=commandBlockDom();
  const newer={...block,sequence:'5',revision:'b'.repeat(64),command:'printf second'};
  const order=[block,newer],requests=[],copies=[];
  let retained=[newer,block];
  const blocks=installCommandBlocks(document,{
    getOwner:()=>owner,read:async()=>({owner,enabled:true,blocks:retained,bookmarked:[]}),
    prepareBatch:async(attachment,records)=>{
      requests.push([attachment,records]);
      return {owner:{...owner},records,commands:order.map(record=>record.command),
        text:order.map(record=>record.command).join('\n'),ticket:'review',insertMode:'first',canInsert:true,reason:null};
    },
    insertBatch:()=>assert.fail('Copy should not write input'),copyText:async text=>copies.push(text),returnToTerminal:()=>{},
  });
  const tick=()=>new Promise(resolve=>setImmediate(resolve));
  blocks.updateOwner();blocks.openFromCommand('browse');await tick();
  for(const {children:[checkbox]} of get('#command-record-export-options').children){checkbox.checked=true;checkbox.events.change();}
  await get('#command-record-batch-review').click();
  assert.deepEqual(requests,[[owner,order.map(({sequence,revision})=>({sequence,revision}))]]);
  assert.equal(get('#command-block-batch-review').open,true);
  assert.equal(get('#command-block-batch-review-commands').value,order.map(record=>record.command).join('\n'));
  const copy=get('#command-block-batch-review-copy');copy.click();await tick();assert.equal(copies.length,1);
  retained=[newer];copy.click();await tick();assert.equal(copies.length,1);
  assert.match(get('#command-block-batch-review-status').textContent,/records changed/);
});

test('Eva failure controls bind the exact retained shell-reported failure and retire with its card or capability',async()=>{
  const {get,document}=commandBlockDom();
  let active=owner,capable=true;
  const calls=[];
  const failed={...block,exit:7};
  let retained=[failed,{...block,sequence:'3',revision:'b'.repeat(64),exit:0},
    {...block,sequence:'2',revision:'c'.repeat(64),exit:2,output:{kind:'screen_operation'}},
    {...block,sequence:'1',revision:'e'.repeat(64),exit:5}];
  const blocks=installCommandBlocks(document,{
    getOwner:()=>active,read:async attachment=>({owner:attachment,enabled:true,blocks:retained,bookmarked:[],
      restored:retained.some(record=>record.sequence==='1')?['1']:[]}),
    canAnalyzeFailure:()=>capable,analyzeFailure:(target,current)=>calls.push({target,current}),returnToTerminal(){},
  });
  const tick=()=>new Promise(setImmediate);
  blocks.updateOwner();get('#command-block-toggle').click();await tick();
  const cards=get('#command-block-list').children;
  const button=cards[0].querySelector('.command-block-eva-failure');
  assert.ok(button);assert.equal(button.disabled,false);
  assert.equal(cards[1].querySelector('.command-block-eva-failure'),null);
  assert.equal(cards[2].querySelector('.command-block-eva-failure'),null);
  assert.equal(cards[3].querySelector('.command-block-eva-failure'),null);
  await button.click();
  assert.deepEqual(calls[0].target,{kind:'command_block',owner,selection:{sequence:'4',revision:'a'.repeat(64)}});
  assert.equal(calls[0].current(),true);
  capable=false;blocks.refreshFailureControls();assert.equal(button.disabled,true);
  await button.events.click();assert.equal(calls.length,1);
  capable=true;
  retained=[{...failed,revision:'d'.repeat(64)}];get('#command-block-refresh').click();await tick();
  await button.events.click();assert.equal(calls.length,1);
  assert.equal(calls[0].current(),false);
  active={...owner,generation:3};blocks.updateOwner();
  assert.equal(calls[0].current(),false);
});

test('Clear review keeps native button activation but never repeats it into the shell',async()=>{
  const {get,document}=commandBlockDom(),held=[];
  const blocks=installCommandBlocks(document,{
    getOwner:()=>owner,read:async()=>({...snapshot,visibility_revision:'1',can_undo_clear:false}),
    changeVisibility:async()=>snapshot,returnToTerminal(){},holdKey:event=>held.push(event.code),
  });
  blocks.updateOwner();blocks.openFromCommand('browse');await new Promise(setImmediate);
  blocks.askClear();
  const dialog=get('#block-clear-review');
  assert.ok(dialog.open);
  const press=options=>{
    const event={key:'Enter',code:'Enter',target:get('#block-clear-cancel'),
      preventDefault(){this.defaultPrevented=true;},...options};
    dialog.events.keydown(event);
    return !!event.defaultPrevented;
  };
  for(const options of [{key:' ',code:'Space'},{isComposing:true},{keyCode:229},{key:'Process'}]){
    assert.equal(press(options),false);
  }
  assert.equal(press({repeat:true}),true);
  assert.equal(press({key:'Escape',code:'Escape',repeat:true}),true);
  assert.deepEqual(held,[]);
  assert.equal(press({code:'NumpadEnter'}),false);
  get('#block-clear-cancel').click();
  assert.equal(dialog.open,false);
  blocks.askClear();
  assert.equal(press({target:get('#block-clear-confirm')}),false);
  assert.deepEqual(held,['NumpadEnter','Enter']);
});

test('live transcript clear review is scoped to the unchanged snapshot and selected pane',async()=>{
  const {get,document}=commandBlockDom();
  let active=owner, changes=0;
  const blocks=installCommandBlocks(document,{
    getOwner:()=>active,read:async()=>({...snapshot,visibility_revision:'1',can_undo_clear:false}),
    changeVisibility:async(target,action)=>{
      assert.equal(target,owner);assert.equal(action,'clear');changes++;
      return {...snapshot,blocks:[],visibility_revision:'2',can_undo_clear:true};
    },returnToTerminal(){},
  });
  const tick=()=>new Promise(resolve=>setImmediate(resolve));
  blocks.updateOwner();blocks.openFromCommand('browse');await tick();
  const confirm=get('#block-clear-confirm'),dialog=get('#block-clear-review');
  assert.ok(blocks.canClear());
  blocks.askClear();
  assert.equal(dialog.open,true);
  get('#block-clear-cancel').click();
  confirm.click();
  assert.equal(changes,0);
  blocks.askClear();
  await get('#command-block-refresh').click();
  confirm.click();
  assert.equal(changes,0);
  blocks.askClear();
  confirm.click();await tick();
  assert.equal(changes,1);
  assert.equal(get('#block-undo').hidden,false);
  active={...owner,generation:4};blocks.updateOwner();
  assert.equal(get('#block-undo').hidden,true);
});

test('output copy and command copy target the selected retained revision only',async()=>{
  const {get,document}=commandBlockDom();
  const copies=[];
  const second={...block,sequence:'5',revision:'b'.repeat(64),command:'pwd',output:{kind:'text',text:'/example'}};
  let active=owner;
  const blocks=installCommandBlocks(document,{
    getOwner:()=>active,read:async()=>({...snapshot,blocks:[second,block]}),
    copyText:text=>copies.push(text),returnToTerminal(){},
  });
  blocks.updateOwner();blocks.openFromCommand('browse');await new Promise(resolve=>setImmediate(resolve));
  assert.equal(blocks.canCopyOutput(),false);
  blocks.navigateCommandBlocks('oldest');
  assert.ok(blocks.canCopyOutput());
  await blocks.copyOutput();
  const card=get('#command-block-list').children[1];
  await card.querySelector('.command-block-copy-command').click();
  assert.deepEqual(copies,[block.output.text,block.command]);
  blocks.navigateCommandBlocks('select-all');
  assert.equal(blocks.canCopyOutput(),false);
  active={...owner,generation:4};blocks.updateOwner();
  await card.querySelector('.command-block-copy-command').click();
  assert.equal(copies.length,2);
});

test('a failed output copy offers manual selection only at the original active output',async()=>{
  for(const action of ['stay','find','blur','range','textarea','replace']){
    let reject,selections=0;
    const {get,document,focused,blocks,reads}=loadingCommandSearch({
      copyText:()=>new Promise((_,fail)=>{reject=fail;}),
    });
    blocks.setChatPresentation(true,true,'4','block');
    reads[0].resolve(snapshot);await new Promise(setImmediate);
    blocks.navigateCommandBlocks('oldest');
    const card=get('#command-block-list').children[0],output=card.querySelector('textarea');
    const button=card.querySelector('.command-block-copy');
    output.select=()=>{selections++;};
    (action==='textarea'?output:button).focus();
    const pending=blocks.copyOutput();
    assert.equal(button.disabled,false);
    if(action==='find')get('#history-find-query').focus();
    if(action==='blur')document.hasFocus=()=>false;
    if(action==='range')document.getSelection=()=>({isCollapsed:false});
    if(action==='textarea'){output.selectionStart=0;output.selectionEnd=1;}
    if(action==='replace')blocks.setChatPresentation(true,true,'4','unified');
    const current=focused();
    reject(Error('denied'));await pending;
    assert.equal(selections,action==='stay'?1:0,action);
    assert.equal(focused(),action==='stay'?output:current,action);
    const message=get('#command-block-status').textContent;
    if(action==='stay')assert.match(message,/Output selected/);
    else assert.doesNotMatch(message,/Output selected|Output copied/);
  }
});

test('Delete edits the inline output filter but still reviews removal from its selected card',async()=>{
  const {get,document,focused}=commandBlockDom(),changes=[];
  const blocks=installCommandBlocks(document,{
    getOwner:()=>owner,read:async()=>({...snapshot,visibility_revision:'1',can_undo_clear:false}),
    filterOutput:async()=>({record:block,ranges:[[0,1]]}),
    changeVisibility:async(...args)=>{
      changes.push(args);
      return {...snapshot,blocks:[],visibility_revision:'2',can_undo_clear:true};
    },returnToTerminal(){},
  });
  blocks.updateOwner();blocks.openFromCommand('browse');await new Promise(setImmediate);
  const list=get('#command-block-list'),card=list.children[0],summary=card.querySelector('summary');
  const form=get('#block-lines-form'),query=get('#block-lines-query'),result=get('#block-lines-result');
  const dialog=get('#block-clear-review'),lookup=card.querySelector.bind(card);
  card.querySelector=selector=>lookup(selector==='[data-copy-region="output"]'?'textarea':selector);
  form.append(document.createElement('label'),query,result);
  form.contains=target=>form.children.includes(target);
  query.select=()=>{};
  blocks.toggleOutputFilter();
  assert.equal(focused(),query);
  assert.ok(blocks.canRemove());
  function pressDelete(target){
    target.closest=selector=>selector==='.command-block'?card:null;
    const event={key:'Delete',target,preventDefault(){this.defaultPrevented=true;}};
    if(form.contains(target))form.events.keydown(event);
    list.events.keydown(event);
    return !!event.defaultPrevented;
  }
  assert.equal(pressDelete(query),false);
  assert.equal(pressDelete(result),false);
  assert.equal(dialog.open,false);
  assert.equal(pressDelete(summary),true);
  assert.equal(dialog.open,true);
  assert.equal(changes.length,0);
  get('#block-clear-confirm').click();await new Promise(setImmediate);
  assert.deepEqual(changes,[[owner,'remove',[{sequence:block.sequence,revision:block.revision}]]]);
});

test('remove requires the reviewed cards in their original pane and leaves unrelated records visible',async()=>{
  const {get,document}=commandBlockDom();
  const next={...block,sequence:'5',revision:'b'.repeat(64),command:'keep'};
  const calls=[];
  let active=owner;
  const blocks=installCommandBlocks(document,{
    getOwner:()=>active,read:async()=>({...snapshot,blocks:[next,block],visibility_revision:'1',can_undo_clear:false}),
    changeVisibility:async(...args)=>{
      calls.push(args);
      return {...snapshot,blocks:[next],visibility_revision:'2',can_undo_clear:true};
    },returnToTerminal(){},
  });
  const tick=()=>new Promise(resolve=>setImmediate(resolve));
  blocks.updateOwner();blocks.openFromCommand('browse');await tick();
  assert.equal(blocks.canRemove(),false);
  blocks.navigateCommandBlocks('oldest');
  const button=get('#block-remove'),confirm=get('#block-clear-confirm');
  assert.equal(button.disabled,false);
  button.click();
  assert.equal(get('#block-clear-preview').textContent,'#4  printf 文');
  blocks.navigateCommandBlocks('select-all');
  confirm.click();
  assert.equal(calls.length,0);
  button.click();active={...owner,generation:4};confirm.click();
  assert.equal(calls.length,0);
  active=owner;
  get('#command-record-export-options').children[0].children[0].checked=false;
  get('#command-record-export-options').children[0].children[0].events.change();
  button.click();confirm.click();await tick();
  assert.deepEqual(calls,[[owner,'remove',[{sequence:'4',revision:block.revision}]]]);
  assert.deepEqual(get('#command-block-list').children.map(card=>card.dataset.sequence),['5']);
  assert.equal(get('#block-undo').hidden,false);
  assert.equal(get('#block-clear-preview').textContent,'');
});

test('a second refresh offers known sequences and preserves surviving card and control identity',async()=>{
  const {get,document}=commandBlockDom();
  const seen=[];
  const next={...block,sequence:'5',revision:'b'.repeat(64),command:'new'};
  const blocks=installCommandBlocks(document,{
    getOwner:()=>owner,read:async(target,known)=>{
      seen.push(known);
      return known?{...snapshot,blocks:[next],reused:['4'],bookmarked:['4']}:snapshot;
    },returnToTerminal(){},
  });
  blocks.updateOwner();blocks.openFromCommand('browse');await new Promise(resolve=>setImmediate(resolve));
  const old=selector=>get(selector).children.at(-1);
  const controls=['#command-block-list','#command-record-export-options','#command-review-before','#command-review-after'];
  const original=controls.map(old);
  await get('#command-block-refresh').click();
  assert.deepEqual(seen,[undefined,[{sequence:block.sequence,revision:block.revision}]]);
  controls.forEach((selector,i)=>assert.equal(old(selector),original[i]));
  assert.equal(original[0].dataset.bookmarked,'true');
});

test('block actions respect the exact selection and only fall back to a failure without a selection',async()=>{
  const {get,document}=commandBlockDom();
  let active=owner,idle=true;
  const failed={...block,exit:7},success={...block,sequence:'5',revision:'b'.repeat(64),command:'pwd',exit:0};
  const calls=[];
  const blocks=installCommandBlocks(document,{
    getOwner:()=>active,read:async()=>({...snapshot,blocks:[success,failed]}),
    askBlock:target=>calls.push(target),canAskBlock:()=>idle,
    correct:row=>calls.push(row.command),returnToTerminal(){},
  });
  blocks.updateOwner();blocks.openFromCommand('browse');await new Promise(setImmediate);
  const cards=get('#command-block-list').children;
  assert.equal(blocks.canAct('ask'),false);
  blocks.act('explain');
  blocks.act('correct');
  assert.deepEqual(calls,[{owner,selection:{sequence:failed.sequence,revision:failed.revision}},failed.command]);
  blocks.navigateCommandBlocks('newest');
  assert.equal(blocks.canAct('correct'),false);
  assert.equal(blocks.canAct('explain'),false);
  blocks.act('ask');
  assert.deepEqual(calls[2],{owner,selection:{sequence:success.sequence,revision:success.revision}});
  idle=false;
  assert.equal(blocks.canAct('ask'),false);
  idle=true;
  blocks.navigateCommandBlocks('select-all');
  assert.equal(blocks.canAct('ask'),false);
  assert.equal(blocks.canAct('correct'),false);
  assert.equal(blocks.canAct('explain'),false);
  cards[0].open=false;cards[1].open=true;
  blocks.act('toggle');
  assert.ok(cards.every(card=>card.open));
  blocks.act('toggle');
  assert.ok(cards.every(card=>!card.open));
  active={...owner,generation:4};
  assert.equal(blocks.canAct('toggle'),false);
  cards[0].querySelector('.command-block-ask').click();
  assert.equal(calls.length,3);
});

test('retained ANSI text follows live palette changes without rewriting truecolor or captured text',async()=>{
  const {annotatedOutput}=await import('../web/command-output-annotations.js');
  const doc={createElement:()=>({style:{},children:[],setAttribute(){},append(node){this.children.push(node);}})};
  const result=annotatedOutput(doc,'abcd',{links:[],spans:[
    {bytes:{start:0,end:1},flags:1,colors:[0x03000001,0,0]},
    {bytes:{start:1,end:2},flags:0,colors:[0x021fabc1,0,0]},
    {bytes:{start:2,end:3},flags:4,colors:[0,0,0]},
    {bytes:{start:3,end:4},flags:16,colors:[0x01000002,0,0]},
  ]});
  assert.equal(result.children.map(node=>node.textContent).join(''),'abcd');
  const [ansi,truecolor,reverse,dim]=result.children.map(node=>node.style);
  assert.equal(ansi.color,'var(--terminal-ansi-1, #cd3131)');
  assert.equal(ansi.fontWeight,'bold');
  assert.equal(truecolor.color,'#1fabc1');
  assert.equal(reverse.color,'var(--terminal-canvas-bg, #111820)');
  assert.equal(reverse.backgroundColor,'var(--terminal-fg, #d9e5ef)');
  assert.match(dim.color,/color-mix.*--terminal-ansi-2/);
});

test('reading context names the command above a long output and returns to its start without replacing toolbar controls',async()=>{
  const {get,document}=commandBlockDom();let active=owner;
  const record={...block,command:'printf very-long-output\n next step'};
  const blocks=installCommandBlocks(document,{getOwner:()=>active,
    read:async()=>({...snapshot,blocks:[record]}),returnToTerminal(){}});
  blocks.updateOwner();blocks.setChatPresentation(true,true,'4','block');
  await new Promise(resolve=>setImmediate(resolve));
  const list=get('#command-block-list'),context=get('#block-reading-context');
  const card=list.children[0],summary=card.querySelector('summary'),output=card.querySelector('textarea');
  Object.assign(list,{clientHeight:200,scrollHeight:2000,scrollTop:400,getBoundingClientRect:()=>({top:100})});
  summary.getBoundingClientRect=()=>({top:0,bottom:22,height:22});
  card.getBoundingClientRect=()=>({top:0,bottom:1500});
  list.events.scroll();
  assert.equal(context.hidden,false);
  assert.equal(context.textContent,'printf very-long-output next step');
  assert.ok(context.attributes['aria-label'].startsWith('Return to command start'));
  output.scrollTop=500;
  context.click();
  assert.equal(output.scrollTop,0);
  assert.deepEqual(summary.lastScroll,{block:'start'});
  assert.ok(get('#block-older').events.click,'existing navigation remains installed');
  summary.getBoundingClientRect=()=>({top:110,bottom:132,height:22});
  list.events.scroll();assert.equal(context.hidden,true,'visible headings do not repeat in the toolbar');
  summary.getBoundingClientRect=()=>({top:0,bottom:22,height:22});
  list.events.scroll();
  active={...owner,generation:99};summary.lastScroll=null;
  context.click();assert.equal(summary.lastScroll,null,'stale pane context cannot navigate');
  blocks.updateOwner();assert.equal(context.hidden,true);
});


test('Unified restores the same filtered transcript across tabs without targeting new filters or replacements',async()=>{
  const {document,get}=commandBlockDom(),list=get('#command-block-list');
  const peer={...owner,session:'b'.repeat(32),epoch:4};
  const create=document.createElement;
  let current,top=0,record={...block,exit:1};
  Object.assign(list,{clientHeight:200,scrollHeight:1000,getBoundingClientRect:()=>({top:10})});
  Object.defineProperty(list,'scrollTop',{get:()=>top,set:value=>{top=Math.max(0,Math.min(800,value));}});
  const replace=list.replaceChildren;
  list.replaceChildren=function(...children){top=0;replace.apply(this,children);};
  document.createElement=tag=>{
    const node=create(tag);
    if(tag==='details')node.getBoundingClientRect=()=>({top:10-top,bottom:1010-top,height:1000});
    return node;
  };
  const ui=installCommandBlocks(document,{getOwner:()=>current,returnToTerminal(){},
    read:async()=>({...snapshot,owner:current,blocks:[record]})});
  async function activate(next){
    current=next;
    ui.updateOwner();ui.setChatPresentation(true,true,record.sequence,'unified');
    await new Promise(setImmediate);
  }
  await activate(owner);
  list.scrollTop=300;ui.filterBy('failed');
  assert.equal(top,300,'applying a new filter does not restore a saved scroll');
  await activate(peer);
  assert.equal(get('#block-filter').value,'all');
  assert.equal(top,800,'the peer starts at Live even for the same revision');
  list.scrollTop=145;
  await activate({...owner,generation:3});
  assert.equal(get('#block-filter').value,'failed');
  assert.equal(top,300);
  ui.filterBy('all');list.scrollTop=110;ui.filterBy('failed');
  assert.equal(top,110,'explicitly reapplying the filter does not jump to the parked position');
  list.scrollTop=800;
  await activate(peer);assert.equal(top,145);
  await activate(owner);assert.equal(top,800,'retain the filtered tail');
  list.scrollTop=270;
  await activate(peer);
  record={...record,revision:'9'.repeat(64)};
  await activate(owner);assert.equal(top,0,'a replacement cannot inherit a retired card offset');
});

async function unifiedResizeFixture(){
  const {document,get}=commandBlockDom();
  const list=get('#command-block-list'),observers=[];
  list.clientHeight=0;
  document.defaultView={ResizeObserver:class {
    constructor(run){this.run=run;}
    observe(node){if(node===list)observers.push(this.run);}
  }};
  let active=owner;
  const next={...block,sequence:'5',revision:'5'.repeat(64)};
  const ui=installCommandBlocks(document,{getOwner:()=>active,returnToTerminal(){},
    read:async()=>({...snapshot,owner:active,blocks:[next,block]})});
  ui.updateOwner();ui.setChatPresentation(true,true,'5','unified');
  await new Promise(setImmediate);
  let top=0;
  Object.assign(list,{clientWidth:800,clientHeight:200,scrollHeight:1200,getBoundingClientRect:()=>({top:10})});
  Object.defineProperty(list,'scrollTop',{get:()=>top,set:value=>{top=Math.max(0,Math.min(list.scrollHeight-list.clientHeight,value));}});
  const [first,last]=list.children;
  function layout(width,firstHeight,lastHeight=800){
    Object.assign(list,{clientWidth:width,scrollHeight:firstHeight+lastHeight});
    for(const [card,start,height] of [[first,0,firstHeight],[last,firstHeight,lastHeight]]){
      card.getBoundingClientRect=()=>({top:10+start-top,bottom:10+start-top+height,height});
      card.querySelector('summary').getBoundingClientRect=()=>({top:10+start-top,bottom:10+start-top+20,height:20});
    }
  }
  layout(800,400);
  return {list,get,last,layout,resize:()=>observers.forEach(run=>run()),
    scroll:y=>{list.scrollTop=y;list.events.scroll({target:list});},
    detach:()=>{active={...owner,generation:owner.generation+1};}};
}

test('Unified resize follows Live and keeps the first visible heading or output across a reflow',async()=>{
  const {list,get,layout,scroll,resize}=await unifiedResizeFixture();
  scroll(1000);
  layout(500,720);resize();
  assert.equal(list.scrollTop,1320);
  list.clientHeight=100;resize();
  assert.equal(list.scrollTop,1420,'a shorter pane stays at Live');
  layout(800,400);scroll(1090);
  assert.equal(get('#block-live').hidden,true,'the temporary limit must not flash a History label');
  resize();
  assert.equal(list.scrollTop,1100,'a toolbar reflow can first clamp Live at an intermediate height');
  layout(500,720);resize();
  scroll(732);
  assert.equal(get('#block-reading-context').hidden,true);
  layout(800,400);resize();
  assert.equal(list.scrollTop,412,'the heading stays 12px above the viewport');
  scroll(488);
  layout(450,930);resize();
  assert.equal(list.scrollTop,1018);
  assert.equal(get('#block-reading-context').hidden,false);
  layout(800,400);scroll(1100);resize();
  assert.equal(list.scrollTop,1100,'a newer manual scroll wins');
  layout(950,300);list.events.wheel({deltaY:-50});scroll(950);resize();
  assert.equal(list.scrollTop,950,'scrolling away from Live during a resize wins too');
});

test('Unified reflow distinguishes a clamp at the prior viewport height from deliberate scrolling',async()=>{
  const {list,get,last,layout,scroll,resize}=await unifiedResizeFixture();
  const narrow=()=>{
    list.clientHeight=200;layout(400,900);resize();scroll(1100);
  };
  function widen(top,wheel=false){
    list.clientHeight=120;layout(800,400);
    if(wheel)list.events.wheel({deltaY:-80});
    scroll(top);resize();
  }
  narrow();
  get('#block-older').click();
  assert.equal(last.dataset.current,'true');
  widen(1000); // 1200px reflowed content minus the previous 200px viewport.
  assert.equal(list.scrollTop,600);
  assert.equal(last.dataset.current,'true');
  narrow();widen(980);
  assert.equal(list.scrollTop,980,'a scroll away from either limit wins');
  narrow();widen(1000,true);
  assert.equal(list.scrollTop,1000,'a wheel gesture wins even at the intermediate limit');
});

test('Unified resize handles native clamping and never moves a different revision or pane',async()=>{
  const {list,last,layout,scroll,resize,detach}=await unifiedResizeFixture();
  layout(400,900);scroll(0);resize();
  scroll(1100);
  layout(800,400);scroll(1000);resize();
  assert.equal(list.scrollTop,600,'a pre-observer scroll event at the native limit retains the reading point');
  layout(400,900);
  last.dataset.revision='f'.repeat(64);
  resize();assert.equal(list.scrollTop,600);
  last.dataset.revision='5'.repeat(64);
  scroll(950);detach();layout(800,400);resize();
  assert.equal(list.scrollTop,950);
});

test('reading context measures logarithmically at boundaries and only its current card during steady reading',()=>{
  const rows=Array.from({length:4096},(_,sequence)=>({sequence}));
  let cardReads=0,headingReads=0;
  const cards=new Map(rows.map(row=>[row,{open:true,hidden:false,
    getBoundingClientRect(){cardReads++;return {bottom:row.sequence*200+200};},
    querySelector(){return {getBoundingClientRect(){headingReads++;return {bottom:row.sequence*200+20,height:20};}};},
  }]));
  const get=row=>cards.get(row);
  let current=readingCommandAtViewport(rows,get,200*3000+70);
  assert.equal(current,rows[3000]);
  assert.ok(cardReads<=14,'boundary lookup measures at most log2(history)+2 cards');
  assert.equal(headingReads,1);
  cardReads=headingReads=0;
  current=readingCommandAtViewport(rows,get,200*3000+100,current);
  assert.equal(current,rows[3000]);assert.equal(cardReads,1);assert.equal(headingReads,1);
  assert.equal(readingCommandAtViewport(rows,get,200*3001+2,current),null,'a visible command heading needs no context');
  cards.get(rows[3001]).hidden=true;
  assert.equal(readingCommandAtViewport(rows,get,200*3001+100,current),null,'filtered cards cannot become context');
});

test('Unified command block places inline row actions in summary and renders actions-first inspection above output',async()=>{
  const {get,document}=commandBlockDom();
  document.createElementNS=(_ns,tag)=>({
    tagName:tag.toUpperCase(),children:[],attributes:{},
    setAttribute(name,value){this.attributes[name]=value;},
    append(...items){this.children.push(...items);},
    querySelector(){return null;},
  });
  let returned=0;
  const blocks=installCommandBlocks(document,{
    getOwner:()=>owner,read:async()=>({...snapshot,blocks:[{...block,exit:1,output:{kind:'text',text:'line 1\nline 2\n'}}]}),
    copyText:async()=>{},returnToTerminal(){returned++;},
  });
  blocks.updateOwner();blocks.setChatPresentation(true,true,'4','unified');
  await new Promise(resolve=>setImmediate(resolve));
  const card=get('#command-block-list').children[0];
  const [summary,inspection,output]=card.children;
  assert.equal(summary.tagName,'SUMMARY');
  assert.equal(inspection.className,'command-block-inspection','inspection renders directly beneath summary, above output');
  assert.equal(output.tagName,'PRE');
  assert.equal(inspection.children[0].className,'command-block-actions','action buttons render first inside inspection');
  assert.equal(inspection.children[1].className,'command-block-meta-group','secondary OSC 133 metadata follows actions');

  const rowActions=summary.querySelector('.command-block-row-actions');
  assert.ok(rowActions,'row actions cluster lives inline inside summary');
  const fold=rowActions.querySelector('.command-block-fold');
  const pin=rowActions.querySelector('.command-block-bookmark');
  const inspect=rowActions.querySelector('.command-block-inspect');
  assert.ok(fold&&pin&&inspect);
  assert.equal(pin.children[0].tagName,'SVG','bookmark uses crisp inline SVG icon');
  assert.equal(pin.attributes['aria-label'],'Bookmark command');
  assert.equal(fold.attributes['aria-expanded'],'true');

  assert.equal(card.dataset.inspecting,undefined);
  inspect.click();
  assert.equal(card.dataset.inspecting,'true');
  assert.equal(inspect.attributes['aria-expanded'],'true');
  inspect.click();
  assert.equal(card.dataset.inspecting,undefined);
  assert.equal(inspect.attributes['aria-expanded'],'false');

  fold.click();
  assert.equal(card.open,false);
  assert.equal(fold.attributes['aria-expanded'],'false');
  fold.click();
  assert.equal(card.open,true);
  assert.equal(fold.attributes['aria-expanded'],'true');

  // Inline search close button closes search and returns focus to terminal.
  blocks.openFromCommand('search');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(get('#command-block-tools').dataset.search,'true');
  get('#block-search-close').click();
  assert.equal(get('#command-block-tools').dataset.search,undefined);
  assert.equal(get('#command-block-tools').open,false);
  assert.equal(returned,1);
});

test('timeline tracks hovered tick state and positions its tooltip dynamically below the rail',async()=>{
  const {get,document}=commandBlockDom();
  const rows=[7,6,5,4].map(sequence=>({...block,sequence:String(sequence),revision:String(sequence).repeat(64),
    exit:sequence===5?1:0,command:'cmd '+sequence}));
  const blocks=installCommandBlocks(document,{
    getOwner:()=>owner,read:async()=>({...snapshot,blocks:rows}),returnToTerminal(){},
  });
  blocks.updateOwner();blocks.setChatPresentation(true,true,'7','unified');
  await new Promise(resolve=>setImmediate(resolve));
  const rail=get('#block-timeline'),tip=get('#block-timeline-tip');
  tip.style={removeProperty(k){delete this[k];}};
  tip.offsetWidth=160;
  tip.offsetParent={getBoundingClientRect:()=>({left:0,top:0,width:420,height:300})};
  rail.offsetTop=64;rail.offsetHeight=18;
  rail.getBoundingClientRect=()=>({top:64,bottom:82,left:12,right:412,width:400});

  rail.events.pointermove({clientX:260,clientY:72,pointerId:1});
  assert.equal(tip.hidden,false);
  assert.equal(tip.style.top,'86px','tooltip tracks wrapped block bar directly below timeline rail');
  assert.equal(tip.style.left,'182px','tooltip centers near hovered tick inside panel bounds');
  assert.deepEqual(rail.children.map(span=>span.dataset.hover??null),[null,null,'true',null]);

  rail.events.pointerleave();
  assert.equal(tip.hidden,true);
  assert.deepEqual(rail.children.map(span=>span.dataset.hover??null),[null,null,null,null]);
});

test('Unified CSS and HTML preserve contrast tokens, prompt card border sync, inline actions and search controls',async()=>{
  const {readFileSync}=await import('node:fs');
  const read=rel=>readFileSync(new URL(rel,import.meta.url),'utf8');
  const workbench=read('../web/workbench.css');
  const style=read('../web/style.css');
  const welcome=read('../web/welcome.css');
  const html=read('../web/index.html');

  assert.match(workbench,/\[data-presentation="block"\],\[data-presentation="unified"\][\s\S]*--block-prompt-height/);
  assert.match(workbench,/\.viewport:focus-within\s*~\s*#terminal-chat-dock/);
  assert.doesNotMatch(workbench,/\.viewport:focus-within\s*\+\s*#terminal-chat-dock/);
  assert.match(workbench,/#terminal-chat-transcript:focus-within:not\(:has\(\.command-block\[data-filtering\]\)\)\s*\{[^}]*min-height:/);
  assert.match(workbench,/#command-block-list:not\(:empty,:has\(\.command-block\[data-filtering\]\)\)\s*\{[^}]*min-height:[^}]*overscroll-behavior-y:\s*auto/);
  assert.match(workbench,/@container pane \(width < [\d.]+rem\)\s*\{\s*#active-pane\[data-presentation="unified"\]\[data-chat-surface="prompt"\] #terminal-chat-surface\s*\{\s*display:\s*none/);
  assert.match(welcome,/\[data-presentation="block"\],\[data-presentation="unified"\][\s\S]*--prompt-height:\s*var\(--block-prompt-height/);
  assert.match(workbench,/#active-pane\[data-presentation="unified"\]\s+\.command-block\s*\{[^}]*background:\s*var\(--block-background,\s*transparent\)/);
  assert.match(style,/#terminal-chat-transcript\s+#command-block-list\s*\{[^}]*--border-subtle:[^}]*--accent-soft:/s);
  assert.match(workbench,/#block-bar\s+#block-reading-context\s*\{[^}]*color:\s*var\(--ui-text/s);
  assert.doesNotMatch(workbench,/right:\s*74px|padding-inline-end:\s*92px|content:\s*'Expand'/);
  assert.match(workbench,/#block-bar\s+#block-remove:hover:enabled\s*\{[^}]*--danger-soft/);
  assert.match(workbench,/#block-bar\s+:is\(#block-live,#block-review,#block-compare,#block-undo\):hover:enabled\s*\{[^}]*--accent-mid/);
  assert.match(workbench,/#block-timeline\s*>\s*\[data-hover=true\]/);
  assert.match(html,/id="icon-star"/);
  assert.match(html,/id="block-search-close"/);
  for(const pattern of [
    /id="block-find"[^>]*Ctrl\+Shift\+G/,
    /id="block-workspace"[^>]*Ctrl\+Shift\+Alt\+F/,
    /id="block-older"[^>]*Ctrl\+Shift\+\[/,
    /id="block-newer"[^>]*Ctrl\+Shift\+\]/,
  ])assert.match(html,pattern);
});

test('Unified row quick-copy and quick-rerun actions work in one click without opening Actions drawer',async()=>{
  const {get,document}=commandBlockDom();
  const copied=[],reran=[];
  const blocks=installCommandBlocks(document,{
    getOwner:()=>owner,
    read:async()=>snapshot,
    returnToTerminal(){},
    copyText:async text=>{copied.push(text);},
    reviewRerun:async(_owner,target)=>{reran.push(target);},
    canRerun:()=>true,
  });
  blocks.updateOwner();blocks.setChatPresentation(true,true,'7','unified');
  await new Promise(resolve=>setImmediate(resolve));
  const card=get('#command-block-list').children[0];
  const rowActions=card.children[0].children.find(child=>child.className==='command-block-row-actions');
  const quickCopy=rowActions.children.find(child=>child.className==='command-block-quick-copy');
  const quickRerun=rowActions.children.find(child=>child.className==='command-block-quick-rerun');
  assert.ok(quickCopy&&quickRerun,'Unified header exposes quick-copy and quick-rerun buttons');

  await quickCopy.events.click({preventDefault(){},stopPropagation(){}});
  assert.deepEqual(copied,[block.command]);
  assert.equal(quickCopy.dataset.copied,'true');
  assert.equal(card.dataset.inspecting,undefined,'quick-copy does not toggle inspection drawer');

  quickRerun.events.click({preventDefault(){},stopPropagation(){}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(reran,[{sequence:block.sequence,revision:block.revision}]);
});

test('Unified multi-select tracks block-bar selection state, clears on first Esc or Clear button, and goes live on second Esc',async()=>{
  const {get,document,focused}=commandBlockDom();
  const rows=[7,6,5,4].map(sequence=>({...block,sequence:String(sequence),revision:String(sequence).repeat(64),
    exit:sequence===5?1:0,command:'cmd '+sequence}));
  let live=0;
  const blocks=installCommandBlocks(document,{
    getOwner:()=>owner,
    read:async()=>({...snapshot,blocks:rows,bookmarked:['6']}),
    returnToTerminal(){live++;},
  });
  blocks.updateOwner();blocks.setChatPresentation(true,true,'7','unified');
  await new Promise(resolve=>setImmediate(resolve));

  const bar=get('#block-bar'),count=get('#block-count'),clearBtn=get('#block-clear-selection');
  const list=get('#command-block-list');
  const card=sequence=>list.children.find(item=>item.dataset.sequence===String(sequence));

  assert.equal(bar.dataset.selection,undefined);
  assert.equal(clearBtn.hidden,true);

  blocks.navigateCommandBlocks('previous');
  assert.equal(card(7).dataset.current,'true');
  assert.equal(bar.dataset.selection,'single');
  assert.equal(clearBtn.hidden,true);
  assert.match(count.title,/Shift\+↑\/↓.*Ctrl\+Enter.*Delete/);

  const press=(target,key,extra={})=>{
    let prevented=false;
    target.events.keydown({key,preventDefault(){prevented=true;},...extra});
    return prevented;
  };
  assert.equal(press(card(7).querySelector('summary'),'ArrowUp',{shiftKey:true}),true);
  assert.equal(bar.dataset.selection,'multi');
  assert.equal(clearBtn.hidden,false);
  assert.equal(clearBtn.disabled,false);
  assert.equal(card(6).dataset.current,'true');
  assert.equal(card(6).dataset.included,'true');
  assert.equal(card(7).dataset.included,'true');
  assert.match(count.title,/Esc to clear selection/);
  assert.equal(get('#command-block-status').textContent,'Selected 2 commands.');

  // First Escape clears multi-selection while keeping focus on the current block summary.
  assert.equal(press(card(6).querySelector('summary'),'Escape'),true);
  assert.equal(live,0,'first Escape clears range selection without leaving history');
  assert.equal(bar.dataset.selection,'single');
  assert.equal(clearBtn.hidden,true);
  assert.equal(card(6).dataset.current,'true');
  assert.equal(card(6).dataset.included,'false');
  assert.equal(card(7).dataset.included,'false');

  // Re-extend and clear via the toolbar Clear button, restoring focus to the current summary.
  assert.equal(press(card(6).querySelector('summary'),'ArrowUp',{shiftKey:true}),true);
  assert.equal(bar.dataset.selection,'multi');
  clearBtn.click();
  assert.equal(bar.dataset.selection,'single');
  assert.equal(clearBtn.hidden,true);
  assert.equal(focused(),card(5).querySelector('summary'));

  // Re-extend and clear via list-level Escape (e.g. when focus is on a row action or <pre>).
  assert.equal(press(card(5).querySelector('summary'),'ArrowUp',{shiftKey:true}),true);
  assert.equal(bar.dataset.selection,'multi');
  assert.equal(press(list,'Escape',{target:card(4).querySelector('pre')}),true);
  assert.equal(bar.dataset.selection,'single');
  assert.equal(focused(),card(4).querySelector('summary'));

  // Second Escape (with no range selection) returns to live terminal.
  assert.equal(press(card(4).querySelector('summary'),'Escape'),true);
  assert.equal(live,1);
  assert.equal(bar.dataset.selection,undefined);
});

test('Unified card actions expose keyboard shortcut hints and align quick-rerun eligibility with Ctrl+Enter',async()=>{
  const {get,document}=commandBlockDom();
  const rows=[
    {...block,sequence:'7',revision:'7'.repeat(64),exit:1,command:'make test',output:{kind:'text',text:'FAIL\n'}},
    {...block,sequence:'6',revision:'6'.repeat(64),exit:0,command:'echo one\necho two'},
    {...block,sequence:'5',revision:'5'.repeat(64),exit:0,command:'echo restored'},
  ];
  const blocks=installCommandBlocks(document,{
    getOwner:()=>owner,
    read:async()=>({...snapshot,blocks:rows,restored:['5']}),
    returnToTerminal(){},
    copyText:async()=>{},
    reviewRerun:async()=>true,
    filterOutput:async()=>({record:{sequence:'7',revision:'7'.repeat(64)},ranges:[]}),
    correct(){},
    askBlock(){},
  });
  blocks.updateOwner();blocks.setChatPresentation(true,true,'7','unified');
  await new Promise(resolve=>setImmediate(resolve));

  const [restoredCard,multilineCard,failedCard]=get('#command-block-list').children;
  assert.equal(restoredCard.querySelector('.command-block-quick-rerun'),null,'restored commands omit quick-rerun');
  assert.equal(multilineCard.querySelector('.command-block-quick-rerun'),null,'multiline commands omit quick-rerun to match Ctrl+Enter');

  const quickRerun=failedCard.querySelector('.command-block-quick-rerun');
  const fold=failedCard.querySelector('.command-block-fold');
  const pin=failedCard.querySelector('.command-block-bookmark');
  const filterBtn=failedCard.querySelector('.command-block-filter-lines');
  const copyOut=failedCard.querySelector('.command-block-copy');
  const correctBtn=failedCard.querySelector('.command-block-correction');
  const askBtn=failedCard.querySelector('.command-block-ask');
  const rerunBtn=failedCard.querySelector('.command-block-rerun');

  assert.equal(quickRerun.attributes['aria-keyshortcuts'],'Control+Enter');
  assert.equal(rerunBtn.attributes['aria-keyshortcuts'],'Control+Enter');
  assert.equal(fold.attributes['aria-keyshortcuts'],'Control+Alt+Z');
  assert.equal(pin.attributes['aria-keyshortcuts'],'Control+Shift+B');
  assert.match(pin.title,/Ctrl\+Shift\+B/);
  assert.equal(filterBtn.attributes['aria-keyshortcuts'],'Alt+Shift+F');
  assert.match(filterBtn.title,/Alt\+Shift\+F/);
  assert.equal(copyOut.attributes['aria-keyshortcuts'],'Control+Shift+Alt+C');
  assert.match(copyOut.title,/Ctrl\+Shift\+Alt\+C/);
  assert.equal(correctBtn.attributes['aria-keyshortcuts'],'Control+Alt+X');
  assert.match(correctBtn.title,/Ctrl\+Alt\+X/);
  assert.equal(askBtn.attributes['aria-keyshortcuts'],'Control+Shift+Q');
});

test('running pill state transitions and Unified mode tooltips update cleanly without redundant writes',async()=>{
  const {installTerminalChat}=await import('../web/terminal-chat.js');
  const elements=new Map();
  let titleWrites=0,stateWrites=0;
  const get=id=>{
    if(!elements.has(id)){
      let title='';
      const dataset=new Proxy({},{
        set(target,key,value){if(id==='#running-command'&&key==='state')stateWrites++;target[key]=value;return true;},
        deleteProperty(target,key){if(id==='#running-command'&&key==='state')stateWrites++;delete target[key];return true;},
      });
      const node={
        dataset,hidden:false,disabled:false,attributes:{},textContent:'',handlers:{},
        get title(){return title;},
        set title(value){if(id==='#terminal-unified-mode')titleWrites++;title=value;},
        addEventListener(type,fn){this.handlers[type]=fn;},
        append(){},
        getAttribute(name){return this.attributes[name];},
        setAttribute(name,value){this.attributes[name]=value;},
      };
      elements.set(id,node);
    }
    return elements.get(id);
  };
  let integrated=true,resolveInterrupt;
  const currentOwner={session:'a'};
  const chat=installTerminalChat({querySelector:get,activeElement:null},{
    getOwner:()=>currentOwner,
    blocks:{setChatPresentation(){},restorePosition(){}},
    canSend:()=>true,focusTerminal(){},revealCursor(){},onModeChange(){},
    integrated:()=>integrated,
    interrupt:()=>new Promise(resolve=>{resolveInterrupt=resolve;}),
    announce(){},
  });
  chat.updateOwner();chat.switchMode('unified');
  assert.match(get('#terminal-unified-mode').title,/Ctrl\+Shift\+\[\/\]/);
  assert.match(get('#terminal-unified-mode').title,/Ctrl\+Enter/);

  const job={program:'cargo-test',started_at_ms:Date.now()-4000,token:'c'.repeat(64)};
  const status={chat:{surface:'running',running:job,prompt:null,newest_completed:'1'}};
  chat.showStatus(status,currentOwner);
  assert.equal(get('#running-command').dataset.state,'active');
  assert.equal(get('#running-name').title,'cargo-test');

  const writesBefore=titleWrites+stateWrites;
  for(let i=0;i<50;i++)chat.showStatus({...status,unsupported:i},currentOwner);
  assert.equal(titleWrites+stateWrites,writesBefore,'streaming frames avoid redundant tooltip or state writes');

  const pending=get('#running-stop').handlers.click();
  assert.equal(get('#running-command').dataset.state,'stopping');
  resolveInterrupt(true);
  await pending;
  assert.equal(get('#running-command').dataset.state,'sent');

  chat.showStatus({chat:{surface:'prompt',prompt:'2',newest_completed:'1'}},currentOwner);
  assert.equal(get('#running-command').dataset.state,undefined);
  assert.equal(get('#running-name').title,'');

  integrated=false;
  chat.showStatus({chat:{surface:'passthrough',prompt:null,newest_completed:null}},currentOwner);
  assert.match(get('#terminal-unified-mode').title,/requires a local jsh session/);
});

test('Wave 3 Unified CSS and HTML enforce running pill continuity, distinct selection states, filter contrast, and focus-visible rings',async()=>{
  const {readFileSync}=await import('node:fs');
  const read=rel=>readFileSync(new URL(rel,import.meta.url),'utf8');
  const workbench=read('../web/workbench.css');
  const html=read('../web/index.html');

  assert.match(html,/id="running-indicator"/);
  assert.match(html,/id="block-clear-selection"[^>]*aria-keyshortcuts="Escape"/);
  assert.match(html,/id="block-review"[^>]*Ctrl\+Shift\+I/);
  assert.match(html,/id="block-older"[^>]*Shift\+↑/);
  assert.match(html,/id="block-newer"[^>]*Shift\+↓/);
  assert.match(html,/id="block-lines-copy"[^>]*aria-keyshortcuts="Control\+Enter"/);

  assert.match(workbench,/@keyframes aether-running-pulse/);
  assert.match(workbench,/#running-indicator\s*\{[^}]*animation:\s*aether-running-pulse/s);
  assert.match(workbench,/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[^}]*#running-indicator\s*\{\s*animation:\s*none/s);
  assert.match(workbench,/#running-time\s*\{[^}]*font-variant-numeric:\s*tabular-nums[^}]*border-radius:\s*999px/s);
  assert.match(workbench,/#active-pane\[data-chat-surface="running"\]\s+#terminal-chat-dock\s*\{[^}]*border-color:\s*var\(--accent-border\)/s);

  assert.match(workbench,/#block-bar\[data-selection="multi"\]/);
  assert.match(workbench,/#block-bar\s+#block-clear-selection/);
  assert.match(workbench,/#active-pane\[data-presentation="unified"\]\s+\.command-block\[data-outcome="failure"\]\[data-bookmarked="true"\]/);
  assert.match(workbench,/#active-pane\[data-presentation="unified"\]\s+#command-block-list\s+\.command-block\[data-current="true"\]\[data-included="true"\]/);
  assert.match(workbench,/#active-pane\[data-presentation="unified"\]\s+#block-lines-form\s*\{[^}]*--lines-surface:/s);

  for(const pattern of [
    /#block-bar\s+button:focus-visible/,
    /#block-timeline:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--accent\)/s,
    /#active-pane\[data-presentation="unified"\]\s+#command-block-list:focus-visible/,
    /#active-pane\[data-presentation="unified"\]\s+#command-block-list\s+\.command-block\s*>\s*summary:focus-visible/,
    /#terminal-chat-transcript\s+\.command-block-row-actions\s*>\s*button:focus-visible/,
    /#running-command\s+button:focus-visible/,
  ])assert.match(workbench,pattern);
});

test('Unified live/reading/unread bar state tracks scrolled reading without redundant writes and restores terminal focus on Escape',async()=>{
  const {get,document}=commandBlockDom();
  const list=get('#command-block-list'),create=document.createElement;
  Object.assign(list,{clientHeight:300,scrollHeight:1200,scrollTop:900,getBoundingClientRect:()=>({top:0,bottom:300})});
  document.createElement=tag=>{
    const node=create(tag);
    if(tag==='details')node.getBoundingClientRect=()=>({top:40,bottom:180});
    return node;
  };
  let rows=[6,5,4].map(sequence=>({...block,sequence:String(sequence),revision:String(sequence).repeat(64),
    exit:sequence===5?1:0,command:'cmd '+sequence}));
  let returned=0;
  const blocks=installCommandBlocks(document,{
    getOwner:()=>owner,
    read:async()=>({...snapshot,blocks:rows}),
    returnToTerminal(){returned++;},
  });
  blocks.updateOwner();blocks.setChatPresentation(true,true,'6','unified');
  await new Promise(resolve=>setImmediate(resolve));

  const bar=get('#block-bar'),liveBtn=get('#block-live'),tools=get('#command-block-tools');
  assert.equal(bar.dataset.liveState,'live');
  assert.equal(liveBtn.hidden,true);
  assert.equal(liveBtn.dataset.unread,undefined);

  // Scroll up into history -> reading state, zero redundant writes on steady ticks.
  list.scrollTop=120;
  list.events.scroll({target:list});
  assert.equal(bar.dataset.liveState,'reading');
  assert.equal(liveBtn.hidden,false);
  assert.equal(liveBtn.textContent,'Live ↓');
  let stateWrites=0;
  const rawState=bar.dataset.liveState;
  Object.defineProperty(bar.dataset,'liveState',{
    configurable:true,
    get(){return this._liveState;},
    set(value){stateWrites++;this._liveState=value;},
  });
  bar.dataset._liveState=rawState;
  for(let i=0;i<25;i++)list.events.scroll({target:list});
  assert.equal(stateWrites,0,'repeated scroll frames in steady reading state skip redundant liveState writes');

  // New command completes while scrolled up -> unread state & elevated unread pill.
  rows=[{...block,sequence:'7',revision:'7'.repeat(64),exit:0,command:'cmd 7'},...rows];
  blocks.setChatPresentation(true,true,'7','unified');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(bar.dataset.liveState,'unread');
  assert.equal(liveBtn.dataset.unread,'true');
  assert.equal(liveBtn.textContent,'1 new ↓');
  assert.match(liveBtn.title,/1 new command/);

  // Escape on #command-block-list (e.g. from <pre> or row action with no multi-selection) goes live and focuses terminal.
  const press=(target,key,extra={})=>{
    let prevented=false;
    target.events.keydown({key,preventDefault(){prevented=true;},...extra});
    return prevented;
  };
  assert.equal(press(list,'Escape',{target:list.children[0].querySelector('pre')}),true);
  assert.equal(returned,1);
  assert.equal(bar.dataset.liveState,'live');
  assert.equal(liveBtn.dataset.unread,undefined);
  assert.equal(liveBtn.hidden,true);

  // Escape on #block-bar clears multi-selection first (retaining current block), then goes live and restores terminal focus.
  blocks.navigateCommandBlocks('previous');
  blocks.navigateCommandBlocks('select-all');
  assert.equal(bar.dataset.selection,'multi');
  assert.equal(press(bar,'Escape'),true);
  assert.equal(returned,1,'first Escape on #block-bar clears range selection without leaving history');
  assert.equal(bar.dataset.selection,'single');
  assert.equal(press(bar,'Escape'),true);
  assert.equal(returned,2,'second Escape on #block-bar goes live and returns terminal focus');
  assert.equal(bar.dataset.selection,undefined);

  // Escape inside an open #command-block-tools drawer closes it and restores terminal focus (unless defaultPrevented).
  tools.open=true;
  assert.equal(press(tools,'Escape',{defaultPrevented:true}),false);
  assert.equal(tools.open,true);
  assert.equal(press(tools,'Escape'),true);
  assert.equal(tools.open,false);
  assert.equal(returned,3);
});

test('Unified failed and bookmark jump badges show live counts, update filter options, and wrap on 1-click',async()=>{
  const {get,document}=commandBlockDom();
  const filter=get('#block-filter');
  const filterOptions=['all','failed','slow','bookmarked'].map(value=>{
    const option=document.createElement('option');
    option.value=value;
    return option;
  });
  filter.append(...filterOptions);

  let rows=[7,6,5,4].map(sequence=>({...block,sequence:String(sequence),revision:String(sequence).repeat(64),
    exit:sequence===5||sequence===7?1:0,command:'cmd '+sequence}));
  let bookmarked=['4','6'];
  const blocks=installCommandBlocks(document,{
    getOwner:()=>owner,
    read:async()=>({...snapshot,blocks:rows,bookmarked,durations_ms:{4:1500,6:200}}),
    returnToTerminal(){},
  });
  blocks.updateOwner();blocks.setChatPresentation(true,true,'7','unified');
  await new Promise(resolve=>setImmediate(resolve));

  const jumpFailed=get('#block-jump-failed'),failedCount=get('#block-failed-count');
  const jumpBookmark=get('#block-jump-bookmark'),bookmarkCount=get('#block-bookmark-count');
  const list=get('#command-block-list');
  const current=()=>list.children.find(card=>card.dataset.current==='true')?.dataset.sequence;

  assert.equal(jumpFailed.hidden,false);
  assert.equal(jumpFailed.disabled,false);
  assert.equal(failedCount.textContent,'2');
  assert.equal(jumpBookmark.hidden,false);
  assert.equal(jumpBookmark.disabled,false);
  assert.equal(bookmarkCount.textContent,'2');
  assert.deepEqual(filterOptions.map(option=>option.textContent),[
    'All commands (4)','Failed (2)','Slow ≥ 1 s (1)','Bookmarked (2)',
  ]);

  // 1-click failed jump steps newest -> older -> wraps back to newest; Shift+Click reverses.
  jumpFailed.events.click({shiftKey:false});
  assert.equal(current(),'7');
  jumpFailed.events.click({shiftKey:false});
  assert.equal(current(),'5');
  jumpFailed.events.click({shiftKey:false});
  assert.equal(current(),'7','1-click failed jump wraps cleanly at boundary');
  jumpFailed.events.click({shiftKey:true});
  assert.equal(current(),'5','Shift+Click reverses failed jump direction');

  // 1-click bookmark jump cycles chronologically from sequence 5 (older -> 4 -> wraps to 6; Shift+Click newer -> 4).
  jumpBookmark.events.click({shiftKey:false});
  assert.equal(current(),'4');
  jumpBookmark.events.click({shiftKey:false});
  assert.equal(current(),'6');
  jumpBookmark.events.click({shiftKey:true});
  assert.equal(current(),'4');

  // Filtering to bookmarked disables the failed jump badge with an explanatory tooltip.
  filter.value='bookmarked';
  filter.events.change();
  assert.equal(jumpFailed.hidden,false);
  assert.equal(jumpFailed.disabled,true);
  assert.match(jumpFailed.title,/hidden by current filter/);
  assert.equal(jumpBookmark.disabled,false);
});

test('Wave 4 theme tokens and CSS/HTML enforce light/dark contrast, drawer cohesion, and focus-visible coverage',async()=>{
  const {readFileSync}=await import('node:fs');
  const {themeProperties,contrast}=await import('../web/theme.js');
  const read=rel=>readFileSync(new URL(rel,import.meta.url),'utf8');
  const html=read('../web/index.html');
  const style=read('../web/style.css');
  const workbench=read('../web/workbench.css');

  const rgb=value=>value.match(/\d+/g).map(Number);
  const ansi=Array.from({length:16},(_,i)=>[200+i,190+i,180+i]);
  const mixed={
    ui:{window_bg:[250,250,250],panel_bg:[240,240,240],text:[20,20,20],border:[185,185,185],text_disabled:[143,143,143]},
    terminal:{foreground:[225,232,240],background:[14,19,28],ansi_colors:ansi},
    tabbar:{active_border:[90,150,250]},
  };
  const tokens=themeProperties(mixed);
  assert.ok(contrast(rgb(tokens['--terminal-warning']),mixed.terminal.background)>=4.5,'--terminal-warning stays legible on dark terminal under light UI');
  assert.ok(contrast(rgb(tokens['--warning']),rgb(tokens['--warning-ink']))>=4.5,'--warning-ink stays legible on --warning');

  assert.match(html,/id="block-jump-failed"/);
  assert.match(html,/id="block-jump-bookmark"/);
  assert.match(style,/#terminal-chat-transcript\s+#command-block-tools\s*\{[^}]*background:\s*var\(--surface-1\)/s);
  assert.match(style,/#terminal-chat-transcript\s+#command-block-list\s*\{[^}]*--warning:\s*var\(--terminal-warning/s);
  assert.doesNotMatch(workbench,/#ffcd72|#281906/,'#block-preview removes hardcoded dark hex colors');
  assert.match(workbench,/#block-preview-text\s+mark\[aria-current\]\s*\{[^}]*var\(--warning\)[^}]*var\(--warning-ink/s);
  assert.match(workbench,/#command-review-outputs\s+pre\s*\{[^}]*background:\s*var\(--surface-input\)/s);
  assert.match(workbench,/#command-review\s+pre::highlight\(aether-output-match\)\s*\{[^}]*color:\s*var\(--accent-ink\)/s);
  assert.match(workbench,/#block-bar\[data-live-state="unread"\]/);
  assert.match(workbench,/#block-bar\s+#block-live\[data-unread="true"\]/);
  assert.match(workbench,/#block-bar\[data-live-state\]\s+#block-count::before/);
  assert.match(workbench,/@container\s+pane\s*\(width\s*<\s*380px\)\s*\{[^}]*#block-jump-failed,\s*#block-jump-bookmark/s);
  assert.match(workbench,/#command-review\s+:is\(pre,summary,button,input\):focus-visible/);
});


