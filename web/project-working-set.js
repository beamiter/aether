import {acceptFull,clearPaint,paint} from './frames.js';
import {bindFilterInput} from './filter-input.js';
import {pageIndex} from './list-page.js';
const uuid=value=>typeof value==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
const text=(value,max)=>typeof value==='string'&&value.length<=max;
const host=value=>text(value,128)&&value.length>0&&!/[\p{Cc}\p{Cf}]/u.test(value);
const root=value=>text(value,4096)&&value.startsWith('/')&&!/[\0\ud800-\udfff]/u.test(value)&&new TextEncoder().encode(value).length<=4096;
const optionalPath=value=>value==null||root(value);
const sameSource=(a,b)=>!!a&&!!b&&a.kind===b.kind&&(a.kind==='local'||a.view===b.view&&a.host_id===b.host_id);

export function validateProjectWorkingSet(value,source,queryRoot){
  const snapshot=value?.snapshot;
  if(!sameSource(value?.source,source)||value.query_root!==queryRoot||!host(value.expected_host_id)||
     (source.kind==='remote'&&value.expected_host_id!==source.host_id)||
     snapshot?.host_id!==value.expected_host_id||!root(snapshot.root)||
     !text(snapshot.revision,64)||!/^[0-9a-f]{64}$/.test(snapshot.revision)||
     typeof snapshot.truncated!=='boolean'||!Array.isArray(snapshot.entries)||snapshot.entries.length>64){
    throw new Error('Invalid project working-set identity or snapshot.');
  }
  const ids=new Set();
  for(const entry of snapshot.entries){
    const prefix=entry?.kind==='Cli'?'jterm:cli:':entry?.kind==='Task'?'jterm:task:':null;
    if(!prefix||!text(entry.conversation,8192)||!entry.conversation.startsWith(prefix)||
       ids.has(entry.conversation)||!text(entry.title,256)||
       !['running','interrupted','saved','busy','unconfirmed'].includes(entry.state)||
       (entry.state==='running'?!uuid(entry.epoch):entry.epoch!=null)||
       !optionalPath(entry.cwd)||!optionalPath(entry.worktree)){
      throw new Error('Invalid registered project activity.');
    }
    ids.add(entry.conversation);
  }
  return snapshot;
}

export function validateProjectTerminal(value,source,workingSet,entry){
  const snapshot=value?.snapshot;
  if(!sameSource(value?.source,source)||value.expected_host_id!==workingSet.host_id||
     snapshot?.host_id!==workingSet.host_id||snapshot.root!==workingSet.root||snapshot.revision!==workingSet.revision||
     snapshot.conversation!==entry.conversation||snapshot.epoch!==entry.epoch||
     snapshot.frame?.session!==entry.epoch.replaceAll('-','')||snapshot.frame.epoch!==1){
    throw new Error('Invalid terminal screen identity.');
  }
  return snapshot;
}

const activityState={
  running:'Running',busy:'Busy · preparation, validation or handoff',saved:'Saved',
  interrupted:'Interrupted',unconfirmed:'Unconfirmed · process identity or CWD unavailable'
};
const fold=value=>value.normalize('NFC').toLowerCase();

export function installProjectWorkingSet(document,invoke,remote,renderer={acceptFull,clearPaint,paint},handoff){
  const get=id=>document.getElementById('pws-'+id);
  const tools=document.getElementById('terminal-tools'),heading=document.getElementById('center-heading');
  const source=get('source'),project=get('root'),review=get('review'),status=get('status');
  const snapshotPanel=get('snapshot'),entries=get('entries');
  const filter=get('filter'),kind=get('kind'),state=get('state'),reset=get('reset');
  const terminal=get('terminal'),canvas=get('terminal-canvas'),terminalStatus=get('terminal-status');
  let sequence=0,intent=0,pending=false,selection=null,observed=null;
  let rows=[],visible=[],previewing=null,committedRoot=project.value;

  if(!['local','remote'].includes(source.value))source.value='local';
  function selected(){
    if(source.value==='local')return {kind:'local'};
    const value=source.value==='remote'&&remote();
    return value?{kind:'remote',view:value.view,host_id:value.host_id}:null;
  }
  const key=()=>JSON.stringify([selected(),committedRoot]);
  const rootInput=bindFilterInput(project,controls,controls);
  const filterInput=bindFilterInput(filter,applyFilters,updateActions);

  function clearTerminal(){
    previewing=null;
    terminal.hidden=true;canvas.hidden=true;
    terminalStatus.textContent=get('terminal-title').textContent='';
    renderer.clearPaint(canvas);
    updateActions();
  }
  function closePreview(){
    const button=previewing?.row.view;
    clearTerminal();
    button?.focus();
  }
  get('close').addEventListener('click',closePreview);
  terminal.addEventListener('keydown',event=>{
    if(event.key==='Escape'&&!event.isComposing&&event.keyCode!==229){
      event.preventDefault();
      closePreview();
    }
  });
  function resetFilters(){
    filterInput.reset();
    filter.value=kind.value=state.value='';
  }
  function clear(){
    observed=null;rows=[];visible=[];
    handoff?.closeProject();
    clearTerminal();resetFilters();
    snapshotPanel.hidden=true;
    entries.replaceChildren();
    for(const name of ['host','project','revision','bounds','count'])get(name).textContent='';
  }
  function controls(){
    const selectedRemote=remote();
    const option=get('remote-option');option.disabled=!selectedRemote;
    const label=selectedRemote?`Current SSH Workspace · ${selectedRemote.alias} (${selectedRemote.host_id})`:'Connect a verified Remote Workspace first';
    if(option.textContent!==label)option.textContent=label;
    // Preedit may be cancelled. Only committed changes retire a project writer.
    if(!rootInput.composing)committedRoot=project.value;
    const current=key();
    if(current!==selection){selection=current;intent++;clear();status.textContent='';}
    source.disabled=project.disabled=pending;
    review.disabled=pending||rootInput.composing||!selected()||!root(committedRoot);
    updateActions();
  }
  function current(row){
    return observed&&selection===key()&&project.value===committedRoot&&visible.includes(row);
  }
  function updateActions(){
    const blocked=rootInput.composing||filterInput.composing;
    for(const row of rows){
      if(!row.view)continue;
      row.view.disabled=blocked||row.item.hidden||(previewing?.row===row&&previewing.pending);
      if(row.resume)row.resume.disabled=blocked||row.item.hidden;
    }
    reset.disabled=filterInput.composing||!(filter.value||kind.value||state.value);
  }
  function applyFilters(){
    if(filterInput.composing)return;
    const words=fold(filter.value).split(/\s+/u).filter(Boolean);
    visible=rows.filter(({item,entry,search})=>{
      item.hidden=!!((kind.value&&kind.value!==entry.kind)||(state.value&&state.value!==entry.state)||
        words.some(word=>!search.includes(word)));
      return !item.hidden;
    });
    if(previewing&&previewing.row.item.hidden)clearTerminal();
    get('count').textContent=visible.length?`${visible.length} of ${rows.length} ${rows.length===1?'activity':'activities'}`:
      rows.length?'No matching activities':'';
    updateActions();
  }
  for(const field of [kind,state])field.addEventListener('change',applyFilters);
  reset.addEventListener('click',()=>{
    resetFilters();applyFilters();filter.focus();
  });

  function navigating(event){
    return !event.defaultPrevented&&!event.altKey&&!event.metaKey&&!event.shiftKey&&
      !event.isComposing&&event.keyCode!==229&&!rootInput.composing&&!filterInput.composing;
  }
  function find(event){
    if(observed&&rows.length&&navigating(event)&&event.ctrlKey&&event.key.toLowerCase()==='f'){
      event.preventDefault();filter.focus();filter.select();
    }
  }
  // View and Close move focus to each other. Continue may focus a writable
  // terminal before keyup. GTK can reset repeat on a modifier transition.
  const heldEnter=new Set();
  document.getElementById('project-working-set').addEventListener('keydown',event=>{
    if(event.key==='Enter'&&event.target.tagName==='BUTTON'&&!event.isComposing&&event.keyCode!==229){
      if(event.repeat)event.preventDefault();
      else if(!event.defaultPrevented)heldEnter.add(event.code);
    }
    find(event);
  });
  tools.addEventListener('keydown',event=>{
    if(event.key==='Enter'&&heldEnter.has(event.code)&&(event.repeat||event.code))event.preventDefault();
  },true);
  document.addEventListener?.('keyup',event=>{if(event.key==='Enter')heldEnter.delete(event.code);},true);
  document.defaultView?.addEventListener('blur',()=>heldEnter.clear());
  heading.addEventListener('keydown',event=>{
    if(tools.dataset.center==='project-working-set')find(event);
  });
  function navigate(event,row){
    if(!navigating(event)||!observed)return;
    const {key,ctrlKey}=event;
    if(key==='Escape'&&!ctrlKey){
      if(row){event.preventDefault();filter.focus();}
      else if(filter.value){event.preventDefault();filter.value='';applyFilters();}
      return;
    }
    if(!visible.length)return;
    const i=visible.indexOf(row),last=visible.length-1;
    const down=ctrlKey?key.toLowerCase()==='n':key==='ArrowDown'||(!row&&key==='Enter');
    const up=ctrlKey?key.toLowerCase()==='p':key==='ArrowUp';
    let next;
    if((key==='Home'||key==='End')&&(row||ctrlKey))next=key==='Home'?0:last;
    else if(down)next=Math.min(i+1,last);
    else if(up)next=row?Math.max(i-1,0):last;
    else if(!ctrlKey&&(key==='PageDown'||key==='PageUp')){
      const step=key==='PageDown'?1:-1;
      const height=entries.closest('.panel-content').clientHeight;
      next=row?pageIndex(visible,i,step,height,r=>r.item):step>0?0:last;
    }else return;
    event.preventDefault();
    visible[next].item.focus();
  }
  filter.addEventListener('keydown',event=>navigate(event));

  async function preview(row){
    if(row.view.disabled||!current(row))return;
    const {entry}=row,snapshot=observed,chosen=selected(),request=++sequence;
    clearTerminal();
    const read=previewing={row,pending:true};
    terminal.hidden=false;terminalStatus.textContent='Reading terminal screen…';
    get('terminal-title').textContent=entry.title||'Terminal';
    updateActions();
    get('close').focus();
    terminal.scrollIntoView?.({block:'start'});
    try{
      if(request>0xffffffff)throw new Error('Terminal screen request identity exhausted.');
      const reply=await invoke('workspace_project_terminal',{request,source:chosen,root:snapshot.root,
        revision:snapshot.revision,conversation:entry.conversation,epoch:entry.epoch});
      if(read!==previewing||!current(row))return;
      if(reply?.request!==request)throw new Error('Stale terminal screen response.');
      const screen=validateProjectTerminal(reply.value,chosen,snapshot,entry);
      const frame=renderer.acceptFull(null,screen.frame,{session:entry.epoch.replaceAll('-',''),epoch:1});
      renderer.paint(canvas,frame);canvas.hidden=false;terminalStatus.textContent='Terminal screen snapshot · read only';
    }catch(error){
      if(read===previewing&&current(row)){canvas.hidden=true;terminalStatus.textContent=String(error?.message??error);}
    }finally{
      if(read===previewing){
        read.pending=false;
        if(!current(row))clearTerminal();
        else updateActions();
      }
    }
  }
  function resume(row){
    if(row.resume.disabled||!current(row))return;
    const {entry}=row,snapshot=observed;
    const target={source:selected(),root:snapshot.root,revision:snapshot.revision,
      conversation:entry.conversation,epoch:entry.epoch};
    clearTerminal();
    // In the dedicated project tool the CLI view, its status and Detach are
    // hidden siblings. Show them before requesting a writable attachment.
    let origin=row.resume;
    if(tools.dataset.center==='project-working-set'){
      document.dispatchEvent(new CustomEvent('aether-open-tool',{detail:'agent-workspace'}));
      if(tools.dataset.center!=='agent-workspace'||!current(row))return;
      origin=heading;
    }
    void handoff.openProject(target,[entry.title||'Terminal',entry.cwd,snapshot.host_id].filter(Boolean).join(' · '),origin);
  }
  function element(tag,value){const node=document.createElement(tag);node.textContent=value;return node;}
  function activity(entry){
    const item=document.createElement('li'),label=entry.kind==='Cli'?'Terminal':'Task';
    const detail=`${label} · ${activityState[entry.state]}`;
    const row={item,entry,search:fold([entry.title,detail,entry.cwd,entry.worktree].join(' '))};
    item.tabIndex=-1;
    item.addEventListener('keydown',event=>{if(event.target===item)navigate(event,row);});
    item.append(element('h4',entry.title||label),element('p',detail));
    if(entry.cwd)item.append(element('p',`CWD: ${entry.cwd}`));
    else if(!['saved','unconfirmed'].includes(entry.state))item.append(element('p','CWD unavailable'));
    if(entry.worktree)item.append(element('p',`Registered worktree: ${entry.worktree}`));
    if(entry.kind==='Cli'&&entry.state==='running'){
      row.view=element('button','View terminal screen');
      row.view.type='button';row.view.className='pws-terminal-view';
      row.view.addEventListener('click',()=>{void preview(row);});item.append(row.view);
      if(handoff){
        row.resume=element('button','Continue terminal here');
        row.resume.type='button';row.resume.className='pws-terminal-continue';
        row.resume.addEventListener('click',()=>resume(row));item.append(row.resume);
      }
    }
    const identity=document.createElement('details');
    identity.append(element('summary','Activity identity'),element('pre',entry.conversation));
    if(entry.epoch)identity.append(element('p',`Live epoch: ${entry.epoch}`));
    item.append(identity);
    return row;
  }
  function render(snapshot){
    observed=snapshot;
    get('host').textContent=`Owning host: ${snapshot.host_id}`;
    get('project').textContent=`Host-side project root: ${snapshot.root}`;
    get('revision').textContent=`Snapshot revision: ${snapshot.revision}`;
    get('bounds').hidden=!snapshot.truncated;
    get('bounds').textContent=snapshot.truncated?'Incomplete snapshot: more registered activity exists beyond the host limit.':'';
    rows=snapshot.entries.map(activity);
    entries.replaceChildren(...rows.map(row=>row.item));
    get('filters').hidden=!rows.length;
    applyFilters();
    snapshotPanel.hidden=false;
    status.textContent=rows.length?'Project working set reviewed.':'No registered project activity in this snapshot.';
  }
  get('query').addEventListener('submit',event=>{
    event.preventDefault();controls();if(review.disabled||event.isComposing)return;
    const chosen=selected(),queryRoot=project.value,scope=key(),ticket=++intent,request=++sequence;
    pending=true;clear();status.textContent='Reading registered project activity…';controls();
    void (async()=>{
      try{
        if(request>0xffffffff)throw new Error('Project working-set request identity exhausted.');
        const reply=await invoke('workspace_project_working_set',{request,source:chosen,root:queryRoot});
        if(ticket!==intent||scope!==key())return;
        if(reply?.request!==request)throw new Error('Stale project working-set response.');
        render(validateProjectWorkingSet(reply.value,chosen,queryRoot));
      }catch(error){if(ticket===intent){clear();status.textContent=String(error?.message??error);}}
      finally{pending=false;controls();}
    })();
  });
  for(const event of ['input','change'])source.addEventListener(event,controls);
  project.addEventListener('change',controls);
  controls();
  return {controls};
}
