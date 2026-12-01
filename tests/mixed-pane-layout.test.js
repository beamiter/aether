import test from 'node:test';
import assert from 'node:assert/strict';
import {mixedPaneKeys,mixedTree,passiveMixedFrames} from '../web/mixed-pane-layout.js';
test('geometry keys keep equal local and remote native epochs distinct',()=>{
 const keys=mixedPaneKeys(),a=keys.remote('one'),b=keys.remote('two');
 assert(a>0xffffffff);assert.notEqual(a,b);assert.equal(keys.remote('one'),a);assert.equal(keys.view(b),'two');
 assert(mixedTree({arrangement:'columns',share:500,first:{epoch:1},second:{epoch:a}},keys));
 assert.equal(mixedTree({epoch:1},keys),false);
});
test('late passive frames cannot repaint a reused surface or a rotated writer',async()=>{
 const pending=[],painted=[],cleared=[],canvas={};
 const frames=passiveMixedFrames({request:b=>new Promise(resolve=>pending.push({b,resolve})),
 paint:(_,f)=>painted.push(f),clear:c=>cleared.push(c),accept:r=>r});
 const first={key:1,canvas,owner:{session:'one',epoch:1,generation:1}};
 frames.reconcile([first]);const old=frames.poll();
 frames.reconcile([{...first,owner:{...first.owner,generation:2}}]);
 pending.shift().resolve('stale');await old;assert.deepEqual(painted,[]);assert.equal(cleared.length,1);
 const current=frames.poll();pending.shift().resolve('current');await current;assert.deepEqual(painted,['current']);
 frames.clear();assert.equal(cleared.length,2);
});
test('polling is bounded and coalesces overlapping ticks',async()=>{
 let resolve,calls=0;
 const frames=passiveMixedFrames({request:()=>{calls++;return new Promise(r=>resolve=r);},paint(){},clear(){},accept:r=>r});
 frames.reconcile([{key:1,canvas:{},owner:{session:'a',epoch:1,generation:1}}]);
 const first=frames.poll();await frames.poll();assert.equal(calls,1);resolve(null);await first;
 assert.throws(()=>frames.reconcile(Array.from({length:8},(_,key)=>({key}))));
});
