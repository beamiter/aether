import test from 'node:test';
import assert from 'node:assert/strict';
import {installQuickSelect,quickSelectGrid,quickSelectItems} from '../web/quick-select.js';
import {CELL_CONCEALED} from '../web/frames-v4.js';

const tick=()=>new Promise(resolve=>setImmediate(resolve));
const results={limited:false,scanned:1,items:[
  {kind:'Path',value:'./中 文',sequence:null},
  {kind:'URL',value:'https://example.test/a?b',sequence:'2'},
  {kind:'Path',value:'./a.rs:42',sequence:'2'},
]};

test('grid snapshots join soft wraps and discard clipped or concealed logical lines in full',()=>{
  const rows=['./first ','./secon ','d','./hidden','/temp','./new','./last'].map(text=>
    [...text.padEnd(8)].map(ch=>({width:1,text:ch})));
  rows[3][6].style=CELL_CONCEALED;
  const frame={rows,cols:8,row_wrapped:[false,true,false,true,false,false,true],wrap_copy_ends:[8,7]};
  const canvas={left:0,top:0,width:80,height:140};
  const read=opts=>quickSelectGrid(frame,canvas,{...canvas,...opts});
  assert.deepEqual(read({}),{grid:'./first\n./second\n./new',limited:true,exhausted:false});
  assert.equal(read({top:40,height:100}).grid,'./new');
  assert.equal(read({top:20,height:20}).grid,'');
  assert.equal(read({width:75}).grid,'');
  assert.equal(read({height:0}).grid,'');
  rows[1][2].text='界'.repeat(50000);
  assert.deepEqual(read({}),{grid:'./new',limited:true,exhausted:true});
});

test('copy candidates reject duplicate, foreign, malformed and oversized data as a unit',()=>{
  assert.equal(quickSelectItems(results,true)[2].value,'./a.rs:42');
  assert.throws(()=>quickSelectItems(results,false));
  assert.throws(()=>quickSelectItems({...results,scanned:33},true));
  for(const patch of [{},{kind:'Other',value:'./x'},{sequence:'0',value:'./foo'},
    {value:'./x\nx'},{value:'\udc00'},{value:'中'.repeat(683)},{value:'foo\u202ex'}]){
    assert.throws(()=>quickSelectItems({...results,items:[...results.items,{...results.items[0],...patch}]},true));
  }
});

function harness(){
  const nodes=new Map(),reads=[],writes=[],messages=[];
  let owner={epoch:1};
  function node(){
    return {events:{},attributes:{},children:[],value:'',open:false,
      setAttribute(key,value){this.attributes[key]=value;},removeAttribute(key){delete this.attributes[key];},
      addEventListener(key,fn){this.events[key]=fn;},append(...children){this.children.push(...children);},
      replaceChildren(...children){this.children=children;},focus(){},scrollIntoView(){},
      showModal(){this.open=true;},close(){this.open=false;this.events.close();},click(){this.events.click();}};
  }
  const document={...node(),createElement:node,querySelector(id){if(!nodes.has(id))nodes.set(id,node());return nodes.get(id);}};
  const get=(name='')=>document.querySelector('#quick-select'+name);
  const picker=installQuickSelect(document,{
    getOwner:()=>owner,capture:()=>({owner}),scan:()=>new Promise(resolve=>reads.push(resolve)),
    copy:value=>writes.push(value),report:text=>messages.push(text),restore(){},
  });
  function key(key,extra={}){
    const event={key,target:get('-query'),preventDefault(){this.defaultPrevented=true;},...extra};
    get().events.keydown(event);
    return event;
  }
  function filter(value){get('-query').value=value;get('-query').events.input();}
  return {get,key,picker,filter,reads,writes,messages,retire:()=>{owner={epoch:2};picker.updateOwner();}};
}

test('type and query filtering are local and stale nodes cannot copy newly selected items',async()=>{
  const h=harness();
  h.picker.open();
  h.reads[0](results);await tick();
  const first=h.get('-items').children[0];
  h.filter('?');
  assert.equal(h.get('-detail').textContent,'https://example.test/a?b');
  first.click();assert.deepEqual(h.writes,[]);
  h.filter('PATH');
  h.key('PageDown');assert.equal(h.get('-detail').textContent,'./a.rs:42');
  h.key('Enter',{isComposing:true});h.key('Enter',{repeat:true});
  h.key('1',{altKey:true,getModifierState:()=>true});
  assert.deepEqual(h.writes,[]);
  h.key('Enter',{ctrlKey:true});await tick();
  assert.deepEqual(h.writes,['./中 文\n./a.rs:42']);
  assert.equal(h.reads.length,1);
  assert.equal(h.get().open,false);
  assert.equal(h.get('-items').children.length,0);
});

test('closing and changing the owner retire all pending reads, while Alt shortcuts follow the filtered list',async()=>{
  const h=harness();
  h.picker.open();h.key('Escape');h.picker.open();
  h.reads[0](results);await tick();
  assert.equal(h.get('-items').children.length,0);
  h.reads[1](results);await tick();
  h.get('-type').value='Path';h.get('-type').events.change();
  h.key('2',{altKey:true});await tick();
  assert.deepEqual(h.writes,['./a.rs:42']);
  h.picker.open();h.retire();h.reads[2](results);await tick();
  assert.equal(h.get().open,false);
  assert.equal(h.get('-items').children.length,0);
});

test('exact type terms combine with keywords and the dropdown without refreshing',async()=>{
  const h=harness();
  h.picker.open();
  h.reads[0](results);await tick();
  h.filter('  :42   TyPe:Path  .RS ');
  assert.equal(h.get('-detail').textContent,'./a.rs:42');
  h.get('-type').value='URL';h.get('-type').events.change();
  assert.equal(h.get('-items').children.length,0);
  h.filter('type:url type:path');
  assert.equal(h.get('-items').children.length,0);
  h.filter('  ?b  type:URL');
  h.key('Enter',{ctrlKey:true});await tick();
  assert.deepEqual(h.writes,['https://example.test/a?b']);
  assert.equal(h.reads.length,1);
});

test('type lists keep snapshot order and reject incomplete or unknown types before bulk copy',async()=>{
  const h=harness();
  h.picker.open();h.reads[0](results);await tick();
  for(const invalid of ['type:path,','type:,url','type:path,,url','type:url,typo']){
    h.filter(invalid);
    assert.equal(h.get('-items').children.length,0);
    assert.equal(h.get('-all').disabled,true);
  }
  h.filter('type:hash,path type:url,path');
  assert.equal(h.get('-items').children.length,2);
  h.filter('TyPe:URL,Path,url');
  h.get('-type').value='URL';h.get('-type').events.change();
  assert.equal(h.get('-items').children.length,1);
  h.get('-type').value='';h.get('-type').events.change();
  h.key('Enter',{ctrlKey:true});await tick();
  assert.deepEqual(h.writes,[results.items.map(item=>item.value).join('\n')]);
  assert.equal(h.reads.length,1);
});
