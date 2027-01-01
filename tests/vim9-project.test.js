import assert from 'node:assert/strict';
import test from 'node:test';
import {installTerminalKeys} from '../web/terminal-keys.js';
import {installProjectTools,vimShortcut} from '../web/vim9-project.js';
import {installVimSurface,vimHit} from '../web/vim9-surface.js';

test('a Vim poll drains a second click queued while the first release is in flight',async t=>{
  const events={},motions=[];
  const canvas={
    addEventListener(type,callback){events[type]=callback;},
    setPointerCapture(){},
    getBoundingClientRect:()=>({left:10,top:15,width:160,height:80}),
  };
  const frame={supported:true,rows:4,columns:8,windows:[{
    view:{row:0,column:0,rows:4,columns:8},window:2,buffer:4,changedtick:9,native_pointer:true,
  }]};
  const view={entry:'V',canvas,terminal:{rows:Array(4),cols:8},native:{generation:'9',frame}};
  const observer=globalThis.ResizeObserver;
  globalThis.ResizeObserver=class{observe(){}};
  t.after(()=>{if(observer)globalThis.ResizeObserver=observer;else delete globalThis.ResizeObserver;});
  const releases=[];
  const surface=installVimSurface({viewport:{},canvas,getEntry:()=>view.entry,getSurface:()=>view,
    focus(){},send(_,fields){
      const {kind}=fields.hit.motion;
      motions.push(kind);
      return kind==='release'?new Promise(resolve=>releases.push(resolve)):Promise.resolve();
    }});
  const press={button:0,pointerId:1,clientX:15,clientY:20,preventDefault(){}};
  function click(){
    events.pointerdown(press);
    events.pointerup({...press,clientX:55});
    events.lostpointercapture();
  }
  click();
  const poll=surface.flushPointerWrites('V').then(()=>motions.push('poll'));
  click();
  releases[0]();
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(motions,['press','release','press','release']);
  releases[1]();
  await poll;
  assert.equal(motions.at(-1),'poll');

  click();
  const oldPoll=surface.flushPointerWrites('V');
  surface.reset();
  view.entry='W';
  click();
  releases[2]();
  await oldPoll;
  let ready=false;
  const nextPoll=surface.flushPointerWrites('W').then(()=>{ready=true;});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(ready,false);
  releases[3]();
  await nextPoll;
  assert.equal(ready,true);
});

test('editor bindings preserve Vim commands, composition, AltGraph and plain function keys',()=>{
  for(const key of ['p','o','w','g','f','b','v','c','i','['])assert.equal(vimShortcut({ctrlKey:true,key}),null);
  const chords={p:'find',o:'open',g:'goto',f:'search',b:'build',w:'close_buffer',s:'save_all',
    PageUp:'previous_buffer',PageDown:'next_buffer'};
  for(const [key,expected] of Object.entries(chords)){
    const press={key,ctrlKey:true,shiftKey:true};
    assert.equal(vimShortcut(press),expected);
    for(const extra of [{defaultPrevented:true},{isComposing:true},{keyCode:229},{getModifierState:()=>true},{altKey:true}]){
      assert.equal(vimShortcut({...press,...extra}),null);
    }
  }
  assert.equal(vimShortcut({key:'s',ctrlKey:true}),'save');
  assert.equal(vimShortcut({key:'F8'}),'next_problem');
  assert.equal(vimShortcut({key:'F8',shiftKey:true}),'previous_problem');
  assert.equal(vimShortcut({key:'F5'}),'run');
  assert.equal(vimShortcut({key:'F6'}),null);
  assert.equal(vimShortcut({key:'ArrowLeft',altKey:true}),'back');
});

test('Vim cells use the painted rectangle and reject overlays, stale geometry, gutters between splits and inactive modes',()=>{
  const canvas={getBoundingClientRect:()=>({left:10,top:15,width:160,height:80})};
  const window={view:{row:0,column:0,rows:4,columns:3},window:2,buffer:4,changedtick:9,
    native_pointer:true,native_scroll:false,topline:18,skipcol:0,leftcol:1,textoff:0};
  const frame={supported:true,windows:[window],popups:[],rows:4,columns:8};
  const view={entry:'V',canvas,terminal:{rows:Array(4),cols:8},native:{generation:'9',frame}};
  assert.deepEqual(vimHit(view,45,20),{entry:'V',window:2,buffer:4,tick:9,hit:{generation:'9',row:0,column:1},
    view:window.view,top:18,skip:0,leftcol:1,textoff:0});
  assert.equal(vimHit(view,45,20,true),null);
  assert.equal(vimHit(view,70,20),null);
  for(const change of [{completion:{}},{popups:[{}]},{columns:7},{supported:false}]){
    assert.equal(vimHit({...view,native:{...view.native,frame:{...frame,...change}}},45,20),null);
  }
});

test('only a complete click on the displayed Vim picker reaches its PTY and scrolling stays with its owner',t=>{
  const events={},writes=[],frames=new Map();
  let serial=0;
  const canvas={getBoundingClientRect:()=>({left:10,top:15,width:160,height:80}),
    setPointerCapture(){},addEventListener(type,handler){events[type]=handler;}};
  const picker={kind:'picker',id:12,view:{row:1,column:1,rows:2,columns:6}};
  const frame={supported:true,mode:'n',rows:4,columns:8,popups:[picker],windows:[
    {view:{row:0,column:0,rows:4,columns:8},window:2,buffer:4,changedtick:9,native_pointer:true,native_scroll:true},
  ]};
  const view={entry:'V',canvas,terminal:{rows:Array(4),cols:8,revision:'21'},native:{generation:'9',frame}};
  for(const [name,value] of Object.entries({
    ResizeObserver:class{observe(){}},
    requestAnimationFrame:fn=>{frames.set(++serial,fn);return serial;},
    cancelAnimationFrame:id=>frames.delete(id),
  })){
    const old=globalThis[name];
    globalThis[name]=value;
    t.after(()=>{if(old)globalThis[name]=old;else delete globalThis[name];});
  }
  function drain(){for(const [id,fn] of [...frames]){frames.delete(id);fn();}}
  installVimSurface({viewport:{},canvas,getEntry:()=>view.entry,getSurface:()=>view,
    focus(){},send(...args){writes.push(args);}});
  const press={button:0,pointerId:1,clientX:55,clientY:45,preventDefault(){}};
  assert.equal(vimHit(view,55,20),null,'popup blocks the underlying source outside its bounds');
  for(const change of [{popups:[picker,picker]},{popups:[{...picker,kind:'hover'}]},{completion:{}},{mode:'i'}]){
    assert.equal(vimHit({...view,native:{...view.native,frame:{...frame,...change}}},55,45),null);
  }
  events.pointerdown(press);
  events.pointermove({...press,clientY:65});
  events.pointerup(press);
  events.pointerdown(press);
  events.pointercancel();
  events.pointerup(press);
  events.pointerdown(press);
  view.native.generation='10';
  events.pointerup(press);
  assert.deepEqual(writes,[],'cancellation, dragging and replacement cannot close a popup');
  for(let i=0;i<2;i++){
    events.pointerdown(press);
    events.pointerup(press);
    events.lostpointercapture();
  }
  const wheel=deltaY=>events.wheel({...press,deltaMode:1,deltaY,deltaX:0});
  wheel(.5);drain();wheel(.5);drain();
  wheel(-3);drain();
  wheel(1);
  frame.popups=[];
  drain();
  assert.deepEqual(writes,['click','click','wheel_down','wheel_up'].map(motion=>
    ['pickerInput',{generation:'10',terminalRevision:'21',row:1,column:2,motion},'V']));
  wheel(3);drain();
  assert.deepEqual(writes.at(-1),['surface',{hit:{generation:'10',row:1,column:2,motion:{kind:'scroll',lines:3}}},'V']);

  // The press that selects a result can change both Vim and PTY revisions
  // while WebKit is already dispatching the next button pair.
  frame.popups=[picker];
  picker.runs=[{row:1,text:'  项目'}];
  const click=()=>{events.pointerdown(press);events.pointerup(press);};
  writes.length=0;
  click();click();
  assert.equal(writes.length,1,'the second click waits for the selection repaint');
  view.native.generation='11';
  picker.runs=[{row:1,text:'›'},{row:1,text:' 项目'}];
  drain();
  assert.equal(writes.length,1,'the PTY row is still from the first click');
  view.terminal.revision='22';
  drain();drain();
  assert.deepEqual(writes.map(([,data])=>[data.generation,data.terminalRevision]),[['10','21'],['11','22']]);
  click();events.pointerdown(press);
  view.native.generation='12';view.terminal.revision='23';
  events.pointerup(press);
  assert.equal(writes.at(-1)[1].generation,'12','redraw between the second press and release');
  writes.length=0;
  click();click();
  assert.equal(writes.length,2,'an already selected result needs no repaint before its second click');
  picker.runs=[{row:1,text:'  项目'}];
  for(const changed of [{id:13},{runs:[{row:1,text:'› 新项'}]}]){
    writes.length=0;
    click();click();
    frame.popups=[{...picker,...changed}];
    view.native.generation=String(+view.native.generation+1);
    drain();
    assert.equal(writes.length,1,'a replacement picker or result cannot inherit a click');
    frame.popups=[picker];
  }

  // JVide text results have a three-cell checkbox before the selection
  // mark. Vim also emits an opaque backing run and pads the selected row.
  frame.columns=view.terminal.cols=40;
  picker.view.columns=38;
  function result(box,selected){
    picker.runs=[{row:1,column:1,text:' '.repeat(38)},{row:1,column:3,text:box},
      {row:1,column:6,text:selected?' › ':'   '},
      {row:1,column:9,text:'示例.py:2:3'+(selected?' '.repeat(17):'')}];
    view.native.generation=String(+view.native.generation+1);
    view.terminal.revision=String(+view.terminal.revision+1);
  }
  writes.length=0;
  result('[x]',false);
  const checkbox={...press,clientX:28};
  events.pointerdown(checkbox);events.pointerup(checkbox);
  result('[ ]',true);
  drain();
  assert.deepEqual(writes.map(([action,data])=>[action,data.motion,data.column]),[['pickerInput','click',4]]);
  for(const box of ['[x]','[ ]']){
    writes.length=0;
    result(box,false);
    click();click();
    assert.equal(writes.length,1);
    result(box,true);
    drain();
    assert.deepEqual(writes.map(([,data])=>data.column),[11,11],'the path accepts a double click');
    writes.length=0;
    click();click();
    assert.equal(writes.length,2,'a selected checkbox row needs no further repaint');
  }
  writes.length=0;
  result('[x]',false);
  click();click();
  result('[ ]',true);
  drain();
  assert.equal(writes.length,1,'a checkbox change retires the pending second click');
});

test('only the exposed Vim tab row dispatches a primary click against both displayed frames',t=>{
  const events={},writes=[];
  const canvas={getBoundingClientRect:()=>({left:10,top:15,width:160,height:80}),
    addEventListener(type,handler){events[type]=handler;}};
  const frame={supported:true,mode:'n',windows:[{view:{row:1,column:0,rows:2,columns:8}}],
    popups:[],rows:4,columns:8};
  const view={entry:'V',canvas,terminal:{rows:Array(4),cols:8,revision:'21'},native:{generation:'9',frame}};
  const observer=globalThis.ResizeObserver;
  globalThis.ResizeObserver=class{observe(){}};
  t.after(()=>{if(observer)globalThis.ResizeObserver=observer;else delete globalThis.ResizeObserver;});
  installVimSurface({viewport:{},canvas,getEntry:()=>view.entry,getSurface:()=>view,
    focus(){},send(...args){writes.push(args);}});
  const press={button:0,pointerId:1,clientX:45,clientY:20,preventDefault(){}};
  events.pointerdown(press);
  events.pointerup(press);
  for(const change of [{button:1},{ctrlKey:true},{pointerType:'touch'},{clientY:80}]){
    events.pointerdown({...press,...change});
  }
  assert.deepEqual(writes,[['tabClick',{generation:'9',terminalRevision:'21',column:1},'V']]);
  assert.equal(vimHit(view,45,20,true),null);
  for(const change of [{mode:'i'},{popups:[{}]},{windows:[]},{completion:{}},{columns:7}]){
    assert.equal(vimHit({...view,native:{...view.native,frame:{...frame,...change}}},45,20),null);
  }
});

function fixture(){
  const nodes=new Map(),calls=[];
  let focused=null,lookup=null;
  const make=()=>({
    value:'',events:{},attributes:{},dataset:{},children:[],
    addEventListener(event,fn){
      const previous=this.events[event];
      this.events[event]=previous?e=>{previous(e);return fn(e);}:fn;
    },
    setAttribute(name,value){this.attributes[name]=value;},removeAttribute(name){delete this.attributes[name];},
    querySelector(){return this.submit??={};},replaceChildren(...nodes){this.children=nodes;},
    append(...items){this.children.push(...items);},
    click(){if(!this.disabled)return this.events.click?.();},
    getBoundingClientRect(){return {top:0,bottom:32,height:32};},
    focus(){focused=this;},select(){},scrollIntoView(options){this.scroll=options;},setSelectionRange(){},
  });
  const get=id=>{if(!nodes.has(id))nodes.set(id,make());return nodes.get(id);};
  const el=id=>get('vproject-'+id);
  const root=get('vim9-project');
  root.contains=node=>[...nodes].some(([id,item])=>id.startsWith('vproject-')&&item===node);
  const project=installProjectTools({createElement:make,getElementById:get,get activeElement(){return focused;}},async(name,body)=>{
    calls.push({name,body});
    if(name==='lookup')return lookup??{kind:'choices',value:{id:'menu',entries:[
      {title:'off',unavailable:'Not supported'},{title:'file A',key:'A'},{title:'file B',key:'B'},
    ]}};
    return {kind:'accepted'};
  },()=>{focused='vim';});
  const update=(entryId,revision=1,workbench=null,workbenchSource=null)=>project.update({connected:true,ptyLive:true,entryId,workbenchSource,activity:{revision,value:{
    workbench,
    root:'/project',buffers:[],diagnostics:[{filename:'app.rs',line:9,column:4,text:'old'}],quickfix:{count:1},
    build:{output:[]},search:{errors:[]},
  }}});
  update('one');root.open=true;
  return {project,root,calls,el,update,editor:get('vim9-input'),focus:()=>focused,defer:pending=>{lookup=pending;},
    key:(key,extra={})=>el('query').events.keydown({key,preventDefault(){},...extra})};
}
const settle=()=>new Promise(resolve=>setImmediate(resolve));
test('the Vim combobox keeps focus while its options remain clickable outside the tab sequence',async()=>{
  const h=fixture(),query=h.el('query'),list=h.el('choices');
  h.project.shortcut('find');await settle();
  assert.equal(list.tabIndex,-1);
  assert.ok(list.children.every(row=>row.tabIndex===-1&&row.attributes.role==='option'));
  assert.equal(query.attributes['aria-activedescendant'],list.children[1].id);
  assert.deepEqual(list.children[1].scroll,{block:'nearest'});
  delete query.scroll;
  h.key('ArrowDown');
  assert.equal(h.focus(),query);
  assert.deepEqual(query.scroll,{block:'nearest'});
  assert.deepEqual(list.children[2].scroll,{block:'nearest'});
  await list.children[1].click();
  assert.equal(h.calls.at(-1).body.key,'A');
  assert.equal(h.root.open,false);
});
test('late project results keep visible controls in view without following an offscreen field',async()=>{
  for(const [mode,id,visible] of [['search','search-query',true],['build','build-command',true],['search','search-query',false]]){
    const h=fixture(),field=h.el(id);
    h.root.open=false;
    h.project.shortcut(mode);h.root.events.toggle();
    delete field.scroll;
    if(!visible)field.getBoundingClientRect=()=>({top:-60,bottom:-28});
    await settle();
    assert.equal(h.focus(),field);
    assert.deepEqual(field.scroll,visible?{block:'nearest'}:undefined);
    assert.equal(h.el('choices').children[1].scroll,undefined);
    h.editor.events.focus();
    assert.equal(h.root.open,true);
  }
});
test('queued picker navigation respects Tab and returning to the editor dismisses the overlay',async()=>{
  const h=fixture(),expand=h.el('expand');
  h.project.shortcut('find');h.key('ArrowDown');
  h.el('query').events.blur();expand.focus();await settle();
  assert.equal(h.focus(),expand);
  assert.deepEqual(expand.scroll,{block:'nearest'});
  assert.equal(h.el('choices').children[2].scroll,undefined);
  assert.equal(h.el('query').attributes['aria-activedescendant'],'vproject-choice-2');
  h.editor.events.focus();
  assert.equal(h.root.open,false);
  assert.deepEqual(h.calls.map(c=>c.name),['lookup']);
});
test('Vim quick picker skips unavailable rows and submits a single bound menu key',async()=>{
  const h=fixture();h.project.shortcut('goto');await settle();
  assert.ok('picker' in h.root.dataset);assert.equal(h.el('expand').hidden,false);
  assert.equal(h.focus(),h.el('query'));assert.equal(h.el('query').value,':');
  assert.equal(h.el('query').attributes['aria-activedescendant'],'vproject-choice-1');
  h.key('ArrowDown');h.key('Enter',{isComposing:true});h.key('Enter',{repeat:true});
  assert.equal(h.calls.length,1);h.key('Enter');await settle();
  assert.deepEqual(h.calls.at(-1),{name:'choose',body:{entryId:'one',key:'B',menu:'menu'}});
  assert.equal(h.focus(),'vim');assert.equal(h.root.open,false);
});
test('opening project search and F5 never submit a hidden build command',async()=>{
  const h=fixture();
  h.root.getBoundingClientRect=()=>({top:20,bottom:400});
  const build=h.el('build-command');
  build.getBoundingClientRect=()=>({top:430,bottom:460,height:30});
  build.value='make';
  h.project.shortcut('find');
  h.el('expand').click();
  assert.equal(h.focus(),h.el('search-query'));assert.equal(h.el('expand').hidden,true);
  assert.ok(!('picker' in h.root.dataset));
  h.project.shortcut('run');
  assert.equal(h.focus(),build);assert.equal(h.calls.length,1);
  build.getBoundingClientRect=()=>({top:55,bottom:85,height:30});
  h.project.shortcut('run');
  await settle();
  assert.deepEqual(h.calls.at(-1),{name:'job',body:{entryId:'one',job:{kind:'build',command:'make'}}});
});
test('a late project lookup or diagnostic cannot affect a new entry or a new activity revision',async()=>{
  const h=fixture(),old=h.el('diagnostics').children[0].children[0];
  h.update('one',2);old.click();assert.deepEqual(h.calls,[]);
  let resolve;
  h.defer(new Promise(done=>{resolve=done;}));
  h.project.shortcut('find');
  h.update('two');resolve({kind:'choices',value:{id:'old',entries:[{title:'old',key:'old'}]}});
  await settle();
  assert.equal(h.el('choices').children.length,0);
  assert.deepEqual(h.calls.map(x=>x.name),['lookup']);
});

const simple={
  status:'Simple · <workspace> · +3',
  quick:[{label:'Windows'},{label:'Changes',unavailable:'Finish editing first'}],
  sections:[{title:'Git',query:'>simplegit',summary:'<branch> · +3'}]
};
test('Simple actions bind to the displayed source and revision even on cursor-only updates',async()=>{
  const h=fixture();
  assert.equal(h.el('simple').hidden,true);
  h.update('one',2,simple,'first');
  assert.equal(h.el('simple').hidden,false);
  assert.equal(h.el('context').textContent,simple.status);
  const [old,disabled]=h.el('quick').children;
  assert.equal(old.textContent,'Windows');
  assert.equal(disabled.title,'Finish editing first');
  disabled.click();
  h.project.update({connected:true,ptyLive:true,entryId:'one',workbenchSource:'next'});
  old.click();
  assert.deepEqual(h.calls,[]);
  h.el('quick').children[0].click();
  h.el('quick').children[0].click();
  await settle();
  assert.deepEqual(h.calls,[{name:'job',body:{entryId:'one',
    job:{kind:'workbench',source:'next',revision:2,index:0}}}]);
  assert.equal(h.focus(),'vim');
  assert.equal(h.root.open,false);
  h.project.update(null);
  assert.equal(h.el('simple').hidden,true);
  assert.equal(h.el('quick').children.length,0);
  assert.equal(h.el('context').textContent,'');
});
test('Simple sections filter the native command menu and never send provider text as a command',async()=>{
  const h=fixture();
  h.update('one',2,simple,'first');
  h.el('palette').click();await settle();
  assert.equal(h.el('query').value,'>simple ');
  const git=h.el('sections').children[0];
  git.click();await settle();
  assert.equal(h.focus(),h.el('query'));
  assert.equal(git.attributes['aria-pressed'],'true');
  assert.equal(h.el('detail').textContent,simple.sections[0].summary);
  assert.deepEqual(h.calls.map(c=>[c.name,c.body.query]),[['lookup','>simple '],['lookup','>simplegit ']]);
  h.key('Enter');await settle();
  assert.deepEqual(h.calls.at(-1),{name:'choose',body:{entryId:'one',menu:'menu',key:'A'}});
  h.update('two');
  git.click();
  assert.equal(h.calls.length,3);
  assert.equal(h.el('sections').hidden,true);
  assert.equal(h.el('detail').textContent,'');
});

test('moving the Vim cursor retires a displayed Simple command without replaying it',async()=>{
  const h=fixture();
  h.update('one',2,simple,'first');
  h.el('palette').click();await settle();
  const old=h.el('choices').children[1];
  h.project.update({connected:true,ptyLive:true,entryId:'one',workbenchSource:'next'});
  old.click();
  assert.equal(h.el('choices').children.length,0);
  assert.match(h.el('status').textContent,/refresh/);
  h.key('Enter');await settle();
  assert.deepEqual(h.calls.map(c=>c.name),['lookup','lookup']);
});

const quickSimple={...simple,quick_query:true};
const typedRow={kind:'choices',value:{id:'typed',quick_query:true,
  entries:[{title:'Document symbols · <main>',key:'simple-query'}]}};
const directRows={kind:'choices',value:{id:'bound',quick_query:true,entries:[
  {title:'main.rs [+] · /project/<src>',key:'first',direct:true},
  {title:'main.rs · /project/lib',key:'second',direct:true},
  {title:'Buffers · main',key:'simple-query',direct:false},
]}};
function typeQuery(h,text){
  h.el('query').focus();
  h.el('query').value=text;
  h.el('query').events.input({});
}
test('Vim paging follows rendered rows, skips unavailable choices and remeasures after resize',async()=>{
  const h=fixture(),list=h.el('choices'),field=h.el('query');
  const current=()=>field.attributes['aria-activedescendant'];
  h.update('one',2,quickSimple,'source');
  h.defer({kind:'choices',value:{id:'test',quick_query:true,entries:Array.from({length:8},(_,i)=>({
    title:'row '+i,key:String(i),direct:true,unavailable:i===1?'disabled':''
  }))}});
  typeQuery(h,'%main');h.key('Enter');await settle();
  list.clientHeight=105;
  [0,30,60,100,220,250,280,310].forEach((top,i)=>{list.children[i].offsetTop=top;});
  h.key('PageDown');
  assert.equal(current(),'vproject-choice-3');
  h.key('PageDown');
  assert.equal(current(),'vproject-choice-4','a tall result still allows progress');
  list.clientHeight=65;
  h.project.update({entryId:'one',connected:true,ptyLive:true,workbenchSource:'source',
    expiredChoices:{menu:'test',keys:['6']}});
  h.key('PageDown');
  assert.equal(current(),'vproject-choice-5');
  h.key('PageDown');
  assert.equal(current(),'vproject-choice-7');
  h.key('PageUp');
  assert.equal(current(),'vproject-choice-5');
  h.key('Home');h.key('End');h.key('PageUp',{shiftKey:true});
  assert.equal(current(),'vproject-choice-5');
  h.key('Enter');await settle();
  assert.equal(h.calls.at(-1).body.key,'5');
});
test('early navigation resolves against the actual file menu and shares a single lookup',async()=>{
  for(const quick of [true,false]){
    const h=fixture(),list=h.el('choices');
    if(quick)h.update('one',2,quickSimple,'source');
    let resolve;
    h.defer(new Promise(done=>{resolve=done;}));
    list.clientHeight=75;
    list.replaceChildren=(...rows)=>{
      list.children=rows;
      rows.forEach((row,i)=>{row.offsetTop=30*i;});
    };
    typeQuery(h,'src');
    h.key('PageDown');h.key('Home',{ctrlKey:true});
    h.key('Enter');h.key('Enter');
    h.key('End',{ctrlKey:true});h.key('PageUp');h.key('p',{ctrlKey:true});
    resolve({kind:'choices',value:{id:'file',entries:Array.from({length:7},(_,i)=>({title:'src'+i,key:String(i)}))}});
    await settle();
    assert.deepEqual(h.calls.map(c=>c.name),['lookup']);
    assert.equal(h.el('query').attributes['aria-activedescendant'],'vproject-choice-3');
    assert.deepEqual(list.children[3].scroll,{block:'nearest'});
    h.key('Enter');await settle();
    assert.equal(h.calls.at(-1).body.key,'3');
  }
});
test('a project index scan keeps navigation and a queued details toggle cannot replace the file menu',async()=>{
  const h=fixture(),field=h.el('query');
  h.root.open=false;
  h.project.shortcut('find');
  h.defer({kind:'choices',value:{id:'scanning',scanning:true,entries:[]}});
  typeQuery(h,'src');h.key('End',{ctrlKey:true});h.key('Enter');await settle();
  assert.match(h.el('status').textContent,/Reading project files/);
  h.defer(null);
  h.key('Enter');await settle();
  assert.equal(field.attributes['aria-activedescendant'],'vproject-choice-2');
  const button=h.el('choices').children[2];
  h.root.events.toggle();await settle();
  assert.equal(h.el('choices').children[2],button);
  assert.deepEqual(h.calls.map(c=>c.name),['lookup','lookup']);
  h.key('Enter');await settle();
  assert.equal(h.calls.at(-1).body.key,'B');
});
test('changing selection while a read-only preview is pending withdraws the activation',async()=>{
  const h=fixture();
  h.update('one',2,{...quickSimple,file_picker:true},'source');
  let resolve;
  h.defer(new Promise(done=>{resolve=done;}));
  typeQuery(h,'[test');h.key('Enter',{ctrlKey:true});h.key('ArrowDown');
  resolve({kind:'choices',value:{id:'tests',quick_query:true,entries:[
    {title:'alpha',key:'jump-a',preview:'peek-a',direct:true},
    {title:'beta',key:'jump-b',preview:'peek-b',direct:true},
  ]}});
  await settle();
  assert.deepEqual(h.calls.map(c=>c.name),['lookup']);
  assert.equal(h.el('query').attributes['aria-activedescendant'],'vproject-choice-1');
  h.key('Enter',{ctrlKey:true});await settle();
  assert.equal(h.calls.at(-1).body.key,'peek-b');
});
test('Vim preedit retires displayed results and waits for the final WebKit commit',async()=>{
  const h=fixture(),field=h.el('query');
  h.update('one',2,quickSimple,'source');
  h.defer(directRows);
  typeQuery(h,'%main');h.key('Enter');await settle();
  const previous=h.el('choices').children[0];
  field.events.compositionstart();
  h.key('Enter');previous.click();
  field.value='%中';
  field.events.input({isComposing:true});
  field.events.compositionend({data:''});
  h.key('Enter');
  h.el('lookup').events.submit({preventDefault(){}});
  h.root.events.keydown({key:'Escape',preventDefault(){},stopPropagation(){}});
  assert.equal(h.root.open,true);assert.equal(h.calls.length,1);
  typeQuery(h,'%中文');field.events.keyup({key:'Enter'});
  h.key('ArrowDown');field.events.input({});h.key('Enter');await settle();
  assert.deepEqual(h.calls.map(c=>c.body.query),['%main','%中文']);
  const current=h.el('choices').children[1];
  assert.equal(current.attributes['aria-selected'],'true');
  h.key('Enter');await settle();
  assert.equal(h.calls.at(-1).body.key,'second');
});
test('a deferred composition cannot submit or replace another Vim entry or reopened picker',async()=>{
  for(const action of ['entry','close','picker']){
    const h=fixture(),field=h.el('query');
    h.update('one',2,quickSimple,'source');
    field.value='%输入';field.events.input({isComposing:true});
    field.events.blur();
    if(action==='entry')h.update('two');
    if(action==='close'){h.root.open=false;h.root.events.toggle();}
    if(action==='picker')h.project.shortcut('goto');
    await settle();
    field.events.keyup({key:'Enter'});h.key('Enter');await settle();
    assert.deepEqual(h.calls.map(c=>c.name),action==='picker'?['lookup','choose']:action==='close'?[]:['lookup']);
  }
});
test('extended Simple hints follow the live source and a stale prefix cannot turn into a file',async()=>{
  const h=fixture(),detail=h.el('detail');
  h.update('one',2,quickSimple,'old');
  assert.ok(!detail.title.includes('Compare ref'));
  h.update('one',3,{...quickSimple,extended_query:true},'extended');
  for(const hint of ['] Compare ref','$ Commits','+ Search changes','& Quickfix',"' Recent files",'? Key bindings']){
    assert.ok(detail.title.includes(hint),hint);
  }
  assert.equal(detail.title,detail.textContent);
  assert.ok('queries' in detail.dataset);
  typeQuery(h,'$fix');
  h.update('one',4,quickSimple,'old-again');
  h.key('Enter');await settle();
  assert.equal(h.calls.length,0);
  assert.match(h.el('status').textContent,/Edit the query/);
  assert.ok(!('queries' in detail.dataset));
  typeQuery(h,'./$fix');h.key('Enter');await settle();
  assert.equal(h.calls.at(-1).body.query,'./$fix');
});

test('Tests filters the native command menu and requires a separate choice before running anything',async()=>{
  const h=fixture(),button=h.el('tests');
  h.update('one',2,simple,'legacy');
  assert.ok(button.hidden);
  h.update('one',3,{...simple,tests:true},'source');
  assert.equal(button.hidden,false);
  h.defer({kind:'choices',value:{id:'tests',entries:[
    {title:'Run nearest test',key:'one',unavailable:'No matching test'},
    {title:'Run project tests',key:'all'}
  ]}});
  button.click();await settle();
  assert.equal(h.focus(),h.el('query'));
  assert.equal(h.el('query').value,'>tests ');
  assert.deepEqual(h.calls,[{name:'lookup',body:{entryId:'one',folder:'',query:'>tests ',refresh:false}}]);
  h.el('choices').children[0].click();
  assert.equal(h.calls.length,1);
  h.key('Enter');await settle();
  assert.deepEqual(h.calls.at(-1),{name:'choose',body:{entryId:'one',menu:'tests',key:'all'}});
  h.update('one',4,simple,'new');
  assert.ok(button.hidden);
  button.click();
  assert.equal(h.calls.length,2);
});

const quickfixSimple={...quickSimple,extended_query:true,quickfix_results:true};
const quickfixMenu={kind:'choices',value:{id:'quickfix',quick_query:true,entries:[
  {title:'tests/例.rs:8:2 · failed <check>',key:'first',direct:true},
  {title:'tests/lib.rs:24:9 · failed assertion',key:'second',direct:true},
  {title:'Quickfix · failed',key:'simple-query',direct:false}
]}};
test('Quickfix opens an empty filter, waits for explicit selection, and sends only a bound key',async()=>{
  const h=fixture(),button=h.el('quickfix'),field=h.el('query');
  h.update('one',2,{...quickSimple,extended_query:true},'old');
  assert.ok(button.hidden);
  h.update('one',3,quickfixSimple,'source');
  assert.equal(button.hidden,false);
  assert.match(field.placeholder,/&quickfix/);
  h.defer({kind:'choices',value:{id:'picker',quick_query:true,entries:[{title:'Quickfix',key:'simple-query'}]}});
  button.click();await settle();
  assert.equal(field.value,'&');
  assert.equal(h.calls[0].body.query,'&');
  assert.match(h.el('status').textContent,/Type to filter quickfix/);
  h.defer(quickfixMenu);
  typeQuery(h,'&failed');h.key('Enter');await settle();
  assert.equal(h.calls.length,2);
  assert.equal(h.el('choices').children[0].textContent,'tests/例.rs:8:2 · failed <check>');
  h.key('ArrowDown');h.key('Enter');await settle();
  assert.deepEqual(h.calls.at(-1),{name:'choose',body:{entryId:'one',menu:'quickfix',key:'second'}});
  assert.equal(h.focus(),'vim');
});

test('a changed quickfix list disables stale matches in place and keeps the full picker available',async()=>{
  const h=fixture();
  h.update('one',2,quickfixSimple,'source');
  h.defer(quickfixMenu);
  typeQuery(h,'&failed');h.key('Enter');await settle();
  const [first,second,picker]=h.el('choices').children;
  h.project.update({connected:true,ptyLive:true,entryId:'one',workbenchSource:'source',
    expiredChoices:{menu:'quickfix',keys:['first','second']}});
  assert.ok(first.disabled&&second.disabled&&!picker.disabled);
  assert.equal(first.attributes['aria-selected'],'true');
  assert.match(h.el('status').textContent,/quickfix entry changed/);
  first.click();h.key('Enter');await settle();
  assert.equal(h.calls.length,1);
  h.key('ArrowDown');h.key('Enter');await settle();
  assert.deepEqual(h.calls.at(-1),{name:'choose',body:{entryId:'one',menu:'quickfix',key:'simple-query'}});
  h.update('two');
  assert.ok(h.el('quickfix').hidden);
});

test('quick Enter paints direct matches and preserves the selected row across activity updates',async()=>{
  const h=fixture(),field=h.el('query'),list=h.el('choices');
  h.update('one',2,quickSimple,'source');
  h.project.shortcut('find');await settle();
  list.scrollTop=50;
  h.defer(directRows);
  typeQuery(h,'%main');h.key('Enter');h.key('Enter');await settle();
  assert.equal(h.calls.at(-1).name,'lookup');
  assert.ok('matches' in list.dataset);assert.equal(list.scrollTop,0);
  assert.equal(field.attributes['aria-activedescendant'],'vproject-choice-0');
  assert.equal(list.children[0].textContent,'main.rs [+] · /project/<src>');
  assert.match(list.children[2].textContent,/Open Vim picker/);
  h.key('PageDown');
  assert.deepEqual(list.children[2].scroll,{block:'nearest'});
  h.key('ArrowUp');
  const second=list.children[1];
  h.update('one',3,quickSimple,'source');
  assert.equal(list.children[1],second);
  assert.equal(second.attributes['aria-selected'],'true');
  h.key('Enter');second.click();await settle();
  assert.deepEqual(h.calls.slice(2),[{name:'choose',body:{entryId:'one',menu:'bound',key:'second'}}]);
  assert.ok(!('matches' in list.dataset));assert.equal(h.focus(),'vim');
});
test('a click or Enter sends just the original bound key, including the explicit picker',async()=>{
  for(const key of ['first','second','simple-query']){
    const h=fixture();
    h.update('one',2,quickSimple,'source');
    h.defer(directRows);
    typeQuery(h,'%main');h.key('Enter');await settle();
    if(key==='second')h.el('choices').children[1].click();
    else{
      if(key==='simple-query')h.key('End',{ctrlKey:true});
      h.key('Enter');
    }
    await settle();
    assert.deepEqual(h.calls.slice(1),[{name:'choose',body:{entryId:'one',menu:'bound',key}}]);
  }
});
test('a live target change disables just that key without moving the selection or replaying Enter',async()=>{
  const h=fixture();
  h.update('one',2,quickSimple,'source');
  h.defer(directRows);
  typeQuery(h,'%main');h.key('Enter');await settle();
  const [first,second,picker]=h.el('choices').children;
  const expire=(menu,keys)=>h.project.update({connected:true,ptyLive:true,entryId:'one',
    workbenchSource:'source',expiredChoices:{menu,keys}});
  expire('old',['first']);
  assert.equal(first.disabled,false);
  expire('bound',['first']);
  expire('bound',['first']);
  assert.equal(first.disabled,true);
  assert.equal(first.attributes['aria-selected'],'true');
  assert.match(first.textContent,/^Unavailable · main/);
  first.click();h.key('Enter');await settle();
  assert.equal(h.calls.length,1);
  h.key('ArrowDown');
  assert.equal(second.attributes['aria-selected'],'true');
  expire('bound',['first','second']);
  h.key('Home',{ctrlKey:true});
  assert.equal(picker.attributes['aria-selected'],'true');
  h.key('Enter');await settle();
  assert.deepEqual(h.calls.at(-1),{name:'choose',body:{entryId:'one',menu:'bound',key:'simple-query'}});
});
test('early Enter cannot choose an unseen diagnostic or a substitute after source loss',async()=>{
  const h=fixture();
  h.update('one',2,quickSimple,'source');
  const problem={key:'item',title:'W 3:8 · warning',direct:true};
  h.defer({kind:'choices',value:{id:'page',quick_query:true,entries:[
    problem,{key:'picker',title:'Problems',unavailable:'Disabled'}
  ]}});
  typeQuery(h,'=warning');h.key('Enter');await settle();
  const old=h.el('choices').children[0];
  assert.equal(h.calls.length,1);
  h.update('one',3,quickSimple,'changed');
  old.click();await settle();
  assert.equal(h.calls.length,1);
  assert.equal(h.el('choices').children.length,0);
  typeQuery(h,'=error');
  h.update('one',4,simple,'changed');
  h.key('Enter');await settle();
  assert.equal(h.calls.length,1);
  assert.match(h.el('status').textContent,/Edit the query/);
});
test('Enter during debounce opens one prefilled Simple picker without replaying query text',async()=>{
  const h=fixture(),field=h.el('query'),original=field.placeholder;
  h.update('one',2,quickSimple,'source');
  h.project.shortcut('find');await settle();
  assert.match(field.placeholder,/@symbol/);
  assert.match(h.el('detail').textContent,/! text/);
  h.defer(typedRow);
  const input='@ 你好 🐈 | "quoted" ';
  typeQuery(h,input);
  h.key('Enter',{isComposing:true});h.key('Enter',{repeat:true});
  assert.equal(h.calls.length,1);
  h.key('Enter');h.key('Enter');await settle();
  assert.deepEqual(h.calls.slice(1),[
    {name:'lookup',body:{entryId:'one',folder:'',query:input,refresh:false,quickSource:'source'}},
    {name:'choose',body:{entryId:'one',menu:'typed',key:'simple-query'}},
  ]);
  assert.equal(h.focus(),'vim');assert.equal(h.root.open,false);
  h.update('one',3,simple,'source');
  assert.equal(field.placeholder,original);
});
test('only a current typed row can consume a pending Enter, never a file or a disabled row',async()=>{
  const h=fixture();h.update('one',2,quickSimple,'first');
  typeQuery(h,'./@main');h.key('Enter');await settle();
  assert.equal(h.calls.length,1);
  assert.equal(h.el('choices').children.length,3);
  h.defer({kind:'choices',value:{...typedRow.value,entries:[{...typedRow.value.entries[0],unavailable:'Return to Normal'}]}});
  typeQuery(h,'@main');h.key('Enter');await settle();
  assert.equal(h.el('choices').children[0].disabled,true);
  assert.equal(h.el('status').textContent,'Return to Normal');
  assert.equal(h.calls.length,2);
  let resolve;
  h.defer(new Promise(done=>{resolve=done;}));
  typeQuery(h,'@main');h.key('Enter');
  h.update('one',3,quickSimple,'second');
  resolve(typedRow);await settle();
  assert.deepEqual(h.calls.map(c=>c.name),['lookup','lookup','lookup']);
  assert.match(h.el('status').textContent,/refresh/);
  assert.equal(h.el('choices').children.length,0);
  h.key('Enter');await settle();
  const stale=h.el('choices').children[0];
  assert.equal(stale.textContent,'Document symbols · <main>');
  h.update('one',4,simple,'second');stale.click();await settle();
  assert.equal(h.el('choices').children.length,0);
  assert.equal(h.calls.at(-1).name,'lookup');
  const before=h.calls.length;
  h.defer({kind:'choices',value:{id:'file',entries:[{title:'@main',key:'file'}]}});
  h.key('Enter');await settle();h.key('Enter');await settle();
  assert.equal(h.calls.length,before);
  assert.match(h.el('status').textContent,/Edit the query/);
  typeQuery(h,'./@main');h.key('Enter');await settle();h.key('Enter');await settle();
  assert.deepEqual(h.calls.at(-1),{name:'choose',body:{entryId:'one',menu:'file',key:'file'}});
});
test('the picker counts Unicode scalars and rejects oversized input before IPC',async()=>{
  const h=fixture();h.update('one',2,quickSimple,'source');
  const full='!'+ '🐈'.repeat(255);
  typeQuery(h,full+'x');h.key('Enter');await settle();
  assert.equal(h.calls.length,0);assert.match(h.el('status').textContent,/256/);
  typeQuery(h,full);h.key('Enter');await settle();
  assert.equal(h.calls[0].body.query,full);
});
test('a queued details toggle preserves quick Enter, but changing focus withdraws it',async()=>{
  for(const next of ['toggle','search','blur']){
    const h=fixture();
    h.update('one',2,quickSimple,'source');
    h.root.open=false;
    h.project.shortcut('find');
    let resolve;
    h.defer(new Promise(done=>{resolve=done;}));
    typeQuery(h,'@main');h.key('Enter');
    h.root.events.toggle();
    if(next==='search')h.el('expand').click();
    if(next==='blur')h.el('query').events.blur();
    resolve(typedRow);await settle();
    assert.deepEqual(h.calls.map(c=>c.name),next==='toggle'?['lookup','choose']:['lookup']);
    if(next==='search')assert.equal(h.focus(),h.el('search-query'));
  }
});

test('Vim terminal modes keep F8 and Shift+F8 through the terminal keyboard path',()=>{
  const sent=[];
  const keyboard=installTerminalKeys({getOwner:()=>'one',send(event){sent.push(event);return true;}});
  for(const mode of ['t','nt','ntT']){
    for(const shiftKey of [false,true]){
      const event={key:'F8',code:'F8',shiftKey};
      assert.equal(vimShortcut(event,mode),null);
      assert.equal(keyboard.down(event,true),true);
      assert.equal(sent.at(-1).name,'F8');
      assert.equal(sent.at(-1).shift,shiftKey);
      keyboard.up(event);
    }
    assert.equal(vimShortcut({key:'F8',ctrlKey:true},mode),null);
  }
});
test('a collapsed project panel yields only advertised SimpleTerminal mappings',()=>{
  const h=fixture(),f8={key:'F8'},shift={...f8,shiftKey:true};
  const binding=(key,mode='n')=>h.project.binding(key,mode);
  h.root.open=false;
  assert.equal(binding(f8),'next_problem');
  h.update('one',2,{...simple,terminal_toggle:true},'source');
  assert.equal(binding(f8),null);
  assert.equal(binding(shift),'previous_problem');
  h.update('one',3,{...simple,terminal_new:true},'source');
  assert.equal(binding(f8),'next_problem');
  assert.equal(binding(shift),null);
  h.update('one',4,{...simple,terminal_toggle:true,terminal_new:true},'source');
  assert.equal(binding(f8),null);
  assert.equal(binding(shift),null);
  h.root.open=true;
  assert.equal(binding(f8),'next_problem');
  assert.equal(binding(shift),'previous_problem');
  assert.equal(binding(shift,'ntT'),null);
  assert.equal(binding({...f8,ctrlKey:true}),null);
  h.root.open=false;
  h.project.update({connected:true,ptyLive:true,entryId:'one',workbenchSource:null});
  assert.equal(binding(f8),'next_problem');
  assert.equal(binding(shift),'previous_problem');
});

test('file overview hints follow negotiated support and retire on provider loss',()=>{
  const h=fixture();
  h.update('one',2,{...quickSimple,file_picker:true},'file-items');
  assert.match(h.el('detail').textContent,/\[test tests/);
  assert.match(h.el('query').placeholder,/\[file overview/);
  typeQuery(h,'[test login');
  h.update('one',3,quickSimple,'provider-lost');
  assert.ok(!h.el('query').placeholder.includes('[file overview'));
  assert.equal(h.el('choices').children.length,0);
});

test('file previews follow only the selected live row and never fall back to a jump',async()=>{
  const h=fixture();
  h.update('one',2,{...quickSimple,file_picker:true},'source');
  h.defer({kind:'choices',value:{id:'pick',quick_query:true,entries:[
    {title:'alpha',key:'jump-a',preview:'peek-a',direct:true},
    {title:'beta',key:'jump-b',preview:'peek-b',direct:true},
    {title:'Vim',key:'simple-query',direct:false},
  ]}});
  typeQuery(h,'[test');
  h.key('Enter',{ctrlKey:true,isComposing:true});
  assert.equal(h.calls.length,0);
  h.key('Enter');await settle();
  const first=h.el('peek').children[0];
  assert.equal(h.el('peek').hidden,false);
  h.key('ArrowDown');
  first.click();
  h.key('Enter',{ctrlKey:true,isComposing:true});
  h.key('Enter',{ctrlKey:true,repeat:true});
  assert.equal(h.calls.length,1);
  h.key('ArrowDown');
  assert.ok(h.el('peek').hidden);
  h.key('Enter',{ctrlKey:true});
  assert.equal(h.calls.length,1);
  h.key('ArrowUp');
  h.key('Enter',{ctrlKey:true});await settle();
  assert.deepEqual(h.calls.at(-1),{name:'choose',body:{entryId:'one',menu:'pick',key:'peek-b'}});
  assert.equal(h.focus(),'vim');assert.ok(h.el('peek').hidden);
});

test('an expired preview cannot reactivate or invalidate a still-current jump',async()=>{
  const h=fixture();
  h.update('one',2,{...quickSimple,file_picker:true},'source');
  h.defer({kind:'choices',value:{id:'pick',quick_query:true,entries:[
    {title:'alpha',key:'jump',preview:'preview',direct:true},
    {title:'Vim',key:'simple-query',direct:false},
  ]}});
  typeQuery(h,'@alpha');h.key('Enter');await settle();
  const stale=h.el('peek').children[0];
  h.project.update({entryId:'one',connected:true,ptyLive:true,workbenchSource:'source',
    expiredChoices:{menu:'pick',keys:['preview']}});
  assert.equal(h.el('peek').hidden,true);
  h.key('Enter',{ctrlKey:true});stale.click();await settle();
  assert.equal(h.calls.length,1);
  h.key('Enter');await settle();
  assert.deepEqual(h.calls.at(-1),{name:'choose',body:{entryId:'one',menu:'pick',key:'jump'}});
});

test('an arrow queued before file matches arrive follows its own search draft',async()=>{
  const h=fixture();
  h.update('one',2,{...quickSimple,file_picker:true},'source');
  h.defer({kind:'choices',value:{id:'pick',quick_query:true,entries:[
    {title:'alpha',key:'jump-a',preview:'peek-a',direct:true},
    {title:'beta',key:'jump-b',preview:'peek-b',direct:true},
    {title:'Vim',key:'simple-query',direct:false},
  ]}});
  typeQuery(h,'[test');
  h.key('ArrowDown');
  h.key('Enter');await settle();
  assert.equal(h.el('query').attributes['aria-activedescendant'],'vproject-choice-1');
  assert.equal(h.calls.length,1);
  h.key('Enter',{ctrlKey:true});await settle();
  assert.equal(h.calls.at(-1).body.key,'peek-b');
});

test('a queued preview can only inspect its bound result and is retired on blur, edit or source change',async()=>{
  for(const scenario of ['bound','blur','edit','source','picker','file']){
    const h=fixture();
    const wb={...quickSimple,file_picker:true};
    h.update('one',2,wb,'here');
    let resolve;
    h.defer(new Promise(done=>{resolve=done;}));
    typeQuery(h,'[test');
    h.key('ArrowDown');
    h.key('Enter',{ctrlKey:true});
    assert.equal(h.calls.length,1);
    if(scenario==='blur')h.el('query').events.blur();
    if(scenario==='edit')typeQuery(h,'>save');
    if(scenario==='source')h.update('one',3,wb,'there');
    resolve(scenario==='picker'?typedRow:{kind:'choices',value:{id:'pick',quick_query:scenario!=='file',entries:[
      {title:'alpha',key:'jump-a',preview:'peek-a',direct:scenario!=='file'},
      {title:'beta',key:'jump-b',preview:'peek-b',direct:scenario!=='file'},
      {title:'Vim',key:'simple-query',direct:false}
    ]}});
    await settle();
    if(scenario==='bound'){
      assert.deepEqual(h.calls.at(-1),{name:'choose',body:{entryId:'one',menu:'pick',key:'peek-b'}});
    }else assert.equal(h.calls.length,1,scenario);
    h.root.open=false;h.root.events.toggle();
  }
});

test('file actions bind the selected row and reject repeats, expired keys and detached buttons',async()=>{
  const h=fixture();
  h.update('one',2,{...quickSimple,file_picker:true},'source');
  h.defer({kind:'choices',value:{id:'pick',quick_query:true,entries:[
    {title:'alpha',key:'jump-a',direct:true,actions:[{key:'run-a',label:'Run',shortcut:'r'}]},
    {title:'beta',key:'jump-b',direct:true,actions:[{key:'debug-b',label:'Debug',shortcut:'b'}]},
  ]}});
  typeQuery(h,'[test');h.key('Enter');await settle();
  const detached=h.el('peek').children[0];
  h.key('r',{ctrlKey:true,repeat:true});
  h.key('r',{ctrlKey:true,isComposing:true});
  assert.equal(h.calls.length,1);
  h.key('ArrowDown');detached.click();
  h.key('r',{ctrlKey:true});
  assert.equal(h.calls.length,1);
  h.key('b',{ctrlKey:true});await settle();
  assert.deepEqual(h.calls.at(-1),{name:'choose',body:{entryId:'one',menu:'pick',key:'debug-b'}});
  detached.click();assert.equal(h.calls.length,2);
});

test('file action shortcuts claim only the supported selected action and expire across menu generations',async()=>{
  const h=fixture();
  h.update('one',2,{...quickSimple,file_picker:true},'source');
  const page=id=>({kind:'choices',value:{id,quick_query:true,entries:[
    {title:'alpha',key:'jump',direct:true,actions:[{key:'run',label:'Run',shortcut:'r'}]},
    {title:'Vim',key:'picker',direct:false},
  ]}});
  h.defer(page('old'));typeQuery(h,'[test');h.key('Enter');await settle();
  const old=h.el('peek').children[0];
  let claimed=false;
  h.key('b',{ctrlKey:true,preventDefault(){claimed=true;}});
  assert.equal(claimed,false);
  h.key('ArrowDown');h.key('r',{ctrlKey:true,preventDefault(){claimed=true;}});
  assert.equal(claimed,false);
  h.defer(page('new'));typeQuery(h,'[test');h.key('Enter');await settle();
  const count=h.calls.length;
  old.click();assert.equal(h.calls.length,count);
  h.key('r',{ctrlKey:true,preventDefault(){claimed=true;}});await settle();
  assert.equal(claimed,true);
  assert.deepEqual(h.calls.at(-1),{name:'choose',body:{entryId:'one',menu:'new',key:'run'}});
});
