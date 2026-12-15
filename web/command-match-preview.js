import {surfaceLimit} from './command-block-limits.js';

// Freeze the source once per record and surface. The search service reports
// non-overlapping UTF-16 ranges, even for multiple matches on the same line.
export function freezeBlockMatches(hits,recordFor){
  if(!hits.length||hits.length>500)throw Error('Choose a completed-command search result.');
  const groups=new Map();
  return hits.map((hit,index)=>{
    const key=[hit.record.sequence,hit.record.revision,hit.surface].join('/');
    let group=groups.get(key);
    if(!group){
      const record=recordFor(hit.record);
      if(!record||record.revision!==hit.record.revision||record.sequence!==hit.record.sequence)
        throw Error('A command is no longer retained. Refresh the search.');
      const text=hit.surface==='command'?record.command:record.output.kind==='text'?record.output.text:null;
      if(typeof text!=='string'||text.length>surfaceLimit(hit.surface))throw Error('The retained text is unavailable.');
      group={text,record,surface:hit.surface,matches:[]};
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
  const status=get('-status'),previous=get('-previous'),next=get('-next'),copy=get('-copy');
  let view=null,active=null,marks=new Map();
  function current(){
    return dialog.open&&view&&view.owner===getOwner();
  }
  function reset(){
    active=view=null;marks.clear();
    text.replaceChildren();
    status.textContent=caption.textContent='';
    title.textContent='Search preview';
  }
  function close(){
    if(dialog.open)dialog.close();
    if(view)reset();
  }
  function showMark(){
    const mark=marks.get(active);
    if(!mark||!current())return;
    const box=text.getBoundingClientRect(),matched=mark.getBoundingClientRect();
    if(matched.top<box.top+8||matched.bottom>box.bottom-8)
      text.scrollTop+=matched.top-box.top-text.clientHeight/3;
  }
  function choose(index){
    if(!current()){close();return;}
    const {matches}=view;
    const match=matches[(index+matches.length)%matches.length],{group}=match;
    if(active?.group!==group){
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
      text.replaceChildren(...parts,group.text.slice(end));
      text.scrollTop=0;
      title.textContent=(group.surface==='command'?'Command':'Output')+' · #'+group.record.sequence;
      caption.textContent=group.record.command;
      caption.hidden=group.surface==='command';
    }else marks.get(active).removeAttribute('aria-current');
    active=match;
    marks.get(active).setAttribute('aria-current','true');
    status.textContent='Match '+(match.index+1)+' of '+matches.length+' · Line '+match.line+
      ' · Column '+match.column+(view.limited?' · Limited snapshot':'');
    previous.disabled=next.disabled=matches.length===1;
    showMark();
  }
  function open(value){
    if(!value||dialog.open||value.owner!==getOwner())return;
    const matches=freezeBlockMatches(value.hits,recordFor);
    view={owner:value.owner,matches,limited:value.capped||value.scanIncomplete};
    copy.hidden=!copyText;copy.disabled=false;
    dialog.showModal();
    choose(Math.max(0,value.index));
    text.focus({preventScroll:true});
  }
  function jump(){
    if(!current()){close();return;}
    const {hit}=active;
    close();
    reveal(hit);
  }
  previous.addEventListener('click',()=>choose(active.index-1));
  next.addEventListener('click',()=>choose(active.index+1));
  get('-show').addEventListener('click',jump);
  get('-close').addEventListener('click',close);
  copy.addEventListener('click',async()=>{
    if(!current()||!copyText||copy.disabled)return;
    const match=active,snapshot=view;
    copy.disabled=true;
    let message;
    try{await copyText(match.hit.text);message='Copied match.';}
    catch{message='Could not copy this match.';}
    if(current()&&snapshot===view){
      copy.disabled=false;
      if(active===match){choose(match.index);status.textContent+=' · '+message;}
    }
  });
  dialog.addEventListener('close',()=>{if(!dialog.open&&view)reset();});
  dialog.addEventListener('keydown',event=>{
    if(event.defaultPrevented||event.isComposing||event.keyCode===229||event.ctrlKey||event.metaKey||event.altKey||!current())return;
    if(event.key==='Escape'){event.preventDefault();if(!event.repeat)close();return;}
    if(event.key==='Enter'&&event.target===text){event.preventDefault();if(!event.repeat)jump();return;}
    const direction=event.key==='F3'?(event.shiftKey?-1:1):
      event.key==='ArrowRight'?1:event.key==='ArrowLeft'?-1:0;
    if(direction){event.preventDefault();choose(active.index+direction);}
  });
  if(globalThis.ResizeObserver)new ResizeObserver(showMark).observe(text);
  return {open,close};
}
