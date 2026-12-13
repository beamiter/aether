// A catalog is fetched only while this panel is requested. Its rows carry
// native identifiers and content revisions. No provider request or terminal
// input is part of saving, resuming, or forgetting a task.
export function installSavedTasks(document, get, run) {
  const toggle = get('saved-toggle'), panel = get('saved'), list = get('saved-items');
  const save = get('shelve'), refresh = get('saved-refresh'), hint = get('saved-hint');
  let catalog = null, controls = [], selected = null, state = {};

  function reset() {
    catalog = selected = null;
    controls = [];
    list.replaceChildren();
    hint.textContent = '';
    toggle.setAttribute?.('aria-expanded','false');
    panel.hidden = true;
  }
  function update(next) {
    state = next;
    const {locked,hasTurns,edited} = state;
    toggle.disabled = !!locked;
    if(!catalog) return;
    const full = catalog.saved.length >= catalog.capacity;
    save.disabled = locked || !hasTurns || edited || full;
    refresh.disabled = locked;
    for (const {resume,remove,cancel,confirm} of controls) {
      resume.disabled = locked || edited || hasTurns;
      remove.disabled = cancel.disabled = confirm.disabled = locked;
    }
    const message = edited ? 'Keep or clear unsent edits before switching tasks.' :
      full ? 'Saved tasks full. Resume or remove one to make space.' :
      hasTurns ? 'Save this conversation to start an empty task.' :
      catalog.saved.length ? 'Resuming moves one task into this shell.' : 'No saved tasks.';
    hint.textContent = [catalog.saved.length + ' / ' + catalog.capacity, message,
      catalog.unavailable ? 'Some files could not be verified and were skipped.' : ''].filter(Boolean).join(' · ');
  }
  function chooseRemoval(target) {
    selected = target;
    for (const item of controls) {
      const active = item === selected;
      item.resume.hidden = item.remove.hidden = active;
      item.confirm.hidden = item.cancel.hidden = !active;
    }
    if(target) target.cancel.focus();
  }
  function button(label,click) {
    const item = document.createElement('button');
    item.textContent=label;
    item.type='button';
    item.addEventListener('click',click);
    return item;
  }
  function show(next) {
    if(!next || !Number.isInteger(next.capacity) || next.capacity<1 || next.capacity>8 ||
        !Array.isArray(next.saved) || next.saved.length>next.capacity ||
        next.saved.some(item=>!item?.record?.slot || !item.record.revision || typeof item.title!=='string')) {
      throw Error('Invalid saved task list.');
    }
    catalog=next;
    controls=[];
    list.replaceChildren(...next.saved.map(item=>{
      const {record}=item;
      const row=document.createElement('li');
      const body=document.createElement('div'), label=document.createElement('bdi'), meta=document.createElement('small');
      label.textContent=item.title.replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g,'\ufffd');
      meta.textContent=[item.modified ? new Date(item.modified*1000).toLocaleString() : '',
        item.used+' / '+item.limit+' turns',item.shortened?'Partial history':''].filter(Boolean).join(' · ');
      body.append(label,meta);
      const active=()=>catalog===next && !state.locked;
      const resume=button('Resume',()=>active() && !resume.disabled && run('resume',{record}));
      const remove=button('Remove…',()=>{if(active())chooseRemoval(entry);});
      const cancel=button('Cancel',()=>{if(active()){chooseRemoval(null);remove.focus();}});
      const confirm=button('Delete saved task',()=>active() && selected===entry && run('delete',{record}));
      confirm.className='saved-delete';
      const entry={resume,remove,cancel,confirm};
      controls.push(entry);
      row.append(body,resume,remove,cancel,confirm);
      return row;
    }));
    chooseRemoval(null);
    toggle.setAttribute?.('aria-expanded','true');
    panel.hidden=false;
    update(state);
  }
  save.addEventListener('click',()=>catalog && !save.disabled && run('shelve'));
  refresh.addEventListener('click',()=>!refresh.disabled && run('saved'));
  toggle.addEventListener('click',()=>{
    if(toggle.disabled)return;
    if(catalog)reset();
    else return run('saved');
  });
  reset();
  return {show,update,reset,close(){
    if(!catalog)return false;
    reset();
    toggle.focus();
    return true;
  }};
}
