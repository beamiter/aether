import assert from 'node:assert/strict';
import test from 'node:test';
import {installHistory} from '../web/history.js';
import {CELL_HEIGHT} from '../web/frames.js';
import {CHANNEL_RENDITION_VERSION,MAX_PROJECTED_HISTORY_ROWS} from '../web/frames-v4.js';
import {packedRow} from './fixtures/packed-channel.js';

function fixture(projected=true){
  const document={hasFocus:()=>true},panel={open:true,addEventListener(){}};
  const element=()=>({style:{},dataset:{},handlers:{},focus(){document.activeElement=this;},
    addEventListener(name,fn){this.handlers[name]=fn;},closest:()=>panel});
  const output={...element(),ownerDocument:document,value:'',scrollHeight:900,selectionStart:0,selectionEnd:0,
    setSelectionRange(start,end){this.selectionStart=start;this.selectionEnd=end;}};
  const first=element(),latest=element(),refresh=element(),label=element();
  const viewport={...element(),scrollLeft:0,scrollTop:0,clientHeight:2*CELL_HEIGHT};
  const context={setTransform(){},save(){},restore(){},clearRect(){},fillRect(){},fillText(){},beginPath(){},clip(){},rect(){}};
  const canvas={...element(),getContext:()=>context};
  const owner={session:'remote',epoch:7,generation:2},requests=[];
  let current=owner;
  const ui=installHistory({first,latest,older:element(),newer:element(),refresh,output,label,
    visual:{viewport,spacer:element(),canvas},enableProjection:()=>projected,getOwner:()=>current,
    invoke(name,args){assert.equal(name,'history_shell');return new Promise(resolve=>requests.push({args,resolve}));}});
  const reply=(start,letters,offset=0,total=letters.length+offset)=>{
    const text=[...letters].join('\n'),page={text,revision:'9',offset,total_rows:total};
    if(!projected)return {...page,epoch:owner.epoch,row_count:letters.length};
    const rows=[...letters].map((text,index)=>({
      source:{row:String(start+index),column:0},text_offsets:[2*index,2*index+1],
      paint:packedRow({wrapped:false,cells:[{text,width:1,foreground:'#ffffff',background:'#000000',style:0}]})
    }));
    return JSON.stringify({...page,owner,version:CHANNEL_RENDITION_VERSION,cols:1,rows});
  };
  const click=button=>{button.focus();return button.handlers.click();};
  const key=(target,key,extra={})=>{
    target.focus();
    let prevented=false;
    const pending=target.handlers.keydown({target,key,altKey:true,preventDefault(){prevented=true;},...extra});
    return {prevented,pending};
  };
  return {owner,requests,output,viewport,document,panel,label,ui,first,latest,refresh,reply,click,key,
    rotate(){current={...owner,generation:3};}};
}

test('endpoint requests bypass the reading anchor and scroll both surfaces to fresh archive edges',async()=>{
  const h=fixture();
  const start=h.click(h.refresh);
  h.requests[0].resolve(h.reply(120,'ABCD',0,123));await start;
  h.output.setSelectionRange(0,1);
  const first=h.click(h.first);
  assert.equal(h.requests[1].args.offset,MAX_PROJECTED_HISTORY_ROWS);
  assert.ok(!('anchor' in h.requests[1].args));
  h.requests[1].resolve(h.reply(1,'WXYZ',200));await first;
  assert.equal(h.viewport.scrollTop,0);
  assert.equal(h.document.activeElement,h.viewport);
  assert.match(h.label.textContent,/archived rows 1–4 of 204/);
  const end=h.key(h.viewport,'PageDown');
  assert.equal(end.prevented,true);
  assert.equal(h.requests[2].args.offset,0);
  assert.ok(!('anchor' in h.requests[2].args));
  h.requests[2].resolve(h.reply(205,'EFGH',0,208));await end.pending;
  assert.equal(h.viewport.scrollTop,2*CELL_HEIGHT);
  assert.equal(h.output.scrollTop,h.output.scrollHeight);
  assert.match(h.label.textContent,/archived rows 205–208 of 208/);
  const again=h.key(h.output,'PageUp');
  h.requests[3].resolve(h.reply(1,'WXYZ',204));await again.pending;
  assert.equal(h.document.activeElement,h.output);
  assert.equal(h.output.scrollTop,0);
});

test('a rolling SSH archive clears stale rows immediately and retries a raced boundary at most once',async()=>{
  const h=fixture();
  const initial=h.click(h.latest);
  h.requests[0].resolve(h.reply(21,'ABCD'));await initial;
  const pending=h.click(h.first);
  h.ui.updateRetained(h.owner,'31');
  assert.equal(h.output.value,'');
  assert.equal(h.viewport.hidden,true);
  h.requests[1].resolve(h.reply(22,'BCDE'));await new Promise(setImmediate);
  assert.deepEqual(h.requests[2].args,h.requests[1].args);
  h.requests[2].resolve(h.reply(31,'JKLM'));await pending;
  assert.equal(h.output.value,'J\nK\nL\nM');
  const next=h.click(h.first);
  h.ui.updateRetained(h.owner,'32');
  h.requests[3].resolve(h.reply(31,'JKLM'));await new Promise(setImmediate);
  h.ui.updateRetained(h.owner,'33');
  h.requests[4].resolve(h.reply(32,'KLMN'));await next;
  assert.equal(h.requests.length,5);
  assert.equal(h.output.value,'');
  assert.match(h.label.textContent,/source expired/);
});

test('refresh keeps its reading anchor after a jump and a hidden or deactivated view cannot steal focus',async()=>{
  const h=fixture();
  const start=h.click(h.latest);
  h.requests[0].resolve(h.reply(71,'ABCD'));await start;
  h.output.setSelectionRange(0,1);
  const refresh=h.click(h.refresh);
  assert.deepEqual(h.requests[1].args.anchor,{row:'71',column:0});
  h.requests[1].resolve(h.reply(71,'ABCD',6));await refresh;
  assert.equal(h.output.value.slice(h.output.selectionStart,h.output.selectionEnd),'A');
  const latest=h.key(h.viewport,'PageDown');
  h.ui.updateRetained(h.owner,'72');
  h.document.activeElement=h.document.body={};
  h.requests[2].resolve(h.reply(80,'XYZ'));await latest.pending;
  assert.equal(h.document.activeElement,h.viewport);
  const inactive=h.click(h.first);
  h.document.hasFocus=()=>false;
  h.requests[3].resolve(h.reply(72,'BCD',6));await inactive;
  assert.equal(h.document.activeElement,h.first);
  const lost=h.click(h.latest);
  h.ui.updateRetained(h.owner,null);
  h.requests[4].resolve(h.reply(80,'XYZ'));await lost;
  assert.equal(h.output.value,'');
  assert.equal(h.requests.length,5);
});

test('the last jump wins without stealing focus, restoring a retired pane or overriding dismissal',async()=>{
  const h=fixture();
  const pending=h.click(h.first);
  for(let i=0;i<80;i++)h.click(i%2?h.latest:h.first);
  h.output.focus();
  h.requests[0].resolve(h.reply(1,'A'));await new Promise(setImmediate);
  assert.equal(h.requests.length,2);
  assert.equal(h.requests[1].args.offset,0);
  h.requests[1].resolve(h.reply(13,'Z'));await pending;
  assert.equal(h.document.activeElement,h.output);
  const dismissed=h.click(h.first);
  h.ui.dismiss();
  h.requests[2].resolve(h.reply(1,'B'));await dismissed;
  assert.equal(h.output.value,'Z');
  const retired=h.click(h.latest);h.rotate();
  h.requests[3].resolve(h.reply(14,'X'));await retired;
  assert.equal(h.output.value,'Z');
});

test('an empty projected or legacy text archive stays usable as output returns',async()=>{
  for(const projected of [false,true]){
    const h=fixture(projected);
    const first=h.click(h.first);
    assert.equal(h.requests[0].args.offset,projected?MAX_PROJECTED_HISTORY_ROWS:1024);
    h.requests[0].resolve(h.reply(1,''));await first;
    assert.equal(h.document.activeElement,h.output);
    assert.equal(h.viewport.hidden,true);
    assert.match(h.label.textContent,/no archived rows/);
    const latest=h.click(h.latest);
    h.requests[1].resolve(h.reply(1,'MN'));await latest;
    assert.equal(h.output.value,'M\nN');
    assert.equal(h.document.activeElement,projected?h.viewport:h.output);
  }
});

test('archive shortcuts ignore composition, repetitions and other modifier chords',()=>{
  const h=fixture();
  for(const other of [{altKey:false},{ctrlKey:true},{metaKey:true},{shiftKey:true},{isComposing:true},
    {keyCode:229},{defaultPrevented:true}])assert.equal(h.key(h.output,'PageDown',other).prevented,false);
  assert.equal(h.key(h.output,'PageUp',{repeat:true}).prevented,true);
  h.panel.open=false;
  assert.equal(h.key(h.viewport,'PageUp').prevented,false);
  assert.equal(h.requests.length,0);
});

async function browsing(start=373,total=500){
  const h=fixture();
  h.viewport.clientHeight=12*CELL_HEIGHT;
  const reply=(row,now=total,count=128)=>h.reply(row,'X'.repeat(count),now-row-count+1,now);
  const pending=h.click(h.refresh);
  h.requests[0].resolve(reply(start));await pending;
  h.viewport.focus();
  const press=(key,extra={})=>h.key(h.viewport,key,{altKey:false,...extra});
  return {...h,reply,press};
}

test('Page Up crosses a dense archive edge by one screen with overlap and no repeated reads',async()=>{
  const h=await browsing();
  h.viewport.scrollTop=5;
  h.viewport.scrollLeft=40;
  const {pending,prevented}=h.press('PageUp');
  assert.equal(prevented,true);
  assert.deepEqual(h.requests[1].args.anchor,{row:'373',column:0});
  assert.equal(h.requests[1].args.shift,-31);
  // The byte budget of the earlier window only allows 32 projected rows.
  h.requests[1].resolve(h.reply(342,540,32));await pending;
  assert.equal(h.viewport.scrollTop,20*CELL_HEIGHT,'clamp the partial row at the bottom');
  assert.equal(h.viewport.scrollLeft,40);
  assert.equal(h.document.activeElement,h.viewport);
  await h.press('PageUp').pending;
  assert.equal(h.viewport.scrollTop,9*CELL_HEIGHT);
  await h.press('PageDown').pending;
  assert.equal(h.viewport.scrollTop,20*CELL_HEIGHT);
  assert.equal(h.requests.length,2);
});

test('Page Down anchors the overlapping row across appends and clamps at the new last page',async()=>{
  const h=await browsing(100,300);
  h.viewport.scrollTop=116*CELL_HEIGHT;
  const {pending}=h.press('PageDown');
  assert.deepEqual(h.requests[1].args.anchor,{row:'227',column:0});
  assert.equal(h.requests[1].args.shift,0);
  h.requests[1].resolve(h.reply(183,310));await pending;
  assert.equal(h.viewport.scrollTop,44*CELL_HEIGHT);
  assert.match(h.label.textContent,/183–310 of 310/);
  for(let i=0;i<20;i++)await h.press('PageDown').pending;
  assert.equal(h.viewport.scrollTop,116*CELL_HEIGHT);
  assert.equal(h.requests.length,2,'paging at the last known row stays on the snapshot');
});

test('archive paging orders quick reversals and bounds distinct steps during an SSH read',async()=>{
  const h=await browsing();
  h.viewport.scrollTop=3;
  const {pending}=h.press('PageUp');
  for(let i=0;i<20;i++)h.press('PageUp',{repeat:true});
  h.press('PageUp');
  for(let i=0;i<20;i++)h.press('PageDown');
  assert.equal(h.requests.length,2);
  h.requests[1].resolve(h.reply(342));
  await pending;
  assert.equal(h.viewport.scrollTop,(31-2*11+7*11)*CELL_HEIGHT+3);
  assert.equal(h.requests.length,2);
});

test('a late archive step cannot displace a manual selection, scroll, new pane or changed focus',async()=>{
  for(const reason of ['selection','scroll','blur','owner','dismiss','expired']){
    const h=await browsing();
    const {pending}=h.press('PageUp');
    h.press('PageUp');
    if(reason==='selection')h.output.setSelectionRange(1,4);
    if(reason==='scroll')h.viewport.scrollTop=4*CELL_HEIGHT;
    if(reason==='blur'){h.viewport.handlers.blur();h.viewport.focus();}
    if(reason==='owner')h.rotate();
    if(reason==='dismiss')h.ui.dismiss();
    if(reason==='expired')h.ui.updateRetained(h.owner,'380');
    h.requests[1].resolve(h.reply(342));await pending;
    assert.equal(h.requests.length,2,reason);
    if(reason==='expired')assert.equal(h.output.value,'');
    else assert.match(h.label.textContent,/373–500 of 500/,reason);
    if(reason==='selection')assert.equal(h.output.selectionEnd,4);
    if(reason==='scroll')assert.equal(h.viewport.scrollTop,4*CELL_HEIGHT);
  }
});

test('Page Up and Page Down keep native text selection and shortcuts outside the plain grid',async()=>{
  const h=await browsing();
  for(const extra of [{defaultPrevented:true},{ctrlKey:true},{metaKey:true},{shiftKey:true},
    {isComposing:true},{keyCode:229}])assert.equal(h.press('PageUp',extra).prevented,false);
  assert.equal(h.key(h.output,'PageUp',{altKey:false}).prevented,false);
  h.output.setSelectionRange(0,3);
  assert.equal(h.press('PageDown').prevented,false);
  assert.equal(h.press('PageUp').prevented,false);
  assert.equal(h.requests.length,1);
});

test('opening History focuses its projected grid without overriding later focus, selection or dismissal',async()=>{
  for(const reason of ['grid','legacy','empty','moved','hidden','blur','owner','closed']){
    const h=fixture(reason!=='legacy');
    h.click(h.refresh);
    const pending=h.ui.focusGrid();
    if(reason==='moved')h.output.focus();
    if(reason==='hidden')h.panel.open=false;
    if(reason==='blur')h.document.hasFocus=()=>false;
    if(reason==='owner')h.rotate();
    if(reason==='closed')h.ui.dismiss();
    h.requests[0].resolve(h.reply(1,reason==='empty'?'':'ABCDE'));
    await pending;
    assert.equal(h.document.activeElement,reason==='grid'?h.viewport:reason==='moved'?h.output:h.refresh,reason);
  }
  const h=await browsing();
  h.output.focus();
  h.output.setSelectionRange(1,2);
  await h.ui.focusGrid();
  assert.equal(h.document.activeElement,h.output);
});

test('a late paging reply cannot erase a boundary jump or a separate width correction',async()=>{
  for(const reason of ['latest','resize']){
    const h=await browsing();
    const {pending}=h.press('PageUp');
    h.press('PageUp');
    if(reason==='latest')h.click(h.latest);
    else{
      h.ui.refreshProjection(2);
      h.viewport.handlers.blur();
      h.output.focus();
    }
    h.requests[1].resolve(h.reply(342));await new Promise(setImmediate);
    assert.equal(h.requests.length,3,reason);
    const read=h.requests[2];
    if(reason==='latest'){
      assert.equal(read.args.anchor,undefined);
      assert.equal(read.args.offset,0);
      read.resolve(h.reply(401,528));
    }else{
      assert.deepEqual(read.args.anchor,{row:'373',column:0});
      const current=JSON.parse(h.reply(373));
      read.resolve(JSON.stringify({...current,cols:2}));
    }
    await pending;
    assert.equal(h.requests.length,3,reason);
    assert.equal(h.viewport.scrollTop,reason==='latest'?116*CELL_HEIGHT:0);
    if(reason==='resize')assert.equal(h.document.activeElement,h.output);
  }
});
