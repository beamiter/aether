import {acceptHistoryProjection,CHANNEL_RENDITION_VERSION,MAX_PROJECTED_HISTORY_ROWS,channelCounter,historySourceIndex} from './frames-v4.js';
import {CELL_WIDTH,CELL_HEIGHT,clearPaint,paint} from './frames.js';
import {terminalCellAt} from './viewport.js';
import {rectangleRange,rectangleRow,rectangleText} from './terminal-selection.js';
import {MAX_LOCAL_SHELLS} from './local-layout.js';
import {searchRecall} from './search-recall.js';
import {bindFilterInput} from './filter-input.js';
import {terminalWordSpan,wordClickTracker} from './terminal-word.js';

// Bounded immutable text snapshots. No ANSI parsing or clipboard privilege.
// UTF-16 length is a lower bound on UTF-8 bytes. Reject oversized strings
// before encoding so validation never allocates an unbounded second copy.
export function acceptHistory(value, epoch, rowLimit=1024) {
  if (!value || value.epoch !== epoch || typeof value.revision !== 'string' || !/^\d{1,20}$/.test(value.revision) ||
      !Number.isInteger(value.offset) || value.offset < 0 || value.offset > rowLimit ||
      !Number.isInteger(value.total_rows) || value.total_rows < 0 || value.total_rows > rowLimit || value.offset > value.total_rows ||
      typeof value.text !== 'string' || value.text.length > 131200 || new TextEncoder().encode(value.text).length > 131200 || /[\x00-\x08\x0b-\x1f\x7f-\x9f\ud800-\udfff]/u.test(value.text)) throw new Error('invalid history snapshot');
  const count=value.row_count;
  if(count!==undefined&&(!Number.isInteger(count)||count<Number(value.total_rows>0)||
      count>Math.min(HISTORY_PAGE_ROWS,value.total_rows-value.offset)))throw new Error('invalid history snapshot row count');
  return Object.freeze({...value});
}
// LiveBridge::history halves dense pages to fit its byte budget.
const HISTORY_PAGE_ROWS=128;
const MIN_HISTORY_PAGE_ROWS=32;
const MAX_HISTORY_MATCHES=65536;
const oldestOffset=(total,rows=HISTORY_PAGE_ROWS)=>Math.max(0,total-rows);
const validQuery=text=>text.length>0&&text.length<=128&&new TextEncoder().encode(text).length<=128&&
  !/[\x00-\x1f\x7f-\x9f\ud800-\udfff]/u.test(text);

// Keep one validated window per active search. Newer hosts accept its ID in
// place of retransmitting every row. Legacy hosts still send the full page.
const SEARCH_PAGE_CACHE_UNITS=256*1024;
const MAX_PENDING_STEPS=8;
const seeksEdge=direction=>direction==='newest'||direction==='oldest';
function canNavigate(search,direction){
  if(!search?.hasHit||search.busy||seeksEdge(direction)&&!search.canSeek)return false;
  return direction==='newest'||direction==='newer'?search.position>1:
    !search.complete||search.position<search.found;
}

function searchWindow(search,owner,version){
  const cached=search.window;
  return cached&&cached.version===version&&cached.generation===owner.generation&&
      cached.page.session===owner.session&&cached.page.epoch===owner.epoch?cached:null;
}

function searchPage(search,result,owner,version,reusePage){
  const cached=searchWindow(search,owner,version);
  if(result.kind==='page_match'){
    const source=result.owner;
    if(!reusePage||cached?.id!==reusePage||result.page_id!==reusePage||
       source?.session!==owner.session||source.epoch!==owner.epoch||source.generation!==owner.generation||
       result.projection!==undefined||result.snapshot!==undefined)
      throw new Error('history search page changed. Search again.');
    return {page:cached.page,projection:cached.page,rows:cached.page.rows.length};
  }
  if(result.kind!=='match')throw new Error('invalid history search response');
  const snapshot=acceptHistory(result.snapshot,owner.epoch,MAX_PROJECTED_HISTORY_ROWS);
  const id=result.page_id;
  if(id!==undefined&&(!version||!Number.isInteger(id)||id<1||id>0xffffffff))
    throw new Error('invalid history search page id');
  if(!version){
    search.window=null;
    return {page:snapshot,projection:null,rows:snapshot.row_count??HISTORY_PAGE_ROWS};
  }
  const encoded=result.projection;
  const page=typeof encoded==='string'&&cached?.encoded===encoded?cached.page:
    acceptHistoryProjection(encoded,owner,true,version);
  if(page.text!==snapshot.text||page.revision!==snapshot.revision||page.offset!==snapshot.offset||
      page.total_rows!==snapshot.total_rows||page.rows.length!==snapshot.row_count)
    throw new Error('history search projection changed its source');
  // Only legacy comparisons need the wire string. Large projections bypass
  // the cache entirely, including the ID used to request the shorter reply.
  search.window=encoded.length<=SEARCH_PAGE_CACHE_UNITS?
    {id,encoded:id?null:encoded,page,version,generation:owner.generation}:null;
  return {page,projection:page,rows:page.rows.length};
}

// A projected row starts at a raw history cell. A shared source plus exact
// intervening text identifies the same selection even when the page or the
// soft-wrap boundaries move. A matching string by itself could be another row.
function remapSelection(previous,next,start,end){
  if(!previous||!next||!(end>start))return null;
  const key=({row,column})=>`${row}:${column}`;
  const nextOffsets=new Map(next.sources.map((source,index)=>[key(source),next.offsets[index][0]]));
  let before,after;
  for(let index=0;index<previous.sources.length;index++){
    const oldOffset=previous.offsets[index][0];
    const newOffset=nextOffsets.get(key(previous.sources[index]));
    if(newOffset===undefined)continue;
    if(oldOffset<=start)before={oldOffset,newOffset};
    else{after={oldOffset,newOffset};break;}
  }
  for(const point of [before,after]){
    if(!point)continue;
    const {oldOffset,newOffset}=point,shift=newOffset-oldOffset;
    const first=Math.min(oldOffset,start),last=Math.max(oldOffset,end);
    if(first+shift<0||last+shift>next.text.length)continue;
    if(previous.text.slice(first,last)===next.text.slice(first+shift,last+shift))return [start+shift,end+shift];
  }
  return null;
}

function reflowedScrollTop(previous,next,scrollTop){
  const source=previous?.sources[Math.floor(scrollTop/CELL_HEIGHT)];
  if(!source||!next?.sources.length)return null;
  const index=historySourceIndex(next.sources,source);
  return index<0?0:index*CELL_HEIGHT+scrollTop%CELL_HEIGHT;
}

// Keep the same leading cell when a smaller font rounds a partial row
// or column up to the next boundary.
function cellPixels(position,size){
  return Math.min(Math.round(position*size),(Math.floor(position)+1)*size-1);
}

// Validated UTF-16 boundaries are sorted, with repeats for wide tails and
// padding. Find the first boundary at or beyond the requested offset.
function offsetColumn(bounds, offset) {
  let low=0,high=bounds.length;
  while(low<high){
    const mid=(low+high)>>>1;
    if(bounds[mid]<offset)low=mid+1;
    else high=mid;
  }
  return low;
}

function projectedCopyRange(page, start, end) {
  // At a wrap, start on the following row and end on the preceding row.
  const firstRow=page.offsets.findLastIndex(bounds=>bounds[0]<=start);
  const lastRow=page.offsets.findIndex(bounds=>bounds.at(-1)>=end);
  if(firstRow<0||lastRow<0)return null;
  const first=page.offsets[firstRow],last=page.offsets[lastRow];
  const from=offsetColumn(first,start+1)-1,to=offsetColumn(last,end);
  const base=first[from];
  return {
    selection:{start_row:firstRow,start_col:from,end_row:lastRow,end_col:to},
    expected:page.text.slice(base,last[to]),from:start-base,to:end-base,
  };
}

function selectionColumns(cells,bounds,start,stop) {
  const from=Math.max(start,bounds[0]),to=Math.min(stop,bounds.at(-1));
  if(to<=from)return null;
  const first=offsetColumn(bounds,from+1)-1,tail=offsetColumn(bounds,to)-1;
  return {first,last:tail+cells[tail].width};
}

function historyGrid({viewport,spacer,canvas,overlay},output,selectionChanged) {
  const clicks=wordClickTracker();
  const overscan = 3;
  let page = null, tile = null, pointer = null, dragFrame = null, rectangle = null, layoutKey = Symbol();
  let pendingScrollTop = null, pendingColumn = null, followedMatch = null;
  const panel = viewport.closest?.('details');
  const scrollTop = () => pendingScrollTop ?? viewport.scrollTop;
  const scrollColumn = (width=CELL_WIDTH) => pendingColumn ?? viewport.scrollLeft/width;
  const document = overlay?.ownerDocument;
  const window = viewport.ownerDocument?.defaultView??globalThis;
  let fontRevision = 0;
  function clearOverlay() {
    if (!overlay) return;
    overlay.replaceChildren();overlay.hidden=true;
  }
  function showOverlay(selection,first,height) {
    const boxes=[];
    for (const range of selection ?? []) {
      const previous=boxes.at(-1);
      if(previous && previous.first===range.first && previous.last===range.last && previous.row+previous.rows===range.row)previous.rows++;
      else boxes.push({...range,rows:1});
    }
    overlay.style.top=`${first*CELL_HEIGHT}px`;
    overlay.style.width=`${page.cols*CELL_WIDTH}px`;
    overlay.style.height=`${height*CELL_HEIGHT}px`;
    overlay.replaceChildren(...boxes.map(({row,first,last,rows})=>{
      const box=document.createElement('span');
      Object.assign(box.style,{left:`${first*CELL_WIDTH}px`,top:`${row*CELL_HEIGHT}px`,width:`${(last-first)*CELL_WIDTH}px`,height:`${rows*CELL_HEIGHT}px`});
      return box;
    }));
    overlay.hidden=boxes.length===0;
  }

  function render(fromScroll=false) {
    if (!page?.rows.length || panel && !panel.open) return;
    // Keep an active Find result in view across pane and font changes, but
    // never pull a reader back after a manual scroll or a new selection.
    if(followedMatch&&(pointer||rectangle||output.selectionStart!==followedMatch.start||
        output.selectionEnd!==followedMatch.end||fromScroll===true&&followedMatch.left!==undefined&&
        (viewport.scrollLeft!==followedMatch.left||viewport.scrollTop!==followedMatch.top)))
      followedMatch=null;
    if (pendingScrollTop !== null) {
      const top = pendingScrollTop;
      pendingScrollTop = null;
      viewport.scrollTop = top;
    }
    if (pendingColumn !== null && viewport.clientWidth > 0) {
      const left = cellPixels(pendingColumn,CELL_WIDTH);
      pendingColumn = null;
      viewport.scrollLeft = left;
    }
    if (followedMatch && viewport.clientWidth > 0) {
      const {first,last,row}=followedMatch;
      const left=first*CELL_WIDTH,right=last*CELL_WIDTH;
      const current=viewport.scrollLeft,width=viewport.clientWidth;
      // A result wider than the viewport starts at its first matched cell.
      const next=right-left>width||left<current ? left : Math.max(current,right-width);
      if(next!==current)viewport.scrollLeft=next;
      const top=row*CELL_HEIGHT,height=viewport.clientHeight;
      if(height>0&&(top<viewport.scrollTop||top+CELL_HEIGHT>viewport.scrollTop+height))
        viewport.scrollTop=Math.max(0,top-Math.max(0,(height-CELL_HEIGHT)/2));
      followedMatch.left=viewport.scrollLeft;
      followedMatch.top=viewport.scrollTop;
    }
    const top = Math.floor(viewport.scrollTop/CELL_HEIGHT);
    const visible = Math.ceil(viewport.clientHeight/CELL_HEIGHT)+1;
    const first = Math.max(0,top-overscan), end = Math.min(page.rows.length,top+visible+overscan);
    const start = output.selectionStart, stop = output.selectionEnd;
    const scale = globalThis.devicePixelRatio || 1;
    const context=document?canvas.getContext('2d'):null;
    const direction=context?.direction;
    const effectiveDirection=direction==='inherit'?document.defaultView?.getComputedStyle?.(canvas)?.direction:direction;
    const appearance=document?[fontRevision,canvas.closest?.('[lang]')?.lang??document.documentElement?.lang??'',document.documentElement?.dir??'',direction,effectiveDirection,context.textAlign].join(':'):null;
    // Scrolling moves an already-correct unselected bitmap in the compositor.
    // Layer eligibility/physical alignment is rechecked before any real paint
    // or selection; font/direction changes must still refresh the bitmap now.
    if(fromScroll===true && document && tile?.page===page && tile.first===first && tile.end===end &&
        tile.scale===scale && tile.appearance===appearance && start===tile.start && stop===tile.stop && stop<=start && !rectangle) return;
    const rect=document?canvas.getBoundingClientRect():null;
    const aligned=rect && Number.isInteger(rect.left) && Number.isInteger(rect.top) &&
      rect.width===(Number.parseFloat(canvas.style.width)||canvas.width) &&
      rect.height===(Number.parseFloat(canvas.style.height)||canvas.height);
    const layered=Boolean(document && aligned && scale===1 && document.fonts?.status!=='loading' &&
      context.globalAlpha===1 && context.globalCompositeOperation==='source-over' &&
      (!context.filter||context.filter==='none') && !context.shadowBlur && !context.shadowOffsetX && !context.shadowOffsetY &&
      effectiveDirection==='ltr' && context.textAlign==='start');
    const sameBase=tile?.page===page && tile.first===first && tile.end===end && tile.scale===scale &&
      tile.layered===layered && tile.appearance===appearance;
    if (sameBase && tile.start===start && tile.stop===stop && tile.rectangle===rectangle) return;
    // Invalidate the paint cache without resetting the owned context's state.
    if(tile && tile.appearance!==appearance)layoutKey=Symbol();
    const rows = sameBase && layered ? tile.frame.rows : page.rows.slice(first,end);
    let selection;
    if (rectangle) {
      selection = [];
      for (let index = Math.max(first,rectangle.top); index < Math.min(end,rectangle.bottom+1); index++) {
        const {left,right} = rectangleRow(page.rows[index],page.cols,rectangle);
        selection.push({row:index-first,first:left,last:right});
      }
    } else if (stop > start) for (let index = first; index < end; index++) {
      const columns=selectionColumns(page.rows[index],page.offsets[index],start,stop);
      if(columns)(selection ??= []).push({row:index-first,...columns});
    }
    if(!(sameBase && layered))canvas.style.top = `${first*CELL_HEIGHT}px`;
    const frame = sameBase && layered ? tile.frame : {...page, rows, layout:layoutKey, selection:layered?undefined:selection};
    let retained;
    // A separate DOM highlight never touches the bitmap. Reuse its base
    // while scrolling and rebuild the overlay at the new row positions.
    if (tile?.page === page && tile.scale === scale && tile.end - tile.first === rows.length &&
        (tile.layered && layered || tile.stop <= tile.start && stop <= start && !tile.rectangle && !rectangle)) {
      const shift = first - tile.first, count = rows.length - Math.abs(shift);
      if (shift && count > 0) retained = {
        base:tile.frame, from:Math.max(0,shift), to:Math.max(0,-shift), count,
      };
    }
    if (!(sameBase && layered))paint(canvas,frame,scale,retained);
    if(layered)showOverlay(selection,first,rows.length);else clearOverlay();
    if(!(sameBase && layered))canvas.dataset.firstRow = String(first);
    tile = {page,frame,first,end,start,stop,scale,layered,appearance,rectangle};
  }

  function revealMatchInPane(){
    if(!followedMatch||!panel?.open||!panel.classList?.contains('history-in-place')||
        !(panel.scrollHeight>panel.clientHeight))return;
    // The canvas scrolls inside a second, independently scrolling details
    // panel. In short splits the canvas may itself be below the fold. Move
    // only this panel, never the outer terminal or the document.
    const paneTop=panel.getBoundingClientRect().top+panel.clientTop;
    const paneBottom=paneTop+panel.clientHeight;
    const box=viewport.getBoundingClientRect();
    const row=box.top+viewport.clientTop+followedMatch.row*CELL_HEIGHT-viewport.scrollTop;
    const fits=box.height<=panel.clientHeight;
    const top=fits?box.top:row,bottom=fits?box.bottom:row+CELL_HEIGHT;
    if(top<paneTop)panel.scrollTop+=Math.floor(top-paneTop);
    else if(bottom>paneBottom)panel.scrollTop+=Math.ceil(bottom-paneBottom);
  }

  function historyPoint(row,col,block,dragging=false) {
    if (block) return row * page.cols + col;
    const cells = page.rows[row], offsets = page.offsets[row];
    if (col >= offsets.length-1) {
      const end = offsets.at(-1);
      return dragging ? {start:end,end} : null;
    }
    const column = col - Number(cells[col].width===0);
    return {start:offsets[column],end:offsets[column+cells[column].width]};
  }

  function hit(event,block) {
    const point=tile&&terminalCellAt(tile.frame,canvas,event.clientX,event.clientY);
    return point&&historyPoint(point.row+tile.first,point.col,block);
  }

  function edgeScroll(position,size,offset,extent) {
    const edge = Math.min(24,size/4);
    if (position < edge) return -Math.min(offset,24,Math.ceil(edge-position));
    return Math.min(Math.max(0,extent-size-offset),24,Math.max(0,Math.ceil(position-(size-edge))));
  }

  function finishDrag(event) {
    if (!pointer || event && pointer.id!==event.pointerId) return;
    const {id}=pointer;
    pointer=null;
    if (dragFrame!==null) {
      window.cancelAnimationFrame(dragFrame);
      dragFrame=null;
    }
    if (canvas.hasPointerCapture?.(id)) canvas.releasePointerCapture(id);
  }

  function extendDrag(scrolling=false) {
    if (!pointer || panel && !panel.open) return;
    const {clientWidth:width,clientHeight:height,scrollWidth,scrollHeight}=viewport;
    if (!width || !height) return;
    const bounds=viewport.getBoundingClientRect();
    const x=pointer.x-bounds.left-viewport.clientLeft, y=pointer.y-bounds.top-viewport.clientTop;
    let left=viewport.scrollLeft, top=viewport.scrollTop;
    if (scrolling) {
      const dx=edgeScroll(x,width,left,scrollWidth),dy=edgeScroll(y,height,top,scrollHeight);
      if (dx) viewport.scrollLeft=left+dx;
      if (dy) viewport.scrollTop=top+dy;
      // The browser may clamp a fractional scroll limit more tightly than
      // the integer DOM dimensions report.
      if (left===viewport.scrollLeft && top===viewport.scrollTop) return;
      left=viewport.scrollLeft;
      top=viewport.scrollTop;
    }
    // Resolve the moving endpoint in the page, including rows the old
    // virtual canvas tile has yet to paint.
    const col=Math.min(page.cols-1,Math.floor((left+Math.max(0,Math.min(width-1,x)))/CELL_WIDTH));
    const row=Math.min(page.rows.length-1,Math.floor((top+Math.max(0,Math.min(height-1,y)))/CELL_HEIGHT));
    const target=historyPoint(row,col,pointer.block,true);
    if(!pointer.word&&(pointer.block||target.start!==pointer.point.start))clicks.reset();
    select(pointer.point,pointer.word ? terminalWordSpan(page.text,target.start)??target : target,pointer.block);
    if (dragFrame===null && (edgeScroll(x,width,left,scrollWidth) || edgeScroll(y,height,top,scrollHeight))) {
      dragFrame=window.requestAnimationFrame(()=>{
        dragFrame=null;
        extendDrag(true);
      });
    }
  }

  function select(a,b,block) {
    if (block) {
      rectangle = rectangleRange(page.cols,a,b);
      selectionChanged();
    } else {
      const start=Math.min(a.start,b.start),end=Math.max(a.end,b.end);
      if (start!==output.selectionStart || end!==output.selectionEnd) output.setSelectionRange(start,end);
    }
    render();
  }

  function clearRectangle() {
    if (!rectangle) return;
    rectangle = null;
    selectionChanged();
  }

  const fontChanged=()=>{fontRevision++;if(page)void Promise.resolve().then(()=>{if(page)render();});};
  document?.fonts?.addEventListener?.('loadingdone',fontChanged);
  document?.fonts?.addEventListener?.('loadingerror',fontChanged);
  viewport.addEventListener('scroll',()=>render(true));
  panel?.addEventListener('toggle',()=>render());
  output.addEventListener('select',render);
  output.addEventListener('pointerdown',()=>{clearRectangle();render();});
  output.addEventListener('keydown',event=>{
    if (event.shiftKey) {clearRectangle();render();}
  });
  globalThis.addEventListener?.('resize',render);
  if(window.ResizeObserver)new window.ResizeObserver(()=>{if(followedMatch)render();}).observe(viewport);
  window.addEventListener?.('blur',()=>finishDrag());
  canvas.addEventListener('pointerdown',event=>{
    if (pointer || event.button!==0 || event.ctrlKey || event.metaKey || event.getModifierState?.('AltGraph')) return;
    const block = Boolean(event.altKey);
    const point = hit(event,block);
    if (point===null) return;
    event.preventDefault();
    clearRectangle();
    const word=clicks.press(event,page,point.start) && !block && terminalWordSpan(page.text,point.start);
    pointer={id:event.pointerId,point:word||point,block,word};
    canvas.setPointerCapture?.(event.pointerId);
    output.focus({preventScroll:true});
    if (block) output.setSelectionRange(output.selectionStart,output.selectionStart);
    select(pointer.point,pointer.point,block);
  });
  canvas.addEventListener('pointermove',event=>{
    if(pointer?.id!==event.pointerId)return;
    pointer.x=event.clientX;
    pointer.y=event.clientY;
    extendDrag();
  });
  for (const event of ['pointerup','pointercancel','lostpointercapture']) canvas.addEventListener(event,finishDrag);
  return {
    scrollTop,
    scrollColumn,
    finishDrag,
    stopFollowing(){followedMatch=null;},
    relocate(move){
      finishDrag();
      const top = scrollTop(),column = scrollColumn();
      move();
      if(page?.rows.length){pendingScrollTop=top;pendingColumn=column;render();}
    },
    hasRectangle:()=>rectangle!==null,
    selectedRectangle:()=>rectangle,
    rectangleText:()=>rectangle ? rectangleText(page.rows,page.cols,rectangle) : null,
    rectangleBookmark(){
      return rectangle && {range:rectangle,text:rectangleText(page.rows,page.cols,rectangle)};
    },
    restoreRectangle(bookmark){
      if (!bookmark || bookmark.range.bottom>=page.rows.length ||
          rectangleText(page.rows,page.cols,bookmark.range)!==bookmark.text) return;
      rectangle=bookmark.range;
      render();
      selectionChanged();
    },
    previewPoint(event){
      if(!tile||tile.page!==page||viewport.hidden)return null;
      const point=terminalCellAt(tile.frame,canvas,event.clientX,event.clientY);
      return point&&{frame:page,row:point.row+tile.first,col:point.col};
    },
    refreshGeometry(oldHeight,oldWidth) {
      if (!page?.rows.length) return;
      const row = scrollTop() / oldHeight;
      const column = scrollColumn(oldWidth);
      tile = null;
      spacer.style.width = `${page.cols*CELL_WIDTH}px`;
      spacer.style.height = `${page.rows.length*CELL_HEIGHT}px`;
      pendingScrollTop = cellPixels(row,CELL_HEIGHT);
      pendingColumn = column;
      render();
    },
    show(next,{center=null,match=null,scrollTop=null,column=null,latest=false}={}){
      clicks.reset();
      finishDrag();
      clearRectangle();
      // Only a validated match on the same immutable page can reuse a tile.
      // render() still checks the current viewport, scale and paint context.
      const reuse=match&&next&&page===next&&(!panel||panel.open);
      if(!reuse){page=next;tile=null;layoutKey=Symbol();clearOverlay();}
      followedMatch=null;
      viewport.hidden=!page?.rows.length;
      if(viewport.hidden){pendingScrollTop=null;pendingColumn=0;clearPaint(canvas);return;}
      if(!reuse){
        spacer.style.width=`${page.cols*CELL_WIDTH}px`;
        spacer.style.height=`${page.rows.length*CELL_HEIGHT}px`;
      }
      if (column!==null) pendingColumn=column;
      if(latest)pendingScrollTop=Math.max(0,page.rows.length*CELL_HEIGHT-Math.max(CELL_HEIGHT,viewport.clientHeight));
      else if (scrollTop!==null) pendingScrollTop=scrollTop;
      else if (match||center!==null) {
        const start=match?.start??center;
        const row=page.offsets.findIndex(bounds=>bounds.at(-1)>start);
        pendingScrollTop=Math.max(0,row*CELL_HEIGHT-viewport.clientHeight/2);
        if(match&&row>=0){
          const columns=selectionColumns(page.rows[row],page.offsets[row],start,match.end);
          if(columns)followedMatch={...match,...columns,row};
        }
      } else pendingScrollTop=0;
      render();
      if(match)revealMatchInPane();
    },
  };
}

export function installHistory({older,newer,first,latest,refresh,output,label,invoke,getOwner,searchControls,copyControls,visual,enableProjection}) {
  let group=null,activeSearch=null,searchId=0,copyId=0,retained=null;
  let nativeMatch=null;
  const parkedPages=new Map();
  const shellKey=owner=>JSON.stringify([owner.session,owner.epoch]);
  const queries=new Map();
  let queryOwner=null,queryState=null,beforeComposition=null,selectionIntent=null;
  let queryInput,committedQuery='';
  const flags=()=>({match_case:searchControls.matchCase?.checked??true,regex:searchControls.regex?.checked??false,
    whole_word:searchControls.wholeWord?.checked??false});
  const supportsWords=owner=>searchControls.wholeWordEnabled?.(owner)??true;
  const wordUnavailable='Update the SSH helper and owner or turn off Whole word.';
  function showQuery({query,options}){
    committedQuery=query;
    searchControls.query.value=query;
    if(searchControls.matchCase)searchControls.matchCase.checked=options.match_case;
    if(searchControls.regex)searchControls.regex.checked=options.regex;
    if(searchControls.wholeWord)searchControls.wholeWord.checked=!!options.whole_word;
  }
  function bindQuery(owner){
    if(queryOwner===owner)return;
    selectionIntent=null;
    const before=queryOwner&&shellKey(queryOwner),key=owner&&shellKey(owner);
    queryOwner=owner;
    if(before===key)return;
    if(queryState)queryState.shown={query:beforeComposition??searchControls.query.value,options:flags()};
    queryInput?.reset();
    beforeComposition=null;
    queryState=null;
    if(key){
      queryState=queries.get(key)??{recall:searchRecall()};
      queries.delete(key);queries.set(key,queryState);
      if(queries.size>MAX_LOCAL_SHELLS*2)queries.delete(queries.keys().next().value);
    }
    showQuery(queryState?.shown??{query:'',options:{match_case:true,regex:false}});
    searchControls.status.textContent='';
  }
  const grid=visual?historyGrid(visual,output,updateSelection):null;
  const format=owner=>grid&&enableProjection?.(owner)?{frameVersion:CHANNEL_RENDITION_VERSION,compactOffsets:true}:{};
  const sameSource=(a,b)=>a?.row===b?.row&&a?.column===b?.column;
  const sameShell=(a,b)=>a?.session===b?.session&&a?.epoch===b?.epoch;
  const expired='History source expired. Refresh to view retained rows.';
  const isExpired=(page,owner)=>page?.sources.length&&retained?.owner===owner&&
    (retained.first===null||channelCounter(page.sources[0].row)<retained.first);

  function hasSelection(){
    return grid?.hasRectangle() || output.selectionEnd>output.selectionStart;
  }

  function selectedMatch(){
    const hit=group?.search||group?.context;
    return !!hit&&!grid?.hasRectangle()&&output.selectionStart===hit.start&&output.selectionEnd===hit.end;
  }

  function canShowContext(owner){
    return !!owner&&group?.owner===owner&&activeSearch?.owner===owner&&activeSearch.hasHit&&
      !activeSearch.busy&&group.search?.id===activeSearch.id&&!!group.projection?.sources.length&&selectedMatch();
  }

  function updateSelection(){
    const owner=getOwner(),available=owner&&hasSelection();
    if(searchControls?.useSelection)
      searchControls.useSelection.disabled=!available||!!activeSearch?.busy||!!group&&group.owner!==owner;
    if(searchControls?.context)searchControls.context.disabled=!canShowContext(owner);
    if(!copyControls)return;
    copyControls.button.disabled=!available;
    if(copyControls.replace)copyControls.replace.disabled=copyControls.button.disabled;
  }

  async function readSelection(purpose){
    const write=purpose==='copy';
    const owner=getOwner(),current=group;
    const {selectionStart:start,selectionEnd:end}=output;
    const rectangle=grid?.selectedRectangle();
    const text=rectangle?grid.rectangleText():output.value.slice(start,end);
    if(!owner||!text)return;
    if(purpose==='find'&&!validQuery(text))
      throw Error('Select a single line of up to 128 UTF-8 bytes without control characters.');
    const projection=current?.projection;
    const id=++copyId;
    const isCurrent=()=>copyId===id&&getOwner()===owner&&group===current&&current?.projection===projection;
    try{
      const page=current?.owner===owner&&projection;
      if(page&&copyControls?.verify?.(owner)){
        const search=current.search;
        const cells=rectangle?{
          selection:{start_row:rectangle.top,start_col:rectangle.left,end_row:rectangle.bottom+1,
            end_col:rectangle.right,rectangular:true},expected:text,from:0,to:text.length,
        }:search&&search===nativeMatch?null:projectedCopyRange(page,start,end);
        // Text beyond the painted window can only be verified by its search
        // receipt, which may survive a request rejected before navigation.
        const range=cells??(search?{
          selection:{search_id:search.id,position:search.position,revision:page.revision,start,end},
          expected:text,from:0,to:text.length,
        }:null);
        if(!range)throw Error('History selection changed. Refresh to copy its current text.');
        const {selection,expected,from,to}=range;
        if(cells){
          Object.assign(selection,{anchor:page.sources[0],columns:page.cols});
          if(search)Object.assign(selection,{raw_rows:true,row_count:page.rows.length});
        }
        const bytes=new TextEncoder().encode(expected);
        if(bytes.length>16384){
          const digest=await globalThis.crypto.subtle.digest('SHA-256',bytes);
          selection.expected_sha256=Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
        }else selection.expected=expected;
        if(!isCurrent())return;
        const receipt=await invoke('copy_projected_history',{owner,selection});
        if(!isCurrent())return;
        if(receipt?.owner?.session!==owner.session||receipt.owner.epoch!==owner.epoch||
            receipt.owner.generation!==owner.generation||receipt.text!==expected||receipt.text.slice(from,to)!==text)
          throw Error('History selection changed. Refresh to copy its current text.');
      }
      if(!write){
        if(!isCurrent()||grid?.selectedRectangle()!==rectangle||
           !rectangle&&(output.selectionStart!==start||output.selectionEnd!==end||output.value.slice(start,end)!==text))
          throw Error('History selection changed. Select the text again.');
        return text;
      }
      await copyControls.write(text);
      if(isCurrent())copyControls.status.textContent='Selection copied.';
    }catch(error){
      if(!write)throw error;
      if(isCurrent())copyControls.status.textContent=String(error?.message??error);
    }
  }

  function dropPage(message,keepBoundary=false){
    if(keepBoundary)Object.assign(group,{projection:null,bookmark:null,search:false,context:null,total:null,offset:0});
    else group=null;
    nativeMatch=null;
    stopSearch();
    output.value='';
    grid?.show(null);
    label.textContent=message;
    if(copyControls)copyControls.status.textContent='';
    updateSelection();
  }

  function updateSearchControls(){
    if(!searchControls)return;
    const owner=getOwner(),enabled=owner!==null&&searchControls.enabled(owner);
    bindQuery(owner);
    if(activeSearch&&(!enabled||activeSearch.owner!==owner)){
      activeSearch=null;
      searchControls.status.textContent='Search again in the current view.';
    }
    if(activeSearch?.whole_word&&!supportsWords(owner)){
      activeSearch=null;
      searchControls.status.textContent=wordUnavailable;
    }
    searchControls.form.hidden=!enabled;
    // Keep an unsupported recalled option visible and allow turning it off.
    // Never silently broaden the user's search after a relay changes.
    if(searchControls.wholeWord)searchControls.wholeWord.disabled=
      !enabled||!supportsWords(owner)&&!searchControls.wholeWord.checked;
    searchControls.find.disabled=!enabled||!!activeSearch?.busy;
    for(const direction of ['older','newer','oldest','newest']){
      const button=searchControls[direction];
      if(button)button.disabled=!enabled||!canNavigate(activeSearch,direction);
    }
    searchControls.cancel.disabled=!enabled||!activeSearch?.busy;
    updateSelection();
  }

  function stopSearch(message=''){
    selectionIntent=null;
    activeSearch=null;
    grid?.stopFollowing();
    if(searchControls)searchControls.status.textContent=message;
    updateSearchControls();
  }

  function displayMatch(page,projection,{start,end},focusAtStart){
    const document=output.ownerDocument,panel=searchControls.form.closest?.('details');
    if(output.value!==page.text)output.value=page.text;
    // The search may finish after the reader has moved to another control.
    // A navigation button disabled during the request can also blur to body.
    const active=document?.activeElement;
    if(!document||document.hasFocus()&&(!panel||panel.open)&&
        (active===focusAtStart||focusAtStart?.disabled&&active===document.body)){
      output.focus({preventScroll:panel?.classList.contains('history-in-place')??false});
    }
    output.setSelectionRange(start,end);
    const lineHeight=parseFloat(globalThis.getComputedStyle?.(output)?.lineHeight);
    if(Number.isFinite(lineHeight)&&output.clientHeight){
      let line=0;
      for(let i=page.text.indexOf('\n');i>=0&&i<start;i=page.text.indexOf('\n',i+1))line++;
      output.scrollTop=Math.max(0,line*lineHeight-output.clientHeight/2);
    }
    grid?.show(projection,{match:{start,end}});
  }

  async function showContext(){
    const owner=getOwner(),search=activeSearch,current=group;
    if(!canShowContext(owner)||!searchControls.enabled(owner))return;
    const options=format(owner);
    if(!options.frameVersion)return;
    const {projection,search:hit}=current;
    const row=projection.offsets.findLastIndex(bounds=>bounds[0]<=hit.start);
    const anchor=projection.sources[row];
    if(!anchor)return;
    const focus=output.ownerDocument?.activeElement;
    const isCurrent=()=>activeSearch===search&&getOwner()===owner;
    selectionIntent=null;
    search.busy=true;
    updateSearchControls();
    searchControls.status.textContent='Loading nearby history rows…';
    try{
      // Reflow the ordinary archive around the original raw cell. A matching
      // string alone is ambiguous when the same log line occurs repeatedly.
      const value=await invoke('history_shell',{owner,offset:0,...options,anchor,shift:-12});
      if(!isCurrent()||group!==current)return;
      if(!selectedMatch())throw new Error('Selection changed. Kept the original page.');
      const page=acceptHistoryProjection(value,owner,false,options.frameVersion);
      if(isExpired(page,owner)){dropPage(expired);return;}
      const range=remapSelection(projection,page,hit.start,hit.end);
      if(!range)throw new Error('Could not locate the full match in nearby rows. Kept the original page.');
      const context={start:range[0],end:range[1]};
      displayMatch(page,page,context,focus);
      // Copy this reflowed selection by its cell anchors. The raw page and
      // its search receipt remain available for the next F3 step.
      group={owner,offset:page.offset,total:page.total_rows,rows:page.rows.length,desired:page.offset,
        pending:null,promise:null,projection:page,context};
      label.textContent=`History snapshot ${page.revision}. Select and copy the surrounding rows.`;
      searchControls.status.textContent=`Match ${search.position} of ${search.found}${search.complete?'':'+'} in context. F3 moves to the next older match.`;
    }catch(error){
      if(!isCurrent())return;
      const message=String(error?.message??error);
      if(message===expired){dropPage(message);return;}
      searchControls.status.textContent=message;
    }finally{
      if(isCurrent()){search.busy=false;updateSearchControls();}
    }
  }

  async function find(restart,direction='older'){
    const owner=getOwner();
    if(beforeComposition!==null||owner===null||!searchControls.enabled(owner)||activeSearch?.busy)return;
    if(restart){
      direction='older';
      const query=searchControls.query.value;
      if(!validQuery(query)){
        stopSearch('Enter a history query of 1–128 UTF-8 bytes without control characters.');
        return;
      }
      if(searchControls.wholeWord?.checked&&!supportsWords(owner)){
        stopSearch(wordUnavailable);
        return;
      }
      activeSearch={id:++searchId,owner,query,...flags(),busy:false,hasHit:false,position:0,found:0,complete:false};
    }
    const current=activeSearch;
    if(!current||current.owner!==owner||!restart&&!canNavigate(current,direction))return;
    const isCurrent=()=>activeSearch===current&&getOwner()===owner;
    const remember=()=>{
      if(!current.hasHit)queryState?.recall.remember(current.query,
        {match_case:current.match_case,regex:current.regex,whole_word:current.whole_word});
    };
    const focusAtStart=output.ownerDocument?.activeElement;
    selectionIntent=null;
    current.busy=true;
    if(group)group={...group,desired:group.offset,pending:null,promise:null};
    updateSearchControls();
    searchControls.status.textContent=direction==='oldest'?'Searching for the oldest match…':'Searching retained history…';
    // A new request may replace the native search selection while the old
    // raw projection stays visible. Its painted cells still have row anchors.
    const previousMatch=nativeMatch;
    nativeMatch=null;
    try{
      const options=format(owner);
      // Byte-limited search windows admit at least 16 rows until the oldest
      // window. A jump can also yield after each 16 newly cached matches.
      const stepsLimit=MAX_PROJECTED_HISTORY_ROWS/16+1+(direction==='oldest'?MAX_HISTORY_MATCHES/16:0);
      for(let steps=0;steps<stepsLimit;steps++){
        const reusePage=current.hasHit?searchWindow(current,owner,options.frameVersion)?.id:null;
        const result=await invoke('search_local_history',{owner,...options,search:{
          id:current.id,query:current.query,match_case:current.match_case,regex:current.regex,restart,
          ...(current.whole_word?{whole_word:true}:{}),
          ...(direction==='older'?{}:{direction}),...(reusePage?{reuse_page:reusePage}:{})}});
        if(!isCurrent())return;
        restart=false;
        if(!result||result.id!==current.id||result.epoch!==owner.epoch)throw new Error('invalid history search response');
        if(result.kind==='more'){
          if(direction==='newest')throw new Error('invalid history search response');
          if(result.pending)await new Promise(resolve=>setTimeout(resolve,16));
          if(!isCurrent())return;
          continue;
        }
        if(result.kind==='end'){
          if(seeksEdge(direction))throw new Error('invalid history search response');
          if(result.found!==undefined&&(!Number.isSafeInteger(result.found)||result.found<0||result.found>MAX_HISTORY_MATCHES||current.hasHit&&result.found<current.position))throw new Error('invalid history search count');
          if(result.complete!==undefined&&typeof result.complete!=='boolean')throw new Error('invalid history search count');
          current.found=result.found??current.found;
          current.complete=result.complete??direction==='older';
          remember();
          if(previousMatch?.id===current.id)nativeMatch=previousMatch;
          searchControls.status.textContent=current.hasHit
            ? `No ${direction} match in retained history. Match ${current.position} of ${current.found}${current.complete?'':'+'}.`
            : 'No matches in retained history.';
          return;
        }
        const {page,projection,rows}=searchPage(current,result,owner,options.frameVersion,reusePage);
        if(isExpired(projection,owner)){dropPage(expired);return;}
        const {start,end}=result;
        // Rust returns UTF-16 offsets into well-formed text. Case-folded and
        // regex hits cannot rely on a literal equality check for boundaries.
        if(!Number.isInteger(start)||!Number.isInteger(end)||start<0||end>page.text.length||end<=start||
            /[\udc00-\udfff]/.test(page.text.charAt(start))||/[\udc00-\udfff]/.test(page.text.charAt(end))||
            (!current.regex&&current.match_case&&page.text.slice(start,end)!==current.query))throw new Error('invalid history search range');
        const expected=direction==='newest'?1:direction==='oldest'?result.found:
          direction==='newer'?current.position-1:current.position+1;
        if((result.kind==='page_match'||seeksEdge(direction))&&
           (result.position!==expected||typeof result.complete!=='boolean'||direction==='oldest'&&!result.complete||
            !Number.isInteger(result.found)||result.found<current.found||
            current.complete&&(!result.complete||result.found!==current.found)))
          throw new Error('invalid history search count');
        const position=result.position??expected;
        const found=result.found??Math.max(current.found,position);
        if(result.complete!==undefined&&typeof result.complete!=='boolean'||!Number.isSafeInteger(position)||!Number.isSafeInteger(found)||position<1||position>found||found>MAX_HISTORY_MATCHES)throw new Error('invalid history search count');
        displayMatch(page,projection,result,focusAtStart);
        label.textContent=`History snapshot ${page.revision}. Select or copy the matching text.`;
        current.position=position;current.found=found;current.complete=result.complete??current.complete;
        if(result.kind==='match')current.canSeek=result.can_seek===true;
        searchControls.status.textContent=`Match selected in retained history. Match ${position} of ${found}${current.complete?'':'+'}.`;
        nativeMatch={id:current.id,position,start,end};
        group={owner,offset:page.offset,total:page.total_rows,rows,desired:page.offset,pending:null,promise:null,projection,search:nativeMatch};
        remember();
        current.hasHit=true;
        return;
      }
      throw new Error('History search exceeded its page limit.');
    }catch(error){
      if(isCurrent())stopSearch(String(error?.message??error));
    }finally{
      if(isCurrent()){current.busy=false;updateSearchControls();}
    }
  }

  // Distinct F3/Enter presses can outrun a sparse scan or an SSH round trip.
  // Keep the steps on this search, with just one native request in flight.
  async function stepMatch(direction) {
    const search=activeSearch;
    if(!search?.hasHit)return find(true,direction);
    if(search.steps){
      if(search.steps.length<MAX_PENDING_STEPS)search.steps.push(direction);
      else searchControls.status.textContent='Search navigation queue full. Wait or choose Cancel.';
      return;
    }
    if(search.busy)return;
    const steps=search.steps=[direction];
    const document=output.ownerDocument,origin=document?.activeElement;
    try{
      while(steps.length&&activeSearch===search&&getOwner()===search.owner){
        const next=steps.shift();
        // Check the boundary after each result. A reversal can still move
        // even when an earlier key reached the first or last match.
        if(!canNavigate(search,next))continue;
        await find(false,next);
        if(!steps.length||searchControls.form.hidden||searchControls.form.closest?.('details')?.open===false)break;
        if(document&&(!document.hasFocus()||document.activeElement!==origin&&document.activeElement!==output))break;
      }
    }finally{
      search.steps=null;
    }
  }

  function canPageGrid(){
    const viewport=visual?.viewport,document=output.ownerDocument;
    return viewport&&!viewport.hidden&&viewport.clientHeight>0&&group?.owner===getOwner()&&
      group?.projection?.sources.length>1&&!group.bookmark&&!group.search&&!group.context&&
      !activeSearch?.busy&&!hasSelection()&&format(group.owner).frameVersion&&
      (!document||document.hasFocus()&&document.activeElement===viewport);
  }
  // Move one viewport with a row of overlap. Read only when crossing a
  // window edge, and use a retained cell instead of a moving offset from
  // the live end. Keep distinct key presses in order across an SSH reply.
  async function pageGrid(direction,repeat){
    const current=group,viewport=visual.viewport;
    if(current.pageSteps){
      if(!repeat&&current.pageSteps.length<MAX_PENDING_STEPS)current.pageSteps.push(direction);
      return;
    }
    if(current.promise)return;
    const steps=current.pageSteps=[direction];
    try{
      while(steps.length&&group===current&&current.pageSteps===steps&&canPageGrid()){
        const {sources}=current.projection,rows=sources.length;
        const chunk=Math.min(MIN_HISTORY_PAGE_ROWS,rows)-1;
        const stride=Math.min(chunk,Math.max(1,Math.floor(viewport.clientHeight/CELL_HEIGHT)-1));
        const top=grid.scrollTop(),next=top+steps.shift()*stride*CELL_HEIGHT;
        const end=Math.max(0,rows*CELL_HEIGHT-viewport.clientHeight);
        const older=next<0&&current.offset+rows<current.total;
        const newer=next>end&&current.offset>0;
        if(!older&&!newer){
          viewport.scrollTop=Math.max(0,Math.min(end,next));
          continue;
        }
        // Prefetch older rows ahead of the old first cell. Going forward,
        // the next viewport's first row is already in the current window.
        const row=older?0:Math.min(rows-1,Math.floor(next/CELL_HEIGHT));
        const move={steps,anchor:sources[row],shift:older?-chunk:0,relative:next/CELL_HEIGHT-row,top:top/CELL_HEIGHT};
        await load(-row-move.shift,false,null,move);
        if(!move.complete)break;
      }
    }finally{
      if(current.pageSteps===steps)current.pageSteps=null;
    }
  }

  function load(delta,keepViewport=false,boundary=null,move=null) {
    const owner=getOwner();if(owner===null)return Promise.resolve();
    // Automatic width changes reflow the context without retiring the
    // search. Explicit page actions still switch to ordinary browsing.
    if(!keepViewport||activeSearch?.owner!==owner||!activeSearch.hasHit)stopSearch();
    if(group?.owner!==owner){
      const retainedShell=sameShell(group?.owner,owner);
      // Recovery can rotate the attachment without replacing the PTY. Keep
      // only the page already shown, never its old pending navigation lease.
      const offset=retainedShell?group.offset:0,total=retainedShell?group.total:null;
      const rows=retainedShell?group.rows:HISTORY_PAGE_ROWS;
      group={owner,offset,total,rows,desired:offset,pending:null,promise:null,projection:retainedShell?group.projection:null};
    }
    const current=group;
    if(!move)current.pageSteps=null;
    const isCurrent=()=>group===current&&getOwner()===owner;
    const options=format(owner);
    const limit=options.frameVersion?MAX_PROJECTED_HISTORY_ROWS:1024;
    const maxOffset=current.total===null?limit:oldestOffset(current.total,current.rows);
    const step=Math.sign(delta)*Math.min(Math.abs(delta),Math.max(1,current.rows));
    const desired=boundary==='first'?maxOffset:boundary==='latest'?0:Math.max(0,Math.min(maxOffset,current.desired+step));
    // An already visible edge needs no IPC and must not disturb selection.
    // Refresh (delta zero) still explicitly requests current archive metadata.
    if(delta!==0&&desired===current.desired&&current.total!==null)return current.promise??Promise.resolve();
    current.desired=desired;
    // Both endpoints are fresh unanchored snapshots. The PTY clamps the
    // upper limit to its earliest displayable page, including after reflow
    // or an append that changed the row count since the last snapshot.
    current.boundary=boundary;
    current.pending={offset:boundary==='first'?limit:desired,corrected:false,
      centerSelection:delta===0&&!keepViewport&&!boundary,keepViewport,boundary,move,
      focus:boundary?output.ownerDocument?.activeElement:null};
    if(current.promise)return current.promise;
    current.promise=(async()=>{
      while(current.pending!==null&&isCurrent()){
        const request=current.pending;
        current.pending=null;
        current.resizedTo=null;
        const {offset:requested,corrected,centerSelection,keepViewport,boundary,focus,move}=request;
        try {
          const source=current.projection?.sources[0];
          const bookmark=current.bookmark;
          const select=output.selectionEnd>output.selectionStart;
          const anchored=!boundary&&options.frameVersion&&source&&(bookmark||requested>0||current.offset===0&&select);
          // A different tab can change the font or pane width. Revalidate
          // the row the reader saw, even when its old page has rewrapped.
          const restoring=!boundary&&bookmark&&requested===bookmark.offset;
          const viewRow=restoring?Math.floor(bookmark.scrollRow):
            keepViewport?Math.floor(grid.scrollTop()/CELL_HEIGHT):-1;
          const viewSource=current.projection?.sources[viewRow];
          const position=move?{anchor:move.anchor,shift:move.shift}:viewSource?{anchor:viewSource,shift:-viewRow}:
            anchored?{anchor:source,shift:current.offset-requested}:{};
          const value=await invoke('history_shell',{owner,offset:requested,...options,...position});
          if(!isCurrent())return;
          // A newer request already owns the output. Do not validate or encode
          // the abandoned reply, and do not disturb selected text.
          if(current.pending!==null)continue;
          if(move&&(current.pageSteps!==move.steps||!canPageGrid()||Math.abs(grid.scrollTop()-move.top*CELL_HEIGHT)>1)){
            current.desired=current.offset;
            // A canceled key must not also cancel the pane's resize.
            if(current.resizedTo!==null&&current.resizedTo!==current.projection.cols){
              current.pending={offset:current.offset,keepViewport:true,corrected:false};
              continue;
            }
            return;
          }
          const projection=options.frameVersion?acceptHistoryProjection(value,owner,false,options.frameVersion):null;
          if(isExpired(projection,owner)){
            // Eviction can race an SSH reply. Retry only a fresh boundary,
            // never a specific anchor or an unavailable archive.
            if(boundary&&!corrected&&retained.first!==null){
              current.pending={offset:requested,corrected:true,boundary,focus};
              continue;
            }
            dropPage(expired);return;
          }
          // A resize can finish while this page is in flight. Repeat the
          // same navigation once for the latest width, without ever showing
          // a stale projection. A new resize is required for another read.
          if(projection&&current.resizedTo!==null&&projection.cols!==current.resizedTo){
            current.pending=request;
            continue;
          }
          const snapshot=projection??acceptHistory(value,owner.epoch);
          const rows=projection?.rows.length??snapshot.row_count??HISTORY_PAGE_ROWS;
          const max=oldestOffset(snapshot.total_rows,rows);
          if(snapshot.offset>max){
            // The archive length was unknown or shrank after the last page.
            // Keep the visible page while obtaining one valid boundary snapshot.
            // Repeated shrink cannot spin; the next refresh is user-driven.
            if(corrected)throw new Error('Archive changed during navigation. Refresh to view archived rows.');
            current.desired=max;
            current.pending={offset:max,corrected:true,centerSelection,keepViewport,boundary,focus};
            continue;
          }
          const samePage=projection?sameSource(current.projection?.sources[0],projection.sources[0]):
            current.total===snapshot.total_rows&&current.offset===snapshot.offset;
          const unchanged=samePage&&output.value===snapshot.text;
          // Read the live selection after the IPC. A drag made while the
          // snapshot was in flight should be the one adopted by the new page.
          const selection=bookmark?.selection??[output.selectionStart,output.selectionEnd,output.selectionDirection];
          const range=unchanged?null:remapSelection(current.projection,projection,selection[0],selection[1]);
          const hit=keepViewport&&current.context;
          const context=hit&&(unchanged?[hit.start,hit.end]:remapSelection(current.projection,projection,hit.start,hit.end));
          const direction=selection[2];
          const sameLayout=restoring&&samePage&&projection?.cols===bookmark.columns;
          let scrollTop=restoring||keepViewport?reflowedScrollTop(current.projection,projection,
            restoring?cellPixels(bookmark.scrollRow,CELL_HEIGHT):grid.scrollTop()):null;
          if(move){
            const row=historySourceIndex(projection.sources,move.anchor);
            if(row<0||projection.cols===current.projection.cols&&!sameSource(projection.sources[row],move.anchor))
              throw new Error('Could not locate the archive row. Refresh to view retained rows.');
            const end=rows*CELL_HEIGHT-visual.viewport.clientHeight;
            scrollTop=Math.max(0,Math.min(end,cellPixels(row+move.relative,CELL_HEIGHT)));
          }
          const rectangle=bookmark?.rectangle;
          const sameRectangleRows=sameLayout&&rectangle&&
            current.projection.sources.slice(rectangle.range.top,rectangle.range.bottom+1)
              .every((source,index)=>sameSource(source,projection.sources[index+rectangle.range.top]));
          current.offset=current.desired=snapshot.offset;current.total=snapshot.total_rows;current.rows=rows;
          current.projection=projection;current.search=false;current.bookmark=null;
          current.context=context?{start:context[0],end:context[1]}:null;
          // Refresh can advance the revision without changing this page.
          // Assigning even identical text would collapse the browser selection.
          if(!unchanged){
            output.value=snapshot.text;
            if(range)output.setSelectionRange(range[0],range[1],direction);
            else output.setSelectionRange(0,0);
          }
          const selected=output.selectionEnd>output.selectionStart;
          const document=output.ownerDocument;
          const returnFocus=boundary&&document?.hasFocus()&&
            [first,latest,visual?.viewport,output].includes(focus)&&
            (document.activeElement===focus||focus===visual?.viewport&&focus?.hidden&&document.activeElement===document.body);
          grid?.show(projection,{center:centerSelection&&selected?output.selectionStart:null,scrollTop,
            column:boundary?0:restoring?bookmark.scrollColumn:null,latest:boundary==='latest'});
          if(boundary){
            const target=focus!==output&&projection?.rows.length?visual.viewport:output;
            if(returnFocus)target.focus();
            output.scrollTop=boundary==='latest'?output.scrollHeight:0;
            output.scrollLeft=0;
          }
          if(sameRectangleRows)grid.restoreRectangle(rectangle);
          updateSelection();
          const end=snapshot.total_rows-snapshot.offset,start=Math.max(1,end-rows+1);
          const extent=end>0?`archived rows ${start}–${end} of ${snapshot.total_rows}`:'no archived rows';
          label.textContent=`Snapshot ${snapshot.revision} · ${extent} · ${snapshot.offset} newer rows skipped. Choose Latest rows for new output.`;
          if(move)move.complete=true;
        }catch(e){
          if(isCurrent()){
            // A failed superseded request must not erase newer user intent.
            // Consume only that queued target, never retry this failure itself.
            if(current.pending!==null)continue;
            const message=String(e?.message??e);
            if(message===expired){dropPage(message);return;}
            current.desired=current.offset;label.textContent=message;
          }
          return;
        }
      }
    })().finally(()=>{current.promise=null;current.boundary=null;});
    return current.promise;
  }
  older.addEventListener('click',()=>load(20));newer.addEventListener('click',()=>load(-20));refresh.addEventListener('click',()=>load(0));
  if(copyControls||searchControls?.useSelection||searchControls?.context){
    output.addEventListener('select',updateSelection);
    output.addEventListener('selectionchange',updateSelection);
    updateSelection();
  }
  if(copyControls){
    copyControls.button.addEventListener('click',()=>readSelection('copy'));
    output.addEventListener('keydown',event=>{
      if((event.ctrlKey||event.metaKey)&&!event.altKey&&!event.shiftKey&&event.key.toLowerCase()==='c'&&hasSelection()){
        event.preventDefault();void readSelection('copy');
      }
    });
  }
  if(searchControls){
    searchControls.form.addEventListener('submit',event=>{event.preventDefault();return find(true);});
    for(const direction of ['older','newer','oldest','newest'])
      searchControls[direction]?.addEventListener('click',()=>find(false,direction));
    searchControls.cancel.addEventListener('click',()=>stopSearch('Search canceled.'));
    searchControls.context?.addEventListener('click',showContext);
    const edited=()=>{queryState?.recall.edit();stopSearch();};
    function focusQuery(){
      searchControls.query.focus();
      searchControls.query.select();
    }
    async function useSelection(){
      const owner=getOwner(),panel=searchControls.form.closest?.('details');
      if(selectionIntent||!owner||owner!==queryOwner||group&&group.owner!==owner||
          !searchControls.enabled(owner)||searchControls.form.hidden||
          panel&&!panel.open||beforeComposition!==null||activeSearch?.busy||!hasSelection())return;
      // An SSH receipt can arrive after a query edit, navigation or focus change.
      // Only the original request can fill the draft. Never submit it implicitly.
      const document=output.ownerDocument,focus=document?.activeElement;
      const intent={};
      selectionIntent=intent;
      const current=()=>selectionIntent===intent&&getOwner()===owner&&
        (!document||document.hasFocus()&&document.activeElement===focus)&&(!panel||panel.open)&&
        !searchControls.form.hidden&&searchControls.enabled(owner);
      try{
        const query=await readSelection('find');
        if(!query||!current())return;
        showQuery({query,options:{...flags(),regex:false,whole_word:false}});
        queryState.recall.edit();
        stopSearch('Press Enter to search for the selected text.');
        focusQuery();
      }catch(error){
        if(current())searchControls.status.textContent=String(error?.message??error);
      }finally{
        if(selectionIntent===intent)selectionIntent=null;
      }
    }
    searchControls.useSelection?.addEventListener('click',useSelection);
    // GTK can send an empty compositionend before the candidate key. Keep
    // the committed draft while that key or a pane switch is pending.
    queryInput=bindFilterInput(searchControls.query,()=>{
      const previous=beforeComposition;
      beforeComposition=null;
      committedQuery=searchControls.query.value;
      if(previous!==committedQuery)edited();
    },()=>{
      // With only an input event, the field already contains preedit.
      beforeComposition=queryInput.implicit?committedQuery:searchControls.query.value;
      stopSearch();
    });
    searchControls.matchCase?.addEventListener('change',edited);
    searchControls.regex?.addEventListener('change',edited);
    searchControls.wholeWord?.addEventListener('change',edited);
    const navigateKey=event=>{
      const panel=searchControls.form.closest?.('details');
      if(event.defaultPrevented||beforeComposition!==null||event.isComposing||event.keyCode===229||event.metaKey||
          searchControls.form.hidden||panel&&!panel.open)return;
      const fromPage=event.currentTarget===output||visual&&event.currentTarget===visual.viewport;
      if(event.altKey){
        if(fromPage&&!event.ctrlKey&&!event.shiftKey&&event.key==='Enter'&&canShowContext(getOwner())){
          event.preventDefault();
          if(!event.repeat)return showContext();
        }
        return;
      }
      if(event.ctrlKey){
        if(event.shiftKey)return;
        if(event.target===searchControls.query){
          const option={i:'matchCase',r:'regex',w:'wholeWord'}[event.key.toLowerCase()];
          const control=option&&searchControls[option];
          if(control){
            event.preventDefault();
            if(event.repeat)return;
            if(control.disabled){
              if(option==='wholeWord')searchControls.status.textContent=wordUnavailable;
              return;
            }
            control.checked=!control.checked;
            edited();
            return;
          }
        }
        if(activeSearch?.canSeek&&event.target!==searchControls.query&&(event.key==='Home'||event.key==='End')){
          event.preventDefault();
          if(!event.repeat)return find(false,event.key==='Home'?'newest':'oldest');
          return;
        }
        if(event.key.toLowerCase()!=='f')return;
        event.preventDefault();
        if(event.repeat)return;
        // A match selected automatically is not a new query. Keep its regex,
        // options and cursor intact when returning to the search field.
        if(fromPage&&!activeSearch?.busy&&hasSelection()&&!selectedMatch())return useSelection();
        focusQuery();
        return;
      }
      if(event.target===searchControls.query&&!event.shiftKey&&['ArrowUp','ArrowDown'].includes(event.key)){
        if(!queryState||getOwner()!==queryOwner)return;
        const row=queryState.recall.step(event.key==='ArrowUp',searchControls.query.value,flags());
        if(!row)return;
        event.preventDefault();
        showQuery(row);
        stopSearch('Press Enter to search with these options.');
        return;
      }
      if(!['Enter','F3'].includes(event.key))return;
      if(event.key==='Enter'&&event.target?.closest?.('button'))return;
      event.preventDefault();
      if(event.repeat)return;
      // A completed miss has no cursor to advance. Retry against the latest
      // retained rows without requiring an edit to the query.
      return stepMatch(event.shiftKey?'newer':'older');
    };
    searchControls.form.addEventListener('keydown',navigateKey);
    output.addEventListener('keydown',navigateKey);
    visual?.viewport.addEventListener('keydown',navigateKey);

    updateSearchControls();
  }
  if(first&&latest){
    first.addEventListener('click',()=>load(0,false,'first'));
    latest.addEventListener('click',()=>load(0,false,'latest'));
    const jump=event=>{
      if(event.defaultPrevented||event.metaKey||event.ctrlKey||event.shiftKey||
          event.isComposing||event.keyCode===229||beforeComposition!==null||
          output.closest?.('details')?.open===false||!getOwner())return;
      if(event.key!=='PageUp'&&event.key!=='PageDown')return;
      if(!event.altKey){
        if(event.target!==visual?.viewport||!canPageGrid())return;
        event.preventDefault();
        return pageGrid(event.key==='PageUp'?-1:1,event.repeat);
      }
      event.preventDefault();
      if(!event.repeat)return load(0,false,event.key==='PageUp'?'first':'latest');
    };
    output.addEventListener('keydown',jump);
    visual?.viewport.addEventListener('keydown',jump);
    visual?.viewport.addEventListener('blur',()=>{if(group)group.pageSteps=null;});
  }
  return {
    hasSelection,
    get composing(){return beforeComposition!==null;},
    async focusGrid(){
      const current=group,document=output.ownerDocument;
      if(!current||!document||!visual||current.owner!==getOwner())return;
      const focus=document.activeElement;
      if(current.promise)await current.promise;
      if(group===current&&current.owner===getOwner()&&current.projection?.rows?.length&&
          !current.search&&!current.context&&!activeSearch?.busy&&!hasSelection()&&
          !visual.viewport.hidden&&output.closest?.('details')?.open!==false&&
          document.hasFocus()&&document.activeElement===focus)visual.viewport.focus();
    },
    selectionText:()=>readSelection('text'),
    park(){
      const owner=getOwner(),page=group?.projection;
      if(owner&&group?.owner===owner&&page?.sources.length){
        const key=shellKey(owner);
        parkedPages.delete(key);
        parkedPages.set(key,group.bookmark??{
          offset:group.offset,total:group.total,rows:group.rows,columns:page.cols,
          // Keep row anchors and copy offsets, without retaining the paint or raster resources.
          projection:{text:page.text,sources:page.sources,offsets:page.offsets.map(([start])=>[start])},
          selection:[output.selectionStart,output.selectionEnd,output.selectionDirection],
          rectangle:grid?.rectangleBookmark(),
          scrollRow:(grid?.scrollTop()??0)/CELL_HEIGHT,
          scrollColumn:grid?.scrollColumn()??0,
        });
        if(parkedPages.size>MAX_LOCAL_SHELLS)parkedPages.delete(parkedPages.keys().next().value);
      }
      dropPage('Snapshot cleared. Refresh to view current session.');
    },
    restoreParked(){
      const owner=getOwner();
      if(!owner||!format(owner).frameVersion)return;
      const key=shellKey(owner),bookmark=parkedPages.get(key);
      if(!bookmark)return;
      parkedPages.delete(key);
      group={owner,offset:bookmark.offset,total:bookmark.total,rows:bookmark.rows,
             desired:bookmark.offset,pending:null,promise:null,projection:bookmark.projection,bookmark};
      return load(0);
    },
    forget(owner){
      if(!owner)return;
      const key=shellKey(owner);
      parkedPages.delete(key);queries.delete(key);
      if(queryOwner&&shellKey(queryOwner)===key){activeSearch=null;bindQuery(null);}
    },
    previewPoint(event){
      return group?.owner===getOwner() ? grid?.previewPoint(event) : null;
    },
    relocateViewport(move){if(grid)grid.relocate(move);else move();},
    refreshGeometry: (oldHeight,oldWidth)=>grid?.refreshGeometry(oldHeight,oldWidth),
    updateSearchControls,
    dismiss(){
      grid?.finishDrag();
      stopSearch();
      // Preserve the visible page, but retire any outstanding page request.
      if(group)group={...group,desired:group.offset,pending:null,promise:null,pageSteps:null};
    },
    updateRetained(owner,first){
      retained={owner,first:first===null?null:channelCounter(first)};
      if(sameShell(group?.owner,owner)&&isExpired(group.projection,owner)){
        // Clear an evicted selection immediately. A fresh request for the
        // same owner's first/latest page does not depend on that selection.
        const keep=group.owner===owner&&retained.first!==null&&group.promise&&group.boundary;
        dropPage(expired,keep);
      }
    },
    refreshProjection(columns){
      if(!group||group.owner!==getOwner()||activeSearch?.busy)return;
      if(group.promise){
        if(Number.isSafeInteger(columns)&&columns>0)group.resizedTo=columns;
        return;
      }
      if(group.projection&&!group.search)return load(0,true);
    },
    reset(){dropPage('Snapshot cleared. Refresh to view current session.');},
  };
}
