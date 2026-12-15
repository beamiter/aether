import assert from 'node:assert/strict';
import test from 'node:test';
import {installOutputFilter,projectLines} from '../web/command-output-filter.js';

test('filter projection preserves terminal line boundaries and overlapping context',()=>{
  assert.deepEqual(projectLines('文\nb\n\nβ\n🧪', [[0,1],[2,3],[4,5]]),
    {matched:3,total:5,shown:3,text:'文\n\n🧪'});
  assert.deepEqual(projectLines('文\nb\n\nβ\n🧪', [[1,2],[3,4]],false,1),
    {matched:2,total:5,shown:5,text:'文\nb\n\nβ\n🧪'});
  assert.deepEqual(projectLines('a\nb\nc\n', [[1,2]],true),
    {matched:1,total:3,shown:2,text:'a\nc\n'});
  assert.equal(projectLines('\n'.repeat(262144),[[0,262144]],false,10).shown,262144);
  assert.equal(projectLines('row\n'.repeat(60000)+'完成',[[60000,60001]]).text,'完成');
  assert.throws(()=>projectLines('x'.repeat(262145),[]));
  assert.deepEqual(projectLines('',[]),{text:'',total:0,matched:0,shown:0});
  for(const ranges of [null,[[1,1]],[[2,1]],[[0,2],[1,2]],[[0,1],[1,2]],[[0,3]],[[0,0.5]],[[-1,0]]]){
    assert.throws(()=>projectLines('one\ntwo',ranges));
  }
  for(const n of [1.5,-1,11,Infinity])assert.throws(()=>projectLines('a',[],false,n));
});

function fixture(){
  const nodes=new Map();
  const make=()=>({
    events:{},hidden:false,value:'',dataset:{},open:false,isConnected:true,
    addEventListener(name,fn){this.events[name]=fn;},select(){},insertBefore(){},focus(){},
    append(){},contains(){return false;},querySelector(){return {scrollIntoView(){}};},
  });
  const node=key=>{if(!nodes.has(key))nodes.set(key,make());return nodes.get(key);};
  const document={querySelector:id=>node(id.slice('#block-lines-'.length))};
  const identity={sequence:'41',revision:'a'.repeat(64)},record={...identity,output:{text:'one\ntwo\nthree'}};
  let owner={},retained=true;
  const card=make(),output=make(),pending=[],copies=[];
  card.querySelector=()=>output;
  const filter=installOutputFilter(document,{
    panel:make(),getOwner:()=>owner,cardFor:()=>retained?card:null,copy:text=>copies.push(text),
    scan:(_,selection,query)=>new Promise(resolve=>pending.push({selection,query,resolve})),returnToTerminal(){},
  });
  const reply=(ranges=[[1,2]],id=identity)=>pending.shift().resolve({ranges,record:id});
  const submit=query=>{node('query').value=query;node('form').events.submit({preventDefault(){}});};
  return {node,pending,copies,identity,reply,submit,output,open:()=>filter.open(record,card),
    close:filter.close,expire:()=>{retained=false;filter.sync();},switch:()=>{owner={};filter.sync();}};
}
const tick=()=>new Promise(resolve=>setTimeout(resolve,7));

test('a late filter response never replaces a newer query or survives a pane switch',async()=>{
  const h=fixture();
  h.open();await tick();
  h.submit('one');await tick();
  h.submit('two');await tick();
  assert.equal(h.pending.length,1);
  h.reply([[0,3]]);await tick();
  assert.equal(h.node('result').textContent,'');
  assert.equal(h.pending[0].query,'two');
  h.reply();await tick();
  assert.equal(h.node('result').textContent,'two\n');
  assert.equal(h.output.hidden,true);
  const copy=h.node('copy').events.click();
  h.switch();h.reply();await copy;await tick();
  assert.equal(h.output.hidden,false);
  assert.equal(h.node('result').textContent,'');
  assert.equal(h.node('form').hidden,true);
  assert.deepEqual(h.copies,[]);
});

test('output copy verifies the same query, record, and projected text before writing',async()=>{
  const h=fixture();
  h.open();h.submit('two');await tick();h.reply();await tick();
  h.node('copy').events.click();h.reply([[0,1]]);await tick();
  assert.deepEqual(h.copies,[]);
  h.node('copy').events.click();h.reply();await tick();
  assert.deepEqual(h.copies,['two\n']);
  h.close();h.open();await tick();
  assert.equal(h.node('query').value,'two');
  h.reply([[1,2]],{...h.identity,sequence:'42'});await tick();
  assert.equal(h.node('copy').disabled,true);
  assert.match(h.node('status').textContent,/changed/);
  h.expire();
  assert.equal(h.node('form').hidden,true);
});
