import {MAX_COMMAND_BYTES,MAX_OUTPUT_BYTES} from './command-block-limits.js';
import {commandOutcome,commandExitLabel,commandFailed} from './command-outcome.js';
import {comparisonTarget,comparisonDetails,installComparisonNavigation} from './command-comparison.js';
import {installBlockSearch,openBlockHit} from './command-block-search.js';
import {installCommandBlockBatchReview,validBatchText} from './command-block-batch-review.js';
import {installCommandTimeline} from './command-timeline.js';
import {installCommandRegions} from './command-regions.js';
import {installOutputFilter} from './command-output-filter.js';
import {installRecordFilter} from './command-record-filter.js';
import {outputPosition,restoreOutputPosition} from './command-output-lines.js';
import {watchOutputResize} from './command-output-resize.js';
import {commandDuration,blockNavTarget,commandBlockRange,MAX_COMMAND_BLOCKS as MAX_BLOCKS} from './command-block-navigation.js';
import {annotatedOutput,decodeOutputAnnotations} from './command-output-annotations.js';
import {completedReferenceRanges} from './file-preview.js';
import {MAX_LOCAL_SHELLS} from './local-layout.js';
import {holdReviewKey} from './shortcut-settings.js';

export {commandDuration};

const filterLabels={failed:'Failed',slow:'Slow',bookmarked:'Bookmarked'};
const emptyLabels={failed:'No failed commands in this pane.',slow:'No commands with an observed duration of at least one second.',bookmarked:'No bookmarked commands in this session.'};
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

// A response may reuse only revisions offered in this request, newest first.
// The server still supplies the entire set of bookmarks, durations, recovery
// flags and visibility revision. Missing entries are evicted, never unioned.
export function materializeCommandWindow(reply,owner,previous=[]){
  if(reply?.reused===undefined){validateCommandBlockSnapshot(reply,owner);return reply;}
  const {reused,blocks:changed,...metadata}=reply;
  const invalid=()=>{throw Error('Invalid retained command window.');};
  if(!Array.isArray(reused)||!Array.isArray(changed)||reused.length>previous.length||
      changed.length+reused.length>MAX_BLOCKS)invalid();
  const known=new Map(previous.map(record=>[record.sequence,record]));
  const blocks=[];
  let next=0;
  for(const sequence of reused){
    const record=known.get(sequence);
    if(!record||!decimal(sequence))invalid();
    while(next<changed.length){
      if(!decimal(changed[next]?.sequence))invalid();
      if(BigInt(changed[next].sequence)<=BigInt(sequence))break;
      blocks.push(changed[next++]);
    }
    blocks.push(record);
    known.delete(sequence);
  }
  blocks.push(...changed.slice(next));
  const snapshot={...metadata,blocks};
  validateCommandBlockSnapshot(snapshot,owner);
  return snapshot;
}

export function validateCommandBlockSnapshot(snapshot,owner){
  const identity=snapshot?.owner;
  if(!sameOwner(identity,owner)||snapshot.reused!==undefined||typeof snapshot.enabled!=='boolean'||
      !Array.isArray(snapshot.blocks)||snapshot.blocks.length>MAX_BLOCKS||
      !Array.isArray(snapshot.bookmarked)||snapshot.bookmarked.length>snapshot.blocks.length||
      (!snapshot.enabled&&snapshot.blocks.length)){
    throw new Error('Invalid command block snapshot.');
  }
  let previous=null;
  for(const block of snapshot.blocks){
    const output=block?.output;
    if(!decimal(block?.sequence)||block.sequence.startsWith('0')||BigInt(block.sequence)>0xffffffffffffffffn||
        (previous!==null&&BigInt(block.sequence)>=previous)||
        !sha256(block.revision)||block.provenance!=='shell_reported'||!bounded(block.execution_id,1024)||!block.execution_id||
        !bounded(block.command,MAX_COMMAND_BYTES)||!block.command.trim()||
        (block.cwd!==null&&!bounded(block.cwd,4096))||
        (block.shell_session!==null&&!bounded(block.shell_session,128))||
        (block.shell_sequence!==null&&!decimal(block.shell_sequence))||
        (block.exit!==null&&(!Number.isInteger(block.exit)||block.exit< -2147483648||block.exit>2147483647))||
        (block.output_source!==undefined&&!validOutputSource(block.output_source))||
        !['text','screen_operation','byte_limit'].includes(output?.kind)||
        (output.truncated!==undefined&&(typeof output.truncated!=='boolean'||output.kind!=='text'))||
        (output.kind==='text'&&(!bounded(output.text,MAX_OUTPUT_BYTES)||/[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(output.text)))){
      throw new Error('Invalid command block record.');
    }
    if(block.output_annotations!==undefined){
      if(output.kind!=='text'||output.truncated)throw new Error('Invalid command output annotations.');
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
  const durations=snapshot.durations_ms;
  if(durations!==undefined&&(!durations||typeof durations!=='object'||Array.isArray(durations)||
      Object.entries(durations).some(([sequence,ms])=>!commandDuration(ms)||restored.includes(sequence)||
        !snapshot.blocks.some(block=>block.sequence===sequence)))){
    throw new Error('Invalid command durations.');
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
  if(restored||block.output?.truncated||block.provenance!=='shell_reported'||block.output?.kind!=='text'||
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
    span.className='command-block-file-ref';
    span.title='Ctrl+Click to preview local file';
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
  const ctrlClick=event=>event.isTrusted&&!event.defaultPrevented&&event.button===0&&
    event.ctrlKey&&!event.altKey&&!event.shiftKey&&!event.metaKey&&!event.getModifierState?.('AltGraph');
  const moved=event=>Math.abs(event.clientX-pressed.x)>3||Math.abs(event.clientY-pressed.y)>3;
  output.addEventListener('pointerdown',event=>{
    pressed=released=null;
    if(ctrlClick(event)&&event.isPrimary&&event.pointerType==='mouse'&&hits.has(event.target)&&source.current()){
      pressed={node:event.target,id:event.pointerId,x:event.clientX,y:event.clientY};
    }
  });
  output.addEventListener('pointermove',event=>{if(pressed&&moved(event))pressed=null;});
  output.addEventListener('pointerleave',()=>{pressed=released=null;});
  output.addEventListener('pointercancel',()=>{pressed=released=null;});
  output.addEventListener('pointerup',event=>{
    released=pressed&&ctrlClick(event)&&event.pointerId===pressed.id&&event.target===pressed.node&&!moved(event)
      ? pressed.node : null;
    pressed=null;
  });
  output.addEventListener('click',event=>{
    const selected=released;
    released=null;
    if(!ctrlClick(event)||event.detail!==1||event.target!==selected||!source.current()||document.getSelection()?.isCollapsed===false)return;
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

// Cards are in transcript order. Reuse the current reading card while its
// measured output still contains the viewport edge, then binary-search the
// retained cards when crossing a boundary. Save the first card even if its
// heading is visible and the toolbar needs no reading context.
export function readingCommandAtViewport(rows, cardFor, top, previous=null, edge=null) {
  const contains = row => {
    const card=cardFor(row);
    if(!card||card.hidden)return false;
    const bounds=card.getBoundingClientRect?.();
    if(!(bounds?.bottom>top+1))return false;
    if(edge)Object.assign(edge,{sequence:row.sequence,revision:row.revision,offset:bounds.top-top});
    const heading=card.open&&card.querySelector('summary')?.getBoundingClientRect?.();
    return heading?.height&&heading.bottom<=top+1;
  };
  if(previous&&rows.includes(previous)&&contains(previous))return previous;
  const placed=rows.filter(row=>{
    const card=cardFor(row);
    return card&&!card.hidden;
  });
  let low=0,high=placed.length;
  while(low<high){
    const middle=(low+high)>>>1;
    const bottom=cardFor(placed[middle]).getBoundingClientRect?.().bottom;
    if(bottom>top+1)high=middle;else low=middle+1;
  }
  const candidate=placed[low];
  return candidate&&contains(candidate)?candidate:null;
}

export function installCommandBlocks(document,{getOwner,read,reviewGit,changeVisibility,bookmark,find,filterOutput,compare,exportReview,exportRecords,recall,holdKey,correct,returnToTerminal,copyText,grid,previewOutput,prepareBatch,insertBatch,reviewRerun,canRerun=()=>true,typeAtPrompt,analyzeFailure,canAnalyzeFailure=()=>true,askBlock,canAskBlock=()=>true,announce}){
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
  const blockBar=document.querySelector('#block-bar');
  const count=document.querySelector('#block-count'),empty=document.querySelector('#block-empty');
  const readingContext=document.querySelector('#block-reading-context');
  let readingRecord=null,resizePosition=null;
  const live=document.querySelector('#block-live'),options=document.querySelector('#block-options');
  const older=document.querySelector('#block-older'),newer=document.querySelector('#block-newer');
  const jumpFailed=document.querySelector('#block-jump-failed'),failedCountNode=document.querySelector('#block-failed-count');
  const jumpBookmark=document.querySelector('#block-jump-bookmark'),bookmarkCountNode=document.querySelector('#block-bookmark-count');
  const findButton=document.querySelector('#block-find');
  const quickReview=document.querySelector('#block-review'),quickUndo=document.querySelector('#block-undo');
  const removeSelected=document.querySelector('#block-remove');
  const clearSelectionButton=document.querySelector('#block-clear-selection');
  const quickCompare=document.querySelector('#block-compare'),quickCopy=document.querySelector('#block-copy-command');
  const clearDialog=document.querySelector('#block-clear-review');
  const bookmarkFilter=document.querySelector('#command-block-bookmarked');
  const filterControl=document.querySelector('#block-filter');
  const noBookmarks=document.querySelector('#command-block-no-bookmarks');
  const reviewForm=document.querySelector('#command-review-form');
  const beforeSelect=document.querySelector('#command-review-before');
  const afterSelect=document.querySelector('#command-review-after');
  const compareButton=document.querySelector('#command-review-compare');
  const reviewPanel=document.querySelector('#command-review');
  const comparisonNavigation=installComparisonNavigation(document);
  const reviewDiff=document.querySelector('#command-review-diff'),reviewCopy=document.querySelector('#command-review-copy');
  const reviewDetails=document.querySelector('#command-review-details'),reviewReport=document.querySelector('#command-review-report');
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
  const renderPlainOutput=new WeakMap();
  const searchCard=record=>{
    const card=cards.get(record.sequence);
    return card?.dataset.revision===record.revision?card:null;
  };
  const lines=filterOutput&&installOutputFilter(document,{
    panel,getOwner,cardFor:searchCard,scan:filterOutput,copy:copyText,returnToTerminal,
  });
  const search=installBlockSearch(document,{
    getOwner:()=>controls.hidden||panel.hidden?null:getOwner(),
    scan:find,
    copyText,
    recordFor:record=>navigationRows.find(row=>sameRecord(row,record))?.record,
    cardFor:record=>{
      lines?.close();
      const card=searchCard(record);
      if(card?.hidden)setFilter('all');
      return card;
    },
    onRefresh:()=>refreshList(),
    onClose:closeSearch,
    onSelection:record=>rememberCommandBlock(record,{searchHit:true}),
    onBookmark:async(record,bookmarked)=>{
      const card=searchCard(record);
      if(!card||!await changeBookmark(card,null,getOwner(),bookmarked,true)){
        throw Error('The command bookmark could not be updated. Refresh the blocks and try again.');
      }
    },
  });
  let owner=null,request=null;
  let filter='all',bookmarkOperation=null,unified=false;
  const sessionFilters=new Map();
  let chat=false,chatVisible=false,manuallyOpen=false,commandSearchOpen=false,searchDismissed=false;
  let desiredSequence=null,displayedSequence,attemptedSequence;
  let choices=new Map(),frozen=null,reviewOperation=null;
  let recordExport=null,recordOptions=[],pendingCommandAction=null;
  const recordFilter=installRecordFilter(document,()=>recordOptions,{
    canChange:canBrowseBlocks,change:changeRecordSelection,
  });
  let visibility=null;
  let navigationRows=[],rangeStart=null;
  const navigationAnchors=new Map();
  const selectedRecords=new Map();
  const timeline=installCommandTimeline(document,{choose:chooseTimelineRecord,review:reviewCommandBatch,goLive});
  const regions=installCommandRegions(document,{
    list,grid,copyText,feedback,getOwner,
    available:()=>chat&&chatVisible&&!lines?.isOpen()&&canBrowseBlocks(),
    lookup:card=>navigationRows.find(row=>searchCard(row)===card)?.record,
    read:async attachment=>{
      const snapshot=await read(attachment);
      validateCommandBlockSnapshot(snapshot,attachment);
      return snapshot.blocks;
    },
  });
  let copyingCommands=null;
  let batchPreparation=null;
  const batch=prepareBatch&&insertBatch&&installCommandBlockBatchReview(document,{
    getOwner:()=>controls.hidden||panel.hidden?null:getOwner(),
    isCurrent:batchIsCurrent,
    verifyCopy:verifyBatchCopy,
    copyText,
    insert:insertBatch,holdKey,
    onInserted:mode=>{
      status.textContent=mode==='first'?'First command inserted. Edit it at the shell prompt.':'Commands inserted. Edit them at the shell prompt.';
      returnToTerminal();
    },
  });

  const sameRecord=(left,right)=>!!left&&!!right&&left.sequence===right.sequence&&left.revision===right.revision;
  const visibleNavigationRows=()=>filter==='all'?navigationRows:navigationRows.filter(row=>row[filter]);
  function currentCommandBlock(){
    const remembered=navigationAnchors.get(owner?.session);
    return visibleNavigationRows().find(row=>sameRecord(row,remembered))??null;
  }

  function batchRecords(currentOnly=false){
    const current=currentCommandBlock();
    const records=!currentOnly&&selectedRecords.size?[...selectedRecords.values()]:current?[current.record]:[];
    if(!records.length||records.some(record=>!searchCard(record)||searchCard(record).hidden))return [];
    return records.sort((left,right)=>BigInt(left.sequence)<BigInt(right.sequence)?-1:1);
  }

  function batchIsCurrent(records,attachment,currentOnly=false){
    if(!attachment||owner!==attachment||getOwner()!==attachment||controls.hidden||panel.hidden||request)return false;
    const chosen=batchRecords(currentOnly);
    return chosen.length===records.length&&chosen.every((record,index)=>sameRecord(record,records[index]));
  }

  async function verifyBatchCopy(view){
    const {owner:attachment,records,text}=view;
    const snapshot=await read(attachment);
    if(!batchIsCurrent(records,attachment,view.currentOnly))return false;
    validateCommandBlockSnapshot(snapshot,attachment);
    const matches=records.map(record=>snapshot.blocks.find(block=>sameRecord(block,record)));
    return matches.every(Boolean)&&matches.map(block=>block.command).join('\n')===text;
  }

  let rerunOperation=null;
  function rerunTarget(){
    if(!reviewRerun||rerunOperation||!canBrowseBlocks()||!canRerun())return;
    const records=batchRecords();
    if(records.length===1&&searchCard(records[0])?.querySelector('.command-block-rerun'))return records[0];
  }
  async function reviewSelectedRerun(record=rerunTarget()){
    if(!record||!sameRecord(record,rerunTarget()))return;
    const operation=rerunOperation={},attachment=owner;
    const button=searchCard(record).querySelector('.command-block-rerun');
    button.disabled=true;
    const current=()=>rerunOperation===operation&&attachment===getOwner()&&owner===attachment&&!panel.hidden;
    try{
      const submitted=await reviewRerun(attachment,{sequence:record.sequence,revision:record.revision});
      if(!current())return;
      if(submitted===true){
        goLive();
        feedback('Submitted command #'+record.sequence+' once.');
      }else if(submitted===false)feedback('Cancelled. Nothing was submitted.');
      else feedback('Could not verify the submission. Check the terminal before retrying.');
    }catch(error){
      if(current())feedback(String(error?.message??error));
    }finally{
      button.disabled=false;
      if(rerunOperation===operation)rerunOperation=null;
    }
  }

  function canCopyCommands(currentOnly=false){
    return !!copyText&&!copyingCommands&&canBrowseBlocks()&&batchRecords(currentOnly).length>0;
  }
  async function copyCommands(currentOnly=false){
    if(!canCopyCommands(currentOnly))return;
    const records=batchRecords(currentOnly),attachment=owner,text=records.map(record=>record.command).join('\n');
    if(!validBatchText(text)){feedback('Select fewer commands to fit the clipboard limit.');return;}
    const operation=copyingCommands={};
    updateNavigationControls();
    try{
      const verified=await verifyBatchCopy({owner:attachment,records,text,currentOnly});
      if(copyingCommands!==operation||getOwner()!==attachment||panel.hidden||controls.hidden)return;
      if(!verified||!batchIsCurrent(records,attachment,currentOnly)){feedback('The command selection changed. Select it again.');return;}
      await copyText(text);
      if(copyingCommands===operation&&getOwner()===attachment)feedback(records.length===1?'Command copied.':records.length+' commands copied.');
    }catch{
      if(copyingCommands===operation&&getOwner()===attachment)feedback('Could not verify or copy the selected commands.');
    }finally{
      if(copyingCommands===operation){copyingCommands=null;updateNavigationControls();}
    }
  }

  function resolveComparison(){
    const current=currentCommandBlock();
    const selected=selectedRecords.size?[...selectedRecords.values()]:current?[current.record]:[];
    return comparisonTarget(navigationRows,selected,record=>searchCard(record)?.hidden===false);
  }

  function sameComparison(target,attachment){
    if(!canBrowseBlocks()||owner!==attachment)return false;
    const next=resolveComparison();
    return next.previous===target.previous&&next.records?.every((record,i)=>sameRecord(record,target.records[i]));
  }

  function mayFocusAfterRead(focus,disabledByAction=false){
    // Refreshing the list can remove a focused card and leave focus on the
    // body. Moving to another control, e.g. Find, abandons the pending jump.
    const active=document.activeElement;
    return document.hasFocus?.()!==false&&
      (active===focus||active===document.body&&(disabledByAction||focus?.isConnected===false));
  }

  async function comparePair(activate=true){
    if(!compare||!canBrowseBlocks()||reviewOperation)return;
    const target=resolveComparison();
    if(!target.records){feedback(target.reason);return;}
    const [before,after]=target.records;
    if(activate){
      commandSearchOpen=false;delete tools.dataset.search;
      tools.open=true;
    }
    beforeSelect.value=before.revision;afterSelect.value=after.revision;
    reviewControls();
    // WebKit can blur the disabled Compare button to the body a frame
    // later. The button is already enabled again when the promise resolves.
    const pending=freezeSelection(null,target),focus=document.activeElement;
    const disabledByAction=focus===quickCompare&&quickCompare.disabled;
    const review=await pending;
    if(review&&review===frozen&&tools.open&&activate&&mayFocusAfterRead(focus,disabledByAction)){
      tools.dataset.comparison='true';
      tools.scrollTop=0;reviewDiff.focus({preventScroll:true});
    }
  }

  function canReviewBatch(){
    return !!batch&&canBrowseBlocks()&&!batchPreparation&&batchRecords().length>0;
  }

  async function reviewCommandBatch(){
    if(!canReviewBatch())return;
    const attachment=owner,chosen=batchRecords(),selectedCount=selectedRecords.size;
    const records=chosen.map(({sequence,revision})=>({sequence,revision}));
    const commands=chosen.map(record=>record.command);
    const operation={};
    batchPreparation=operation;
    updateRecordControls();
    const focus=document.activeElement;
    const disabledByAction=(focus===quickReview||focus===batchButton)&&focus.disabled;
    try{
      const review=await prepareBatch(attachment,records);
      // Escape can clear an explicit selection but leave the same card current.
      if(batchPreparation!==operation||selectedCount!==selectedRecords.size||!batchIsCurrent(records,attachment))return;
      if(document.querySelector('dialog:modal')?.open||!mayFocusAfterRead(focus,disabledByAction))return;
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

  function canBrowseBlocks(allowRead=false){
    return !!owner&&getOwner()===owner&&!controls.hidden&&!panel.hidden&&
      (!request||allowRead&&request.readOnly)&&!bookmarkOperation&&!recordExport;
  }

  function filterTarget(){
    if(!lines||!canBrowseBlocks())return;
    const records=batchRecords();
    if(records.length===1)return records[0].output.text?records[0]:null;
    if(selectedRecords.size)return;
    return visibleNavigationRows().findLast(row=>row.record.output.text)?.record;
  }
  function showOutputFilter(record){
    const card=record&&searchCard(record);
    if(!card||card.hidden||!record.output.text||!rememberCommandBlock(record))return;
    regions.invalidate();
    if(commandSearchOpen){search.suspend();commandSearchOpen=false;delete tools.dataset.search;}
    if(chat)tools.open=false;
    lines.open(record,card);
  }
  function toggleOutputFilter(){
    if(lines?.isOpen())lines.close(true);
    else showOutputFilter(filterTarget());
  }

  let unread=0,readingLatest=false;
  let clearIntent=null;
  function canClear(){return canBrowseBlocks()&&!clearBlocks.disabled&&!clearDialog.open;}
  function canRemove(){return canClear()&&(!chat||chatVisible)&&!!batchRecords().length;}
  function askClear(selected=false){
    if(selected?!canRemove():!canClear())return;
    const records=selected?batchRecords():null;
    clearIntent={owner,rows:navigationRows,records};
    document.querySelector('#block-clear-title').textContent=selected?'Remove selected commands?':'Clear completed commands?';
    document.querySelector('#block-clear-confirm').textContent=selected?'Remove selected':'Clear completed commands';
    const preview=document.querySelector('#block-clear-preview');
    preview.hidden=!selected;
    preview.textContent=records?.map(record=>'#'+record.sequence+'  '+record.command).join('\n')??'';
    const n=records?.length??cards.size;
    document.querySelector('#block-clear-count').textContent='This removes '+(selected?'':'all ')+n+
      (n===1?' command':' commands')+' from this pane'+(selected?'.':', including any hidden by filters.');
    clearDialog.showModal();
  }
  clearDialog.addEventListener('keydown',event=>holdReviewKey(event,holdKey));
  document.querySelector('#block-clear-cancel').addEventListener('click',()=>clearDialog.close());
  document.querySelector('#block-clear-confirm').addEventListener('click',()=>{
    const intent=clearIntent;
    if(!intent||!clearDialog.open)return;
    clearDialog.close();
    if(!canClear()||owner!==intent.owner||intent.rows!==navigationRows)return;
    if(!intent.records)void refreshList('clear');
    else if(canRemove()&&batchIsCurrent(intent.records,intent.owner)){
      returnToTerminal();
      void refreshList('remove',intent.records.map(({sequence,revision})=>({sequence,revision})));
    }
  });
  clearDialog.addEventListener('close',()=>{
    if(!clearDialog.open){clearIntent=null;document.querySelector('#block-clear-preview').textContent='';}
  });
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
    if(action!=='ask'&&!commandFailed(target.exit))return;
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
      if(event.key==='Home'){releaseNavigation();list.scrollTop=0;}
      else if(event.key==='End')goLive();
      else if(event.key==='ArrowUp')return runNavigation('previous');
      else if(event.key==='ArrowDown'&&currentCommandBlock())return runNavigation('next');
      else return false;
    }else{
      if(!['PageUp','PageDown'].includes(event.key)||!list.clientHeight||list.scrollHeight<=list.clientHeight)return false;
      const step=Math.max(1,list.clientHeight-32);
      releaseNavigation();
      list.scrollTop+=event.key==='PageUp'?-step:step;
    }
    showLiveState();
    return true;
  }
  // A fresh command typed at the live prompt should not disappear behind
  // an old unread marker. Keep deliberate filters and open reviews intact.
  function followOnSubmit(){
    if(!chat||!chatVisible||!owner||filter!=='all'||controls.hidden||panel.hidden||
        tools.open||lines?.isOpen()||clearDialog.open)return;
    if(!atBottom()||currentCommandBlock()||selectedRecords.size||unread)resumeLive(false);
  }
  const positions=new Map();
  const positionKey=({session,epoch})=>JSON.stringify([session,epoch]);
  function forget(attachment){
    search.forget(attachment);
    if(!attachment)return;
    positions.delete(positionKey(attachment));
    if(owner?.session!==attachment.session||owner?.epoch===attachment.epoch){
      navigationAnchors.delete(attachment.session);
      sessionFilters.delete(attachment.session);
    }
  }
  const cardOutput=card=>card.querySelector('textarea')??card.querySelector('.command-block-annotated-output');
  function activeOutput(card){
    if(!chat||unified||!chatVisible||controls.hidden||panel.hidden||owner!==getOwner())return;
    if(!card?.open||card.hidden||card.dataset.filtering)return;
    const field=cardOutput(card);
    if(field?.clientHeight&&!field.dataset.searchHit)return field;
  }
  const outputResize=watchOutputResize(document,list,record=>activeOutput(searchCard(record)));
  const latestOutput=()=>filter==='all'?activeOutput(cards.get(displayedSequence)):null;
  function readingOutput(field){
    if(!field||field.scrollHeight-field.clientHeight-field.scrollTop<2)return false;
    // Only a short overflow could be the extra empty row after a final LF.
    // Avoid reading a long textarea value on every scroll event.
    return field.scrollHeight>2*field.clientHeight||outputEnd(field)>0;
  }
  const atBottom=()=>!list.clientHeight||list.scrollHeight-list.clientHeight-list.scrollTop<4;
  const followsLive=()=>atBottom()&&!(unified&&(currentCommandBlock()||selectedRecords.size));
  function releaseNavigation(){
    if(resizePosition&&resized(resizePosition))resizePosition=null;
    if(!unified||!owner||!navigationAnchors.delete(owner.session))return;
    if(!selectedRecords.size)rangeStart=null;
    updateRecordControls();
  }
  // Use only the freshly measured, revision-bound card headings. After a
  // reflow or eviction a numeric sequence is not a scroll position.
  function viewportTarget(rows,direction){
    if(atBottom())return direction<0?rows.at(-1):null;
    const top=list.getBoundingClientRect().top;
    const placed=rows.map(row=>{
      const card=searchCard(row);
      const heading=card&&!card.hidden&&card.querySelector('summary')?.getBoundingClientRect?.();
      return heading?.height?{row,y:heading.top}:null;
    }).filter(Boolean);
    if(direction<0)return (placed.findLast(item=>item.y<top-1)??placed[0])?.row;
    return placed.find(item=>item.y>top+1)?.row;
  }
  // Remember nested scroll positions separately from the outer card. Even
  // at the live end of the list a reader can be halfway through an output.
  // Keep layout metrics and record identities, never nodes or captured text.
  function rememberPosition(){
    if(!chat||!owner||!list.clientHeight||!cards.size)return;
    const key=positionKey(owner),outputs=new Map();
    const top=list.getBoundingClientRect().top,bottom=top+list.clientHeight;
    let anchor=!followsLive()&&[...list.children].find(card=>!card.hidden&&card.getBoundingClientRect().bottom>top);
    let output;
    if(!unified)for(const card of list.children){
      if(card.hidden||!card.open||card.dataset.filtering)continue;
      const field=cardOutput(card);
      if(!field?.clientHeight||!readingOutput(field))continue;
      if(!output){
        const bounds=field.getBoundingClientRect();
        if(bounds.bottom>top&&bounds.top<bottom){
          anchor=card;output=field;
        }
      }
      outputs.set(card.dataset.sequence,{revision:card.dataset.revision,...outputPosition(document,field,field===output)});
    }
    positions.delete(key);
    // A filtered Unified list also needs a marker for its live tail.
    // Only restore it when resuming the same filter in the same shell.
    if(!anchor&&!outputs.size&&!(unified&&filter!=='all'&&visibleNavigationRows().length))return;
    const saved={outputs,filter,unified};
    if(anchor)Object.assign(saved,{sequence:anchor.dataset.sequence,revision:anchor.dataset.revision,
      offset:(output??anchor).getBoundingClientRect().top-top,output:!!output,latest:displayedSequence,unread});
    positions.set(key,saved);
    if(positions.size>MAX_LOCAL_SHELLS)positions.delete(positions.keys().next().value);
  }
  function restorePosition(){
    resizePosition=null;
    if(!chat||!owner||!list.clientHeight||!cards.size)return;
    const parked=positions.get(positionKey(owner));
    const saved=parked?.filter===filter?parked:null;
    if(filter!=='all'&&!saved?.output&&!(unified&&saved?.unified))return;
    const card=saved?.sequence&&searchCard(saved);
    if(card&&!card.hidden){
      const target=saved.output&&!unified?cardOutput(card)??card:card;
      list.scrollTop+=target.getBoundingClientRect().top-list.getBoundingClientRect().top-saved.offset;
      if(filter==='all')unread=saved.unread+(saved.latest?navigationRows.filter(row=>BigInt(row.sequence)>BigInt(saved.latest)).length:0);
    }else if(!saved?.sequence)list.scrollTop=list.scrollHeight;
    else list.scrollTop=0;
    showLiveState();
  }
  function showReadingContext(edge){
    const previous=readingRecord;
    readingRecord=chat&&chatVisible&&!controls.hidden&&!panel.hidden&&list.clientHeight
      ? readingCommandAtViewport(visibleNavigationRows(),searchCard,list.getBoundingClientRect?.().top,previous,edge)
      : null;
    if(readingContext.hidden!==!readingRecord)readingContext.hidden=!readingRecord;
    if(readingRecord){
      const command=readingRecord.record.command.replace(/[\x00-\x1f\x7f]/g,' ').replace(/\s+/g,' ').trim();
      const short=command.length>100?command.slice(0,99)+'…':command;
      if(readingContext.textContent!==short)readingContext.textContent=short;
      readingContext.title='Return to command start · '+command;
      readingContext.setAttribute('aria-label','Return to command start · '+short);
    }
  }
  // Reflowing preceding output moves a Unified card even at an unchanged
  // scrollTop. A native clamp can arrive before the resize callback. A
  // different scroll, including an explicit jump, takes precedence.
  const Observe=document.defaultView?.ResizeObserver;
  const resized=saved=>list.clientWidth!==saved.width||list.clientHeight!==saved.height;
  if(Observe)new Observe(()=>{
    const saved=resizePosition;
    if(!saved||owner!==getOwner()||!list.clientHeight||!resized(saved))return;
    resizePosition=null;
    const clamped=Math.min(saved.outer,list.scrollHeight-list.clientHeight);
    // WebKit may clamp Live at an intermediate size while a toolbar wraps.
    const shrinkingLive=saved.follow&&saved.outer>clamped&&!currentCommandBlock()&&!selectedRecords.size;
    // Width and height can settle separately. A reading position can hit
    // the new content's limit while the list still has its old height.
    const priorLimit=Math.max(0,list.scrollHeight-saved.height);
    const firstClamp=saved.outer>priorLimit&&Math.abs(list.scrollTop-priorLimit)<2;
    if((shrinkingLive||firstClamp||Math.abs(list.scrollTop-clamped)<2)&&!lines?.isOpen()){
      if(saved.follow)list.scrollTop=list.scrollHeight;
      else if(saved.sequence&&list.clientWidth!==saved.width){
        const card=searchCard(saved);
        if(card&&!card.hidden){
          const bounds=card.getBoundingClientRect();
          const offset=Math.max(2-bounds.height,saved.offset);
          list.scrollTop+=bounds.top-list.getBoundingClientRect().top-offset;
        }
      }
    }
    showLiveState();
  }).observe(list);
  const filterBaseLabels={all:'All commands',failed:'Failed',slow:'Slow ≥ 1 s',bookmarked:'Bookmarked'};
  function syncBarLiveState(following){
    if(blockBar?.dataset){
      const nextState=unread?'unread':filter!=='all'?'filtered':following&&!currentCommandBlock()&&!selectedRecords.size?'live':'reading';
      if(blockBar.dataset.liveState!==nextState)blockBar.dataset.liveState=nextState;
    }
    if(live?.dataset){
      if(unread){
        if(live.dataset.unread!=='true')live.dataset.unread='true';
      }else if(live.dataset.unread!==undefined)delete live.dataset.unread;
    }
    const liveTitle=unread
      ?unread+(unread===1?' new command · Return to live terminal (Esc)':' new commands · Return to live terminal (Esc)')
      :'Return to live terminal (Esc)';
    if(live.title!==liveTitle)live.title=liveTitle;
    if(live.getAttribute?.('aria-label')!==liveTitle)live.setAttribute('aria-label',liveTitle);
  }
  function showLiveState(){
    // The resize callback will publish the corrected position. Do not flash
    // a History badge for the browser's temporary scroll limit.
    if(resizePosition&&resized(resizePosition))return;
    const edge=Observe&&unified?{}:null;
    showReadingContext(edge);
    if(!chat||controls.hidden||panel.hidden||list.clientHeight===0)return;
    const total=visibleNavigationRows().length;
    const atLatest=!total||followsLive();
    if(edge&&total){
      resizePosition={...edge,width:list.clientWidth,height:list.clientHeight,outer:list.scrollTop,follow:atLatest};
    }
    readingLatest=atLatest&&total>0&&readingOutput(latestOutput());
    const following=atLatest&&!readingLatest;
    if(following)unread=0;
    const label=filterLabels[filter]??(following?'Live':'History');
    const text=label+' · '+total+(total===1?' command':' commands')+
      (selectedRecords.size?' · '+selectedRecords.size+' selected':'');
    if(count.textContent!==text)count.textContent=text;
    live.hidden=following&&!currentCommandBlock()&&filter==='all'&&!selectedRecords.size;
    const button=unread?unread+' new ↓':'Live ↓';
    if(live.textContent!==button)live.textContent=button;
    syncBarLiveState(following);
    if(unified&&!currentCommandBlock()){
      navigationButtons.next.disabled=newer.disabled=!canBrowseBlocks()||!total||atBottom();
    }
    const startupWelcome = document.querySelector('#startup-welcome');
    if (total > 0 && startupWelcome && !startupWelcome.hidden) {
      startupWelcome.hidden = true;
      startupWelcome.dataset.consumed = 'true';
    }
    empty.hidden=!!total||filter!=='all'||!!request||(!!startupWelcome&&!startupWelcome.hidden);
  }

  function clearSelection(focus=false){
    if(!selectedRecords.size)return;
    batch?.invalidate?.();
    const current=currentCommandBlock();
    selectNavigationRecords([]);
    rangeStart=current?{sequence:current.sequence,revision:current.revision}:null;
    feedback('Selection cleared.');
    if(focus){
      const card=current&&searchCard(current);
      if(card&&!card.hidden)card.querySelector('summary')?.focus({preventScroll:true});
      else returnToTerminal();
    }
  }

  function goLive(){resumeLive(true);}
  function resumeLive(alignOutput){
    resizePosition=null;
    lines?.close();
    regions.invalidate();
    if(chat){
      if(filter!=='all')setFilter('all');
      navigationAnchors.delete(owner?.session);
      if(owner)positions.delete(positionKey(owner));
      selectNavigationRecords([]);
      rangeStart=null;
      tools.open=false;
      search.suspend();
      commandSearchOpen=false;
      list.scrollTop=list.scrollHeight;
      // Only an explicit return to Live should move a retained output.
      // Submitting a new command leaves the previous reading point intact.
      const field=alignOutput&&latestOutput();
      if(readingOutput(field)){
        outputResize.clear();
        field.scrollTop=outputEnd(field);
      }
      updateNavigationControls();
    }else{manuallyOpen=false;setOpen(false);}
    returnToTerminal();
  }

  function updateJumpBadge(button,countNode,total,visible,kind,shortcuts){
    if(!button)return;
    const hide=!total;
    if(button.hidden!==hide)button.hidden=hide;
    const disabled=!canBrowseBlocks()||!visible;
    if(button.disabled!==disabled)button.disabled=disabled;
    const countText=total?String(visible||total):'';
    if(countNode&&countNode.textContent!==countText)countNode.textContent=countText;
    const noun=kind+(visible===1?' command':' commands');
    const title=visible
      ?`${visible} ${noun} · Click for previous, Shift+Click for next (${shortcuts})`
      :`${total} ${kind}${total===1?' command':' commands'} hidden by current filter`;
    if(button.title!==title)button.title=title;
    if(button.getAttribute?.('aria-label')!==title)button.setAttribute('aria-label',title);
  }

  function updateNavigationControls(){
    const current=currentCommandBlock(),rows=visibleNavigationRows(),available=canBrowseBlocks();
    navigation.hidden=panel.hidden||!navigationRows.length;
    for(const [action,[direction,filter]] of Object.entries(moves)){
      navigationButtons[action].disabled=!available||!blockNavTarget(rows,current,direction,filter);
    }
    if(unified)navigationButtons.next.disabled=!available||!rows.length||(!current&&atBottom());
    older.disabled=navigationButtons.previous.disabled;
    newer.disabled=navigationButtons.next.disabled;
    let failedTotal=0,slowTotal=0,bookmarkedTotal=0,failedVisible=0,bookmarkedVisible=0;
    for(const row of navigationRows){
      if(row.failed)failedTotal++;
      if(row.slow)slowTotal++;
      if(row.bookmarked)bookmarkedTotal++;
    }
    for(const row of rows){
      if(row.failed)failedVisible++;
      if(row.bookmarked)bookmarkedVisible++;
    }
    if(filterControl?.children?.length){
      const counts={all:navigationRows.length,failed:failedTotal,slow:slowTotal,bookmarked:bookmarkedTotal};
      for(const option of filterControl.children){
        const base=filterBaseLabels[option.value];
        if(!base)continue;
        const n=counts[option.value]??0;
        const nextLabel=n?`${base} (${n})`:base;
        if(option.textContent!==nextLabel)option.textContent=nextLabel;
      }
    }
    updateJumpBadge(jumpFailed,failedCountNode,failedTotal,failedVisible,'failed','Ctrl+Shift+, / .');
    updateJumpBadge(jumpBookmark,bookmarkCountNode,bookmarkedTotal,bookmarkedVisible,'bookmarked','Ctrl+, / .');
    findButton.disabled=!find||!available;
    quickCopy.hidden=!copyText||!selectedRecords.size&&!current;
    quickCopy.disabled=!canCopyCommands();
    removeSelected.hidden=!changeVisibility||!visibility?.enabled||!selectedRecords.size&&!current;
    removeSelected.disabled=!canRemove();
    if(clearSelectionButton){
      clearSelectionButton.hidden=!selectedRecords.size;
      clearSelectionButton.disabled=!available||!selectedRecords.size;
    }
    if(blockBar?.dataset){
      const mode=selectedRecords.size?'multi':current?'single':'';
      if(mode){
        if(blockBar.dataset.selection!==mode)blockBar.dataset.selection=mode;
      }else if(blockBar.dataset.selection!==undefined)delete blockBar.dataset.selection;
    }
    const countHint=!unified?'':selectedRecords.size
      ?'Shift+↑/↓ to adjust range · Esc to clear selection · Delete to remove'
      :current?'Shift+↑/↓ to select range · Ctrl+Enter to run again · Delete to remove · Esc for live':'';
    if(count.title!==countHint)count.title=countHint;
    const target=resolveComparison();
    quickCompare.hidden=!compare||selectedRecords.size!==2&&!target.records;
    quickCompare.disabled=!available||!!reviewOperation||!target.records;
    quickCompare.title=target.label??target.reason;
    quickCompare.setAttribute('aria-label',quickCompare.title);
    timeline.update(unified&&chatVisible&&!controls.hidden&&!panel.hidden?rows:[],current,selectedRecords,available);
    showLiveState();
    if(chat&&!controls.hidden&&!panel.hidden&&list.clientHeight===0)syncBarLiveState(!rows.length||followsLive());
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

  function rememberCommandBlock(record,{preserveRange=false,searchHit=false,allowRead=false}={}){
    if(!canBrowseBlocks(allowRead)||!visibleNavigationRows().some(row=>sameRecord(row,record))||!searchCard(record))return false;
    resizePosition=null;
    const sameHitRecord=searchHit&&sameRecord(navigationAnchors.get(owner.session),record);
    const identity={sequence:record.sequence,revision:record.revision};
    navigationAnchors.delete(owner.session);
    navigationAnchors.set(owner.session,identity);
    if(navigationAnchors.size>32)navigationAnchors.delete(navigationAnchors.keys().next().value);
    if(!preserveRange)rangeStart=identity;
    // Consecutive matches in one command change the reading position and
    // range anchor, but leave the record actions and timeline unchanged.
    if(sameHitRecord)showLiveState();
    else updateRecordControls();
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

  function chooseTimelineRecord(target,anchor,extend,keepFocus){
    if(!unified||!canBrowseBlocks())return;
    const rows=visibleNavigationRows();
    if(!rows.includes(target)||anchor&&!rows.includes(anchor))return;
    if(anchor||extend){
      if(anchor)rangeStart=anchor;
      if(!selectNavigationRange(target))return;
    }else{
      if(!rememberCommandBlock(target))return;
      selectNavigationRecords([]);
    }
    const card=searchCard(target);
    if(keepFocus){card.open=true;card.querySelector('summary').scrollIntoView?.({block:'nearest'});}
    else revealBlock(card);
  }

  function revealBlock(card,edge){
    lines?.close();
    card.open=true;
    const summary=card.querySelector('summary');
    summary.focus({preventScroll:true});
    if(!edge){summary.scrollIntoView?.({block:'nearest'});return;}
    const output=cardOutput(card);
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
    const step=unified&&(action==='previous'||action==='next')&&!extend;
    if(chat&&!extend&&action==='next'&&current===rows.at(-1)&&current){goLive();return true;}
    const target=step&&!current?viewportTarget(rows,move[0]):
      action==='oldest'?rows[0]:action==='newest'?rows.at(-1):move?blockNavTarget(rows,current,...move):current;
    if(step&&action==='next'&&!target&&!atBottom()){goLive();return true;}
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
    status.textContent=extend&&selectedRecords.size>1
      ?`Selected ${selectedRecords.size} commands.`
      :`Selected command ${target.sequence}.`;
    return true;
  }

  function navigateCommandBlocks(action){
    if(!owner||getOwner()!==owner||controls.hidden)return;
    if(action==='toggle-bookmark'&&!canBrowseBlocks())return;
    if(request||bookmarkOperation||panel.hidden){openFromCommand('navigate',action);return;}
    runNavigation(action);
  }

  function setOpen(open){
    panel.hidden=!open;
    toggle.setAttribute('aria-expanded',String(open));
    if(!open){
      lines?.close();
      regions.invalidate();
      copyingCommands=null;
      rerunOperation=null;
      batchPreparation=null;batch?.close?.({restoreFocus:false});
      request=null;pendingCommandAction=null;attemptedSequence=undefined;refresh.disabled=!!bookmarkOperation;
      commandSearchOpen=false;searchDismissed=false;search.setAvailable(false);
    }
    updateVisibilityControls();
  }

  function updateOwner(){
    const next=getOwner();
    if(next!==owner){rememberPosition();outputResize.clear();resizePosition=null;}
    controls.hidden=!next||(chat&&!chatVisible);
    toggle.hidden=chat||!next;
    if(next===owner)return;
    readingRecord=null;readingContext.hidden=true;
    if(clearDialog.open)clearDialog.close();
    owner=next;
    unread=0;
    navigationRows=[];
    rangeStart=null;
    manuallyOpen=false;
    if(chat)tools.open=false;
    delete tools.dataset.search;
    bookmarkOperation=null;
    filter=sessionFilters.get(owner?.session)??'all';
    bookmarkFilter.hidden=true;
    setOpen(false);
    desiredSequence=null;
    displayedSequence=attemptedSequence=undefined;
    visibility=null;
    status.textContent='';
    cards.clear();
    list.replaceChildren();
    resetRecordActions();
    setChoices([]);
    showRecordOptions([]);
    applyFilter();
    updateVisibilityControls();
  }

  function resetRecordActions(){
    copyingCommands=null;
    batchPreparation=null;batch?.invalidate?.();
    reviewOperation=null;
    frozen=null;
    delete tools.dataset.comparison;
    comparisonNavigation.reset();
    for(const side of ['left','right']){
      document.querySelector('#command-review-'+side+'-name').textContent='';
      document.querySelector('#command-review-'+side).textContent='';
    }
    reviewPanel.hidden=true;
    delete reviewPanel.dataset.reviewId;
    reviewDetails.open=false;
    document.querySelector('#command-review-metadata').textContent='';
    document.querySelector('#command-review-outcomes').textContent='';
    document.querySelector('#command-review-diff').textContent='';
    document.querySelector('#command-review-summary').textContent='';
    reviewStatus.textContent='';
    recordExport=null;
    selectedRecords.clear();
    rangeStart=null;
    recordFilter.reset();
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

  function outputEnd(output){
    if(!output?.clientHeight)return 0;
    const overflow=output.scrollHeight-output.clientHeight;
    if(overflow<=0)return 0;
    // A final LF adds an empty row in WebKit textareas. Scrolling a short
    // capture by that one row would hide its first (possibly only) line.
    if(output.value?.endsWith('\n')){
      const lineHeight=parseFloat(document.defaultView.getComputedStyle(output).lineHeight);
      if(overflow<=Math.ceil(lineHeight))return 0;
    }
    return overflow;
  }
  function showInitialOutput(card){
    const output=cardOutput(card),end=outputEnd(output);
    if(!end)return;
    const saved=owner&&positions.get(positionKey(owner))?.outputs.get(card.dataset.sequence);
    if(saved?.revision===card.dataset.revision)restoreOutputPosition(document,output,saved);
    else output.scrollTop=end;
  }

  function setChatPresentation(enabled,visible,newestCompleted,mode){
    const enteringCards=enabled&&mode!=='unified'&&(!chat||unified);
    const changed=unified!==(mode==='unified')||chatVisible!==visible||chat!==enabled;
    if(changed){lines?.close();regions.invalidate();outputResize.clear();resizePosition=null;}
    if(unified!==(mode==='unified')){
      unified=mode==='unified';
      for(const card of cards.values())renderPlainOutput.get(card)?.();
    }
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
    if(hide&&!wasHidden){
      search.suspend();
      if(clearDialog.open)clearDialog.close();
      navigationAnchors.delete(owner?.session);
      if(selectedRecords.size)selectNavigationRecords([]);
      rangeStart=null;
      batch?.close?.({restoreFocus:false});
    }
    controls.hidden=hide;
    if(hide){readingRecord=null;readingContext.hidden=true;}
    const open=chat||manuallyOpen;
    if(panel.hidden===open)setOpen(open);
    else if(changed)updateNavigationControls();
    if(enteringCards)for(const card of cards.values())showInitialOutput(card);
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

  function svgIcon(id){
    if(!document.createElementNS)return null;
    const ns='http://www.w3.org/2000/svg';
    const svg=document.createElementNS(ns,'svg');
    svg.setAttribute('class','ui-icon');
    svg.setAttribute('aria-hidden','true');
    svg.setAttribute('viewBox','0 0 24 24');
    const use=document.createElementNS(ns,'use');
    use.setAttribute('href','#'+id);
    svg.append(use);
    return svg;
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

  function reconcileOptions(container,nodes){
    if(!container.firstElementChild){container.replaceChildren(...nodes);return;}
    const keep=new Set(nodes);
    for(const child of [...container.children])if(!keep.has(child))child.remove();
    let before=container.firstElementChild;
    for(const node of nodes){
      if(before===node)before=before.nextElementSibling;
      else container.insertBefore(node,before);
    }
  }

  function setChoices(blocks){
    choices=new Map(blocks.filter(block=>block.output.kind==='text').map(block=>[block.revision,block]));
    const keys=[...choices.keys()];
    const previous=[beforeSelect.value,afterSelect.value];
    for(const [index,select] of [beforeSelect,afterSelect].entries()){
      const options=new Map([...select.children].map(node=>[node.value,node]));
      const ordered=[];
      for(const [key,block] of choices){
        if(options.has(key)){ordered.push(options.get(key));continue;}
        const command=block.command.replace(/[\r\n\t]/g,' ');
        const option=element('option',`#${block.sequence} · ${command.slice(0,110)}${command.length>110?'…':''}`);
        option.value=key;
        ordered.push(option);
      }
      reconcileOptions(select,ordered);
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
    recordFilter.refresh();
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

  // Change only the requested revisions. A filtered batch may include
  // earlier selections outside the results, even after retention eviction.
  function changeRecordSelection(rows,checked){
    const additions=checked?rows.filter(row=>!selectedRecords.has(row.record.revision)).length:0;
    if(selectedRecords.size+additions>MAX_BLOCKS){
      recordsStatus.textContent=`Select up to ${MAX_BLOCKS} commands. Uncheck unavailable records first.`;
      for(const row of rows)row.checkbox.checked=selectedRecords.has(row.record.revision);
      recordFilter.refresh();
      return;
    }
    const uncheckingRetired=!checked&&rows.some(row=>!row.available);
    for(const {record,checkbox,label,available} of rows){
      if(checked)selectedRecords.set(record.revision,record);
      else selectedRecords.delete(record.revision);
      checkbox.checked=checked;
      if(!available)label.remove();
    }
    if(uncheckingRetired){
      recordOptions=recordOptions.filter(row=>row.available||row.checkbox.checked);
      recordsPanel.hidden=recordOptions.length===0;
    }
    batch?.invalidate?.();
    recordsStatus.textContent='';
    updateRecordControls();
    if(uncheckingRetired){
      if(recordsPanel.hidden)refresh.focus();
      else recordFilter.focusResult(false);
    }
  }

  function showRecordOptions(blocks){
    recordsPanel.hidden=!blocks.length&&!selectedRecords.size;
    const byRevision=new Set(blocks.map(block=>block.revision));
    const retired=[...selectedRecords.values()].filter(block=>!byRevision.has(block.revision));
    const attachment=owner;
    const previous=new Map(recordOptions.map(option=>[option.record.revision,option]));
    recordOptions=[...retired,...blocks].map(record=>{
      const available=byRevision.has(record.revision);
      const prior=previous.get(record.revision);
      if(prior?.available===available&&sameRecord(prior.record,record)){
        prior.checkbox.checked=selectedRecords.has(record.revision);
        return prior;
      }
      const text=element('bdi');
      const checkbox=element('input');
      checkbox.type='checkbox';
      checkbox.dataset.revision=record.revision;
      checkbox.checked=selectedRecords.has(record.revision);
      const label=element('label');
      label.append(checkbox,text);
      const row={record,available,checkbox,label,text};
      checkbox.addEventListener('change',()=>{
        if(getOwner()!==attachment||panel.hidden||recordExport||!recordOptions.includes(row))return;
        const focused=document.activeElement===checkbox;
        changeRecordSelection([row],available&&checkbox.checked);
        if(focused&&available&&label.hidden)recordFilter.focusResult(false);
      });
      return row;
    });
    reconcileOptions(recordsOptions,recordOptions.map(option=>option.label));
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
    lines?.close();
    if(action==='compare'&&canBrowseBlocks()&&(selectedRecords.size||currentCommandBlock()))return comparePair();
    if(action==='search')comparisonNavigation.clearSearch();
    delete tools.dataset.comparison;
    if(action==='reveal'){
      search.suspend();
      searchDismissed=true;
      tools.open=false;
    }
    if(action==='search'){releaseNavigation();commandSearchOpen=true;searchDismissed=false;tools.dataset.search='true';}
    else if(action!=='navigate'){commandSearchOpen=false;delete tools.dataset.search;}
    if(action!=='navigate'&&action!=='reveal')tools.open=true;
    manuallyOpen=true;
    setOpen(true);
    if(action==='search'&&find){
      // The first keystrokes belong to the query even while the cards load.
      // Reopening can join an existing read after Escape retired the search.
      search.setAvailable(true);
      if(request||bookmarkOperation){
        const pending=search.invalidateForRefresh();
        if(request)request.search=pending;
      }
      document.querySelector('#command-block-query').focus();
    }
    pendingCommandAction={action,attachment,detail,focus:document.activeElement};
    void refreshList();
  }

  function finishCommandAction(){
    const pending=pendingCommandAction;
    pendingCommandAction=null;
    if(!pending||getOwner()!==pending.attachment||controls.hidden||panel.hidden)return;
    const {action}=pending;
    const activate=mayFocusAfterRead(pending.focus);
    if(action==='reveal'){
      const {hit,current}=pending.detail;
      if(!current()||!activate)return;
      const card=searchCard(hit.record);
      if(card){
        if(card.hidden)setFilter('all');
        if(selectedRecords.size)selectNavigationRecords([]);
        if(openBlockHit(document,card,hit)&&rememberCommandBlock(hit.record))return;
      }
      feedback('This match is no longer retained. Search the workspace again.');
    }else if(action==='navigate'){
      if(activate)runNavigation(pending.detail);
    }else if(action==='clear'||action==='undo-clear'){
      const control=action==='clear'?clearBlocks:undoClear;
      if(!control.disabled)return refreshList(action);
      status.textContent=action==='clear'?'There are no completed blocks to clear.':'There is no previous clear to undo.';
    }else if(action==='compare'){
      if(selectedRecords.size||currentCommandBlock())return comparePair(activate);
      if(reviewForm.hidden)feedback('At least two commands with retained text are needed for comparison.');
      else if(activate)beforeSelect.focus();
    }else if(action==='collapse'||action==='expand'){
      if(recordsPanel.hidden)return;
      recordsPanel.open=true;
      if(selectedRecords.size)return foldSelected(action==='expand');
      recordsStatus.textContent='Select retained command records before changing output.';
      if(activate)recordFilter.focusResult();
    }else if(action==='markdown'||action==='json'){
      if(recordsPanel.hidden)return;
      recordsPanel.open=true;
      if(!recordsMarkdown.disabled)return saveRecords(action);
      if(activate)recordFilter.focusResult();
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

  function closeComparison(){
    comparisonNavigation.clearSearch();
    if(tools.dataset.comparison){
      delete tools.dataset.comparison;
      tools.open=false;
      if(!quickCompare.hidden&&!quickCompare.disabled)quickCompare.focus({preventScroll:true});
      else returnToTerminal();
    }else{
      reviewPanel.hidden=true;
      compareButton.focus({preventScroll:true});
    }
  }
  document.querySelector('#command-review-close').addEventListener('click',closeComparison);
  reviewPanel.addEventListener('keydown',event=>{
    if(comparisonNavigation.keydown(event))return;
    if(event.key==='Escape'&&!event.isComposing&&!event.defaultPrevented){
      event.preventDefault();event.stopPropagation();
      if(!event.repeat)closeComparison();
    }
  });
  async function copyReview(report){
    const receipt=frozen;
    if(!receipt||reviewPanel.hidden||!copyText||getOwner()!==owner)return;
    try{
      await copyText(report?receipt.details.report:receipt.comparison);
      if(receipt===frozen)reviewStatus.textContent=report?'Report copied.':'Comparison copied.';
    }catch{if(receipt===frozen)reviewStatus.textContent='Could not copy the comparison.';}
  }
  reviewCopy.addEventListener('click',()=>copyReview(false));
  reviewReport.addEventListener('click',()=>copyReview(true));

  async function freezeSelection(event,pair=null){
    event?.preventDefault();
    const attachment=getOwner(),before=selection(beforeSelect),after=selection(afterSelect);
    if(!attachment||!before||!after||before.sequence===after.sequence||reviewOperation)return;
    const earlier=choices.get(before.revision),later=choices.get(after.revision);
    const action={};
    reviewOperation=action;
    reviewControls();
    try{
      const receipt=await compare(attachment,before,after);
      if(getOwner()!==attachment||reviewOperation!==action||panel.hidden)return;
      if(pair&&!sameComparison(pair,attachment)){
        reviewStatus.textContent='The selected commands changed. Compare the new selection again.';return;
      }
      validateFrozenReview(receipt,attachment);
      const details=comparisonDetails(navigationRows,[earlier,later],receipt);
      frozen={...receipt,details};
      reviewPanel.hidden=false;
      reviewPanel.dataset.reviewId=receipt.reviewId;
      reviewDetails.open=false;
      document.querySelector('#command-review-metadata').textContent=details.body;
      document.querySelector('#command-review-outcomes').textContent=details.title;
      document.querySelector('#command-review-summary').textContent='#'+before.sequence+' → #'+after.sequence+' · '+details.summary;
      reviewReport.hidden=reviewCopy.hidden=!copyText;
      reviewCopy.disabled=!receipt.comparison;
      comparisonNavigation.render(receipt.comparison,earlier,later);
      reviewStatus.textContent='';
      return frozen;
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

  function setFilter(next){
    filter=Object.hasOwn(filterLabels,next)?next:'all';
    if(owner){
      sessionFilters.delete(owner.session);
      if(filter!=='all')sessionFilters.set(owner.session,filter);
      if(sessionFilters.size>32)sessionFilters.delete(sessionFilters.keys().next().value);
    }
    applyFilter();
  }

  function applyFilter(){
    resizePosition=null;
    regions.invalidate();
    bookmarkFilter.setAttribute('aria-pressed',String(filter==='bookmarked'));
    filterControl.value=filter;
    filterControl.dataset.filtered=String(filter!=='all');
    const visible=new Set(visibleNavigationRows().map(row=>row.revision));
    for(const card of cards.values())card.hidden=!visible.has(card.dataset.revision);
    lines?.sync();
    for(const row of recordOptions)row.excluded=!visible.has(row.record.revision);
    recordFilter.refresh();
    // A range must never turn into a smaller, different batch silently.
    if(recordOptions.some(({record,available})=>available&&selectedRecords.has(record.revision)&&!visible.has(record.revision))){
      batch?.invalidate?.();
      selectNavigationRecords([]);
      rangeStart=null;
      feedback('Selection cleared because the filter hid selected commands.');
    }
    noBookmarks.hidden=filter==='all'||!!visible.size;
    if(!noBookmarks.hidden)noBookmarks.textContent=emptyLabels[filter];
    updateNavigationControls();
  }

  function showBookmark(card,bookmarked){
    card.dataset.bookmarked=String(bookmarked);
    const pin=card.querySelector('.command-block-bookmark');
    pin.setAttribute('aria-pressed',String(bookmarked));
    pin.title=bookmarked?'Remove bookmark (Ctrl+Shift+B)':'Bookmark command (Ctrl+Shift+B)';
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
    updateRecordControls();
    try{
      await bookmark(attachment,{sequence,revision},bookmarked);
      if(bookmarkOperation!==operation||getOwner()!==attachment)return false;
      showBookmark(card,bookmarked);
      if(filter==='bookmarked'&&!bookmarked&&document.activeElement===button)(chat?filterControl:bookmarkFilter).focus();
      applyFilter();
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
        updateRecordControls();
        if(pendingCommandAction)void refreshList();
        else refreshChat();
        if(!fromSearch&&!request)void search.refresh();
      }
    }
  }

  function makeCard(block,attachment,restored,duration){
    const card=element('details',undefined,'command-block');
    card.dataset.sequence=block.sequence;
    card.dataset.revision=block.revision;
    card.dataset.outcome=commandOutcome(block.exit);
    card.open=chat;
    const actions=element('div',undefined,'command-block-actions');
    const summary=element('summary');
    const command=element('code',block.command,'command-block-command');
    command.dataset.copyRegion='command';
    const outcomeLabel=commandExitLabel(block.exit);
    const outcome=element('span',block.exit===null?'—':outcomeLabel,'command-block-outcome');
    const elapsed=commandDuration(duration);
    if(elapsed)outcome.dataset.duration=elapsed;
    outcome.title=outcomeLabel+(elapsed?' · Observed running time ≈ '+elapsed:'');
    outcome.setAttribute('aria-label',outcome.title);
    const rowActions=element('span',undefined,'command-block-row-actions');
    const fold=element('button',undefined,'command-block-fold');
    fold.type='button';
    fold.setAttribute('aria-keyshortcuts','Control+Alt+Z');
    const foldSvg=svgIcon('icon-chevron');
    if(foldSvg)fold.append(foldSvg);
    const syncFold=()=>{
      fold.setAttribute('aria-expanded',String(card.open));
      fold.setAttribute('aria-label',card.open?'Collapse command output':'Expand command output');
      fold.title=card.open?'Collapse output (Ctrl+Alt+Z)':'Expand output (Ctrl+Alt+Z)';
    };
    syncFold();
    fold.addEventListener('click',event=>{
      event?.preventDefault?.();
      event?.stopPropagation?.();
      if(!canBrowseBlocks())return;
      rememberCommandBlock(block);
      card.open=!card.open;
      syncFold();
      if(!card.open)lines?.sync();
      regions.visibilityChanged();
      showLiveState();
    });
    const pin=element('button',undefined,'command-block-bookmark');
    pin.type='button';
    pin.setAttribute('aria-label','Bookmark command');
    pin.setAttribute('aria-keyshortcuts','Control+Shift+B');
    const starSvg=svgIcon('icon-star');
    if(starSvg)pin.append(starSvg);
    pin.append(element('span','Bookmark','command-block-bookmark-label'));
    pin.addEventListener('click',event=>{
      event?.preventDefault?.();
      event?.stopPropagation?.();
      void changeBookmark(card,pin,attachment);
    });
    const inspect=element('button','Actions','command-block-inspect');
    inspect.type='button';
    inspect.setAttribute('aria-expanded','false');
    inspect.title='Show command actions and metadata';
    function inspectCard(open){
      if(!canBrowseBlocks()||!rememberCommandBlock(block))return;
      card.open=true;
      syncFold();
      if(open)card.dataset.inspecting='true';
      else delete card.dataset.inspecting;
      inspect.setAttribute('aria-expanded',String(open));
      if(open)actions.scrollIntoView?.({block:'nearest'});
    }
    inspect.addEventListener('click',event=>{
      event?.preventDefault?.();
      event?.stopPropagation?.();
      inspectCard(card.dataset.inspecting!=='true');
    });
    if(copyText){
      const quickCopy=element('button',undefined,'command-block-quick-copy');
      quickCopy.type='button';
      quickCopy.setAttribute('aria-label','Copy command');
      quickCopy.title='Copy command';
      const copySvg=svgIcon('icon-clipboard');
      if(copySvg)quickCopy.append(copySvg);
      quickCopy.addEventListener('click',async event=>{
        event?.preventDefault?.();
        event?.stopPropagation?.();
        if(!canBrowseBlocks()||getOwner()!==attachment||searchCard(block)!==card||card.hidden)return;
        try{
          await copyText(block.command);
          if(getOwner()===attachment&&!panel.hidden){
            quickCopy.dataset.copied='true';
            setTimeout(()=>{if(quickCopy.isConnected)delete quickCopy.dataset.copied;},1200);
            feedback('Command copied.');
          }
        }catch{
          if(getOwner()===attachment&&!panel.hidden)feedback('Could not copy the command.');
        }
      });
      rowActions.append(quickCopy);
    }
    const canOfferRerun=!!reviewRerun&&!restored&&block.provenance==='shell_reported'&&block.command.trim()&&
      !/[\u0000-\u001f\u007f-\u009f]/.test(block.command);
    if(canOfferRerun){
      const quickRerun=element('button',undefined,'command-block-quick-rerun');
      quickRerun.type='button';
      quickRerun.setAttribute('aria-label','Run command again');
      quickRerun.setAttribute('aria-keyshortcuts','Control+Enter');
      quickRerun.title='Run again… (Ctrl+Enter)';
      const rerunSvg=svgIcon('icon-refresh');
      if(rerunSvg)quickRerun.append(rerunSvg);
      quickRerun.addEventListener('click',event=>{
        event?.preventDefault?.();
        event?.stopPropagation?.();
        if(!canBrowseBlocks()||getOwner()!==attachment||searchCard(block)!==card||card.hidden)return;
        rememberCommandBlock(block);
        if(sameRecord(rerunTarget(),block))void reviewSelectedRerun(block);
        else feedback('Select one live command at an idle local jsh prompt.');
      });
      rowActions.append(quickRerun);
    }
    rowActions.append(fold,pin,inspect);
    summary.append(outcome,command,rowActions);
    summary.addEventListener('click',event=>{
      if(event?.target?.closest?.('.command-block-row-actions'))return;
      const row=visibleNavigationRows().find(item=>sameRecord(item,block));
      if(!row||getOwner()!==attachment||searchCard(row)!==card)return;
      if(event?.shiftKey&&selectNavigationRange(row)){event.preventDefault();return;}
      if(chat&&event?.ctrlKey&&rememberCommandBlock(row)){
        event.preventDefault();
        const selected=new Set(selectedRecords.keys());
        if(selected.has(row.revision))selected.delete(row.revision);else selected.add(row.revision);
        selectNavigationRecords(navigationRows.filter(item=>selected.has(item.revision)));
        return;
      }
      if(chat&&card.open&&event?.detail>=1)event.preventDefault();
      if(request&&(event?.shiftKey||event?.ctrlKey||event?.altKey||event?.metaKey))return;
      if(chat&&selectedRecords.size)selectNavigationRecords([]);
      // Keep the clicked revision only while retained. Supersede older
      // navigation even if rebuilding both cards moves focus to the body.
      const picked=rememberCommandBlock(row,{allowRead:true});
      if(picked&&pendingCommandAction?.action==='navigate')pendingCommandAction=null;
    });
    summary.addEventListener('keydown',event=>{
      if(event?.target?.closest?.('.command-block-row-actions'))return;
      if(event.defaultPrevented||event.isComposing||event.keyCode===229||event.altKey||event.metaKey||event.getModifierState?.('AltGraph'))return;
      if(event.ctrlKey){
        if(event.shiftKey)return;
        if(event.key==='Enter'&&reviewRerun){
          event.preventDefault();
          if(!event.repeat){
            if(sameRecord(rerunTarget(),block))void reviewSelectedRerun(block);
            else feedback('Select one live command at an idle local jsh prompt.');
          }
        }else if(['ArrowUp','ArrowDown','Home','End'].includes(event.key)&&pageTranscript(event))event.preventDefault();
        return;
      }
      if(chat&&typeAtPrompt&&event.key&&event.key!==' '&&[...event.key].length===1&&!event.repeat&&
          !selectedRecords.size&&sameRecord(currentCommandBlock(),block)&&canBrowseBlocks()&&
          typeAtPrompt(attachment,event)){
        event.preventDefault();goLive();return;
      }
      if(event.key==='Enter'&&!event.shiftKey&&sameRecord(currentCommandBlock(),block)&&canReviewBatch()){
        event.preventDefault();if(!event.repeat)void reviewCommandBatch();return;
      }
      if(!event.shiftKey&&!chat)return;
      if(event.key==='Escape'&&!event.shiftKey&&chat){
        event.preventDefault();
        if(!event.repeat){
          if(selectedRecords.size)clearSelection();
          else goLive();
        }
        return;
      }
      const action=event.key==='ArrowUp'?(chat?'previous':'next'):event.key==='ArrowDown'?(chat?'next':'previous'):null;
      if(!action||!canBrowseBlocks())return;
      if(!sameRecord(currentCommandBlock(),block)&&!rememberCommandBlock(block))return;
      if(runNavigation(action,{extend:event.shiftKey}))event.preventDefault();
    });
    summary.addEventListener('contextmenu',event=>{
      if(!chat||!canBrowseBlocks())return;
      event.preventDefault();
      inspectCard(true);
      actions.querySelector('button')?.focus({preventScroll:true});
    });
    card.addEventListener('toggle',()=>{
      syncFold();
      if(!card.open)lines?.sync();
      regions.visibilityChanged();
      if(cards.get(displayedSequence)===card)updateLatestLive();
    });
    const inspection=element('div',undefined,'command-block-inspection');
    const metaGroup=element('div',undefined,'command-block-meta-group');
    const provenance=element('p',`${restored?'Restored · ':''}PTY-reported OSC 133 · ${block.execution_id}`,'command-block-meta');
    metaGroup.append(provenance);
    if(block.output_source){
      const source=block.output_source;
      const start=source.start_size.join('×');
      const grid=source.resized?`${start} to ${source.end_size.join('×')}`:start;
      const metadata=element('p',`PTY bytes [${source.byte_start}, ${source.byte_end}) · marker events ${source.start_event}–${source.end_event} · grid ${grid}`,
        'command-block-meta command-block-output-source');
      if(source.stream_id)metadata.title=`PTY stream ${source.stream_id}\nExecution ${source.execution_id}`;
      metaGroup.append(metadata);
    }
    if(block.cwd)metaGroup.append(element('p',block.cwd,'command-block-meta'));
    inspection.append(actions,metaGroup);
    card.append(summary,inspection);
    const gitReview=reviewGit&&!restored&&block.exit===0&&
      ['git diff','git diff .','git diff --'].includes(block.command.trim())&&
      (block.output.kind!=='text'||!block.output.text.trim());
    if(gitReview){
      const help=element('p','Plain git diff excludes untracked files. ','command-block-git');
      const view=element('button','Review current Git changes');
      view.type='button';
      view.addEventListener('click',()=>{
        if(owner===attachment&&getOwner()===attachment&&searchCard(block)===card)reviewGit(attachment);
      });
      help.append(view);
      card.append(help);
    }else if(block.output.kind!=='text'){
      const absent=element('p',block.output.kind==='byte_limit'
        ?'This older block has no saved output. Try terminal history (Ctrl+Shift+F).'
        :'The command output used live terminal screen operations.');
      absent.dataset.copyRegion='missing';
      card.append(absent);
    }else if(!block.output.text){
      card.append(element('p','No output.','command-block-empty-output'));
    }else{
      if(block.output.truncated){
        card.append(element('p',`Earlier output omitted · Showing the last ${MAX_OUTPUT_BYTES/1024} KiB`,'command-block-truncated'));
      }
      const text=block.output.text;
      let lineCount=text.endsWith('\n')?0:1;
      for(let i=text.indexOf('\n');i!==-1;i=text.indexOf('\n',i+1))lineCount++;
      if(lineCount>1)provenance.dataset.outputLines=`${lineCount} lines`;
      const styled=block.output_annotations!==undefined;
      const references=previewOutput?capturedFileReferences(block,restored):[];
      const current=()=>getOwner()===attachment&&!controls.hidden&&!panel.hidden&&
        card.isConnected&&card.open&&!card.hidden&&cards.get(block.sequence)===card&&card.dataset.revision===block.revision;
      let output=styled?annotatedOutput(document,text,block.output_annotations)
        :references.length?capturedOutput(document,text,references,current,
          (text,at,source)=>previewOutput(attachment,text,at,source)):null;
      if(!output){
        // A pre participates in the outer scroll and text selection. Only
        // replace the plain output node, leaving card identity and actions intact.
        const render=()=>{
          const previous=output;
          if(unified){
            output=element('pre',text,'command-block-annotated-output');
            output.tabIndex=0;
          }else{
            output=element('textarea');
            output.value=text;
            output.readOnly=true;
            // Allow room for long wrapped lines even without explicit line breaks.
            output.rows=Math.min(18,Math.max(lineCount,Math.ceil(text.length/160)));
            output.spellcheck=false;
          }
          output.setAttribute('aria-label','Command output');
          output.dataset.copyRegion='output';
          previous?.replaceWith(output);
        };
        renderPlainOutput.set(card,render);
        render();
      }
      output.setAttribute('aria-label','Command output');
      output.dataset.copyRegion='output';
      if(lines){
        const filterButton=element('button','Filter output','command-block-filter-lines');
        filterButton.type='button';
        filterButton.title='Filter lines in this output (Alt+Shift+F)';
        filterButton.setAttribute('aria-keyshortcuts','Alt+Shift+F');
        filterButton.addEventListener('click',()=>showOutputFilter(block));
        actions.append(filterButton);
      }
      const copy=element('button',block.output.truncated?'Copy retained output':'Copy output','command-block-copy');
      copy.type='button';
      copy.title=(block.output.truncated?'Copy retained output':'Copy output')+' (Ctrl+Shift+Alt+C)';
      copy.setAttribute('aria-keyshortcuts','Control+Shift+Alt+C');
      copy.addEventListener('click',async()=>{
        if(!canBrowseBlocks()||getOwner()!==attachment||searchCard(block)!==card||card.hidden)return;
        const origin=document.activeElement,source=output;
        try{
          if(copyText)await copyText(block.output.text);
          else{
            if(!globalThis.navigator?.clipboard?.writeText)throw new Error('Clipboard unavailable');
            await globalThis.navigator.clipboard.writeText(block.output.text);
          }
          if(getOwner()===attachment&&!panel.hidden)feedback('Output copied.');
        }catch{
          if(getOwner()!==attachment||controls.hidden||panel.hidden||source!==output||!output.isConnected)return;
          // Copy leaves its button enabled. A late failure must not move
          // focus away from Find or replace a newer manual selection.
          if(document.activeElement!==origin||document.hasFocus?.()===false||card.hidden||!card.open||
              document.getSelection?.()?.isCollapsed===false||origin===output&&output.selectionStart!==output.selectionEnd){
            feedback('Could not copy the output.');
            return;
          }
          output.focus();
          if(styled||references.length||unified){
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
    const completeText=block.output.kind==='text'&&!block.output.truncated;
    if(correct&&!restored&&commandFailed(block.exit)&&completeText){
      const correction=element('button','Suggest correction');
      correction.type='button';correction.className='command-block-correction';
      correction.title='Review a correction for this failure (Ctrl+Alt+X)';
      correction.setAttribute('aria-keyshortcuts','Control+Alt+X');
      correction.addEventListener('click',()=>{
        if(getOwner()===attachment&&!panel.hidden)correct(block,attachment);
      });
      actions.append(correction);
    }
    if(askBlock&&!restored&&Number.isInteger(block.exit)&&completeText){
      const ask=element('button','Ask about command…','command-block-ask');
      ask.type='button';
      ask.title='Review this command in a new API conversation (Ctrl+Shift+Q)';
      ask.setAttribute('aria-keyshortcuts','Control+Shift+Q');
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
      // Native activation runs on Enter down. The receipt can give focus
      // back to the prompt before keyup, where a repeat would run the draft.
      insert.addEventListener('keydown',event=>{
        if(event.key!=='Enter'||event.defaultPrevented||event.isComposing||event.keyCode===229)return;
        if(event.repeat)event.preventDefault();
        else holdKey?.(event);
      });
      insert.addEventListener('click',()=>{
        if(getOwner()!==attachment||panel.hidden)return;
        recall(block,attachment,insert,message=>{if(getOwner()===attachment)feedback(message);});
      });
      actions.append(insert);
    }
    if(canOfferRerun){
      const rerun=element('button','Run again…','command-block-rerun');
      rerun.type='button';
      rerun.title='Review and run this command once in the current shell directory (Ctrl+Enter)';
      rerun.setAttribute('aria-keyshortcuts','Control+Enter');
      rerun.addEventListener('click',()=>{
        if(owner!==attachment||searchCard(block)!==card||card.hidden||!canBrowseBlocks())return;
        if(!canRerun()){feedback('Return to an idle local jsh prompt to run a command.');return;}
        if(selectedRecords.size&&!sameRecord(rerunTarget(),block)){
          feedback('Select only this command before running it again.');return;
        }
        if(rememberCommandBlock(block))void reviewSelectedRerun(block);
      });
      actions.append(rerun);
    }
    if(analyzeFailure&&!restored&&block.provenance==='shell_reported'&&commandFailed(block.exit)&&
        completeText&&block.output.text.trim()){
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
    return card;
  }

  async function refreshList(action=null,selected=null){
    const attachment=getOwner();
    if(!attachment||panel.hidden||request||bookmarkOperation)return;
    if(action&&(action==='undo-clear'?undoClear.disabled:clearBlocks.disabled))return;
    const previousDesired=desiredSequence;
    const reading={readOnly:!action};
    request=reading;
    refresh.disabled=true;
    let loaded=false;
    updateRecordControls();
    reading.search=search.invalidateForRefresh();
    try{
      const previous=action?[]:navigationRows.map(row=>row.record);
      const known=previous.length?previous.map(({sequence,revision})=>({sequence,revision})):undefined;
      const reply=await (action?changeVisibility(attachment,action,selected):read(attachment,known));
      if(request!==reading||getOwner()!==attachment)return;
      const snapshot=materializeCommandWindow(reply,attachment,previous);
      const revision=snapshot.visibility_revision;
      if(visibility&&(!decimal(revision)||BigInt(revision)<BigInt(visibility.revision))){
        throw Error('A newer command block view is already displayed.');
      }
      const changed=visibility&&revision!==visibility.revision;
      visibility=revision===undefined?null:{revision,enabled:snapshot.enabled,canUndo:snapshot.can_undo_clear};
      if(changed){
        resetRecordActions();
        outputResize.clear();
        positions.delete(positionKey(attachment));
        if(action!=='remove'){
          filter='all';
          sessionFilters.delete(attachment.session);
        }
      }
      setChoices(snapshot.blocks);
      showRecordOptions(snapshot.blocks);
      search.setAvailable(snapshot.enabled&&!!find&&!searchDismissed);
      const retained=new Map(snapshot.blocks.map(block=>[block.sequence,block.revision]));
      const bookmarked=new Set(snapshot.bookmarked);
      const restored=new Set(snapshot.restored);
      navigationRows=[...snapshot.blocks].reverse().map(record=>({record,sequence:record.sequence,revision:record.revision,
        restored:restored.has(record.sequence),
        elapsed:commandDuration(snapshot.durations_ms?.[record.sequence]),
        slow:snapshot.durations_ms?.[record.sequence]>=1000,
        bookmarked:bookmarked.has(record.sequence),failed:commandFailed(record.exit)}));
      const saved=navigationAnchors.get(attachment.session);
      if(saved&&retained.get(saved.sequence)!==saved.revision)navigationAnchors.delete(attachment.session);
      if(rangeStart&&retained.get(rangeStart.sequence)!==rangeStart.revision)rangeStart=null;
      let anchor,anchorTop;
      const initial=chat&&!cards.size;
      const follow=chat&&(initial||followsLive());
      if(chat&&!follow&&displayedSequence&&filter==='all'&&!action){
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
      const newOutputs=[];
      for(const block of chat?snapshot.blocks:[...snapshot.blocks].reverse()){
        let card=cards.get(block.sequence);
        if(!card){
          card=makeCard(block,attachment,restored.has(block.sequence),snapshot.durations_ms?.[block.sequence]);
          cards.set(block.sequence,card);list.insertBefore(card,following);
          if(chat&&!unified&&block.output.text)newOutputs.push(card);
        }
        showBookmark(card,bookmarked.has(block.sequence));
        following=card;
      }
      bookmarkFilter.hidden=!snapshot.enabled;
      applyFilter();
      // Only position new nodes. Existing cards may have a selection or
      // a newer manual reading position from while this request was running.
      for(const card of newOutputs)showInitialOutput(card);
      if(initial)restorePosition();
      else if(follow)list.scrollTop=list.scrollHeight;
      else if(anchor&&!anchor.hidden)list.scrollTop+=anchor.getBoundingClientRect().top-anchorTop;
      displayedSequence=snapshot.blocks[0]?.sequence??null;
      status.textContent=changed&&action
        ?action==='clear'?'Completed blocks cleared.':action==='remove'?'Selected commands removed.':'Restored cleared completed blocks.'
        :!snapshot.enabled
        ?'Command blocks are available for local sessions opened with jsh.'
        :snapshot.blocks.length
          ?'Showing completed commands for this pane.'
          :'Waiting for a completed command reported by this local jsh.';
      if(action)attemptedSequence=previousDesired;
      loaded=true;
    }catch(error){
      if(request===reading&&getOwner()===attachment){
        if(!action)navigationRows=[];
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
          // The normal command status is hidden in Search. Keep the draft
          // and preedit intact, and report only this read's failure.
          if(commandSearchOpen&&tools.open)search.refreshFailed(reading.search,'Load failed. Press F5 to retry.');
          else search.suspend();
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
  bookmarkFilter.addEventListener('click',()=>setFilter(filter==='bookmarked'?'all':'bookmarked'));
  filterControl.addEventListener('change',()=>setFilter(filterControl.value));
  for(const [action,control] of Object.entries(navigationButtons)){
    control.addEventListener('click',()=>{if(!control.disabled)runNavigation(action);});
  }
  reviewForm.addEventListener('submit',freezeSelection);
  beforeSelect.addEventListener('change',reviewControls);
  afterSelect.addEventListener('change',reviewControls);
  reviewMarkdown.addEventListener('click',()=>void saveReview('markdown','md'));
  reviewJson.addEventListener('click',()=>void saveReview('json','json'));
  // These buttons can keep focus through a selection or pane change. Bind
  // a held press to identities only, without retaining the command text.
  function bindRecordButton(control,action,records=batchRecords){
    let pointer,space;
    const capture=()=>!control.disabled&&{owner,rows:records().map(({sequence,revision})=>({sequence,revision}))};
    function unchanged(press){
      if(!press||control.disabled||owner!==press.owner||getOwner()!==owner)return false;
      const rows=records();
      return rows.length>0&&rows.length===press.rows.length&&rows.every((row,i)=>sameRecord(row,press.rows[i]));
    }
    control.addEventListener('pointerdown',()=>{pointer=capture();});
    control.addEventListener('pointercancel',()=>{pointer=null;});
    control.addEventListener('click',event=>{
      if(event?.detail){
        const press=pointer;pointer=null;
        if(!unchanged(press))return;
      }
      return action();
    });
    // Native buttons activate on Space release. Keep Enter, accessibility
    // and programmatic clicks independent of any abandoned pointer press.
    control.addEventListener('keydown',event=>{
      if(event.key===' '&&!event.repeat&&!event.defaultPrevented)space=capture();
    });
    control.addEventListener('keyup',event=>{
      if(event.key!==' '||!space)return;
      if(!unchanged(space))event.preventDefault();
      space=null;
    });
  }
  const selected=()=>[...selectedRecords.values()];
  bindRecordButton(recordsMarkdown,()=>void saveRecords('markdown'),selected);
  bindRecordButton(recordsJson,()=>void saveRecords('json'),selected);
  bindRecordButton(collapseSelected,()=>foldSelected(false),selected);
  bindRecordButton(expandSelected,()=>foldSelected(true),selected);
  bindRecordButton(batchButton,()=>reviewCommandBatch());
  bindRecordButton(quickReview,()=>reviewCommandBatch());
  quickUndo.addEventListener('click',()=>{
    if(quickUndo.disabled)return;
    if(document.activeElement===quickUndo)returnToTerminal();
    void refreshList('undo-clear');
  });
  document.querySelector('#command-block-return').addEventListener('click',goLive);
  readingContext.addEventListener('click',()=>{
    const row=readingRecord;
    if(!row||!rememberCommandBlock(row))return;
    const card=searchCard(row);
    if(card&&!card.hidden)revealBlock(card,'top');
    showReadingContext();
  });
  function updateLatestLive(target){
    if(!atBottom())return;
    const field=latestOutput();
    if((!target||target===field)&&readingLatest!==readingOutput(field))showLiveState();
  }
  list.addEventListener('scroll',event=>{
    const target=event?.target;
    outputResize.scroll(target);
    if(!target||target===list)showLiveState();
    else if(target.dataset?.copyRegion==='output')updateLatestLive(target);
  },{capture:true,passive:true});
  list.addEventListener('wheel',event=>{
    if(event.deltaY&&!event.defaultPrevented&&!event.ctrlKey&&!event.metaKey&&list.scrollHeight>list.clientHeight)
      releaseNavigation();
  },{passive:true});
  list.addEventListener('touchmove',releaseNavigation,{passive:true});
  function jumpFailedCommand(reverse=false){
    if(!canBrowseBlocks())return false;
    const primary=reverse?'next-failed':'previous-failed';
    if(runNavigation(primary))return true;
    const rows=visibleNavigationRows();
    const wrap=reverse?rows.find(row=>row.failed):rows.findLast(row=>row.failed);
    if(!wrap)return false;
    const card=searchCard(wrap);
    if(!card||!rememberCommandBlock(wrap))return false;
    revealBlock(card,null);
    status.textContent=`Selected command ${wrap.sequence}.`;
    return true;
  }
  live.addEventListener('click',goLive);
  older.addEventListener('click',()=>navigateCommandBlocks('previous'));
  newer.addEventListener('click',()=>navigateCommandBlocks('next'));
  jumpFailed?.addEventListener('click',event=>{jumpFailedCommand(!!event?.shiftKey);});
  jumpBookmark?.addEventListener('click',event=>{navigateCommandBlocks(event?.shiftKey?'next-bookmark':'previous-bookmark');});
  findButton.addEventListener('click',toggleSearch);
  document.querySelector('#block-search-close')?.addEventListener('click',()=>{
    if(commandSearchOpen)closeSearch();
    else{search.suspend();tools.open=false;returnToTerminal();}
  });
  bindRecordButton(quickCopy,()=>copyCommands());
  bindRecordButton(removeSelected,()=>askClear(true));
  clearSelectionButton?.addEventListener('click',()=>clearSelection(true));
  blockBar?.addEventListener('keydown',event=>{
    if(event.defaultPrevented||event.isComposing||event.keyCode===229||event.ctrlKey||event.metaKey||
        event.shiftKey||event.altKey||event.key!=='Escape'||!chat||!canBrowseBlocks())return;
    event.preventDefault();
    if(event.repeat)return;
    if(selectedRecords.size)clearSelection(true);
    else goLive();
  });
  list.addEventListener('keydown',event=>{
    if(event.defaultPrevented||event.isComposing||event.keyCode===229||event.ctrlKey||event.metaKey||
        event.shiftKey||event.altKey||lines?.contains(event.target))return;
    if(event.key==='Escape'&&chat&&canBrowseBlocks()){
      event.preventDefault();
      if(event.repeat)return;
      if(selectedRecords.size)clearSelection(true);
      else goLive();
      return;
    }
    if(event.key!=='Delete'||!canRemove())return;
    const card=event.target?.closest?.('.command-block');
    if(!card||!batchRecords().some(record=>searchCard(record)===card))return;
    event.preventDefault();
    if(!event.repeat)askClear(true);
  });
  quickCompare.addEventListener('click',()=>comparePair());
  options.addEventListener('click',()=>{
    tools.open=!!tools.dataset.search||!tools.open;
    delete tools.dataset.search;
    commandSearchOpen=false;
  });
  tools.addEventListener('keydown',event=>{
    if(event.defaultPrevented||event.isComposing||event.keyCode===229||event.ctrlKey||event.metaKey||
        event.shiftKey||event.altKey||event.key!=='Escape'||!chat||!tools.open)return;
    event.preventDefault();
    if(event.repeat)return;
    if(commandSearchOpen)closeSearch();
    else{
      tools.open=false;
      comparisonNavigation.clearSearch();
      delete tools.dataset.search;
      delete tools.dataset.comparison;
      returnToTerminal();
    }
  });
  tools.addEventListener('toggle',()=>{
    options.setAttribute('aria-expanded',String(tools.open));
    if(!tools.open){
      comparisonNavigation.clearSearch();
      commandSearchOpen=false;delete tools.dataset.search;delete tools.dataset.comparison;
    }
  });
  return {updateOwner,setChatPresentation,openFromCommand,toggleSearch,navigateCommandBlocks,rememberPosition,restorePosition,
    regions,goLive,followOnSubmit,forget,
    canFilterOutput:()=>!!lines?.isOpen()||!!filterTarget(),toggleOutputFilter,
    filterOwns:target=>!!lines?.contains(target),
    filterBy:kind=>{if(canBrowseBlocks())setFilter(kind);},
    canFilter:()=>canBrowseBlocks()&&navigationRows.length>0,
    canClear,askClear,canRemove,canCopyOutput:()=>!!outputTarget(),copyOutput:()=>outputTarget()?.click(),
    canReviewBatch,reviewCommandBatch,refreshFailureControls,pageTranscript,canCopyCommands,copyCommands,
    canReviewRerun:()=>!!rerunTarget(),reviewRerun:reviewSelectedRerun,
    canAct:action=>!!commandAction(action),act:action=>commandAction(action)?.(),
    hasCurrentCommandBlock:()=>canBrowseBlocks()&&!!currentCommandBlock(),
    searchOwnsBookmark:target=>search.ownsBookmarkShortcut(target),
  };
}
