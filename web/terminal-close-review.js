// A review authorizes one exact visible attachment. It never stores input or
// mutates the terminal while the user is deciding.
export function installTerminalCloseReview(document,{isCurrent}) {
  const dialog=document.querySelector('#terminal-close-review');
  const cancel=document.querySelector('#terminal-close-cancel');
  const confirm=document.querySelector('#terminal-close-confirm');
  const detail=document.querySelector('#terminal-close-detail');
  let pending=null;
  function finish(approved){
    const current=pending;
    if(!current)return;
    pending=null;
    if(dialog.open)dialog.close();
    current.resolve(approved&&isCurrent(current.target));
  }
  cancel.addEventListener('click',()=>finish(false));
  confirm.addEventListener('click',()=>finish(true));
  dialog.addEventListener('cancel',event=>{event.preventDefault();finish(false);});
  dialog.addEventListener('close',()=>finish(false));
  return {
    request(target,activity){
      finish(false);
      if(!isCurrent(target))return Promise.resolve(false);
      detail.textContent=typeof activity?.description==='string'?activity.description:
        activity?.running===true?'This terminal has running work. Closing it may stop that work.':
          'Running work could not be checked. Closing this terminal may stop work.';
      return new Promise(resolve=>{
        pending={target,resolve};dialog.showModal();cancel.focus();
      });
    },
    refresh(){if(pending&&!isCurrent(pending.target))finish(false);},
    cancel:()=>finish(false),
  };
}
