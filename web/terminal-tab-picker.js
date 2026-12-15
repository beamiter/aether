// This picker carries in-memory identity only. It creates no terminal authority
// and asks the owning workspace to perform every actual tab switch.
export function installTerminalTabPicker(document,{listTabs,selectTab,onSelected=()=>{}}) {
  const dialog=document.querySelector('#terminal-tab-picker');
  const query=document.querySelector('#terminal-tab-picker-query');
  const results=document.querySelector('#terminal-tab-picker-results');
  const status=document.querySelector('#terminal-tab-picker-status');
  const dismiss=document.querySelector('#terminal-tab-picker-close');
  let active=null,selecting=null;
  const heldActions=new Set();
  const physicalKey=event=>event.code&&event.code!=='Unidentified'?event.code:event.key;
  const identity=row=>row.target===undefined||row.target===null?row:row.target;
  const validId=id=>typeof id==='string'&&id.length>0&&id.length<=256||Number.isSafeInteger(id)&&id>=0;

  function roster(){
    const rows=listTabs();
    if(!Array.isArray(rows)||rows.length>256||new Set(rows.map(row=>row?.id)).size!==rows.length||
        rows.some(row=>!row||!validId(row.id)||typeof row.title!=='string'||row.title.length>1024||
          !['local','ssh','docker','remote'].includes(row.kind)||typeof row.current!=='boolean'||typeof row.available!=='boolean')){
      throw Error('The terminal tab list is unavailable.');
    }
    return rows;
  }
  function capture(row){
    return {id:row.id,kind:row.kind,target:identity(row),title:row.title,directory:row.directory??'',
      mode:modeLabel(row),current:row.current,available:row.available};
  }
  function modeLabel(row){
    if(row.kind!=='local'||!['shell','block','unified','chat'].includes(row.presentation))return '';
    return row.presentation[0].toUpperCase()+row.presentation.slice(1);
  }
  function sameTab(entry,other){
    return other&&entry.id===other.id&&entry.kind===other.kind&&entry.target===other.target;
  }
  function resolve(entry){
    const row=roster().find(row=>row.id===entry.id);
    return row&&row.kind===entry.kind&&identity(row)===entry.target&&row.available?row:null;
  }
  function close(){
    active=null;query.disabled=false;
    if(dialog.open)dialog.close();
  }
  function highlight(view,entry){
    if(view.selected===entry)return;
    if(view.selected)view.selected.button.dataset.selected='false';
    view.selected=entry;
    entry.button.dataset.selected='true';
  }
  function page(available,index,step){
    // Measure rendered rows so wrapped labels and disabled tabs take up
    // their actual space. Always move at least one choice when possible.
    const origin=available[index].button.offsetTop,height=results.clientHeight;
    let next=index;
    while(available[next+step]){
      const distance=Math.abs(available[next+step].button.offsetTop-origin);
      if(next!==index&&distance>height)break;
      next+=step;
    }
    return available[next];
  }
  function render(view,refresh=false){
    if(active!==view)return;
    let rows,rosterError=null;
    try{rows=roster();}catch(error){rows=[];rosterError=String(error?.message??error);}
    const words=String(query.value??'').slice(0,512).toLocaleLowerCase().split(/\s+/u).filter(Boolean);
    const numbered=words.length===3&&words[0]==='local'&&words[1]==='shell'&&/^[1-9]\d*$/.test(words[2]);
    const entries=rows.filter(row=>{
      // The local shell number stays searchable after the title becomes a
      // directory or process name. Never derive it from a private title.
      if(numbered)return row.kind==='local'&&row.localNumber===Number(words[2]);
      const label=[row.title,row.kind,row.directory,modeLabel(row)].join(' ').toLocaleLowerCase();
      return words.every(word=>label.includes(word));
    }).map(capture);
    // Terminal chrome updates can arrive while a result is focused or pressed.
    if(refresh&&rosterError===view.rosterError&&entries.length===view.entries.length&&entries.every((entry,index)=>{
      const previous=view.entries[index];
      return sameTab(entry,previous)&&entry.title===previous.title&&entry.directory===previous.directory&&entry.mode===previous.mode&&entry.current===previous.current&&entry.available===previous.available;
    }))return;
    if(refresh)view.error=null;
    view.rosterError=rosterError;
    const focused=view.entries.find(entry=>entry.button===document.activeElement);
    const retainedFocus=entries.find(entry=>entry.available&&sameTab(entry,focused));
    const retained=entries.find(entry=>entry.available&&sameTab(entry,view.selected));
    view.available=entries.filter(entry=>entry.available);
    const firstAvailable=view.available[0];
    view.selected=retainedFocus??retained??entries.find(entry=>entry.current&&entry.available)??firstAvailable??null;
    const token={};view.render=token;view.entries=entries;
    results.replaceChildren();
    query.disabled=view.busy;
    for(const entry of entries){
      const item=document.createElement('li'),button=document.createElement('button');
      button.type='button';button.dataset.tabId=String(entry.id);button.dataset.selected=String(entry===view.selected);
      button.textContent=[entry.title,entry.directory,entry.mode,{ssh:'SSH',docker:'Docker',remote:'Remote',local:'Local'}[entry.kind],entry.current?'Current':'',entry.available?'':'Unavailable'].filter(Boolean).join(' · ');
      button.disabled=view.busy||!entry.available;
      button.setAttribute('aria-current',String(entry.current));
      button.addEventListener('click',()=>choose(view,entry,token));
      button.addEventListener('focus',()=>{
        if(active===view&&view.render===token&&!button.disabled)highlight(view,entry);
      });
      entry.button=button;item.append(button);results.append(item);
    }
    status.textContent=rosterError??view.error??(view.busy?'Switching terminal tab…':entries.length?`${entries.length} matching tabs.${firstAvailable?'':' No tabs are currently available.'}`:'No matching tabs.');
    if(focused&&!view.busy)(retainedFocus?.button??query).focus({preventScroll:true});
    if(!view.busy)view.selected?.button.scrollIntoView?.({block:'nearest'});
  }
  async function choose(view,entry,token){
    if(active!==view||view.busy||selecting||view.render!==token)return false;
    let row;
    try{row=resolve(entry);}catch(error){view.error=String(error?.message??error);render(view);return false;}
    if(!row){view.error='The selected tab changed or is unavailable. Choose it again.';render(view);return false;}
    view.busy=true;selecting=view;view.error=null;render(view);
    try{
      const selected=await selectTab(row);
      if(active!==view)return false;
      if(selected===false){view.error='The terminal tab could not be selected.';return false;}
      close();onSelected();return true;
    }catch(error){
      if(active===view)view.error=String(error?.message??error);
      return false;
    }finally{
      if(selecting===view)selecting=null;
      if(active){active.busy=false;render(active);query.focus();}
    }
  }
  function refresh(){if(active)render(active,true);}
  function open(){
    if(!active){active={selected:null,entries:[],busy:selecting!==null,error:null};query.value='';}
    if(!dialog.open)dialog.showModal();
    render(active,true);if(!active.busy)query.focus();
  }
  query.addEventListener('input',()=>{if(active&&!active.busy){active.selected=null;active.error=null;render(active);}});
  // The picker can close before the key is released. Keep its repeats out of
  // the newly focused terminal until that same physical key is lifted.
  document.addEventListener('keydown',event=>{
    const key=physicalKey(event);
    if(!event.repeat)heldActions.delete(key);
    else if(heldActions.has(key))event.preventDefault();
  },true);
  document.addEventListener('keyup',event=>heldActions.delete(physicalKey(event)),true);
  document.defaultView?.addEventListener('blur',()=>heldActions.clear());
  dialog.addEventListener('keydown',event=>{
    const view=active;
    if(!view||event.defaultPrevented||event.isComposing||event.keyCode===229||event.ctrlKey||event.altKey||event.metaKey)return;
    if(event.key==='Escape'){
      event.preventDefault();
      if(!event.repeat){heldActions.add(physicalKey(event));close();}
      return;
    }
    if(view.busy)return;
    const arrow=event.key==='ArrowDown'||event.key==='ArrowUp';
    const paging=event.key==='PageDown'||event.key==='PageUp';
    const edge=event.key==='Home'||event.key==='End';
    if(arrow||paging||edge){
      const available=view.available;
      const inQuery=event.target===query||event.target===dialog;
      const focused=!inQuery&&available.find(entry=>entry.button===event.target);
      if(!inQuery&&!focused||edge&&!focused||!arrow&&event.shiftKey)return;
      event.preventDefault();
      if(!available.length)return;
      const index=available.indexOf(focused||view.selected);
      const step=event.key==='ArrowDown'||event.key==='PageDown'?1:-1;
      const next=edge?available[event.key==='Home'?0:available.length-1]:
        paging?page(available,index,step):available[(index+step+available.length)%available.length];
      highlight(view,next);
      if(focused)next.button.focus({preventScroll:true});
      next.button.scrollIntoView?.({block:'nearest'});
    }else if(event.key==='Enter'){
      const useSelection=event.target===query||event.target===dialog;
      const nativeButton=event.target===dismiss||view.entries.some(entry=>entry.button===event.target&&!entry.button.disabled);
      if(!useSelection&&!nativeButton)return;
      if(useSelection||event.repeat)event.preventDefault();
      if(event.repeat||useSelection&&!view.selected)return;
      heldActions.add(physicalKey(event));
      if(useSelection)void choose(view,view.selected,view.render);
    }
  });
  dismiss.addEventListener('click',close);
  dialog.addEventListener('cancel',event=>{event.preventDefault();close();});
  dialog.addEventListener('close',()=>{if(!dialog.open){active=null;query.disabled=false;}});
  return {open,refresh,close};
}
