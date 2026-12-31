import {notifyWorkspaceChange,registerWorkspaceView} from './workspace-views.js';
import {viewportDimensions} from './viewport.js';
import {acceptFull,acceptUpdate,clearPaint,paint} from './frames.js';
import {visibleCellText} from './terminal-selection.js';
import {installIme} from './ime.js';
import {installPasteReview} from './paste.js';
import {terminalKeyName} from './terminal-keys.js';

const uint=value=>Number.isInteger(value)&&value>0&&value<=0xffffffff;
const CLI_ID_PREFIX='jterm:cli:v1:';
const conversationId=value=>typeof value==='string'&&value.startsWith(CLI_ID_PREFIX)&&value.length<=32768;
const boundedText=(value,limit)=>typeof value==='string'&&value.length<=limit;
const CATALOG_PAGE_MEMORY=4;
const keys=/^(Arrow(Up|Down|Left|Right)|Home|End|Insert|Delete|PageUp|PageDown|F([1-9]|1[0-2])|Enter|Escape|Backspace|Tab)$/;

// Shared Catalog CLI source IDs contain [provider, host, home, native ID].
// Group local profiles for display only; never surface any namespace part.
function localProfileKey(row){
  if(!row.reopenable&&!row.removable)return null;
  try{
    const source=JSON.parse(row.id.slice(CLI_ID_PREFIX.length));
    if(!Array.isArray(source)||source.length!==4||source[0]!==row.provider||
       !source.every(part=>typeof part==='string'&&part.length>0&&part.length<=8192))return null;
    const home=source[2];
    return home.startsWith('/')&&!home.includes('\0')?JSON.stringify([row.provider,source[1],home]):null;
  }catch{return null;}
}

export function validateWorkspacePage(page){
  if(!uint(page?.generation)||!Array.isArray(page.rows)||page.rows.length>32||
      !(page.next_before===null||typeof page.next_before==='string'&&/^[0-9]{1,20}$/.test(page.next_before))){
    throw new Error('Invalid Workspace catalog receipt.');
  }
  const ids=new Set();
  for(const row of page.rows){
    if(!conversationId(row?.id)||ids.has(row.id)||!boundedText(row.title,8192)||
       row.live_epoch!==undefined&&(typeof row.live_epoch!=='string'||!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(row.live_epoch))||
       !boundedText(row.provider,128)||!boundedText(row.directory,8192)||
       !boundedText(row.status,128)||typeof row.reopenable!=='boolean'||typeof row.removable!=='boolean'){
      throw new Error('Invalid Workspace conversation.');
    }
    ids.add(row.id);
  }
  return page;
}

export function validateWorkspaceAttachment(receipt,conversation){
  const identity=receipt?.identity,owner=identity?.owner;
  if(identity?.conversation!==conversation||typeof owner?.session!=='string'||
     !/^[0-9a-f]{32}$/.test(owner.session)||!uint(owner.epoch)||!uint(owner.generation)){
    throw new Error('Invalid Workspace terminal attachment.');
  }
  return identity;
}

export function installWorkspace(document,invoke){
  if(!invoke)return;
  const byId=id=>document.getElementById(id);
  const root=byId('agent-workspace'),refresh=byId('workspace-refresh'),more=byId('workspace-more');
  const previous=byId('workspace-previous');
  const select=byId('workspace-conversation'),attach=byId('workspace-attach'),detach=byId('workspace-detach');
  const remove=byId('workspace-remove'),removeReview=byId('workspace-remove-review');
  const removeSelection=byId('workspace-remove-selection');
  const removeConfirm=byId('workspace-remove-confirm'),removeCancel=byId('workspace-remove-cancel');
  const selection=byId('workspace-selection'),status=byId('workspace-status'),panel=byId('workspace-view');
  const canvas=byId('workspace-canvas'),input=byId('workspace-input'),output=byId('workspace-output');
  const projectContext=byId('workspace-project-context');
  const encoder=new TextEncoder();
  let request=0,loading=false,attempt=null,opening=false,active=null,detaching=false;
  let removal=null,removing=false,openingProject=null;
  let pages=[],pageIndex=-1,evictedOlderPages=false,sourceLabels=new Map();
  const page=()=>pages[pageIndex];
  const profiles=new Map(),entries=new Map();
  let nextProfile=0,nextEntry=0,refreshTarget=null;
  const remember=(map,key,allocate)=>{
    const number=map.get(key)??allocate();
    map.delete(key);map.set(key,number);
    if(map.size>CATALOG_PAGE_MEMORY*32)map.delete(map.keys().next().value);
    return number;
  };

  const ime=installIme(input,{getEpoch:()=>!input.disabled?active:null,commit:(text,view)=>{
    if(text.length<=4096&&encoder.encode(text).length<=4096){
      enqueue(view,{operation:'text',text});
    }
  }});
  const paste=installPasteReview({
    panel:byId('workspace-paste-review'),preview:byId('workspace-paste-preview'),
    escaped:byId('workspace-paste-escaped'),confirm:byId('workspace-paste-confirm'),
    cancel:byId('workspace-paste-cancel'),
    getEpoch:()=>root.open&&!input.disabled?active:null,
    send:(text,view)=>enqueue(view,{operation:'paste',text}),
    onError:message=>{status.textContent=message;},
  });

  async function call(command,args,id=++request){
    if(!uint(id))throw new Error('Workspace request counter exhausted.');
    const receipt=await invoke(command,{request:id,...args});
    if(receipt?.request!==id)throw new Error('Stale Workspace response.');
    return receipt.value;
  }

  const selected=()=>page()?.receipt.rows.find(row=>row.id===select.value);
  function controls(){
    const changing=loading||opening||detaching||removing;
    selection.hidden=opening||!!active;
    refresh.disabled=changing||!!active;
    previous.disabled=changing||!!active||pageIndex<1;
    more.disabled=changing||!!active||!(pageIndex+1<pages.length||page()?.receipt.next_before);
    select.disabled=changing||!!active||!page()?.receipt.rows.length;
    attach.disabled=changing||!!active||!!removal||!selected()?.reopenable;
    detach.disabled=changing||!active;
    remove.disabled=changing||!!active||!!removal||!selected()?.removable;
    removeConfirm.disabled=changing||!removal;
    input.disabled=changing||!active?.writable;
  }

  function dismissRemoval(){
    removal=null;
    removeReview.hidden=true;
    removeSelection.textContent='';
  }

  function showSelection(){
    const row=selected();
    const label=row&&sourceLabels.get(row.id);
    selection.textContent=row?[`${row.provider} · ${row.status}`,row.directory,
      label?`${label} (on this page)`:null].filter(Boolean).join(' · '):'';
    attempt=null;
    dismissRemoval();
    controls();
  }

  function displayPage(){
    const current=page();
    const title=row=>row.title||'Untitled conversation';
    const counts=new Map();
    for(const row of current.receipt.rows)counts.set(title(row),(counts.get(title(row))??0)+1);
    sourceLabels=new Map();
    const options=current.receipt.rows.map(row=>{
      const option=document.createElement('option'),name=title(row);
      option.value=row.id;option.textContent=name;
      if(counts.get(name)>1||entries.has(row.id)){
        const index=remember(entries,row.id,()=>++nextEntry);
        const profile=localProfileKey(row);
        const label=profile===null?'Entry '+index:'Profile '+remember(profiles,profile,()=>++nextProfile)+' · Entry '+index;
        sourceLabels.set(row.id,label);
        option.textContent+=` · ${label}`;
      }
      return option;
    });
    select.replaceChildren(...options);
    const wanted=refreshTarget;
    const found=wanted&&current.receipt.rows.find(row=>row.id===wanted.id);
    if(wanted){
      // Replacing native select options implicitly selects the first entry.
      // Never let its position become authority for a displaced conversation.
      if(found&&found.live_epoch===wanted.live_epoch&&found.provider===wanted.provider){
        select.value=found.id;
        refreshTarget=null;
      }else select.value='';
    }else if(current.selection!==null)select.value=current.selection;
    status.textContent=options.length?'':current.receipt.next_before
      ?'No local CLI sessions on this page. Use Next page.'
      :'No CLI conversations in this part of the shared catalog.';
    if(pageIndex===0&&evictedOlderPages){
      status.textContent=[status.textContent,'Earlier pages were released. Refresh to start over.'].filter(Boolean).join(' ');
    }
    if(refreshTarget)status.textContent=found?'The selected runtime changed. Choose a conversation again.':
      'The previous conversation is not on this page. Choose a conversation or check the next page.';
    showSelection();
  }

  async function load(cursor=null){
    if(loading||active||opening||detaching||removing)return;
    if(!cursor&&selected())refreshTarget=selected();
    dismissRemoval();
    loading=true;controls();status.textContent='Reading the shared Workspace catalog…';
    try{
      const next=validateWorkspacePage(await call('workspace_catalog',{cursor}));
      if(cursor&&(next.generation!==cursor.generation||
          next.next_before!==null&&BigInt(next.next_before)>=BigInt(cursor.before))){
        throw new Error('Workspace page changed.');
      }
      if(!cursor){pages=[];evictedOlderPages=false;}
      pages.push({receipt:next,selection:null});
      if(pages.length>CATALOG_PAGE_MEMORY){pages.shift();evictedOlderPages=true;}
      pageIndex=pages.length-1;
      displayPage();
    }catch(error){
      // A failed or lost request can already have advanced the shared
      // catalog generation or server cursor. Retire the local navigation
      // receipts instead of replaying the same cursor or allowing attachment.
      clearCatalog();
      status.textContent=`${String(error?.message??error)} Refresh the catalog to continue.`;
    }finally{loading=false;controls();}
  }

  function clearCatalog(){
    pages=[];pageIndex=-1;evictedOlderPages=false;sourceLabels.clear();
    select.replaceChildren();showSelection();
  }

  function turnPage(change){
    if(loading||active||opening||detaching||removing||!page())return;
    page().selection=select.value;
    const target=pageIndex+change;
    if(target>=0&&target<pages.length){
      pageIndex=target;displayPage();
    }else if(change===1&&page().receipt.next_before){
      const {generation,next_before:before}=page().receipt;
      void load({generation,before});
    }
  }

  function reviewRemoval(){
    const row=selected();
    if(remove.disabled||!row)return;
    removal={conversation:row.id,catalogGeneration:page().receipt.generation};
    removeSelection.textContent=[row.title||'Untitled conversation',selection.textContent].join(' · ');
    removeReview.hidden=false;
    controls();
    removeCancel.focus();
  }

  async function confirmRemoval(){
    if(removeConfirm.disabled||!removal)return;
    const target=removal;
    removing=true;
    dismissRemoval();controls();
    status.textContent='Removing the selected Workspace conversation…';
    try{
      if(await call('workspace_remove_cli',target)!==target.conversation){
        throw new Error('Invalid Workspace removal receipt.');
      }
    }catch(error){
      clearCatalog();
      status.textContent=`${String(error?.message??error)} Refresh the catalog to confirm its state.`;
      return;
    }finally{removing=false;controls();notifyWorkspaceChange(document);}
    refreshTarget=null;
    clearCatalog();
    await load();
    if(page())status.textContent='Conversation removed from Workspace.';
  }

  function operate(view,operation){return call('workspace_terminal',{identity:view.identity,operation});}
  async function acknowledge(view,revision){
    const result=await operate(view,{operation:'ack',revision});
    if(result?.kind!=='receipt')throw new Error('Invalid Workspace frame acknowledgement.');
  }

  function start(){
    const row=selected();
    if(attach.disabled||!row)return;
    const launch=attempt&&!attempt.sidebar?attempt:{id:row.id,generation:page().receipt.generation,request:++request};
    attempt=launch;
    return startView(launch.id,attach,()=>call('workspace_attach',{
      conversation:launch.id,catalogGeneration:launch.generation,
    },launch.request));
  }

  function openProject(selection,label,button){
    if(active||loading||opening||detaching||removing||removal){
      status.textContent='Detach the current Workspace terminal or finish the current action first.';
      status.scrollIntoView?.({block:'nearest'});
      return;
    }
    attempt=null;
    const project={selection,label,cancelled:false};
    return startView(selection.conversation,button,()=>call('workspace_project_attach',{selection}),project);
  }

  async function startView(conversation,button,connect,project=null,context=''){
    // Async attach may complete after the user has started working elsewhere.
    const attachFocus=element=>element===button||element===document.body;
    const pageWindow=document.defaultView;
    let focusRequested=attachFocus(document.activeElement)&&document.hasFocus()&&!document.hidden;
    const retireFocus=()=>{focusRequested=false;};
    const observeFocus=event=>{if(!attachFocus(event.target))retireFocus();};
    const observeVisibility=()=>{if(document.hidden)retireFocus();};
    if(focusRequested){
      document.addEventListener('focusin',observeFocus,true);
      document.addEventListener('visibilitychange',observeVisibility);
      pageWindow?.addEventListener('blur',retireFocus);
    }
    openingProject=project;opening=true;controls();status.textContent='Requesting the Workspace terminal lease…';
    let view=null;
    try{
      const receipt=await connect();
      const identity=validateWorkspaceAttachment(receipt,conversation);
      view={identity,project,frame:null,chain:Promise.resolve(),pending:0,writable:false,locked:false,polling:false,timer:null};
      if(project?.cancelled){
        await operate(view,{operation:'detach'});
        return;
      }
      if(project&&identity.owner.session!==project.selection.epoch.replaceAll('-','')){
        throw new Error('Workspace terminal runtime changed.');
      }
      view.frame=acceptFull(null,receipt.frame,identity.owner);
      paint(canvas,view.frame);
      active=view;panel.hidden=false;
      projectContext.textContent=project?.label??context;
      projectContext.hidden=!project&&!context;
      output.value='';output.hidden=true;
      await acknowledge(view,view.frame.revision);
      if(active!==view||detaching||project?.cancelled)return;
      attempt=null;
      view.timer=setInterval(()=>void poll(view),50);
      await poll(view);
      if(active===view)notifyWorkspaceChange(document);
    }catch(error){
      if(view){
        if(active===view){active=null;clearView();}
        attempt=null;
        try{await operate(view,{operation:'detach'});}catch{/* The host closes lost leases. */}
      }
      if(!project?.cancelled){
        status.textContent=String(error?.message??error);
        if(project&&focusRequested)status.scrollIntoView?.({block:'nearest'});
      }
    }finally{
      document.removeEventListener('focusin',observeFocus,true);
      document.removeEventListener('visibilitychange',observeVisibility);
      pageWindow?.removeEventListener('blur',retireFocus);
      openingProject=null;opening=false;controls();fitView();
      if(!project?.cancelled&&!input.disabled&&focusRequested&&root.open&&document.hasFocus()&&!document.hidden&&
          attachFocus(document.activeElement))input.focus();
    }
  }

  async function poll(view){
    if(active!==view||view.polling||detaching)return;
    view.polling=true;
    try{
      const result=await operate(view,{operation:'poll'});
      if(active!==view||detaching)return;
      const update=result?.update;
      if(result?.kind!=='polled'||!boundedText(update?.status,8192)||typeof update.writable!=='boolean'){
        throw new Error('Invalid Workspace terminal update.');
      }
      if(update.frame!==null){
        const next=acceptUpdate(view.frame,update.frame,view.identity.owner);
        paint(canvas,next);view.frame=next;
        await acknowledge(view,next.revision);
        if(active!==view||detaching)return;
      }
      const wasWritable=view.writable;
      view.writable=update.writable&&!view.locked;
      if(!view.locked&&status.textContent!==update.status)status.textContent=update.status;
      if(!update.writable){
        paste.reset();
        if(wasWritable)ime.reset();
      }
      if(update.finished===true){
        clearInterval(view.timer);
      }
    }catch(error){
      if(active===view&&!detaching){
        view.writable=false;view.locked=true;ime.reset();paste.reset();clearInterval(view.timer);
        status.textContent=`Workspace output interrupted. Detach and attach to recover. ${String(error?.message??error)}`;
      }
    }finally{view.polling=false;controls();}
  }

  function enqueue(view,operation,readPaste){
    if(!view||active!==view||input.disabled)return;
    if(view.pending>=128){
      view.writable=false;view.locked=true;paste.reset();controls();
      status.textContent='Workspace keyboard queue is full. Detach and attach to recover.';
      return;
    }
    const permit=operation.name==='Enter'&&paste.submitPermit();
    view.pending++;
    view.chain=view.chain.then(async()=>{
      if(active!==view||!view.writable||detaching||permit&&!permit())return;
      try{
        if(readPaste){
          const value=await readPaste();
          if(!value||active!==view||!view.writable||detaching)return;
          if(value.kind==='text')operation={operation:'paste',text:value.text};
        }
        const result=await operate(view,operation);
        if(result?.kind!=='receipt')throw new Error('Invalid Workspace input receipt.');
      }catch(error){
        if(active!==view||detaching)return;
        view.writable=false;view.locked=true;ime.reset();paste.reset();controls();
        status.textContent=`Workspace input interrupted. Detach and attach to recover. ${String(error?.message??error)}`;
      }
    }).finally(()=>{view.pending--;});
  }

  function clearView(){
    output.value='';output.hidden=true;panel.hidden=true;clearPaint(canvas);
    projectContext.hidden=true;projectContext.textContent='';
  }

  function closeProject(){
    if(openingProject)openingProject.cancelled=true;
    if(active?.project){
      clearView();
      void release(active);
    }
  }

  async function release(view){
    if(!view||active!==view||detaching)return;
    detaching=true;controls();ime.reset();paste.reset();
    clearInterval(view.timer);
    try{
      const response=await operate(view,{operation:'detach'});
      if(response?.kind!=='receipt')throw new Error('Invalid Workspace detach receipt.');
      active=null;clearView();
      status.textContent='Terminal detached. The Workspace host retains the provider session.';
      notifyWorkspaceChange(document);
    }catch(error){
      view.writable=false;view.locked=true;
      status.textContent=`Detach unconfirmed. ${String(error?.message??error)}`;
    }finally{detaching=false;controls();}
  }

  const viewport=canvas.parentElement;
  function fitView(){
    const view=active;
    if(!view||input.disabled||view.project||!viewport||!root.open||!viewport.clientWidth||!viewport.clientHeight)return;
    const size=viewportDimensions(viewport,document.defaultView.getComputedStyle(viewport));
    if(!size||size.rows===view.size?.rows&&size.cols===view.size?.cols)return;
    view.size=size;
    enqueue(view,{operation:'resize',...size});
  }
  if(viewport&&typeof ResizeObserver==='function'){
    new ResizeObserver(fitView).observe(viewport);
    document.addEventListener('aether-terminal-font',fitView);
  }
  registerWorkspaceView(document,'Cli',{
    current:()=>active?.identity.conversation,
    updateContext(id,context){
      if(active?.identity.conversation===id&&!active.project&&!projectContext.hidden)projectContext.textContent=context;
    },
    open(id,generation,origin,context){
      if(active?.identity.conversation===id)return;
      if(active||opening||detaching||loading||removing||removal){
        status.textContent='Detach the current Workspace terminal or finish reviewing it first.';
        return;
      }
      if(!conversationId(id)||!uint(generation))return;
      if(attempt?.id!==id||attempt.generation!==generation||!attempt.sidebar){
        attempt={id,generation,request:++request,sidebar:true};
      }
      const launch=attempt;
      return startView(id,origin,()=>call('workspace_attach',{
        conversation:id,catalogGeneration:generation,fromNavigation:true,
      },launch.request),null,context);
    },
  });
  root.hidden=false;
  function ensureCatalog(){
    const center=byId('terminal-tools')?.dataset?.center;
    if(center&&center!=='all'&&center!=='agent-workspace')return;
    if(!page()&&!loading&&!opening&&!active)void load();
  }
  root.addEventListener('toggle',()=>{
    if(!root.open){paste.reset();dismissRemoval();controls();}
    else ensureCatalog();
  });
  root.addEventListener('aether-cli-visible',()=>queueMicrotask(ensureCatalog));
  refresh.addEventListener('click',()=>void load());
  previous.addEventListener('click',()=>turnPage(-1));
  more.addEventListener('click',()=>turnPage(1));
  select.addEventListener('change',()=>{refreshTarget=null;status.textContent='';showSelection();});
  attach.addEventListener('click',start);
  detach.addEventListener('click',()=>{if(!detach.disabled)void release(active);});
  remove.addEventListener('click',reviewRemoval);
  removeConfirm.addEventListener('click',confirmRemoval);
  removeCancel.addEventListener('click',()=>{dismissRemoval();controls();remove.focus();});
  canvas.addEventListener('click',()=>input.focus());
  input.addEventListener('blur',paste.cancelReads);
  input.addEventListener('paste',event=>{
    event.preventDefault();
    if(!input.disabled)paste.offer(event.clipboardData?.getData('text/plain')||'',input);
  });
  input.addEventListener('keydown',event=>{
    if(event.defaultPrevented||input.disabled||ime.isComposing()||event.isComposing||
        event.keyCode===229||event.metaKey||event.getModifierState?.('AltGraph')||
        event.key==='Dead'||event.key==='Process'||paste.handleOriginKey(event))return;
    if(event.ctrlKey&&!event.altKey&&!event.shiftKey&&event.key.toLowerCase()==='v'){
      event.preventDefault();
      if(!event.repeat)enqueue(active,{operation:'key',name:event.key,ctrl:true,shift:false,alt:false},
        paste.readNative(invoke('read_terminal_paste'),input));
      return;
    }
    const desktopPaste=event.shiftKey&&!event.altKey&&(
      (event.ctrlKey&&event.key.toLowerCase()==='v')||(!event.ctrlKey&&event.key==='Insert'));
    if(desktopPaste){paste.guardSubmit();return;}
    if(event.ctrlKey&&!event.altKey&&!event.shiftKey&&event.key===']'){
      event.preventDefault();
      if(!event.repeat&&!detach.disabled)void release(active);
      return;
    }
    const name=terminalKeyName(event);
    if(!keys.test(name)&&(!(event.ctrlKey||event.altKey)||[...name].length!==1))return;
    event.preventDefault();
    enqueue(active,{operation:'key',name,shift:event.shiftKey,alt:event.altKey,ctrl:event.ctrlKey});
  });
  byId('workspace-copy-visible').addEventListener('click',()=>{
    if(!active?.frame)return;
    output.value=active.frame.rows.map(row=>row.map(visibleCellText).join('').replace(/ +$/,'')).join('\n');
    output.hidden=false;
  });
  controls();
  return {openProject,closeProject};
}
