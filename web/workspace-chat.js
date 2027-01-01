import {bindFilterInput,compositionVisible} from './filter-input.js';
import {literalRanges} from './file-preview-source.js';
import {commandFailed} from './command-outcome.js';
import {installSendShortcut, notifyWorkspaceChange, registerWorkspaceView} from './workspace-views.js';

const decimal=value=>typeof value==='string'&&/^(0|[1-9][0-9]{0,19})$/.test(value)&&BigInt(value)<=0xffffffffffffffffn;
const chatId=id=>typeof id==='string'&&id.startsWith('jterm:api:')&&id.length<=4096;
const bounded=(value,max)=>typeof value==='string'&&value.length<=max;
const live=job=>['Starting','Running','Stopping'].includes(job?.state);
const recoverable=job=>['Failed','Cancelled','Interrupted'].includes(job?.state);
const sameJob=(a,b)=>a===b||!!(a&&b&&a.epoch===b.epoch&&a.sequence===b.sequence&&
  a.state===b.state&&a.user_text===b.user_text&&a.preview===b.preview);
const awaitingJob=view=>view.unconfirmed||live(view.job)||!sameJob(view.job,view.server.job)||
  recoverable(view.job)&&view.refreshPending;
const needsPoll=view=>live(view.job)||view.refreshPending;
const states=new Set(['Starting','Running','Stopping','Completed','Cancelled','Failed','Interrupted']);
const same=(a,b)=>a?.conversation===b?.conversation&&a?.generation===b?.generation;
const encoder=new TextEncoder();
const validTurns=turns=>Array.isArray(turns)&&turns.length<=100&&turns.length%2===0&&
  turns.every((turn,i)=>turn?.role===(i%2?'assistant':'user')&&bounded(turn.text,262144));
const equalTurns=(a,b)=>a?.length===b.length&&b.every((turn,i)=>a[i].role===turn.role&&a[i].text===turn.text);
const saveDelay=900;
const matchLimit=4096;

// Keep the complete original message, including the fences, for display and
// copying. Only closed, line-oriented fences expose a separate code action.
function codeRanges(text){
  const ranges=[];
  if(!text.includes('```')&&!text.includes('~~~'))return ranges;
  const fence=/^ {0,3}(`{3,}|~{3,})([^\r\n]*)(?:\r\n|\n|\r|$)/gm;
  let open,match;
  while(ranges.length<8&&(match=fence.exec(text))){
    const [,marker,info]=match;
    if(!open){
      if(marker[0]==='`'&&info.includes('`'))continue;
      const rawLang=info.trim().split(/\s+/)[0]??'';
      const lang=/^[a-z0-9_+.#-]{1,18}$/i.test(rawLang)?rawLang.toLowerCase():'';
      open={marker,start:fence.lastIndex,lang};
    }else if(marker.startsWith(open.marker)&&!info.trim()){
      if(open.start<match.index)ranges.push({start:open.start,end:match.index,lang:open.lang});
      open=null;
    }
  }
  return ranges;
}

function validPreview(block){
  return block&&typeof block.review_id==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(block.review_id)&&
    Number.isInteger(block.exit)&&block.exit>=-2147483648&&block.exit<=2147483647&&
    typeof block.truncated==='boolean'&&typeof block.redacted==='boolean'&&
    bounded(block.command,4096)&&!!block.command.trim()&&encoder.encode(block.command).length<=4096&&
    bounded(block.output,8192)&&encoder.encode(block.output).length<=8192;
}

export function validateChatJob(job,previous=null){
  if(!job||!decimal(job.epoch)||!decimal(job.sequence)||!states.has(job.state)||
     !bounded(job.user_text,65536)||!bounded(job.preview,65536)||typeof job.can_cancel!=='boolean'||
     (job.can_cancel&&!['Starting','Running'].includes(job.state))){
    throw new Error('Invalid API request snapshot.');
  }
  if(previous&&(BigInt(job.epoch)<BigInt(previous.epoch)||
     (job.epoch===previous.epoch&&(BigInt(job.sequence)<BigInt(previous.sequence)||
      job.user_text!==previous.user_text||!live(previous)&&previous.state!==job.state||
      job.sequence===previous.sequence&&!sameJob(job,previous))))){
    throw new Error('Stale API request snapshot.');
  }
  return job;
}

function validSharedContext(context){
  return context&&typeof context.cmd==='string'&&typeof context.output==='string'&&
    (context.cwd==null||typeof context.cwd==='string')&&Number.isInteger(context.exit_code)&&
    typeof context.truncated==='boolean';
}

function sameContext(a,b){
  return a===b||!!(a&&b&&a.cmd===b.cmd&&a.output===b.output&&a.cwd===b.cwd&&
    a.exit_code===b.exit_code&&a.truncated===b.truncated);
}

export function validateChatView(chat,expected=null){
  const identity=chat?.identity;
  if(!chatId(identity?.conversation)||!Number.isInteger(identity.generation)||identity.generation<=0||
     identity.generation>0xffffffff||(expected&&!same(identity,expected))||
     !decimal(chat.revision)||!decimal(chat.draft_revision)||!bounded(chat.draft,65536)||
     !bounded(chat.title,8192)||typeof chat.archived!=='boolean'||
     typeof chat.background_supported!=='boolean'||typeof chat.terminal_context!=='boolean'||typeof chat.has_older!=='boolean'||
     (chat.terminal_context?!validSharedContext(chat.shared_context):chat.shared_context!=null)||
     (chat.provider!=null&&!bounded(chat.provider,128))||
     (chat.provider_version!==undefined&&!bounded(chat.provider_version,64))||
     (chat.provider_configured!==undefined&&typeof chat.provider_configured!=='boolean')||!validTurns(chat.turns)){
    throw new Error('Invalid API conversation view.');
  }
  if(chat.job!==null)validateChatJob(chat.job);
  return chat;
}

export function installWorkspaceChat(document,invoke){
  if(!invoke)return;
  const byId=id=>document.getElementById(id);
  const root=byId('workspace-api'),panel=byId('chat-view');
  const select=byId('chat-select'),open=byId('chat-open'),create=byId('chat-new');
  const refresh=byId('chat-refresh'),more=byId('chat-more'),detach=byId('chat-detach');
  const draft=byId('chat-draft'),save=byId('chat-save'),send=byId('chat-send'),reload=byId('chat-reload');
  const history=byId('chat-history'),livePanel=byId('chat-live'),status=byId('chat-status');
  const jobStatus=byId('chat-job-status'),prompt=byId('chat-job-prompt'),preview=byId('chat-preview');
  const cancel=byId('chat-cancel'),thread=byId('chat-thread'),follow=byId('chat-follow');
  const older=byId('chat-older'),newer=byId('chat-newer'),latest=byId('chat-latest');
  const provider=byId('chat-provider'),shared=byId('chat-use-shared');
  const blockPanel=byId('chat-block'),include=byId('chat-block-include'),remove=byId('chat-block-remove');
  const suggest=byId('chat-block-suggest');
  const suggestSecondary=byId('chat-block-suggest-secondary');
  const savedContext=byId('chat-context'),sharedBlock=byId('chat-shared-block');
  const recovery=byId('chat-recovery'),retry=byId('chat-retry'),retryNote=byId('chat-retry-note');
  const question=byId('chat-recovery-prompt'),partial=byId('chat-partial-preview');
  const find=byId('chat-find'),findBar=byId('chat-find-bar'),query=byId('chat-find-query');
  const findPrev=byId('chat-find-prev'),findNext=byId('chat-find-next'),findCount=byId('chat-find-count');

  const matchCase=byId('chat-find-case'),wholeWord=byId('chat-find-word');
  const findInput=bindFilterInput(query,commitFind,findControls);

  function showSharedContext(context,expanded=false){
    savedContext.hidden=!context;
    savedContext.open=!!context&&expanded;
    sharedBlock.textContent=context?[
      'Exit '+context.exit_code+(context.truncated?' · truncated':''),
      context.cwd,context.cmd,context.output,
    ].filter(Boolean).join('\n'):'';
  }
  let request=0,active=null,busy=false,detaching=false,cursor=null,catalogLoaded=false,composing=null;
  let messages=[],matches=[],matchIndex=0,limited=false,term='',copyTicket=0;

  function canReview(view){
    const job=view?.job;
    return recoverable(job)&&sameJob(job,view.server.job)&&!view.pages.length&&!view.block&&
      !view.server.archived&&!view.conflict&&!view.refreshPending&&!view.saving&&
      !busy&&!composing&&!!job.user_text.trim()&&(!draft.value||draft.value===job.user_text)&&
      encoder.encode(job.user_text).length<=65536;
  }

  function recoveryControls(view){
    const job=view?.job;
    recovery.hidden=!recoverable(job)||!!view.pages.length;
    retry.disabled=recovery.hidden||!canReview(view);
    if(recovery.hidden)return;
    const warning=job.state==='Interrupted'?'The provider may have received this request. ':'';
    const note=view.conflict?'Resolve the draft conflict before retrying.':
      view.server.archived?'Restore this conversation before retrying.':
      draft.value&&draft.value!==job.user_text?'Your current draft is safe. Send or clear it before retrying.':
      !job.user_text.trim()||encoder.encode(job.user_text).length>65536?'This question cannot be restored as a draft.':
      view.retry?'Review the draft before sending.':
      'Review the question in the draft before sending. One-time command attachments are omitted.';
    if(retryNote.textContent!==warning+note)retryNote.textContent=warning+note;
  }

  function showBlock(block){
    if(active)active.block=block?.review_id;
    blockPanel.hidden=!block;
    include.checked=false;
    byId('chat-block-command').textContent=block?.command??'';
    byId('chat-block-output').textContent=block?.output??'';
    byId('chat-block-output-label').hidden=byId('chat-block-output').hidden=!block?.output;
    byId('chat-block-exit').textContent=block?'Exit '+block.exit:'';
    byId('chat-block-note').textContent=block?[
      block.truncated?'Showing the first 8 KiB.':'',block.redacted?'Likely secrets were masked.':'',
      'Check for sensitive text. The attachment is dropped when you switch chats or detach.',
    ].filter(Boolean).join(' '):'';
    suggest.textContent=block?(commandFailed(block.exit)?'Why did this command fail?':'Explain this command.'):'';
    if(suggestSecondary){
      const secondary=block?(commandFailed(block.exit)?'Suggest a fix.':block.output?'Summarize this output.':''):'';
      suggestSecondary.textContent=secondary;
      if(suggestSecondary.dataset)suggestSecondary.dataset.available=secondary?'true':'';
    }
    thread.scrollTop=0;
  }

  async function call(action){
    const id=++request;
    if(id>0xffffffff)throw new Error('API conversation request counter exhausted.');
    const receipt=await invoke('workspace_chat',{request:id,action});
    if(receipt?.request!==id)throw new Error('Stale API conversation receipt.');
    return receipt.value;
  }

  function controls(){
    // Switch the catalog and conversation together. A detach may still be
    // refreshing the catalog after the host has released the active view.
    panel.hidden=!active;
    byId('chat-catalog').hidden=!!active;
    refresh.disabled=create.disabled=busy||!!active;
    more.disabled=refresh.disabled||!cursor;
    select.disabled=refresh.disabled||!select.options.length;
    open.disabled=select.disabled||!select.value;
    const blocked=busy||!!composing;
    detach.disabled=reload.disabled=blocked||!active;
    draft.disabled=!active||active.server.archived||detaching;
    save.disabled=blocked||draft.disabled||active.edited===active.saved;
    send.disabled=blocked||draft.disabled||active.conflict||awaitingJob(active)||!active.server.background_supported||
      active.server.provider_configured===false||!draft.value.trim();
    include.disabled=remove.disabled=busy||!active?.block;
    suggest.hidden=!active?.block||!!draft.value||busy;
    if(suggestSecondary)suggestSecondary.hidden=suggest.hidden||!suggestSecondary.dataset?.available;
    send.textContent=active?.block?(include.checked?'Send with output':'Send with command'):
      active?.retry?'Retry message':'Send message';
    recoveryControls(active);
    cancel.hidden=!live(active?.job);
    cancel.disabled=busy||!active?.job?.can_cancel;
    byId('chat-conflict').hidden=!active?.conflict;
    shared.disabled=blocked||!active?.conflict;
    byId('chat-pages').hidden=!active?.server.has_older&&!active?.pages.length;
    older.disabled=busy||!active||active.next===null;
    newer.hidden=latest.hidden=!active?.pages.length;
    newer.disabled=latest.disabled=follow.disabled=busy;
    const position=active?.pages.length??0;
    const label=position?'History · '+position:'Latest messages';
    if(byId('chat-page').textContent!==label)byId('chat-page').textContent=label;
  }

  function work(task){
    if(busy)return;
    busy=true;controls();
    // Let an admitted autosave finish before changing views or submitting.
    // An intervening edit is checked against the original Send gesture.
    const view=active;
    if(view){
      view.readVersion++;
      clearTimeout(view.delayed);
    }
    const run=async()=>{
      if(view?.saving)await view.saving;
      await task();
    };
    return run().catch(error=>{status.textContent=String(error?.message??error);})
      .finally(()=>{
        busy=false;
        if(active){syncPolling(active);scheduleSave(active);}
        controls();
      });
  }

  function node(tag,text){
    const item=document.createElement(tag);
    if(text!==undefined)item.textContent=text;
    return item;
  }

  async function list(before=null){
    const reply=await call({operation:'list',before});
    if(reply?.kind!=='catalog'||!Array.isArray(reply.rows)||reply.rows.length>32||
       !(reply.next_before===null||decimal(reply.next_before))||
       reply.rows.some(row=>!chatId(row?.id)||!bounded(row.title,8192))){
      throw new Error('Invalid API conversation catalog receipt.');
    }
    let preferred=select.value;
    if(!preferred&&!catalogLoaded&&before===null){
      try{preferred=document.defaultView?.localStorage?.getItem('aether.chat-last-id');}
      catch{/* The catalog works without local storage. */}
    }
    cursor=reply.next_before;catalogLoaded=true;
    const options=reply.rows.map(row=>{
      const option=node('option',row.title||'Untitled conversation');option.value=row.id;
      return option;
    });
    select.replaceChildren(...options);
    if(options.some(option=>option.value===preferred))select.value=preferred;
    status.textContent=options.length?'':cursor?'Use Next page to continue.':'No API conversations on this page.';
  }

  function followTail(){
    if(!active?.following||active.block||!thread.clientHeight||!findBar.hidden&&matches.length)return;
    thread.scrollTop=thread.scrollHeight;
    follow.hidden=true;
  }
  thread.addEventListener('scroll',()=>{
    if(!active||active.block||!thread.clientHeight||active.pages.length)return;
    active.following=thread.scrollHeight-thread.scrollTop-thread.clientHeight<8;
    follow.hidden=active.following;
  });
  const Observer=document.defaultView?.ResizeObserver;
  if(Observer)new Observer(followTail).observe(thread);

  async function copyText(text,what,current){
    const view=active;
    if(!view||!current())return;
    const ticket=++copyTicket,previous=status.textContent;
    if(!text||text.includes('\0')||encoder.encode(text).length>1024*1024){
      status.textContent='This text cannot be copied to the clipboard.';
      return;
    }
    let result=what+' copied.';
    try{await invoke('copy_terminal_text',{text});}
    catch{result='Could not copy to the clipboard.';}
    if(active===view&&ticket===copyTicket&&current()&&status.textContent===previous)status.textContent=result;
  }

  function messageButton(message,label,range){
    const button=node('button',label);
    button.type='button';
    button.className=range?'chat-copy-code':'chat-copy-message';
    button.addEventListener('click',()=>copyText(
      range?message.text.slice(range.start,range.end):message.text,
      range?'Code':'Message',()=>messages.includes(message)));
    return button;
  }

  // Keep one mark per matching message, nested within any code fence.
  // Copy always uses the untouched message offsets.
  function paint(message,hit){
    if(message.hit===hit)return;
    message.hit=hit;
    message.mark=null;
    const {body,text,ranges}=message;
    const children=[];
    function segment(start,end,code=false){
      if(start>=end)return;
      const parts=[];
      if(hit&&start<hit.end&&end>hit.start){
        if(start<hit.start)parts.push(text.slice(start,hit.start));
        const mark=node('mark',text.slice(Math.max(start,hit.start),Math.min(end,hit.end)));
        message.mark??=mark;
        parts.push(mark);
        if(end>hit.end)parts.push(text.slice(hit.end,end));
      }else parts.push(text.slice(start,end));
      if(code){
        const block=node('code');
        block.append(...parts);
        children.push(block);
      }else children.push(...parts);
    }
    let start=0;
    for(const range of ranges){
      segment(start,range.start);
      segment(range.start,range.end,true);
      start=range.end;
    }
    segment(start,text.length);
    body.replaceChildren(...children);
  }

  function findControls(){
    findPrev.disabled=findNext.disabled=findInput.composing||matches.length<2;
    matchCase.disabled=wholeWord.disabled=findInput.composing;
  }

  function showMatch(index,navigate=true){
    if(matches.length){
      matches[matchIndex].message.article.classList.remove('chat-match-current');
      matchIndex=(index+matches.length)%matches.length;
      const hit=matches[matchIndex],{message}=hit;
      paint(message,hit);
      message.article.classList.add('chat-match-current');
      if(thread.clientHeight){
        const mark=message.mark.getBoundingClientRect(),box=thread.getBoundingClientRect();
        thread.scrollTop+=mark.top-box.top-Math.max(0,(thread.clientHeight-mark.height)/2);
        if(navigate)message.mark.scrollIntoView?.({block:'nearest',inline:'nearest'});
      }
    }
    updateFindCount();
  }

  function updateFindCount(){
    findControls();
    findCount.textContent=matches.length?(matchIndex+1)+' / '+matches.length+(limited?'+':''):
      term?'No matches':'';
  }

  function searchPage(start=0){
    if(!start){
      matches=[];
      limited=false;
      matchIndex=0;
    }
    const keepMatch=matches.length>0;
    for(let i=start;i<messages.length;i++){
      const message=messages[i];
      if(message.hit)message.article.classList.remove('chat-match-current');
      const first=matches.length;
      if(term&&!limited){
        for(const {start,end} of literalRanges(message.text,term,matchCase.checked,wholeWord.checked)){
          if(matches.length===matchLimit){limited=true;break;}
          matches.push({message,start,end});
        }
      }
      paint(message,matches[first]??null);
    }
    // Appending results must not scroll the reader back to a previous hit.
    if(keepMatch)updateFindCount();
    else showMatch(0,false);
  }

  function commitFind(){
    if(findBar.hidden)return;
    const value=query.value.slice(0,256);
    if(value===term){findControls();return;}
    term=value;
    searchPage();
  }

  function renderTurns(turns,append=false){
    const start=append?messages.length:0;
    const added=turns.slice(start).map(turn=>{
      const article=node('article'),heading=node('div'),body=node('pre');
      const message={article,body,text:turn.text,ranges:codeRanges(turn.text)};
      article.className=turn.role==='user'?'chat-user':'chat-assistant';
      heading.className='chat-message-heading';
      heading.append(node('strong',turn.role==='user'?'You':'Assistant'),messageButton(message,'Copy message'));
      message.ranges.forEach((range,index)=>{
        const base=message.ranges.length>1?'Copy code '+(index+1):'Copy code';
        const label=range.lang?`${base} (${range.lang})`:base;
        heading.append(messageButton(message,label,range));
      });
      article.append(heading,body);
      return message;
    });
    const articles=added.map(message=>message.article);
    if(start){
      messages.push(...added);
      history.append(...articles);
    }else{
      messages=added;
      history.replaceChildren(...articles);
    }
    searchPage(start);
  }

  async function historyPage(view,before){
    const reply=await call({operation:'history',identity:view.identity,before});
    const next=reply?.next_before;
    if(reply?.kind!=='history'||!same(reply.identity,view.identity)||!validTurns(reply.turns)||
       !(next===null||decimal(next)&&reply.turns.length&&(!before||BigInt(next)<BigInt(before)))){
      throw new Error('Invalid API history page.');
    }
    return reply;
  }

  // Keep the latest request context intact. Only the displayed older page
  // and a stack of exclusive decimal cursors are retained for navigation.
  async function readPage(view,direction){
    const pages=view.pages.slice();
    let before=view.next;
    if(direction==='newer'){
      pages.pop();
      if(!pages.length){showLatest(view);return;}
      before=pages.at(-1);
    }else{
      if(before===undefined){
        const head=await historyPage(view,null);
        if(!equalTurns(view.server.turns,head.turns)){
          throw new Error('Shared history changed. Reload this conversation to browse earlier messages.');
        }
        before=head.next_before;
      }
      if(before===null){
        view.next=null;
        status.textContent='No earlier messages are available in this Workspace.';
        return;
      }
      pages.push(before);
    }
    const page=await historyPage(view,before);
    if(active!==view)return;
    if(!page.turns.length)throw new Error('History changed. Reload this conversation.');
    view.pages=pages;
    view.next=page.next_before;
    view.following=false;
    follow.hidden=true;
    renderTurns(page.turns);
    renderJob(view);
    if(!matches.length)thread.scrollTop=direction==='older'?thread.scrollHeight:0;
  }

  function showLatest(view){
    if(view.pages.length)renderTurns(view.server.turns);
    view.pages=[];
    view.next=undefined;
    view.following=true;
    controls();
    renderJob(view);
    followTail();
  }

  function renderJob(view){
    const job=view.job;
    const previous=recoverable(job)&&!view.pages.length?job:null;
    question.textContent=previous?.user_text??'';
    partial.textContent=previous?.preview??'';
    byId('chat-partial').hidden=!partial.textContent;
    byId('chat-copy-question').disabled=!question.textContent;
    recoveryControls(view);
    livePanel.hidden=!live(job)||!!view.pages.length;
    if(!job){jobStatus.textContent=prompt.textContent=preview.textContent='';return;}
    const label={
      Starting:'Request accepted by the Workspace host.',
      Running:'Streaming from the Workspace host.',
      Stopping:'Waiting for the host to stop the request.',
      Completed:'Request completed.',
      Cancelled:'Request cancelled.',
      Failed:'API request failed.',
      Interrupted:'API request was interrupted.',
    }[job.state];
    if(jobStatus.textContent!==label)jobStatus.textContent=label;
    const userText=live(job)?job.user_text:'',previewText=live(job)?job.preview:'';
    if(prompt.textContent!==userText)prompt.textContent=userText;
    const text=preview.firstChild;
    if(preview.textContent!==previewText){
      // Appending to the text node leaves an in-progress selection intact.
      if(text?.nodeType===3 && text===preview.lastChild && previewText.startsWith(text.data)){
        text.appendData(previewText.slice(text.length));
      }else preview.textContent=previewText;
    }
    followTail();
  }

  function applyChat(view,chat,replaceDraft,confirmed=false){
    if(active!==view)return;
    const previous=view.server;
    if(previous&&(BigInt(chat.revision)<BigInt(previous.revision)||BigInt(chat.draft_revision)<BigInt(previous.draft_revision))){
      throw new Error('Stale API conversation revision.');
    }
    if(chat.job)validateChatJob(chat.job,view.job);
    if(!sameJob(chat.job,view.job)||!sameContext(previous?.shared_context,chat.shared_context)||
       chat.archived||chat.draft!==chat.job?.user_text)view.retry=false;
    if(!replaceDraft&&!confirmed&&previous&&chat.draft_revision!==previous.draft_revision&&
       (composing||chat.draft!==draft.value)&&chat.draft!==previous.draft){
      view.conflict=true;
      clearTimeout(view.delayed);
    }
    byId('chat-title').textContent=chat.title||'Untitled conversation';
    if(!previous||!sameContext(previous.shared_context,chat.shared_context)){
      showSharedContext(chat.shared_context,!!previous);
    }
    if(view.block&&(chat.terminal_context||chat.turns.length||chat.job||chat.archived||
       !confirmed&&previous&&chat.draft_revision!==previous.draft_revision))showBlock(null);
    provider.textContent=chat.archived?'Archived conversation. Restore it to resume editing.':
      !chat.background_supported?'Update the Workspace host before sending.':
      chat.provider_configured===false?'Drafts only. Choose an AI provider in Settings or set AETHER_AI_PROVIDER at launch.':'';
    provider.hidden=!provider.textContent;
    draft.placeholder=provider.hidden?'Write a message…  Ctrl+Enter to send':'Write a draft…';
    send.title=chat.provider?'Send to '+chat.provider:'';
    if(chat.provider&&!chat.archived&&chat.background_supported){
      provider.hidden=false;
      provider.textContent='Send to '+chat.provider;
      provider.className='configured';
    }else provider.className='';
    if(previous&&previous.provider_version!==chat.provider_version)include.checked=false;
    const changed=!equalTurns(previous?.turns,chat.turns);
    view.server=chat;
    view.job=chat.job;
    if(changed&&!view.pages.length){
      view.next=undefined;
      // A reply can finish while the reader is selecting text or copying
      // code. Preserve those nodes only for an unchanged conversation prefix.
      const appended=previous&&equalTurns(previous.turns,chat.turns.slice(0,previous.turns.length));
      renderTurns(chat.turns,appended);
    }
    if(replaceDraft&&draft.value!==chat.draft)draft.value=chat.draft;
    renderJob(view);
    if(changed)followTail();
  }

  async function choose(action){
    status.textContent='Opening from the Workspace host…';
    const reply=await call(action);
    if(reply?.kind!=='chat')throw new Error('Missing API conversation receipt.');
    const {block_preview:block,...chat}=validateChatView(reply.chat);
    if(action.block?(!validPreview(block)||chat.terminal_context||chat.archived||chat.turns.length||chat.draft||chat.job):block!=null){
      throw new Error('Invalid command review. Open the conversation again.');
    }
    if(action.conversation&&chat.identity.conversation!==action.conversation){
      throw new Error('API conversation selection changed.');
    }
    const view={identity:chat.identity,server:null,job:null,edited:0,saved:0,polling:false,
      refreshPending:!!chat.job&&!live(chat.job),timer:null,readVersion:0,
      conflict:false,saving:null,delayed:null,pages:[],following:true};
    active=view;
    applyChat(view,chat,true);
    if(block)showBlock(block);
    byId('chat-feedback').append(status);
    panel.hidden=false;
    follow.hidden=true;
    if(!block)followTail();
    status.textContent='';
    notifyWorkspaceChange(document);
  }

  function draftReceipt(message){
    if(composing)composing.previousStatus=message;
    status.textContent=composing?preeditHint:message;
  }

  async function acknowledgeDraft(view,text,edited){
    if(text.length>65536||encoder.encode(text).length>65536)throw new Error('The draft exceeds 64 KiB.');
    const revision=view.server.draft_revision;
    const reply=await call({operation:'save',identity:view.identity,revision,text});
    if(active!==view)return;
    if(reply?.kind!=='chat')throw new Error('Missing durable draft receipt.');
    const chat=validateChatView(reply.chat,view.identity);
    if(chat.draft!==text||BigInt(chat.draft_revision)<=BigInt(revision)){
      throw new Error('The Workspace host did not confirm the requested draft.');
    }
    applyChat(view,chat,false,true);
    view.saved=edited;
    view.conflict=false;
    draftReceipt(view.edited===edited?'Draft saved.':'Earlier draft saved. New edits are pending.');
  }

  function scheduleSave(view,delay=saveDelay){
    clearTimeout(view.delayed);
    if(active!==view||busy||composing||view.saving||view.conflict||view.server.archived||
       view.edited===view.saved||view.failedEdit===view.edited)return;
    const saveNow=()=>{
      if(active!==view||busy||composing||view.saving||view.server.archived||view.conflict||view.edited===view.saved)return;
      const edited=view.edited;
      view.readVersion++;
      view.saving=acknowledgeDraft(view,draft.value,edited);
      controls();
      view.saving.catch(error=>{
        view.failedEdit=edited;
        if(active===view)status.textContent=String(error?.message??error);
      }).finally(()=>{
        view.saving=null;
        if(active===view){controls();scheduleSave(view);}
      });
    };
    // On hide, admit the write before WebKit suspends the window's timers.
    // The local host still decides whether the revision is current.
    if(delay)view.delayed=setTimeout(saveNow,delay);
    else saveNow();
  }

  async function reloadChat(view,version=null){
    const reply=await call({operation:'reload',identity:view.identity});
    if(active!==view||(version!==null&&version!==view.readVersion))return;
    if(reply?.kind!=='chat')throw new Error('Missing API conversation reload receipt.');
    applyChat(view,validateChatView(reply.chat,view.identity),!composing&&view.edited===view.saved);
    view.refreshPending=false;
    view.unconfirmed=false;
    // Cancel and fast completions can go directly to a final snapshot
    // without an observe call. Refresh the sidebar on either path.
    notifyWorkspaceChange(document);
  }

  async function submit(view,text,edited,block,context,job){
    const destination=view.server.provider_version;
    if(view.edited===edited&&view.edited!==view.saved)await acknowledgeDraft(view,text,edited);
    if(destination!==view.server.provider_version){
      status.textContent='AI settings changed. Review the selected provider before sending again.';
      return;
    }
    if(!sameContext(context,view.server.shared_context)||view.block!==block?.review_id){
      status.textContent='Terminal context changed. Review the conversation before sending again.';
      return;
    }
    if(!sameJob(job,view.job)||awaitingJob(view)){
      status.textContent='The previous request changed. Review the conversation before sending again.';
      return;
    }
    if(composing){status.textContent=preeditHint;return;}
    if(active!==view||view.edited!==edited||view.conflict||text!==draft.value||view.server.archived||
       view.server.provider_configured===false||!view.server.background_supported){
      status.textContent='The draft changed while saving. Select Send message for the updated draft.';
      return;
    }
    status.textContent='Waiting for Workspace host admission…';
    // If admission succeeds but delivery of its receipt fails, consult the
    // host before allowing another Send. Refreshing never repeats a request.
    view.unconfirmed=true;
    view.refreshPending=true;
    const reply=await call({
      operation:'send',identity:view.identity,text,...(block?{block}:{}),
      ...(destination?{provider_version:destination}:{}),
      revision:view.server.revision,draft_revision:view.server.draft_revision,
    });
    if(active!==view)return;
    if(reply?.kind!=='job'||!same(reply.identity,view.identity))throw new Error('Missing API execution receipt.');
    const admitted=validateChatJob(reply.job,view.job);
    if(admitted.user_text!==text||view.job&&admitted.epoch===view.job.epoch){
      throw new Error('The API receipt did not confirm this message. Reload before sending again.');
    }
    view.job=admitted;
    view.unconfirmed=false;
    view.retry=false;
    if(block)showBlock(null);
    // Admission consumed exactly this persisted revision. Never clear a
    // later edit, even if it contains the same text.
    if(view.edited===edited&&!composing)draft.value='';
    view.refreshPending=!live(view.job);
    closeFind();
    showLatest(view);
    draftReceipt('Request admitted by the Workspace host.');
    notifyWorkspaceChange(document);
  }

  function clearBurst(view){
    if(view.burstTimer!=null){
      clearTimeout(view.burstTimer);
      view.burstTimer=null;
    }
  }

  function syncPolling(view){
    if(active===view&&needsPoll(view)){
      if(view.timer===null)view.timer=setInterval(()=>{if(!document.hidden)void poll(view);},200);
    }else{
      if(view.timer!==null){
        clearInterval(view.timer);
        view.timer=null;
      }
      clearBurst(view);
    }
  }

  async function poll(view){
    if(busy||view.saving||view.polling||active!==view||!needsPoll(view))return;
    clearBurst(view);
    view.polling=true;
    const version=view.readVersion;
    const previousPreviewLen=view.job?.preview?.length??0;
    let shouldBurst=false;
    try{
      if(view.refreshPending){
        await reloadChat(view,version);
        return;
      }
      const reply=await call({operation:'observe',identity:view.identity});
      if(active!==view||version!==view.readVersion)return;
      if(reply?.kind!=='job'||!same(reply.identity,view.identity))throw new Error('Invalid API observation receipt.');
      view.job=validateChatJob(reply.job,view.job);
      renderJob(view);
      if(!live(view.job)){
        view.refreshPending=true;
        await reloadChat(view,version);
      }else if(view.job.state==='Running'&&(view.job.preview?.length??0)>previousPreviewLen&&!document.hidden){
        shouldBurst=true;
      }
    }catch(error){
      if(active===view&&version===view.readVersion)status.textContent=String(error?.message??error);
    }finally{
      view.polling=false;
      syncPolling(view);
      if(shouldBurst&&active===view&&needsPoll(view)&&view.burstTimer==null){
        view.burstTimer=setTimeout(()=>{
          view.burstTimer=null;
          if(!document.hidden)void poll(view);
        },90);
      }
      if(active===view)controls();
    }
  }

  async function release(){
    const view=active;
    // The user may have started composing while work() waited for autosave.
    // Check before disabling the editor, which itself can end preedit.
    if(composing){status.textContent=preeditHint;return;}
    if(view.conflict)throw new Error('Resolve the draft conflict before switching conversations.');
    detaching=true;controls();
    if(view.edited!==view.saved)await acknowledgeDraft(view,draft.value,view.edited);
    if(composing){status.textContent=preeditHint;return;}
    if(view.edited!==view.saved){
      status.textContent='Save your newer edits before detaching.';return;
    }
    const reply=await call({operation:'detach',identity:view.identity});
    if(reply?.kind!=='ack')throw new Error('API conversation detach could not be confirmed.');
    if(view.block)showBlock(null);
    showSharedContext(null);
    active=null;composing=null;syncPolling(view);history.replaceChildren();draft.value='';
    messages=[];closeFind();
    question.textContent=partial.textContent=retryNote.textContent='';
    prompt.textContent=preview.textContent=jobStatus.textContent='';
    byId('chat-main').append(status);
    status.textContent='';
    notifyWorkspaceChange(document);
  }

  document.addEventListener?.('aether-ai-settings',()=>{
    if(!active)return;
    include.checked=false;
    active.retry=false;
    active.readVersion++;
    active.refreshPending=true;
    syncPolling(active);
  });
  registerWorkspaceView(document,'Api',{
    current:()=>active?.identity.conversation,
    renamed(id){
      catalogLoaded=false;
      if(!active||active.identity.conversation!==id)return;
      active.readVersion++;
      active.refreshPending=true;
      syncPolling(active);
    },
    open(id,_generation,_origin,block){
      if(busy){status.textContent='Wait for the current conversation action to finish.';return;}
      if(composing){status.textContent=preeditHint;return;}
      if(id&&active?.identity.conversation===id)return;
      return work(async()=>{
        if(active){
          try{await release();}finally{detaching=false;}
          if(active)return;
        }
        await choose(id?{operation:'open',conversation:id}:{operation:'create',...(block?{block}:{})});
      });
    },
  });
  installSendShortcut(draft,send);
  function openFind(){
    if(!active)return;
    findBar.hidden=false;
    find.setAttribute('aria-expanded','true');
    query.focus();
    query.select();
    query.scrollIntoView?.({block:'nearest',inline:'nearest'});
  }
  function closeFind(){
    findInput.reset();
    term=query.value='';
    matchCase.checked=wholeWord.checked=false;
    if(findBar.hidden)return;
    findBar.hidden=true;
    find.setAttribute('aria-expanded','false');
    searchPage();
  }
  function dismissFind(){closeFind();find.focus();}
  findBar.hidden=true;
  find.addEventListener('click',()=>findBar.hidden?openFind():dismissFind());
  findPrev.addEventListener('click',()=>{if(!findPrev.disabled)showMatch(matchIndex-1);});
  findNext.addEventListener('click',()=>{if(!findNext.disabled)showMatch(matchIndex+1);});
  byId('chat-find-close').addEventListener('click',dismissFind);
  for(const field of [matchCase,wholeWord])field.addEventListener('change',()=>{
    if(!findInput.composing)searchPage();
  });
  panel.addEventListener('keydown',event=>{
    if(event.defaultPrevented||event.isComposing||findInput.composing||composing||event.keyCode===229||
       event.altKey||event.metaKey)return;
    const {key,ctrlKey,shiftKey,target}=event;
    if(ctrlKey&&!shiftKey&&key.toLowerCase()==='f'){
      event.preventDefault();
      if(!event.repeat)openFind();
    }else if(!ctrlKey&&!findBar.hidden&&key==='Escape'){
      event.preventDefault();
      dismissFind();
    }else if(!ctrlKey&&(key==='F3'||key==='Enter'&&target===query)){
      event.preventDefault();
      if(event.repeat)return;
      if(findBar.hidden||!term)openFind();
      else showMatch(matchIndex+(shiftKey?-1:1));
    }else if(ctrlKey&&!shiftKey&&target===query&&(key==='Home'||key==='End')){
      event.preventDefault();
      showMatch(key==='Home'?0:matches.length-1);
    }
  });
  function copyPrevious(key,label){
    const job=active?.job;
    if(recovery.hidden||!recoverable(job))return;
    return copyText(job[key],label,()=>!recovery.hidden&&sameJob(job,active?.job));
  }
  byId('chat-copy-question').addEventListener('click',()=>copyPrevious('user_text','Question'));
  byId('chat-copy-partial').addEventListener('click',()=>copyPrevious('preview','Preview'));
  retry.addEventListener('click',()=>{
    const view=active;
    if(!canReview(view))return;
    // Review only prepares the original question. Never reconstruct a
    // command attachment from a transcript, or send on the user's behalf.
    if(!draft.value){
      draft.value=view.job.user_text;
      draft.dispatchEvent(new Event('input'));
    }
    if(view.server.terminal_context)savedContext.open=true;
    view.retry=true;
    status.textContent='Review the question and any saved context before sending.';
    controls();
    draft.focus();
  });
  include.addEventListener('change',controls);
  remove.addEventListener('click',()=>{
    if(!busy&&active?.block){showBlock(null);controls();draft.focus();}
  });
  function applySuggestion(button){
    if(!active?.block||busy||draft.value||composing||!button?.textContent)return;
    draft.value=button.textContent;
    draft.dispatchEvent(new Event('input'));
    draft.focus();
  }
  suggest.addEventListener('click',()=>applySuggestion(suggest));
  suggestSecondary?.addEventListener?.('click',()=>applySuggestion(suggestSecondary));
  root.hidden=false;
  root.addEventListener('toggle',()=>{
    if(root.open&&!catalogLoaded&&!active&&!busy)void work(()=>list());
    if(!root.open&&active)scheduleSave(active,0);
  });
  document.addEventListener?.('visibilitychange',()=>{
    if(document.hidden&&active)scheduleSave(active,0);
  });
  document.defaultView?.addEventListener('pagehide',()=>{
    if(active)scheduleSave(active,0);
  });
  refresh.addEventListener('click',()=>work(()=>list()));
  more.addEventListener('click',()=>work(()=>list(cursor)));
  select.addEventListener('change',controls);
  async function switchView(button,task){
    if(busy)return;
    const previous=active;
    await work(task);
    // Disabled controls can keep focus or release it to the body in WebKit.
    // Wait until controls() has enabled the new view. If the user focused
    // another surface during the request, leave their keyboard there.
    if(previous===active||!root.open||busy||
       (document.activeElement!==button&&document.activeElement!==document.body))return;
    const target=active?(draft.disabled?detach:draft):(select.disabled?create:select);
    // Native focus also reveals the caret inside a long restored draft.
    target.focus();
    target.scrollIntoView?.({block:'nearest',inline:'nearest'});
  }
  open.addEventListener('click',()=>switchView(open,()=>choose({operation:'open',conversation:select.value})));
  create.addEventListener('click',()=>switchView(create,()=>choose({operation:'create'})));
  older.addEventListener('click',()=>work(()=>readPage(active,'older')));
  newer.addEventListener('click',()=>work(()=>readPage(active,'newer')));
  latest.addEventListener('click',()=>showLatest(active));
  follow.addEventListener('click',()=>{closeFind();showLatest(active);});
  shared.addEventListener('click',()=>{
    if(!active?.conflict||busy||composing)return;
    draft.value=active.server.draft;
    active.saved=active.edited;
    active.conflict=false;
    active.retry=false;
    status.textContent='Shared draft loaded.';
    controls();draft.focus();
  });
  save.addEventListener('click',()=>work(async()=>{
    if(!composing&&active.edited!==active.saved)await acknowledgeDraft(active,draft.value,active.edited);
  }));
  reload.addEventListener('click',()=>work(async()=>{
    if(composing)return;
    await reloadChat(active);
    if(!composing&&active.edited===active.saved)status.textContent='Conversation reloaded.';
  }));
  detach.addEventListener('click',()=>switchView(detach,async()=>{
    try{await release();}finally{detaching=false;}
    if(!active){
      await list();
      status.textContent='Conversation detached.';
    }
  }));
  // Avoid turning a click on a disabled button into a submission when
  // the pointer press blurs the editor and ends preedit before click.
  for(const button of [send,save,detach,reload,shared,retry]){
    button.addEventListener('pointerdown',event=>{
      if(composing)event.preventDefault();
    });
  }
  const preeditHint='Finish composing or edit the draft to resume saving.';
  function startPreedit(before){
    composing={before,start:draft.selectionStart,end:draft.selectionEnd,previousStatus:status.textContent};
    if(active)clearTimeout(active.delayed);
    controls();
  }
  function editDraft(){
    const previous=composing;
    composing=null;
    if(!active)return;
    if(draft.value!==previous?.before){
      active.retry=false;
      active.edited++;
      status.textContent=encoder.encode(draft.value).length>65536?'The draft exceeds 64 KiB.':'Draft has unsaved edits.';
    }else if(status.textContent===preeditHint)status.textContent=previous.previousStatus;
    controls();
    scheduleSave(active);
  }
  draft.addEventListener('compositionstart',()=>startPreedit(draft.value));
  draft.addEventListener('compositionend',event=>{
    // GTK can leave phonetic text in the field until a later input.
    // Neither focus loss nor a timeout confirms that text as a draft.
    if(!composing)return;
    if(!compositionVisible(draft,composing,event.data)){
      composing.ended=draft.value;
      composing.commit=event.data;
      status.textContent=preeditHint;
      return;
    }
    editDraft();
  });
  draft.addEventListener('blur',()=>{
    if(!composing)return;
    if(composing.before===draft.value)editDraft();
    else status.textContent=preeditHint;
  });
  draft.addEventListener('input',event=>{
    // Some IMEs omit isComposing on the first insert after compositionstart.
    const firstInsert=composing&&composing.value===undefined&&composing.ended===undefined&&
      (!event.inputType||event.inputType==='insertText');
    if(!event.isComposing&&!firstInsert&&(!composing||event.inputType!=='insertCompositionText')){
      // A repeated input without an edit can still contain preedit.
      if(composing&&composing.value===draft.value&&draft.value!==composing.before&&
         event.inputType!=='insertFromComposition')return;
      return editDraft();
    }
    if(!composing)startPreedit();
    composing.value=draft.value;
    composing.data=event.data;
    if(composing.ended!==undefined){
      composing.pending=composing.commit?compositionVisible(draft,composing,composing.commit):draft.value!==composing.ended;
    }
  });
  draft.addEventListener('keyup',event=>{
    if(composing?.pending&&!event.isComposing&&event.keyCode!==229)editDraft();
  });
  byId('chat-form').addEventListener('submit',event=>{
    event.preventDefault();
    if(!send.disabled&&!composing&&!event.isComposing){
      const view=active,edited=view.edited,text=draft.value;
      const block=view.block?{review_id:view.block,include_output:include.checked}:null;
      const context=view.server.shared_context,job=view.job;
      void work(()=>submit(view,text,edited,block,context,job));
    }
  });
  cancel.addEventListener('click',()=>work(async()=>{
    const view=active;
    const reply=await call({operation:'cancel',identity:view.identity});
    if(active!==view)return;
    if(reply?.kind!=='job'||!same(reply.identity,view.identity))throw new Error('Missing API cancellation receipt.');
    view.job=validateChatJob(reply.job,view.job);
    view.refreshPending=!live(view.job);
    renderJob(view);
    status.textContent='Cancellation accepted by the Workspace host.';
  }));
  controls();
}

if(typeof document!=='undefined')installWorkspaceChat(document,globalThis.__TAURI__?.core?.invoke);
