import {bindFilterInput} from './filter-input.js';
import {pageIndex} from './list-page.js';
import {workspaceView} from './workspace-views.js';

const labels=new Map([
  ['all','All'],['ready','Ready'],['waiting','Waiting'],['running','Running'],['review','Review'],
  ['accepted','Accepted'],['blocked','Blocked'],['unconfirmed','Unconfirmed'],['unavailable','Unavailable'],
]);
const bounded=(value,limit)=>typeof value==='string'&&value.length<=limit;
const idPrefix='jterm:task:v1:';
const taskId=value=>bounded(value,32768)&&value.startsWith(idPrefix)&&value.length>idPrefix.length&&!value.includes('\0');
const revision=value=>typeof value==='string'&&/^(0|[1-9][0-9]{0,19})$/.test(value)&&BigInt(value)<=0xffffffffffffffffn;
const same=(a,b)=>a?.task===b?.task&&a?.incarnation===b?.incarnation&&a?.generation===b?.generation;
const sameSet=(a,b)=>a.length===b.length&&a.every(id=>b.includes(id));
const unique=ids=>new Set(ids).size===ids.length;
const normalize=text=>text.normalize('NFKC').toLowerCase();
const terms=value=>normalize(value.slice(0,256)).trim().split(/\s+/).filter(Boolean);
const title=row=>row?.title||'Untitled task';
const text=(element,value)=>{if(element.textContent!==value)element.textContent=value;};
const dependencyLimit=32;

export function validateQueueSnapshot(next){
  if(!revision(next?.revision)||!Array.isArray(next.rows)||next.rows.length>256||
     !Array.isArray(next.tasks)||next.tasks.length>4096||
     !next.tasks.every(item=>taskId(item?.id)&&bounded(item.title,512)&&bounded(item.provider,128)&&
       bounded(item.directory,512)&&typeof item.available==='boolean')||
     !next.rows.every(row=>taskId(row?.id)&&bounded(row.title,512)&&bounded(row.state,128)&&
       labels.has(row.status)&&row.status!=='all'&&row.ready===(row.status==='ready')&&
       (row.reason===null||bounded(row.reason,1024))&&bounded(row.location,1024)&&
       Array.isArray(row.dependencies)&&row.dependencies.length<=dependencyLimit&&
       row.dependencies.every(id=>taskId(id)&&id!==row.id)&&unique(row.dependencies)&&
       Number.isInteger(row.waiting)&&row.waiting>=0&&row.waiting<=row.dependencies.length&&
       (row.waiting>0)===(row.status==='waiting'))||
     !unique(next.tasks.map(task=>task.id))||!unique(next.rows.map(row=>row.id))){
    throw new Error('Invalid shared task queue receipt.');
  }
  return next;
}

export function installWorkspaceQueue(document,{invoke,source,launch}){
  const byId=id=>document.getElementById('queue-'+id);
  const root=document.getElementById('workspace-queue'),status=byId('status'),items=byId('entries');
  const refresh=byId('refresh'),selected=byId('selected'),name=byId('task-title');
  const dependencies=byId('dependencies'),save=byId('save'),remove=byId('remove');
  const launchControls=byId('launch-controls'),confirm=byId('confirm'),start=byId('launch');
  const query=byId('query'),clear=byId('clear'),current=byId('current'),filters=byId('filters');
  const empty=byId('empty'),count=byId('count'),tasks=byId('tasks');
  const dependencyQuery=byId('dependency-query'),note=byId('plan-note');
  const plan=byId('plan'),resetPlan=byId('reset');
  const center=document.getElementById('terminal-tools');
  let request=0,busy=false,refreshQueued=false,nativeBusy=false,view=null,selectedIdentity=null,stale=false;
  let filter='all',entries=[],options=[],catalog=new Map();
  let planButtons=[];
  // A refresh can rebuild either list while its field contains preedit.
  // Only a committed input or an explicit reset may change these filters.
  let taskText='',dependencyText='';
  const taskInput=bindFilterInput(query,()=>{
    if(query.value===taskText)return controls();
    taskText=query.value;
    applyFilters();
  },controls);
  const dependencyInput=bindFilterInput(dependencyQuery,updateOptions,controls);
  const composing=()=>taskInput.composing||dependencyInput.composing;
  let serial=0;
  const selectedEntry=()=>entries.find(entry=>entry.row.id===selectedIdentity?.task);
  const picked=()=>Array.from(dependencies.selectedOptions,option=>option.value);

  function node(tag,value){
    const element=document.createElement(tag);
    if(value!==undefined)element.textContent=value;
    return element;
  }

  function feedback(value,failed=false){
    status.textContent=value;
    status.dataset.state=failed?'error':'notice';
  }

  const states=new Map();
  for(const [key,label] of labels){
    const button=node('button',label);
    button.type='button';
    button.dataset.state=key;
    button.setAttribute('aria-controls',items.id);
    button.addEventListener('click',()=>{
      filter=filter===key?'all':key;
      applyFilters();
      if(button.hidden)states.get('all').focus();
    });
    states.set(key,button);
    filters.append(button);
  }

  function applyFilters(){
    const words=terms(taskText),counts=new Map();
    let matches=0,visible=0;
    for(const entry of entries){
      const match=words.every(word=>entry.search.includes(word));
      if(match){
        matches++;
        counts.set(entry.row.status,(counts.get(entry.row.status)??0)+1);
      }
      entry.item.hidden=!match||filter!=='all'&&filter!==entry.row.status;
      if(!entry.item.hidden)visible++;
    }
    counts.set('all',matches);
    for(const [key,button] of states){
      const total=counts.get(key)??0;
      button.hidden=!total&&filter!==key&&key!=='all';
      button.setAttribute('aria-pressed',String(filter===key));
      text(button,labels.get(key)+' · '+total);
    }
    filters.hidden=!entries.length;
    clear.hidden=!taskText&&filter==='all';
    items.hidden=!visible;
    empty.hidden=!view||visible>0;
    if(!empty.hidden)empty.textContent=entries.length?'No tasks match these filters.':
      'The queue is empty. Open a native task and save its queue plan to add it.';
    text(count,view?visible+' of '+entries.length+' queued '+(entries.length===1?'task':'tasks'):'');
    items.scrollTop=0;
    controls();
  }

  function reset(){
    taskInput.reset();
    taskText=query.value='';
    filter='all';
    applyFilters();
  }

  function filterOptions(){
    const words=terms(dependencyText),visible=[];
    for(const {option,search} of options){
      // WebKit may still display and select hidden options. Retain the
      // actual nodes, but attach only matches and existing selections.
      if(option.selected||words.every(word=>search.includes(word)))visible.push(option);
    }
    const attached=dependencies.children;
    if(visible.length!==attached.length||visible.some((option,i)=>option!==attached[i])){
      dependencies.replaceChildren(...visible);
    }
  }

  function renderPlan(){
    const rows=[];
    planButtons=[];
    let selected=0;
    for(const {option,saved} of options){
      if(!option.selected&&!saved)continue;
      // Ctrl+A can select the entire catalog. Keep the review DOM bounded
      // while the multiple select and Reset still address every choice.
      if(option.selected&&++selected>dependencyLimit)continue;
      const change=!option.selected?'Removed':saved?'Saved':'Added';
      const action=option.selected?'Remove':'Restore';
      const item=node('li'),button=node('button',action);
      item.dataset.change=change.toLowerCase();
      button.type='button';
      button.setAttribute('aria-label',action+' dependency · '+option.textContent);
      button.addEventListener('click',()=>{
        if(button.disabled||!planButtons.includes(button)||!canEdit())return;
        const index=planButtons.indexOf(button);
        option.selected=change==='Removed';
        updatePlan();
        (planButtons[index]??planButtons.at(-1)??dependencies).focus({preventScroll:true});
      });
      item.append(node('span',change),node('bdi',option.textContent),button);
      rows.push(item);
      planButtons.push(button);
    }
    if(selected>dependencyLimit)rows.push(node('li',(selected-dependencyLimit)+' more selected. Refine the selection above.'));
    plan.replaceChildren(...rows);
    plan.hidden=!rows.length;
  }

  function fillDependencies(changes){
    const saved=new Set(selectedEntry()?.row.dependencies??[]);
    const choices=selectedIdentity?[...catalog.values()].filter(task=>task.id!==selectedIdentity.task):[];
    // Keep even a removed, unavailable dependency addressable by Reset.
    let missing=0;
    for(const id of new Set([...saved,...(changes?.keys()??[])])){
      if(!catalog.has(id)&&(saved.has(id)||changes?.get(id))){
        choices.push({id,title:'Unavailable task · '+(++missing),search:''});
      }
    }
    options=choices.map(task=>{
      const option=node('option',[task.title,task.directory].filter(Boolean).join(' · '));
      option.value=task.id;
      option.selected=changes?.get(task.id)??saved.has(task.id);
      return {option,search:task.search,saved:saved.has(task.id)};
    });
    filterOptions();
    renderPlan();
  }

  function updatePlan(){
    confirm.checked=false;
    filterOptions();
    renderPlan();
    controls();
  }

  // Native ownership can change before the next render. Do not apply a
  // press from the previous plan to the replacement task.
  function canEdit(){
    const identity=selectedIdentity;
    controls();
    return !!identity&&same(identity,selectedIdentity)&&!dependencies.disabled;
  }

  function controls(working=nativeBusy){
    nativeBusy=working;
    const task=source(),next=task?.identity??null;
    if(!same(next,selectedIdentity)){
      selectedIdentity=next;
      confirm.checked=false;
      dependencyInput.reset();
      dependencyText=dependencyQuery.value='';
      fillDependencies();
    }
    const entry=selectedEntry(),row=entry?.row;
    const hidden=!!entry?.item.hidden;
    current.hidden=!hidden;
    current.disabled=busy||nativeBusy;
    selected.hidden=!task||hidden;
    text(name,task?.title??'');
    refresh.disabled=busy;
    tasks.disabled=busy||nativeBusy;
    dependencyQuery.disabled=busy||nativeBusy||selected.hidden||!view||stale;
    dependencies.disabled=dependencyQuery.disabled||composing();
    for(const button of planButtons)if(button.disabled!==dependencies.disabled)button.disabled=dependencies.disabled;
    const values=picked(),changed=!sameSet(row?.dependencies??[],values);
    const tooMany=values.length>dependencyLimit;
    save.disabled=dependencies.disabled||tooMany||!!row&&!changed;
    resetPlan.disabled=dependencies.disabled||!changed;
    remove.disabled=dependencies.disabled||!row;
    launchControls.hidden=!task||task.draft_goal===null;
    confirm.disabled=dependencies.disabled||!task?.controlled||!row?.ready||changed||launchControls.hidden;
    if(confirm.disabled)confirm.checked=false;
    start.disabled=confirm.disabled||!confirm.checked;
    const visibleOptions=dependencies.children.length;
    const help=tooMany?'Choose at most 32 dependencies.':
      !visibleOptions&&options.length?'No matching dependencies.':
      !options.length?'No other tasks are available.':
      visibleOptions+' of '+options.length+' choices · '+values.length+' / '+dependencyLimit+' selected';
    text(note,help+(changed?' · Unsaved changes':''));
    note.dataset.state=tooMany?'error':'notice';
    for(const item of entries){
      const isCurrent=item===entry;
      if(isCurrent!==(item.button.getAttribute('aria-current')==='true')){
        if(isCurrent)item.button.setAttribute('aria-current','true');
        else item.button.removeAttribute('aria-current');
      }
      const disabled=busy||nativeBusy||taskInput.composing||!isCurrent&&!item.available;
      if(item.button.disabled!==disabled)item.button.disabled=disabled;
    }
  }

  async function work(message,action){
    if(busy)return;
    busy=true;
    items.setAttribute('aria-busy','true');
    feedback(message);
    controls();
    try{
      for(;;){
        refreshQueued=false;
        try{await action();}
        catch(error){
          stale=true;
          feedback(String(error?.message??error).slice(0,1024)+' Refresh the queue before making changes.',true);
        }
        // A return to the queue can outlive the snapshot in flight. Keep
        // controls locked across the follow-up read and never replay a write.
        const tool=center.dataset.center;
        if(!refreshQueued||!root.open||root.closest?.('details:not([open]),[hidden]')||
           (tool&&tool!==root.id&&tool!=='all'))break;
        feedback('Refreshing queue…');
        action=()=>read(true);
      }
    }finally{
      refreshQueued=false;
      busy=false;
      items.setAttribute('aria-busy','false');
      controls();
    }
  }

  async function call(choice){
    const id=++request;
    if(id>0xffffffff)throw new Error('Queue request counter exhausted.');
    const receipt=await invoke('workspace_queue',{request:id,choice});
    if(receipt?.request!==id)throw new Error('Stale shared task queue receipt.');
    return validateQueueSnapshot(receipt.value);
  }

  async function openTask(entry){
    if(busy||nativeBusy||entry&&(query.value!==taskText||taskInput.composing||
       !entries.includes(entry)||entry.item.hidden||entry.button.disabled))return;
    const controller=workspaceView(document,'Task');
    if(!controller){feedback('Native task controls are unavailable.',true);return;}
    const id=entry?.row.id;
    if(id&&controller.current()&&controller.current()!==id){
      feedback('Detach the current task in Native tasks before opening another.',true);
      tasks.focus();
      return;
    }
    // Opening the exact task is distinct from starting it. Only the native
    // task controller can acquire its view or authorize a later launch.
    document.dispatchEvent(new CustomEvent('aether-open-tool',{detail:'workspace-native'}));
    const origin=document.activeElement;
    try{
      if(id)await controller.open(id);
      if(document.activeElement!==origin||center.dataset.center!=='workspace-native')return;
      if(id&&controller.current()!==id)return;
      document.getElementById(controller.current()?'native-task-title':'native-repository').focus();
    }catch{feedback('Could not open this task. Refresh and try again.',true);}
  }

  function makeEntry(row){
    const task=catalog.get(row.id);
    const item=node('li'),button=node('button');
    const entry={row,item,button,available:!!task?.available};
    item.dataset.task=row.id;
    item.dataset.state=row.status;
    button.type='button';
    const linked=row.dependencies.map(id=>catalog.get(id)?.title??'Unavailable task');
    const heading=task?.title??title(row);
    const detail=[row.state,row.location,task?.provider,task?.directory].filter(Boolean).join(' · ');
    button.append(node('strong',heading),node('span',detail));
    if(linked.length){
      const pending=row.waiting?' · '+row.waiting+' awaiting acceptance':'';
      button.append(node('span','Dependencies · '+linked.join(', ')+pending));
    }
    if(row.reason)button.append(node('span',row.reason));
    button.title=task?.available?'Open task controls':'Task controls unavailable';
    button.addEventListener('click',()=>openTask(entry));
    button.addEventListener('keydown',event=>taskKey(event,entry));
    item.append(button);
    entry.search=normalize([heading,detail,labels.get(row.status),row.reason,...linked].join(' '));
    return entry;
  }

  function display(next,message,changes){
    view=next;
    stale=false;
    confirm.checked=false;
    // Number ambiguous display titles while retaining the source-qualified
    // identity as the only target passed to the native controller.
    const counts=new Map();
    for(const task of next.tasks)counts.set(title(task),(counts.get(title(task))??0)+1);
    catalog=new Map(next.tasks.map(task=>{
      const number=catalog.get(task.id)?.number??++serial;
      const label=title(task)+(counts.get(title(task))>1?' · Entry '+number:'');
      return [task.id,{...task,number,title:label,search:normalize([label,task.provider,task.directory].join(' '))}];
    }));
    entries=next.rows.map(makeEntry);
    items.replaceChildren(...entries.map(entry=>entry.item));
    fillDependencies(changes);
    applyFilters();
    feedback(message+' · revision '+next.revision+'.');
  }

  async function read(keep=false){
    const identity=selectedIdentity,original=options,changes=new Map();
    // Reapply just the user's edits to a fresh snapshot. An unrelated
    // dependency added in another view must survive the next save.
    if(keep&&identity)for(const {option,saved} of original){
      if(option.selected!==saved)changes.set(option.value,option.selected);
    }
    const next=await call({operation:'read'});
    if(view&&BigInt(next.revision)<BigInt(view.revision))throw new Error('Stale queue snapshot.');
    const retained=changes.size&&original===options&&same(identity,source()?.identity);
    display(next,retained?'Queue refreshed. Review your choices':'Queue refreshed',retained?changes:undefined);
  }

  async function edit(operation){
    const source=selectedIdentity,current=view.revision;
    const choice={operation,source,revision:current};
    if(operation==='save')choice.dependencies=picked();
    const next=await call(choice);
    const updated=next.rows.find(row=>row.id===source.task);
    if(BigInt(next.revision)!==BigInt(current)+1n||
       (operation==='save'?!updated||!sameSet(updated.dependencies,choice.dependencies):!!updated)){
      throw new Error('Queue update was not confirmed.');
    }
    display(next,operation==='save'?'Queue plan saved':'Task removed from queue');
  }

  function ignoreSearchKey(event){
    return event.defaultPrevented||event.isComposing||composing()||event.keyCode===229||
      event.metaKey||event.shiftKey||event.altKey||event.getModifierState?.('AltGraph');
  }

  function taskKey(event,entry){
    let key=event.key;
    if(ignoreSearchKey(event)||event.ctrlKey&&key==='Enter'){
      // A focused button would otherwise activate through its native default.
      if(entry&&key==='Enter')event.preventDefault();
      return;
    }
    if(event.ctrlKey){
      if(key.toLowerCase()==='n')key='ArrowDown';
      else if(key.toLowerCase()==='p')key='ArrowUp';
      else if(key!=='Home'&&key!=='End')return;
    }else if(!entry&&(key==='Home'||key==='End'))return;
    if(!['Enter','Escape','ArrowDown','ArrowUp','Home','End','PageUp','PageDown'].includes(key))return;
    event.preventDefault();
    if(key==='Escape'&&!entry){if(!event.repeat)reset();return;}
    if(busy||nativeBusy||query.value!==taskText)return;
    const matches=entries.filter(({item,button})=>!item.hidden&&!button.disabled);
    const at=matches.indexOf(entry);
    if(entry&&at<0)return;
    if(!matches.length){
      if(entries.some(({item})=>!item.hidden))feedback('No matching task controls are available. Refresh the queue.',true);
      return;
    }
    if(key==='Escape'){if(!event.repeat)query.focus();return;}
    if(key==='Enter'){if(!event.repeat)(entry??matches[0]).button.click();return;}
    const last=matches.length-1;
    let next;
    if(key==='Home'||key==='End')next=key==='Home'?0:last;
    else if(key==='PageDown'||key==='PageUp'){
      next=pageIndex(matches,Math.max(at,0),key==='PageDown'?1:-1,items.clientHeight,row=>row.button);
    }else if(key==='ArrowDown')next=at===last?0:at+1;
    else next=at<=0?last:at-1;
    const button=matches[next].button;
    button.focus({preventScroll:true});
    button.scrollIntoView?.({block:button.offsetHeight>items.clientHeight?'start':'nearest'});
  }

  query.addEventListener('keydown',event=>taskKey(event));
  function updateOptions(){
    dependencyText=dependencyQuery.value;
    filterOptions();
    controls();
  }
  dependencyQuery.addEventListener('keydown',event=>{
    if(ignoreSearchKey(event)||event.ctrlKey||!['Escape','Enter','ArrowDown'].includes(event.key))return;
    event.preventDefault();
    if(event.repeat)return;
    if(event.key==='Escape'){dependencyQuery.value='';updateOptions();}
    else dependencies.focus();
  });
  clear.addEventListener('click',()=>{reset();query.focus();});
  current.addEventListener('click',()=>{reset();selectedEntry()?.button.focus();});
  tasks.addEventListener('click',()=>openTask());
  root.hidden=false;
  function showQueue(){
    confirm.checked=false;
    if(!root.open)controls();
    else if(busy)refreshQueued=true;
    else void work(view?'Refreshing queue…':'Loading queue…',()=>read(true));
  }
  root.addEventListener('toggle',showQueue);
  // The workbench keeps tool sections mounted, so returning from a task
  // may leave details.open unchanged. Recheck readiness on that transition.
  center.addEventListener('aether-center-change',()=>{
    if(center.dataset.center===root.id&&root.open)showQueue();
    else if(confirm.checked){confirm.checked=false;controls();}
  });
  refresh.addEventListener('click',()=>work('Refreshing queue…',()=>read(true)));
  dependencies.addEventListener('change',updatePlan);
  resetPlan.addEventListener('click',()=>{
    if(resetPlan.disabled||!canEdit())return;
    for(const {option,saved} of options)if(option.selected!==saved)option.selected=saved;
    updatePlan();
    dependencies.focus({preventScroll:true});
  });
  confirm.addEventListener('change',()=>controls());
  save.addEventListener('click',()=>{if(canEdit()&&!save.disabled)return work('Saving queue plan…',()=>edit('save'));});
  remove.addEventListener('click',()=>{if(canEdit()&&!remove.disabled)return work('Removing task from queue…',()=>edit('remove'));});
  start.addEventListener('click',()=>{
    if(!canEdit()||start.disabled)return;
    const expected=view.revision,identity=selectedIdentity;
    confirm.checked=false;
    return work('Starting queued task…',async()=>{
      await launch(identity,expected);
      await read();
    });
  });
  applyFilters();
  return {controls};
}
