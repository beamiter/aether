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

function draw(scene, scale = 2, options) {
  const calls = [], stack = [];
  const context = new Proxy({
    save() { stack.push({...this}); },
    restore() {
      const state = stack.pop();
      for (const key of Object.keys(this)) if (!(key in state)) delete this[key];
      Object.assign(this, state);
    },
  }, {
    get: (object, name) => object[name] ?? ((...args) => calls.push({
      name, args, fill: object.fillStyle, stroke: object.strokeStyle, shadow: object.shadowBlur,
    })),
  });
  paintVim9({style: {}, getContext: () => context}, scene, metrics, scale, options);
  assert.equal(stack.length, 0);
  return calls;
}

test('indent guides snap to device pixels and overscan stops at each split edge', () => {
  const guide = {row: -2, rows: 5, column: 3, color: 0x123123, active: false};
  const view = {row: 1, column: 1, columns: 7, rows: 2};
  const scene = guides => ({...frame, window: 1, windows: [{view, window: 1, textoff: 2, indent_guides: guides}]});
  for (const bad of [{row: -9}, {rows: 13}, {rows: 0}, {column: 2}, {column: 8},
    {column: 3.1}, {color: 0x1000000}, {active: 1}]) {
    assert.equal(canPaintVim9(scene([{...guide, ...bad}]), metrics, terminal), false);
  }
  assert.equal(canPaintVim9(scene(Array(257).fill(guide)), metrics, terminal), false);
  const setup = scene([guide, {...guide, row: 1, column: 5, active: true}, {...guide, row: 2}]);
  assert.ok(canPaintVim9(setup, metrics, terminal));
  assert.equal(canPaintVim9({...setup, window: 2}, metrics, terminal), false, 'active guide in inactive split');
  const guides = calls => calls.filter(call => call.name === 'fillRect' && call.fill === '#123123');
  const calls = draw(setup);
  assert.deepEqual(guides(calls).map(call => call.args), [[42, 24, .5, 48], [65.5, 48, 1.5, 24]]);
  for (const {args: [x,, width]} of guides(draw(setup, 1.25))) {
    assert.ok(Number.isInteger(x * 1.25) && Number.isInteger(width * 1.25));
  }
  assert.equal(calls.filter(call => call.name === 'fillRect').at(-1).fill, '#22fe88', 'cursor stays above guides');
  assert.equal(guides(draw({...setup, supported: false})).length, 0);
});

test('block caret inverts the final cell style and redraws only its glyph or wide cluster', () => {
  const appearance = {shape: 'block', style: {reverse: true}};
  const scene = {...frame, cursor: {...frame.cursor, column: 2, width: 1, appearance}};
  const ascii = draw(scene);
  assert.deepEqual(ascii.filter(call => call.name === 'fillText').map(call => call.args[0]), ['X', 'Y', '你', 'Y']);
  assert.equal(ascii.filter(call => call.name === 'fillRect').at(-1).fill, '#2054fe');
  assert.equal(ascii.filter(call => call.name === 'fillText').at(-1).fill, '#102030');
  const wide = draw({...scene, cursor: {...frame.cursor, appearance}, runs: [...frame.runs,
    {...frame.runs[1], style: {foreground: 0xbbaa00, background: 0x789abc, reverse: true}}]});
  const block = wide.filter(call => call.name === 'fillRect').at(-1);
  const glyph = wide.filter(call => call.name === 'fillText').at(-1);
  assert.deepEqual([block.fill, ...block.args], ['#789abc', 36, 24, 24, 24]);
  assert.deepEqual([glyph.fill, ...glyph.args], ['#bbaa00', '你', 36, 36, 24]);
  const legacy = draw({...frame, cursor: {...frame.cursor, appearance: null}});
  assert.ok(legacy.some(call => call.name === 'strokeRect'));
});

test('only padded Vim cards round their corners and shadow effects stop before row ink', () => {
  const overlay = {id: 1, zindex: 200, view: {row: 0, column: 1, rows: 3, columns: 7},
    default_style: {foreground: 0xabcdef}, runs: [{row: 1, column: 2, cells: 1, text: 'P'}]};
  for (const kind of ['picker', 'signature', 'hover', 'diagnostic', 'completion_documentation']) {
    const calls = draw({...frame, popups: [{...overlay, kind}]});
    assert.deepEqual(calls.find(call => call.name === 'roundRect').args, [12, 0, 84, 72, 6]);
    assert.equal(calls.find(call => call.name === 'fill').shadow, 12);
    assert.equal(calls.find(call => call.name === 'fillText' && call.args[0] === 'P').shadow, undefined);
    assert.equal(calls.find(call => call.name === 'stroke').stroke, '#abcdef33');
  }
  const menu = draw({...frame, completion: overlay});
  assert.ok(menu.some(call => call.name === 'fillRect' && call.shadow === 8));
  assert.ok(!menu.some(call => call.name === 'roundRect'));
  const plain = draw({...frame, popups: [overlay]});
  assert.ok(!plain.some(call => call.name === 'roundRect' || call.name === 'stroke' || call.shadow));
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

test('owned aligned Vim base backgrounds omit only fills proven untouched by earlier runs',()=>{
 const owned={ownedOpaqueContext:true};
 function model(){
  let width=0,height=0,data=new Uint32Array(),scale=1,fill='#000000',clip=null,path=[];
  const stack=[],fills=[];
  const inside=(x,y)=>!clip||clip.some(([left,top,w,h])=>x>=left&&x<left+w&&y>=top&&y<top+h);
  const rect=(x,y,w,h,value)=>{
   for(let row=Math.max(0,Math.floor(y));row<Math.min(height,Math.ceil(y+h));row++)
    for(let column=Math.max(0,Math.floor(x));column<Math.min(width,Math.ceil(x+w));column++)
     if(inside(column,row))data[row*width+column]=value;
  };
  const color=()=>((0xff000000|parseInt(fill.slice(1),16))>>>0);
  const g={globalAlpha:1,globalCompositeOperation:'source-over',filter:'none',shadowBlur:0,shadowOffsetX:0,shadowOffsetY:0,
   get fillStyle(){return fill;},set fillStyle(value){fill=value;},
   setTransform(value){scale=value;},clearRect(x,y,w,h){rect(x*scale,y*scale,w*scale,h*scale,0);},
   save(){stack.push([clip,fill]);},restore(){[clip,fill]=stack.pop();},beginPath(){path=[];},
   rect(x,y,w,h){path.push([x*scale,y*scale,w*scale,h*scale]);},
   clip(){
    clip=clip?clip.flatMap(([x,y,w,h])=>path.map(([a,b,c,d])=>{
     const left=Math.max(x,a),top=Math.max(y,b);return [left,top,Math.max(0,Math.min(x+w,a+c)-left),Math.max(0,Math.min(y+h,b+d)-top)];
    })):path;
   },
   fillRect(x,y,w,h){fills.push([fill,x,y,w,h]);rect(x*scale,y*scale,w*scale,h*scale,color());},
   fillText(text,x,y){rect((x+1)*scale,(y-1)*scale,scale,scale,color()^text.charCodeAt(0));},
   moveTo(){},lineTo(){},stroke(){},strokeRect(){}};
  const reset=()=>{data=new Uint32Array(width*height);clip=null;stack.length=0;
   Object.assign(g,{globalAlpha:1,globalCompositeOperation:'source-over',filter:'none',shadowBlur:0,shadowOffsetX:0,shadowOffsetY:0});};
  const canvas={style:{},getContext:()=>g,
   get width(){return width;},set width(value){width=value;reset();},
   get height(){return height;},set height(value){height=value;reset();}};
  return {canvas,g,fills,words:()=>data,pixel:(x,y)=>data[y*width+x],stack};
 }
 const scene={...frame,rows:4,columns:8,cursor:null,view:{row:0,column:0,rows:3,columns:8},
  default_style:{foreground:0xffffff,background:0x112233},
  runs:Array.from({length:3},(_,row)=>({row,column:0,cells:8,text:'~'+' '.repeat(7),style:{foreground:0x445566}}))};
 for(const dpr of [1,2]){
  const baseline=model(),candidate=model();
  paintVim9(baseline.canvas,scene,metrics,dpr);paintVim9(candidate.canvas,scene,metrics,dpr,owned);
  assert.equal(baseline.fills.length,4);assert.equal(candidate.fills.length,1);
  assert.deepEqual(candidate.words(),baseline.words());
  assert.equal(candidate.pixel(1,95*dpr),0,'outside Vim windows remains transparent');
  assert.equal(candidate.stack.length,0);
 }
 const mixed={...scene,windows:[{view:{row:0,column:0,rows:2,columns:3}},
  {view:{row:1,column:4,rows:2,columns:4}}],runs:[
   {row:0,column:0,cells:8,text:'        ',style:{background:0xcc2200}},
   {row:0,column:1,cells:2,text:'ab'},
   {row:1,column:0,cells:2,text:'cd'},
   {row:1,column:4,cells:4,text:'efgh',style:{foreground:0x44cc55,reverse:true}},
   {row:1,column:5,cells:2,text:'ij'},
   {row:2,column:6,cells:2,text:'kl',style:{background:0xaaaa22}},
   {row:2,column:0,cells:4,text:'mnop'},
  ]};
 const old=model(),next=model();paintVim9(old.canvas,mixed,metrics,1);paintVim9(next.canvas,mixed,metrics,1,owned);
 assert.deepEqual(next.words(),old.words());
 assert.ok(next.fills.some(fill=>JSON.stringify(fill)===JSON.stringify(['#112233',60,24,24,24])),
  'a later default run must erase overlapping non-base/reverse background');
 assert.equal(next.pixel(65,26),0xff112233);assert.equal(next.pixel(40,26),0,'window union gaps stay transparent');
 const completion={view:{row:2,column:1,rows:1,columns:4},default_style:{background:0x334455},
  runs:[{row:2,column:1,cells:4,text:'ABCD'}]};
 const overlays={...scene,completion},a=model(),b=model();
 paintVim9(a.canvas,overlays,metrics,1);paintVim9(b.canvas,overlays,metrics,1,owned);
 assert.deepEqual(a.words(),b.words());
 assert.equal(b.fills.filter(fill=>fill[0]==='#334455').length,2,'overlay base and run fills are unchanged');
 for(const [label,geometry,dpr,effect]of [
  ['fractional',metrics,1.25,()=>{}],['origin',{...metrics,origin_x:.5},1,()=>{}],
  ['cell metrics',{...metrics,cell_width:11.5},1,()=>{}],
  ['filter',metrics,1,g=>{g.filter='blur(1px)';}],['shadow',metrics,1,g=>{g.shadowBlur=2;}],
 ]){
  const control=model(),candidate=model();
  paintVim9(control.canvas,scene,geometry,dpr);paintVim9(candidate.canvas,scene,geometry,dpr,owned);
  control.fills.length=candidate.fills.length=0;effect(control.g);effect(candidate.g);
  const update={...scene,revision:scene.revision+1};
  paintVim9(control.canvas,update,geometry,dpr);paintVim9(candidate.canvas,update,geometry,dpr,owned);
  assert.deepEqual(candidate.fills,control.fills,label+' keeps complete backgrounds');
  assert.deepEqual(candidate.words(),control.words());
 }
 const large={...scene,rows:24,columns:80,view:{row:0,column:0,rows:23,columns:80},
  runs:Array.from({length:23},(_,row)=>({row,column:0,cells:80,text:'~'+' '.repeat(79)}))};
 const empty=model();paintVim9(empty.canvas,large,metrics,1,owned);
 assert.equal(empty.fills.length,1,'default 80x24 empty buffer removes 23 duplicate row fills');
});

test('fractional scrolling projects real edge rows, guides and the cursor through the same split clip', () => {
  const edge = {window:7, row:0, column:3, cells:1, text:'W'};
  const scene = {...frame, window:7, windows:[
    {window:7,view:{row:0,column:0,rows:2,columns:10},
      overscan:[{row:-1, runs:[{...edge,text:'B'}]}, {row:2, runs:[edge]}],
      indent_guides:[{row:0, rows:3, column:2, color:0x123123}]},
    {window:8,view:{row:3,column:0,rows:1,columns:10}},
  ],runs:frame.runs.map(run=>({...run,window:7}))};
  const calls = draw(scene,2,{motion:{offsets:new Map([[7,-.25]])}});
  assert.deepEqual(calls.filter(c=>c.name==='translate').map(c=>c.args),[[0,-6],[0,0],[0,-6]]);
  assert.deepEqual(calls.filter(c=>c.name==='fillText').map(c=>c.args[0]),['X','Y','你','W']);
  assert.deepEqual(calls.find(c=>c.name==='fillText' && c.args[0]==='W').args,['W',36,60,12]);
  assert.deepEqual(calls.find(c=>c.name==='fillRect' && c.fill==='#123123').args,[30,6,.5,48]);
  assert.equal(calls.filter(c=>c.name==='rect'&&c.args[3]===48).length,3);
});

test('moving block clips the current source text instead of dragging the destination glyph', () => {
  const scene={...frame, window:7, windows:[{window:7,view:frame.view}],
    cursor:{...frame.cursor,column:3,width:1,appearance:{shape:'block',style:{reverse:true}}},
    runs:[{window:7,row:1,column:0,cells:4,text:'ABCD'}]};
  const calls=draw(scene,2,{motion:{cursor:{row:1,column:1.25}}});
  assert.deepEqual(calls.filter(c=>c.name==='fillText').map(c=>c.args[0]),['A','B','C','D','B','C']);
  assert.deepEqual(calls.filter(c=>c.name==='rect').at(-1).args,[15,24,12,24]);
});

test('scrolling completions keep candidate glyphs and Vim thumb geometry in a narrow, pixel-aligned rail', () => {
  const view={row:0,column:1,rows:3,columns:7};
  const runs=[0,1,2].flatMap(row=>[
    {row,column:1,text:'       ',cells:7,style:{background:row===1?0x223366:0x112233}},
    {row,column:2,text:'示',cells:2},
  ]);
  const rail=[0,1,2].map(row=>({row,column:7,cells:1,text:' ',style:{background:row===0?0x223344:0xfacade}}));
  const scene={...frame,completion:{view,runs:[...runs,...rail],
    default_style:{background:0x112233,foreground:0xbbddff}}};
  const calls=draw(scene,1.25);
  assert.deepEqual(calls.filter(c=>c.name==='fillText'&&c.args[0]==='示').length,3);
  const bars=calls.filter(c=>c.name==='roundRect'&&c.args[2]<6);
  assert.deepEqual(calls.find(c=>c.name==='roundRect'&&c.fill==='#223366').args,[13.5,24.75,69,22.5,4]);
  assert.deepEqual(bars.map(c=>[c.fill,c.args[1],c.args[3]]),[['#223344',0,24],['#facade',24,48]]);
  assert.ok(bars.every(c=>Number.isInteger(c.args[0]*1.25)&&c.args[2]<6));
  const accent=c=>c.name==='fillRect'&&c.fill==='#bbddff'&&c.args[2]<4;
  assert.equal(calls.filter(accent).length,1);
  runs[3].column=1;
  rail[2].text='!';
  const custom=draw(scene,1.25);
  assert.ok(!custom.some(c=>c.name==='roundRect'&&c.args[2]<6||accent(c)));
  assert.ok(custom.some(c=>c.name==='fillText'&&c.args[0]==='!'));
});
