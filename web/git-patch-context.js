// Match the native allowlist. A context change re-reads the selected Git
// entry. Keep line addresses and query text local to the current preview.
export const CONTEXT_SIZES=[0,3,10,30,100];

export function contextExpansion(rows,value,radius){
  const address=/^([+−-]?)(\d+)$/.exec(value.trim());
  if(!address||!CONTEXT_SIZES.includes(radius)||radius===100)return null;
  const line=Number(address[2]);
  if(!Number.isSafeInteger(line)||line<1)return null;
  const side=address[1]==='-'||address[1]==='−'?'left':'right';
  let distance=Infinity,next;
  for(const row of rows){
    if(row.kind==='hunk'){
      // With zero context a pure insertion/deletion may have no row on
      // the requested side. A zero-length range starts AFTER its number.
      const range=(side==='left'?/^@@ -(\d+)(?:,(\d+))?/:/ \+(\d+)(?:,(\d+))? @@/).exec(row.text);
      next=range?Number(range[1])+(range[2]==='0'?1:0):undefined;
    }else if(row[side]!==''){
      if(row[side]===line)return null;
      if(row.kind!=='context')distance=Math.min(distance,Math.abs(row[side]-line));
      next=row[side]+1;
    }else if(next!==undefined&&(row.kind==='add'||row.kind==='remove')){
      distance=Math.min(distance,line<next?next-line:line-next+1);
    }
  }
  // A missing line already inside the requested radius is outside
  // this file. A wider radius cannot reveal it.
  if(distance<=radius)return null;
  const size=CONTEXT_SIZES.find(n=>n>=distance);
  return size?{side,line,size}:null;
}

// Hunk numbers change when surrounding lines are expanded or collapsed.
// Keep a coordinate from the edited text instead of retaining any old DOM.
export function changeAnchor(rows,change){
  for(const row of rows){
    if(row.kind==='hunk')change--;
    if(change===-1&&(row.kind==='add'||row.kind==='remove'))return rowAnchor(row);
  }
}
export function rowAnchor(row){
  if(row?.right)return {side:'right',line:row.right};
  if(row?.left)return {side:'left',line:row.left};
}
export function locateLine(rows,anchor){
  if(!anchor)return;
  let change=-1;
  for(const [index,row] of rows.entries()){
    if(row.kind==='hunk')change++;
    if(row[anchor.side]===anchor.line)return {index,change};
  }
}
