import test from 'node:test';
import assert from 'node:assert/strict';
import {capturedFileReferences,installCommandBlocks,validateCommandBlockSnapshot,validateFrozenReview} from '../web/command-blocks.js';

const owner={session:'a'.repeat(32),epoch:3,generation:2};
const block={
  sequence:'4',revision:'a'.repeat(64),execution_id:'execution-2',shell_session:null,shell_sequence:'2',
  command:'printf 文',cwd:'/tmp',exit:null,provenance:'shell_reported',
  output:{kind:'text',text:'文\n'},
};
const snapshot={owner,enabled:true,blocks:[block],bookmarked:[]};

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
    {blocks:[{...block,output:{kind:'text',text:'文'.repeat(5462)}}]},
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
    append(...items){for(const child of items){child.parent=this;this.children.push(child);}},
    prepend(child){child.parent=this;this.children.unshift(child);},
    insertBefore(child,next){child.parent=this;this.children.splice(next?this.children.indexOf(next):this.children.length,0,child);},
    replaceChildren(...items){this.children=[];this.append(...items);},
    addEventListener(name,fn){this.events[name]=fn;},
    setAttribute(){},focus(){focused=this;},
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
