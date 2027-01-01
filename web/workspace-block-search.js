import {commandOutcome,commandExitLabel} from './command-outcome.js';
import {validateBlockHit} from './command-block-search.js';
import {commandDuration} from './command-blocks.js';
import {bindFilterInput} from './filter-input.js';
import {pageIndex} from './list-page.js';
import {createHeldKeys} from './shortcut-settings.js';

const samePane=(a,b)=>a?.session===b?.session&&a?.epoch===b?.epoch;
const samePanes=(a,b)=>a.length===b.length&&a.every((pane,i)=>samePane(pane,b[i])&&pane.label===b[i].label);
const sameCommand=({pane,hit},anchor)=>samePane(pane,anchor)&&hit.record.sequence===anchor.sequence&&
  hit.record.revision===anchor.revision;
const options=['matchCase','wholeWord','regex','failed','bookmarked'];
const resultLimit=200;
const count=(n,max)=>Number.isInteger(n)&&n>=0&&n<=max;
const snippet=(text,max)=>typeof text==='string'&&text.length<=max&&!/[\ud800-\udfff]/u.test(text);
const inline=text=>text.replace(/[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/gu,' ');

const fields=new Map([['cmd','cmd'],['命令','cmd'],['pane','pane'],['窗格','pane'],
  ['is','is'],['状态','is'],['exit','exit'],['退出码','exit'],['time','time'],['耗时','time']]);
const outcomes=new Map([
  ['success','success'],['succeeded','success'],['成功','success'],
  ['failure','failure'],['failed','failure'],['失败','failure'],
  ['interrupted','interrupted'],['中断','interrupted'],
  ['suspended','suspended'],['挂起','suspended'],['unknown','unknown'],['未知','unknown'],
]);
const quoteEnds=new Map([['"','"'],["'","'"],['“','”'],['「','」'],['『','』']]);
const units={ms:1,毫秒:1,s:1000,秒:1000,m:60000,分:60000,分钟:60000,h:3600000,小时:3600000};

function durationTest(value){
  const match=/^(<=|>=|<|>|=)?(\d{1,10})(?:\.(\d{1,3}))?(ms|s|m|h|毫秒|秒|分|分钟|小时)$/u.exec(value);
  if(!match)return null;
  const [,op='=',whole,fraction='',unit]=match;
  // Compare the original millisecond count, not the rounded display label.
  const ms=Number(whole)*units[unit]+Number(fraction.padEnd(3,'0'))*units[unit]/1000;
  if(!count(ms,0xffffffff))return null;
  return row=>{
    const n=row.durationMs;
    if(n===null)return false;
    if(op==='>=')return n>=ms;
    if(op==='<=')return n<=ms;
    if(op==='>')return n>ms;
    if(op==='<')return n<ms;
    return n===ms;
  };
}

// This field only narrows the native result set. Never reinterpret the main
// search (including regexes), search hidden IDs or fetch additional panes.
function resultFilter(text){
  if(text.length>512)return {error:'Filter results with up to 512 characters.'};
  const tests=[],tokens=/\S+/gu;
  let token;
  while((token=tokens.exec(text))){
    if(tests.length===16)return {error:'Use at most 16 result filters.'};
    // Preserve literal long options like --release in a command label.
    const exclude=token[0].startsWith('-')&&!token[0].startsWith('--');
    let value=token[0].slice(exclude?1:0);
    const prefix=/^([^:：]+)[:：]/u.exec(value),field=prefix&&fields.get(prefix[1].toLowerCase());
    if(field)value=value.slice(prefix[0].length);
    const close=quoteEnds.get(value[0]);
    if(close){
      const start=tokens.lastIndex-value.length+1,end=text.indexOf(close,start);
      if(end<0||end+1<text.length&&!/\s/u.test(text[end+1]))
        return {error:'Use paired quotes, e.g. cmd:"cargo test".'};
      value=text.slice(start,end);
      tokens.lastIndex=end+1;
    }
    if(!value.trim())return {error:'Enter a filter value, e.g. pane:Build or exit:1.'};
    value=value.toLowerCase();
    let test;
    if(field==='is'){
      const kinds=new Set(value.split(/[,，、]/u).map(name=>outcomes.get(name)));
      if(kinds.has(undefined))return {error:'Try is:success, failed, interrupted, suspended or unknown.'};
      test=row=>kinds.has(commandOutcome(row.exit));
    }else if(field==='exit'){
      const values=value.split(/[,，、]/u);
      if(values.some(code=>!/^[+-]?\d{1,10}$/.test(code)||Number(code)<-2147483648||Number(code)>2147483647))
        return {error:'Use signed integer exit codes, e.g. exit:1,2,-9.'};
      const codes=new Set(values.map(Number));
      test=row=>codes.has(row.exit);
    }else if(field==='time'){
      test=durationTest(value);
      if(!test)return {error:'Try time:>=1.5s or 耗时：>500毫秒.'};
    }else{
      const term=value;
      test=row=>field!=='pane'&&row.command.includes(term)||field!=='cmd'&&row.title.includes(term);
    }
    tests.push(row=>test(row)!==exclude);
  }
  return {matches:row=>tests.every(test=>test(row))};
}

export function workspaceResults(value,panes){
  if(!Array.isArray(value?.hits)||value.hits.length>resultLimit||!count(value.scannedPanes,panes.length)||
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
    return {pane,hit,before:item.before,after:item.after,exit:item.exit,elapsed:commandDuration(item.durationMs),
      durationMs:item.durationMs,command:inline(hit.label).toLowerCase(),title:inline(pane.label).toLowerCase()};
  });
}

// Keep an immutable list of the requested PTYs. Switching panes can rotate
// the view generation. An epoch change or a privacy change retires the result.
export function installWorkspaceBlockSearch(document,{getPanes,scan,activate,report}){
  const get=id=>document.querySelector('#workspace-block-'+id);
  const dialog=get('search'),query=get('query'),scope=get('scope'),list=get('results'),status=get('status');
  const panePicker=get('pane'),refine=get('filter'),close=get('close');
  const paneNav=get('pane-navigation'),panePosition=get('pane-position');
  const previousPane=get('pane-previous'),nextPane=get('pane-next');
  const controls=options.map(name=>[name,get(name)]);
  const action=document.querySelector('#block-workspace');
  status.tabIndex=-1;
  const held=createHeldKeys();
  let windowFocused=true;
  const focused=()=>windowFocused&&document.hasFocus?.()!==false;
  let generation=0,timer=null,queued=null,running=false,rows=[],index=-1;
  let request=null,firstRows=[],filterText='';
  function announce(message){
    if(status.textContent===message)return;
    status.textContent=message;
    // Don't hide a new count or warning behind a previous message's scroll.
    status.scrollTop=0;
  }
  const input=bindFilterInput(query,()=>{
    if(!request||!matchesFields(request))schedule(120);
  },reset);
  function filterChanged(){
    cancelMoves();
    const changed=filterText!==refine.value;
    filterText=refine.value;
    if(!filterText)refine.removeAttribute('aria-invalid');
    if(request&&changed)request.lost=false;
    render(changed);
  }
  const filterInput=bindFilterInput(refine,filterChanged,()=>{cancelMoves();setRows();});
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
      announce(target===missing?'Pane unavailable. Choose a pane to search.':
        'The pane list changed. Refresh to search again.');
      return false;
    }
    if(matchesFields(job))return true;
    reset();
    return false;
  }
  function reset(){
    generation++;
    clearTimeout(timer);timer=null;
    request=queued=null;
    status.textContent='';
    list.setAttribute('aria-busy','false');
    setRows();
  }
  function setRows(next=[]){
    if(request?.source)status.textContent='';
    query.removeAttribute('aria-activedescendant');
    refine.removeAttribute('aria-activedescendant');
    // Only a refinement can share hits with the current list. Once a row
    // leaves, retire its click target even if a later edit restores the hit.
    const keep=new Set(next);
    rows[index]?.node?.setAttribute('aria-selected','false');
    for(const row of rows)if(!keep.has(row)){
      if(next.length)list.removeChild(row.node);
      row.node=row.match=null;
    }
    if(!rows.length||!next.length)list.replaceChildren(...next.map(build));
    rows=next;index=-1;firstRows=[];
    // Group only visible results. Identical titles stay distinct and
    // panes with no visible commands take no navigation slot.
    const groups=new Map();
    rows.forEach((row,i)=>{
      if(!groups.has(row.pane)){
        groups.set(row.pane,firstRows.length);
        firstRows.push(i);
      }
      row.group=groups.get(row.pane);
      // Filtering preserves scan order. Only insert newly visible hits.
      if(!row.node)list.insertBefore(build(row,i),list.children[i]??null);
      else if(row.node.id!=='workspace-match-'+i)row.node.id='workspace-match-'+i;
    });
    // A refresh can remove the focused pane arrow before the next scan.
    if(firstRows.length<2&&dialog.open&&focused()&&(document.activeElement===previousPane||document.activeElement===nextPane))
      query.focus({preventScroll:true});
    paneNav.hidden=previousPane.disabled=nextPane.disabled=firstRows.length<2;
    panePosition.textContent='';
  }
  function currentRows(){
    if(!valid(request)||!request.source)return false;
    // A native scan can finish while GTK is composing a result filter.
    // Keep its data but never show or open a row for an uncommitted edit.
    if(!filterInput.composing&&filterText===refine.value)return true;
    setRows();
    return false;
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
  function choose(next,explicit=true){
    if(!rows.length)return;
    rows[index]?.node.setAttribute('aria-selected','false');
    index=(next+rows.length)%rows.length;
    const {node,group,pane,hit}=rows[index];
    request.anchor={session:pane.session,epoch:pane.epoch,...hit.record};
    if(explicit&&request.lost){
      request.lost=false;
      if(request.message)announce(request.message);
    }
    node.setAttribute('aria-selected','true');
    query.setAttribute('aria-activedescendant',node.id);
    refine.setAttribute('aria-activedescendant',node.id);
    if(firstRows.length>1)panePosition.textContent=(group+1)+' / '+firstRows.length;
    revealSelection();
  }
  function destination(from,step){
    if(step==='home')return 0;
    if(step==='end')return rows.length-1;
    if(step==='paneUp'||step==='paneDown'){
      if(firstRows.length<2)return from;
      const group=(rows[from].group+(step==='paneDown'?1:-1)+firstRows.length)%firstRows.length;
      return firstRows[group];
    }
    if(step==='PageUp'||step==='PageDown')
      return pageIndex(rows,from,step==='PageDown'?1:-1,list.clientHeight,row=>row.node);
    return (from+(step==='ArrowDown'?1:-1)+rows.length)%rows.length;
  }
  function cancelMoves(){
    if(request?.steps)request.steps.length=0;
  }
  // Hold directions only for this exact scan and input field. Explicit
  // navigation can start the scan now instead of waiting for the debounce.
  function move(field,step){
    if(rows.length){
      if(currentRows())choose(destination(index,step));
      return;
    }
    if(!request?.steps||!valid(request)||filterText!==refine.value)return;
    if(request.field!==field)cancelMoves();
    request.field=field;
    if(request.steps.length<resultLimit)request.steps.push(step);
    if(timer!==null)begin(request);
  }
  function stepPane(step){
    if(firstRows.length<2||!currentRows())return;
    if(document.activeElement!==refine)query.focus({preventScroll:true});
    choose(destination(index,step));
  }
  function jump(row,keyboard=false){
    if(!focused()||!rows.includes(row)||!currentRows()||keyboard&&request.lost)return;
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
    node.addEventListener('click',()=>{if(row.node===node)jump(row);});
    return node;
  }
  function render(filterEdited=false){
    if(!currentRows())return;
    const {source,summary,anchor}=request;
    const filter=resultFilter(filterText);
    refine.setAttribute('aria-invalid',String(!!filter.error));
    const next=filter.error?[]:source.filter(filter.matches);
    if(rows.length!==next.length||next.some((row,i)=>rows[i]!==row)){
      setRows(next);
      const retained=anchor?rows.findIndex(row=>sameCommand(row,anchor)):-1;
      // F5 or a privacy update can retire the selection. A pane rename
      // can also hide a still-valid command under the current label filter.
      if(!filterEdited&&anchor&&retained<0)request.lost=true;
      let nextIndex=Math.max(0,retained);
      const moved=!!request.steps?.length&&document.activeElement===request.field&&focused();
      if(rows.length&&moved){
        for(const step of request.steps)nextIndex=destination(nextIndex,step);
      }
      choose(nextIndex,moved);
    }
    const n=source.length;
    const found=!n&&request.scanLimited?'Search incomplete':
      filterText.trim()?rows.length+' of '+n+' returned '+(n===1?'command':'commands'):
      n?n+(n===1?' command':' commands'):'No matching commands';
    request.message=filter.error??found+summary;
    announce(request.lost&&rows.length?'Selection changed. Use ↑ or ↓ to choose again.':request.message);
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
      job.source=workspaceResults(results,panes);
      job.scanLimited=results.scanLimited;
      const n=results.scannedPanes;
      job.summary=(n===1?' in 1 pane.':' across '+n+' panes.')+
        (results.capped?' Result limit reached. Narrow the search.':'')+
        (results.scanLimited?' Scan limit reached. Press F5 to retry.':'')+
        (results.unavailableOutputs?' Unavailable outputs · '+results.unavailableOutputs:'');
      render();
    }catch(error){
      if(valid(job))announce(String(error?.message??error));
    }finally{
      job.steps=job.field=null;
      running=false;
      if(request===job)list.setAttribute('aria-busy','false');
      void drain();
    }
  }
  function refresh(){
    // Refresh may add commands ahead of the selection. Remember only its
    // identity, never an old title, command, output snippet or DOM node.
    if(request&&!matchesFields(request))return reset();
    schedule(0,request);
  }
  function begin(job){
    if(request!==job||!dialog.open)return;
    clearTimeout(timer);timer=null;
    queued=job;void drain();
  }
  function schedule(delay=0,previous=null){
    const anchor=previous?.anchor,lost=previous?.lost;
    reset();
    if(!dialog.open)return;
    const panes=targets();
    if(!panes.length){
      announce(target===missing?'Pane unavailable. Choose a pane to search.':'No eligible local jsh panes.');
      return;
    }
    if(input.composing)return;
    const term=query.value;
    if(new TextEncoder().encode(term).length>8192||/[\x00-\x1f\x7f-\x9f]/u.test(term)){
      announce('Enter up to 8 KiB of text without control characters.');return;
    }
    const settings=Object.fromEntries(controls.map(([name,control])=>[name,selected(control)]));
    settings.scope=scope.value;
    announce('Searching local panes…');
    list.setAttribute('aria-busy','true');
    const job=request={panes,term,settings,anchor,lost,steps:[]};
    if(delay)timer=setTimeout(()=>begin(job),delay);else begin(job);
  }
  function open(term=''){
    if(dialog.open)return;
    choices=target=null;
    input.reset();filterInput.reset();
    refine.value=filterText='';
    refine.removeAttribute('aria-invalid');
    query.value=term;
    scope.value='all';
    for(const [,button] of controls)button.setAttribute('aria-pressed','false');
    dialog.showModal();
    query.focus();
    schedule();
  }
  action.addEventListener('click',()=>open());
  previousPane.addEventListener('click',()=>stepPane('paneUp'));
  nextPane.addEventListener('click',()=>stepPane('paneDown'));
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
  close.addEventListener('click',()=>dialog.close());
  dialog.addEventListener('cancel',event=>{if(input.composing||filterInput.composing)event.preventDefault();});
  dialog.addEventListener('close',()=>{
    if(dialog.open)return;
    input.reset();filterInput.reset();
    refine.value=filterText='';
    refine.removeAttribute('aria-invalid');
    choices=target=null;
    panePicker.replaceChildren();
    query.value='';
    if(request)reset();
    status.textContent='';
  });
  document.addEventListener('aether-tab-privacy-changed',()=>{
    if(dialog.open)schedule(0,request);
    else generation++;
  });
  dialog.addEventListener('focusout',cancelMoves);
  dialog.addEventListener('keydown',event=>{
    if(input.composing||filterInput.composing||event.isComposing||event.keyCode===229||event.key==='Process'){
      held.holdComposition(event);
      if(event.key==='Escape')event.preventDefault();
      return;
    }
    if(event.defaultPrevented||event.altKey||event.metaKey||event.getModifierState?.('AltGraph'))return;
    const inField=event.target===query||event.target===refine;
    if(event.ctrlKey){
      if(event.shiftKey)return;
      const key=event.key.toLowerCase();
      if(key==='f'||key==='l'){
        event.preventDefault();
        if(!event.repeat){
          held.hold(event);
          cancelMoves();
          const field=key==='f'?query:refine;
          field.focus();field.select();
        }
        return;
      }
      if(!inField)return;
      if(key==='arrowdown'||key==='arrowup'){
        event.preventDefault();
        move(event.target,key==='arrowdown'?'paneDown':'paneUp');
      }else if(['n','p','home','end'].includes(key)){
        event.preventDefault();
        move(event.target,key==='n'?'ArrowDown':key==='p'?'ArrowUp':key);
      }
      return;
    }
    const backTab=event.key==='ISO_Left_Tab'||event.key==='ISOLeftTab';
    if(event.key==='Tab'||event.code==='Tab'||backTab){
      const first=previousPane.disabled?close:previousPane;
      const reverse=event.shiftKey||backTab;
      if(event.target===status||event.target===(reverse?first:refine)){
        event.preventDefault();
        // A compact window can leave a long scan warning scrollable.
        if(event.target!==status&&status.scrollHeight>status.clientHeight)status.focus();
        else (reverse?refine:first).focus();
      }
      return;
    }
    if(event.key==='Escape'||event.key==='Enter'){
      if(event.repeat)return event.preventDefault();
      held.hold(event);
    }
    if(event.key==='Escape'){
      event.preventDefault();
      if(event.target===refine&&refine.value){
        refine.value='';
        filterChanged();
      }else dialog.close();
      return;
    }
    if(event.key==='F5'){event.preventDefault();if(!event.repeat)refresh();return;}
    if(!inField)return;
    if(['ArrowDown','ArrowUp','PageDown','PageUp'].includes(event.key)){
      event.preventDefault();
      move(event.target,event.key);
    }else if(event.key==='Enter'){
      event.preventDefault();
      cancelMoves();
      jump(rows[index],true);
    }
  });
  // GTK can reset repeat when a modifier is released. Keep the held key
  // out of the newly focused filter, result or editable shell.
  document.addEventListener('keydown',event=>{
    if(held.blocks(event))event.preventDefault();
  },true);
  document.addEventListener('keyup',held.release,true);
  document.defaultView?.addEventListener('blur',()=>{
    windowFocused=false;
    held.clear();cancelMoves();
    // A closed dialog can still have a pane switch awaiting its first frame.
    if(!dialog.open)generation++;
  });
  document.defaultView?.addEventListener('focus',()=>{windowFocused=true;});
  return {open,available};
}
