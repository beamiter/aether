import {acceptFull,clearPaint,paint} from './frames.js';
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

export function installProjectWorkingSet(document,invoke,remote,renderer={acceptFull,clearPaint,paint},handoff){
  const get=id=>document.getElementById('pws-'+id);
  const source=get('source'),project=get('root'),review=get('review'),status=get('status');
  const snapshotPanel=get('snapshot'),entries=get('entries');
  let sequence=0,intent=0,pending=false,selection=null,observed=null,terminalIntent=0;
  const terminal=get('terminal'),canvas=get('terminal-canvas'),terminalStatus=get('terminal-status');
  function clearTerminal(){terminalIntent++;terminal.hidden=true;canvas.hidden=true;terminalStatus.textContent='';renderer.clearPaint(canvas);}
  if(!['local','remote'].includes(source.value))source.value='local';
  function selected(){
    if(source.value==='local')return {kind:'local'};
    const value=remote();
    return value?{kind:'remote',view:value.view,host_id:value.host_id}:null;
  }
  const key=()=>JSON.stringify([selected(),project.value]);
  function clear(){observed=null;handoff?.closeProject();clearTerminal();snapshotPanel.hidden=true;entries.replaceChildren();}
  function controls(){
    const selectedRemote=remote();
    const option=get('remote-option');option.disabled=!selectedRemote;
    const label=selectedRemote?`Current SSH Workspace · ${selectedRemote.alias} (${selectedRemote.host_id})`:'Connect a verified Remote Workspace first';
    if(option.textContent!==label)option.textContent=label;
    const current=key();
    if(current!==selection){selection=current;intent++;clear();status.textContent='';}
    source.disabled=project.disabled=pending;
    review.disabled=pending||!selected()||!root(project.value);
  }
  function element(tag,value){const node=document.createElement(tag);node.textContent=value;return node;}
  async function preview(snapshot,entry,button){
    if(observed!==snapshot||!snapshot.entries.includes(entry)||entry.kind!=='Cli'||entry.state!=='running')return;
    clearTerminal();const ticket=terminalIntent,scope=key(),chosen=selected(),request=++sequence;
    terminal.hidden=false;terminalStatus.textContent='Reading terminal screen…';button.disabled=true;
    try{
      if(request>0xffffffff)throw new Error('Terminal screen request identity exhausted.');
      const reply=await invoke('workspace_project_terminal',{request,source:chosen,root:snapshot.root,
        revision:snapshot.revision,conversation:entry.conversation,epoch:entry.epoch});
      if(ticket!==terminalIntent||scope!==key()||observed!==snapshot)return;
      if(reply?.request!==request)throw new Error('Stale terminal screen response.');
      const screen=validateProjectTerminal(reply.value,chosen,snapshot,entry);
      const frame=renderer.acceptFull(null,screen.frame,{session:entry.epoch.replaceAll('-',''),epoch:1});
      renderer.paint(canvas,frame);canvas.hidden=false;terminalStatus.textContent='Terminal screen snapshot · read only';
    }catch(error){if(ticket===terminalIntent){canvas.hidden=true;terminalStatus.textContent=String(error?.message??error);}}
    finally{button.disabled=false;}
  }
  function render(snapshot){
    observed=snapshot;
    get('host').textContent=`Owning host: ${snapshot.host_id}`;
    get('project').textContent=`Host-side project root: ${snapshot.root}`;
    get('revision').textContent=`Snapshot revision: ${snapshot.revision}`;
    get('bounds').hidden=!snapshot.truncated;
    get('bounds').textContent=snapshot.truncated?'Incomplete snapshot: more registered activity exists beyond the host limit.':'';
    entries.replaceChildren(...snapshot.entries.map(entry=>{
      const item=document.createElement('li');
      const state={running:'Running',busy:'Busy · preparation, validation or handoff',saved:'Saved',
        interrupted:'Interrupted',unconfirmed:'Unconfirmed · process identity or CWD unavailable'}[entry.state];
      item.append(element('h4',entry.title||`${entry.kind==='Cli'?'Terminal':'Task'}`),
        element('p',`${entry.kind==='Cli'?'Terminal':'Task'} · ${state}`),element('pre',entry.conversation));
      if(entry.epoch)item.append(element('p',`Live epoch: ${entry.epoch}`));
      if(entry.cwd)item.append(element('p',`CWD: ${entry.cwd}`));
      else if(!['saved','unconfirmed'].includes(entry.state))item.append(element('p','CWD unavailable'));
      if(entry.worktree)item.append(element('p',`Registered worktree: ${entry.worktree}`));
      if(entry.kind==='Cli'&&entry.state==='running'){
        const button=element('button','View terminal screen');button.type='button';button.className='pws-terminal-view';
        button.addEventListener('click',()=>{void preview(snapshot,entry,button);});item.append(button);
        if(handoff){
          const resume=element('button','Continue terminal here');resume.type='button';resume.className='pws-terminal-continue';
          resume.addEventListener('click',()=>{
            const source=selected();
            if(observed!==snapshot||!source)return;
            const selection={source,root:snapshot.root,revision:snapshot.revision,
              conversation:entry.conversation,epoch:entry.epoch};
            clearTerminal();
            void handoff.openProject(selection,[entry.title||'Terminal',entry.cwd,snapshot.host_id].filter(Boolean).join(' · '),resume);
          });
          item.append(resume);
        }
      }
      return item;
    }));
    snapshotPanel.hidden=false;
    status.textContent=snapshot.entries.length?'Project working set reviewed.':
      'No registered project activity in this snapshot.';
  }
  get('query').addEventListener('submit',event=>{
    event.preventDefault();controls();if(review.disabled)return;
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
  for(const field of [source,project])for(const event of ['input','change'])field.addEventListener(event,controls);
  controls();
  return {controls};
}
