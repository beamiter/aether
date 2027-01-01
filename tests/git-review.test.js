import test from 'node:test';
import assert from 'node:assert/strict';
import {installGitReview,patchLines} from '../web/git-review.js';
import {patchDestinations} from '../web/git-patch-jump.js';
import {contextExpansion} from '../web/git-patch-context.js';
import {findPatchMatches} from '../web/git-patch-search.js';

test('unified hunks track both line numbers, distinguishing file headers from edited text',()=>{
  const result=patchLines('diff --git a/a b/a\nindex abc..def\n--- a/a\n+++ b/a\n@@ -3,2 +3,2 @@\n shared\n--- old\n+++ new\n@@ -19,0 +20 @@\n+<script>\u202e\n\\ No newline at end of file\n');
  assert.equal(result.removed,1);
  assert.equal(result.added,2);
  assert.deepEqual(result.rows.map(r=>[r.kind,r.left,r.right]),[
    ['hunk','',''],['context',3,3],['remove',4,''],['add','',4],
    ['hunk','',''],['add','',20],['meta','',''],
  ]);
  assert.equal(result.rows[5].text,'+<script>�');
  assert.equal(result.limited,false);
});

test('the patch limit counts rendered rows and preserves non-text Git metadata',()=>{
  assert.equal(patchLines('@@ -0,0 +1,2 @@\n+a\n+b\n',2).limited,true);
  assert.equal(patchLines('@@ -0,0 +1 @@\n+a\n',2).limited,false);
  assert.equal(patchLines('Binary files a/a and b/a differ\n').rows[0].kind,'meta');
});

function harness(defaultView){
  const pending=[],held=[];
  const elements=new Map();
  function create(tag){
    return {tag,value:'',hidden:true,open:false,handlers:{},style:{},dataset:{},children:[],textContent:'',attrs:{},
      addEventListener(name,fn){this.handlers[name]=fn;},
      setAttribute(key,value){this.attrs[key]=value;},removeAttribute(key){delete this.attrs[key];},
      focus(){document.activeElement=this;},select(){this.selected=true;},
      scrollIntoView(options){this.scroll=options;},
      contains(child){return this.children.includes(child);},
      showModal(){this.open=true;},close(){this.open=false;this.handlers.close?.();},
      querySelector(){return this.label??=create();},
      append(...items){this.children.push(...items);},replaceChildren(...items){this.children=items;},
    };
  }
  const get=id=>{
    if(!elements.has(id))elements.set(id,create());
    return elements.get(id);
  };
  const document={defaultView,elementFromPoint:()=>null,body:create('body'),getElementById:get,createElement:create,addEventListener(){},dispatchEvent(){}};
  get('git-hunks').append(get('git-previous'),get('git-next'));
  get('git-find').append(get('git-find-query'),get('git-find-case'),get('git-find-scope'));
  let active={session:'a',epoch:3},focused=0;
  const review=installGitReview(document,{getOwner:()=>active,holdKey:event=>held.push(event.code??event.key),
    invoke:(name,args)=>new Promise((resolve,reject)=>pending.push({name,args,resolve,reject})),
    focusTerminal:()=>{focused++;}});
  function key(key,options={}){
    let prevented=false;
    get('git-changes').handlers.keydown({key,target:document.activeElement,...options,preventDefault(){prevented=true;}});
    return prevented;
  }
  function input(value){
    const field=get('git-filter');
    field.value=value;
    field.handlers.input({});
  }
  const buttons=()=>get('git-files').children.filter(node=>node.tag==='button');
  return {review,get,pending,active,document,key,held,input,buttons,focused:()=>focused,change(owner){active=owner;review.sync();}};
}
const snapshot={branch:'topic',selected:'token',has_main:true,limited:false,message:'',
  files:[{id:'token',kind:'untracked',status:'?',path:'<img>'}],patch:'@@ -0,0 +1 @@\n+<b>\n'};
const tick=()=>new Promise(resolve=>setImmediate(resolve));

test('owner retirement or privacy clears visible state and discards an outstanding file preview',async()=>{
  const h=harness();
  h.review.directory(h.active,{branch:'topic',dirty:true,cwd:'/project'});
  h.review.commandStatus(h.active,{surface:'prompt',offer_git_review:true});
  assert.equal(h.get('git-empty-hint').hidden,false);
  h.review.open();
  assert.equal(h.pending[0].name,'local_git_changes');
  assert.deepEqual(h.pending[0].args,{owner:h.active,fileId:null,againstMain:false});
  h.pending[0].resolve(snapshot);
  await tick();
  assert.equal(h.get('git-filename').textContent,'<img>');
  assert.equal(h.get('git-patch').children[1].children[0].textContent,'+<b>');
  h.get('git-baseline').handlers.click();
  assert.deepEqual(h.pending[1].args,{owner:h.active,fileId:'token',againstMain:true});
  h.change(null);
  h.pending[1].resolve(snapshot);
  await tick();
  assert.equal(h.get('git-changes').open,false);
  assert.equal(h.get('git-empty-hint').hidden,true);
  assert.equal(h.get('git-filename').textContent,'');
  assert.equal(h.get('git-changes-open').hidden,true);
  assert.equal(h.get('git-patch').children.length,0);
  assert.equal(h.focused(),0);
});

test('a screen-operation hint is passive and can only open on the active local pane',()=>{
  const h=harness();
  h.review.commandStatus(h.active,{surface:'prompt',offer_git_review:true});
  assert.equal(h.pending.length,0);
  h.review.commandStatus(h.active,{surface:'running'});
  h.review.commandStatus({session:'other'},{surface:'prompt',offer_git_review:true});
  assert.equal(h.get('git-empty-hint').hidden,true);
  h.change(null);
  h.review.open();
  assert.equal(h.pending.length,0);
});

const changes={...snapshot,selected:'index',has_main:false,files:[
  {kind:'unstaged',status:'M',id:'tree',path:'src/位置 Map.rs'},
  {kind:'staged',status:'M',id:'index',path:'src/位置 Map.rs'},
  {kind:'untracked',status:'?',id:'added',path:'<new>.md'},
  {kind:'conflict',status:'U',id:'both',path:'other.rs'},
]};
async function opened(data=changes){
  const h=harness();
  h.review.open();
  h.pending[0].resolve(data);
  await tick();
  return h;
}

test('path terms and group filter the local list while retaining the exact diff and opaque selection',async()=>{
  const h=await opened();
  const patch=h.get('git-patch').children,kind=h.get('git-kind');
  const stale=h.buttons()[1];
  h.input('MAP　位置');
  assert.deepEqual(h.buttons().map(b=>b.dataset.kind),['unstaged','staged']);
  assert.equal(h.get('git-matches').textContent,'2 / 4');
  assert.equal(h.buttons()[1].attrs['aria-current'],'true');
  kind.value='unstaged';kind.handlers.change();
  assert.equal(h.buttons().length,1);
  assert.equal(h.buttons()[0].attrs['aria-current'],undefined);
  assert.match(h.get('git-scope').textContent,/Preview outside filter/);
  assert.equal(h.get('git-patch').children,patch);
  stale.handlers.click();
  assert.equal(h.pending.length,1);
  h.buttons()[0].handlers.click();
  assert.deepEqual(h.pending[1].args,{owner:h.active,fileId:'tree',againstMain:false});
  h.pending[1].resolve({...changes,selected:'tree'});
  await tick();
  assert.equal(h.get('git-scope').textContent,'Index → working tree · git diff');
  assert.equal(h.buttons()[0].attrs['aria-current'],'true');
});

test('bilingual Git filters intersect group and change codes without rerunning Git or mixing index and tree IDs',async()=>{
  const h=await opened({...changes,files:[
    changes.files[0],{id:'link',kind:'unstaged',status:'T',path:'tools/link'},
    changes.files[1],{id:'add',kind:'staged',status:'A',path:'src/added.rs'},
    {id:'delete',kind:'staged',status:'D',path:'src/old.rs'},...changes.files.slice(2),
  ]});
  const patch=h.get('git-patch').children;
  for(const [value,expected] of [
    ['IS:staged,unstaged STATUS:m',['unstaged','staged']],
    ['状态：已暂存、未跟踪 -变更：修改，删除',['staged','untracked']],
    ['is:conflict status:U',['conflict']],
    ['状态:冲突,未跟踪 变更：未跟踪、冲突',['untracked','conflict']],
    ['status:?,T -is:untracked',['unstaged']],
    ['变更：类型变更',['unstaged']],
    ['is:staged status:added,deleted',['staged','staged']],
    ['is:staged -status:M,A,D',[]],
    ['index',[]],
  ]){
    h.input(value);
    assert.deepEqual(h.buttons().map(button=>button.dataset.kind),expected,value);
    assert.equal(h.get('git-filter').attrs['aria-invalid'],'false');
  }
  const group=h.get('git-kind');
  group.value='staged';group.handlers.change();
  h.input('状态：未暂存 变更：修改');
  assert.equal(h.buttons().length,0);
  h.input('is:staged,unstaged status:modified');
  assert.equal(h.buttons().length,1);
  assert.equal(h.buttons()[0].attrs['aria-current'],'true');
  assert.equal(h.get('git-patch').children,patch);
  assert.equal(h.pending.length,1);
  h.get('git-filter').focus();h.key('Enter');
  assert.deepEqual(h.pending[1].args,{owner:h.active,fileId:'index',againstMain:false});
});

test('quoted paths, exact directory boundaries and compound filename suffixes stay local',async()=>{
  const names=['src/Client A/tools/Index.d.TS','src/Client AB/index.ts','Src/Client A/test.日志',
    'src/file.ts/README','src/Client A/entry.ts','.env','is:staged','-notice.md','src/Client/A/test.日志'];
  const h=await opened({...changes,files:names.map((path,i)=>({id:String(i),kind:'untracked',status:'?',path}))});
  for(const [query,ids] of [
    ['dir:"src/Client A" ext:ts',[0,4]],
    ['目录：「./src/Client A/」 后缀：.d.ts',[0]],
    ['dir:src -dir:“src/Client A” ext:ts,日志',[1,8]],
    ['dir:. -ext:md',[5,6]],['dir:./',[5,6,7]],
    ['目录：Src 扩展名：日志',[2]],['dir:src ext:ts -ext:d.ts',[1,4]],
    ['"client a/" -tools',[2,4]],['ext:env',[]],['ext:ts',[0,1,4]],
    ['"is:staged"',[6]],['"-notice"',[7]],['Client -test -entry',[0,1]],
    ['client　a　日志',[2,8]],
  ]){
    h.input(query);
    assert.deepEqual(h.buttons().map(b=>b.title),ids.map(i=>names[i]),query);
  }
  h.input('ext:d.ts');
  const button=h.buttons()[0],path=button.children[1];
  assert.ok(button.attrs['aria-label'].endsWith(names[0]));
  assert.equal(path.children[0].textContent,'src/Client A/tools/');
  assert.equal(path.children[1].children[0].textContent,'Index.d.TS');
  assert.equal(h.pending.length,1);
});

test('invalid Git filters cannot expose fallback results or authorize a stale file click',async()=>{
  const h=await opened({...changes,limited:true}),field=h.get('git-filter');
  const stale=h.buttons()[0];
  field.focus();
  for(const query of ['ext:', 'ext:rs,', '-ext:.ts,,txt','ext:../rs','-ext:.','ext:*.rs',
      'is:staged,unknown','-状态：未暂存，','status:??','变更：新增、未知','dir:../src','dir:/src',
      'dir:a//b','dir:"missing quote','目录：「未闭合','"x"tail','ext:rs '.repeat(17),'x'.repeat(513)]){
    h.input(query);
    assert.equal(h.buttons().length,0,query);
    assert.equal(field.attrs['aria-invalid'],'true',query);
    const [error,notice]=h.get('git-files').children;
    assert.equal(error.id,field.attrs['aria-describedby']);
    assert.equal(error.attrs.role,'status');
    assert.match(notice.textContent,/512/);
    stale.handlers.click();h.key('Enter');
    assert.equal(h.pending.length,1);
  }
  h.input('ext:rs');
  assert.equal(h.buttons().length,3);
  assert.equal(field.attrs['aria-describedby'],undefined);
  h.input('status:bad');
  h.change(null);
  assert.equal(field.attrs['aria-invalid'],undefined);
  assert.equal(field.attrs['aria-describedby'],undefined);
  assert.equal(field.value,'');
});

test('Home and End reveal a focused Git file again without selecting a new preview',async()=>{
  const h=await opened(),buttons=h.buttons();
  h.get('git-filter').focus();
  for(const [key,button] of [['End',buttons.at(-1)],['Home',buttons[0]]]){
    assert.ok(h.key(key,{ctrlKey:true}));
    assert.equal(h.document.activeElement,button);
    h.key(key,{repeat:true});
    assert.equal(button.scroll,undefined);
    h.key(key);
    assert.deepEqual(button.scroll,{block:'nearest'});
  }
  assert.equal(h.pending.length,1);
});

test('page navigation follows rendered file offsets, never loads a preview and respects editing and IME',async()=>{
  const h=await opened(),field=h.get('git-filter'),files=h.get('git-files');
  h.input('ext:rs,md');
  const buttons=h.buttons(),offsets=[22,76,111,348];
  buttons.forEach((button,i)=>button.offsetTop=offsets[i]);
  files.clientHeight=95;
  field.focus();
  assert.equal(h.key('PageDown'),true);
  assert.equal(h.document.activeElement,buttons[2]);
  h.key('PageDown');h.key('PageDown');
  assert.equal(h.document.activeElement,buttons[3]);
  h.key('PageUp');
  assert.equal(h.document.activeElement,buttons[2]);
  files.clientHeight=40;
  h.key('PageUp');
  assert.equal(h.document.activeElement,buttons[1]);
  h.key('PageUp');h.key('PageUp');
  assert.equal(h.document.activeElement,buttons[0]);
  field.focus();
  assert.equal(h.key('End'),false);
  for(const extra of [{altKey:true},{metaKey:true},{ctrlKey:true},{shiftKey:true},
      {isComposing:true},{keyCode:229},{getModifierState:()=>true}])assert.equal(h.key('PageDown',extra),false);
  assert.equal(h.document.activeElement,field);
  assert.ok(h.key('End',{ctrlKey:true}));
  assert.equal(h.document.activeElement,buttons.at(-1));
  h.key('Home',{ctrlKey:true});
  assert.equal(h.document.activeElement,buttons[0]);
  assert.equal(h.pending.length,1);
  field.focus();field.handlers.compositionstart();
  h.input('状态：已暂存');
  field.handlers.compositionend({data:''});
  h.key('PageDown');h.key('End',{ctrlKey:true});h.key('Enter');
  assert.equal(h.document.activeElement,field);
  assert.equal(h.pending.length,1);
  field.handlers.keyup({isComposing:false});
  h.key('PageDown');h.key('Enter');
  assert.equal(h.pending[1].args.fileId,'index');
});

test('Ctrl+F, arrows and Home/End only move focus until Enter, including during asynchronous updates',async()=>{
  const h=await opened(),input=h.get('git-filter');
  assert.ok(h.key('f',{ctrlKey:true}));
  assert.equal(h.document.activeElement,input);
  assert.ok(input.selected);
  assert.equal(h.key('Home'),false);
  h.key('ArrowUp');
  assert.equal(h.document.activeElement,h.buttons().at(-1));
  h.key('Home');
  assert.equal(h.document.activeElement,h.buttons()[0]);
  h.key('End');
  h.key('ArrowDown');
  h.key('Enter',{repeat:true});
  assert.equal(h.pending.length,1);
  h.key('Enter');
  assert.equal(h.pending[1].args.fileId,'tree');
  h.key('ArrowUp');
  h.pending[1].resolve({...changes,selected:'tree'});
  await tick();
  assert.equal(h.document.activeElement,h.buttons().at(-1));
  h.key('f',{ctrlKey:true});
  h.input('<new>');
  h.key('Enter');
  assert.equal(h.pending[2].args.fileId,'added');
});

test('refresh and earlier file replies keep the latest filters, truncation notice and no-match state',async()=>{
  const h=await opened();
  const retired=h.buttons()[0];
  h.get('git-filter').focus();
  h.input('.rs');
  h.key('F5');
  h.key('F5');
  assert.equal(h.pending.length,2);
  h.key('Enter');
  h.input('missing');
  h.pending[2].resolve({...changes,limited:true,selected:'tree'});
  await tick();
  h.pending[1].resolve(snapshot);
  await tick();
  assert.equal(h.get('git-filter').value,'missing');
  assert.equal(h.get('git-matches').textContent,'0 / 4');
  assert.deepEqual(h.get('git-files').children.map(row=>row.textContent),[
    'No matching paths.','Showing the first 512 changes.']);
  h.key('Enter');
  h.input('');
  retired.handlers.click();
  assert.equal(h.pending.length,3);
  h.input('src');
  h.key('F5');
  h.pending[3].reject(new Error('Git changed.'));
  await tick();
  assert.equal(h.get('git-filter').value,'src');
  assert.equal(h.get('git-message').textContent,'Git changed.');
  assert.equal(h.buttons().length,0);
  assert.equal(h.get('git-filename').textContent,'');
  assert.equal(h.get('git-refresh').disabled,false);
});

test('preedit and the GTK commit gap suppress stale clicks and keys, privacy retires the filter',async()=>{
  const h=await opened(),input=h.get('git-filter');
  input.focus();
  input.handlers.compositionstart();
  h.input('位置');
  assert.equal(h.buttons().length,4);
  input.handlers.compositionend({data:''});
  assert.equal(h.key('Escape'),true);
  h.input('位置 Map');
  h.key('Enter');
  h.key('F5');
  h.buttons()[0].handlers.click();
  assert.equal(h.pending.length,1);
  input.handlers.keyup({isComposing:false});
  assert.equal(h.buttons().length,2);
  const kind=h.get('git-kind');
  kind.value='staged';kind.handlers.change();
  h.key('Enter',{keyCode:229});
  h.key('Enter',{isComposing:true});
  assert.equal(h.pending.length,1);
  h.key('Enter');
  assert.equal(h.pending[1].args.fileId,'index');
  h.change(null);
  h.pending[1].resolve(changes);
  await tick();
  assert.equal(input.value,'');
  assert.equal(kind.value,'');
  assert.equal(h.get('git-matches').textContent,'');
  assert.equal(h.buttons().length,0);
});

test('blur without compositionend keeps Git review locked for 180 ms then uses the final path',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const h=await opened(),input=h.get('git-filter');
  input.focus();
  input.handlers.compositionstart();
  h.input('位置');
  input.handlers.blur();
  const stale=h.buttons()[0];
  stale.focus();
  t.mock.timers.tick(179);
  h.input('<new>');
  stale.handlers.click();
  h.key('Enter');
  h.key('F5');
  assert.equal(h.pending.length,1);
  assert.equal(h.buttons().length,4);
  t.mock.timers.tick(1);
  assert.deepEqual(h.buttons().map(button=>button.title),['<new>.md']);
  input.focus();
  assert.ok(h.key('Enter'));
  assert.equal(h.pending[1].args.fileId,'added');
});

test('a pending blur recovery cannot finish preedit in a reopened Git review',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const h=await opened(),input=h.get('git-filter');
  input.focus();
  input.handlers.compositionstart();
  h.input('位置');
  input.handlers.blur();
  t.mock.timers.tick(90);
  h.get('git-dismiss').handlers.click();
  h.review.open();
  h.pending[1].resolve(changes);
  await tick();
  assert.equal(input.value,'');
  input.focus();
  h.input('src');
  assert.equal(h.buttons().length,2);
  input.handlers.compositionstart();
  h.input('other');
  t.mock.timers.tick(90);
  h.key('Enter');
  assert.equal(h.pending.length,2);
  assert.equal(h.buttons().length,2);
  input.handlers.compositionend({data:'other'});
  assert.ok(h.key('Enter'));
  assert.equal(h.pending[2].args.fileId,'both');
});

test('closing Git changes keeps the dismissal key out of the terminal without reserving other Enter actions',async()=>{
  const h=await opened();
  const dismiss=h.get('git-dismiss');
  h.get('git-filter').focus();
  assert.ok(h.key('Enter'));
  assert.equal(h.key('Enter',{target:h.get('git-refresh')}),false);
  dismiss.focus();
  assert.equal(h.key(' '),false);
  for(const key of ['Enter','Escape']){
    for(const guard of [{isComposing:true},{keyCode:229},{defaultPrevented:true}])h.key(key,guard);
    assert.ok(h.key(key,{repeat:true}));
  }
  assert.deepEqual(h.held,[]);
  for(const code of ['Enter','NumpadEnter','Escape']){
    const key=code==='Escape'?'Escape':'Enter';
    assert.equal(h.key(key,{code,shiftKey:true}),false);
    assert.deepEqual(h.held.splice(0),[code]);
  }
});

test('Esc in the path filter closes review while the group selector and IME keep native Esc handling',async()=>{
  const h=await opened();
  h.get('git-kind').focus();
  assert.equal(h.key('Escape'),false);
  assert.deepEqual(h.held.splice(0),['Escape']);
  h.get('git-filter').focus();
  h.input('track');
  assert.equal(h.key('Escape',{isComposing:true}),false);
  assert.equal(h.get('git-changes').open,true);
  assert.ok(h.key('Escape'));
  assert.deepEqual(h.held,['Escape']);
  assert.equal(h.get('git-changes').open,false);
  assert.equal(h.focused(),1);
  h.review.open();
  assert.equal(h.get('git-filter').value,'');
});

test('refresh keeps shortcuts inside Git review when the focused control becomes unavailable',async()=>{
  const h=await opened(),input=h.get('git-filter');
  for(const control of ['git-refresh','git-baseline','git-next','git-previous','body']){
    const button=control==='body'?h.document.body:h.get(control);
    button.focus();
    if(control==='git-refresh'||control==='git-baseline')button.handlers.click();
    else if(control==='body')h.get('git-refresh').handlers.click();
    else h.key('F5');
    assert.equal(h.document.activeElement,input,control);
    assert.equal(h.get('git-refresh').disabled,true);
    h.pending.at(-1).resolve({...snapshot,patch:snapshot.patch+'@@ -4 +4 @@\n-before\n+after\n'});
    await tick();
    assert.equal(h.document.activeElement,input);
    assert.ok(h.key('f',{ctrlKey:true}));
  }
});

test('a failed Git read retires focus with the file list but leaves unrelated controls alone',async()=>{
  const h=await opened(),input=h.get('git-filter'),kind=h.get('git-kind');
  h.buttons()[0].focus();
  h.key('F5');
  assert.equal(h.document.activeElement,h.buttons()[0]);
  h.pending.at(-1).reject(new Error('The file is gone.'));
  await tick();
  assert.equal(h.document.activeElement,input);
  assert.equal(h.buttons().length,0);
  h.key('F5');
  kind.focus();
  h.pending.at(-1).reject(new Error('Git failed.'));
  await tick();
  assert.equal(h.document.activeElement,kind);
});

test('diff search uses literal Unicode text and preserves displayed offsets and change kinds',()=>{
  const {rows}=patchLines('@@ -1,2 +1,2 @@\n-İ🧭 MäP[1].中\n+🧭 mäp[1].中 MäP[1].中\n MäP[1].中\n');
  const term='MäP[1].中';
  const matches=(...options)=>findPatchMatches(rows,term,...options).hits.map(({row,start,end})=>
    [row.kind,start,row.text.slice(start,end)]);
  assert.deepEqual(matches('remove'),[['remove',5,term]]);
  assert.deepEqual(matches('add'),[['add',4,'mäp[1].中'],['add',13,term]]);
  assert.deepEqual(matches('all',true),[['remove',5,term],['add',13,term],['context',1,term]]);
  assert.equal(findPatchMatches(rows,'[1].').hits.length,4);
  assert.equal(findPatchMatches(rows,'🧭').hits.length,2);
  const special='\\.*+?^$()[]{}|';
  assert.equal(findPatchMatches([{text:special}],special).hits.length,1);
});

test('diff search reports only visible rows and caps dense matches without treating the exact limit as clipped',()=>{
  const {rows}=patchLines('@@ -1 +1 @@\n-old\n+new\n',2);
  assert.equal(findPatchMatches(rows,'new').hits.length,0);
  for(const query of ['','x'.repeat(513)])assert.equal(findPatchMatches([{text:'x'.repeat(520)}],query).hits.length,0);
  const dense=[{text:'a'.repeat(4096)}];
  assert.equal(findPatchMatches(dense,'a').truncated,false);
  const result=findPatchMatches([...dense,{text:'a'}],'a');
  assert.equal(result.hits.length,4096);
  assert.ok(result.truncated);
});

const twoHunks={...changes,patch:'@@ -1 +1 @@\n-Old value\n+New value\n@@ -50 +50 @@\n-Old\n+VALUE\n'};
async function withDiff(defaultView){
  const h=harness(defaultView);
  h.review.open();
  h.pending[0].resolve(twoHunks);
  await tick();
  const find=id=>h.get('git-find-'+id);
  const query=value=>{find('query').value=value;find('query').handlers.input({});};
  return {...h,find,query,count:()=>find('count').textContent};
}

test('F3 and Enter wrap in the active diff without opening files or changing the path filter',async()=>{
  const h=await withDiff(),{get,find,key}=h;
  h.input('other');
  const lines=get('git-patch').children;
  assert.equal(key('F3',{ctrlKey:true}),false);
  assert.ok(key('F3'));
  assert.equal(h.document.activeElement,find('query'));
  h.query('value');
  assert.equal(h.count(),'1/3');
  assert.equal(lines[1].children[0].children[1].textContent,'value');
  key('F3',{shiftKey:true});
  assert.equal(h.count(),'3/3');
  assert.equal(lines[5].children[0].children[1].textContent,'VALUE');
  key('Enter');
  key('F3',{repeat:true});
  assert.equal(h.count(),'1/3');
  find('next').handlers.click();
  assert.equal(h.count(),'2/3');
  find('scope').value='add';find('scope').handlers.change();
  assert.equal(h.count(),'1/2');
  find('case').handlers.click();
  assert.equal(h.count(),'1/1');
  assert.equal(get('git-filter').value,'other');
  assert.ok(key('Escape'));
  assert.equal(h.document.activeElement,get('git-patch'));
  assert.equal(get('git-changes').open,true);
  assert.equal(get('git-find').hidden,true);
  assert.equal(get('git-patch').children,lines);
  assert.equal(h.pending.length,1);
});

test('Git Find reveals the bar and explicit match steps without moving the panel on input',async()=>{
  const h=await withDiff(),{get,find,key}=h;
  const patch=get('git-patch'),nearest={block:'nearest',inline:'nearest'};
  key('F3');
  assert.deepEqual(get('git-find').scroll,{block:'start',inline:'nearest'});
  h.query('value');
  assert.equal(patch.scroll,undefined);
  key('F3',{isComposing:true});
  assert.equal(patch.scroll,undefined);
  key('F3');
  assert.deepEqual(patch.scroll,nearest);
  assert.equal(h.document.activeElement,find('query'));
  patch.scroll=undefined;
  find('previous').handlers.click();
  assert.deepEqual(patch.scroll,nearest);
  patch.scroll=undefined;
  key('Escape');
  assert.equal(h.document.activeElement,patch);
  assert.deepEqual(patch.scroll,nearest);
});

test('F7 moves between Git hunks and leaves match navigation and input method keys independent',async()=>{
  const h=await withDiff();
  const lines=h.get('git-patch').children;
  assert.ok(h.key('F7'));
  assert.equal(lines[3].scroll.block,'start');
  assert.equal(h.get('git-position').textContent,'2 / 2');
  for(const option of [{ctrlKey:true},{keyCode:229},{isComposing:true},{altKey:true}]){
    assert.equal(h.key('F7',option),false);
  }
  assert.ok(h.key('F7',{shiftKey:true}));
  assert.equal(h.get('git-position').textContent,'1 / 2');
  assert.equal(h.pending.length,1);
});

test('resizing reuses the highlighted range and owner retirement disconnects it',async()=>{
  const highlights=new Map();
  let layout,observed;
  const h=await withDiff({
    CSS:{highlights},Highlight:class { constructor(range){this.range=range;} },
    ResizeObserver:class {
      constructor(callback){layout=callback;}
      observe(element){observed=element;}
      disconnect(){observed=null;}
    },
  });
  const patch=h.get('git-patch'),body=patch.children[2].children[0];
  body.firstChild={length:body.textContent.length};
  Object.assign(patch,{clientHeight:100,clientWidth:200,scrollLeft:0,scrollTop:0,
    getBoundingClientRect:()=>({left:10,top:20})});
  let rect={left:30,top:40,width:30,height:20};
  h.document.createRange=()=>({
    setStart(node,at){assert.equal(node,body.firstChild);assert.equal(at,1);},
    setEnd(node,at){assert.equal(node,body.firstChild);assert.equal(at,4);},
    getBoundingClientRect:()=>rect,
  });
  h.key('F3');h.query('missing');
  assert.equal(layout,undefined);
  h.query('new');
  const active=highlights.get('aether-git-hit');
  assert.ok(active);
  assert.equal(observed,patch);
  assert.equal(patch.scrollLeft,0);
  rect={...rect,left:410,top:520};
  layout();
  assert.equal(patch.scrollLeft,315);
  assert.equal(patch.scrollTop,460);
  assert.equal(highlights.get('aether-git-hit'),active);
  h.change(null);
  layout();
  assert.equal(highlights.size,0);
  assert.equal(observed,null);
  assert.equal(patch.scrollLeft,315);
});

test('changing previews keeps the local find options and retires both text and results on owner change',async()=>{
  const h=await withDiff();
  h.find('toggle').handlers.click();
  h.query('value');
  h.find('scope').value='remove';h.find('scope').handlers.change();
  assert.equal(h.count(),'1/1');
  h.buttons()[2].handlers.click();
  assert.equal(h.count(),'');
  assert.equal(h.find('next').disabled,true);
  h.pending[1].resolve({...snapshot,patch:'@@ -1 +1 @@\n-no\n+value\n'});
  await tick();
  assert.equal(h.find('scope').value,'remove');
  assert.equal(h.count(),'0/0');
  h.key('F5');
  h.change(null);
  h.pending[2].resolve(twoHunks);
  await tick();
  assert.equal(h.find('scope').value,'all');
  assert.equal(h.find('query').value,'');
  assert.equal(h.count(),'');
  assert.equal(h.get('git-find').hidden,true);
  assert.equal(h.get('git-patch').children.length,0);
});

test('a late GTK commit cannot navigate stale matches or trigger Git through an input shortcut',async()=>{
  const h=await withDiff();
  h.key('F3');
  h.query('New');
  const field=h.find('query');
  field.handlers.compositionstart();
  field.handlers.compositionend({data:''});
  h.query('old');
  for(const key of ['Enter','F3','F5','F7'])h.key(key);
  assert.equal(h.key('Escape'),true);
  assert.equal(h.count(),'');
  assert.equal(h.find('previous').disabled,true);
  assert.equal(h.get('git-find').hidden,false);
  assert.equal(h.pending.length,1);
  field.handlers.keyup({isComposing:false});
  assert.equal(h.count(),'1/2');
  h.key('Enter',{shiftKey:true});
  assert.equal(h.count(),'2/2');
});

test('F6 and the split control switch layouts without losing search, hunk or file selection',async()=>{
  const h=await withDiff(),{get,key}=h;
  const patch=get('git-patch'),lines=patch.children;
  assert.deepEqual(lines.map(line=>line.style.gridRow),['1','2','2','3','4','4']);
  key('F7');key('F3');h.query('value');key('F3');
  const mark=lines[2].children[0].children[1];
  assert.ok(key('F6'));
  assert.equal(patch.dataset.split,'true');
  assert.equal(patch.attrs['aria-label'],'Side-by-side diff');
  assert.equal(get('git-split').attrs['aria-pressed'],'true');
  key('F6',{repeat:true});
  assert.equal(patch.dataset.split,'true');
  assert.equal(h.count(),'2/3');
  assert.equal(get('git-position').textContent,'2 / 2');
  assert.equal(h.document.activeElement,get('git-find-query'));
  for(const option of [{isComposing:true},{keyCode:229},{ctrlKey:true},{altKey:true},{shiftKey:true}])
    assert.equal(key('F6',option),false);
  get('git-split').handlers.click();
  assert.equal(patch.dataset.split,'false');
  assert.equal(get('git-split').attrs['aria-pressed'],'false');
  assert.equal(patch.attrs['aria-label'],'Unified diff');
  assert.equal(patch.children,lines);
  assert.equal(lines[2].children[0].children[1],mark);
  assert.equal(h.pending.length,1);
  assert.equal(h.buttons()[1].attrs['aria-current'],'true');
});

test('split diff find reveals the match in its own column and preserves the other column',async()=>{
  const h=await withDiff(),patch=h.get('git-patch');
  h.key('F6');h.key('F3');h.query('new');
  const old=patch.children[1].children[0],body=patch.children[2].children[0];
  old.scrollLeft=20;
  Object.assign(body,{scrollWidth:900,clientWidth:180,scrollLeft:0,getBoundingClientRect:()=>({left:220})});
  Object.assign(patch,{clientHeight:100,clientWidth:400,scrollLeft:0,scrollTop:0,
    getBoundingClientRect:()=>({left:0,top:20})});
  body.children[1].getBoundingClientRect=()=>({left:850-body.scrollLeft,top:220,width:30,height:20});
  h.get('git-wrap').handlers.click();
  assert.equal(body.scrollLeft,555);
  assert.equal(old.scrollLeft,20);
  assert.equal(patch.scrollLeft,0);
  assert.equal(patch.scrollTop,160);
});

test('switching layouts in the middle of a large hunk anchors the first visible line',async()=>{
  const h=await withDiff(),patch=h.get('git-patch');
  const line=patch.children[2];
  Object.assign(patch,{clientWidth:500,scrollTop:350,getBoundingClientRect:()=>({left:20,top:50})});
  line.getBoundingClientRect=()=>({top:patch.dataset.split==='true'?128:46});
  h.document.elementFromPoint=()=>({closest:()=>line});
  h.key('F6');
  assert.equal(patch.scrollTop,432);
  h.key('F6');
  assert.equal(patch.scrollTop,350);
});

test('unwrapping a many-screen line keeps that line in view when the old offset no longer exists',async()=>{
  const h=await withDiff(),patch=h.get('git-patch'),line=patch.children[1];
  Object.assign(patch,{clientWidth:500,scrollTop:600,getBoundingClientRect:()=>({left:20,top:50})});
  patch.dataset.wrap='true';
  line.getBoundingClientRect=()=>({top:-523,height:patch.dataset.wrap==='true'?1428:21});
  h.document.elementFromPoint=()=>({closest:()=>line});
  h.get('git-wrap').handlers.click();
  assert.equal(patch.scrollTop,27);
});

test('diff addresses resolve displayed sides, gaps, headers and edited text without guessing truncated ranges',()=>{
  const {rows}=patchLines('@@ -9,2 +8,2 @@ 函数甲\n 上下文\n-旧值\n+新值\n@@ -20,0 +19,3 @@\n+新值.*\n+another\n+last',6);
  const jump=q=>patchDestinations(rows,q).targets;
  assert.deepEqual(jump('').map(t=>[t.oldStart,t.oldEnd,t.newStart,t.newEnd,t.added,t.removed]),
    [[9,10,8,9,1,1],[undefined,undefined,19,19,1,0]]);
  assert.deepEqual(['-9','−10','9',' +09 ','#2','19'].map(q=>jump(q)[0].index),[1,2,3,3,4,5]);
  for(const q of ['-19','20','0','#0','#3','15','上下文','9007199254740993'])assert.deepEqual(jump(q),[]);
  assert.equal(jump('函数甲')[0].index,0);
  assert.deepEqual(jump('值').map(t=>t.index),[2,5]);
  assert.equal(jump('.*')[0].index,5);
  assert.equal(jump('.*')[0].offset,3);
  assert.equal(jump('#2')[0].snippet,'+新值.*');
  assert.equal(jump('-10')[0].snippet,'-旧值');
});

function jumpControls(h){
  const dialog=h.get('git-jump'),field=h.get('git-jump-query'),list=h.get('git-jump-list');
  function press(key,options={}){
    let prevented=false;
    dialog.handlers.keydown({key,target:h.document.activeElement,...options,preventDefault(){prevented=true;}});
    return prevented;
  }
  function type(value){field.value=value;field.handlers.input({});}
  return {dialog,field,list,press,type,open:()=>h.key('g',{ctrlKey:true})};
}

test('Ctrl+G preserves the find query, switches the layout anchor and returns to F3 and F7',async()=>{
  const h=await withDiff(),{dialog,field,list,press,type,open}=jumpControls(h);
  const patch=h.get('git-patch'),lines=patch.children;
  h.key('F3');h.query('value');
  assert.equal(h.count(),'1/3');
  assert.ok(open());
  assert.equal(h.document.activeElement,field);
  assert.equal(list.children.length,2);
  assert.equal(list.children[0].id,field.attrs['aria-activedescendant']);
  type('42');
  assert.equal(list.children.length,0);
  assert.match(h.get('git-jump-count').textContent,/not in this preview/);
  press('Enter');
  assert.equal(dialog.open,true);
  assert.ok(press('Escape'));
  assert.equal(h.document.activeElement,h.find('query'));
  assert.equal(field.value,'');
  assert.equal(h.get('git-changes').open,true);
  open();type('-50');
  press('Enter',{repeat:true});
  assert.equal(dialog.open,true);
  press('Enter');
  assert.equal(dialog.open,false);
  assert.equal(h.document.activeElement,patch);
  assert.equal(lines[4].dataset.jump,'true');
  assert.equal(h.get('git-position').textContent,'2 / 2');
  lines[4].scroll=null;
  h.key('F6');
  assert.equal(lines[4].scroll.block,'center');
  assert.equal(h.find('query').value,'value');
  h.key('F3');
  assert.equal(h.count(),'2/3');
  assert.equal(lines[4].dataset.jump,undefined);
  open();type('NEW VALUE');
  list.children[0].handlers.click();
  assert.equal(lines[2].dataset.jump,'true');
  h.key('F7');
  assert.equal(lines[2].dataset.jump,undefined);
  assert.equal(h.get('git-position').textContent,'2 / 2');
  assert.equal(patch.children,lines);
  assert.equal(h.pending.length,1);
});

test('change picker pages a dense diff, starts on the current hunk and ignores stale choices',async()=>{
  const patch=Array.from({length:2500},(_,i)=>'@@ -0,0 +'+(i+1)+' @@\n+<x>\n').join('');
  const h=await opened({...snapshot,patch}),{field,list,press,type,open}=jumpControls(h);
  open();
  const first=list.children[0];
  assert.equal(list.children.length,8);
  assert.equal(first.attrs['aria-setsize'],'2500');
  press('PageDown');
  assert.equal(list.children[0].attrs['aria-posinset'],'9');
  press('End',{ctrlKey:true});
  assert.equal(list.children.at(-1).attrs['aria-selected'],'true');
  assert.equal(list.children.at(-1).children.at(-1).textContent,'+<x>');
  press('ArrowUp');
  press('Enter');
  assert.equal(h.get('git-position').textContent,'2499 / 2500');
  open();
  assert.equal(field.attrs['aria-activedescendant'],'git-destination-2498');
  type('#1');
  first.handlers.click();
  assert.equal(h.get('git-jump').open,true);
  list.children[0].handlers.click();
  assert.equal(h.get('git-position').textContent,'1 / 2500');
  assert.equal(h.pending.length,1);
});

test('jump waits for IME commit and purges open choices on privacy, refresh and non-text previews',async()=>{
  const h=await opened(),{dialog,field,list,press,type,open}=jumpControls(h);
  assert.equal(h.key('g',{ctrlKey:true,altKey:true}),false);
  assert.equal(h.key('g',{ctrlKey:true,isComposing:true}),false);
  h.key('g',{ctrlKey:true,repeat:true});
  assert.equal(dialog.open,false);
  open();
  const stale=list.children[0];
  field.handlers.compositionstart();
  type('中');
  press('Enter');press('Escape');stale.handlers.click();
  assert.equal(dialog.open,true);
  field.handlers.compositionend({data:'中'});
  assert.equal(list.children.length,0);
  h.get('git-refresh').handlers.click();
  assert.equal(dialog.open,false);
  assert.equal(field.value,'');
  assert.equal(h.get('git-jump-toggle').disabled,true);
  h.pending[1].resolve({...snapshot,patch:'Binary files a/x and b/x differ\n'});
  await tick();
  open();
  assert.equal(dialog.open,false);
  h.get('git-refresh').handlers.click();
  h.pending[2].resolve(snapshot);
  await tick();
  open();type('<b>');
  assert.equal(list.children.length,1);
  h.change(null);stale.handlers.click();
  assert.equal(dialog.open,false);
  assert.equal(field.value,'');
  assert.equal(list.children.length,0);
  assert.equal(h.get('git-jump-file').textContent,'');
  assert.equal(h.get('git-jump-count').textContent,'');
  assert.equal(h.focused(),0);
});

test('a jump survives resize even when scroll fires first, and releases the anchor on manual scroll',async()=>{
  let resize,observed;
  const h=await withDiff({ResizeObserver:class {
    constructor(callback){resize=callback;}
    observe(node){observed=node;}
    disconnect(){observed=null;}
  }});
  const {open,type,press}=jumpControls(h),patch=h.get('git-patch');
  const line=patch.children[2],filter=h.get('git-filter');
  filter.focus();open();press('Escape');
  assert.ok(h.key('Escape',{repeat:true}));
  assert.equal(h.get('git-changes').open,true);
  assert.equal(h.document.activeElement,filter);
  Object.assign(patch,{clientHeight:120,clientWidth:640,getBoundingClientRect:()=>({top:0,bottom:120})});
  let top=0,shown=0;
  line.scrollIntoView=()=>{top=20;shown++;};
  line.getBoundingClientRect=()=>({top,bottom:top+18});
  patch.children[0].getBoundingClientRect=()=>({top:0,bottom:15});
  open();type('new');press('Enter');
  assert.equal(observed,patch);
  top=300;patch.clientWidth=290;
  patch.handlers.scroll();
  assert.equal(line.dataset.jump,'true');
  assert.equal(top,20);
  resize();
  assert.equal(shown,2);
  patch.clientWidth=810;top=-500;
  resize();
  assert.equal(top,20);
  top=700;patch.handlers.scroll();
  assert.equal(line.dataset.jump,undefined);
  assert.equal(observed,null);
  resize();
  assert.equal(top,700);
});

const spread={...changes,selected:'tree',patch:'@@ -1,4 +1,4 @@\n-start\n+begin\n a\n b\n c\n@@ -23,4 +23,4 @@\n x\n y\n z\n-old\n+last\n'};
const expanded={...spread,patch:'@@ -1,26 +1,26 @@\n-start\n+begin\n a\n b\n c\n'+' context\n'.repeat(18)+' x\n y\n z\n-old\n+last\n'};
const compact={...spread,patch:'@@ -1 +1 @@\n-start\n+begin\n@@ -26 +26 @@\n-old\n+last\n'};

function setContext(h,size){
  const control=h.get('git-context');
  control.value=String(size);
  control.handlers.change();
}

test('context suggestions use the nearest edit on either side including zero-length ranges',()=>{
  const {rows}=patchLines(spread.patch);
  const size=q=>contextExpansion(rows,q,3)?.size;
  assert.deepEqual(['5','-11','−15','+16'].map(size),[10,10,30,10]);
  for(const q of ['0','3','#2','abc','250','9e1','9007199254740999'])assert.equal(size(q),undefined);
  const insertion=patchLines('@@ -12,0 +13,2 @@\n+x\n+y\n').rows;
  assert.deepEqual(contextExpansion(insertion,'-12',0),{side:'left',line:12,size:3});
  assert.equal(contextExpansion(insertion,'-13',0).size,3);
  assert.equal(contextExpansion(insertion,'-16',0).size,10);
  const deletion=patchLines('@@ -31,3 +30,0 @@\n-a\n-b\n-c\n').rows;
  assert.equal(contextExpansion(deletion,'+34',0).size,10);
  assert.equal(contextExpansion(deletion,'+31',0).size,3);
  assert.equal(contextExpansion(deletion,'+130',30).size,100);
  assert.equal(contextExpansion(deletion,'+131',30),null);
  assert.equal(contextExpansion(deletion,'+31',100),null);
});

test('a missing line only reads more after explicit confirmation, keeps filters and restores the exact line',async()=>{
  const h=await opened(spread);
  const {open,field,type,press,dialog}=jumpControls(h);
  const button=h.get('git-jump-expand'),context=h.get('git-context'),patch=h.get('git-patch');
  assert.equal(context.value,'3');
  h.input('only-other');
  h.key('F6');
  open();type('−15');press('Enter');
  assert.equal(h.pending.length,1);
  assert.match(button.textContent,/±30.*old line 15/);
  field.handlers.compositionstart();
  button.handlers.click();
  assert.equal(h.pending.length,1);
  field.handlers.compositionend({data:'15'});
  field.value='17';
  button.handlers.click();
  assert.equal(h.pending.length,1);
  type('−15');button.handlers.click();
  assert.equal(dialog.open,false);
  assert.equal(context.disabled,true);
  assert.equal(button.textContent,'');
  assert.deepEqual(h.pending[1].args,{owner:h.active,fileId:'tree',againstMain:false,contextLines:30});
  setContext(h,100);
  assert.equal(h.pending.length,2);
  assert.equal(context.value,'30');
  h.pending[1].resolve(expanded);
  await tick();
  const selected=patch.children.find(row=>row.dataset.jump);
  assert.equal(selected.dataset.old,15);
  assert.equal(patch.dataset.split,'true');
  assert.equal(h.document.activeElement,patch);
  assert.equal(h.get('git-filter').value,'only-other');
  assert.equal(h.get('git-position').textContent,'1 / 1');
  assert.equal(context.disabled,false);
  setContext(h,0);
  h.pending[2].resolve(compact);
  await tick();
  assert.equal(patch.children.some(row=>row.dataset.jump),false);
  assert.equal(h.get('git-position').textContent,'1 / 2');
});

test('context keeps the current match by coordinate when groups merge or split',async()=>{
  const h=await opened(spread);
  const query=h.get('git-find-query'),count=h.get('git-find-count');
  h.key('F3');
  query.value=' ';
  query.handlers.input({});
  assert.equal(count.textContent,'1/12');
  h.key('F3',{shiftKey:true});
  assert.equal(count.textContent,'12/12');
  setContext(h,30);
  h.pending[1].resolve(expanded);
  await tick();
  assert.equal(count.textContent,'27/27');
  assert.equal(query.value,' ');
  setContext(h,3);
  h.pending[2].resolve(spread);
  await tick();
  assert.equal(count.textContent,'12/12');
});

test('untracked previews only expose context for main, rejecting invalid sizes or stale replies',async()=>{
  const h=await opened(snapshot),control=h.get('git-context-control');
  assert.equal(control.hidden,true);
  setContext(h,10);
  assert.equal(h.pending.length,1);
  h.get('git-baseline').handlers.click();
  h.pending[1].resolve({...snapshot,patch:spread.patch});
  await tick();
  assert.equal(control.hidden,false);
  for(const value of ['-1',1,3,50,101,'--other'])setContext(h,value);
  assert.equal(h.pending.length,2);
  h.key('F7');
  setContext(h,0);
  assert.deepEqual(h.pending[2].args,{owner:h.active,fileId:'token',againstMain:true,contextLines:0});
  h.pending[2].resolve({...snapshot,patch:compact.patch});
  await tick();
  assert.equal(h.get('git-position').textContent,'2 / 2');
  assert.equal(h.get('git-patch').children[4].scroll.block,'center');
  setContext(h,100);
  h.change(null);
  h.pending[3].resolve({...snapshot,patch:expanded.patch});
  await tick();
  assert.equal(h.get('git-patch').children.length,0);
  assert.equal(control.hidden,true);
  assert.equal(h.get('git-context').value,'3');
  assert.equal(h.get('git-jump-expand').textContent,'');
});

test('a pending context request cannot overwrite newer find input or redirect a stale pointer press',async()=>{
  const h=await opened(spread);
  const {open,type}=jumpControls(h),button=h.get('git-jump-expand');
  open();type('15');
  button.handlers.pointerdown();
  type('-12');
  button.handlers.click({detail:1});
  assert.equal(h.pending.length,1);
  button.handlers.click({detail:0});
  assert.equal(h.pending.length,2);
  h.key('F3');
  const field=h.get('git-find-query');
  field.value='last';
  field.handlers.input({});
  h.pending[1].resolve(expanded);
  await tick();
  assert.equal(h.document.activeElement,field);
  assert.equal(h.get('git-find-count').textContent,'1/1');
  assert.equal(h.get('git-patch').children.some(line=>line.dataset.jump),false);
  assert.equal(h.get('git-patch').children.at(-1).children[0].children[1].tag,'mark');
});

test('existing jump and context selector focus both survive a radius change and file switches retain the radius',async()=>{
  const h=await opened(spread),context=h.get('git-context');
  const {open,type,press}=jumpControls(h);
  open();type('-26');press('Enter');
  context.focus();
  setContext(h,30);
  h.pending[1].resolve(expanded);
  await tick();
  assert.equal(h.document.activeElement,context);
  assert.equal(h.get('git-patch').children.find(line=>line.dataset.jump).dataset.old,26);
  h.buttons()[1].handlers.click();
  assert.deepEqual(h.pending[2].args,{owner:h.active,fileId:'index',againstMain:false,contextLines:30});
  h.pending[2].resolve({...expanded,selected:'index'});
  await tick();
  assert.equal(h.get('git-patch').children.some(line=>line.dataset.jump),false);
  assert.equal(context.value,'30');
});

test('limited rows, non-diff files and unreachable addresses do not offer a context reload',async()=>{
  const h=await opened({...spread,patch:spread.patch+' a\n'.repeat(5000)});
  const {open,type}=jumpControls(h);
  open();type('15');
  assert.equal(h.get('git-jump-expand').hidden,true);
  const newFile=await opened({...snapshot,patch:spread.patch});
  const picker=jumpControls(newFile);
  picker.open();picker.type('-15');
  assert.equal(newFile.get('git-jump-expand').hidden,true);
  assert.equal(contextExpansion(patchLines(spread.patch).rows,'27',3),null);
});
