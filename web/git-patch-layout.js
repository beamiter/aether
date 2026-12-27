import {plainTextRange} from './preformatted-text.js';

// Offsets in the displayed UTF-16 text. Always exclude Git's +/- prefix.
// Limit edge comparisons while scoring candidate pairs in a replacement.
function edges(a,b,limit=Infinity){
  let start=1,tail=0;
  const n=Math.min(a.length,b.length);
  while(start<n&&start<=limit&&a[start]===b[start])start++;
  while(tail<n-start&&tail<limit&&a[a.length-tail-1]===b[b.length-tail-1])tail++;
  return [start,tail];
}

// Prefer lines that keep their surrounding text, even if lines were
// inserted before them. A small score for unrelated replacements keeps
// ties in source order. Large runs simply pair by ordinal.
function align(before,after,emit,budget){
  const m=before.length,n=after.length;
  if(!m||!n||m*n===1||m*n>Math.min(4096,budget)){
    for(let i=0;i<Math.max(m,n);i++)emit(before[i],after[i]);
    return 0;
  }
  const width=n+1,scores=new Uint32Array((m+1)*width),pairs=new Uint8Array(m*n);
  for(let i=m-1;i>=0;i--){
    for(let j=n-1;j>=0;j--){
      const a=before[i].text,b=after[j].text,k=i*width+j;
      const [start,tail]=edges(a,b,64);
      const common=start-1+tail;
      const bonus=Math.round(100*common/Math.min(128,Math.max(a.length,b.length)-1||1));
      const pair=scores[k+width+1]+1+bonus;
      scores[k]=Math.max(scores[k+width],scores[k+1],pair);
      pairs[i*n+j]=scores[k]===pair;
    }
  }
  let i=0,j=0;
  while(i<m||j<n){
    const k=i*width+j;
    if(i<m&&j<n&&pairs[i*n+j])emit(before[i++],after[j++]);
    else if(j===n||i<m&&scores[k+width]>scores[k+1])emit(before[i++]);
    else emit(null,after[j++]);
  }
  return m*n;
}

// Keep each source row in unified order exactly once. The two columns
// share a CSS grid track, so wrapping either side moves both sides down.
export function patchLayout(rows){
  let track=0,budget=32768;
  const layout=new Map();
  function emit(left,right){
    track++;
    if(left)layout.set(left,{track,peer:right});
    if(right)layout.set(right,{track,peer:left});
  }
  for(let i=0;i<rows.length;){
    if(rows[i].kind!=='remove'&&rows[i].kind!=='add'){
      emit(rows[i++]);
      continue;
    }
    const before=[],after=[];
    while(rows[i]?.kind==='remove')before.push(rows[i++]);
    while(rows[i]?.kind==='add')after.push(rows[i++]);
    budget-=align(before,after,emit,budget);
  }
  return layout;
}

let graphemes;
export function editedRange(text,peer){
  if(text.length>2048||peer.length>2048)return null;
  const [start,tail]=edges(text,peer);
  const end=text.length-tail;
  if(start===end||start===1&&!tail)return null;
  if(!/[^\x00-\x7f]/.test(text))return [start,end];
  if(!Intl.Segmenter)return null;
  // Segment only the payload. A leading combining mark belongs to the
  // content, never to a diff prefix. Expand partial emoji to whole clusters.
  graphemes??=new Intl.Segmenter(undefined,{granularity:'grapheme'});
  const parts=graphemes.segment(text.slice(1));
  const first=parts.containing(start-1),last=parts.containing(end-2);
  return [first.index+1,last.index+1+last.segment.length];
}

// CSS highlights leave the original nodes intact for selection, find,
// and WebKit's long-line handling. Search hits take priority over edits.
const highlight='aether-git-edit';
export function markEdits(document,layout){
  const win=document.defaultView;
  if(!win?.CSS?.highlights||!win.Highlight||!document.createRange)return;
  const edits=new win.Highlight();
  edits.priority=-1;
  for(const [row,{peer}] of layout){
    if(!peer)continue;
    const range=editedRange(row.text,peer.text);
    if(range)edits.add(plainTextRange(document,row.body,...range));
    if(edits.size>=2048)break;
  }
  if(edits.size)win.CSS.highlights.set(highlight,edits);
  return ()=>win.CSS.highlights.delete(highlight);
}
