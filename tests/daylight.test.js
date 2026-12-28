import test from 'node:test';
import assert from 'node:assert/strict';
import {drawScene} from '../web/wallpaper-art.js';

function render(hour, width=960, time=null) {
  const discs = [], glints = [];
  let center;
  const ctx = new Proxy({
    createLinearGradient:() => ({addColorStop(){}}),
    createRadialGradient:() => ({addColorStop(){}}),
    arc(x,y,r) { center={x,y,r}; },
    fill() {
      if (this.fillStyle === '#fff2c1' || this.fillStyle === '#d4e7ff')
        discs.push({...center, strength:this.globalAlpha});
    },
    stroke() {
      if (this.strokeStyle === '#ffeab182' || this.strokeStyle === '#b7cfff52')
        glints.push(this.globalAlpha);
    },
  }, {get:(object,key) => object[key] ?? (()=>{})});
  drawScene(ctx,'daylight',width,720,time,true,null,hour);
  assert.equal(ctx.globalAlpha,1);
  return {discs, glints};
}

test('daylight crosses both horizons gradually and stays inside narrow splits', () => {
  for (const hour of [6,18]) {
    const {discs} = render(hour,128);
    assert.equal(discs.length,2);
    for (const {x,r,strength} of discs) {
      assert.ok(x>=r && x+r<=128);
      assert.ok(Math.abs(strength-.5)<1e-6);
    }
    assert.ok(Math.abs(discs[0].x-discs[1].x) > .7*128);
    const next=render(hour+1/60,128).discs;
    assert.ok(Math.abs(discs[0].strength-next[0].strength)<.025);
  }
  assert.equal(render(0).discs.length,1);
  assert.equal(render(12).discs.length,1);
});

test('daylight caches the reflection and bounds per-frame glints at twilight', () => {
  for (const hour of [0,6,12,18]) {
    const cached=render(hour), moving=render(hour,960,4);
    assert.equal(cached.glints.length,44*cached.discs.length);
    assert.equal(moving.glints.length,22*cached.discs.length);
    assert.ok(moving.glints.every(a=>a>0 && a<=1));
  }
});
