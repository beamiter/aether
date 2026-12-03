import test from 'node:test';
import assert from 'node:assert/strict';
import {installNativeRepair} from '../web/workspace-native-repair.js';

const identity={task:'jterm:task:original',incarnation:'11111111-1111-4111-8111-111111111111',generation:4};
const source='jterm:task:repair';
const hash='a'.repeat(64);
const evidence=()=>({target:identity.task,source,target_sequence:'6',source_sequence:'12',
  target_incarnation:identity.incarnation,source_incarnation:'33333333-3333-4333-8333-333333333333',
  target_head:'b'.repeat(40),repair_head:'c'.repeat(40),
  target_fingerprint:`sha256:${hash}`,source_fingerprint:`sha256:${'d'.repeat(64)}`,
  target_validation_run_id:'validation-original',source_validation_run_id:'validation-repair',
  target_validation_attempt:1,source_validation_attempt:2});
const review=()=>({kind:'repair_review',review:{evidence:evidence(),digest:hash,diff:'-broken\n+fixed'}});
const applied=()=>({kind:'repair_applied',receipt:{operation:'22222222-2222-4222-8222-222222222222',
  evidence:evidence(),digest:hash,applied:true}});
const settle=()=>new Promise(setImmediate);

function fixture(respond=action=>action.operation==='review_repair'?review():applied()){
  const elements=new Map(),actions=[];
  const element=()=>({value:'',checked:false,disabled:false,hidden:false,textContent:'',children:[],events:new Map(),
    addEventListener(name,handler){this.events.set(name,handler);},
    fire(name){this.events.get(name)?.();},replaceChildren(...children){this.children=children;}});
  const get=id=>{if(!elements.has(id))elements.set(id,element());return elements.get(id);};
  let current={identity:{...identity},sequence:'6',controlled:true,can_inspect:true},retired=0;
  const status={textContent:''};
  const panel=installNativeRepair({getElementById:get,createElement:element},{
    owner:()=>current,sameIdentity:(a,b)=>a?.task===b?.task&&a?.incarnation===b?.incarnation&&a?.generation===b?.generation,
    call:async action=>{actions.push(action);return respond(action);},status,
    retireResult(){retired++;},
    work(task,failed){panel.controls(true);return Promise.resolve().then(task).catch(failed).finally(()=>panel.controls(false));},
  });
  panel.open();get('native-repair-source').value=source;get('native-repair-source').fire('input');
  return {panel,get,actions,status,owner:()=>current,replaceOwner:value=>{current=value;},retired:()=>retired,
    async preview(){get('native-repair-review').fire('click');await settle();},
    async apply(){get('native-repair-consent').checked=true;get('native-repair-consent').fire('change');
      get('native-repair-apply').fire('click');await settle();}};
}

test('catalog labels are candidates only; selection and preview do not apply, validate or accept',async()=>{
  const h=fixture();h.panel.catalog([{id:source,title:'<script>Candidate task</script>'}]);
  assert.equal(h.get('native-repair-candidates').children[0].value,source);
  assert.equal(h.get('native-repair-candidates').children[0].textContent,'<script>Candidate task</script>');
  assert.deepEqual(h.actions,[]);
  await h.preview();
  assert.deepEqual(h.actions,[{operation:'review_repair',identity,source}]);
  assert.equal(h.get('native-repair-preview').hidden,false);
  assert.match(h.get('native-repair-diff').textContent,/Original task: jterm:task:original/);
  assert.match(h.get('native-repair-diff').textContent,/Repair task: jterm:task:repair/);
  assert.match(h.get('native-repair-diff').textContent,/-broken\n\+fixed/);
  assert.equal(h.get('native-repair-consent').checked,false);
  assert.equal(h.get('native-repair-apply').disabled,true);
  h.get('native-repair-apply').fire('click');await settle();assert.equal(h.actions.length,1);
});

test('separate consent applies only the server digest and retires stale result acceptance',async()=>{
  const h=fixture();await h.preview();await h.apply();
  assert.deepEqual(h.actions,[{operation:'review_repair',identity,source},
    {operation:'apply_repair',identity,review_digest:hash}]);
  assert.equal(h.retired(),1);
  assert.equal(h.get('native-repair-preview').hidden,true);
  assert.equal(h.get('native-repair-consent').checked,false);
  assert.match(h.status.textContent,/Reviewed repair applied.*verification again/);
  h.get('native-repair-apply').fire('click');await settle();assert.equal(h.actions.length,2);
});

test('pending requests disable controls and cannot apply before preview acknowledgement',async()=>{
  let finish;const h=fixture(()=>new Promise(resolve=>{finish=resolve;}));
  h.get('native-repair-review').fire('click');await settle();
  assert.equal(h.get('native-repair-source').disabled,true);
  assert.equal(h.get('native-repair-review').disabled,true);
  assert.equal(h.get('native-repair-apply').disabled,true);
  h.get('native-repair-apply').fire('click');assert.equal(h.actions.length,1);
  finish(review());await settle();assert.equal(h.get('native-repair-preview').hidden,false);
});

test('invalid, foreign, truncated or nondecimal preview evidence cannot authorize Apply',async()=>{
  for(const change of [
    r=>{r.kind='result';},r=>{r.review.evidence.target=source;},r=>{r.review.evidence.source=identity.task;},
    r=>{r.review.evidence.target_sequence='7';},r=>{r.review.evidence.source_sequence=12;},
    r=>{r.review.evidence.target_incarnation='44444444-4444-4444-8444-444444444444';},
    r=>{r.review.evidence.source_incarnation=null;},r=>{r.review.evidence.target_validation_attempt=0;},
    r=>{r.review.evidence.target_head='missing';},r=>{r.review.evidence.source_fingerprint='missing';},
    r=>{r.review.evidence.target_validation_run_id=null;},r=>{r.review.digest='missing';},
    r=>{r.review.diff_truncated=true;},r=>{r.review.evidence.diff_truncated=true;},
  ]){
    const r=review();change(r);const h=fixture(()=>r);await h.preview();
    assert.equal(h.get('native-repair-preview').hidden,true);
    assert.equal(h.get('native-repair-apply').disabled,true);
    assert.match(h.status.textContent,/Invalid reviewed repair/);
  }
});

test('source edits, observed sequence changes and view replacement retire preview and consent',async()=>{
  for(const change of [
    h=>{h.get('native-repair-source').value='jterm:task:other';h.get('native-repair-source').fire('input');},
    h=>{h.owner().sequence='7';h.panel.controls();},
    h=>{h.owner().identity.generation++;h.panel.controls();},
    h=>{h.owner().controlled=false;h.panel.controls();},
    h=>{h.replaceOwner(null);h.panel.controls();},
  ]){
    const h=fixture();await h.preview();h.get('native-repair-consent').checked=true;change(h);
    assert.equal(h.get('native-repair-preview').hidden,true);
    assert.equal(h.get('native-repair-consent').checked,false);
    h.get('native-repair-apply').fire('click');await settle();assert.equal(h.actions.length,1);
  }
});

test('late preview replies cannot install a review in another view or for a changed candidate',async()=>{
  for(const change of [h=>{h.owner().sequence='7';},h=>{h.get('native-repair-source').value='jterm:task:other';}]){
    let finish;const h=fixture(()=>new Promise(resolve=>{finish=resolve;}));
    h.get('native-repair-review').fire('click');await settle();change(h);finish(review());await settle();
    assert.equal(h.get('native-repair-preview').hidden,true);
    assert.equal(h.get('native-repair-apply').disabled,true);
  }
});

test('Apply rejects mismatched or unknown receipts without success, automatic retry or acceptance',async()=>{
  for(const change of [r=>{r.kind='ack';},r=>{r.receipt.applied=false;},r=>{r.receipt.digest='e'.repeat(64);},
    r=>{r.receipt.operation='invalid';},r=>{r.receipt.evidence.source_sequence='13';}]){
    const receipt=applied();change(receipt);
    const h=fixture(action=>action.operation==='review_repair'?review():receipt);await h.preview();await h.apply();
    assert.match(h.status.textContent,/outcome is unconfirmed/);
    assert.equal(h.get('native-repair-preview').hidden,true);
    assert.equal(h.get('native-repair-consent').checked,false);
    h.get('native-repair-apply').fire('click');await settle();assert.equal(h.actions.length,2);
    assert.equal(h.retired(),1);
  }
});

test('transport errors retire consent and require a fresh server preview',async()=>{
  const h=fixture(action=>{if(action.operation==='apply_repair')throw new Error('Host disconnected');return review();});
  await h.preview();await h.apply();assert.match(h.status.textContent,/outcome is unconfirmed.*Host disconnected/);
  assert.equal(h.get('native-repair-preview').hidden,true);
  assert.equal(h.get('native-repair-consent').checked,false);
  assert.equal(h.get('native-repair-apply').disabled,true);
});
