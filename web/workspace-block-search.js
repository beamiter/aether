import {commandOutcome,commandExitLabel} from './command-outcome.js';
import {validateBlockHit} from './command-block-search.js';
import {commandDuration} from './command-blocks.js';

const samePane=(a,b)=>a?.session===b?.session&&a?.epoch===b?.epoch;
const samePanes=(a,b)=>a.length===b.length&&a.every((pane,i)=>samePane(pane,b[i])&&pane.label===b[i].label);
const options=['matchCase','wholeWord','regex','failed','bookmarked'];
const count=(n,max)=>Number.isInteger(n)&&n>=0&&n<=max;
const snippet=(text,max)=>typeof text==='string'&&text.length<=max&&!/[\ud800-\udfff]/u.test(text);
const inline=text=>text.replace(/[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/gu,' ');

export function workspaceResults(value,panes){
  if(!Array.isArray(value?.hits)||value.hits.length>200||!count(value.scannedPanes,panes.length)||
     !count(value.unavailableOutputs,panes.length*64)||typeof value.scanLimited!=='boolean'||typeof value.capped!=='boolean'||
     (!value.scanLimited&&!value.capped&&value.scannedPanes!==panes.length)){
    throw Error('Invalid workspace command results.');
  }
  const seen=new Set(),searched=panes.slice(0,value.scannedPanes);
  return value.hits.map(item=>{
    const hit=validateBlockHit(item);
    const pane=searched.find(row=>samePane(row,item.target));
    const id=JSON.stringify([pane?.session,hit.record.sequence]);
    if(!pane||seen.has(id)||!snippet(item.before,88)||!snippet(item.after,144)||
       item.durationMs!==null&&!commandDuration(item.durationMs)||
       item.exit!==null&&(!Number.isInteger(item.exit)||item.exit< -2147483648||item.exit>2147483647)){
      throw Error('Invalid workspace command match.');
    }
    seen.add(id);
    return {pane,hit,before:item.before,after:item.after,exit:item.exit,elapsed:commandDuration(item.durationMs)};
  });
}

// Keep an immutable list of the requested PTYs. Switching panes can rotate
// the view generation. An epoch change or a privacy change retires the result.
export function installWorkspaceBlockSearch(document,{getPanes,scan,activate,report}){
  const get=id=>document.querySelector('#workspace-block-'+id);
  const dialog=get('search'),query=get('query'),scope=get('scope'),list=get('results'),status=get('status');
  const panePicker=get('pane');
  const controls=options.map(name=>[name,get(name)]);
  const action=document.querySelector('#block-workspace');
  let generation=0,timer=null,queued=null,running=false,rows=[],index=-1,enterHeld=false;
  let composing=false;
  const element=(tag,cls,text)=>{
    const node=document.createElement(tag);
    if(cls)node.className=cls;
    if(text!==undefined)node.textContent=inline(text);
    return node;
  };
  const selected=button=>button.getAttribute('aria-pressed')==='true';
  const available=()=>getPanes().length>0;
  // Option values are positions in this dialog's roster. Follow the PTY,
  // never the title or the position, when tabs reorder or privacy changes.
  const missing=Symbol('unavailable pane');
  let choices=null,target=null;
  function targets(){
    const live=getPanes();
    if(!choices||!samePanes(choices,live)){
      choices=live;
      const option=(value,label)=>{
        const node=element('option',null,label);
        node.value=value;
        return node;
      };
      const items=[option('','All panes'),...live.map((pane,i)=>option(String(i+1),(i+1)+' · '+pane.label))];
      const index=target?live.findIndex(pane=>samePane(pane,target)):-1;
      if(target&&index<0){
        // Losing a pane must not silently widen the query to all panes.
        target=missing;
        const unavailable=option('missing','Pane unavailable');
        unavailable.disabled=true;
        items.push(unavailable);
      }
      panePicker.replaceChildren(...items);
      panePicker.value=target===missing?'missing':target?String(index+1):'';
    }
    if(!target)return live;
    return target===missing?[]:live.filter(pane=>samePane(pane,target));
  }
  function stillEligible(panes){
    if(samePanes(panes,targets()))return true;
    status.textContent=target===missing?'Pane unavailable. Choose a pane to search.':
      'The pane list changed. Refresh to search again.';
    return false;
  }
  function reset(){
    generation++;
    clearTimeout(timer);
    queued=null;
    rows=[];index=-1;
    status.textContent='';
    list.replaceChildren();
    list.setAttribute('aria-busy','false');
    query.removeAttribute('aria-activedescendant');
  }
  function revealSelection(){
    const row=rows[index];
    if(!dialog.open||!row)return;
    // Narrow layouts wrap the context. In a short window the whole command
    // may not fit, so keep the matched text itself in view.
    const target=row.node.offsetHeight>list.clientHeight?row.match:row.node;
    target.scrollIntoView({block:'nearest'});
  }
  const Observe=document.defaultView?.ResizeObserver;
  if(Observe)new Observe(revealSelection).observe(list);
  function choose(next){
    if(!rows.length)return;
    rows[index]?.node.setAttribute('aria-selected','false');
    index=(next+rows.length)%rows.length;
    const {node}=rows[index];
    node.setAttribute('aria-selected','true');
    query.setAttribute('aria-activedescendant',node.id);
    revealSelection();
  }
  function jump(row){
    if(!dialog.open||!rows.includes(row))return;
    if(!getPanes().some(pane=>samePane(pane,row.pane))){schedule();return;}
    reset();
    dialog.close();
    const token=generation;
    const current=()=>token===generation&&!dialog.open&&getPanes().some(pane=>samePane(pane,row.pane));
    void Promise.resolve().then(()=>activate(row.pane,row.hit,current)).catch(error=>{
      if(token===generation)report(String(error?.message??error));
    });
  }
  function build(row,i){
    const {pane,hit,exit,elapsed}=row;
    const node=element('li');
    node.id='workspace-match-'+i;
    node.setAttribute('role','option');
    node.setAttribute('aria-selected','false');
    const outcome=exit===null?'':commandExitLabel(exit);
    node.dataset.outcome=commandOutcome(exit);
    const head=element('div','workspace-match-head');
    head.append(element('bdi','workspace-match-pane',pane.label),
      element('span',null,(hit.bookmarked?'★ ':'')+'#'+hit.record.sequence),
      element('span',null,hit.surface==='command'?'Command':'Output'),
      element('span','workspace-match-outcome',[outcome,elapsed].filter(Boolean).join(' · ')));
    node.append(head);
    if(hit.surface==='output')node.append(element('code','workspace-match-command',hit.label));
    const line=element('code','workspace-match-preview'),before=element('span');
    // Clip the prefix from the left without reversing punctuation in paths
    // or letting an RTL run change the position of the highlighted text.
    before.append(query.value?element('bdi',null,row.before):inline(row.before));
    const match=[...hit.text.slice(0,242)];
    row.match=element(query.value?'mark':'span',null,match.slice(0,120).join('')+(match.length>120?'…':''));
    line.append(before,row.match,element('span',null,row.after));
    node.append(line);
    row.node=node;
    node.addEventListener('click',()=>jump(row));
    return node;
  }
  async function drain(){
    if(running||!queued)return;
    const {token,panes,term,settings}=queued;
    queued=null;running=true;
    const current=()=>dialog.open&&token===generation;
    try{
      // A debounced query may have waited behind a previous native search.
      if(!current()||!stillEligible(panes))return;
      const results=await scan(panes.map(({session,epoch})=>({session,epoch})),term,settings);
      if(!current()||!stillEligible(panes))return;
      rows=workspaceResults(results,panes);
      list.replaceChildren(...rows.map(build));
      choose(0);
      const n=results.scannedPanes;
      const found=rows.length?rows.length+(rows.length===1?' command':' commands'):'No matching commands';
      status.textContent=found+(n===1?' in 1 pane.':' across '+n+' panes.')+
        (results.capped?' Result limit reached. Narrow the search.':'')+
        (results.scanLimited?' Scan limit reached. Some records were skipped.':'')+
        (results.unavailableOutputs?' Unavailable outputs · '+results.unavailableOutputs:'');
    }catch(error){
      if(current()&&stillEligible(panes))status.textContent=String(error?.message??error);
    }finally{
      running=false;
      if(current())list.setAttribute('aria-busy','false');
      void drain();
    }
  }
  function schedule(delay=0){
    reset();
    if(!dialog.open)return;
    const panes=targets();
    if(!panes.length){
      status.textContent=target===missing?'Pane unavailable. Choose a pane to search.':'No eligible local jsh panes.';
      return;
    }
    if(composing)return;
    const term=query.value;
    if(new TextEncoder().encode(term).length>8192||/[\x00-\x1f\x7f-\x9f]/u.test(term)){
      status.textContent='Enter up to 8 KiB of text without control characters.';return;
    }
    const settings=Object.fromEntries(controls.map(([name,control])=>[name,selected(control)]));
    settings.scope=scope.value;
    status.textContent='Searching local panes…';
    list.setAttribute('aria-busy','true');
    const token=generation;
    const begin=()=>{
      if(token!==generation||!dialog.open)return;
      queued={token,panes,term,settings};void drain();
    };
    if(delay)timer=setTimeout(begin,delay);else begin();
  }
  function open(term=''){
    if(dialog.open)return;
    choices=target=null;
    composing=false;
    query.value=term;
    scope.value='all';
    for(const [,button] of controls)button.setAttribute('aria-pressed','false');
    dialog.showModal();
    query.focus();
    schedule();
  }
  action.addEventListener('click',()=>open());
  // A refresh, option change or pane event may race a multi-key preedit.
  // Invalidate immediately and let compositionend schedule the committed text.
  function beginComposition(){
    if(composing||!dialog.open)return;
    composing=true;
    reset();
  }
  query.addEventListener('compositionstart',beginComposition);
  query.addEventListener('input',event=>{if(event.isComposing)beginComposition();else schedule(120);});
  query.addEventListener('compositionend',()=>{
    if(!composing)return;
    composing=false;
    schedule(120);
  });
  scope.addEventListener('change',()=>schedule());
  panePicker.addEventListener('change',()=>{
    if(!dialog.open)return;
    const pane=choices[Number(panePicker.value)-1];
    if(target===missing)choices=null;
    target=panePicker.value===''?null:pane?{session:pane.session,epoch:pane.epoch}:missing;
    schedule();
  });
  get('refresh').addEventListener('click',()=>{query.focus();schedule();});
  for(const [,button] of controls)button.addEventListener('click',()=>{
    button.setAttribute('aria-pressed',String(!selected(button)));
    query.focus();schedule();
  });
  get('close').addEventListener('click',()=>dialog.close());
  dialog.addEventListener('close',()=>{
    if(dialog.open)return;
    composing=false;
    choices=target=null;
    panePicker.replaceChildren();
    query.value='';
    if(rows.length||queued||list.getAttribute('aria-busy')==='true')reset();
    status.textContent='';
  });
  document.addEventListener('aether-tab-privacy-changed',()=>{if(dialog.open)schedule();});
  dialog.addEventListener('keydown',event=>{
    if(event.defaultPrevented||composing||event.isComposing||event.keyCode===229||event.altKey||event.metaKey||event.ctrlKey)return;
    if(event.key==='Escape'){event.preventDefault();dialog.close();return;}
    if(event.key==='F5'){event.preventDefault();if(!event.repeat)schedule();return;}
    if(event.target!==query)return;
    const delta={ArrowDown:1,ArrowUp:-1,PageDown:8,PageUp:-8}[event.key];
    if(delta){
      event.preventDefault();
      choose(Math.abs(delta)>1?Math.max(0,Math.min(rows.length-1,index+delta)):index+delta);
    }else if(event.key==='Enter'){
      event.preventDefault();
      if(!event.repeat&&rows[index]){enterHeld=true;jump(rows[index]);}
    }
  });
  // An activation can focus an editable shell before the physical keyup.
  document.addEventListener('keydown',event=>{
    if(enterHeld&&event.key==='Enter'&&event.repeat)event.preventDefault();
  },true);
  document.addEventListener('keyup',event=>{if(event.key==='Enter')enterHeld=false;},true);
  document.defaultView?.addEventListener('blur',()=>{enterHeld=false;});
  return {open,available};
}
