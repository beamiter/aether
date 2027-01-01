import {bindFilterInput} from './filter-input.js';
import {plainTextRange, setPreText} from './preformatted-text.js';

// Match the displayed rows, including their diff prefixes. A literal Unicode
// regexp keeps offsets in the original text even when case folding changes
// the number of code units. Do not expand a dense patch into one node per hit.
export function findPatchMatches(rows,query,scope='all',matchCase=false){
  const hits=[];
  if(!query||query.length>512)return {hits,truncated:false};
  const literal=query.replace(/[.*+?^$()|[\]{}\\]/g,'\\$&');
  const pattern=new RegExp(literal,matchCase?'gu':'giu');
  for(const row of rows){
    if(scope!=='all'&&row.kind!==scope)continue;
    let match;
    while((match=pattern.exec(row.text))){
      if(hits.length===4096)return {hits,truncated:true};
      hits.push({row,start:match.index,end:pattern.lastIndex});
    }
  }
  return {hits,truncated:false};
}

export function revealPatchText(patch,body,target){
  // Each unwrapped line has its own horizontal scroller in split mode.
  // Reveal the match there before fitting the outer vertical viewport.
  if(patch.dataset.split==='true'&&body.scrollWidth>body.clientWidth){
    const rect=target.getBoundingClientRect();
    const x=rect.left-body.getBoundingClientRect().left;
    if(x<0||x+rect.width>body.clientWidth)body.scrollLeft+=x-Math.max(0,(body.clientWidth-rect.width)/2);
  }
  const rect=target.getBoundingClientRect?.();
  if(rect){
    const box=patch.getBoundingClientRect(),y=rect.top-box.top,x=rect.left-box.left;
    if(y<0||y+rect.height>patch.clientHeight)patch.scrollTop+=y-Math.max(0,(patch.clientHeight-rect.height)/2);
    if(x<0||x+rect.width>patch.clientWidth)patch.scrollLeft+=x-Math.max(0,(patch.clientWidth-rect.width)/2);
  }
}

export function installGitPatchSearch(document,patch,onMatch){
  const get=id=>document.getElementById('git-find-'+id);
  const bar=document.getElementById('git-find'),toggle=get('toggle');
  const field=get('query'),scope=get('scope'),sensitive=get('case'),count=get('count');
  const previous=get('previous'),next=get('next');
  const win=document.defaultView,highlight='aether-git-hit';
  let rows=[],hits=[],index=-1,truncated=false,matchCase=false,target=null,unmark=null;
  let resize=null,revision=0;
  const input=bindFilterInput(field,search,clearHits);

  function release(){
    resize?.disconnect();
    unmark?.();unmark=target=null;
  }
  function clearHits(){
    release();
    hits=[];index=-1;truncated=false;
    count.textContent='';
    previous.disabled=next.disabled=true;
  }
  function highlightCurrent(){
    onMatch();
    unmark?.();
    const {row,start,end}=hits[index],{body,text}=row;
    if(win?.CSS?.highlights&&win.Highlight){
      target=plainTextRange(document,body,start,end);
      win.CSS.highlights.set(highlight,new win.Highlight(target));
      unmark=()=>win.CSS.highlights.delete(highlight);
    }else{
      target=document.createElement('mark');
      target.textContent=text.slice(start,end);
      body.replaceChildren(text.slice(0,start),target,text.slice(end));
      unmark=()=>setPreText(body,text);
    }
    count.textContent=(index+1)+'/'+hits.length+(truncated?'+':'');
    reveal();
    if(win?.ResizeObserver){
      resize??=new win.ResizeObserver(reveal);
      resize.observe(patch);
    }
  }
  // A font or width change can move the same match thousands of pixels
  // on a long line. Reuse the range without changing keyboard focus.
  function reveal(){
    if(!target)return false;
    revealPatchText(patch,hits[index].row.body,target);
    return true;
  }
  function anchor(){
    if(!target)return;
    const {row,start}=hits[index];
    if(row.left||row.right)return {left:row.left,right:row.right,start};
  }
  function search(previousHit){
    revision++;
    clearHits();
    if(bar.hidden||input.composing||!field.value)return;
    ({hits,truncated}=findPatchMatches(rows,field.value,scope.value,matchCase));
    if(!hits.length){count.textContent='0/0';return;}
    previous.disabled=next.disabled=false;
    // Changing the context can insert matches before the current one.
    index=previousHit?Math.max(0,hits.findIndex(({row,start})=>
      row.left===previousHit.left&&row.right===previousHit.right&&start===previousHit.start)):0;
    highlightCurrent();
  }
  function step(direction){
    if(!hits.length||input.composing)return;
    index=(index+direction+hits.length)%hits.length;
    highlightCurrent();
    patch.scrollIntoView({block:'nearest',inline:'nearest'});
  }
  function close(focus){
    revision++;
    clearHits();
    input.reset();
    field.value='';scope.value='all';matchCase=false;
    sensitive.setAttribute('aria-pressed','false');
    toggle.setAttribute('aria-expanded','false');
    bar.hidden=true;
    if(focus){
      patch.focus({preventScroll:true});
      patch.scrollIntoView({block:'nearest',inline:'nearest'});
    }
  }
  function open(){
    revision++;
    bar.hidden=false;
    toggle.setAttribute('aria-expanded','true');
    field.focus();field.select();
    bar.scrollIntoView({block:'start',inline:'nearest'});
  }
  toggle.addEventListener('click',()=>bar.hidden?open():close(true));
  get('close').addEventListener('click',()=>close(true));
  previous.addEventListener('click',()=>step(-1));
  next.addEventListener('click',()=>step(1));
  sensitive.addEventListener('click',()=>{
    matchCase=!matchCase;
    sensitive.setAttribute('aria-pressed',String(matchCase));
    search();
  });
  scope.addEventListener('change',()=>search());
  function keydown(event){
    if(event.ctrlKey)return false;
    if(event.key==='F3'||event.key==='Enter'&&event.target===field){
      event.preventDefault();
      if(!event.repeat){
        if(bar.hidden||!field.value)open();
        else step(event.shiftKey?-1:1);
      }
      return true;
    }
    if(!bar.hidden&&event.key==='Escape'&&event.target!==scope&&
        (bar.contains(event.target)||event.target===patch||event.target===toggle)){
      event.preventDefault();
      close(true);
      return true;
    }
    return false;
  }
  function reset(dismiss){
    rows=[];
    if(dismiss)return close(false);
    if([previous,next].includes(document.activeElement))field.focus({preventScroll:true});
    clearHits();
  }
  return {
    reset,keydown,reveal,release,anchor,
    get revision(){return revision;},
    get composing(){return input.composing;},
    render(nextRows,previousHit){
      rows=nextRows;
      search(previousHit);
      return !!target;
    },
  };
}
