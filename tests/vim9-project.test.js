import assert from 'node:assert/strict';
import test from 'node:test';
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
    native_pointer:true,native_scroll:false};
  const frame={supported:true,windows:[window],popups:[],rows:4,columns:8};
  const view={entry:'V',canvas,terminal:{rows:Array(4),cols:8},native:{generation:'9',frame}};
  assert.deepEqual(vimHit(view,45,20),{entry:'V',window:2,buffer:4,tick:9,hit:{generation:'9',row:0,column:1}});
  assert.equal(vimHit(view,45,20,true),null);
  assert.equal(vimHit(view,70,20),null);
  for(const change of [{completion:{}},{popups:[{}]},{columns:7},{supported:false}]){
    assert.equal(vimHit({...view,native:{...view.native,frame:{...frame,...change}}},45,20),null);
  }
});

function fixture(){
  const nodes=new Map(),calls=[];
  let focused=null,lookup=null;
  const make=()=>({
    value:'',events:{},attributes:{},dataset:{},children:[],
    addEventListener(event,fn){this.events[event]=fn;},
    setAttribute(name,value){this.attributes[name]=value;},removeAttribute(name){delete this.attributes[name];},
    querySelector(){return this.submit??={};},replaceChildren(...nodes){this.children=nodes;},
    append(...items){this.children.push(...items);},
    click(){if(!this.disabled)return this.events.click?.();},
    focus(){focused=this;},select(){},scrollIntoView(){},setSelectionRange(){},
  });
  const get=id=>{if(!nodes.has(id))nodes.set(id,make());return nodes.get(id);};
  const el=id=>get('vproject-'+id);
  const root=get('vim9-project');
  const project=installProjectTools({createElement:make,getElementById:get},async(name,body)=>{
    calls.push({name,body});
    if(name==='lookup')return lookup??{kind:'choices',value:{id:'menu',entries:[
      {title:'off',unavailable:'Not supported'},{title:'file A',key:'A'},{title:'file B',key:'B'},
    ]}};
    return {kind:'accepted'};
  },()=>{focused='vim';});
  const update=(entryId,revision=1)=>project.update({connected:true,ptyLive:true,entryId,activity:{revision,value:{
    root:'/project',buffers:[],diagnostics:[{filename:'app.rs',line:9,column:4,text:'old'}],quickfix:{count:1},
    build:{output:[]},search:{errors:[]},
  }}});
  update('one');root.open=true;
  return {project,root,calls,el,update,focus:()=>focused,defer:pending=>{lookup=pending;},
    key:(key,extra={})=>el('query').events.keydown({key,preventDefault(){},...extra})};
}
const settle=()=>new Promise(resolve=>setImmediate(resolve));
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
