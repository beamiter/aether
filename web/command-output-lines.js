// UTF-16 boundaries into one bounded capture, including its end. As in the
// native line filter, a trailing LF belongs to the preceding line.
export function outputLineOffsets(text){
  if(!text)return new Uint32Array(1);
  if(!text.includes('\n'))return Uint32Array.of(0,text.length);
  let count=text.endsWith('\n')?0:1;
  for(let i=0;i<text.length;i++)if(text.charCodeAt(i)===10)count++;
  const offsets=new Uint32Array(count+1);
  let row=0;
  for(let i=0;i<text.length;i++)if(text.charCodeAt(i)===10)offsets[++row]=i+1;
  offsets[count]=text.length;
  return offsets;
}

function lineAt(offsets,at){
  let low=0,high=offsets.length-1;
  while(low+1<high){
    const mid=(low+high)>>>1;
    if(offsets[mid]<=at)low=mid;else high=mid;
  }
  return low;
}

const layoutProperties=['fontFamily','fontSize','fontWeight','fontStyle','fontVariantLigatures','fontKerning',
  'paddingLeft','paddingRight','lineHeight','letterSpacing','tabSize','whiteSpace','wordBreak','overflowWrap','unicodeBidi','direction'];

// WebKit rounds the used line height at fractional zoom. A small error
// multiplied by 100k rows can look like thousands of soft wraps. Measure
// two ordinary rows once at this scale instead of laying out the whole log.
function linePitch(document,layout,style){
  const scale=document.defaultView.devicePixelRatio,declared=parseFloat(style.lineHeight);
  if(!scale||Number.isInteger(scale))return declared;
  const key=[scale,style.lineHeight,style.fontSize,style.fontFamily].join('\0');
  if(layout.pitch?.key===key)return layout.pitch.height;
  const ruler=document.createElement('div');
  ruler.style.cssText='position:fixed;top:0;left:0;visibility:hidden;white-space:pre;pointer-events:none';
  for(const name of ['fontFamily','fontSize','lineHeight'])ruler.style[name]=style[name];
  ruler.textContent='X\nX';
  document.body.append(ruler);
  const height=ruler.getBoundingClientRect().height/2||declared;
  ruler.remove();
  layout.pitch={key,height};
  return height;
}

// A textarea selection has no DOM Range. Measure soft wraps in one hidden
// layout. When there is no soft wrap only the current logical line is needed
// to draw the inactive selection. The other lines never enter the DOM.
function outputLayout(document,text,offsets,width,style,key,wrapped){
  const mirror=document.createElement('div');
  mirror.style.cssText='position:fixed;top:0;left:0;visibility:hidden;pointer-events:none;contain:strict;box-sizing:border-box;height:0;overflow:hidden';
  mirror.style.width=width+'px';
  mirror.setAttribute('aria-hidden','true');
  for(const name of layoutProperties)mirror.style[name]=style[name];
  const root=mirror.attachShadow({mode:'closed'}),parts=[];
  const single=wrapped?null:document.createTextNode('');
  let currentLine=-1;
  if(single)root.append(single);
  let nextLine=1,covered=0;
  function wrappedPart(at){
    // Grow geometrically, stopping on hard line boundaries. A first match
    // near the top need not lay out the tail of a long wrapped log.
    if(at>=covered){
      const through=Math.max(4096,2*covered,at+1);
      while(nextLine<offsets.length&&covered<through){
        const end=offsets[nextLine++];
        if(end-covered<4096&&nextLine<offsets.length)continue;
        const node=document.createTextNode(text.slice(covered,end));
        parts.push({node,start:covered,end});
        root.append(node);
        covered=end;
      }
    }
    return parts.find(part=>part.end>at);
  }
  const range=document.createRange();
  document.body.append(mirror);
  return {key,remove:()=>mirror.remove(),measure(at,end,line,lineHeight){
    if(single&&line!==currentLine){
      single.data=text.slice(offsets[line],offsets[line+1]);
      currentLine=line;
    }
    const {node,start}=single?{node:single,start:offsets[line]}:wrappedPart(at);
    // Locate the first visual fragment only, even when a regex matches the
    // whole capture. The actual textarea selection keeps its complete range.
    let stop=end?Math.min(end,offsets[line+1],at+512):at+(text.codePointAt(at)>0xffff?2:1);
    if(stop<text.length&&/[\ud800-\udbff]/.test(text[stop-1]))stop--;
    range.setStart(node,at-start);
    range.setEnd(node,stop-start);
    // WebKit can prepend a zero-width rect from the previous line.
    const rects=Array.from(range.getClientRects());
    const rect=rects.find(box=>box.width>0)??rects.at(-1);
    if(!rect)return {top:line*lineHeight};
    const origin=mirror.getBoundingClientRect();
    let left=rect.left,right=rect.right;
    for(const box of rects){
      if(!box.width)continue;
      if(Math.abs(box.top-rect.top)>lineHeight/2||box.left>right+1||box.right<left-1)break;
      left=Math.min(left,box.left);right=Math.max(right,box.right);
    }
    return {top:single?line*lineHeight:Math.max(0,rect.top-origin.top+(rect.height-lineHeight)/2),
      left:left-origin.left,width:Math.max(2,right-left)};
  }};
}

// WebKit leaves an unfocused textarea scrolled to its previous position and
// does not paint its selection. Keep the query focused and reveal the hit.
export function outputMatchView(document){
  let layout=null,mirror=null,observer=null,timer;
  function unmark(){
    const field=layout?.field;
    if(!field?.dataset?.searchHit)return;
    delete field.dataset.searchHit;
    field.style.removeProperty('--command-hit-position');
    field.style.removeProperty('--command-hit-size');
  }
  function clear(){
    clearTimeout(timer);
    observer?.disconnect();
    observer=null;
    layout?.field.removeEventListener?.('focus',clear);
    layout?.card?.removeEventListener('toggle',folded);
    unmark();
    mirror?.remove();
    layout=mirror=null;
  }
  function folded(event){
    if(!event.currentTarget.open)clear();
  }
  function dimensions(field,list){
    return [field.clientWidth,field.clientHeight,field.scrollHeight,list?.clientHeight,document.defaultView.devicePixelRatio].join('/');
  }
  function reflow(force=false){
    if(!layout?.end)return;
    const {field,list,text,at,end,size}=layout;
    if(!field.isConnected||!field.clientHeight)return clear();
    if(!force&&size===dimensions(field,list))return;
    unmark();
    clearTimeout(timer);
    // Coalesce interactive resizes and leave any new selection alone.
    timer=setTimeout(()=>{
      if(field.value!==text||field.selectionStart!==at||field.selectionEnd!==end)return clear();
      reveal(field,text,at,end);
    },80);
  }
  function reveal(field,text,at,end=null){
    clearTimeout(timer);
    if(layout?.field!==field||layout.text!==text||!end&&layout.end)clear();
    const list=field.closest?.('#command-block-list'),height=field.clientHeight;
    const mark=Boolean(end&&field.style?.setProperty);
    if(!height||!mark&&field.scrollHeight<=height&&(!list||list.clientHeight>=height))return clear();
    const style=document.defaultView.getComputedStyle(field);
    layout??={field,list,text,offsets:outputLineOffsets(text)};
    const lineHeight=linePitch(document,layout,style);
    if(!(lineHeight>0))return clear();
    const {offsets}=layout;
    const padding=parseFloat(style.paddingTop),extra=padding+parseFloat(style.paddingBottom);
    // A trailing LF leaves one additional empty visual row in a textarea.
    const lines=offsets.length-1+Number(text.endsWith('\n'));
    const line=lineAt(offsets,at),wrapped=Math.abs(field.scrollHeight-extra-lines*lineHeight)>2;
    let top=line*lineHeight+padding;
    if(wrapped||mark){
      // clientWidth excludes the scrollbar but rounds to whole pixels. At
      // fractional zoom a DOMRect can fall just below its layout unit when
      // written back as CSS, losing a full column. Round up by < .001px and
      // let WebKit apply horizontal padding at the same scale as the field.
      const fraction=field.getBoundingClientRect().width-field.offsetWidth;
      const width=Math.ceil((field.clientWidth+fraction)*1000)/1000;
      const key=[wrapped,width,field.scrollHeight,document.defaultView.devicePixelRatio,
        ...layoutProperties.map(name=>style[name])].join('\0');
      if(mirror?.key!==key){
        mirror?.remove();
        mirror=outputLayout(document,text,offsets,width,style,key,wrapped);
      }
      const box=mirror.measure(at,mark?end:null,line,lineHeight);
      top=box.top+padding;
      if(mark&&box.width){
        field.style.setProperty('--command-hit-position',(box.left+parseFloat(style.paddingLeft))+'px '+top+'px');
        field.style.setProperty('--command-hit-size',box.width+'px '+lineHeight+'px');
        if(field.dataset.searchHit!=='true')field.dataset.searchHit='true';
        if(!layout.end){
          field.addEventListener('focus',clear);
          layout.card=field.closest?.('details.command-block');
          layout.card?.addEventListener('toggle',folded);
          const Observe=document.defaultView.ResizeObserver;
          if(Observe){
            observer=new Observe(()=>reflow());
            observer.observe(field);
            if(list)observer.observe(list);
          }
        }
        Object.assign(layout,{at,end,size:dimensions(field,list)});
      }else unmark();
    }else if(mirror){
      mirror.remove();
      mirror=null;
    }
    if(top<field.scrollTop||top+lineHeight>field.scrollTop+height)
      field.scrollTop=Math.max(0,Math.min(field.scrollHeight-height,top-(height-lineHeight)/3));
    if(list&&list.clientHeight<height){
      const start=list.getBoundingClientRect().top+list.clientTop;
      const y=field.getBoundingClientRect().top+field.clientTop+top-field.scrollTop-start;
      if(y<0||y+lineHeight>list.clientHeight)list.scrollTop+=y-(list.clientHeight-lineHeight)/3;
    }
  }
  return {clear,reveal,reflow};
}
