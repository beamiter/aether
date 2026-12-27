import {bindFilterInput} from './filter-input.js';
import {installEvidenceReader} from './evidence-reader.js';

const bounded=(value,limit)=>typeof value==='string'&&value.length<=limit;
const cursor=value=>typeof value==='string'&&/^[1-9][0-9]{0,19}$/.test(value);
const sameScope=(left,right)=>left?.task===right?.task&&left?.incarnation===right?.incarnation&&
  left?.generation===right?.generation;
const sameAnchor=(left,right)=>left?.conversation===right?.conversation&&left?.event_id===right?.event_id&&
  left?.revision===right?.revision;
const validAnchor=value=>bounded(value?.conversation,32768)&&!!value.conversation&&
  bounded(value.event_id,512)&&!!value.event_id&&bounded(value.revision,256)&&!!value.revision;

export function installWorkspaceTools(document,{invoke,source}){
  const byId=id=>document.getElementById('tools-'+id);
  const root=document.getElementById('workspace-tools'),form=byId('search'),status=byId('status');
  const query=byId('query'),scoped=byId('scope'),archived=byId('archived'),submit=byId('submit');
  const results=byId('results'),coverage=byId('coverage'),more=byId('more'),count=byId('count');
  const evidenceSource=byId('document-source'),identity=byId('document-identity');
  let request=0,generation=0,intent=0,busy=false,page=null,selection=null;
  const scope=()=>scoped.checked?(source()?.identity??null):null;
  const input=bindFilterInput(query,controls,controls);
  const reader=installEvidenceReader(document,{
    prefix:'tools',rootId:'workspace-tools',resultsId:'results',textId:'document-text',
    composing:()=>input.composing,
    dismiss(){clearDocument();status.textContent='';},
  });

  function clearDocument(){
    reader.clear();evidenceSource.textContent=identity.textContent='';
    delete identity.dataset.conversation;
    delete identity.dataset.eventId;
    delete identity.dataset.revision;
  }

  function retire(){
    intent++;page=null;results.replaceChildren();coverage.textContent=count.textContent=status.textContent='';
    clearDocument();
  }

  function controls(){
    const active=source()?.identity,task=scoped.checked?active:null;
    const text=input.composing?selection?.text:query.value.trim();
    if(!selection||!sameScope(selection.task,task)||selection.text!==text||
       selection.archived!==archived.checked||selection.scoped!==scoped.checked){
      selection={task,text,archived:archived.checked,scoped:scoped.checked};
      retire();
      if(scoped.checked&&!task)status.textContent='Select a confirmed native task or clear the task-only filter.';
    }
    // Losing the selected task must never broaden the next search.
    const locked=busy||input.composing||(scoped.checked&&!task);
    query.disabled=archived.disabled=busy;
    scoped.disabled=busy||(!active&&!scoped.checked);
    submit.disabled=locked||!text;
    more.disabled=locked||!page?.next_before;
    for(const button of results.querySelectorAll('button'))button.disabled=locked;
  }

  function work(action){
    controls();
    if(submit.disabled)return;
    busy=true;controls();
    const selectedIntent=intent;
    return action(selectedIntent).catch(error=>{
      if(selectedIntent===intent)status.textContent=String(error?.message??error);
    }).finally(()=>{busy=false;controls();});
  }

  async function call(choice){
    const id=++request;
    if(id>0xffffffff)throw new Error('Tools request counter exhausted.');
    const receipt=await invoke('workspace_tools',{request:id,choice});
    controls();
    if(receipt?.request!==id||!receipt.value)throw new Error('Stale Tools response.');
    return receipt.value;
  }

  function acceptPage(reply,expectedScope,expectedQuery){
    const next=reply?.page;
    if(reply?.kind!=='page'||!Number.isInteger(next?.generation)||next.generation<=0||
       next.generation>0xffffffff||next.scope!==(expectedScope?.task??null)||next.query!==expectedQuery||
       !Array.isArray(next.hits)||next.hits.length>30||!(next.next_before===null||cursor(next.next_before))||
       !bounded(next.coverage,512)||!next.hits.every(hit=>validAnchor(hit?.anchor)&&
         (!expectedScope||hit.anchor.conversation===expectedScope.task)&&bounded(hit.title,8192)&&
         bounded(hit.source,128)&&bounded(hit.snippet,1024)&&typeof hit.truncated==='boolean')){
      throw new Error('Invalid Workspace evidence page.');
    }
    return next;
  }

  function display(next,offset=0){
    page={...next,offset};clearDocument();
    const current=page;
    coverage.textContent=next.coverage;
    count.textContent=next.hits.length?`Results ${offset+1}–${offset+next.hits.length}${next.next_before?' · More available':''}`:'';
    results.start=offset+1;
    results.replaceChildren(...next.hits.map(hit=>{
      const entry=document.createElement('li'),button=document.createElement('button');
      const snippet=document.createElement('p');
      button.type='button';button.textContent=`${hit.title||'Untitled conversation'} · ${hit.source}`;
      button.dataset.eventId=hit.anchor.event_id;
      button.addEventListener('click',()=>work(marker=>openHit(marker,current,hit.anchor,button)));
      snippet.textContent=hit.snippet;entry.append(button,snippet);
      return entry;
    }));
    results.scrollTop=0;
    status.textContent=next.hits.length?'':'No matching indexed records.';
  }

  async function search(marker){
    const selectedScope=scope(),text=query.value.trim();
    status.textContent='Searching Workspace evidence…';
    const reply=await call({operation:'search',query:text,scope:selectedScope,include_archived:archived.checked});
    if(marker!==intent)return;
    const next=acceptPage(reply,selectedScope,text);
    if(next.generation<=generation)throw new Error('An older evidence search was returned.');
    generation=next.generation;
    display(next);
  }

  async function older(marker){
    const current=page,selectedScope=scope();
    if(!current?.next_before)return;
    const reply=await call({operation:'more',generation:current.generation,before:current.next_before,scope:selectedScope});
    if(marker!==intent)return;
    const next=acceptPage(reply,selectedScope,current.query);
    if(next.generation!==current.generation||
       (next.next_before!==null&&BigInt(next.next_before)>=BigInt(current.next_before))){
      throw new Error('The Workspace evidence cursor did not advance.');
    }
    display(next,current.offset+current.hits.length);
  }

  async function openHit(marker,current,anchor,button){
    if(page!==current)return;
    const searchGeneration=current.generation;
    clearDocument();
    status.textContent='Opening saved evidence…';
    const reply=await call({operation:'open',generation:searchGeneration,anchor,scope:scope()});
    if(marker!==intent)return;
    const evidence=reply?.document;
    if(reply?.kind!=='document'||reply.generation!==searchGeneration||!sameAnchor(anchor,evidence?.anchor)||
       !bounded(evidence.source,128)||!bounded(evidence.text,262144)||typeof evidence.truncated!=='boolean'){
      throw new Error('Workspace returned a different evidence revision.');
    }
    evidenceSource.textContent=evidence.source;
    identity.textContent=`Record ${anchor.event_id} · Revision ${anchor.revision}`;
    identity.dataset.conversation=anchor.conversation;
    identity.dataset.eventId=anchor.event_id;
    identity.dataset.revision=anchor.revision;
    reader.show(evidence,button,button);
    status.textContent=evidence.truncated?'Showing a saved excerpt.':'Evidence opened.';
  }

  root.hidden=false;
  form.addEventListener('submit',event=>{
    event.preventDefault();controls();
    if(submit.disabled||event.isComposing)return;
    reader.beginSearch();
    retire();
    void work(search).finally(reader.endSearch);
  });
  query.addEventListener('change',controls);
  for(const field of [archived,scoped]){
    field.addEventListener('input',controls);
    field.addEventListener('change',controls);
  }
  more.addEventListener('click',()=>work(older));
  controls();
  return {controls};
}
