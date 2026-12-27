import {MAX_OUTPUT_BYTES} from './command-block-limits.js';
import {outputLineOffsets} from './command-output-lines.js';
import {bindFilterInput} from './filter-input.js';

function indexOutput(text){
  if(typeof text!=='string'||text.length>MAX_OUTPUT_BYTES)throw Error('Invalid output filter.');
  return {text,offsets:outputLineOffsets(text)};
}

// A filtered projection never becomes a new command capture. Keep line endings
// from the original output, including a final line without a trailing LF.
export function projectLines(text,ranges,drop=false,context=0){
  return projectIndexed(indexOutput(text),ranges,drop,context);
}

function projectIndexed({text,offsets},ranges,drop,context,numbers=false){
  if(!Array.isArray(ranges)||!Number.isInteger(context)||context<0||context>10)throw Error('Invalid output filter.');
  const total=offsets.length-1,parts=[];
  const labels=[],batch=[],width=numbers?String(total).length:0;
  let cursor=0;
  let end=-1,matched=0,shown=0,from=0,to=0;
  // Merge expanded ranges before slicing. A dense log needs just one slice
  // even when retaining every blank line with ten lines of context.
  function flush(){
    if(to<=from)return;
    parts.push(text.slice(offsets[from],offsets[to]));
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
  return value;
}

export function installOutputFilter(document,{panel,getOwner,cardFor,scan,copy,returnToTerminal}){
  const get=id=>document.querySelector('#block-lines-'+id);
  const form=get('form'),query=get('query'),status=get('status'),result=get('result');
  const matchCase=get('case'),regex=get('regex'),word=get('word'),drop=get('drop'),context=get('context');
  const numbers=get('numbers'),copyButton=get('copy'),dismiss=get('close');
  const drafts=new WeakMap();
  let active=null,criteria=null,applying=null,pending=false,timer=null,projection=null;
  const composition=bindFilterInput(query,()=>schedule(85),invalidate);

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
  function invalidate(){
    criteria=null;
    clearTimeout(timer);
    pending=false;
    projection=null;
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
  function project(view,opts,reply,numbered=false){
    if(reply?.record?.sequence!==view.record.sequence||reply.record.revision!==view.record.revision||
        view.index&&view.index.text!==view.record.output.text)
      throw Error('The retained command changed. Reopen its filter.');
    view.index??=indexOutput(view.record.output.text);
    return projectIndexed(view.index,reply.ranges,opts.drop,opts.context,numbered);
  }
  // These controls change only the projection. Read them after the native
  // scan finishes so changes during a scan never issue another request.
  function render(view,scanOptions,reply){
    const opts={...scanOptions,drop:drop.checked&&!!scanOptions.query,context:Number(context.value),numbers:numbers.checked};
    const value=project(view,opts,reply,opts.numbers);
    projection={view,opts,reply,text:value.text};
    result.textContent=value.numbered??value.text;
    result.hidden=!value.shown;
    status.textContent=value.shown+' of '+value.total+' lines'+(opts.query?' · '+value.matched+' matched':'');
    copyButton.disabled=!copy||!value.text;
    // Replacing a long output near the bottom can leave all matching
    // lines below the prompt. Scroll this list only, and keep the query
    // controls visible even when the remaining text is taller than it.
    const list=form.closest?.('#command-block-list');
    if(list&&form.contains(document.activeElement)){
      const bounds=list.getBoundingClientRect(),box=form.getBoundingClientRect();
      const maxTop=box.top-bounds.top-6;
      if(maxTop<0)list.scrollTop+=maxTop;
      else if(box.bottom>bounds.bottom)list.scrollTop+=Math.min(maxTop,box.bottom-bounds.bottom+6);
    }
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
    active.committed=query.value;
    invalidate();
    criteria={query:query.value,options:{matchCase:matchCase.checked,regex:regex.checked,wholeWord:word.checked}};
    status.textContent='Filtering…';
    timer=setTimeout(()=>void apply(),delay);
  }
  async function copyLines(){
    const source=projection;
    if(copyButton.disabled||!copy||!source)return;
    const {opts}=source;
    function valid(){
      if(projection!==source||!current(source.view)||!verifyInput(opts))return false;
      if(opts.drop===(drop.checked&&!!opts.query)&&opts.context===Number(context.value)&&opts.numbers===numbers.checked)return true;
      redisplay();
      return false;
    }
    if(!valid())return;
    let verifiedSource=false;
    copyButton.disabled=true;
    try{
      const reply=await request(source.view,source.opts);
      if(!valid())return;
      const verified=project(source.view,source.opts,reply);
      // Repeated lines or overlapping context can produce identical text
      // for different matches. Verify the source positions as well.
      const ranges=source.reply.ranges;
      if(!verified.text||verified.text!==source.text||ranges.length!==reply.ranges.length||
          ranges.some(([start,end],i)=>start!==reply.ranges[i][0]||end!==reply.ranges[i][1]))
        throw Error('The filtered output changed.');
      verifiedSource=true;
      await copy(verified.text);
      if(valid())status.textContent='Copied '+verified.shown+(verified.shown===1?' line.':' lines.');
    }catch(error){
      if(valid()){
        // A clipboard failure can reuse the verified scan. A failed recheck
        // must not replace its warning with another view of stale ranges.
        source.stale=!verifiedSource;
        status.textContent=String(error?.message??error);
      }
    }finally{if(valid())copyButton.disabled=false;}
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
  form.addEventListener('keydown',event=>{
    if(event.defaultPrevented||composition.composing||event.isComposing||event.keyCode===229)return;
    if(event.key==='Escape'){
      event.preventDefault();event.stopPropagation();
      if(!event.repeat)close(true);
    }else if(event.key==='Enter'&&event.target===query){
      event.preventDefault();event.stopPropagation();
      if(!event.repeat)event.ctrlKey?void copyLines():schedule();
    }
  });
  form.addEventListener('submit',event=>{event.preventDefault();schedule();});
  for(const field of [matchCase,regex,word])field.addEventListener('change',()=>schedule());
  for(const field of [drop,context,numbers])field.addEventListener('change',redisplay);
  copyButton.addEventListener('click',()=>void copyLines());
  dismiss.addEventListener('click',()=>close(true));
  return {open,close,sync,isOpen:()=>!!active,contains:target=>!!active&&form.contains(target)};
}
