// Read-only geometry: never changes the composing input, selection or focus.
export function imeCaretGeometry({document,element,owner,layout,composing,request,window=globalThis}) {
  if (!owner || !composing || document.hidden || document.activeElement!==element || !element.isConnected) return null;
  const box=element.getBoundingClientRect(),style=window.getComputedStyle(element);
  if (box.width<=0 || box.height<=0 || style.visibility==='hidden' || style.display==='none') return null;
  // A textarea's CSS box is not its line caret (font ascent/leading differ).
  // Mirror the established terminal input typography and measure a collapsed
  // text Range, without inspecting or copying its preedit/committed contents.
  const mirror=document.createElement('div');
  Object.assign(mirror.style,{position:'fixed',left:box.left+'px',top:box.top+'px',width:box.width+'px',height:box.height+'px',
    font:style.font,letterSpacing:style.letterSpacing,whiteSpace:'pre',visibility:'hidden',pointerEvents:'none',margin:'0',padding:'0',border:'0'});
  mirror.textContent='x';document.body.append(mirror);
  let caret;
  try {const range=document.createRange();range.setStart(mirror.firstChild,0);range.collapse(true);const rect=range.getBoundingClientRect();caret={x:rect.x,y:rect.y,width:1,height:rect.height};}
  finally {mirror.remove();}
  if (!Object.values(caret).every(Number.isFinite) || caret.height<=0) return null;
  return {owner,layout:String(layout),request,rect:caret,viewport:{width:window.innerWidth,height:window.innerHeight}};
}
