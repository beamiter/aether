import {pageIndex} from './list-page.js';

// The outline is a jump list within the preview, even for files with
// hundreds of declarations. Only its current heading participates in Tab.
export function installPreviewOutline(document,{getLine,jump,hold,composing}){
 const toggle=document.querySelector('#preview-outline-toggle');
 const list=document.querySelector('#preview-outline');
 let entries=[],buttons=[],index=0;

 function close(){
  toggle.setAttribute?.('aria-expanded','false');
  list.hidden=true;
  list.replaceChildren();
  buttons=[];
 }
 function reset(items){
  if(!toggle||!list)return;
  entries=items;
  toggle.hidden=!entries.length;
  index=0;
  close();
 }
 function focus(at){
  if(!buttons[at])return;
  buttons[index].tabIndex=-1;
  index=at;
  const button=buttons[index];
  button.tabIndex=0;
  button.focus({preventScroll:true});
  button.scrollIntoView({block:'nearest',inline:'nearest'});
 }
 function open(){
  const line=getLine();
  if(line!=null)index=0;
  buttons=entries.map((item,i)=>{
   if(line!=null&&item.line<=line)index=i;
   const button=document.createElement('button');
   button.type='button';
   button.tabIndex=-1;
   button.className='preview-outline-item level-'+Math.min(item.level,4);
   button.title=item.label;
   button.setAttribute('aria-label',item.label+', line '+item.line);
   const label=document.createElement('span');
   label.className='preview-outline-label';
   label.textContent=item.label;
   const number=document.createElement('span');
   number.className='preview-outline-line';
   number.textContent=':'+item.line;
   button.append(label,number);
   return button;
  });
  list.replaceChildren(...buttons);
  list.hidden=false;
  toggle.setAttribute?.('aria-expanded','true');
  focus(index);
 }
 function activate(event){
  if(event.defaultPrevented||composing(event)||event.altKey||event.metaKey||event.ctrlKey||event.shiftKey)return;
  // Enter on the toggle opens a focused button. Do not let the held
  // activation key also accept a heading or reach the source.
  if(event.key==='Enter'||event.key===' '){
   if(event.repeat)event.preventDefault();
   else hold(event);
   return;
  }
  if(!buttons.length)return;
  const key=event.key;
  if(key==='Escape'){
   event.preventDefault();
   if(event.repeat)return;
   hold(event);
   close();
   toggle.focus();
   return;
  }
  if(event.currentTarget!==list)return;
  let at;
  if(key==='ArrowDown')at=Math.min(index+1,buttons.length-1);
  else if(key==='ArrowUp')at=Math.max(index-1,0);
  else if(key==='Home')at=0;
  else if(key==='End')at=buttons.length-1;
  else if(key==='PageDown'||key==='PageUp')
   at=pageIndex(buttons,index,key==='PageDown'?1:-1,list.clientHeight,button=>button);
  else return;
  event.preventDefault();
  focus(at);
 }
 toggle?.addEventListener('click',()=>{
  if(!entries.length)return;
  if(list.hidden)open();
  else close();
 });
 toggle?.addEventListener('keydown',activate);
 list?.addEventListener('keydown',activate);
 list?.addEventListener('click',event=>{
  const at=buttons.indexOf(event.target.closest('button'));
  if(at<0)return;
  const line=entries[at].line;
  index=at;
  close();
  jump(line);
 });
 return {reset};
}
