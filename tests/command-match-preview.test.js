import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {installBlockPreview,freezeBlockMatches} from '../web/command-match-preview.js';

const html=readFileSync(new URL('../web/index.html',import.meta.url),'utf8');
function source(sequence,command,text){
  return {sequence,revision:sequence.repeat(64),command,output:{kind:'text',text}};
}
function find(rows){
  const hits=[];
  for(const {sequence,revision,command,output} of rows){
    for(const surface of ['command','output']){
      const value=surface==='command'?command:output.text;
      for(const {index:start,0:text} of value.matchAll(/needle/gi)){
        hits.push({record:{sequence,revision},surface,start,end:start+text.length,text});
      }
    }
  }
  return hits;
}
function fixture(options={}){
  const rows=options.rows??[source('1','echo Needle','🧭 Needle needle\nNEEDLE'),source('2','needle','last NEEDLE')];
  const elements=new Map(),reads=[],shown=[],owner={session:'pane',generation:1};
  let current=owner,resize;
  const create=()=>({
    children:[],events:{},textContent:'',attributes:{},scrollTop:0,scrollLeft:0,clientHeight:120,clientWidth:320,
    addEventListener(key,fn){this.events[key]=fn;},
    click(){if(!this.disabled)return this.events.click();},
    focus(){document.activeElement=this;},
    showModal(){this.open=true;},
    close(){this.open=false;},
    replaceChildren(...children){this.children=children;this.textContent=children.map(c=>c.textContent??c).join('');},
    setAttribute(key,value){this.attributes[key]=value;},
    removeAttribute(key){delete this.attributes[key];},
    toggleAttribute(key,active){if(active)this.setAttribute(key,'');else this.removeAttribute(key);},
    getBoundingClientRect(){return {top:0,left:0,width:60,height:18};},
  });
  const document={
    querySelector(selector){
      assert.ok(html.includes('id="'+selector.slice(1)+'"'),selector);
      if(!elements.has(selector))elements.set(selector,create());
      return elements.get(selector);
    },
    createElement:create,
    defaultView:{ResizeObserver:class {
      constructor(callback){this.callback=callback;}
      observe(){resize=this.callback;}
      disconnect(){resize=null;}
    }},
  };
  const get=id=>document.querySelector('#block-preview'+(id?'-'+id:''));
  const api=installBlockPreview(document,{
    getOwner:()=>current,copyText:options.copy,
    reveal:hit=>shown.push(hit),
    recordFor:record=>{reads.push(record.sequence);return rows.find(r=>r.sequence===record.sequence);},
  });
  const snapshot={owner,hits:find(rows),index:options.index??0,scanIncomplete:options.limited};
  const press=(key,flags={})=>{
    let prevented=false;
    get().events.keydown({key,target:get('text'),preventDefault(){prevented=true;},...flags});
    return prevented;
  };
  const active=()=>get('text').children.find(c=>c.attributes?.['aria-current']==='true');
  api.open(snapshot);
  return {api,document,rows,snapshot,reads,shown,press,get,active,resize:()=>resize?.(),switchPane:()=>{current={...owner};}};
}

test('group jumps start at the first command or output match without changing occurrence order',()=>{
  const {get,press,active,reads,shown,document}=fixture({index:2,limited:true});
  assert.equal(document.activeElement,get('text'));
  assert.equal(get('title').textContent,'Output · #1');
  assert.equal(get('group-count').textContent,'Group 2 of 4');
  assert.match(get('status').textContent,/Match 3 of 6 · Line 1 · Column 10 · Limited snapshot/);
  const initial=get('text').children;
  assert.ok(press('F3'));
  assert.equal(active().textContent,'NEEDLE');
  assert.equal(get('text').children,initial);
  assert.ok(press('F3',{shiftKey:true}));
  assert.equal(active().textContent,'needle');
  assert.ok(press('PageUp'));
  assert.equal(get('caption').hidden,true);
  assert.equal(get('group-count').textContent,'Group 1 of 4');
  get('group-previous').click();
  assert.equal(get('group-count').textContent,'Group 4 of 4');
  assert.equal(get('title').textContent,'Output · #2');
  assert.equal(get('caption').textContent,'needle');
  get('group-next').click();
  assert.ok(press('PageDown'));
  assert.equal(active().textContent,'Needle');
  assert.match(get('status').textContent,/Match 2 of 6/);
  get('last').click();
  assert.equal(get('group-count').textContent,'Group 4 of 4');
  get('next').click();
  assert.equal(get('group-count').textContent,'Group 1 of 4');
  get('previous').click();
  get('first').click();
  assert.ok(press('End'));
  assert.equal(get('title').textContent,'Output · #2');
  assert.ok(press('Home'));
  assert.equal(get('title').textContent,'Command · #1');
  assert.deepEqual(reads,['1','1','2','2']);
  assert.deepEqual(shown,[]);
});

test('500 occurrences share one render per visible group and retain the frozen text and hit identity',async()=>{
  const copies=[],rows=[source('1','run','needle '.repeat(499)),source('2','NEEDLE','')];
  const {get,press,reads,shown,snapshot}=fixture({rows,copy:text=>copies.push(text)});
  const body=get('text').children;
  for(let i=0;i<498;i++)press('ArrowRight');
  assert.equal(get('text').children,body);
  assert.match(get('status').textContent,/Match 499 of 500/);
  const last=snapshot.hits.at(-1);
  last.text='replaced';last.record.sequence='3';
  rows[1].command='replaced';
  press('PageDown');
  assert.equal(get('text').textContent,'NEEDLE');
  assert.deepEqual(reads,['1','2']);
  await get('copy').click();
  assert.deepEqual(copies,['NEEDLE']);
  assert.ok(press('Enter'));
  assert.equal(get().open,false);
  assert.equal(shown[0].record.sequence,'2');
  assert.equal(shown[0].text,'NEEDLE');
});

test('one group retains page scrolling and modified or composing keys leave the selection alone',()=>{
  const {get,press,shown}=fixture({rows:[source('1','run','needle NEEDLE')]});
  assert.equal(get('group-next').disabled,true);
  assert.equal(get('group-previous').disabled,true);
  assert.equal(get('copy').hidden,true);
  for(const key of ['PageUp','PageDown'])assert.equal(press(key),false);
  for(const options of [{isComposing:true},{keyCode:229},{defaultPrevented:true},{ctrlKey:true},{metaKey:true},{altKey:true},{shiftKey:true}]){
    for(const key of ['ArrowRight','End','Enter','Escape'])assert.equal(press(key,options),false);
  }
  assert.equal(press('Enter',{target:get('next')}),false);
  press('Enter',{repeat:true});
  assert.equal(get().open,true);
  assert.match(get('status').textContent,/Match 1 of 2/);
  assert.ok(press('Escape'));
  assert.deepEqual(shown,[]);
  assert.equal(get('text').textContent,'');
  assert.equal(get('group-count').textContent,'');
});

test('a long output reveals its active mark on both axes after resizing without replacing text or focus',()=>{
  const output='x'.repeat(240000)+'needle';
  const {get,press,active,resize,document}=fixture({rows:[source('1','echo needle',output)],index:1});
  const text=get('text'),children=text.children;
  assert.equal(text.textContent,output);
  assert.ok('data-long-line' in text.attributes);
  assert.match(get('status').textContent,/Column 240001/);
  active().getBoundingClientRect=()=>({left:1800000-text.scrollLeft,top:1200-text.scrollTop,width:50,height:18});
  get('group-previous').focus();
  resize();
  assert.ok(text.scrollLeft>1799680&&text.scrollTop>1080);
  assert.equal(text.children,children);
  assert.equal(document.activeElement,get('group-previous'));
  press('Home');
  assert.equal('data-long-line' in text.attributes,false);
  assert.equal(text.scrollLeft,0);
  assert.equal(text.scrollTop,0);
});

test('late copy receipts never replace a newer visit or unlock another snapshot',async()=>{
  const copies=[];
  const {api,get,press,snapshot}=fixture({copy:()=>new Promise((resolve,reject)=>copies.push({resolve,reject}))});
  const button=get('copy'),status=get('status');
  const first=button.click();
  press('ArrowRight');press('ArrowLeft');
  copies[0].resolve();await first;
  assert.doesNotMatch(status.textContent,/Copied/);
  const old=button.click();
  api.close();api.open(snapshot);
  get().events.close();
  const fresh=button.click();
  copies[1].resolve();await old;
  assert.equal(button.disabled,true);
  assert.doesNotMatch(status.textContent,/Copied/);
  copies[2].reject(Error('Private detail'));await fresh;
  assert.equal(button.disabled,false);
  assert.match(status.textContent,/Could not copy/);
  assert.doesNotMatch(status.textContent,/Private detail/);
});

test('a retired owner cannot copy or reveal retained output and queued work clears the preview',async()=>{
  let finish;
  const h=fixture({index:1,copy:()=>new Promise(resolve=>{finish=resolve;})});
  const pending=h.get('copy').click();
  h.switchPane();
  finish();await pending;
  assert.equal(h.get().open,false);
  for(const id of ['caption','status','text','group-count'])assert.equal(h.get(id).textContent,'');
  h.get('show').click();
  h.api.open(h.snapshot);
  assert.equal(h.get().open,false);
  assert.deepEqual(h.shown,[]);
  const stale=fixture();
  stale.switchPane();stale.get('show').click();
  assert.deepEqual(stale.shown,[]);
  assert.throws(()=>freezeBlockMatches([{...h.snapshot.hits[0],surface:'other'}],()=>h.rows[0]));
});
