// Desktop composition ordering adapter. Preedit stays in the view.
export function installIme(element,{getEpoch,commit,typed=commit,onCompose=()=>{},preedit=()=>{},afterEnd=callback=>callback(),
 canCommit=()=>true,compositionFocused=()=>true,deferEchoOnly=false}){
 let active=false,owner=null,duplicate=null,discard=false,pending=null;
 let armedOwner=null,retiredComposition=false,composeKey=null,plainKey=null;
 let unconfirmed='';
 const showPreedit=text=>{unconfirmed=text;preedit(text);};
 const clear=()=>{if(element.value)element.value='';};
 // A browser paste without keydown can follow compositionend before its
 // focus check. Keep already validated deliveries behind that same commit.
 let pastes=null;
 const afterPendingCommit=deliver=>{
   if(!pending)return deliver();
   (pastes??=[]).push(deliver);
 };
 const flush=()=>{
   const completed=pending,queued=pastes;pending=pastes=null;
   if(!completed||completed.epoch!==getEpoch()||!canCommit()||!compositionFocused())return;
   commit(completed.text,completed.epoch);
   queued?.forEach(deliver=>deliver());
 };
 const reset=()=>{retiredComposition=retiredComposition||active||pending!==null||duplicate!==null;active=false;owner=null;duplicate=null;discard=true;pending=pastes=null;composeKey=plainKey=null;clear();showPreedit('');};
 // A browser may restore focus to the same acknowledged lease after using a
 // control outside the typing channel. Preserve any retired composition guard.
 const armLease=epoch=>{
   if(epoch===null||epoch!==getEpoch()||active||pending!==null||retiredComposition)return false;
   armedOwner=epoch;duplicate=plainKey=null;discard=false;clear();return true;
 };
 const beginLease=epoch=>epoch!==armedOwner&&armLease(epoch);
 const resumeLeaseFocus=epoch=>epoch===armedOwner&&armLease(epoch);
 element.addEventListener('compositionstart',()=>{
   flush();onCompose();active=true;owner=getEpoch();duplicate=null;discard=false;retiredComposition=false;composeKey=plainKey=null;showPreedit('');
 });
 element.addEventListener('compositionupdate',event=>{
   const text=event.data??'';
   // An empty update can precede an echo on Wayland focus loss. Hide the
   // composition while retaining the last unconfirmed spelling until end.
   if(active&&!text){preedit('');return;}
   showPreedit(active&&owner!==null&&owner===getEpoch()&&text.length<=4096?text:'');
 });
 element.addEventListener('compositionend',event=>{
   // GTK's dead-key/Compose path can omit compositionstart. Require the
   // complete trusted key -> input -> end sequence in the same attachment.
   const compose=composeKey;composeKey=null;
   if(!active&&compose?.text&&event.isTrusted&&compose.text===event.data&&
       compose.epoch===getEpoch()&&!retiredComposition){
     flush();onCompose();owner=compose.epoch;active=true;discard=false;
   }
   if(!active){clear();return;}
   active=false;const epoch=owner;owner=null;const text=event.data||'';
   // The typing channel cannot accept more than 4096 UTF-8 bytes. Do not
   // retain an unbounded rejected composition just to recognize its duplicate.
   // A boolean quarantine drops late input until a new key/composition/reset.
   if(text.length>4096){duplicate=null;discard=true;}else duplicate=text;
   const echoed=text===unconfirmed;
   clear();showPreedit('');
   if(epoch===null||epoch!==getEpoch()||!text){discard=true;return;}
   if(text.length>4096){commit(text,epoch);return;}
   const completed={text,epoch,echoed};pending=completed;
   // WebKitGTK can echo the preedit on focus loss and paint a frame before
   // delivering pointerdown or blur. Give those events another turn to revoke
   // the echo. A candidate selected without a key still commits on focus.
   const settle=()=>{if(pending===completed)flush();};
   if(echoed)afterEnd(()=>{if(pending===completed)afterEnd(settle);});
   else if(deferEchoOnly)settle();
   else afterEnd(settle);
 });
 element.addEventListener('keydown',event=>{
   composeKey=plainKey=null;
   // A consumed shortcut is not fresh typing and cannot release late input.
   if(event.defaultPrevented)return;
   if(active&&event.isTrusted&&(event.keyCode===229||
       event.isComposing&&(event.key==='Enter'||event.key===' ')))unconfirmed='';
   if(!active&&!retiredComposition&&event.isTrusted&&event.keyCode===229&&event.key==='Unidentified'){
     const epoch=getEpoch();
     if(epoch!==null)composeKey={epoch};
   }
   // Some IMEs report keyCode 229 without isComposing or a Process key.
   // It is not a new ordinary key and must not release late-input guards.
   if(!active&&!event.isComposing&&event.keyCode!==229&&event.key!=='Process'&&event.key!=='Dead'){
     flush();duplicate=null;discard=false;retiredComposition=false;
     if(event.isTrusted&&!event.ctrlKey&&!event.altKey&&!event.metaKey&&!event.getModifierState?.('AltGraph')&&
         event.key&&[...event.key].length===1&&!/[\u0000-\u001f\u007f-\u009f]/.test(event.key)){
       const epoch=getEpoch();
       if(epoch!==null)plainKey={epoch,event,handled:false};
     }
   }
 });
 // WebKit can paint the transparent textarea between its default edit and
 // the PTY response. Consume the browser's actual text before that edit, only
 // when it matches the trusted physical press. IME, replacement, clipboard
 // and non-cancelable edits keep their normal commit paths.
 element.addEventListener('beforeinput',event=>{
   const key=plainKey;
   if(!key||key.handled||key.event.defaultPrevented||!event.isTrusted||!event.cancelable||event.defaultPrevented||
       event.inputType!=='insertText'||event.data!==key.event.key||event.isComposing||active||discard||
       composeKey||pending||duplicate!==null||element.value)return;
   event.preventDefault();
   if(!event.defaultPrevented)return;
   key.handled=true;
   if(key.epoch===getEpoch()&&canCommit())typed(event.data,key.epoch);
 });
 element.addEventListener('keyup',event=>{
   if(plainKey&&event.code===plainKey.event.code)plainKey=null;
 });
 element.addEventListener('input',event=>{
   const key=plainKey;plainKey=null;
   if(composeKey){
     if(event.isTrusted&&event.inputType==='insertFromComposition'&&event.data&&
         event.data.length<=4096&&composeKey.epoch===getEpoch())composeKey.text=event.data;
     else composeKey=null;
   }
   if(active||event.isComposing)return;
   const text=event.data??element.value;clear();
   if(discard)return;
   // Clipboard insertion belongs to paste review, never this typing channel.
   // Drop, replacement, undo/redo and unknown browser edits are not keystrokes.
   // Composition commits are delivered exclusively by compositionend above.
   if(event.inputType!=='insertText')return;
   if(key&&(key.epoch!==getEpoch()||key.handled&&text===key.event.key))return;
   if(duplicate!==null){const previous=duplicate;duplicate=null;if(text===previous)return;}
   flush();
   const epoch=getEpoch();if(epoch!==null&&text)typed(text,epoch);
 });
 element.addEventListener('blur',reset);
 const cancelPreedit=()=>{if(active||pending?.echoed)reset();};
 return {reset,cancelPreedit,afterPendingCommit,beginLease,resumeLeaseFocus,isComposing:()=>active,compositionOwner:()=>active?owner:null,isSettled:()=>!active&&pending===null};
}

