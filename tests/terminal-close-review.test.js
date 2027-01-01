import test from 'node:test';
import assert from 'node:assert/strict';
import {createHeldKeys} from '../web/shortcut-settings.js';
import {acceptMarkedClosePreparation,acceptWorkspaceClosePreparation,acceptWorkspaceCloseResult,installTerminalCloseReview} from '../web/terminal-close-review.js';
function harness(holdKey){
 const nodes=new Map();let focused=null;
 const node=id=>{if(!nodes.has(id))nodes.set(id,{open:false,textContent:'',handlers:{},addEventListener(name,fn){this.handlers[name]=fn;},showModal(){this.open=true;},close(){this.open=false;this.handlers.close?.();},focus(){focused=id;}});return nodes.get(id);};
 let owner={session:'one',epoch:1,generation:1};
 const review=installTerminalCloseReview({querySelector:node},{isCurrent:target=>target===owner,holdKey});
 return {review,node,owner,focused:()=>focused,replace(){owner={...owner,generation:2};}};
}
test('closing a running terminal review keeps Return and Escape out of the next prompt',async()=>{
 for(const code of ['Enter','NumpadEnter','Escape']){
  const keys=createHeldKeys(),h=harness(keys.hold);
  const pending=h.review.request(h.owner,{running:true}),dialog=h.node('#terminal-close-review');
  const button=h.node(code==='Enter'?'#terminal-close-confirm':'#terminal-close-cancel');
  const press={code,key:code==='Escape'?'Escape':'Enter',target:button,shiftKey:true,
   preventDefault(){this.defaultPrevented=true;}};
  dialog.handlers.keydown(press);
  assert.equal(press.defaultPrevented,undefined);
  if(code==='Escape')dialog.handlers.cancel({preventDefault(){}});
  else button.handlers.click();
  assert.equal(await pending,code==='Enter');
  assert.equal(keys.blocks({...press,repeat:true}),true);
  keys.release({key:'Shift',code:'ShiftLeft'});
  assert.equal(keys.blocks({...press,shiftKey:false}),true);
  keys.release(press);
  assert.equal(keys.blocks(press),false);
 }
});

test('running work defaults to Cancel and cancellation preserves target state',async()=>{
 const h=harness(),pending=h.review.request(h.owner,{running:true});
 assert.equal(h.focused(),'#terminal-close-cancel');assert(h.node('#terminal-close-review').open);
 h.node('#terminal-close-cancel').handlers.click();assert.equal(await pending,false);
 assert.deepEqual(h.owner,{session:'one',epoch:1,generation:1});
});
test('confirmation belongs only to the exact still-current attachment',async()=>{
 const h=harness(),pending=h.review.request(h.owner,{running:true});h.replace();
 h.node('#terminal-close-confirm').handlers.click();assert.equal(await pending,false);
 const valid=harness(),approved=valid.review.request(valid.owner,{running:true});
 valid.node('#terminal-close-confirm').handlers.click();assert.equal(await approved,true);
});
test('attachment replacement and Escape retire pending authorization',async()=>{
 const h=harness(),pending=h.review.request(h.owner,{running:true});h.replace();h.review.refresh();assert.equal(await pending,false);
 const second=harness(),escape=second.review.request(second.owner,{running:null});let prevented=false;
 second.node('#terminal-close-review').handlers.cancel({preventDefault(){prevented=true;}});
 assert.equal(await escape,false);assert(prevented);
});

test('a queued close event from a retired review cannot cancel a new review',async()=>{
 const h=harness();
 const first=h.review.request(h.owner,{description:'Earlier task'});
 const second=h.review.request(h.owner,{description:'Current task'});
 assert.equal(await first,false);
 h.node('#terminal-close-review').handlers.close();
 assert.equal(h.node('#terminal-close-detail').textContent,'Current task');
 h.node('#terminal-close-confirm').handlers.click();
 assert.equal(await second,true);
 assert.equal(h.node('#terminal-close-detail').textContent,'');
});

test('a modal failure rejects the request and clears the pending review',async()=>{
 const h=harness(),dialog=h.node('#terminal-close-review'),detail=h.node('#terminal-close-detail');
 const show=dialog.showModal;
 dialog.showModal=()=>{throw Error('Modal unavailable');};
 await assert.rejects(h.review.request(h.owner,{description:'Earlier task'}),/Modal unavailable/);
 assert.equal(detail.textContent,'');assert.equal(dialog.open,false);
 detail.textContent='Unrelated text';
 h.node('#terminal-close-confirm').handlers.click();
 assert.equal(detail.textContent,'Unrelated text');
 dialog.showModal=show;
 const next=h.review.request(h.owner,{description:'Next task'});
 h.node('#terminal-close-cancel').handlers.click();assert.equal(await next,false);
});

test('marked and workspace reviews require consistent native work classifications and safe descriptions',()=>{
 const owner={session:'a'.repeat(32),epoch:1,generation:2};
 const token='aabbccdd-1122-4433-8222-aabbccddeeff';
 const clear={owner,reason:'idle',requires_confirmation:false,description:'The interactive shell is idle.'};
 for(const workspace of [false,true]){
  const targets=workspace?[{kind:'local',owner}]:[owner];
  const accept=workspace?acceptWorkspaceClosePreparation:acceptMarkedClosePreparation;
  const check=(work,requires_confirmation=work.requires_confirmation)=>
   accept({targets,token,requires_confirmation,work:[work]},targets,owner);
  for(const reason of ['idle','exited','foreground_job','attached_job','explicit_command','replaced_shell','pending_input','unknown']){
   const requires_confirmation=!['idle','exited'].includes(reason);
   const work={owner,reason,requires_confirmation,description:'Checked terminal work.'};
   assert.equal(check(work).work[0],work);
   assert.throws(()=>check({...work,requires_confirmation:!requires_confirmation}),/No approval/);
   assert.throws(()=>check(work,!requires_confirmation),/No approval/);
  }
  for(const reason of [null,undefined,1,'','idle ','future_reason']){
   assert.throws(()=>check({...clear,reason}),/No approval/);
   assert.throws(()=>check({...clear,reason,requires_confirmation:true}),/No approval/);
  }
  for(const description of [null,undefined,42,'','   ','x'.repeat(513),'a\x07b','a\u202eb','a\u2028b','a\u2029b']){
   assert.throws(()=>check({...clear,description}),/No approval/);
  }
  assert.equal(check({...clear,description:'終端待機中'}).work[0].description,'終端待機中');
 }
});

test('workspace close receipts distinguish local and SSH targets with the same attachment coordinates',()=>{
 const owner={session:'a'.repeat(32),epoch:1,generation:2};
 const local={kind:'local',owner},ssh={kind:'ssh',view_id:'first-route',owner};
 const refreshed={kind:'local',owner:{...owner,generation:3}};
 const work=target=>({owner:target.owner,reason:'foreground_job',description:'A foreground process is still running.',requires_confirmation:true});
 const prepared={token:'aabbccdd-1122-4433-8222-aabbccddeeff',targets:[refreshed,ssh],work:[work(refreshed),work(ssh)],requires_confirmation:true};
 assert.equal(acceptWorkspaceClosePreparation(prepared,[local,ssh],null),prepared);
 assert.throws(()=>acceptWorkspaceClosePreparation(prepared,[local,ssh],owner),/changed/);
 assert.throws(()=>acceptWorkspaceClosePreparation({...prepared,targets:[refreshed,{...ssh,view_id:'another-route'}]},[local,ssh],null),/changed/);
 const result={closed:[ssh],failures:[{target:refreshed,error:'Local process changed.'}],cleanup_pending:[],
  warnings:[{target:ssh,error:'Saved SSH record needs cleanup.'}]};
 assert.equal(acceptWorkspaceCloseResult(result,prepared.targets),result);
 const bothClosed={...result,closed:prepared.targets,failures:[]};
 assert.equal(acceptWorkspaceCloseResult(bothClosed,prepared.targets),bothClosed);
 const duplicate={...result.warnings[0],error:'Another cleanup warning.'};
 assert.throws(()=>acceptWorkspaceCloseResult({...bothClosed,warnings:[...result.warnings,duplicate]},prepared.targets),/exact/);
 assert.throws(()=>acceptWorkspaceCloseResult({...result,closed:[local]},prepared.targets),/exact/);
 assert.throws(()=>acceptWorkspaceCloseResult({...result,warnings:[{target:refreshed,error:'Wrong target.'}]},prepared.targets),/exact/);
});
