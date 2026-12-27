import assert from 'node:assert/strict';
import test from 'node:test';
import {installHistory} from '../web/history.js';
import {CHANNEL_RENDITION_VERSION} from '../web/frames-v4.js';
import {CELL_WIDTH,CELL_HEIGHT,configureTerminalFont} from '../web/frames.js';
import {packedRow} from './fixtures/packed-channel.js';

function fixture(){
  const element=()=>({value:'',textContent:'',handlers:{},style:{},dataset:{},children:[],
    selectionStart:0,selectionEnd:0,focus(){},
    setSelectionRange(start,end){this.selectionStart=start;this.selectionEnd=end;},
    addEventListener(name,fn){this.handlers[name]=fn;},replaceChildren(...nodes){this.children=nodes;}});
  const fontEvents=new Map(),baked=[];
  const document={documentElement:{lang:'en',dir:'ltr'},fonts:{status:'loaded',
    addEventListener(name,fn){if(!fontEvents.has(name))fontEvents.set(name,[]);fontEvents.get(name).push(fn);}},
    createElement:tag=>tag==='canvas'?{getContext:()=>({...context})}:element()};
  let draws=0,position=0;
  const draw=()=>draws++;
  const context={globalAlpha:1,globalCompositeOperation:'source-over',direction:'ltr',textAlign:'start',
    filter:'none',shadowBlur:0,shadowOffsetX:0,shadowOffsetY:0,setTransform:draw,
    clearRect(){draw();baked.length=0;},fillRect(...box){draw();if(this.fillStyle==='#78a8f46b')baked.push(box);},
    fillText:draw,drawImage:draw,save(){},restore(){},beginPath(){},rect(){},clip(){}};
  const canvas={...element(),width:300,height:150,ownerDocument:document,getContext:()=>context,
    setPointerCapture(id){this.pointer=id;},hasPointerCapture(id){return this.pointer===id;},
    releasePointerCapture(){this.pointer=null;},
    getBoundingClientRect(){return {left:0,top:0,width:parseFloat(this.style.width)||300,height:parseFloat(this.style.height)||150};}};
  const overlay={...element(),ownerDocument:document},output=element();
  const panel={...element(),open:true};
  const viewport={...element(),scrollLeft:0,scrollTop:0,clientWidth:96,clientHeight:96,clientLeft:0,clientTop:0,
    scrollHeight:96,scrollWidth:96,closest:()=>panel,getBoundingClientRect:()=>({left:0,top:0})};
  const controls={form:element(),query:element(),find:element(),older:element(),newer:element(),useSelection:element(),
    oldest:element(),newest:element(),context:element(),cancel:element(),status:element(),enabled:()=>true};
  controls.query.select=()=>controls.query.setSelectionRange(0,controls.query.value.length);
  const owner={session:'history',epoch:1,generation:1},copies=[],searches=[],contexts=[],button=element();
  const snapshot={epoch:1,revision:'9',offset:0,total_rows:1,row_count:1,text:'A界A界'};
  const encode=foreground=>{
    const cell=(text,width)=>({text,width,foreground,background:'#000000',style:0});
    const pair=[cell('A',1),cell('界',2),cell(' ',0)];
    return JSON.stringify({...snapshot,owner,version:CHANNEL_RENDITION_VERSION,cols:6,rows:[{
      source:{row:'42',column:0},text_offsets:[0,1,2,2,3,4,4],paint:packedRow({wrapped:false,cells:[...pair,...pair]}),
    }]});
  };
  const reply={projection:encode('#ffffff')};
  const ui=installHistory({older:element(),newer:element(),refresh:element(),output,label:element(),getOwner:()=>owner,
    searchControls:controls,enableProjection:()=>true,visual:{viewport,spacer:element(),canvas,overlay},
    copyControls:{button,status:element(),verify:()=>true,write(){}},
    invoke:async(name,args)=>{
      if(name==='history_shell'){
        contexts.push(args);
        return reply.context();
      }
      if(name==='copy_projected_history'){
        copies.push(args.selection);
        if(reply.verify)return reply.verify();
        return {owner,text:'界'};
      }
      const {search}=args;
      searches.push(search);
      position=search.restart||search.direction==='newest'?1:position+(search.direction==='newer'?-1:1);
      const start=position===1?3:1;
      return {id:search.id,epoch:1,kind:'match',position,found:2,complete:true,start,end:start+1,snapshot,...reply};
    }});
  controls.query.value='界';
  return {owner,reply,encode,snapshot,output,overlay,copies,searches,contexts,canvas,ui,viewport,panel,baked,controls,
    fontsReady:()=>fontEvents.get('loadingdone').forEach(fn=>fn()),copy:()=>button.handlers.click(),
    status:()=>controls.status.textContent,draws:()=>draws,
    find:()=>controls.form.handlers.submit({preventDefault(){}}),
    older:()=>controls.older.handlers.click(),newer:()=>controls.newer.handlers.click()};
}

function reuse(h,overrides={}){
  Object.assign(h.reply,{kind:'page_match',owner:{...h.owner},snapshot:undefined,projection:undefined,...overrides});
}

function contextPage(h,sources=[41,42,43]){
  const page=JSON.parse(h.encode('#ffffff')),base=page.rows[0];
  page.rows=sources.map((source,index)=>({...base,source:{row:String(source),column:0},
    text_offsets:base.text_offsets.map(n=>n+index*(page.text.length+1))}));
  page.text=sources.map(()=>page.text).join('\n');
  page.total_rows=page.row_count=sources.length;
  page.revision='10';
  return JSON.stringify(page);
}

test('Show context anchors repeated text exactly, copies reflowed cells and resumes the same F3 search',async()=>{
  const h=fixture(),{controls:c,output}=h;
  assert.equal(c.context.disabled,true);
  h.reply.page_id=9;
  h.reply.context=()=>contextPage(h);
  await h.find();
  assert.equal(c.context.disabled,false);
  const open=(extra={})=>output.handlers.keydown({currentTarget:output,target:output,
    altKey:true,key:'Enter',preventDefault(){},...extra});
  for(const extra of [{defaultPrevented:true},{isComposing:true},{keyCode:229},{shiftKey:true},{ctrlKey:true},
      {metaKey:true},{currentTarget:c.form,target:c.query}]){
    await open({...extra,preventDefault(){assert.fail('stole a shortcut');}});
  }
  await open({repeat:true});
  assert.equal(h.contexts.length,0);
  await open();
  assert.deepEqual(h.contexts[0].anchor,{row:'42',column:0});
  assert.ok(h.contexts[0].shift<0);
  assert.equal(output.value,'A界A界\nA界A界\nA界A界');
  assert.deepEqual([output.selectionStart,output.selectionEnd],[8,9]);
  assert.match(h.status(),/Match 1 of 2 in context/);
  assert.equal(c.context.disabled,true);
  await h.copy();
  assert.deepEqual(h.copies[0],{anchor:{row:'41',column:0},columns:6,
    start_row:1,start_col:4,end_row:1,end_col:5,expected:'界'});
  // An automatic resize may replace the page while keeping the result.
  h.reply.context=()=>contextPage(h,[40,41,42,43]);
  await h.ui.refreshProjection();
  assert.deepEqual([output.selectionStart,output.selectionEnd],[13,14]);
  await output.handlers.keydown({currentTarget:output,key:'f',ctrlKey:true,preventDefault(){}});
  assert.equal(h.copies.length,1,'returning to the current query does not start a new one');
  reuse(h);
  await output.handlers.keydown({currentTarget:output,key:'F3',preventDefault(){}});
  assert.equal(h.searches[1].id,1);
  assert.equal(h.searches[1].restart,false);
  assert.equal(h.searches[1].reuse_page,9);
  assert.deepEqual([output.selectionStart,output.selectionEnd],[1,2]);
  assert.equal(c.context.disabled,false);
  await h.copy();
  assert.equal(h.copies[1].search_id,1);
  assert.equal(h.copies[1].position,2);
});

test('context requires shared source cells and keeps the raw selection on unrelated or foreign rows',async()=>{
  for(const change of [h=>contextPage(h,[40,41,43]),h=>contextPage(h).replace('"generation":1','"generation":2')]){
    const h=fixture(),{controls:c,output}=h;
    await h.find();
    h.reply.context=()=>change(h);
    await c.context.handlers.click();
    assert.match(h.status(),/Could not locate|foreign history projection/);
    assert.equal(output.value,'A界A界');
    assert.deepEqual([output.selectionStart,output.selectionEnd],[3,4]);
    assert.equal(c.context.disabled,false);
    await h.copy();
    assert.equal(h.copies[0].search_id,1);
    assert.equal(c.older.disabled,false);
  }
});

test('late context cannot displace a manual selection, canceled query or expired source',async()=>{
  for(const action of ['manual','edit','cancel','expire','dismiss']){
    const h=fixture(),{controls:c,output}=h;
    await h.find();
    let resolve;
    h.reply.context=()=>new Promise(done=>resolve=done);
    const pending=c.context.handlers.click();
    assert.equal(c.cancel.disabled,false);
    assert.equal(c.older.disabled,true);
    await c.context.handlers.click();
    assert.equal(h.contexts.length,1);
    if(action==='manual')output.setSelectionRange(0,1);
    if(action==='edit')c.query.handlers.input();
    if(action==='cancel')c.cancel.handlers.click();
    if(action==='expire')h.ui.updateRetained(h.owner,'43');
    if(action==='dismiss')h.ui.dismiss();
    const status=h.status();
    resolve(contextPage(h));await pending;
    assert.equal(output.value,action==='expire'?'':'A界A界');
    assert.equal(c.context.disabled,true);
    if(action==='manual'){
      assert.deepEqual([output.selectionStart,output.selectionEnd],[0,1]);
      assert.match(h.status(),/Selection changed/);
      assert.equal(c.older.disabled,false);
    }else{
      assert.equal(h.status(),status);
      assert.equal(c.older.disabled,true);
    }
  }
});

test('a short in-pane find reveals the canvas or selected row without moving the surrounding page',async()=>{
  for(const [inPlace,height,expected] of [[true,120,60],[true,60,54],[false,120,0]]){
    const h=fixture(),{panel,viewport}=h;
    Object.assign(panel,{scrollHeight:500,scrollTop:0,clientHeight:height,clientTop:0,
      classList:{contains:()=>inPlace},getBoundingClientRect:()=>({top:10})});
    viewport.getBoundingClientRect=()=>({top:100-panel.scrollTop,bottom:190-panel.scrollTop,height:90});
    await h.find();
    assert.equal(panel.scrollTop,expected);
    // Scrolling or re-painting manually must never snap the reader back.
    panel.scrollTop=5;
    viewport.handlers.scroll();
    assert.equal(panel.scrollTop,5);
  }
});

test('a same-page reply reuses only the acknowledged window and advances the copy receipt',async()=>{
  const h=fixture();
  h.reply.page_id=17;
  await h.find();
  assert.equal('reuse_page' in h.searches[0],false);
  const initial=h.draws();
  reuse(h);
  await h.older();
  assert.equal(h.searches[1].reuse_page,17);
  assert.equal(h.draws(),initial);
  assert.deepEqual([h.output.selectionStart,h.output.selectionEnd],[1,2]);
  assert.equal(h.overlay.children[0].style.left,'12px');
  await h.copy();
  assert.deepEqual(h.copies[0],{search_id:1,position:2,revision:'9',start:1,end:2,expected:'界'});
  await h.newer();
  assert.equal(h.searches[2].reuse_page,17);
  assert.equal(h.overlay.children[0].style.left,'48px');
  await h.copy();
  assert.equal(h.copies[1].position,1);
  await h.find();
  assert.equal('reuse_page' in h.searches[3],false);
  assert.match(h.status(),/history search page changed/);
});

test('new paint replaces the acknowledged ID and a legacy full reply retires it',async()=>{
  const h=fixture();
  h.reply.page_id=1;
  await h.find();
  const initial=h.draws();
  h.reply.page_id=2;
  h.reply.projection=h.encode('#112233');
  await h.older();
  assert.equal(h.searches[1].reuse_page,1);
  assert.ok(h.draws()>initial);
  delete h.reply.page_id;
  await h.newer();
  assert.equal(h.searches[2].reuse_page,2);
  await h.older();
  assert.equal('reuse_page' in h.searches[3],false);
  assert.match(h.status(),/Match 2 of 2/);
});

test('jumps reuse an acknowledged page, retain navigation capability and update verified copy',async()=>{
  const h=fixture();
  Object.assign(h.reply,{page_id:7,can_seek:true});
  await h.find();
  const initial=h.draws();
  delete h.reply.can_seek;
  reuse(h);
  await h.controls.oldest.handlers.click();
  await h.copy();
  assert.equal(h.controls.newest.disabled,false);
  assert.equal(h.copies[0].position,2);
  await h.controls.newest.handlers.click();
  await h.copy();
  assert.equal(h.copies[1].position,1);
  assert.equal(h.draws(),initial);
  assert.deepEqual(h.searches.slice(1).map(s=>[s.direction,s.reuse_page]),[['oldest',7],['newest',7]]);
});

test('foreign, mixed and stale compact results leave the current page and selection intact',async()=>{
  for(const change of [
    {page_id:2},{owner:undefined},{owner:{session:'other',epoch:1,generation:1}},
    {owner:{session:'history',epoch:1,generation:2}},{owner:{session:'history',epoch:2,generation:1}},
    {projection:''},{snapshot:{}},{start:0},{position:1},{found:3},{complete:false},
  ]){
    const h=fixture();
    h.reply.page_id=1;
    await h.find();
    reuse(h,change);
    await h.older();
    assert.match(h.status(),/history search (page changed|range|count)/);
    assert.deepEqual([h.output.value,h.output.selectionStart,h.output.selectionEnd],['A界A界',3,4]);
    assert.equal(h.controls.older.disabled,true);
  }
});

test('invalid page IDs and oversized projections cannot opt in to abbreviated replies',async()=>{
  for(const id of [0,-1,'1',1.5,2**32,null]){
    const h=fixture();
    h.reply.page_id=id;
    await h.find();
    assert.match(h.status(),/invalid history search page id/);
    assert.equal(h.output.value,'');
  }
  const h=fixture();
  h.reply.page_id=1;
  h.reply.projection=' '.repeat(256*1024)+h.reply.projection;
  await h.find();
  reuse(h);
  await h.older();
  assert.equal('reuse_page' in h.searches[1],false);
  assert.match(h.status(),/history search page changed/);
});

test('Use selection waits for the projected SSH receipt and cannot overwrite a later draft',async()=>{
  const h=fixture(),{query,useSelection}=h.controls;
  await h.find();
  query.value='draft';query.handlers.input();
  let resolve;
  h.reply.verify=()=>new Promise(done=>resolve=done);
  const first=useSelection.handlers.click();
  await useSelection.handlers.click();
  assert.equal(h.copies.length,1);
  assert.deepEqual(h.copies[0],{search_id:1,position:1,revision:'9',start:3,end:4,expected:'界'});
  query.value='new draft';query.handlers.input();
  resolve({owner:h.owner,text:'界'});
  await first;
  assert.equal(query.value,'new draft');
  const changed=useSelection.handlers.click();
  resolve({owner:h.owner,text:'x'});await changed;
  assert.match(h.status(),/selection changed/);
  assert.equal(query.value,'new draft');
  const late=useSelection.handlers.click();
  h.ui.dismiss();
  resolve({owner:h.owner,text:'界'});await late;
  assert.equal(query.value,'new draft');
  assert.equal(h.status(),'');
  const fresh=useSelection.handlers.click();
  resolve({owner:h.owner,text:'界'});await fresh;
  assert.equal(query.value,'界');
  assert.match(h.status(),/Press Enter/);
});

test('Ctrl+F from the history grid verifies a rectangular selection using its cell anchors',async()=>{
  const h=fixture();
  await h.find();
  const pointer={button:0,pointerId:7,clientX:16,clientY:8,altKey:true,preventDefault(){}};
  h.canvas.handlers.pointerdown(pointer);
  h.canvas.handlers.pointerup(pointer);
  await h.viewport.handlers.keydown({key:'F',ctrlKey:true,currentTarget:h.viewport,preventDefault(){}});
  assert.deepEqual(h.copies[0],{rectangular:true,anchor:{row:'42',column:0},columns:6,
    start_row:0,end_row:1,start_col:1,end_col:2,expected:'界',raw_rows:true,row_count:1});
  assert.match(h.status(),/Press Enter/);
});

test('history navigation reuses a byte-identical page but moves the wide selection and copy receipt',async()=>{
  const h=fixture();
  await h.find();
  assert.match(h.status(),/Match 1 of 2/);
  const initial=h.draws();
  assert.ok(initial>0);
  assert.equal(h.overlay.children[0].style.left,'48px');
  await h.copy();
  await h.older();
  assert.equal(h.draws(),initial);
  assert.equal(h.overlay.children[0].style.left,'12px');
  assert.equal(h.overlay.children[0].style.width,'24px');
  assert.deepEqual([h.output.selectionStart,h.output.selectionEnd],[1,2]);
  await h.copy();
  assert.deepEqual(h.copies.map(c=>[c.search_id,c.position,c.start,c.end]),[[1,1,3,4],[1,2,1,2]]);
  await h.newer();
  assert.equal(h.draws(),initial);
  assert.equal(h.overlay.children[0].style.left,'48px');
  await h.find();
  assert.ok(h.draws()>initial,'a new search gets its own page');
});

test('a change in paint, source receipt or attachment still invalidates history page reuse',async()=>{
  const h=fixture();
  await h.find();
  const initial=h.draws();
  h.reply.projection=h.encode('#11aa22');
  await h.older();
  assert.ok(h.draws()>initial);
  h.reply.snapshot={...h.snapshot,revision:'10'};
  await h.newer();
  assert.match(h.status(),/projection changed its source/);
  assert.deepEqual([h.output.selectionStart,h.output.selectionEnd],[1,2]);
  delete h.reply.snapshot;
  await h.find();
  h.owner.generation++;
  await h.older();
  assert.match(h.status(),/foreign history projection/);
});

test('narrowing or scaling a searched page keeps the whole wide hit visible until the reader scrolls',async()=>{
  const h=fixture();
  const resize=(width,size)=>{
    const oldHeight=CELL_HEIGHT,oldWidth=CELL_WIDTH;
    h.viewport.clientWidth=width;
    configureTerminalFont(null,{font_family:'monospace',font_size:size});
    h.ui.refreshGeometry(oldHeight,oldWidth);
  };
  try{
    await h.find();
    assert.equal(h.viewport.scrollLeft,0);
    resize(60,18);
    assert.equal(h.viewport.scrollLeft,12);
    resize(60,24);
    assert.equal(h.viewport.scrollLeft,36);
    assert.equal(h.output.value.slice(h.output.selectionStart,h.output.selectionEnd),'界');
    h.viewport.scrollLeft=12;
    h.viewport.handlers.scroll();
    resize(48,24);
    assert.equal(h.viewport.scrollLeft,12,'manual navigation takes priority');
    await h.older();
    h.ui.dismiss();
    resize(24,24);
    assert.equal(h.viewport.scrollLeft,12,'dismissed searches no longer follow the hit');
  }finally{resize(96,18);}
});

test('a cached history page refreshes its glyphs and clears old highlights across font and DPR changes',async()=>{
  const h=fixture(),originalScale=globalThis.devicePixelRatio;
  const resize=size=>{
    const oldHeight=CELL_HEIGHT,oldWidth=CELL_WIDTH;
    configureTerminalFont(null,{font_family:'monospace',font_size:size});
    h.ui.refreshGeometry(oldHeight,oldWidth);
  };
  try{
    globalThis.devicePixelRatio=1;
    await h.find();
    const initial=h.draws();
    h.fontsReady();await Promise.resolve();
    assert.ok(h.draws()>initial);
    resize(24);
    assert.equal(h.overlay.children[0].style.left,'64px');
    await h.older();
    assert.equal(h.overlay.children[0].style.width,'32px');
    assert.equal(h.overlay.children[0].style.left,'16px');
    globalThis.devicePixelRatio=2;
    await h.newer();
    assert.deepEqual(h.baked,[[64,0,32,32]]);
    assert.equal(h.overlay.hidden,true);
    assert.equal(h.overlay.children.length,0);
    await h.older();
    assert.deepEqual(h.baked,[[16,0,32,32]]);
    globalThis.devicePixelRatio=1;
    await h.newer();
    assert.deepEqual(h.baked,[]);
    assert.equal(h.overlay.children.length,1);
    assert.equal(h.overlay.children[0].style.left,'64px');
  }finally{
    if(originalScale===undefined)delete globalThis.devicePixelRatio;else globalThis.devicePixelRatio=originalScale;
    resize(18);
  }
});

test('a search step releases a rectangular drag, retires hidden highlights and respects history expiry',async()=>{
  const h=fixture();
  await h.find();
  const pointer={button:0,pointerId:7,clientX:2,clientY:8,altKey:true,preventDefault(){}};
  h.canvas.handlers.pointerdown(pointer);
  h.canvas.handlers.pointermove({...pointer,clientX:42});
  assert.equal(h.canvas.pointer,7);
  assert.equal(h.overlay.children[0].style.width,'48px');
  await h.older();
  assert.equal(h.canvas.pointer,null);
  h.canvas.handlers.pointermove({...pointer,clientX:66});
  assert.deepEqual([h.output.selectionStart,h.output.selectionEnd],[1,2]);
  assert.equal(h.overlay.children[0].style.width,'24px');
  h.panel.open=false;
  await h.newer();
  assert.equal(h.overlay.hidden,true);
  assert.equal(h.overlay.children.length,0);
  h.panel.open=true;
  h.panel.handlers.toggle();
  assert.equal(h.overlay.children[0].style.left,'48px');
  h.ui.updateRetained(h.owner,'43');
  assert.equal(h.viewport.hidden,true);
  assert.equal(h.overlay.children.length,0);
  assert.equal(h.output.value,'');
});

test('oversized encoded history projections are displayed without caching the wire payload',async()=>{
  const h=fixture();
  h.reply.projection=' '.repeat(256*1024)+h.reply.projection;
  await h.find();
  const first=h.draws();
  await h.older();
  assert.match(h.status(),/Match 2 of 2/);
  assert.ok(h.draws()>first);
});
