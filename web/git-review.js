import {holdReviewKey} from './shortcut-settings.js';
import {bindFilterInput} from './filter-input.js';
import {markEdits,patchLayout} from './git-patch-layout.js';
import {installGitPatchSearch,revealPatchText} from './git-patch-search.js';
import {CONTEXT_SIZES,changeAnchor,locateLine,rowAnchor} from './git-patch-context.js';
import {installGitPatchJump} from './git-patch-jump.js';
import {focusListItem,pageIndex} from './list-page.js';
import {plainTextRange,setPreText} from './preformatted-text.js';

// Read only the active pane's repository. No paths or shell commands are
// accepted from terminal text. Every file selection is checked again by Git.
const groups={unstaged:'Unstaged',staged:'Staged',untracked:'Untracked',conflict:'Conflicts'};
const display=text=>text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu,'�');

const fields=new Map([['is','is'],['状态','is'],['status','status'],['变更','status'],
  ['ext','ext'],['后缀','ext'],['扩展名','ext'],['dir','dir'],['目录','dir']]);
const kinds=new Map([...Object.keys(groups).map(kind=>[kind,kind]),['conflicts','conflict'],
  ['未暂存','unstaged'],['已暂存','staged'],['未跟踪','untracked'],['冲突','conflict']]);
const statuses=new Map([
  ['m','M'],['modified','M'],['修改','M'],['a','A'],['added','A'],['新增','A'],
  ['d','D'],['deleted','D'],['删除','D'],['t','T'],['typechange','T'],['类型变更','T'],
  ['u','U'],['conflict','U'],['冲突','U'],['?','?'],['untracked','?'],['未跟踪','?'],
]);
const quotes=new Map([['"','"'],["'","'"],['“','”'],['「','」'],['『','』']]);

// Parse once per edit. The predicate sees only the displayed Git status,
// change group and path. Neither the native file token nor the diff is text
// to search. Validate an entire list before applying an exclusion.
function pathFilter(query){
  if(query.length>512)return {error:'Filter paths with up to 512 characters.'};
  const tests=[],tokens=/\S+/gu;
  let token,filters=0;
  while((token=tokens.exec(query))){
    const exclude=token[0].length>1&&token[0].startsWith('-')&&!token[0].startsWith('--');
    let value=token[0].slice(exclude?1:0);
    const prefix=/^([^:：]+)[:：]/u.exec(value),field=prefix&&fields.get(prefix[1].toLowerCase());
    if(field){
      if(++filters>16)return {error:'Use at most 16 Git filters.'};
      value=value.slice(prefix[0].length);
    }
    const close=quotes.get(value[0]);
    if(close){
      const start=tokens.lastIndex-value.length+1,end=query.indexOf(close,start);
      if(end<0||end+1<query.length&&!/\s/u.test(query[end+1]))
        return {error:'Use paired quotes, e.g. dir:"src/Client A".'};
      value=query.slice(start,end);
      tokens.lastIndex=end+1;
    }
    if(!value.trim())return {error:'Enter a value, e.g. is:staged or ext:rs,ts.'};
    let matches;
    if(!field){
      const text=value.toLowerCase();
      matches=entry=>entry.path.includes(text);
    }else if(field==='dir'){
      // Git returns repository-relative paths. Match whole directory
      // components, respecting case and keeping similarly named trees apart.
      const dir=value.replace(/^\.\//,'').replace(/\/$/,'');
      if(value==='.'||value==='./')matches=entry=>!entry.path.includes('/');
      else if(dir.split('/').some(part=>!part||part==='.'||part==='..'))
        return {error:'Use a repository directory, e.g. dir:src or dir:. for root files.'};
      else matches=entry=>entry.original.startsWith(dir+'/');
    }else{
      const values=value.toLowerCase().split(/[,，、]/u);
      if(field==='ext'){
        const extensions=values.map(name=>name.replace(/^\./,''));
        if(extensions.some(ext=>ext.split('.').some(part=>!/[\p{L}\p{N}]/u.test(part)||/[^\p{L}\p{N}\p{M}_+-]/u.test(part))))
          return {error:'Use file extensions, e.g. ext:rs,md or -后缀：d.ts.'};
        const suffixes=extensions.map(ext=>'.'+ext);
        matches=entry=>suffixes.some(suffix=>entry.leaf.length>suffix.length&&entry.leaf.endsWith(suffix));
      }else{
        const names=field==='is'?kinds:statuses;
        const allowed=new Set(values.map(name=>names.get(name)));
        if(allowed.has(undefined))return {error:field==='is'
          ?'Choose is:staged, unstaged, untracked or conflict.'
          :'Choose status:M, A, D, T, U or ?.'};
        matches=entry=>allowed.has(field==='is'?entry.kind:entry.status);
      }
    }
    tests.push(entry=>matches(entry)!==exclude);
  }
  return {matches:entry=>tests.every(test=>test(entry))};
}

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

export function installGitReview(document,{invoke,getOwner,focusTerminal,holdKey}){
  const get=id=>document.getElementById(id);
  const dialog=get('git-changes'),button=get('git-changes-open'),hint=get('git-empty-hint');
  const refresh=get('git-refresh'),baseline=get('git-baseline'),files=get('git-files');
  const filter=get('git-filter'),kind=get('git-kind'),matches=get('git-matches');
  const branch=get('git-branch'),filename=get('git-filename'),counts=get('git-counts');
  const patch=get('git-patch'),message=get('git-message'),scope=get('git-scope');
  const find=installGitPatchSearch(document,patch,clearDestination);
  const context=get('git-context'),contextControl=get('git-context-control');
  let radius=3,displayed=[];
  const picker=installGitPatchJump(document,()=>hunkIndex,goTo,target=>changeContext(target.size,target));
  let destination=null,resize=null;
  // Layout and scroll events can arrive in either order on resize. Keep
  // a long line's matched character on screen before testing visibility.
  function fitDestination(){
    if(!destination)return;
    if(destination.width!==patch.clientWidth||destination.height!==patch.clientHeight)revealDestination();
  }
  function clearDestination(){
    resize?.disconnect();
    if(destination)delete destination.line.dataset.jump;
    destination=null;
  }
  function revealDestination(){
    const {line,row,offset}=destination;
    line.scrollIntoView({block:line.offsetHeight>patch.clientHeight?'start':'center',inline:'nearest'});
    patch.scrollLeft=row.body.scrollLeft=0;
    if(offset!==undefined&&document.createRange){
      const end=offset+(row.text.codePointAt(offset)>0xffff?2:1);
      revealPatchText(patch,row.body,plainTextRange(document,row.body,offset,end));
    }
    destination.width=patch.clientWidth;
    destination.height=patch.clientHeight;
  }
  function goTo({index,change,offset},row,focus=true){
    clearDestination();
    find.release();
    const line=patch.children[index];
    destination={line,row,offset};
    line.dataset.jump='true';
    showHunk(change);
    if(focus)patch.focus({preventScroll:true});
    revealDestination();
    if(document.defaultView?.ResizeObserver){
      resize??=new document.defaultView.ResizeObserver(fitDestination);
      resize.observe(patch);
    }
  }
  const hunkControls=get('git-hunks'),position=get('git-position'),wrap=get('git-wrap');
  const split=get('git-split');
  let hunks=[],hunkIndex=0,clearEdits;
  function showHunk(index){
    if(hunks[hunkIndex])delete hunks[hunkIndex].dataset.current;
    hunkIndex=index;
    if(hunks[index])hunks[index].dataset.current='true';
    position.textContent=hunks.length?(index+1)+' / '+hunks.length:'';
  }
  function jump(direction){
    if(!hunks.length)return;
    clearDestination();
    find.release();
    const next=(hunkIndex+direction+hunks.length)%hunks.length;
    hunks[next].scrollIntoView({block:'start',inline:'nearest'});
    showHunk(next);
  }
  get('git-previous').addEventListener('click',()=>jump(-1));
  get('git-next').addEventListener('click',()=>jump(1));
  patch.addEventListener('scroll',()=>{
    if(hunks.length<2&&!destination)return;
    fitDestination();
    const box=patch.getBoundingClientRect();
    if(destination){
      const rect=destination.line.getBoundingClientRect();
      if(rect.top<box.bottom&&rect.bottom>box.top)return;
      clearDestination();
    }
    if(hunks.length<2)return;
    const marker=hunks[hunkIndex].getBoundingClientRect();
    if(marker.top>=box.top-1&&marker.bottom<=box.bottom+1)return;
    let start=0,end=hunks.length;
    while(end-start>1){
      const mid=(start+end)>>1;
      if(hunks[mid].getBoundingClientRect().top<=box.top+1)start=mid;
      else end=mid;
    }
    if(start!==hunkIndex)showHunk(start);
  });
  function toggleLayout(option,button){
    const active=patch.dataset[option]!=='true';
    const box=patch.getBoundingClientRect?.();
    const lineAt=x=>document.elementFromPoint(x,box.top+2)?.closest('.git-line');
    const anchor=box&&(lineAt(box.left+8)??lineAt(box.left+patch.clientWidth-8));
    const offset=anchor&&anchor.getBoundingClientRect().top-box.top;
    patch.dataset[option]=String(active);
    button.setAttribute('aria-pressed',String(active));
    if(option==='split'){
      patch.setAttribute('aria-label',active?'Side-by-side diff':'Unified diff');
      button.title=active?'Show unified diff (F6)':'Show changes side by side (F6)';
    }
    patch.scrollLeft=0;
    if(destination)return revealDestination();
    if(find.reveal())return;
    if(anchor&&patch.contains(anchor)){
      const rect=anchor.getBoundingClientRect();
      // A many-screen wrapped row may now occupy just one line. Its old
      // intra-row scroll offset would put the whole row above the viewport.
      patch.scrollTop+=rect.top-box.top-(rect.height+offset<=2?0:offset);
    }else hunks[hunkIndex]?.scrollIntoView({block:'start',inline:'nearest'});
  }
  split.addEventListener('click',()=>toggleLayout('split',split));
  wrap.addEventListener('click',()=>toggleLayout('wrap',wrap));
  function resetPatch(dismiss=false){
    clearDestination();
    displayed=[];
    picker.render([]);
    find.reset(dismiss);
    clearEdits?.();clearEdits=null;
    hunks=[];
    hunkControls.hidden=true;
    showHunk(0);
    patch.replaceChildren();counts.replaceChildren();
  }
  let current=null, reviewOwner=null, row=null, request=0, selected=null, againstMain=false;
  let entries=[],visible=[],limited=false,details='';
  let query='',group='';
  const input=bindFilterInput(filter,applyFilter);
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
    filter.removeAttribute('aria-invalid');
    filter.removeAttribute('aria-describedby');
    contextControl.hidden=context.disabled=true;
    if(resetFilters){
      radius=3;
      context.value='3';
      query=group=filter.value=kind.value='';
      input.reset();
    }
    files.replaceChildren();resetPatch(resetFilters);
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
    if(!restore&&(input.composing||query===filter.value&&group===kind.value))return;
    if(!input.composing){query=filter.value;group=kind.value;}
    const focused=visible.find(entry=>entry.button===document.activeElement);
    const scroll=files.scrollTop;
    const predicate=pathFilter(query);
    visible=predicate.error?[]:entries.filter(entry=>(!group||entry.kind===group)&&predicate.matches(entry));
    filter.setAttribute('aria-invalid',String(!!predicate.error));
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
    if(predicate.error){
      const error=node('p',predicate.error);
      error.id='git-filter-error';
      error.setAttribute('role','status');
      items.push(error);
      filter.setAttribute('aria-describedby',error.id);
    }else{
      filter.removeAttribute('aria-describedby');
      if(!visible.length&&entries.length)items.push(node('p','No matching paths.'));
    }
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
      choice.setAttribute('aria-label',groups[file.kind]+' · '+file.status+' · '+file.path);
      // Give the filename priority when a deep path would hide its end.
      // Isolate the original punctuation and text direction within the clip.
      const split=file.path.lastIndexOf('/')+1,leaf=file.path.slice(split);
      const path=node('bdi','','git-path'),name=node('bdi','','git-basename');
      if(split)path.append(node('bdi',file.path.slice(0,split),'git-directory'));
      name.append(node('bdi',leaf));
      path.append(name);
      choice.append(node('span',file.status,'git-code'),path);
      choice.dataset.kind=file.kind;
      if(file.id===selected)choice.setAttribute('aria-current','true');
      const entry={id:file.id,kind:file.kind,status:file.status,button:choice,
        original:file.path,path:file.path.toLowerCase(),leaf:leaf.toLowerCase()};
      choice.addEventListener('click',()=>choose(entry));
      return entry;
    });
    applyFilter(true);
  }
  function changeContext(size,target){
    context.value=String(radius);
    if(!selected||contextControl.hidden||context.disabled||!CONTEXT_SIZES.includes(size)||size===radius)return;
    const resume={
      target,hit:find.anchor(),revision:find.revision,jump:rowAnchor(destination?.row),
      change:changeAnchor(displayed,hunkIndex),
      refocus:document.activeElement===context,
    };
    radius=size;
    context.value=String(radius);
    patch.focus({preventScroll:true});
    void load(selected,againstMain,resume);
  }
  context.addEventListener('change',()=>changeContext(Number(context.value)));

  function restoreContext(rows,resume,found){
    if(resume.refocus&&document.activeElement===patch&&!contextControl.hidden)context.focus({preventScroll:true});
    const exact=locateLine(rows,resume.target??resume.jump);
    if(exact){
      goTo(exact,rows[exact.index],false);
      return;
    }
    if(resume.target&&!message.textContent)message.textContent='Line not in the updated preview.';
    if(found)return;
    const anchor=locateLine(rows,resume.change);
    if(!anchor)return;
    showHunk(anchor.change);
    patch.children[anchor.index].scrollIntoView({block:'center',inline:'nearest'});
  }
  function render(data,compare,resume){
    selected=data.selected;
    againstMain=compare;
    branch.textContent=data.branch;
    const file=data.files.find(item=>item.id===selected);
    contextControl.hidden=!compare&&file?.kind!=='staged'&&file?.kind!=='unstaged';
    context.disabled=contextControl.hidden;
    filename.title=filename.textContent=file?.path??'Working tree';
    baseline.hidden=!data.has_main&&!compare;
    baseline.setAttribute('aria-pressed',String(compare));
    baseline.textContent=compare?'Show as new file':'Compare with main';
    const {rows,added,removed,limited}=patchLines(data.patch);
    counts.replaceChildren();
    if(added||removed)counts.append(node('span','+'+added,'git-add'),node('span','−'+removed,'git-remove'));
    const layout=patchLayout(rows);
    const lines=rows.map(row=>{
      const line=node('div','','git-line '+row.kind);
      line.style.gridRow=String(layout.get(row).track);
      if(row.kind==='hunk')hunks.push(line);
      line.dataset.old=row.left;line.dataset.new=row.right;
      row.body=document.createElement('span');
      setPreText(row.body,row.text);
      line.append(row.body);
      return line;
    });
    patch.replaceChildren(...lines);patch.scrollTop=patch.scrollLeft=0;
    clearEdits=markEdits(document,layout);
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
    displayed=rows;
    picker.render(rows,contextControl.hidden||limited?null:radius);
    // If Find changed during the read, its new query and focus win.
    const restore=resume&&resume.revision===find.revision&&!find.composing;
    const found=find.render(rows,restore?resume.hit:null);
    if(restore)restoreContext(rows,resume,found);
  }
  async function load(fileId=null,compare=false,resume=null){
    const owner=current;
    if(!owner||owner!==getOwner()||!dialog.open)return;
    const id=++request;
    const valid=()=>id===request&&owner===getOwner()&&dialog.open;
    // Disabling or hiding a focused control can send the next shortcut
    // to the document body, where the terminal owns keyboard bindings.
    const focused=document.activeElement;
    if(focused===refresh||focused===baseline||focused===context||focused===get('git-jump-toggle')||focused===document.body||hunkControls.contains(focused)){
      filter.focus({preventScroll:true});
    }
    refresh.disabled=baseline.disabled=context.disabled=true;
    message.textContent='Reading Git changes…';
    resetPatch();
    try{
      const args={owner,fileId,againstMain:compare};
      if(radius!==3)args.contextLines=radius;
      const data=await invoke('local_git_changes',args);
      if(valid())render(data,compare,fileId===data.selected?resume:null);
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
    if(!input.composing&&query===filter.value&&group===kind.value&&visible.includes(entry))void load(entry.id);
  }
  kind.addEventListener('change',()=>applyFilter());
  dialog.addEventListener('keydown',event=>{
    if(event.defaultPrevented||event.isComposing||event.keyCode===229)return;
    if(input.composing||find.composing){
      // Between GTK preedit and commit, an unmarked Escape would dismiss
      // the whole dialog before the filter receives its final value.
      if(event.key==='Escape')event.preventDefault();
      return;
    }
    if(event.key==='Escape'||event.key==='Enter'&&event.target===get('git-dismiss')){
      holdReviewKey(event,holdKey);
      if(event.repeat)return;
    }
    if(event.altKey||event.metaKey||event.getModifierState?.('AltGraph')||find.keydown(event))return;
    const key=event.key;
    if(key==='F6'&&!event.ctrlKey&&!event.shiftKey){
      event.preventDefault();
      if(!event.repeat)toggleLayout('split',split);
      return;
    }
    if(key==='F7'&&!event.ctrlKey&&hunks.length){
      event.preventDefault();
      if(!event.repeat)jump(event.shiftKey?-1:1);
      return;
    }
    if(event.shiftKey)return;
    if(event.ctrlKey&&key.toLowerCase()==='g'){
      event.preventDefault();
      if(!event.repeat)picker.open();
      return;
    }
    if(event.ctrlKey&&key.toLowerCase()==='f'){
      event.preventDefault();
      filter.focus();filter.select();
      return;
    }
    if(event.ctrlKey&&key!=='Home'&&key!=='End')return;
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
    else if((index>=0||event.ctrlKey)&&key==='Home')next=0;
    else if((index>=0||event.ctrlKey)&&key==='End')next=visible.length-1;
    else if(key==='PageDown'||key==='PageUp')
      next=pageIndex(visible,Math.max(0,index),key==='PageDown'?1:-1,files.clientHeight,entry=>entry.button);
    else return;
    event.preventDefault();
    focusListItem(event,visible[next].button);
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
