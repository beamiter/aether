import {captureHeldKeys} from './shortcut-settings.js';

// Clipboard text is untrusted. Review multiline text before enqueueing it; Rust
// remains the authority for paste encoding and protocol state at delivery time.
// The text preview stays readable. In the JSON view, expose formatting,
// blank glyphs and Unicode spaces other than U+0020 as UTF-16 escapes.
const hiddenFormatting = /[\p{Cf}\p{Default_Ignorable_Code_Point}\u0080-\u009f\u2800]|(?!\x20)\p{Z}/u;
const escapedFormatting = new RegExp(hiddenFormatting, 'gu');
function quotedOriginal(text) {
  return JSON.stringify(text).replace(escapedFormatting, character =>
    character.split('').map(unit => '\\u'+unit.charCodeAt(0).toString(16).padStart(4,'0')).join(''));
}

// Only offer to drop a single final Return after one visible line. Tabs
// can invoke completion, and hidden controls can change the displayed text.
function withoutFinalReturn(text) {
  const line = text.replace(/(?:\r\n?|\n)$/, '');
  if (line === text || !line.trim() || /[\p{Cc}\p{Cs}]/u.test(line) || hiddenFormatting.test(line)) return null;
  return line;
}

export function installPasteReview({
  panel,preview,escaped,summary,warning,lineOnly,confirm,cancel,getEpoch,send,onError,holdKey,now=()=>performance.now(),
}) {
  // Workspace and Vim install their own reviews outside the terminal palette.
  if (!holdKey && panel.ownerDocument) holdKey = captureHeldKeys(panel.ownerDocument).hold;
  const content=panel.querySelector?.('.paste-content');
  let pending=null, rejected=null, blockedReturn=null;
  let generation=0, latestRead=null, readSequence=0;
  let menu=null;
  function cancelReads(){
    if(latestRead?.returnQueued)blockedReturn=latestRead.epoch;
    generation++;latestRead=null;menu?.dismiss();
  }
  function clearReview(){
    pending=null;rejected=null;blockedReturn=null;
    panel.hidden=true;confirm.disabled=true;
    if(lineOnly)lineOnly.hidden=lineOnly.disabled=true;
    if(summary)summary.textContent='';
    if(warning)warning.textContent='';
    preview.value='';escaped.textContent='';
  }
  function reset(){cancelReads();clearReview();}
  reset();
  function guardSubmit(){
    const epoch=getEpoch();
    if(epoch!==null)rejected={epoch,until:now()+750};
  }
  function refuse(message,read){
    // A Return already queued behind V will fail its permit. Block only
    // its repeats, even if the clipboard reply took longer than 750 ms.
    if(read?.returnQueued)blockedReturn=getEpoch();
    else guardSubmit();
    onError(message);
    return null;
  }
  function prepare(text,returnFocus,deliver,read){
    const epoch=getEpoch();if(epoch===null)return;
    // UTF-8 needs at least one byte per UTF-16 code unit, including lone
    // surrogates. Reject oversized strings before allocating an encoded copy.
    const bytes=typeof text==='string'&&text.length<=4096?new TextEncoder().encode(text).length:Infinity;
    if(bytes>4096)return refuse('Paste exceeds 4096-byte limit; nothing sent.',read);
    // Reject controls early without locking an otherwise healthy terminal.
    if(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text))return refuse('Paste contains unsupported control characters; nothing sent.',read);
    if(!text)return refuse('Clipboard has no text. Nothing pasted.',read);
    if(!/[\r\n]/.test(text))return text;
    // Textarea value normalizes CR/CRLF. Keep an escaped original separately,
    // using textContent (never HTML), and never send either rendered preview.
    // The original has already passed the 4096-byte guard above.
    // Command recall resolves a stored revision, not clipboard text. Never
    // offer an edited variant to a callback that would replay the original.
    const line=lineOnly&&deliver===send?withoutFinalReturn(text):null;
    pending={text,line,epoch,returnFocus,deliver};
    preview.value=text;
    // Tab reveals the caret. A fresh textarea value leaves it at the end.
    preview.setSelectionRange?.(0,0);
    escaped.textContent=quotedOriginal(text);
    if(summary&&warning){
      const breaks=text.match(/\r\n?|\n/g).length;
      const endsWithReturn=/[\r\n]$/.test(text);
      const lines=endsWithReturn?breaks:breaks+1;
      summary.textContent=lines+(lines===1?' line':' lines')+' · '+bytes+(bytes===1?' byte':' bytes');
      preview.rows=Math.min(7,breaks+1);
      const hidden=hiddenFormatting.test(text);
      const risk=lines===1?'The trailing newline may run this command.':
        endsWithReturn?'Line breaks may run every line, including the last.':'Line breaks may run commands.';
      warning.textContent=risk+(hidden?' Check hidden characters in the escaped original.':'');
    }
    if(lineOnly)lineOnly.hidden=lineOnly.disabled=line===null;
    panel.hidden=false;confirm.disabled=false;
    // A replacement must start at the first line even after a long review.
    panel.scrollTop=preview.scrollTop=escaped.scrollTop=0;
    if(content)content.scrollTop=0;
    // Workspace and Vim place reviews below the live input in a scrolling
    // panel. Expose the preview without focusing a control or a stale owner.
    else if(returnFocus && panel.ownerDocument?.activeElement===returnFocus)
      preview.scrollIntoView?.({block:'nearest',inline:'nearest'});
  }
  function offer(text,returnFocus=null,deliver=send){
    // A new clipboard event supersedes an earlier review, including invalid data.
    reset();
    const direct=prepare(text,returnFocus,deliver);
    if(direct)deliver(direct,getEpoch());
  }
  // A canvas has a browser navigation menu, even when its hidden IME
  // textarea has focus. Only read the clipboard on an explicit Paste.
  function bindMenu({canvas,button,origin,available,read,onReading}){
    let target=null;
    function setReading(value){
      if(!target||target.reading===value)return;
      target.reading=value;
      onReading?.(value);
    }
    const dismiss=()=>{if(target){setReading(false);target=null;button.hidden=true;}};
    menu={dismiss,get reading(){return target?.reading;}};
    const valid=item=>item&&item===target&&item.epoch===getEpoch()&&available()&&panel.hidden&&
      button.ownerDocument.activeElement===button&&origin.isConnected;
    canvas.addEventListener('contextmenu',event=>{
      // A mouse-tracking application can already own this click.
      if(event.defaultPrevented||!panel.hidden||getEpoch()===null||!available())return;
      event.preventDefault();
      const {innerWidth,innerHeight}=button.ownerDocument.defaultView;
      button.hidden=false;
      button.style.left=Math.max(0,Math.min(event.clientX,innerWidth-button.offsetWidth))+'px';
      button.style.top=Math.max(0,Math.min(event.clientY,innerHeight-button.offsetHeight))+'px';
      button.focus({preventScroll:true});
      setReading(false);
      target={epoch:getEpoch(),reading:false};
    });
    button.addEventListener('blur',dismiss);
    button.addEventListener('keydown',event=>{
      if(event.defaultPrevented)return;
      if(event.isComposing||event.keyCode===229||event.key==='Process'){
        if(!event.repeat&&['Enter','NumpadEnter','Escape'].includes(event.code))holdKey?.(event);
        return;
      }
      if(event.key!=='Enter'&&event.key!=='Escape')return;
      // Both activation and dismissal can return focus to a live PTY
      // while the physical key is still down. Keep the first click native.
      if(event.repeat){event.preventDefault();return;}
      holdKey?.(event);
      if(event.key==='Enter')return;
      event.preventDefault();
      const restore=valid(target);
      dismiss();
      if(restore)origin.focus({preventScroll:true});
    });
    button.addEventListener('click',async()=>{
      const item=target;
      if(!valid(item))return dismiss();
      if(item.reading)return;
      // Keep focus on the button while GTK replies. Switching sessions,
      // dismissing the menu or starting a different paste cancels delivery.
      setReading(true);
      const value=await read().catch(()=>null);
      if(item!==target)return;
      if(!valid(item))return dismiss();
      dismiss();
      origin.focus({preventScroll:true});
      if(value?.kind==='too_large')refuse('Paste exceeds 4096-byte limit; nothing sent.');
      else offer(value?.kind==='text'?value.text:'',origin);
    });
  }
  // Start the read at keydown, but consume it in the same queue slot as V.
  // A later key, modifier release or second paste must not overtake this one.
  function readNative(promise,origin,forwardEmpty=true){
    const epoch=getEpoch(), started=generation;
    // Preserve FIFO for both reads, but retire any Send press between them.
    readSequence++;
    // A failed read cannot authorize forwarding Ctrl+V to the application.
    const result=promise.catch(()=>null);
    const read=latestRead={accepted:false,returnQueued:false,epoch,returnFocus:origin};
    clearReview();
    return async()=>{
      const value=await result;
      const latest=latestRead===read;
      if(latest)latestRead=null;
      if(started!==generation||epoch===null||epoch!==getEpoch())return null;
      clearReview();
      // Only a physical Ctrl+V can fall through on an empty clipboard.
      if(value?.kind==='empty'&&!forwardEmpty)return refuse('Clipboard has no text or image. Nothing pasted.',read);
      if(value?.kind==='too_large')return refuse('Paste exceeds 4096-byte limit; nothing sent.',read);
      if(value?.kind==='text'){
        if(!prepare(value.text,origin,send,read))return null;
        if(value.image_generation!==undefined){
          // A guarded path can still be refused at the PTY. Bind Return
          // through that receipt, including a press during the last IPC.
          // This read is already being delivered. Escape cannot revoke it.
          read.returnFocus=null;
          if(latest)latestRead=read;
          return {...value,finishImage(accepted){
            if(latestRead===read)latestRead=null;
            if(started!==generation||epoch!==getEpoch())return;
            if(typeof accepted!=='boolean')throw Error('Missing image paste receipt');
            if(!accepted)return refuse('Codex screen changed. Image paste cancelled.',read);
            read.accepted=true;
          }};
        }
      }else if(value?.kind!=='image'&&value?.kind!=='empty'){
        return refuse('Clipboard read failed. Nothing pasted.',read);
      }
      read.accepted=true;
      return value;
    };
  }
  // Return can arrive before GTK replies. Only let it follow a delivered
  // single line or a forwarded shortcut, never an unreviewed or refused paste.
  function submitPermit(){
    const read=latestRead;
    if(!read)return null;
    read.returnQueued=true;
    return ()=>read.accepted;
  }
  const recentlyRejected=epoch=>rejected?.epoch===epoch&&now()<=rejected.until;
  // Bind Send command to the pending read without marking a physical Return.
  // A failed read still needs the short guard against repeated clicks.
  function buttonPermit(){
    const epoch=getEpoch();
    // The context menu reads outside the key queue and keeps focus when
    // Send is clicked. Require a fresh click after its paste decision.
    if(epoch===null||menu?.reading||!panel.hidden||recentlyRejected(epoch))return null;
    const read=latestRead;
    return ()=>!read||read.accepted;
  }
  // A click can arrive after Escape, loss of focus or a refused paste.
  // A still-pending keyboard read keeps its normal queued submit check.
  function startButtonPress(){
    const permit=buttonPermit(),sequence=readSequence,started=generation;
    return ()=>!!permit&&started===generation&&sequence===readSequence&&(!!latestRead||permit());
  }
  function finish(action){
    const item=pending;
    if(!item||action==='line'&&item.line===null)return;
    // Only return focus that still belongs to this review. Lifecycle resets,
    // an explicit move elsewhere, and old sessions must never steal focus.
    const ownedFocus=panel.contains?.(panel.ownerDocument?.activeElement)===true;
    reset();
    if(item.epoch!==getEpoch())return;
    // Native buttons activate on Enter down. A held Return may also be
    // waiting at the origin when Escape dismisses the review. Its repeats
    // must never submit a pasted line or the previous draft.
    blockedReturn=item.epoch;
    if(action==='original')item.deliver(item.text,item.epoch);
    if(action==='line')item.deliver(item.line,item.epoch);
    if(ownedFocus&&item.epoch===getEpoch()&&item.returnFocus?.isConnected)
      item.returnFocus.focus();
  }
  confirm.addEventListener('click',()=>finish('original'));
  lineOnly?.addEventListener('click',()=>finish('line'));
  cancel.addEventListener('click',()=>finish('cancel'));
  function reviewKey(event,fromOrigin=false){
    // WebKit dispatches paste in key order. Refusal must not let an adjacent
    // Return run the old draft. Modifier keyups still belong to the PTY.
    if(event.defaultPrevented)return false;
    if(event.isComposing||event.keyCode===229||event.key==='Process'){
      if(pending&&!event.repeat&&['Enter','NumpadEnter','Escape'].includes(event.code))holdKey?.(event);
      return false;
    }
    // A review can return focus before a navigation key comes up. Keep
    // scrolling inside it, and preserve native first Enter on its buttons.
    if(!fromOrigin&&pending&&event.key!=='Escape'){
      if(!event.repeat)holdKey?.(event,{allowRepeat:event.key!=='Enter'});
      else if(event.key==='Enter')event.preventDefault();
      return false;
    }
    if(fromOrigin){
      const epoch=getEpoch();
      if(event.key==='Enter'&&epoch!==null){
        if(pending?.epoch===epoch || recentlyRejected(epoch) ||
            (event.repeat&&blockedReturn===epoch)){
          blockedReturn=epoch;rejected=null;holdKey?.(event);event.preventDefault();return true;
        }
        if(latestRead&&!event.repeat)holdKey?.(event);
        blockedReturn=null;
      }else if(!['Control','Shift','Alt','Meta','Super'].includes(event.key)){
        rejected=null;
      }
    }
    // WebKitGTK can report Shift+Tab as an unidentified key with code Tab.
    const enterReview=fromOrigin&&(event.key==='Tab'||event.key==='Unidentified'&&event.code==='Tab');
    const cancelReview=event.key==='Escape'&&!event.shiftKey;
    // Composition cancellation and modified shortcuts belong to the input
    // method or focused control.
    if((pending&&panel.hidden)||(!enterReview&&!cancelReview)||event.ctrlKey||event.altKey||
      event.metaKey||event.getModifierState?.('AltGraph'))return false;
    if(fromOrigin){
      // Escape can arrive before the native clipboard reply. Tab still
      // enters only a visible review belonging to the focused input.
      const item=pending??(cancelReview?latestRead:null);
      if(!item?.returnFocus||item.epoch!==getEpoch()||
        event.currentTarget!==item.returnFocus||event.target!==item.returnFocus||
        panel.ownerDocument?.activeElement!==item.returnFocus)return false;
    }else if(!pending||panel.hidden||!panel.contains?.(event.target))return false;
    event.preventDefault();event.stopPropagation();
    holdKey?.(event);
    if(enterReview)(event.shiftKey?cancel:preview).focus();
    else if(pending)finish('cancel');
    else cancelReads();
    return true;
  }
  panel.addEventListener('keydown',event=>reviewKey(event));
  return {offer,bindMenu,reset,guardSubmit,readNative,cancelReads,submitPermit,buttonPermit,startButtonPress,handleOriginKey:event=>reviewKey(event,true)};
}

