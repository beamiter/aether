import {needsHorizontalScroll} from './file-preview-source.js';
import {bindFilterInput} from './filter-input.js';
import {holdReviewKey} from './shortcut-settings.js';
import {revealTextRange} from './preformatted-text.js';

// A frozen text transformation. Only an explicit Copy or Insert can deliver
// the result. Losing the original attachment clears every field and preview.
const bytes=new TextEncoder();
const limit=256*1024;
const validText=text=>typeof text==='string'&&!text.includes('\0')&&text.length<=limit&&bytes.encode(text).length<=limit;
const boundary=(text,i)=>Number.isInteger(i)&&i>=0&&i<=text.length&&!(i>0&&i<text.length&&
  /[\uD800-\uDBFF]/.test(text[i-1])&&/[\uDC00-\uDFFF]/.test(text[i]));

export function validReplacement(source,result){
  if(!validText(result?.text)||!Number.isSafeInteger(result.count)||result.count<0||
    result.count>source.length+1||!Array.isArray(result.marks)||result.marks.length!==Math.min(200,result.count))return false;
  let before=0,after=0;
  for(const mark of result.marks){
    if(!Array.isArray(mark)||mark.length!==4)return false;
    const [a,b,c,d]=mark;
    if(a<before||b<a||c<after||d<c||!boundary(source,a)||!boundary(source,b)||
      !boundary(result.text,c)||!boundary(result.text,d)||source.slice(before,a)!==result.text.slice(after,c))return false;
    before=b;after=d;
  }
  return result.count>result.marks.length||source.slice(before)===result.text.slice(after);
}

// The native preview has already expanded all captures. Splice back just
// the original spans, always using the two immutable sets of UTF-16 offsets.
function reviewedText(source,result,skipped){
  if(!skipped.size)return result.text;
  const parts=[];
  let from=0;
  result.marks.forEach(([a,b,c,d],index)=>{
    if(!skipped.has(index))return;
    parts.push(result.text.slice(from,c),source.slice(a,b));
    from=d;
  });
  parts.push(result.text.slice(from));
  return parts.join('');
}

export function installSelectionReplace(document,{getOwner,read,stamp,preview,copy,insert,report,restore,holdKey}){
  const dialog=document.querySelector('#selection-replace');
  const get=id=>document.querySelector('#replace-'+id);
  const find=get('find'),replacement=get('value'),regex=get('regex'),matchCase=get('case'),word=get('word'),all=get('all');
  const original=get('original'),output=get('result'),status=get('status'),insertButton=get('insert'),copyButton=get('copy');
  const next=get('next'),prev=get('prev'),fields=[find,replacement,regex,matchCase,word,all];
  const skip=get('skip'),reset=get('reset');
  let active=null,delayed,revision=0,reading=false,queued=null,armed=null;
  const current=view=>active===view&&view?.owner===getOwner();
  function controls(){
    const view=active,result=view?.result;
    const editable=!!view&&!view.sending;
    for(const field of fields)field.disabled=!editable;
    prev.disabled=next.disabled=!editable||!(result?.marks.length>1);
    // Beyond the highlight limit there is no verified range for every edit.
    skip.disabled=!editable||!result?.count||result.count!==result.marks.length;
    reset.disabled=!editable||!view?.skipped.size;
    if(!result)skip.textContent='Skip change';
    const line=view?.reviewed??'';
    copyButton.disabled=!editable||!result?.count||result.count===view.skipped.size||!line;
    const single=!!line.trim()&&!/[\p{Cc}\u061c\u200e\u200f\u2028-\u202e\u2066-\u206f]/u.test(line)&&bytes.encode(line).length<=16*1024;
    insertButton.disabled=copyButton.disabled||!view.prompt||!single;
    insertButton.title=!view?.prompt?'Open from an empty local jsh prompt to insert.':
      !single?'Insertion needs one visible line of at most 16 KiB.':'Paste at the original prompt without pressing Enter.';
  }
  function paint(node,text,marks,side){
    node.toggleAttribute?.('data-long-line',needsHorizontalScroll(text));
    const children=[],highlights=[];
    let from=0;
    for(const pair of marks){
      const start=pair[side],end=pair[side+1],part=document.createElement('mark');
      part.textContent=text.slice(start,end);
      children.push(text.slice(from,start),part);
      highlights.push(part);
      from=end;
    }
    node.replaceChildren(...children,text.slice(from));
    node.scrollTop=node.scrollLeft=0;
    return highlights;
  }
  function revealCurrent(){
    if(!active?.highlights||!current(active)||!dialog.open)return;
    const {highlights,index}=active;
    revealTextRange(original,highlights[0][index]);
    revealTextRange(output,highlights[1][index]);
  }
  function step(delta){
    const view=active;
    if(!view||!current(view)||!view.result?.count||view.sending)return;
    const count=view.result.marks.length;
    const index=(view.index+delta+count)%count;
    for(const list of view.highlights){
      list[view.index]?.removeAttribute('aria-current');
      list[index].setAttribute('aria-current','true');
    }
    view.index=index;
    const total=view.result.count,included=total-view.skipped.size;
    skip.textContent=view.skipped.has(index)?'Include change':'Skip change';
    status.textContent=(included===1?'1 replacement':included+' replacements')+
      (view.skipped.size?' · '+view.skipped.size+' skipped':'')+
      (total>1?' · '+(index+1)+' / '+count:'')+
      (count<total?' highlighted · Narrow to 200 matches to skip changes.':'')+
      (view.reviewed===view.text?' · Unchanged':'');
    revealCurrent();
  }
  function review(includeAll=false){
    const view=active;
    if(!view||!current(view)||!dialog.open||view.sending||!view.result||(includeAll?reset:skip).disabled)return;
    armed=null;
    const {result,index}=view,skipped=new Set(view.skipped);
    if(includeAll)skipped.clear();
    else if(skipped.has(index))skipped.delete(index);
    else skipped.add(index);
    const text=reviewedText(view.text,result,skipped);
    // A mix of deletions and expansions can exceed both originals.
    if(!validText(text)){
      status.textContent='That change would exceed 256 KiB. The preview is unchanged.';
      return;
    }
    revision++;
    for(const i of includeAll?view.skipped:[index]){
      const [a,b,c,d]=result.marks[i],omit=skipped.has(i);
      for(const list of view.highlights)list[i].toggleAttribute('data-skipped',omit);
      view.highlights[1][i].textContent=omit?view.text.slice(a,b):result.text.slice(c,d);
    }
    output.toggleAttribute?.('data-long-line',needsHorizontalScroll(text));
    view.skipped=skipped;view.reviewed=text;
    const focused=document.activeElement;
    controls();step(0);
    if((focused===reset||focused===copyButton||focused===insertButton)&&focused.disabled)skip.focus({preventScroll:true});
  }
  async function process(){
    if(reading||!queued)return;
    const {view,id,request}=queued;
    queued=null;reading=true;
    try{
      const result=await preview(request);
      if(!current(view)||revision!==id)return;
      if(!validReplacement(view.text,result))throw Error('The replacement preview could not be verified.');
      view.result=result;view.reviewed=result.text;
      view.index=-1;
      view.highlights=[paint(original,view.text,result.marks,0),paint(output,result.text,result.marks,2)];
      if(result.count)step(1);
      else status.textContent='No matches in this selection.';
    }catch(error){
      if(current(view)&&revision===id)status.textContent=String(error?.message??error);
    }finally{
      reading=false;
      if(current(view))controls();
      if(queued)void process();
    }
  }
  function change(){
    const view=active;
    if(!view||!current(view)||view.sending)return;
    armed=null;
    const id=++revision;
    clearTimeout(delayed);queued=null;
    if(view.highlights){
      original.textContent=view.text;
      output.textContent='';
    }
    view.result=view.highlights=view.reviewed=null;
    view.skipped.clear();
    controls();
    get('help').textContent=regex.checked?'Use $1 or a named group such as $name. Type $$ for a dollar sign.':
      'Only the selected copy changes. Terminal output stays intact.';
    if(composing()){status.textContent='';return;}
    status.textContent=find.value?'Updating preview…':'Enter text to find.';
    if(!find.value)return;
    const request={text:view.text,find:find.value,replacement:replacement.value,
      regex:regex.checked,matchCase:matchCase.checked,wholeWord:word.checked,all:all.checked};
    delayed=setTimeout(()=>{
      if(current(view)&&revision===id){queued={view,id,request};void process();}
    },100);
  }
  function close(){
    revision++;active=queued=armed=null;
    for(const input of inputs)input.reset();
    clearTimeout(delayed);
    find.value=replacement.value=original.textContent=output.textContent=status.textContent='';
    regex.checked=matchCase.checked=word.checked=false;
    all.checked=true;
    controls();
    if(dialog.open)dialog.close();
  }
  async function open(){
    const owner=getOwner();
    if(!owner||active)return;
    const view=active={owner,prompt:null,result:null,skipped:new Set()};
    try{
      // Get both receipts before moving keyboard focus away from the
      // selection. Copy stays available when there is no writable prompt.
      const [text,prompt]=await Promise.all([read(),Promise.resolve(stamp(owner)).catch(()=>null)]);
      if(!current(view))return;
      if(!text)throw Error('Select text in the terminal or history first.');
      if(!validText(text))throw Error('Select up to 256 KiB without NUL characters.');
      Object.assign(view,{text,prompt});
      original.toggleAttribute?.('data-long-line',needsHorizontalScroll(text));
      original.textContent=text;
      original.scrollTop=original.scrollLeft=0;
      change();
      dialog.showModal();
      find.focus();
    }catch(error){
      if(current(view)){close();report(String(error?.message??error));}
    }finally{
      if(active===view&&!current(view))close();
    }
  }
  async function deliver(edit){
    armed=null;
    const view=active;
    if(!view||!current(view)||!dialog.open||view.sending||composing()||!view.result||(edit?insertButton:copyButton).disabled)return;
    const text=view.reviewed;
    // Keep keyboard shortcuts inside the dialog while the host is busy.
    // A disabled field would otherwise leave focus on the document body.
    const focused=document.activeElement;
    const restoreFocus=fields.includes(focused)||[prev,next,skip,reset,copyButton,insertButton].includes(focused);
    view.sending=true;
    if(restoreFocus)status.focus({preventScroll:true});
    controls();
    try{
      if(edit)await insert(view.owner,view.prompt,text,()=>current(view)&&dialog.open);
      else await copy(text);
      if(!current(view))return;
      if(!edit){status.textContent='Result copied.';return;}
      close();
      report('Result inserted for editing. Press Enter at the prompt when ready.');
      restore();
    }catch(error){
      if(!current(view))return;
      if(edit)view.prompt=null;
      status.textContent=String(error?.message??error);
    }finally{
      if(current(view)){
        view.sending=false;controls();
        if(restoreFocus&&dialog.open&&document.activeElement===status)
          (focused.disabled?copyButton:focused).focus({preventScroll:true});
      }
    }
  }
  const inputs=[find,replacement].map(field=>bindFilterInput(field,change,change));
  const composing=()=>inputs.some(input=>input.composing);
  for(const field of [regex,matchCase,word,all])field.addEventListener('input',change);
  skip.addEventListener('click',()=>review());
  reset.addEventListener('click',()=>review(true));
  if(document.defaultView?.ResizeObserver){
    const observer=new document.defaultView.ResizeObserver(revealCurrent);
    observer.observe(original);observer.observe(output);
  }
  next.addEventListener('click',()=>step(1));
  prev.addEventListener('click',()=>step(-1));
  get('close').addEventListener('click',close);
  dialog.addEventListener('cancel',event=>{event.preventDefault();close();});
  dialog.addEventListener('close',()=>{if(!dialog.open&&active)close();});
  const plainActivation=event=>(event.key==='Enter'||event.key===' ')&&!event.isComposing&&event.keyCode!==229&&
    !event.ctrlKey&&!event.altKey&&!event.shiftKey&&!event.metaKey;
  for(const button of [copyButton,insertButton]){
    let pressed=null;
    button.addEventListener('pointerdown',()=>{pressed=revision;});
    button.addEventListener('pointercancel',()=>{pressed=null;});
    button.addEventListener('click',event=>{
      const stale=event?.detail>0&&pressed!==null&&pressed!==revision;
      pressed=null;
      if(!stale)return deliver(button===insertButton);
    });
    button.addEventListener('blur',()=>{armed=null;});
    button.addEventListener('keyup',event=>{
      const press=armed;
      armed=null;
      if(press?.revision===revision&&press.button===button&&press.code===event.code&&
          press.key===event.key&&plainActivation(event))void deliver(button===insertButton);
    });
  }
  dialog.addEventListener('keydown',event=>{
    const button=event.target;
    const activation=(button===insertButton||button===copyButton)&&(event.key==='Enter'||event.key===' ');
    if(!event.repeat||!activation||!plainActivation(event))armed=null;
    if(event.defaultPrevented||event.isComposing||event.keyCode===229||composing()){
      if(activation||event.key==='Escape'&&composing())event.preventDefault();
      return;
    }
    if(event.key==='Escape'||event.key==='Enter'&&button===get('close')&&!event.ctrlKey)
      holdReviewKey(event,holdKey);
    // The approved text can change between press and release. A held
    // Return must also never reach the prompt after insertion.
    if(activation&&!(event.ctrlKey&&event.key==='Enter'&&!event.metaKey&&!event.altKey)){
      event.preventDefault();event.stopPropagation();
      if(!event.repeat&&plainActivation(event)&&!button.disabled)armed={revision,button,key:event.key,code:event.code};
      return;
    }
    if(event.altKey&&!event.ctrlKey&&!event.metaKey&&!event.shiftKey&&event.key.toLowerCase()==='s'){
      event.preventDefault();event.stopPropagation();
      if(!event.repeat)review();
      return;
    }
    if(event.metaKey||event.altKey)return;
    if(event.repeat&&event.key==='Enter'&&(event.target===skip||event.target===reset)){
      event.preventDefault();return;
    }
    if(event.key==='F3'||event.key==='Enter'&&(event.ctrlKey||event.target===find||event.target===replacement)){
      event.preventDefault();event.stopPropagation();
      if(!event.repeat){
        if(event.ctrlKey&&event.key==='Enter')void deliver(false);
        else step(event.shiftKey?-1:1);
      }
    }
  });
  return {open,updateOwner(){if(active&&!current(active))close();}};
}
