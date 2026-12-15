import {MAX_OUTPUT_BYTES} from './command-block-limits.js';

// A filtered projection never becomes a new command capture. Keep line endings
// from the original output, including a final line without a trailing LF.
export function projectLines(text,ranges,drop=false,context=0){
  if(typeof text!=='string'||text.length>MAX_OUTPUT_BYTES||!Array.isArray(ranges)||
     !Number.isInteger(context)||context<0||context>10)throw Error('Invalid output filter.');
  const lines=text.match(/[^\n]*\n|[^\n]+$/g)??[];
  const hits=new Uint8Array(lines.length);
  let end=-1,matched=0;
  for(const range of ranges){
    if(!Array.isArray(range)||range.length!==2||range.some(n=>!Number.isInteger(n))||
        range[0]<=end||range[0]<0||range[1]<=range[0]||range[1]>lines.length)
      throw Error('Invalid line range in filtered output.');
    hits.fill(1,range[0],range[1]);
    matched+=range[1]-range[0];
    end=range[1];
  }
  const visible=new Uint8Array(lines.length);
  for(let i=0;i<lines.length;i++){
    if(Boolean(hits[i])!==drop)visible.fill(1,Math.max(0,i-context),i+context+1);
  }
  const kept=lines.filter((_,i)=>visible[i]);
  return {text:kept.join(''),matched,total:lines.length,shown:kept.length};
}

export function installOutputFilter(document,{panel,getOwner,cardFor,scan,copy,returnToTerminal}){
  const get=id=>document.querySelector('#block-lines-'+id);
  const form=get('form'),query=get('query'),status=get('status'),result=get('result');
  const matchCase=get('case'),regex=get('regex'),word=get('word'),drop=get('drop'),context=get('context');
  const copyButton=get('copy'),dismiss=get('close');
  const drafts=new WeakMap();
  let active=null,version=0,applying=false,pending=false,timer=null,projection=null;

  function current(view=active){
    return !!view&&active===view&&getOwner()===view.owner&&cardFor(view.record)===view.card&&
      view.card.open&&!view.card.hidden&&view.card.isConnected;
  }
  function invalidate(){
    ++version;
    clearTimeout(timer);
    pending=false;
    projection=null;
    copyButton.disabled=true;
    result.textContent='';
    result.hidden=true;
    status.textContent='';
  }
  function close(focus=false){
    if(!active)return;
    const {card,output}=active;
    drafts.set(card,{query:query.value,matchCase:matchCase.checked,regex:regex.checked,
      word:word.checked,drop:drop.checked,context:context.value});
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
    return scan(view.owner,{sequence,revision},opts.query,opts.options).then(reply=>{
      if(reply?.record?.sequence!==sequence||reply.record.revision!==revision)
        throw Error('The retained command changed. Reopen its filter.');
      return projectLines(view.record.output.text,reply.ranges,opts.drop,opts.context);
    });
  }
  async function apply(){
    if(!current())return;
    if(applying){pending=true;return;}
    applying=true;
    const view=active,token=version;
    const opts={query:query.value,options:{matchCase:matchCase.checked,regex:regex.checked,wholeWord:word.checked},
      drop:drop.checked&&!!query.value,context:Number(context.value)};
    try{
      const value=await request(view,opts);
      if(!current(view)||version!==token)return;
      projection={view,opts,value};
      result.textContent=value.text;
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
    }catch(error){
      if(current(view)&&version===token)status.textContent=String(error?.message??error);
    }finally{
      applying=false;
      if(pending){pending=false;void apply();}
    }
  }
  function schedule(delay=0){
    if(!current())return;
    invalidate();
    status.textContent='Filtering…';
    timer=setTimeout(()=>void apply(),delay);
  }
  async function copyLines(){
    const source=projection;
    if(copyButton.disabled||!copy||!source||!current(source.view))return;
    const valid=()=>projection===source&&current(source.view);
    copyButton.disabled=true;
    try{
      const verified=await request(source.view,source.opts);
      if(!valid())return;
      if(!verified.text||verified.text!==source.value.text)throw Error('The filtered output changed.');
      await copy(verified.text);
      if(valid())status.textContent='Copied '+verified.shown+(verified.shown===1?' line.':' lines.');
    }catch(error){
      if(valid())status.textContent=String(error?.message??error);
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
    context.value=saved?.context??'0';
    active={record,card,owner:getOwner(),output};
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
    if(event.defaultPrevented||event.isComposing||event.keyCode===229)return;
    if(event.key==='Escape'){
      event.preventDefault();event.stopPropagation();
      if(!event.repeat)close(true);
    }else if(event.key==='Enter'&&event.target===query){
      event.preventDefault();event.stopPropagation();
      if(!event.repeat)event.ctrlKey?void copyLines():schedule();
    }
  });
  form.addEventListener('submit',event=>{event.preventDefault();schedule();});
  query.addEventListener('input',event=>{if(!event.isComposing)schedule(85);else invalidate();});
  query.addEventListener('compositionend',()=>schedule(85));
  for(const field of [matchCase,regex,word,drop,context])field.addEventListener('change',()=>schedule());
  copyButton.addEventListener('click',()=>void copyLines());
  dismiss.addEventListener('click',()=>close(true));
  return {open,close,sync,isOpen:()=>!!active,contains:target=>!!active&&form.contains(target)};
}
