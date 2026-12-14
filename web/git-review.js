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
  const node=(tag,value,className)=>{
    const element=document.createElement(tag);
    element.textContent=value;
    if(className)element.className=className;
    return element;
  };
  function clear(){
    request++;
    selected=null;againstMain=false;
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
  function renderFiles(data){
    const scroll=files.scrollTop,hadFocus=files.contains(document.activeElement);
    const items=[];
    let previous,active;
    for(const file of data.files){
      if(file.kind!==previous){
        previous=file.kind;
        items.push(node('h3',groups[file.kind]));
      }
      const choice=node('button','');
      choice.type='button';choice.title=file.path;
      choice.append(node('span',file.status,'git-code'),node('bdi',file.path));
      choice.dataset.kind=file.kind;
      if(file.id===selected){choice.setAttribute('aria-current','true');active=choice;}
      choice.addEventListener('click',()=>load(file.id,false));
      items.push(choice);
    }
    if(data.limited)items.push(node('p','Showing the first 512 changes.'));
    files.replaceChildren(...items);
    files.scrollTop=scroll;
    if(hadFocus)active?.focus({preventScroll:true});
  }
  function render(data,compare){
    selected=data.selected;
    againstMain=compare;
    branch.textContent=data.branch;
    renderFiles(data);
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
    scope.textContent=compare?'Local main → working tree · Read-only comparison':
      file?.kind==='untracked'?'New file · Plain git diff omits untracked files.':
      file?.kind==='staged'?'HEAD → index · git diff --cached':
      file?.kind==='unstaged'?'Index → working tree · git diff':file?'Resolve conflicts before comparing.':'Submodules and ignored files are excluded.';
  }
  async function load(fileId=null,compare=false){
    const owner=current;
    if(!owner||owner!==getOwner()||!dialog.open)return;
    const id=++request;
    const valid=()=>id===request&&owner===getOwner()&&dialog.open;
    refresh.disabled=baseline.disabled=true;
    message.textContent='Reading Git changes…';
    resetPatch();
    try{
      const data=await invoke('local_git_changes',{owner,fileId,againstMain:compare});
      if(valid())render(data,compare);
    }catch(error){
      if(!valid())return;
      clear();
      message.textContent=String(error?.message??error);
    }finally{
      if(valid())refresh.disabled=baseline.disabled=false;
    }
  }
  function open(){
    sync();
    if(!current||dialog.open||document.hidden)return;
    reviewOwner=current;
    dialog.showModal();
    void load();
  }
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
