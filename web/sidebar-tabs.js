import {captureHeldKeys} from './shortcut-settings.js';
import {pageIndex} from './list-page.js';

// Titles are display-only. A duplicate suffix never participates in PTY identity
// or the layout checkpoint, and private tabs must not be matched by directory.
export function distinguishTabs(tabs) {
  const counts=new Map(), seen=new Map();
  for(const {title} of tabs)counts.set(title,(counts.get(title)??0)+1);
  for(const tab of tabs){
    if(counts.get(tab.title)<2)continue;
    const index=(seen.get(tab.title)??0)+1;
    seen.set(tab.title,index);
    tab.title+=' · '+index;
  }
  return tabs;
}

export function setTabLabel(button, label, directory, fields={}) {
  if(button.textContent!==label)button.textContent=label;
  if(directory){
    if(button.dataset.directory!==directory)button.dataset.directory=directory;
  }else if(button.dataset.directory)delete button.dataset.directory;
  const title=directory&&!label.includes(directory)?label+'\n'+directory:label;
  if(button.title!==title)button.title=title;
  // The filter can see only these public fields. Clear stale mode and
  // number hints as soon as a tab becomes private, even in a hidden list.
  const data=button.dataset;
  for(const name of ['kind','presentation','localNumber','pinned','marked','split','private','paneCount','unavailable']){
    const value=fields[name];
    if(value==null){
      if(data[name]!==undefined)delete data[name];
    }else if(data[name]!==String(value))data[name]=String(value);
  }
}

export function installSidebarTabs(document, openPicker, groupOf) {
  const get=id=>document.getElementById(id);
  const viewport=get('workspace-group-tabs'), list=get('workspace-group-tab-list');
  const picker=get('tab-list-open'), count=picker.querySelector('span');
  const sidebar=get('terminal-sidebar'), field=get('terminal-filter');
  const header=document.querySelector?.('.sidebar-head');
  const held=captureHeldKeys(document);
  let selected=null,firstButton;
  // Keep only IDs of visited groups. Fetch the current pane and attachment
  // from the live roster each time, including after a split or SSH reconnect.
  let visits=[];
  // A pane can move between tabs. Remember only its runtime key, and
  // restrict lookups to the available panes in the current split.
  const paneVisits=[];
  function remember(entries){
    const retained=new Set(entries.map(entry=>entry.id));
    const current=entries.find(entry=>entry.current&&entry.available);
    visits=visits.filter(id=>retained.has(id)&&id!==current?.id);
    if(current)visits.unshift(current.id);
    if(!groupOf)return;
    for(let i=paneVisits.length-1;i>=0;i--){
      const key=paneVisits[i];
      if(!groupOf(key)||key===current?.key&&i>0)paneVisits.splice(i,1);
    }
    if(current&&paneVisits[0]!==current.key)paneVisits.unshift(current.key);
  }
  const enabled=button=>button&&!button.disabled&&!button.hidden;
  const focused=()=>document.activeElement?.parentElement===list?document.activeElement:null;
  // Keep the controls below a long list one Tab away. Filtering can
  // hide the current tab without updating the workspace roster.
  function tabStops(){
    const buttons=Array.from(list.children??[]);
    const stop=[focused(),selected].find(enabled)??buttons.find(enabled);
    for(const button of buttons){
      const index=button===stop?0:-1;
      if(button.tabIndex!==index)button.tabIndex=index;
    }
  }
  function reveal(){
    const choice=focused()??(document.activeElement===field?list.querySelector('[data-filter-selected=true]'):null);
    const target=choice??selected;
    if(!target||target.hidden||!viewport.clientHeight)return;
    if(viewport.scrollHeight>viewport.clientHeight){
      const top=viewport.getBoundingClientRect().top+viewport.clientTop;
      const row=target.getBoundingClientRect();
      const delta=row.top<top?row.top-top:Math.max(0,row.bottom-top-viewport.clientHeight);
      if(delta)viewport.scrollTop+=delta>0?Math.ceil(delta):Math.floor(delta);
    }
    // Keyboard focus must also clear the outer sidebar's sticky header.
    if(choice&&header){
      const row=target.getBoundingClientRect();
      const bounds=sidebar.getBoundingClientRect();
      const top=Math.max(header.getBoundingClientRect().bottom,bounds.top);
      const bottom=bounds.bottom;
      if(row.top<top)sidebar.scrollTop-=Math.ceil(top-row.top);
      else if(row.bottom>bottom)sidebar.scrollTop+=Math.ceil(row.bottom-bottom);
    }
  }
  new document.defaultView.ResizeObserver(reveal).observe(viewport);
  const Observe=document.defaultView.MutationObserver;
  if(Observe)new Observe(tabStops).observe(list,{attributes:true,subtree:true,attributeFilter:['hidden','disabled']});
  picker.addEventListener('click',openPicker);
  list.addEventListener('focusin',tabStops);
  list.addEventListener('keydown',event=>{
    if(event.defaultPrevented||event.isComposing||event.keyCode===229||event.getModifierState?.('AltGraph'))return;
    const buttons=[...list.children].filter(enabled);
    const index=buttons.indexOf(event.target);
    if(index<0)return;
    if(event.key==='Enter'){
      // Preserve the button's native first activation. Its repeats must
      // never submit a draft in the terminal that just received focus.
      if(event.repeat)event.preventDefault();
      else held.hold(event);
      return;
    }
    if(event.ctrlKey||event.metaKey||event.altKey||event.shiftKey)return;
    if(event.key==='Escape'&&selected&&!selected.disabled){
      event.preventDefault();
      if(!event.repeat){held.hold(event);selected.click();reveal();}
      return;
    }
    const step=event.key==='PageUp'?-1:event.key==='PageDown'?1:0;
    const next=step?pageIndex(buttons,index,step,viewport.clientHeight,button=>button):
      {Home:0,End:buttons.length-1,ArrowUp:index-1,ArrowDown:index+1}[event.key];
    if(!Number.isInteger(next))return;
    event.preventDefault();
    const tab=buttons[(next+buttons.length)%buttons.length];
    tab.focus({preventScroll:true});
    reveal();
  });
  return {
    recentPane(peers){
      for(const key of paneVisits){
        const peer=peers.find(row=>row.key===key&&!row.current&&row.available);
        if(peer)return peer;
      }
      return null;
    },
    recent(entries){
      if(!entries.some(entry=>entry.current&&entry.available))return null;
      const available=new Map();
      for(const tab of entries)if(!tab.current&&tab.available)available.set(tab.id,tab);
      for(const id of visits)if(available.has(id))return available.get(id);
      return null;
    },
    update(current, entries, ready, previous) {
      if(ready)remember(entries);
      const total=entries.length;
      picker.hidden=total<2&&!entries[0]?.split;
      picker.disabled=!ready;
      if(count.textContent!==String(total))count.textContent=String(total);
      if(selected!==current||firstButton!==list.firstElementChild){
        firstButton=list.firstElementChild;
        selected=current;
        if(ready&&previous&&document.activeElement===document.body&&document.hasFocus()){
          const {groupId,paneKey}=previous.dataset;
          const match=[...list.children].find(button=>button.dataset.groupId===groupId&&button.dataset.paneKey===paneKey);
          if(enabled(match))match.focus({preventScroll:true});
          else if(enabled(picker))picker.focus();
          else get('sidebar-terminals').querySelector('summary')?.focus();
        }
        tabStops();
        // The first tab is already at the start. Leave its initial layout
        // to ResizeObserver instead of forcing it before terminal focus.
        if(total>1)reveal();
      }
    },
  };
}
