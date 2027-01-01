import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {daylightPalette, drawScene, scatter} from '../web/wallpaper-art.js';
import {frameRate, renderScale, installWallpapers, noteWallpaperActivity} from '../web/wallpaper.js';

const themes = ['aura','winter','christmas','rain','aurora','sakura','ocean','meteors','daylight','dunes','fireflies','orbit'];
test('the picker and settings offer identical choices and names', () => {
  const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
  const picker = html.split('<template id="welcome-theme-picker">')[1].split('</template>')[0];
  const settings = html.split('<select id="workspace-theme">')[1].split('</select>')[0];
  const labels = themes.map(name => [name, name[0].toUpperCase() + name.slice(1)]);
  assert.deepEqual(Array.from(picker.matchAll(/data-theme="(\w+)".*?<\/svg>(\w+)<\/button>/g), ([,id,label]) => [id,label]), labels);
  assert.deepEqual(Array.from(settings.matchAll(/value="(\w+)">(\w+)<\/option>/g), ([,id,label]) => [id,label]), labels);
});

test('the local sky cycles through dawn, daytime, sunset and night, including midnight', () => {
  const keys = [6.5,12,18.5,0].map(hour => daylightPalette(hour).join('/'));
  assert.equal(new Set(keys).size, 4);
  assert.deepEqual(daylightPalette(24), daylightPalette(0));
  assert.deepEqual(daylightPalette(23.9999), daylightPalette(0));
  assert.notDeepEqual(daylightPalette(7), daylightPalette(6.5));
  for (let m = 0; m < 1440; m++) assert.ok(daylightPalette(m/60).every(hex => /^#[0-9a-f]{6}$/.test(hex)));
});

test('particles disperse locally and recover when the pointer fades', () => {
  const pointer = {x:13,y:17,strength:1};
  assert.deepEqual(scatter(20,17,null,100), [20,17]);
  assert.deepEqual(scatter(113,17,pointer,100), [113,17]);
  assert.deepEqual(scatter(20,17,{...pointer,strength:0},100), [20,17]);
  const [x,y] = scatter(20,17,pointer,100);
  assert.ok(x>20 && Math.hypot(x-20,y-17)<100);
  assert.ok(scatter(13,17,pointer,100).every(Number.isFinite));
});

test('typing, output and slow frames lower the cadence and the pixel budget is bounded', () => {
  for (const work of [false,true]) {
    const idle = frameRate(work,false,false);
    assert.ok(idle > frameRate(work,true,false));
    assert.ok(idle > frameRate(work,false,true));
  }
  assert.equal(renderScale(900,600,1),1);
  assert.ok(renderScale(3840,2160,3)**2 * 3840 * 2160 <= 1500001);
});

test('each scene handles narrow welcome and large passive workspaces with balanced transforms', () => {
  let saves = 0;
  const operation = (...args) => {
    for (const arg of args) if (typeof arg==='number') assert.ok(Number.isFinite(arg));
  };
  const gradient = () => ({addColorStop:operation});
  const context = new Proxy({
    save() { saves++; }, restore() { saves--; },
    createLinearGradient:gradient, createRadialGradient:gradient,
  }, {get:(object,key) => object[key] ?? operation});
  for (const theme of themes) {
    for (const [w,h,work] of [[290,310,false],[1920,1080,true]]) {
      for (const hour of [0,12]) {
        drawScene(context,theme,w,h,null,work,null,hour);
        drawScene(context,theme,w,h,0,work,null,hour);
        drawScene(context,theme,w,h,9134,work,{x:50,y:50,strength:.6},hour);
        assert.equal(saves,0);
      }
    }
  }
});

function sceneClock(surfaceId) {
  let observer, delay, id = 0;
  const tasks = new Map();
  const schedule = (callback,ms) => { delay=ms;tasks.set(++id,callback);return id; };
  const cancel = id => tasks.delete(id);
  const reduced = new EventTarget();
  const win = Object.assign(new EventTarget(), {
    devicePixelRatio:1, matchMedia:() => reduced,
    requestAnimationFrame:schedule, cancelAnimationFrame:cancel,
    setTimeout:schedule, clearTimeout:cancel,
    ResizeObserver:class { constructor(cb) { observer = cb; } observe() {} },
    MutationObserver:class { observe() {} },
  });
  const canvases = [];
  const document = Object.assign(new EventTarget(), {
    defaultView:win, hasFocus:() => true, querySelector:() => null,
    documentElement:{toggleAttribute() {}},
    createElement() {
      const canvas = {style:{}, assignments:0, clears:0,
        get width(){return this.w;},set width(v){this.assignments++; this.w=v;},
        get height(){return this.h;},set height(v){this.assignments++; this.h=v;},
        getContext:()=>new Proxy({canvas,setTransform(){},clearRect(){canvas.clears++;},
          createRadialGradient:()=>({addColorStop(){}}),createLinearGradient:()=>({addColorStop(){}})},
          {get:(o,key)=>o[key]??(()=>{})})};
      canvases.push(canvas);
      return canvas;
    },
  });
  const pulse = {animationName:'aether-aura-breathe', pause() { this.paused = true; }};
  const mounted = [];
  const host = {before:(...nodes) => mounted.unshift(...nodes), attachShadow:() => ({append() {}}),
    getBoundingClientRect:() => ({left:0,top:0})};
  const overlay = {cloneNode:()=>host};
  const decoration = {
    querySelector:selector=>selector==='.weather-art'?overlay:null,
    children:[{cloneNode:()=>'aura'}, {cloneNode:()=>'landscape'}, overlay],
  };
  const surface = {id:surfaceId, dataset:{theme:'aura'},prepend:node=>mounted.unshift(node),
    getAnimations(){
      assert.deepEqual(mounted,['aura','landscape',host],'sample animations only after mounting static art');
      return [pulse];
    }};
  const refresh = installWallpapers(document, [surface], decoration);
  const resize = width => observer([{target:host, contentRect:{width, height:width}}]);
  function next() {
    assert.equal(tasks.size,1);
    const [key,cb] = tasks.entries().next().value;
    tasks.delete(key);
    cb();
    assert.equal(tasks.size,1);
  }
  return {tasks,document,win,reduced,resize,refresh,next,canvases,pulse,mounted,host,surface,delay:()=>delay};
}

test('quiet scenes save frames until real interaction, even when a terminal keeps printing', t => {
  let now = 60000;
  t.mock.method(performance,'now',()=>now);
  for (const work of [false,true]) {
    const {tasks,document,resize,next,pulse,delay} = sceneClock(work?'workspace-wallpaper':'startup-welcome');
    resize(720);
    next();
    const active = delay();
    now += 12000;
    noteWallpaperActivity();
    next();next();
    const quiet = delay();
    assert.ok(quiet > active);
    assert.equal(Math.round(1000/(quiet+6)), work ? 8 : 12);
    const phase = pulse.currentTime;
    for (let i=0;i<8;i++) {
      now += quiet+6;
      noteWallpaperActivity();
      next();next();
      assert.ok(Math.abs(delay()-quiet) < 0.01);
    }
    assert.ok(pulse.currentTime > phase,'the scene keeps moving');
    const move = Object.assign(new Event('pointermove'),{clientX:10,clientY:20,pointerType:'mouse'});
    for (let i=0;i<40;i++) document.dispatchEvent(move);
    assert.equal(tasks.size,1);
    assert.equal(delay(),undefined,'resume on the next animation frame');
    now+=16;next();
    assert.ok(delay()<quiet);
    now+=1000;
  }
});

test('pointer or wheel activity cannot wake a paused scene or replace its Daylight timer', t => {
  let now=20000;
  t.mock.method(performance,'now',()=>now);
  const {tasks,document,win,surface,resize,refresh}=sceneClock('workspace-wallpaper');
  resize(720);
  now+=15000;
  win.dispatchEvent(new Event('blur'));
  for (const event of ['pointerdown','pointermove','wheel','beforeinput']) document.dispatchEvent(new Event(event));
  assert.equal(tasks.size,0);
  surface.dataset.theme='daylight';
  refresh.setMotion(false);
  win.dispatchEvent(new Event('focus'));
  const wake=[...tasks.keys()];
  assert.equal(wake.length,1);
  now+=30000;
  for (const event of ['pointerdown','pointermove','wheel','keydown']) document.dispatchEvent(new Event(event));
  assert.deepEqual([...tasks.keys()],wake);
});

test('workspace keyboard activity retains a static sample, output cannot delay resumption',t=>{
  let now=1000;
  t.mock.method(performance,'now',()=>now);
  const {tasks,document,resize,next,pulse}=sceneClock('workspace-wallpaper');
  resize(720);
  document.dispatchEvent(new Event('keydown'));
  now+=15;next();
  assert.equal(pulse.currentTime,0);
  now+=400;
  for(let i=0;i<512;i++)document.dispatchEvent(new Event('beforeinput'));
  assert.equal(tasks.size,1);
  now+=300;next();next();
  assert.equal(pulse.currentTime,0,'continued typing extended the same deadline');
  now+=400;noteWallpaperActivity();next();next();
  assert.ok(pulse.currentTime>0,'normal output does not renew the keyboard hold');
});

test('a cancelled keyframe stays cancelled between a layout change and the next scene refresh', () => {
  const {resize,next,pulse}=sceneClock();
  resize(720);
  assert.ok(pulse.paused);
  // A responsive welcome symbol can disappear before ResizeObserver
  // refreshes the list of animations. Setting currentTime restarts it.
  pulse.playState='idle';
  pulse.currentTime=null;
  next();
  assert.equal(pulse.currentTime,null);
  pulse.playState='paused';
  resize(940);
  assert.ok(Number.isFinite(pulse.currentTime));
});

test('one clock serves SVG and canvas and drops its wakeups and hidden buffers', () => {
  const {tasks,document,win,reduced,resize,refresh,next,canvases,pulse}=sceneClock();
  resize(720);
  for (let i=0; i<10; i++) refresh();
  assert.equal(tasks.size,1);
  for (let i=0; i<4; i++) next();
  assert.ok(pulse.paused && pulse.currentTime >= 0);
  win.dispatchEvent(new Event('blur'));
  assert.equal(tasks.size,0);
  win.dispatchEvent(new Event('focus'));
  assert.equal(tasks.size,1);
  reduced.matches = true;
  reduced.dispatchEvent(new Event('change'));
  assert.equal(tasks.size,0);
  reduced.matches = false;
  reduced.dispatchEvent(new Event('change'));
  assert.equal(tasks.size,1);
  document.hidden = true;
  document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(tasks.size,0);
  document.hidden = false;
  document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(tasks.size,1);
  assert.ok(canvases.some(c => c.width === 720));
  resize(0);
  assert.equal(tasks.size,0);
  assert.ok(canvases.every(c => c.width===0 && c.height===0));
});

test('manual motion preference freezes all scenes without a periodic wakeup and resumes the phase', t => {
  let now = 1000;
  t.mock.method(performance, 'now', () => now);
  for (const id of ['workspace-wallpaper', 'startup-welcome']) {
    const {tasks,document,win,reduced,resize,refresh,next,pulse,surface}=sceneClock(id);
    resize(720);
    now += 100; next();
    const phase = pulse.currentTime;
    assert.ok(phase > 0);
    refresh.setMotion(false);
    assert.equal(tasks.size,0);
    assert.equal(pulse.currentTime,phase);
    surface.dataset.theme='rain';refresh();
    assert.equal(tasks.size,0);
    assert.equal(pulse.currentTime,phase,'theme changes retain the frozen phase');
    noteWallpaperActivity();document.dispatchEvent(new Event('keydown'));
    win.dispatchEvent(new Event('blur'));win.dispatchEvent(new Event('focus'));
    assert.equal(tasks.size,0,'input and focus cannot undo the user preference');
    now += 5000;
    refresh.setMotion(true);
    assert.equal(pulse.currentTime,phase,'resume excludes paused wall time');
    assert.equal(tasks.size,1);
    now += 40;next();
    assert.ok(pulse.currentTime>phase && pulse.currentTime<phase+100);
    reduced.matches=true;reduced.dispatchEvent(new Event('change'));
    refresh.setMotion(false);refresh.setMotion(true);
    assert.equal(tasks.size,0,'resume respects system reduced motion');
    document.hidden=true;document.dispatchEvent(new Event('visibilitychange'));
    reduced.matches=false;reduced.dispatchEvent(new Event('change'));
    refresh.setMotion(false);refresh.setMotion(true);
    assert.equal(tasks.size,0,'resume respects document visibility');
  }
});

test('paused Daylight retains one minute wakeup and drops it while unfocused', () => {
  const {tasks,win,surface,resize,refresh,pulse}=sceneClock('workspace-wallpaper');
  surface.dataset.theme='daylight';resize(720);refresh.setMotion(false);
  assert.equal(tasks.size,1);
  const phase=pulse.currentTime;
  const [id,update]=tasks.entries().next().value;
  tasks.delete(id);update();
  assert.equal(tasks.size,1);
  assert.equal(pulse.currentTime,phase);
  win.dispatchEvent(new Event('blur'));
  assert.equal(tasks.size,0);
  win.dispatchEvent(new Event('focus'));
  assert.equal(tasks.size,1);
});

test('hidden startup scenes allocate layers only on first paint, then reuse them', () => {
  const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
  const template = html.split('<template id="welcome-decoration">')[1].split('</template>')[0];
  assert.match(template,/<div class="weather-art"[^>]*><\/div>\s*$/);
  const {document,resize,refresh,canvases,tasks,mounted,host}=sceneClock('terminal-empty');
  resize(0);
  refresh();
  assert.deepEqual(mounted,[host]);
  assert.equal(canvases.length,0);
  document.hidden=true;
  resize(720);
  assert.deepEqual(mounted,[host]);
  assert.equal(canvases.length,0);
  assert.equal(tasks.size,0);
  document.hidden=false;
  document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(canvases.length,2);
  const front=canvases[1];
  assert.equal(front.width,720);
  resize(0);
  assert.equal(front.width,0);
  assert.equal(tasks.size,0);
  resize(320);
  assert.deepEqual(mounted,['aura','landscape',host]);
  assert.equal(canvases.length,2);
  assert.equal(front.width,320);
  assert.equal(tasks.size,1);
});


test('new scenes keep static artwork cacheable and animate within a bounded draw budget', () => {
  function capture() {
    const commands=[];
    const gradient=()=>({addColorStop(...args){commands.push(['stop',...args]);}});
    const context=new Proxy({createLinearGradient:gradient,createRadialGradient:gradient}, {
      get:(object,key)=>object[key]??((...args)=>commands.push([key,...args])),
      set:(object,key,value)=>{commands.push([key,typeof value==='object'?'gradient':value]);return true;},
    });
    return {context,commands};
  }
  for(const theme of ['dunes','fireflies','orbit']) {
    const sample=(time,work=false)=>{
      const {context,commands}=capture();
      drawScene(context,theme,960,600,time,work,null,12);
      return commands;
    };
    assert.deepEqual(sample(null),sample(null,true),'workspace shares the cached landscape');
    assert.notDeepEqual(sample(0),sample(1),'foreground changes with scene time');
    assert.ok(sample(1,true).length<sample(1).length,'working scene reduces animated detail');
    assert.ok(sample(null).length<6000,'background geometry remains bounded');
  }
});

test('switching at a fixed resolution reuses layer storage and clears previous particles on Aura',()=>{
  const {resize,refresh,canvases,surface}=sceneClock('workspace-wallpaper');
  surface.dataset.theme='dunes';resize(720);
  const counts=canvases.map(c=>c.assignments);
  for(const theme of ['aurora','orbit','fireflies']){
    surface.dataset.theme=theme;refresh();resize(720);
    assert.deepEqual(canvases.map(c=>c.assignments),counts);
  }
  const old=canvases[1].clears;
  surface.dataset.theme='aura';refresh();
  assert.equal(canvases[0].width,0);
  assert.equal(canvases[1].clears,old+1);
  assert.equal(canvases[1].assignments,counts[1]);
});

test('compact workspace foregrounds trim animated detail without reducing welcome scenes',()=>{
  function operations(theme,width,height,working){
    let n=0;
    const gradient=()=>({addColorStop(){}});
    const ctx=new Proxy({createRadialGradient:gradient,createLinearGradient:gradient},
      {get:(o,key)=>o[key]??(()=>{n++;})});
    drawScene(ctx,theme,width,height,1.76,working,null,12);
    return n;
  }
  for(const theme of themes.filter(t=>t!=='aura')){
    const small=operations(theme,360,240,true);
    assert.ok(small>0 && small<operations(theme,1280,720,true),theme);
    assert.ok(small<operations(theme,360,240,false),theme);
  }
});
