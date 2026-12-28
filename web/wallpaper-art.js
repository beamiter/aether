// All motion is derived from a single scene clock. The static layer only
// changes on resize, theme selection or a new minute in the local sky.
const {PI, sin, cos, abs, min, max} = Math;
const turn = 2 * PI;
const wrap = (x, period) => (x % period + period) % period;
const unit = t => min(1, max(0, t));
const mix = (a, b, t) => a + (b - a) * t;

// Deterministic positions keep stars and branches in place when resizing.
function noise(i) {
  const n = Math.imul(i + 173, 0x9e3779b9);
  const h = Math.imul(n ^ (n >>> 16), 0x85ebca6b);
  return (h >>> 8) / 16777216;
}

function stops(gradient, colors) {
  colors.forEach((color, i) => gradient.addColorStop(i / (colors.length - 1), color));
  return gradient;
}

function sky(c, w, h, colors) {
  c.fillStyle = stops(c.createLinearGradient(0, 0, 0, h), colors);
  c.fillRect(0, 0, w, h);
}

function disc(c, x, y, r, color) {
  c.fillStyle = color;
  c.beginPath();
  c.arc(x, y, r, 0, turn);
  c.fill();
}

function glow(c, x, y, r, color) {
  const bloom = c.createRadialGradient(x, y, 0, x, y, r);
  bloom.addColorStop(0, color);
  bloom.addColorStop(1, 'transparent');
  c.fillStyle = bloom;
  c.fillRect(x - r, y - r, 2*r, 2*r);
}

function stroke(c, x, y, u, v, width, color) {
  c.strokeStyle = color;
  c.lineWidth = width;
  c.beginPath();
  c.moveTo(x, y);
  c.lineTo(u, v);
  c.stroke();
}

function star(c, x, y, r, color) {
  c.fillStyle = color;
  c.beginPath();
  for (let i = 0; i < 8; i++) {
    const size = i % 2 ? .19 * r : r;
    c.lineTo(x + cos(i*PI/4) * size, y + sin(i*PI/4) * size * 1.3);
  }
  c.fill();
}

function stars(c, w, h, count, t = 0) {
  for (let i = 0; i < count; i++) {
    const x = w*noise(i), y = h*noise(i+529), z = noise(i+333);
    const r = (.7 + .3*sin(t*1.2 + i)) * (.4 + z*1.35);
    if (i % 23 === 0) {
      glow(c, x, y, r*12, '#cdedff47');
      star(c, x, y, r*3, '#edfbff');
    } else disc(c, x, y, r, i%3 === 0 ? '#ffe9cda1' : '#c5e8fba0');
  }
}

// Attraction is never applied to the actual pointer or the terminal hit map.
export function scatter(x, y, pointer, reach) {
  if (!pointer) return [x,y];
  const dx = x - pointer.x, dy = y - pointer.y;
  const d = Math.hypot(dx,dy);
  if (d >= reach) return [x,y];
  const range = pointer.strength * reach * .73 * (1 - d/reach)**2;
  const a = Math.atan2(dy,dx) + .24;
  return [x + cos(a)*range, y + sin(a)*range];
}

// Keep the same deterministic samples as a pane grows or shrinks. Only
// the animated overlay changes density, never the cached landscape.
function particles(work,w,h,cap,welcome=cap) {
  return work ? Math.ceil(cap*max(.25,min(1,w*h/(960*540)))) : welcome;
}

function snow({c,w,h,s,t,work,pointer}) {
  const count = min(work ? 110 : 268, max(work ? 12 : 36, w*h/(work ? 7300 : 3400)));
  c.lineCap = 'round';
  for (let i = 0; i < count; i++) {
    const z = noise(i+148), a = (.38 + .22*z)*t + i;
    const [x,y] = scatter(w*noise(i) + s*(sin(a)*16 + cos(a*.57)*12),
      wrap(noise(i+718)*(h+28) + t*(13+36*z)*s*(work ? .72 : 1), h+28)-14, pointer, s*125);
    c.globalAlpha = (.32 + .63*z)*(work ? .8 : 1);
    if (i % 14) disc(c, x, y, (.8 + 1.6*z)*s, '#f4fcff');
    else {
      c.save();
      c.translate(x,y);
      c.rotate(a*.6);
      c.scale(s,s);
      c.strokeStyle = '#effbff';
      c.lineWidth = 1.15;
      c.beginPath();
      const r = 5 + z*3.5;
      for (let j = 0; j < 6; j++) {
        c.rotate(PI/3);
        c.moveTo(0,0); c.lineTo(0,r);
        c.moveTo(-.23*r,.79*r); c.lineTo(0,.54*r); c.lineTo(.23*r,.79*r);
      }
      c.stroke();
      c.restore();
    }
  }
  c.globalAlpha = 1;
}

function skyline({c,w,h,s}) {
  sky(c, w, h, ['#071124','#1b2850','#533762','#101b32']);
  glow(c,.18*w,.44*h, .63*h, '#08a2e380');
  glow(c,.86*w,.58*h, .45*h, '#ff647a77');
  // Reflected towers and narrow bands of street light across the water.
  for (let depth = 0; depth < 3; depth++) {
    let x = -12*s;
    for (let i = depth*176; x < w; i++) {
      const width = (28 + 72*noise(i))*s;
      const y = h*(.21 + depth*.15 + .28*noise(i+48));
      c.fillStyle = ['#1d2e51','#10223d','#091932'][depth];
      c.fillRect(x,y,width+1,h-y);
      if (i%5 === 3) {
        stroke(c,x+width*.7,y,x+width*.7,y-44*s,s*2,'#122942');
        glow(c,x+width*.7,y-44*s,10*s,'#ff726b');
      }
      const lamp = ['#75dcff','#ffb082','#ff78bd'][i%3];
      if (i%3 && depth) {
        c.fillStyle = lamp+'af';
        c.fillRect(x+2*s,y,2*s,h*.09);
        glow(c,x,y+8*s,28*s,lamp+'73');
      }
      for (let k=0; k<width/(9*s)-1; k++) {
        for (let j=1; y+j*13*s<h*.81; j++) {
          if (noise(i*324+k*17+j)<.4) continue;
          c.fillStyle = j%5 === 0 ? '#ffdc9b7d' : lamp+'70';
          c.fillRect(x+(4+k*9)*s,y+j*13*s,4*s,6*s);
        }
      }
      x += width;
    }
  }
  const base = h*.81;
  c.fillStyle = '#0b1732';
  c.fillRect(0,base,w,h-base);
  for (let i=0; i<52; i++) {
    const x = noise(i)*w, color = ['#ffbe76','#44c9ff','#f577ae'][i%3];
    glow(c, x, base, (16 + 46*noise(i+152))*s, color+'8e');
    disc(c,x,base-3*s,(1.5 + 3*noise(i+82))*s,color+'d7');
    for (let j=0; j<15; j++) {
      const r = noise(i*17+j);
      c.fillStyle = color+'46';
      c.fillRect(x-s*(5+6*sin(i+j)),base+r*(h-base),s*(4+11*r),1.6*s);
    }
  }
  // Frosted distant skyline, drawn only when the paper changes.
  c.fillStyle = '#0615344d';
  c.fillRect(0,0,w,h);
}

function rain({c,w,h,s,t,work,pointer}) {
  for (let i=0, n=particles(work,w,h,85,214); i<n; i++) {
    const z = noise(i+374), rate = 128 + z*225;
    const y = wrap(noise(i+87)*h + t*rate, h+64) - 32;
    const x = wrap(noise(i)*w - y*.17 + w, w);
    const length = (12 + 26*z)*s;
    stroke(c,x,y,x-length*.17,y+length,.6+z,'#bce7ff50');
  }
  for (let i=0, n=particles(work,w,h,42,104); i<n; i++) {
    const z = noise(i+567);
    const v = t*(.4 + z*.83) + i;
    const [x,y] = scatter(w*noise(i+112), wrap(h*noise(i+34) + 7*(v - sin(v)), h+80)-40, pointer, 85*s);
    const r = s*(1+z**3*5.4);
    if (r>3) stroke(c,x,y,x+.5,y-5*r,1.6*r,'#c4efff0d');
    c.save();
    c.translate(x,y); c.scale(1,1.3);
    disc(c,0,0,r,'#06122da1');
    c.beginPath(); c.arc(0,0,r,.35,2.4); c.strokeStyle = '#cef3ff8c'; c.lineWidth = s; c.stroke();
    disc(c,-r*.32,-r*.4,r*.18,'#d5eeffcb');
    c.restore();
  }
}

function ridges(c,w,h,base,amplitude,color,seed) {
  c.beginPath();
  c.moveTo(0,h);
  for (let i=0; i<=100; i++) {
    const y = base - amplitude*(.45*sin(i*.17+seed)+.33*sin(i*.34+seed)+.19*noise(i+seed)+.4);
    c.lineTo(i*w/100,y*h);
  }
  c.lineTo(w,h); c.closePath(); c.fillStyle = color; c.fill();
}

function lake({c,w,h,s}, level, color, shimmer) {
  c.fillStyle = color;
  c.fillRect(0,h*level,w,h*(1-level));
  for (let i=0; i<138; i++) {
    const r = noise(i+120);
    c.fillStyle = shimmer;
    c.fillRect(noise(i)*w, h*level+h*(1-level)*r, (6+r*56)*s, s*(.7 + .7*r));
  }
}

function polarSky(frame) {
  const {c,w,h} = frame;
  sky(c,w,h,['#06152f','#0d3a5a','#407796']);
  stars(c,w,h*.65,184);
  ridges(c,w,h,.74,.17,'#315478',3);
  ridges(c,w,h,.79,.13,'#0f2747',2);
  lake(frame,.786,'#102340','#80c9f42d');
  ridges(c,w,h,1.05,.09,'#061428',4);
}

function aurora({c,w,h,t,pointer,work}) {
  // A curtain of overlapping luminous folds with a moving low edge. Sample
  // fewer folds on a terminal, and draw the reflection with the same phase.
  const steps = work ? max(44,min(124,Math.ceil(w/8))) : 246;
  const width = w/steps;
  const px = pointer ? pointer.x/w : .5;
  c.globalCompositeOperation = 'lighter';
  for (let j=0; j<2; j++) {
    const color = j ? '#7650fb' : '#28f3ac';
    for (let i=0; i<steps; i++) {
      const u = i/steps;
      const x = u*w;
      const pull = pointer ? (pointer.y/h-.4)*.32*pointer.strength*Math.exp(-28*(u-px)**2) : 0;
      const fold = sin(6*u + t*.4 + j*3) + .33*cos(14*u + t*.31);
      const y = h*(.4 + .1*j + .13*fold + pull + .016*sin(u*26+t*.6));
      const height = (.44 + .14*sin(8*u - t*.3))*h;
      const g = c.createLinearGradient(0,y-height,0,y);
      g.addColorStop(0, color+'00');
      g.addColorStop(.78, color+'6d');
      g.addColorStop(.935, color+'b6');
      g.addColorStop(1, color+'00');
      c.globalAlpha = .34 + .12*noise(i*7+j) + .13*cos(u*18-t*.59);
      c.fillStyle = g;
      c.beginPath(); c.moveTo(x,y); c.lineTo(x+width*2,y);
      c.lineTo(x+width*2+w*.105,y-height); c.lineTo(x+w*.105,y-height); c.fill();
      c.fillStyle=color+'20';
      c.fillRect(x,h*.79,width,h*.12*(.5+.4*fold));
    }
  }
  c.globalAlpha=1;
  c.globalCompositeOperation='source-over';
}

function blossom(c,x,y,r,angle,color) {
  c.save(); c.translate(x,y); c.rotate(angle);
  c.fillStyle=color;
  for (let j=0; j<5; j++) {
    c.rotate(turn/5);
    c.beginPath(); c.ellipse(0,-r*.59,r*.41,r*.64,0,0,turn); c.fill();
  }
  disc(c,0,0,r*.28,'#ffdfaa');
  c.restore();
}

function sakura(frame) {
  const {c,w,h,s} = frame;
  sky(c,w,h,['#432e6a','#da77a1','#ffcca2','#65497a']);
  glow(c,.81*w,.33*h,.28*h,'#ffcef9a6');
  disc(c,.81*w,.33*h,42*s,'#ffebd3');
  ridges(c,w,h,.76,.12,'#96557b',3);
  ridges(c,w,h,.8,.13,'#713859',7);
  lake(frame,.76,'#693d65','#ffb6ce40');
  // Shore and vermilion gate in the distance.
  c.save(); c.translate(.86*w,.77*h); c.scale(s,s);
  for (const x of [-28,28]) stroke(c,x,0,x*.91,-78,7,'#5f243f');
  stroke(c,-40,-58,40,-58,5,'#5f243f');
  c.beginPath(); c.moveTo(-50,-82); c.quadraticCurveTo(0,-72,50,-82);
  c.strokeStyle='#381936'; c.lineWidth=8; c.stroke(); c.restore();
  ridges(c,w,h,1.04,.09,'#3d213e',14);
  c.lineCap='round';
  // Tapered branches carry loose blossoms and a denser spray at each tip.
  function limb(x,y,a,r,d,k) {
    const u=x+cos(a)*r, v=y+sin(a)*r;
    c.strokeStyle='#422039';
    c.lineWidth=max(1,d*d*.68*s);
    c.beginPath();
    c.moveTo(x,y);
    c.quadraticCurveTo((x+u)*.5+r*.05,(y+v)*.5+r*.12,u,v);
    c.stroke();
    if (d<5) {
      for(let n=0;n<9-1.7*d;n++) {
        const seed = k*13+n;
        const color = ['#ffadca','#fc7fa9','#ffe9f0','#fbc2da'][n%4];
        const pos = d<2 ? 1 : .25+.75*noise(seed+901);
        blossom(c,mix(x,u,pos)+(noise(seed)-.5)*49*s,mix(y,v,pos)+(noise(seed+666)-.5)*44*s,
          (2+5.4*noise(seed+94))*s,seed,color);
      }
    }
    if (d===1) return;
    limb(u,v,a+.17+.43*noise(k),r*.77,d-1,k*2);
    limb(u,v,a-.27-.51*noise(k+60),r*.73,d-1,k*2+1);
  }
  limb(-10,.52*h,-.62,116*s,5,7);
  limb(-20,.05*h,.03,100*s,5,13);
  limb(w+20,-12,2.84,92*s,5,19);
}

function petals({c,w,h,s,t,pointer,work}) {
  for (let i=0, n=particles(work,w,h,29,69); i<n; i++){
    const z = noise(i+82);
    const a = t*(.6 + z*.48)+i;
    const [x,y] = scatter(wrap(w*noise(i)+t*17+sin(a)*28*s,w+48)-24,
      wrap(h*noise(i+281)+t*(18+z*36)*s,h+28)-14,pointer,122*s);
    c.fillStyle=i%2 ? '#ffc8dfe0' : '#ffeff4d4';
    c.beginPath(); c.ellipse(x,y,(2.1+5.4*z)*s,(1.2+2.8*abs(cos(a)))*s,a,0,turn); c.fill();
  }
}

function reef({c,w,h,s}) {
  sky(c,w,h,['#32bfc8','#116c92','#0d3564','#051734']);
  glow(c,w*.32,-h*.1,.74*h,'#b4fff9b3');
  ridges(c,w,h,.96,.13,'#104264',12);
  ridges(c,w,h,1.02,.19,'#081f3c',4);
  for(let i=0; i<65; i++) {
    const x=noise(i)*w;
    const height=(50+noise(i+78)*160)*s*(.35+abs(.5-x/w)*1.4);
    c.beginPath(); c.moveTo(x,h);
    c.bezierCurveTo(x+17*s,h-height*.48,x-36*s,h-height*.52,x+10*s,h-height);
    c.bezierCurveTo(x-6*s,h-height*.65,x+43*s,h-height*.42,x+3*s,h);
    c.fillStyle=i%3 ? '#062c45c9' : '#13828675'; c.fill();
  }
}

function ocean({c,w,h,s,t,pointer,work}) {
  const beam = stops(c.createLinearGradient(0,0,0,h*.85),['#bffdf52b','#79ffff00']);
  c.fillStyle=beam;
  for(let i=0; i<12; i++) {
    const x=w*noise(i+118), drift=(.34-x/w)*w*.46 + 22*sin(i+t*.27);
    c.beginPath(); c.moveTo(x,0); c.lineTo(x+20*s,0);
    c.lineTo(x-drift+90*s,h*.86); c.lineTo(x-drift-25*s,h*.86); c.fill();
  }
  for (let i=0, n=particles(work,w,h,32,72); i<n; i++) {
    const z=noise(i+681), r=(.7+z**4*5)*s;
    const [x,y]=scatter(w*noise(i+933)+sin(i+t*.82)*9*s,wrap(h*noise(i)-t*(11+18*z),h+26)-13,pointer,104*s);
    c.beginPath(); c.arc(x,y,r,0,turn); c.strokeStyle='#befeff64'; c.lineWidth=s; c.stroke();
    disc(c,x-.32*r,y-.36*r,r*.18,'#cbfffadb');
  }
  for(let i=0,n=particles(work,w,h,21); i<n; i++) {
    const z=noise(i+19);
    const [x,y]=scatter(wrap(w*noise(i)+t*(26+12*z)*s,w+92)-46,
      h*(.48+.18*sin(.23*i)+.084*noise(i+2)) + 4*sin(t*1.8+i),pointer,140*s);
    c.save(); c.translate(x,y); c.scale(s*(.45+.92*z),s*(.45+.92*z));
    c.beginPath(); c.moveTo(14,0); c.quadraticCurveTo(4,-9,-8,0); c.quadraticCurveTo(4,8,14,0);
    const tail=-15+2*sin(6*t+i);
    c.lineTo(-8,0); c.lineTo(tail,-5); c.lineTo(tail,5); c.lineTo(-8,0);
    c.fillStyle='#082948ce'; c.fill(); c.restore();
  }
}

function starField({c,w,h,s}) {
  sky(c,w,h,['#060c23','#382961','#ab5c85']);
  glow(c,w*.81,h*.61,h*.73,'#4789ed91');
  for(let i=0;i<480;i++) {
    const y=noise(i)*h;
    const x=w*(.15+.61*(1-y/h)+.4*(noise(i+94)+noise(i+420)-1));
    if(i%10===0) glow(c,x,y,78*s,'#969aff18');
    disc(c,x,y,(.3+noise(i+116)) * s,'#fbf0fe9a');
  }
  stars(c,w,h*.76,232);
  ridges(c,w,h,.89,.16,'#292447',24);
  ridges(c,w,h,.97,.17,'#10172f',1);
  ridges(c,w,h,1.07,.17,'#080d23',11);
}

function meteors({c,w,h,s,t,pointer,work}) {
  stars(c,w,h*.64,particles(work,w,h,60),t);
  for(let i=0,n=particles(work,w,h,7);i<n;i++) {
    const speed = (t + .8*i)/(3.4+noise(i)*3);
    const step = Math.floor(speed), progress = speed-step;
    if(progress>.53) continue;
    const u=progress/.53;
    const x=w*(.08+noise(i+47*step)) - w*.36*u;
    const y=h*(noise(73*i+step)*.27+.39*u);
    const streak = (66+noise(i+step)*134)*s;
    const tint = ['#ecfcff','#ffcbb8','#9edfff'][i%3];
    c.globalAlpha = sin(PI*u);
    const g = stops(c.createLinearGradient(x,y,x+streak,y-streak*.53), [tint, tint+'00']);
    stroke(c,x,y,x+streak,y-streak*.53,s*1.85,g);
    glow(c,x,y,15*s,tint+'ca');
    star(c,x,y,3.1*s,tint);
  }
  c.globalAlpha=1;
  if (pointer) {
    c.globalAlpha=pointer.strength;
    glow(c,pointer.x,pointer.y,66*s,'#c2d5ff69');
    star(c,pointer.x,pointer.y,7*s,'#ecfaff');
    c.globalAlpha=1;
  }
}

// Local clock only. Blend adjacent palettes continuously across midnight.
const palettes = [
  [0, '#0a1132','#243665','#675189','#172747','#0b1533'],
  [4, '#0c1640','#30436f','#795588','#1f3356','#14203b'],
  [6.5, '#585d9b','#f3a18f','#ffe3ab','#a25975','#56304e'],
  [10, '#2967b7','#71c6ee','#e1f1f6','#4386ad','#1c5873'],
  [15, '#3078c4','#8bcbee','#fff5cd','#508db3','#1d567b'],
  [18.5, '#492f7c','#e75e70','#ffc978','#913f58','#39284e'],
  [21, '#0d1545','#3a3270','#925389','#292f5b','#111637'],
  [24, '#0a1132','#243665','#675189','#172747','#0b1533'],
];

export function daylightPalette(hour) {
  const time = wrap(hour,24);
  const next = palettes.findIndex(p => p[0]>time);
  const a = palettes[next-1], b = palettes[next];
  const t = (time-a[0])/(b[0]-a[0]);
  return a.slice(1).map((value,i) => '#'+[1,3,5].map(j => {
    const channel = hex => parseInt(hex.slice(j,j+2),16);
    return Math.round(mix(channel(value),channel(b[i+1]),t)).toString(16).padStart(2,'0');
  }).join(''));
}

// Opposite arcs with complementary brightness across each horizon.
// Both lights remain above their own reflections during twilight.
function daylightPosition(hour,w,h) {
  const phase = (hour-12)*PI/12;
  const east = sin(phase), up = cos(phase);
  const f = unit(.5 + 3*up);
  const sun = f*f*(3-2*f);
  const span = min(h,w*.85);
  return {
    night: unit((abs(hour-12)-6.1)/1.45),
    lights: [
      {x:w*(.5+.36*east), y:h*(.55-.4*up), r:span*.057, strength:sun,
        halo:'#ffe9afb0', disc:'#fff2c1', glint:'#ffeab182'},
      {x:w*(.5-.36*east), y:h*(.55+.4*up), r:span*.042, strength:1-sun,
        halo:'#bbdeff9a', disc:'#d4e7ff', glint:'#b7cfff52'},
    ],
  };
}

function day(frame) {
  const {c,w,h,s,hour} = frame;
  const [top,mid,bottom,rock,paper] = daylightPalette(hour);
  sky(c,w,h,[top,mid,bottom,bottom]);
  const {night, lights} = daylightPosition(hour,w,h);
  if (night>0) {
    c.globalAlpha = night;
    stars(c,w,h*.6,198);
  }
  for (const light of lights) {
    if (!light.strength) continue;
    c.globalAlpha = light.strength;
    glow(c,light.x,light.y,light.r*5.5,light.halo);
    disc(c,light.x,light.y,light.r,light.disc);
  }
  c.globalAlpha=1;
  ridges(c,w,h,.67,.095,rock+'90',11);
  ridges(c,w,h,.72,.14,rock,33);
  ridges(c,w,h,.78,.13,paper,12);
  const water = stops(c.createLinearGradient(0,h*.74,0,h),[mid,rock,paper]);
  lake(frame,.74,water,paper+'30');
  // Leave the dense, tapered reflection in the minute-cached backdrop.
  for (const light of lights) {
    if (!light.strength) continue;
    for (let i=0; i<44; i++) {
      const depth=noise(i+338);
      const x=light.x+(noise(i+432)-.5)*min(w,h*1.7)*(.045+.15*depth);
      const y=h*(.745+depth*.15);
      const half=light.r*(.075+.32*noise(i+482));
      c.globalAlpha=light.strength*(.95-.63*depth);
      stroke(c,x-half,y,x+half,y,(1+depth)*s,light.glint);
    }
  }
  c.globalAlpha=1;
  ridges(c,w,h,1.06,.12,paper,7);
}

function clouds({c,w,h,t,s,pointer,hour,work}) {
  const {night,lights} = daylightPosition(hour,w,h);
  const pull = pointer ? (pointer.x/w-.5)*pointer.strength*44*s : 0;
  for (let i=0,n=particles(work,w,h,8); i<n; i++) {
    const x=wrap(w*noise(i)+t*(6+i*.3)+180,w+360)-180;
    const y=h*(.12+.33*noise(i+28));
    c.fillStyle='#fff5df14';
    for (let j=0; j<10; j++) {
      const seed=10*i+j;
      const offset=1.7*(noise(seed)-.5);
      const radius=(1-abs(offset))*(8+noise(seed+47)*19)*s;
      c.beginPath();
      c.ellipse(x+pull+offset*107*s,y+5*s*noise(seed+151),radius*3,radius*.65,0,0,turn);
      c.fill();
    }
  }
  c.globalAlpha = night;
  if(night>0)stars(c,w,h*.6,particles(work,w,h,64),t);
  c.globalAlpha=1;
  // Only a sparse layer of glints moves with the water.
  for (const light of lights) {
    if (!light.strength) continue;
    c.globalAlpha=light.strength;
    for (let i=0,n=particles(work,w,h,22); i<n; i++) {
      const r = noise(i+319);
      const x = light.x+light.r*((noise(i+732)-.5)*(1.4+2*r)+sin(i+t*1.2)*.18);
      const y = h*(.742+.15*r);
      const length = (.09+.55*noise(i))*light.r;
      stroke(c,x-length,y,x+length,y,1.5*s,light.glint);
    }
  }
  c.globalAlpha=1;
  for (let i=0,n=particles(work,w,h,30); i<n; i++) {
    const x=wrap(w*noise(i)+sin(i+t*.47)*13,w);
    const y=h*(.75+.14*noise(i+72));
    stroke(c,x,y,x+26*s,y,s,'#f0eff454');
  }
}

function aura({c,w,h,s,pointer}) {
  if (!pointer) return;
  const {x,y,strength} = pointer;
  c.globalCompositeOperation='lighter';
  c.globalAlpha=strength;
  glow(c,x,y,min(235*s,w*.35,h*.4), x<w/2 ? '#55bcfb85' : '#d492ff80');
  glow(c,x,y,56*s,'#daf7ff52');
  c.globalAlpha=1;
  c.globalCompositeOperation='source-over';
}

function dunes({c,w,h,s}) {
  sky(c,w,h,['#241a38','#9f4a59','#f3a16d','#78334d']);
  glow(c,w*.79,h*.27,h*.42,'#ffc49270');
  disc(c,w*.79,h*.27,43*s,'#ffedbb');
  // Long, thin haze catches the last sunlight without covering the sky.
  for(let i=0;i<19;i++) {
    const x=w*noise(i+32),y=h*(.19+.34*noise(i+107));
    const length=w*(.045+.18*noise(i+258));
    const haze=stops(c.createLinearGradient(x-length,y,x+length,y),['#ffdcad00','#ffdcad2b','#ffdcad00']);
    stroke(c,x-length,y,x+length,y,(.45+noise(i+318)*.65)*s,haze);
  }
  ridges(c,w,h,.53,.038,'#bf6c66',25);
  const palettes=[['#ffb17b','#c36e6b','#eba074','#a85960'],
    ['#e68c69','#bd6062','#ffac73','#a4535d'],
    ['#b65760','#f4986b','#9b4c5b','#743649'],
    ['#733447','#bd5f56','#e99162','#57283f'],
    ['#44243c','#a65450','#713449','#352039']];
  for (let layer=0;layer<5;layer++) {
    const height=x=>h*(.59+layer*.105+sin(x*5.3+layer*1.8)*(.065+layer*.008));
    c.fillStyle=stops(c.createLinearGradient(0,0,w,0),palettes[layer]);
    c.beginPath();c.moveTo(-1,h+1);
    for (let i=0;i<=96;i++) c.lineTo(i*w/96,height(i/96));
    c.lineTo(w+1,h+1);c.closePath();c.fill();
    c.strokeStyle=stops(c.createLinearGradient(0,0,w,0),['#ffd19a14','#ffca8e8c','#ffd19a14','#ffd7a952']);
    c.lineWidth=(layer<2?.65:.9)*s;
    c.beginPath();
    for(let i=0;i<=96;i++) {
      const x=i/96;
      if(i===0)c.moveTo(x*w,height(x));else c.lineTo(x*w,height(x));
    }
    c.stroke();
  }
}

function sand({c,w,h,s,t,work,pointer}) {
  for (let i=0, n=particles(work,w,h,30,72); i<n; i++) {
    const depth=noise(i+17), speed=12+depth*21;
    const [x,y]=scatter(wrap(noise(i)*w+t*speed*s,w+30)-15,
      h*(.53+.45*noise(i+83))+sin(t*.37+i)*3*s,pointer,110*s);
    stroke(c,x,y,x+(2+depth*8)*s,y-.5*s,(.45+depth*.5)*s,'#ffd4ab'+Math.round(35+depth*58).toString(16).padStart(2,'0'));
  }
}

function forest({c,w,h,s}) {
  sky(c,w,h,['#061b26','#16433e','#426d54','#092a2a']);
  glow(c,w*.56,h*.52,h*.48,'#96c69a42');
  glow(c,w*.76,h*.19,78*s,'#d4eabb45');
  disc(c,w*.76,h*.19,21*s,'#d9edca');
  for (let layer=0;layer<3;layer++) {
    const color=['#174c46','#103d38','#082c2d'][layer];
    for (let i=0;i<16;i++) {
      const side=i<8?i/30:1-(15-i)/30;
      const x=w*side+(noise(i+layer*80)-.5)*18*s;
      const base=h*(.83+layer*.07), top=h*(.06+noise(i+68)*.27+layer*.015);
      const radius=(15+layer*11)*s;
      stroke(c,x,base,x,top,(4+layer*2)*s,color);
      for (let j=0;j<8;j++) {
        const y=top+j*(base-top)*.085;
        const bottom=y+(base-top)*.27;
        c.fillStyle=color;c.beginPath();c.moveTo(x,y);
        c.lineTo(x-radius*(.6+j*.17),bottom);
        c.lineTo(x+radius*(.6+j*.17),bottom);c.closePath();c.fill();
      }
    }
  }
  for(let i=0;i<3;i++) {
    const mist=c.createLinearGradient(0,h*(.57+i*.1),0,h*(.8+i*.1));
    stops(mist,['#99d4a900','#a4dbb51b','#99d4a900']);
    c.fillStyle=mist;c.fillRect(0,h*(.57+i*.1),w,h*.23);
  }
  ridges(c,w,h,.98,.055,'#062526',38);
}

function fireflies({c,w,h,s,t,work,pointer}) {
  for (let i=0, n=particles(work,w,h,24,58); i<n; i++) {
    const z=noise(i+27);
    const [x,y]=scatter(w*(.07+.86*noise(i))+sin(t*(.2+z*.15)+i)*16*s,
      h*(.27+.65*noise(i+48))+cos(t*.29+i)*12*s,pointer,100*s);
    const pulse=.25+.75*(.5+.5*sin(t*(.8+z*.6)+i*2.7))**2;
    c.globalAlpha=pulse;
    glow(c,x,y,(9+z*10)*s,'#dfff784d');
    disc(c,x,y,(.75+z*.75)*s,'#efffb7');
  }
  c.globalAlpha=1;
}

function ring(c,x,y,rx,ry,start,end,color,width) {
  c.strokeStyle=color;c.lineWidth=width;
  c.beginPath();c.ellipse(x,y,rx,ry,-.35,start,end);c.stroke();
}

function orbitSky({c,w,h,s}) {
  sky(c,w,h,['#080f2c','#26214b','#49334e','#111b34']);
  glow(c,w*.76,h*.3,h*.55,'#7956c03b');
  glow(c,w*.18,h*.62,h*.6,'#3d68ac25');
  stars(c,w,h*.88,190);
  const x=w*.78,y=h*.29,r=min(w*.19,h*.18);
  const rings=[
    [1.55,.43,'#a683ca7a',1.1], [1.67,.465,'#c9a1efb0',3.2],
    [1.76,.49,'#f0caffb5',1.4], [1.84,.515,'#b88ce1a0',2.4],
    [1.94,.545,'#c9a5e54d',.65], [2.05,.58,'#c9a5e535',.55],
  ];
  // Draw the whole ring system behind the opaque planet, then its near arc.
  for(const [rx,ry,color,width] of rings)ring(c,x,y,r*rx,r*ry,0,turn,color,width*s);
  const gradient=stops(c.createLinearGradient(x-r,y-r,x+r,y+r),['#edc3f0','#b58bd9','#71579e','#28335b']);
  disc(c,x,y,r,gradient);
  c.save();c.beginPath();c.arc(x,y,r,0,turn);c.clip();
  c.translate(x,y);c.rotate(-.35);
  for(let i=0;i<24;i++) {
    const top=-r+i*r/12;
    const band=stops(c.createLinearGradient(-r,top,r,top+r*.06),['#f5d6ff00',i%3?'#f5d6ff13':'#48285325','#e9c3ff05']);
    c.fillStyle=band;c.fillRect(-r,top,r*2,r*(.025+noise(i+86)*.05));
  }
  c.restore();
  glow(c,x-r*.38,y-r*.47,r*.53,'#ffe1ff26');
  for(const [rx,ry,color,width] of rings)ring(c,x,y,r*rx,r*ry,0,PI,color,width*s);
  const mx=w*.16,my=h*.66,mr=min(w*.027,h*.049);
  glow(c,mx,my,mr*3.2,'#83b6ff42');
  disc(c,mx,my,mr,'#ceddff');
  disc(c,mx-mr*.09,my+mr*.055,mr*.98,'#202649');
  ridges(c,w,h,.92,.06,'#24243f',43);
  ridges(c,w,h,1.02,.07,'#101d30',12);
}

function orbit({c,w,h,s,t,work,pointer}) {
  const center=[w*.78,h*.29],radius=min(w*.19,h*.18);
  for (let i=0, n=particles(work,w,h,18,36); i<n; i++) {
    const a=t*(.045+noise(i)*.04)+i*2.4;
    const [x,y]=scatter(w*noise(i+51)+sin(a)*5*s,h*(.08+.76*noise(i+208)),pointer,115*s);
    c.globalAlpha=.2+.6*(.5+.5*sin(t*.7+i));
    disc(c,x,y,(.5+noise(i+14)*.7)*s,'#d4dcff');
  }
  c.globalAlpha=1;
  for(let i=0;i<3;i++) {
    const angle=t*(.07+i*.025)+i*2.1,rx=radius*(2.3+i*.38),ry=radius*(.65+i*.12);
    const x=rx*cos(angle),y=ry*sin(angle);
    const [px,py]=scatter(center[0]+x*cos(-.35)-y*sin(-.35),center[1]+x*sin(-.35)+y*cos(-.35),pointer,115*s);
    glow(c,px,py,8*s,'#cec7ff52');disc(c,px,py,1.25*s,'#eee9ff');
  }
}

const backgrounds = {rain:skyline, aurora:polarSky, sakura, ocean:reef, meteors:starField, daylight:day, dunes, fireflies:forest, orbit:orbitSky};
const effects = {aura, winter:snow, christmas:snow, rain, aurora, sakura:petals, ocean, meteors, daylight:clouds, dunes:sand, fireflies, orbit};

export function drawScene(c, theme, w, h, t, work, pointer, hour) {
  const frame={c,w,h,t,work,pointer,hour,s:min(1.65,max(.53,min(w*.77,h)/600))};
  if (t === null) backgrounds[theme]?.(frame);
  else effects[theme](frame);
}
