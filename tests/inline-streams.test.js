import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createInlineStreams,streamSample} from '../web/inline-streams.js';

function packet(index, rgba, delay=0xffffffff) {
  const length = rgba?.length ?? 0;
  const response = new ArrayBuffer(length+16);
  if (length) new Uint8Array(response).set(rgba);
  const header = new DataView(response,length);
  header.setBigUint64(0,index,true);
  header.setUint32(8,delay,true);
  header.setUint32(12,0x3156544a,true);
  return response;
}
const makeImage = () => Object.freeze({id:'2',stream:true,bytes:4,width:1,height:1});
const frame = image => ({images:{[image.id]:image}});
const owner = Object.freeze({session:'s',epoch:1,generation:1});
const red = [255,0,0,255], blue = [0,0,255,255];

test('only the latest frame is pulled, unchanged samples are header-only, and EOF holds the last frame', async t => {
  const image = makeImage(), updates = [], calls = [], timers = [];
  t.mock.method(globalThis,'setTimeout',fn=>timers.push(fn));
  const index = 9007199254740993n;
  const replies = [packet(0n,null,6000),packet(index,red,5000),packet(index,null,9000),packet(index+4n,blue)];
  const player = createInlineStreams({
    request:async (...args)=>{calls.push(args);return replies.shift();},
    visible:()=>true,
    redraw:()=>updates.push([...streamSample(image).pixels]),
  });
  player.update(owner,frame(image));
  player.update(owner,frame(image));
  await Promise.resolve();
  assert.deepEqual(calls,[[owner,image.id,null]]);
  assert.equal(streamSample(image),undefined);
  for(let i=0; i<3; i++) await timers.shift()();
  assert.deepEqual(calls.map(c=>c[2]),[null,null,String(index),String(index)]);
  assert.deepEqual(updates,[red,blue]);
  assert.equal(streamSample(image).index,index+4n);
  assert.equal(timers.length,0);
  player.update(owner,{images:{}});
  assert.equal(streamSample(image),undefined);
});

test('a hidden view waits, a late response cannot update the next owner, invalid frames are ignored',async t=>{
  let active=false, resume, finish, count=0;
  t.mock.method(globalThis,'setTimeout',fn=>{resume=fn;return fn;});
  const image=makeImage();
  const player=createInlineStreams({
    request:()=>{count++;return new Promise(resolve=>{finish=resolve;});},
    visible:()=>active,
    redraw:()=>assert.fail('unexpected redraw'),
  });
  player.update(owner,frame(image));
  assert.equal(count,0);
  active=true;
  const stale=resume();
  assert.equal(count,1);
  const oldFinish=finish;
  player.update({...owner,generation:2},frame(image));
  assert.equal(count,2);
  oldFinish(packet(1n,red));
  await stale;
  assert.equal(streamSample(image),undefined);
  finish(packet(2n,[0,0,255]));
  await Promise.resolve();
  assert.equal(streamSample(image),undefined);
  player.clear();
});

test('WebCodecs transfers the response backing, closing superseded and detached frames',async t=>{
  const image=makeImage(), buffers=[packet(1n,red,10000),packet(2n,blue)], closed=[];
  let next,index=0;
  t.mock.method(globalThis,'setTimeout',fn=>{next=fn;return fn;});
  const original=Object.getOwnPropertyDescriptor(globalThis,'VideoFrame');
  t.after(()=>{if(original)Object.defineProperty(globalThis,'VideoFrame',original);else delete globalThis.VideoFrame;});
  globalThis.VideoFrame=class {
    constructor(bytes,{transfer,codedWidth,codedHeight}) {
      assert.deepEqual([codedWidth,codedHeight],[1,1]);
      this.data=structuredClone(bytes,{transfer});
    }
    close(){closed.push([...this.data]);}
  };
  const player=createInlineStreams({
    request:async()=>buffers[index++],
    visible:()=>true,
    redraw:()=>{},
  });
  player.update(owner,frame(image));
  await Promise.resolve();
  assert.equal(buffers[0].byteLength,0);
  assert.deepEqual([...streamSample(image).video.data],red);
  await next();
  assert.equal(buffers[1].byteLength,0);
  assert.deepEqual(closed,[red]);
  player.clear();
  assert.deepEqual(closed,[red,blue]);
});
