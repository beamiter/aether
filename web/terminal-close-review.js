import {holdReviewKey} from './shortcut-settings.js';

// Match every visible pane to its checked attachment by position. Labels
// and job descriptions are display text only, never part of the approval.
function showPanes(document,detail,panes){
  const make=(tag,cls,text)=>{
    const element=document.createElement(tag);
    element.className=cls;
    if(text!==undefined)element.textContent=text;
    return element;
  };
  const count=panes.length, busy=panes.filter(pane=>pane.work.requires_confirmation).length;
  const summary=make('p','close-summary',
    count===1?'Closing this pane may stop running work.':
      `Closing ${count} panes may stop work in ${busy} of them.`);
  const list=make('ul','close-panes');
  list.tabIndex=0;
  list.setAttribute('aria-label','Panes to close');
  for(const {label,tab,source,work} of panes){
    const row=make('li','close-pane');
    const review=work.requires_confirmation;
    row.dataset.review=review?'required':'clear';
    const content=make('div','close-pane-body');
    const location=make('div','close-pane-location',source);
    if(tab&&tab!==label)location.append(make('bdi','close-pane-tab',' · '+tab));
    content.append(location);
    content.append(make('bdi','close-pane-name',label));
    if(review)content.append(make('span','close-pane-reason',' — '+work.description));
    row.append(content);
    row.append(make('span','close-pane-state',review?'Review':
      work.reason==='exited'?'Exited':work.reason==='idle'?'Idle':'No review'));
    list.append(row);
  }
  detail.replaceChildren(summary,list);
}

// A review authorizes one exact visible attachment. It never stores input or
// mutates the terminal while the user is deciding.
export function installTerminalCloseReview(document,{isCurrent,holdKey}) {
  const dialog=document.querySelector('#terminal-close-review');
  const title=document.querySelector('#terminal-close-title');
  const cancel=document.querySelector('#terminal-close-cancel');
  const confirm=document.querySelector('#terminal-close-confirm');
  const detail=document.querySelector('#terminal-close-detail');
  let pending=null;
  function finish(approved){
    const current=pending;
    if(!current)return;
    pending=null;
    if(dialog.open)dialog.close();
    detail.textContent='';
    current.resolve(approved&&isCurrent(current.target));
  }
  dialog.addEventListener('keydown',event=>{
    if(event.key==='Escape'||event.target===cancel||event.target===confirm)holdReviewKey(event,holdKey);
  });
  cancel.addEventListener('click',()=>finish(false));
  confirm.addEventListener('click',()=>finish(true));
  dialog.addEventListener('cancel',event=>{event.preventDefault();finish(false);});
  // A close event from a previous review may arrive after a new request.
  dialog.addEventListener('close',()=>{if(!dialog.open)finish(false);});
  return {
    request(target,activity){
      finish(false);
      if(!isCurrent(target))return Promise.resolve(false);
      const batch=Array.isArray(target.owners);
      title.textContent=target.review?.title??(batch?'Close marked tabs with running work?':'Close terminal with running work?');
      confirm.textContent=target.review?.confirm??(batch?'Close marked tabs':'Close terminal');
      if((batch||target.workspace)&&Array.isArray(activity?.panes))showPanes(document,detail,activity.panes);
      else detail.textContent=typeof activity?.description==='string'?activity.description:
        activity?.running===true?'This terminal has running work. Closing it may stop that work.':
          'Running work could not be checked. Closing this terminal may stop work.';
      const result=new Promise(resolve=>{pending={target,resolve};});
      try{
        dialog.showModal();
        cancel.focus();
      }catch(error){
        finish(false);
        return Promise.reject(error);
      }
      return result;
    },
    refresh(){if(pending&&!isCurrent(pending.target))finish(false);},
    cancel:()=>finish(false),
  };
}

export const sameCloseOwner=(a,b)=>!!a&&!!b&&a.session===b.session&&a.epoch===b.epoch&&a.generation===b.generation;
export const sameWorkspaceCloseTarget=(a,b)=>a?.kind===b?.kind&&a?.view_id===b?.view_id&&sameCloseOwner(a?.owner,b?.owner);

export function acceptWorkspaceClosePreparation(value,targets,active){
  if(!Array.isArray(value?.targets)||value.targets.length!==targets.length||!targets.every((target,index)=>{
    const received=value.targets[index];
    if(target.kind==='ssh'||target.owner===active)return sameWorkspaceCloseTarget(received,target);
    const reported=received?.owner,expected=target.owner;
    return received?.kind==='local'&&reported?.session===expected.session&&reported.epoch===expected.epoch&&
      Number.isInteger(reported.generation)&&reported.generation>=expected.generation&&reported.generation<=0xffffffff;
  }))throw Error('The workspace panes changed before close review.');
  const owners=value.targets.map(target=>target.owner);
  acceptMarkedClosePreparation({...value,targets:owners},owners);
  return value;
}

export function acceptWorkspaceCloseResult(value,targets){
  if(!Array.isArray(value?.closed)||!Array.isArray(value.failures)||!Array.isArray(value.cleanup_pending)||
      value.closed.length+value.failures.length!==targets.length||
      value.failures.some(item=>typeof item?.error!=='string'||item.error.length>1024)||
      !Array.isArray(value.warnings)||value.warnings.length>value.closed.length||value.warnings.some((item,index)=>
        typeof item?.error!=='string'||item.error.length>1024||!value.closed.some(target=>sameWorkspaceCloseTarget(item.target,target))||
        value.warnings.slice(0,index).some(before=>sameWorkspaceCloseTarget(before.target,item.target)))){
    throw Error('The close result did not identify the exact workspace panes.');
  }
  const receipts=[...value.closed,...value.failures.map(item=>item.target)];
  if(!targets.every(target=>receipts.filter(receipt=>sameWorkspaceCloseTarget(receipt,target)).length===1)||
      value.cleanup_pending.length>value.closed.length||value.cleanup_pending.some((target,index)=>
        !value.closed.some(item=>sameWorkspaceCloseTarget(item,target))||
        value.cleanup_pending.slice(0,index).some(item=>sameWorkspaceCloseTarget(item,target)))){
    throw Error('The close result did not identify the exact workspace panes.');
  }
  return value;
}

export function acceptMarkedCloseOwners(value,owners,active){
  if(!Array.isArray(value)||value.length!==owners.length||!owners.every((owner,index)=>{
    const next=value[index];
    return next?.session===owner.session&&next.epoch===owner.epoch&&Number.isInteger(next.generation)&&
      next.generation>=owner.generation&&next.generation<=0xffffffff&&
      (owner!==active||sameCloseOwner(next,active));
  }))throw Error('The marked terminal attachments changed before Close.');
  return value;
}

// A missing or contradictory classification must never skip the dialog.
const reviewReasons=new Set(['foreground_job','attached_job','explicit_command','replaced_shell','pending_input','unknown']);
function validCloseWork(work){
  const clear=work.reason==='idle'||work.reason==='exited';
  return (clear||reviewReasons.has(work.reason))&&work.requires_confirmation===!clear&&
    typeof work.description==='string'&&work.description.length<=512&&work.description.trim().length>0&&
    !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(work.description);
}

export function acceptMarkedClosePreparation(value,owners){
  if(typeof value?.token!=='string'||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value.token)||
      !Array.isArray(value.targets)||value.targets.length!==owners.length||
      !Array.isArray(value.work)||value.work.length!==owners.length||
      typeof value.requires_confirmation!=='boolean'||
      !owners.every((owner,index)=>{
        const work=value.work[index];
        return sameCloseOwner(value.targets[index],owner)&&sameCloseOwner(work?.owner,owner)&&validCloseWork(work);
      })||value.requires_confirmation!==value.work.some(work=>work.requires_confirmation)){
    throw Error('The marked-tab close review changed. No approval was applied.');
  }
  return value;
}

export function acceptMarkedCloseResult(value,owners){
  if(!Array.isArray(value?.closed)||!Array.isArray(value.failures)||!Array.isArray(value.cleanup_pending)||
      value.closed.length+value.failures.length!==owners.length||
      value.failures.some(item=>typeof item?.error!=='string'||item.error.length>1024)){
    throw Error('The result did not identify the exact marked tabs.');
  }
  const receipts=[...value.closed,...value.failures.map(item=>item.owner)];
  if(!owners.every(owner=>receipts.filter(receipt=>sameCloseOwner(receipt,owner)).length===1)||
      value.cleanup_pending.length>value.closed.length||
      value.cleanup_pending.some((item,index)=>!value.closed.some(owner=>sameCloseOwner(owner,item))||
        value.cleanup_pending.slice(0,index).some(owner=>sameCloseOwner(owner,item)))){
    throw Error('The result did not identify the exact marked tabs.');
  }
  return value;
}
