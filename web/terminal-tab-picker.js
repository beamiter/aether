import {bindFilterInput} from './filter-input.js';
import {pageIndex} from './list-page.js';
import {captureHeldKeys} from './shortcut-settings.js';

// Match only the roster's visible fields. The opaque attachment, session ID
// and any hidden pane metadata must never become searchable.
const filters=new Map([['type','type'],['类型','type'],['mode','mode'],['模式','mode'],
  ['is','is'],['状态','is'],['dir','dir'],['目录','dir'],['panes','panes'],['窗格数','panes']]);
const choices={
  type:{local:'本地',ssh:'ssh',docker:'容器',remote:'远程'},
  mode:{shell:'终端',block:'块',unified:'统一',chat:'聊天'},
  is:{pinned:'置顶',marked:'标记',current:'当前',active:'当前',split:'分屏',private:'私密',available:'可用',unavailable:'不可用'},
};
const quoteEnds=new Map([['"','"'],['“','”'],['「','」'],['『','』']]);

function modeLabel(row){
  if(row.kind!=='local'||!['shell','block','unified','chat'].includes(row.presentation))return '';
  return row.presentation[0].toUpperCase()+row.presentation.slice(1);
}

export function tabQuery(text){
  if(text.length>512)return {error:'Search is limited to 512 characters.'};
  // The local shell number stays searchable after the title becomes a
  // directory or process name. Never derive it from a private title.
  const number=/^\s*local\s+shell\s+([1-9]\d*)\s*$/iu.exec(text);
  if(number)return {structured:true,matches:row=>row.kind==='local'&&row.localNumber===Number(number[1])};

  let quoted=false;
  const tests=[],words=[],tokens=/\S+/gu;
  let match;
  while((match=tokens.exec(text))){
    const token=match[0],prefix=/^(-?)([^:：]+)[:：]/u.exec(token);
    const name=prefix?.[2].toLowerCase();
    if(prefix&&!prefix[1]&&(name==='title'||name==='标题')){
      // Like the native pickers, consume the rest as display text. In
      // particular, a pasted title is allowed to contain operator names.
      const title=text.slice(match.index+prefix[0].length).trim().toLocaleLowerCase();
      if(!title)return {error:'Enter a tab title.'};
      tests.push(row=>row.title.toLocaleLowerCase().includes(title));
      break;
    }
    const field=filters.get(name);
    let value=field?token.slice(prefix[0].length):token;
    const close=quoteEnds.get(value[0]);
    if(close){
      quoted=true;
      const start=tokens.lastIndex-value.length+1,end=text.indexOf(close,start);
      if(end<0||!text.slice(start,end).trim()||end+1<text.length&&!/\s/u.test(text[end+1]))
        return {error:'Use paired quotes around a phrase, e.g. “Build server”.'};
      value=text.slice(start,end);
      tokens.lastIndex=end+1;
    }
    if(!field){words.push(value.toLocaleLowerCase());continue;}
    const exclude=!!prefix[1];
    if(field==='panes'){
      const range=/^([0-9]+)(?:(\+)|-([0-9]+))?$/.exec(value);
      const min=range&&Number(range[1]),max=range&&(range[2]?4294967295:Number(range[3]??range[1]));
      if(!range||min<1||min>4294967295||max<min||max>4294967295)
        return {error:'Invalid panes filter · Use panes:2, panes:2+ or panes:2-4 (1–4294967295).'};
      tests.push(row=>(Number.isInteger(row.paneCount)&&row.paneCount>=min&&row.paneCount<=max)!==exclude);
      continue;
    }
    if(field==='dir'){
      if(!value.startsWith('/')||!close&&/["“”「」『』]/u.test(value))
        return {error:'Use an absolute directory, e.g. dir:"/work/Client A".'};
      tests.push(row=>(row.kind==='local'&&row.directory===value)!==exclude);
      continue;
    }
    const values=[];
    for(const name of value.toLowerCase().split(/[,，、]/u)){
      const key=field==='is'&&name==='隐藏标题'?'private':
        Object.keys(choices[field]).find(key=>key===name||choices[field][key]===name);
      if(!key)return {error:`Invalid ${field} filter · Try ${field}:${Object.keys(choices[field]).join(',')}`};
      values.push(key);
    }
    if(field==='type')tests.push(row=>values.includes(row.kind)!==exclude);
    if(field==='mode')tests.push(row=>(row.kind==='local'&&values.includes(row.presentation))!==exclude);
    if(field==='is')tests.push(row=>values.some(key=>
      key==='unavailable'?!row.available:row[key==='active'?'current':key]===true)!==exclude);
  }
  // Keep title abbreviations in the command palette for plain text only.
  return {structured:quoted||tests.length>0,matches:row=>{
    if(!tests.every(test=>test(row)))return false;
    if(!words.length)return true;
    const label=[row.title,row.kind,row.directory,modeLabel(row)].join(' ').toLocaleLowerCase();
    return words.every(word=>label.includes(word));
  }};
}

// This picker carries in-memory identity only. It creates no terminal authority
// and asks the owning workspace to perform every actual tab switch.
export function installTerminalTabPicker(document,{listTabs,listPanes,selectTab,onSelected=()=>{}}) {
  const dialog=document.querySelector('#terminal-tab-picker');
  const query=document.querySelector('#terminal-tab-picker-query');
  const results=document.querySelector('#terminal-tab-picker-results');
  const status=document.querySelector('#terminal-tab-picker-status');
  const announcement=document.querySelector('#terminal-tab-picker-selection');
  const dismiss=document.querySelector('#terminal-tab-picker-close');
  const tabs=document.querySelector('#terminal-tab-picker-tabs');
  const panes=document.querySelector('#terminal-tab-picker-panes');
  document.querySelector('#terminal-tab-picker-scope').hidden=!listPanes;
  let active=null,selecting=null;
  let windowFocused=document.hasFocus?.()!==false;
  const isFocused=()=>windowFocused&&document.hasFocus?.()!==false;
  const input=bindFilterInput(query,applyInput,()=>{if(active)controls(active);});
  const heldActions=captureHeldKeys(document);
  const identity=row=>row.target===undefined||row.target===null?row:row.target;
  const validId=id=>typeof id==='string'&&id.length>0&&id.length<=256||Number.isSafeInteger(id)&&id>=0;

  function roster(view){
    const rows=view.panes?listPanes():listTabs();
    if(!Array.isArray(rows)||rows.length>256||new Set(rows.map(row=>row?.id)).size!==rows.length||
        rows.some(row=>!row||!validId(row.id)||typeof row.title!=='string'||row.title.length>1024||
          row.directory!=null&&(typeof row.directory!=='string'||row.directory.length>4096)||
          row.paneCount!==undefined&&(!Number.isInteger(row.paneCount)||row.paneCount<1||row.paneCount>4294967295)||
          !['local','ssh','docker','remote'].includes(row.kind)||typeof row.current!=='boolean'||typeof row.available!=='boolean')){
      throw Error(`The terminal ${view.panes?'pane':'tab'} list is unavailable.`);
    }
    return rows;
  }
  function capture(row){
    return {id:row.id,groupId:row.groupId,kind:row.kind,target:identity(row),title:row.title,directory:row.directory??'',
      pinned:row.pinned===true,marked:row.marked===true,private:row.private===true,paneCount:row.paneCount,
      mode:modeLabel(row),current:row.current,available:row.available};
  }
  function sameTab(entry,other){
    return other&&entry.id===other.id&&entry.kind===other.kind&&entry.target===other.target;
  }
  function acrossScopes(available,previous){
    if(!previous)return null;
    // IDs differ between the two lists. Prefer the very same terminal,
    // then its parent tab or a matching sibling in a filtered split.
    return available.find(entry=>entry.kind===previous.kind&&entry.target===previous.target)??
      (validId(previous.groupId)?available.find(entry=>entry.groupId===previous.groupId):null);
  }
  function resolve(view,entry){
    const row=roster(view).find(row=>row.id===entry.id);
    return row&&row.kind===entry.kind&&identity(row)===entry.target&&row.available&&view.filter.matches(row)?row:null;
  }
  function retire(){
    input.reset();
    if(!active)return;
    active=null;query.disabled=false;
    // A hidden dialog must not retain a former title or private query.
    query.value=status.textContent=announcement.textContent='';
    results.replaceChildren();
  }
  function close(){
    retire();
    if(dialog.open)dialog.close();
  }
  function setHighlight(button,selected){
    // A single Tab stop lets users enter the list at their keyboard choice
    // and leave it without traversing every other available terminal.
    button.dataset.selected=String(selected);
    button.tabIndex=selected?0:-1;
  }
  function highlight(view,entry){
    if(view.lost){
      view.lost=false;view.error=null;
      controls(view);
    }
    if(view.selected===entry)return;
    if(view.selected)setHighlight(view.selected.button,false);
    view.selected=entry;
    setHighlight(entry.button,true);
  }
  function revealChoice(){
    if(dialog.open&&active&&!active.busy)active.selected?.button.scrollIntoView?.({block:'nearest'});
  }
  // A narrower result list can wrap rows while focus stays in the query.
  const Observe=document.defaultView?.ResizeObserver;
  if(Observe)new Observe(revealChoice).observe(results);
  function controls(view){
    if(query.disabled!==view.busy)query.disabled=view.busy;
    tabs.disabled=panes.disabled=view.busy||input.composing||!isFocused();
    for(const entry of view.entries){
      const disabled=view.busy||input.composing||!entry.available||!isFocused();
      if(entry.button.disabled!==disabled)entry.button.disabled=disabled;
    }
    const noun=view.panes?'pane':'tab',count=view.entries.length;
    const summary=count?`${count} matching ${noun}${count===1?'':'s'}.${view.available.length?'':` No ${noun}s are currently available.`}`:`No matching ${noun}s.`;
    const message=!isFocused()?'Focus this window to switch terminals.':input.composing?`Finish composing to select a ${noun}.`:
      view.rosterError??view.filter.error??(view.lost&&view.available.length?
        `The selected ${noun} changed. Use ↑, ↓ or Tab to choose again.`:
        view.error??(view.busy?`Switching terminal ${noun}…`:summary));
    if(status.textContent!==message)status.textContent=message;
  }
  function labelResult(button,entry){
    const kind={ssh:'SSH',docker:'Docker',remote:'Remote',local:'Local'}[entry.kind];
    const type=[entry.mode,kind].filter(Boolean).join(' · ');
    const flags=[entry.current?'Current':'',entry.available?'':'Unavailable',
      entry.pinned?'Pinned':'',entry.marked?'Marked':'',entry.private?'Private':'',
      entry.paneCount===undefined?'':`${entry.paneCount} pane${entry.paneCount===1?'':'s'}`].filter(Boolean).join(' · ');
    const path=entry.title===entry.directory?'':entry.directory;
    const label=[entry.title,path,type,flags].filter(Boolean).join(' · ');
    button.setAttribute('aria-label',label);
    if(path)button.title=path;
    for(const [line,detail] of [[entry.title,path],[type,flags]]){
      const span=document.createElement('span');
      if(!entry.private)span.title=detail?line+'\n'+detail:line;
      // distinguishTabs appends a number to otherwise identical titles.
      const number=/(?: · | #)[0-9]{1,4}$/u.exec(line);
      if(number){
        const title=document.createElement('bdi'),name=document.createElement('bdi');
        name.textContent=line.slice(0,number.index);
        title.append(name,number[0]);span.append(title);
      }else span.textContent=line;
      if(detail){
        const small=document.createElement('small');
        small.textContent=detail;
        span.append(small);
      }
      button.append(span);
    }
    return label;
  }
  // Title updates must not pull the list back to an offscreen choice while
  // the user is reading other matches. Keep the first visible row in place.
  function readingPosition(view){
    const list=results.getBoundingClientRect?.();
    const selected=view.selected?.button.getBoundingClientRect?.();
    if(!list?.height||!selected||selected.bottom>list.top&&selected.top<list.bottom)return;
    const entry=view.entries.find(entry=>entry.button.getBoundingClientRect().bottom>list.top);
    if(entry)return {entry,top:entry.button.getBoundingClientRect().top-list.top,scroll:results.scrollTop};
  }
  function render(view,{refresh=false,scopeChanged=false}={}){
    if(active!==view)return;
    let rows,rosterError=null;
    try{rows=roster(view);}catch(error){rows=[];rosterError=String(error?.message??error);}
    // A roster refresh may land between an IME field update and its input
    // event. Only applyInput can change the committed filter.
    const entries=view.filter.error?[]:rows.filter(view.filter.matches).map(capture);
    // Terminal chrome updates can arrive while a result is focused or pressed.
    if(refresh&&rosterError===view.rosterError&&entries.length===view.entries.length&&entries.every((entry,index)=>{
      const previous=view.entries[index];
      return sameTab(entry,previous)&&entry.groupId===previous.groupId&&entry.title===previous.title&&
        entry.directory===previous.directory&&entry.mode===previous.mode&&
        entry.pinned===previous.pinned&&entry.marked===previous.marked&&entry.private===previous.private&&entry.paneCount===previous.paneCount&&
        entry.current===previous.current&&entry.available===previous.available;
    }))return;
    if(refresh)view.error=null;
    view.rosterError=rosterError;
    const focused=view.entries.find(entry=>entry.button===document.activeElement);
    const retainedFocus=entries.find(entry=>entry.available&&sameTab(entry,focused));
    view.available=entries.filter(entry=>entry.available);
    const retained=scopeChanged?acrossScopes(view.available,view.selected):
      view.available.find(entry=>sameTab(entry,view.selected));
    // A live removal may suggest a different row as the next Tab stop.
    // Do not redirect an in-flight Enter to that row without a new choice.
    if(scopeChanged)view.lost=false;
    else if(!view.busy&&view.selected&&!retained)view.lost=true;
    const reading=refresh&&!view.busy&&retained&&readingPosition(view);
    const anchor=reading&&entries.find(entry=>sameTab(entry,reading.entry));
    const firstAvailable=view.available[0];
    // A switch temporarily disables the whole roster. Keep the requested
    // target until the settled roster can validate it for a retry.
    if(view.busy)view.selected=entries.find(entry=>sameTab(entry,view.selected))??view.selected;
    else view.selected=retainedFocus??retained??entries.find(entry=>entry.current&&entry.available)??firstAvailable??null;
    const token={};view.render=token;view.entries=entries;
    announcement.textContent='';
    results.replaceChildren();
    for(const entry of entries){
      const item=document.createElement('li'),button=document.createElement('button');
      button.type='button';button.dataset.tabId=String(entry.id);
      setHighlight(button,entry===view.selected);
      entry.label=labelResult(button,entry);
      button.setAttribute('aria-current',String(entry.current));
      button.addEventListener('click',()=>choose(view,entry,token));
      button.addEventListener('focus',()=>{
        if(active===view&&view.render===token&&!button.disabled)highlight(view,entry);
      });
      entry.button=button;item.append(button);results.append(item);
    }
    controls(view);
    // Disabling the query or replacing a pressed result can move focus to
    // the document body. Keep Escape in the dialog while the switch awaits.
    if(view.busy&&isFocused()&&document.activeElement!==dismiss)dialog.focus({preventScroll:true});
    if(focused&&!view.busy&&isFocused())(retainedFocus?.button??query).focus({preventScroll:true});
    if(anchor){
      results.scrollTop+=anchor.button.getBoundingClientRect().top-results.getBoundingClientRect().top-reading.top;
    }else if(reading)results.scrollTop=reading.scroll;
    else revealChoice();
  }
  async function choose(view,entry,token){
    if(!isFocused()||!dialog.open||active!==view||view.busy||input.composing||selecting||view.render!==token||!entry.available||query.value!==view.text)return false;
    highlight(view,entry); // A pointer click need not focus the button.
    let row;
    try{row=resolve(view,entry);}catch(error){view.error=String(error?.message??error);render(view);return false;}
    const noun=view.panes?'pane':'tab';
    if(!row){view.error=`The selected ${noun} changed or is unavailable. Choose it again.`;render(view);return false;}
    view.busy=true;selecting=view;view.error=null;render(view);
    try{
      const selected=await selectTab(row,view.panes);
      if(!dialog.open||active!==view)return false;
      if(selected===false){view.error=`The terminal ${noun} could not be selected.`;return false;}
      close();if(isFocused())onSelected();return true;
    }catch(error){
      if(active===view)view.error=String(error?.message??error);
      return false;
    }finally{
      if(selecting===view)selecting=null;
      if(active&&dialog.open){
        active.busy=false;render(active);
        if(isFocused())query.focus();
      }
    }
  }
  function refresh(){if(active&&dialog.open)render(active,{refresh:true});}
  function setScope(view,expand){
    view.panes=!!listPanes&&expand;
    tabs.setAttribute('aria-pressed',String(!view.panes));
    panes.setAttribute('aria-pressed',String(view.panes));
    query.setAttribute('aria-label',view.panes?'Find a terminal pane':'Find a terminal tab');
    results.setAttribute('aria-label',view.panes?'Matching panes':'Matching tabs');
    query.placeholder=view.panes?'Search panes, panes:2+ or -is:active…':'Search tabs, is:private or is:pinned…';
  }
  function changeScope(expand){
    const view=active;
    if(!isFocused()||!dialog.open||!view||!listPanes||view.busy||input.composing||query.value!==view.text)return;
    query.focus();
    if(view.panes===expand)return;
    // Keep the committed query, but retire the old result buttons even if
    // the other roster contains the same attachment and display title.
    setScope(view,expand);
    view.error=null;
    render(view,{scopeChanged:true});
  }
  function open(expand=false,initialQuery=''){
    // Native close events are queued. Reopening in the same turn must
    // still start a fresh view and retire outstanding preedit callbacks.
    if(!dialog.open)retire();
    if(!active){
      query.value=initialQuery;
      active={selected:null,lost:false,entries:[],busy:selecting!==null,error:null,text:query.value,filter:tabQuery(query.value)};
      setScope(active,expand);
    }
    if(!dialog.open)dialog.showModal();
    render(active,{refresh:true});if(!active.busy)query.focus();
  }
  function applyInput(){
    if(!dialog.open||!active||active.busy)return;
    // Canceled preedit and duplicate commits keep unchanged buttons attached.
    // Recheck the live roster before enabling them in case privacy changed.
    if(query.value===active.text){
      refresh();
      controls(active);
      return;
    }
    active.text=query.value;
    active.filter=tabQuery(active.text);
    active.selected=null;active.lost=false;active.error=null;
    render(active);
  }
  document.defaultView?.addEventListener('blur',()=>{
    windowFocused=false;heldActions.clear();
    if(active&&dialog.open)controls(active);
  });
  document.defaultView?.addEventListener('focus',()=>{
    windowFocused=true;
    if(active&&dialog.open){refresh();controls(active);}
  });
  dialog.addEventListener('keydown',event=>{
    const view=active;
    if(!isFocused()||!view)return;
    if(input.composing||event.isComposing||event.keyCode===229||event.key==='Process'){
      heldActions.holdComposition(event);
      return;
    }
    if(event.defaultPrevented||event.altKey||event.metaKey||event.getModifierState?.('AltGraph'))return;
    // Keep editing and navigation repeats in this dialog. Even with no
    // selection or a switch pending, a held Enter must not reach the PTY.
    if(event.key==='Enter'&&event.repeat)return event.preventDefault();
    if(!event.repeat)heldActions.hold(event,{allowRepeat:event.key!=='Enter'});
    if(event.key==='Escape'&&!event.ctrlKey){
      event.preventDefault();
      if(!event.repeat){heldActions.hold(event);close();}
      return;
    }
    const backTab=event.key==='ISOLeftTab'||event.key==='ISO_Left_Tab';
    const tab=event.key==='Tab'||event.code==='Tab'||backTab;
    if(tab&&!event.ctrlKey){
      // Keep native focus order within the picker. At its edges WebKit
      // can otherwise leave the document, disabling all live results.
      const first=view.busy?dismiss:listPanes?tabs:query;
      const reverse=event.shiftKey||backTab;
      if(event.target===dialog||event.target===(reverse?first:dismiss)){
        event.preventDefault();
        (reverse?dismiss:first).focus();
      }
      return;
    }
    if(view.busy||query.value!==view.text)return;
    let key=event.key;
    if(event.ctrlKey){
      if(tab&&listPanes){
        event.preventDefault();
        if(!event.repeat){heldActions.hold(event);changeScope(!view.panes);}
        return;
      }
      if(event.shiftKey)return;
      if(key.toLowerCase()==='f'){
        event.preventDefault();
        heldActions.hold(event);query.focus();query.select();
        return;
      }
      if(key.toLowerCase()==='n')key='ArrowDown';
      else if(key.toLowerCase()==='p')key='ArrowUp';
      else if(key!=='Home'&&key!=='End')return;
    }
    const arrow=key==='ArrowDown'||key==='ArrowUp';
    const paging=key==='PageDown'||key==='PageUp';
    const edge=key==='Home'||key==='End';
    if(arrow||paging||edge){
      const available=view.available;
      const inQuery=event.target===query||event.target===dialog;
      const focused=!inQuery&&available.find(entry=>entry.button===event.target);
      if(!inQuery&&!focused||edge&&!focused&&!event.ctrlKey||!arrow&&event.shiftKey)return;
      event.preventDefault();
      if(event.ctrlKey)heldActions.hold(event,{allowRepeat:arrow});
      if(!available.length)return;
      const index=available.indexOf(focused||view.selected);
      const step=key==='ArrowDown'||key==='PageDown'?1:-1;
      const next=available[edge?(key==='Home'?0:available.length-1):
        paging?pageIndex(available,index,step,results.clientHeight,entry=>entry.button):
          (index+step+available.length)%available.length];
      highlight(view,next);
      if(focused)next.button.focus({preventScroll:true});
      else announcement.textContent=next.label;
      revealChoice();
    }else if(event.key==='Enter'&&(event.target===query||event.target===dialog)){
      event.preventDefault();
      if(view.selected&&!view.lost)void choose(view,view.selected,view.render);
    }
  });
  tabs.addEventListener('click',()=>changeScope(false));
  panes.addEventListener('click',()=>changeScope(true));
  dismiss.addEventListener('click',close);
  dialog.addEventListener('cancel',event=>{event.preventDefault();if(!input.composing)close();});
  dialog.addEventListener('close',()=>{if(!dialog.open)retire();});
  return {open,refresh,close};
}
