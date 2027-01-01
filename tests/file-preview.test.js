import test from 'node:test';import assert from 'node:assert/strict';
import {createFilePreview,localSnapshotPath,selectedReferenceAtCompletedText} from '../web/file-preview.js';
const bytes=text=>new TextEncoder().encode(text).buffer;
function setup(){const shown=[],errors=[];return {shown,errors,...createFilePreview({render:x=>shown.push(x),onError:x=>errors.push(x)})};}
const file=(path,text)=>({webkitRelativePath:path,size:new TextEncoder().encode(text).length,arrayBuffer:async()=>bytes(text)});
test('completed command references require exact explicit syntax on one captured line',()=>{
 const paths=['Read Me.md','Me.md','文 档.md','文 档.md:3:2'];
 const quoted='「文 档.md」:3:2';
 assert.deepEqual(selectedReferenceAtCompletedText(quoted,4,paths),{path:'文 档.md',line:3,column:2});
 assert.deepEqual(selectedReferenceAtCompletedText('「文 档.md:3:2」',4,paths),{path:'文 档.md:3:2',line:null,column:null});
 assert.deepEqual(selectedReferenceAtCompletedText('[x](<./Read Me.md>)',13,paths),{path:'Read Me.md',line:null,column:null});
 for(const [text,at] of [
  ['Read Me.md',6],['[x](<Read\nMe.md>)',11],['[x](<Read Me.md>)',15],
  ['[x](<../Read Me.md>)',14],['[x](<other Me.md>)',13],['[x](<https://site/Me.md>)',19],
  ['prefix"Me.md"',8],['"Me.md":invalid',3],
 ])assert.equal(selectedReferenceAtCompletedText(text,at,paths),null,text);
});
test('only explicit root snapshots authorize bounded text reads',async()=>{
 const h=setup();await h.show('README.md');assert.equal(h.errors.length,1);
 assert.deepEqual(h.select([file('project/README.md','# Local'),file('project/src/App.tsx','<script>danger()</script>')]),['README.md','src/App.tsx']);
 await h.show('src/App.tsx');assert.deepEqual(h.shown.at(-1),{root:'project',path:'src/App.tsx',text:'<script>danger()</script>'});
 await h.show('secret.md');assert.equal(h.shown.at(-1),null);
});
test('root replacement is fail closed for traversal absolute remote ambiguous and disguised paths',()=>{
 for(const p of ['/etc/passwd','../x','a/../x','a/./x','file:///x','ssh://host/x','C:/x','a\\x','a//x','a/\u202ex','a/\n'])assert.equal(localSnapshotPath(p),null,p);
 for(const entries of [[file('../a.md','')],[file('a/x.md',''),file('b/y.md','')],[file('a/x.md',''),file('a/x.md','')],[file('bare.md','')]]){
  const h=setup();h.select([file('old/ok.md','ok')]);assert.deepEqual(h.select(entries),[]);assert.equal(h.errors.length,1);
 }
});
test('oversize and unsupported files are rejected before reads; UTF-8 and NUL checked',async()=>{
 for(const [path,size] of [['root/x.md',262145],['root/x.gif',12]]){
  const h=setup();h.select([{webkitRelativePath:path,size,arrayBuffer(){assert.fail('unbounded read');}}]);await h.show(path.slice(5));assert.equal(h.errors.length,1);
 }
 for(const content of [new Uint8Array([0xff]).buffer,bytes('nul\0text')]){
  const h=setup();h.select([{webkitRelativePath:'root/x.md',size:content.byteLength,arrayBuffer:async()=>content}]);await h.show('x.md');assert.equal(h.shown.at(-1),null);assert.equal(h.errors.length,1);
 }
});
test('late read cannot resurrect closed or replaced preview',async()=>{
 for(const clear of [h=>h.dismiss(),h=>h.clear(),h=>h.select([file('new/x.md','new')])]){
  let resolve;const old=new Promise(r=>resolve=r),h=setup();h.select([{webkitRelativePath:'old/x.md',size:3,arrayBuffer:()=>old}]);const pending=h.show('x.md');clear(h);resolve(bytes('old'));await pending;assert.equal(h.shown.at(-1),null);
 }
});
test('only one pending read is admitted across repeated requests and root replacement',async()=>{
 let resolve,reads=0;const pending=new Promise(r=>resolve=r),h=setup();
 h.select([{webkitRelativePath:'root/old.md',size:3,arrayBuffer:()=>{reads++;return pending;}},file('root/new.md','new')]);
 const first=h.show('old.md');
 for(let i=0;i<100;i++)await h.show('old.md');assert.equal(reads,1);
 h.select([file('new/new.md','new')]);await h.show('new.md');assert.equal(h.shown.at(-1),null);
 resolve(bytes('old'));await first;assert.equal(h.shown.at(-1),null);
 await h.show('new.md');assert.equal(h.shown.at(-1).text,'new');
});
function delayedRead(path){
 let finish,fail,reads=0;
 const pending=new Promise((resolve,reject)=>{finish=resolve;fail=reject;});
 return {file:{webkitRelativePath:path,size:4,arrayBuffer:()=>{reads++;return pending;}},
  reads:()=>reads,finish:(text='done')=>finish(bytes(text)),fail:()=>fail(Error('Retired read failed'))};
}
test('interactive switching skips every intermediate file and never overlaps byte reads',async()=>{
 const h=setup(),first=delayedRead('root/first.txt'),last=delayedRead('root/last.txt');
 const skipped={...file('root/skip.txt','skip'),arrayBuffer(){assert.fail('intermediate read');}};
 h.select([first.file,skipped,last.file]);
 const switchTo=path=>h.show(path,{latest:true});
 const reads=[switchTo('first.txt')];
 for(let i=0;i<100;i++)reads.push(switchTo('skip.txt'));
 reads.push(switchTo('last.txt'));
 assert.equal(first.reads(),1);assert.equal(last.reads(),0);
 assert.equal(h.shown.at(-1).path,'last.txt');
 first.fail();await reads[0];
 assert.equal(last.reads(),1);
 last.finish();await Promise.all(reads);
 assert.equal(h.shown.at(-1).text,'done');
 assert.deepEqual(h.errors,[]);
});

test('a queued choice cannot survive a dismissal, clear or replacement with the same filename',async()=>{
 for(const cancel of [h=>h.dismiss(),h=>h.clear(),h=>h.select([file('root/b.txt','replacement')])]){
  const h=setup(),a=delayedRead('root/a.txt'),b=delayedRead('root/b.txt');
  h.select([a.file,b.file]);
  const first=h.show('a.txt'),second=h.show('b.txt',{latest:true});
  cancel(h);a.finish();
  await Promise.all([first,second]);
  assert.equal(b.reads(),0);assert.equal(h.shown.at(-1),null);
  assert.deepEqual(h.errors,[]);
 }
});

import {selectedPathAtCell,selectedReferenceAtCell,selectedReferenceAtHistoryCell} from '../web/file-preview.js';
const frame=text=>({screen:'primary',cols:[...text].length,rows:[[...text].map(text=>({text,width:1}))]});
test('Ctrl-click candidate lookup matches selected exact tokens only',()=>{
 const f=frame('open `src/App.tsx` and README.md');
 assert.equal(selectedPathAtCell(f,0,8,['src/App.tsx']), 'src/App.tsx');
 assert.equal(selectedPathAtCell(f,0,23,['README.md']), 'README.md');
 for(const text of ['ssh://host/src/App.tsx','/src/App.tsx','prefixsrc/App.tsx','src/App.tsxmore'])assert.equal(selectedPathAtCell(frame(text),0,Math.min(8,text.length-1),['src/App.tsx']),null);
 assert.equal(selectedPathAtCell(frame('./src/App.tsx'),0,4,['src/App.tsx']), 'src/App.tsx');
 assert.equal(selectedPathAtCell(f,1,8,['src/App.tsx']),null);
});
test('retained previews use exact copy cells and reject uncertain or clipped groups',()=>{
 const paths=['界.md','Read界.md','Read 界.md'];
 for(const written of [false,true]){
  const head='[x](<Read'+(written?' ':''),tail='界.md>)';
  const first=Object.assign([...('[x](<Read ')].map(text=>({text,width:1})),{wrapped:true});
  const last=[{text:'界',width:2},{text:' ',width:0},...[...tail.slice(1)].map(text=>({text,width:1}))];
  const headBounds=[...Array(11)].map((_,i)=>Math.min(i,head.length));
  const tailBounds=[0,1,1,2,3,4,5,6].map(value=>head.length+value);
  const page={text:head+tail,rows:[first,last],offsets:[headBounds,tailBounds],
    referenceStartComplete:true,uncertainReferenceRows:[false,false]};
  const path=written?'Read 界.md':'Read界.md';
  const reference={path,line:null,column:null};
  assert.deepEqual(selectedReferenceAtHistoryCell(page,0,6,paths),reference);
  assert.deepEqual(selectedReferenceAtHistoryCell(page,1,0,paths),reference);
  assert.deepEqual(selectedReferenceAtHistoryCell(page,1,1,paths),reference);
  assert.deepEqual(selectedReferenceAtHistoryCell(page,0,9,paths),written?reference:null);
  assert.equal(selectedReferenceAtHistoryCell(page,1,0,['界.md']),null);
  assert.equal(selectedReferenceAtHistoryCell({...page,referenceStartComplete:false},1,0,paths),null);
  assert.equal(selectedReferenceAtHistoryCell({...page,uncertainReferenceRows:[true,false]},1,0,paths),null);
  assert.equal(selectedReferenceAtHistoryCell({...page,referenceStartComplete:undefined},1,0,paths),null);
  assert.equal(selectedReferenceAtHistoryCell({...page,rows:[first]},0,6,paths),null);
  last[0]={...last[0],hyperlink_id:3};
  assert.equal(selectedReferenceAtHistoryCell(page,1,1,paths),null);
 }
});
test('Vim receives a location only when it belongs to the chosen snapshot path',()=>{
 const visible=frame('a.md:12:3');
 assert.deepEqual(selectedReferenceAtCell(visible,0,7,['a.md']),{path:'a.md',line:12,column:3});
 assert.deepEqual(selectedReferenceAtCell(visible,0,7,['a.md','a.md:12:3']),{path:'a.md:12:3',line:null,column:null});
 assert.equal(selectedReferenceAtCell(frame('a.md:0'),0,1,['a.md']),null);
});
test('complete quotation selects the bounded path over an authorized bare suffix',()=>{
 for(const [open,close] of [['`','`'],["'","'"],['"','"'],['“','”'],['‘','’'],['「','」'],['『','』'],['《','》']]){
  const path='中文目录/编号 记录.md',bare='记录.md';
  const text=`open ${open}./${path}:3:4${close}, done`;
  const paths=[bare,path];
  const reference=selectedReferenceAtCell(frame(text),0,text.indexOf(bare),paths);
  assert.deepEqual(reference,{path,line:3,column:4},text);
  assert.equal(selectedPathAtCell(frame(text),0,text.indexOf(close,text.indexOf(bare)),paths),null,text);
 }
 const path='prefix sibling.md:2:5';
 const visible=frame('`'+path+'`');
 assert.deepEqual(selectedReferenceAtCell(visible,0,12,['sibling.md','prefix sibling.md',path]),{path,line:null,column:null});
});
test('bare, incomplete, or competing quotations keep ambiguous overlaps closed',()=>{
 const paths=['prefix sibling.md','sibling.md'];
 for(const text of ['prefix sibling.md:2:5','`prefix sibling.md:2:5"','remote/`prefix sibling.md:2:5`','`prefix sibling.md:2:5`.backup']){
  assert.equal(selectedPathAtCell(frame(text),0,text.indexOf('sibling'),paths),null,text);
 }
 const nested='“prefix `sibling.md` tail.md”';
 assert.equal(selectedPathAtCell(frame(nested),0,nested.indexOf('sibling'),['prefix `sibling.md` tail.md','sibling.md']),null);
});
test('a complete quoted path accepts a location after its closing quote',()=>{
 const path='Read Me.md',literal='Read Me.md:3:2',paths=['Me.md',literal,path];
 for(const [open,close] of [['`','`'],["'","'"],['"','"'],['“','”'],['「','」']]){
  const text=`open ${open}./${path}${close}:3:2, done`;
  const visible=frame(text),closing=text.indexOf(close,text.indexOf(path));
  for(const cell of [text.indexOf('Me.md'),closing+1,closing+4]){
   assert.deepEqual(selectedReferenceAtCell(visible,0,cell,paths),{path,line:3,column:2},text);
  }
  assert.equal(selectedPathAtCell(visible,0,closing,paths),null,text);
 }
 const lineOnly='"Read Me.md":7';
 assert.deepEqual(selectedReferenceAtCell(frame(lineOnly),0,7,paths),{path,line:7,column:null});
 const quotedLiteral='"Read Me.md:3:2"';
 assert.deepEqual(selectedReferenceAtCell(frame(quotedLiteral),0,7,paths),{path:literal,line:null,column:null});
 const locatedLiteral=quotedLiteral+':4:1';
 assert.deepEqual(selectedReferenceAtCell(frame(locatedLiteral),0,7,paths),{path:literal,line:4,column:1});
 assert.equal(selectedPathAtCell(frame(locatedLiteral),0,7,[path]),null);
});
test('malformed exterior locations cannot select a bare sibling or partial coordinate',()=>{
 const path='Read Me.md',paths=['Me.md',path];
 for(const suffix of [':0',':3:0',':3:bad',':3:2:4',':4294967296',':3:4294967296',':3.2backup',':3:2z',':3:2/path']){
  const text=`"${path}"${suffix}`;
  assert.equal(selectedPathAtCell(frame(text),0,text.indexOf('Me.md'),paths),null,text);
  assert.equal(selectedPathAtCell(frame(text),0,text.indexOf(suffix),paths),null,text);
 }
 for(const text of ['remote/"Read Me.md":3:2','“Read Me.md":3:2']){
  assert.equal(selectedPathAtCell(frame(text),0,text.indexOf('Me.md'),paths),null,text);
 }
});
test('admitted soft-wrapped rows keep the enclosing path and exterior coordinates on both rows',()=>{
 const left=frame('      "Read ').rows[0],right=frame('Me.md":3:2  ').rows[0];
 const visible={version:4,cols:12,rows:[left,right]};
 const paths=['Read Me.md','Me.md'];
 left.wrapped=true;
 for(const version of [4,9]){
  for(const [row,col] of [[0,7],[1,0],[1,9]]){
   assert.deepEqual(selectedReferenceAtCell({...visible,version},row,col,paths),{path:'Read Me.md',line:3,column:2});
  }
 }
 assert.equal(selectedPathAtCell(visible,1,5,paths),null,'closing quote');
 assert.equal(selectedPathAtCell({...visible,version:3},0,7,paths),null,'legacy wrap metadata');
 left.wrapped=false;
 assert.equal(selectedPathAtCell(visible,0,7,paths),null,'hard line break');
 assert.deepEqual(selectedReferenceAtCell(visible,1,0,paths),{path:'Me.md',line:null,column:null});
});
test('a clipped wrap or ambiguous wide margin does not authorize an overlapping fragment',()=>{
 const left=frame('      "Read ').rows[0];
 const right=[{text:'界',width:2},{text:' ',width:0},...frame('.md":3:2  ').rows[0]];
 left.wrapped=true;
 const visible={version:4,cols:12,rows:[left,right]};
 const paths=['Read界.md','Read 界.md','界.md'];
 assert.equal(selectedPathAtCell(visible,1,0,paths),null,'wide leading cell');
 assert.equal(selectedPathAtCell(visible,1,1,paths),null,'wide continuation');
 assert.equal(selectedPathAtCell(visible,0,7,paths),null,'path before the wide margin');
 right.wrapped=true;
 assert.equal(selectedPathAtCell({...visible,rows:[right]},0,0,paths),null,'missing next row');
});
test('proven wrap margin spaces and gaps select their distinct exact authorized files',()=>{
 const left=frame('      "Read ').rows[0];
 const right=[{text:'界',width:2},{text:' ',width:0},...frame('.md":3:2  ').rows[0]];
 left.wrapped=true;
 const visible={version:9,cols:12,rows:[left,right]};
 const written='Read 界.md',gap='Read界.md',paths=[gap,written,'界.md'];
 for(const [proof,path] of [['written_space',written],['synthetic_gap',gap]]){
  const frame={...visible,wrap_margins:[proof]};
  for(const [row,col] of [[0,7],[1,0],[1,1],[1,8]]){
   assert.deepEqual(selectedReferenceAtCell(frame,row,col,paths),{path,line:3,column:2},proof);
  }
  assert.equal(selectedPathAtCell(frame,0,11,paths),proof==='written_space'?written:null);
 }
});
test('physical width changes cannot turn either side of a wrapped path into a selected decoy',()=>{
 for(const [leftText,wrong] of [
  [' help "Bounded.md"       "Read   ','Read   Me.md'],
  [' help "Bounded.md" "Read.md      ','Read.md      Me.md'],
 ]){
  const cols=leftText.length;
  const left=frame(leftText).rows[0],right=frame('Me.md"'.padEnd(cols)).rows[0];
  left.wrapped=true;
  const resized={version:9,cols,rows:[left,right],wrap_margins:['resized']};
  const paths=['ReadMe.md','Read.md','Me.md',wrong,'Bounded.md'];
  assert.equal(selectedPathAtCell(resized,0,leftText.lastIndexOf('Read'),paths),null);
  assert.equal(selectedPathAtCell(resized,1,1,paths),null);
  assert.equal(selectedPathAtCell(resized,0,leftText.indexOf('Bounded'),paths),'Bounded.md');
 }
});
test('complete angle-delimited Markdown destinations select exact authorized local paths',()=>{
 for(const path of ['docs/Read Me.md','docs/中文 手册.md','docs/Read (draft).md']){
  const text=`[Read](<./${path}>)`;
  const visible=frame(text);
  const selected=new Set([path,path.split('/').at(-1)]);
  assert.deepEqual(selectedReferenceAtCell(visible,0,text.indexOf(path),selected),{path,line:null,column:null});
  for(const cell of [text.indexOf(']'),text.indexOf('('),text.indexOf('<'),text.lastIndexOf('>'),text.lastIndexOf(')')]){
   assert.equal(selectedPathAtCell(visible,0,cell,selected),null,text);
  }
 }
 const path='docs/Read Me.md',literal=path+':3:2',text=`[Read](<./${literal}>)`;
 assert.deepEqual(selectedReferenceAtCell(frame(text),0,text.indexOf('Read Me'),[path,literal]),{path:literal,line:null,column:null});
 assert.equal(selectedPathAtCell(frame(text),0,text.indexOf('Read Me'),[path]),null);
 const exterior=`[Read](<./${path}>):3:2`;
 assert.deepEqual(selectedReferenceAtCell(frame(exterior),0,exterior.indexOf(path),[path]),{path,line:null,column:null});
 assert.equal(selectedPathAtCell(frame(exterior),0,exterior.indexOf(':3:2'),[path]),null);
});
test('an unauthorized or unsafe angle destination reserves its cells without opening a bare sibling',()=>{
 for(const text of ['[Read](<./docs/long file.md other>)','[Read](<https://example.test/long file.md other>)',
  '[Read](<../docs/long file.md other>)','[Read](</docs/long file.md other>)']){
  assert.equal(selectedPathAtCell(frame(text),0,text.indexOf('file.md'),['file.md']),null,text);
 }
 const bare='<./docs/Read Me.md>';
 assert.equal(selectedPathAtCell(frame(bare),0,bare.indexOf('Read'),['docs/Read Me.md']),null);
});
test('angle-delimited Markdown destinations retain visual offsets across an admitted soft wrap',()=>{
 const text='[Read](<./docs/Read ',path='docs/Read Me.md';
 const left=frame(text).rows[0],right=frame('Me.md>)'.padEnd(left.length)).rows[0];
 const visible={version:9,cols:left.length,rows:[left,right]};
 const paths=[path,'Me.md'];
 left.wrapped=true;
 assert.equal(selectedPathAtCell(visible,0,text.lastIndexOf('Read'),paths),path);
 assert.equal(selectedPathAtCell(visible,1,0,paths),path);
 assert.equal(selectedPathAtCell(visible,1,5,paths),null,'closing angle');
 left.wrapped=false;
 assert.equal(selectedPathAtCell(visible,0,text.lastIndexOf('Read'),paths),null,'hard line break');
});
import {installFilePreviewPanel} from '../web/file-preview-panel.js';
import {renderMarkdownPreview} from '../web/file-preview-markdown.js';
function panelHarness(options={},defaultView=undefined){
 const elements=new Map(),documentHandlers={};let epoch=1,current={...frame('src/App.tsx'),session:'pty-demo',epoch:1,screen:'primary'};
 const el=selector=>{if(!elements.has(selector))elements.set(selector,{value:'',textContent:'',hidden:false,handlers:{},addEventListener(n,fn){this.handlers[n]=fn;},replaceChildren(...children){this.children=children;},append(x){this.children.push(x);},focus(){this.focused=true;doc.activeElement=this;documentHandlers.focusin?.({target:this});},contains(node){return !!node&&['#preview-back','#preview-forward','#preview-quick-switch','#preview-close','#preview-confirm-local','#preview-source','#preview-raster','#preview-markdown','#preview-markdown-toggle','#preview-source-query'].some(id=>elements.get(id)===node);},getBoundingClientRect(){return {left:0,top:0,width:120,height:24};}});return elements.get(selector);};
 const doc={defaultView,querySelector:el,addEventListener(name,fn){documentHandlers[name]=fn;},createElement:tag=>tag==='mark'?{getBoundingClientRect:()=>el('#preview-source').markBounds}: {children:[],append(child){this.children.push(child);}}};
 const api=installFilePreviewPanel(doc,{getFrame:()=>current,getEpoch:()=>epoch,getSession:()=>'pty-demo',...options});
 const click=(extra={})=>{
  pointer('pointerdown',{ctrlKey:true,...extra});
  pointer('pointerup',{ctrlKey:true,...extra});
  return el('canvas').handlers.click({button:0,ctrlKey:true,isTrusted:true,currentTarget:el('canvas'),clientX:30,clientY:10,preventDefault(){},...extra});
 };
 const pointer=(phase,extra={})=>el('canvas').handlers[phase]({button:0,preventDefault(){},currentTarget:el('canvas'),isTrusted:true,isPrimary:true,pointerType:'mouse',pointerId:1,clientX:30,clientY:10,...extra});
 return {el,api,click,pointer,doc,documentEvent:(name,event)=>documentHandlers[name](event),activeElement:()=>doc.activeElement,setEpoch:e=>epoch=e,setFrame:f=>current=f};
}
test('preview copy uses the displayed snapshot and leaves the action labels intact',async()=>{
 const copies=[];
 const h=panelHarness({copyText:async text=>copies.push(text)});
 const path='src/App.tsx',text='header\n第二行 🧪\n';
 h.el('#preview-folder').files=[file('root/'+path,text)];
 h.el('#preview-folder').handlers.change();
 h.el('#preview-files').value=path;
 await h.el('#preview-show').handlers.click();
 const receipt=h.el('#preview-copy-status');
 const copy=h.el('#preview-copy-text');copy.textContent='Copy text';
 await h.el('#preview-copy-path').handlers.click();
 assert.equal(receipt.textContent,'Path copied.');
 await copy.handlers.click();
 assert.equal(copy.textContent,'Copy text');
 assert.equal(receipt.textContent,'Text copied.');
 h.el('#preview-goto-line').value='2';
 h.el('#preview-goto-btn').handlers.click();
 await h.el('#preview-copy-line').handlers.click();
 assert.equal(receipt.textContent,'Line 2 copied.');
 assert.deepEqual(copies,[path,text,'第二行 🧪']);
 h.api.dismiss();
 assert.equal(receipt.textContent,'');
});

test('preview copy reports failure, ignores repeats and retires feedback when switching files',async()=>{
 let requests=0,finish;
 const h=panelHarness({copyText:()=>{requests++;return new Promise((resolve,reject)=>{finish={resolve,reject};});}});
 h.el('#preview-folder').files=[file('root/a.txt','alpha'),file('root/b.txt','beta')];
 h.el('#preview-folder').handlers.change();
 const show=async path=>{h.el('#preview-files').value=path;await h.el('#preview-show').handlers.click();};
 const copy=h.el('#preview-copy-text'),receipt=h.el('#preview-copy-status');
 await show('a.txt');
 const first=copy.handlers.click();
 await copy.handlers.click();
 assert.equal(requests,1);
 finish.reject(Error('alpha'));await first;
 assert.match(receipt.textContent,/Could not copy/);
 assert.doesNotMatch(receipt.textContent,/alpha/);
 const second=copy.handlers.click();
 await show('b.txt');
 finish.resolve();await second;
 assert.equal(receipt.textContent,'');
 assert.equal(h.el('#preview-source').textContent,'beta');
 h.api.dismiss();
});

function filePanel(files){
 const h=panelHarness(),get=name=>h.el('#preview-'+name);
 get('folder').files=files;
 get('folder').handlers.change();
 const open=path=>{get('files').value=path;return get('show').handlers.click();};
 const switchTo=path=>{get('quick-switch').value=path;return get('quick-switch').handlers.change();};
 const assertPath=path=>{
  assert.equal(get('title').textContent,path);
  assert.equal(get('files').value,path);
  assert.equal(get('quick-switch').value,path);
 };
 return {...h,get,open,switchTo,assertPath};
}
test('the last of 2048 authorized files can be previewed and all options retire on replacement',async()=>{
 const files=Array.from({length:2048},(_,i)=>file('root/'+String(i).padStart(4,'0')+'.txt',String(i)));
 const h=filePanel(files),{get}=h;
 for(const id of ['files','quick-switch'])assert.equal(get(id).children.length,2048);
 await h.open('2047.txt');h.assertPath('2047.txt');
 assert.equal(get('source').textContent,'2047');
 get('folder').files=files.concat(file('root/extra.txt','extra'));get('folder').handlers.change();
 for(const id of ['files','quick-switch'])assert.equal(get(id).children.length,0);
 assert.equal(get('title').title,'');assert.equal(get('source').textContent,'');
 assert.equal(get('show').disabled,true);assert.equal(get('quick-switch').hidden,true);
 assert.equal(h.api.authorizedPaths().length,0);
});
test('quick switches coalesce without mixing the visible file, dropdowns or history',async()=>{
 const b=delayedRead('root/b.txt'),c=delayedRead('root/c.txt');
 const h=filePanel([file('root/a.txt','A'),b.file,c.file,file('root/d.txt','D')]),{get}=h;
 await h.open('a.txt');
 const pending=[h.switchTo('b.txt'),h.switchTo('c.txt'),h.switchTo('d.txt')];
 h.assertPath('d.txt');assert.match(get('source').textContent,/Loading/);
 b.finish();await Promise.all(pending);
 assert.equal(c.reads(),0);h.assertPath('d.txt');
 assert.equal(get('source').textContent,'D');assert.equal(get('notice').textContent,'');
 await get('back').handlers.click();h.assertPath('a.txt');
 assert.equal(get('back').disabled,true);
});
test('replacing a pending folder read with an explicit single-file preview needs no second click',async()=>{
 const a=delayedRead('root/a.txt'),h=filePanel([a.file,file('root/b.txt','B')]),{get}=h;
 const old=h.open('a.txt');
 get('single').files=[{name:'a.txt',size:3,arrayBuffer:async()=>bytes('new')}];
 get('single').handlers.change();
 const latest=h.open('a.txt');
 a.finish();await Promise.all([old,latest]);
 assert.equal(get('source').textContent,'new');
 assert.equal(get('quick-switch').hidden,true);assert.equal(get('back').disabled,true);
 assert.equal(h.api.offerCompletedReference('"a.txt"',2,{current:()=>true}),false);
});
test('history restores each visit and the disabled endpoint button leaves focus in the preview',async()=>{
 const h=filePanel([file('root/a.txt','A'),file('root/b.txt','B')]),{get}=h;
 const scroll=get('body-scroll'),code=get('code-frame');scroll.clientHeight=260;
 await h.open('a.txt');scroll.scrollTop=510;code.scrollLeft=77;
 await h.switchTo('b.txt');scroll.scrollTop=320;code.scrollLeft=22;
 get('back').focus();await get('back').handlers.click();h.assertPath('a.txt');
 assert.equal(get('back').disabled,true);assert.equal(h.activeElement(),get('source'));
 assert.deepEqual([scroll.scrollTop,code.scrollLeft],[510,77]);
 get('forward').focus();await get('forward').handlers.click();h.assertPath('b.txt');
 assert.equal(get('forward').disabled,true);assert.equal(h.activeElement(),get('source'));
 assert.deepEqual([scroll.scrollTop,code.scrollLeft],[320,22]);
 await h.switchTo('a.txt');
 assert.deepEqual([scroll.scrollTop,code.scrollLeft],[0,0]);
 await get('back').handlers.click();await get('back').handlers.click();
 assert.deepEqual([scroll.scrollTop,code.scrollLeft],[510,77]);
});
test('source history follows the visible text across reflow and ignores a jump the reader scrolled away from',async()=>{
 for(const mode of ['same','narrower','font','wrap','manual','obscured']){
  const text='first\n第二行\nthird',h=filePanel([file('root/a.txt',text),file('root/b.txt','other')]),{get}=h;
  const scroll=get('body-scroll'),code=get('code-frame'),body=get('source');
  Object.assign(scroll,{clientHeight:200,scrollTop:510});
  code.clientWidth=500;
  await h.open('a.txt');
  body.firstChild={};
  body.markBounds={top:170,bottom:185};
  get('goto-line').value='3';get('goto-btn').handlers.click();
  const offsets=[];
  h.doc.createRange=()=>({
   selectNodeContents(){},setEnd(){},toString:()=>text.slice(0,6),
   setStart(node,at){assert.equal(node,body.firstChild);offsets.push(at);},
   getBoundingClientRect:()=>({top:850,height:15}),
  });
  if(mode==='manual'||mode==='obscured'){
   scroll.scrollTop=273; // The scroll event may still be queued when switching.
   body.contains=node=>node===body.firstChild;
   h.doc.caretRangeFromPoint=()=>({startContainer:mode==='manual'?body.firstChild:code,
    startOffset:6,getBoundingClientRect:()=>({top:8})});
  }
  await h.switchTo('b.txt');
  if(mode==='wrap')get('wrap-toggle').handlers.click();
  else if(mode==='font')get('font-inc').handlers.click();
  else if(mode!=='same')code.clientWidth=300;
  await get('back').handlers.click();
  if(mode==='same'||mode==='obscured'){
   assert.deepEqual(offsets,[],mode);
   assert.equal(scroll.scrollTop,mode==='same'?510:273,mode);
  }else{
   assert.deepEqual(offsets,[mode==='manual'?6:text.indexOf('third')],mode);
   assert.equal(scroll.scrollTop,850-(mode==='manual'?8:170),mode);
  }
 }
});
test('source history keeps a visible column across zoom, unwrapping and a narrower drawer',async()=>{
 for(const mode of ['zoom','unwrap','narrower','manual','deep','in view','top']){
  const text='a🧪b猫',h=filePanel([file('root/a.txt',text),file('root/b.txt','B')]),{get}=h;
  const scroll=get('body-scroll'),code=get('code-frame'),body=get('source');
  Object.assign(scroll,{clientHeight:200,scrollTop:0});
  Object.assign(code,{clientWidth:240,scrollLeft:0,clientLeft:0});
  await h.open('a.txt');
  if(mode!=='unwrap')get('wrap-toggle').handlers.click();
  if(mode==='zoom'||mode==='narrower')code.scrollLeft=90;
  body.firstChild={};
  body.markBounds={left:160,right:173,top:20,bottom:35};
  if(mode!=='top'){
   get('goto-line').value='1:2';
   get('goto-btn').handlers.click();
  }
  const measured=[];
  h.doc.createRange=()=>({
   selectNodeContents(){},toString:()=>text.slice(0,4),
   setStart(node,at){assert.equal(node,body.firstChild);this.start=at;},
   setEnd(node,end){if(this.start!==undefined)measured.push(text.slice(this.start,end));},
   getBoundingClientRect:()=>({left:mode==='in view'?80:440.25,width:13,top:20,height:15}),
  });
  const manual=mode==='manual'||mode==='deep';
  if(manual){
   code.scrollLeft=90; // The old jump's scroll event need not have arrived yet.
   body.contains=node=>node===body.firstChild;
   h.doc.caretRangeFromPoint=()=>({startContainer:body.firstChild,startOffset:4,
    getBoundingClientRect:()=>({left:mode==='deep'?-50:15,top:20})});
  }
  await h.switchTo('b.txt');
  if(mode==='unwrap')get('wrap-toggle').handlers.click();
  else if(mode==='narrower')code.clientWidth=120;
  else get('font-inc').handlers.click();
  await get('back').handlers.click();
  assert.deepEqual(measured,mode==='top'?[]:[manual?'猫':'🧪'],mode);
  const expected={zoom:280,unwrap:280,narrower:334,manual:425,deep:490,'in view':0,top:0};
  assert.deepEqual([scroll.scrollTop,code.scrollLeft],[0,expected[mode]],mode);
 }
});

test('rapid history moves use the requested position and a late reply never steals focus',async()=>{
 const b=file('root/b.txt','B'),h=filePanel([file('root/a.txt','A'),b,file('root/c.txt','C')]),{get}=h;
 await h.open('a.txt');await h.switchTo('b.txt');await h.switchTo('c.txt');
 const slow=delayedRead('root/b.txt');b.arrayBuffer=slow.file.arrayBuffer;
 get('back').focus();
 const first=get('back').handlers.click(),second=get('back').handlers.click();
 h.assertPath('a.txt');assert.equal(get('back').disabled,true);
 const elsewhere=h.el('#other-control');elsewhere.focus();
 slow.finish();await Promise.all([first,second]);
 h.assertPath('a.txt');assert.equal(h.activeElement(),elsewhere);
 assert.equal(get('forward').disabled,false);
 await get('forward').handlers.click();h.assertPath('b.txt');
 await get('forward').handlers.click();h.assertPath('c.txt');assert.equal(get('forward').disabled,true);
});
test('quick-switch errors stay visible with a working way back and no previous bytes',async()=>{
 const h=filePanel([file('root/a.txt','A'),{...file('root/b.txt','B'),size:262145}]),{get}=h;
 await h.open('a.txt');get('quick-switch').focus();await h.switchTo('b.txt');
 assert.equal(h.el('#file-preview').hidden,false);h.assertPath('b.txt');
 assert.match(get('inline-error').textContent,/256 KiB/);assert.equal(get('source').textContent,'');
 assert.equal(get('back').disabled,false);
 await get('back').handlers.click();h.assertPath('a.txt');
 assert.equal(get('source').textContent,'A');assert.equal(get('inline-error').hidden,true);
});
test('a queued confirmation rechecks terminal provenance before reading and before display',async()=>{
 for(const when of ['before','queued','reading']){
  const a=delayedRead('root/a.txt'),b=delayedRead('root/b.txt');
  const h=filePanel([a.file,b.file]),{get}=h;
  const pending=when!=='reading'?h.open('a.txt'):null;
  let valid=true;
  assert.equal(h.api.offerCompletedReference('"b.txt"',2,{current:()=>valid}),true);
  h.assertPath('b.txt');assert.equal(b.reads(),0);
  if(when==='before'){
   valid=false;
   Object.defineProperty(b.file,'size',{get(){assert.fail('stale confirmation inspected a file');}});
  }
  const confirmed=get('confirm-local').handlers.click();
  if(!valid)assert.equal(h.el('#file-preview').hidden,true,'stale confirmations cannot join the queue');
  valid=when==='before';
  a.finish();b.finish();await Promise.all([pending,confirmed]);
  assert.equal(b.reads(),when==='reading'?1:0);
  assert.equal(h.el('#file-preview').hidden,true);assert.equal(get('source').textContent,'');
  assert.match(get('notice').textContent,/Command output changed/);
 }
});
test('an obscured manual preview button yields focus once, before a slow read completes',async()=>{
 const a=delayedRead('root/a.txt'),h=filePanel([a.file]),{get}=h;
 h.doc.elementFromPoint=()=>get('source');
 get('show').focus();const opening=h.open('a.txt');
 assert.equal(h.activeElement(),get('source'));
 const elsewhere=h.el('#other-control');elsewhere.focus();
 a.finish();await opening;
 assert.equal(h.activeElement(),elsewhere);
});
test('starting a shell does not scroll a hidden image preview',()=>{
 const h=panelHarness(), viewport=h.el('#preview-raster-viewport');
 viewport.hidden=true;
 for(const axis of ['scrollTop','scrollLeft']){
  Object.defineProperty(viewport,axis,{set(){assert.fail('unexpected hidden viewport scroll');}});
 }
 h.api.dismiss();
 assert.equal(h.el('#file-preview').hidden,true);
});
test('a verified editor request carries the original raw byte digest and the selected local origin',async()=>{
 const opened=[];let isLocal=true;
 const h=panelHarness({openInVim:(...args)=>{opened.push(args);return true;},isLocalTerminal:()=>isLocal});
 const raw=new Uint8Array([0xef,0xbb,0xbf,65,13,10]);
 h.setFrame({...frame('src/App.tsx:2:1'),session:'pty-demo',epoch:1});
 h.el('#preview-folder').files=[{webkitRelativePath:'root/src/App.tsx',size:raw.length,arrayBuffer:async()=>raw.buffer}];
 h.el('#preview-folder').handlers.change();h.click();await h.el('#preview-confirm-local').handlers.click();
 const edit=h.el('#preview-vim9');
 assert.equal(opened.length,0);isLocal=false;await edit.handlers.click();assert.equal(opened.length,0);
 isLocal=true;await edit.handlers.click();assert.equal(opened.length,1);
 assert.equal(h.el('#file-preview').hidden,true);
 const expected=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',raw)),b=>b.toString(16).padStart(2,'0')).join('');
 assert.deepEqual(opened[0],[{source:'local_snapshot',directory:'root',path:'src/App.tsx',version:{bytes:6,sha256:expected}},2,1]);
 h.api.dismiss();await edit.handlers.click();assert.equal(opened.length,1);
});
test('launching the native editor parks keyboard focus on the visible preview',async()=>{
 for(const formatted of [false,true]){
  let cancel,show;
  const chooser=new Promise(resolve=>{cancel=resolve;});
  const chooserOpened=new Promise(resolve=>{show=resolve;});
  const h=panelHarness({openInVim:()=>{show();return chooser;}});
  h.el('#preview-folder').files=[file('root/README.md','# Heading')];
  h.el('#preview-folder').handlers.change();
  h.el('#preview-files').value='README.md';
  await h.el('#preview-show').handlers.click();
  const toggle=h.el('#preview-markdown-toggle'),edit=h.el('#preview-vim9');
  toggle.setAttribute=(name,value)=>{toggle[name]=value;};
  if(formatted)toggle.handlers.click();
  edit.focus();
  const opening=edit.handlers.click();
  assert.equal(h.activeElement(),formatted?toggle:h.el('#preview-source'));
  assert.equal(edit.disabled,true);
  await chooserOpened;
  const terminal=h.el('#ime-input');
  terminal.focus();
  cancel(false);
  await opening;
  assert.equal(h.el('#file-preview').hidden,false);
  assert.equal(h.activeElement(),terminal);
  assert.equal(edit.disabled,false);
 }
});
test('actual panel controller requires explicit local confirmation after Ctrl-left-click',async()=>{
 let reads=0;const h=panelHarness(),f=file('root/src/App.tsx','<script>not executed</script>');f.arrayBuffer=async()=>{reads++;return bytes('<script>not executed</script>');};
 h.el('#preview-folder').files=[f];h.el('#preview-folder').handlers.change();h.click();
 assert.equal(reads,0);assert.equal(h.el('#file-preview').hidden,false);assert.equal(h.el('#preview-title').textContent,'src/App.tsx');assert.equal(h.el('#preview-confirm-local').focused,true);
 await h.el('#preview-confirm-local').handlers.click();assert.equal(reads,1);assert.equal(h.el('#preview-source').textContent,'<script>not executed</script>');
 h.api.dismiss();assert.equal(h.el('#file-preview').hidden,true);assert.equal(h.el('#preview-source').textContent,'');
});
test('plain local terminal click does not open preview; Ctrl-click requires explicit confirmation',async()=>{
 const h=panelHarness();let reads=0;
 const pointer={clientX:30,clientY:10};
 assert.equal(h.api.terminalReferenceAt(pointer),null);
 h.el('#preview-folder').files=[{...file('root/src/App.tsx','one'),arrayBuffer:async()=>{reads++;return bytes('one');}}];
 h.el('#preview-folder').handlers.change();
 assert.equal(h.api.terminalReferenceAt(pointer)?.path,'src/App.tsx');
 h.click({ctrlKey:false});
 assert.equal(h.el('#file-preview').hidden,true,'plain single-click must not accidentally open preview');
 h.pointer('click',{ctrlKey:true});
 assert.equal(h.el('#file-preview').hidden,true,'an orphan click cannot open a local preview');
 h.click({isTrusted:false});
 assert.equal(h.el('#file-preview').hidden,true,'an untrusted pointer sequence cannot open a local preview');
 assert.equal(reads,0);
 h.click();
 assert.equal(h.el('#preview-title').textContent,'src/App.tsx');
 assert.equal(h.el('#preview-confirm-local').focused,true);
 assert.equal(reads,0);
 await h.el('#preview-confirm-local').handlers.click();
 assert.equal(reads,1);assert.equal(h.el('#preview-source').textContent,'one');
});
test('Ctrl-hover shows pointer affordance and title hint only while Ctrl is held over a previewable path',()=>{
 const classes=new Set(),attrs=new Map(),docClasses=new Set();
 const h=panelHarness();
 const canvas=h.el('canvas');
 canvas.classList={add:c=>classes.add(c),remove:c=>classes.delete(c)};
 canvas.dataset={};
 canvas.getAttribute=k=>attrs.get(k)??null;
 canvas.setAttribute=(k,v)=>attrs.set(k,v);
 canvas.removeAttribute=k=>attrs.delete(k);
 h.el('#preview-folder').files=[file('root/src/App.tsx','source')];
 h.el('#preview-folder').handlers.change();
 canvas.handlers.pointermove({clientX:30,clientY:10,ctrlKey:false});
 assert.equal(classes.has('preview-ctrl-link'),false,'plain hover must not show link cursor');
 assert.equal(attrs.has('title'),false);
 canvas.handlers.pointermove({clientX:30,clientY:10,ctrlKey:true});
 assert.equal(classes.has('preview-ctrl-link'),true);
 assert.equal(attrs.get('title'),'Ctrl+Click to preview src/App.tsx');
 h.documentEvent('keyup',{key:'Control',ctrlKey:false});
 assert.equal(classes.has('preview-ctrl-link'),false,'releasing Ctrl clears hover hint');
 assert.equal(attrs.has('title'),false);
});
test('a peer file gesture requires Ctrl-click and keeps the exact frame and selected folder until activation',async()=>{
 const peer={handlers:{},addEventListener(name,handler){this.handlers[name]=handler;}};
 const parked={...frame('src/App.tsx'),session:'peer',epoch:2,screen:'primary',revision:'7',layout:'3'};
 let owner='first',session='pty-demo',displayed=parked,intent=null,reads=0;
 const h=panelHarness({getOwner:()=>owner,getSession:()=>session,inactiveSurface:{canvas:peer,
  hit:()=>({owner,frame:displayed,target:'peer-attachment',layout:5,row:0,col:2}),
  activate:selection=>{intent=selection;}}});
 const fixture={...file('root/src/App.tsx','one'),arrayBuffer:async()=>{reads++;return bytes('one');}};
 const select=()=>{h.el('#preview-folder').files=[fixture];h.el('#preview-folder').handlers.change();};
 function gesture(phase,extra={}){
  const event={button:0,ctrlKey:true,isTrusted:true,isPrimary:true,pointerType:'mouse',pointerId:1,detail:1,
   currentTarget:peer,clientX:30,clientY:10,preventDefault(){this.defaultPrevented=true;},...extra};
  peer.handlers[phase](event);
  return event.defaultPrevented;
 }
 const click=(extra={})=>{
  owner='first';session='pty-demo';h.setEpoch(1);displayed=parked;intent=null;
  gesture('pointerdown',extra);gesture('pointerup',extra);
  return gesture('click',extra);
 };
 const activate=frame=>{
  owner='next';session='peer';h.setEpoch(2);
  return h.api.offerObservedReference(intent,frame);
 };
 select();
 assert.equal(click({ctrlKey:false}),undefined,'plain click on peer pane must not arm preview');
 assert.equal(intent,null);
 gesture('pointerdown');gesture('pointermove',{clientX:35});gesture('pointerup');gesture('click');
 assert.equal(intent,null,'a drag cannot offer a file');
 gesture('pointerdown');displayed={...parked,revision:'8'};gesture('pointerup');gesture('click');
 assert.equal(intent,null,'a different painted frame cannot inherit the click');
 assert.equal(click(),true);assert.equal(activate({...parked,revision:'8'}),false,'activation advanced the frame');
 assert.equal(click(),true);
 const changed={...parked,rows:parked.rows.map(row=>row.map((cell,i)=>i===0?{...cell,style:256}:cell))};
 assert.equal(activate(changed),false,'the newly active grid must still display the original path');
 assert.equal(click(),true);select();assert.equal(activate(parked),false,'reselecting the same name invalidates the older folder');
 assert.equal(click(),true);h.documentEvent('keydown',{key:'Escape'});assert.equal(activate(parked),false);
 assert.equal(click(),true);assert.equal(reads,0);assert.equal(h.el('#file-preview').hidden,true);
 assert.equal(activate({...parked}),true);
 assert.equal(h.el('#preview-title').textContent,'src/App.tsx');
 assert.equal(h.el('#preview-confirm-local').focused,true);assert.equal(reads,0);
 await h.el('#preview-confirm-local').handlers.click();assert.equal(reads,1);
});
test('panel rejects wrong clicks and stale session confirmation without reading',async()=>{
 let reads=0;const h=panelHarness();h.el('#preview-folder').files=[{webkitRelativePath:'root/src/App.tsx',size:1,arrayBuffer:async()=>{reads++;return bytes('x');}}];h.el('#preview-folder').handlers.change();
 for(const extra of [{button:1},{ctrlKey:false},{altKey:true},{shiftKey:true},{metaKey:true},{defaultPrevented:true},{clientX:-1}]){h.click(extra);assert.equal(h.el('#file-preview').hidden,true);}
 h.click();h.setEpoch(2);await h.el('#preview-confirm-local').handlers.click();assert.equal(reads,0);assert.equal(h.el('#file-preview').hidden,true);
});
test('valid read keeps confirmation panel visible while loading and clear cancels late result',async()=>{
 let resolve;const waiting=new Promise(r=>resolve=r),h=panelHarness();
 h.el('#preview-folder').files=[{webkitRelativePath:'root/src/App.tsx',size:1,arrayBuffer:()=>waiting}];h.el('#preview-folder').handlers.change();h.click();
 const pending=h.el('#preview-confirm-local').handlers.click();assert.equal(h.el('#file-preview').hidden,false);assert.match(h.el('#preview-source').textContent,/Loading/);
 h.el('#preview-clear').handlers.click();resolve(bytes('x'));await pending;
 assert.equal(h.el('#file-preview').hidden,true);assert.equal(h.el('#preview-source').textContent,'');
});
test('repeated confirmation does not discard the admitted read or remain loading',async()=>{
 let resolve,reads=0;const waiting=new Promise(r=>resolve=r),h=setup();
 h.select([{webkitRelativePath:'root/x.md',size:1,arrayBuffer:()=>{reads++;return waiting;}}]);
 const first=h.show('x.md');await h.show('x.md');resolve(bytes('x'));await first;
 assert.equal(reads,1);assert.equal(h.shown.at(-1).text,'x');
});
test('large folder fails before enumeration and clears previous authority',async()=>{
 const h=setup();h.select([file('root/old.md','old')]);
 const huge={length:2049,[Symbol.iterator](){assert.fail('must not enumerate oversized selection');}};
 assert.deepEqual(h.select(huge),[]);assert.match(h.errors.at(-1),/Select one source file/);
 await h.show('old.md');assert.equal(h.shown.at(-1),null);
});
test('single-file snapshots avoid directory enumeration and retain bounded reads',async()=>{
 const h=setup();let reads=0;
 assert.deepEqual(h.selectFile({name:'App.tsx',size:3,arrayBuffer:async()=>{reads++;return bytes('src');}}),['App.tsx']);
 assert.equal(reads,0);await h.show('App.tsx');assert.equal(h.shown.at(-1).text,'src');
 for(const name of ['../x.md','src/x.md','/x.md','x\u202e.md']){
  assert.deepEqual(h.selectFile({name,size:1}),[]);await h.show('App.tsx');assert.equal(h.shown.at(-1),null);
 }
 h.selectFile({name:'big.md',size:262145,arrayBuffer(){assert.fail('oversize read');}});
 await h.show('big.md');assert.match(h.errors.at(-1),/256 KiB/);
});
test('actual panel preserves folder rejection and offers manual-only single file',async()=>{
 const h=panelHarness();
 h.el('#preview-folder').files={length:2049};h.el('#preview-folder').handlers.change();
 assert.match(h.el('#preview-notice').textContent,/2048-file/);
 let reads=0;
 h.el('#preview-single').files=[{name:'src.md',size:3,arrayBuffer:async()=>{reads++;return bytes('src');}}];
 h.el('#preview-single').handlers.change();
 h.setFrame({...frame('src.md'),session:'pty-demo',epoch:1});h.click();
 assert.equal(h.el('#file-preview').hidden,true);assert.equal(reads,0);
 h.el('#preview-files').value='src.md';await h.el('#preview-show').handlers.click();
 assert.equal(reads,1);assert.equal(h.el('#preview-source').textContent,'src');
 h.el('#preview-clear').handlers.click();assert.equal(h.el('#preview-single').value,'');
});
test('switching from pending directory read to single file invalidates late content',async()=>{
 let finish;const h=setup(),pending=new Promise(r=>finish=r);
 h.select([{webkitRelativePath:'root/old.md',size:3,arrayBuffer:()=>pending}]);
 const old=h.show('old.md');h.selectFile({name:'new.md',size:3,arrayBuffer:async()=>bytes('new')});
 finish(bytes('old'));await old;assert.equal(h.shown.at(-1),null);
 await h.show('new.md');assert.equal(h.shown.at(-1).text,'new');
});

test('location suffixes select only the explicitly authorized exact file',()=>{
 for(const token of ['src/App.tsx:12','./src/App.tsx:12:3','src/App.tsx:4294967295:4294967295']){
  const f=frame('see '+token+' next');
  for(let col=4;col<4+token.length;col++)assert.equal(selectedPathAtCell(f,0,col,['src/App.tsx']),'src/App.tsx',token+' cell '+col);
  assert.equal(selectedPathAtCell(f,0,4,[]),null);
 }
});
test('malformed and remote location references never partially resolve',()=>{
 for(const suffix of [':0',':01',':-1',':+1',':1:0',':1:02',':1:',':1:bad',':1:2:3',':4294967296',':1:4294967296',':99999999999999999999999',':12x',':12/path']){
  const token='src/App.tsx'+suffix;
  assert.equal(selectedPathAtCell(frame(token),0,5,['src/App.tsx']),null,token);
 }
 for(const token of ['/src/App.tsx:12','ssh://host/src/App.tsx:12','file:///src/App.tsx:12','prefixsrc/App.tsx:12'])
  assert.equal(selectedPathAtCell(frame(token),0,token.indexOf('App'),['src/App.tsx']),null,token);
});
test('panel location click still requires local confirmation and honors epoch',async()=>{
 const h=panelHarness();let reads=0;
 const f=file('root/src/App.tsx','source');f.arrayBuffer=async()=>{reads++;return bytes('source');};
 h.el('#preview-folder').files=[f];h.el('#preview-folder').handlers.change();
 h.setFrame({...frame('src/App.tsx:12:3'),session:'pty-demo',epoch:1});
 h.click({clientX:112});assert.equal(h.el('#preview-title').textContent,'src/App.tsx');assert.equal(reads,0);
 h.setEpoch(2);await h.el('#preview-confirm-local').handlers.click();assert.equal(reads,0);
 h.setEpoch(1);h.click({clientX:112});await h.el('#preview-confirm-local').handlers.click();assert.equal(reads,1);
});
test('sentence punctuation resolves complete authorized candidates conservatively',()=>{
 for(const token of ['README.md,','README.md.','README.md:12,','README.md:12:3。','README.md！？','README.md；','README.md，']){
  const f=frame('see '+token+' then');
  assert.equal(selectedPathAtCell(f,0,5,['README.md']),'README.md',token);
 }
 for(const text of ['「README.md」。','“README.md:12”，','《README.md》']){
  assert.equal(selectedPathAtCell(frame(text),0,2,['README.md']),'README.md',text);
 }
});
test('punctuation is not a license for partial token or URI matching',()=>{
 for(const text of ['README.md.js','README.md,backup','README.md，备份','README.md../secret','README.md:12,backup','https://host/README.md,','file:///README.md.','xREADME.md,']){
  assert.equal(selectedPathAtCell(frame(text),0,text.indexOf('README')+2,['README.md']),null,text);
 }
});
test('literal punctuation names remain exact and competing candidates fail closed',()=>{
 for(const name of ['README.md,','README.md.','README.md，']){
  const f=frame(name);
  assert.equal(selectedPathAtCell(f,0,2,[name]),name);
  assert.equal(selectedPathAtCell(f,0,2,['README.md',name]),null);
  assert.equal(selectedPathAtCell(f,0,name.length-1,['README.md',name]),null);
  assert.equal(selectedPathAtCell(f,0,name.length-1,['README.md']),null);
 }
 assert.equal(selectedPathAtCell(frame('a,b.md'),0,2,['a,b.md']),'a,b.md');
});

test('panel punctuation candidate requires confirmation and rejects ambiguous authorized names',async()=>{
 const h=panelHarness();let reads=0;
 const f=file('root/README.md','source');f.arrayBuffer=async()=>{reads++;return bytes('source');};
 h.el('#preview-folder').files=[f];h.el('#preview-folder').handlers.change();
 h.setFrame({...frame('README.md:12,'),session:'pty-demo',epoch:1});
 h.click({clientX:20});assert.equal(h.el('#preview-title').textContent,'README.md');assert.equal(reads,0);
 h.setEpoch(2);await h.el('#preview-confirm-local').handlers.click();assert.equal(reads,0);
 h.setEpoch(1);h.click({clientX:20});await h.el('#preview-confirm-local').handlers.click();assert.equal(reads,1);
 h.el('#preview-folder').files=[f,file('root/README.md,','literal')];h.el('#preview-folder').handlers.change();
 h.setFrame({...frame('README.md,'),session:'pty-demo',epoch:1});
 h.click({clientX:20});assert.equal(h.el('#file-preview').hidden,true);assert.equal(reads,1);
});

test('wide punctuation continuation does not become a prose filename hit',()=>{
 const f={cols:11,rows:[ [...'README.md'].map(text=>({text,width:1})).concat([{text:'。',width:2},{text:'',width:0}]) ]};
 assert.equal(selectedPathAtCell(f,0,2,['README.md']),'README.md');
 for(const col of [9,10]){
  assert.equal(selectedPathAtCell(f,0,col,['README.md']),null);
  assert.equal(selectedPathAtCell(f,0,col,['README.md','README.md。']),null);
 }
});
test('repeated stale terminal confirmations never become manual file authorization',async()=>{
 const h=panelHarness();let reads=0;
 const f=file('root/src/App.tsx','source');f.arrayBuffer=async()=>{reads++;return bytes('source');};
 h.el('#preview-folder').files=[f];h.el('#preview-folder').handlers.change();h.click();h.setEpoch(2);
 for(let i=0;i<3;i++){await h.el('#preview-confirm-local').handlers.click();await h.el('#preview-show').handlers.click();}
 assert.equal(reads,0);
 // Only an explicit manual selection change clears terminal provenance.
 h.el('#preview-files').handlers.change();await h.el('#preview-show').handlers.click();
 assert.equal(reads,1);
});
test('authorized literal numeric suffix wins over location without read fallback',async()=>{
 assert.equal(localSnapshotPath('root/a.md:12:3'),'root/a.md:12:3');
 for(const p of ['C:/a.md','ssh://host/a.md','root:a/a.md','root/a.md:evil'])assert.equal(localSnapshotPath(p),null);
 for(const token of ['a.md:12','./a.md:12','a.md:12,']){
  assert.equal(selectedPathAtCell(frame(token),0,2,['a.md','a.md:12']),'a.md:12');
  assert.equal(selectedPathAtCell(frame(token),0,2,['a.md']),'a.md');
 }
 const h=setup();let fallback=0;
 h.select([file('root/a.md:12','literal'),{...file('root/a.md','base'),arrayBuffer:async()=>{fallback++;return bytes('base');}}]);
 await h.show('a.md:12');assert.equal(h.shown.at(-1).text,'literal');assert.equal(fallback,0);
 h.select([{...file('root/a.md:12',''),arrayBuffer:async()=>{throw new Error('NotReadableError');}},{...file('root/a.md','base'),arrayBuffer:async()=>{fallback++;return bytes('base');}}]);
 await h.show('a.md:12');assert.equal(h.shown.at(-1),null);assert.equal(fallback,0);assert.match(h.errors.at(-1),/NotReadable/);
});
test('unreadable snapshot names still prevent fallback to a different source reference',async()=>{
 const h=setup();let bodyReads=0;
 const neverRead=async()=>{bodyReads++;throw new Error('unexpected body read');};
 const base={...file('root/a.md','base'),arrayBuffer:neverRead};
 const huge={...file('root/a.md:12',''),size:256*1024+1,arrayBuffer:neverRead};
 const comma={...file('root/README.md,','literal punctuation'),arrayBuffer:neverRead};
 const readme={...file('root/README.md','sibling'),arrayBuffer:neverRead};
 const exact={...file('root/目录%20/原文%25.tsx','source'),arrayBuffer:neverRead};
 const available=h.select([base,huge,comma,readme,exact]);
 assert.ok(!available.includes('README.md,'));
 assert.ok(h.authorizedPaths().includes('README.md,'));
 assert.equal(selectedReferenceAtCell(frame('README.md,'),0,2,h.authorizedPaths()),null);
 assert.deepEqual(selectedReferenceAtCell(frame('a.md:12'),0,2,h.authorizedPaths()),
  {path:'a.md:12',line:null,column:null});
 await h.show('a.md:12');assert.equal(h.shown.at(-1),null);assert.match(h.errors.at(-1),/256 KiB/);
 assert.deepEqual(selectedReferenceAtCell(frame('a.md:8'),0,2,h.authorizedPaths()),
  {path:'a.md',line:8,column:null});
 assert.deepEqual(selectedReferenceAtCell(frame('目录%20/原文%25.tsx:8'),0,2,h.authorizedPaths()),
  {path:'目录%20/原文%25.tsx',line:8,column:null});
 assert.equal(bodyReads,0);
});
test('real Linux numeric-colon files remain distinct and missing literal never reads sibling',async()=>{
 const fs=await import('node:fs/promises'),os=await import('node:os'),path=await import('node:path');
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'aether-literal-'));
 try{
  await fs.writeFile(path.join(dir,'a.md'),'base');await fs.writeFile(path.join(dir,'a.md:12'),'literal');
  const wrap=async name=>({webkitRelativePath:'root/'+name,size:(await fs.stat(path.join(dir,name))).size,arrayBuffer:async()=>{const b=await fs.readFile(path.join(dir,name));return Uint8Array.from(b).buffer;}});
  const h=setup();h.select([await wrap('a.md'),await wrap('a.md:12')]);
  await h.show('a.md:12');assert.equal(h.shown.at(-1).text,'literal');
  await fs.unlink(path.join(dir,'a.md:12'));await h.show('a.md:12');
  assert.equal(h.shown.at(-1),null);assert.match(h.errors.at(-1),/ENOENT/);
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});
test('panel confirms literal filename, preserves epoch and never reads location sibling',async()=>{
 const h=panelHarness();let literal=0,base=0;
 const a=file('root/a.md:12','literal'),b=file('root/a.md','base');
 a.arrayBuffer=async()=>{literal++;return bytes('literal');};b.arrayBuffer=async()=>{base++;return bytes('base');};
 h.el('#preview-folder').files=[a,b];h.el('#preview-folder').handlers.change();
 h.setFrame({...frame('a.md:12'),session:'pty-demo',epoch:1});h.click({clientX:20});
 assert.equal(h.el('#preview-title').textContent,'a.md:12');assert.equal(literal,0);assert.equal(base,0);
 h.setEpoch(2);await h.el('#preview-confirm-local').handlers.click();assert.equal(literal,0);
 h.setEpoch(1);h.click({clientX:20});await h.el('#preview-confirm-local').handlers.click();
 assert.equal(literal,1);assert.equal(base,0);
});

test('drive-relative prefixes are rejected before numeric filename suffix parsing',()=>{
 for(const value of ['C:12','c:0','D:12:3','Z:/file.md','C:12/file.md'])assert.equal(localSnapshotPath(value),null,value);
 assert.equal(localSnapshotPath('root/a.md:12'),'root/a.md:12');
 assert.equal(localSnapshotPath('root/C:12'),'root/C:12');
});
test('plain preview Escape returns to the originating terminal only after key release',()=>{
 let restored=0;
 const h=panelHarness({restoreTerminalFocus:()=>{restored++;h.el('#ime-input').focus();return true;}});
 h.el('#preview-folder').files=[file('root/src/App.tsx','text')];h.el('#preview-folder').handlers.change();h.click();
 const panel=h.el('#file-preview');
 assert.equal(typeof panel.handlers.keydown,'function');
 for(const extra of [{isComposing:true},{keyCode:229},{ctrlKey:true},{altKey:true},{shiftKey:true},{metaKey:true},{defaultPrevented:true}]){
  panel.handlers.keydown({key:'Escape',...extra,preventDefault(){assert.fail('must not consume');},stopPropagation(){assert.fail('must not consume');}});
  assert.equal(panel.hidden,false);
 }
 h.el('canvas').focus();
 panel.handlers.keydown({key:'Escape',preventDefault(){assert.fail('terminal-focused Escape must remain terminal-owned');},stopPropagation(){assert.fail('outside focus');}});
 assert.equal(panel.hidden,false);
 h.el('#preview-confirm-local').focus();
 let stopped=false;
 panel.handlers.keydown({key:'Escape',isTrusted:true,preventDefault(){},stopPropagation(){stopped=true;}});
 assert.equal(panel.hidden,true);assert.equal(stopped,true);assert.equal(h.el('#preview-show').focused,true);assert.equal(h.el('#preview-notice').textContent,'Preview closed. No terminal input sent.');
 let repeats=0;
 h.documentEvent('keydown',{key:'Escape',isTrusted:true,repeat:true,preventDefault(){repeats++;},stopPropagation(){}});
 assert.equal(repeats,1);
 assert.equal(h.activeElement(),h.el('#preview-show'));
 assert.equal(restored,0);
 h.documentEvent('keyup',{key:'Escape',isTrusted:false,stopPropagation(){assert.fail('synthetic release must not affect focus');}});
 assert.equal(restored,0);
 h.documentEvent('keyup',{key:'Escape',isTrusted:true,stopPropagation(){}});
 assert.equal(restored,1);assert.equal(h.activeElement(),h.el('#ime-input'));
 h.documentEvent('keyup',{key:'Escape',isTrusted:true,stopPropagation(){assert.fail('release already handled');}});
 h.click();h.el('#preview-close').handlers.click();assert.equal(h.el('#ime-input').focused,true);
 h.click();h.setEpoch(2);h.el('#preview-close').handlers.click();
 assert.equal(restored,2);assert.equal(h.el('#preview-show').focused,true);
});

test('preview Escape leaves focus alone after another interaction or attachment change',()=>{
 for(const change of [h=>h.setEpoch(2),h=>h.el('#other-control').focus(),
  h=>h.documentEvent('pointerdown',{}),h=>h.documentEvent('keydown',{key:'Tab',isTrusted:true})]){
  const h=panelHarness({restoreTerminalFocus:()=>assert.fail('stale Escape release must not move focus')});
  h.el('#preview-folder').files=[file('root/src/App.tsx','text')];h.el('#preview-folder').handlers.change();h.click();
  h.el('#file-preview').handlers.keydown({key:'Escape',isTrusted:true,preventDefault(){},stopPropagation(){}});
  change(h);const focused=h.activeElement();
  h.documentEvent('keyup',{key:'Escape',isTrusted:true,stopPropagation(){assert.fail('unowned key release was consumed');}});
  assert.equal(h.activeElement(),focused);
 }
});
test('Escape invalidates pending preview and late text cannot reopen sidebar',async()=>{
 const h=panelHarness();let finish;const pending=new Promise(r=>finish=r);
 const f=file('root/src/App.tsx','text');f.arrayBuffer=()=>pending;
 h.el('#preview-folder').files=[f];h.el('#preview-folder').handlers.change();h.click();
 const reading=h.el('#preview-confirm-local').handlers.click();
 h.el('#file-preview').handlers.keydown({key:'Escape',preventDefault(){},stopPropagation(){}});
 finish(bytes('text'));await reading;
 assert.equal(h.el('#file-preview').hidden,true);assert.equal(h.el('#preview-source').textContent,'');
});

test('remote/local confirmation is pending-only and repeat cannot reread an admitted file',async()=>{
 const h=panelHarness();let reads=0,finish;
 const waiting=new Promise(resolve=>finish=resolve);
 const f=file('root/src/App.tsx','owned');f.arrayBuffer=()=>{reads++;return waiting;};
 h.el('#preview-folder').files=[f];h.el('#preview-folder').handlers.change();
 assert.equal(h.el('#preview-confirmation').hidden,true);
 await h.el('#preview-confirm-local').handlers.click();assert.equal(reads,0);
 h.click();assert.equal(h.el('#preview-confirmation').hidden,false);
 const first=h.el('#preview-confirm-local').handlers.click();
 assert.equal(reads,1);assert.equal(h.el('#preview-confirmation').hidden,true);
 assert.equal(h.el('#preview-source').focused,true);
 await h.el('#preview-confirm-local').handlers.click();
 finish(bytes('owned'));await first;
 await h.el('#preview-confirm-local').handlers.click();
 assert.equal(reads,1);assert.equal(h.el('#preview-source').textContent,'owned');
 assert.equal(h.el('#preview-confirmation').hidden,true);
});

test('manual preview does not offer terminal-origin confirmation',async()=>{
 const h=panelHarness();let reads=0;
 const f=file('root/src/App.tsx','owned');f.arrayBuffer=async()=>{reads++;return bytes('owned');};
 h.el('#preview-folder').files=[f];h.el('#preview-folder').handlers.change();
 h.el('#preview-files').value='src/App.tsx';h.el('#preview-show').focus();
 await h.el('#preview-show').handlers.click();
 assert.equal(h.el('#file-preview').hidden,false);
 assert.equal(h.el('#preview-confirmation').hidden,true);
 assert.equal(h.el('#preview-source').focused,undefined);
 await h.el('#preview-confirm-local').handlers.click();assert.equal(reads,1);
});

test('failed read returns focus to the preview button after confirmation',async()=>{
 const h=panelHarness(),f=file('root/src/App.tsx','owned');
 f.arrayBuffer=async()=>{throw Error('Owned fixture read failed.');};
 h.el('#preview-folder').files=[f];h.el('#preview-folder').handlers.change();h.click();
 await h.el('#preview-confirm-local').handlers.click();
 assert.equal(h.el('#file-preview').hidden,true);assert.equal(h.el('#preview-confirmation').hidden,true);
 assert.equal(h.el('#preview-show').focused,true);assert.equal(h.el('canvas').focused,undefined);
 assert.equal(h.el('#preview-notice').textContent,'Owned fixture read failed.');
});

test('confirmed terminal source opens at its referenced line and Find advances from there',async()=>{
 const h=panelHarness(),body=h.el('#preview-source'),query=h.el('#preview-source-query');
 h.setFrame({...frame('src/App.tsx:2:3'),session:'pty-demo',epoch:1});
 const source='word above\r\n你 word here\r\nword below';
 h.el('#preview-folder').files=[file('root/src/App.tsx', source)];
 h.el('#preview-folder').handlers.change();h.click();
 assert.equal(body.textContent,'');
 await h.el('#preview-confirm-local').handlers.click();
 assert.equal(body.children[1].textContent,'你 word here');
 assert.equal(h.el('#preview-source-find-status').textContent,'Referenced line 2');
 query.value='word';query.handlers.input();
 assert.equal(h.el('#preview-source-next').disabled,false);
 h.el('#preview-source-next').handlers.click();
 assert.equal(body.children[1].textContent,'word');
 assert.equal(body.children[0],'word above\n你 ');
 assert.equal(h.el('#preview-source-find-status').textContent,'Match 2 of 3');
 query.value='';query.handlers.input();
 assert.equal(body.children[1].textContent,'你 word here');
 h.el('#preview-single').files=[{name:'App.tsx',size:3,arrayBuffer:async()=>bytes('new')}];
 h.el('#preview-single').handlers.change();
 h.el('#preview-files').value='App.tsx';
 await h.el('#preview-show').handlers.click();
 assert.equal(h.el('#preview-source-find-status').textContent,'');
 query.value='new';query.handlers.input();
 assert.equal(h.el('#preview-source-find-status').textContent,'1 match');
});


test('source navigation reuses syntax nodes and activates every fragment of a multi-token hit',async()=>{
 const {el,api}=panelHarness(),body=el('#preview-source'),query=el('#preview-source-query');
 const underlay=el('#preview-source-highlight'),single=el('#preview-single');
 body.classList={add(){},remove(){}};
 async function show(name,text){
  single.files=[{name,size:bytes(text).byteLength,arrayBuffer:async()=>bytes(text)}];
  single.handlers.change();
  el('#preview-files').value=name;
  await el('#preview-show').handlers.click();
 }
 const active=()=>underlay.children.filter(node=>node.className==='preview-hit preview-hit-active');
 await show('App.tsx','const item = 1;\nconst item = 2;');
 query.focus();
 query.value='const item';query.handlers.input();
 const nodes=underlay.children,hits=nodes.filter(node=>node.className==='preview-hit');
 assert.deepEqual(hits.map(node=>node.textContent),['const',' item','const',' item']);
 const f3=shiftKey=>el('#file-preview').handlers.keydown({key:'F3',shiftKey,preventDefault(){},stopPropagation(){}});
 f3(false);
 assert.equal(underlay.children,nodes);
 assert.deepEqual(active(),hits.slice(0,2));
 f3(true);
 assert.equal(underlay.children,nodes);
 assert.deepEqual(active(),hits.slice(2));
 assert.equal(body.children[0],'const item = 1;\n');
 el('#preview-goto-line').value='1';el('#preview-goto-btn').handlers.click();
 assert.deepEqual(active(),[]);
 assert.equal(underlay.children,nodes);
 query.value='item';query.handlers.input();
 assert.notEqual(underlay.children,nodes);
 el('#preview-source-next').handlers.click();
 assert.deepEqual(active().map(node=>node.textContent),['item']);
 assert.ok(hits.every(node=>node.className==='preview-hit'));
 await show('file.txt','new text');
 assert.deepEqual(underlay.children,[]);
 query.value='new';query.handlers.input();
 el('#preview-source-prev').handlers.click();
 assert.deepEqual(active().map(node=>node.textContent),['new']);
 api.dismiss();
 assert.deepEqual(underlay.children,[]);
});

test('source Find rounds fractional clipping outward and scrolls only the sidebar',async()=>{
 const h=panelHarness(),panel=h.el('#file-preview'),body=h.el('#preview-source'),query=h.el('#preview-source-query');
 Object.assign(panel,{clientTop:1,clientHeight:720,scrollTop:2023});
 h.el('#preview-single').files=[{name:'App.tsx',size:6,arrayBuffer:async()=>bytes('target')}];
 h.el('#preview-single').handlers.change();
 h.el('#preview-files').value='App.tsx';
 await h.el('#preview-show').handlers.click();
 query.value='target';query.handlers.input();
 const key={key:'Enter',preventDefault(){}};
 body.markBounds={top:703.34375,bottom:721.34375,height:18};
 query.handlers.keydown(key);
 assert.equal(panel.scrollTop,2024);
 body.markBounds={top:0.75,bottom:18.75,height:18};
 query.handlers.keydown(key);
 assert.equal(panel.scrollTop,2023);
 body.markBounds={top:1,bottom:19,height:18};
 query.handlers.keydown(key);
 assert.equal(panel.scrollTop,2023);
 body.markBounds={top:721,bottom:1521,height:800};
 query.handlers.keydown(key);
 assert.equal(panel.scrollTop,2743);
});

test('very long lines use horizontal scrolling only for that snapshot and preserve wrap preferences',async()=>{
 const {el}=panelHarness(),code=el('#preview-code-frame'),wrap=el('#preview-wrap-toggle');
 const single=el('#preview-single'),query=el('#preview-source-query'),body=el('#preview-source');
 wrap.setAttribute=(key,value)=>{wrap[key]=value;};
 code.classList={toggle(key,value){code[key]=value;}};
 Object.assign(code,{clientWidth:200,clientLeft:0,scrollLeft:0});
 async function show(text){
  single.files=[{name:'sample.ts',size:bytes(text).byteLength,arrayBuffer:async()=>bytes(text)}];
  single.handlers.change();
  el('#preview-files').value='sample.ts';
  await el('#preview-show').handlers.click();
 }
 const normal='a'.repeat(32768)+'\n'+'b'.repeat(32768);
 await show('prefix\n'+'1;'.repeat(65536)+'target\nend');
 assert.equal(wrap.disabled,true);
 assert.equal(code['wrap-on'],false);
 assert.equal(wrap['aria-pressed'],'false');
 wrap.handlers.click();
 assert.equal(code['wrap-on'],false);
 body.markBounds={left:1000,right:1040};
 query.value='target';query.handlers.input();
 el('#preview-source-next').handlers.click();
 assert.equal(code.scrollLeft,840);
 assert.equal(body.children[1].textContent,'target');
 await show(normal);
 assert.equal(wrap.disabled,false);
 assert.equal(code['wrap-on'],true);
 wrap.handlers.click();
 await show('a'.repeat(32769));
 assert.equal(wrap.disabled,true);
 await show(normal);
 assert.equal(wrap.disabled,false);
 assert.equal(code['wrap-on'],false);
});

test('unwrapped source Find reveals columns in the inner code frame in both directions',async()=>{
 const h=panelHarness();
 const code=h.el('#preview-code-frame'),sidebar=h.el('#preview-body-scroll');
 const body=h.el('#preview-source'),query=h.el('#preview-source-query');
 const wrap=h.el('#preview-wrap-toggle');
 wrap.setAttribute=()=>{};
 Object.assign(code,{clientLeft:1,clientWidth:160,scrollLeft:0});
 Object.assign(sidebar,{scrollLeft:12});
 code.getBoundingClientRect=()=>({left:20});
 h.el('#preview-single').files=[{name:'App.tsx',size:6,arrayBuffer:async()=>bytes('target')}];
 h.el('#preview-single').handlers.change();
 h.el('#preview-files').value='App.tsx';
 await h.el('#preview-show').handlers.click();
 query.value='target';query.handlers.input();
 body.markBounds={left:160.25,right:181.25};
 const key={key:'Enter',preventDefault(){}};
 query.handlers.keydown(key);
 assert.equal(code.scrollLeft,0,'wrapped Find leaves columns alone');
 wrap.handlers.click();
 query.handlers.keydown(key);
 assert.equal(code.scrollLeft,1);
 body.markBounds={left:20.75,right:41.75};
 query.handlers.keydown(key);
 assert.equal(code.scrollLeft,0);
 body.markBounds={left:28.75,right:228.75};
 query.handlers.keydown(key);
 assert.equal(code.scrollLeft,7,'a match wider than the port aligns its start');
 h.el('#preview-goto-line').value='1';
 h.el('#preview-goto-btn').handlers.click();
 assert.equal(code.scrollLeft,7,'Go to Line preserves horizontal reading position');
 assert.equal(sidebar.scrollLeft,12,'Find never scrolls the outer preview horizontally');
});


test('Ctrl+F opens Find only when the visible source preview owns focus',async()=>{
 const h=panelHarness(),panel=h.el('#file-preview'),body=h.el('#preview-source'),query=h.el('#preview-source-query');
 let selected=0,prevented=0,stopped=0;
 query.select=()=>{selected++;};
 const ctrlF=(extra={})=>panel.handlers.keydown({key:'f',ctrlKey:true,preventDefault(){prevented++;},stopPropagation(){stopped++;},...extra});
 h.el('#preview-single').files=[{name:'App.tsx',size:6,arrayBuffer:async()=>bytes('target')}];
 h.el('#preview-single').handlers.change();
 h.el('#preview-files').value='App.tsx';
 await h.el('#preview-show').handlers.click();
 panel.scrollTop=500;
 h.el('canvas').focus();
 ctrlF();
 body.focus();
 for(const extra of [{isComposing:true},{altKey:true},{keyCode:229},{getModifierState:()=>true},{ctrlKey:false}]) ctrlF(extra);
 assert.deepEqual([prevented,stopped,selected,panel.scrollTop],[0,0,0,500]);
 ctrlF();
 assert.deepEqual([prevented,stopped,selected,panel.scrollTop,query.focused],[1,1,1,0,true]);
 body.focus();
 ctrlF({repeat:true});
 assert.deepEqual([prevented,stopped,selected],[2,2,1]);
 h.api.dismiss();
 body.focus();
 ctrlF();
 assert.deepEqual([prevented,stopped,selected],[2,2,1]);
});


test('closing a manual source preview never redirects focus to a terminal',async()=>{
 let restored=0;
 const h=panelHarness({restoreTerminalFocus:()=>{restored++;return true;}});
 h.el('#preview-single').files=[{name:'App.tsx',size:6,arrayBuffer:async()=>bytes('target')}];
 h.el('#preview-single').handlers.change();
 h.el('#preview-files').value='App.tsx';
 await h.el('#preview-show').handlers.click();
 h.el('#preview-close').handlers.click();
 assert.equal(restored,0);
 assert.equal(h.el('#preview-show').focused,true);
});

test('explicit Close falls back to preview controls when the owning writer cannot take focus',()=>{
 let attempted=0;
 const h=panelHarness({restoreTerminalFocus:()=>{attempted++;return false;}});
 h.el('#preview-folder').files=[file('root/src/App.tsx','text')];
 h.el('#preview-folder').handlers.change();h.click();
 h.el('#preview-close').handlers.click();
 assert.equal(attempted,1);
 assert.equal(h.el('#preview-show').focused,true);
});


test('pending source shows a loading state, never a searchable or linked placeholder',async()=>{
 let finish;
 const h=panelHarness(),panel=h.el('#file-preview'),body=h.el('#preview-source'),
  tools=h.el('#preview-source-tools'),status=h.el('#preview-source-find-status');
 panel.setAttribute=(key,value)=>{if(key==='aria-busy')panel.busy=value;};
 const f=file('root/src/App.tsx','real source');
 f.arrayBuffer=()=>new Promise(resolve=>{finish=resolve;});
 h.setFrame({...frame('src/App.tsx:1'),session:'pty-demo',epoch:1});
 h.el('#preview-folder').files=[f];h.el('#preview-folder').handlers.change();h.click();
 const pending=h.el('#preview-confirm-local').handlers.click();
 assert.equal(body.textContent,'Loading local source…');
 assert.equal(panel.busy,'true');
 assert.equal(tools.hidden,true);
 assert.equal(status.textContent,'');
 assert.equal(body.children,undefined);
 const query=h.el('#preview-source-query');
 query.value='Loading';query.handlers.input();
 assert.equal(status.textContent,'');
 assert.equal(h.el('#preview-source-next').disabled,true);
 finish(bytes('real source'));await pending;
 assert.equal(panel.busy,'false');
 assert.equal(tools.hidden,false);
 assert.equal(query.value,'');
 assert.equal(status.textContent,'Referenced line 1');
 assert.equal(body.children[1].textContent,'real source');
});

test('Markdown preview is explicit and inert, and returning preserves the source Find state',async()=>{
 const h=panelHarness(),panel=h.el('#file-preview'),body=h.el('#preview-source'),query=h.el('#preview-source-query');
 const toggle=h.el('#preview-markdown-toggle'),reading=h.el('#preview-markdown');
 toggle.setAttribute=(name,value)=>{toggle[name]=value;};
 body.classList={add(){},remove(){}};
 const underlay=h.el('#preview-source-highlight');
 const source='# 中文\n\n- [Link](https://example.invalid)\n\n~~~html\n<img src="https://example.invalid/a">\n~~~\n';
 h.el('#preview-single').files=[{name:'Notes.MD',size:bytes(source).byteLength,arrayBuffer:async()=>bytes(source)}];
 h.el('#preview-single').handlers.change();
 h.el('#preview-files').value='Notes.MD';
 await h.el('#preview-show').handlers.click();
 assert.equal(toggle.hidden,false);
 assert.equal(reading.hidden,true);
 assert.equal(body.textContent,source);
 query.value='中文';query.handlers.input();
 h.el('#preview-source-next').handlers.click();
 panel.scrollTop=73;
 toggle.handlers.click();
 assert.equal(toggle['aria-pressed'],'true');
 assert.deepEqual(underlay.children,[]);
 assert.equal(body.hidden,true);
 assert.equal(h.el('#preview-source-tools').hidden,true);
 assert.equal(panel.scrollTop,0);
 assert.equal(reading.children[0].textContent,'中文');
 toggle.handlers.click();
 assert.equal(toggle['aria-pressed'],'false');
 assert.equal(body.hidden,false);
 assert.equal(panel.scrollTop,73);
 assert.equal(query.value,'中文');
 assert.equal(underlay.children.find(node=>node.className==='preview-hit preview-hit-active').textContent,'中文');
 assert.equal(body.children[1].textContent,'中文');
 assert.deepEqual(reading.children,[]);
 h.api.dismiss();
 assert.equal(toggle.hidden,true);
});

test('F3 and Shift+F3 from Markdown reading reveal the next source match',async()=>{
 const copied=[];
 const {el,activeElement}=panelHarness({copyText:async text=>copied.push(text)});
 const panel=el('#file-preview'),query=el('#preview-source-query'),copy=el('#preview-copy-line');
 const body=el('#preview-source'),toggle=el('#preview-markdown-toggle');
 body.classList={add(){},remove(){}};
 toggle.setAttribute=(name,value)=>{toggle[name]=value;};
 const text='# word\n\nword\n';
 el('#preview-single').files=[{name:'Notes.md',size:bytes(text).byteLength,arrayBuffer:async()=>bytes(text)}];
 el('#preview-single').handlers.change();
 el('#preview-files').value='Notes.md';
 await el('#preview-show').handlers.click();
 query.value='word';query.handlers.input();
 el('#preview-source-next').handlers.click();
 for(const [shiftKey,line] of [[false,3],[true,1]]){
  toggle.handlers.click();
  assert.equal(copy.hidden,true);
  await copy.handlers.click();
  assert.deepEqual(copied,[]);
  if(!shiftKey)el('#preview-markdown').focus();
  const event={key:'F3',shiftKey,preventDefault(){this.defaultPrevented=true;},stopPropagation(){}};
  panel.handlers.keydown({...event,isComposing:true});
  assert.equal(body.hidden,true);
  panel.handlers.keydown(event);
  assert.ok(event.defaultPrevented);
  assert.equal(el('#preview-markdown').hidden,true);
  assert.equal(body.hidden,false);
  assert.equal(activeElement(),shiftKey?toggle:body);
  assert.equal(copy.hidden,false);
  assert.equal(copy.disabled,false);
  assert.equal(el('#preview-goto-line').value,String(line));
  assert.equal(body.children[1].textContent,'word');
  assert.equal(el('#preview-source-highlight').children.find(node=>node.className==='preview-hit preview-hit-active').textContent,'word');
 }
});

test('Ctrl+F switches Markdown reading to source and selects the existing Find query',async()=>{
 const h=panelHarness(),panel=h.el('#file-preview'),body=h.el('#preview-source'),query=h.el('#preview-source-query');
 const toggle=h.el('#preview-markdown-toggle'),reading=h.el('#preview-markdown');
 toggle.setAttribute=(name,value)=>{toggle[name]=value;};
 const source='# Heading\n\nWord shown in Markdown';
 h.el('#preview-single').files=[{name:'readme.md',size:bytes(source).byteLength,arrayBuffer:async()=>bytes(source)}];
 h.el('#preview-single').handlers.change();
 h.el('#preview-files').value='readme.md';
 await h.el('#preview-show').handlers.click();
 query.value='Word';query.handlers.input();
 h.el('#preview-source-next').handlers.click();
 toggle.handlers.click();toggle.focus();
 let consumed=0,selected=0;
 query.select=()=>{selected++;};
 const chord={key:'f',ctrlKey:true,preventDefault(){consumed++;},stopPropagation(){}};
 panel.handlers.keydown({...chord,isComposing:true});
 panel.handlers.keydown({...chord,repeat:true});
 assert.equal(reading.hidden,false);
 assert.deepEqual([consumed,selected],[1,0]);
 panel.handlers.keydown(chord);
 assert.deepEqual([consumed,selected],[2,1]);
 assert.equal(reading.hidden,true);
 assert.equal(h.el('#preview-source-tools').hidden,false);
 assert.equal(query.focused,true);
 assert.equal(query.value,'Word');
 assert.equal(body.children[1].textContent,'Word');
 assert.equal(h.el('#preview-source-find-status').textContent,'Match 1 of 1');
});

test('Markdown formatting uses a bounded fixed element vocabulary and loses no tail text',()=>{
 const made=[];
 const doc={createElement(tag){made.push(tag);return {children:[],append(child){this.children.push(child);}};}};
 const root={replaceChildren(...children){this.children=children;}};
 const input='# Hello\n\n- [Link](https://example.invalid)\n\n~~~html\n<img src="evil">\n~~~\n<p>not HTML</p>';
 renderMarkdownPreview(doc,root,input);
 assert.deepEqual(made,['h2','ul','li','pre','code','p']);
 assert.equal(root.children[1].children[0].textContent,'[Link](https://example.invalid)');
 assert.equal(root.children[2].children[0].textContent,'<img src="evil">');
 assert.equal(root.children[3].textContent,'<p>not HTML</p>');
 made.length=0;
 const lines=Array.from({length:520},(_,i)=>'- item '+i);
 renderMarkdownPreview(doc,root,lines.join('\n'));
 assert.equal(made.length,513);
 assert.equal(root.children.at(-1).textContent,lines.slice(511).join('\n'));
});

test('copy-end caps omit only certified padding and never override resized reference boundaries',()=>{
 const left=frame('docs/Re   ').rows[0],right=frame('ad.md     ').rows[0];left.wrapped=true;
 const visible={version:9,cols:10,rows:[left,right],wrap_copy_ends:[7]};
 assert.equal(selectedPathAtCell(visible,1,1,['docs/Read.md']),'docs/Read.md');
 assert.equal(selectedPathAtCell(visible,0,8,['docs/Read.md']),null,'allocated padding is not clickable text');
 assert.equal(selectedPathAtCell({...visible,wrap_margins:['resized']},1,1,['docs/Read.md']),null);
 const genuine=frame('"Read Me.    ').rows[0];genuine.wrapped=true;
 const joined={version:9,cols:12,rows:[genuine,frame('md" tail    ').rows[0]],wrap_copy_ends:[9]};
 assert.equal(selectedPathAtCell(joined,0,6,['Read Me.md']),'Read Me.md','genuine interior spaces remain filename text');
});

test('Go to line:column selects a complete code point and anchors Find without retargeting Vim',async()=>{
 const opened=[],h=panelHarness({openInVim:(...args)=>{opened.push(args);return true;}});
 const jump=h.el('#preview-goto-line'),body=h.el('#preview-source'),query=h.el('#preview-source-query');
 const status=h.el('#preview-source-find-status');
 const raw='hit\r\nhit中🙂hit hit\r\nhit';
 h.setFrame({...frame('src/App.tsx:1:2'),session:'pty-demo',epoch:1});
 h.el('#preview-folder').files=[file('root/src/App.tsx',raw)];
 h.el('#preview-folder').handlers.change();h.click();await h.el('#preview-confirm-local').handlers.click();
 const go=value=>{jump.value=value; jump.handlers.keydown({key:'Enter',preventDefault(){}});};
 const mark=()=>body.children[1].textContent;
 go('2：5');
 assert.equal(jump.value,'2:5');
 assert.equal(mark(),'🙂');
 assert.equal(status.textContent,'Line 2, column 5');
 query.value='hit';query.handlers.input();
 h.el('#preview-source-next').handlers.click();
 assert.equal(body.children[0],'hit\nhit中🙂');
 assert.equal(status.textContent,'Match 3 of 5');
 go('2:5');h.el('#preview-source-prev').handlers.click();
 assert.equal(status.textContent,'Match 2 of 5');
 for (const name of ['prev','next']) {
  go('2:7');h.el('#preview-source-'+name).handlers.click();
  assert.equal(status.textContent,'Match 3 of 5');
 }
 query.value='';query.handlers.input();
 assert.equal(mark(),'i');
 assert.equal(jump.value,'2:7');
 go('2');
 assert.equal(mark(),'hit中🙂hit hit');
 query.value='hit';query.handlers.input();
 h.el('#preview-source-prev').handlers.click();
 assert.equal(status.textContent,'Match 4 of 5');
 await h.el('#preview-vim9').handlers.click();
 assert.deepEqual(opened[0].slice(1),[1,2]);
});

test('invalid locations leave the reading position intact and valid columns reveal horizontal clipping',async()=>{
 const {el}=panelHarness(),body=el('#preview-source'),code=el('#preview-code-frame');
 const jump=el('#preview-goto-line'),status=el('#preview-source-find-status'),single=el('#preview-single');
 const raw='\n'+ 'x'.repeat(32769)+'🙂';
 single.files=[{name:'plain.txt',size:bytes(raw).byteLength,arrayBuffer:async()=>bytes(raw)}];
 single.handlers.change();el('#preview-files').value='plain.txt';await el('#preview-show').handlers.click();
 Object.assign(code,{clientWidth:160,scrollLeft:0});
 body.markBounds={left:240,right:260};
 jump.value='2:32770';
 el('#preview-goto-btn').handlers.click();
 assert.equal(body.children[1].textContent,'🙂');
 assert.equal(code.scrollLeft,100);
 const mark=body.children[1];
 for (const location of ['2:','2.5','2:1z','+2','1:1','0','2:0','2:32771','3:1','2:1:3','2e2']){
  jump.value=location;el('#preview-goto-btn').handlers.click();
  assert.equal(body.children[1],mark);
  assert.match(status.textContent,/Use line|No column|Choose line/);
 }
 jump.value='2:1';
 jump.handlers.keydown({key:'Enter',keyCode:229});
 assert.equal(body.children[1],mark);
});

test('source Find defers preedit, preserves the active hit on cancellation and deduplicates input',async()=>{
 const {el}=panelHarness(),body=el('#preview-source'),query=el('#preview-source-query'),single=el('#preview-single');
 const underlay=el('#preview-source-highlight'),next=el('#preview-source-next'),status=el('#preview-source-find-status');
 body.classList={add(){},remove(){}};
 const raw='first hit\nsecond hit\n结束';
 single.files=[{name:'sample.ts',size:bytes(raw).byteLength,arrayBuffer:async()=>bytes(raw)}];
 single.handlers.change();el('#preview-files').value='sample.ts';await el('#preview-show').handlers.click();
 query.focus();query.value='hit';query.handlers.input();next.handlers.click();next.handlers.click();
 const nodes=underlay.children;
 query.handlers.compositionstart();query.value='zhong';query.handlers.input({isComposing:true});
 next.handlers.click();query.handlers.keydown({key:'Enter'});
 el('#file-preview').handlers.keydown({key:'F3'});
 assert.equal(next.disabled,true);
 assert.equal(underlay.children,nodes);
 query.value='hit';query.handlers.compositionend();query.handlers.input();
 query.handlers.keydown({key:'Enter',keyCode:229});
 assert.equal(next.disabled,false);
 assert.equal(underlay.children,nodes);
 assert.equal(status.textContent,'Match 2 of 2');
 query.handlers.compositionstart();query.value='结束';query.handlers.compositionend();
 assert.notEqual(underlay.children,nodes);next.handlers.click();query.handlers.input();
 assert.equal(status.textContent,'Match 1 of 1');
 assert.equal(body.children[1].textContent,'结束');
});

test('source Find recovers on blur without compositionend, and replacing a file retires pending input',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const {el}=panelHarness(),query=el('#preview-source-query'),single=el('#preview-single');
 const next=el('#preview-source-next'),status=el('#preview-source-find-status');
 async function show(name,raw){
  single.files=[{name,size:bytes(raw).byteLength,arrayBuffer:async()=>bytes(raw)}];
  single.handlers.change();el('#preview-files').value=name;await el('#preview-show').handlers.click();
 }
 await show('a.txt','中文\n中文');
 query.handlers.compositionstart();query.value='zhong';query.handlers.blur();
 query.value='中文';query.handlers.input({isComposing:false});
 t.mock.timers.tick(179);
 assert.equal(next.disabled,true);
 t.mock.timers.tick(1);
 next.handlers.click();
 assert.equal(status.textContent,'Match 1 of 2');
 query.handlers.compositionstart();query.value='draft';query.handlers.compositionend({data:''});
 await show('b.txt','draft');
 t.mock.timers.tick(200);
 assert.equal(query.value,'');
 assert.equal(status.textContent,'');
 assert.equal(next.disabled,true);
 query.value='draft';query.handlers.input();
 assert.equal(status.textContent,'1 match');
});

async function sourceNavigation(text,view) {
 const h=panelHarness({},view), el=h.el;
 const panel=el('#file-preview'),body=el('#preview-source'),query=el('#preview-source-query');
 const jump=el('#preview-goto-line'),status=el('#preview-source-find-status');
 const contains=panel.contains;
 panel.contains=node=>node===jump||contains(node);
 el('#preview-wrap-toggle').setAttribute=()=>{};
 h.api.select([file('root/sample.txt',text)]);
 await h.api.show('sample.txt');
 body.focus();
 // Dispatch through document capture, the currently focused input and the panel.
 function down(key,extra={}) {
  const event={key,code:key,target:h.activeElement(),preventDefault(){this.defaultPrevented=true;},
   stopPropagation(){this.stopped=true;},...extra};
  h.documentEvent('keydown',event);
  if(!event.stopped)event.target.handlers.keydown?.(event);
  if(!event.stopped)panel.handlers.keydown(event);
  return event;
 }
 const up=(key,code=key)=>h.documentEvent('keyup',{key,code});
 const go=value=>{jump.value=value;el('#preview-goto-btn').handlers.click();};
 const find=value=>{query.value=value;query.handlers.input();};
 return {...h,panel,body,query,jump,status,down,up,go,find};
}

test('source Ctrl+F and Ctrl+G reveal the header field without scrolling the source or typing held keys',async()=>{
 const {el,query,jump,down,up,activeElement}=await sourceNavigation('one\ntwo');
 const sidebar=el('#preview-body-scroll'),header=el('#file-preview .preview-header');
 Object.assign(sidebar,{clientHeight:190,scrollTop:1450});
 Object.assign(header,{clientHeight:100,scrollTop:0,scrollHeight:180});
 const calls=[];
 for(const [key,field] of [['f',query],['g',jump]]){
  header.scrollTop=0;
  field.select=()=>calls.push(key);
  field.scrollIntoView=()=>assert.fail('scrolling ancestors can move the workspace');
  field.getBoundingClientRect=()=>({top:90-header.scrollTop,bottom:115-header.scrollTop});
  const code='Key'+key.toUpperCase();
  assert.ok(down(key,{code,ctrlKey:true}).defaultPrevented);
  assert.equal(activeElement(),field);
  assert.equal(sidebar.scrollTop,1450);
  assert.equal(header.scrollTop,18);
  up('Control','ControlLeft');
  assert.ok(down(key,{code,repeat:false}).defaultPrevented,'GTK can restart repeats after Ctrl comes up');
  up(key,code);
  assert.ok(!down(key,{code}).defaultPrevented);
 }
 assert.deepEqual(calls,['f','g']);
});

test('compact source header reflow reveals only a clipped field in the focused window',async()=>{
 let resize;
 const view={addEventListener(){},ResizeObserver:class {
  constructor(fn){resize=fn;}
  observe(){}
 }};
 const {el,doc,query,jump,body}=await sourceNavigation('source',view);
 const header=el('#file-preview .preview-header'),sidebar=el('#preview-body-scroll');
 Object.assign(sidebar,{clientHeight:100,scrollTop:350});
 Object.assign(header,{clientHeight:190,scrollHeight:225,scrollTop:0});
 query.getBoundingClientRect=()=>({top:60-header.scrollTop,bottom:90-header.scrollTop});
 jump.getBoundingClientRect=()=>({top:135-header.scrollTop,bottom:160-header.scrollTop});
 jump.focus();resize();assert.equal(header.scrollTop,0);
 header.clientHeight=95;resize();assert.equal(header.scrollTop,68);
 query.focus();resize();assert.equal(header.scrollTop,57);
 header.scrollTop=0;
 body.focus();resize();assert.equal(header.scrollTop,0);
 jump.focus();doc.hasFocus=()=>false;resize();assert.equal(header.scrollTop,0);
 assert.equal(sidebar.scrollTop,350);
});

test('source query edits retire a previous match and its copy action until clearing restores the jump',async()=>{
 const {el,query,jump,body,status,go,find,down,up,panel,activeElement}=await sourceNavigation('一🧪\n中文\n中文');
 const copy=el('#preview-copy-line');
 go('1：2');
 query.focus();find('中文');down('Enter');up('Enter');
 assert.equal(jump.value,'2');
 assert.equal(copy.disabled,false);
 find('没有结果');
 assert.equal(status.textContent,'No matches');
 assert.equal(copy.disabled,true);
 assert.equal(jump.value,'');
 down('Escape');
 assert.equal(activeElement(),body);
 assert.equal(jump.value,'1:2');
 assert.equal(body.children[1].textContent,'🧪');
 assert.equal(copy.disabled,false);
 assert.ok(down('Escape',{repeat:true}).defaultPrevented);
 assert.equal(panel.hidden,false);
 up('Escape');down('Escape');
 assert.equal(panel.hidden,true);
});

test('source Find and Go to ignore held preedit keys across GTK resets and modifier release',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const {el,query,jump,status,find,down,up,panel}=await sourceNavigation('hit\nhit');
 query.focus();find('hit');
 down('Enter');up('Enter');
 const first=status.textContent;
 assert.equal(first,'Match 1 of 2');
 for(const [field,key,code] of [[query,'Enter','NumpadEnter'],[query,'Escape','Escape'],[jump,'Enter','Enter']]){
  field.focus();
  if(field===jump)jump.value='2';
  field.handlers.compositionstart();
  down('Process',{code,isComposing:true,shiftKey:true,defaultPrevented:true});
  field.handlers.compositionend({data:''});
  up('Shift','ShiftLeft');t.mock.timers.tick(180);
  assert.ok(down(key,{code,repeat:false}).defaultPrevented);
  assert.equal(panel.hidden,false);
  assert.equal(query.value,'hit');
  assert.equal(status.textContent,first);
  up(key,code);
 }
 down('Enter');up('Enter');
 assert.equal(status.textContent,'Line 2 of 2');
 query.focus();
 for(const flags of [{altKey:true},{ctrlKey:true},{metaKey:true},{defaultPrevented:true}])down('Enter',flags);
 assert.equal(status.textContent,'Line 2 of 2');
 down('Enter');down('Enter',{repeat:true});up('Enter');
 assert.equal(status.textContent,'Match 2 of 2');
 assert.equal(el('#preview-goto-line').value,'2');
});

test('source zoom and wrap follow the visible character after a manual scroll, not a stale jump',async()=>{
 const text='a🧪b\nsecond';
 const {doc,el,body,go}=await sourceNavigation(text);
 const scroll=el('#preview-body-scroll'),frame=el('#preview-code-frame');
 Object.assign(scroll,{clientHeight:200,scrollTop:0,scrollHeight:3000});
 Object.assign(frame,{clientWidth:300,clientLeft:0,scrollLeft:0,scrollWidth:900});
 const node={nodeType:3,length:text.length,substringData:(at,n)=>text.slice(at,at+n)};
 body.contains=n=>n===node;
 const positions=[];
 let samples=0;
 doc.caretRangeFromPoint=()=>{
  samples++;
  return {startContainer:node,startOffset:2,
   setStart(n,at){assert.equal(n,node);this.startOffset=at;},
   setEnd(n,end){assert.equal(n,node);assert.equal(text.slice(this.startOffset,end),'🧪');},
   getBoundingClientRect(){return {...positions.shift(),height:16};}};
 };
 const zoom=()=>el('#preview-font-inc').handlers.click();
 zoom();
 body.markBounds={top:300,bottom:316};
 go('2');zoom();
 assert.equal(samples,0,'the top and explicit jumps need no hit test');

 scroll.scrollTop=600; // The scroll event may still be queued.
 positions.push({top:15,left:16},{top:215,left:22});
 zoom();
 assert.equal(scroll.scrollTop,800);
 positions.push({top:15,left:16},{top:-385,left:516,right:524});
 el('#preview-wrap-toggle').handlers.click();
 assert.deepEqual([scroll.scrollTop,frame.scrollLeft],[400,500]);
 assert.equal(samples,2);
 doc.defaultView={getSelection:()=>({isCollapsed:false,anchorNode:node})};
 zoom();
 assert.equal(samples,2,'leave an active text selection alone');
});

test('an unwrapped single line keeps the visible column when zooming at the top',async()=>{
 const {doc,el,body}=await sourceNavigation('x'.repeat(33000));
 const scroll=el('#preview-body-scroll'),frame=el('#preview-code-frame');
 Object.assign(scroll,{clientHeight:200,scrollTop:0});
 Object.assign(frame,{clientWidth:300,clientLeft:0,scrollLeft:900});
 body.getBoundingClientRect=()=>({top:14,left:-850});
 body.contains=node=>node===body;
 doc.caretRangeFromPoint=(x,y)=>{
  assert.deepEqual([x,y],[16,30]);
  const positions=[16,76];
  return {startContainer:body,getBoundingClientRect:()=>({top:25,height:16,left:positions.shift()})};
 };
 el('#preview-font-inc').handlers.click();
 assert.deepEqual([scroll.scrollTop,frame.scrollLeft],[0,960]);
});

test('source reflow keeps the active mark visible until a manual scroll or a new snapshot',async()=>{
 let resize;
 const view={addEventListener(){},ResizeObserver:class {
  constructor(fn){resize=fn;}
  observe(){}
 }};
 const {el,body,go,find,api}=await sourceNavigation('hit\nhit',view);
 const sidebar=el('#preview-body-scroll');
 Object.assign(sidebar,{clientHeight:100,scrollHeight:400});
 let top=0;
 Object.defineProperty(sidebar,'scrollTop',{get:()=>top,set:value=>{top=Math.max(0,Math.min(value,sidebar.scrollHeight-sidebar.clientHeight));}});
 body.markBounds={top:380,bottom:400};
 go('2');
 assert.equal(sidebar.scrollTop,300,'clamped at the end');
 sidebar.scrollTop=80;sidebar.scrollHeight=200;
 body.markBounds={top:-20,bottom:0};
 resize();
 assert.equal(sidebar.scrollTop,60,'the old offset can clamp before the viewport height settles');
 body.markBounds={top:20,bottom:40};
 find('hit');el('#preview-source-next').handlers.click();
 body.markBounds={top:160,bottom:180};resize();
 assert.equal(sidebar.scrollTop,100);
 sidebar.scrollTop=15;resize();
 assert.equal(sidebar.scrollTop,15,'manual scroll wins');
 go('2');
 sidebar.scrollTop=0;sidebar.handlers.scroll();
 sidebar.clientHeight=200;resize();
 sidebar.clientHeight=100;resize();
 assert.equal(sidebar.scrollTop,0,'expanding and shrinking the window keeps a manual return to the top');
 go('1');find('miss');
 const offset=sidebar.scrollTop;resize();
 assert.equal(sidebar.scrollTop,offset,'obsolete mark is ignored');
 go('2');api.dismiss();sidebar.scrollTop=0;resize();
 assert.equal(sidebar.scrollTop,0);
});

test('source gutter stays out of the tab order and short lines remain visible after horizontal jumps',async()=>{
 const {el,doc,body,go,activeElement}=await sourceNavigation('x'.repeat(33000)+'🧪\n短行\n\n   ');
 const create=doc.createElement,gutter=el('#preview-gutter'),frame=el('#preview-code-frame');
 const copy=el('#preview-copy-line');
 body.classList={add(){},remove(){}};
 doc.createElement=tag=>Object.assign(create(tag),{dataset:{}});
 Object.assign(frame,{clientWidth:160,scrollLeft:0});
 body.markBounds={left:2200,right:2215};
 go('1:33001');
 assert.equal(frame.scrollLeft,2055);
 assert.equal(gutter.children.length,4);
 assert.ok(gutter.children.every(btn=>btn.tabIndex===-1));
 body.markBounds={left:-2040,right:-2020};
 gutter.handlers.click({target:gutter.children[1]});
 assert.equal(frame.scrollLeft,0);
 assert.equal(body.children[1].textContent,'短行');
 assert.equal(activeElement(),body);
 assert.equal(copy.disabled,false);
 go('3');assert.equal(copy.disabled,true);
 go('4');assert.equal(copy.disabled,false,'spaces are still text');
 const empty=await sourceNavigation('');
 assert.equal(empty.el('#preview-copy-text').disabled,true);
});

test('a delayed Find commit after blur keeps the position draft and a newer jump',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 for(const [queryText,submit] of [['中文',false],['',false],['中文',true]]){
  const {query,jump,body,status,go,find,down,up}=await sourceNavigation('hit\nhit\n测试 🧪\n中文');
  go('1');query.focus();find('hit');down('F3');down('F3');
  query.handlers.compositionstart();
  query.value=queryText;
  query.handlers.compositionend({data:''});
  query.handlers.blur();jump.focus();jump.value='3:4';
  if(submit){down('Enter');up('Enter');}
  t.mock.timers.tick(180);
  assert.equal(jump.value,'3:4');
  if(submit){
   assert.equal(status.textContent,'Line 3, column 4');
   assert.equal(body.children[1].textContent,'🧪');
   down('F3');
   assert.equal(body.children[1].textContent,'中文','the settled query is still searchable');
  }
 }
});

test('repeated source misses and a single repeated hit leave unchanged display layers intact',async()=>{
 const {el,api,query,body,find,down}=await sourceNavigation('');
 const underlay=el('#preview-source-highlight');
 body.classList={add(){},remove(){}};
 api.select([file('root/sample.ts','const value = 42;')]);
 await api.show('sample.ts');
 const nodes=underlay.children;
 query.focus();find('no');find('no match');
 assert.equal(underlay.children,nodes);
 find('value');down('F3');
 const mark=body.children[1],highlights=underlay.children;
 down('F3',{shiftKey:true});
 assert.equal(mark.textContent,'value');
 assert.equal(body.children[1],mark);
 assert.equal(underlay.children,highlights);
});

test('painted references require the same unambiguous path and location without concealed clusters',()=>{
 const paths=['src/a.md','hid/src/a.md','src/a.md:12'];
 for(const [text,part] of [
  ['hid/src/a.md','hid/'],['src/a.md:12',':12'],['src/a.md:7',':7'],['src/a.md/','/'],
  ['[x](<hid/src/a.md>)','hid/'],['hid src/a.md','hid'],
 ]){
  const grid=frame(text),start=text.lastIndexOf(part),at=text.indexOf('a.md');
  for(const cell of grid.rows[0].slice(start,start+part.length))cell.style=256;
  const page={...grid,text,offsets:[Array.from({length:text.length+1},(_,i)=>i)],
    referenceStartComplete:true,uncertainReferenceRows:[false]};
  const selected=[...paths,'hid src/a.md'];
  assert.equal(selectedReferenceAtCell(grid,0,at,selected),null,text);
  assert.equal(selectedReferenceAtHistoryCell(page,0,at,selected),null,text);
 }
 const head=Object.assign([{text:'🧪',width:2,style:256},{text:' ',width:0},...frame(' src/').rows[0]],{wrapped:true});
 const next=[{text:'界',width:2},{text:' ',width:0},...frame('.md:2').rows[0]];
 const grid={version:8,cols:7,rows:[head,next]};
 const page={...grid,text:'🧪 src/界.md:2',offsets:[[0,2,2,3,4,5,6,7],[7,8,8,9,10,11,12,13]],
  referenceStartComplete:true,uncertainReferenceRows:[false,false]};
 const selected=['src/界.md'],reference={path:selected[0],line:2,column:null};
 assert.deepEqual(selectedReferenceAtCell(grid,1,1,selected),reference);
 assert.deepEqual(selectedReferenceAtHistoryCell(page,1,1,selected),reference);
 next[0].style=256;
 assert.equal(selectedReferenceAtCell(grid,1,1,selected),null);
 assert.equal(selectedReferenceAtHistoryCell(page,1,1,selected),null);
});

test('active Ctrl-click keeps explicit links, remote and alternate output out of local previews and checks the press target',()=>{
 let local=true;
 const h=panelHarness({isLocalTerminal:()=>local});
 h.el('#preview-folder').files=[file('root/src/a.md','a'),file('root/src/b.md','b')];
 h.el('#preview-folder').handlers.change();
 const view=(text='src/a.md')=>({...frame(text),session:'pty-demo',epoch:1,screen:'primary'});
 const hidden=view(),linked=view();
 hidden.rows[0][4].style=256;linked.rows[0][2].hyperlink_id=1;
 const gesture=(start,end=start)=>{
  h.api.dismiss();h.setFrame(start);
  h.pointer('pointerdown',{ctrlKey:true});h.setFrame(end);
  h.pointer('pointerup',{ctrlKey:true});h.pointer('click',{ctrlKey:true});
  return !h.el('#preview-confirmation').hidden;
 };
 local=false;assert.equal(gesture(view()),false);
 local=true;assert.equal(gesture({...view(),screen:'alternate'}),false);
 assert.equal(gesture(linked),false);
 assert.equal(gesture(hidden,view()),false);
 assert.equal(gesture(view(),hidden),false);
 assert.equal(gesture(view(),view('src/b.md')),false);
 assert.equal(gesture(view(),view()),true,'unrelated frames do not interrupt an unchanged reference');
 assert.equal(h.el('#preview-title').textContent,'src/a.md');
});
