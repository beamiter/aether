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

export function installSelectionReplace(document,{getOwner,read,stamp,preview,copy,insert,report,restore}){
  const dialog=document.querySelector('#selection-replace');
  const get=id=>document.querySelector('#replace-'+id);
  const find=get('find'),replacement=get('value'),regex=get('regex'),matchCase=get('case'),word=get('word'),all=get('all');
  const original=get('original'),output=get('result'),status=get('status'),insertButton=get('insert'),copyButton=get('copy');
  const next=get('next'),prev=get('prev'),fields=[find,replacement,regex,matchCase,word,all];
  let active=null,delayed,revision=0,reading=false,queued=null,armed=null;
  const current=view=>active===view&&view?.owner===getOwner();
  function controls(){
    const view=active,result=view?.result;
    const editable=!!view&&!view.sending;
    for(const field of fields)field.disabled=!editable;
    prev.disabled=next.disabled=!editable||!(result?.marks.length>1);
    copyButton.disabled=!editable||!result?.count||!result.text;
    const line=result?.text??'';
    const single=!!line.trim()&&!/[\p{Cc}\u061c\u200e\u200f\u2028-\u202e\u2066-\u206f]/u.test(line)&&bytes.encode(line).length<=16*1024;
    insertButton.disabled=copyButton.disabled||!view.prompt||!single;
    insertButton.title=!view?.prompt?'Open from an empty local jsh prompt to insert.':
      !single?'Insertion needs one visible line of at most 16 KiB.':'Paste at the original prompt without pressing Enter.';
  }
  function paint(node,text,marks,side){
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
    return highlights;
  }
  function step(delta){
    const view=active;
    if(!view||!current(view)||!view.result?.count)return;
    const count=view.result.marks.length;
    const index=(view.index+delta+count)%count;
    for(const list of view.highlights){
      list[view.index]?.removeAttribute('aria-current');
      list[index].setAttribute('aria-current','true');
      list[index].scrollIntoView?.({block:'nearest',inline:'nearest'});
    }
    view.index=index;
    const total=view.result.count;
    status.textContent=(total===1?'1 replacement':total+' replacements · '+(index+1)+' / '+count+
      (count<total?' highlighted':''))+(view.result.text===view.text?' · Unchanged':'');
  }
  async function process(){
    if(reading||!queued)return;
    const {view,id,request}=queued;
    queued=null;reading=true;
    try{
      const result=await preview(request);
      if(!current(view)||revision!==id)return;
      if(!validReplacement(view.text,result))throw Error('The replacement preview could not be verified.');
      view.result=result;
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
  function change(event){
    const view=active;
    if(!view||!current(view)||view.sending)return;
    armed=null;
    const id=++revision;
    clearTimeout(delayed);queued=null;
    view.result=view.highlights=null;
    controls();
    output.textContent='';
    original.textContent=view.text;
    get('help').textContent=regex.checked?'Use $1 or a named group such as $name. Type $$ for a dollar sign.':
      'Only the selected copy changes. Terminal output stays intact.';
    status.textContent=find.value?'Updating preview…':'Enter text to find.';
    if(!find.value||event?.isComposing)return;
    const request={text:view.text,find:find.value,replacement:replacement.value,
      regex:regex.checked,matchCase:matchCase.checked,wholeWord:word.checked,all:all.checked};
    delayed=setTimeout(()=>{
      if(current(view)&&revision===id){queued={view,id,request};void process();}
    },100);
  }
  function close(){
    revision++;active=queued=armed=null;
    clearTimeout(delayed);
    find.value=replacement.value=original.textContent=output.textContent=status.textContent='';
    regex.checked=matchCase.checked=word.checked=false;
    all.checked=true;
    if(dialog.open)dialog.close();
  }
  async function open(){
    const owner=getOwner();
    if(!owner||active)return;
    const view=active={owner,prompt:null,result:null};
    try{
      // Get both receipts before moving keyboard focus away from the
      // selection. Copy stays available when there is no writable prompt.
      const [text,prompt]=await Promise.all([read(),Promise.resolve(stamp(owner)).catch(()=>null)]);
      if(!current(view))return;
      if(!text)throw Error('Select text in the terminal or history first.');
      if(!validText(text))throw Error('Select up to 256 KiB without NUL characters.');
      Object.assign(view,{text,prompt});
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
    if(!view||!current(view)||view.sending||(edit?insertButton:copyButton).disabled)return;
    const text=view.result.text;
    view.sending=true;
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
      if(current(view)){view.sending=false;controls();}
    }
  }
  for(const field of fields)field.addEventListener('input',change);
  for(const field of [find,replacement])field.addEventListener('compositionend',()=>change());
  next.addEventListener('click',()=>step(1));
  prev.addEventListener('click',()=>step(-1));
  get('close').addEventListener('click',close);
  dialog.addEventListener('cancel',event=>{event.preventDefault();close();});
  dialog.addEventListener('close',()=>{if(!dialog.open&&active)close();});
  copyButton.addEventListener('click',()=>deliver(false));
  insertButton.addEventListener('click',()=>deliver(true));
  insertButton.addEventListener('blur',()=>{armed=null;});
  const plainEnter=event=>event.key==='Enter'&&!event.isComposing&&event.keyCode!==229&&
    !event.ctrlKey&&!event.altKey&&!event.shiftKey&&!event.metaKey;
  dialog.addEventListener('keydown',event=>{
    if(!event.repeat||!plainEnter(event)||event.target!==insertButton)armed=null;
    if(event.isComposing||event.keyCode===229)return;
    if(event.key==='F3'||event.key==='Enter'&&(event.ctrlKey||event.target===find||event.target===replacement)){
      event.preventDefault();event.stopPropagation();
      if(!event.repeat){
        if(event.ctrlKey&&event.key==='Enter')void deliver(false);
        else step(event.shiftKey?-1:1);
      }
    }else if(event.key==='Enter'&&event.target===insertButton){
      // Wait until release so held Return never submits the inserted text.
      event.preventDefault();event.stopPropagation();
      if(!event.repeat&&plainEnter(event)&&!insertButton.disabled)armed={revision,code:event.code};
    }
  });
  insertButton.addEventListener('keyup',event=>{
    const press=armed;
    armed=null;
    if(press?.revision===revision&&press.code===event.code&&plainEnter(event))void deliver(true);
  });
  return {open,updateOwner(){if(active&&!current(active))close();}};
}
