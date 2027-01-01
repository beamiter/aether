import {drawScene} from './wallpaper-art.js';

let busyUntil = 0;
export function noteWallpaperActivity() {
  busyUntil = performance.now() + 680;
}

export function frameRate(work, busy, slow, resting = false) {
  if (slow) return 8;
  if (resting) return work ? 8 : 12;
  if (busy) return work ? 10 : 15;
  return work ? 24 : 36;
}

export function renderScale(width, height, dpr) {
  // Two layers budget at most 12 MB of raw pixels even on a 4K monitor.
  return Math.min(1.5, dpr, Math.sqrt(1_500_000 / (width * height)));
}

function makeScene(document, surface, decoration) {
  // Only the empty weather overlay is needed to observe the available area.
  // A plain shell can skip both welcome screens, including their SVG trees.
  const overlay = decoration?.querySelector('.weather-art');
  const host = overlay ? overlay.cloneNode(true) : surface.querySelector('.weather-art');
  if (overlay) surface.prepend(host);
  function layer(root) {
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none';
    canvas.width = canvas.height = 0;
    root.append(canvas);
    return canvas.getContext('2d');
  }
  let layers;
  const work = surface.id === 'workspace-wallpaper';
  let width = 0, height = 0, lastMinute, lastHour, lastTheme, scale, lit = false;
  function prepare() {
    if (!decoration) return;
    // The overlay is the last layer. Keep it (and its observer) in place
    // and attach the static layers before sampling animations in refresh.
    const art = [...decoration.children].filter(node => node !== overlay);
    host.before(...art.map(node => node.cloneNode(true)));
    decoration = null;
  }
  function resize(w,h) {
    if (w===width && h===height) return;
    width = w;
    height = h;
    lastTheme = null;
    if (layers && (!w || !h)) {
      for (const c of layers) c.canvas.width = c.canvas.height = 0;
    }
  }
  function draw(time, pointer, dpr) {
    // A plain launch can skip both welcome scenes. Only allocate layers
    // when their host is measurable and its first sample is actually due.
    if (!layers) {
      const root = host.attachShadow({mode:'open'});
      layers = [layer(root), layer(root)];
    }
    const [back, front] = layers;
    const theme = surface.dataset.theme;
    const factor = renderScale(width, height, dpr);
    const refresh = theme !== lastTheme || factor !== scale;
    if (refresh) {
      scale = factor;
      lastTheme = theme;
      for (const c of layers) {
        const native = c === back && ['winter','christmas','aura'].includes(theme);
        // Even assigning the existing dimensions clears the canvas and may
        // allocate a new backing store. Reuse it during live gallery browsing.
        const w = native ? 0 : Math.ceil(width * scale);
        const h = native ? 0 : Math.ceil(height * scale);
        if (c.canvas.width !== w) c.canvas.width = w;
        if (c.canvas.height !== h) c.canvas.height = h;
        c.setTransform(scale,0,0,scale,0,0);
      }
    }
    const minute = theme === 'daylight' ? Math.floor(Date.now() / 60000) : 0;
    if (refresh || lastMinute !== minute) {
      lastMinute = minute;
      if (back.canvas.width) {
        const date = new Date();
        lastHour = date.getHours() + date.getMinutes()/60;
        back.save();
        drawScene(back, theme, width, height, null, work, null, lastHour);
        back.restore();
      }
    }
    if (theme === 'aura' && !pointer && !lit) {
      if (refresh) front.clearRect(0,0,width,height);
      return;
    }
    lit = !!pointer;
    let local = null;
    if (pointer) {
      const {left, top} = host.getBoundingClientRect();
      local = {x:pointer.x-left, y:pointer.y-top, strength:pointer.strength};
    }
    front.clearRect(0,0,width,height);
    front.save();
    drawScene(front, theme, width, height, time, work, local, lastHour);
    front.restore();
  }
  return {surface, host, work, prepare, resize, draw, visible: () => width > 0 && height > 0};
}

// One document, one clock, one pending wakeup regardless of tab/pane count.
// ResizeObserver also reports display:none, so hidden heroes drop their buffers.
export function installWallpapers(document, surfaces, decoration) {
  const win = document.defaultView;
  if (!win?.ResizeObserver) {
    if (decoration) for (const surface of surfaces) surface.prepend(decoration.cloneNode(true));
    const refresh = () => {};
    refresh.setMotion = enabled => document.documentElement?.toggleAttribute('data-wallpaper-paused', !enabled);
    return refresh;
  }
  const scenes = surfaces.map(surface => makeScene(document, surface, decoration));
  const reduced = win.matchMedia('(prefers-reduced-motion: reduce)');
  let active = [], animations = [], target, pointer;
  let timer, raf, last, due, slowUntil = 0, misses = 0, time = 0;
  const idleMs = 12000;
  let typingUntil = 0, restAt = null;
  let focused = document.hasFocus();
  let motion = true;
  function updatePointer(dt) {
    const amount = 1 - Math.exp(-dt/115);
    if (target) {
      pointer ??= {...target, strength:0};
      pointer.x += (target.x-pointer.x)*amount;
      pointer.y += (target.y-pointer.y)*amount;
      pointer.strength += (1-pointer.strength)*amount;
    } else if (pointer) {
      pointer.strength *= 1-amount;
      if (pointer.strength < .01) pointer = null;
    }
  }
  function paint() {
    for (const scene of active) scene.draw(time, pointer, win.devicePixelRatio);
    for (const animation of animations) {
      // A responsive layout can cancel a keyframe before ResizeObserver
      // runs. Seeking an idle animation would recreate it on a hidden node.
      if (animation.playState !== 'idle') animation.currentTime = time * 1000;
    }
  }
  function schedule(delay) {
    timer = win.setTimeout(() => { raf = win.requestAnimationFrame(tick); }, delay);
  }
  // PTY output alone can run for hours. Only a user gesture brings the
  // background back to interactive speed, without waiting out a slow frame.
  function interact() {
    if (restAt === null) return;
    const now = performance.now();
    if (now >= restAt) {
      win.clearTimeout(timer);
      win.cancelAnimationFrame(raf);
      raf = win.requestAnimationFrame(tick);
    }
    restAt = now + idleMs;
  }
  function tick() {
    const now = performance.now();
    // A transparent terminal sees every workspace animation underneath it.
    // Keep the last canvas and SVG sample during keyboard input. Extending
    // the quiet period does not enqueue a wakeup for each key. PTY output
    // alone still uses the adaptive cadence and cannot hold the scene.
    if (now < typingUntil && active.every(scene => scene.work)) {
      last = due = typingUntil;
      schedule(Math.ceil(typingUntil - now));
      return;
    }
    const dt = Math.min(160, now - last);
    last = now;
    time += dt/1000;
    updatePointer(dt);
    paint();
    const end = performance.now();
    // A single late first paint after a theme change is not sustained load.
    misses = end - now > 8 || now - due > 35 ? misses + 1 : Math.max(0, misses-1);
    if (misses >= 2) {
      slowUntil = now + 1800;
      misses = 0;
    }
    const rate = frameRate(active[0].work, now < busyUntil, now < slowUntil, now >= restAt);
    due = now + 1000/rate;
    schedule(Math.max(0, due-end-6));
  }
  function refresh() {
    restAt = null;
    win.cancelAnimationFrame(raf);
    win.clearTimeout(timer);
    active = scenes.filter(scene => scene.visible());
    const paused = document.hidden || !focused || !!document.querySelector('dialog:modal');
    document.documentElement.toggleAttribute('data-wallpaper-paused', paused || !motion || reduced.matches);
    if (paused || !motion || reduced.matches || !active.length) target = pointer = null;
    animations = [];
    if (!active.length || document.hidden) return;
    // Sample CSS keyframes (breathing aura, walking deer) on the same
    // adaptive clock. Never take control of unrelated UI transitions.
    for (const scene of active) scene.prepare();
    for (const {surface} of active) {
      for (const animation of surface.getAnimations({subtree:true})) {
        if (!/^(aether-aura-|aether-spark-pulse$|deer-|garland$)/.test(animation.animationName)) continue;
        animation.pause();
        animations.push(animation);
      }
    }
    paint();
    if (!paused && motion && !reduced.matches) {
      last = due = performance.now();
      restAt = last + idleMs;
      raf = win.requestAnimationFrame(tick);
    } else if (!paused && active.some(scene => scene.surface.dataset.theme === 'daylight')) {
      // Reduced motion keeps a still photograph. Only the local clock changes.
      timer = win.setTimeout(refresh, 60000 - Date.now()%60000);
    }
  }
  const observer = new win.ResizeObserver(entries => {
    for (const {target, contentRect} of entries) {
      scenes.find(scene => scene.host === target).resize(contentRect.width, contentRect.height);
    }
    refresh();
  });
  for (const scene of scenes) observer.observe(scene.host);
  reduced.addEventListener('change', refresh);
  document.addEventListener('visibilitychange', refresh);
  win.addEventListener('focus', () => { focused = true; refresh(); });
  win.addEventListener('blur', () => { focused = false; refresh(); });
  const dialogs = new win.MutationObserver(changes => {
    if (changes.some(change => change.target.localName === 'dialog')) refresh();
  });
  dialogs.observe(document.body, {subtree:true, attributeFilter:['open']});
  const passive = {capture:true, passive:true};
  const typing = () => {
    interact();
    noteWallpaperActivity();
    typingUntil = busyUntil;
  };
  for (const name of ['keydown','beforeinput']) document.addEventListener(name, typing, passive);
  document.addEventListener('wheel', () => { interact(); noteWallpaperActivity(); }, passive);
  document.addEventListener('pointerdown', interact, passive);
  document.addEventListener('pointermove', event => {
    if (focused && motion && !reduced.matches && active.length && event.pointerType !== 'touch') {
      interact();
      target = {x:event.clientX, y:event.clientY};
    }
  }, passive);
  document.addEventListener('pointerleave', () => { target = null; });
  refresh.setMotion = enabled => {
    enabled = enabled === true;
    if (motion === enabled) return;
    motion = enabled;
    refresh();
  };
  return refresh;
}
