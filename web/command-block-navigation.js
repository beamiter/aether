export const MAX_COMMAND_BLOCKS=64;

export function commandDuration(ms){
  if(!Number.isInteger(ms)||ms<0||ms>0xffffffff)return '';
  if(ms<1000)return ms===0?'<1 ms':ms+' ms';
  if(ms<60_000)return (Math.floor(ms/100)/10).toFixed(1)+' s';
  if(ms<3_600_000)return Math.floor(ms/60_000)+'m '+Math.floor(ms/1000)%60+'s';
  return Math.floor(ms/3_600_000)+'h '+Math.floor(ms/60_000)%60+'m';
}

// Completed cards are an immutable native snapshot, ordered oldest -> newest.
// Geometry/prompt anchors and PTY input authority deliberately do not live here.
const sequence=value=>typeof value==='string'&&/^[1-9][0-9]{0,19}$/.test(value)&&BigInt(value)<=0xffffffffffffffffn;
const choice=value=>value&&sequence(value.sequence)&&typeof value.revision==='string'&&value.revision.length>0;
const same=(left,right)=>!!left&&!!right&&left.sequence===right.sequence&&left.revision===right.revision;
function validRows(rows){
  if(!Array.isArray(rows))return false;
  let previous=0n;
  for(const row of rows){
    if(!choice(row)||typeof row.failed!=='boolean'||typeof row.bookmarked!=='boolean'||BigInt(row.sequence)<=previous)return false;
    previous=BigInt(row.sequence);
  }
  return true;
}

// Bookmark cycling matches Ember app/commands.rs block_jump_bookmark and Anvil
// block_view::step_marked_indices. Ordinary and failed stepping intentionally
// stop at the boundary; a wrapped bookmark singleton returns its same row.
export function blockNavTarget(rows,active,direction,filter='all'){
  if(!validRows(rows)||![-1,1].includes(direction)||!['all','failed','bookmarked'].includes(filter))return null;
  const eligible=row=>filter==='all'||row[filter];
  const index=rows.findIndex(row=>same(row,active));
  if(index>=0){
    for(let next=index+direction;next>=0&&next<rows.length;next+=direction)if(eligible(rows[next]))return rows[next];
    if(filter!=='bookmarked')return null;
  }
  const ordered=direction===-1?[...rows].reverse():rows;
  return ordered.find(eligible)??null;
}

// Inclusive chronological range, fenced to both original capture revisions.
// A stale/missing endpoint rejects the entire operation rather than shrinking
// it to surviving rows. Returned elements retain the caller's row identities.
export function commandBlockRange(rows,anchor,active){
  if(!validRows(rows)||!choice(anchor)||!choice(active))return null;
  const first=rows.findIndex(row=>same(row,anchor)),last=rows.findIndex(row=>same(row,active));
  return first<0||last<0?null:rows.slice(Math.min(first,last),Math.max(first,last)+1);
}
