import {installSendShortcut, notifyWorkspaceChange, registerWorkspaceView} from './workspace-views.js';
import {installWorkspaceContext} from './workspace-context.js';
import {installWorkspaceMissions} from './workspace-missions.js';
import {installWorkspaceTools} from './workspace-tools.js';
import {installWorkspaceQueue} from './workspace-queue.js';
import {installNativeRepair} from './workspace-native-repair.js';
import {installNativeRecovery} from './workspace-native-recovery.js';
import {bindFilterInput} from './filter-input.js';

const uuid=value=>typeof value==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
const decimal=value=>typeof value==='string'&&/^[0-9]{1,20}$/.test(value);
const taskId=value=>typeof value==='string'&&value.startsWith('jterm:task:')&&value.length<=16384;
const bounded=(value,limit)=>typeof value==='string'&&value.length<=limit;
const nullable=(value,limit)=>value===null||bounded(value,limit);
const same=(a,b)=>a?.task===b?.task&&a?.incarnation===b?.incarnation&&a?.generation===b?.generation;

export function validateNativeTask(task,previous=null){
  const identity=task?.identity;
  const verification=task?.verification;
  if(!taskId(identity?.task)||!uuid(identity.incarnation)||!Number.isInteger(identity.generation)||
     identity.generation<=0||identity.generation>0xffffffff||!decimal(task.sequence)||
     !bounded(task.title,512)||!bounded(task.status,128)||!bounded(task.worktree,8192)||
     !bounded(task.branch,1024)||!nullable(task.detail,65536)||!bounded(task.output,262144)||
     !nullable(task.draft_goal,16384)||
     !['truncated','controlled','can_stop','can_finish','can_inspect'].every(key=>typeof task[key]==='boolean')||
     (task.follow_up_ready!==null&&(typeof task.follow_up_ready!=='boolean'||!task.controlled))||
     !Array.isArray(task.approvals)||task.approvals.length>64||
     !nullable(verification?.recipe,65536)||!nullable(verification.shell,4096)||!bounded(verification.status,128)||
     !bounded(verification.output,65536)||typeof verification.truncated!=='boolean'||
     typeof verification.can_start!=='boolean'||
     (verification.can_start&&(!task.controlled||!verification.recipe||!verification.shell))){
    throw new Error('Invalid native task snapshot.');
  }
  if(previous&&(!same(identity,previous.identity)||BigInt(task.sequence)<BigInt(previous.sequence))){
    throw new Error('Stale or foreign native task snapshot.');
  }
  if(task.pending_repair_operation!=null&&(!uuid(task.pending_repair_operation)||task.controlled||
     task.can_stop||task.can_finish||task.can_inspect||verification.can_start||task.approvals.length)){
    throw new Error('Invalid protected repair task snapshot.');
  }
  const ids=new Set();
  for(const approval of task.approvals){
    if(!uuid(approval?.id)||ids.has(approval.id)||!['Command','FileChange'].includes(approval.kind)||
       !nullable(approval.command,32768)||!nullable(approval.cwd,32768)||!nullable(approval.reason,32768)||
       !Array.isArray(approval.file_changes)||approval.file_changes.length>128||
       approval.file_changes.some(file=>!bounded(file?.path,32768)||!bounded(file.kind,256)||
           !bounded(file.diff,262144)||!nullable(file.move_path,32768))){
      throw new Error('Invalid native approval evidence.');
    }
    ids.add(approval.id);
  }
  return task;
}

function operationId(){
  const bytes=globalThis.crypto.getRandomValues(new Uint8Array(16));
  bytes[6]=(bytes[6]&15)|64;bytes[8]=(bytes[8]&63)|128;
  const hex=Array.from(bytes,byte=>byte.toString(16).padStart(2,'0')).join('');
  return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');
}

let prepareEvaDraft, openEvaAttention, reviewEvaContext;
export function setWorkspaceEvaReviewer(review) {
  reviewEvaContext = review;
}
export function openEvaTaskComposer(draft, opened, closed) {
  return prepareEvaDraft?.(draft, opened, closed) ?? Promise.reject(new Error('The native task composer is unavailable.'));
}

export function openEvaTaskAttention(ticket, opened) {
  return openEvaAttention?.(ticket, opened) ?? Promise.reject(new Error('The native task view is unavailable.'));
}

export function installNativeTasks(document,invoke){
  if(!invoke)return;
  const byId=id=>document.getElementById(id);
  const root=byId('workspace-native'),form=byId('native-create'),status=byId('native-status');
  const connection=byId('native-connection');
  const panel=byId('native-view'),start=byId('native-start'),select=byId('native-select');
  const saveDraft=byId('native-save-draft'),draftGoal=byId('native-draft-goal');
  const discardEva=byId('native-discard-eva');
  const refresh=byId('native-refresh'),more=byId('native-more'),open=byId('native-open'),detach=byId('native-detach');
  const repository=byId('native-repository'),title=byId('native-title'),goal=byId('native-goal'),consent=byId('native-consent');
  const stop=byId('native-stop'),finish=byId('native-finish'),inspect=byId('native-inspect');
  const followUp=byId('native-follow-up'),followUpInput=byId('native-followup-input');
  const followUpConsent=byId('native-followup-consent'),followUpSend=byId('native-followup-send');
  const approvals=byId('native-approvals'),resultPanel=byId('native-result');
  const recipe=byId('native-verification-recipe'),verification=byId('native-verification');
  const verificationShell=byId('native-verification-shell-choice');
  const verify=byId('native-verify'),accept=byId('native-accept-verified');
  const acceptReviewed=byId('native-accept-reviewed');
  let request=0,active=null,busy=false,cursor=null,catalogLoaded=false,polling=null;
  let evaDraft=null;
  const authorFields=[repository,title,goal,recipe,verificationShell];
  let sharedFields=null,sharedMessage=null;
  const authorInputs=[repository,title,goal,recipe].map(field=>bindFilterInput(field,editDraft,editDraft));
  const messageInput=bindFilterInput(followUpInput,editMessage,editMessage);
  const confirmedTask=()=>active?.confirmed?active.task:null;
  const repair=installNativeRepair(document,{owner:confirmedTask,sameIdentity:same,call,work,status,
    retireResult(){if(active)retireResult(active);},
  });
  const recovery=installNativeRecovery(document,{owner:confirmedTask,sameIdentity:same,call,work,status,
    unconfirmed(selected,error){
      if(active&&same(active.task?.identity,selected.identity))unconfirm(active,error);
    },
    adopt(task,selected){
      const view=active;
      if(!view?.confirmed||!same(view.task.identity,selected.identity)||view.task.sequence!==selected.sequence){
        throw new Error('The protected task view changed before reopening.');
      }
      render(view,validateNativeTask(task));
    },
  });
  const missions=installWorkspaceMissions(document,{invoke,source:confirmedTask});
  const tools=installWorkspaceTools(document,{invoke,source:confirmedTask});
  const queue=installWorkspaceQueue(document,{
    invoke,source:confirmedTask,
    launch(identity,revision){
      const expected=confirmedTask();
      if(busy||!same(expected?.identity,identity))throw new Error('The selected saved task changed.');
      return work(()=>decide({kind:'launch_draft',queue_revision:revision,consent:true},expected),error=>{throw error;});
    },
  });
  const context=installWorkspaceContext(document,{
    owner:()=>confirmedTask()?.identity,
    sameIdentity:same,call,work,
    reviewWithEva(identity, revision) {
      if(!reviewEvaContext)throw new Error('Eva is not available for project material review.');
      return reviewEvaContext(identity, revision);
    },
    canDraft:()=>!evaDraft&&!consent.checked&&verificationShell.value==='posix'&&![repository,title,goal,recipe].some(field=>field.value.length),
    openDraft(draft){
      clearView(active);
      repository.value=draft.repository;
      title.value=new TextEncoder().encode(draft.title).length<=160?draft.title:'';
      goal.value=draft.body;
      status.textContent='New task draft prepared. Review before starting.';
      requestAnimationFrame(()=>title.focus());
    },
  });

  async function call(action){
    const id=++request;
    if(id>0xffffffff)throw new Error('Native task request counter exhausted.');
    const receipt=await invoke('workspace_native',{request:id,action});
    if(receipt?.request!==id)throw new Error('Stale native task receipt.');
    return receipt.value;
  }

  function controls(){
    const task=confirmedTask();
    const unconfirmed=!!active&&!active.confirmed;
    connection.hidden=!unconfirmed;
    refresh.disabled=busy||!!active;
    more.disabled=refresh.disabled||!cursor;
    select.disabled=refresh.disabled||!select.options.length;
    open.disabled=select.disabled||!select.value||!!evaDraft;
    detach.disabled=busy||!active;
    const composing=authorInputs.some(input=>input.composing);
    if(!consent.checked||!sharedFields||authorFields.some((field,i)=>field.value!==sharedFields[i])){
      consent.checked=false;sharedFields=null;
    }
    saveDraft.disabled=busy||!!active||composing;
    start.disabled=saveDraft.disabled||!!evaDraft||!consent.checked;
    discardEva.hidden=!evaDraft;
    discardEva.disabled=busy;
    for(const field of authorFields)field.disabled=busy||!!active;
    consent.disabled=saveDraft.disabled;
    stop.disabled=busy||!task?.can_stop;
    finish.disabled=busy||!task?.can_finish;
    const canFollowUp=!busy&&task?.follow_up_ready===true;
    followUpInput.disabled=!canFollowUp&&!followUpInput.value;
    followUpInput.readOnly=!canFollowUp;
    if(!followUpConsent.checked||sharedMessage!==followUpInput.value){
      followUpConsent.checked=false;sharedMessage=null;
    }
    followUpConsent.disabled=!canFollowUp||messageInput.composing||!followUpInput.value.trim();
    followUpSend.disabled=followUpConsent.disabled||!followUpConsent.checked;
    inspect.disabled=busy||!active?.task.can_inspect;
    verify.disabled=busy||!task?.verification.can_start;
    const canAccept=task?.controlled&&active.review?.sequence===task.sequence;
    accept.disabled=busy||!canAccept||active.review.kind!=='accept_verified';
    acceptReviewed.disabled=busy||!canAccept||active.review.kind!=='accept_manual';
    approvals.hidden=unconfirmed;
    for(const button of approvals.querySelectorAll('button')){
      button.disabled=busy||!task?.controlled;
    }
    context.controls(busy||unconfirmed);
    missions.controls();
    tools.controls();
    queue.controls(busy);
    repair.controls(busy||unconfirmed);
    recovery.controls(busy||unconfirmed);
  }

  function work(task,onError=error=>{status.textContent=String(error?.message??error);}){
    if(busy)return;
    busy=true;controls();
    return Promise.resolve(polling).then(task).catch(onError)
      .finally(()=>{busy=false;controls();});
  }

  function node(tag,text){
    const value=document.createElement(tag);
    if(text!==undefined)value.textContent=text;
    return value;
  }

  function text(id,value){
    const element=byId(id);
    if(element.textContent!==value)element.textContent=value;
  }

  function retireResult(view){
    view.review=null;
    resultPanel.hidden=true;
    text('native-validation','');
    text('native-diff','');
  }

  async function list(before=null){
    const reply=await call({operation:'list',before});
    if(reply?.kind!=='catalog'||!Array.isArray(reply.rows)||reply.rows.length>24||
       !(reply.next_before===null||decimal(reply.next_before))||
       reply.rows.some(row=>!taskId(row?.id)||!bounded(row.title,512))){
      throw new Error('Invalid native catalog receipt.');
    }
    cursor=reply.next_before;catalogLoaded=true;
    select.replaceChildren(...reply.rows.map(row=>{
      const option=node('option',row.title);option.value=row.id;return option;
    }));
    repair.catalog(reply.rows);
    status.textContent=reply.rows.length?'':cursor?'Use Next page to continue.':'No native tasks on this page.';
  }

  function render(view,task){
    const previous=view.task;
    const sameView=same(previous?.identity,task.identity);
    view.task=task;
    if(sameView&&previous.sequence===task.sequence&&previous.controlled===task.controlled&&
       previous.pending_repair_operation===task.pending_repair_operation)return;
    repair.invalidate();
    recovery.invalidate();
    retireResult(view);
    followUpConsent.checked=false;
    if(previous&&!sameView)context.reset();
    followUp.hidden=task.follow_up_ready===null&&!followUpInput.value;
    if(followUp.hidden)resetFollowUp();
    text('native-task-title',task.title);
    text('native-worktree',`${task.branch} · ${task.worktree}`);
    text('native-lifecycle',task.status);
    text('native-detail',task.detail??'');
    draftGoal.hidden=task.draft_goal===null;
    text('native-draft-goal',task.draft_goal??'');
    text('native-output',task.output+(task.truncated?'\n[Earlier provider output was trimmed.]':''));
    const check=task.verification;
    verification.hidden=check.recipe===null;
    text('native-verification-shell',check.shell?`Shell ${check.shell}`:'');
    text('native-verification-command',check.recipe??'');
    text('native-verification-status',check.status);
    text('native-verification-output',check.output+(check.truncated?'\n[Earlier verification output was trimmed.]':''));
    stop.textContent=check.status==='Running'?'Stop verification':'Stop task';
    const sameApprovals=sameView&&JSON.stringify(previous.approvals)===JSON.stringify(task.approvals);
    if(previous?.status!==task.status||previous?.verification.status!==task.verification.status||!sameApprovals){
      document.dispatchEvent(new Event('aether-workspace-attention-changed'));
    }
    if(!sameApprovals){
      approvals.replaceChildren(...task.approvals.map(approval=>{
        const card=node('article');
        card.append(node('h3',approval.kind==='Command'?'Command approval request':'File change approval request'));
        if(approval.command)card.append(node('pre',approval.command));
        if(approval.cwd)card.append(node('p',approval.cwd));
        if(approval.reason)card.append(node('p',approval.reason));
        for(const file of approval.file_changes){
          const move=file.move_path==null?'':` → ${JSON.stringify(file.move_path)}`;
          card.append(node('pre',`${file.kind} ${JSON.stringify(file.path)}${move}\n${file.diff}`));
        }
        const decline=node('button','Decline request');decline.type='button';
        decline.addEventListener('click',()=>{
          if(approvals.contains(decline))requestDecision(decline,{kind:'decline',approval:approval.id});
        });
        card.append(decline);
        return card;
      }));
    }
  }

  async function choose(action){
    status.textContent=action.operation==='start'?'Preparing a managed worktree and native task…':
      action.operation.endsWith('draft')?'Saving the authored task draft…':'Opening the native task…';
    const reply=await call(action);
    if(reply?.kind!=='task')throw new Error('Missing native task admission receipt.');
    const task=validateNativeTask(reply.task);
    if(action.task&&task.identity.task!==action.task)throw new Error('Native task selection changed.');
    const view={task:null,timer:null,review:null,confirmed:true};
    active=view;panel.hidden=false;resultPanel.hidden=true;
    view.timer=setInterval(()=>void observe(view),250);
    render(view,task);
    status.textContent=task.draft_goal!==null?'Task draft saved. Open Task queue to review its readiness.':
      task.controlled?'Native task view attached.':'Viewing native task history and current evidence.';
    if(action.operation==='start'||action.operation.endsWith('draft'))form.reset();
    if(action.operation==='save_eva_draft')evaDraft=null;
    notifyWorkspaceChange(document);
  }

  function observe(view){
    if(busy||polling||active!==view)return;
    polling=refreshCurrent(view).catch(error=>{
      if(active===view)unconfirm(view,error);
    }).finally(()=>{polling=null;});
  }

  async function refreshCurrent(view){
    const reply=await call({operation:'observe',identity:view.task.identity});
    if(active!==view)return;
    if(reply?.kind!=='task')throw new Error('Missing native task progress receipt.');
    const previous=view.task;
    const replaced=!same(reply.task?.identity,previous.identity);
    const task=validateNativeTask(reply.task,replaced?null:previous);
    if(replaced&&(task.identity.task!==previous.identity.task||task.identity.incarnation===previous.identity.incarnation||
                 task.identity.generation!==previous.identity.generation+1||task.controlled)){
      throw new Error('Stale or foreign native task snapshot.');
    }
    view.confirmed=true;
    render(view,task);
    if(replaced)status.textContent='Viewing the task recovered by the Workspace host.';
    controls();
  }

  function unconfirm(view,error){
    repair.invalidate();
    recovery.invalidate();
    context.invalidatePreview();
    view.confirmed=false;
    retireResult(view);
    followUpConsent.checked=false;
    const message=`Host runtime state is unconfirmed. ${String(error?.message??error)}`;
    if(connection.textContent!==message)connection.textContent=message;
    controls();
  }

  function requestDecision(button,decision){
    if(button.disabled)return;
    const expected=confirmedTask();
    return work(()=>decide(decision,expected));
  }

  async function decide(decision,expected){
    const view=active,task=confirmedTask();
    if(!task?.controlled)throw new Error('Wait for confirmation of the current native task before acting.');
    // work() waits for any in-flight observation. Never move the click to
    // a newer sequence, even if it offers a similarly labelled action.
    if(!same(task.identity,expected?.identity)||task.sequence!==expected.sequence){
      throw new Error('The native task changed. Review its current state before acting.');
    }
    if(['verify','accept_verified','accept_manual'].includes(decision.kind))retireResult(view);
    try{
      const reply=await call({
        operation:'decide',identity:task.identity,sequence:task.sequence,operation_id:operationId(),decision,
      });
      if(active!==view)return;
      if(reply?.kind!=='task')throw new Error('Missing native task operation receipt.');
      render(view,validateNativeTask(reply.task,task));
    }catch(error){
      if(active===view)unconfirm(view,error);
      throw error;
    }
    status.textContent=decision.kind==='accept_verified'?'Verified work accepted by the Workspace host.':
      decision.kind==='accept_manual'?'Reviewed work accepted by the Workspace host.':
      decision.kind==='launch_draft'?'Queued task launch recorded by the Workspace host.':
      decision.kind==='verify'?'Verification request received by the Workspace host.':
      decision.kind==='follow_up'?'Follow-up sent to the Agent.':
      'Operation received by the Workspace host.';
  }

  async function inspectResult(){
    repair.invalidate();
    const view=active;
    if(view?.task.can_inspect&&!view.confirmed)await refreshCurrent(view);
    if(!confirmedTask()?.can_inspect)throw new Error('Wait for confirmation of the current native task before inspecting.');
    retireResult(view);
    const reply=await call({operation:'result',identity:view.task.identity});
    if(active!==view)return;
    const result=reply?.result;
    if(reply?.kind!=='result'||!same(result?.identity,view.task.identity)||!decimal(result.sequence)||
       result.sequence!==view.task.sequence||!bounded(result.status,262144)||
       !bounded(result.diff,1048576)||typeof result.truncated!=='boolean'||
       !bounded(result.validation,256)||typeof result.can_accept!=='boolean'||
       typeof result.can_accept_review!=='boolean'||(result.can_accept&&result.can_accept_review)||
       !nullable(result.detail,65536)){
      throw new Error('Invalid native result inspection receipt.');
    }
    text('native-validation',result.can_accept_review?'Human review required':result.validation);
    text('native-diff',[result.detail,result.status,result.diff,
      result.truncated?'[Worktree evidence was trimmed.]':''].filter(Boolean).join('\n')||
      'No worktree changes since the recorded baseline.');
    resultPanel.hidden=false;
    accept.hidden=!result.can_accept;
    acceptReviewed.hidden=!result.can_accept_review;
    if(result.can_accept||result.can_accept_review){
      view.review={sequence:result.sequence,kind:result.can_accept?'accept_verified':'accept_manual'};
    }
    status.textContent='Worktree inspected.';
    if(result.can_review_repair===true)repair.open();
  }

  async function release(){
    const view=active;
    const reply=await call({operation:'detach',identity:view.task.identity});
    if(reply?.kind!=='ack')throw new Error('Missing native task detach acknowledgement.');
    clearView(view);
    status.textContent='Native task view detached.';
  }

  function clearView(view){
    repair.invalidate();
    recovery.invalidate();
    clearInterval(view.timer);active=null;panel.hidden=true;
    retireResult(view);
    approvals.replaceChildren();
    for(const id of ['task-title','worktree','lifecycle','detail','draft-goal','output','connection',
                     'verification-shell','verification-command','verification-status','verification-output']){
      text('native-'+id,'');
    }
    resetFollowUp();
    context.reset();
    notifyWorkspaceChange(document);
  }

  function resetFollowUp(){
    messageInput.reset();
    followUp.reset();
    followUpInput.setCustomValidity('');
  }

  registerWorkspaceView(document,'Task',{
    current:()=>active?.task.identity.task,
    open(id){
      if(id&&active?.task.identity.task===id)return;
      if(active||busy||evaDraft){
        status.textContent='Detach the current task or finish reviewing its draft before opening another.';
        return;
      }
      if(id)return work(()=>choose({operation:'open',task:id}));
      if(!catalogLoaded)return work(()=>list());
    },
  });
  installSendShortcut(followUpInput,followUpSend);
  root.hidden=false;
  openEvaAttention=async (ticket, opened)=>{
    if(active||busy||evaDraft)throw new Error('Finish reviewing the current native task before opening another.');
    await work(()=>choose({operation:'open_eva_attention',ticket}),error=>{throw error;});
    opened();
    document.dispatchEvent?.(new CustomEvent('aether-open-tool',{detail:'workspace-native'}));
    byId('terminal-tools').open=true;
    byId('agent-workspace').open=true;
    root.open=true;
    panel.scrollIntoView({block:'start'});
    byId('native-task-title')?.focus({preventScroll:true});
  };
  prepareEvaDraft=async (draft, opened, closed)=>{
    const empty=()=>!active&&!busy&&!evaDraft&&!consent.checked&&verificationShell.value==='posix'&&![repository,title,goal,recipe].some(field=>field.value);
    if(!empty())throw new Error('Finish or clear the existing native task composer before opening Eva’s draft.');
    if(!await opened())throw new Error('The Eva task draft is no longer available.');
    if(!empty()){
      await closed();
      throw new Error('The task composer changed while Eva opened its draft.');
    }
    evaDraft={id:draft.id,closed};
    title.value=new TextEncoder().encode(draft.title).byteLength<=160?draft.title:'';
    goal.value=draft.goal;
    document.dispatchEvent?.(new CustomEvent('aether-open-tool',{detail:'workspace-native'}));
    byId('terminal-tools').open=true;
    byId('agent-workspace').open=true;
    root.open=true;
    status.textContent='Review Eva’s goal, choose a repository, and save the draft. Launch is a separate decision in the task queue.';
    root.scrollIntoView({block:'start'});
    repository.focus({preventScroll:true});
    controls();
  };
  root.addEventListener('toggle',()=>{if(root.open&&!catalogLoaded&&!active&&!evaDraft&&!busy)void work(()=>list());});
  refresh.addEventListener('click',()=>work(()=>list()));
  more.addEventListener('click',()=>work(()=>list(cursor)));
  select.addEventListener('change',controls);
  open.addEventListener('click',()=>work(()=>choose({operation:'open',task:select.value})));
  detach.addEventListener('click',()=>work(release));
  function editDraft(){
    consent.checked=false;
    controls();
  }
  function editMessage(){
    followUpConsent.checked=false;
    const size=new TextEncoder().encode(followUpInput.value).length;
    followUpInput.setCustomValidity(size>16384?'Keep the message within 16 KiB.':'');
    controls();
  }
  consent.addEventListener('change',()=>{
    sharedFields=consent.checked?authorFields.map(field=>field.value):null;
    controls();
  });
  verificationShell.addEventListener('change',editDraft);
  followUpConsent.addEventListener('change',()=>{
    sharedMessage=followUpConsent.checked?followUpInput.value:null;
    controls();
  });
  followUp.addEventListener('submit',event=>{
    event.preventDefault();
    controls();
    if(event.isComposing||followUpSend.disabled||!followUpInput.reportValidity())return;
    const expected=confirmedTask(),message=followUpInput.value;
    followUpConsent.checked=false;
    void work(async()=>{
      if(confirmedTask()?.follow_up_ready!==true){
        throw new Error('The native turn changed. Review the current task before sending.');
      }
      await decide({kind:'follow_up',text:message,consent:true},expected);
      resetFollowUp();
    },error=>{
      status.textContent=`Follow-up unconfirmed. Review the current task before sending again. ${String(error?.message??error)}`;
    });
  });
  form.addEventListener('submit',event=>{
    event.preventDefault();
    controls();
    if(event.isComposing||start.disabled)return;
    const [repository,title,goal,command,verification_shell]=sharedFields;
    consent.checked=false;
    void work(()=>choose({operation:'start',repository,title,goal,consent:true,
      verification:command.trim()?command:null,verification_shell}));
  });
  saveDraft.addEventListener('click',()=>{
    if(saveDraft.disabled||![repository,title,goal].every(field=>field.reportValidity()))return;
    const handoff=evaDraft?{operation:'save_eva_draft',operation_id:evaDraft.id}:{operation:'save_draft'};
    void work(()=>choose({...handoff,repository:repository.value,title:title.value,
      goal:goal.value,verification:recipe.value.trim()?recipe.value:null,
      verification_shell:verificationShell.value}));
  });
  discardEva.addEventListener('click',()=>{
    if(!evaDraft||busy)return;
    const draft=evaDraft;
    void work(async()=>{
      await draft.closed();
      evaDraft=null;
      form.reset();
      status.textContent='Eva task draft discarded.';
    });
  });
  stop.addEventListener('click',()=>requestDecision(stop,{kind:'stop'}));
  finish.addEventListener('click',()=>requestDecision(finish,{kind:'finish'}));
  inspect.addEventListener('click',()=>work(inspectResult));
  verify.addEventListener('click',()=>requestDecision(verify,{kind:'verify'}));
  accept.addEventListener('click',()=>requestDecision(accept,{kind:'accept_verified'}));
  acceptReviewed.addEventListener('click',()=>requestDecision(acceptReviewed,{kind:'accept_manual'}));
  controls();
}

if(typeof document!=='undefined')installNativeTasks(document,globalThis.__TAURI__?.core?.invoke);
