// Read only the active pane's repository. No paths or shell commands are
// accepted from terminal text. Every file selection is checked again by Git.
const groups={unstaged:'Unstaged',staged:'Staged',untracked:'Untracked',conflict:'Conflicts'};
const display=text=>text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu,'�');

export function patchLines(patch, limit=5000) {
  let old=0, next=0, inHunk=false, added=0, removed=0;
  const rows=[];
  const lines=patch.split('\n');
  if(lines.at(-1)==='')lines.pop();
  for(const line of lines){
    if(rows.length===limit)return {rows,added,removed,limited:true};
    const hunk=/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    let left='',right='',kind='meta';
    if(hunk){
      inHunk=true; old=Number(hunk[1]); next=Number(hunk[2]); kind='hunk';
    }else if(inHunk&&line.startsWith('+')){
      kind='add';right=next++;added++;
    }else if(inHunk&&line.startsWith('-')){
      kind='remove';left=old++;removed++;
    }else if(inHunk&&line.startsWith(' ')){
      kind='context';left=old++;right=next++;
    }else if(!inHunk&&/^(diff --git |index |--- |\+\+\+ )/.test(line))continue;
    rows.push({kind,left,right,text:display(line)});
  }
  return {rows,added,removed,limited:false};
}

export function installGitReview(document,{invoke,getOwner,focusTerminal}){
  const get=id=>document.getElementById(id);
  const dialog=get('git-changes'),button=get('git-changes-open'),hint=get('git-empty-hint');
  const refresh=get('git-refresh'),baseline=get('git-baseline'),files=get('git-files');
  const filter=get('git-filter'),kind=get('git-kind'),matches=get('git-matches');
  const branch=get('git-branch'),filename=get('git-filename'),counts=get('git-counts');
  const patch=get('git-patch'),message=get('git-message'),scope=get('git-scope');
  const hunkControls=get('git-hunks'),position=get('git-position'),wrap=get('git-wrap');
  let hunks=[],hunkIndex=0;
  function showHunk(index){
    if(hunks[hunkIndex])delete hunks[hunkIndex].dataset.current;
    hunkIndex=index;
    if(hunks[index])hunks[index].dataset.current='true';
    position.textContent=hunks.length?(index+1)+' / '+hunks.length:'';
  }
  function jump(direction){
    if(!hunks.length)return;
    const next=(hunkIndex+direction+hunks.length)%hunks.length;
    hunks[next].scrollIntoView({block:'start',inline:'nearest'});
    showHunk(next);
  }
  get('git-previous').addEventListener('click',()=>jump(-1));
  get('git-next').addEventListener('click',()=>jump(1));
  patch.addEventListener('scroll',()=>{
    if(hunks.length<2)return;
    const box=patch.getBoundingClientRect(), marker=hunks[hunkIndex].getBoundingClientRect();
    if(marker.top>=box.top-1&&marker.bottom<=box.bottom+1)return;
    let start=0,end=hunks.length;
    while(end-start>1){
      const mid=(start+end)>>1;
      if(hunks[mid].getBoundingClientRect().top<=box.top+1)start=mid;
      else end=mid;
    }
    if(start!==hunkIndex)showHunk(start);
  });
  wrap.addEventListener('click',()=>{
    const active=patch.dataset.wrap!=='true';
    patch.dataset.wrap=String(active);
    wrap.setAttribute('aria-pressed',String(active));
    patch.scrollLeft=0;
    hunks[hunkIndex]?.scrollIntoView({block:'start',inline:'nearest'});
  });
  function resetPatch(){
    hunks=[];
    hunkControls.hidden=true;
    showHunk(0);
    patch.replaceChildren();counts.replaceChildren();
  }
  let current=null, reviewOwner=null, row=null, request=0, selected=null, againstMain=false;
  let entries=[],visible=[],limited=false,details='';
  let query='',group='',composing=false,compositionTimer=null;
  const node=(tag,value,className)=>{
    const element=document.createElement(tag);
    element.textContent=value;
    if(className)element.className=className;
    return element;
  };
  function clear(resetFilters=true){
    request++;
    selected=null;againstMain=false;
    entries=visible=[];limited=false;details=matches.textContent='';
    if(resetFilters){
      query=group=filter.value=kind.value='';
      composing=false;
      clearTimeout(compositionTimer);compositionTimer=null;
    }
    files.replaceChildren();resetPatch();
    branch.textContent=filename.textContent=message.textContent=scope.textContent='';
    filename.title='';
    baseline.hidden=true;
    refresh.disabled=baseline.disabled=false;
  }
  function sync(){
    const owner=getOwner();
    if(owner===current)return;
    current=owner;row=null;hint.hidden=button.hidden=true;
    button.querySelector('span').textContent='Git';
    button.title='Git changes';
    button.removeAttribute('data-dirty');
    clear();
    if(dialog.open)dialog.close();
    document.dispatchEvent(new Event('aether-active-pane-changed'));
  }
  function directory(owner,entry){
    if(!owner||getOwner()!==owner||owner!==current)return;
    if(row?.cwd===entry?.cwd&&row?.branch===entry?.branch&&row?.dirty===entry?.dirty)return;
    if(row?.cwd!==entry?.cwd&&row&&dialog.open)dialog.close();
    row=entry;
    button.hidden=!entry?.branch;
    button.dataset.dirty=String(!!entry?.dirty);
    const label=entry?.branch||'Git';
    button.querySelector('span').textContent=label;
    button.title='Git changes · '+label+(entry?.dirty?' · Uncommitted changes':'');
  }
  function commandStatus(owner,chat){
    if(owner!==current)return;
    const hidden=chat?.offer_git_review!==true||chat.surface!=='prompt';
    if(hint.hidden!==hidden)hint.hidden=hidden;
  }
  // Search the displayed paths only. Never send a query or a path to Git.
  // A staged and an unstaged copy of the same path have different native IDs.
  function applyFilter(restore=false){
    if(!restore&&(composing||query===filter.value&&group===kind.value))return;
    if(!composing){query=filter.value;group=kind.value;}
    const focused=visible.find(entry=>entry.button===document.activeElement);
    const scroll=files.scrollTop;
    const terms=query.toLowerCase().split(/\s+/u).filter(Boolean);
    visible=entries.filter(entry=>(!group||entry.kind===group)&&
      terms.every(term=>entry.path.includes(term)));
    matches.textContent=visible.length+' / '+entries.length;
    let previous;
    const items=[];
    for(const entry of visible){
      if(entry.kind!==previous){
        previous=entry.kind;
        items.push(node('h3',groups[entry.kind]));
      }
      items.push(entry.button);
    }
    if(!visible.length&&entries.length)items.push(node('p','No matching paths.'));
    if(limited)items.push(node('p','Showing the first 512 changes.'));
    files.replaceChildren(...items);
    files.scrollTop=restore?scroll:0;
    const active=visible.find(entry=>entry.id===selected);
    if(focused){
      const next=visible.find(entry=>entry.id===focused.id)??active;
      (next?.button??filter).focus();
    }
    scope.textContent=details+(selected&&!active?' · Preview outside filter':'');
  }
  function renderFiles(data){
    limited=data.limited;
    entries=data.files.map(file=>{
      const choice=node('button','');
      choice.type='button';choice.title=file.path;
      choice.append(node('span',file.status,'git-code'),node('bdi',file.path));
      choice.dataset.kind=file.kind;
      if(file.id===selected)choice.setAttribute('aria-current','true');
      const entry={id:file.id,kind:file.kind,path:file.path.toLowerCase(),button:choice};
      choice.addEventListener('click',()=>choose(entry));
      return entry;
    });
    applyFilter(true);
  }
  function render(data,compare){
    selected=data.selected;
    againstMain=compare;
    branch.textContent=data.branch;
    const file=data.files.find(item=>item.id===selected);
    filename.title=filename.textContent=file?.path??'Working tree';
    baseline.hidden=!data.has_main&&!compare;
    baseline.setAttribute('aria-pressed',String(compare));
    baseline.textContent=compare?'Show as new file':'Compare with main';
    const {rows,added,removed,limited}=patchLines(data.patch);
    counts.replaceChildren();
    if(added||removed)counts.append(node('span','+'+added,'git-add'),node('span','−'+removed,'git-remove'));
    const lines=rows.map(row=>{
      const line=node('div','','git-line '+row.kind);
      if(row.kind==='hunk')hunks.push(line);
      line.dataset.old=row.left;line.dataset.new=row.right;
      line.append(node('span',row.text));
      return line;
    });
    patch.replaceChildren(...lines);patch.scrollTop=patch.scrollLeft=0;
    hunkControls.hidden=hunks.length<2;
    showHunk(0);
    message.textContent=data.message||(limited?'Preview limited to 5,000 rows. Counts cover visible changes.':
      !file?'No file changes.':rows.length?'':compare?'Identical to the file on main.':
      file.kind==='untracked'?'Empty new file.':'No text changes.');
    details=compare?'Local main → working tree · Read-only comparison':
      file?.kind==='untracked'?'New file · Plain git diff omits untracked files.':
      file?.kind==='staged'?'HEAD → index · git diff --cached':
      file?.kind==='unstaged'?'Index → working tree · git diff':file?'Resolve conflicts before comparing.':'Submodules and ignored files are excluded.';
    renderFiles(data);
  }
  async function load(fileId=null,compare=false){
    const owner=current;
    if(!owner||owner!==getOwner()||!dialog.open)return;
    const id=++request;
    const valid=()=>id===request&&owner===getOwner()&&dialog.open;
    // Disabling or hiding a focused control can send the next shortcut
    // to the document body, where the terminal owns keyboard bindings.
    const focused=document.activeElement;
    if(focused===refresh||focused===baseline||focused===document.body||hunkControls.contains(focused)){
      filter.focus({preventScroll:true});
    }
    refresh.disabled=baseline.disabled=true;
    message.textContent='Reading Git changes…';
    resetPatch();
    try{
      const data=await invoke('local_git_changes',{owner,fileId,againstMain:compare});
      if(valid())render(data,compare);
    }catch(error){
      if(!valid())return;
      if(files.contains(document.activeElement)||document.activeElement===document.body)filter.focus({preventScroll:true});
      clear(false);
      message.textContent=String(error?.message??error);
    }finally{
      if(valid())refresh.disabled=baseline.disabled=false;
    }
  }
  function open(){
    sync();
    if(!current||dialog.open||document.hidden)return;
    // The close event from a previous dialog may still be queued.
    clear();
    reviewOwner=current;
    dialog.showModal();
    void load();
  }
  function choose(entry){
    if(!composing&&query===filter.value&&group===kind.value&&visible.includes(entry))void load(entry.id);
  }
  function beginComposition(){
    clearTimeout(compositionTimer);compositionTimer=null;
    composing=true;
  }
  function finishComposition(){
    clearTimeout(compositionTimer);compositionTimer=null;
    composing=false;
    applyFilter();
  }
  filter.addEventListener('compositionstart',beginComposition);
  filter.addEventListener('input',event=>event.isComposing?beginComposition():applyFilter());
  filter.addEventListener('compositionend',event=>{
    if(!composing)return;
    // GTK may report an empty end before the text commit arrives.
    if(event.data!=='')return finishComposition();
    clearTimeout(compositionTimer);
    compositionTimer=setTimeout(finishComposition,180);
  });
  filter.addEventListener('keyup',event=>{
    if(compositionTimer!==null&&!event.isComposing)finishComposition();
  });
  kind.addEventListener('change',()=>applyFilter());
  dialog.addEventListener('keydown',event=>{
    if(event.defaultPrevented||event.isComposing||event.keyCode===229||composing||
      event.altKey||event.metaKey||event.shiftKey)return;
    const key=event.key;
    if(event.ctrlKey){
      if(key.toLowerCase()==='f'){
        event.preventDefault();
        filter.focus();filter.select();
      }
      return;
    }
    if(key==='F5'){
      event.preventDefault();
      if(!event.repeat&&!refresh.disabled)void load();
      return;
    }
    // Keep the dialog's Esc shortcut even in browsers that consume it
    // to clear search inputs. A select popover handles its own Escape.
    if(key==='Escape'&&event.target===filter){
      event.preventDefault();
      dialog.close();
      return;
    }
    const index=visible.findIndex(entry=>entry.button===event.target);
    if(event.target!==filter&&index<0)return;
    if(key==='Enter'){
      event.preventDefault();
      if(!event.repeat&&visible.length)choose(visible[Math.max(index,0)]);
      return;
    }
    if(!visible.length)return;
    let next;
    if(key==='ArrowDown')next=(index+1)%visible.length;
    else if(key==='ArrowUp')next=index<=0?visible.length-1:index-1;
    else if(index>=0&&key==='Home')next=0;
    else if(index>=0&&key==='End')next=visible.length-1;
    else return;
    event.preventDefault();
    visible[next].button.focus();
  });
  button.addEventListener('click',open);
  hint.addEventListener('click',open);
  refresh.addEventListener('click',()=>load());
  baseline.addEventListener('click',()=>load(selected,!againstMain));
  get('git-dismiss').addEventListener('click',()=>dialog.close());
  dialog.addEventListener('close',()=>{
    if(dialog.open)return;
    clear();
    if(reviewOwner&&reviewOwner===current&&getOwner()===current&&!document.hidden)focusTerminal();
    reviewOwner=null;
  });
  document.addEventListener('aether-tab-privacy-changed',sync);
  sync();
  return {sync,directory,commandStatus,open,available:()=>!!getOwner()};
}
