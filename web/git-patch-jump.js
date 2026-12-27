import {compileLiteral} from './file-preview-source.js';
import {contextExpansion} from './git-patch-context.js';
import {bindFilterInput} from './filter-input.js';

const PAGE=8;

// Use the displayed rows, not the header's declared lengths. The preview
// may stop in the middle of a hunk, and gaps between hunks are unavailable.
export function patchDestinations(rows,value){
  const query=value.trim();
  const address=/^([+#−-]?)(\d+)$/.exec(query);
  const number=address&&Number(address[2]);
  const side=address?.[1]==='#'?'change':/^[−-]/.test(query)?'left':'right';
  const literal=!address&&query?compileLiteral(query,{global:false}).pattern:null;
  const targets=[];
  let change=-1,group;
  for(const [index,row] of rows.entries()){
    const {kind,text,left,right}=row;
    if(kind==='hunk'){
      change++;
      const symbol=text.replace(/^@@ .*? @@\s*/,'');
      group={change,index,symbol,snippet:symbol,added:0,removed:0};
      if(!query||side==='change'&&number===change+1){
        targets.push(group);
      }else if(literal&&symbol){
        const match=literal.exec(symbol);
        if(match){
          group.offset=text.length-symbol.length+match.index;
          group.snippet=excerpt(symbol,match.index);
          targets.push(group);
        }
      }
      continue;
    }
    if(!group||kind==='meta')continue;
    if(left!==''){group.oldStart??=left;group.oldEnd=left;}
    if(right!==''){group.newStart??=right;group.newEnd=right;}
    if(kind==='add')group.added++;
    if(kind==='remove')group.removed++;
    if(address&&side!=='change'&&number>0&&row[side]===number){
      group.index=index;
      group.snippet=text;
      targets.push(group);
    }
    if(kind==='context')continue;
    if((!query||side==='change')&&(!group.edit||kind==='add'&&group.edit==='remove')&&text.slice(1).trim()){
      group.snippet=text;
      group.edit=kind;
    }
    if(literal&&group.offset===undefined){
      const match=literal.exec(text);
      if(match){
        group.index=index;
        group.offset=match.index;
        group.snippet=excerpt(text,match.index);
        targets.push(group);
      }
    }
  }
  const empty=!address?'No matching changes':side==='change'?'Change not in this preview':
    (side==='left'?'Old':'New')+' line not in this preview';
  return {targets,empty};
}

function excerpt(text,offset){
  if(offset<20)return text;
  let start=offset-12;
  if(/[\udc00-\udfff]/.test(text[start]))start--;
  return '…'+text.slice(start);
}
function span(first,last){
  return first===undefined?'—':first===last?String(first):first+'–'+last;
}

export function installGitPatchJump(document,current,go,expand){
  const get=id=>document.getElementById('git-jump'+id);
  const dialog=get(''),toggle=get('-toggle'),field=get('-query'),list=get('-list');
  const count=get('-count'),prev=get('-prev'),next=get('-next');
  const more=get('-expand');
  let radius=null,expansion=null,pressed=null;
  const input=bindFilterInput(field,filter,hideExpansion);
  function hideExpansion(){
    expansion=pressed=null;
    more.hidden=true;
    more.textContent='';
  }
  let rows=[],targets=[],selected=0,query='',empty='',origin=null;

  function clear(){
    input.reset();
    hideExpansion();
    field.value=query=count.textContent=get('-file').textContent='';
    field.removeAttribute('aria-activedescendant');
    list.replaceChildren();
    targets=[];origin=null;
  }
  function close(restore=true){
    const focus=origin;
    if(dialog.open)dialog.close();
    clear();
    if(restore)focus?.focus({preventScroll:true});
  }
  function choose(target){
    if(!dialog.open||input.composing||field.value!==query||!targets.includes(target))return;
    close(false);
    go(target,rows[target.index]);
  }
  function label(tag,value,style){
    const node=document.createElement(tag);
    node.textContent=value;
    if(style)node.className=style;
    return node;
  }
  function option(target,index){
    const {change,oldStart,oldEnd,newStart,newEnd,added,removed,snippet}=target;
    const item=document.createElement('div');
    item.id='git-destination-'+change;
    item.setAttribute('role','option');
    item.setAttribute('aria-selected',String(index===selected));
    item.setAttribute('aria-posinset',String(index+1));
    item.setAttribute('aria-setsize',String(targets.length));
    const range=span(oldStart,oldEnd)+' → '+span(newStart,newEnd);
    const heading=target.edit&&target.symbol?range+' · '+target.symbol.slice(0,60):range;
    item.append(label('strong','#'+(change+1)),label('span',heading),
      label('span','+'+added,'git-add'),label('span','−'+removed,'git-remove'),
      label('bdi',snippet.slice(0,160)||'Blank line'));
    item.addEventListener('click',()=>choose(target));
    return item;
  }
  function draw(){
    const start=selected-selected%PAGE;
    const items=targets.slice(start,start+PAGE).map((target,i)=>option(target,start+i));
    list.replaceChildren(...items);
    const active=items[selected-start];
    if(active){
      field.setAttribute('aria-activedescendant',active.id);
      active.scrollIntoView({block:'nearest'});
    }else field.removeAttribute('aria-activedescendant');
    count.textContent=active?(selected+1)+' / '+targets.length:empty;
    prev.disabled=start===0;
    next.disabled=start+PAGE>=targets.length;
    prev.hidden=next.hidden=targets.length<=PAGE;
  }
  function filter(){
    if(!dialog.open)return;
    query=field.value;
    ({targets,empty}=patchDestinations(rows,query));
    hideExpansion();
    if(!targets.length&&radius!==null){
      expansion=contextExpansion(rows,query,radius);
      if(expansion){
        more.textContent='Load ±'+expansion.size+' lines and go to '+(expansion.side==='left'?'old':'new')+' line '+expansion.line;
        more.hidden=false;
      }
    }
    selected=query.trim()?0:Math.max(0,targets.findIndex(item=>item.change===current()));
    draw();
  }
  function move(index){
    if(input.composing||!targets.length||field.value!==query)return;
    selected=Math.max(0,Math.min(index,targets.length-1));
    field.focus({preventScroll:true});
    draw();
  }
  function open(){
    if(dialog.open||toggle.disabled)return;
    clear();
    origin=document.activeElement;
    get('-file').textContent=document.getElementById('git-filename').textContent;
    dialog.showModal();
    field.focus();
    filter();
  }
  more.addEventListener('pointerdown',()=>{pressed=expansion;});
  more.addEventListener('pointercancel',()=>{pressed=null;});
  more.addEventListener('click',event=>{
    const same=!event?.detail||pressed===expansion;
    pressed=null;
    if(!same||!dialog.open||input.composing||field.value!==query||!expansion)return;
    const target=expansion;
    close(false);
    expand(target);
  });
  toggle.addEventListener('click',open);
  prev.addEventListener('click',()=>move(selected-PAGE));
  next.addEventListener('click',()=>move(selected+PAGE));
  get('-close').addEventListener('click',()=>close());
  dialog.addEventListener('close',()=>{if(!dialog.open)clear();});
  dialog.addEventListener('cancel',event=>{
    event.preventDefault();
    if(!input.composing)close();
  });
  dialog.addEventListener('keydown',event=>{
    if(event.defaultPrevented||event.isComposing||event.keyCode===229)return;
    const key=event.key;
    if(input.composing){
      if(key==='Escape')event.preventDefault();
      return;
    }
    if(event.altKey||event.metaKey||event.shiftKey||event.getModifierState?.('AltGraph'))return;
    if(event.ctrlKey){
      if(key==='Home')move(0);
      else if(key==='End')move(targets.length-1);
      else if(key.toLowerCase()==='g'){field.focus();field.select();}
      else return;
    }else if(key==='Escape')close();
    else if(key==='Enter'&&event.target===field){
      if(!event.repeat)choose(targets[selected]);
    }else if(key==='ArrowDown')move(selected+1);
    else if(key==='ArrowUp')move(selected-1);
    else if(key==='PageDown')move(selected+PAGE);
    else if(key==='PageUp')move(selected-PAGE);
    else return;
    event.preventDefault();
  });
  return {open,render(nextRows,context=null){
    if(dialog.open||origin)close(false);
    rows=nextRows;
    radius=context;
    toggle.disabled=!rows.some(row=>row.left!==''||row.right!=='');
  }};
}
