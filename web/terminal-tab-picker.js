// This picker carries in-memory identity only. It creates no terminal authority
// and asks the owning workspace to perform every actual tab switch.
export function installTerminalTabPicker(document,{listTabs,selectTab,onSelected=()=>{}}) {
  const dialog=document.querySelector('#terminal-tab-picker');
  const query=document.querySelector('#terminal-tab-picker-query');
  const results=document.querySelector('#terminal-tab-picker-results');
  const status=document.querySelector('#terminal-tab-picker-status');
  const dismiss=document.querySelector('#terminal-tab-picker-close');
  let active=null,selecting=null;
  const identity=row=>row.target===undefined||row.target===null?row:row.target;
  const validId=id=>typeof id==='string'&&id.length>0&&id.length<=256||Number.isSafeInteger(id)&&id>=0;

  function roster(){
    const rows=listTabs();
    if(!Array.isArray(rows)||rows.length>256||new Set(rows.map(row=>row?.id)).size!==rows.length||
        rows.some(row=>!row||!validId(row.id)||typeof row.title!=='string'||row.title.length>1024||
          !['local','ssh'].includes(row.kind)||typeof row.current!=='boolean'||typeof row.available!=='boolean')){
      throw Error('The terminal tab list is unavailable.');
    }
    return rows;
  }
  function capture(row){return {id:row.id,kind:row.kind,target:identity(row),row};}
  function resolve(entry){
    const row=roster().find(row=>row.id===entry.id);
    return row&&row.kind===entry.kind&&identity(row)===entry.target&&row.available?row:null;
  }
  function close(){
    active=null;query.disabled=false;
    if(dialog.open)dialog.close();
  }
  function render(view){
    if(active!==view)return;
    const token={};view.render=token;
    let rows;
    try{rows=roster();}catch(error){rows=[];view.error=String(error?.message??error);}
    const words=String(query.value??'').slice(0,512).toLocaleLowerCase().split(/\s+/u).filter(Boolean);
    view.entries=rows.filter(row=>words.every(word=>`${row.title} ${row.kind}`.toLocaleLowerCase().includes(word))).map(capture);
    const retained=view.entries.find(entry=>entry.id===view.selected&&entry.row.available);
    view.selected=retained?.id??view.entries.find(entry=>entry.row.current&&entry.row.available)?.id??
      view.entries.find(entry=>entry.row.available)?.id??null;
    results.replaceChildren();
    query.disabled=view.busy;
    for(const entry of view.entries){
      const row=entry.row,item=document.createElement('li'),button=document.createElement('button');
      button.type='button';button.dataset.tabId=String(row.id);button.dataset.selected=String(row.id===view.selected);
      button.textContent=[row.title,row.kind==='ssh'?'SSH':'Local',row.current?'Current':'',row.available?'':'Unavailable'].filter(Boolean).join(' · ');
      button.disabled=view.busy||!row.available;
      button.setAttribute('aria-current',row.current?'true':'false');
      button.addEventListener('click',()=>choose(view,entry,token));
      item.append(button);results.append(item);entry.button=button;
    }
    status.textContent=view.error??(view.busy?'Switching terminal tab…':view.entries.length?`${view.entries.length} matching tabs.${view.entries.some(entry=>entry.row.available)?'':' No tabs are currently available.'}`:'No matching tabs.');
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
  function refresh(){if(active){active.error=null;render(active);}}
  function open(){
    if(!active){active={selected:null,entries:[],busy:selecting!==null,error:null};query.value='';}
    if(!dialog.open)dialog.showModal();
    refresh();if(!active.busy)query.focus();
  }
  query.addEventListener('input',()=>{if(active&&!active.busy){active.selected=null;active.error=null;render(active);}});
  dialog.addEventListener('keydown',event=>{
    const view=active;
    if(!view||event.isComposing||event.ctrlKey||event.altKey||event.metaKey)return;
    if(event.key==='Escape'){event.preventDefault();close();return;}
    if(view.busy)return;
    if(event.key==='ArrowDown'||event.key==='ArrowUp'){
      event.preventDefault();
      const available=view.entries.filter(entry=>entry.row.available);
      if(!available.length)return;
      const index=available.findIndex(entry=>entry.id===view.selected),step=event.key==='ArrowDown'?1:-1;
      view.selected=available[(index<0?(step>0?0:available.length-1):(index+step+available.length)%available.length)].id;
      render(view);view.entries.find(entry=>entry.id===view.selected)?.button.scrollIntoView?.({block:'nearest'});
    }else if(event.key==='Enter'&&(event.target===query||event.target===dialog||!event.target)){
      event.preventDefault();
      if(event.repeat)return;
      const entry=view.entries.find(entry=>entry.id===view.selected);
      if(entry)void choose(view,entry,view.render);
    }
  });
  dismiss.addEventListener('click',close);
  dialog.addEventListener('cancel',event=>{event.preventDefault();close();});
  dialog.addEventListener('close',()=>{if(!dialog.open){active=null;query.disabled=false;}});
  return {open,refresh,close};
}
