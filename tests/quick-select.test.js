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

function harness(onCopy){
  const nodes=new Map(),reads=[],writes=[],messages=[];
  let owner={epoch:1};
  function node(){
    return {events:{},attributes:{},children:[],value:'',open:false,
      setAttribute(key,value){this.attributes[key]=value;},removeAttribute(key){delete this.attributes[key];},
      addEventListener(key,fn){this.events[key]=fn;},append(...children){this.children.push(...children);},
      replaceChildren(...children){this.children=children;},focus(){},scrollIntoView(){},
      showModal(){this.open=true;},close(){this.open=false;this.events.close();},click(){this.events.click();}};
  }
  const document={...node(),defaultView:node(),createElement:node,querySelector(id){if(!nodes.has(id))nodes.set(id,node());return nodes.get(id);}};
  const get=(name='')=>document.querySelector('#quick-select'+name);
  const picker=installQuickSelect(document,{
    getOwner:()=>owner,capture:()=>({owner}),scan:()=>new Promise(resolve=>reads.push(resolve)),
    copy:value=>{writes.push(value);return onCopy?.(value);},report:text=>messages.push(text),restore(){},
  });
  function key(key,extra={}){
    const event={key,target:get('-query'),preventDefault(){this.defaultPrevented=true;},...extra};
    document.events.keydown(event);
    if(get().open)get().events.keydown(event);
    return event;
  }
  function filter(value){get('-query').value=value;get('-query').events.input();}
  return {get,key,picker,filter,reads,writes,messages,retire:()=>{owner={epoch:2};picker.updateOwner();},
    release:(key,code)=>document.events.keyup({key,code}),blur:()=>document.defaultView.events.blur()};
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

test('Shift+Enter copies the filtered original values in snapshot order as one JSON array',async()=>{
  const h=harness();
  const values=['./源码/"报价".RS:7:4','C:\\开发\\测试.rs#L2-L7'];
  const items=values.map(value=>({kind:'Path',value,sequence:null}));
  items.splice(1,0,{kind:'URL',value:'https://host/file.rs',sequence:null},results.items[0]);
  h.picker.open();h.reads[0]({...results,items});await tick();
  h.get('-type').value='Path';h.get('-type').events.change();
  h.filter('文件名：*.rs');h.key('ArrowDown');
  assert.equal(h.get('-detail').textContent,values[1]);
  for(const extra of [{isComposing:true},{keyCode:229},{repeat:true},{ctrlKey:true},{altKey:true},
    {metaKey:true},{defaultPrevented:true},{getModifierState:()=>true},{target:h.get('-type')}]){
    h.key('Enter',{shiftKey:true,...extra});
  }
  assert.deepEqual(h.writes,[]);
  assert.equal(h.key('ArrowUp',{shiftKey:true}).defaultPrevented,undefined);
  assert.equal(h.key('Enter',{shiftKey:true}).defaultPrevented,true);
  await tick();
  assert.deepEqual(h.writes,[JSON.stringify(values)]);
  assert.equal(h.get().open,false);
});

test('JSON copy is unavailable while loading, with no matches, invalid filters or a retired snapshot',async()=>{
  const h=harness(),json=h.get('-json');
  const blocked=()=>{
    assert.equal(json.disabled,true);
    h.key('Enter',{shiftKey:true});json.click();
    assert.deepEqual(h.writes,[]);
  };
  h.picker.open();blocked();
  h.reads[0](results);await tick();
  for(const query of ['no matches','name:','type:typo','-ext:','“unfinished']){
    h.filter(query);blocked();
  }
  h.filter('');assert.equal(json.disabled,false);
  h.key('F5');blocked();
  h.retire();h.reads[1](results);await tick();blocked();
});

test('JSON button locks out duplicate copies, then retries the current singleton as an array',async()=>{
  let reject;
  const h=harness(()=>h.writes.length===1?new Promise((_,fail)=>{reject=fail;}):undefined);
  const json=h.get('-json');
  h.picker.open();h.reads[0](results);await tick();
  json.click();h.filter('type:url');
  for(const id of ['-json','-all','-refresh'])assert.equal(h.get(id).disabled,true);
  json.click();h.key('Enter',{shiftKey:true});h.key('Enter',{ctrlKey:true});h.key('Enter');
  assert.deepEqual(h.writes,[JSON.stringify(results.items.map(item=>item.value))]);
  reject(Error('clipboard busy'));await tick();
  assert.equal(h.get().open,true);
  assert.match(h.get('-status').textContent,/clipboard/i);
  assert.equal(json.disabled,false);
  json.click();await tick();
  assert.equal(h.writes[1],JSON.stringify([results.items[1].value]));
  assert.equal(h.get().open,false);
});

test('an old JSON write cannot dismiss or announce success in a new terminal snapshot',async()=>{
  let finish;
  const h=harness(()=>new Promise(resolve=>{finish=resolve;}));
  h.picker.open();h.reads[0](results);await tick();
  h.get('-json').click();h.retire();
  h.picker.open();h.reads[1](results);await tick();
  h.filter('type:url');finish();await tick();
  assert.equal(h.get().open,true);
  assert.equal(h.get('-detail').textContent,results.items[1].value);
  assert.equal(h.get('-json').disabled,false);
  assert.deepEqual(h.messages,[]);
});

test('held Enter stays out of the terminal when WebKit resets repeat on modifier release',async()=>{
  for(const [code,other,modifier,chord] of [
    ['NumpadEnter','Enter','Shift',{shiftKey:true}],['Enter','NumpadEnter','Control',{ctrlKey:true}],
  ]){
    const h=harness();
    h.picker.open();h.reads[0](results);await tick();
    h.key('Enter',{code,...chord});await tick();
    assert.equal(h.get().open,false);
    h.release('Enter',other);
    assert.equal(h.key('Enter',{code:other,repeat:true}).defaultPrevented,undefined);
    assert.equal(h.key('Enter',{code,...chord,repeat:true}).defaultPrevented,true);
    h.release(modifier,modifier+'Left');
    // A modifier can be released and re-pressed between two repeat events.
    h.key(modifier,{code:modifier+'Left',...chord});
    assert.equal(h.key('Enter',{code,...chord,repeat:false}).defaultPrevented,true);
    h.release(modifier,modifier+'Left');
    assert.equal(h.key('Enter',{code,repeat:false}).defaultPrevented,true);
    h.release('Enter',code);
    assert.equal(h.key('Enter',{code}).defaultPrevented,undefined);
  }
});

test('Enter tracking recovers after blur, missed releases and soft keyboard presses without a code',async()=>{
  for(const code of ['Enter','Unidentified',undefined]){
    const h=harness();
    h.picker.open();h.reads[0](results);await tick();
    h.key('Enter',{code,shiftKey:true});await tick();
    assert.equal(h.key('Enter',{code,shiftKey:true,repeat:true}).defaultPrevented,true);
    assert.equal(h.key('Enter',{code,shiftKey:code==='Enter'}).defaultPrevented,undefined);
    assert.equal(h.key('Enter',{code,repeat:true}).defaultPrevented,undefined);
    h.picker.open();h.reads[1](results);await tick();
    h.key('Enter',{code,ctrlKey:true});await tick();h.blur();
    assert.equal(h.key('Enter',{code,repeat:true}).defaultPrevented,undefined);
  }
});

test('native buttons keep their first Enter and suppress held repeats after moving focus',async()=>{
  for(const id of ['-json','-all','-close','-refresh']){
    const h=harness(),target=h.get(id),code='Enter';
    h.picker.open();h.reads[0](results);await tick();
    assert.equal(h.key('Enter',{target,code}).defaultPrevented,undefined);
    target.click();await tick();
    assert.equal(h.get().open,id==='-refresh');
    assert.equal(h.key('Enter',{code,repeat:true}).defaultPrevented,true);
    h.release('Enter',code);
    if(!h.get().open)assert.equal(h.key('Enter',{code}).defaultPrevented,undefined);
  }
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

test('Chinese type lists, exclusions and the dropdown intersect without retargeting a copy',async()=>{
  const h=harness();
  h.picker.open();
  const uuid='550e8400-e29b-41d4-a716-446655440000';
  h.reads[0]({...results,items:[...results.items,
    {kind:'Address',value:'127.0.0.1',sequence:null},
    {kind:'Hash',value:'deadbeef',sequence:null},
    {kind:'UUID',value:uuid,sequence:null}]});
  await tick();
  h.filter('类型：路径，网址、URL -type:Url');
  const first=h.get('-items').children[0];
  assert.equal(h.get('-items').children.length,2);
  h.key('ArrowDown');
  h.filter('type:path');
  assert.equal(h.get('-items').children[0],first);
  assert.equal(h.get('-detail').textContent,'./中 文');
  h.filter('-类型:路径,链接 -type：哈希');
  first.click();
  assert.deepEqual(h.writes,[]);
  assert.equal(h.get('-items').children.length,2);
  h.get('-type').value='Address';h.get('-type').events.change();
  assert.equal(h.get('-detail').textContent,'127.0.0.1');
  h.filter('-type:address');
  assert.equal(h.get('-all').disabled,true);
  assert.doesNotMatch(h.get('-status').textContent,/Invalid/);
  h.get('-type').value='';h.get('-type').events.change();
  for(const invalid of ['-type:','-类型：地址，','type:url -type:path,typo','类型：、路径']){
    h.filter(invalid);
    assert.match(h.get('-status').textContent,/Invalid/);
    assert.equal(h.get('-all').disabled,true);
    h.key('Enter',{ctrlKey:true});
    assert.deepEqual(h.writes,[]);
  }
  h.filter('type:地址、标识符 -类型：地址');
  assert.doesNotMatch(h.get('-status').textContent,/Invalid/);
  h.key('Enter',{ctrlKey:true});await tick();
  assert.deepEqual(h.writes,[uuid]);
  assert.equal(h.reads.length,1);
});

test('phrases match contiguous value text and an unfinished filter blocks every copy route',async()=>{
  const h=harness();
  h.picker.open();
  const values=['./SRC/年度 报告 1.pdf','./src/报告 年度.pdf','./src/年度  报告.pdf','./type:path','./plain'];
  h.reads[0]({...results,items:values.map(value=>({kind:'Path',value,sequence:null}))});
  await tick();
  h.filter('报告 年度');
  assert.equal(h.get('-items').children.length,3);
  h.filter('"src/年度" 「年度  报告」 -type:url');
  assert.equal(h.get('-detail').textContent,values[2]);
  h.filter('"type:path"');
  assert.equal(h.get('-detail').textContent,values[3]);
  h.filter('「path ./plain」');
  assert.equal(h.get('-items').children.length,0);
  h.filter('『plain』');
  const stale=h.get('-items').children[0];
  for(const query of ['"','""','类型：路径 “年度','「报告”','『  』','“src”pdf']){
    h.filter(query);
    assert.match(h.get('-status').textContent,/Invalid phrase/);
    assert.equal(h.get('-all').disabled,true);
    assert.equal(h.get('-detail').textContent,'');
    h.key('Enter');h.key('1',{altKey:true});h.key('Enter',{ctrlKey:true});
    stale.click();
    assert.deepEqual(h.writes,[]);
  }
  h.filter('类型：路径 “年度 报告” src');
  h.get('-type').value='URL';h.get('-type').events.change();
  assert.equal(h.get('-all').disabled,true);
  h.get('-type').value='Path';h.get('-type').events.change();
  h.key('Enter',{ctrlKey:true});await tick();
  assert.deepEqual(h.writes,[values[0]]);
  assert.equal(h.reads.length,1);
});

test('extension groups inspect filenames, intersect type filters and copy original locations',async()=>{
  const h=harness();
  const items=[
    ['Path','src/main.RS:12:4'],['Path','README.md#L2-L7'],['Path','C:\\My Files\\mod.rs'],
    ['Path','./spec.test.rs'],['URL','https://host.rs/release/A.TAR.GZ?src=code.rs#L7'],
    ['URL','https://host.rs?src=/fake.rs'],['Path','./.rs'],['Path','./src.rs/other'],
    ['Path','./file.rs#not-a-line'],['Path','./file.rs:next'],['Path','./file.rs/'],
    ['Address','127.0.0.1'],['Hash','deadbeef'],['Path','./ext:rs'],['Path','./日志.记录'],
    ['Path','sandbox:/mnt/data/table%201.CSV'],['Path','./dir#part/a.rs'],
    ['Path','sandbox:/mnt/data/table.csv#ref/new.rs'],['Path','sandbox:/mnt/data/报告.pdf#page=3'],
    ['Path','./sample.İ'],['Path','./note.e\u0301'],['Path','./x.rs#L0'],
    ['Path','./x.rs#L5-L2'],['Path','./x.rs#L4294967296'],
  ].map(([kind,value])=>({value,kind,sequence:null}));
  h.picker.open();h.reads[0]({...results,items});await tick();
  const check=(query,...indices)=>{
    h.filter(query);
    assert.equal(h.get('-items').children.length,indices.length,query);
    assert.equal(h.get('-detail').textContent,items[indices[0]]?.value??'',query);
  };
  check('Ext:.RS,md -后缀：test.rs',0,1,2,16);
  check('ext:rs ext:test.rs,md',3);
  check('扩展名：tar.gz，CSV、记录 -类型：路径',4);
  check('type:Path 扩展名:csv,记录',14,15,17);
  check('ext:pdf',18);
  check('ext:İ,e\u0301',19,20);
  check('type:address,hash -ext:1,rs',11,12);
  check('ext:.rs “my files”',2);
  check('「ext:rs」',13);
  const stale=h.get('-items').children[0];
  for(const query of ['ext:','-后缀：','ext:.','-ext:rs,','ext:rs..ts','-ext:..rs',
    'ext:tar.gz、，gz','-ext:*.ts','ext:/rs','type:url -扩展名：rs,','ext:rs:42']){
    check(query);
    assert.match(h.get('-status').textContent,/Invalid extension/);
    assert.equal(h.get('-all').disabled,true);
    h.key('Enter');h.key('1',{altKey:true});h.key('Enter',{ctrlKey:true});stale.click();
    assert.deepEqual(h.writes,[]);
  }
  check('后缀：.rs、gz -ext:test.rs',0,2,4,16);
  h.get('-type').value='URL';h.get('-type').events.change();
  assert.equal(h.get('-items').children.length,1);
  h.key('Enter',{ctrlKey:true});await tick();
  assert.deepEqual(h.writes,[items[4].value]);
  assert.equal(h.reads.length,1);
});

test('compiler positions affect neither filename filters nor the original copy payload',async()=>{
  const h=harness();
  const values=['Program.cs(8,3)','index.ts(5,6)','主程序.cs(23)','src\\Lib.cs(3,1)',
    'C:/src/Main.cpp(42)','C:/项目 甲/源.cpp(12,7)','\\\\server\\share\\readme.txt',
    './x.cs(0)','./x.cs(2,3,4)','./x.cs(backup)','https://host/x.cs(7)','./src/值.cs(4294967295,9)',
    './x.cs(4294967296)','./x.cs(+1)','./x.cs(1,0)','./x.cs(,1)','sandbox:/mnt/data/x.cs(3)'];
  const items=values.map(value=>({kind:value.startsWith('https:')?'URL':'Path',value,sequence:null}));
  h.picker.open();h.reads[0]({...results,items});await tick();
  for(const [query,indices] of [
    ['name:main.cpp',[4]],['文件名：源.cpp',[5]],['后缀：cpp，ts',[1,4,5]],
    ['name:x.cs(*)',[7,8,9,10,12,13,14,15,16]],['ext:cs',[0,2,3,11]],
  ]){
    h.filter(query);
    assert.equal(h.get('-items').children.length,indices.length,query);
    assert.equal(h.get('-detail').textContent,values[indices[0]],query);
  }
  h.key('Enter',{shiftKey:true});await tick();
  assert.deepEqual(h.writes,[JSON.stringify([values[0],values[2],values[3],values[11]])]);
});

test('filename masks are anchored, intersect other filters and preserve copy destinations',async()=>{
  const h=harness();
  const items=[
    ['Path','src/Main.RS:7:2'],['Path','./main.rs/sub.rs'],['Path','./spec.test.rs'],
    ['Path','README.md#L2-L7'],['Path','C:\\My Files\\年度 报告.PDF'],
    ['URL','https://主机/Main.rs?file=other.rs#L7'],['URL','https://main.rs?file=/Main.rs'],
    ['Path','sandbox:/mnt/data/年度.pdf#ref/other.rs'],['Path','./Main.rs/'],
    ['Address','127.0.0.1'],['Hash','deadbeef'],['Path','./.env'],['Path','./name:main.rs'],['Path','./İ.rs'],
  ].map(([kind,value])=>({kind,value,sequence:null}));
  h.picker.open();h.reads[0]({...results,items});await tick();
  const check=(query,...indices)=>{
    h.filter(query);
    assert.equal(h.get('-items').children.length,indices.length,query);
    assert.equal(h.get('-detail').textContent,items[indices[0]]?.value??'',query);
  };
  check('NAME:main.rs',0,5);
  check('name:main.rs -类型：链接',0);
  check('文件名：年* 报告 ext:pdf',4);
  check('文件名：“年度 报告.*”',4);
  check('name:"年度 报告.pdf" type:path',4);
  check('name:年**度* -name:「* 报告*」',7);
  check('name:r*me*md',3);
  check('name:*ub* name:*.rs',1);
  check('name:.*',11);
  check('name:i\u0307.*',13);
  check('type:address,hash -name:*',9,10);
  for(const query of ['name:main','name:other.rs','name:*.rs*rs','name:main.rs*.rs',
    'name:deadbeef','name:*.pdf -文件名：年*']){
    check(query);
    assert.match(h.get('-status').textContent,/No matches/);
  }
  check('「name:main.rs」',12);
  const stale=h.get('-items').children[0];
  for(const query of ['name:','-文件名：','name:「」','-name:『  』','name:src/*.rs','-name:a\\b',
    'type:url -name:?','name:"foo','-name:“年度 报告','name:「x」rs','name:foo”']){
    check(query);
    assert.match(h.get('-status').textContent,/Invalid filename/);
    assert.equal(h.get('-all').disabled,true);
    h.key('Enter');h.key('1',{altKey:true});h.key('Enter',{ctrlKey:true});stale.click();
    assert.deepEqual(h.writes,[]);
  }
  check('文件名：main.* ext:rs',0,5);
  h.get('-type').value='URL';h.get('-type').events.change();
  h.key('Enter',{ctrlKey:true});await tick();
  assert.deepEqual(h.writes,[items[5].value]);
  assert.equal(h.reads.length,1);
});
