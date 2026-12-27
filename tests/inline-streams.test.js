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

test('startup and posters skip media discovery until the first visible video', async t => {
  for (const key of ['MediaSource','HTMLVideoElement']) {
    const old=Object.getOwnPropertyDescriptor(globalThis,key);
    t.after(()=>{if(old) Object.defineProperty(globalThis,key,old);else delete globalThis[key];});
  }
  globalThis.HTMLVideoElement=class {
    requestVideoFrameCallback(){}
    cancelVideoFrameCallback(){}
  };
  let resume;
  t.mock.method(globalThis,'setTimeout',fn=>{resume=fn;return fn;});
  for(const supported of [false,true]){
    const probes=[],requests=[];
    globalThis.MediaSource={isTypeSupported(type){probes.push(type);return supported;}};
    let visible=false;
    const player=createInlineStreams({
      visible:()=>visible,redraw:()=>{},
      request:async(...args)=>{requests.push(args);return packet(1n,red);},
    });
    const image=makeImage();
    player.update(owner,{images:{}});
    player.update(owner,frame({...image,stream:false}));
    player.update(owner,frame(image));
    assert.deepEqual(probes,[]);
    assert.deepEqual(requests,[]);
    visible=true;
    await resume();
    player.clear();
    player.update(owner,frame(makeImage()));
    await Promise.resolve();
    assert.equal(probes.length,2,'one probe per codec even when neither codec works');
    const expected=supported?[owner,image.id,null,3]:[owner,image.id,null];
    assert.deepEqual(requests,[expected,expected]);
    player.clear();
  }
});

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

test('hidden native audio is suspended once, and a fast return waits for suspension',async t=>{
  const image=makeImage(), calls=[], timers=new Set();
  let visible=true,finish;
  t.mock.method(globalThis,'setTimeout',fn=>{timers.add(fn);return fn;});
  t.mock.method(globalThis,'clearTimeout',fn=>timers.delete(fn));
  const next=()=>{const [fn]=timers;timers.delete(fn);return fn();};
  const player=createInlineStreams({
    visible:()=>visible,redraw(){},codecs:0,
    request:async(...args)=>{calls.push(args);return packet(1n,args[2]?null:red,6000);},
    suspend:(...args)=>{calls.push(args);return new Promise(resolve=>{finish=resolve;});},
  });
  player.update(owner,frame(image));
  await Promise.resolve();
  visible=false;
  player.visibilityChanged();
  player.visibilityChanged();
  visible=true;
  player.visibilityChanged();
  assert.deepEqual(calls,[[owner,image.id,null],[owner,image.id]]);
  assert.equal(timers.size,0);
  finish();
  await Promise.resolve();
  await next();
  assert.deepEqual(calls.at(-1),[owner,image.id,'1']);
  visible=false;
  const hidden=next(); // Covers a history reader before its canvas is painted.
  finish();
  await hidden;
  await next();
  assert.equal(calls.length,4);
  player.clear();
  assert.equal(timers.size,0);
});

test('a late native response suspends its own owner before polling again',async t=>{
  const image=makeImage(),calls=[];
  let visible=true,respond,finish;
  t.mock.method(globalThis,'setTimeout',()=>assert.fail('stale task scheduled'));
  const player=createInlineStreams({
    visible:()=>visible,redraw:()=>assert.fail('hidden draw'),codecs:0,
    request:()=>new Promise(resolve=>{respond=resolve;}),
    suspend:(...args)=>{calls.push(args);return new Promise(resolve=>{finish=resolve;});},
  });
  player.update(owner,frame(image));
  visible=false;
  player.visibilityChanged();
  assert.deepEqual(calls,[]);
  respond(packet(1n,red,6000));
  await Promise.resolve();
  assert.deepEqual(calls,[[owner,image.id]]);
  player.clear();
  finish();
  await Promise.resolve();
  assert.equal(streamSample(image),undefined);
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

test('compressed packets require codec agreement and have a bounded size',async()=>{
  const {fragmentPacket}=await import('../web/stream-video.js');
  const part=(format,data,delay)=>{
    const buffer=packet(format,data,delay);
    new DataView(buffer).setUint32(buffer.byteLength-4,0x314d544a,true);
    return buffer;
  };
  const h264=24n*256n+1n, av1=h264+1n;
  assert.deepEqual(fragmentPacket(part(h264,red,0),1),
    {codec:1,fps:24,data:new Uint8Array(red),eof:false});
  assert.equal(fragmentPacket(part(av1,null,0xffffffff),2).eof,true);
  assert.equal(fragmentPacket(part(av1,null,16000),3).eof,false);
  assert.throws(()=>fragmentPacket(part(av1,red,0),1));
  assert.throws(()=>fragmentPacket(part(1n,red,0),1));
  assert.throws(()=>fragmentPacket(part(h264,new Uint8Array(32769),0),1));
  assert.throws(()=>fragmentPacket(part(av1,red,0xffffffff),3));
});

test('native fallback is retained after a WebView advertises compressed video',async()=>{
  const image=makeImage(), updates=[];
  const player=createInlineStreams({
    codecs:3,
    request:async(o,id,previous,codecs)=>{
      assert.equal(codecs,3);
      return packet(1n,red);
    },
    visible:()=>true,
    redraw:()=>updates.push([...streamSample(image).pixels]),
  });
  player.update(owner,frame(image));
  await Promise.resolve();
  assert.deepEqual(updates,[red]);
  player.clear();
});

test('a compressed stream pauses when hidden, appends once, and detaches its blob',async t=>{
  const {streamVideo}=await import('../web/stream-video.js');
  let source,callback,played=0,paused=0,revoked=false,cancelled=false;
  const appends=[], samples=[];
  const buffer={buffered:{length:0},appendBuffer:bytes=>appends.push([...bytes])};
  const video={
    requestVideoFrameCallback(fn){callback=fn;return 17;},
    cancelVideoFrameCallback(id){assert.equal(id,17);cancelled=true;},
    play(){played++;return Promise.resolve();},
    pause(){paused++;},
    removeAttribute(name){delete this[name];},
    load(){},
  };
  for (const key of ['MediaSource','document']) {
    const old=Object.getOwnPropertyDescriptor(globalThis,key);
    t.after(()=>{if (old) Object.defineProperty(globalThis,key,old);else delete globalThis[key];});
  }
  globalThis.document={createElement:name=>{assert.equal(name,'video');return video;}};
  globalThis.MediaSource=class {
    constructor(){source=this;}
    addSourceBuffer(type){assert.match(type,/avc1/);return buffer;}
  };
  t.mock.method(URL,'createObjectURL',()=> 'blob:local');
  t.mock.method(URL,'revokeObjectURL',url=>{assert.equal(url,'blob:local');revoked=true;});
  const format={codec:1,fps:24};
  const player=streamVideo(format,s=>samples.push(s),()=>assert.fail('unexpected failure'));
  player.accept({...format,data:new Uint8Array(red)});
  assert.ok(player.next()>0);
  source.onsourceopen();
  assert.ok(player.next()>0);
  assert.equal(video.muted,true);
  assert.deepEqual(appends,[red]);
  callback(0,{mediaTime:0.5});
  assert.deepEqual(samples,[{index:13n,video}]);
  player.pause();
  assert.equal(paused,1);
  assert.equal(player.next(),0);
  assert.equal(played,2);
  assert.throws(()=>player.accept({...format,codec:2,data:new Uint8Array(red)}));
  player.close();
  callback(0,{mediaTime:1});
  assert.equal(samples.length,1);
  assert.equal(video.src,undefined);
  assert.ok(cancelled && revoked);
  assert.equal(player.next(),Infinity);
});

async function silentPlayer(t) {
  const {streamVideo}=await import('../web/stream-video.js');
  const indices=[];
  let now=0, callback, source, failures=0;
  const buffer={buffered:{length:0},appendBuffer(){}};
  const video={
    currentTime:0,readyState:0,ended:false,
    requestVideoFrameCallback(fn){callback=fn;return 18;},
    cancelVideoFrameCallback(id){assert.equal(id,18);},
    play(){return Promise.resolve();},
    pause(){},removeAttribute(){},load(){},
  };
  for (const key of ['MediaSource','document']) {
    const old=Object.getOwnPropertyDescriptor(globalThis,key);
    t.after(()=>{if(old) Object.defineProperty(globalThis,key,old);else delete globalThis[key];});
  }
  globalThis.document={createElement:()=>video};
  globalThis.MediaSource=class {
    constructor(){source=this;}
    addSourceBuffer(){return buffer;}
    endOfStream(){}
  };
  t.mock.method(globalThis.performance,'now',()=>now);
  t.mock.method(URL,'createObjectURL',()=>'blob:probe');
  t.mock.method(URL,'revokeObjectURL',()=>{});
  const player=streamVideo({codec:1,fps:24},s=>indices.push(s.index),()=>failures++);
  source.onsourceopen();
  player.next();
  return {player,video,buffer,indices,
    frame:time=>callback(now,{mediaTime:time}),
    tick:(time,ms=42)=>{now+=ms;video.currentTime=time;return player.next();},
    eof:()=>player.accept({codec:1,fps:24,eof:true}),
    errors:()=>failures};
}

test('a WebView that decodes video without firing callbacks paints through the final frame',async t=>{
  const {player,video,buffer,indices,tick,eof,errors}=await silentPlayer(t);
  tick(0);
  assert.deepEqual(indices,[],'no decoded picture');
  video.readyState=2;
  tick(0);
  tick(0);
  buffer.updating=true;
  tick(1/24);
  buffer.updating=false;
  eof();
  assert.ok(tick(2/24)<=21,'keep sampling through buffered EOF');
  tick(3/24);
  video.ended=true;
  assert.equal(tick(4/24),Infinity);
  assert.deepEqual(indices,[1n,2n,3n,4n]);
  assert.equal(errors(),0);
  player.close();
  assert.equal(tick(1),Infinity);
  assert.equal(indices.length,4);
});

test('compressed playback favors frame timestamps and recovers after callbacks stall',async t=>{
  const {player,video,indices,frame,tick,errors}=await silentPlayer(t);
  video.readyState=4;
  frame(2/24);
  tick(3/24,10);
  tick(4/24,10);
  assert.deepEqual(indices,[3n]);
  tick(6/24,200);
  frame(5/24);
  frame(6/24);
  frame(7/24);
  assert.deepEqual(indices,[3n,7n,8n],'late callbacks never rewind or duplicate a redraw');
  player.pause();
  frame(8/24);
  assert.equal(indices.length,3);
  assert.equal(errors(),0);
  player.close();
});

test('a stalled compressed EOF expires, including when the decoder reports no frames',async t=>{
  const {player,indices,tick,eof,errors}=await silentPlayer(t);
  eof();
  tick(0);
  assert.equal(tick(0,10001),Infinity);
  assert.equal(errors(),1);
  assert.deepEqual(indices,[]);
  player.close();
});

test('the fallback clock waits for decoded pixels at a frame boundary without depending on counters',async t=>{
  const {player,video,indices,tick}=await silentPlayer(t);
  video.readyState=3;
  let frames=1;
  video.getVideoPlaybackQuality=()=>({totalVideoFrames:frames,droppedVideoFrames:0});
  tick(0.01);
  tick(1/24);
  assert.deepEqual(indices,[1n],'the clock can advance before the next image is drawable');
  frames++;
  tick(0.055,12);
  assert.deepEqual(indices,[1n,2n]);
  tick(0.18,125);
  assert.deepEqual(indices,[1n,2n,5n],'a stalled quality counter cannot freeze playback');
  video.getVideoPlaybackQuality=()=>{throw new Error('unavailable');};
  tick(0.23);
  assert.deepEqual(indices,[1n,2n,5n,6n]);
  player.close();
});
