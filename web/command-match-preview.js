import {needsHorizontalScroll} from './file-preview-source.js';
import {revealTextRange} from './preformatted-text.js';
import {surfaceLimit} from './command-block-limits.js';

// Freeze the source once per record and surface. The search service reports
// non-overlapping UTF-16 ranges, even for multiple matches on the same line.
export function freezeBlockMatches(hits,recordFor){
  if(!Array.isArray(hits)||!hits.length||hits.length>500)throw Error('Choose a completed-command search result.');
  const groups=new Map();
  return hits.map((hit,index)=>{
    if(!['command','output'].includes(hit.surface))throw Error('The retained text is unavailable.');
    const key=[hit.record.sequence,hit.record.revision,hit.surface].join('/');
    let group=groups.get(key);
    if(!group){
      const record=recordFor(hit.record);
      if(!record||record.revision!==hit.record.revision||record.sequence!==hit.record.sequence)
        throw Error('A command is no longer retained. Refresh the search.');
      const text=hit.surface==='command'?record.command:record.output.kind==='text'?record.output.text:null;
      if(typeof text!=='string'||text.length>surfaceLimit(hit.surface))throw Error('The retained text is unavailable.');
      group={text,record,surface:hit.surface,matches:[],index:groups.size};
      groups.set(key,group);
    }
    const {text,matches}=group;
    const previous=matches.at(-1);
    if(!Number.isInteger(hit.start)||!Number.isInteger(hit.end)||
        hit.start<(previous?.hit.end??0)||hit.end>text.length||hit.end<=hit.start||
        text.slice(hit.start,hit.end)!==hit.text)throw Error('The completed-command result changed. Search again.');
    // Each group is ordered. Count code points once, starting at the last
    // match (which itself can span lines), without allocating long prefixes.
    let line=previous?.line??1,column=previous?.column??1;
    for(let i=previous?.hit.start??0;i<hit.start;){
      const code=text.codePointAt(i);
      if(code===10){line++;column=1;}else column++;
      i+=code>0xffff?2:1;
    }
    const match={group,hit,index,line,column};
    matches.push(match);
    return match;
  });
}

export function installBlockPreview(document,{getOwner,recordFor,reveal,copyText}){
  const get=id=>document.querySelector('#block-preview'+id);
  const dialog=get(''),title=get('-title'),caption=get('-caption'),text=get('-text');
  const status=get('-status'),copy=get('-copy'),count=get('-group-count');
  const groupPrevious=get('-group-previous'),groupNext=get('-group-next');
  const first=get('-first'),previous=get('-previous'),next=get('-next'),last=get('-last');
  const marks=new Map();
  let view=null,active=null;
  function current(){
    if(!dialog.open||!view)return false;
    if(view.owner===getOwner())return true;
    close();
    return false;
  }
  function reset(){
    resize?.disconnect();
    active=view=null;marks.clear();
    text.replaceChildren();
    text.removeAttribute('data-long-line');
    status.textContent=caption.textContent=count.textContent='';
    title.textContent='Search preview';
  }
  function close(){
    if(dialog.open)dialog.close();
    if(view)reset();
  }
  function showMark(){
    if(current())revealTextRange(text,marks.get(active));
  }
  function renderGroup(group){
    marks.clear();
    const parts=[];
    let end=0;
    for(const row of group.matches){
      const {hit}=row,mark=document.createElement('mark');
      mark.textContent=hit.text;
      marks.set(row,mark);
      parts.push(group.text.slice(end,hit.start),mark);
      end=hit.end;
    }
    text.toggleAttribute('data-long-line',needsHorizontalScroll(group.text));
    text.replaceChildren(...parts,group.text.slice(end));
    text.scrollTop=text.scrollLeft=0;
    title.textContent=(group.surface==='command'?'Command':'Output')+' · #'+group.record.sequence;
    caption.textContent=group.record.command;
    caption.hidden=group.surface==='command';
    count.textContent='Group '+(group.index+1)+' of '+view.starts.length;
  }
  function describe(){
    return 'Match '+(active.index+1)+' of '+view.matches.length+' · Line '+active.line+
      ' · Column '+active.column+(view.limited?' · Limited snapshot':'');
  }
  function choose(index){
    if(!current())return;
    const {matches}=view;
    const match=matches[(index+matches.length)%matches.length];
    if(active?.group!==match.group)renderGroup(match.group);
    else marks.get(active).removeAttribute('aria-current');
    active=match;
    view.visit++;
    marks.get(active).setAttribute('aria-current','true');
    status.textContent=describe();
    showMark();
  }
  function stepGroup(step){
    if(!current()||view.starts.length<2)return;
    const {starts}=view;
    choose(starts[(active.group.index+step+starts.length)%starts.length]);
  }
  function open(value){
    if(!value?.owner||dialog.open||value.owner!==getOwner())return;
    const matches=freezeBlockMatches(value.hits,recordFor),starts=[];
    // The result list may refresh while this dialog stays open. Snapshot
    // its hit identities and keep a direct link to each group's first hit.
    for(const match of matches){
      const {group,hit}=match;
      match.hit={...hit,record:{...hit.record}};
      if(group.matches[0]===match){
        group.record={sequence:group.record.sequence,command:group.record.command};
        starts.push(match.index);
      }
    }
    if(view)reset();
    view={owner:value.owner,matches,starts,visit:0,limited:value.capped||value.scanIncomplete};
    copy.hidden=!copyText;copy.disabled=false;
    first.disabled=previous.disabled=next.disabled=last.disabled=matches.length===1;
    groupPrevious.disabled=groupNext.disabled=starts.length===1;
    dialog.showModal();
    choose(matches[value.index]?.index??0);
    text.focus({preventScroll:true});
    resize?.observe(text);
  }
  function jump(){
    if(!current())return;
    const {hit}=active,{owner}=view;
    close();
    if(owner===getOwner())reveal(hit);
  }
  first.addEventListener('click',()=>choose(0));
  previous.addEventListener('click',()=>active&&choose(active.index-1));
  next.addEventListener('click',()=>active&&choose(active.index+1));
  last.addEventListener('click',()=>choose(-1));
  groupPrevious.addEventListener('click',()=>stepGroup(-1));
  groupNext.addEventListener('click',()=>stepGroup(1));
  get('-show').addEventListener('click',jump);
  get('-close').addEventListener('click',close);
  copy.addEventListener('click',async()=>{
    if(!current()||!copyText||copy.disabled)return;
    const snapshot=view,{visit}=view;
    if(document.activeElement===copy)text.focus({preventScroll:true});
    copy.disabled=true;
    let message;
    try{await copyText(active.hit.text);message='Copied match.';}
    catch{message='Could not copy this match.';}
    if(snapshot===view&&current()){
      copy.disabled=false;
      if(view.visit===visit)status.textContent=describe()+' · '+message;
    }
  });
  dialog.addEventListener('close',()=>{if(!dialog.open&&view)reset();});
  dialog.addEventListener('keydown',event=>{
    if(event.defaultPrevented||event.isComposing||event.keyCode===229||event.ctrlKey||event.metaKey||event.altKey||!current())return;
    const key=event.key;
    if(key==='F3'){event.preventDefault();choose(active.index+(event.shiftKey?-1:1));return;}
    if(event.shiftKey)return;
    if(key==='Escape'){event.preventDefault();if(!event.repeat)close();return;}
    if(key==='Enter'&&event.target===text){event.preventDefault();if(!event.repeat)jump();return;}
    if((key==='PageUp'||key==='PageDown')&&view.starts.length>1){
      event.preventDefault();stepGroup(key==='PageUp'?-1:1);return;
    }
    if(key==='Home'||key==='End'){
      event.preventDefault();choose(key==='Home'?0:-1);return;
    }
    if(key==='ArrowRight'||key==='ArrowLeft'){
      event.preventDefault();choose(active.index+(key==='ArrowRight'?1:-1));
    }
  });
  const Observer=document.defaultView?.ResizeObserver;
  const resize=Observer&&new Observer(showMark);
  document.fonts?.addEventListener?.('loadingdone',showMark);
  return {open,close};
}
