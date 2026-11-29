import {test} from 'node:test';
import assert from 'node:assert/strict';
import {canPaintVim9, paintVim9} from '../web/vim9-canvas.js';

const metrics = {origin_x: 0, origin_y: 0, cell_width: 12, line_height: 24};
const terminal = {cols: 10, rows: Array(4)};
const frame = {
  supported: true, rows: 4, columns: 10, revision: 7, completion: null, popups: [], windows: [],
  view: {row: 0, column: 0, rows: 3, columns: 10}, default_style: {background: 0x102030},
  cursor: {visible: true, row: 1, column: 3, width: 2,
    appearance: {shape: 'vertical', percentage: 25, style: {background: 0x22fe88}}},
  runs: [{row: 1, column: 1, text: 'XY', cells: 2, style: {foreground: 0x2054fe}},
         {row: 1, column: 3, text: '你', cells: 2, style: {background: 0x820000}}],
};

test('Vim9 paint only uses native frame geometry supported over the owned terminal', () => {
  assert.equal(canPaintVim9(frame, metrics, terminal), true);
  for (const update of [{supported: false}, {completion: {}}, {popups: [{}]},
    {revision: 0}, {view: {...frame.view, row: 4}}, {columns: 11}]) {
    assert.equal(canPaintVim9({...frame, ...update}, metrics, terminal), false);
  }
  assert.equal(canPaintVim9(frame, {...metrics, cell_width: 0}, terminal), false);
});

test('native render data draws exact runs, clips the editor area and preserves cursor width', () => {
  const calls = [];
  const context = new Proxy({}, {
    get(object, name) {
      return object[name] ?? ((...args) => calls.push([name, ...args]));
    },
  });
  const canvas = {style: {}, getContext: () => context};
  paintVim9(canvas, frame, metrics, 2);
  assert.deepEqual([canvas.width, canvas.height], [240, 192]);
  assert.ok(calls.some(call => call[0] === 'clip'));
  assert.deepEqual(calls.find(call => call[0] === 'rect'), ['rect', 0, 0, 120, 72]);
  assert.deepEqual(calls.filter(call => call[0] === 'fillText'), [
    ['fillText', 'X', 12, 36, 12], ['fillText', 'Y', 24, 36, 12], ['fillText', '你', 36, 36, 24],
  ]);
  assert.deepEqual(calls.filter(call => call[0] === 'fillRect').at(-1), ['fillRect', 36, 24, 3, 24]);
});

test('Vim overlays clip to screen rectangles and stack by z-index then oldest popup', () => {
  const labels = [];
  const context = new Proxy({fillText: value => labels.push(value)}, {
    get: (object, name) => object[name] ?? (() => {}),
  });
  const overlay = (label, id, zindex) => ({
    id, zindex, view: {row: 3, column: 1, rows: 1, columns: 4},
    runs: [{row: 3, column: 2, cells: 1, text: label}],
  });
  const scene = {...frame, completion: overlay('M'), popups: [
    overlay('A', 4, 100), overlay('B', 8, 100), overlay('L', 3, 40),
  ]};
  assert.ok(canPaintVim9(scene, metrics, terminal));
  paintVim9({style: {}, getContext: () => context}, scene, metrics);
  assert.deepEqual(labels.slice(-4), ['L', 'M', 'B', 'A']);
  scene.completion.runs[0].row = 2;
  assert.equal(canPaintVim9(scene, metrics, terminal), false);
});

test('Vim undercurl preserves the special color and wave across highlight boundaries', () => {
  const calls = [];
  const context = new Proxy({}, {
    get: (object, name) => object[name] ?? ((...args) => calls.push([name, ...args])),
  });
  const style = {undercurl: true, special: 0xfe2244};
  const scene = {...frame, cursor: null, runs: [
    {row: 0, column: 0, cells: 1, text: 'A', style},
    {row: 0, column: 1, cells: 1, text: 'B', style},
  ]};
  paintVim9({style: {}, getContext: () => context}, scene, metrics);
  assert.equal(context.strokeStyle, '#fe2244');
  assert.equal(calls.filter(call => call[0] === 'stroke').length, 2);
  const points = calls.filter(call => call[0] === 'lineTo');
  assert.ok(new Set(points.map(point => point[2])).size > 2);
  assert.deepEqual(points[11].slice(1), calls.filter(call => call[0] === 'moveTo')[1].slice(1));
  assert.equal(points.at(-1)[1], 24);
});


test('Vim paints retain backing size but clear former window and popup pixels on every frame', () => {
  let width=0,height=0,transform;
  const writes=[],clears=[],glyphs=[];
  const context={globalAlpha:1,globalCompositeOperation:'source-over',
    setTransform(...value){transform=value;},
    clearRect(...bounds){
      assert.deepEqual(transform,[1,0,0,1,0,0]);
      assert.deepEqual(bounds,[0,0,width,height]);
      clears.push(bounds);
    },
    save(){},restore(){},beginPath(){},rect(){},clip(){},fillRect(){},strokeRect(){},
    fillText(text){
      assert.equal(this.textBaseline,'middle');
      assert.equal(this.globalAlpha,1);
      assert.equal(this.globalCompositeOperation,'source-over');
      glyphs.push(text);
    }};
  const styleValues={},style=new Proxy(styleValues,{set(target,key,value){
    writes.push(['style',key,value]);target[key]=value;return true;
  }});
  const canvas={style,getContext:()=>context,
    get width(){return width;},set width(value){width=value;writes.push(['width',value]);},
    get height(){return height;},set height(value){height=value;writes.push(['height',value]);}};
  paintVim9(canvas,frame,metrics,1.25);
  assert.deepEqual(writes,[['width',150],['height',120],['style','width','120px'],['style','height','96px']]);
  assert.equal(clears.length,0);
  assert.deepEqual(transform,[1.25,0,0,1.25,0,0]);
  writes.length=0;
  context.globalAlpha=.3;context.globalCompositeOperation='copy';
  const smaller={...frame,revision:frame.revision+1,view:{row:1,column:2,rows:1,columns:4},
    cursor:null,runs:[{row:1,column:2,cells:1,text:'Z'}],completion:null,popups:[]};
  paintVim9(canvas,smaller,metrics,1.25);
  assert.deepEqual(writes,[],'same-size updates must preserve backing and CSS dimensions');
  assert.equal(clears.length,1,'old pixels outside a moved or smaller view must be cleared');
  assert.equal(glyphs.at(-1),'Z');
  paintVim9(canvas,smaller,metrics,2);
  assert.deepEqual(writes,[['width',240],['height',192],['style','width','120px'],['style','height','96px']]);
  assert.equal(clears.length,1,'resizing already clears the backing');
  writes.length=0;
  paintVim9(canvas,{...smaller,columns:11},metrics,2);
  assert.deepEqual(writes,[['width',264],['height',192],['style','width','132px'],['style','height','96px']]);
  writes.length=0;
  paintVim9(canvas,smaller,metrics,Infinity);
  assert.deepEqual([width,height],[120,96]);
  assert.ok(width*height<=16*1024*1024);
  paintVim9(canvas,{...smaller,rows:4096,columns:4096},metrics,1000);
  assert.ok(width>0&&height>0&&width*height<=16*1024*1024);
});


test('a failed clipped Vim paint resets the backing once before a same-size retry', () => {
  let width=0,height=0,clipped=false,fail=false;
  const stack=[],writes=[];
  const reset=()=>{clipped=false;stack.length=0;};
  const context={setTransform(){},beginPath(){},rect(){},fillRect(){},strokeRect(){},
    save(){stack.push(clipped);},restore(){clipped=stack.pop();},clip(){clipped=true;},
    clearRect(){assert.equal(clipped,false,'full clear must escape a failed paint clip');},
    fillText(){if(fail){fail=false;throw new Error('fixture draw failure');}}};
  const canvas={style:{},getContext:()=>context,
    get width(){return width;},set width(value){width=value;writes.push('width');reset();},
    get height(){return height;},set height(value){height=value;writes.push('height');reset();}};
  paintVim9(canvas,frame,metrics,1);
  writes.length=0;
  fail=true;
  assert.throws(()=>paintVim9(canvas,frame,metrics,1),/fixture draw failure/);
  assert.equal(clipped,true);
  assert.equal(stack.length,1);
  assert.deepEqual(writes,[]);
  paintVim9(canvas,frame,metrics,1);
  assert.deepEqual(writes,['width'],'one reset recovers the abandoned save/clip stack');
  assert.equal(clipped,false);
  assert.equal(stack.length,0);
  writes.length=0;
  paintVim9(canvas,frame,metrics,1);
  assert.deepEqual(writes,[],'successful recovery restores the ordinary retained backing path');
});


test('literal ASCII spaces skip ink while backgrounds, decorations and Unicode clusters remain', () => {
  const calls=[];
  const context=new Proxy({}, {get:(object,name)=>object[name]??((...args)=>calls.push([name,...args]))});
  const canvas={style:{},getContext:()=>context};
  const runs=[
    {row:0,column:1,cells:7,text:'  A B  ',style:{background:0x223344,underline:true,strikethrough:true}},
    {row:1,column:1,cells:4,text:'    ',style:{background:0x334455,undercurl:true,special:0xaabbcc}},
    {row:2,column:1,cells:1,text:' \u0301',style:{}},
    {row:2,column:3,cells:2,text:'👩\u200d💻',style:{}},
  ];
  paintVim9(canvas,{...frame,cursor:null,runs},metrics,1.25);
  assert.deepEqual(calls.filter(([name])=>name==='fillText'),[
    ['fillText','A',36,12,12],['fillText','B',60,12,12],
    ['fillText',' \u0301',12,60,12],['fillText','👩\u200d💻',36,60,24],
  ]);
  const fills=calls.filter(([name,x])=>name==='fillRect'&&x===12);
  assert.deepEqual(fills,[
    ['fillRect',12,0,84,24],['fillRect',12,24,48,24],['fillRect',12,48,12,24],
    ['fillRect',12,21,84,1],['fillRect',12,12,84,1],
  ],'run backgrounds and line decorations span literal spaces');
  assert.equal(calls.filter(([name])=>name==='stroke').length,1,'all-space undercurl remains');
  assert.equal(calls.filter(([name])=>name==='lineTo').length,48);
});
