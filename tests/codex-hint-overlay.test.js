import test from 'node:test';
import assert from 'node:assert/strict';
import {installCodexHintOverlay} from '../web/codex-hint-overlay.js';
import {CELL_WIDTH,CELL_HEIGHT,CELL_TEXT_TOP,TERMINAL_FONT,backingGeometry} from '../web/frames.js';
import {codexHints} from '../web/codex-hints.js';
import {CELL_CONCEALED} from '../web/frames-v4.js';

function fixture({scale=1,layout=()=>[{row:6,col:16,text:'o open · h help'}]}={}){
  const owner={session:'local',epoch:1};
  let active=owner,enabled=true,reads=[];
  const events=new Map(),marks=[];
  const context={setTransform(...args){marks.push(['transform',...args]);},clearRect(...args){marks.push(['clear',...args]);},
    fillText(...args){marks.push(['text',...args,this.fillStyle,this.font]);}};
  const document={hidden:false,fonts:{addEventListener(name,fn){events.set(name,fn);}}};
  const cols=80;
  const rows=Array.from({length:8},()=>Array.from({length:cols},()=>({text:' ',width:1,style:0,foreground:0xabcdef})));
  const frame={screen:'alternate',cols,rows};
  const geometry=backingGeometry(rows.length,cols,scale);
  const canvas={width:geometry.width,height:geometry.height,offsetLeft:7,offsetTop:11,ownerDocument:document};
  const layer={hidden:true,width:0,height:0,style:{},getContext:()=>context,addEventListener(name,fn){events.set(name,fn);}};
  const overlay=installCodexHintOverlay({canvas,layer,getOwner:()=>active,eligible:()=>enabled,
    layout(cols,count,line){reads=[];return layout(cols,count,index=>{reads.push(index);return line(index);});}});
  return {overlay,canvas,layer,context,frame,rows,marks,reads:()=>reads,events,document,owner,
    enable(value){enabled=value;},owner(value){active=value;}};
}

test('hint layer paints on grid at integer and fractional DPR without changing terminal frames',()=>{
  for(const scale of [1,1.25,2]){
    const h=fixture({scale});
    const original=JSON.stringify(h.frame);
    h.overlay.paint(h.frame,scale);
    assert.equal(h.layer.hidden,false);
    assert.equal(h.layer.style.left,'7px');
    assert.equal(h.layer.style.top,`${11+6*CELL_HEIGHT}px`);
    assert.equal(h.layer.style.height,`${CELL_HEIGHT}px`);
    assert.equal(h.layer.width,h.canvas.width);
    assert.equal(h.layer.height,Math.ceil(CELL_HEIGHT*scale));
    assert.deepEqual(h.marks.at(-1),['text','o open · h help',16*CELL_WIDTH,CELL_TEXT_TOP,'#abcdef',TERMINAL_FONT]);
    assert.equal(JSON.stringify(h.frame),original);
  }
});

test('footer reads preserve physical cells for CJK, combining text and emoji and refuse concealed rows',()=>{
  let received;
  const h=fixture({layout(cols,count,line){received=line(0);return [{row:6,col:16,text:'h help'}];}});
  Object.assign(h.rows[0][0],{text:'界',width:2});
  Object.assign(h.rows[0][1],{text:' ',width:0});
  Object.assign(h.rows[0][2],{text:'😀',width:2});
  Object.assign(h.rows[0][3],{text:' ',width:0});
  Object.assign(h.rows[0][4],{text:'é',width:1});
  Object.assign(h.rows[0][5],{text:'│',width:1});
  h.overlay.paint(h.frame);
  assert.equal(received.length,80);
  assert.equal(received.slice(0,6),'�����│');
  assert.deepEqual(h.reads(),[0]);
  h.rows[0][5].style=CELL_CONCEALED;
  h.overlay.refresh();
  assert.equal(received.slice(0,6),'������');
  assert.equal(received.length,80);
});

test('focus, owner, screen and geometry changes retire stale hints without another PTY frame',()=>{
  const h=fixture();
  h.overlay.paint(h.frame);assert.equal(h.layer.hidden,false);
  h.enable(false);h.overlay.refresh();assert.equal(h.layer.hidden,true);
  h.enable(true);h.overlay.refresh();assert.equal(h.layer.hidden,false);
  h.owner({session:'different',epoch:2});h.overlay.refresh();assert.equal(h.layer.hidden,true);
  h.overlay.paint({...h.frame,screen:'primary'});assert.equal(h.layer.hidden,true);
  h.overlay.paint(h.frame);assert.equal(h.layer.hidden,false);
  h.document.hidden=true;h.overlay.refresh();assert.equal(h.layer.hidden,true);
  h.document.hidden=false;h.overlay.refresh();assert.equal(h.layer.hidden,false);
  h.canvas.width++;h.overlay.refresh();assert.equal(h.layer.hidden,true);
  h.canvas.width--;h.overlay.refresh();assert.equal(h.layer.hidden,false);
  h.events.get('contextlost')();assert.equal(h.layer.hidden,true);
  h.events.get('contextrestored')();assert.equal(h.layer.hidden,false);
  h.overlay.clear();assert.equal(h.layer.hidden,true);
  h.events.get('loadingdone')();assert.equal(h.layer.hidden,true);
});

test('unsupported footer and absent overlay stay hidden',()=>{
  const h=fixture({layout:()=>[]});
  h.overlay.paint(h.frame);assert.equal(h.layer.hidden,true);assert.deepEqual(h.marks,[]);
  const absent=installCodexHintOverlay({canvas:h.canvas,layer:null,getOwner:()=>null,eligible:()=>true});
  absent.paint(h.frame);absent.refresh();absent.clear();
});


test('real footer layout appears on first confirmed status and follows the current preview frame',()=>{
  const h=fixture({layout:codexHints});
  const write=(row,text)=>{
    for(let col=0;col<h.frame.cols;col++)h.rows[row][col].text=text[col]??' ';
  };
  const prefix=' '.repeat(20)+'│';
  write(0,prefix+' README.md ×  +  ›');
  for(let row=1;row<8;row++)write(row,prefix);
  write(6,prefix+' esc close · c copy path · p show path');
  write(7,prefix+' ↑/↓ read · f3 find · Tab link');
  Object.assign(h.rows[0][1],{text:'中',width:2});
  Object.assign(h.rows[0][2],{text:' ',width:0});
  h.enable(false);
  h.overlay.paint(h.frame);assert.equal(h.layer.hidden,true);
  h.enable(true);
  h.overlay.refresh(h.frame);assert.equal(h.layer.hidden,false);
  assert.ok(h.marks.some(mark=>mark[0]==='text'&&mark[1].startsWith('o open · h help')));
  assert.equal(h.layer.style.top,`${11+5*CELL_HEIGHT}px`);
  assert.ok(h.marks.filter(mark=>mark[0]==='text').every(mark=>mark[2]>=22*CELL_WIDTH));
  assert.deepEqual(h.reads(),[3,4,5,6,7,0]);
  write(6,prefix+' p/esc hide path · c copy path');
  h.overlay.paint({...h.frame,revision:2});assert.equal(h.layer.hidden,true);
  write(6,prefix+' esc close · c copy path · p show path');
  h.overlay.paint({...h.frame,revision:3});assert.equal(h.layer.hidden,false);
  write(7,prefix+' focus sidebar');
  h.overlay.paint({...h.frame,revision:4});assert.equal(h.layer.hidden,true);
});

test('the status accompanying a paint reuses only that frame and follows its viewport',()=>{
  let layouts=0;
  const h=fixture({layout:()=>{layouts++;return [{row:6,col:16,text:'o open'}];}});
  const draws=()=>h.marks.filter(([name])=>name==='clear').length;
  h.overlay.paint(h.frame);
  assert.equal(draws(),1,'the frame is painted before its acknowledgement');
  h.canvas.offsetLeft=17;h.canvas.offsetTop=30;
  h.overlay.refresh(h.frame);
  assert.deepEqual([layouts,draws()],[1,1]);
  assert.equal(h.layer.style.left,'17px');
  assert.equal(h.layer.style.top,`${30+6*CELL_HEIGHT}px`);
  h.overlay.refresh();
  h.overlay.refresh({...h.frame});
  assert.deepEqual([layouts,draws()],[3,3],'status-only and other frames refresh the visible frame');
  h.layer.width--;
  h.overlay.refresh(h.frame);
  assert.equal(draws(),4,'a resized overlay lost its backing');
  h.canvas.width++;
  h.overlay.refresh(h.frame);
  assert.equal(h.layer.hidden,true);
  h.canvas.width--;
  h.overlay.refresh(h.frame);
  assert.equal(draws(),5);
  h.enable(false);h.overlay.refresh(h.frame);
  assert.equal(h.layer.hidden,true);
  h.enable(true);h.overlay.refresh(h.frame);
  assert.equal(draws(),6);
  h.owner({session:'other'});h.overlay.refresh(h.frame);
  assert.equal(h.layer.hidden,true);
  const next={...h.frame,revision:2};
  h.overlay.paint(next);h.overlay.refresh(next);
  assert.equal(h.layer.hidden,false);
  assert.equal(draws(),7,'the new owner paints its own frame once');
});

test('channel status can confirm a first paint and skip a second empty footer scan',()=>{
  let layouts=0;
  const h=fixture({layout:()=>{layouts++;return [];}});
  h.enable(false);h.overlay.paint(h.frame);
  assert.equal(layouts,0);
  h.enable(true);h.overlay.refresh(h.frame);
  assert.equal(layouts,1);
  const next={...h.frame,revision:2};
  h.overlay.paint(next);h.overlay.refresh(next);
  assert.equal(layouts,2);
  assert.equal(h.layer.hidden,true);
});
