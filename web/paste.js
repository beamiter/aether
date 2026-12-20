// Clipboard text is untrusted. Review multiline text before enqueueing it; Rust
// remains the authority for paste encoding and protocol state at delivery time.
// JSON alone leaves format characters (including bidi controls) invisible.
// Escape those code points as JSON UTF-16 units in the secondary review only;
// keep the readable preview and the original delivery payload untouched.
function quotedOriginal(text) {
  return JSON.stringify(text).replace(/\p{Cf}/gu, character =>
    character.split('').map(unit => '\\u'+unit.charCodeAt(0).toString(16).padStart(4,'0')).join(''));
}

export function installPasteReview({panel,preview,escaped,confirm,cancel,getEpoch,send,onError,now=()=>performance.now()}) {
  let pending=null, rejected=null, blockedReturn=null;
  let generation=0, latestRead=null;
  let dismissMenu=null;
  function cancelReads(){generation++;latestRead=null;dismissMenu?.();}
  function clearReview(){pending=null;rejected=null;blockedReturn=null;preview.value='';escaped.textContent='';panel.hidden=true;confirm.disabled=true;}
  function reset(){cancelReads();clearReview();}
  reset();
  function guardSubmit(){
    const epoch=getEpoch();
    if(epoch!==null)rejected={epoch,until:now()+750};
  }
  function refuse(message){
    guardSubmit();
    onError(message);
  }
  function prepare(text,returnFocus,deliver){
    const epoch=getEpoch();if(epoch===null)return;
    // UTF-8 needs at least one byte per UTF-16 code unit, including lone
    // surrogates. Reject oversized strings before allocating an encoded copy.
    if(typeof text!=='string'||text.length>4096||new TextEncoder().encode(text).length>4096){refuse('Paste exceeds 4096-byte limit; nothing sent.');return;}
    // Reject controls early without locking an otherwise healthy terminal.
    if(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text)){refuse('Paste contains unsupported control characters; nothing sent.');return;}
    if(!text){refuse('Clipboard has no text. Nothing pasted.');return;}
    if(!/[\r\n]/.test(text))return text;
    // Textarea value normalizes CR/CRLF. Keep an escaped original separately,
    // using textContent (never HTML), and never send either rendered preview.
    // The original has already passed the 4096-byte guard above.
    pending={text,epoch,returnFocus,deliver};preview.value=text;escaped.textContent=quotedOriginal(text);panel.hidden=false;confirm.disabled=false;
  }
  function offer(text,returnFocus=null,deliver=send){
    // A new clipboard event supersedes an earlier review, including invalid data.
    reset();
    const direct=prepare(text,returnFocus,deliver);
    if(direct)deliver(direct,getEpoch());
  }
  // A canvas has a browser navigation menu, even when its hidden IME
  // textarea has focus. Only read the clipboard on an explicit Paste.
  function bindMenu({canvas,button,origin,available,read}){
    let target=null;
    const dismiss=()=>{if(target){target=null;button.hidden=true;}};
    dismissMenu=dismiss;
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
      target={epoch:getEpoch(),reading:false};
    });
    button.addEventListener('blur',dismiss);
    button.addEventListener('keydown',event=>{
      if(event.key!=='Escape')return;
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
      item.reading=true;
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
    // A failed read cannot authorize forwarding Ctrl+V to the application.
    const result=promise.catch(()=>null);
    const read=latestRead={accepted:false,returnQueued:false};
    clearReview();
    return async()=>{
      const value=await result;
      if(latestRead===read)latestRead=null;
      if(started!==generation||epoch===null||epoch!==getEpoch())return null;
      clearReview();
      if(!value){
        // A Return already queued behind V will fail its permit. Block its
        // repeats without swallowing another deliberate press.
        if(read.returnQueued)blockedReturn=epoch;
        else guardSubmit();
        onError('Clipboard read failed. Nothing pasted.');
        return null;
      }
      // Only a physical Ctrl+V can fall through on an empty clipboard.
      if(value.kind==='empty'&&!forwardEmpty){
        refuse('Clipboard has no text or image. Nothing pasted.');
        return null;
      }
      if(value.kind==='image'||value.kind==='empty'){
        read.accepted=true;
        return value;
      }
      if(value?.kind==='too_large')refuse('Paste exceeds 4096-byte limit; nothing sent.');
      if(value?.kind!=='text'||!prepare(value.text,origin,send))return null;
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
  function finish(deliver){
    const item=pending;
    // Only return focus that still belongs to this review. Lifecycle resets,
    // an explicit move elsewhere, and old sessions must never steal focus.
    const ownedFocus=panel.contains?.(panel.ownerDocument?.activeElement)===true;
    reset();
    if(!item||item.epoch!==getEpoch())return;
    if(deliver)item.deliver(item.text,item.epoch);
    if(ownedFocus&&item.epoch===getEpoch()&&item.returnFocus?.isConnected)
      item.returnFocus.focus();
  }
  confirm.addEventListener('click',()=>finish(true));
  cancel.addEventListener('click',()=>finish(false));
  function reviewKey(event,fromOrigin=false){
    // WebKit dispatches paste in key order. Refusal must not let an adjacent
    // Return run the old draft. Modifier keyups still belong to the PTY.
    if(fromOrigin&&!event.defaultPrevented&&!event.isComposing&&event.keyCode!==229){
      const epoch=getEpoch();
      if(event.key==='Enter'&&epoch!==null){
        if(pending?.epoch===epoch || (rejected?.epoch===epoch&&now()<=rejected.until) ||
            (event.repeat&&blockedReturn===epoch)){
          blockedReturn=epoch;rejected=null;event.preventDefault();return true;
        }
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
    if(!pending||panel.hidden||(!enterReview&&!cancelReview)||event.defaultPrevented||
      event.isComposing||event.keyCode===229||event.ctrlKey||event.altKey||
      event.metaKey||event.getModifierState?.('AltGraph'))return false;
    if(fromOrigin){
      // Opening the review leaves focus in place. Tab gives its original
      // input a way into the review instead of sending Tab to the terminal.
      if(pending.epoch!==getEpoch()||!pending.returnFocus||
        event.currentTarget!==pending.returnFocus||event.target!==pending.returnFocus||
        panel.ownerDocument?.activeElement!==pending.returnFocus)return false;
    }else if(!panel.contains?.(event.target))return false;
    event.preventDefault();event.stopPropagation();
    if(enterReview)(event.shiftKey?cancel:preview).focus();
    else finish(false);
    return true;
  }
  panel.addEventListener('keydown',event=>reviewKey(event));
  return {offer,bindMenu,reset,guardSubmit,readNative,cancelReads,submitPermit,handleOriginKey:event=>reviewKey(event,true)};
}

