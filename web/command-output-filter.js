import {MAX_OUTPUT_BYTES} from './command-block-limits.js';
import {openBlockHit} from './command-block-search.js';
import {outputLineOffsets} from './command-output-lines.js';
import {bindFilterInput} from './filter-input.js';
import {plainTextRange,revealTextRange,setPreText} from './preformatted-text.js';
import {createHeldKeys} from './shortcut-settings.js';

function indexOutput(text){
  if(typeof text!=='string'||text.length>MAX_OUTPUT_BYTES)throw Error('Invalid output filter.');
  return {text,offsets:outputLineOffsets(text)};
}

// A filtered projection never becomes a new command capture. Keep line endings
// from the original output, including a final line without a trailing LF.
export function projectLines(text,ranges,drop=false,context=0){
  return projectIndexed(indexOutput(text),ranges,drop,context);
}

// Index each retained run, not each line. The three coordinates are its
// first retained ordinal, original line and offset in the displayed text.
// Number prefixes are fixed width, including on context lines.
function locateLine(text,offsets,runs,used,prefix,ordinal){
  let low=0,high=used/3;
  while(low+1<high){
    const mid=(low+high)>>>1;
    if(runs[3*mid]<=ordinal)low=mid;
    else high=mid;
  }
  const base=low*3,first=runs[base+1],delta=ordinal-runs[base],line=first+delta;
  const start=offsets[line],limit=offsets[line+1];
  let end=limit;
  if(text[end-1]==='\n'){
    end--;
    if(text[end-1]==='\r')end--;
  }
  // A blank line has only its terminator to select in the original output.
  if(end===start)end=limit;
  const left=runs[base+2]+start-offsets[first]+delta*prefix;
  return {line:line+1,start,end,left,right:left+prefix+end-start};
}

function projectIndexed({text,offsets},ranges,drop,context,numbers=false,navigate=false){
  if(!Array.isArray(ranges)||!Number.isInteger(context)||context<0||context>10)throw Error('Invalid output filter.');
  const total=offsets.length-1,parts=[];
  if(ranges.length>Math.ceil(total/2))throw Error('Invalid line range in filtered output.');
  const labels=[],batch=[],width=numbers?String(total).length:0;
  const prefix=numbers?width+2:0;
  const runs=navigate?new Uint32Array(3*(ranges.length+Number(drop))):null;
  let cursor=0,used=0,kept=0,displayed=0;
  let end=-1,matched=0,shown=0,from=0,to=0;
  // Merge expanded ranges before slicing. A dense log needs just one slice
  // even when retaining every blank line with ten lines of context.
  function flush(){
    if(to<=from)return;
    parts.push(text.slice(offsets[from],offsets[to]));
    displayed+=offsets[to]-offsets[from]+prefix*(to-from);
    shown+=to-from;
    // Keep one text node even for dense logs. Walk the sorted matches once
    // so context shared by adjacent hits is labelled only once.
    if(numbers)for(let i=from;i<to;i++){
      while(cursor<ranges.length&&ranges[cursor][1]<=i)cursor++;
      const hit=cursor<ranges.length&&ranges[cursor][0]<=i;
      batch.push(String(i+1).padStart(width),hit!==drop?': ':'- ',text.slice(offsets[i],offsets[i+1]));
      // Release temporary prefixes every 1024 lines, including blank ones.
      if(batch.length===3*1024){labels.push(batch.join(''));batch.length=0;}
    }
  }
  function include(first,last){
    if(first>=last)return;
    const start=Math.max(0,first-context);
    if(start>to){flush();from=start;}
    if(runs){
      runs[used++]=kept;
      runs[used++]=first;
      runs[used++]=displayed+offsets[first]-offsets[from]+prefix*(first-from);
      kept+=last-first;
    }
    to=Math.min(total,last+context);
  }
  for(const range of ranges){
    if(!Array.isArray(range)||range.length!==2||!Number.isInteger(range[0])||!Number.isInteger(range[1])||
        range[0]<=end||range[0]<0||range[1]<=range[0]||range[1]>total)
      throw Error('Invalid line range in filtered output.');
    if(drop)include(Math.max(0,end),range[0]);
    else include(range[0],range[1]);
    matched+=range[1]-range[0];
    end=range[1];
  }
  if(drop)include(Math.max(0,end),total);
  flush();
  const value={text:parts.join(''),matched,total,shown};
  if(numbers){labels.push(batch.join(''));value.numbered=labels.join('');}
  if(runs&&kept)value.navigation={count:kept,at:i=>locateLine(text,offsets,runs,used,prefix,i)};
  return value;
}

export function installOutputFilter(document,{panel,getOwner,cardFor,scan,copy,returnToTerminal}){
  const get=id=>document.querySelector('#block-lines-'+id);
  const form=get('form'),query=get('query'),status=get('status'),result=get('result');
  const matchCase=get('case'),regex=get('regex'),word=get('word'),drop=get('drop'),context=get('context');
  const numbers=get('numbers'),copyButton=get('copy'),dismiss=get('close');
  const bar=form.querySelector('.block-lines-toolbar'),navigation=get('navigation'),position=get('position');
  const previous=get('prev'),next=get('next'),go=get('go');
  const win=document.defaultView,highlight='aether-filter-line';
  const drafts=new WeakMap();
  let active=null,criteria=null,applying=null,pending=false,timer=null,projection=null;
  let target=null,resize=null,scroll=null,queuedLine=null;
  const composition=bindFilterInput(query,()=>schedule(85),invalidate);

  const focused=()=>!document.hidden&&document.hasFocus?.()!==false&&form.contains(document.activeElement);
  const scanning=()=>criteria?.query&&!projection&&(timer!==null||pending||applying===criteria);
  const lineIndex=(offset,count)=>((offset%count)+count)%count;

  // Returning to the same control does not revive an abandoned jump.
  function cancelNavigation(){
    queuedLine=null;
    if(projection)projection.jumping=false;
  }

  function current(view=active){
    return !!view&&active===view&&getOwner()===view.owner&&cardFor(view.record)===view.card&&
      view.card.open&&!view.card.hidden&&view.card.isConnected;
  }
  function matches(opts){
    return !!opts&&opts.query===query.value&&opts.options.matchCase===matchCase.checked&&
      opts.options.regex===regex.checked&&opts.options.wholeWord===word.checked;
  }
  // The field can already have a new value before its input event fires.
  // Retire the discarded request so a subsequent edit back to the original
  // text can run again instead of being mistaken for a duplicate commit.
  function verifyInput(opts){
    if(matches(opts))return true;
    invalidate();
    return false;
  }
  function unmark(){
    resize?.disconnect();
    if(target)win?.CSS?.highlights?.delete(highlight);
    target=scroll=null;
    position.textContent='';
    navigation.hidden=go.disabled=true;
  }
  function invalidate(){
    criteria=null;
    clearTimeout(timer);
    timer=queuedLine=null;
    pending=false;
    projection=null;
    unmark();
    copyButton.disabled=true;
    result.textContent='';
    result.hidden=true;
    status.textContent='';
  }
  function close(focus=false){
    composition.reset();
    if(!active)return;
    // A deferred blur may finish after the pane changed but before sync().
    // Only schedule() can commit a query for this card.
    const {card,output,committed}=active;
    drafts.set(card,{query:committed,matchCase:matchCase.checked,regex:regex.checked,
      word:word.checked,drop:drop.checked,context:context.value,numbers:numbers.checked});
    active=null;
    invalidate();
    form.hidden=true;
    output.hidden=false;
    delete card.dataset.filtering;
    panel.append(form);
    query.value='';
    if(focus)returnToTerminal();
  }
  function sync(){
    if(active&&!current())close(form.contains(document.activeElement)&&getOwner()===active.owner);
  }
  function request(view,opts){
    const {sequence,revision}=view.record;
    return scan(view.owner,{sequence,revision},opts.query,opts.options);
  }
  function project(view,opts,reply,display=false){
    if(reply?.record?.sequence!==view.record.sequence||reply.record.revision!==view.record.revision||
        view.index&&view.index.text!==view.record.output.text)
      throw Error('The retained command changed. Reopen its filter.');
    view.index??=indexOutput(view.record.output.text);
    return projectIndexed(view.index,reply.ranges,opts.drop,opts.context,display&&opts.numbers,display&&!!opts.query);
  }
  // These controls change only the projection. Read them after the native
  // scan finishes so changes during a scan never issue another request.
  function render(view,scanOptions,reply){
    const opts={...scanOptions,drop:drop.checked&&!!scanOptions.query,context:Number(context.value),numbers:numbers.checked};
    const value=project(view,opts,reply,true);
    const retained=projection?.reply===reply&&projection.opts.drop===opts.drop;
    let index=retained?projection.index:-1;
    if(queuedLine!==null&&value.navigation&&focused())index=lineIndex(queuedLine,value.navigation.count);
    queuedLine=null;
    unmark();
    projection={view,opts,reply,text:value.text,display:value.numbered??value.text,nav:value.navigation,index};
    setPreText(result,projection.display);
    result.hidden=!value.shown;
    if(value.navigation){
      navigation.hidden=false;
      position.textContent='F3 to browse';
    }
    status.textContent=value.shown+' of '+value.total+' lines'+(opts.query?' · '+value.matched+' matched':'');
    copyButton.disabled=!copy||!value.text;
    // A hidden pre retains its old scroll offset in Chromium. Start a
    // different result set at its first line.
    if(!retained)result.scrollTop=result.scrollLeft=0;
    // Replacing a long output near the bottom can leave all matching
    // lines below the prompt. Scroll this list only, and keep the query
    // controls visible even when the remaining text is taller than it.
    const list=form.closest?.('#command-block-list');
    if(list&&focused()){
      const bounds=list.getBoundingClientRect(),box=form.getBoundingClientRect();
      const maxTop=box.top-bounds.top-6;
      if(maxTop<0)list.scrollTop+=maxTop;
      else if(box.bottom>bounds.bottom)list.scrollTop+=Math.min(maxTop,box.bottom-bounds.bottom+6);
    }
    if(index>=0&&value.navigation)selectLine(projection,index);
  }
  // Only explicit input and navigation should move the outer pane. A scan
  // or resize can finish while the reader is looking at a different line.
  function revealFilter(list=form.closest?.('#command-block-list')){
    const pane=list?.closest?.('#active-pane[data-presentation="unified"]');
    if(!pane)return;
    if(document.activeElement===query&&bar.scrollTop)bar.scrollTop=0;
    if(pane.scrollHeight>pane.clientHeight)list.scrollIntoView({block:'nearest',inline:'nearest'});
  }
  function scrolled(element,top){
    if(!element||element.scrollTop===top)return false;
    // A wider pane may shorten the log and clamp its old offset to the end.
    return !(element.scrollTop<top&&element.scrollTop+element.clientHeight>=element.scrollHeight-1);
  }
  function reveal(resizing=false){
    if(!target?.getBoundingClientRect||!current())return;
    const list=form.closest('#command-block-list');
    // Reflow should follow an explicit line selection, but never undo the
    // reader's manual scroll, including Unified's outer transcript scroll.
    if(resizing&&(!focused()||scroll&&(scrolled(result,scroll.inner)||scrolled(list,scroll.outer))))return;
    revealTextRange(result,target);
    // Unified uses the outer transcript scroll. Keep its sticky actions
    // clear of the first visual row, including for a long wrapped line.
    if(list){
      if(!resizing)revealFilter(list);
      const bounds=list.getBoundingClientRect(),rect=target.getBoundingClientRect();
      const top=Math.max(bounds.top,bar.getBoundingClientRect().bottom);
      if(rect.top<top||rect.bottom>bounds.bottom){
        const space=Math.max(0,bounds.bottom-top);
        list.scrollTop+=rect.top-top-Math.max(0,(space-rect.height)/3);
      }
    }
    scroll={inner:result.scrollTop,outer:list?.scrollTop};
  }
  function selectLine(source,index){
    const {line,left,right}=source.nav.at(index);
    const startObserving=!target;
    source.index=index;
    position.textContent='Line '+line+' · '+(index+1)+' / '+source.nav.count;
    go.disabled=!!source.busy;
    if(win?.CSS?.highlights&&win.Highlight){
      target=plainTextRange(document,result,left,right);
      win.CSS.highlights.set(highlight,new win.Highlight(target));
    }else{
      target=document.createElement('mark');
      target.textContent=source.display.slice(left,right);
      result.replaceChildren(source.display.slice(0,left),target,source.display.slice(right));
    }
    reveal();
    if(startObserving&&win?.ResizeObserver){
      resize??=new win.ResizeObserver(()=>reveal(true));
      resize.observe(result);
      const list=form.closest('#command-block-list');
      if(list)resize.observe(list);
    }
  }
  function validProjection(source){
    if(!source||projection!==source||!current(source.view)||!verifyInput(source.opts))return false;
    const {opts}=source;
    if(opts.drop===(drop.checked&&!!opts.query)&&opts.context===Number(context.value)&&opts.numbers===numbers.checked)return true;
    redisplay();
    return false;
  }
  function step(direction,fromEdge=false){
    // F3 can arrive during debounce or while the native scan is in flight.
    // Keep just one offset relative to the first line (-1 is the last).
    const start=direction<0?-1:0;
    if(scanning()&&matches(criteria)&&focused()){
      queuedLine=fromEdge||queuedLine===null?start:queuedLine+direction;
      if(timer!==null){clearTimeout(timer);timer=null;void apply();}
      return;
    }
    const source=projection;
    if(!source?.nav||!validProjection(source))return;
    if(source.stale)return schedule();
    const total=source.nav.count;
    selectLine(source,lineIndex(fromEdge||source.index<0?start:source.index+direction,total));
  }
  function redisplay(){
    if(!projection||!current(projection.view))return;
    if(projection.stale||!matches(projection.opts))return schedule();
    try{
      render(projection.view,projection.opts,projection.reply);
    }catch(error){
      invalidate();
      status.textContent=String(error?.message??error);
    }
  }
  async function apply(){
    if(!current()||!criteria||!verifyInput(criteria))return;
    if(applying){pending=true;return;}
    const view=active,opts=criteria;
    const valid=()=>current(view)&&criteria===opts&&verifyInput(opts);
    applying=opts;
    try{
      const reply=await request(view,opts);
      if(!valid())return;
      render(view,opts,reply);
    }catch(error){
      if(valid())status.textContent=String(error?.message??error);
    }finally{
      applying=null;
      if(pending){pending=false;void apply();}
    }
  }
  function schedule(delay=0){
    if(!current()||composition.composing)return;
    // A late input can repeat the committed text even after its scan has
    // finished. Explicit submissions still retry a finished scan.
    if(matches(criteria)&&(delay||applying===criteria||pending))return;
    if(document.activeElement===query)revealFilter();
    active.committed=query.value;
    invalidate();
    criteria={query:query.value,options:{matchCase:matchCase.checked,regex:regex.checked,wholeWord:word.checked}};
    status.textContent='Filtering…';
    timer=setTimeout(()=>{timer=null;void apply();},delay);
  }
  async function useLines(jump=false){
    const source=projection;
    if(!source||source.busy||(jump?go.disabled:copyButton.disabled)||!validProjection(source))return;
    const {view,index}=source,selected=target;
    let verifiedSource=false;
    if(document.activeElement===go||document.activeElement===copyButton||jump&&!form.contains(document.activeElement))
      result.focus({preventScroll:true});
    const focus=document.activeElement;
    source.jumping=jump;
    source.busy=copyButton.disabled=go.disabled=true;
    try{
      const reply=await request(view,source.opts);
      if(!validProjection(source)||(jump&&!source.jumping))return;
      const verified=project(view,source.opts,reply);
      // Repeated lines or overlapping context can produce identical text
      // for different matches. Verify the source positions as well.
      const ranges=source.reply.ranges;
      if(!verified.text||verified.text!==source.text||ranges.length!==reply.ranges.length||
          ranges.some(([start,end],i)=>start!==reply.ranges[i][0]||end!==reply.ranges[i][1]))
        throw Error('The filtered output changed.');
      if(jump){
        // The user may keep browsing while the native recheck is in flight.
        if(selected!==target||document.hidden||document.hasFocus?.()===false||
            focus!==document.activeElement||!form.contains(focus))return;
        const {start,end}=source.nav.at(index),text=view.index.text;
        if((view.output.value??view.output.textContent)!==text||
            view.card.querySelector('[data-copy-region="output"]')!==view.output)
          throw Error('The original output changed.');
        close();
        openBlockHit(document,view.card,{surface:'output',start,end,text:text.slice(start,end)});
        return;
      }
      source.stale=false;
      verifiedSource=true;
      await copy(verified.text);
      if(validProjection(source))status.textContent='Copied '+verified.shown+(verified.shown===1?' line.':' lines.');
    }catch(error){
      if(validProjection(source)){
        // A clipboard failure can reuse the verified scan. A failed recheck
        // must not replace its warning with another view of stale ranges.
        source.stale=!verifiedSource;
        status.textContent=String(error?.message??error);
      }
    }finally{
      if(validProjection(source)){
        source.busy=source.jumping=false;
        copyButton.disabled=!copy||!source.text;
        go.disabled=source.stale||source.index<0;
      }
    }
  }
  function open(record,card){
    close();
    const output=card.querySelector('[data-copy-region="output"]');
    if(!output||card.hidden||!record.output.text||cardFor(record)!==card)return;
    const saved=drafts.get(card);
    query.value=saved?.query??'';
    matchCase.checked=!!saved?.matchCase;
    regex.checked=!!saved?.regex;
    word.checked=!!saved?.word;
    drop.checked=!!saved?.drop;
    numbers.checked=!!saved?.numbers;
    context.value=saved?.context??'0';
    active={record,card,owner:getOwner(),output,committed:query.value};
    card.open=true;
    card.dataset.filtering='true';
    card.insertBefore(form,output);
    output.hidden=true;
    form.hidden=false;
    query.focus({preventScroll:true});
    query.select();
    form.querySelector('label').scrollIntoView({block:'nearest'});
    schedule();
  }
  // The focused surface can change before the action or IME key comes up.
  // A modifier release can also reset WebKitGTK's repeat flag.
  const held=createHeldKeys();
  document.addEventListener?.('keydown',event=>{
    if(held.blocks(event))event.preventDefault();
  },true);
  document.addEventListener?.('keyup',held.release,true);
  win?.addEventListener?.('blur',()=>{held.clear();cancelNavigation();});
  form.addEventListener('focusout',cancelNavigation);
  form.addEventListener('keydown',event=>{
    if(!current())return;
    if(composition.composing||event.isComposing||event.keyCode===229||event.key==='Process'){
      held.holdComposition(event);
      return;
    }
    if(event.defaultPrevented||event.metaKey||event.getModifierState?.('AltGraph'))return;
    if(!event.repeat&&(event.key==='Escape'||event.key==='Enter'))held.hold(event);
    if(event.key==='Escape'||event.key==='Enter'&&event.target===dismiss&&!event.altKey&&!event.ctrlKey){
      event.preventDefault();event.stopPropagation();
      if(!event.repeat)close(true);
    }else if(event.ctrlKey&&!event.altKey&&!event.shiftKey&&event.key.toLowerCase()==='f'&&focused()){
      event.preventDefault();event.stopPropagation();
      if(!event.repeat)held.hold(event);
      cancelNavigation();
      query.focus({preventScroll:true});
      query.select();
      query.scrollIntoView({block:'nearest',inline:'nearest'});
      revealFilter();
    }else if(event.ctrlKey&&!event.altKey&&!event.shiftKey&&['Home','End'].includes(event.key)&&
        (projection?.nav||scanning())&&focused()){
      event.preventDefault();event.stopPropagation();
      step(event.key==='Home'?1:-1,true);
    }else if(event.key==='F3'&&!event.altKey&&!event.ctrlKey){
      event.preventDefault();event.stopPropagation();
      step(event.shiftKey?-1:1);
    }else if(event.key==='Enter'&&event.altKey&&!event.shiftKey&&!event.ctrlKey){
      event.preventDefault();event.stopPropagation();
      if(!event.repeat)void useLines(true);
    }else if(event.key==='Enter'&&event.target===query&&!event.altKey){
      event.preventDefault();event.stopPropagation();
      if(!event.repeat)event.ctrlKey?void useLines():schedule();
    }
  });
  form.addEventListener('submit',event=>{event.preventDefault();schedule();});
  for(const field of [matchCase,regex,word])field.addEventListener('change',()=>schedule());
  drop.addEventListener('change',()=>{queuedLine=null;redisplay();});
  for(const field of [context,numbers])field.addEventListener('change',redisplay);
  previous.addEventListener('click',()=>step(-1));
  next.addEventListener('click',()=>step(1));
  go.addEventListener('click',()=>void useLines(true));
  copyButton.addEventListener('click',()=>void useLines());
  dismiss.addEventListener('click',()=>close(true));
  return {open,close,sync,isOpen:()=>!!active,contains:target=>!!active&&form.contains(target)};
}
