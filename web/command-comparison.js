import {commandExitLabel} from './command-outcome.js';
import {outputLineOffsets} from './command-output-lines.js';
import {indexSourceText, needsHorizontalScroll} from './file-preview-source.js';
import {plainTextRange, revealTextRange, setPreText} from './preformatted-text.js';
import {bindFilterInput} from './filter-input.js';

const same=(a,b)=>a.sequence===b.sequence&&a.revision===b.revision;

// Rows are in terminal order. Resolve a repeated command before checking
// capture availability so a newer unavailable run can never be skipped.
export function comparisonTarget(rows,selected,visible){
  if(!selected.length||selected.length>2)return {reason:'Select one repeated command or two retained commands.'};
  const wanted=rows.filter(row=>selected.some(record=>same(row,record)));
  if(wanted.length!==selected.length)return {reason:'The selected commands are no longer retained.'};
  const previous=wanted.length===1;
  if(previous){
    const row=wanted[0],{command,cwd}=row.record;
    if(!cwd?.trim())return {reason:'The working folder is unknown. Select two commands explicitly.'};
    const earlier=rows.slice(0,rows.indexOf(row)).findLast(({record})=>record.command===command&&record.cwd===cwd);
    if(!earlier)return {reason:'No earlier run of this exact command in the same folder is retained.'};
    wanted.unshift(earlier);
  }
  const records=wanted.map(row=>row.record);
  const hidden=records.find(record=>!visible(record));
  if(hidden)return {reason:'Command #'+hidden.sequence+' is hidden. Clear the filter to compare.'};
  const missing=records.find(record=>record.output.kind!=='text');
  if(missing)return {reason:'No text capture for #'+missing.sequence+
    (missing.output.kind==='byte_limit'?' (output limit).':' (screen operations).')};
  return {records,previous,label:previous?'Compare with previous run #'+records[0].sequence:
    'Compare #'+records[0].sequence+' with #'+records[1].sequence};
}

// Escape controls, including direction overrides, so shell-reported text
// cannot insert new headings or reorder the report.
const quoted=value=>JSON.stringify(value).replace(/[\p{Cf}\p{Cc}\u2028\u2029]/gu,
  char=>String.raw`\u{`+char.codePointAt(0).toString(16)+'}');

export function comparisonDetails(rows,records,receipt){
  const descriptions=[],outcomes=[];
  for(const record of records){
    const row=rows.find(row=>same(row,record));
    const exit='#'+record.sequence+' · '+commandExitLabel(record.exit);
    outcomes.push(exit);
    descriptions.push([
      exit+(row?.elapsed?' · observed '+row.elapsed:'')+(row?.restored?' · restored':''),
      'Command  '+quoted(record.command),
      'Folder   '+(record.cwd?.trim()?quoted(record.cwd):'unknown'),
      'Source   shell reported · '+quoted(record.execution_id),
      'Revision '+record.revision,
    ].join('\n'));
  }
  const title=outcomes.join(' → ');
  const body=descriptions.join('\n\n');
  const summary=receipt.summary+(receipt.complete?'':' · partial comparison');
  const report=['Aether · captured text comparison',body,summary,receipt.comparison].join('\n\n');
  return {title,body,report,summary};
}

// jterm_core writes one bounded hunk, with a leading space for common
// lines. Count rows instead of searching for their escaped display text:
// identical lines may occur many times and either input can end without LF.
export function comparisonChanges(text){
  const changes=[];
  let before=0,after=0,group=null,inHunk=false,line=0;
  for(let start=0,end;start<text.length;start=end,line++){
    const lf=text.indexOf('\n',start);
    end=lf<0?text.length:lf+1;
    if(!inHunk){
      if(text[start]==='@'&&/^@@ -[01],\d+ \+[01],\d+ @@\n$/.test(text.slice(start,end)))inHunk=true;
      continue;
    }
    const prefix=text[start];
    if(prefix===' '){
      before++;after++;group=null;
    }else if(prefix==='-'||prefix==='+'){
      if(!group){
        group={start,first:line,before,after,removed:0,added:0};
        changes.push(group);
      }
      if(prefix==='-'){before++;group.removed++;}
      else{after++;group.added++;}
    }else if(prefix!=='\\')break; // End notice, including a clipped report.
    if(group){group.end=end;group.last=line;}
    if(before>4096||after>4096)return [];
  }
  return changes;
}

function lineLabel(first,count){
  return count>1?(first+1)+'–'+(first+count):count?String(first+1):'—';
}

// Search the exact strings behind the currently displayed view. Index each
// capture lazily and independently so dense earlier output cannot hide later
// matches. Only the diff text and original outputs are indexed.
function installComparisonFind(document,get,revealPanel){
  const query=get('query'),count=get('matches'),previous=get('find-prev'),next=get('find-next');
  const diff=get('diff'),left=get('left'),right=get('right');
  const win=document.defaultView,highlight='aether-output-match';
  const input=bindFilterInput(query,search,controls);
  let panes=null,hits=[],index=-1,truncated=false,term='',target=null,unmark=null;
  let resize;

  function controls(){
    previous.disabled=next.disabled=input.composing||!hits.length;
  }
  function removeMark(){
    resize?.disconnect();
    unmark?.();
    target=unmark=null;
  }
  function clear(){
    input.reset();
    removeMark();
    hits=[];index=-1;truncated=false;
    query.value=term=count.textContent='';
    controls();
  }
  function reveal(){
    if(target)revealTextRange(hits[index].pane.pre,target);
  }
  function mark(){
    const {pane,line,start,end}=hits[index];
    // Small diffs have one existing span per line. Large diffs and both
    // original captures use the same chunked text as the source viewer.
    const body=pane.colored?diff.children[line-1]:pane.pre;
    const base=pane.colored?pane.source.lineRange(line).start:0;
    if(win?.CSS?.highlights&&win.Highlight){
      target=plainTextRange(document,body,start-base,end-base);
      const current=new win.Highlight(target);
      current.priority=1;
      win.CSS.highlights.set(highlight,current);
      unmark=()=>win.CSS.highlights.delete(highlight);
    }else{
      const text=pane.colored?body.textContent:pane.text;
      target=document.createElement('mark');
      target.textContent=pane.text.slice(start,end);
      body.replaceChildren(text.slice(0,start-base),target,text.slice(end-base));
      unmark=()=>setPreText(body,text);
    }
  }
  function step(direction){
    if(!hits.length||input.composing||term!==query.value)return;
    removeMark();
    index=(index+direction+hits.length)%hits.length;
    const {pane,line}=hits[index];
    count.textContent=(index+1)+' / '+hits.length+(truncated?'+':'')+' · '+pane.name+' '+line;
    mark();
    reveal();
    // A tab switch resets the comparison even if Find has never been used.
    // Observe layout only once there is a match to keep visible.
    if(win?.ResizeObserver)resize??=new win.ResizeObserver(reveal);
    resize?.observe(pane.pre);
    revealPanel(get('find'));
  }
  function search(force=false){
    // A final input can arrive after the originating tool has closed,
    // even while its frozen review is retained for a later reopening.
    if(!panes||query.closest?.('details:not([open]), [hidden], #terminal-chat-transcript #command-block-tools[data-search]')){
      return clear();
    }
    if(input.composing)return;
    if(!force&&term===query.value)return controls();
    removeMark();
    term=query.value;
    hits=[];index=-1;truncated=false;
    if(term){
      for(const pane of diff.hidden?[panes.left,panes.right]:[panes.diff]){
        pane.source??=indexSourceText(pane.text);
        const result=pane.source.find(term,false);
        truncated||=result.truncated;
        for(const hit of result.hits)hits.push({pane,...hit});
      }
    }
    controls();
    if(hits.length)step(1);
    else count.textContent=term?'No matches':'';
  }
  function keydown(event){
    if(!panes||event.defaultPrevented)return false;
    if(input.composing||event.isComposing||event.keyCode===229)return true;
    if(event.altKey||event.metaKey||event.getModifierState?.('AltGraph'))return false;
    const find=event.ctrlKey&&!event.shiftKey&&event.key.toLowerCase()==='f';
    const exit=event.key==='Escape'&&!event.shiftKey&&event.target===query;
    const advance=event.key==='F3'||event.key==='Enter'&&event.target===query;
    if(!find&&(event.ctrlKey||!exit&&!advance))return false;
    event.preventDefault();
    event.stopPropagation();
    if(event.repeat)return true;
    if(exit){
      const pre=hits[index]?.pane.pre??(diff.hidden?left:diff);
      clear();
      pre.focus({preventScroll:true});
    }else if(find||!query.value){
      query.focus();
      query.select();
    }else{
      query.focus({preventScroll:true});
      step(event.shiftKey?-1:1);
    }
    return true;
  }
  previous.addEventListener('click',()=>step(-1));
  next.addEventListener('click',()=>step(1));
  return {
    clear,keydown,
    reset(){clear();panes=null;},
    render(text,earlier,later,colored){
      panes={diff:{pre:diff,text,colored,name:'Line'},
        left:{pre:left,text:earlier.output.text,name:'Before'},
        right:{pre:right,text:later.output.text,name:'After'}};
    },
    changeView(show){
      removeMark();
      show();
      search(true);
    },
    showChange(show){
      // F7 keeps its own cursor. Restore plain text before seeking by
      // offset in browsers that needed a fallback mark element.
      resize?.disconnect();
      const fallback=target?.nodeType===1;
      if(fallback)removeMark();
      show();
      if(fallback)mark();
    },
    get composing(){return input.composing;},
  };
}

export function installComparisonNavigation(document){
  const get=id=>document.querySelector('#command-review-'+id);
  const controls=get('changes'),position=get('position'),diff=get('diff');
  const outputs=get('outputs'),source=get('source'),left=get('left'),right=get('right');
  const tools=document.querySelector('#command-block-tools');
  const win=document.defaultView,highlight='aether-output-change';
  const find=installComparisonFind(document,get,revealPanel);
  let changes=[],index=-1,colored=false,offsets=null;

  function clearHighlight(){
    win?.CSS?.highlights?.delete(highlight);
    const active=changes[index];
    if(colored&&active){
      for(let i=active.first;i<=active.last;i++)delete diff.children[i].dataset.current;
    }
  }
  function reset(){
    find.reset();
    clearHighlight();
    changes=[];index=-1;offsets=null;
    controls.hidden=true;
    position.textContent='';
    diff.hidden=false;outputs.hidden=true;
    source.setAttribute('aria-pressed','false');
  }

  // Scroll inside each pane, without scrolling the terminal or stealing
  // the reader's selection. For an insertion/deletion, align the empty
  // side on the next common line (or the end of its retained output).
  function reveal(pre,start,end,ranges){
    if(!pre.firstChild||!document.createRange)return;
    pre.scrollLeft=0;
    if(start===end&&start===pre.textContent.length){pre.scrollTop=pre.scrollHeight;return;}
    const range=plainTextRange(document,pre,start,Math.max(start+1,end));
    if(end>start)ranges.push(range);
    const anchor=range.cloneRange();
    anchor.collapse(true);
    const y=anchor.getBoundingClientRect().top-pre.getBoundingClientRect().top;
    pre.scrollTop+=y-12;
  }
  function revealPanel(bar=controls){
    // Both the inline toolbar and the standalone command panel can clip
    // the comparison. Keep the arrows and first changed rows together.
    const panel=tools.closest?.('#command-block-home')??tools;
    if(!(panel.scrollHeight>panel.clientHeight))return;
    const box=panel.getBoundingClientRect();
    const top=bar.getBoundingClientRect().top-box.top-4;
    const bottom=(outputs.hidden?diff:outputs).getBoundingClientRect().bottom-box.bottom+4;
    if(top<0||bottom>0)panel.scrollTop+=Math.min(top,bottom>0?bottom:0);
  }
  function show(){
    const group=changes[index];
    if(!group)return;
    const {before,after,removed,added}=group;
    position.textContent=(index+1)+' / '+changes.length+' · Before '+lineLabel(before,removed)+' · After '+lineLabel(after,added);
    const ranges=[];
    if(!outputs.hidden){
      offsets??=[outputLineOffsets(left.textContent),outputLineOffsets(right.textContent)];
      for(const [pre,lines,first,count] of [[left,offsets[0],before,removed],[right,offsets[1],after,added]]){
        if(first+count<lines.length)reveal(pre,lines[first],lines[first+count],ranges);
      }
    }else if(colored){
      for(let i=group.first;i<=group.last;i++)diff.children[i].dataset.current='true';
      const first=diff.children[group.first];
      if(first.getBoundingClientRect)diff.scrollTop+=first.getBoundingClientRect().top-diff.getBoundingClientRect().top-12;
      diff.scrollLeft=0;
    }else reveal(diff,group.start,group.end,ranges);
    if(ranges.length&&win?.CSS?.highlights&&win.Highlight){
      win.CSS.highlights.set(highlight,new win.Highlight(...ranges));
    }
    revealPanel();
  }
  function step(direction){
    if(!changes.length||find.composing)return;
    clearHighlight();
    index=index<0?(direction>0?0:changes.length-1):(index+direction+changes.length)%changes.length;
    find.showChange(show);
  }
  get('previous').addEventListener('click',()=>step(-1));
  get('next').addEventListener('click',()=>step(1));
  source.addEventListener('click',()=>{
    if(find.composing)return;
    clearHighlight();
    diff.hidden=outputs.hidden;
    outputs.hidden=!diff.hidden;
    source.setAttribute('aria-pressed',String(diff.hidden));
    find.changeView(show);
  });

  function render(text,earlier,later){
    reset();
    changes=comparisonChanges(text);
    controls.hidden=!changes.length;
    if(changes.length)position.textContent=changes.length===1?'1 change':changes.length+' changes';
    const long=needsHorizontalScroll(text);
    const lines=long?[]:text.split(/(?<=\n)/,2049);
    colored=!long&&lines.length<=2048;
    if(!colored)setPreText(diff,text,long);
    else{
      diff.removeAttribute('data-long-line');
      diff.replaceChildren(...lines.map((line,i)=>{
        const span=document.createElement('span');
        span.className=line.startsWith('@@')||i<2&&/^(---|\+\+\+) /.test(line)?'diff-meta':
          line.startsWith('+')?'diff-added':line.startsWith('-')?'diff-removed':'diff-context';
        span.textContent=line;
        return span;
      }));
    }
    diff.scrollLeft=diff.scrollTop=0;
    for(const [side,record] of [['left',earlier],['right',later]]){
      get(side+'-name').textContent='#'+record.sequence+' · '+record.command.replace(/[\p{Cc}\p{Cf}]/gu,' ').slice(0,160);
      const body=get(side);
      setPreText(body,record.output.text);
      body.scrollLeft=body.scrollTop=0;
    }
    find.render(text,earlier,later,colored);
  }
  function keydown(event){
    if(find.keydown(event))return true;
    if(event.key!=='F7'||!changes.length||event.defaultPrevented||event.isComposing||event.keyCode===229||
      event.ctrlKey||event.metaKey||event.altKey)return;
    event.preventDefault();
    event.stopPropagation();
    if(!event.repeat)step(event.shiftKey?-1:1);
  }
  return {render,reset,keydown,clearSearch:find.clear};
}
