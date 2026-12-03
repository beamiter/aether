const taskId=value=>typeof value==='string'&&value.startsWith('jterm:task:')&&value.length<=16384;
const decimal=value=>typeof value==='string'&&/^[0-9]{1,20}$/.test(value);
const digest=value=>typeof value==='string'&&/^(?:sha256:)?[0-9a-f]{64}$/.test(value);
const head=value=>typeof value==='string'&&/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value);
const run=value=>typeof value==='string'&&value.length>0&&value.length<=256;
const uuid=value=>typeof value==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
const attempt=value=>Number.isSafeInteger(value)&&value>0||decimal(value)&&BigInt(value)>0n;
const evidenceKey=value=>JSON.stringify(Object.entries(value).sort(([a],[b])=>a.localeCompare(b)));

export function installNativeRepair(document,{owner,sameIdentity,call,work,status,retireResult}){
  const get=id=>document.getElementById(id);
  const root=get('native-repair-transfer'),source=get('native-repair-source');
  const candidates=get('native-repair-candidates'),prepare=get('native-repair-review');
  const preview=get('native-repair-preview'),body=get('native-repair-diff');
  const consent=get('native-repair-consent'),apply=get('native-repair-apply');
  let opened=null,review=null,blocked=false;

  function clearReview(){
    review=null;consent.checked=false;preview.hidden=true;body.textContent='';
  }

  function invalidate(){
    opened=null;root.hidden=true;source.value='';clearReview();
  }

  function matches(ticket){
    const task=owner();
    return !!task?.controlled&&task.can_inspect&&opened&&
      sameIdentity(task.identity,ticket.identity)&&task.sequence===ticket.sequence&&
      sameIdentity(opened.identity,ticket.identity)&&opened.sequence===ticket.sequence&&
      source.value.trim()===ticket.source;
  }

  function controls(disabled=false){
    blocked=disabled;
    const task=owner();
    if(opened&&(!task||!task.controlled||!task.can_inspect||!sameIdentity(task.identity,opened.identity)||task.sequence!==opened.sequence))invalidate();
    if(review&&!matches(review.ticket))clearReview();
    source.disabled=blocked||!opened;
    prepare.disabled=source.disabled||!taskId(source.value.trim())||source.value.trim()===task?.identity.task;
    consent.disabled=blocked||!review;
    apply.disabled=consent.disabled||!consent.checked;
  }

  function ticket(){
    const task=owner();
    return task?{identity:{...task.identity},sequence:task.sequence,source:source.value.trim()}:null;
  }

  function validEvidence(e,t){
    return e&&typeof e==='object'&&!Array.isArray(e)&&JSON.stringify(e).length<=32768&&
      e.target===t.identity.task&&e.source===t.source&&e.target!==e.source&&
      e.target_incarnation===t.identity.incarnation&&uuid(e.source_incarnation)&&
      e.target_sequence===t.sequence&&decimal(e.target_sequence)&&decimal(e.source_sequence)&&
      head(e.target_head)&&head(e.repair_head)&&digest(e.target_fingerprint)&&digest(e.source_fingerprint)&&
      run(e.target_validation_run_id)&&run(e.source_validation_run_id)&&
      attempt(e.target_validation_attempt)&&attempt(e.source_validation_attempt)&&e.diff_truncated!==true;
  }

  function failure(error){
    clearReview();
    status.textContent=String(error?.message??error);
  }

  async function prepareReview(t){
    if(!t||!matches(t))throw new Error('The original task or repair candidate changed. Inspect and review again.');
    const reply=await call({operation:'review_repair',identity:t.identity,source:t.source});
    if(!matches(t))return;
    const value=reply?.review;
    if(reply?.kind!=='repair_review'||!validEvidence(value?.evidence,t)||!digest(value.digest)||
       typeof value.diff!=='string'||value.diff.length>1048576||value.diff_truncated===true){
      throw new Error('Invalid reviewed repair transfer receipt.');
    }
    const evidence=JSON.parse(JSON.stringify(value.evidence));
    review={ticket:t,evidence,key:evidenceKey(evidence),digest:value.digest};
    body.textContent=[`Original task: ${evidence.target}`,`Repair task: ${evidence.source}`,
      `Original view: ${evidence.target_incarnation} · sequence ${evidence.target_sequence}`,
      `Repair view: ${evidence.source_incarnation} · sequence ${evidence.source_sequence}`,
      `Original head: ${evidence.target_head}`,`Repair head: ${evidence.repair_head}`,
      `Original fingerprint: ${evidence.target_fingerprint}`,`Repair fingerprint: ${evidence.source_fingerprint}`,
      `Failed verification: ${evidence.target_validation_run_id} · attempt ${evidence.target_validation_attempt}`,
      `Repair verification: ${evidence.source_validation_run_id} · attempt ${evidence.source_validation_attempt}`,value.diff].join('\n');
    preview.hidden=false;
    status.textContent='Repair transfer preview received. Review the exact changes before applying.';
  }

  async function applyReview(saved){
    if(!saved||review!==saved||!matches(saved.ticket)||!consent.checked){
      throw new Error('The reviewed repair changed. Prepare a new preview before applying.');
    }
    clearReview();
    retireResult();
    let reply;
    try{
      reply=await call({operation:'apply_repair',identity:saved.ticket.identity,review_digest:saved.digest});
    }catch(error){
      throw new Error(`Repair transfer outcome is unconfirmed. Inspect the original task again. ${String(error?.message??error)}`);
    }
    if(!matches(saved.ticket))return;
    const receipt=reply?.receipt;
    if(reply?.kind!=='repair_applied'||receipt?.applied!==true||!uuid(receipt.operation)||
       receipt.digest!==saved.digest||!validEvidence(receipt.evidence,saved.ticket)||
       evidenceKey(receipt.evidence)!==saved.key){
      throw new Error('Repair transfer outcome is unconfirmed. Inspect the original task again.');
    }
    invalidate();
    status.textContent='Reviewed repair applied. Run verification again and inspect the original task before accepting.';
  }

  source.addEventListener('input',()=>{clearReview();controls(blocked);});
  source.addEventListener('change',()=>{clearReview();controls(blocked);});
  consent.addEventListener('change',()=>controls(blocked));
  prepare.addEventListener('click',()=>{
    if(prepare.disabled)return;
    const selected=ticket();clearReview();
    void work(()=>prepareReview(selected),failure);
  });
  apply.addEventListener('click',()=>{
    if(apply.disabled)return;
    const selected=review;
    void work(()=>applyReview(selected),failure);
  });
  invalidate();
  controls();
  return {
    controls,invalidate,
    open(){
      invalidate();
      const task=owner();
      if(task?.controlled&&task.can_inspect){
        opened={identity:{...task.identity},sequence:task.sequence};root.hidden=false;
      }
      controls(blocked);
    },
    catalog(rows){
      candidates.replaceChildren(...rows.map(row=>{
        const option=document.createElement('option');option.value=row.id;option.textContent=row.title;return option;
      }));
    },
  };
}
