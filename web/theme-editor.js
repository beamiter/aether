import {contrast,paletteColors,renderThemeSample} from './theme.js';

const hex=channels=>'#'+channels.map(v=>v.toString(16).padStart(2,'0')).join('').toUpperCase();
const valid=value=>/^#?[\da-f]{6}$/i.test(value);
const normalized=value=>'#'+value.replace(/^#/,'').toUpperCase();
const rgb=value=>normalized(value).slice(1).match(/../g).map(v=>parseInt(v,16));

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
  const sample=get('sample'),readout=get('contrast');
  let base=null,initial=[],fields=[],swatches=[],saving=false;
  const tip='Save a new file, then apply it from Settings. The original theme stays intact.';
  function message(text,error=false){
    if(status.textContent!==text)status.textContent=text;
    status.toggleAttribute('data-error',error);
  }
  function update(){
    const invalid=fields.find(field=>!valid(field.input.value));
    const named=!!name.value.trim()&&new TextEncoder().encode(name.value).length<=160;
    submit.disabled=saving||!!invalid||!named;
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
    cancel.disabled=reset.disabled=name.disabled=disabled;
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
    function set(value){
      if(input.value!==value)input.value=value;
      const color=valid(value)?normalized(value):null;
      restore.hidden=color===original;
      if(color){
        input.removeAttribute('aria-invalid');
        if(picker.value!==color.toLowerCase())picker.value=color.toLowerCase();
      }else input.setAttribute('aria-invalid','true');
    }
    set(original);
    picker.addEventListener('input',()=>{set(normalized(picker.value));preview(index);});
    input.addEventListener('input',()=>{set(input.value);preview(index);});
    input.addEventListener('blur',()=>{if(valid(input.value))set(normalized(input.value));});
    restore.addEventListener('click',()=>{
      if(saving||fields[index].input!==input)return;
      set(original);preview(index);edit();
    });
    container.append(caption,picker,input,restore);
    return {label,container,input,picker,restore,set,edit};
  }
  function open(source,palette,labels){
    const colors=paletteColors(palette);
    if(saving||dialog.open||!colors||labels.length!==colors.length)return;
    base=source;
    get('base').textContent='From '+(base==='aether-default'?'Aether Default':base);
    name.value='';
    initial=colors.map(hex);
    fields=labels.map(field);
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
  name.addEventListener('input',update);
  reset.addEventListener('click',()=>{
    if(saving)return;
    fields.forEach((f,i)=>f.set(initial[i]));
    preview();
  });
  cancel.addEventListener('click',()=>{if(!saving)dialog.close();});
  dialog.addEventListener('cancel',event=>{if(saving)event.preventDefault();});
  // Enter on a swatch or Restore moves focus into a text field. The same
  // held key must not implicitly submit the form after that focus change.
  form.addEventListener('keydown',event=>{
    if(event.key==='Enter'&&event.repeat&&!event.isComposing&&event.keyCode!==229)event.preventDefault();
  },true);
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    if(!dialog.open||saving||submit.disabled)return;
    update();if(submit.disabled)return;
    const draft={base,name:name.value,colors:fields.map(f=>normalized(f.input.value))};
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
    }
  });
  return {open};
}
