import test from 'node:test';
import assert from 'node:assert/strict';
import {installCommandRegions,regionText} from '../web/command-regions.js';

function fixture(){
  const events={},writes=[],messages=[],owner={generation:1};
  const record={sequence:'1',revision:'a',command:'echo 中',output:{kind:'text',text:'中\n'}};
  const card={open:true,hidden:false};
  const part=(kind,textContent)=>({
    textContent,dataset:{copyRegion:kind},
    closest:selector=>selector==='.command-block'?card:partNode(kind),
  });
  const command=part('command',record.command),output=part('output',record.output.text);
  const partNode=kind=>kind==='command'?command:output;
  const control=()=>({contains:()=>false,addEventListener(){}});
  const viewport={...control(),dataset:{},contains:node=>node===viewport};
  const nodes=[command,output,viewport];
  const list={
    ...control(),dataset:{},querySelectorAll:()=>[command,output],
    contains:node=>nodes.includes(node),focus(){document.activeElement=list;},
  };
  let live='❯ ',read=async()=>[record],current=owner;
  const document={
    querySelector:control,
    defaultView:{requestAnimationFrame:()=>1,cancelAnimationFrame(){}},
    addEventListener(name,fn){events[name]=fn;},
    getSelection:()=>null,
    elementFromPoint:x=>nodes[x/10],
  };
  const regions=installCommandRegions(document,{
    list,available:()=>true,getOwner:()=>current,lookup:node=>node===card?record:null,read:()=>read(),
    copyText:text=>writes.push(text),feedback:text=>messages.push(text),
    grid:{
      canvas:{closest:()=>viewport},available:()=>true,clear(){},
      snapshot:()=>({text:live,left:0,top:0,right:10,bottom:1}),
    },
  });
  function drag(from,to){
    const pointer=index=>({pointerId:1,pointerType:'mouse',button:0,target:nodes[index],
      clientX:index*10,clientY:0,preventDefault(){}});
    events.pointerdown(pointer(from));events.pointermove(pointer(to));events.pointerup(pointer(to));
  }
  return {writes,messages,regions,record,card,output,drag,document,
    read:fn=>{read=fn;},replace:()=>{current={...owner};},edit:()=>{live='❯ x';regions.gridChanged();}};
}

test('whole-region selection is chronological, preserves output newlines and awaits an explicit copy',async()=>{
  const h=fixture();
  h.drag(1,1);
  assert.equal(h.regions.hasSelection(),false);
  h.drag(1,0);
  assert.deepEqual(h.writes,[]);
  assert.equal(h.output.dataset.regionSelected,'true');
  assert.equal(await h.regions.selectionText(),'echo 中\n中\n');
  assert.deepEqual(h.writes,[]);
  await h.regions.copySelection();
  h.drag(1,2);
  await h.regions.copySelection();
  assert.deepEqual(h.writes,['echo 中\n中\n','中\n❯ ']);
  h.edit();
  assert.equal(h.regions.hasSelection(),false);
  assert.equal(h.output.dataset.regionSelected,undefined);
});

test('pending region copy rejects any missing or changed text, owner, fold or capture',async()=>{
  for(const change of [
    h=>h.replace(), h=>{h.card.open=false;}, h=>{h.output.textContent='other';},
    h=>h.regions.invalidate(), h=>h.drag(0,2),
  ]){
    const h=fixture(),pending=Promise.withResolvers();
    h.drag(0,1);
    h.read(()=>pending.promise);
    const copy=h.regions.copySelection();
    change(h);
    pending.resolve([h.record]);await copy;
    assert.deepEqual(h.writes,[]);
  }
  const h=fixture();
  h.drag(0,1);
  for(const records of [[],[{...h.record,revision:'b'}],[{...h.record,command:'other'}]]){
    h.read(async()=>records);
    await h.regions.copySelection();
    assert.match(h.messages.at(-1),/changed/);
  }
  assert.deepEqual(h.writes,[]);
});

test('unavailable, oversized and invalid region ranges never shrink to a partial clipboard',()=>{
  assert.equal(regionText(['first\n\n','中','🙂\n']),'first\n\n中\n🙂\n');
  assert.equal(regionText(['a'.repeat(1024*1024)]).length,1024*1024);
  for(const parts of [[],['xx',null,'yy'],['x\0'],['中'.repeat(350000)],['a'.repeat(1024*1024),'b']]){
    assert.throws(()=>regionText(parts));
  }
  const h=fixture();
  h.record.output={kind:'screen_operation'};
  h.drag(0,2);
  assert.equal(h.regions.hasSelection(),false);
  assert.match(h.messages.at(-1),/without a retained/);
});

test('a range never reveals an output hidden by a line filter or a newly folded card',async()=>{
  const h=fixture();
  h.output.hidden=true;
  h.drag(0,2);
  assert.equal(h.regions.hasSelection(),false);
  await h.regions.copySelection();
  assert.deepEqual(h.writes,[]);
  h.output.hidden=false;
  h.drag(0,1);
  assert.equal(h.regions.hasSelection(),true);
  h.card.open=false;
  h.regions.visibilityChanged();
  assert.equal(h.regions.hasSelection(),false);
});

test('native text selection no longer wins once the prompt has focus',async()=>{
  const h=fixture(),text={parentElement:h.output};
  h.output.contains=node=>node===text;
  h.document.getSelection=()=>({rangeCount:1,isCollapsed:false,anchorNode:text,focusNode:text,toString:()=>'中'});
  h.document.activeElement=h.output;
  assert.equal(h.regions.hasSelection(),true);
  await h.regions.copySelection();
  assert.deepEqual(h.writes,['中']);
  h.document.activeElement={tagName:'TEXTAREA',dataset:{}};
  assert.equal(h.regions.hasSelection(),false);
  await h.regions.copySelection();
  assert.deepEqual(h.writes,['中']);
});
