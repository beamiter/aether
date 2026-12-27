import {bindFilterInput} from './filter-input.js';

const bounded=(value,limit)=>typeof value==='string'&&value.length<=limit;
const revision=value=>typeof value==='string'&&/^[1-9][0-9]{0,19}$/.test(value);
const sameView=(left,right)=>left?.id===right?.id&&left?.generation===right?.generation;
const sameTask=(a,b)=>a&&b&&a.task===b.task&&a.incarnation===b.incarnation&&a.generation===b.generation;
const sameRepository=(a,b)=>a?.identity?.full_name===b.identity.full_name&&a?.path===b.path;
const commit=value=>typeof value==='string'&&/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value);
const states={
  draft:'Draft',in_progress:'Delivery in progress',partially_integrated:'Partially integrated',
  needs_attention:'Needs your attention',completed:'Mission completed',
};
const checks={passed:'Passed',failed:'Failed',blocked:'Blocked',not_run:'Not run',stale:'Stale'};

export function installWorkspaceMissions(document,{invoke,source}){
  const byId=id=>document.getElementById('mission-'+id);
  const root=document.getElementById('workspace-mission'),panel=byId('view'),status=byId('status');
  const select=byId('select'),open=byId('open'),refresh=byId('refresh'),create=byId('new');
  const createForm=byId('create'),editForm=byId('edit');
  const title=byId('title'),goal=byId('goal'),repository=byId('repository'),target=byId('target');
  const editTitle=byId('edit-title'),editGoal=byId('edit-goal'),save=byId('save');
  const inspect=byId('inspect'),freeze=byId('freeze'),reportPanel=byId('report');
  const useTask=byId('use-task'),fields=[title,goal,repository,target];
  let sequence=0,busy=false,loaded=false,selected=null;
  let shownTask=null,draftTask=null,uncertainCreate=false,confirmed=false,inspection=null;
  const inputs=[
    ...fields.map(field=>bindFilterInput(field,updateDraft,()=>{
      if(!draftTask)draftTask=shownTask;
      controls();
    })),
    ...[editTitle,editGoal].map(field=>bindFilterInput(field,()=>{
      if(dirty())retireEvidence();
      controls();
    },controls)),
  ];

  function hasDraft(){
    return fields.some(input=>input.value!==(input.defaultValue??''));
  }
  function updateDraft(){
    if(!hasDraft())draftTask=null;
    else if(!draftTask)draftTask=shownTask;
    controls();
  }
  function retireEvidence(){
    inspection=null;
    renderReport(null);
  }

  function dirty(){
    return !!selected&&(editTitle.value!==selected.title||editGoal.value!==selected.goal);
  }
  function controls(){
    const active=source(),editing=dirty();
    // A draft can predate the first confirmed task. Pin that first owner
    // even when no further input occurs before switching tasks again.
    if(active&&!draftTask&&hasDraft())draftTask=active.identity;
    const locked=busy||inputs.some(input=>input.composing);
    const current=confirmed&&selected?.identity.id===select.value;
    const changed=draftTask&&!sameTask(draftTask,active?.identity);
    shownTask=active?.identity;
    const label=active?`Native task “${active.title}” · ${active.worktree} · Run ${active.identity.incarnation}`:
      'Open a native task to link its worktree.';
    const hint=changed?'The selected task changed. Your draft has been kept. '+label:label;
    if(byId('source').textContent!==hint)byId('source').textContent=hint;
    useTask.hidden=!changed||!active;
    useTask.disabled=locked||useTask.hidden;
    refresh.disabled=locked;
    select.disabled=locked||!select.options.length;
    open.disabled=locked||!select.value;
    open.textContent=editing?'Discard edits and open selected':'Open Mission';
    create.disabled=locked||!active||editing||!!changed||uncertainCreate;
    for(const input of [...fields,editTitle,editGoal])input.disabled=busy;
    editTitle.readOnly=editGoal.readOnly=!current;
    save.disabled=locked||!current||!editing;
    inspect.disabled=locked||!current||editing;
    freeze.disabled=inspect.disabled||!inspection?.can_freeze;
  }

  function work(button,action){
    controls();
    if(button.disabled)return;
    busy=true;controls();
    return action().catch(error=>{
      if(button===refresh)confirmed=false;
      const hint=button===create?' Refresh Missions and check the catalog before retrying.':
        selected&&!confirmed?' Reopen the saved plan before continuing.':'';
      status.textContent=String(error?.message??error)+hint;
    })
      .finally(()=>{busy=false;controls();});
  }

  function node(tag,text){
    const element=document.createElement(tag);
    if(text!==undefined)element.textContent=text;
    return element;
  }

  function catalog(rows,preferred){
    if(!Array.isArray(rows)||rows.length>64||rows.some(row=>!bounded(row?.id,128)||!row.id||!bounded(row.title,256))||
       new Set(rows.map(row=>row.id)).size!==rows.length||(preferred&&!rows.some(row=>row.id===preferred))){
      throw new Error('Invalid Mission catalog receipt.');
    }
    const current=preferred??select.value;
    select.replaceChildren(...rows.map(row=>{
      const duplicate=rows.some(other=>other!==row&&other.title===row.title);
      const option=node('option',duplicate?`${row.title} · ${row.id}`:row.title);
      option.value=row.id;return option;
    }));
    if(rows.some(row=>row.id===current))select.value=current;
    loaded=true;
  }

  async function dispatch(choice){
    const request=++sequence;
    if(request>0xffffffff)throw new Error('Mission request counter exhausted.');
    const receipt=await invoke('workspace_mission',{request,choice});
    if(receipt?.request!==request||!receipt.value)throw new Error('Stale Mission response.');
    return receipt.value;
  }

  function validView(view,inspected=false){
    const identity=view?.identity;
    if(!bounded(identity?.id,128)||!identity.id||!revision(identity.revision)||
       !Number.isInteger(identity.generation)||identity.generation<=0||identity.generation>0xffffffff||
       !bounded(view.title,256)||!bounded(view.goal,16384)||!bounded(view.environment,512)||
       !Array.isArray(view.repositories)||view.repositories.length>16||
       view.repositories.some(repo=>!bounded(repo?.identity?.full_name,256)||!repo.identity.full_name||
         !bounded(repo.path,8192)||!bounded(repo.target_ref,512)||!Array.isArray(repo.tasks)||repo.tasks.length>32||
         repo.tasks.some(task=>!task?.conversation||!task.run_id||!task.task_id))||
       view.current_inspection!==inspected||typeof view.can_freeze!=='boolean'||
       (view.can_freeze&&(!inspected||!view.repositories.length))){
      throw new Error('Invalid Mission plan receipt.');
    }
    const {report}=view;
    // Rust projects the evidence in plan order. A claim of adoptable
    // candidates must cover each repository on this exact plan revision.
    if((inspected||report!==null)&&(
      report?.id!==identity.id||String(report.revision)!==identity.revision||!Object.hasOwn(states,report.state)||
      !Array.isArray(report.errors)||!Array.isArray(report.repositories)||
      report.repositories.length!==view.repositories.length||report.repositories.some((repo,index)=>
        !sameRepository(repo,view.repositories[index])||!Array.isArray(repo.errors)||!Array.isArray(repo.checks)||
        repo.checks.some(check=>!Object.hasOwn(checks,check?.status))||
        (view.can_freeze&&(repo.observed?.dirty!==false||!commit(repo.observed.head)))))){
      throw new Error('Invalid Mission evidence receipt.');
    }
    return view;
  }

  function renderPlan(view){
    const entries=view.repositories.map(repo=>{
      const card=node('article');
      card.append(node('h3',repo.identity.full_name),node('p',repo.path),
        node('p',`Target ${repo.target_ref}`),node('p',`Baseline ${repo.baseline||'pending'}`),
        node('p',`Candidate ${repo.candidate||'not frozen'}`));
      for(const task of repo.tasks){
        card.append(node('p',`Linked task ${task.task_id} · Run ${task.run_id}`));
      }
      return card;
    });
    byId('repositories').replaceChildren(...entries);
  }

  function renderReport(view){
    const report=view?.report;
    reportPanel.hidden=!report;
    const output=byId('evidence');
    if(!report){
      byId('report-title').textContent=byId('evidence-state').textContent='';
      output.replaceChildren();return;
    }
    byId('report-title').textContent=states[report.state];
    byId('evidence-state').textContent=view.current_inspection?
      `Current inspection · ${view.environment}`:'Saved observation · inspect again to verify current evidence';
    output.replaceChildren(...report.errors.map(error=>node('p',error)),...report.repositories.map(repo=>{
      const card=node('article');
      card.append(node('h4',repo.identity.full_name));
      if(repo.observed){
        card.append(node('p',`Observed HEAD ${repo.observed.head}`),
          node('p',repo.observed.dirty?'Worktree has uncommitted changes':'Worktree is clean'));
      }
      card.append(node('p',`Commit ${repo.committed?'verified':'pending'} · Push ${repo.pushed?'verified':'unverified'} · Integration ${repo.integrated?'verified':'unverified'}`));
      for(const check of repo.checks){
        const text=[`${check.check_name} · ${checks[check.status]??'Unknown'} · ${check.environment}`,
          check.receipt_id,check.detail].filter(Boolean).join(' · ');
        const result=node('p',text);
        result.dataset.check=check.status;
        card.append(result);
      }
      for(const error of repo.errors)card.append(node('p',error));
      return card;
    }));
  }

  function display(value,message){
    const {view}=value;
    catalog(value.rows,view.identity.id);
    selected=view;confirmed=true;
    inspection=view.current_inspection?view:null;
    editTitle.value=view.title;
    editGoal.value=view.goal;
    byId('selected-title').textContent=view.title;
    renderPlan(view);renderReport(view);panel.hidden=false;
    status.textContent=`${message} · revision ${view.identity.revision}.`;
  }

  async function refreshAll(){
    retireEvidence();
    const value=await dispatch({operation:'list'});
    catalog(value.rows);
    uncertainCreate=false;
    status.textContent=value.rows.length?'Mission catalog refreshed.':'No saved Missions.';
  }

  async function load(){
    const id=select.value,prior=selected?.identity.generation??0;
    confirmed=false;retireEvidence();
    const value=await dispatch({operation:'open',id}),view=validView(value.view);
    if(id!==select.value||view.identity.id!==id||view.identity.generation<=prior)throw new Error('Mission selection changed.');
    display(value,'Mission opened');
  }

  async function createMission(){
    const task=source(),prior=selected?.identity.generation??0;
    if(!task||dirty()||(draftTask&&!sameTask(draftTask,task.identity)))return;
    confirmed=false;retireEvidence();
    uncertainCreate=true;
    const choice={operation:'create',source:task.identity,title:title.value,goal:goal.value,
      repository:repository.value,target_ref:target.value};
    const value=await dispatch(choice);
    const view=validView(value.view);
    const repo=view.repositories[0];
    if(view.identity.generation<=prior||view.identity.revision!=='1'||
       view.title!==choice.title||view.goal!==choice.goal||
       view.repositories.length!==1||repo.path!==task.worktree||repo.target_ref!==choice.target_ref||
       repo.identity.full_name.toLowerCase()!==choice.repository.toLowerCase()||
       !repo.tasks.some(link=>link.conversation===task.identity.task&&link.run_id===task.identity.incarnation)){
      throw new Error('Mission did not link the selected native task.');
    }
    display(value,'Mission saved');
    createForm.reset();
    uncertainCreate=false;draftTask=null;
    document.dispatchEvent(new Event('aether-workspace-attention-changed'));
  }

  async function selectedAction(operation,extra,message,mutated){
    const previous=selected.identity,review=inspection;
    if(mutated)confirmed=false;
    retireEvidence();
    const value=await dispatch({operation,identity:previous,...extra}),view=validView(value.view,operation==='inspect');
    if(select.value!==previous.id||!sameView(previous,view.identity)||
       BigInt(view.identity.revision)!==BigInt(previous.revision)+(mutated?1n:0n)){
      throw new Error('Mission revision changed. Reopen the saved plan.');
    }
    const expected=operation==='save'?extra:selected;
    if(view.title!==expected.title||view.goal!==expected.goal||view.repositories.length!==selected.repositories.length||
       view.repositories.some((repo,index)=>{
         const prior=selected.repositories[index];
         const candidate=operation==='freeze'?review.report.repositories[index].observed.head:prior.candidate;
         return !sameRepository(repo,prior)||repo.target_ref!==prior.target_ref||repo.candidate!==candidate;
       })){
      throw new Error('The Mission reply does not match the reviewed plan.');
    }
    display(value,message);
    if(mutated)document.dispatchEvent(new Event('aether-workspace-attention-changed'));
  }

  root.hidden=false;
  root.addEventListener('toggle',()=>{if(root.open&&!loaded)void work(refresh,refreshAll);});
  refresh.addEventListener('click',()=>work(refresh,refreshAll));
  open.addEventListener('click',()=>work(open,load));
  select.addEventListener('change',()=>{
    retireEvidence();
    status.textContent=selected?.identity.id===select.value&&confirmed?
      'Inspect again to check delivery evidence.':'Open the selected Mission to work on it.';
    controls();
  });
  useTask.addEventListener('click',()=>{
    if(useTask.disabled)return;
    if(sameTask(shownTask,source()?.identity))draftTask=shownTask;
    controls();
  });
  createForm.addEventListener('submit',event=>{
    event.preventDefault();
    if(!event.isComposing)void work(create,createMission);
  });
  editForm.addEventListener('submit',event=>{
    event.preventDefault();
    if(!event.isComposing)void work(save,()=>selectedAction('save',{title:editTitle.value,goal:editGoal.value},'Mission saved',true));
  });
  inspect.addEventListener('click',()=>work(inspect,()=>selectedAction('inspect',{},'Delivery evidence inspected',false)));
  freeze.addEventListener('click',()=>work(freeze,()=>selectedAction('freeze',{},'Candidates frozen',true)));
  controls();
  return {controls};
}
