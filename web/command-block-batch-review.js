import {MAX_COMMAND_BLOCKS as MAX_RECORDS} from './command-block-navigation.js';
// A longer history does not raise the byte limit for clipboard or PTY delivery.
const MAX_BATCH_BYTES=8*16*1024+7;
const decimal=value=>typeof value==='string'&&/^[1-9][0-9]{0,19}$/.test(value)&&BigInt(value)<=0xffffffffffffffffn;
export const validBatchText=text=>typeof text==='string'&&text.length>0&&!text.includes('\0')&&
  !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(text)&&
  new TextEncoder().encode(text).length<=MAX_BATCH_BYTES;

export function installCommandBlockBatchReview(document,{getOwner,isCurrent,verifyCopy,copyText,insert,holdKey,onInserted=()=>{}}){
  const node=suffix=>document.querySelector(`#command-block-batch-review${suffix?'-'+suffix:''}`);
  const dialog=node(''),commands=node('commands'),status=node('status'),copy=node('copy'),submit=node('insert'),dismiss=node('close');
  let active=null,inserting=false,copying=false;
  const signature=owner=>owner&&`${owner.session}:${owner.epoch}:${owner.generation}`;
  function current(view){
    if(!view||active!==view||!dialog.open||getOwner()!==view.owner||signature(view.owner)!==view.ownerSignature)return false;
    try{return isCurrent(view.records,view.owner)===true;}catch{return false;}
  }
  function controls(){
    const enabled=current(active);
    copy.disabled=!enabled||copying||inserting;
    submit.disabled=!enabled||!active.canInsert||copying||inserting;
  }
  function close({restoreFocus=true}={}){
    const view=active;active=null;
    commands.value='';copy.disabled=submit.disabled=true;
    if(dialog.open)dialog.close();
    if(restoreFocus&&view?.origin?.isConnected!==false)view?.origin?.focus?.();
  }
  function invalidate(){
    if(!active)return;
    active=null;commands.value='';copy.disabled=submit.disabled=true;
    status.textContent='The selected command records changed. Close this review and select them again.';
  }
  function open({owner,records,text,ticket=null,insertMode='full',canInsert=true,reason=null}){
    if(inserting||copying)return false;
    let previous=0n;
    if(!owner||getOwner()!==owner||!Array.isArray(records)||!records.length||records.length>MAX_RECORDS||!validBatchText(text)||
      !['first','full'].includes(insertMode)||typeof canInsert!=='boolean'||(reason!==null&&typeof reason!=='string'))return false;
    const selected=[];
    for(const record of records){
      if(!record||!decimal(record.sequence)||typeof record.revision!=='string'||!/^[a-f0-9]{64}$/.test(record.revision)||BigInt(record.sequence)<=previous)return false;
      previous=BigInt(record.sequence);selected.push(Object.freeze({sequence:record.sequence,revision:record.revision}));
    }
    const view={owner,ownerSignature:signature(owner),records:Object.freeze(selected),text,ticket,insertMode,canInsert,origin:document.activeElement};
    try{if(isCurrent(view.records,owner)!==true)return false;}catch{return false;}
    active=view;commands.value=text;
    submit.textContent=insertMode==='first'?'Insert first command · not run':'Insert into prompt · not run';
    const count=`${records.length} ${records.length===1?'command':'commands'}.`;
    const scope=insertMode==='first'?'The prompt can receive the first command. Copy complete batch to reuse every command.':'The prompt receives the commands for editing.';
    status.textContent=`${count} ${canInsert?scope:reason||'Insertion is unavailable for the current prompt.'}`;
    if(!dialog.open)dialog.showModal();
    controls();dismiss.focus();return true;
  }
  async function copyBatch(){
    const view=active;if(copying||inserting||!current(view)){if(view)invalidate();return false;}
    copying=true;controls();
    try{
      if(verifyCopy&&await verifyCopy(view)!==true)throw Error('The selected command records changed. Review them again.');
      if(!current(view))return false;
      if(await copyText(view.text)===false)throw Error('The complete batch could not be copied.');
      if(!current(view))return false;
      status.textContent='Complete batch copied.';return true;
    }catch(error){if(current(view))status.textContent=String(error?.message??error);return false;}
    finally{copying=false;controls();}
  }
  async function insertBatch(){
    const view=active;if(inserting||copying||!current(view)){if(view)invalidate();return false;}
    if(!view.canInsert)return false;
    inserting=true;controls();status.textContent='Inserting at the shell prompt…';
    try{
      const payload={owner:view.owner,records:view.records,text:view.text};
      if(view.ticket!==null)payload.ticket=view.ticket;
      const accepted=await insert(payload);
      if(!current(view))return false;
      if(accepted!==true)throw Error('The batch was not inserted. Check the current shell prompt and review again.');
      close({restoreFocus:false});onInserted(view.insertMode);return true;
    }catch(error){
      if(current(view)){view.canInsert=false;status.textContent=String(error?.message??error);}
      return false;
    }
    finally{inserting=false;controls();}
  }
  copy.addEventListener('click',()=>void copyBatch());
  submit.addEventListener('click',()=>void insertBatch());
  dismiss.addEventListener('click',()=>close());
  dialog.addEventListener('cancel',event=>{event.preventDefault();close();});
  dialog.addEventListener('close',()=>{
    if(dialog.open)return; // A newer review opened before the queued close event.
    active=null;commands.value='';copy.disabled=submit.disabled=true;
  });
  dialog.addEventListener('keydown',event=>{
    if(event.defaultPrevented||event.isComposing||event.keyCode===229)return;
    if(event.key==='Enter'){event.preventDefault();event.stopPropagation?.();}
    else if(event.key==='Escape'){
      event.preventDefault();event.stopPropagation?.();
      if(!event.repeat){holdKey?.(event);close();}
    }
  });
  return {open,invalidate,close};
}
