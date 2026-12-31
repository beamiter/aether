import {MAX_IMAGE_BYTES,rasterInfo,decodeRaster} from './raster-preview.js';
import {admittedRows,rowCell} from './channel-rows.js';
import {CELL_CONCEALED} from './frames-v4.js';
// Host-owned, opt-in local snapshot preview. No terminal output grants access:
// only File objects supplied by the user's directory picker may be read.
const MAX_FILES=2048, MAX_TEXT_BYTES=256*1024;
const TEXT_EXT=/(?:(?:\.(?:txt|md|markdown|mdx|tsx?|jsx?|mjs|cjs|mts|cts|json|jsonc|css|scss|less|rs|toml|ya?ml|svg|html?|xml|sh|bash|zsh|fish|nix|py|pyi|c|h|cc|cpp|cxx|hpp|hh|go|sql|diff|patch|java|kt|kts|rb|swift|lua|zig|ini|conf|cfg|csv|tsv|log|proto|graphql|gql))|(?:(?:^|\/)(?:Dockerfile(?:\.[^/:]+)?|Makefile|GNUmakefile)))(?::[0-9]+){0,2}$/i;
export function localSnapshotPath(path){
 if(typeof path!=='string'||path.length>4096||!path||/^[A-Za-z]:/.test(path)||path.startsWith('/')||path.includes('\\')||/[\p{Cc}\p{Cf}]/u.test(path))return null;
 const parts=path.split('/');
 // Only a numeric suffix on the final filename is a literal colon name.
 // Never admit schemes, drive letters or colon-bearing directories.
 if(parts.some((p,i)=>p.includes(':')&&(i!==parts.length-1||!/^[^:]+(?::[0-9]+){1,2}$/.test(p))))return null;
 return parts.every(p=>p&&p!=='.'&&p!=='..')?path:null;
}
const IMAGE_EXT=/\.(?:png|jpe?g)$/i;
export function createFilePreview({render,onError,decodeImage=decodeRaster}){
 let files=new Map(),root=null,generation=0,reading=false,single=false,queued=null;
 function wakeNext(){queued?.();queued=null;}
 function invalidate(){generation++;wakeNext();}
 function clear(){invalidate();files=new Map();root=null;single=false;render(null);}
 function select(list){
  clear();
  if(!list||!Number.isInteger(list.length)||list.length>MAX_FILES){onError('Folder exceeds the 2048-file limit. Choose a smaller folder or use Select one source file without enumerating the project.');return [];}
  const next=new Map();let chosen=null;
  for(const file of list){
   const path=localSnapshotPath(file.webkitRelativePath),split=path?.indexOf('/')??-1;
   if(split<1){onError('Directory selection is unavailable or contains an unsafe path.');return [];}
   const name=path.slice(0,split),relative=path.slice(split+1);
   if((chosen!==null&&chosen!==name)||next.has(relative)){onError('Ambiguous directory selection; nothing is authorized.');return [];}
   chosen=name;next.set(relative,file);
  }
  files=next;root=chosen;return [...files.keys()].filter(p=>TEXT_EXT.test(p)||IMAGE_EXT.test(p)).sort();
 }
 // A single explicit file needs no directory enumeration. Its basename is
 // only a display key, never a terminal-relative path or filesystem authority.
 function selectFile(file){
  clear();
  if(!file||!localSnapshotPath(file.name)||file.name.includes('/')){
   onError('Select one source file with a safe basename.');return [];
  }
  single=true;root='Explicit single-file snapshot';files.set(file.name,file);
  return [file.name];
 }
 async function show(path,{latest=false,validate}={}){
  if(reading&&!latest){onError('A preview read is still in progress. Retry when it finishes.');return;}
  invalidate();
  const ticket=generation,owner=root;
  let acquired=false;
  try{
   validate?.();
   if(!localSnapshotPath(path)||!files.has(path))throw Error('Not in the explicitly selected local folder snapshot.');
   const file=files.get(path),image=IMAGE_EXT.test(path),limit=image?MAX_IMAGE_BYTES:MAX_TEXT_BYTES;
   if(!TEXT_EXT.test(path)&&!image)throw Error('Unsupported preview type.');
   if(!Number.isSafeInteger(file.size)||file.size<0||file.size>limit)throw Error(image?'Image exceeds 2 MiB.':'Preview exceeds the 256 KiB text limit.');
   // File.arrayBuffer cannot be cancelled. An interactive switch replaces
   // the waiting choice, while the running read/decoder keeps its one slot.
   render({path,text:'Loading local source…',root:owner});
   if(ticket!==generation)return;
   if(reading){
    await new Promise(resolve=>{queued=resolve;});
    if(ticket!==generation)return;
    validate?.();
   }
   acquired=reading=true;
   const bytes=await file.arrayBuffer();
   if(ticket!==generation||owner!==root)return;
   validate?.();
   if(bytes.byteLength>limit)throw Error(image?'Image exceeds 2 MiB.':'Preview exceeds the 256 KiB text limit.');
   if(image){
    const info=rasterInfo(bytes,path);
    const bitmap=await decodeImage(bytes,info);
    try{
     if(ticket!==generation||owner!==root)return;
     validate?.();
     if(bitmap.width!==info.width||bitmap.height!==info.height)throw Error('Decoded image dimensions do not match the admitted header.');
     render({path,root:owner,bitmap,...info});
    }finally{bitmap.close();}
    return;
   }
   const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
   if(text.includes('\0'))throw Error('Binary content is not a text preview.');
   // The renderer uses textContent, including for Markdown, TSX, HTML and SVG.
   render({path,text,root:owner},{directory:single?null:owner,path,bytes});
  }catch(error){
   if(ticket!==generation||owner!==root)return;
   const message=String(error?.message??error);
   render(null,null,message);onError(message);
  }finally{if(acquired){reading=false;wakeNext();}}
 }
 function dismiss(){invalidate();render(null);}
 return {select,selectFile,show,dismiss,clear,authorizedPaths:()=>[...files.keys()]};
}

// Match only exact names in the explicitly selected snapshot. This is not a
// generic path parser or OSC 8 resolver. Positive location suffixes belong
// only to the matched browser-authorized file.
// Authorized literal numeric-colon filenames win over location interpretations.
export function selectedPathAtCell(frame,row,column,paths){
 return selectedReferenceAtCell(frame,row,column,paths)?.path??null;
}

const QUOTE_CLOSE = new Map([
 ['`','`'], ["'", "'"], ['"','"'], ['“','”'], ['‘','’'],
 ['「','」'], ['『','』'], ['《','》'],
]);

function referenceLocation(text,offset){
 // The caller checks the boundary after the complete numeric suffix.
 const match=/^:([1-9][0-9]{0,9})(?::([1-9][0-9]{0,9}))?/.exec(text.slice(offset,offset+22));
 if(!match)return null;
 const line=Number(match[1]),byteColumn=match[2]?Number(match[2]):null;
 if(line>4294967295||(byteColumn!==null&&byteColumn>4294967295))return null;
 return {end:offset+match[0].length,line,byteColumn};
}

export function sameFileReference(a,b){
 return !!a&&!!b&&a.path===b.path&&a.line===b.line&&a.column===b.column;
}

function paintedReference(text,at,paths,explicitOnly,hidden){
 // Preserve ambiguity checks against the original, including literal colon
 // names. Cutting hidden clusters must never select a different sibling.
 const original=selectedReferenceAtText(text,at,paths,explicitOnly);
 if(!original||!hidden.length)return original;
 let masked='',offset=0;
 for(const [start,end] of hidden){
  masked+=text.slice(offset,start)+'\0'.repeat(end-start);
  offset=end;
 }
 const visible=selectedReferenceAtText(masked+text.slice(offset),at,paths,explicitOnly);
 return sameFileReference(original,visible)?original:null;
}

function referenceTextAtCell(frame,row,column){
 const rows=admittedRows(frame.rows);
 let first=row,last=row,explicitOnly=false,cutBefore=false,cutAfter=false;
 if(Number.isInteger(frame.version)&&frame.version>=4){
  // Only admitted Channel rows carry an authoritative wrap into the next row.
  while(first>0&&rows[first-1].wrapped===true)first--;
  while(last+1<rows.length&&rows[last].wrapped===true)last++;
  for(let index=first;index<=last;index++){
   if(frame.wrap_margins?.[index]!=='resized')continue;
   // Physical cropping and padding leave the original wrap in place but no
   // longer prove a filename across it, including bare fragments on either side.
   explicitOnly=true;
   cutBefore=row>first;
   cutAfter=rows[row].wrapped===true;
   first=last=row;
   break;
  }
  if(!explicitOnly&&rows[last].wrapped===true)return null;
 }
 // No selected local path or delimiter can contain this cut marker.
 const hidden=[];
 let text=cutBefore?'\0':'',at=-1;
 for(let index=first;index<=last;index++){
  const cells=rows[index];
  let end=frame.wrap_copy_ends?.[index]??cells.length;
  if(index<last){
   const margin=frame.wrap_margins?.[index];
   if(margin==='synthetic_gap'&&end===cells.length){
    end--;
    if(index===row&&column===end)return null;
   }else if(margin!=='written_space'||end!==cells.length){
    const edge=rowCell(cells,end-1);
    // Without provenance, a rendered blank can be a printed space or a gap.
    if(edge.width===1&&edge.text===' '&&rowCell(rows[index+1],0).width===2)return null;
   }
  }
  for(let col=0;col<end;col++){
   const cell=rowCell(cells,col);
   if(index===row&&col===column)at=cell.width===0?Math.max(0,text.length-1):text.length;
   if(cell.width!==0){
    if(cell.style&CELL_CONCEALED)hidden.push([text.length,text.length+cell.text.length]);
    text+=cell.text;
   }
  }
 }
 return at<0?null:{text:cutAfter?text+'\0':text,at,explicitOnly,hidden};
}

function angleDestinationAt(text,at){
 for(const match of text.matchAll(/\]\(<([^<>\r\n]*)>\)/gu)){
  const start=match.index+3,end=start+match[1].length;
  if(at<match.index||at>=end+2)continue;
  return at>=start&&at<end?match[1]:null;
 }
 return undefined;
}

export function selectedReferenceAtCell(frame,row,column,paths){
 if(!frame||!Number.isInteger(row)||!Number.isInteger(column)||row<0||column<0||column>=frame.cols||!frame.rows[row])return null;
 const reference=referenceTextAtCell(frame,row,column);
 if(!reference)return null;
 return paintedReference(reference.text,reference.at,paths,reference.explicitOnly,reference.hidden);
}

export function selectedReferenceAtHistoryCell(page,row,column,paths){
 if(typeof page?.referenceStartComplete!=='boolean'||!Array.isArray(page.uncertainReferenceRows)||
    !Number.isInteger(row)||!Number.isInteger(column)||row<0||column<0||!page.rows[row]?.[column])return null;
 let first=row,last=row;
 while(first>0&&page.rows[first-1].wrapped)first--;
 while(last+1<page.rows.length&&page.rows[last].wrapped)last++;
 if((first===0&&!page.referenceStartComplete)||page.rows[last].wrapped)return null;
 for(let i=first;i<=last;i++)if(page.uncertainReferenceRows[i]!==false)return null;
 const cells=page.rows[row],lead=column-Number(cells[column].width===0);
 const cell=cells[lead],bounds=page.offsets[row];
 if(!cell||cell.hyperlink_id!==undefined||lead+1>=bounds.length||bounds[lead+1]<=bounds[lead])return null;
 const start=page.offsets[first][0],end=page.offsets[last].at(-1),at=bounds[lead]-start;
 if(at<0||at>=end-start)return null;
 const hidden=[];
 for(let i=first;i<=last;i++){
  const offsets=page.offsets[i];
  for(let col=0;col+1<offsets.length;col++){
   if(offsets[col]<offsets[col+1]&&(page.rows[i][col].style&CELL_CONCEALED))
    hidden.push([offsets[col]-start,offsets[col+1]-start]);
  }
 }
 return paintedReference(page.text.slice(start,end),at,paths,false,hidden);
}

// Completed cards expose literal spans of their captured text. Keep the
// delimiters outside the clickable text and never bridge a captured newline.
export function completedReferenceRanges(text){
 const ranges=[];
 for(const match of text.matchAll(/\]\(<[^<>\r\n]+>\)|`[^`\r\n]+`|"[^"\r\n]+"|'[^'\r\n]+'|“[^”\r\n]+”|‘[^’\r\n]+’|「[^」\r\n]+」|『[^』\r\n]+』|《[^》\r\n]+》/gu)){
  const angle=match[0].startsWith('](<');
  const start=match.index+(angle?3:1),end=match.index+match[0].length-(angle?2:1);
  const path=text.slice(start,end).replace(/^\.\//,'');
  if(localSnapshotPath(path)&&(TEXT_EXT.test(path)||IMAGE_EXT.test(path)))ranges.push({start,end});
 }
 return ranges;
}

export function selectedReferenceAtCompletedText(text,at,paths){
 if(!Number.isInteger(at)||at<0||at>=text.length||text[at]==='\n')return null;
 const start=at===0?0:text.lastIndexOf('\n',at-1)+1,end=text.indexOf('\n',at);
 return selectedReferenceAtText(text.slice(start,end===-1?text.length:end),at-start,paths,true);
}

function selectedReferenceAtText(text,at,paths,explicitOnly=false){
 const destination=angleDestinationAt(text,at);
 if(destination!==undefined){
  // A complete Markdown destination owns its cells even when the exact
  // local target was not authorized. Its delimiters stay outside the hit.
  if(destination===null)return null;
  const path=destination.startsWith('./')?destination.slice(2):destination;
  if(!localSnapshotPath(path))return null;
  for(const selected of paths)if(selected===path)return {path,line:null,column:null};
  return null;
 }
 const boundary=char=>char===undefined||/[\s`'"()[\]{}「」『』“”‘’《》]/u.test(char);
 const afterPunctuation=offset=>{
  while(offset<text.length&&/[.,;!?，。；！？、]/u.test(text[offset]))offset++;
  return offset;
 };
 const matches=[];
 for(const path of paths){
  if(!localSnapshotPath(path))continue;
  for(const token of [path,'./'+path]){
   for(let start=text.indexOf(token);start!==-1;start=text.indexOf(token,start+1)){
    let end=start+token.length,line=null,byteColumn=null;
    if(text[end]===':'){
     const location=referenceLocation(text,end);
     if(!location)continue;
     ({end,line,byteColumn}=location);
    }
    const close=QUOTE_CLOSE.get(text[start-1]);
    const quoteEnd=close!==undefined&&text[end]===close&&boundary(text[start-2])?end:-1;
    let quoted=false,valid=true;
    if(quoteEnd!==-1){
     if(text[quoteEnd+1]===':'){
      quoted=true;
      // A literal colon name can take an exterior location. A reference
      // that already parsed an interior location cannot take a second one.
      const outside=line===null?referenceLocation(text,quoteEnd+1):null;
      valid=outside!==null&&boundary(text[afterPunctuation(outside.end)]);
      if(valid)({end,line,byteColumn}=outside);
     }else quoted=boundary(text[afterPunctuation(quoteEnd+1)]);
    }
    // A punctuation suffix is prose only when the whole run reaches a
    // boundary. Never peel a prefix from README.md.js or README.md,backup.
    const contextEnd=afterPunctuation(end);
    if(at>=start&&at<contextEnd&&boundary(text[start-1])&&boundary(text[contextEnd])){
     matches.push({path,end,line,byteColumn,start,quoted,quoteEnd,valid});
    }

   }
  }
 }
 // Literal authorized names may themselves include punctuation. Reject
 // competing interpretations even when clicking their punctuation, rather
 // than choosing the shorter prose interpretation or longest filename.
 // A complete quote delimits a path with spaces, even if an authorized
 // suffix also looks like a bare path at the same cell.
 const quoted=matches.filter(match=>match.quoted);
 const scoped=(explicitOnly||quoted.length?quoted:matches).filter(match=>match.valid);
 const candidates=scoped.filter(m=>m.line===null||!scoped.some(exact=>exact.line===null&&exact.start===m.start&&exact.end===m.end));
 const match=candidates.find(m=>at<m.end&&at!==m.quoteEnd);
 return match&&new Set(candidates.map(m=>m.path)).size===1?{path:match.path,line:match.line,column:match.byteColumn}:null;
}
