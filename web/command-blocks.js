import {installBlockSearch} from './command-block-search.js';
import {installCommandBlockBatchReview} from './command-block-batch-review.js';
import {blockNavTarget,commandBlockRange} from './command-block-navigation.js';
import {annotatedOutput,decodeOutputAnnotations} from './command-output-annotations.js';
import {completedReferenceRanges} from './file-preview.js';

const MAX_BLOCKS=8;
const MAX_OUTPUT_BYTES=16*1024;
const encoder=new TextEncoder();
const decimal=value=>typeof value==='string'&&/^[0-9]{1,20}$/.test(value);
const bounded=(value,limit)=>typeof value==='string'&&value.length<=limit&&encoder.encode(value).length<=limit;
const sha256=value=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value);
const streamId=value=>typeof value==='string'&&/^[0-9a-f]{32}$/.test(value);
const uuid4=value=>typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
const sameOwner=(left,right)=>left?.session===right.session&&left?.epoch===right.epoch&&left?.generation===right.generation;

function validOutputSource(source){
  if(!source||![source.byte_start,source.byte_end,source.start_event,source.end_event].every(
      value=>decimal(value)&&BigInt(value)<=0xffffffffffffffffn))return false;
  if((source.stream_id!==undefined||source.execution_id!==undefined)&&
      (!streamId(source.stream_id)||!sha256(source.execution_id)))return false;
  const size=value=>Array.isArray(value)&&value.length===2&&value.every(
      dimension=>Number.isInteger(dimension)&&dimension>0&&dimension<=65535);
  return BigInt(source.byte_end)>=BigInt(source.byte_start)&&BigInt(source.start_event)>0n&&
      BigInt(source.end_event)>BigInt(source.start_event)&&size(source.start_size)&&size(source.end_size)&&
      typeof source.resized==='boolean'&&
      (source.resized||source.start_size.every((dimension,index)=>dimension===source.end_size[index]));
}

export function validateCommandBlockSnapshot(snapshot,owner){
  const identity=snapshot?.owner;
  if(!sameOwner(identity,owner)||typeof snapshot.enabled!=='boolean'||
      !Array.isArray(snapshot.blocks)||snapshot.blocks.length>MAX_BLOCKS||
      !Array.isArray(snapshot.bookmarked)||snapshot.bookmarked.length>snapshot.blocks.length||
      (!snapshot.enabled&&snapshot.blocks.length)){
    throw new Error('Invalid command block snapshot.');
  }
  let previous=null;
  for(const block of snapshot.blocks){
    const output=block?.output;
    if(!decimal(block?.sequence)||BigInt(block.sequence)===0n||
        (previous!==null&&BigInt(block.sequence)>=previous)||
        !sha256(block.revision)||block.provenance!=='shell_reported'||!bounded(block.execution_id,1024)||!block.execution_id||
        !bounded(block.command,16*1024)||!block.command.trim()||
        (block.cwd!==null&&!bounded(block.cwd,4096))||
        (block.shell_session!==null&&!bounded(block.shell_session,128))||
        (block.shell_sequence!==null&&!decimal(block.shell_sequence))||
        (block.exit!==null&&(!Number.isInteger(block.exit)||block.exit< -2147483648||block.exit>2147483647))||
        (block.output_source!==undefined&&!validOutputSource(block.output_source))||
        !['text','screen_operation','byte_limit'].includes(output?.kind)||
        (output.kind==='text'&&(!bounded(output.text,MAX_OUTPUT_BYTES)||/[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(output.text)))){
      throw new Error('Invalid command block record.');
    }
    if(block.output_annotations!==undefined){
      if(output.kind!=='text')throw new Error('Invalid command output annotations.');
      decodeOutputAnnotations(output.text,block.output_annotations);
    }
    previous=BigInt(block.sequence);
  }
  if(new Set(snapshot.bookmarked).size!==snapshot.bookmarked.length||
      snapshot.bookmarked.some(sequence=>!snapshot.blocks.some(block=>block.sequence===sequence))){
    throw new Error('Invalid command block bookmarks.');
  }
  const restored=snapshot.restored??[];
  if(!Array.isArray(restored)||restored.length>snapshot.blocks.length||
      new Set(restored).size!==restored.length||
      restored.some(sequence=>!snapshot.blocks.some(block=>block.sequence===sequence))){
    throw new Error('Invalid restored command blocks.');
  }
  if((snapshot.visibility_revision!==undefined||snapshot.can_undo_clear!==undefined)&&
      (!decimal(snapshot.visibility_revision)||BigInt(snapshot.visibility_revision)>0xffffffffffffffffn||
      typeof snapshot.can_undo_clear!=='boolean'||(!snapshot.enabled&&snapshot.can_undo_clear))){
    throw new Error('Invalid command block visibility.');
  }
}

export function validateFrozenReview(receipt,owner){
  if(!sameOwner(receipt?.owner,owner)||!uuid4(receipt.reviewId)||typeof receipt.complete!=='boolean'||
      !bounded(receipt.summary,1024)||!bounded(receipt.comparison,512*1024)){
    throw Error('Invalid frozen output review receipt.');
  }
}

export function capturedFileReferences(block,restored){
  const source=block.output_source,text=block.output?.text;
  if(restored||block.provenance!=='shell_reported'||block.output?.kind!=='text'||
      typeof text!=='string'||!text||/[\t\ufffd]/u.test(text)||block.output_annotations!==undefined||
      !validOutputSource(source)||!source.stream_id||source.resized||
      BigInt(source.byte_end)-BigInt(source.byte_start)<BigInt(encoder.encode(text).length))return [];
  return completedReferenceRanges(text);
}

function capturedOutput(document,text,ranges,current,offer){
  const output=document.createElement('pre'),hits=new Map();
  output.className='command-block-annotated-output';
  output.tabIndex=0;
  let end=0;
  for(const range of ranges){
    const span=document.createElement('span');
    span.textContent=text.slice(range.start,range.end);
    output.append(text.slice(end,range.start),span);
    hits.set(span,range.start);
    end=range.end;
  }
  output.append(text.slice(end));
  const source={current:()=>current()&&output.textContent===text,focus:()=>{
    output.focus({preventScroll:true});
    return document.activeElement===output;
  }};
  let pressed=null,released=null;
  const plain=event=>event.isTrusted&&!event.defaultPrevented&&event.button===0&&
    !event.ctrlKey&&!event.altKey&&!event.shiftKey&&!event.metaKey&&!event.getModifierState?.('AltGraph');
  const moved=event=>Math.abs(event.clientX-pressed.x)>3||Math.abs(event.clientY-pressed.y)>3;
  output.addEventListener('pointerdown',event=>{
    pressed=released=null;
    if(plain(event)&&event.isPrimary&&event.pointerType==='mouse'&&hits.has(event.target)&&source.current()){
      pressed={node:event.target,id:event.pointerId,x:event.clientX,y:event.clientY};
    }
  });
  output.addEventListener('pointermove',event=>{if(pressed&&moved(event))pressed=null;});
  output.addEventListener('pointerleave',()=>{pressed=released=null;});
  output.addEventListener('pointercancel',()=>{pressed=released=null;});
  output.addEventListener('pointerup',event=>{
    released=pressed&&plain(event)&&event.pointerId===pressed.id&&event.target===pressed.node&&!moved(event)
      ? pressed.node : null;
    pressed=null;
  });
  output.addEventListener('click',event=>{
    const selected=released;
    released=null;
    if(!plain(event)||event.detail!==1||event.target!==selected||!source.current()||document.getSelection()?.isCollapsed===false)return;
    if(offer(text,hits.get(selected),source))event.preventDefault();
  });
  return output;
}

// Resolve the entire selection before changing presentation. A retired card
// must never cause an action to partially fold the remaining records.
export function setSelectedOutputOpen(owner,currentOwner,selected,cards,open){
  if(!owner||currentOwner!==owner)throw Error('The selected command pane changed.');
  if(typeof open!=='boolean'||!selected.length||selected.length>MAX_BLOCKS)throw Error('Select retained command records first.');
  const seen=new Set();
  const targets=selected.map(record=>{
    const card=cards.get(record.sequence);
    if(seen.has(record.revision)||!card||card.isConnected===false||card.dataset.sequence!==record.sequence||card.dataset.revision!==record.revision)
      throw Error('The selected command records changed. Refresh and select retained records.');
    seen.add(record.revision);
    return card;
  });
  for(const card of targets)card.open=open;
  return targets.length;
}

export function installCommandBlocks(document,{getOwner,read,changeVisibility,bookmark,find,compare,exportReview,exportRecords,recall,correct,returnToTerminal,copyText,previewOutput,prepareBatch,insertBatch,analyzeFailure,canAnalyzeFailure=()=>true,askBlock,canAskBlock=()=>true,announce}){
  const controls=document.querySelector('#command-blocks');
  const toggle=document.querySelector('#command-block-toggle');
  const panel=document.querySelector('#command-block-panel');
  const tools=document.querySelector('#command-block-tools');
  const refresh=document.querySelector('#command-block-refresh');
  const clearBlocks=document.querySelector('#command-block-clear');
  const undoClear=document.querySelector('#command-block-undo-clear');
  const status=document.querySelector('#command-block-status');
  function feedback(message){
    status.textContent=message;
    if(chat&&(!tools.open||tools.dataset.search))announce?.(message);
  }
  const list=document.querySelector('#command-block-list');
  const count=document.querySelector('#block-count'),empty=document.querySelector('#block-empty');
  const live=document.querySelector('#block-live'),options=document.querySelector('#block-options');
  const older=document.querySelector('#block-older'),newer=document.querySelector('#block-newer');
  const findButton=document.querySelector('#block-find');
  const quickReview=document.querySelector('#block-review'),quickUndo=document.querySelector('#block-undo');
  const clearDialog=document.querySelector('#block-clear-review');
  const bookmarkFilter=document.querySelector('#command-block-bookmarked');
  const noBookmarks=document.querySelector('#command-block-no-bookmarks');
  const reviewForm=document.querySelector('#command-review-form');
  const beforeSelect=document.querySelector('#command-review-before');
  const afterSelect=document.querySelector('#command-review-after');
  const compareButton=document.querySelector('#command-review-compare');
  const reviewPanel=document.querySelector('#command-review');
  const reviewStatus=document.querySelector('#command-review-status');
  const reviewMarkdown=document.querySelector('#command-review-markdown');
  const reviewJson=document.querySelector('#command-review-json');
  const recordsPanel=document.querySelector('#command-record-export');
  const recordsOptions=document.querySelector('#command-record-export-options');
  const recordsMarkdown=document.querySelector('#command-record-export-markdown');
  const recordsJson=document.querySelector('#command-record-export-json');
  const recordsStatus=document.querySelector('#command-record-export-status');
  const collapseSelected=document.querySelector('#command-record-collapse');
  const expandSelected=document.querySelector('#command-record-expand');
  const batchButton=document.querySelector('#command-record-batch-review');
  const searchForm=document.querySelector('#command-block-search');
  const navigation=document.querySelector('#command-block-navigation');
  const moves={previous:[-1,'all'],next:[1,'all'],'previous-failed':[-1,'failed'],'next-failed':[1,'failed'],
    'previous-bookmark':[-1,'bookmarked'],'next-bookmark':[1,'bookmarked']};
  const navigationButtons=Object.fromEntries([...Object.keys(moves),'top','bottom','select-all'].map(
    action=>[action,document.querySelector(`#command-block-${action}`)]));
  const cards=new Map();
  const failureControls=new WeakMap();
  const searchCard=record=>{
    const card=cards.get(record.sequence);
    return card?.dataset.revision===record.revision?card:null;
  };
  const search=installBlockSearch(document,{
    getOwner:()=>controls.hidden||panel.hidden?null:getOwner(),
    scan:find,
    cardFor:record=>{
      const card=searchCard(record);
      if(card?.hidden){bookmarkedOnly=false;applyBookmarkFilter();}
      return card;
    },
    onRefresh:()=>refreshList(),
    onClose:closeSearch,
    onSelection:record=>rememberCommandBlock(record),
    onBookmark:async(record,bookmarked)=>{
      const card=searchCard(record);
      if(!card||!await changeBookmark(card,null,getOwner(),bookmarked,true)){
        throw Error('The command bookmark could not be updated. Refresh the blocks and try again.');
      }
    },
  });
  let owner=null,request=null;
  let bookmarkedOnly=false,bookmarkOperation=null;
  let chat=false,chatVisible=false,manuallyOpen=false,commandSearchOpen=false,searchDismissed=false;
  let desiredSequence=null,displayedSequence,attemptedSequence;
  let choices=new Map(),frozen=null,reviewOperation=null;
  let recordExport=null,recordOptions=[],pendingCommandAction=null;
  let visibility=null;
  let navigationRows=[],rangeStart=null;
  const navigationAnchors=new Map();
  const selectedRecords=new Map();
  let batchPreparation=null;
  const batch=prepareBatch&&insertBatch&&installCommandBlockBatchReview(document,{
    getOwner:()=>controls.hidden||panel.hidden?null:getOwner(),
    isCurrent:batchIsCurrent,
    verifyCopy:verifyBatchCopy,
    copyText,
    insert:insertBatch,
    onInserted:mode=>{
      status.textContent=mode==='first'?'First command inserted. Edit it at the shell prompt.':'Commands inserted. Edit them at the shell prompt.';
      returnToTerminal();
    },
  });

  const sameRecord=(left,right)=>!!left&&!!right&&left.sequence===right.sequence&&left.revision===right.revision;
  const visibleNavigationRows=()=>bookmarkedOnly?navigationRows.filter(row=>row.bookmarked):navigationRows;
  function currentCommandBlock(){
    const remembered=navigationAnchors.get(owner?.session);
    return visibleNavigationRows().find(row=>sameRecord(row,remembered))??null;
  }

  function batchRecords(){
    const current=currentCommandBlock();
    const records=selectedRecords.size?[...selectedRecords.values()]:current?[current.record]:[];
    if(!records.length||records.some(record=>!searchCard(record)))return [];
    return records.sort((left,right)=>BigInt(left.sequence)<BigInt(right.sequence)?-1:1);
  }

  function batchIsCurrent(records,attachment){
    if(!attachment||owner!==attachment||getOwner()!==attachment||controls.hidden||panel.hidden||request)return false;
    const chosen=batchRecords();
    return chosen.length===records.length&&chosen.every((record,index)=>sameRecord(record,records[index]));
  }

  async function verifyBatchCopy(view){
    const {owner:attachment,records,text}=view;
    const snapshot=await read(attachment);
    if(!batchIsCurrent(records,attachment))return false;
    validateCommandBlockSnapshot(snapshot,attachment);
    const matches=records.map(record=>snapshot.blocks.find(block=>sameRecord(block,record)));
    return matches.every(Boolean)&&matches.map(block=>block.command).join('\n')===text;
  }

  function canReviewBatch(){
    return !!batch&&canBrowseBlocks()&&!batchPreparation&&batchRecords().length>0;
  }

  async function reviewCommandBatch(){
    if(!canReviewBatch())return;
    const attachment=owner,chosen=batchRecords();
    const records=chosen.map(({sequence,revision})=>({sequence,revision}));
    const commands=chosen.map(record=>record.command);
    const operation={};
    batchPreparation=operation;
    updateRecordControls();
    try{
      const review=await prepareBatch(attachment,records);
      if(batchPreparation!==operation||!batchIsCurrent(records,attachment))return;
      if(!sameOwner(review?.owner,attachment)||!Array.isArray(review.records)||review.records.length!==records.length||
        !review.records.every((record,index)=>sameRecord(record,records[index]))||!Array.isArray(review.commands)||
        review.commands.length!==commands.length||!review.commands.every((command,index)=>command===commands[index])||
        review.text!==commands.join('\n')||typeof review.canInsert!=='boolean'||
        (review.canInsert&&(!bounded(review.ticket,128)||!review.ticket))||
        !batch.open({...review,owner:attachment}))throw Error('The complete native batch review could not be verified.');
    }catch(error){
      if(batchPreparation===operation&&getOwner()===attachment&&!panel.hidden)recordsStatus.textContent=String(error?.message??error);
    }finally{
      if(batchPreparation===operation){batchPreparation=null;updateRecordControls();}
    }
  }

  function canBrowseBlocks(){
    return !!owner&&getOwner()===owner&&!controls.hidden&&!panel.hidden&&!request&&!bookmarkOperation&&!recordExport;
  }

  let unread=0;
  let clearIntent=null;
  function canClear(){return canBrowseBlocks()&&!clearBlocks.disabled&&!clearDialog.open;}
  function askClear(){
    if(!canClear())return;
    clearIntent={owner,rows:navigationRows};
    document.querySelector('#block-clear-count').textContent='This removes all '+cards.size+
      (cards.size===1?' command':' commands')+' from this pane, including any hidden by filters.';
    clearDialog.showModal();
  }
  document.querySelector('#block-clear-cancel').addEventListener('click',()=>clearDialog.close());
  document.querySelector('#block-clear-confirm').addEventListener('click',()=>{
    const intent=clearIntent;
    if(!intent||!clearDialog.open)return;
    clearDialog.close();
    if(canClear()&&owner===intent.owner&&intent.rows===navigationRows)void refreshList('clear');
  });
  clearDialog.addEventListener('close',()=>{if(!clearDialog.open)clearIntent=null;});
  function outputTarget(){
    if(!canBrowseBlocks())return;
    const records=batchRecords();
    if(records.length!==1)return;
    const card=searchCard(records[0]);
    if(card&&!card.hidden)return card.querySelector('.command-block-copy');
  }

  function commandAction(action){
    if(!canBrowseBlocks())return;
    const records=batchRecords();
    if(action==='toggle'){
      if(!records.length||records.some(record=>searchCard(record).hidden))return;
      return ()=>{
        const expand=records.some(record=>!searchCard(record).open);
        const anchor=records.find(record=>sameRecord(record,currentCommandBlock()))??records[0];
        const summary=searchCard(anchor).querySelector('summary');
        setSelectedOutputOpen(owner,getOwner(),records,cards,expand);
        summary.focus({preventScroll:true});
        summary.scrollIntoView?.({block:'nearest'});
        showLiveState();
      };
    }
    // Never substitute another record for an explicit, stale or multi-selection.
    let target=records[0];
    if(!target&&!selectedRecords.size&&!navigationAnchors.has(owner.session)&&action!=='ask'){
      target=visibleNavigationRows().findLast(row=>row.failed)?.record;
    }
    if(!target||records.length>1)return;
    const card=searchCard(target);
    if(!card||card.hidden)return;
    if(action!=='ask'&&(!Number.isInteger(target.exit)||target.exit===0||target.exit===130))return;
    if(action==='correct'){
      const button=card.querySelector('.command-block-correction');
      if(button)return ()=>button.click();
    }
    if(action==='ask'||action==='explain'){
      const button=card.querySelector('.command-block-ask');
      if(button&&canAskBlock())return ()=>button.click();
    }
  }

  function pageTranscript(event){
    if(!chat||!chatVisible||!canBrowseBlocks()||!navigationRows.length||event.metaKey||
        event.altKey||event.shiftKey||event.isComposing||event.keyCode===229||event.defaultPrevented)return false;
    if(event.ctrlKey){
      if(event.key==='Home')list.scrollTop=0;
      else if(event.key==='End')goLive();
      else return false;
    }else{
      if(!['PageUp','PageDown'].includes(event.key)||!list.clientHeight||list.scrollHeight<=list.clientHeight)return false;
      const step=Math.max(1,list.clientHeight-32);
      list.scrollTop+=event.key==='PageUp'?-step:step;
    }
    showLiveState();
    return true;
  }
  const positions=new Map();
  const atBottom=()=>list.scrollHeight-list.clientHeight-list.scrollTop<4;
  // Keep only the identity and offset of a visible record. A full-screen
  // application temporarily takes all the space and WebKit resets scrollTop.
  function rememberPosition(){
    if(!chat||!owner||!list.clientHeight||!cards.size||bookmarkedOnly)return;
    const top=list.getBoundingClientRect().top;
    const anchor=!atBottom()&&[...list.children].find(card=>!card.hidden&&card.getBoundingClientRect().bottom>top);
    positions.delete(owner.session);
    if(!anchor)return;
    positions.set(owner.session,{sequence:anchor.dataset.sequence,revision:anchor.dataset.revision,
      offset:anchor.getBoundingClientRect().top-top, latest:displayedSequence, unread});
    if(positions.size>32)positions.delete(positions.keys().next().value);
  }
  function restorePosition(){
    if(!chat||!owner||!list.clientHeight||!cards.size||bookmarkedOnly)return;
    const saved=positions.get(owner.session);
    const card=saved&&searchCard(saved);
    if(card&&!card.hidden){
      list.scrollTop+=card.getBoundingClientRect().top-list.getBoundingClientRect().top-saved.offset;
      unread=saved.unread+(saved.latest?navigationRows.filter(row=>BigInt(row.sequence)>BigInt(saved.latest)).length:0);
    }else if(!saved)list.scrollTop=list.scrollHeight;
    else list.scrollTop=0;
    showLiveState();
  }
  function showLiveState(){
    if(!chat||controls.hidden||panel.hidden||list.clientHeight===0)return;
    const total=visibleNavigationRows().length;
    const following=!total||atBottom();
    if(following)unread=0;
    const label=bookmarkedOnly?'Bookmarked':following?'Live':'History';
    const text=label+' · '+total+(total===1?' command':' commands')+
      (selectedRecords.size?' · '+selectedRecords.size+' selected':'');
    if(count.textContent!==text)count.textContent=text;
    live.hidden=following&&!currentCommandBlock()&&!bookmarkedOnly&&!selectedRecords.size;
    const button=unread?unread+' new ↓':'Live ↓';
    if(live.textContent!==button)live.textContent=button;
    empty.hidden=!!total||!!bookmarkedOnly||!!request;
  }

  function goLive(){
    if(chat){
      if(bookmarkedOnly){bookmarkedOnly=false;applyBookmarkFilter();}
      navigationAnchors.delete(owner?.session);
      positions.delete(owner?.session);
      selectNavigationRecords([]);
      rangeStart=null;
      tools.open=false;
      search.suspend();
      commandSearchOpen=false;
      list.scrollTop=list.scrollHeight;
      updateNavigationControls();
    }else{manuallyOpen=false;setOpen(false);}
    returnToTerminal();
  }

  function updateNavigationControls(){
    const current=currentCommandBlock(),rows=visibleNavigationRows(),available=canBrowseBlocks();
    navigation.hidden=panel.hidden||!navigationRows.length;
    for(const [action,[direction,filter]] of Object.entries(moves)){
      navigationButtons[action].disabled=!available||!blockNavTarget(rows,current,direction,filter);
    }
    older.disabled=navigationButtons.previous.disabled;
    newer.disabled=navigationButtons.next.disabled;
    findButton.disabled=!find||!available;
    showLiveState();
    navigationButtons.top.disabled=navigationButtons.bottom.disabled=!available||!current;
    navigationButtons['select-all'].disabled=!available||!rows.length;
    for(const card of cards.values()){
      const selected=sameRecord(current,card.dataset);
      const included=String(selectedRecords.has(card.dataset.revision));
      if(card.dataset.included!==included)card.dataset.included=included;
      if(card.dataset.current!==String(selected)){
        card.dataset.current=String(selected);
        const summary=card.querySelector('summary');
        if(selected)summary.setAttribute('aria-current','true');
        else summary.removeAttribute?.('aria-current');
      }
    }
  }

  function rememberCommandBlock(record,{preserveRange=false}={}){
    if(!canBrowseBlocks()||!visibleNavigationRows().some(row=>sameRecord(row,record))||!searchCard(record))return false;
    const identity={sequence:record.sequence,revision:record.revision};
    navigationAnchors.delete(owner.session);
    navigationAnchors.set(owner.session,identity);
    if(navigationAnchors.size>32)navigationAnchors.delete(navigationAnchors.keys().next().value);
    if(!preserveRange)rangeStart=identity;
    updateRecordControls();
    return true;
  }

  function selectNavigationRecords(rows){
    selectedRecords.clear();
    for(const row of rows)selectedRecords.set(row.revision,row.record);
    for(const {available,label,checkbox,record} of recordOptions){
      if(!available)label.remove();
      else checkbox.checked=selectedRecords.has(record.revision);
    }
    recordOptions=recordOptions.filter(option=>option.available);
    recordsPanel.open=!!rows.length;
    recordsStatus.textContent=rows.length?`Selected ${rows.length} retained ${rows.length===1?'command':'commands'}.`:'';
    updateRecordControls();
  }

  function selectNavigationRange(target){
    const rows=visibleNavigationRows();
    const anchor=rangeStart??currentCommandBlock();
    const range=commandBlockRange(rows,anchor,target);
    if(!rememberCommandBlock(target,{preserveRange:true}))return false;
    const first=range?anchor:target;
    rangeStart={sequence:first.sequence,revision:first.revision};
    selectNavigationRecords(range??[target]);
    return true;
  }

  function revealBlock(card,edge){
    card.open=true;
    const summary=card.querySelector('summary');
    summary.focus({preventScroll:true});
    if(!edge){summary.scrollIntoView?.({block:'nearest'});return;}
    const output=card.querySelector('textarea')??card.querySelector('.command-block-annotated-output');
    if(output)output.scrollTop=edge==='bottom'?output.scrollHeight:0;
    const target=edge==='bottom'?(output??card.lastElementChild??card):summary;
    target.scrollIntoView?.({block:edge==='bottom'?'end':'start'});
  }

  function runNavigation(action,{extend=false}={}){
    if(!canBrowseBlocks())return false;
    const rows=visibleNavigationRows();
    const current=currentCommandBlock();
    if(action==='select-all'){
      if(!rows.length)return false;
      selectNavigationRecords(rows);
      return true;
    }
    const move=moves[action];
    const target=action==='oldest'?rows[0]:action==='newest'?rows.at(-1):move?blockNavTarget(rows,current,...move):current;
    if(!target){
      if(move)status.textContent=move[1]==='bookmarked'?'No bookmarked commands in this pane.':
        move[1]==='failed'?'No further failed commands.':'No further completed commands.';
      return false;
    }
    const card=searchCard(target);
    if(!card||!(extend?selectNavigationRange(target):rememberCommandBlock(target)))return false;
    if(action==='toggle-bookmark'){
      void changeBookmark(card,card.querySelector('.command-block-bookmark'),owner);
      return true;
    }
    revealBlock(card,['top','bottom'].includes(action)?action:null);
    status.textContent=`Selected command ${target.sequence}.`;
    return true;
  }

  function navigateCommandBlocks(action){
    if(!owner||getOwner()!==owner||controls.hidden)return;
    if(request||bookmarkOperation||panel.hidden){openFromCommand('navigate',action);return;}
    runNavigation(action);
  }

  function setOpen(open){
    panel.hidden=!open;
    toggle.setAttribute('aria-expanded',String(open));
    if(!open){
      batchPreparation=null;batch?.close?.({restoreFocus:false});
      request=null;pendingCommandAction=null;attemptedSequence=undefined;refresh.disabled=!!bookmarkOperation;
      commandSearchOpen=false;searchDismissed=false;search.setAvailable(false);
    }
    updateVisibilityControls();
  }

  function updateOwner(){
    const next=getOwner();
    if(next!==owner)rememberPosition();
    controls.hidden=!next||(chat&&!chatVisible);
    toggle.hidden=chat||!next;
    if(next===owner)return;
    if(clearDialog.open)clearDialog.close();
    owner=next;
    unread=0;
    navigationRows=[];
    rangeStart=null;
    manuallyOpen=false;
    if(chat)tools.open=false;
    delete tools.dataset.search;
    bookmarkOperation=null;
    bookmarkedOnly=false;
    bookmarkFilter.hidden=true;
    setOpen(false);
    desiredSequence=null;
    displayedSequence=attemptedSequence=undefined;
    visibility=null;
    status.textContent='';
    cards.clear();
    list.replaceChildren();
    applyBookmarkFilter();
    resetRecordActions();
    setChoices([]);
    showRecordOptions([]);
    updateVisibilityControls();
  }

  function resetRecordActions(){
    batchPreparation=null;batch?.invalidate?.();
    reviewOperation=null;
    frozen=null;
    reviewPanel.hidden=true;
    delete reviewPanel.dataset.reviewId;
    document.querySelector('#command-review-diff').textContent='';
    document.querySelector('#command-review-summary').textContent='';
    reviewStatus.textContent='';
    recordExport=null;
    selectedRecords.clear();
    rangeStart=null;
    recordsPanel.open=false;
    recordsStatus.textContent='';
  }

  function updateVisibilityControls(){
    const enabled=!!changeVisibility&&!!visibility?.enabled;
    const busy=controls.hidden||panel.hidden||!!request||!!bookmarkOperation||!!reviewOperation||!!recordExport;
    clearBlocks.hidden=!enabled;
    undoClear.hidden=!enabled||!visibility.canUndo;
    clearBlocks.disabled=!enabled||busy||!cards.size;
    undoClear.disabled=undoClear.hidden||busy;
    quickUndo.hidden=undoClear.hidden;
    quickUndo.disabled=undoClear.disabled;
    updateNavigationControls();
  }

  function setChatPresentation(enabled,visible,newestCompleted){
    if(chat!==enabled){
      tools.open=!enabled;
      const displayed=[...list.children].reverse();
      list.replaceChildren(...displayed);
      if(enabled){
        for(const card of displayed)card.open=true;
        list.scrollTop=list.scrollHeight;
      }
    }
    chat=enabled;
    chatVisible=visible;
    desiredSequence=newestCompleted;
    toggle.hidden=chat||!owner;
    const wasHidden=controls.hidden;
    const hide=!owner||(chat&&!chatVisible);
    if(hide&&!wasHidden)search.suspend();
    controls.hidden=hide;
    const open=chat||manuallyOpen;
    if(panel.hidden===open)setOpen(open);
    refreshChat();
    if(wasHidden&&!hide&&!panel.hidden&&!request&&!searchForm.hidden)void search.refresh();
  }

  function refreshChat(){
    if((!chat&&!manuallyOpen)||controls.hidden||request||bookmarkOperation||attemptedSequence===desiredSequence)return;
    if(displayedSequence!==undefined&&(desiredSequence===null||
        (displayedSequence!==null&&BigInt(displayedSequence)>=BigInt(desiredSequence))))return;
    attemptedSequence=desiredSequence;
    void refreshList();
  }

  function element(type,text,css){
    const node=document.createElement(type);
    if(text!==undefined)node.textContent=text;
    if(css)node.className=css;
    return node;
  }

  function reviewControls(){
    const usable=choices.size>=2;
    reviewForm.hidden=!usable;
    beforeSelect.disabled=!usable||!!reviewOperation;
    afterSelect.disabled=beforeSelect.disabled;
    compareButton.disabled=beforeSelect.disabled||beforeSelect.value===afterSelect.value;
    reviewMarkdown.disabled=!!reviewOperation;
    reviewJson.disabled=reviewMarkdown.disabled;
    updateVisibilityControls();
  }

  function setChoices(blocks){
    choices=new Map(blocks.filter(block=>block.output.kind==='text').map(block=>[block.revision,block]));
    const keys=[...choices.keys()];
    const previous=[beforeSelect.value,afterSelect.value];
    for(const [index,select] of [beforeSelect,afterSelect].entries()){
      select.replaceChildren();
      for(const [key,block] of choices){
        const command=block.command.replace(/[\r\n\t]/g,' ');
        const option=element('option',`#${block.sequence} · ${command.slice(0,110)}${command.length>110?'…':''}`);
        option.value=key;
        select.append(option);
      }
      select.value=choices.has(previous[index])?previous[index]:keys[index===0?1:0]??'';
    }
    reviewControls();
  }

  function selection(select){
    const block=choices.get(select.value);
    return block?{sequence:block.sequence,revision:block.revision}:null;
  }

  function refreshFailureControls(){
    for(const card of cards.values()){
      const control=failureControls.get(card);
      if(control)control.button.disabled=!control.current();
    }
  }

  function updateRecordControls(){
    const retired=recordOptions.some(({record,available})=>!available&&selectedRecords.has(record.revision));
    for(const {checkbox} of recordOptions){
      checkbox.disabled=!!recordExport||(!checkbox.checked&&selectedRecords.size===MAX_BLOCKS);
    }
    recordsMarkdown.hidden=recordsJson.hidden=!exportRecords;
    recordsMarkdown.disabled=recordsJson.disabled=!exportRecords||!!recordExport||retired||!selectedRecords.size;
    collapseSelected.disabled=expandSelected.disabled=!!request||!!recordExport||!!bookmarkOperation||retired||!selectedRecords.size||getOwner()!==owner||panel.hidden;
    batchButton.hidden=!batch;
    batchButton.disabled=!canReviewBatch();
    quickReview.hidden=!batch||!selectedRecords.size;
    quickReview.disabled=batchButton.disabled;
    updateVisibilityControls();
    refreshFailureControls();
  }

  function showRecordOptions(blocks){
    recordsPanel.hidden=!blocks.length&&!selectedRecords.size;
    const byRevision=new Set(blocks.map(block=>block.revision));
    const retired=[...selectedRecords.values()].filter(block=>!byRevision.has(block.revision));
    const attachment=owner;
    recordOptions=[...retired,...blocks].map(record=>{
      const available=byRevision.has(record.revision);
      const command=record.command.replace(/[\r\n\t]/g,' ');
      const text=element('bdi',`#${record.sequence} · ${command.slice(0,130)}${command.length>130?'…':''}${available?'':' · no longer retained'}`);
      const checkbox=element('input');
      checkbox.type='checkbox';
      checkbox.checked=selectedRecords.has(record.revision);
      const label=element('label');
      label.append(checkbox,text);
      checkbox.addEventListener('change',()=>{
        if(getOwner()!==attachment||panel.hidden||recordExport)return;
        if(checkbox.checked&&available&&selectedRecords.size<MAX_BLOCKS)selectedRecords.set(record.revision,record);
        else selectedRecords.delete(record.revision);
        checkbox.checked=selectedRecords.has(record.revision);
        batch?.invalidate?.();
        recordsStatus.textContent='';
        if(!available&&!checkbox.checked){
          label.remove();recordOptions=recordOptions.filter(option=>option.checkbox!==checkbox);
          recordsPanel.hidden=recordOptions.length===0;
        }
        updateRecordControls();
      });
      return {record,available,checkbox,label};
    });
    recordsOptions.replaceChildren(...recordOptions.map(option=>option.label));
    updateRecordControls();
  }

  function foldSelected(open){
    if(panel.hidden||controls.hidden||request||recordExport||bookmarkOperation)return;
    try{
      const count=setSelectedOutputOpen(owner,getOwner(),[...selectedRecords.values()],cards,open);
      recordsStatus.textContent=`${open?'Expanded':'Collapsed'} output for ${count} selected ${count===1?'command':'commands'}.`;
    }catch(error){recordsStatus.textContent=String(error?.message??error);}
    updateRecordControls();
  }

  async function saveRecords(format){
    const attachment=getOwner();
    if(!attachment||panel.hidden||recordsMarkdown.disabled)return;
    const selected=[...selectedRecords.values()].map(({sequence,revision})=>({sequence,revision}));
    const operation={};
    recordExport=operation;
    updateRecordControls();
    try{
      const receipt=await exportRecords(attachment,selected,format);
      if(recordExport!==operation||getOwner()!==attachment||panel.hidden)return;
      if(receipt?.count!==selected.length||!bounded(receipt.path,4096)||!receipt.path)throw Error('Invalid command export receipt.');
      recordsStatus.textContent=`Exported ${receipt.count} ${receipt.count===1?'command':'commands'} to ${receipt.path}`;
    }catch(error){
      if(recordExport===operation&&getOwner()===attachment&&!panel.hidden)recordsStatus.textContent=String(error?.message??error);
    }finally{
      if(recordExport===operation){recordExport=null;updateRecordControls();}
    }
  }

  function openFromCommand(action,detail){
    const attachment=getOwner();
    if(!attachment||controls.hidden)return;
    if(action==='search'){commandSearchOpen=true;searchDismissed=false;tools.dataset.search='true';}
    else if(action!=='navigate'){commandSearchOpen=false;delete tools.dataset.search;}
    if(action!=='navigate')tools.open=true;
    manuallyOpen=true;
    setOpen(true);
    pendingCommandAction={action,attachment,detail};
    void refreshList();
  }

  function finishCommandAction(){
    const pending=pendingCommandAction;
    pendingCommandAction=null;
    if(!pending||getOwner()!==pending.attachment||controls.hidden||panel.hidden)return;
    const {action}=pending;
    if(action==='search'&&!searchForm.hidden){
      document.querySelector('#command-block-query').focus();
    }else if(action==='navigate'){
      runNavigation(pending.detail);
    }else if(action==='clear'||action==='undo-clear'){
      const control=action==='clear'?clearBlocks:undoClear;
      if(!control.disabled)return refreshList(action);
      status.textContent=action==='clear'?'There are no completed blocks to clear.':'There is no previous clear to undo.';
    }else if(action==='compare'&&!reviewForm.hidden){
      beforeSelect.focus();
    }else if(action==='collapse'||action==='expand'){
      if(recordsPanel.hidden)return;
      recordsPanel.open=true;
      if(selectedRecords.size)return foldSelected(action==='expand');
      recordsStatus.textContent='Select retained command records before changing output.';
      recordOptions[0]?.checkbox.focus();
    }else if(action==='markdown'||action==='json'){
      if(recordsPanel.hidden)return;
      recordsPanel.open=true;
      if(!recordsMarkdown.disabled)return saveRecords(action);
      recordOptions[0]?.checkbox.focus();
    }
  }

  function closeSearch(){
    commandSearchOpen=false;
    delete tools.dataset.search;
    if(chat){searchDismissed=true;search.setAvailable(false);tools.open=false;}
    else{manuallyOpen=false;setOpen(false);}
    returnToTerminal();
  }

  function toggleSearch(){
    if(commandSearchOpen&&!panel.hidden)closeSearch();
    else openFromCommand('search');
  }

  async function freezeSelection(event){
    event.preventDefault();
    const attachment=getOwner(),before=selection(beforeSelect),after=selection(afterSelect);
    if(!attachment||!before||!after||before.sequence===after.sequence||reviewOperation)return;
    const action={};
    reviewOperation=action;
    reviewControls();
    try{
      const receipt=await compare(attachment,before,after);
      if(getOwner()!==attachment||reviewOperation!==action||panel.hidden)return;
      validateFrozenReview(receipt,attachment);
      frozen=receipt;
      reviewPanel.hidden=false;
      reviewPanel.dataset.reviewId=receipt.reviewId;
      document.querySelector('#command-review-summary').textContent=receipt.summary;
      document.querySelector('#command-review-diff').textContent=receipt.comparison;
      reviewStatus.textContent='';
    }catch(error){
      if(reviewOperation===action&&getOwner()===attachment&&!panel.hidden)reviewStatus.textContent=String(error);
    }finally{
      if(reviewOperation===action){reviewOperation=null;reviewControls();}
    }
  }

  async function saveReview(format,extension){
    const review=frozen;
    if(!review||reviewOperation)return;
    const action={};
    reviewOperation=action;
    reviewControls();
    try{
      const file=await exportReview(review.reviewId,format);
      if(reviewOperation!==action||frozen!==review||panel.hidden)return;
      if(file.filename!==`aether-output-${review.reviewId}.${extension}`||!bounded(file.content,2*1024*1024)){
        throw Error('Invalid output review export.');
      }
      const link=element('a');
      const url=URL.createObjectURL(new Blob([file.content],{type:format==='json'?'application/json':'text/markdown'}));
      link.href=url;
      link.download=file.filename;
      document.body.append(link);
      try{link.click();}finally{link.remove();setTimeout(()=>URL.revokeObjectURL(url),5000);}
      reviewStatus.textContent=`Download requested for ${file.filename}.`;
    }catch(error){
      if(reviewOperation===action&&frozen===review&&!panel.hidden)reviewStatus.textContent=String(error);
    }finally{
      if(reviewOperation===action){reviewOperation=null;reviewControls();}
    }
  }

  function applyBookmarkFilter(){
    bookmarkFilter.setAttribute('aria-pressed',String(bookmarkedOnly));
    let anyVisible=false;
    for(const card of cards.values()){
      card.hidden=bookmarkedOnly&&card.dataset.bookmarked!=='true';
      anyVisible ||= !card.hidden;
    }
    noBookmarks.hidden=!bookmarkedOnly||anyVisible;
    updateNavigationControls();
  }

  function showBookmark(card,bookmarked){
    card.dataset.bookmarked=String(bookmarked);
    const pin=card.querySelector('.command-block-bookmark');
    pin.setAttribute('aria-pressed',String(bookmarked));
    pin.title=bookmarked?'Remove bookmark':'Bookmark command';
    const row=navigationRows.find(item=>sameRecord(item,card.dataset));
    if(row)row.bookmarked=bookmarked;
  }

  async function changeBookmark(card,button,attachment,bookmarked=card.dataset.bookmarked!=='true',fromSearch=false){
    if(!attachment||getOwner()!==attachment||panel.hidden||controls.hidden||request||bookmarkOperation)return false;
    const {sequence,revision}=card.dataset;
    if(cards.get(sequence)!==card)return false;
    const operation={};
    bookmarkOperation=operation;
    refresh.disabled=true;
    if(!fromSearch)search.invalidateForRefresh();
    updateVisibilityControls();
    try{
      await bookmark(attachment,{sequence,revision},bookmarked);
      if(bookmarkOperation!==operation||getOwner()!==attachment)return false;
      showBookmark(card,bookmarked);
      if(bookmarkedOnly&&!bookmarked&&document.activeElement===button)bookmarkFilter.focus();
      applyBookmarkFilter();
      if(!panel.hidden)feedback(bookmarked?'Command bookmarked.':'Bookmark removed.');
      return true;
    }catch(error){
      if(bookmarkOperation===operation&&getOwner()===attachment&&!panel.hidden){
        status.textContent=String(error?.message??error);
      }
      return false;
    }finally{
      if(bookmarkOperation===operation){
        bookmarkOperation=null;
        refresh.disabled=false;
        updateVisibilityControls();
        if(pendingCommandAction)void refreshList();
        else refreshChat();
        if(!fromSearch&&!request)void search.refresh();
      }
    }
  }

  function makeCard(block,attachment,restored){
    const card=element('details',undefined,'command-block');
    card.dataset.sequence=block.sequence;
    card.dataset.revision=block.revision;
    card.dataset.outcome=block.exit===0?'success':block.exit===null?'unknown':'failure';
    card.open=chat;
    const actions=element('div',undefined,'command-block-actions');
    const summary=element('summary');
    const command=element('code',block.command,'command-block-command');
    const outcomeLabel=block.exit===null?'Exit status unavailable':`Exit ${block.exit}`;
    const outcome=element('span',block.exit===null?'—':outcomeLabel,'command-block-outcome');
    outcome.setAttribute('aria-label',outcomeLabel);
    outcome.title=outcomeLabel;
    summary.append(outcome,command);
    summary.addEventListener('click',event=>{
      const row=visibleNavigationRows().find(item=>sameRecord(item,block));
      if(!row)return;
      if(event?.shiftKey&&selectNavigationRange(row)){event.preventDefault();return;}
      if(chat&&event?.ctrlKey&&rememberCommandBlock(row)){
        event.preventDefault();
        const selected=new Set(selectedRecords.keys());
        if(selected.has(row.revision))selected.delete(row.revision);else selected.add(row.revision);
        selectNavigationRecords(navigationRows.filter(item=>selected.has(item.revision)));
        return;
      }
      if(chat&&card.open&&event?.detail===1)event.preventDefault();
      if(chat&&selectedRecords.size)selectNavigationRecords([]);
      rememberCommandBlock(row);
    });
    summary.addEventListener('keydown',event=>{
      if(event.defaultPrevented||event.isComposing||event.keyCode===229||event.ctrlKey||event.altKey||event.metaKey)return;
      if(event.key==='Enter'&&!event.shiftKey&&sameRecord(currentCommandBlock(),block)&&canReviewBatch()){
        event.preventDefault();if(!event.repeat)void reviewCommandBatch();return;
      }
      if(!event.shiftKey&&!chat)return;
      if(event.key==='Escape'&&chat){event.preventDefault();goLive();return;}
      const action=event.key==='ArrowUp'?(chat?'previous':'next'):event.key==='ArrowDown'?(chat?'next':'previous'):null;
      if(!action||!canBrowseBlocks())return;
      if(!sameRecord(currentCommandBlock(),block)&&!rememberCommandBlock(block))return;
      if(runNavigation(action,{extend:event.shiftKey}))event.preventDefault();
    });
    card.append(summary);
    const inspection=element('div',undefined,'command-block-inspection');
    const inspect=element('button','Actions','command-block-inspect');
    inspect.type='button';
    inspect.setAttribute('aria-expanded','false');
    function inspectCard(open){
      if(!canBrowseBlocks()||!rememberCommandBlock(block))return;
      card.open=true;
      inspect.setAttribute('aria-expanded',String(open));
      if(open)actions.scrollIntoView?.({block:'nearest'});
    }
    inspect.addEventListener('click',()=>inspectCard(inspect.getAttribute('aria-expanded')!=='true'));
    summary.addEventListener('contextmenu',event=>{
      if(!chat||!canBrowseBlocks())return;
      event.preventDefault();
      inspectCard(true);
      actions.querySelector('button')?.focus({preventScroll:true});
    });
    const provenance=element('p',`${restored?'Restored · ':''}PTY-reported OSC 133 · ${block.execution_id}`,'command-block-meta');
    inspection.append(provenance);
    if(block.output_source){
      const source=block.output_source;
      const start=source.start_size.join('×');
      const grid=source.resized?`${start} to ${source.end_size.join('×')}`:start;
      const metadata=element('p',`PTY bytes [${source.byte_start}, ${source.byte_end}) · marker events ${source.start_event}–${source.end_event} · grid ${grid}`,
        'command-block-meta command-block-output-source');
      if(source.stream_id)metadata.title=`PTY stream ${source.stream_id}\nExecution ${source.execution_id}`;
      inspection.append(metadata);
    }
    if(block.cwd)inspection.append(element('p',block.cwd,'command-block-meta'));
    if(block.output.kind!=='text'){
      card.append(element('p',block.output.kind==='byte_limit'
        ?'Output exceeds the command block size limit.'
        :'The command output used live terminal screen operations.'));
    }else if(!block.output.text){
      card.append(element('p','No output.','command-block-empty-output'));
    }else{
      const styled=block.output_annotations!==undefined;
      const references=previewOutput?capturedFileReferences(block,restored):[];
      const current=()=>getOwner()===attachment&&!controls.hidden&&!panel.hidden&&
        card.isConnected&&card.open&&!card.hidden&&cards.get(block.sequence)===card&&card.dataset.revision===block.revision;
      const output=styled?annotatedOutput(document,block.output.text,block.output_annotations)
        :references.length?capturedOutput(document,block.output.text,references,current,
          (text,at,source)=>previewOutput(attachment,text,at,source)):element('textarea');
      if(!styled&&!references.length){
        output.value=block.output.text;
        output.readOnly=true;
        output.rows=Math.min(10,block.output.text.replace(/\n$/,'').split('\n').length);
        output.spellcheck=false;
      }
      output.setAttribute('aria-label','Command output');
      const copy=element('button','Copy output','command-block-copy');
      copy.type='button';
      copy.addEventListener('click',async()=>{
        if(!canBrowseBlocks()||getOwner()!==attachment||searchCard(block)!==card||card.hidden)return;
        try{
          if(copyText)await copyText(block.output.text);
          else{
            if(!globalThis.navigator?.clipboard?.writeText)throw new Error('Clipboard unavailable');
            await globalThis.navigator.clipboard.writeText(block.output.text);
          }
          if(getOwner()===attachment&&!panel.hidden)feedback('Output copied.');
        }catch{
          if(getOwner()!==attachment||panel.hidden||!output.isConnected)return;
          output.focus();
          if(styled||references.length){
            const range=document.createRange();
            range.selectNodeContents(output);
            const selection=document.getSelection();
            selection.removeAllRanges();
            selection.addRange(range);
          }else output.select();
          let copied=false;
          // A failed native write must not be reported as an exact clipboard
          // success through WebKit's newline-normalizing fallback.
          if(!copyText)try{copied=!!document.execCommand?.('copy');}catch{/* Selection stays available. */}
          feedback(copied
            ?'Output copied.'
            :'Output selected. Use your system copy shortcut.');
        }
      });
      card.append(output);
      actions.append(copy);
    }
    if(copyText){
      const copy=element('button','Copy command','command-block-copy-command');
      copy.type='button';
      copy.addEventListener('click',async()=>{
        if(!canBrowseBlocks()||getOwner()!==attachment||searchCard(block)!==card||card.hidden)return;
        try{
          await copyText(block.command);
          if(getOwner()===attachment&&!panel.hidden)feedback('Command copied.');
        }catch{
          if(getOwner()===attachment&&!panel.hidden)feedback('Could not copy the command.');
        }
      });
      actions.append(copy);
    }
    if(correct&&!restored&&Number.isInteger(block.exit)&&block.exit!==0&&block.output.kind==='text'){
      const correction=element('button','Suggest correction');
      correction.type='button';correction.className='command-block-correction';
      correction.addEventListener('click',()=>{
        if(getOwner()===attachment&&!panel.hidden)correct(block,attachment);
      });
      actions.append(correction);
    }
    if(askBlock&&!restored&&Number.isInteger(block.exit)&&block.output.kind==='text'){
      const ask=element('button','Ask about command…','command-block-ask');
      ask.type='button';
      ask.title='Review this command in a new API conversation (Ctrl+Shift+Q)';
      ask.addEventListener('click',()=>{
        if(!canBrowseBlocks()||getOwner()!==attachment||searchCard(block)!==card||card.hidden)return;
        if(!canAskBlock()){feedback('Return to the active local shell prompt to review this command.');return;}
        askBlock({owner:{...attachment},selection:{sequence:block.sequence,revision:block.revision}});
      });
      actions.append(ask);
    }
    if(recall&&!restored){
      const insert=element('button','Insert command at shell prompt');
      insert.type='button';insert.className='command-block-recall';
      insert.addEventListener('click',()=>{
        if(getOwner()!==attachment||panel.hidden)return;
        recall(block,attachment,insert,message=>{if(getOwner()===attachment)feedback(message);});
      });
      actions.append(insert);
    }
    if(analyzeFailure&&!restored&&block.provenance==='shell_reported'&&Number.isInteger(block.exit)&&block.exit!==0&&
        block.output.kind==='text'&&block.output.text.trim()){
      const button=element('button','Analyze failure with Eva','command-block-eva-failure');
      button.type='button';
      const current=()=>!controls.hidden&&!panel.hidden&&getOwner()===attachment&&owner===attachment&&
        cards.get(block.sequence)===card&&card.isConnected!==false&&
        card.dataset.sequence===block.sequence&&card.dataset.revision===block.revision;
      const available=()=>current()&&canBrowseBlocks()&&canAnalyzeFailure();
      failureControls.set(card,{button,current:available});
      button.disabled=true;
      button.addEventListener('click',async()=>{
        if(!available())return;
        button.disabled=true;
        try{
          await analyzeFailure({kind:'command_block',owner:{...attachment},
            selection:{sequence:block.sequence,revision:block.revision}},current);
        }catch(error){if(current())status.textContent=String(error?.message??error);}
        finally{refreshFailureControls();}
      });
      actions.append(button);
    }
    const pin=element('button','Bookmark','command-block-bookmark');
    pin.type='button';
    pin.setAttribute('aria-label','Bookmark command');
    pin.addEventListener('click',()=>void changeBookmark(card,pin,attachment));
    inspection.append(actions);
    card.append(inspection,inspect,pin);
    return card;
  }

  async function refreshList(action=null){
    const attachment=getOwner();
    if(!attachment||panel.hidden||request||bookmarkOperation)return;
    if(action&&(action==='clear'?clearBlocks.disabled:undoClear.disabled))return;
    const previousDesired=desiredSequence;
    const reading={};
    request=reading;
    refresh.disabled=true;
    let loaded=false;
    updateRecordControls();
    search.invalidateForRefresh();
    try{
      const snapshot=await (action?changeVisibility(attachment,action):read(attachment));
      if(request!==reading||getOwner()!==attachment)return;
      validateCommandBlockSnapshot(snapshot,attachment);
      const revision=snapshot.visibility_revision;
      if(visibility&&(!decimal(revision)||BigInt(revision)<BigInt(visibility.revision))){
        throw Error('A newer command block view is already displayed.');
      }
      const changed=visibility&&revision!==visibility.revision;
      visibility=revision===undefined?null:{revision,enabled:snapshot.enabled,canUndo:snapshot.can_undo_clear};
      if(changed){
        resetRecordActions();
        positions.delete(attachment.session);
        bookmarkedOnly=false;
      }
      setChoices(snapshot.blocks);
      showRecordOptions(snapshot.blocks);
      search.setAvailable(snapshot.enabled&&!!find&&!searchDismissed);
      const retained=new Map(snapshot.blocks.map(block=>[block.sequence,block.revision]));
      const bookmarked=new Set(snapshot.bookmarked);
      const restored=new Set(snapshot.restored);
      navigationRows=[...snapshot.blocks].reverse().map(record=>({record,sequence:record.sequence,revision:record.revision,
        bookmarked:bookmarked.has(record.sequence),failed:Number.isInteger(record.exit)&&record.exit!==0&&record.exit!==130}));
      const saved=navigationAnchors.get(attachment.session);
      if(saved&&retained.get(saved.sequence)!==saved.revision)navigationAnchors.delete(attachment.session);
      if(rangeStart&&retained.get(rangeStart.sequence)!==rangeStart.revision)rangeStart=null;
      let anchor,anchorTop;
      const initial=chat&&!cards.size;
      const follow=chat&&(initial||atBottom());
      if(chat&&!follow&&displayedSequence&&!bookmarkedOnly&&!action){
        unread+=snapshot.blocks.filter(block=>BigInt(block.sequence)>BigInt(displayedSequence)).length;
      }
      if(chat&&!follow){
        const top=list.getBoundingClientRect().top;
        anchor=[...list.children].find(card=>!card.hidden&&retained.get(card.dataset.sequence)===card.dataset.revision&&
          card.getBoundingClientRect().bottom>top);
        anchorTop=anchor?.getBoundingClientRect().top;
      }
      for(const [sequence,card] of cards){
        if(retained.get(sequence)!==card.dataset.revision){card.remove();cards.delete(sequence);}
      }
      let following=null;
      for(const block of chat?snapshot.blocks:[...snapshot.blocks].reverse()){
        let card=cards.get(block.sequence);
        if(!card){
          card=makeCard(block,attachment,restored.has(block.sequence));
          cards.set(block.sequence,card);list.insertBefore(card,following);
        }
        showBookmark(card,bookmarked.has(block.sequence));
        following=card;
      }
      bookmarkFilter.hidden=!snapshot.enabled;
      applyBookmarkFilter();
      if(initial)restorePosition();
      else if(follow)list.scrollTop=list.scrollHeight;
      else if(anchor&&!anchor.hidden)list.scrollTop+=anchor.getBoundingClientRect().top-anchorTop;
      displayedSequence=snapshot.blocks[0]?.sequence??null;
      status.textContent=changed&&action
        ?action==='clear'?'Completed blocks cleared.':'Restored cleared completed blocks.'
        :!snapshot.enabled
        ?'Command blocks are available for local sessions opened with jsh.'
        :snapshot.blocks.length
          ?'Showing completed commands for this pane.'
          :'Waiting for a completed command reported by this local jsh.';
      if(action)attemptedSequence=previousDesired;
      loaded=true;
    }catch(error){
      if(request===reading&&getOwner()===attachment){
        navigationRows=[];
        status.textContent=String(error?.message??error);
      }
    }finally{
      if(request===reading){
        request=null;
        refresh.disabled=false;
        updateRecordControls();
        if(loaded){
          void search.refresh();
          finishCommandAction();
        }else{
          search.suspend();
          pendingCommandAction=null;
        }
        refreshChat();
      }
    }
  }

  toggle.addEventListener('click',()=>{
    if(!getOwner()||chat)return;
    manuallyOpen=panel.hidden;
    setOpen(manuallyOpen);
    if(!panel.hidden)void refreshList();
  });
  refresh.addEventListener('click',()=>refreshList());
  clearBlocks.addEventListener('click',()=>refreshList('clear'));
  undoClear.addEventListener('click',()=>refreshList('undo-clear'));
  bookmarkFilter.addEventListener('click',()=>{bookmarkedOnly=!bookmarkedOnly;applyBookmarkFilter();});
  for(const [action,control] of Object.entries(navigationButtons)){
    control.addEventListener('click',()=>{if(!control.disabled)runNavigation(action);});
  }
  reviewForm.addEventListener('submit',freezeSelection);
  beforeSelect.addEventListener('change',reviewControls);
  afterSelect.addEventListener('change',reviewControls);
  reviewMarkdown.addEventListener('click',()=>void saveReview('markdown','md'));
  reviewJson.addEventListener('click',()=>void saveReview('json','json'));
  recordsMarkdown.addEventListener('click',()=>void saveRecords('markdown'));
  recordsJson.addEventListener('click',()=>void saveRecords('json'));
  collapseSelected.addEventListener('click',()=>foldSelected(false));
  expandSelected.addEventListener('click',()=>foldSelected(true));
  batchButton.addEventListener('click',()=>reviewCommandBatch());
  quickReview.addEventListener('click',()=>reviewCommandBatch());
  quickUndo.addEventListener('click',()=>{
    if(quickUndo.disabled)return;
    if(document.activeElement===quickUndo)returnToTerminal();
    void refreshList('undo-clear');
  });
  document.querySelector('#command-block-return').addEventListener('click',goLive);
  list.addEventListener('scroll',showLiveState,{passive:true});
  live.addEventListener('click',goLive);
  older.addEventListener('click',()=>navigateCommandBlocks('previous'));
  newer.addEventListener('click',()=>navigateCommandBlocks('next'));
  findButton.addEventListener('click',toggleSearch);
  options.addEventListener('click',()=>{
    tools.open=!!tools.dataset.search||!tools.open;
    delete tools.dataset.search;
    commandSearchOpen=false;
  });
  tools.addEventListener('toggle',()=>{
    options.setAttribute('aria-expanded',String(tools.open));
    if(!tools.open){commandSearchOpen=false;delete tools.dataset.search;}
  });
  return {updateOwner,setChatPresentation,openFromCommand,toggleSearch,navigateCommandBlocks,rememberPosition,restorePosition,
    canClear,askClear,canCopyOutput:()=>!!outputTarget(),copyOutput:()=>outputTarget()?.click(),
    canReviewBatch,reviewCommandBatch,refreshFailureControls,pageTranscript,
    canAct:action=>!!commandAction(action),act:action=>commandAction(action)?.(),
    hasCurrentCommandBlock:()=>canBrowseBlocks()&&!!currentCommandBlock(),
    searchOwnsBookmark:target=>search.ownsBookmarkShortcut(target),
  };
}
