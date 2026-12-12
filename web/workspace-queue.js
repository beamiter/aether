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
  const center=document.getElementById('terminal-tools');
  let request=0,busy=false,nativeBusy=false,view=null,selectedIdentity=null,stale=false;
  let filter='all',entries=[],options=[],catalog=new Map(),visibleOptions=0;
  let serial=0;
  const selectedEntry=()=>entries.find(entry=>entry.row.id===selectedIdentity?.task);
  const picked=()=>Array.from(dependencies.selectedOptions,option=>option.value);
  const dirty=()=>!sameSet(selectedEntry()?.row.dependencies??[],picked());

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
    const words=terms(query.value),counts=new Map();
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
    clear.hidden=!query.value&&filter==='all';
    items.hidden=!visible;
    empty.hidden=!view||visible>0;
    if(!empty.hidden)empty.textContent=entries.length?'No tasks match these filters.':
      'The queue is empty. Open a native task and save its queue plan to add it.';
    text(count,view?visible+' of '+entries.length+' queued '+(entries.length===1?'task':'tasks'):'');
    items.scrollTop=0;
    controls();
  }

  function reset(){
    query.value='';
    filter='all';
    applyFilters();
  }

  function filterOptions(){
    const words=terms(dependencyQuery.value);
    visibleOptions=0;
    for(const {option,search} of options){
      // A filter must never drop an accepted or locally edited selection.
      option.hidden=!option.selected&&!words.every(word=>search.includes(word));
      if(!option.hidden)visibleOptions++;
    }
  }

  function fillDependencies(prior=selectedEntry()?.row.dependencies??[]){
    const choices=selectedIdentity?[...catalog.values()].filter(task=>task.id!==selectedIdentity.task):[];
    for(const id of prior)if(!catalog.has(id))choices.push({id,title:'Unavailable task',search:''});
    options=choices.map(task=>{
      const option=node('option',[task.title,task.directory].filter(Boolean).join(' · '));
      option.value=task.id;
      option.selected=prior.includes(task.id);
      return {option,search:task.search};
    });
    dependencies.replaceChildren(...options.map(entry=>entry.option));
    filterOptions();
  }

  function controls(working=nativeBusy){
    nativeBusy=working;
    const task=source(),next=task?.identity??null;
    if(!same(next,selectedIdentity)){
      selectedIdentity=next;
      confirm.checked=false;
      dependencyQuery.value='';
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
    dependencies.disabled=busy||nativeBusy||selected.hidden||!view||stale;
    dependencyQuery.disabled=dependencies.disabled;
    const values=picked(),changed=!sameSet(row?.dependencies??[],values);
    const tooMany=values.length>dependencyLimit;
    save.disabled=dependencies.disabled||tooMany||!!row&&!changed;
    remove.disabled=dependencies.disabled||!row;
    launchControls.hidden=!task||task.draft_goal===null;
    confirm.disabled=dependencies.disabled||!task?.controlled||!row?.ready||changed||launchControls.hidden;
    if(confirm.disabled)confirm.checked=false;
    start.disabled=confirm.disabled||!confirm.checked;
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
      const disabled=busy||nativeBusy||!isCurrent&&!item.available;
      if(item.button.disabled!==disabled)item.button.disabled=disabled;
    }
  }

  async function work(message,action){
    if(busy)return;
    busy=true;
    items.setAttribute('aria-busy','true');
    feedback(message);
    controls();
    try{await action();}
    catch(error){
      stale=true;
      feedback(String(error?.message??error).slice(0,1024)+' Refresh the queue before making changes.',true);
    }finally{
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
    if(busy||nativeBusy||entry&&(!entries.includes(entry)||entry.item.hidden||entry.button.disabled))return;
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
    item.append(button);
    entry.search=normalize([heading,detail,labels.get(row.status),row.reason,...linked].join(' '));
    return entry;
  }

  function display(next,message,prior){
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
    fillDependencies(prior);
    applyFilters();
    feedback(message+' · revision '+next.revision+'.');
  }

  async function read(keep=false){
    const identity=selectedIdentity;
    const prior=keep&&identity&&dirty()?picked():null;
    const next=await call({operation:'read'});
    if(view&&BigInt(next.revision)<BigInt(view.revision))throw new Error('Stale queue snapshot.');
    const retained=prior&&same(identity,selectedIdentity);
    display(next,retained?'Queue refreshed. Review your unsaved choices':'Queue refreshed',retained?prior:undefined);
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

  function bindSearch(field,onInput,onEnter,onEscape){
    let composing=false;
    field.addEventListener('compositionstart',()=>{composing=true;});
    field.addEventListener('compositionend',()=>{composing=false;onInput();});
    field.addEventListener('input',event=>{if(!composing&&!event.isComposing)onInput();});
    field.addEventListener('keydown',event=>{
      if(event.defaultPrevented||event.isComposing||composing||event.keyCode===229||
         event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;
      if(event.key==='Escape'){
        event.preventDefault();
        onEscape();
      }else if(event.key==='Enter'||event.key==='ArrowDown'){
        event.preventDefault();
        if(!event.repeat)onEnter(event.key);
      }
    });
  }

  bindSearch(query,applyFilters,key=>{
    const first=entries.find(entry=>!entry.item.hidden&&!entry.button.disabled);
    if(first){
      if(key==='Enter')first.button.click();
      else first.button.focus();
    }else if(!busy&&!nativeBusy&&entries.some(entry=>!entry.item.hidden)){
      feedback('No matching task controls are available. Refresh the queue.',true);
    }
  },reset);
  const updateOptions=()=>{filterOptions();controls();};
  bindSearch(dependencyQuery,updateOptions,()=>dependencies.focus(),()=>{
    dependencyQuery.value='';updateOptions();
  });
  clear.addEventListener('click',()=>{reset();query.focus();});
  current.addEventListener('click',()=>{reset();selectedEntry()?.button.focus();});
  tasks.addEventListener('click',()=>openTask());
  root.hidden=false;
  function showQueue(){
    confirm.checked=false;
    if(root.open)void work(view?'Refreshing queue…':'Loading queue…',()=>read(true));
    else controls();
  }
  root.addEventListener('toggle',showQueue);
  // The workbench keeps tool sections mounted, so returning from a task
  // may leave details.open unchanged. Recheck readiness on that transition.
  center.addEventListener('aether-center-change',()=>{
    if(center.dataset.center===root.id&&root.open)showQueue();
    else if(confirm.checked){confirm.checked=false;controls();}
  });
  refresh.addEventListener('click',()=>work('Refreshing queue…',()=>read(true)));
  dependencies.addEventListener('change',()=>{confirm.checked=false;updateOptions();});
  confirm.addEventListener('change',()=>controls());
  save.addEventListener('click',()=>{if(!save.disabled)return work('Saving queue plan…',()=>edit('save'));});
  remove.addEventListener('click',()=>{if(!remove.disabled)return work('Removing task from queue…',()=>edit('remove'));});
  start.addEventListener('click',()=>{
    if(start.disabled)return;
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
