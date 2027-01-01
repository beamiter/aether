import {surfaceLimit} from './command-block-limits.js';
import {outputMatchView} from './command-output-lines.js';
import {freezeBlockMatches,installBlockPreview} from './command-match-preview.js';
import {searchRecall} from './search-recall.js';
import {bindFilterInput} from './filter-input.js';
import {pageIndex} from './list-page.js';
import {createHeldKeys} from './shortcut-settings.js';

const MAX_HITS=500;

const defaults=()=>({matchCase:false,regex:false,wholeWord:false,scope:'all',failed:false,bookmarked:false});
const decimal=value=>typeof value==='string'&&/^[1-9][0-9]{0,19}$/.test(value)&&BigInt(value)<=0xffffffffffffffffn;
const revision=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const boundary=(text,index)=>!(index>0&&index<text.length&&/[\ud800-\udbff]/.test(text[index-1])&&/[\udc00-\udfff]/.test(text[index]));
function selectStyledRange(document,target,start,end){
  const nodes=document.createTreeWalker(target,document.defaultView?.NodeFilter?.SHOW_TEXT??4),range=document.createRange();
  let offset=0,hasStart=false;
  for(let node=nodes.nextNode();node;node=nodes.nextNode()){
    const next=offset+node.length;
    if(!hasStart&&next>=start){range.setStart(node,start-offset);hasStart=true;}
    if(hasStart&&next>=end){
      range.setEnd(node,end-offset);const selection=document.getSelection();selection.removeAllRanges();selection.addRange(range);return range;
    }
    offset=next;
  }
  return false;
}

export function validateBlockHit(hit){
  if(!hit||!decimal(hit.record?.sequence)||!revision(hit.record.revision)||!['command','output'].includes(hit.surface)||
      typeof hit.label!=='string'||hit.label.length>1024||typeof hit.text!=='string'||!hit.text.length||hit.text.length>surfaceLimit(hit.surface)||
      /[\ud800-\udfff]/u.test(hit.text)||!Number.isSafeInteger(hit.start)||!Number.isSafeInteger(hit.end)||hit.start<0||
      hit.end>surfaceLimit(hit.surface)||hit.end<=hit.start||hit.end-hit.start!==hit.text.length||typeof hit.bookmarked!=='boolean')throw Error('Invalid completed-command search hit.');
  return {record:{sequence:hit.record.sequence,revision:hit.record.revision},surface:hit.surface,label:hit.label,
    start:hit.start,end:hit.end,text:hit.text,bookmarked:hit.bookmarked};
}

// The service returns consecutive matches from each surface. Distinguish
// repeated labels using the preview's Unicode coordinates, without retaining
// copies of any source text or putting output snippets in the results list.
function repeatedLocations(hits,recordFor){
  const locations=new Map();
  if(!recordFor)return locations;
  for(let start=0,end;start<hits.length;start=end){
    const {record,surface}=hits[start];
    end=start+1;
    while(end<hits.length&&hits[end].surface===surface&&hits[end].record.sequence===record.sequence&&
        hits[end].record.revision===record.revision)end++;
    if(end===start+1)continue;
    // A native scan can finish before the corresponding cards refresh.
    // Omit unverifiable coordinates for this source only. Opening rechecks it.
    let rows;
    try{rows=freezeBlockMatches(hits.slice(start,end),recordFor);}
    catch{continue;}
    for(const {hit,line,column} of rows)locations.set(hit,`Line ${line} · Column ${column}`);
  }
  return locations;
}

// A result can outlive a refresh or an attachment. The caller resolves the
// exact retained revision and this second check verifies the DOM projection.
export function openBlockHit(document,card,hit,{focus=true,scroll=true,view,onRange}={}){
  const output=hit.surface==='output';
  const textarea=output?card?.querySelector('textarea'):null;
  const target=textarea??card?.querySelector(output?'.command-block-annotated-output':'summary code');
  const text=textarea?.value??target?.textContent;
  if(typeof text!=='string'||hit.end>text.length||!boundary(text,hit.start)||!boundary(text,hit.end)||
      text.slice(hit.start,hit.end)!==hit.text)return null;
  if(!card.open)card.open=true;
  const focusTarget=output?target:target.parentElement;
  if(focus)focusTarget?.focus();
  let range;
  if(textarea)textarea.setSelectionRange(hit.start,hit.end);
  else{
    range=selectStyledRange(document,target,hit.start,hit.end);
    if(!range)return null;
    onRange?.(range);
  }
  if(scroll){
    target.scrollIntoView({block:'nearest'});
    if(textarea){
      // Workspace jumps are one-shot. The command search owns one layout
      // across consecutive hits so long wrapped text is measured only once.
      const active=view??outputMatchView(document);
      try{active.reveal(textarea,text,hit.start,view&&!focus?hit.end:null);}
      finally{if(!view)active.clear();}
    }else view?.clear();
    // A long Unified output can span many screens. Reveal the matched
    // range itself even when the element already fills its scroll owner.
    if(range?.getBoundingClientRect){
      for(const box of [target,target.closest?.('#command-block-list')]){
        if(!box||box.scrollHeight<=box.clientHeight)continue;
        const bounds=box.getBoundingClientRect(),matched=range.getBoundingClientRect();
        if(matched.top<bounds.top||matched.bottom>bounds.bottom)
          box.scrollTop+=matched.top-bounds.top-box.clientHeight/3;
      }
    }
  }
  return focusTarget||target;
}

export function installBlockSearch(document,{getOwner,scan,cardFor,recordFor,copyText,onBookmark,onRefresh,onClose,onSelection}){
  const panel=document.querySelector('#command-block-panel'),form=document.querySelector('#command-block-search');
  const view=outputMatchView(document),tools=form.closest?.('details');
  function leaveSearch(){if(request)request.steps=null;view.clear();}
  tools?.addEventListener('toggle',()=>{if(!tools.open)leaveSearch();});
  document.defaultView?.addEventListener?.('blur',leaveSearch);
  document.defaultView?.addEventListener?.('resize',()=>view.reflow());
  document.addEventListener?.('aether-terminal-font',()=>view.reflow(true));
  document.fonts?.addEventListener?.('loadingdone',()=>view.reflow(true));
  const input=document.querySelector('#command-block-query'),results=document.querySelector('#command-block-matches');
  // Escape can close Tools before the panel's bubbling handler runs. Keep
  // the physical press across that focus change and an empty GTK IME end.
  const held=createHeldKeys();
  const holdActivation=event=>{if(!event.defaultPrevented)held.holdComposition(event);};
  form.addEventListener('keydown',holdActivation,true);
  results.addEventListener('keydown',holdActivation,true);
  document.addEventListener?.('keydown',event=>{if(held.blocks(event))event.preventDefault();},true);
  document.addEventListener?.('keyup',held.release,true);
  document.defaultView?.addEventListener?.('blur',held.clear);
  panel.addEventListener('focusout',event=>{
    if(event.target===input&&request)request.steps=null;
    if(!form.contains(event.relatedTarget)&&!results.contains(event.relatedTarget))view.clear();
  });
  const status=document.querySelector('#command-block-search-status');
  const previous=document.querySelector('#command-block-match-previous'),next=document.querySelector('#command-block-match-next');
  const previewButton=document.querySelector('#command-block-preview');
  const preview=recordFor&&installBlockPreview(document,{
    getOwner,recordFor,copyText,
    reveal:hit=>{
      const index=current(request)?request.hits.findIndex(row=>
        row.record.revision===hit.record.revision&&hitKey(row)===hitKey(hit)):-1;
      if(index<0||!select(request,index)){
        status.textContent='This result is no longer available. Refresh the search.';
        input.focus();
      }
    },
  });
  function showPreview(){
    if(!preview||!current(request)||!request.hits.length)return;
    try{preview.open(request);}
    catch(error){status.textContent=String(error?.message??error);}
  }
  previewButton?.addEventListener('click',showPreview);
  const controls={matchCase:document.querySelector('#command-block-match-case'),regex:document.querySelector('#command-block-regex'),
    wholeWord:document.querySelector('#command-block-whole-word'),scope:document.querySelector('#command-block-scope'),
    failed:document.querySelector('#command-block-search-failed'),bookmarked:document.querySelector('#command-block-search-bookmarked')};
  let request=null,intentOwner=null,refreshingCards=null,refreshFocus=null,runningScan=null,queuedScan=null;
  // Retire hits during preedit. WebKit can deliver the final input event
  // after compositionend, when the same query is already being scanned.
  const composition=bindFilterInput(input,()=>{
    // A delayed blur can arrive after the pane changed but before its
    // controls caught up. Keep both panes' saved queries untouched.
    if(!intentOwner||intentOwner!==getOwner()||form.hidden){
      intentOwner=null;input.value='';retire();return;
    }
    if(!current(request))return changed('input');
  },()=>retire());
  const intents=new Map();
  const session=owner=>typeof owner?.session==='string'&&Number.isInteger(owner.epoch)?JSON.stringify([owner.session,owner.epoch]):owner;
  const options=()=>({matchCase:!!controls.matchCase?.checked,regex:!!controls.regex?.checked,wholeWord:!!controls.wholeWord?.checked,
    scope:controls.scope?.value??'all',failed:!!controls.failed?.checked,bookmarked:!!controls.bookmarked?.checked});
  const signature=(query,opts)=>JSON.stringify([query,opts]);
  const hitKey=hit=>JSON.stringify([hit.record.sequence,hit.surface,hit.start,hit.end,hit.text]);
  function applyOptions(value){for(const [key,control] of Object.entries(controls))if(control){if(key==='scope')control.value=value.scope;else control.checked=value[key];}}
  applyOptions(defaults());
  function saveIntent(){
    if(composition.composing)return;
    const owner=intentOwner??request?.owner;if(!owner)return;
    const prior=intents.get(session(owner));
    const selected=request?.owner===owner&&request.index>=0?request.hits?.[request.index]:null;
    const opts=options(),value={query:input.value,options:opts,recall:prior?.recall??searchRecall(),selected:selected?hitKey(selected):prior?.selected??null,
      rank:selected?request.index:prior?.rank??null,valid:prior?.valid,
      invalid:!!request?.invalid&&request.signature===signature(input.value,opts)};
    if(request?.validated&&request.signature===signature(input.value,opts)){
      value.valid={query:value.query,options:{...opts},selected:value.selected,rank:value.rank};
    }
    intents.delete(session(owner));intents.set(session(owner),value);
    while(intents.size>32)intents.delete(intents.keys().next().value);
  }
  function enterOwner(){
    const owner=getOwner();if(!owner)return null;
    if(intentOwner!==owner){
      saveIntent();composition.reset();
      const saved=intents.get(session(owner));intentOwner=owner;
      const restored=saved?.invalid?saved.valid:saved;
      input.value=restored?.query??'';applyOptions(restored?.options??defaults());
      if(saved?.invalid&&saved.valid)intents.set(session(owner),{...saved,...saved.valid,invalid:false});
    }
    return owner;
  }
  // Go Live can suspend search without hiding the form inside Tools.
  // Reattach before editing, including after a refresh failed with the
  // field still focused. Restoring a draft after input loses the first key.
  function resume(){
    if(!intentOwner&&!form.hidden)enterOwner();
  }
  form.addEventListener('focusin',resume);
  form.addEventListener('compositionstart',()=>{resume();releaseRange();},true);
  input.addEventListener('paste',releaseRange);
  input.addEventListener('beforeinput',resume);
  const current=value=>!!value&&request===value&&getOwner()===value.owner&&!form.hidden&&
    signature(input.value,options())===value.signature;
  function disable(button,disabled){
    if(button&&button.disabled!==disabled)button.disabled=disabled;
  }
  function navigation(value){
    const available=current(value)&&value.hits?.length>0;
    disable(previewButton,!preview||!available);
    disable(previous,!available||value.index<=0);
    disable(next,!available||value.index>=value.hits.length-1);
  }
  function mark(button,selected){
    if(button.dataset)button.dataset.selected=String(selected);
    button.setAttribute?.('aria-current',String(selected));
  }
  function tabStop(value,index,enabled){
    const order=enabled?0:-1;
    value.buttons[index].tabIndex=order;
    if(value.bookmarks[index])value.bookmarks[index].tabIndex=order;
  }
  function choose(value,index){
    if(value.index!==index){
      if(value.index>=0)mark(value.buttons[value.index],false);
      const previous=Math.max(0,value.index);
      if(previous!==index){
        tabStop(value,previous,false);
        tabStop(value,index,true);
      }
      value.index=index;
      mark(value.buttons[index],true);
    }
    navigation(value);
    saveIntent();
    // A wrapping status can shrink the result viewport before revealResult.
    status.textContent=selectionStatus(value);
    status.scrollTop=0;
  }
  // Focusing a row establishes the target for Ctrl+Shift+B without opening
  // a command or replacing a manual text selection in the output.
  results.addEventListener('focusin',event=>{
    const value=request;
    if(!current(value))return;
    const index=Math.max(value.buttons.indexOf(event.target),value.bookmarks.indexOf(event.target));
    if(index<0||value.index===index)return;
    value.focusTarget=null;
    choose(value,index);
  });
  function revealResult(button){
    // Scroll only the result list. The command card has a separate viewport,
    // and arrow navigation keeps keyboard focus in the query.
    if(!(results.scrollHeight>results.clientHeight))return;
    const top=results.getBoundingClientRect().top+results.clientTop;
    const row=button.getBoundingClientRect();
    if(row.top<top||row.height>results.clientHeight)results.scrollTop+=row.top-top;
    else if(row.bottom>top+results.clientHeight)results.scrollTop+=row.bottom-top-results.clientHeight;
  }
  function cancelQueuedScan(){
    if(!queuedScan)return;
    clearTimeout(queuedScan.timer);
    queuedScan.resolve(null);queuedScan=null;
  }
  function drainScan(){
    if(runningScan||!queuedScan)return;
    const job=queuedScan;queuedScan=null;runningScan=job;
    Promise.resolve().then(()=>current(job.value)?scan(job.value.owner,job.value.query,{...job.value.options}):null)
      .then(job.resolve,job.reject).finally(()=>{runningScan=null;drainScan();});
  }
  function scheduleScan(value,defer){
    cancelQueuedScan();
    return new Promise((resolve,reject)=>{
      queuedScan={value,resolve,reject};
      if(defer&&!runningScan)queuedScan.timer=setTimeout(drainScan,48);
      else drainScan();
    });
  }
  const queryFocused=()=>!panel.hidden&&!composition.composing&&document.activeElement===input&&
    document.hasFocus?.()!==false;
  function stepIndex(value,index,step){
    const count=value.hits.length;
    if(step==='ArrowDown')return (index+1)%count;
    if(step==='ArrowUp')return index<0?count-1:(index-1+count)%count;
    if(step==='PageDown'||step==='PageUp'){
      const direction=step==='PageDown'?1:-1,start=Math.max(0,index);
      return results.clientHeight>0
        ?pageIndex(value.buttons,start,direction,results.clientHeight,button=>button.parentElement)
        :Math.max(0,Math.min(count-1,start+direction));
    }
    return index+(step==='previous'?-1:1);
  }
  function queueStep(value,step){
    // Keep only directions on the current query. An explicit navigation
    // request ends the short wait for more edits without starting a second scan.
    const steps=value.steps??=[];
    if(steps.length<MAX_HITS)steps.push(step);
    if(queuedScan?.value===value&&queuedScan.timer!=null){
      clearTimeout(queuedScan.timer);
      drainScan();
    }
  }
  function applySteps(value){
    const steps=value.steps;
    value.steps=null;
    if(!steps?.length||!value.hits.length||!queryFocused())return;
    // Resolve against the verified list once, opening only the final card.
    let index=value.index;
    for(const step of steps){
      const next=stepIndex(value,index,step);
      if(next>=0&&next<value.hits.length)index=next;
    }
    if(index>=0&&index!==value.index)select(value,index,{focus:false});
  }
  let activeRange=null;
  function releaseRange(){
    if(!activeRange)return;
    // Chromium can keep the highlighted command or Unified output when a
    // checkbox takes focus. Leave a subsequent manual selection untouched.
    const selection=document.getSelection();
    const {range,caret}=activeRange;activeRange=null;
    if(selection?.rangeCount===1&&selection.getRangeAt(0)===range){
      selection.removeAllRanges();
      // A document selection leaves focus in the query but prevents native
      // edits. WebKit also loses the caret when the next hit is a textarea.
      if(caret&&document.activeElement===input&&(!request||request.query===input.value))input.setSelectionRange(...caret);
    }
  }
  function releaseSpace(value){
    if(!value?.keepSpace)return;
    value.keepSpace=false;
    results.setAttribute('aria-busy','false');
  }
  function retire(message='',preserveSelection=false){
    // Removing a focused row otherwise returns keyboard input to the body.
    if(intentOwner&&document.activeElement&&results.contains(document.activeElement)&&
        getOwner()===intentOwner&&!form.hidden&&tools?.open!==false&&document.hasFocus?.()!==false)input.focus();
    if(!preserveSelection)releaseRange();
    releaseSpace(request);
    request=null;view.clear();cancelQueuedScan();results.replaceChildren();status.textContent=message;navigation(null);
  }
  function invalidateForRefresh(){
    if(current(request)&&request.focusTarget)refreshFocus=request.focusTarget;
    saveIntent();
    const pending={owner:getOwner()};
    refreshingCards=pending;
    retire('Refreshing completed commands…',true);
    return pending;
  }
  function suspend(){preview?.close();saveIntent();composition.reset();intentOwner=null;retire();refreshingCards=null;refreshFocus=null;}
  function forget(owner){
    if(intentOwner&&session(intentOwner)===session(owner)){
      suspend();input.value='';applyOptions(defaults());
    }
    intents.delete(session(owner));
  }
  const currentRefresh=pending=>refreshingCards===pending&&getOwner()===pending.owner&&!form.hidden;
  function refreshFailed(pending,error){
    if(!currentRefresh(pending))return;
    refreshingCards=null;refreshFocus=null;status.textContent=String(error?.message??error);
  }
  function validateResult(value){
    if(!Array.isArray(value?.hits)||value.hits.length>MAX_HITS||typeof value.scanIncomplete!=='boolean'||
        value.capped!==undefined&&typeof value.capped!=='boolean'||value.scanLimited!==undefined&&typeof value.scanLimited!=='boolean'||
        value.unavailableOutputs!==undefined&&(!Number.isInteger(value.unavailableOutputs)||value.unavailableOutputs<0||value.unavailableOutputs>65536))throw Error('Invalid completed-command search response.');
    const seen=new Set();
    return {scanIncomplete:value.scanIncomplete,scanLimited:value.scanLimited??value.scanIncomplete,unavailableOutputs:value.unavailableOutputs??0,capped:value.capped===true,hits:value.hits.map(hit=>{
      const clean=validateBlockHit(hit);
      const key=hitKey(clean);if(seen.has(key))throw Error('Duplicate completed-command search hit.');seen.add(key);return clean;
    })};
  }
  function select(value,index,{focus=true,scroll=true}={}){
    if(!current(value)||!Number.isInteger(index)||index<0||index>=value.hits.length)return false;
    const hit=value.hits[index];
    choose(value,index);
    if(scroll)revealResult(value.buttons[index]);
    releaseRange();
    const caret=!focus&&document.activeElement===input
      ?[input.selectionStart,input.selectionEnd,input.selectionDirection]:null;
    const target=openBlockHit(document,cardFor(hit.record),hit,{focus,scroll,view,onRange:range=>{activeRange={range,caret};}});
    if(!target){view.clear();status.textContent='Refresh blocks to open this result, then search again.';return false;}
    intents.get(session(value.owner))?.recall.remember(value.query,value.options);
    value.focusTarget=target;
    onSelection?.(hit.record);
    return true;
  }
  function selectionStatus(value){
    const location=value.locations?.get(value.hits[value.index]);
    return `${value.browse?'Command':'Match'} ${value.index+1} of ${value.hits.length}.${location?' '+location+'.':''}${limits(value)}`;
  }
  function resultCount(value){
    const count=value.hits.length;
    if(!count&&value.scanLimited)return 'Search incomplete.';
    if(!count)return value.browse?'No eligible completed commands.':'No matches in retained commands or captured output.';
    if(value.browse)return `${count} completed ${count===1?'command':'commands'}.`;
    return `${count} ${count===1?'match':'matches'} in retained commands or captured output.`;
  }
  function limits(value){
    let message=value.capped?' The result limit was reached.':'';
    if(value.scanLimited)message+=' The scan limit was reached. Press F5 to retry.';
    if(value.unavailableOutputs){
      message+=` Captured output is unavailable for ${value.unavailableOutputs} completed ${value.unavailableOutputs===1?'command':'commands'}.`;
    }else if(value.scanIncomplete&&!value.scanLimited){
      message+=' Some earlier output was omitted.';
    }
    return message;
  }
  async function bookmark(value,index){
    if(!current(value)||!onBookmark)return;
    const hit=value.hits[index];if(!hit)return;
    const pending=invalidateForRefresh();
    try{
      const done=await onBookmark(hit.record,!hit.bookmarked);
      if(!currentRefresh(pending))return;
      if(done===false)throw Error('The command bookmark was not confirmed.');
      await refresh();
    }catch(error){
      if(!currentRefresh(pending))return;
      // Editing while a write is outstanding retires the old hits. Even
      // if the write fails, the new query still needs its first scan.
      if(value.signature!==signature(input.value,options()))return refresh({preserveSelection:false});
      refreshFailed(pending,error);
    }
  }
  async function search({preserveSelection=false,submitted=false,defer=false,keepSpace=false}={}){
    const owner=enterOwner();if(form.hidden||!owner||composition.composing)return;
    saveIntent();if(refreshingCards){retire('Refreshing completed commands…');return;}
    const intent=intents.get(session(owner));
    const wanted=preserveSelection?intent?.selected:null;
    const priorFocus=preserveSelection?(request?.focusTarget??refreshFocus):null;
    refreshFocus=null;
    if(!preserveSelection&&intent){intent.selected=null;intent.rank=null;}
    retire('',preserveSelection);const opts=options(),query=input.value;
    const value={owner,query,options:opts,signature:signature(query,opts),hits:[],buttons:[],bookmarks:[],index:-1,browse:!query,keepSpace};request=value;
    if(keepSpace)results.setAttribute('aria-busy','true');
    status.textContent=query?'Searching completed commands…':'Loading completed commands…';
    try{
      if(!['all','command','output'].includes(opts.scope))throw Error('Choose a valid completed-command search scope.');
      const response=await scheduleScan(value,defer);
      if(!current(value))return;
      const found=validateResult(response);
      Object.assign(value,found,{validated:true});saveIntent();
      if(submitted)intent?.recall.remember(query,opts);
      if(!value.browse)value.locations=repeatedLocations(found.hits,recordFor);
      const items=[];
      for(const [index,hit] of found.hits.entries()){
        const item=document.createElement('li'),button=document.createElement('button');button.type='button';button.className='command-block-match';
        const location=value.locations?.get(hit);
        button.textContent=`${hit.surface==='output'?'Output':'Command'} · #${hit.record.sequence} · ${location?location+' · ':''}${hit.label} · ${index+1}`;
        button.title=button.textContent;
        mark(button,false);
        button.addEventListener('click',()=>select(value,index));item.append(button);value.buttons.push(button);
        if(onBookmark){
          const mark=document.createElement('button');mark.type='button';mark.className='command-match-bookmark';
          mark.dataset.bookmarked=String(hit.bookmarked);mark.textContent=hit.bookmarked?'Unbookmark':'Bookmark';
          mark.title=mark.textContent+' command #'+hit.record.sequence;
          mark.setAttribute('aria-label',location?mark.title+' · '+location:mark.title);
          mark.addEventListener('click',()=>bookmark(value,index));item.append(mark);value.bookmarks.push(mark);
        }
        tabStop(value,index,index===0);
        items.push(item);
      }
      results.replaceChildren(...items);
      if(!preserveSelection)results.scrollTop=0;
      if(found.hits.length>=100)value.renderedAt=performance.now();
      navigation(value);
      const retained=wanted?found.hits.findIndex(hit=>hitKey(hit)===wanted):-1;
      if(retained<0)releaseRange();
      const index=retained>=0?retained:wanted&&Number.isInteger(intent.rank)?Math.min(intent.rank,found.hits.length-1):-1;
      if(index>=0){
        if(retained>=0&&priorFocus?.isConnected!==false)value.focusTarget=priorFocus;
        choose(value,index);
      }
      applySteps(value);
      // A restored or queued selection already announced its position and
      // total. Avoid a second count in the live region for the same scan.
      if(value.index<0)status.textContent=resultCount(value)+limits(value);
      // Replacing a long result list can reset its scrollTop in WebKit.
      // Reveal the retained row without reopening a card or taking over a
      // manual output selection. Navigation above already reveals a new hit.
      if(index>=0&&value.index===index&&queryFocused())revealResult(value.buttons[index]);
    }catch(error){if(current(value)){value.invalid=true;saveIntent();value.hits=[];value.buttons=[];results.replaceChildren();navigation(value);status.textContent=String(error?.message??error);}}
    finally{releaseSpace(value);}
  }
  function refresh({preserveSelection=true}={}){refreshingCards=null;return search({preserveSelection});}
  function changed(source){
    // Broad searches can rebuild 1,000 actions on every edit. Retire the
    // stale results immediately, then merge rapid follow-up typing. The
    // first key, small lists, explicit actions and refreshes stay immediate.
    const defer=source==='input'&&input.value.length>0&&(
      queuedScan?.timer!=null||request?.renderedAt!=null&&performance.now()-request.renderedAt<75);
    // A broad list fills its viewport. Keep that space through the burst
    // without leaving any stale hit or bookmark available.
    const keepSpace=source==='input'&&(request?.renderedAt!=null||request?.keepSpace);
    saveIntent();refreshFocus=null;
    const intent=intentOwner&&intents.get(session(intentOwner));
    if(intent){intent.selected=null;intent.rank=null;if(source!=='recall')intent.recall.edit();}
    retire();return search({defer,keepSpace});
  }
  function clearQuery(){composition.reset();input.value='';return changed();}
  function reset(){applyOptions(defaults());return clearQuery();}
  form.addEventListener('submit',event=>{event.preventDefault();return search({submitted:true});});
  for(const control of Object.values(controls))control?.addEventListener('change',changed);
  document.querySelector('#command-block-query-clear').addEventListener('click',clearQuery);
  document.querySelector('#command-block-search-reset')?.addEventListener('click',reset);
  previous.addEventListener('click',()=>{if(request?.index>0)select(request,request.index-1);});
  next.addEventListener('click',()=>{if(request)select(request,request.index+1);});
  const ownsBookmarkShortcut=target=>!!onBookmark&&current(request)&&request.index>=0&&
    (form.contains(target)||results.contains(target)||target===request.focusTarget);
  panel.addEventListener('keydown',event=>{
    if(event.target===input&&!event.defaultPrevented&&activeRange?.caret){
      const shortcut=(event.ctrlKey||event.metaKey)&&!event.getModifierState?.('AltGraph');
      if(event.keyCode===229||['Dead','Backspace','Delete','ArrowLeft','ArrowRight','Home','End'].includes(event.key)||
          (shortcut?/^[avxyz]$/i.test(event.key):/^.$/u.test(event.key)))releaseRange();
    }
    const value=request;
    if(event.defaultPrevented||event.metaKey||event.getModifierState?.('AltGraph')||composition.composing||
        event.isComposing||event.keyCode===229||form.hidden||!getOwner())return;
    if(event.altKey){
      if(!event.ctrlKey&&!event.shiftKey&&event.target===input&&intentOwner===getOwner()&&
        ['ArrowUp','ArrowDown'].includes(event.key)){
        const row=intents.get(session(intentOwner))?.recall.step(event.key==='ArrowUp',input.value,options());
        if(row){
          event.preventDefault();input.value=row.query;applyOptions(row.options);void changed('recall');
        }
      }
      return;
    }
    const inQuery=event.target===input,inResults=results.contains(event.target),inForm=form.contains(event.target);
    const related=inForm||inResults||event.target===status||event.target===value?.focusTarget&&current(value);
    if(!related)return;
    // Limit notices only need a Tab stop when they can scroll. Recheck on
    // entry from either direction after resizing or changing the UI font.
    if(event.key==='Tab'||event.code==='Tab'||event.key==='ISO_Left_Tab'){
      status.tabIndex=status.scrollHeight>status.clientHeight?0:-1;
      return;
    }
    if(event.ctrlKey){
      const key=event.key.toLowerCase(),toggle={i:'matchCase',r:'regex',w:'wholeWord'}[key];
      const mark=key==='b'&&event.shiftKey&&ownsBookmarkShortcut(event.target);
      const recognized=!event.shiftKey&&(toggle&&controls[toggle]||key==='p'&&preview||
        key==='f'&&tools?.open!==false||key==='o'&&controls.scope)||key==='u'||mark;
      if(!recognized)return;
      event.preventDefault();if(event.repeat)return;
      held.hold(event);
      if(key==='f'){input.focus();input.select();}
      else if(key==='p')showPreview();
      else if(toggle) {controls[toggle].checked=!controls[toggle].checked;void changed();}
      else if(key==='o'){const scopes=['all','command','output'];controls.scope.value=scopes[(scopes.indexOf(controls.scope.value)+1)%3];void changed();}
      else if(key==='u'){if(event.shiftKey)void reset();else void clearQuery();}
      else if(mark)void bookmark(value,value.index);
      return;
    }
    if(event.key==='Escape'){
      event.preventDefault();if(event.repeat)return;
      held.hold(event);suspend();onClose?.();return;
    }
    if(event.key==='F5'){
      if(event.shiftKey)return;
      // The host ignores refresh while writing a bookmark. Its completion
      // already refreshes this search, so leave that request in charge.
      event.preventDefault();if(event.repeat||refreshingCards)return;
      const pending=invalidateForRefresh();input.focus();
      if(onRefresh){
        void Promise.resolve().then(()=>currentRefresh(pending)&&onRefresh())
          .catch(error=>refreshFailed(pending,error));
      }
      else void refresh();
      return;
    }
    if(!current(value))return;
    const page=!event.shiftKey&&(event.key==='PageUp'||event.key==='PageDown');
    const step=event.key==='F3'?(event.shiftKey?'previous':'next'):
      (inQuery||inResults)&&(event.key==='ArrowDown'||event.key==='ArrowUp'||page)?event.key:null;
    if(!value.hits.length){
      if(inQuery&&step&&!value.validated&&!value.invalid){
        event.preventDefault();
        queueStep(value,step);
      }
      return;
    }
    const column=inResults&&value.bookmarks.includes(event.target)?value.bookmarks:value.buttons;
    let index;
    if(step){
      const focused=inResults?column.indexOf(event.target):-1;
      index=stepIndex(value,focused>=0?focused:value.index,step);
    }
    else if(inResults&&event.key==='Home')index=0;
    else if(inResults&&event.key==='End')index=value.hits.length-1;
    if(index===undefined)return;
    event.preventDefault();select(value,index,{focus:!inQuery&&!inResults});
    if(inResults&&index>=0&&index<column.length)column[index].focus();
  });
  enterOwner();
  return {reset,refresh,invalidateForRefresh,refreshFailed,suspend,forget,ownsBookmarkShortcut,setAvailable(available){form.hidden=!available;if(available)enterOwner();else suspend();}};
}
