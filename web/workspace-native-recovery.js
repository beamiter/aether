const uuid=value=>typeof value==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
const decimal=value=>typeof value==='string'&&/^[0-9]{1,20}$/.test(value);
const digest=value=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value);
const head=value=>typeof value==='string'&&/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value);
const fingerprint=value=>typeof value==='string'&&/^sha256:[0-9a-f]{64}$/.test(value);
const evidenceKey=value=>JSON.stringify(Object.entries(value).sort(([a],[b])=>a.localeCompare(b)));

export function installNativeRecovery(document,{owner,sameIdentity,call,work,status,adopt,unconfirmed}){
  const get=id=>document.getElementById(id);
  const root=get('native-repair-recovery'),operation=get('native-repair-recovery-operation');
  const inspect=get('native-repair-recovery-review'),preview=get('native-repair-recovery-preview');
  const body=get('native-repair-recovery-body'),consent=get('native-repair-recovery-consent');
  const confirm=get('native-repair-recovery-confirm');
  let reviewed=null,blocked=false;

  function ticket(){
    const task=owner();
    return task&&uuid(task.pending_repair_operation)?{identity:{...task.identity},sequence:task.sequence,
      operation:task.pending_repair_operation}:null;
  }
  function matches(selected){
    const current=ticket();
    return !!current&&!!selected&&sameIdentity(current.identity,selected.identity)&&
      current.sequence===selected.sequence&&current.operation===selected.operation;
  }
  function invalidate(){
    reviewed=null;consent.checked=false;preview.hidden=true;body.textContent='';
  }
  function controls(disabled=false){
    blocked=disabled;
    const current=ticket();root.hidden=!current;
    if(reviewed&&!matches(reviewed.ticket))invalidate();
    const text=current?`Pending repair operation: ${current.operation}`:'';
    if(operation.textContent!==text)operation.textContent=text;
    inspect.disabled=blocked||!current;
    consent.disabled=blocked||!reviewed;
    confirm.disabled=consent.disabled||!consent.checked;
  }
  function validReview(value,selected){
    const receipt=value?.receipt,e=receipt?.evidence;
    return value&&JSON.stringify(value).length<=65536&&receipt?.operation===selected.operation&&
      receipt.applied===false&&(receipt.resolved_unapplied===undefined||receipt.resolved_unapplied===false)&&
      receipt.resolution_digest==null&&e?.target===selected.identity.task&&
      uuid(e.target_incarnation)&&uuid(e.source_incarnation)&&
      fingerprint(e.target_fingerprint)&&fingerprint(e.source_fingerprint)&&
      typeof e.source==='string'&&e.source.startsWith('jterm:task:')&&e.source.length<=16384&&
      decimal(e.target_sequence)&&decimal(e.source_sequence)&&head(e.target_head)&&head(e.repair_head)&&
      digest(receipt.digest)&&value.current_incarnation===selected.identity.incarnation&&
      value.current_sequence===selected.sequence&&decimal(value.current_sequence)&&
      BigInt(value.current_sequence)>BigInt(e.target_sequence)&&
      ['applied','not_applied'].includes(value.outcome)&&digest(value.digest)&&
      fingerprint(value.observed_fingerprint)&&
      value.observed_head===(value.outcome==='applied'?e.repair_head:e.target_head);
  }
  function failed(selected,error){
    if(!matches(selected))return;
    invalidate();unconfirmed(selected,error);
    status.textContent=`Repair outcome remains unconfirmed. ${String(error?.message??error)}`;
  }
  async function review(selected){
    if(!matches(selected))throw new Error('The protected task changed. Review its current outcome again.');
    const reply=await call({operation:'review_repair_resolution',identity:selected.identity,
      repair_operation:selected.operation});
    if(!matches(selected))return;
    if(reply?.kind!=='repair_resolution_review'||!validReview(reply.review,selected)){
      throw new Error('Invalid interrupted repair review receipt.');
    }
    const value=JSON.parse(JSON.stringify(reply.review)),e=value.receipt.evidence;
    reviewed={ticket:selected,value,key:evidenceKey(e)};
    body.textContent=[`Operation: ${selected.operation}`,`Original task: ${e.target}`,`Repair task: ${e.source}`,
      `Observed outcome: ${value.outcome==='applied'?'Applied to the original task':'Not applied; the original worktree is untouched'}`,
      `Observed HEAD: ${value.observed_head}`,`Original HEAD: ${e.target_head.slice(0,12)}`,
      `Repair HEAD: ${e.repair_head.slice(0,12)}`,`Observed fingerprint: ${value.observed_fingerprint}`,
      `Current view: ${value.current_incarnation} · sequence ${value.current_sequence}`].join('\n');
    preview.hidden=false;
    status.textContent='Observed repair outcome ready for review.';
  }
  async function resolve(selected){
    if(!selected||reviewed!==selected||!consent.checked||!matches(selected.ticket)){
      throw new Error('Review the current observed repair outcome before confirming it.');
    }
    invalidate();
    const reply=await call({operation:'resolve_repair',identity:selected.ticket.identity,
      repair_operation:selected.ticket.operation,review_digest:selected.value.digest});
    if(!matches(selected.ticket))return;
    const receipt=reply?.receipt,applied=selected.value.outcome==='applied',fresh=reply?.task;
    if(reply?.kind!=='repair_resolved'||receipt?.operation!==selected.ticket.operation||
      receipt.digest!==selected.value.receipt.digest||receipt.resolution_digest!==selected.value.digest||
      receipt.applied!==applied||(receipt.resolved_unapplied??false)!==!applied||
      !receipt.evidence||evidenceKey(receipt.evidence)!==selected.key||
      fresh?.identity?.task!==selected.ticket.identity.task||
      fresh.identity.incarnation!==selected.ticket.identity.incarnation||
      fresh.identity.generation!==selected.ticket.identity.generation+1||
      !decimal(fresh.sequence)||BigInt(fresh.sequence)<=BigInt(selected.ticket.sequence)||
      fresh.pending_repair_operation!=null){
      throw new Error('The repair resolution or fresh task view was not confirmed. Reopen the current task.');
    }
    adopt(fresh,selected.ticket);
    controls(blocked);
    status.textContent=applied?'Repair outcome recorded as applied. Run fresh verification before accepting.':
      'Repair outcome recorded as not applied. Review the original failed task before deciding what to do next.';
  }
  inspect.addEventListener('click',()=>{
    if(inspect.disabled)return;
    const selected=ticket();invalidate();
    void work(()=>review(selected),error=>failed(selected,error));
  });
  consent.addEventListener('change',()=>controls(blocked));
  confirm.addEventListener('click',()=>{
    if(confirm.disabled||!reviewed)return;
    const selected=reviewed;
    void work(()=>resolve(selected),error=>failed(selected.ticket,error));
  });
  invalidate();controls();
  return {controls,invalidate};
}
