import test from 'node:test';
import assert from 'node:assert/strict';
import {installGitReview,patchLines} from '../web/git-review.js';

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

function harness(){
  const pending=[];
  const elements=new Map();
  function create(tag){
    return {tag,hidden:true,open:false,handlers:{},dataset:{},children:[],textContent:'',attrs:{},
      addEventListener(name,fn){this.handlers[name]=fn;},
      setAttribute(key,value){this.attrs[key]=value;},removeAttribute(key){delete this.attrs[key];},
      focus(){document.activeElement=this;},select(){this.selected=true;},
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
  const document={body:create('body'),getElementById:get,createElement:create,addEventListener(){},dispatchEvent(){}};
  get('git-hunks').append(get('git-previous'),get('git-next'));
  let active={session:'a',epoch:3},focused=0;
  const review=installGitReview(document,{getOwner:()=>active,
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
  return {review,get,pending,active,document,key,input,buttons,focused:()=>focused,change(owner){active=owner;review.sync();}};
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
async function opened(){
  const h=harness();
  h.review.open();
  h.pending[0].resolve(changes);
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

test('Esc in the path filter closes review while the group selector and IME keep native Esc handling',async()=>{
  const h=await opened();
  h.get('git-kind').focus();
  assert.equal(h.key('Escape'),false);
  h.get('git-filter').focus();
  h.input('track');
  assert.equal(h.key('Escape',{isComposing:true}),false);
  assert.equal(h.get('git-changes').open,true);
  assert.ok(h.key('Escape'));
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
