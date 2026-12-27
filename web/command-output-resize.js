import {outputPosition,restoreOutputPosition} from './command-output-lines.js';

// Keep the output the user last scrolled on the same row while a divider
// moves. Observe the persistent list, never a card that may be evicted.
export function watchOutputResize(document,list,fieldFor){
  const Observe=document.defaultView?.ResizeObserver;
  if(!Observe)return {clear(){},scroll(){}};
  let reading=null,timer;
  function clear(){clearTimeout(timer);reading=null;}
  const dimensionsChanged=(field,saved)=>field.scrollHeight!==saved.height||
    field.clientWidth!==saved.width||field.clientHeight!==saved.viewport;
  const overflow=field=>Math.max(0,field.scrollHeight-field.clientHeight);

  function scroll(target){
    if(target===list){
      if(!reading)return;
      const field=fieldFor(reading);
      if(!field)return clear();
      if(dimensionsChanged(field,reading)){
        if(Math.abs(list.scrollTop-Math.min(overflow(list),reading.outer))>1)clear();
        return;
      }
      target=field;
    }
    if(target?.dataset?.copyRegion!=='output')return;
    const card=target.closest('details.command-block');
    if(!card||fieldFor(card.dataset)!==target)return;
    const same=reading&&fieldFor(reading)===target;
    const changed=same&&dimensionsChanged(target,reading);
    // A shrinking log can clamp scrollTop before ResizeObserver runs.
    // Preserve its old anchor unless the user already scrolled elsewhere.
    if(changed&&Math.abs(target.scrollTop-Math.min(overflow(target),reading.top))<1)return;
    const top=list.getBoundingClientRect().top,bounds=target.getBoundingClientRect();
    if(bounds.bottom<=top||bounds.top>=top+list.clientHeight){
      if(same)clear();
      return;
    }
    const tail=overflow(target)-target.scrollTop<2;
    const position=outputPosition(document,target,!tail,same&&!changed?reading.metrics:null);
    clearTimeout(timer);
    reading={...position,sequence:card.dataset.sequence,revision:card.dataset.revision,
      width:target.clientWidth,viewport:target.clientHeight,offset:bounds.top-top,
      outer:list.scrollTop,follow:overflow(list)-list.scrollTop<4,tail};
  }

  function reflow(){
    if(!reading)return;
    const field=fieldFor(reading);
    if(!field)return clear();
    if(!dimensionsChanged(field,reading))return;
    clearTimeout(timer);
    timer=setTimeout(()=>{
      if(!reading||fieldFor(reading)!==field)return clear();
      if(!dimensionsChanged(field,reading))return;
      const saved=reading;reading=null;
      if(saved.tail){
        field.scrollTop=overflow(field);
        if(saved.follow)list.scrollTop=list.scrollHeight;
      }else{
        restoreOutputPosition(document,field,saved);
        list.scrollTop+=field.getBoundingClientRect().top-list.getBoundingClientRect().top-saved.offset;
      }
      scroll(field);
    },80);
  }
  new Observe(reflow).observe(list);
  return {clear,scroll};
}
