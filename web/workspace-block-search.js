import {commandOutcome,commandExitLabel} from './command-outcome.js';
import {validateBlockHit} from './command-block-search.js';
import {commandDuration} from './command-blocks.js';
import {bindFilterInput} from './filter-input.js';
import {pageIndex} from './list-page.js';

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
  const paneNav=get('pane-navigation'),panePosition=get('pane-position');
  const previousPane=get('pane-previous'),nextPane=get('pane-next');
  const controls=options.map(name=>[name,get(name)]);
  const action=document.querySelector('#block-workspace');
  let generation=0,timer=null,queued=null,running=false,rows=[],index=-1,enterHeld=false;
  let request=null,firstRows=[];
  const input=bindFilterInput(query,()=>{
    if(!request||!matchesFields(request))schedule(120);
  },reset);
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
  function matchesFields({term,settings}){
    return query.value===term&&scope.value===settings.scope&&
      controls.every(([name,button])=>selected(button)===settings[name])&&
      (target?samePane(choices[Number(panePicker.value)-1],target):panePicker.value==='');
  }
  function valid(job){
    if(!dialog.open||!job||request!==job)return false;
    // Native input and select controls can change just before their event
    // fires. Do not publish, navigate or open results for the previous value.
    if(!samePanes(job.panes,targets())){
      reset();
      status.textContent=target===missing?'Pane unavailable. Choose a pane to search.':
        'The pane list changed. Refresh to search again.';
      return false;
    }
    if(matchesFields(job))return true;
    reset();
    return false;
  }
  function reset(){
    generation++;
    clearTimeout(timer);
    request=queued=null;
    rows=[];index=-1;firstRows=[];
    paneNav.hidden=true;
    previousPane.disabled=nextPane.disabled=true;
    panePosition.textContent='';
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
    const {node,group}=rows[index];
    node.setAttribute('aria-selected','true');
    query.setAttribute('aria-activedescendant',node.id);
    if(firstRows.length>1)panePosition.textContent=(group+1)+' / '+firstRows.length;
    revealSelection();
  }
  function stepPane(step){
    if(firstRows.length<2||!valid(request))return;
    const group=(rows[index].group+step+firstRows.length)%firstRows.length;
    query.focus({preventScroll:true});
    choose(firstRows[group]);
  }
  function jump(row){
    if(!rows.includes(row)||!valid(request))return;
    reset();
    dialog.close();
    const token=generation;
    const current=()=>token===generation&&!dialog.open&&getPanes().some(pane=>samePane(pane,row.pane));
    void Promise.resolve().then(()=>current()&&activate(row.pane,row.hit,current)).catch(error=>{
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
    const job=queued,{panes,term,settings}=job;
    queued=null;running=true;
    try{
      // A debounced query may have waited behind a previous native search.
      if(!valid(job))return;
      const results=await scan(panes.map(({session,epoch})=>({session,epoch})),term,settings);
      if(!valid(job))return;
      rows=workspaceResults(results,panes);
      // Each result points to its requested pane object. Identical titles
      // remain distinct, and panes with no returned hits take no slot.
      const groups=new Map();
      rows.forEach((row,i)=>{
        if(!groups.has(row.pane)){
          groups.set(row.pane,firstRows.length);
          firstRows.push(i);
        }
        row.group=groups.get(row.pane);
      });
      paneNav.hidden=previousPane.disabled=nextPane.disabled=firstRows.length<2;
      list.replaceChildren(...rows.map(build));
      const n=results.scannedPanes;
      const found=rows.length?rows.length+(rows.length===1?' command':' commands'):'No matching commands';
      status.textContent=found+(n===1?' in 1 pane.':' across '+n+' panes.')+
        (results.capped?' Result limit reached. Narrow the search.':'')+
        (results.scanLimited?' Scan limit reached. Some records were skipped.':'')+
        (results.unavailableOutputs?' Unavailable outputs · '+results.unavailableOutputs:'');
      const saved=job.anchor;
      const retained=saved?rows.findIndex(({pane,hit})=>samePane(pane,saved)&&
        hit.record.sequence===saved.sequence&&hit.record.revision===saved.revision):-1;
      choose(Math.max(0,retained));
    }catch(error){
      if(valid(job))status.textContent=String(error?.message??error);
    }finally{
      running=false;
      if(request===job)list.setAttribute('aria-busy','false');
      void drain();
    }
  }
  function refresh(){
    // Refresh may add commands ahead of the selection. Remember only its
    // identity, never an old title, command, output snippet or DOM node.
    if(request&&!matchesFields(request))return reset();
    const row=rows[index];
    schedule(0,row?{session:row.pane.session,epoch:row.pane.epoch,...row.hit.record}:request?.anchor);
  }
  function schedule(delay=0,anchor=null){
    reset();
    if(!dialog.open)return;
    const panes=targets();
    if(!panes.length){
      status.textContent=target===missing?'Pane unavailable. Choose a pane to search.':'No eligible local jsh panes.';
      return;
    }
    if(input.composing)return;
    const term=query.value;
    if(new TextEncoder().encode(term).length>8192||/[\x00-\x1f\x7f-\x9f]/u.test(term)){
      status.textContent='Enter up to 8 KiB of text without control characters.';return;
    }
    const settings=Object.fromEntries(controls.map(([name,control])=>[name,selected(control)]));
    settings.scope=scope.value;
    status.textContent='Searching local panes…';
    list.setAttribute('aria-busy','true');
    const job=request={panes,term,settings,anchor};
    const begin=()=>{
      if(request!==job||!dialog.open)return;
      queued=job;void drain();
    };
    if(delay)timer=setTimeout(begin,delay);else begin();
  }
  function open(term=''){
    if(dialog.open)return;
    choices=target=null;
    input.reset();
    query.value=term;
    scope.value='all';
    for(const [,button] of controls)button.setAttribute('aria-pressed','false');
    dialog.showModal();
    query.focus();
    schedule();
  }
  action.addEventListener('click',()=>open());
  previousPane.addEventListener('click',()=>stepPane(-1));
  nextPane.addEventListener('click',()=>stepPane(1));
  scope.addEventListener('change',()=>schedule());
  panePicker.addEventListener('change',()=>{
    if(!dialog.open)return;
    const pane=choices[Number(panePicker.value)-1];
    if(target===missing)choices=null;
    target=panePicker.value===''?null:pane?{session:pane.session,epoch:pane.epoch}:missing;
    schedule();
  });
  get('refresh').addEventListener('click',()=>{query.focus();refresh();});
  for(const [,button] of controls)button.addEventListener('click',()=>{
    button.setAttribute('aria-pressed',String(!selected(button)));
    query.focus();schedule();
  });
  get('close').addEventListener('click',()=>dialog.close());
  dialog.addEventListener('cancel',event=>{if(input.composing)event.preventDefault();});
  dialog.addEventListener('close',()=>{
    if(dialog.open)return;
    input.reset();
    choices=target=null;
    panePicker.replaceChildren();
    query.value='';
    if(request)reset();
    status.textContent='';
  });
  document.addEventListener('aether-tab-privacy-changed',()=>{if(dialog.open)schedule();});
  dialog.addEventListener('keydown',event=>{
    if(event.defaultPrevented||input.composing||event.isComposing||event.keyCode===229||event.altKey||event.metaKey)return;
    if(event.ctrlKey){
      if(event.target!==query||event.shiftKey)return;
      const key=event.key.toLowerCase();
      if(key==='arrowdown'||key==='arrowup'){
        event.preventDefault();
        stepPane(key==='arrowdown'?1:-1);
      }else if(['n','p','home','end'].includes(key)){
        event.preventDefault();
        if(!rows.length||!valid(request))return;
        if(key==='home'||key==='end')choose(key==='home'?0:rows.length-1);
        else choose(index+(key==='n'?1:-1));
      }
      return;
    }
    if(event.key==='Escape'){event.preventDefault();dialog.close();return;}
    if(event.key==='F5'){event.preventDefault();if(!event.repeat)refresh();return;}
    if(event.target!==query)return;
    const delta={ArrowDown:1,ArrowUp:-1,PageDown:1,PageUp:-1}[event.key];
    if(delta){
      event.preventDefault();
      if(!rows.length||!valid(request))return;
      choose(event.key.startsWith('Page')?pageIndex(rows,index,delta,list.clientHeight,row=>row.node):index+delta);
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
