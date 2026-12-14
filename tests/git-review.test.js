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
  function create(){
    return {hidden:true,open:false,handlers:{},dataset:{},children:[],textContent:'',
      addEventListener(name,fn){this.handlers[name]=fn;},
      setAttribute(){},removeAttribute(){},contains(){return false;},
      showModal(){this.open=true;},close(){this.open=false;this.handlers.close?.();},
      querySelector(){return this.label??=create();},
      append(...items){this.children.push(...items);},replaceChildren(...items){this.children=items;},
    };
  }
  const get=id=>{
    if(!elements.has(id))elements.set(id,create());
    return elements.get(id);
  };
  const document={getElementById:get,createElement:create,addEventListener(){},dispatchEvent(){}};
  let active={session:'a',epoch:3},focused=0;
  const review=installGitReview(document,{getOwner:()=>active,
    invoke:(name,args)=>new Promise(resolve=>pending.push({name,args,resolve})),
    focusTerminal:()=>{focused++;}});
  return {review,get,pending,active,focused:()=>focused,change(owner){active=owner;review.sync();}};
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
