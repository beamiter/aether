import {admittedRows,rowCell} from './channel-rows.js';
import {CELL_CONCEALED} from './frames-v4.js';
import {wrappedCopyEnd} from './terminal-selection.js';
import {createHeldKeys} from './shortcut-settings.js';
import {pageIndex} from './list-page.js';
import {endpointGroup,ipv4} from './quick-select-endpoint.js';

const bytes=new TextEncoder();
const budget=128*1024;
const kinds=['Path','URL','Address','Hash','UUID'];
const sourceNames=new Map([
  ['grid','grid'],['screen','grid'],['屏幕','grid'],['网格','grid'],
  ['history','history'],['历史','history'],
]);
const typeNames=new Map([
  ...kinds.map(kind=>[kind.toLowerCase(),kind]),
  ['路径','Path'],['网址','URL'],['链接','URL'],['地址','Address'],['哈希','Hash'],['标识符','UUID'],
]);
const markNames=new Map([['marked',true],['已标记',true],['unmarked',false],['未标记',false]]);
const presenceNames=new Map([
  ['line','line'],['行号','line'],['行','line'],['column','column'],['col','column'],['列号','column'],['列','column'],
  ['parent','parent'],['父目录','parent'],['space','space'],['空格','space'],['absolute','absolute'],['绝对路径','absolute'],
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

// All callers validate decimal spelling before converting to numbers.
const validPosition=n=>n>0&&n<=0xffffffff;
function lineRange(match){
  if(!match)return null;
  const first=Number(match[1]),last=Number(match[2]??match[1]);
  return validPosition(first)&&first<=last&&validPosition(last)?{first,last}:null;
}

function lineGroup(list,exclude){
  const ranges=[];
  for(const entry of list.split(/[,，、]/u)){
    const range=lineRange(/^([0-9]+)(?:-([0-9]+))?$/.exec(entry));
    if(!range)return null;
    ranges.push(range);
  }
  return {ranges,exclude};
}

function lineMatches(lines,{ranges,exclude}){
  const overlap=lines!=null&&ranges.some(r=>r.first<=lines.last&&lines.first<=r.last);
  return overlap!==exclude;
}

// Keep each column on its own line. A multi-line span can end at a
// smaller column, but both column endpoints must be explicit.
function anchor(fragment){
  const pair=/^l([0-9]+)c([0-9]+)(?:-l([0-9]+)c([0-9]+))?$/.exec(fragment);
  if(!pair)return lineRange(/^l([0-9]+)(?:-l?([0-9]+))?$/.exec(fragment));
  const first=Number(pair[1]),last=Number(pair[3]??pair[1]);
  const start=Number(pair[2]),end=Number(pair[4]??pair[2]);
  if(![first,last,start,end].every(validPosition)||last<first||(last===first&&end<start))return null;
  return {first,last,start,end};
}

function matchesLocation(span,lines,columns){
  const onLines=range=>lines.every(group=>lineMatches(range,group));
  if(!onLines(span))return false;
  if(!columns.length)return true;
  if(span?.start==null)return columns.every(group=>group.exclude);
  const {first,last,start,end}=span;
  if(first===last)return columns.every(group=>lineMatches({first:start,last:end},group));
  // An interior line covers every column. There are at most four possible
  // subspans, irrespective of how many line and column terms were entered.
  const allowed=[true];
  return columns.every(({ranges,exclude})=>{
    const from=ranges.some(r=>r.last>=start)?first:first+1;
    const to=ranges.some(r=>r.first<=end)?last:last-1;
    const index=(from-first)*2+(last-to);
    const hit=from<=to&&(allowed[index]??=onLines({first:from,last:to}));
    return hit!==exclude;
  });
}

// A keycap base is a literal character, never a fragment marker or wildcard.
const fragmentMarker=/#(?!\ufe0f?\u20e3)/u;
const wildcard=/\*(?!\ufe0f?\u20e3)/u;

function diagnosticLocation(leaf){
  const location=/\(([0-9]+)(?:,([0-9]+))?\)$/.exec(leaf);
  if(location){
    const name=leaf.slice(0,location.index),dot=name.lastIndexOf('.');
    const extension=name.slice(dot+1),line=Number(location[1]);
    const col=location[2]===undefined?null:Number(location[2]);
    if(dot>0&&!/[:?=]/.test(name)&&!fragmentMarker.test(name)&&/[a-z]/.test(extension)&&
        /^[a-z0-9_+-]+$/.test(extension)&&validPosition(line)&&(col===null||validPosition(col))){
      return {name,lines:{first:line,last:line,start:col,end:col}};
    }
  }
  return null;
}

function localRange(value,leaf){
  if(leaf===value||!leaf.includes('-'))return null;
  const suffix=/:([0-9]+)-([0-9]+)$/.exec(leaf);
  if(!suffix||!suffix.index||!/[\\/]/.test(value))return null;
  const name=leaf.slice(0,suffix.index),root=value.split(/[\\/]/,1)[0];
  if(name==='.'||name==='..'||/[:?]/.test(name)||fragmentMarker.test(name)||
      diagnosticLocation(name)||
      (root.includes(':')&&!/^[a-z]:(?:\\|\/(?!\/))/.test(value))||
      (value.startsWith('//')&&(/[@:#]/.test(value.slice(2).split('/',1)[0])||value.includes('?'))))return null;
  const lines=lineRange(suffix);
  return lines?{name,lines}:null;
}

// Native offsets distinguish escaped Unix spaces from Windows separators.
// Slice before case folding: a dotted capital I can change UTF-16 length.
function leafStart({value,path}){
  return path?.name?.[0]??Math.max(value.lastIndexOf('/'),value.lastIndexOf('\\'))+1;
}
function fileParts(item){
  if(item.kind!=='Path'&&item.kind!=='URL')return {name:''};
  const value=item.search.slice(item.kind.length+1);
  if(item.kind==='URL'||value.startsWith('sandbox:/mnt/data/')){
    const hash=value.indexOf('#');
    let path=hash<0?value:value.slice(0,hash);
    if(item.kind==='URL'){
      path=path.split('?',1)[0];
      const scheme=path.indexOf('://');
      if(scheme<0||path.lastIndexOf('/')<=scheme+2)return {name:''};
    }
    const name=path.slice(path.lastIndexOf('/')+1);
    return {name,lines:name&&hash>=0?anchor(value.slice(hash+1)):null};
  }
  const leaf=item.value.slice(leafStart(item)).toLowerCase();
  const range=localRange(value,leaf);
  if(range)return range;
  const hash=leaf.lastIndexOf('#');
  if(hash>=0){
    const lines=anchor(leaf.slice(hash+1)),name=leaf.slice(0,hash);
    if(lines&&!fragmentMarker.test(name)&&!/[?:]/.test(name))return {name,lines:name?lines:null};
  }
  const diagnostic=diagnosticLocation(leaf);
  if(diagnostic)return diagnostic;
  // Keep the existing filename filter for zero-based tool output.
  const suffix=/:([0-9]+)(?::([0-9]+))?$/.exec(leaf);
  if(suffix){
    const name=leaf.slice(0,suffix.index),line=Number(suffix[1]);
    const col=suffix[2]===undefined?null:Number(suffix[2]);
    const valid=name&&!/[:?]/.test(name)&&!fragmentMarker.test(name)&&validPosition(line)&&
      (col===null||(validPosition(col)&&(leaf!==value||!ipv4(name))));
    return {name,lines:valid?{first:line,last:line,start:col,end:col}:null};
  }
  return {name:leaf};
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

// Native path offsets are UTF-16 boundaries in the original text. Fold
// only after slicing so a dotted İ or an astral character cannot shift them.
function originalParent({kind,path,value}) {
  if(kind!=='Path'||!path?.name||!path.name[0])return '';
  const prefix=value.slice(0,path.name[0]);
  if(prefix==='/'||/^[a-z]:[\\/]$/i.test(prefix))return prefix;
  return /[\\/]$/.test(prefix)?prefix.slice(0,-1):'';
}

function normalizeDirectory(text) {
  // A Unix escape in "my\ folder" is distinct from a child named " folder".
  const windows=/^(?:[a-z]:[\\/]|[\\/]{2})/i.test(text);
  return text.replace(windows?/\\/g:/\\(?! )/g,'/').toLowerCase();
}

function explicitParent(item) {
  return normalizeDirectory(originalParent(item));
}

// Use the same original UTF-16 slice as Paths and Args. Never resolve a
// relative path, expand a tilde, or use the path part of a URL.
function pathFlags({path,value}) {
  if(!path)return {space:false,absolute:false};
  const text=value.slice(0,path.end);
  const slash=text.startsWith('/')&&(!text.startsWith('//')||
    (!/[@:#]/.test(text.slice(2).split('/',1)[0])&&!text.includes('?')));
  const drive=/^[a-z]:(?:\\|\/(?!\/))/i.test(text);
  const unc=/^\\\\(?![?.]\\)[^\\/: \t]+\\[^\\]/.test(text);
  return {space:text.includes(' '),absolute:slash||drive||unc};
}

function directoryFilter(raw,tree,exclude) {
  if(!raw||/[*?"“”「」『』\p{Cc}\p{Cf}\ufffd]/u.test(raw))return null;
  let key=normalizeDirectory(raw);
  const root=key==='/'||/^[a-z]:\/$/.test(key);
  if(!root) {
    if(key.endsWith('/'))key=key.slice(0,-1);
    const unc=key.startsWith('//');
    const parts=key.slice(unc?2:key.startsWith('/')?1:0).split('/');
    if(parts.includes('')||/^[a-z]:(?!\/)/.test(key))return null;
    if(unc&&(parts.length<2||/[: ]/.test(parts[0])||
        parts.slice(0,2).some(p=>p==='.'||p==='..')))return null;
  }
  const prefix=root?key:key+'/';
  return item=>{
    const parent=item.parent??=explicitParent(item);
    const hit=parent===key||(tree&&parent.startsWith(prefix)&&
      !(key==='/'&&parent.startsWith('//')));
    return hit!==exclude;
  };
}

// Apply exclusions to the dropdown's current scope. Validate every label
// before removing anything so a partial exclusion cannot widen a bulk copy.
function matchingItems(items,query,selectedType,marked){
  if(query.length>2048)return {matches:[],error:'Filter is limited to 2,048 characters'};
  let allowed=selectedType?[selectedType]:kinds,origins=['grid','history'];
  let markFilter=null;
  const words=new Set(),phrases=new Set(),extensions=[],names=[],lines=[],columns=[],endpoints=[],directories=[],presence=[];
  const text=query.toLowerCase();
  // Use the same Unicode whitespace boundaries as the native pickers.
  // Skip an entire quoted term, including any type-like text inside it.
  const terms=/\P{White_Space}+/gu;
  let match;
  while((match=terms.exec(text))){
    const token=match[0];
    const term=/^(-?)(type|类型|source|来源|ext|后缀|扩展名|name|文件名|parent|父目录|tree|目录树|has|有|line|行号|col|column|列号|列|is|状态|scheme|协议|host|主机|port|端口)[:：](.*)$/u.exec(token);
    const name=term&&(term[2]==='name'||term[2]==='文件名');
    const directory=term&&['parent','父目录','tree','目录树'].includes(term[2]);
    let value=name||directory?term[3]:token;
    const close=phraseEnds.get(value[0]);
    if(close){
      const start=terms.lastIndex-value.length+1,end=text.indexOf(close,start);
      value=end<0?'':text.slice(start,end);
      if(!/\P{White_Space}/u.test(value)||
          (end+1<text.length&&!/\p{White_Space}/u.test(text[end+1]))){
        if(!name&&!directory)return {matches:[],error:'Invalid phrase · Use paired quotes, e.g. “年度 报告”'};
        value='';
      }
      terms.lastIndex=end+1;
      if(!name&&!directory){phrases.add(value);continue;}
    }
    if(directory){
      const accept=directoryFilter(value,term[2]==='tree'||term[2]==='目录树',Boolean(term[1]));
      if(!accept)return {matches:[],error:'Invalid directory path · Try parent:src or tree:src -tree:src/build'};
      directories.push(accept);
      continue;
    }
    if(name){
      if(!value||/[\/?"“”「」『』]|\\(?! )|^[a-z]:\\/u.test(value)){
        return {matches:[],error:'Invalid filename · Try name:main.rs or -文件名：*.test.* · Only * is a wildcard'};
      }
      names.push({parts:value.split(wildcard),exclude:Boolean(term[1])});
      continue;
    }
    if(!term){words.add(token);continue;}
    if(['scheme','协议','host','主机','port','端口'].includes(term[2])){
      const group=endpointGroup(term[2],term[3],Boolean(term[1]));
      if(!group){
        const hint=['scheme','协议'].includes(term[2])?'scheme:https,ssh':
          ['host','主机'].includes(term[2])?'host:*.example.org or host:[::1]':'port:443,8000-8090';
        return {matches:[],error:'Invalid '+term[2]+' · Try '+hint};
      }
      endpoints.push(group);
      continue;
    }
    if(term[2]==='has'||term[2]==='有'){
      const field=presenceNames.get(term[3]);
      if(!field)return {matches:[],error:'Invalid presence filter · Try has:line, has:column, has:parent, has:space or has:absolute'};
      presence.push({field,exclude:Boolean(term[1])});
      continue;
    }
    if(term[2]==='is'||term[2]==='状态'){
      const state=markNames.get(term[3]);
      if(state===undefined)return {matches:[],error:'Invalid mark filter · Try is:marked or 状态：未标记'};
      const expected=state!==Boolean(term[1]);
      if(markFilter!==null&&markFilter!==expected)
        return {matches:[],error:'Choose either marked or unmarked values'};
      markFilter=expected;
      continue;
    }
    if(['col','column','列号','列'].includes(term[2])){
      const group=lineGroup(term[3],Boolean(term[1]));
      if(!group)return {matches:[],error:'Invalid column · Try col:2,4-9 or -列号：5'};
      columns.push(group);
      continue;
    }
    if(term[2]==='line'||term[2]==='行号'){
      const group=lineGroup(term[3],Boolean(term[1]));
      if(!group)return {matches:[],error:'Invalid line · Try line:7,12-20 or -行号：8-10'};
      lines.push(group);
      continue;
    }
    const source=term[2]==='source'||term[2]==='来源';
    if(!source&&term[2]!=='type'&&term[2]!=='类型'){
      const group=extensionGroup(term[3],Boolean(term[1]));
      if(!group)return {matches:[],error:'Invalid extension · Try ext:rs,md or -后缀：tar.gz'};
      extensions.push(group);
      continue;
    }
    const group=new Set();
    for(const label of term[3].split(/[,，、]/u)){
      const value=(source?sourceNames:typeNames).get(label);
      if(!value)return {matches:[],error:source
        ?'Invalid source · Try source:grid, source:history or -来源：历史'
        :'Invalid type · Use path, url, address, hash or uuid'};
      group.add(value);
    }
    const keep=value=>group.has(value)!==Boolean(term[1]);
    if(source)origins=origins.filter(keep);
    else allowed=allowed.filter(keep);
  }
  const tokens=[...words],literal=[...phrases];
  const matches=items.filter(item=>{
    if(markFilter!==null&&marked.has(item)!==markFilter)return false;
    if(!allowed.includes(item.kind)||!origins.includes(item.sequence===null?'grid':'history'))return false;
    if(directories.some(accept=>!accept(item))||endpoints.some(accept=>!accept(item)))return false;
    if(presence.some(({field,exclude})=>{
      const hit=field==='space'||field==='absolute'?(item.pathFlags??=pathFlags(item))[field]:
        field==='parent'?!!(item.parent??=explicitParent(item)):
        field==='line'?!!(item.file??=fileParts(item)).lines:
          (item.file??=fileParts(item)).lines?.start!=null;
      return hit===exclude;
    }))return false;
    if(extensions.length||names.length||lines.length||columns.length){
      // Search keys stay fixed until a fresh snapshot replaces the items.
      const file=item.file??=fileParts(item);
      if(!matchesLocation(file.lines,lines,columns))return false;
      const leaf=file.name;
      if(names.some(({parts,exclude})=>filenameMatches(leaf,parts)===exclude))return false;
      if(!extensions.every(({suffixes,exclude})=>suffixes.some(suffix=>
        leaf.length>suffix.length&&leaf.endsWith(suffix))!==exclude))return false;
    }
    return tokens.every(word=>item.search.includes(word))&&
      literal.every(phrase=>item.search.includes(phrase,item.kind.length+1));
  });
  return {matches,markFilter};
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

// The native scanner supplies UTF-16 offsets into the original value. Never
// slice the displayed spelling using the case-folded search key's length.
function validPath(value,path){
  const boundary=i=>Number.isInteger(i)&&i>=0&&i<=value.length&&
    !(value.charCodeAt(i)>=0xdc00&&value.charCodeAt(i)<=0xdfff);
  if(!path||!boundary(path.end)||!path.end)return false;
  const {name}=path;
  return name===null||(Array.isArray(name)&&name.length===2&&boundary(name[0])&&
    boundary(name[1])&&name[0]<name[1]&&name[1]<=path.end);
}

export function quickSelectItems(snapshot,history){
  const invalid=()=>{throw Error('The Quick Select snapshot is invalid.');};
  if(!Array.isArray(snapshot?.items)||snapshot.items.length>128||
      typeof snapshot.limited!=='boolean'||!Number.isInteger(snapshot.scanned)||
      snapshot.scanned<0||snapshot.scanned>(history?32:0))invalid();
  const seen=new Set();
  let size=0;
  return snapshot.items.map(({value,kind,sequence,path})=>{
    if(!kinds.includes(kind)||typeof value!=='string'||!value||value.length>2048||
        (path!==undefined&&(kind!=='Path'||!validPath(value,path)))||
        /[\p{Cc}\u2028-\u202e\u2066-\u2069\ufffd\ud800-\udfff]/u.test(value)||seen.has(value)||
        (sequence!==null&&(!history||!snapshot.scanned||typeof sequence!=='string'||
          !/^[1-9][0-9]{0,19}$/.test(sequence)||BigInt(sequence)>0xffffffffffffffffn)))invalid();
    const length=bytes.encode(value).length;
    if(length>2048||(size+=length)>budget)invalid();
    seen.add(value);
    return {kind,value,sequence,path,search:(kind+' '+value).toLowerCase()};
  });
}

export function installQuickSelect(document,{getOwner,capture,scan,copy,report,restore,allowArgsShortcut=()=>true}){
  const get=id=>document.querySelector('#quick-select'+id);
  const dialog=get(''),query=get('-query'),type=get('-type'),status=get('-status');
  const list=get('-items'),all=get('-all'),json=get('-json'),refresh=get('-refresh'),detail=get('-detail');
  const mark=get('-mark'),back=get('-back'),paths=get('-paths'),args=get('-args'),names=get('-names'),directories=get('-directories');
  const review=get('-review'),clear=get('-clear'),allLabel=get('-all-label'),jsonLabel=get('-json-label');
  const marked=new Set();
  let bulk=[],pathValues=[],nameValues=[],directoryValues=[],markFilter=null,beforeReview=null,summary='';
  let generation=0,owner=null,snapshot=null,items=[],rows=[],index=-1,copying=false,composing=false,loading=false;
  let appliedQuery='',appliedType='',filterRevision=0,compositionTimer=null,implicit=false,followEnd=false;
  const current=id=>id===generation&&dialog.open&&owner&&owner===getOwner();
  const committed=()=>!composing&&appliedQuery===query.value&&appliedType===type.value;
  const canSelect=()=>document.hasFocus?.()!==false&&!copying&&!!snapshot&&committed()&&current(generation);
  const element=(tag,text)=>{
    const node=document.createElement(tag);
    node.textContent=text;
    return node;
  };
  function syncButtons(){
    refresh.disabled=copying||loading||!committed();
    back.hidden=!beforeReview;
    review.hidden=!!beforeReview||!marked.size||(markFilter===true&&bulk.length===marked.size);
    clear.hidden=!marked.size;
    back.disabled=refresh.disabled||back.hidden;
    review.disabled=refresh.disabled||review.hidden;
    clear.disabled=refresh.disabled||clear.hidden;
    mark.disabled=refresh.disabled||!rows.some(item=>!marked.has(item));
    all.disabled=json.disabled=refresh.disabled||!bulk.length;
    paths.disabled=args.disabled=refresh.disabled||!pathValues.length;
    names.disabled=refresh.disabled||!nameValues.length;
    directories.disabled=refresh.disabled||!directoryValues.length;
    list.setAttribute('aria-busy',String(loading||!committed()));
  }
  function clearCompositionTimer(){
    clearTimeout(compositionTimer);
    compositionTimer=null;
  }
  function reset(){
    generation++;
    clearCompositionTimer();
    appliedQuery=query.value;appliedType=type.value;
    copying=loading=composing=implicit=false;snapshot=null;
    items=[];rows=[];bulk=[];index=-1;
    marked.clear();markFilter=beforeReview=null;summary='';
    list.replaceChildren();detail.textContent='';detail.tabIndex=-1;
    query.removeAttribute('aria-activedescendant');
    query.removeAttribute('aria-invalid');
    updateBulk();
  }
  function updateOwner(){
    if(dialog.open&&getOwner()!==owner)dialog.close();
  }
  const showFileEnd=item=>item.kind==='Path'||(item.kind==='URL'&&item.value.includes('#'));
  function valueLabel(item){
    if(!showFileEnd(item))return element('code',item.value);
    // Let the directory shrink first. Keep punctuation and RTL text in
    // the original order even when the filename itself needs clipping.
    const code=element('code',''),leaf=element('bdi','');
    const cut=Math.max(0,leafStart(item)-1);
    code.className='quick-select-path';
    // Flex items otherwise introduce a spoken space inside the path.
    code.setAttribute('aria-label',item.value);
    if(cut)code.append(element('bdi',item.value.slice(0,cut)));
    leaf.append(element('bdi',item.value.slice(cut)));
    code.append(leaf);
    return code;
  }
  let followedHeight=0;
  function revealChoice(){
    if(!dialog.open||index<0)return;
    list.children[index].scrollIntoView({block:'nearest'});
    detail.tabIndex=detail.scrollHeight>detail.clientHeight?0:-1;
    if(followEnd){
      followedHeight=detail.scrollHeight;
      detail.scrollTop=followedHeight;
    }
  }
  const Observe=document.defaultView?.ResizeObserver;
  if(Observe){
    const observer=new Observe(revealChoice);
    observer.observe(list);
    observer.observe(detail);
  }
  detail.addEventListener('scroll',()=>{
    // A scroll queued before a reflow is not a request to leave the file
    // name. Only stop following if the preview still has the same height.
    if(followEnd&&detail.scrollHeight===followedHeight&&detail.scrollTop+detail.clientHeight<followedHeight-1)
      followEnd=false;
  });
  function choose(next){
    if(index>=0)list.children[index].removeAttribute('data-active');
    index=rows.length?Math.max(0,Math.min(rows.length-1,next)):-1;
    if(index<0){
      detail.textContent='';detail.tabIndex=-1;query.removeAttribute('aria-activedescendant');return;
    }
    const node=list.children[index];
    node.setAttribute('data-active','true');
    query.setAttribute('aria-activedescendant',node.id);
    detail.textContent=rows[index].value;
    followEnd=showFileEnd(rows[index]);
    if(!followEnd)detail.scrollTop=0;
    revealChoice();
  }
  function updateBulk(){
    // Never silently copy hidden marks or fall back to copying every match.
    // Keep the snapshot order even when marks span several different queries.
    const visible=marked.size?rows.filter(item=>marked.has(item)):rows;
    const hidden=marked.size?marked.size-visible.length:0;
    bulk=hidden?[]:visible;
    const files=new Set(),leaves=new Set(),parents=new Set();
    for(const item of bulk){
      const {path,value}=item;
      if(!path)continue;
      files.add(value.slice(0,path.end));
      if(path.name)leaves.add(value.slice(...path.name));
      const parent=originalParent(item);
      if(parent)parents.add(parent);
    }
    pathValues=[...files];nameValues=[...leaves];directoryValues=[...parents];
    status.textContent=summary+(marked.size?' · '+marked.size+' marked':'')+
      (hidden?' ('+hidden+' hidden) · Show marked to copy':'');
    allLabel.textContent=marked.size?'Copy marked':'Copy all';
    jsonLabel.textContent=marked.size?'Marked JSON':'Copy JSON';
    json.title=marked.size?'Copy marked values as a JSON array':'Copy filtered values as a JSON array';
    syncButtons();
  }
  function filter(position=0,force=false,preferred){
    if(!dialog.open||composing)return;
    // Canceling the IME or receiving a trailing input for the same commit
    // must not move the selection that Enter is about to copy.
    if(!force&&committed())return;
    filterRevision++;
    appliedQuery=query.value;appliedType=type.value;
    // A new committed filter supersedes a review, but IME cancellation,
    // mark changes and trailing input events must keep its return point.
    if(appliedQuery!=='is:marked'||appliedType)beforeReview=null;
    if(!snapshot)return syncButtons();
    const {matches:next,error,markFilter:state}=matchingItems(items,query.value,type.value,marked);
    markFilter=state??null;
    query.setAttribute('aria-invalid',String(!!error));
    // A different spelling can leave the frozen results unchanged. Keep
    // existing nodes only when every slot still refers to the same item.
    if(next.length!==rows.length||next.some((item,i)=>item!==rows[i])){
      rows=next;
      renderRows();
    }
    const remove=appliedQuery==='is:marked'?'is:marked':'the mark filter';
    const empty=markFilter&&!marked.size?'No marks · Remove '+remove+' to browse':'No matches';
    summary=(error??(rows.length?rows.length+' of '+items.length:empty))+
      (snapshot.scanned?' · Grid + '+snapshot.scanned+' recent outputs':' · Current grid')+
      (snapshot.limited?' · Limited snapshot':'');
    updateBulk();
    const restored=preferred?rows.indexOf(preferred):-1;
    choose(restored<0?position:restored);
  }
  function toggleMark(){
    if(index<0||!canSelect())return;
    const item=rows[index];
    if(!marked.delete(item))marked.add(item);
    if(markFilter!==null){
      filter(index,true);
    }else{
      list.children[index].setAttribute('aria-selected',String(marked.has(item)));
      updateBulk();
    }
    query.focus();
  }
  function markShown(){
    if(mark.disabled||!canSelect())return;
    query.focus();
    // Add the whole filtered set before an unmarked-only view removes
    // those rows. Marks outside this filter still block bulk copy.
    for(const item of rows)marked.add(item);
    if(markFilter!==null)filter(index,true);
    else{
      for(const row of list.children)row.setAttribute('aria-selected','true');
      updateBulk();
    }
  }
  function renderRows(){
    index=-1;
    const id=generation;
    list.replaceChildren(...rows.map((item,i)=>{
      const row=document.createElement('li');
      row.id='quick-select-option-'+i;
      row.setAttribute('role','option');row.setAttribute('aria-selected',String(marked.has(item)));
      const kind=element('span',''),box=element('i','');
      box.setAttribute('aria-hidden','true');
      box.title='Toggle mark (Insert or Shift+click)';
      kind.append(box,element('bdi',item.kind));
      row.append(kind,valueLabel(item),
        element('small',item.sequence?'#'+item.sequence:'Grid'),element('kbd',i<9?'Alt+'+(i+1):''));
      row.addEventListener('click',event=>{
        if(id!==generation||!canSelect()||item!==rows[i]||row!==list.children[i])return;
        choose(i);
        if(event?.target===box||event?.shiftKey)toggleMark();
        else {query.focus();void copyMatches();}
      });
      return row;
    }));
  }
  async function load(){
    reset();
    const id=generation;
    loading=true;syncButtons();
    status.textContent='Reading visible text…';
    try{
      const request=capture();
      if(!request||!current(id))throw Error('The active terminal changed.');
      const result=await scan(request);
      if(!current(id))return;
      items=quickSelectItems(result,!!request.owner);
      snapshot=result;
      // The native reply can arrive after WebKit changed the field but
      // before it sent input. Only committed edits may populate the list.
      if(committed())filter(0,true);
      else appliedQuery=null;
    }catch(error){
      if(current(id))status.textContent=String(error?.message??error);
    }finally{
      if(current(id)){loading=false;syncButtons();}
      else if(id===generation)updateOwner();
    }
  }
  async function copyMatches(format='selected'){
    if(index<0||!canSelect())return;
    const selected=format==='selected'?[rows[index]]:bulk,id=generation;
    const values=format==='paths'||format==='args'?pathValues:format==='names'?nameValues:format==='directories'?directoryValues:selected.map(row=>row.value);
    if(!values.length)return;
    // The filter remains editable during a native write. A later edit,
    // even one undone before the reply, owns the focus and the results.
    const revision=filterRevision;
    const sameFilter=()=>revision===filterRevision&&committed();
    const restoreAction=buttons.includes(document.activeElement);
    const action={paths,args,names,directories,json,lines:all,selected:query}[format];
    // Keep host shortcuts out of an in-flight copy and make Enter retry
    // the same action on failure unless focus has moved elsewhere.
    if(restoreAction)dialog.focus();
    copying=true;syncButtons();
    try{
      // Match jterm_core::process::shell_single_quote exactly. POSIX shells
      // concatenate these single- and double-quoted segments into one word.
      const text=format==='args'?values.map(value=>"'"+value.replaceAll("'","'\"'\"'")+"'").join(' '):
        format==='json'?JSON.stringify(values):values.join('\n');
      await copy(text);
      if(!current(id))return;
      if(!sameFilter()){
        status.textContent+=' · Previous selection copied.';
        return;
      }
      dialog.close();
      if(format==='json')report('Copied JSON array ('+values.length+').');
      else if(format==='args')report('Copied '+values.length+' POSIX shell argument'+(values.length===1?'':'s')+'.');
      else if(format==='paths'||format==='names'||format==='directories'){
        const label=format==='paths'?'path':format==='names'?'file name':'directory';
        report('Copied '+values.length+' '+(values.length===1?label:format==='directories'?'directories':label+'s')+'.');
      }
      else report(selected.length===1?'Copied '+selected[0].kind.toLowerCase()+'.':selected.length+' values copied.');
    }catch{
      if(current(id))status.textContent=sameFilter()?'Could not write to the clipboard. Try again.':
        status.textContent+' · Previous clipboard write failed.';
    }finally{
      if(current(id)){
        copying=false;syncButtons();
        if(restoreAction&&sameFilter()&&document.activeElement===dialog&&!action.disabled)action.focus();
      }
    }
  }
  // Composition can outlive a scan. Never confirm the previous match or
  // a partial candidate via a pointer shortcut while the IME owns input.
  function beginComposition(inferred=false){
    if(!dialog.open)return;
    clearCompositionTimer();
    if(!inferred||!composing)implicit=inferred;
    if(composing)return;
    filterRevision++;
    composing=true;syncButtons();
  }
  function finishComposition(){
    if(!composing)return;
    clearCompositionTimer();
    composing=implicit=false;filter();syncButtons();
  }
  function deferComposition(){
    if(composing&&compositionTimer===null)compositionTimer=setTimeout(finishComposition,180);
  }
  query.addEventListener('compositionstart',()=>beginComposition());
  query.addEventListener('blur',deferComposition);
  query.addEventListener('compositionend',event=>{
    if(!composing)return;
    // GTK ends the deleted preedit with empty data before delivering the
    // committed text. Wait for that commit or keyup. Pointer cancels may
    // have no keyup, so let an idle cancellation settle too.
    if(event?.data!=='')return finishComposition();
    deferComposition();
  });
  query.addEventListener('keyup',event=>{
    if(compositionTimer!==null&&!event.isComposing)finishComposition();
  });
  query.addEventListener('input',event=>{
    // Some keyboards send just a pair of input events. An explicit
    // composition still owns the field until its own end or cancellation.
    if(event?.isComposing){
      // GTK may flag the final insert after an empty end as composing.
      // Keep its keyup fallback, but cancel it for a renewed preedit.
      if(compositionTimer===null||event.inputType!=='insertFromComposition')beginComposition(true);
    }
    else if(implicit&&compositionTimer===null)finishComposition();
    else filter();
  });
  type.addEventListener('change',()=>{filter();query.focus();});
  function refreshSnapshot(){
    if(refresh.disabled||!committed()||!current(generation))return;
    // Disabling a focused button can strand WebKit focus on the document.
    query.focus();void load();
  }
  refresh.addEventListener('click',refreshSnapshot);
  mark.addEventListener('click',markShown);
  function showMarked(){
    if(review.disabled||!canSelect())return;
    query.focus();
    beforeReview={text:appliedQuery,type:appliedType,index,item:rows[index]};
    type.value='';query.value='is:marked';filter(0,true);
  }
  function restoreFilters(){
    if(!beforeReview||!canSelect())return;
    const saved=beforeReview;
    beforeReview=null;
    query.focus();
    type.value=saved.type;query.value=saved.text;
    filter(saved.index,true,saved.item);
  }
  review.addEventListener('click',showMarked);
  back.addEventListener('click',restoreFilters);
  clear.addEventListener('click',()=>{
    if(clear.disabled||!canSelect())return;
    query.focus();
    marked.clear();
    if(markFilter!==null){
      filter(0,true);
    }else{
      for(const row of list.children)row.setAttribute('aria-selected','false');
      updateBulk();
    }
  });
  all.addEventListener('click',()=>void copyMatches('lines'));
  json.addEventListener('click',()=>void copyMatches('json'));
  paths.addEventListener('click',()=>void copyMatches('paths'));
  args.addEventListener('click',()=>void copyMatches('args'));
  names.addEventListener('click',()=>void copyMatches('names'));
  directories.addEventListener('click',()=>void copyMatches('directories'));
  const close=get('-close');
  const order=[back,review,clear,close,query,type,refresh,detail,mark,paths,args,names,directories,json,all];
  const buttons=order.filter(node=>node!==query&&node!==type&&node!==detail);
  close.addEventListener('click',()=>dialog.close());
  dialog.addEventListener('cancel',event=>{if(composing)event.preventDefault();});
  dialog.addEventListener('close',()=>{
    if(dialog.open)return;
    const same=owner===getOwner();
    query.value=type.value='';reset();owner=null;
    if(same)restore();
  });
  const held=createHeldKeys();
  const holdShortcut=held.hold;
  document.addEventListener('keyup',held.release,true);
  document.addEventListener('keydown',event=>{
    if(held.blocks(event))event.preventDefault();
  },true);
  document.defaultView?.addEventListener?.('blur',held.clear);
  dialog.addEventListener('keydown',event=>{
    if(composing||event.isComposing||event.keyCode===229||event.key==='Process'||event.key==='Dead'){
      held.holdComposition(event);
      if(!event.repeat&&event.altKey&&!event.ctrlKey&&!event.shiftKey&&!event.metaKey&&
          !event.getModifierState?.('AltGraph')&&/^(Digit[1-9]|Numpad[1-9]|Key[AND])$/.test(event.code))holdShortcut(event);
      // The search field can clear the committed filter before the dialog
      // receives a native cancel, including just after an empty GTK end.
      if(event.key==='Escape')event.preventDefault();
      return;
    }
    if(event.defaultPrevented)return;
    const button=buttons.includes(event.target);
    if(event.key===' '&&button&&(event.ctrlKey||event.altKey||event.metaKey||event.getModifierState?.('AltGraph'))){
      // The picker shortcut or an IME switch can click a native button on release.
      event.preventDefault();
      if(!event.repeat)holdShortcut(event);
      return;
    }
    if(event.metaKey||event.getModifierState?.('AltGraph'))return;
    if(event.ctrlKey&&!event.altKey){
      // Let the input method handle the first Ctrl+Space in the field.
      if(event.key===' '&&event.target===query){
        if(!event.repeat)holdShortcut(event);
        return;
      }
      const key=event.key.toLowerCase();
      if(event.shiftKey?key==='a':key==='m'||key==='f'){
        event.preventDefault();
        if(event.repeat)return;
        holdShortcut(event);
        if(copying||!current(generation))return;
        if(key==='a')markShown();
        else if(key==='f'){query.focus();query.select();}
        else if(beforeReview)restoreFilters();
        else showMarked();
        return;
      }
    }
    const backTab=event.key==='ISOLeftTab'||event.key==='ISO_Left_Tab';
    if((backTab||event.key==='Tab'||event.code==='Tab')&&!event.ctrlKey&&!event.altKey){
      // The combobox owns list navigation. Only overflowing details need a scroll stop.
      event.preventDefault();
      const stops=order.filter(node=>!node.disabled&&!node.hidden&&(node!==detail||node.tabIndex===0));
      const i=stops.indexOf(event.target);
      const next=backTab||event.shiftKey?(i<=0?stops.length-1:i-1):(i+1)%stops.length;
      stops[next].focus();
      return;
    }
    if(event.key==='Escape'){
      event.preventDefault();
      if(!event.repeat){holdShortcut(event);dialog.close();}
      return;
    }
    if(event.key==='F5'){
      event.preventDefault();
      if(!event.repeat&&!event.altKey&&!event.ctrlKey&&!event.shiftKey)refreshSnapshot();
      return;
    }
    if(event.altKey&&!event.ctrlKey&&!event.shiftKey&&/^[1-9]$/.test(event.key)){
      event.preventDefault();
      const next=Number(event.key)-1;
      if(!event.repeat&&next<rows.length&&canSelect()){holdShortcut(event);choose(next);void copyMatches();}
      return;
    }
    const pathKey=event.ctrlKey&&event.shiftKey&&!event.altKey&&event.key==='Enter';
    const nameKey=event.altKey&&!event.ctrlKey&&!event.shiftKey&&event.key.toLowerCase()==='n';
    const directoryKey=event.altKey&&!event.ctrlKey&&!event.shiftKey&&event.key.toLowerCase()==='d';
    const argsKey=event.altKey&&!event.ctrlKey&&!event.shiftKey&&event.key.toLowerCase()==='a';
    if(argsKey&&!allowArgsShortcut())return;
    if(pathKey||nameKey||directoryKey||argsKey){
      const target=pathKey?paths:nameKey?names:directoryKey?directories:args;
      event.preventDefault();
      if(!event.repeat&&canSelect()&&!target.disabled){
        holdShortcut(event);
        void copyMatches(pathKey?'paths':nameKey?'names':directoryKey?'directories':'args');
      }
      return;
    }
    if(event.key==='Enter'&&!event.altKey&&(event.target===query||event.target===detail||
        button&&(event.ctrlKey||event.shiftKey))){
      event.preventDefault();
      if(!event.repeat){holdShortcut(event);void copyMatches(event.shiftKey?'json':event.ctrlKey?'lines':'selected');}
      return;
    }
    if(event.key==='Enter'&&button){
      if(event.repeat)event.preventDefault();
      else holdShortcut(event); // Leave the initial activation to the native button.
      return;
    }
    if(event.target!==query||event.altKey||event.shiftKey)return;
    let key=event.key;
    if(event.ctrlKey){
      if(key.toLowerCase()==='n')key='ArrowDown';
      else if(key.toLowerCase()==='p')key='ArrowUp';
      else if(key!=='Home'&&key!=='End')return;
      if(!event.repeat)holdShortcut(event,{allowRepeat:true});
    }else if(key==='Home'||key==='End')return;
    if(key==='Insert'){
      event.preventDefault();
      if(!event.repeat)toggleMark();
      return;
    }
    if(!['ArrowUp','ArrowDown','PageUp','PageDown','Home','End'].includes(key))return;
    event.preventDefault();
    if(index<0||!canSelect())return;
    const step=key==='ArrowDown'||key==='PageDown'?1:-1;
    if(key==='Home'||key==='End')choose(key==='Home'?0:rows.length-1);
    else if(key.startsWith('Page'))choose(pageIndex(list.children,index,step,list.clientHeight,row=>row));
    else choose(index+step);
  });
  function open(){
    if(dialog.open||!getOwner())return;
    owner=getOwner();query.value=type.value='';
    dialog.showModal();query.focus();
    void load();
  }
  return {open,updateOwner};
}
