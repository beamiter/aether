// WebKit can keep reporting an empty textarea's old insertion point when
// CSS moves it. Follow the live terminal caret before composition starts,
// while excluding stale frames, selections, and the inactive shell.
export function followsTerminalCaret(owner,frame) {
  return !!owner && frame?.screen==='alternate' && frame.cursor_visible===true &&
    frame.session===owner.session && frame.epoch===owner.epoch && frame.layout!=null;
}

// WebKitGTK can reuse the last selection's Wayland rectangle when CSS
// moves an empty textarea. Recreate only this input's own collapsed caret.
// Never interfere with a pending commit, preedit or unrelated selection.
export function syncEmptyImeCaret(input,preedit,ime) {
  if (!ime.isSettled() || !preedit.hidden || input.value ||
      input.ownerDocument?.activeElement !== input) return false;
  const selection=input.ownerDocument.getSelection();
  if (!selection?.isCollapsed || selection.rangeCount !== 1 ||
      selection.anchorNode?.childNodes[selection.anchorOffset] !== input) return false;
  selection.removeAllRanges();
  input.setSelectionRange(0,0);
  return true;
}

// A temporary body child invalidates page-wide styles on every IME update.
// Isolate the probe in an empty shadow tree. Never cache a caret or its text.
const probeRoots=new WeakMap();
function probeParent(document) {
  const body=document.body,root=probeRoots.get(body);
  if(root?.host.parentNode===body)return root;
  const host=document.createElement('div');
  if(!host.attachShadow)return body;
  host.style.display='contents';
  host.inert=true;
  host.setAttribute('aria-hidden','true');
  const next=host.attachShadow({mode:'closed'});
  body.append(host);
  probeRoots.set(body,next);
  return next;
}

// Read-only geometry: never changes the composing input, selection or focus.
export function imeCaretGeometry({document,element,owner,layout,composing,frame,request,window=globalThis}) {
  if (!owner || !document.body || document.hidden || document.activeElement!==element || !element.isConnected) return null;
  if (!composing && (!followsTerminalCaret(owner,frame) || String(frame.layout)!==String(layout))) return null;
  const box=element.getBoundingClientRect(),style=window.getComputedStyle(element);
  if (box.width<=0 || box.height<=0 || style.visibility==='hidden' || style.display==='none') return null;
  // A textarea's CSS box is not its line caret (font ascent/leading differ).
  // Mirror the established terminal input typography and measure a collapsed
  // text Range, without inspecting or copying its preedit/committed contents.
  const mirror=document.createElement('div');
  Object.assign(mirror.style,{position:'fixed',left:box.left+'px',top:box.top+'px',width:box.width+'px',height:box.height+'px',
    font:style.font,letterSpacing:style.letterSpacing,whiteSpace:'pre',visibility:'hidden',pointerEvents:'none',margin:'0',padding:'0',border:'0'});
  mirror.textContent='x';probeParent(document).append(mirror);
  let caret;
  try {const range=document.createRange();range.setStart(mirror.firstChild,0);range.collapse(true);const rect=range.getBoundingClientRect();caret={x:rect.x,y:rect.y,width:1,height:rect.height};}
  finally {mirror.remove();}
  if (!Object.values(caret).every(Number.isFinite) || caret.height<=0) return null;
  return {owner,layout:String(layout),request,rect:caret,viewport:{width:window.innerWidth,height:window.innerHeight}};
}
