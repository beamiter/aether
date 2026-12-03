import test from 'node:test';
import assert from 'node:assert/strict';
import {installNativeRecovery} from '../web/workspace-native-recovery.js';

const identity={task:'jterm:task:original',incarnation:'11111111-1111-4111-8111-111111111111',generation:4};
const operation='22222222-2222-4222-8222-222222222222';
const originalDigest='e'.repeat(64),resolutionDigest='f'.repeat(64);
const evidence=()=>({target:identity.task,source:'jterm:task:repair',target_sequence:'6',source_sequence:'4',
  target_incarnation:'44444444-4444-4444-8444-444444444444',
  source_incarnation:'33333333-3333-4333-8333-333333333333',
  target_head:'b'.repeat(40),repair_head:'c'.repeat(40),
  target_fingerprint:`sha256:${'a'.repeat(64)}`,source_fingerprint:`sha256:${'d'.repeat(64)}`});
const pending=()=>({operation,evidence:evidence(),digest:originalDigest,applied:false});
const review=(outcome='not_applied')=>({kind:'repair_resolution_review',review:{receipt:pending(),
  observed_head:(outcome==='applied'?'c':'b').repeat(40),observed_fingerprint:`sha256:${'a'.repeat(64)}`,
  current_incarnation:identity.incarnation,current_sequence:'9',outcome,digest:resolutionDigest}});
const resolved=(outcome='not_applied')=>({kind:'repair_resolved',receipt:{...pending(),
  applied:outcome==='applied',resolved_unapplied:outcome==='not_applied',resolution_digest:resolutionDigest},
  task:{identity:{...identity,generation:5},sequence:'11',controlled:true}});
const settle=()=>new Promise(setImmediate);

function fixture(respond=action=>action.operation==='review_repair_resolution'?review():resolved()){
  const nodes=new Map(),actions=[],adopted=[],errors=[];
  const get=id=>{
    if(!nodes.has(id))nodes.set(id,{textContent:'',checked:false,disabled:false,hidden:false,events:new Map(),
      addEventListener(name,handler){this.events.set(name,handler);},fire(name){this.events.get(name)?.();}});
    return nodes.get(id);
  };
  let current={identity:{...identity},sequence:'9',controlled:false,can_inspect:false,pending_repair_operation:operation};
  const status={textContent:''};
  const panel=installNativeRecovery({getElementById:get},{owner:()=>current,
    sameIdentity:(a,b)=>a?.task===b?.task&&a?.incarnation===b?.incarnation&&a?.generation===b?.generation,
    call:async action=>{actions.push(action);return respond(action);},status,
    adopt(task){adopted.push(task);current=task;},unconfirmed(ticket,error){errors.push({ticket,error});},
    work(task,failed){panel.controls(true);return Promise.resolve().then(task).catch(failed).finally(()=>panel.controls(false));},
  });
  return {get,panel,actions,adopted,errors,status,owner:()=>current,replace:value=>{current=value;},
    async review(){get('native-repair-recovery-review').fire('click');await settle();},
    async confirm(){get('native-repair-recovery-consent').checked=true;get('native-repair-recovery-consent').fire('change');
      get('native-repair-recovery-confirm').fire('click');await settle();}};
}

test('missing old-host capability hides recovery; protected read-only views can explicitly review',async()=>{
  const h=fixture();
  for(const missing of [undefined,null,'invalid']){
    h.owner().pending_repair_operation=missing;h.panel.controls();
    assert.equal(h.get('native-repair-recovery').hidden,true);
    h.get('native-repair-recovery-review').fire('click');assert.deepEqual(h.actions,[]);
  }
  h.owner().pending_repair_operation=operation;h.panel.controls();assert.equal(h.owner().controlled,false);
  assert.equal(h.get('native-repair-recovery').hidden,false);await h.review();
  assert.deepEqual(h.actions,[{operation:'review_repair_resolution',identity,repair_operation:operation}]);
  const body=h.get('native-repair-recovery-body').textContent;
  for(const text of ['Observed HEAD: '+'b'.repeat(40),'Original HEAD: '+'b'.repeat(12),
    'Repair HEAD: '+'c'.repeat(12),'Observed outcome: Not applied','sequence 9'])assert.ok(body.includes(text),text);
  assert.equal(h.get('native-repair-recovery-confirm').disabled,true);
  assert.deepEqual(h.adopted,[]);
});

test('separate consent records either observed result and only then adopts a fresh task view',async()=>{
  for(const outcome of ['applied','not_applied']){
    const h=fixture(action=>action.operation==='review_repair_resolution'?review(outcome):resolved(outcome));
    await h.review();h.get('native-repair-recovery-confirm').fire('click');await settle();assert.equal(h.actions.length,1);
    await h.confirm();assert.deepEqual(h.actions[1],{operation:'resolve_repair',identity,
      repair_operation:operation,review_digest:resolutionDigest});
    assert.equal(h.adopted.length,1);assert.equal(h.owner().identity.generation,5);
    assert.equal(h.get('native-repair-recovery').hidden,true);
    assert.equal(h.get('native-repair-recovery-consent').checked,false);
    assert.ok(h.status.textContent.startsWith(`Repair outcome recorded as ${outcome==='applied'?'applied':'not applied'}.`));
    h.get('native-repair-recovery-confirm').fire('click');await settle();assert.equal(h.actions.length,2);
    assert.deepEqual(h.actions.map(a=>a.operation),['review_repair_resolution','resolve_repair']);
  }
});

test('foreign, stale, already resolved and inconsistent reviews never authorize confirmation',async()=>{
  for(const change of [r=>{r.kind='ack';},r=>{r.review={};},r=>{r.review.receipt.operation=identity.incarnation;},
    r=>{r.review.receipt.applied=true;},r=>{r.review.receipt.evidence.target='jterm:task:other';},
    r=>{r.review.current_sequence='10';},r=>{r.review.current_sequence=9;},
    r=>{r.review.current_incarnation=operation;},r=>{r.review.outcome='unknown';},
    r=>{r.review.observed_head='c'.repeat(40);},r=>{r.review.digest='invalid';}]){
    const response=review();change(response);const h=fixture(()=>response);await h.review();
    assert.equal(h.get('native-repair-recovery-preview').hidden,true);
    assert.equal(h.get('native-repair-recovery-confirm').disabled,true);
    assert.equal(h.adopted.length,0);assert.equal(h.errors.length,1);
  }
});

test('view, operation and sequence changes retire consent and late read replies',async()=>{
  for(const change of [h=>{h.owner().sequence='10';},h=>{h.owner().identity.generation++;},
    h=>{h.owner().pending_repair_operation=identity.incarnation;},h=>{h.replace(null);}]){
    let finish;const h=fixture(()=>new Promise(resolve=>{finish=resolve;}));
    h.get('native-repair-recovery-review').fire('click');await settle();change(h);h.panel.controls();
    finish(review());await settle();assert.equal(h.get('native-repair-recovery-preview').hidden,true);
    assert.equal(h.get('native-repair-recovery-consent').checked,false);
    assert.equal(h.adopted.length,0);
  }
  const h=fixture();await h.review();h.get('native-repair-recovery-consent').checked=true;
  h.owner().sequence='10';h.panel.controls();assert.equal(h.get('native-repair-recovery-consent').checked,false);
  h.get('native-repair-recovery-confirm').fire('click');await settle();assert.equal(h.actions.length,1);
});

test('unknown or mismatched resolution replies cannot confer fresh control or repeat the repair',async()=>{
  for(const change of [r=>{r.kind='ack';},r=>{r.receipt.operation=identity.incarnation;},
    r=>{r.receipt.digest=resolutionDigest;},r=>{r.receipt.resolution_digest=originalDigest;},
    r=>{r.receipt.applied=true;},r=>{r.receipt.resolved_unapplied=false;},
    r=>{r.task.identity.generation=4;},r=>{r.task.sequence='9';},
    r=>{r.task.pending_repair_operation=operation;}]){
    const response=resolved();change(response);
    const h=fixture(action=>action.operation==='review_repair_resolution'?review():response);
    await h.review();await h.confirm();assert.equal(h.adopted.length,0);assert.equal(h.errors.length,1);
    assert.equal(h.get('native-repair-recovery-preview').hidden,true);
    h.get('native-repair-recovery-confirm').fire('click');await settle();assert.equal(h.actions.length,2);
  }
});

test('busy work blocks confirmation and transport failure clears the reviewed consent',async()=>{
  const h=fixture(action=>{if(action.operation==='resolve_repair')throw new Error('Host closed');return review();});
  await h.review();h.panel.controls(true);assert.equal(h.get('native-repair-recovery-confirm').disabled,true);
  h.panel.controls(false);await h.confirm();assert.equal(h.adopted.length,0);
  assert.match(h.status.textContent,/remains unconfirmed.*Host closed/);
  assert.equal(h.get('native-repair-recovery-consent').checked,false);
  assert.equal(h.get('native-repair-recovery-confirm').disabled,true);
});
