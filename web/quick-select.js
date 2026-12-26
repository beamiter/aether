import {admittedRows,rowCell} from './channel-rows.js';
import {CELL_CONCEALED} from './frames-v4.js';
import {wrappedCopyEnd} from './terminal-selection.js';
import {keyboardChord} from './shortcut-settings.js';

const bytes=new TextEncoder();
const budget=128*1024;
const kinds=['Path','URL','Address','Hash','UUID'];
const typeNames=new Map([
  ...kinds.map(kind=>[kind.toLowerCase(),kind]),
  ['路径','Path'],['网址','URL'],['链接','URL'],['地址','Address'],['哈希','Hash'],['标识符','UUID'],
]);
const phraseEnds=new Map([['"','"'],['“','”'],['「','」'],['『','』']]);

function extensionGroup(list,exclude){
  const suffixes=[];
  for(const label of list.split(/[,，、]/u)){
    const suffix=label.replace(/^\./,'');
    if(!suffix.split('.').every(part=>/[\p{Alphabetic}\p{N}]/u.test(part)&&
        !/[^\p{Alphabetic}\p{N}\u0300-\u036f_+-]/u.test(part)))return null;
    suffixes.push('.'+suffix);
  }
  return {suffixes,exclude};
}

// Match the displayed filename without changing the original copy payload.
function filename(item){
  const value=item.search.slice(item.kind.length+1);
  if(item.kind==='URL'){
    const path=value.split(/[?#]/,1)[0],scheme=path.indexOf('://');
    const slash=path.lastIndexOf('/');
    return scheme>=0&&slash>scheme+2?path.slice(slash+1):'';
  }
  if(item.kind!=='Path')return '';
  if(value.startsWith('sandbox:/mnt/data/')){
    const path=value.split('#',1)[0];
    return path.slice(path.lastIndexOf('/')+1);
  }
  const leaf=value.slice(Math.max(value.lastIndexOf('/'),value.lastIndexOf('\\'))+1);
  const range=/#l([0-9]+)(?:-l([0-9]+))?$/.exec(leaf);
  if(range){
    const start=Number(range[1]),end=Number(range[2]??range[1]);
    if(start>0&&start<=end&&end<=0xffffffff)return leaf.slice(0,range.index);
  }
  // Match the native compiler-location parser. Preserve the complete
  // original path for copying, including its position and spelling.
  const location=/\(([0-9]+)(?:,([0-9]+))?\)$/.exec(leaf);
  if(location){
    const name=leaf.slice(0,location.index),dot=name.lastIndexOf('.');
    const extension=name.slice(dot+1);
    const valid=pos=>Number(pos)>0&&Number(pos)<=0xffffffff;
    if(dot>0&&!/[:#?=]/.test(name)&&/[a-z]/.test(extension)&&/^[a-z0-9_+-]+$/.test(extension)
      &&valid(location[1])&&valid(location[2]??'1'))return name;
  }
  return leaf.replace(/:[0-9]+(?::[0-9]+)?$/,'');
}

// '*' matches any run, including an empty one. Match both ends before
// looking for non-overlapping middle fragments. No regex backtracking.
function filenameMatches(leaf,parts){
  if(!leaf)return false;
  if(parts.length===1)return leaf===parts[0];
  const suffix=parts.at(-1),end=leaf.length-suffix.length;
  let start=parts[0].length;
  if(start>end||!leaf.startsWith(parts[0])||!leaf.endsWith(suffix))return false;
  for(let i=1;i<parts.length-1;i++){
    if(!parts[i])continue;
    const index=leaf.indexOf(parts[i],start);
    if(index<0)return false;
    start=index+parts[i].length;
    if(start>end)return false;
  }
  return true;
}

// Apply exclusions to the dropdown's current scope. Validate every label
// before removing anything so a partial exclusion cannot widen a bulk copy.
function matchingItems(items,query,selectedType){
  let allowed=selectedType?[selectedType]:kinds;
  const words=new Set(),phrases=new Set(),extensions=[],names=[];
  const text=query.toLowerCase();
  // Use the same Unicode whitespace boundaries as the native pickers.
  // Skip an entire quoted term, including any type-like text inside it.
  const terms=/\P{White_Space}+/gu;
  let match;
  while((match=terms.exec(text))){
    const token=match[0];
    const term=/^(-?)(type|类型|ext|后缀|扩展名|name|文件名)[:：](.*)$/u.exec(token);
    const name=term&&(term[2]==='name'||term[2]==='文件名');
    let value=name?term[3]:token;
    const close=phraseEnds.get(value[0]);
    if(close){
      const start=terms.lastIndex-value.length+1,end=text.indexOf(close,start);
      value=end<0?'':text.slice(start,end);
      if(!/\P{White_Space}/u.test(value)||
          (end+1<text.length&&!/\p{White_Space}/u.test(text[end+1]))){
        if(!name)return {matches:[],error:'Invalid phrase · Use paired quotes, e.g. “年度 报告”'};
        value='';
      }
      terms.lastIndex=end+1;
      if(!name){phrases.add(value);continue;}
    }
    if(name){
      if(!value||/[\/\\?"“”「」『』]/u.test(value)){
        return {matches:[],error:'Invalid filename · Try name:main.rs or -文件名：*.test.* · Only * is a wildcard'};
      }
      names.push({parts:value.split('*'),exclude:Boolean(term[1])});
      continue;
    }
    if(!term){words.add(token);continue;}
    if(term[2]!=='type'&&term[2]!=='类型'){
      const group=extensionGroup(term[3],Boolean(term[1]));
      if(!group)return {matches:[],error:'Invalid extension · Try ext:rs,md or -后缀：tar.gz'};
      extensions.push(group);
      continue;
    }
    const group=new Set();
    for(const label of term[3].split(/[,，、]/u)){
      const kind=typeNames.get(label);
      if(!kind)return {matches:[],error:'Invalid type · Use path, url, address, hash or uuid'};
      group.add(kind);
    }
    allowed=allowed.filter(kind=>group.has(kind)!==Boolean(term[1]));
  }
  const tokens=[...words],literal=[...phrases];
  const matches=items.filter(item=>{
    if(!allowed.includes(item.kind))return false;
    if(extensions.length||names.length){
      // Search keys stay fixed until a fresh snapshot replaces the items.
      const leaf=item.filename??=filename(item);
      if(names.some(({parts,exclude})=>filenameMatches(leaf,parts)===exclude))return false;
      if(!extensions.every(({suffixes,exclude})=>suffixes.some(suffix=>
        leaf.length>suffix.length&&leaf.endsWith(suffix))!==exclude))return false;
    }
    return tokens.every(word=>item.search.includes(word))&&
      literal.every(phrase=>item.search.includes(phrase,item.kind.length+1));
  });
  return {matches};
}

// Only whole logical lines are candidates. A suffix of a clipped path, a
// concealed span or a partial URL at the bottom of the grid is not a match.
export function quickSelectGrid(frame,canvas,viewport){
  const rows=admittedRows(frame.rows),lines=[];
  const wrapped=i=>!!(frame.row_wrapped?.[i]??rows[i]?.wrapped);
  let remaining=budget,limited=false,exhausted=false;
  if(!canvas.width||!canvas.height||!viewport.width||!viewport.height||
      viewport.left>canvas.left+.5||viewport.left+viewport.width<canvas.left+canvas.width-.5){
    return {grid:'',limited:true,exhausted:false};
  }
  const height=canvas.height/rows.length;
  const top=Math.max(0,Math.ceil((viewport.top-canvas.top-.5)/height));
  const bottom=Math.min(rows.length,Math.floor((viewport.top+viewport.height-canvas.top+.5)/height));
  for(let i=bottom-1;i>=top;){
    const last=i;
    while(i>0&&wrapped(i-1))i--;
    const first=i--;
    if(first<top||wrapped(last)){limited=true;continue;}
    let text='',hidden=false;
    for(let row=first;row<=last&&!hidden;row++){
      const end=(wrapped(row)?wrappedCopyEnd(frame,row):frame.hard_copy_ends?.[row])??frame.cols;
      for(let x=0;x<end;x++){
        const cell=rowCell(rows[row],x);
        if(cell.style&CELL_CONCEALED){hidden=true;break;}
        if(cell.width)text+=cell.text;
        if(text.length>budget){exhausted=true;break;}
      }
      if(exhausted)break;
    }
    if(hidden){limited=true;continue;}
    text=text.replace(/ +$/,'');
    const length=bytes.encode(text).length+(lines.length?1:0);
    if(exhausted||length>remaining){limited=exhausted=true;break;}
    remaining-=length;
    lines.push(text);
  }
  return {grid:lines.reverse().join('\n'),limited,exhausted};
}

export function quickSelectItems(snapshot,history){
  const invalid=()=>{throw Error('The Quick Select snapshot is invalid.');};
  if(!Array.isArray(snapshot?.items)||snapshot.items.length>128||
      typeof snapshot.limited!=='boolean'||!Number.isInteger(snapshot.scanned)||
      snapshot.scanned<0||snapshot.scanned>(history?32:0))invalid();
  const seen=new Set();
  let size=0;
  return snapshot.items.map(({value,kind,sequence})=>{
    if(!kinds.includes(kind)||typeof value!=='string'||!value||value.length>2048||
        /[\p{Cc}\u2028-\u202e\u2066-\u2069\ufffd\ud800-\udfff]/u.test(value)||seen.has(value)||
        (sequence!==null&&(!history||!snapshot.scanned||typeof sequence!=='string'||
          !/^[1-9][0-9]{0,19}$/.test(sequence)||BigInt(sequence)>0xffffffffffffffffn)))invalid();
    const length=bytes.encode(value).length;
    if(length>2048||(size+=length)>budget)invalid();
    seen.add(value);
    return {kind,value,sequence,search:(kind+' '+value).toLowerCase()};
  });
}

export function installQuickSelect(document,{getOwner,capture,scan,copy,report,restore}){
  const get=id=>document.querySelector('#quick-select'+id);
  const dialog=get(''),query=get('-query'),type=get('-type'),status=get('-status');
  const list=get('-items'),all=get('-all'),json=get('-json'),refresh=get('-refresh'),detail=get('-detail');
  let generation=0,owner=null,snapshot=null,items=[],rows=[],index=-1,copying=false;
  const current=id=>id===generation&&dialog.open&&owner&&owner===getOwner();
  const element=(tag,text)=>{
    const node=document.createElement(tag);
    node.textContent=text;
    return node;
  };
  function reset(){
    generation++;
    copying=false;snapshot=null;
    items=[];rows=[];index=-1;
    list.replaceChildren();detail.textContent=status.textContent='';
    query.removeAttribute('aria-activedescendant');
    all.disabled=json.disabled=true;
    refresh.disabled=false;
  }
  function updateOwner(){
    if(dialog.open&&getOwner()!==owner)dialog.close();
  }
  function choose(next){
    if(index>=0)list.children[index].setAttribute('aria-selected','false');
    index=rows.length?Math.max(0,Math.min(rows.length-1,next)):-1;
    if(index<0){
      detail.textContent='';query.removeAttribute('aria-activedescendant');return;
    }
    const node=list.children[index];
    node.setAttribute('aria-selected','true');
    query.setAttribute('aria-activedescendant',node.id);
    detail.textContent=rows[index].value;
    node.scrollIntoView({block:'nearest'});
  }
  function filter(){
    if(!snapshot)return;
    const {matches:next,error}=matchingItems(items,query.value,type.value);
    // A different spelling can leave the frozen results unchanged. Keep
    // existing nodes only when every slot still refers to the same item.
    if(next.length!==rows.length||next.some((item,i)=>item!==rows[i])){
      rows=next;
      renderRows();
    }
    status.textContent=(error??(rows.length?rows.length+' of '+items.length:'No matches'))+
      (snapshot.scanned?' · Grid + '+snapshot.scanned+' recent outputs':' · Current grid')+
      (snapshot.limited?' · Limited snapshot':'');
    all.disabled=json.disabled=!rows.length||copying;
    choose(0);
  }
  function renderRows(){
    index=-1;
    const id=generation;
    list.replaceChildren(...rows.map((item,i)=>{
      const row=document.createElement('li');
      row.id='quick-select-option-'+i;
      row.setAttribute('role','option');row.setAttribute('aria-selected','false');
      row.append(element('span',item.kind),element('code',item.value),
        element('small',item.sequence?'#'+item.sequence:'Grid'),element('kbd',i<9?'Alt+'+(i+1):''));
      row.addEventListener('click',()=>{
        if(!current(id)||item!==rows[i]||row!==list.children[i])return;
        choose(i);void copyMatches();
      });
      return row;
    }));
  }
  async function load(){
    reset();
    const id=generation;
    refresh.disabled=true;
    status.textContent='Reading visible text…';
    try{
      const request=capture();
      if(!request||!current(id))throw Error('The active terminal changed.');
      const result=await scan(request);
      if(!current(id))return;
      items=quickSelectItems(result,!!request.owner);
      snapshot=result;
      filter();
    }catch(error){
      if(current(id))status.textContent=String(error?.message??error);
    }finally{
      if(current(id))refresh.disabled=false;
      else if(id===generation)updateOwner();
    }
  }
  async function copyMatches(format='selected'){
    if(copying||!current(generation)||index<0)return;
    const selected=format==='selected'?[rows[index]]:rows,id=generation;
    copying=true;all.disabled=json.disabled=refresh.disabled=true;
    try{
      const values=selected.map(row=>row.value);
      await copy(format==='json'?JSON.stringify(values):values.join('\n'));
      if(!current(id))return;
      dialog.close();
      if(format==='json')report('Copied JSON array ('+values.length+').');
      else report(selected.length===1?'Copied '+selected[0].kind.toLowerCase()+'.':selected.length+' values copied.');
    }catch{
      if(current(id))status.textContent='Could not write to the clipboard. Try again.';
    }finally{
      if(current(id)){copying=false;refresh.disabled=false;all.disabled=json.disabled=!rows.length;}
    }
  }
  query.addEventListener('input',filter);
  type.addEventListener('change',()=>{filter();query.focus();});
  refresh.addEventListener('click',()=>{query.focus();void load();});
  all.addEventListener('click',()=>void copyMatches('lines'));
  json.addEventListener('click',()=>void copyMatches('json'));
  const close=get('-close');
  close.addEventListener('click',()=>dialog.close());
  dialog.addEventListener('close',()=>{
    if(dialog.open)return;
    const same=owner===getOwner();
    reset();owner=null;query.value=type.value='';
    if(same)restore();
  });
  // Closing the picker restores PTY focus before Enter is necessarily up.
  // Like the palette, track each physical key across WebKitGTK modifier
  // releases, which can reset repeat even while the key is still down.
  const held=new Map();
  const enterCode=event=>event.code&&event.code!=='Unidentified'?event.code:'';
  function holdEnter(event){
    held.set(enterCode(event),{chord:keyboardChord(event),changed:false});
  }
  document.addEventListener('keyup',event=>{
    if(event.key==='Enter')held.delete(enterCode(event));
    else if(held.size&&['Shift','Control','Alt','Meta'].includes(event.key)){
      for(const press of held.values())press.changed=true;
    }
  },true);
  document.addEventListener('keydown',event=>{
    if(!held.size||event.key!=='Enter')return;
    const code=enterCode(event),press=held.get(code);
    if(!press)return;
    if(press.chord!==keyboardChord(event))press.changed=true;
    // A fresh press can recover a missed release. Soft keyboards without
    // physical codes only suppress explicit repeats.
    if(event.repeat||(code&&press.changed))event.preventDefault();
    else held.delete(code);
  },true);
  document.defaultView?.addEventListener?.('blur',()=>held.clear());
  dialog.addEventListener('keydown',event=>{
    if(event.defaultPrevented||event.isComposing||event.keyCode===229||event.metaKey||
        event.getModifierState?.('AltGraph'))return;
    if(event.key==='Escape'){
      event.preventDefault();if(!event.repeat)dialog.close();return;
    }
    if(event.key==='F5'){
      event.preventDefault();if(!event.repeat&&!refresh.disabled)void load();return;
    }
    if(event.altKey&&!event.ctrlKey&&!event.shiftKey&&/^[1-9]$/.test(event.key)){
      event.preventDefault();
      const next=Number(event.key)-1;
      if(!event.repeat&&next<rows.length){choose(next);void copyMatches();}
      return;
    }
    if(event.key==='Enter'&&[json,all,refresh,close].includes(event.target)){
      if(event.repeat)event.preventDefault();
      else holdEnter(event); // Leave the initial activation to the native button.
      return;
    }
    if(event.target!==query||event.altKey||(event.ctrlKey&&event.shiftKey))return;
    if(event.key==='Enter'){
      event.preventDefault();
      if(!event.repeat){holdEnter(event);void copyMatches(event.shiftKey?'json':event.ctrlKey?'lines':'selected');}
      return;
    }
    if(event.ctrlKey||event.shiftKey)return;
    const step={ArrowUp:-1,ArrowDown:1,PageUp:-8,PageDown:8}[event.key];
    if(step){event.preventDefault();choose(index+step);}
  });
  function open(){
    if(dialog.open||!getOwner())return;
    owner=getOwner();query.value=type.value='';
    dialog.showModal();query.focus();
    void load();
  }
  return {open,updateOwner};
}
