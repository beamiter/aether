import {contrast,paletteColors,renderThemeSample} from './theme.js';
import {bindFilterInput} from './filter-input.js';

const hex=channels=>'#'+channels.map(v=>v.toString(16).padStart(2,'0')).join('').toUpperCase();
const valid=value=>/^#?[\da-f]{6}$/i.test(value);
const normalized=value=>'#'+value.replace(/^#/,'').toUpperCase();
const rgb=value=>normalized(value).slice(1).match(/../g).map(v=>parseInt(v,16));
const historyLimit=64;

function ratioLabel(ratio,minimum){
  if(ratio===null)return '—';
  const rounded=ratio.toFixed(2);
  if(ratio>=minimum)return rounded+':1';
  // A value just below a threshold must not look like it meets it.
  return (Number(rounded)===minimum?'':rounded+':1 · ')+'Below '+minimum+':1';
}

// One Tab stop for the two rows of ANSI colors. Keep each target in
// place across edits so the keyboard can return to the same swatch.
function makeSwatches(document,fields){
  let current=0;
  const swatches=fields.map(({input,edit},i)=>{
    const tile=document.createElement('span'),button=document.createElement('button');
    button.type='button';
    button.textContent=String(i);
    button.tabIndex=i===0?0:-1;
    button.setAttribute('aria-controls',input.id);
    function activate(){
      if(current===i)return;
      swatches[current].button.tabIndex=-1;
      current=i;button.tabIndex=0;
    }
    button.addEventListener('focus',activate);
    button.addEventListener('click',()=>{
      if(button.disabled)return;
      activate();
      edit();
    });
    button.addEventListener('keydown',event=>{
      if(event.defaultPrevented||event.isComposing||event.keyCode===229||
         event.altKey||event.ctrlKey||event.metaKey||event.shiftKey)return;
      const next={ArrowLeft:i-1,ArrowRight:i+1,ArrowUp:i-8,ArrowDown:i+8,
        Home:0,End:swatches.length-1}[event.key];
      if(next===undefined)return;
      event.preventDefault();
      swatches[next]?.button.focus();
    });
    tile.append(button);
    return {tile,button};
  });
  return swatches;
}

export function installThemeEditor(document,{save,created}){
  const get=id=>document.querySelector('#theme-editor'+(id?'-'+id:''));
  const dialog=get(''),form=get('form'),name=get('name'),status=get('status'),submit=get('save');
  const cancel=get('cancel'),reset=get('reset');
  const undo=get('undo'),redo=get('redo');
  const sample=get('sample'),readout=get('contrast');
  let base=null,initial=[],fields=[],swatches=[],saving=false;
  let history=[],position=0,group=null;
  const heldEnter=new Set();
  const nameInput=bindEditorInput(name,update);
  const composing=()=>nameInput.composing||fields.some(field=>field.ime.composing);
  const activeComposition=()=>nameInput.active||fields.some(field=>field.ime.active);
  function bindEditorInput(field,accept){
    // The filter helper settles GTK input ordering. Losing focus or running
    // its timer alone must never make unfinished input eligible for saving.
    let draft=null;
    field.addEventListener('compositionstart',()=>{
      draft={before:field.value,start:field.selectionStart,end:field.selectionEnd};
    });
    field.addEventListener('input',event=>{
      if(event?.isComposing||draft&&event?.inputType==='insertCompositionText'){
        draft??={};
        if(!draft.waiting){draft.value=field.value;draft.data=event.data;}
      }else if(draft){
        // Some input methods omit compositionend entirely.
        if(event?.inputType==='insertFromComposition'||
           !draft.waiting&&draft.value!==undefined&&field.value!==draft.value){
          draft=null;input.reset();
        }else if(!draft.waiting)draft.value=field.value;
      }
    });
    field.addEventListener('compositionend',event=>{
      if(!draft)return;
      const {before,start,end,data}=draft;
      const visible=event?.data&&(start!==undefined?
        field.value===before.slice(0,start)+event.data+before.slice(end):
        (data??field.value)===event.data);
      if(field.value===before||visible){
        draft=null;
        if(!input.composing)accept();
      }else{draft.value=field.value;draft.waiting=true;}
    });
    const input=bindFilterInput(field,()=>{
      if(draft&&field.value===draft.value&&field.value!==draft.before){
        message('Finish composing or edit the field to save the copy.');
        return;
      }
      draft=null;accept();
    },update);
    return {
      get active(){return input.composing;},
      get composing(){return !!draft||input.composing;},
      reset(){draft=null;input.reset();},
    };
  }
  // A draft can contain unfinished hex. Retain its last valid picker color
  // too, so undoing a reset restores exactly the preview the user saw.
  const snapshot=()=>fields.map(field=>field.state());
  function remember(source,finished=true){
    const next=snapshot();
    const same=entry=>entry&&entry.every(([value,color],i)=>value===next[i][0]&&color===next[i][1]);
    if(!same(history[position])){
      // A picker drag or a multi-keystroke replacement is one edit. If
      // the drag returns to its origin, don't merge with the prior edit.
      if(source&&source===group)position--;
      const changed=!same(history[position]);
      if(changed)history[++position]=next;
      history.length=position+1;
      if(position>historyLimit){history.shift();position--;}
      group=finished||!changed?null:source;
    }else if(finished)group=null;
  }
  function move(step){
    if(!dialog.open||saving||composing()||!history[position+step])return;
    group=null;
    const focused=document.activeElement;
    position+=step;
    history[position].forEach(([value,color],i)=>fields[i].set(value,color));
    preview();
    if(focused===undo&&undo.disabled)redo.focus();
    if(focused===redo&&redo.disabled)undo.focus();
  }
  function historyControls(locked){
    undo.disabled=locked||position===0;
    redo.disabled=locked||position>=history.length-1;
    reset.disabled=locked;
  }
  const tip='Save a new file, then apply it from Settings. The original theme stays intact.';
  function message(text,error=false){
    if(status.textContent!==text)status.textContent=text;
    status.toggleAttribute('data-error',error);
  }
  function update(){
    const locked=saving||composing();
    historyControls(locked);
    const invalid=fields.find(field=>!valid(field.input.value));
    const named=!!name.value.trim()&&new TextEncoder().encode(name.value).length<=160;
    submit.disabled=locked||!!invalid||!named;
    if(locked)return;
    if(invalid){
      message('Use six hex digits for '+invalid.label+', for example #88AAFF.',true);
      return;
    }
    if(name.value&&!named)message('Choose a name of 1–160 UTF-8 bytes.',true);
    else message(tip);
  }
  function preview(changed){
    // While a hex value is incomplete, its picker holds the last valid
    // sample. Keep the other controls live and omit the affected ratios.
    const [foreground,background,cursor,...ansi]=fields.map(field=>rgb(field.picker.value));
    renderThemeSample(sample,{foreground,background,cursor,ansi});
    const ratio=(index,color)=>valid(fields[index].input.value)&&valid(fields[1].input.value)?
      contrast(color,background):null;
    const text=ratio(0,foreground),caret=ratio(2,cursor);
    const description='Text '+ratioLabel(text,4.5)+'\nCursor '+ratioLabel(caret,3);
    if(readout.textContent!==description)readout.textContent=description;
    readout.toggleAttribute('data-low',text!==null&&text<4.5||caret!==null&&caret<3);
    swatches.forEach(({tile,button},i)=>{
      if(changed!==undefined&&changed!==1&&changed!==i+3)return;
      const color=ansi[i],value=hex(color);
      tile.style.backgroundColor=value;
      tile.style.color=contrast(color,[0,0,0])>contrast(color,[255,255,255])?'black':'white';
      const label='ANSI '+i+' · '+fields[i+3].label+' · '+value+' · '+ratioLabel(ratio(i+3,color),4.5);
      button.title=label;
      button.setAttribute('aria-label','Edit '+label);
    });
    update();
  }
  function controls(disabled){
    cancel.disabled=name.disabled=disabled;
    historyControls(disabled);
    for(const field of fields)field.input.disabled=field.picker.disabled=field.restore.disabled=disabled;
    for(const swatch of swatches)swatch.button.disabled=disabled;
    submit.disabled=disabled;
  }
  function field(label,index){
    const container=document.createElement('div'),caption=document.createElement('label');
    const picker=document.createElement('input'),input=document.createElement('input');
    const restore=document.createElement('button'),original=initial[index];
    input.id='theme-color-'+index;
    input.type='text';input.autocomplete='off';input.spellcheck=false;
    // Leave one extra digit visible and invalid on an oversized paste.
    input.maxLength=8;
    caption.htmlFor=input.id;caption.textContent=label;
    picker.type='color';picker.setAttribute('aria-label','Pick '+label);
    picker.title='Pick '+label;
    if(index<3){
      input.setAttribute('aria-describedby','theme-editor-contrast');
      picker.setAttribute('aria-describedby','theme-editor-contrast');
    }
    restore.type='button';restore.className='theme-color-restore';
    restore.textContent='↶';restore.title='Restore '+label+' to '+original;
    restore.setAttribute('aria-label',restore.title);
    function edit(){
      input.focus({preventScroll:true});input.select();
      container.scrollIntoView({block:'nearest',inline:'nearest'});
    }
    let state;
    function set(value,previous=picker.value){
      if(input.value!==value)input.value=value;
      const color=valid(value)?normalized(value):null;
      state=[color??value,color?.toLowerCase()??previous];
      if(picker.value!==state[1])picker.value=state[1];
      restore.hidden=color===original;
      if(color)input.removeAttribute('aria-invalid');
      else input.setAttribute('aria-invalid','true');
    }
    set(original);
    const active=()=>dialog.open&&!saving&&fields[index]?.input===input;
    function pick(finished){
      if(!active())return;
      ime.reset();set(normalized(picker.value));remember(picker,finished);preview(index);
    }
    picker.addEventListener('input',()=>pick(false));
    picker.addEventListener('change',()=>pick(true));
    const ime=bindEditorInput(input,()=>{
      if(!active())return;
      set(input.value);remember(input,valid(input.value));preview(index);
    });
    input.addEventListener('blur',()=>{
      if(!active()||ime.composing)return;
      group=null;
      if(valid(input.value))set(normalized(input.value));
    });
    restore.addEventListener('click',()=>{
      if(!active()||activeComposition())return;
      ime.reset();set(original);remember();preview(index);edit();
    });
    container.append(caption,picker,input,restore);
    return {label,container,input,picker,restore,set,edit,ime,state:()=>state};
  }
  function open(source,palette,labels){
    const colors=paletteColors(palette);
    if(saving||dialog.open||!colors||labels.length!==colors.length)return;
    heldEnter.clear();
    nameInput.reset();
    for(const field of fields)field.ime.reset();
    base=source;
    get('base').textContent='From '+(base==='aether-default'?'Aether Default':base);
    name.value='';
    initial=colors.map(hex);
    fields=labels.map(field);
    history=[snapshot()];position=0;group=null;
    swatches=makeSwatches(document,fields.slice(3));
    get('swatches').replaceChildren(...swatches.map(({tile})=>tile));
    const rows=fields.map(f=>f.container);
    get('primary').replaceChildren(...rows.slice(0,3));
    get('ansi').replaceChildren(...rows.slice(3));
    controls(false);preview();
    dialog.showModal();name.focus();
    // On a quick reopen WebKit can leave focus on the dialog itself until
    // its next layout. Keep any control the user has already reached.
    document.defaultView?.requestAnimationFrame(()=>{
      if(dialog.open&&document.activeElement===dialog)name.focus();
    });
  }
  undo.addEventListener('click',()=>move(-1));
  redo.addEventListener('click',()=>move(1));
  reset.addEventListener('click',()=>{
    if(!dialog.open||saving||composing())return;
    fields.forEach((f,i)=>f.set(initial[i]));
    remember();
    preview();
  });
  cancel.addEventListener('click',()=>{if(!saving)dialog.close();});
  dialog.addEventListener('cancel',event=>{if(saving||activeComposition())event.preventDefault();});
  // A pointer press can blur the editor and enable Save before click.
  submit.addEventListener('pointerdown',event=>{if(composing())event.preventDefault();});
  // Enter on a swatch or Restore moves focus into a text field. The same
  // held key must not implicitly submit the form after that focus change.
  // A save disables controls and may release focus before the key comes up.
  document.addEventListener?.('keyup',event=>heldEnter.delete(event.code),true);
  document.defaultView?.addEventListener('blur',()=>heldEnter.clear());
  form.addEventListener('keydown',event=>{
    if(event.defaultPrevented)return;
    if(event.isComposing||event.keyCode===229||event.key==='Process'){
      if(event.code==='Enter'||event.code==='NumpadEnter')heldEnter.add(event.code);
      return;
    }
    if(event.key==='Enter'){
      if(event.repeat||heldEnter.has(event.code))event.preventDefault();
      if(event.code)heldEnter.add(event.code);
      return;
    }
    if(!event.ctrlKey||event.metaKey||event.altKey||event.target===name||composing())return;
    const key=event.key.toLowerCase();
    if(key==='z'||(key==='y'&&!event.shiftKey)){
      event.preventDefault();
      if(!event.repeat)move(event.shiftKey||key==='y'?1:-1);
    }
  },true);
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    if(!dialog.open||saving||event.isComposing||submit.disabled)return;
    update();if(submit.disabled)return;
    const draft={base,name:name.value,colors:fields.map(f=>normalized(f.input.value))};
    // Disabling a focused input can move focus to the body while IPC
    // is pending. Keep a failed save reachable by keyboard.
    const focused=()=>[dialog,document.body].includes(document.activeElement)?null:document.activeElement;
    const retry=focused()??submit;
    saving=true;controls(true);message('Saving theme…');
    try{
      const result=await save(draft);
      const colors=paletteColors(result?.preview);
      if(result?.name!==draft.name||!colors||colors.some((channels,i)=>hex(channels)!==draft.colors[i])){
        throw Error('Could not confirm the saved colors. Refresh themes.');
      }
      created(result);
      dialog.close();
    }catch(error){
      message(String(error?.message??error),true);
    }finally{
      saving=false;controls(false);
      if(dialog.open&&!focused())retry.focus();
    }
  });
  return {open};
}
