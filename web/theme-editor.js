import {paletteColors,renderThemePreview} from './theme.js';

const hex=channels=>'#'+channels.map(v=>v.toString(16).padStart(2,'0')).join('').toUpperCase();
const valid=value=>/^#?[\da-f]{6}$/i.test(value);
const normalized=value=>'#'+value.replace(/^#/,'').toUpperCase();
const rgb=value=>normalized(value).slice(1).match(/../g).map(v=>parseInt(v,16));

export function installThemeEditor(document,{save,created}){
  const get=id=>document.querySelector('#theme-editor'+(id?'-'+id:''));
  const dialog=get(''),name=get('name'),status=get('status'),submit=get('save');
  const cancel=get('cancel'),reset=get('reset');
  let base=null,initial=[],fields=[],saving=false;
  const tip='Save a new file, then apply it from Settings. The original theme stays intact.';
  function message(text,error=false){
    status.textContent=text;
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
    const [foreground,background,cursor,...ansi]=fields.map(field=>rgb(field.input.value));
    renderThemePreview(document,{foreground,background,cursor,ansi},false,'theme-editor');
    if(name.value&&!named)message('Choose a name of 1–160 UTF-8 bytes.',true);
    else message(tip);
  }
  function controls(disabled){
    cancel.disabled=reset.disabled=name.disabled=disabled;
    for(const field of fields)field.input.disabled=field.picker.disabled=disabled;
    submit.disabled=disabled;
  }
  function field(label,index){
    const container=document.createElement('div'),caption=document.createElement('label');
    const picker=document.createElement('input'),input=document.createElement('input');
    input.id='theme-color-'+index;
    input.type='text';input.autocomplete='off';input.spellcheck=false;
    caption.htmlFor=input.id;caption.textContent=label;
    picker.type='color';picker.setAttribute('aria-label','Pick '+label);
    picker.title='Pick '+label;
    function set(value){
      input.value=value;
      picker.value=value.toLowerCase();
      input.removeAttribute('aria-invalid');
    }
    set(initial[index]);
    picker.addEventListener('input',()=>{set(normalized(picker.value));update();});
    input.addEventListener('input',()=>{
      if(valid(input.value)){
        input.removeAttribute('aria-invalid');
        picker.value=normalized(input.value).toLowerCase();
      }else input.setAttribute('aria-invalid','true');
      update();
    });
    input.addEventListener('blur',()=>{if(valid(input.value))set(normalized(input.value));});
    container.append(caption,picker,input);
    return {label,container,input,picker,set};
  }
  function open(source,palette,labels){
    const colors=paletteColors(palette);
    if(saving||dialog.open||!colors||labels.length!==colors.length)return;
    base=source;
    get('base').textContent='From '+(base==='aether-default'?'Aether Default':base);
    name.value='';
    initial=colors.map(hex);
    fields=labels.map(field);
    const rows=fields.map(f=>f.container);
    get('primary').replaceChildren(...rows.slice(0,3));
    get('ansi').replaceChildren(...rows.slice(3));
    controls(false);update();
    dialog.showModal();name.focus();
    // On a quick reopen WebKit can leave focus on the dialog itself until
    // its next layout. Keep any control the user has already reached.
    document.defaultView?.requestAnimationFrame(()=>{
      if(dialog.open&&document.activeElement===dialog)name.focus();
    });
  }
  name.addEventListener('input',update);
  reset.addEventListener('click',()=>{
    fields.forEach((f,i)=>f.set(initial[i]));
    update();
  });
  cancel.addEventListener('click',()=>{if(!saving)dialog.close();});
  dialog.addEventListener('cancel',event=>{if(saving)event.preventDefault();});
  get('form').addEventListener('submit',async event=>{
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
