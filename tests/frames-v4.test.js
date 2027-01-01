import test from 'node:test';
import assert from 'node:assert/strict';
import {acceptChannelFrame, acceptChannelPayload, acceptHistoryProjection, channelCounter, channelRasterBytes,
  decodeLocalChannelEvent, CHANNEL_FRAME_VERSION,
  CHANNEL_RENDITION_VERSION, CELL_CONCEALED, SSH_DENSE_FRAME_VERSION} from '../web/frames-v4.js';
import {paint, clearPaint, configureTerminalFont, repaintTerminalSurface, setTerminalPaper} from '../web/frames.js';
import {DenseChannelRow,admittedRows} from '../web/channel-rows.js';
import {binaryChannelEvent, packedRow} from './fixtures/packed-channel.js';

const owner = {session:'isolated', epoch:7};
const stamp = {version:4, session:owner.session, epoch:'7', revision:'9007199254740992',
  layout:'18446744073709551615', screen:'primary', resource_generation:'7', cursor_row:1, cursor_col:0,
  cursor_shape:'beam', cursor_visible:false, pending_wrap:false};
const cell = {text:' ', width:1, style:0, foreground:'#ffffff', background:'#000000'};
const cluster = { ...cell, text:'👩‍💻', width:2, underline:'double', underline_color:'#aabbcc', hyperlink_id:22 };
const first = {wrapped:true, cells:[cluster,{...cell,width:0}]};
const second = {wrapped:false, cells:[{...cell,text:'e\u0301'},cell]};
const hyperlinks = [{id:22,target:'https://example.test/path'}];
const snapshot = {kind:'snapshot', stamp, cols:2, rows:[first,second], hyperlinks};
const changed = { ...first, cells:[{...cluster, underline:'curly'},first.cells[1]] };
const delta = {kind:'delta', stamp:{ ...stamp, revision:'9007199254740993' }, base_revision:stamp.revision,
  rows:[{index:0,row:changed}], hyperlinks};
const accept = (previous,value) => acceptChannelFrame(previous,JSON.stringify(value),owner);

test('full and exact delta retain the same high-fidelity cell and row, with exact u64 ordering', () => {
  const full = accept(null,snapshot);
  const next = accept(full,delta);
  const equivalent = accept(null,{...snapshot,stamp:delta.stamp,rows:[changed,second]});
  assert.deepEqual(next,equivalent);
  assert.equal(next.rows[1],full.rows[1]);
  assert.notEqual(next.rows[0],full.rows[0]);
  assert.equal(next.rows[0].wrapped,true);
  assert.deepEqual(next.rows[0][0],changed.cells[0]);
  assert.equal(next.rows[1][0].text,'e\u0301');
  assert.equal(next.hyperlinks[22],hyperlinks[0].target);
  assert.equal(channelCounter(next.layout),18446744073709551615n);
  assert.throws(() => accept(next,delta),/stale/);
  assert.throws(() => accept(full,{...delta,base_revision:'9007199254740991'}),/base/);
  assert.throws(() => accept(full,{...delta,stamp:{...delta.stamp,screen:'alternate'}}),/base/);
  const alternate = accept(full,{...snapshot,stamp:{...delta.stamp,screen:'alternate'}});
  assert.equal(alternate.screen,'alternate');
  for (const invalid of [0,1,'0','01','+1','1e2','18446744073709551616','100000000000000000000'])
    assert.throws(() => channelCounter(invalid), /counter/);
});

test('links resolve within the current resource generation and are reclaimed after the last row changes', () => {
  const base = accept(null,snapshot);
  assert.throws(() => accept(null,{...snapshot,hyperlinks:[]}),/cell/);
  assert.throws(() => accept(null,{...snapshot,hyperlinks:[...hyperlinks,{id:23,target:'https://unused.test'}]}),/unreferenced/);
  assert.throws(() => accept(null,{...snapshot,stamp:{...stamp,resource_generation:'8'}}),/foreign/);
  assert.throws(() => accept(null,{...snapshot,hyperlinks:[{id:22,target:'https://user@unsafe.test'}]}),/authority/);
  assert.throws(() => accept(base,{...delta,hyperlinks:[{id:22,target:'https://different.test'}]}),/identity/);
  const {hyperlink_id,...plain} = changed.cells[0];
  const next = accept(base,{...delta,hyperlinks:[],rows:[{index:0,row:{...changed,cells:[plain,first.cells[1]]}}]});
  assert.equal(next.hyperlinks[hyperlink_id],undefined);
  assert.equal(base.hyperlinks[hyperlink_id],hyperlinks[0].target);
});

test('v9 wrap margin evidence is validated and bound to the current frame, including retained rows', () => {
  const rows = [{wrapped:true,cells:[{...cell,text:'x'},cell]},
    {wrapped:false,cells:[{...cell,text:'界',width:2},{...cell,width:0}]}];
  const version = SSH_DENSE_FRAME_VERSION;
  const initial = {...snapshot,stamp:{...stamp,version},rows,hyperlinks:[],wrap_margins:[[0,'written_space']]};
  const first = accept(null,initial);
  assert.deepEqual(first.wrap_margins,['written_space']);
  assert.ok(Object.isFrozen(first.wrap_margins));
  const noPaint = {...delta,stamp:{...delta.stamp,version},rows:[],hyperlinks:[],wrap_margins:[[0,'synthetic_gap']]};
  const next = accept(first,noPaint);
  assert.equal(next.rows,first.rows);
  assert.deepEqual(next.wrap_margins,['synthetic_gap']);
  assert.equal(accept(first,{...noPaint,wrap_margins:undefined}).wrap_margins,undefined);
  for (const wrap_margins of [[[0,'unknown']],[[0,'synthetic_gap'],[0,'written_space']],[[1,'written_space']],[[2,'synthetic_gap']]]) {
    assert.throws(() => accept(null,{...initial,wrap_margins}),/wrap margin/);
  }
  const filled = [{...rows[0],cells:[rows[0].cells[0],{...cell,text:'z'}]},rows[1]];
  assert.throws(() => accept(null,{...initial,rows:filled}),/wrap margin cell/);
  const resized = accept(null,{...initial,rows:filled,wrap_margins:[[0,'resized']]});
  const retained = accept(resized,{...noPaint,wrap_margins:[[0,'resized']]});
  assert.deepEqual(retained.wrap_margins,['resized']);
  assert.equal(retained.rows,resized.rows);
  assert.equal(retained.rows[0].wrapped,true);
  assert.equal(retained.rows[0][1].text,'z');
  assert.throws(() => accept(null,{...initial,wrap_margins:[[1,'resized']]}),/wrap margin cell/);
  assert.throws(() => accept(null,{...initial,stamp:{...stamp,version:CHANNEL_FRAME_VERSION}}),/wrap margins/);
});

test('dense rows preserve decorated wide glyphs and validate every cell boundary', () => {
  const bytes = Buffer.from([1,2,3,4,5,6,4,2,3, 10,11,12,4,5,6,0,0,1]);
  const row = {wrapped:true,columns:2,cell_bytes:bytes.toString('base64'),text:'🙂\u0301 ',
    attributes:[{column:0,underline:'curly',underline_color:'#070809',hyperlink_id:22}]};
  const denseSnapshot = {...snapshot,stamp:{...stamp,version:SSH_DENSE_FRAME_VERSION},rows:[row,second]};
  const frame = accept(null,denseSnapshot);
  assert.deepEqual(frame.rows[0][0], {
    text:'🙂\u0301',width:2,style:CELL_CONCEALED,foreground:0x010203,background:0x040506,
    underline:'curly',underline_color:'#070809',hyperlink_id:22,
  });
  assert.equal(frame.rows[0][1].width,0);
  assert.equal(frame.rows[0].textBytes,7);
  assert.equal(frame.rows[0].wrapped,true);
  assert.equal(frame.hyperlinks[22],hyperlinks[0].target);

  const applyRow = replacement => accept(null,{...denseSnapshot,rows:[replacement,second]});
  assert.throws(() => applyRow({...row,cell_bytes:row.cell_bytes.slice(1)}),/dense Channel row/);
  assert.throws(() => applyRow({...row,cell_bytes:' '+row.cell_bytes.slice(1)}),/dense Channel row/);
  assert.throws(() => applyRow({...row,text:row.text+'a'}),/dense Channel row width/);
  assert.throws(() => applyRow({...row,attributes:[...row.attributes,...row.attributes]}),/dense Channel attributes/);
  assert.throws(() => applyRow({...row,runs:[]}),/dense Channel row/);
  const splitSurrogate = Buffer.from(bytes);
  splitSurrogate[8] = 1;
  assert.throws(() => applyRow({...row,cell_bytes:splitSurrogate.toString('base64')}),/dense Channel text/);
  const badContinuation = Buffer.from(bytes);
  badContinuation[16] = 1;
  assert.throws(() => applyRow({...row,cell_bytes:badContinuation.toString('base64')}),/wide span/);
  assert.throws(() => accept(null,{...denseSnapshot,stamp:{...stamp,version:CHANNEL_RENDITION_VERSION}}),/dense Channel row version/);
});

test('dense RGB reaches Canvas CSS paint and compares with a packed delta', () => {
  const baseStamp = {...stamp, version:SSH_DENSE_FRAME_VERSION,cursor_row:0};
  const cells = Buffer.from([0,0,0,1,2,3,0,1,1, 171,205,239,0,0,0,0,1,1]);
  const dense = accept(null,{kind:'snapshot',stamp:baseStamp,cols:2,rows:[
    {wrapped:false,columns:2,cell_bytes:cells.toString('base64'),text:'XY',
      attributes:[{column:0,underline:'single'}]},
  ]});
  const fills=[], glyphs=[], clears=[];
  const context = {
    setTransform(){},save(){},restore(){},beginPath(){},rect(){},clip(){},
    clearRect(...args){clears.push(args);},
    fillRect(...args){fills.push([this.fillStyle,...args]);},
    fillText(text){glyphs.push([this.fillStyle,text]);},
  };
  const canvas={style:{},getContext:()=>context};
  paint(canvas,dense,1.25);
  assert.deepEqual(fills.map(fill=>fill[0]),['#010203','#000000','#000000']);
  assert.deepEqual(glyphs,[['#000000','X'],['#abcdef','Y']]);
  assert.equal(clears.length,1);

  const packed = {...delta,stamp:{...baseStamp,revision:'9007199254740993'},rows:[
    {index:0,row:{wrapped:false,columns:2,runs:[[0,'X'],[1,'Y']],styles:[
      {foreground:'#000000',background:'#010203',style:0,underline:'single'},
      {foreground:'#ABCDEF',background:'#000000',style:0},
    ]}},
  ],hyperlinks:[]};
  const unchanged = accept(dense,packed);
  paint(canvas,unchanged,1.25);
  assert.equal(clears.length,1,'changing the row encoding should not repaint equal colors');

  packed.rows[0].row.styles[1].background='#224466';
  const changed = accept(unchanged,{...packed,base_revision:unchanged.revision,
    stamp:{...packed.stamp,revision:'9007199254740994'}});
  paint(canvas,changed,1.25);
  assert.deepEqual(clears[1],[15,0,15,30]);
  assert.equal(fills.at(-1)[0],'#224466');
  assert.deepEqual(glyphs.at(-1),['#ABCDEF','Y']);
});

test('encoded, cluster, geometry, and accumulated text budgets reject before replacing the frame', () => {
  const full = accept(null,snapshot);
  const applyRow = cells => accept(full,{...delta,rows:[{index:0,row:{...first,cells}}]});
  assert.throws(() => applyRow([{...cluster,text:'界'.repeat(22)},first.cells[1]]),/cluster byte limit/);
  assert.throws(() => applyRow([{...cluster,text:'\x1bX'},first.cells[1]]),/invalid Channel cell/);
  assert.throws(() => applyRow([{...cluster,text:'\ud800'},first.cells[1]]),/invalid Channel cell/);
  assert.throws(() => applyRow([cluster,cell]),/wide span/);
  assert.throws(() => accept(full,{...delta,rows:[delta.rows[0],delta.rows[0]]}),/row index/);
  assert.throws(() => acceptChannelFrame(null,'界'.repeat(3 * 1024 * 1024),owner),/frame byte limit/);
  const longRow = {wrapped:false,cells:Array(256).fill({...cell,text:'界'.repeat(20)+'é'})};
  const extra = {...longRow,cells:Array(256).fill({...cell,text:'🪶'.repeat(16)})};
  const base = accept(null,{...snapshot,cols:256,rows:[...Array(32).fill(longRow),extra],hyperlinks:[]});
  assert.throws(() => accept(base,{...delta,rows:[{index:0,row:extra}],hyperlinks:[]}),/text byte limit/);
  assert.equal(full.rows[0][0].underline,'double');
});

test('structured Channel payloads require a bounded native frame length', () => {
  const encoded = JSON.stringify(snapshot);
  const expected = acceptChannelFrame(null,encoded,owner);
  assert.deepEqual(acceptChannelPayload(null,{frame:encoded},owner),expected);
  const payload = {frame:snapshot,frame_bytes:Buffer.byteLength(encoded)};
  assert.deepEqual(acceptChannelPayload(null,payload,owner),expected);
  for (const frame_bytes of [undefined,0,-1,'11',8*1024*1024+1]) {
    assert.throws(() => acceptChannelPayload(null,{...payload,frame_bytes},owner),/frame byte limit/);
  }
});

test('the wire byte limit counts an astral glyph across a scanning boundary as four bytes', () => {
  const prefix = '{"padding":"';
  const start = prefix + 'x'.repeat(8191-prefix.length) + '🙂';
  const end = '",' + JSON.stringify(snapshot).slice(1);
  const limit = 8*1024*1024;
  const encoded = start + 'x'.repeat(limit-Buffer.byteLength(start)-Buffer.byteLength(end)) + end;
  assert.equal(Buffer.byteLength(encoded),limit);
  assert.equal(acceptChannelFrame(null,encoded,owner).revision,snapshot.stamp.revision);
  assert.throws(() => acceptChannelFrame(null,encoded+' ',owner),/frame byte limit/);
});

test('Canvas draws the supplied underline colour and both lines across the full cluster span', () => {
  const fills = [];
  const context = {setTransform(){},clearRect(){},save(){},beginPath(){},rect(){},clip(){},fillText(){},restore(){},
    fillRect(...rect){fills.push([this.fillStyle,...rect]);}};
  paint({style:{},getContext:()=>context},accept(null,snapshot),1);
  assert.deepEqual(fills.filter(fill=>fill[0]==='#aabbcc'),[
    ['#aabbcc',0,21,24,1], ['#aabbcc',0,23,24,1],
  ]);
});

test('OSC8 metadata adds no persistent underline ink to the canvas', () => {
  const fills=[];
  const context={setTransform(){},clearRect(){},save(){},beginPath(){},rect(){},clip(){},fillText(){},restore(){},
    fillRect(...rect){fills.push(rect);}};
  const link={...cluster,underline:undefined,underline_color:undefined};
  const row={...first,cells:[link,first.cells[1]]};
  paint({style:{},getContext:()=>context},accept(null,{...snapshot,rows:[row,second]}),1);
  assert.deepEqual(fills.filter(([, , ,height])=>height===1),[]);
});

const imageOwner = {...owner, frameVersion:5};
const imageId = '9007199254740993';
const image = {id:imageId,width:1,height:2,columns:1,rows:2,rgba:'/wAA/wD/AP8='};
const imageRow = (row, slice, column=1, id=imageId) => ({...row,image_slices:[{column,id,slice}]});
const imageSnapshot = {...snapshot,stamp:{...stamp,version:5},rows:[imageRow(first,0),imageRow(second,1)],images:[image]};
const imageDelta = {...delta,stamp:{...delta.stamp,version:5},rows:[{index:0,row:changed}]};
const acceptImage = (previous,value) => acceptChannelFrame(previous,JSON.stringify(value),imageOwner);

test('binary Channel rasters are bounded, isolated per pane, and retain image identity', () => {
  const {rgba,...descriptor} = image;
  const frame = {...imageSnapshot,images:[descriptor]};
  const pixels = Buffer.from(rgba,'base64');
  const other = Uint8Array.of(10,20,30,255,40,50,60,255);
  const active = {frame,frame_bytes:Buffer.byteLength(JSON.stringify(frame)),image_bytes:pixels.length};
  const alternate = {...frame,stamp:{...frame.stamp,screen:'alternate'}};
  const preview = {...active,layout:7,frame:alternate,frame_bytes:Buffer.byteLength(JSON.stringify(alternate))};
  const metadata = {kind:'update',...active,preview};
  const packet = binaryChannelEvent(metadata,pixels,other);
  const event = decodeLocalChannelEvent(packet);
  const live = acceptChannelPayload(null,event,imageOwner);
  const peer = acceptChannelPayload(null,event.preview,imageOwner,true);
  assert.equal(peer.screen,'alternate');
  assert.deepEqual([...channelRasterBytes(live.images[imageId])],[...pixels]);
  assert.deepEqual([...channelRasterBytes(peer.images[imageId])],[...other]);
  assert.ok(Object.isFrozen(live.images[imageId]));
  new Uint8Array(packet)[0] = 0;
  assert.equal(channelRasterBytes(live.images[imageId])[0],255);

  const follow = {...imageSnapshot,stamp:{...imageSnapshot.stamp,revision:'9007199254740993'}};
  assert.equal(acceptImage(live,follow).images[imageId],live.images[imageId]);
  assert.throws(() => acceptImage(live,{...follow,
    images:[{...image,rgba:'AAAAAAAAAAA='}]}),/changed Channel image identity/);

  assert.throws(() => decodeLocalChannelEvent(binaryChannelEvent(metadata,pixels)),/image ranges/);
  const truncatedImage = decodeLocalChannelEvent(binaryChannelEvent({...metadata,image_bytes:4},pixels.subarray(0,4),other));
  assert.throws(() => acceptChannelPayload(null,truncatedImage,imageOwner),/binary Channel image/);
  const invalidTrailer = binaryChannelEvent(metadata,pixels,other);
  new Uint8Array(invalidTrailer)[invalidTrailer.byteLength-1] = 0;
  assert.throws(() => decodeLocalChannelEvent(invalidTrailer),/trailer/);
});

test('binary dense rows consume exactly their own cells before the pane raster', () => {
  const wide = {...imageSnapshot,cols:3,stamp:{...imageSnapshot.stamp,version:SSH_DENSE_FRAME_VERSION}};
  const expected = {...imageOwner,frameVersion:SSH_DENSE_FRAME_VERSION};
  const {rgba,...resource} = image;
  const cells = Uint8Array.of(
    1,2,3,4,5,6,4,2,3, 10,11,12,4,5,6,0,0,1, 20,21,22,4,5,6,0,1,1,
  );
  const peerCells = cells.slice();
  peerCells[0] = 39;
  const raster = Buffer.from(rgba,'base64');
  const peerRaster = Uint8Array.of(10,20,30,255,40,50,60,255);
  const frame = {...wide,images:[resource],rows:[
    {wrapped:true,columns:3,cell_bytes:null,text:'🙂\u0301 X',
      attributes:[{column:0,underline:'curly',hyperlink_id:22}],
      image_slices:[{column:2,id:imageId,slice:0}]},
    {wrapped:false,columns:3,styles:[{foreground:'#ffffff',background:'#000000',style:0}],runs:[[0,'abc']]},
  ]};
  const payload = {frame,frame_bytes:Buffer.byteLength(JSON.stringify(frame)),cell_bytes:cells.length,image_bytes:raster.length};
  const event = decodeLocalChannelEvent(binaryChannelEvent({kind:'update',...payload,preview:{layout:8,...payload}},
    cells,raster,peerCells,peerRaster));
  const live = acceptChannelPayload(null,event,expected);
  const peer = acceptChannelPayload(null,event.preview,expected,true);
  assert.equal(live.rows[0][0].foreground,0x010203);
  assert.equal(peer.rows[0][0].foreground,0x270203);
  assert.equal(live.rows[0][0].text,'🙂\u0301');
  assert.equal(live.rows[0][0].style,CELL_CONCEALED);
  assert.equal(live.rows[0][1].width,0);
  assert.equal(live.rows[1][1].text,'b');
  assert.deepEqual([...channelRasterBytes(live.images[imageId])],[...raster]);
  assert.deepEqual([...channelRasterBytes(peer.images[imageId])],[...peerRaster]);

  const later = {...frame,stamp:{...frame.stamp,revision:'9007199254740993'}};
  const next = decodeLocalChannelEvent(binaryChannelEvent({kind:'update',...payload,frame:later},cells,raster));
  assert.equal(acceptChannelPayload(live,next,expected).images[imageId],live.images[imageId]);

  const incomplete = decodeLocalChannelEvent(binaryChannelEvent({kind:'update',...payload,cell_bytes:18},
    cells.subarray(0,18),raster));
  assert.throws(()=>acceptChannelPayload(null,incomplete,expected),/truncated dense Channel cell bytes/);
  const unused = decodeLocalChannelEvent(binaryChannelEvent({kind:'update',...payload,cell_bytes:36},
    cells,Uint8Array.of(0,0,0,0,0,0,0,0,0),raster));
  assert.throws(()=>acceptChannelPayload(null,unused,expected),/unused dense Channel cell bytes/);
  const overBudget = decodeLocalChannelEvent(binaryChannelEvent({...payload,kind:'update',
    frame_bytes:8*1024*1024-cells.length+1},cells,raster));
  assert.throws(()=>acceptChannelPayload(null,overBudget,expected),/frame byte limit/);
});

test('binary dense delta spans merge immutable cells without splitting wide glyphs or losing resources', () => {
  const columns = 6;
  const baseStamp = {...imageSnapshot.stamp,version:SSH_DENSE_FRAME_VERSION,cursor_row:0};
  const expected = {...imageOwner,frameVersion:SSH_DENSE_FRAME_VERSION};
  const original = Buffer.from([
    1,2,3,4,5,6,0,1,1, 11,12,13,4,5,6,0,2,1, 14,15,16,4,5,6,0,0,1,
    21,22,23,4,5,6,0,1,1, 31,32,33,4,5,6,0,2,1, 34,35,36,4,5,6,0,0,1,
  ]);
  const row = {wrapped:false,columns,text:'A中 C界 ',cell_bytes:original.toString('base64'),
    attributes:[{column:0,hyperlink_id:22}],image_slices:[{column:4,id:imageId,slice:0}]};
  const snapshot = {...imageSnapshot,cols:columns,stamp:baseStamp,rows:[row],hyperlinks};
  const base = acceptChannelFrame(null,JSON.stringify(snapshot),expected);
  const changed = Uint8Array.of(51,52,53,4,5,6,4,2,3, 54,55,56,4,5,6,0,0,1);
  const attr = {column:1,underline:'curly',underline_color:'#abcdef',hyperlink_id:23};
  const patch = {...row,wrapped:true,cell_bytes:null,cell_span:[1,2],text:'🙂\u0301 ',attributes:[attr]};
  const updatedLinks = [...hyperlinks,{id:23,target:'https://example.test/new'}];
  const stamp = {...baseStamp,revision:String(BigInt(baseStamp.revision)+1n)};
  const frame = {kind:'delta',stamp,base_revision:base.revision,hyperlinks:updatedLinks,rows:[{index:0,row:patch}]};
  const packet = (frame, bytes) => decodeLocalChannelEvent(binaryChannelEvent({
    kind:'update', frame, frame_bytes:Buffer.byteLength(JSON.stringify(frame)), cell_bytes:bytes.length,
  },bytes));
  const apply = (row, bytes = changed, metadata = frame) => acceptChannelPayload(base,
    packet({...metadata,rows:[{index:0,row}]},bytes),expected);
  const next = apply(patch);
  const equivalent = acceptChannelFrame(null,JSON.stringify({...snapshot,stamp,hyperlinks:updatedLinks,rows:[{
    ...row,wrapped:true,text:'A🙂\u0301 C界 ',attributes:[...row.attributes,attr],
    cell_bytes:Buffer.concat([original.subarray(0,9),changed,original.subarray(27)]).toString('base64'),
  }]}),expected);
  assert.deepEqual(next,equivalent);
  assert.equal(next.rows[0].textBytes,base.rows[0].textBytes+3);
  for (const column of [0,3,4,5]) assert.equal(next.rows[0][column],base.rows[0][column]);
  assert.equal(next.images[imageId],base.images[imageId]);
  assert.deepEqual(next.rows[0].links,[22,23]);
  assert.equal(base.rows[0][1].text,'中');
  assert.ok(Object.isFrozen(next.rows[0]) && Object.isFrozen(next.rows[0][1]));

  for (const cell_span of [[-1,2],[1,0],[5,2],[1,0.5],[1,2,3]])
    assert.throws(() => apply({...patch,cell_span}),/invalid dense Channel cell span/);
  for (const cell_span of [[2,1],[1,1]])
    assert.throws(() => apply({...patch,cell_span}),/splits a base wide glyph/);
  assert.throws(() => apply({...patch,attributes:[{...attr,column:0}]}),/dense Channel attributes/);
  assert.throws(() => apply(patch,changed,{...frame,hyperlinks:updatedLinks.slice(1)}),/unresolved dense Channel hyperlink/);
  assert.throws(() => apply(patch,changed,{...frame,base_revision:stamp.revision}),/delta base/);
  assert.throws(() => apply(patch,changed.subarray(0,9)),/truncated dense Channel cell bytes/);
  assert.throws(() => acceptChannelPayload(null,packet({...snapshot,rows:[patch]},changed),expected),/dense Channel cell span/);
  assert.throws(() => acceptChannelFrame(base,JSON.stringify({...frame,rows:[{
    index:0,row:{...patch,cell_bytes:Buffer.from(changed).toString('base64')},
  }]}),expected),/dense Channel cell span/);
});

test('a binary cell span retains the other cells and resources of a packed base row', () => {
  const cols = 64;
  const expected = {...imageOwner,frameVersion:SSH_DENSE_FRAME_VERSION};
  const baseStamp = {...imageSnapshot.stamp,version:SSH_DENSE_FRAME_VERSION,cursor_row:0};
  const cells = Array.from({length:cols}, () => ({...cell,text:'A'}));
  cells[0] = {...cells[0],hyperlink_id:22};
  cells[39] = {...cells[39],text:'中',width:2};
  cells[40] = {...cell,width:0};
  const slices = [{column:51,id:imageId,slice:0}];
  const base = acceptChannelFrame(null,JSON.stringify({
    kind:'snapshot',stamp:baseStamp,cols,images:[image],hyperlinks,
    rows:[packedRow({wrapped:false,cells,image_slices:slices})],
  }),expected);
  const bytes = Uint8Array.of(255,255,255,0,0,0,0,1,1, 255,255,255,0,0,0,0,1,1);
  const frame = {kind:'delta',stamp:{...baseStamp,revision:String(BigInt(base.revision)+1n)},
    base_revision:base.revision,hyperlinks,rows:[{index:0,row:{
      wrapped:false,columns:cols,cell_bytes:null,cell_span:[15,2],text:'XY',image_slices:slices,
    }}],
  };
  const event = decodeLocalChannelEvent(binaryChannelEvent({
    kind:'update',frame,frame_bytes:Buffer.byteLength(JSON.stringify(frame)),cell_bytes:bytes.length,
  },bytes));
  const next = acceptChannelPayload(base,event,expected);
  assert.equal(next.rows[0].map(({text})=>text).join(''),
    cells.map(({text},index)=>index===15?'X':index===16?'Y':text).join(''));
  for (let i=0; i<cols; i++) {
    if (i===15||i===16) continue;
    assert.equal(next.rows[0][i],base.rows[0][i]);
  }
  assert.deepEqual(next.hyperlinks,base.hyperlinks);
  assert.deepEqual(next.rows[0].imageSlices,base.rows[0].imageSlices);
  assert.equal(next.images[imageId],base.images[imageId]);
});

test('dense row views preserve array identity and repaint all edits when a paint skips a delta', () => {
  const cols = 16;
  const bytes = Uint8Array.of(1,2,3,4,5,6,0,1,1);
  const original = Buffer.concat(Array(cols).fill(bytes)).toString('base64');
  const row = text => ({wrapped:false,columns:cols,cell_bytes:original,text});
  const expected = {...owner,frameVersion:SSH_DENSE_FRAME_VERSION};
  const baseStamp = {...stamp,version:SSH_DENSE_FRAME_VERSION,cursor_row:0,cursor_col:14,cursor_visible:true};
  const snapshot = {kind:'snapshot',stamp:baseStamp,cols,rows:[
    row('abcdefghijklmnop'),row('0123456789ABCDEF'),row('QRSTUVWXYZ012345'),
  ]};
  const base = acceptChannelFrame(null,JSON.stringify(snapshot),expected);
  const nextStamp = (previous,cursor_col) => ({...baseStamp,revision:String(BigInt(previous.revision)+1n),cursor_col});
  function edit(previous, column, text, cursor) {
    const frame = {kind:'delta',stamp:nextStamp(previous,cursor),base_revision:previous.revision,rows:[
      {index:0,row:{wrapped:false,columns:cols,cell_bytes:null,text,cell_span:[column,1]}},
    ]};
    const packet = binaryChannelEvent({
      kind:'update',frame,frame_bytes:Buffer.byteLength(JSON.stringify(frame)),cell_bytes:bytes.length,
    },bytes);
    return acceptChannelPayload(previous,decodeLocalChannelEvent(packet),expected);
  }
  const first = edit(base,1,'X',14);
  const second = edit(first,12,'Y',15);
  const clears = [], glyphs = [], copies = [];
  const context = {
    setTransform(){},save(){},restore(){},beginPath(){},rect(){},clip(){},fillRect(){},
    clearRect(...rect){clears.push(rect);},
    fillText(text){glyphs.push(text);},
    drawImage(...rect){copies.push(rect);},
  };
  const canvas = {style:{},getContext:()=>context};
  paint(canvas,base,1);
  clears.length = 0;
  glyphs.length = 0;
  paint(canvas,second,1);
  assert.deepEqual(clears,[[12,0,12,24],[144,0,48,24]]);
  assert.ok(glyphs.includes('X') && glyphs.includes('Y'));

  paint(canvas,first,1);
  clears.length = 0;
  glyphs.length = 0;
  paint(canvas,second,1);
  assert.deepEqual(clears,[[144,0,48,24]]);
  assert.ok(glyphs.includes('Y') && !glyphs.includes('X'));

  const moved = acceptChannelFrame(second,JSON.stringify({
    kind:'delta',stamp:nextStamp(second,15),base_revision:second.revision,rows:[],moves:[{from:1,to:2,count:1}],
  }),expected);
  paint(canvas,moved,1);
  assert.deepEqual(copies,[[canvas,0,24,192,24,0,48,192,24]]);
  assert.equal(moved.rows[2],second.rows[1]);
  assert.equal(second.rows[0][1],first.rows[0][1]);
  assert.equal(base.rows[0][1].text,'b');
  assert.equal(second.rows[0][12].text,'Y');
  assert.ok(Array.isArray(second.rows[0]) && Object.isFrozen(second.rows[0]) && Object.isFrozen(second.rows[0][1]));
  assert.throws(() => { second.rows[0][1] = base.rows[0][1]; },TypeError);
});

test('Channel row moves copy immutable base rows and retain images and links at their new positions', () => {
  const baseStamp = {...stamp,version:CHANNEL_FRAME_VERSION};
  const newest = {...second,cells:[{...cell,text:'Z'},cell]};
  const payload = {...snapshot,stamp:baseStamp,rows:[imageRow(first,0),second,newest],images:[image]};
  const base = accept(null,payload);
  const update = {kind:'delta',stamp:{...baseStamp,revision:delta.stamp.revision},base_revision:base.revision,
    rows:[],moves:[{from:1,to:0,count:2},{from:0,to:2,count:1}]};
  const moved = accept(base,update);
  const full = accept(null,{...payload,stamp:update.stamp,rows:[second,newest,imageRow(first,0)]});
  assert.deepEqual(moved,full);
  assert.equal(moved.rows[0],base.rows[1]);
  assert.equal(moved.rows[2],base.rows[0]);
  assert.equal(moved.rows[2].wrapped,true);
  assert.equal(moved.images[imageId],base.images[imageId]);
  assert.equal(moved.hyperlinks[22],hyperlinks[0].target);
  const cleared = accept(moved,{...update,stamp:{...update.stamp,revision:'9007199254740994'},
    base_revision:moved.revision,moves:[],rows:[{index:2,row:second}]});
  assert.deepEqual(Object.keys(cleared.images),[]);
  assert.deepEqual(Object.keys(cleared.hyperlinks),[]);
});

test('Channel row moves reject legacy or foreign bases, malformed spans, and conflicting row edits', () => {
  const payload = {...snapshot,stamp:{...stamp,version:CHANNEL_FRAME_VERSION}};
  const base = accept(null,payload);
  const move = {from:1,to:0,count:1};
  const update = {kind:'delta',stamp:{...payload.stamp,revision:delta.stamp.revision},base_revision:base.revision,
    rows:[],moves:[move]};
  for (const moves of [null, {}, [null], [{...move,count:0}], [{...move,count:2}], [{...move,from:0}],
    [{...move,to:-1}], [{...move,from:.5}], [move,move]]) {
    assert.throws(() => accept(base,{...update,moves}),/row move/);
  }
  assert.throws(() => accept(base,{...update,rows:[{index:0,row:second}]}),/row index/);
  assert.throws(() => accept(base,{...update,base_revision:'9007199254740991'}),/delta base/);
  assert.throws(() => accept(null,{...payload,moves:[move]}),/row move/);
  const legacy = acceptImage(null,imageSnapshot);
  assert.throws(() => acceptImage(legacy,{...imageDelta,moves:[move]}),/row move/);
  assert.throws(() => acceptChannelFrame(legacy,JSON.stringify(update),{...owner,frameVersion:CHANNEL_FRAME_VERSION}),/delta base/);
  assert.equal(base.rows[0][0].text,cluster.text);
});

test('Channel row moves still charge repeated base text against the entire frame limit', () => {
  const long = {wrapped:false,cells:Array(256).fill({...cell,text:'🪶'.repeat(16)})};
  const short = {wrapped:false,cells:Array(256).fill(cell)};
  const payload = {kind:'snapshot',stamp:{...stamp,version:CHANNEL_FRAME_VERSION},cols:256,
    rows:[...Array(31).fill(long),short,short]};
  const base = accept(null,payload);
  const update = {kind:'delta',stamp:{...payload.stamp,revision:delta.stamp.revision},base_revision:base.revision,
    rows:[],moves:[{from:0,to:31,count:2}]};
  assert.throws(() => accept(base,update),/text byte limit/);
  assert.equal(base.rows[31][0].text,' ');
});

test('Canvas copies pixels only from the painted base and redraws rows touched by either cursor', () => {
  const row = text => ({wrapped:false,cells:[{...cell,text},cell]});
  const payload = {kind:'snapshot',cols:2,rows:['A','B','C','D'].map(row),
    stamp:{...stamp,version:CHANNEL_FRAME_VERSION,cursor_row:1,cursor_visible:true}};
  const base = accept(null,payload);
  const next = accept(base,{kind:'delta',base_revision:base.revision,
    stamp:{...payload.stamp,revision:delta.stamp.revision,cursor_row:2},
    moves:[{from:1,to:0,count:3}],rows:[{index:3,row:row('Z')}]});
  const render = (before,scale) => {
    const copies = [], labels = [];
    const context = {setTransform(){},clearRect(){},save(){},beginPath(){},rect(){},clip(){},restore(){},
      fillRect(){},strokeRect(){},fillText(text,x,y){if (x === 0) labels.push([text,y]);},
      drawImage(source,...rect){assert.equal(source,canvas);copies.push(rect);}};
    const canvas={style:{},getContext:()=>context};
    paint(canvas,before,scale);
    labels.length = 0;
    paint(canvas,next,scale);
    return {copies,labels};
  };
  assert.deepEqual(render(base,1),{
    copies:[[0,24,24,72,0,0,24,72]],labels:[['B',2],['D',50],['Z',74]],
  });
  const skipped = accept(null,{...payload,stamp:{...payload.stamp,revision:'9007199254740991'}});
  for (const [before,scale] of [[skipped,1],[base,1.5]]) {
    assert.deepEqual(render(before,scale),{copies:[],labels:[['B',2],['C',26],['D',50],['Z',74]]});
  }
});

test('image slices reuse the exact base resource and release it with the last visible slice', () => {
  const full = acceptImage(null,imageSnapshot);
  const trimmed = acceptImage(full,imageDelta);
  assert.equal(trimmed.rows[0].imageSlices,undefined);
  assert.equal(trimmed.rows[1],full.rows[1]);
  assert.equal(trimmed.images[imageId],full.images[imageId]);
  assert.equal(trimmed.images[imageId].rgba,image.rgba);
  const moved = acceptImage(trimmed,{...imageDelta,base_revision:trimmed.revision,
    stamp:{...imageDelta.stamp,revision:'9007199254740994'},
    rows:[{index:0,row:imageRow(changed,1)},{index:1,row:second}],hyperlinks});
  assert.equal(moved.images[imageId],full.images[imageId]);
  const erased = acceptImage(moved,{...imageDelta,base_revision:moved.revision,
    stamp:{...imageDelta.stamp,revision:'9007199254740995'}});
  assert.deepEqual(Object.keys(erased.images),[]);
  assert.ok(full.images[imageId]);
  assert.throws(() => acceptImage(null,{...imageSnapshot,images:[]}),/unresolved/);
  assert.throws(() => acceptImage(full,{...imageDelta,images:[image]}),/identity/);
  assert.throws(() => acceptImage(full,{...imageSnapshot,stamp:imageDelta.stamp,
    images:[{...image,rgba:'AAAAAAAAAAA='}]}),/changed Channel image/);
});

test('alternate Channel frames retain a four MiB raster until the screen changes', () => {
  const limit = 4 * 1024 * 1024;
  const pixels = new Uint8Array(limit);
  pixels[0] = 43;
  pixels[limit-1] = 255;
  const frame = {...imageSnapshot,
    stamp:{...imageSnapshot.stamp,screen:'alternate',layout:'1',revision:'1'},
    images:[{id:imageId,width:1024,height:1024,columns:1,rows:2}]};
  const packet = (value, raster) => binaryChannelEvent({kind:'update',
    frame:value,frame_bytes:Buffer.byteLength(JSON.stringify(value)),image_bytes:raster.length},raster);
  const live = acceptChannelPayload(null,decodeLocalChannelEvent(packet(frame,pixels)),imageOwner);
  const image = live.images[imageId];
  const bytes = channelRasterBytes(image);
  assert.equal(bytes.length,limit);
  assert.equal(bytes[0],43);
  assert.equal(bytes[limit-1],255);
  assert.equal(live.rows[0].imageSlices[0].id,imageId);
  assert.throws(() => decodeLocalChannelEvent(packet(frame,new Uint8Array(limit+4))),/image length/);

  const delta = {...imageDelta,base_revision:live.revision,
    stamp:{...frame.stamp,revision:'2'}};
  const trimmed = acceptImage(live,delta);
  assert.equal(trimmed.images[imageId],image);
  const restored = acceptImage(trimmed,{...snapshot,stamp:{...frame.stamp,
    screen:'primary',layout:'2',revision:'3'},rows:[first,second]});
  assert.deepEqual(Object.keys(restored.images),[]);
});

test('resource generation, bounds, canonical RGBA and both resource byte budgets are enforced', () => {
  const check = (changes, error) => assert.throws(() => acceptImage(null,{...imageSnapshot,...changes}),error);
  check({stamp:{...imageSnapshot.stamp,resource_generation:'8'}},/foreign/);
  check({stamp:{...imageSnapshot.stamp,version:4}},/foreign/);
  check({images:[{...image,columns:2}]},/out-of-bounds/);
  check({images:[{...image,rgba:'/wAA/wD/AP9='}]},/base64/);
  check({images:[{...image,width:4096,height:4096}]},/image byte limit/);
  check({images:[{...image,id:'4'}]},/unresolved/);
  check({images:[image,{...image,id:'4'}]},/unreferenced/);
  check({rows:[imageRow(first,2),imageRow(second,1)]},/out-of-bounds/);
  assert.throws(() => accept(null,{...snapshot,images:[image]}),/version/);
  const large = {...image,width:1024,height:1024,rows:1,rgba:'A'.repeat(5592406)+'=='};
  const full = acceptImage(null,{...imageSnapshot,images:[large],rows:[first,imageRow(second,0)]});
  const small = {...image,id:'4'};
  assert.throws(() => acceptImage(full,{...imageDelta,images:[small],
    rows:[{index:0,row:imageRow(changed,0,1,small.id)}]}),/retained image limit/);
  assert.deepEqual(Object.keys(full.images),[imageId]);
});

const archiveOwner = {...owner,generation:3};
const archive = {
  version:5,owner:archiveOwner,revision:'9007199254741000',cols:2,offset:0,total_rows:2,
  text:'🐍\ne\u0301',
  rows:[
    {source:{row:'9007199254740993',column:0},paint:{wrapped:false,
      cells:[{...cell,text:'🐍',width:2},{...cell,width:0}],image_slices:[{column:0,id:imageId,slice:0}]},
      text_offsets:[0,2,2]},
    {source:{row:'9007199254740994',column:0},paint:{wrapped:false,cells:[{...cell,text:'e\u0301'}]},
      text_offsets:[3,5]},
  ],
  images:[{...image,columns:3}],
};

test('an archived page preserves wide glyphs, source identities and clipped rasters', () => {
  const projected = acceptHistoryProjection(JSON.stringify(archive),archiveOwner);
  assert.deepEqual(projected.offsets,[[0,2,2],[3,5]]);
  assert.equal(projected.text.slice(projected.offsets[1][0],projected.offsets[1][1]),'e\u0301');
  assert.equal(projected.rows[1].length,archive.cols);
  assert.equal(projected.images[imageId].columns,3);
  assert.equal(channelCounter(projected.sources[0].row),9007199254740993n);
  const withPrefix = {...archive,text:archive.text+'\nmore'};
  assert.throws(()=>acceptHistoryProjection(JSON.stringify(withPrefix),archiveOwner),/resources/);
  assert.equal(acceptHistoryProjection(JSON.stringify(withPrefix),archiveOwner,true).text,withPrefix.text);
});

test('an archived page rejects stale ownership, false cell offsets and conflicting source rows', () => {
  const admit = value => acceptHistoryProjection(JSON.stringify(value),archiveOwner);
  assert.throws(()=>admit({...archive,owner:{...archiveOwner,generation:2}}),/foreign/);
  assert.throws(()=>admit({...archive,text:'🐍\nxx'}),/copy range/);
  assert.throws(()=>admit({...archive,rows:[archive.rows[0],{...archive.rows[1],text_offsets:[2,5]}]}),/boundary/);
  assert.throws(()=>admit({...archive,rows:[archive.rows[0],{...archive.rows[1],source:archive.rows[0].source}]}),/row source/);
  assert.throws(()=>admit({...archive,images:[]}),/unresolved/);
});

test('Channel v4 and v5 optional cursor color accepts old frames and color-only deltas',()=>{
 for(const version of [4,5]){
  const full={...snapshot,stamp:{...stamp,version,cursor_visible:true,cursor_color:'#abcdef'}};
  const base=accept(null,full);
  assert.equal(base.cursor_color,'#abcdef');
  const next=accept(base,{kind:'delta',stamp:{...full.stamp,revision:'9007199254740993',cursor_color:'#123456'},
   base_revision:stamp.revision,rows:[],hyperlinks:[]});
  assert.equal(next.cursor_color,'#123456');
  assert.equal(next.rows[0],base.rows[0]);
  const legacy=accept(null,{...snapshot,stamp:{...stamp,version}});
  assert.equal(legacy.cursor_color,undefined);
  for(const cursor_color of [null,1,'blue','#abc','#11223344']){
   assert.throws(()=>accept(null,{...full,stamp:{...full.stamp,cursor_color}}),/cursor color/);
  }
 }
});

test('history padding uses the supplied default background and accepts legacy pages',()=>{
 const old=acceptHistoryProjection(JSON.stringify(archive),archiveOwner);
 assert.equal(old.rows[1].at(-1).background,'#111820');
 const next=acceptHistoryProjection(JSON.stringify({...archive,default_background:'#2468ac'}),archiveOwner);
 assert.equal(next.rows[1].at(-1).background,'#2468ac');
 assert.equal(next.rows[1][0].background,old.rows[1][0].background);
 for(const default_background of [null,1,'white','#abc','#12345678']){
  assert.throws(()=>acceptHistoryProjection(JSON.stringify({...archive,default_background}),archiveOwner),/default background/);
 }
});


test('dense sparse paints copy damaged cells only and match full-array wide/caret drawing', t => {
  const cols=32;
  const bytes=Buffer.concat(Array.from({length:cols},()=>Buffer.from([17,34,51,4,5,6,0,1,1])));
  bytes[6*9+7]=2;bytes[7*9+7]=0;
  const chars=Array(cols).fill('X');chars[6]='界';chars[7]=' ';
  const row=()=>({wrapped:false,columns:cols,cell_bytes:bytes.toString('base64'),text:chars.join('')});
  const baseStamp={...stamp,version:SSH_DENSE_FRAME_VERSION,cursor_row:0,cursor_col:28,cursor_visible:true};
  const base=accept(null,{kind:'snapshot',stamp:baseStamp,cols,rows:[row()]});
  const observed=()=>{
    const calls=[];
    const context={setTransform(){},save(){},restore(){},beginPath(){},clip(){},
      rect(...args){calls.push(['clip',...args]);},
      clearRect(...args){calls.push(['clear',...args]);},
      fillRect(...args){calls.push(['fill',this.fillStyle,...args]);},
      fillText(...args){calls.push(['text',this.fillStyle,...args]);},
      strokeRect(...args){calls.push(['cursor',this.strokeStyle,...args]);}};
    return {canvas:{style:{},getContext:()=>context},calls};
  };
  const denseCanvas=observed(),arrayCanvas=observed();
  const asArrays=frame=>({...frame,rows:frame.rows.map(row=>row.slice())});
  const baselineSlice=DenseChannelRow.prototype.slice;
  let slices=0;
  t.mock.method(DenseChannelRow.prototype,'slice',function(){slices++;return baselineSlice.call(this);});
  const check=(frame,expectedSlices)=>{
    const array=asArrays(frame);
    slices=0;denseCanvas.calls.length=arrayCanvas.calls.length=0;
    paint(denseCanvas.canvas,frame,1.25);
    assert.equal(slices,expectedSlices);
    paint(arrayCanvas.canvas,array,1.25);
    assert.deepEqual(denseCanvas.calls,arrayCanvas.calls);
  };
  check(base,1);
  const edit=(previous,cursor=previous.cursor_col)=>accept(previous,{kind:'delta',
    stamp:{...baseStamp,revision:String(BigInt(previous.revision)+1n),cursor_col:cursor},
    base_revision:previous.revision,rows:[{index:0,row:row()}]});
  chars[2]='Y';
  const one=edit(base);check(one,0);
  assert.equal(denseCanvas.calls.filter(([kind])=>kind==='text').length,1);
  chars[2]='Z';chars[24]='Q';bytes[7*9+3]=91;
  const disjoint=edit(one,7);check(disjoint,0);
  assert.ok(denseCanvas.calls.some(([kind,,text])=>kind==='text'&&text==='界'));
  check({...disjoint,selection:[{row:0,first:0,last:2}]},1);
  check({...disjoint,revision:String(BigInt(disjoint.revision)+1n)},1);
});


test('scale, font and wallpaper repaints preserve the dense source and cursor layer', t => {
  const bytes=Buffer.from([1,2,3,4,5,6,0,2,1, 1,2,3,4,5,6,0,0,1]);
  const row={wrapped:false,columns:2,cell_bytes:bytes.toString('base64'),text:'界 '};
  const frame=accept(null,{kind:'snapshot',stamp:{...stamp,version:SSH_DENSE_FRAME_VERSION,
    cursor_row:0,cursor_visible:true,cursor_shape:'block'},cols:2,rows:[row]});
  const glyphs=[],fills=[];
  const context={setTransform(){},save(){},restore(){},beginPath(){},rect(){},clip(){},clearRect(){},
    fillRect(){fills.push(this.fillStyle);},fillText(text){glyphs.push(text);}};
  const canvas={style:{},getContext:()=>context};
  t.mock.method(DenseChannelRow.prototype,'arrayView',()=>assert.fail('no public row copy needed'));
  paint(canvas,frame,2,undefined,{cursorLayer:true});
  assert.equal(canvas.width,48);
  repaintTerminalSurface(canvas);
  assert.equal(canvas.width,24);
  try {
    configureTerminalFont(null,{font_family:'monospace',font_size:14});
    repaintTerminalSurface(canvas);
    assert.equal(canvas.width,20);
    assert.deepEqual(fills,Array(3).fill('#040506'));
    setTerminalPaper(canvas,0x040506);
    assert.equal(fills.length,3);
    assert.deepEqual(glyphs,Array(4).fill('界'));
    clearPaint(canvas);
    repaintTerminalSurface(canvas);
    assert.equal(glyphs.length,4);
  } finally {
    configureTerminalFont(null,{font_family:'monospace',font_size:18});
  }
});

test('dense adjacent plain spaces reuse frozen cells without crossing paint or glyph boundaries', () => {
  const columns=14;
  const bytes=Buffer.concat(Array.from({length:columns},()=>Buffer.from([1,2,3,4,5,6,0,1,1])));
  bytes[2*9+3]=7;bytes[4*9+6]=1;
  bytes[7*9+7]=2;bytes[8*9+7]=0;bytes[11*9+8]=2;
  const glyphs=Array(columns).fill(' ');glyphs[7]='界';glyphs[11]=' \u0301';
  const row={wrapped:false,columns,cell_bytes:bytes.toString('base64'),text:glyphs.join(''),
    attributes:[{column:5,underline:'single'},{column:6,hyperlink_id:22}]};
  const metadata={kind:'snapshot',stamp:{...stamp,version:SSH_DENSE_FRAME_VERSION,cursor_row:0},
    cols:columns,rows:[row],hyperlinks};
  const frame=accept(null,metadata),cells=frame.rows[0];
  assert.equal(cells[0],cells[1]);
  assert.notEqual(cells[1],cells[2],'changed background remains distinct');
  assert.notEqual(cells[0],cells[3],'reuse is adjacent and bounded to one slot');
  for(const index of [4,5,6,8,11])assert.notEqual(cells[index],cells[3]);
  assert.equal(cells[4].style,1);
  assert.equal(cells[5].underline,'single');
  assert.equal(cells[6].hyperlink_id,22);
  assert.equal(frame.hyperlinks[22],hyperlinks[0].target);
  assert.equal(cells[8].width,0);
  assert.equal(cells[11].text,' \u0301');
  assert.equal(cells[9],cells[10]);
  assert.equal(cells[12],cells[13]);
  assert.notEqual(cells[9],cells[12],'a cluster interrupts adjacency');
  assert.ok(cells.every(Object.isFrozen));
  assert.throws(()=>{cells[0].background=0;},TypeError);
  assert.equal(cells[1].background,0x040506);
  const invalid=Buffer.from(bytes);invalid[10*9+7]=0;
  assert.throws(()=>accept(null,{...metadata,rows:[{...row,cell_bytes:invalid.toString('base64')}]}),/wide span/);
});


test('history text budgets preserve ASCII, block-boundary pairs and exact UTF8 limits',()=>{
 const make=(height,glyphAt)=>{
  let text='';
  const rows=Array.from({length:height},(_,row)=>{
   const text_offsets=[text.length],runs=[];
   for(let column=0;column<256;column++){
    const glyph=glyphAt(row,column);
    text+=glyph;text_offsets.push(text.length);runs.push([0,glyph,1]);
   }
   if(row+1<height)text+='\n';
   return {source:{row:String(row+1),column:0},text_offsets,
    paint:{wrapped:false,columns:256,styles:[{foreground:'#abcdef',background:'#123456',style:0}],runs}};
  });
  return {version:CHANNEL_RENDITION_VERSION,owner:archiveOwner,revision:'19',cols:256,
   offset:0,total_rows:height,text,rows};
 };
 const admit=value=>acceptHistoryProjection(JSON.stringify(value),archiveOwner);
 const ascii=make(40,()=> 'A');
 assert.equal(admit(ascii).text,ascii.text);
 const mixed=make(40,(row,column)=>row===31&&column===224?'𐐀':row===32&&column===0?'e\u0301':'A');
 assert.equal(mixed.text.codePointAt(8191),0x10400,'the surrogate pair crosses an8192-unit block');
 const accepted=admit(mixed);
 assert.equal(accepted.text,mixed.text);
 assert.deepEqual(accepted.offsets[31],mixed.rows[31].text_offsets);
 for(const invalid of ['\ud800','\udfff','\x01']){
  assert.throws(()=>admit({...mixed,text:mixed.text.slice(0,8191)+invalid+mixed.text.slice(8193)}),/bounds/);
 }
 const exact=make(128,(row,column)=>row===0&&column===0?'a\u0301\u0301':'é\u0301');
 assert.equal(Buffer.byteLength(exact.text),131200);
 assert.equal(admit(exact).text,exact.text);
 const over=make(128,(row,column)=>row===0&&column<2?'a\u0301\u0301':'é\u0301');
 assert.equal(Buffer.byteLength(over.text),131201);
 assert.throws(()=>admit(over),/bounds/);
});


test('compact history copy runs recover exact UTF16 offsets with legacy row fallback',()=>{
 const rows=archive.rows.map(({text_offsets,...row})=>({...row,
  text_offset_runs:text_offsets.slice(1).map((last,index)=>[1,last-text_offsets[index]])}));
 const compact={...archive,rows};
 const admit=(value,search=false)=>acceptHistoryProjection(JSON.stringify(value),archiveOwner,search);
 assert.deepEqual(admit(compact),admit(archive));
 assert.ok(admit(compact).offsets.every(Object.isFrozen));
 assert.deepEqual(admit({...compact,rows:[rows[0],archive.rows[1]]}),admit(archive));
 assert.equal(admit({...compact,text:archive.text+'\nmore'},true).text,archive.text+'\nmore');
 const wrapped={...compact,text:'🐍e\u0301',rows:[{...rows[0],paint:{...rows[0].paint,wrapped:true}},rows[1]]};
 assert.deepEqual(admit(wrapped).offsets,[[0,2,2],[2,4]]);
 const empty={...archive,text:'',total_rows:1,images:[],rows:[{
  source:{row:'1',column:0},paint:{wrapped:false,cells:[]},text_offset_runs:[]} ]};
 assert.deepEqual(admit(empty).offsets,[[0]]);
 for(const runs of [null,{},[[0,2]],[[1,-1]],[[1,.5]],[[1,65]],[[3,1]],[[1,2]],
   [[1,2,0]],[[1,Number.MAX_SAFE_INTEGER]],[[1,2],[0,0]],[[1,2],[1,0],[1,0]]]){
  assert.throws(()=>admit({...compact,rows:[{...rows[0],text_offset_runs:runs},rows[1]]}),/history copy/);
 }
 assert.throws(()=>admit({...compact,rows:[{...rows[0],text_offsets:[0,2,2]},rows[1]]}),/encoding/);
 const {text_offset_runs,...missing}=rows[0];
 assert.throws(()=>admit({...compact,rows:[missing,rows[1]]}),/encoding/);
 assert.throws(()=>admit({...compact,rows:[{...rows[0],text_offset_runs:[[2,1]]},rows[1]]}),/copy range/);
 assert.throws(()=>admit({...compact,text:'🐍Xe\u0301'}),/copy boundary/);
});


test('continuous image slices share one clip even at fractional scale, without crossing damage or overlays',()=>{
 const rgba=Buffer.from(Array.from({length:16},(_,pixel)=>[pixel*13,50,90,pixel%2?128:255]).flat()).toString('base64');
 const resource={id:'1',width:2,height:8,columns:2,rows:8,rgba};
 const imageCell={text:' ',width:1,style:0,foreground:'#ffffff',background:'#112233'};
 const metadata={kind:'snapshot',stamp:{...imageSnapshot.stamp,cursor_row:0,cursor_col:0},cols:6,
  rows:Array.from({length:8},(_,slice)=>({wrapped:false,cells:Array(6).fill(imageCell),
   image_slices:[{id:'1',column:1,slice}]})),images:[resource]};
 const admit=raw=>acceptChannelFrame(null,JSON.stringify(raw),imageOwner);
 const base=admit(metadata);
 function canvas(){
  const draws=[],stack=[];let clip=null,pending=null,scale=1,created=0;
  const g={globalAlpha:1,globalCompositeOperation:'source-over',filter:'none',shadowBlur:0,shadowOffsetX:0,shadowOffsetY:0,
   setTransform(value){scale=value;},clearRect(){},fillRect(){},fillText(){},
   save(){stack.push(clip);},restore(){clip=stack.pop();},beginPath(){},
   rect(...bounds){pending=bounds;},clip(){clip=pending;},
   drawImage(source,...bounds){draws.push({source,clip,bounds,scale});}};
  const document={createElement:()=>({tag:created++,getContext:()=>({
   createImageData:(width,height)=>({data:new Uint8ClampedArray(width*height*4)}),putImageData(){}})})};
  return {surface:{style:{},ownerDocument:document,getContext:()=>g},g,draws,stack};
 }
 const grouped=canvas();paint(grouped.surface,base,1);
 assert.equal(grouped.draws.length,1);
 assert.deepEqual(grouped.draws[0].clip,[12,0,24,192]);
 assert.deepEqual(grouped.draws[0].bounds,[12,0,24,192]);
 assert.equal(grouped.stack.length,0);
 // At 120%, each 24px terminal row occupies 28.8 backing pixels. Independent
 // clips along these edges leave dark seams in an opaque Codex sidebar.
 const alternate=admit({...metadata,stamp:{...metadata.stamp,screen:'alternate'}});
 const resized=canvas();
 for(const scale of [1.2,1.25,2]){
  resized.draws.length=0;
  paint(resized.surface,alternate,scale);
  assert.equal(resized.draws.length,1);
  assert.equal(resized.draws[0].scale,scale);
  assert.deepEqual(resized.draws[0].clip,[12,0,24,192]);
  assert.deepEqual(resized.draws[0].bounds,[12,0,24,192]);
 }
 const sidebar=resized.draws[0].source;
 resized.draws.length=0;
 paint(resized.surface,base,2);
 assert.equal(resized.draws.length,1);
 assert.notEqual(resized.draws[0].source,sidebar,'primary image uses its own admitted resource');
 for(const [label,change,scale] of [
  ['fractional alpha',g=>{g.globalAlpha=.5;},1.2],['alpha',g=>{g.globalAlpha=.5;},1],
  ['blend',g=>{g.globalCompositeOperation='copy';},1],['filter',g=>{g.filter='blur(1px)';},1],
  ['shadow',g=>{g.shadowOffsetY=1;},1],
 ]){
  const current=canvas();change(current.g);paint(current.surface,base,scale);
  assert.equal(current.draws.length,8,label);
  assert.ok(current.draws.every(draw=>draw.clip[3]===24));
  assert.ok(current.draws.every(draw=>draw.bounds[1]===0));
  assert.equal(current.stack.length,0);
 }
 const discontinuous=admit({...metadata,rows:metadata.rows.map((row,index)=>index===2
  ?{...row,image_slices:[{id:'1',column:1,slice:1}]}:row)});
 const discontinuousCanvas=canvas();paint(discontinuousCanvas.surface,discontinuous,1);
 assert.deepEqual(discontinuousCanvas.draws.map(draw=>draw.clip),[[12,0,24,48],[12,48,24,24],[12,72,24,120]]);
 assert.deepEqual(discontinuousCanvas.draws.map(draw=>draw.bounds[1]),[0,24,0]);
 const gap=admit({...metadata,rows:metadata.rows.map((row,index)=>index===3?{...row,image_slices:[]}:row)});
 const gapCanvas=canvas();paint(gapCanvas.surface,gap,1);
 assert.deepEqual(gapCanvas.draws.map(draw=>draw.clip),[[12,0,24,72],[12,96,24,96]]);
 const overlap=admit({...metadata,images:[resource,{...resource,id:'2'}],
  rows:metadata.rows.map((row,index)=>index===2?{...row,image_slices:[...row.image_slices,{id:'2',column:2,slice:2}]}:row)});
 const overlapCanvas=canvas();paint(overlapCanvas.surface,overlap,1);
 assert.deepEqual(overlapCanvas.draws.map(draw=>[draw.source.tag,draw.clip]),[
  [0,[12,0,24,48]],[0,[12,48,24,24]],[1,[24,48,24,24]],[0,[12,72,24,120]],
 ]);
 const fractional=canvas();paint(fractional.surface,overlap,1.2);
 assert.deepEqual(fractional.draws.map(draw=>draw.clip),overlapCanvas.draws.map(draw=>draw.clip));
 const shifted=admit({...metadata,rows:metadata.rows.map((row,index)=>index<3?row:
  {...row,image_slices:[{id:'1',column:2,slice:index}]})});
 const moving=canvas();paint(moving.surface,shifted,1.2);
 assert.deepEqual(moving.draws.map(draw=>draw.clip),[[12,0,24,72],[24,72,24,120]]);
 const dirty={kind:'delta',stamp:{...metadata.stamp,revision:String(BigInt(base.revision)+1n)},
  base_revision:base.revision,rows:[0,2,3].map(index=>({index,row:{...metadata.rows[index],
   cells:metadata.rows[index].cells.map((cell,column)=>column===(index===3?0:2)?{...cell,text:'X'}:cell)}}))};
 const next=acceptChannelFrame(base,JSON.stringify(dirty),imageOwner);
 grouped.draws.length=0;paint(grouped.surface,next,1);
 assert.deepEqual(grouped.draws.map(draw=>draw.clip),[[24,0,12,24],[24,48,12,24]],
  'redraw only the image pixels intersecting dirty cells');
 assert.ok(grouped.draws.every(draw=>draw.bounds[0]===12 && draw.bounds[2]===24),
  'partial repaint keeps the original full-image sampling transform');
 const removed=acceptChannelFrame(next,JSON.stringify({...dirty,
  stamp:{...dirty.stamp,revision:String(BigInt(next.revision)+1n)},base_revision:next.revision,
  rows:[{index:0,row:{...dirty.rows[0].row,image_slices:[]}}]}),imageOwner);
 grouped.draws.length=0;
 const cleared=[];
 grouped.g.clearRect=(...rect)=>cleared.push(rect);
 paint(grouped.surface,removed,1);
 assert.deepEqual(cleared,[[0,0,72,24]],'deletion repaints the pixels behind the old placement');
 assert.equal(grouped.draws.length,0);
});


test('owned aligned literal-space rectangles omit cell clips without changing decoration pixels',()=>{
 const kinds=[{style:8},{style:128},{underline:'single'},{underline:'double'},
  {underline:'dotted'},{underline:'dashed'},{style:8|16},{hyperlink_id:17}];
 function frames(change={}){
  const rows=Array.from({length:24},(_,row)=>({wrapped:false,cells:Array.from({length:6},()=>({
   text:' ',width:1,style:0,foreground:'#123456',background:'#173859',...kinds[row%kinds.length],...change}))}));
  const raw={kind:'snapshot',stamp:{...stamp,version:CHANNEL_RENDITION_VERSION,
   cursor_row:0,cursor_col:0,cursor_visible:false},cols:6,rows,
   hyperlinks:[{id:17,target:'https://example.test/blank'}]};
  const base=accept(null,raw);
  const next=accept(base,{kind:'delta',stamp:{...raw.stamp,revision:String(BigInt(base.revision)+1n)},
   base_revision:base.revision,rows:rows.map((row,index)=>({index,row:{...row,
    cells:row.cells.map((cell,column)=>column===2?{...cell,background:'#17385a'}:cell)}})),hyperlinks:raw.hyperlinks});
  return [base,next];
 }
 function context(){
  const fills=[],stack=[];let clips=0,texts=0,pixels;
  const g={globalAlpha:1,globalCompositeOperation:'source-over',filter:'none',shadowBlur:0,shadowOffsetX:0,shadowOffsetY:0,
   setTransform(){},beginPath(){},rect(){},clip(){clips++;},fillText(){texts++;},
   moveTo(){},quadraticCurveTo(){},stroke(){},clearRect(){},
   save(){stack.push([this.fillStyle,this.globalAlpha]);},restore(){[this.fillStyle,this.globalAlpha]=stack.pop();},
   fillRect(x,y,w,h){
    fills.push([this.fillStyle,this.globalAlpha,x,y,w,h]);
    pixels??=new Uint32Array(canvas.width*canvas.height);
    const value=parseInt(this.fillStyle.slice(1),16);
    for(let row=y;row<y+h;row++)for(let column=x;column<x+w;column++)pixels[row*canvas.width+column]=value;
   }};
  const canvas={style:{},getContext:()=>g};
  return {canvas,g,fills,clips:()=>clips,texts:()=>texts,pixels:()=>pixels,
   reset(){clips=texts=0;fills.length=0;},stack};
 }
 const [base,next]=frames(),shared=context(),owned=context();
 paint(shared.canvas,base,1);paint(owned.canvas,base,1,undefined,{ownedOpaqueContext:true});
 shared.reset();owned.reset();
 paint(shared.canvas,next,1);paint(owned.canvas,next,1,undefined,{ownedOpaqueContext:true});
 assert.equal(shared.clips(),21,'three blank OSC8 rows have no ink to clip');assert.equal(owned.clips(),0);
 assert.equal(owned.texts(),0);
 assert.equal(shared.fills.filter(fill=>fill[0]==='#17385a').length,24);
 assert.equal(owned.fills.filter(fill=>fill[0]==='#17385a').length,1);
 assert.deepEqual(owned.fills.filter(fill=>fill[0]!=='#17385a'),shared.fills.filter(fill=>fill[0]!=='#17385a'));
 assert.deepEqual(owned.pixels(),shared.pixels());assert.equal(owned.stack.length,0);
 for(const [label,change,scale,configure,options] of [
  ['curly',{underline:'curly'},1,()=>{},{ownedOpaqueContext:true}],
  ['combining',{text:' \u0301'},1,()=>{},{ownedOpaqueContext:true}],
  ['glyph',{text:'A'},1,()=>{},{ownedOpaqueContext:true}],
  ['fractional',{},1.25,()=>{},{ownedOpaqueContext:true}],
  ['outer alpha',{},1,g=>{g.globalAlpha=.5;},{ownedOpaqueContext:true}],
  ['shadow',{},1,g=>{g.shadowBlur=1;},{ownedOpaqueContext:true}],
  ['filter',{},1,g=>{g.filter='blur(1px)';},{ownedOpaqueContext:true}],
  ['unowned',{},1,()=>{},undefined],
 ]){
  const [before,after]=frames(change),current=context();
  paint(current.canvas,before,scale,undefined,options);current.reset();configure(current.g);
  paint(current.canvas,after,scale,undefined,options);
  const painted=change.text||change.underline?24:21;
  assert.equal(current.clips(),painted,label+' retains each painted cell clip');
  if(label==='combining'||label==='glyph')assert.equal(current.texts(),24);
  assert.equal(current.stack.length,0);
 }
});

test('owned row copies repair bounded source cursor cells instead of whole unchanged rows',()=>{
 const options={ownedOpaqueContext:true};
 function frames(shape='block',direction='up',wideColumn,cursorChange={}){
  const oldRow=direction==='up'?3:0;
  const cells=Array.from({length:4},(_,row)=>Array.from({length:8},()=>({
   text:String.fromCharCode(65+row),width:1,style:0,foreground:'#ffffff',background:'#112233'})));
  if(wideColumn!==undefined){cells[oldRow][1]={...cells[oldRow][1],text:'界',width:2};
   cells[oldRow][2]={...cells[oldRow][2],text:' ',width:0};}
  const metadata={...stamp,version:6,revision:'1',cursor_row:oldRow,cursor_col:wideColumn??2,
   cursor_shape:shape,cursor_visible:true,cursor_color:'#ee3311'};
  const base=accept(null,{kind:'snapshot',stamp:metadata,cols:8,rows:cells.map(cells=>({wrapped:false,cells}))});
  const exposed=direction==='up'?3:0;
  const next=accept(base,{kind:'delta',stamp:{...metadata,revision:'2',...cursorChange},base_revision:'1',
   moves:[direction==='up'?{from:1,to:0,count:3}:{from:0,to:1,count:3}],
   rows:[{index:exposed,row:{wrapped:false,cells:cells[exposed].map(cell=>({...cell,text:'E',width:1}))}}]});
  return [base,next];
 }
 function canvas(){
  let pixels=new Uint32Array(),scale=1,fill='',stroke='',font='10px sans-serif',glyphs=0,copies=0;
  const clears=[],stack=[];
  const ensure=()=>{if(pixels.length!==surface.width*surface.height)pixels=new Uint32Array(surface.width*surface.height);};
  const rect=(x,y,width,height,color)=>{
   ensure();for(let row=Math.max(0,Math.floor(y));row<Math.min(surface.height,Math.ceil(y+height));row++)
    for(let column=Math.max(0,Math.floor(x));column<Math.min(surface.width,Math.ceil(x+width));column++)pixels[row*surface.width+column]=color;
  };
  const color=text=>(0xff000000|parseInt(text.slice(1),16))>>>0;
  const g={globalAlpha:1,globalCompositeOperation:'source-over',filter:'none',shadowBlur:0,shadowOffsetX:0,shadowOffsetY:0,lineWidth:1,
   setTransform(value){scale=value;},beginPath(){},rect(){},clip(){},
   get fillStyle(){return fill;},set fillStyle(value){fill=value;},
   get strokeStyle(){return stroke;},set strokeStyle(value){stroke=value;},
   get font(){return font;},set font(value){font=value;},
   save(){stack.push([fill,stroke,font,this.globalAlpha,this.lineWidth]);},
   restore(){[fill,stroke,font,this.globalAlpha,this.lineWidth]=stack.pop();},
   clearRect(...bounds){clears.push(bounds);rect(...bounds,0);},
   fillRect(x,y,w,h){rect(x*scale,y*scale,w*scale,h*scale,color(fill));},
   fillText(text,x,y){glyphs++;rect((x+1)*scale,(y+1)*scale,scale,scale,color(fill)^text.charCodeAt(0));
    if(text==='界')rect((x+14)*scale,(y+1)*scale,scale,scale,color(fill));},
   strokeRect(x,y,w,h){const left=x-.5,top=y-.5,width=w+1,height=h+1;
    for(const bounds of [[left,top,width,1],[left,top+height-1,width,1],[left,top,1,height],[left+width-1,top,1,height]])
     rect(bounds[0]*scale,bounds[1]*scale,bounds[2]*scale,bounds[3]*scale,color(stroke));},
   drawImage(source,sx,sy,sw,sh,dx,dy,dw,dh){
    assert.equal(source,surface);assert.equal(sx,0);assert.equal(dx,0);assert.equal(sw,dw);assert.equal(sh,dh);
    copies++;pixels.copyWithin(dy*surface.width,sy*surface.width,(sy+sh)*surface.width);
   }};
  const surface={style:{},getContext:()=>g};
  return {surface,g,pixels:()=>pixels,glyphs:()=>glyphs,copies:()=>copies,clears,
   reset(){glyphs=copies=0;clears.length=0;}};
 }
 for(const shape of ['block','beam','underline'])for(const direction of ['up','down']){
  const [base,next]=frames(shape,direction),shared=canvas(),owned=canvas();
  paint(shared.surface,base,1);paint(owned.surface,base,1,undefined,options);
  shared.reset();owned.reset();paint(shared.surface,next,1);paint(owned.surface,next,1,undefined,options);
  assert.equal(shared.glyphs(),16);assert.equal(owned.glyphs(),9);
  assert.equal(owned.copies(),1);assert.deepEqual(owned.pixels(),shared.pixels(),shape+' '+direction);
  assert.ok(owned.clears.some(bounds=>bounds[0]===24&&bounds[2]===12));
 }
 for(const column of [1,2]){
  const [base,next]=frames('block','up',column),shared=canvas(),owned=canvas();
  paint(shared.surface,base,1);paint(owned.surface,base,1,undefined,options);
  shared.reset();owned.reset();paint(shared.surface,next,1);paint(owned.surface,next,1,undefined,options);
  assert.equal(owned.glyphs(),9);assert.deepEqual(owned.pixels(),shared.pixels());
  assert.ok(owned.clears.some(bounds=>JSON.stringify(bounds)===JSON.stringify([12,48,24,24])));
 }
 for(const cursorChange of [{cursor_color:'#11cc55'},{cursor_visible:false}]){
  const [before,after]=frames('block','up',undefined,cursorChange),shared=canvas(),owned=canvas();
  paint(shared.surface,before,1);paint(owned.surface,before,1,undefined,options);
  shared.reset();owned.reset();paint(shared.surface,after,1);paint(owned.surface,after,1,undefined,options);
  assert.equal(owned.glyphs(),9);assert.deepEqual(owned.pixels(),shared.pixels());
 }
 const [base,next]=frames();
 for(const [label,before,after,scale,opts] of [
  ['unowned',()=>{},()=>{},1,undefined],['fractional',()=>{},()=>{},1.25,options],
  ['old wide stroke',g=>{g.lineWidth=3;},g=>{g.lineWidth=1;},1,options],
  ['old shadow',g=>{g.shadowBlur=2;},g=>{g.shadowBlur=0;},1,options],
  ['current alpha',()=>{},g=>{g.globalAlpha=.75;},1,options],
  ['current shadow',()=>{},g=>{g.shadowBlur=2;},1,options],
  ['current filter',()=>{},g=>{g.filter='blur(1px)';},1,options],
 ]){
  const current=canvas();before(current.g);paint(current.surface,base,scale,undefined,opts);
  current.reset();after(current.g);paint(current.surface,next,scale,undefined,opts);
  assert.equal(current.glyphs(),scale===1?16:32,label+' keeps full-row cursor repair');
 }
 const [overlapBase,overlapNext]=frames('block','up',undefined,{cursor_row:2});
 const overlap=canvas();paint(overlap.surface,overlapBase,1,undefined,options);overlap.reset();
 paint(overlap.surface,overlapNext,1,undefined,options);
 assert.equal(overlap.glyphs(),16,'a current cursor in the copied row keeps full-row repair');
 const cleared=canvas();paint(cleared.surface,base,1,undefined,options);
 clearPaint(cleared.surface);cleared.reset();paint(cleared.surface,next,1,undefined,options);
 assert.equal(cleared.glyphs(),32);assert.equal(cleared.copies(),0);
 const failed=canvas();paint(failed.surface,base,1,undefined,options);
 const draw=failed.g.drawImage;failed.g.drawImage=()=>{throw Error('fixture copy failure');};
 assert.throws(()=>paint(failed.surface,next,1,undefined,options),/fixture copy failure/);
 failed.g.drawImage=draw;failed.reset();paint(failed.surface,next,1,undefined,options);
 assert.equal(failed.glyphs(),32);assert.equal(failed.copies(),0,'failed copy cannot leave a usable cursor/base marker');
});


test('string Channel frames use safe upper bounds and retain exact large UTF8 and image scans',()=>{
 function counted(run){
  const search=String.prototype.search;let scanned=0;
  String.prototype.search=function(...args){scanned+=String(this).length;return search.apply(this,args);};
  try{return {frame:run(),scanned};}finally{String.prototype.search=search;}
 }
 for(const [raw,expected]of [[snapshot,owner],[imageSnapshot,imageOwner]]){
  const encoded=JSON.stringify(raw),result=counted(()=>acceptChannelFrame(null,encoded,expected));
  assert.ok(encoded.length*3<=8*1024*1024);
  assert.equal(result.scanned,0,'small Unicode/image strings need no exact wire scan');
  assert.deepEqual(result.frame,acceptChannelPayload(null,{frame:raw,frame_bytes:Buffer.byteLength(encoded)},expected));
 }
 const multibyte=JSON.stringify({...snapshot,padding:'é'.repeat(2_800_000)});
 assert.ok(multibyte.length*3>8*1024*1024);assert.ok(Buffer.byteLength(multibyte)<8*1024*1024);
 const exact=counted(()=>acceptChannelFrame(null,multibyte,owner));
 assert.equal(exact.scanned,multibyte.length);assert.deepEqual(exact.frame,accept(null,snapshot));
 const over=JSON.stringify({...snapshot,padding:'é'.repeat(4_194_304)});
 assert.ok(over.length<8*1024*1024);assert.ok(Buffer.byteLength(over)>8*1024*1024);
 const refused=counted(()=>assert.throws(()=>acceptChannelFrame(null,over,owner),/frame byte limit/));
 assert.ok(refused.scanned>0,'multibyte overflow cannot be accepted from its unit count');
 const largeImage={...image,width:512,height:1024,rgba:'A'.repeat(2796203)+'='};
 const imageFrame={...imageSnapshot,images:[largeImage]},encodedImage=JSON.stringify(imageFrame);
 assert.ok(encodedImage.length*3>8*1024*1024);
 const raster=counted(()=>acceptChannelFrame(null,encodedImage,imageOwner));
 assert.equal(raster.scanned,encodedImage.length,'large image JSON retains exact scanning');
 assert.equal(raster.frame.images[imageId].bytes,2*1024*1024);
 const history=counted(()=>acceptHistoryProjection(JSON.stringify(archive),archiveOwner));
 assert.ok(history.scanned>0,'history admission keeps its existing scanner');
});

test('long uniform dense ASCII rows reuse exact frozen glyphs after every cell is validated', () => {
  const cols=120;
  const text='abcdef'.repeat(20);
  const bytes=Buffer.concat(Array.from({length:cols},()=>Buffer.from([1,2,3,4,5,6,0,1,1])));
  const row={wrapped:false,columns:cols,cell_bytes:bytes.toString('base64'),text};
  const metadata={kind:'snapshot',stamp:{...stamp,version:SSH_DENSE_FRAME_VERSION,cursor_row:0},
    cols,rows:[row],hyperlinks:[]};
  const cells=accept(null,metadata).rows[0];
  assert.equal(new Set(cells).size,6);
  assert.equal(cells[0],cells[6]);
  assert.ok(cells.every(Object.isFrozen));
  for(let column=0;column<cols;column++)assert.deepEqual(cells[column],{
    text:text[column],width:1,style:0,foreground:0x010203,background:0x040506,
    underline:undefined,underline_color:undefined,hyperlink_id:undefined,
  });
  const other=accept(null,metadata).rows[0];
  assert.notEqual(cells[0],other[0],'cache never crosses rows or admissions');
  const edit=changed=>accept(null,{...metadata,rows:[{...row,...changed}]}).rows[0];
  const interior=Buffer.from(bytes);interior[60*9+3]=7;
  const mixed=edit({cell_bytes:interior.toString('base64')});
  assert.notEqual(mixed[0],mixed[6],'interior paint change uses the complete generic path');
  assert.equal(mixed[60].background,0x070506);
  assert.notEqual(mixed[66],mixed[72],'interior paint change uses the generic path');
  const endpoint=Buffer.from(bytes);endpoint[119*9+6]=1;
  assert.equal(new Set(edit({cell_bytes:endpoint.toString('base64')})).size,cols);
  const attributed=edit({attributes:[{column:10,underline:'curly'}]});
  assert.equal(new Set(attributed).size,cols);
  assert.equal(attributed[10].underline,'curly');
  assert.equal(new Set(edit({text:'é'.repeat(cols)})).size,cols);
  const shortBytes=bytes.subarray(0,32*9);
  const short=accept(null,{...metadata,cols:32,rows:[{...row,columns:32,text:text.slice(0,32),cell_bytes:shortBytes.toString('base64')}]}).rows[0];
  assert.equal(new Set(short).size,32);
  const invalid=Buffer.from(bytes);invalid[6*9+7]=0;
  assert.throws(()=>edit({cell_bytes:invalid.toString('base64')}),/wide span/);
  assert.throws(()=>edit({text:text.slice(0,6)+'\u0001'+text.slice(7)}),/dense Channel text/);
});


test('cursor-only dense deltas skip identical row gaps while preserving wide boundaries and pixels',()=>{
 function canvas(){
  let pixels=new Uint32Array(),scale=1,fill='',stroke='',font='10px sans-serif',glyphs=0,copies=0;
  const clears=[],stack=[];
  const ensure=()=>{if(pixels.length!==surface.width*surface.height)pixels=new Uint32Array(surface.width*surface.height);};
  const rect=(x,y,width,height,color)=>{
   ensure();for(let row=Math.max(0,Math.floor(y));row<Math.min(surface.height,Math.ceil(y+height));row++)
    for(let column=Math.max(0,Math.floor(x));column<Math.min(surface.width,Math.ceil(x+width));column++)pixels[row*surface.width+column]=color;
  };
  const color=text=>(0xff000000|parseInt(text.slice(1),16))>>>0;
  const g={globalAlpha:1,globalCompositeOperation:'source-over',filter:'none',shadowBlur:0,shadowOffsetX:0,shadowOffsetY:0,lineWidth:1,
   setTransform(value){scale=value;},beginPath(){},rect(){},clip(){},
   get fillStyle(){return fill;},set fillStyle(value){fill=value;},
   get strokeStyle(){return stroke;},set strokeStyle(value){stroke=value;},
   get font(){return font;},set font(value){font=value;},
   save(){stack.push([fill,stroke,font,this.globalAlpha,this.lineWidth]);},
   restore(){[fill,stroke,font,this.globalAlpha,this.lineWidth]=stack.pop();},
   clearRect(...bounds){clears.push(bounds);rect(...bounds,0);},
   fillRect(x,y,w,h){rect(x*scale,y*scale,w*scale,h*scale,color(fill));},
   fillText(text,x,y){glyphs++;rect((x+1)*scale,(y+1)*scale,scale,scale,color(fill)^text.charCodeAt(0));
    if(text==='界')rect((x+14)*scale,(y+1)*scale,scale,scale,color(fill));},
   strokeRect(x,y,w,h){const left=x-.5,top=y-.5,width=w+1,height=h+1;
    for(const bounds of [[left,top,width,1],[left,top+height-1,width,1],[left,top,1,height],[left+width-1,top,1,height]])
     rect(bounds[0]*scale,bounds[1]*scale,bounds[2]*scale,bounds[3]*scale,color(stroke));},
   drawImage(source,sx,sy,sw,sh,dx,dy,dw,dh){
    assert.equal(source,surface);assert.equal(sx,0);assert.equal(dx,0);assert.equal(sw,dw);assert.equal(sh,dh);
    copies++;pixels.copyWithin(dy*surface.width,sy*surface.width,(sy+sh)*surface.width);
   }};
  const surface={style:{},getContext:()=>g};
  return {surface,g,pixels:()=>pixels,glyphs:()=>glyphs,copies:()=>copies,clears,
   reset(){glyphs=copies=0;clears.length=0;}};
 }

 const columns=120;
 function initial(shape='block',column=0,wide,image=false){
  const bytes=Buffer.concat(Array.from({length:columns*2},()=>Buffer.from([255,255,255,17,34,51,0,1,1])));
  const glyphs=Array.from({length:2},()=>Array(columns).fill('A'));
  if(wide!==undefined){bytes[wide*9+7]=2;bytes[(wide+1)*9+7]=0;glyphs[0][wide]='界';glyphs[0][wide+1]=' ';}
  const metadata={kind:'snapshot',stamp:{...stamp,version:SSH_DENSE_FRAME_VERSION,revision:'1',
    cursor_row:0,cursor_col:column,cursor_visible:true,cursor_shape:shape},cols:columns,
    rows:glyphs.map((text,index)=>({wrapped:false,columns,cell_bytes:null,text:text.join(''),
      ...(image&&index===0?{image_slices:[{id:'1',column:0,slice:0}]}:{})})),hyperlinks:[],
    ...(image?{images:[{id:'1',width:1,height:1,columns,rows:1,rgba:'/wAA/w=='}]}:{})};
  const event=decodeLocalChannelEvent(binaryChannelEvent({kind:'update',frame:metadata,frame_bytes:Buffer.byteLength(JSON.stringify(metadata)),cell_bytes:bytes.length},bytes));
  return acceptChannelPayload(null,event,owner);
 }
 function move(base,change){
  return accept(base,{kind:'delta',stamp:{...stamp,version:SSH_DENSE_FRAME_VERSION,
    revision:String(BigInt(base.revision)+1n),cursor_row:base.cursor_row,cursor_col:base.cursor_col,
    cursor_shape:base.cursor_shape,cursor_visible:base.cursor_visible,...change},base_revision:base.revision,rows:[],hyperlinks:[]});
 }
 for(const shape of ['block','beam','underline'])for(const [oldColumn,newColumn,wide]of [[0,119,undefined],[119,0,undefined],[0,119,118],[119,0,118],[0,61,60],[0,2,undefined]]){
  const base=initial(shape,oldColumn,wide),next=move(base,{cursor_col:newColumn}),current=canvas(),oracle=canvas();
  paint(current.surface,base,1);current.reset();
  const original=DenseChannelRow.prototype.cell;let reads=0;
  DenseChannelRow.prototype.cell=function(...args){reads++;return original.apply(this,args);};
  try{paint(current.surface,next,1);}finally{DenseChannelRow.prototype.cell=original;}
  if(wide===undefined&&Math.abs(oldColumn-newColumn)>=5)
   assert.ok(reads<=8,`ordinary far-gap reads ${reads}, ${oldColumn}→${newColumn}`);
  else if(wide!==undefined)assert.ok(reads>14,'wide cursor cells retain the general scan');
  paint(oracle.surface,next,1);assert.deepEqual(current.pixels(),oracle.pixels(),shape+' wide='+wide);
 }
 const base=initial();
 for(const change of [{cursor_row:1,cursor_col:119},{cursor_visible:false},{cursor_shape:'underline'},{}]){
  const next=move(base,change),current=canvas(),oracle=canvas();paint(current.surface,base,1);current.reset();
  paint(current.surface,next,1);paint(oracle.surface,next,1);assert.deepEqual(current.pixels(),oracle.pixels());
  if(!Object.keys(change).length)assert.equal(current.clears.length,0,'no change emits no canvas mutations');
 }
 const imageBase=initial('beam',0,undefined,true),imageNext=move(imageBase,{cursor_col:119}),current=canvas();
 const texture={getContext:()=>({createImageData:(width,height)=>({data:new Uint8ClampedArray(width*height*4)}),putImageData(){}})};
 current.surface.ownerDocument={createElement:()=>texture};let images=0;
 current.g.drawImage=()=>{images++;};
 paint(current.surface,imageBase,1);images=0;paint(current.surface,imageNext,1);
 assert.equal(images,2,'cursor damage preserves both clipped image redraws');

});

function sparseFrames(cols = 120, wide = []) {
  const unit = Uint8Array.of(255,255,255,17,34,51,0,1,1);
  const baseStamp = {...stamp,version:SSH_DENSE_FRAME_VERSION,cursor_row:1,cursor_col:57,cursor_visible:true};
  const rows = Array.from({length:7},(_,y)=>{
    const bytes = Buffer.concat(Array(cols).fill(unit)), glyphs = Array(cols).fill('A');
    for (const [row,x] of wide) if (y===row) {
      bytes[9*x+7]=2; bytes[9*(x+1)+7]=0;
      glyphs[x]='界'; glyphs[x+1]=' ';
    }
    return {wrapped:false,columns:cols,cell_bytes:bytes.toString('base64'),text:glyphs.join('')};
  });
  const base = accept(null,{kind:'snapshot',stamp:baseStamp,cols,rows});
  function edit(previous, index, column, cursor_col = previous.cursor_col) {
    const frame = {kind:'delta',stamp:{...baseStamp,revision:String(BigInt(previous.revision)+1n),cursor_col},
      base_revision:previous.revision,rows:[{index,row:{wrapped:false,columns:cols,cell_bytes:null,
        text:'X',cell_span:[column,1]}}]};
    const packet = binaryChannelEvent({kind:'update',frame,frame_bytes:Buffer.byteLength(JSON.stringify(frame)),
      cell_bytes:unit.length},unit);
    return acceptChannelPayload(previous,decodeLocalChannelEvent(packet),owner);
  }
  return {base, edit};
}

function sparseSurface(base, scale, options, paper) {
  const clears = [], glyphs = [];
  const g = {globalAlpha:1,globalCompositeOperation:'source-over',lineWidth:1,
    setTransform(){},save(){},restore(){},beginPath(){},rect(){},clip(){},fillRect(){},
    clearRect(...area){clears.push(area);},fillText(text){glyphs.push(text);}};
  const canvas = {style:{},getContext:()=>g};
  if (paper !== undefined) setTerminalPaper(canvas,paper);
  paint(canvas,base,scale,undefined,options);
  clears.length = glyphs.length = 0;
  return {clears,glyphs,g,draw:next=>paint(canvas,next,scale,undefined,options)};
}

test('unaligned rows clear only through transparent gaps around the changed cells and cursor',()=>{
  const cols = 6, options = {ownedOpaqueContext:true,cursorLayerRevision:1};
  const ink = {...cell,text:'A'}, blank = Array(cols).fill(cell);
  const row = cells => packedRow({wrapped:false,cells});
  const text = row(Array(cols).fill(ink));
  const changed = row([{...ink,text:'界',style:3,width:2,underline:'double'},{...cell,width:0},ink,ink,ink,ink]);
  function draw(scale,{gap=blank,active=options,paper=0,cursor,selection}={}) {
    const proof = {...stamp,version:SSH_DENSE_FRAME_VERSION,cursor_visible:cursor!==undefined,cursor_row:cursor??3};
    const base = accept(null,{kind:'snapshot',stamp:proof,cols,rows:[text,text,row(gap),text,row(gap),text,text]});
    const next = accept(base,{kind:'delta',stamp:{...proof,revision:String(BigInt(base.revision)+1n)},
      base_revision:base.revision,rows:[{index:3,row:changed}]});
    const select = frame => selection ? Object.freeze({...frame,selection}) : frame;
    const grid = sparseSurface(select(base),scale,active,paper);
    grid.draw(select(next));
    return grid;
  }
  for (const scale of [1.1,1.15,1.2].map(Math.fround)) {
    const w = Math.floor(cols*12*scale), h = 24*scale;
    const top = Math.round(2.5*h), end = Math.round(4.5*h);
    const grid = draw(scale);
    assert.deepEqual(grid.clears,[[0,top,w,end-top]]);
    assert.equal(grid.glyphs.join(''),'界AAAA');
    assert.deepEqual(draw(scale,{cursor:2}).clears,[[0,0,w,end]],'a stationary cursor occupies the upper gap');
    for (const outside of [
      {gap:[...blank.slice(1),{...cell,background:'#ffee00'}]},
      {gap:[...blank.slice(1),{...cell,underline:'double'}]},
      {gap:[...blank.slice(2),{...ink,text:'界',width:2},{...cell,width:0}]},
      {paper:0x112233}, {active:{ownedOpaqueContext:true}}, {selection:[{row:1,first:0,last:3}]},
    ]) assert.deepEqual(draw(scale,outside).clears,[[0,0,w,Math.floor(7*h)]]);
  }
});

test('isolated packed replacements preserve unchanged fractional bands and align short edits',()=>{
  const {base} = sparseFrames(120,[[0,53],[2,55],[3,63]]);
  const replace = (previous,cells,cursor_col=57) => accept(previous,{
    kind:'delta',stamp:{...stamp,version:SSH_DENSE_FRAME_VERSION,cursor_col,cursor_visible:true,
      revision:String(BigInt(previous.revision)+1n)},base_revision:previous.revision,
    rows:[{index:1,row:packedRow({wrapped:false,cells})}],
  });
  const original = Array.from({length:120},()=>({...cell,text:'A',background:'#112233'}));
  const progress = original.map((c,x)=>x>=57&&x<64?{...c,text:'9'}:c);
  try {
    configureTerminalFont(null,{font_family:'monospace',font_size:14});
    const grid = sparseSurface(base,1.25,{ownedOpaqueContext:true});
    const same = replace(base,original);
    grid.draw(same);
    assert.deepEqual(grid.clears,[],'equivalent dense and packed cells need no work');
    const next = replace(same,progress,118);
    grid.draw(next);
    // Neighboring wide glyphs expand both edges. The distant cursor stays separate.
    assert.deepEqual(grid.clears.splice(0),[[650,0,175,95],[1475,0,25,95]]);
    assert.equal(grid.glyphs.filter(c=>c==='9').length,7);
    assert.equal(grid.glyphs.filter(c=>c==='界').length,3);
    grid.draw(replace(next,progress.map((c,x)=>x===7?{...c,foreground:'#ffaa00'}:c),118));
    assert.deepEqual(grid.clears,[[75,0,25,95]],'style-only changes still paint');
  } finally {
    configureTerminalFont(null,{font_family:'monospace',font_size:18});
  }
});

test('bulk packed replacements skip scanning the old rows at fractional scale',()=>{
  const {base} = sparseFrames();
  const row = packedRow({wrapped:false,cells:Array(base.cols).fill({...cell,text:'B'})});
  const next = accept(base,{kind:'snapshot',stamp:{...stamp,version:SSH_DENSE_FRAME_VERSION,
    revision:String(BigInt(base.revision)+1n)},cols:base.cols,rows:Array(base.rows.length).fill(row)});
  const grid = sparseSurface(base,1.125,{ownedOpaqueContext:true});
  const read = DenseChannelRow.prototype.cell;
  let reads = 0;
  DenseChannelRow.prototype.cell = function(column){reads++;return read.call(this,column);};
  try { grid.draw(next); }
  finally { DenseChannelRow.prototype.cell = read; }
  assert.equal(reads,0);
  assert.equal(grid.glyphs.length,base.cols*base.rows.length);
});

test('fractional dense edits clear only pixel-aligned rectangles containing complete glyphs',()=>{
  const owned = {ownedOpaqueContext:true};
  const {base,edit} = sparseFrames();
  const next = edit(base,1,57,58);
  const horizontal = sparseSurface(base,1.125,owned);
  horizontal.draw(next);
  assert.deepEqual(horizontal.clears,[[756,27,54,27]]);
  assert.equal(horizontal.glyphs.join(''),'AXAA');
  try {
    configureTerminalFont(null,{font_family:'monospace',font_size:14});
    const grid = sparseSurface(base,1.25,owned);
    grid.draw(next);
    assert.deepEqual(grid.clears,[[700,0,50,95]]);
    assert.equal(grid.glyphs.join(''),'AAAAAXAAAAAAAAAA');
    // Row 2 forces the left edge from 56 to 54. Rechecking row 0 expands it again.
    const wide = sparseFrames(120,[[0,53],[2,55],[3,59]]);
    const expanded = sparseSurface(wide.base,1.25,owned);
    expanded.draw(wide.edit(wide.base,1,57,58));
    assert.deepEqual(expanded.clears,[[650,0,125,95]]);
    assert.equal(expanded.glyphs.filter(c=>c==='界').length,3);
    const odd = sparseFrames(119), edge = sparseSurface(odd.base,1.25,owned);
    edge.draw(odd.edit(odd.base,6,118));
    assert.deepEqual(edge.clears,[[1475,95,12,71]]);
    assert.equal(edge.glyphs.join(''),'AAX');
    const skipped = sparseSurface(base,1.25,owned);
    skipped.draw(edit(next,1,5));
    assert.deepEqual(skipped.clears,[[0,0,1500,95]]);
    assert.equal(skipped.glyphs.filter(c=>c==='X').length,2);
    const shadow = sparseSurface(base,1.25,owned);
    shadow.g.shadowBlur = 1;
    shadow.draw(next);
    assert.deepEqual(shadow.clears,[[0,0,1500,166]]);
  } finally {
    configureTerminalFont(null,{font_family:'monospace',font_size:18});
  }
});

test('fractional damage leaves distant gaps untouched and joins wide glyphs only once',()=>{
  const owned = {ownedOpaqueContext:true};
  const {base,edit} = sparseFrames();
  const next = edit(base,1,0,119);
  const horizontal = sparseSurface(base,1.125,owned);
  horizontal.draw(next);
  assert.deepEqual(horizontal.clears,[[0,27,27,27],[756,27,27,27],[1593,27,27,27]]);
  assert.equal(horizontal.glyphs.join(''),'XAAAAA');
  try {
    configureTerminalFont(null,{font_family:'monospace',font_size:14});
    const grid = sparseSurface(base,1.25,owned);
    grid.draw(next);
    assert.deepEqual(grid.clears,[[0,0,25,95],[700,0,25,95],[1475,0,25,95]]);
    assert.equal(grid.glyphs.length,24);
    // Distinct rows retain their own exact bases. Each rectangle in the
    // bottom band has only three rows and is clipped to the backing height.
    const bottom = sparseSurface(base,1.25,owned);
    bottom.draw(edit(edit(base,4,119),6,0));
    assert.deepEqual(bottom.clears,[[0,95,25,71],[1475,95,25,71]]);
    assert.equal(bottom.glyphs.length,12);
    assert.equal(bottom.glyphs.filter(c=>c==='X').length,2);
    // The right cursor's aligned edge at 62 cuts a neighbor's wide glyph.
    // Once widened, the remaining two-cell gap merges into the first span.
    const wide = sparseFrames(120,[[0,61]]);
    const joined = sparseSurface(wide.base,1.25,owned);
    joined.draw(wide.edit(wide.base,1,57,63));
    assert.deepEqual(joined.clears,[[700,0,100,95]]);
    assert.equal(joined.glyphs.length,31);
    assert.equal(joined.glyphs.filter(c=>c==='界').length,1);
  } finally {
    configureTerminalFont(null,{font_family:'monospace',font_size:18});
  }
});

test('an exact dense span and distant cursors do not scan the unchanged gaps',()=>{
  const {base,edit} = sparseFrames(256);
  const next = edit(base,1,3,255);
  const grid = sparseSurface(base,1);
  const read = DenseChannelRow.prototype.cell;
  let reads = 0;
  DenseChannelRow.prototype.cell = function(column) { reads++; return read.call(this,column); };
  try { grid.draw(next); } finally { DenseChannelRow.prototype.cell = read; }
  assert.ok(reads <= 20,`unexpected cell reads: ${reads}`);
  assert.deepEqual(grid.clears,[[36,24,12,24],[684,24,12,24],[3060,24,12,24]]);
  assert.equal(grid.glyphs.join(''),'XAA');
});

test('link-free dense spans preserve retained hyperlink order without rescanning untouched cells',()=>{
 const cols=120,bytes=Buffer.concat(Array.from({length:cols},()=>Buffer.from([255,255,255,17,34,51,0,1,1])));
 const links=[{id:18,target:'https://example.test/second'},{id:17,target:'https://example.test/first'}];
 const row={wrapped:false,columns:cols,cell_bytes:null,text:'A'.repeat(cols),
  attributes:[{column:100,hyperlink_id:18},{column:3,hyperlink_id:17}]};
 const metadata={kind:'snapshot',stamp:{...stamp,version:SSH_DENSE_FRAME_VERSION,revision:'1',cursor_row:0},cols,rows:[row],hyperlinks:links};
 const fullEvent=decodeLocalChannelEvent(binaryChannelEvent({kind:'update',frame:metadata,
  frame_bytes:Buffer.byteLength(JSON.stringify(metadata)),cell_bytes:bytes.length},bytes));
 const base=acceptChannelPayload(null,fullEvent,owner);
 function edit(first,text,attributes=[],hyperlinks=links){
  const raw=Buffer.concat(Array.from({length:text.length},()=>Buffer.from([255,255,255,17,34,51,0,1,1])));
  const delta={kind:'delta',stamp:{...metadata.stamp,revision:'2'},base_revision:'1',rows:[{index:0,row:{
   wrapped:false,columns:cols,cell_bytes:null,text,cell_span:[first,text.length],attributes}}],hyperlinks};
  const event=decodeLocalChannelEvent(binaryChannelEvent({kind:'update',frame:delta,
   frame_bytes:Buffer.byteLength(JSON.stringify(delta)),cell_bytes:raw.length},raw));
  const iterate=Array.prototype[Symbol.iterator];let scanned=0;
  Array.prototype[Symbol.iterator]=function*(){
   const cells=this.length===cols&&typeof this[0]?.text==='string'&&Number.isInteger(this[0]?.width);
   for(const item of iterate.call(this)){if(cells)scanned++;yield item;}
  };
  try{return {next:acceptChannelPayload(base,event,owner),scanned};}
  finally{Array.prototype[Symbol.iterator]=iterate;}
 }
 const {next,scanned}=edit(60,'WXYZ');
 assert.equal(scanned,0,'only the changed span and retained IDs need inspection');
 const before=admittedRows(base.rows)[0],after=admittedRows(next.rows)[0];
 assert.deepEqual(after.links,[17,18]);assert.deepEqual(next.hyperlinks,base.hyperlinks);
 assert.equal(after.textBytes,before.textBytes);
 for(let column=0;column<cols;column++){
  assert.equal(after.cell(column).text,column>=60&&column<64?'WXYZ'[column-60]:'A');
  if(column<60||column>=64)assert.equal(after.cell(column),before.cell(column));
 }
 assert.throws(()=>edit(60,'WXYZ',[],links.slice(0,1)),/unresolved dense Channel hyperlink/);
 assert.throws(()=>edit(60,'WXYZ',[],[...links,{id:19,target:'https://example.test/unused'}]),/unreferenced Channel hyperlinks/);
 const removed=edit(3,'X',[],links.filter(link=>link.id===18));
 assert.equal(removed.scanned,cols);assert.deepEqual(admittedRows(removed.next.rows)[0].links,[18]);
 const inserted=edit(60,'WXYZ',[{column:60,hyperlink_id:19}],
  [...links,{id:19,target:'https://example.test/new'}]);
 assert.equal(inserted.scanned,cols);assert.deepEqual(admittedRows(inserted.next.rows)[0].links,[17,19,18]);
 const changed=edit(3,'X',[{column:3,hyperlink_id:19}],
  [links[0],{id:19,target:'https://example.test/replacement'}]);
 assert.equal(changed.scanned,cols);assert.deepEqual(admittedRows(changed.next.rows)[0].links,[19,18]);
});

test('empty v9 deltas retain frozen row views while validating all metadata and resources',()=>{
 const cols=120,height=40,bytes=Buffer.concat(Array.from({length:cols*height},(_,i)=>Buffer.from([i%256,(i*17)%256,(i*23)%256,17,34,51,0,1,1])));
 const links=[{id:17,target:'https://example.test/retained'}];
 const image={id:'1',width:1,height:1,columns:1,rows:1,rgba:'/wAA/w=='};
 const metadata={kind:'snapshot',stamp:{...stamp,version:SSH_DENSE_FRAME_VERSION,revision:'1',layout:'1',cursor_row:0},cols,
  rows:Array.from({length:height},(_,index)=>({wrapped:false,columns:cols,cell_bytes:null,text:'A'.repeat(cols),
   ...(index===0?{attributes:[{column:0,hyperlink_id:17}],image_slices:[{id:'1',column:5,slice:0}]}:{})})),hyperlinks:links,images:[image]};
 const event=decodeLocalChannelEvent(binaryChannelEvent({kind:'update',frame:metadata,
  frame_bytes:Buffer.byteLength(JSON.stringify(metadata)),cell_bytes:bytes.length},bytes));
 const base=acceptChannelPayload(null,event,owner);
 const delta={kind:'delta',stamp:{...metadata.stamp,revision:'2',cursor_col:119,cursor_visible:true},base_revision:'1',rows:[]};
 const view=Object.defineProperty,slice=Array.prototype.slice;let getters=0,copies=0;
 Object.defineProperty=function(target,key,descriptor){if(Array.isArray(target)&&descriptor.get)getters++;return view(target,key,descriptor);};
 Array.prototype.slice=function(...args){if(this.length===height)copies++;return slice.apply(this,args);};
 let next;
 try{next=accept(base,delta);}finally{Object.defineProperty=view;Array.prototype.slice=slice;}
 assert.equal(getters,0);assert.equal(copies,0);
 assert.equal(next.rows,base.rows);assert.equal(admittedRows(next.rows),admittedRows(base.rows));
 assert.ok(Object.isFrozen(next.rows));assert.ok(Object.isFrozen(admittedRows(next.rows)));
 assert.equal(next.cursor_col,119);assert.equal(next.cursor_visible,true);
 assert.equal(next.hyperlinks,base.hyperlinks);assert.equal(next.images,base.images);
 const explicit=accept(next,{...delta,stamp:{...delta.stamp,revision:'3'},base_revision:'2',hyperlinks:[],images:[]});
 assert.equal(explicit.rows,base.rows);assert.equal(explicit.hyperlinks,base.hyperlinks);assert.equal(explicit.images,base.images);
 // A frozen caller copy is not evidence that its resource tables match the rows.
 const foreign=Object.freeze({...base,hyperlinks:Object.freeze({...base.hyperlinks,18:'https://unused.test'}),
  images:Object.freeze({...base.images,2:image})});
 const checked=accept(foreign,delta);
 assert.deepEqual(checked.hyperlinks,base.hyperlinks);assert.deepEqual(checked.images,base.images);
 for(const changes of [
  {base_revision:'0'},{stamp:{...delta.stamp,layout:'2'}},{stamp:{...delta.stamp,screen:'alternate'}},
  {stamp:{...delta.stamp,cursor_col:120}},{hyperlinks:links},
  {images:[image]},{images:[{...image,id:'2'}]},
 ])assert.throws(()=>accept(base,{...delta,...changes}));
 const moved=accept(base,{...delta,moves:[{from:1,to:2,count:1}]});
 assert.notEqual(moved.rows,base.rows,'real row moves retain the ordinary view admission');
 const row={wrapped:false,columns:cols,cell_bytes:bytes.subarray(0,cols*9).toString('base64'),text:'B'.repeat(cols)};
 const edited=accept(base,{...delta,rows:[{index:1,row}]});
 assert.notEqual(edited.rows,base.rows,'real row edits retain the ordinary view admission');
 const removed=accept(base,{...delta,rows:[{index:0,row}]});
 assert.equal(removed.images['1'],undefined);assert.equal(removed.hyperlinks[17],undefined);
 const packed=accept(null,{...metadata,images:[],hyperlinks:[],rows:[packedRow({wrapped:false,cells:Array(cols).fill(cell)})]});
 assert.equal(accept(packed,{...delta,stamp:{...delta.stamp,cursor_row:0,cursor_col:1}}).rows,packed.rows);
 const mutable={...base,rows:base.rows.slice()};
 assert.notEqual(accept(mutable,delta).rows,mutable.rows,'unfrozen caller row arrays keep the original copy');
 const legacy=accept(null,{...metadata,stamp:{...metadata.stamp,version:CHANNEL_RENDITION_VERSION},
  images:[],hyperlinks:[],rows:[packedRow({wrapped:false,cells:Array(cols).fill(cell)})]});
 assert.notEqual(accept(legacy,{...delta,stamp:{...delta.stamp,version:CHANNEL_RENDITION_VERSION,cursor_col:1}}).rows,legacy.rows);

});

test('plain single-underlined blank spans share opaque ink while all other cells retain fallback',()=>{
 function context(){
  const fills=[],stack=[];let saves=0,fill='',scale=1,pixels;
  const g={globalAlpha:1,globalCompositeOperation:'source-over',filter:'none',shadowBlur:0,shadowOffsetX:0,shadowOffsetY:0,
   setTransform(value){scale=value;},clearRect(x,y,w,h){if(!pixels||pixels.length!==canvas.width*canvas.height)pixels=new Uint32Array(canvas.width*canvas.height);for(let row=Math.floor(y);row<Math.ceil(y+h);row++)pixels.fill(0,row*canvas.width+Math.floor(x),row*canvas.width+Math.ceil(x+w));},beginPath(){},rect(){},clip(){},fillText(){},
   get fillStyle(){return fill;},set fillStyle(value){fill=value;},
   save(){saves++;stack.push([fill,this.globalAlpha]);},restore(){[fill,this.globalAlpha]=stack.pop();},
   fillRect(x,y,w,h){fills.push([fill,this.globalAlpha,x,y,w,h]);pixels??=new Uint32Array(canvas.width*canvas.height);
    const color=parseInt(fill.slice(1),16);for(let row=Math.floor(y*scale);row<Math.ceil((y+h)*scale);row++)for(let column=Math.floor(x*scale);column<Math.ceil((x+w)*scale);column++)pixels[row*canvas.width+column]=color;
   },moveTo(){},quadraticCurveTo(){},stroke(){}};
  const canvas={style:{},getContext:()=>g};
  return {canvas,g,fills,pixels:()=>pixels,saves:()=>saves,reset(){saves=0;fills.length=0;}};
 }
 function frames(change={},neighbor,fieldLength=16){
  const cols=40,rows=24;
  const make=foreground=>Array.from({length:rows},()=>({wrapped:false,cells:Array.from({length:cols},(_,column)=>({
   text:' ',width:1,style:0,foreground:column>=10&&column<10+fieldLength?foreground:'#ffffff',background:'#173859',...(column>=10&&column<10+fieldLength?{underline:'single',...change,...(column===18?neighbor:{})}:{}),
  }))}));
  const metadata={kind:'snapshot',stamp:{...stamp,version:SSH_DENSE_FRAME_VERSION,revision:'1',cursor_row:0,cursor_visible:false},cols,rows:make('#445566'),hyperlinks:change.hyperlink_id||neighbor?.hyperlink_id?[{id:17,target:'https://example.test/blank'}]:[]};
  const base=accept(null,metadata),after=make('#aabbcc');
  const next=accept(base,{kind:'delta',stamp:{...metadata.stamp,revision:'2'},base_revision:'1',rows:after.map((row,index)=>({index,row})),hyperlinks:metadata.hyperlinks});
  return [base,next];
 }
 const [base,next]=frames(),shared=context(),owned=context();
 paint(shared.canvas,base,1);paint(owned.canvas,base,1,undefined,{ownedOpaqueContext:true});shared.reset();owned.reset();
 paint(shared.canvas,next,1);paint(owned.canvas,next,1,undefined,{ownedOpaqueContext:true});
 assert.equal(shared.saves(),384);assert.equal(owned.saves(),24);
 assert.equal(shared.fills.filter(fill=>fill[5]===1).length,384);assert.equal(owned.fills.filter(fill=>fill[5]===1).length,24);
 assert.ok(owned.pixels().every((value,index)=>value===shared.pixels()[index]),'merged underline pixels equal original');
 for(const [change,scale,effect,options]of [
  [{style:16},1,{}, {ownedOpaqueContext:true}],
  [{style:1},1,{}, {ownedOpaqueContext:true}],
  [{style:2},1,{}, {ownedOpaqueContext:true}],
  [{style:8},1,{}, {ownedOpaqueContext:true}],
  [{style:128},1,{}, {ownedOpaqueContext:true}],
  [{hyperlink_id:17},1,{}, {ownedOpaqueContext:true}],
  [{text:'A'},1,{}, {ownedOpaqueContext:true}],
  [{text:' \u0301'},1,{}, {ownedOpaqueContext:true}],
  [{underline:'double'},1,{}, {ownedOpaqueContext:true}],
  [{underline:'curly'},1,{}, {ownedOpaqueContext:true}],
  [{underline:'dashed'},1,{}, {ownedOpaqueContext:true}],
  [{underline:'dotted'},1,{}, {ownedOpaqueContext:true}],
  [{},1.25,{}, {ownedOpaqueContext:true}],
  [{},1,{globalAlpha:.5}, {ownedOpaqueContext:true}],
  [{},1,{shadowBlur:2}, {ownedOpaqueContext:true}],
  [{},1,{filter:'blur(1px)'}, {ownedOpaqueContext:true}],
  [{},1,{},undefined],
 ]){
  const [before,after]=frames(change),a=context(),b=context();paint(a.canvas,before,scale);paint(b.canvas,before,scale,undefined,options);a.reset();b.reset();Object.assign(a.g,effect);Object.assign(b.g,effect);
  paint(a.canvas,after,scale);paint(b.canvas,after,scale,undefined,options);
  assert.equal(b.saves(),a.saves());assert.ok(b.pixels().every((value,index)=>value===a.pixels()[index]),'fallback pixels equal original');
 }
 for(const neighbor of [{foreground:'#778899'},{background:'#223344'},{underline_color:'#223344'},{style:1},{hyperlink_id:17}]){
  const [before,after]=frames({},neighbor),a=context(),b=context();paint(a.canvas,before,1);paint(b.canvas,before,1,undefined,{ownedOpaqueContext:true});a.reset();b.reset();
  paint(a.canvas,after,1);paint(b.canvas,after,1,undefined,{ownedOpaqueContext:true});
  assert.equal(b.saves(),a.saves(),'neighbor metadata keeps the original ink pass');
  assert.ok(b.pixels().every((value,index)=>value===a.pixels()[index]));
 }
 for(const color of ['#000000',0]){
  let [before,after]=frames({underline_color:'#000000'});
  if(color===0){const numeric=frame=>({...frame,rows:frame.rows.map(row=>row.map(cell=>cell.underline?{...cell,underline_color:0}:cell))});before=numeric(before);after=numeric(after);}
  const a=context(),b=context();paint(a.canvas,before,1);paint(b.canvas,before,1,undefined,{ownedOpaqueContext:true});a.reset();b.reset();paint(a.canvas,after,1);paint(b.canvas,after,1,undefined,{ownedOpaqueContext:true});
  assert.equal(b.saves(),24);assert.ok(b.pixels().every((value,index)=>value===a.pixels()[index]),'explicit black remains black');
 }
 const [shortBefore,shortAfter]=frames({},undefined,1),short=context();
 paint(short.canvas,shortBefore,1,undefined,{ownedOpaqueContext:true});short.reset();paint(short.canvas,shortAfter,1,undefined,{ownedOpaqueContext:true});assert.equal(short.saves(),24,'single cells keep the original path');
 const selection=Object.freeze([{row:0,first:0,last:1}]),selected=context();
 paint(selected.canvas,{...base,selection},1,undefined,{ownedOpaqueContext:true});selected.reset();paint(selected.canvas,{...next,selection},1,undefined,{ownedOpaqueContext:true});assert.equal(selected.saves(),384,'selection keeps the original ink pass');

});

test('owned fallback text rows reuse the prepared foreground and restore it through errors',()=>{
 function context(){
  let fill='',font='',pixels,sets=0,scale=1,throwText=false;const stack=[];
  const color=value=>Number.parseInt(value.slice(1),16);
  const rect=(x,y,w,h,value)=>{pixels??=new Uint32Array(canvas.width*canvas.height);for(let row=Math.floor(y);row<Math.ceil(y+h);row++)pixels.fill(value,row*canvas.width+Math.floor(x),row*canvas.width+Math.ceil(x+w));};
  const g={globalAlpha:1,globalCompositeOperation:'source-over',filter:'none',shadowBlur:0,shadowOffsetX:0,shadowOffsetY:0,
   setTransform(value){scale=value;},beginPath(){},rect(){},clip(){},
   get fillStyle(){return fill;},set fillStyle(value){sets++;fill=value;},
   get font(){return font;},set font(value){font=value;},
   save(){stack.push([fill,font,this.globalAlpha]);},restore(){[fill,font,this.globalAlpha]=stack.pop();},
   clearRect(x,y,w,h){rect(x,y,w,h,0);},fillRect(x,y,w,h){rect(x*scale,y*scale,w*scale,h*scale,color(fill));},
   fillText(text,x,y){if(throwText)throw Error('fixture ink error');rect((x+2)*scale,(y+2)*scale,scale,scale,color(fill)^text.codePointAt(0));},
  };
  const canvas={style:{},getContext:()=>g};
  return {canvas,g,stack,pixels:()=>pixels,sets:()=>sets,reset(){sets=0;},fail(value){throwText=value;}};
 }
 function frames(mixed=false){
  const cols=40,rows=24;
  const cells=text=>Array.from({length:rows},()=>({wrapped:false,cells:Array.from({length:cols},(_,column)=>{
   const cell={text:column>=10&&column<26?text[column-10]:' ',width:1,style:0,foreground:'#f0e0d0',background:'#173859'};
   if(mixed&&column===12)cell.foreground='#123456';
   if(mixed&&column===14)cell.style=1;
   if(mixed&&column===16){cell.text='e\u0301';cell.style=16;}
   if(mixed&&column===18){cell.underline='single';cell.underline_color='#00aa77';}
   if(mixed&&column===20)cell.style=2;
   if(mixed&&column===22){cell.text='界';cell.width=2;}
   if(mixed&&column===23){cell.text=' ';cell.width=0;}
   return cell;
  })}));
  const raw={kind:'snapshot',stamp:{...stamp,version:SSH_DENSE_FRAME_VERSION,revision:'1',cursor_row:0,cursor_visible:false},cols,rows:cells('abcdefghijklmnop')};
  const base=accept(null,raw),next=accept(base,{kind:'delta',stamp:{...raw.stamp,revision:'2'},base_revision:'1',rows:cells('ponmlkjihgfedcba').map((row,index)=>({index,row}))});
  return [base,next];
 }
 for(const mixed of [false,true]){
  const [before,after]=frames(mixed),a=context(),b=context();paint(a.canvas,before,1);paint(b.canvas,before,1,undefined,{ownedOpaqueContext:true});a.reset();b.reset();
  paint(a.canvas,after,1);paint(b.canvas,after,1,undefined,{ownedOpaqueContext:true});
  if(!mixed){assert.equal(a.sets(),385);assert.equal(b.sets(),49);}
  assert.ok(b.pixels().every((value,index)=>value===a.pixels()[index]),'prepared foreground retains mixed glyph/decor pixels');
  assert.equal(b.g.fillStyle,a.g.fillStyle);assert.equal(b.stack.length,0);
 }
 const [before,after]=frames();
 for(const [scale,effect,options]of [[1.25,{}, {ownedOpaqueContext:true}],[1,{globalAlpha:.5},{ownedOpaqueContext:true}],[1,{shadowBlur:2},{ownedOpaqueContext:true}],[1,{},undefined]]){
  const a=context(),b=context();paint(a.canvas,before,scale);paint(b.canvas,before,scale,undefined,options);a.reset();b.reset();Object.assign(a.g,effect);Object.assign(b.g,effect);
  paint(a.canvas,after,scale);paint(b.canvas,after,scale,undefined,options);assert.equal(b.sets(),a.sets());assert.ok(b.pixels().every((value,index)=>value===a.pixels()[index]));
 }
 const failed=context();paint(failed.canvas,before,1,undefined,{ownedOpaqueContext:true});failed.fail(true);
 assert.throws(()=>paint(failed.canvas,after,1,undefined,{ownedOpaqueContext:true}),/fixture ink error/);
 assert.equal(failed.g.fillStyle,'#173859');assert.equal(failed.stack.length,0);
 failed.fail(false);paint(failed.canvas,after,1,undefined,{ownedOpaqueContext:true});
 const fresh=context();paint(fresh.canvas,after,1,undefined,{ownedOpaqueContext:true});assert.ok(failed.pixels().every((value,index)=>value===fresh.pixels()[index]));
});

test('v9 complete wrap copy ends certify only blank suffixes without changing paint',()=>{
 const cols=6,version=SSH_DENSE_FRAME_VERSION;
 const blank={...cell,foreground:'#123456',background:'#654321',style:1|2|16};
 const rows=[{wrapped:true,cells:[{...cell,text:'A'},blank,blank,blank,blank,blank]},
  {wrapped:false,cells:Array(cols).fill({...cell,text:'Z'})}];
 const raw={...snapshot,stamp:{...stamp,version,cursor_row:0},cols,rows,hyperlinks:[],wrap_margins:[[0,'resized']],wrap_copy_ends:[[0,2]]};
 const first=accept(null,raw);
 assert.deepEqual(first.wrap_copy_ends,[2]);assert.ok(Object.isFrozen(first.wrap_copy_ends));
 assert.deepEqual(first.rows[0].map(c=>c.text),['A',' ',' ',' ',' ',' ']);assert.deepEqual(first.wrap_margins,['resized']);
 const delta={kind:'delta',stamp:{...raw.stamp,revision:String(BigInt(raw.stamp.revision)+1n)},base_revision:raw.stamp.revision,rows:[],hyperlinks:[],wrap_copy_ends:[[0,2]]};
 assert.equal(accept(first,delta).rows,first.rows);assert.deepEqual(accept(first,delta).wrap_copy_ends,[2]);
 assert.equal(accept(first,{...delta,wrap_copy_ends:undefined}).wrap_copy_ends,undefined);
 assert.deepEqual(accept(first,{...delta,wrap_copy_ends:[]}).wrap_copy_ends,[]);
 const allBlank=accept(null,{...raw,rows:[{wrapped:true,cells:Array(cols).fill(blank)},rows[1]],wrap_copy_ends:[[0,0]]});
 assert.deepEqual(allBlank.wrap_copy_ends,[0]);
 for(const wrap_copy_ends of [null,{},[[0,-1]],[[0,cols]],[[0,1.5]],[[0,2],[0,3]],[[1,0]],[[2,0]],[[0,2,3]]])
  assert.throws(()=>accept(null,{...raw,wrap_copy_ends}),/wrap copy/);
 for(const changed of [{text:'x'},{text:' \u0301'},{width:0},{style:8},{style:128},{underline:'single'},{hyperlink_id:17}]){
  const cells=rows[0].cells.map((c,i)=>i===3?{...c,...changed}:c);
  assert.throws(()=>accept(null,{...raw,rows:[{...rows[0],cells},rows[1]],hyperlinks:changed.hyperlink_id?[{id:17,target:'https://example.test/link'}]:[]}),/wrap copy|wide span/);
 }
 assert.throws(()=>accept(null,{...raw,stamp:{...raw.stamp,version:CHANNEL_RENDITION_VERSION},wrap_margins:undefined}),/wrap copy ends/);
 const image={id:'1',width:1,height:1,columns:2,rows:1,rgba:'/wAA/w=='};
 const overlap=accept(null,{...raw,images:[image],rows:[{...rows[0],image_slices:[{id:'1',column:3,slice:0}]},rows[1]]});
 assert.deepEqual(overlap.wrap_copy_ends,[],'raster overlap suppresses proof while retaining valid pixels');
 assert.equal(overlap.rows[0].imageSlices.length,1);assert.equal(overlap.images['1'].id,'1');
});

test('owned cursor-free row moves reuse exact composited image pixels in either direction',()=>{
 function surface(){
  let width=0,height=0,pixels=new Uint8ClampedArray(),scale=1,fill='#000000',clip=null,pending;const stack=[],stats={copy:0,image:0,glyph:0,clear:0};
  const rgba=value=>[...value.slice(1).match(/../g).map(x=>parseInt(x,16)),...(value.length===7?[255]:[])];
  const inside=(x,y)=>x>=0&&y>=0&&x<width&&y<height&&(!clip||(x>=clip[0]&&y>=clip[1]&&x<clip[0]+clip[2]&&y<clip[1]+clip[3]));
  function put(x,y,color,alpha=1){if(!inside(x,y))return;const at=(y*width+x)*4,a=color[3]/255*alpha,b=pixels[at+3]/255,out=a+b*(1-a);for(let c=0;c<3;c++)pixels[at+c]=out?Math.round((color[c]*a+pixels[at+c]*b*(1-a))/out):0;pixels[at+3]=Math.round(out*255);}
  function rect(x,y,w,h,color,alpha=1){for(let row=Math.floor(y);row<Math.ceil(y+h);row++)for(let col=Math.floor(x);col<Math.ceil(x+w);col++)put(col,row,color,alpha);}
  const g={globalAlpha:1,globalCompositeOperation:'source-over',lineWidth:1,filter:'none',shadowBlur:0,shadowOffsetX:0,shadowOffsetY:0,
   setTransform(value){scale=value;},get fillStyle(){return fill;},set fillStyle(value){fill=value;},
   save(){stack.push([fill,clip,this.globalAlpha]);},restore(){[fill,clip,this.globalAlpha]=stack.pop();},beginPath(){},rect(x,y,w,h){pending=[x*scale,y*scale,w*scale,h*scale];},
   clip(){if(!clip)clip=pending;else{const x=Math.max(clip[0],pending[0]),y=Math.max(clip[1],pending[1]);clip=[x,y,Math.max(0,Math.min(clip[0]+clip[2],pending[0]+pending[2])-x),Math.max(0,Math.min(clip[1]+clip[3],pending[1]+pending[3])-y)];}},
   clearRect(x,y,w,h){stats.clear++;for(let row=y;row<y+h;row++)for(let col=x;col<x+w;col++)if(inside(col,row))pixels.fill(0,(row*width+col)*4,(row*width+col+1)*4);},
   fillRect(x,y,w,h){rect(x*scale,y*scale,w*scale,h*scale,rgba(fill),this.globalAlpha);},
   fillText(text,x,y){stats.glyph++;rect((x+1)*scale,(y+1)*scale,scale,scale,rgba(fill),this.globalAlpha);if(text==='界')rect((x+14)*scale,(y+1)*scale,scale,scale,rgba(fill),this.globalAlpha);},
   drawImage(source,...bounds){
    const own=source===canvas;if(own)stats.copy++;else stats.image++;
    let sx=0,sy=0,sw=source.width,sh=source.height,dx,dy,dw,dh;
    if(bounds.length===8)[sx,sy,sw,sh,dx,dy,dw,dh]=bounds;else[dx,dy,dw,dh]=bounds;
    const data=own?pixels.slice():source.data;dx*=scale;dy*=scale;dw*=scale;dh*=scale;
    for(let y=Math.max(0,Math.floor(dy));y<Math.min(height,Math.ceil(dy+dh));y++)for(let x=Math.max(0,Math.floor(dx));x<Math.min(width,Math.ceil(dx+dw));x++){
     const u=Math.max(0,Math.min(source.width-1,Math.floor(sx+(x+.5-dx)*sw/dw))),v=Math.max(0,Math.min(source.height-1,Math.floor(sy+(y+.5-dy)*sh/dh)));
     put(x,y,data.subarray((v*source.width+u)*4,(v*source.width+u+1)*4),this.globalAlpha);
    }
   },strokeRect(){},
  };
  const document={createElement:()=>{const source={width:0,height:0,data:null,getContext:()=>({createImageData:(w,h)=>({data:new Uint8ClampedArray(w*h*4)}),putImageData(image){source.data=image.data.slice();}})};return source;}};
  const canvas={style:{},ownerDocument:document,getContext:()=>g,get width(){return width;},set width(value){width=value;pixels=new Uint8ClampedArray(width*height*4);clip=null;},get height(){return height;},set height(value){height=value;pixels=new Uint8ClampedArray(width*height*4);clip=null;}};
  return{canvas,g,stats,pixels:()=>pixels,reset(){for(const key in stats)stats[key]=0;}};
 }
 const owner={session:'retained-image',epoch:1},columns=8;
 const baseStamp={...stamp,version:SSH_DENSE_FRAME_VERSION,session:owner.session,epoch:'1',resource_generation:'1',revision:'1',layout:'1',cursor_row:5,cursor_col:0,cursor_visible:false};
 const rawPixels=Buffer.from(Array.from({length:10},(_,i)=>[i*23,240-i*17,40+i*9,i%3===0?0:i%2?128:255]).flat()).toString('base64');
 const resource={id:'1',width:2,height:5,columns:3,rows:3,rgba:rawPixels};
 const cell=text=>({text,width:1,style:0,foreground:'#abcdef',background:'#173859'});
 function frames(direction,overlap=false){
  const resources=[resource,...(overlap?[{...resource,id:'2',columns:2,rows:2}]:[])];
  const rows=Array.from({length:6},(_,y)=>packedRow({wrapped:false,cells:[cell(String.fromCharCode(65+y)),{...cell('界'),width:2},{...cell(' '),width:0},cell('e\u0301'),...Array(4).fill(cell('Q'))],
   ...(y>=2&&y<=4?{image_slices:[{id:'1',column:1,slice:y-2},...(overlap&&y<4?[{id:'2',column:2,slice:y-2}]:[])]}:{})}));
  const before=acceptChannelFrame(null,JSON.stringify({kind:'snapshot',stamp:baseStamp,cols:columns,rows,images:resources}),owner);
  const movement=direction==='up'?{from:1,to:0,count:5}:direction==='down'?{from:0,to:1,count:5}:direction==='topclip'?{from:3,to:0,count:3}:{from:0,to:3,count:3};
  const exposed=Array.from({length:6},(_,y)=>y).filter(y=>y<movement.to||y>=movement.to+movement.count);
  const after=acceptChannelFrame(before,JSON.stringify({kind:'delta',stamp:{...baseStamp,revision:'2'},base_revision:'1',moves:[movement],rows:exposed.map(index=>({index,row:packedRow({wrapped:false,cells:Array(8).fill(cell('Z'))})}))}),owner);
  return[before,after];
 }
 const options={ownedOpaqueContext:true,cursorLayer:true};
 for(const scale of [1,2])for(const direction of ['up','down','topclip','bottomclip'])for(const overlap of [false,true]){
  const [before,after]=frames(direction,overlap),fast=surface(),old=surface(),fresh=surface();
  paint(fast.canvas,before,scale,undefined,options);paint(old.canvas,before,scale,undefined,{ownedOpaqueContext:true});fast.reset();old.reset();
  paint(fast.canvas,after,scale,undefined,options);paint(old.canvas,after,scale,undefined,{ownedOpaqueContext:true});paint(fresh.canvas,after,scale,undefined,options);
  assert.equal(fast.stats.copy,1);assert.equal(fast.stats.image,0,`${direction} images were already composited in the copied rows`);
  assert.ok(old.stats.image>0);assert.ok(fast.stats.glyph<old.stats.glyph);
  assert.ok(fast.pixels().every((value,index)=>value===old.pixels()[index]),`${direction}/${scale}/${overlap} old-path pixels`);
  assert.ok(fast.pixels().every((value,index)=>value===fresh.pixels()[index]),`${direction}/${scale}/${overlap} full-frame pixels`);
 }
 const [before,after]=frames('up');
 for(const [label,setup,scale,opts]of [
  ['unowned',()=>{},1,{cursorLayer:true}],['baked',()=>{},1,{ownedOpaqueContext:true}],
  ['fractional',()=>{},1.25,{...options,cursorLayerRevision:1}],['alpha',g=>{g.globalAlpha=.5;},1,options],
  ['blend',g=>{g.globalCompositeOperation='copy';},1,options],['filter',g=>{g.filter='blur(1px)';},1,options],['shadow',g=>{g.shadowOffsetX=1;},1,options],
 ]){
  const current=surface();paint(current.canvas,before,scale,undefined,opts);setup(current.g);current.reset();paint(current.canvas,after,scale,undefined,opts);
  assert.ok(current.stats.image>0,label+' retains image painting');
  if(scale===1.25)assert.equal(current.stats.copy,0,'fractional image move retains normal painting');
 }
 const changed={...before,images:{...before.images,'1':{...before.images['1']}}},current=surface();
 paint(current.canvas,changed,1,undefined,options);current.reset();paint(current.canvas,after,1,undefined,options);
 assert.equal(current.stats.copy,1);assert.ok(current.stats.image>0,'resource identity mismatch retains image painting');
 for(const kind of ['slice','pixels']){
  const rows=before.rows.slice(),source=rows[2];
  rows[2]=Object.assign(source.map((cell,column)=>kind==='pixels'&&column===0?{...cell,text:'X'}:cell),
   {imageSlices:kind==='slice'?source.imageSlices.map(slice=>({...slice,slice:1})):source.imageSlices});
  const altered={...before,rows},fallback=surface(),oracle=surface();
  paint(fallback.canvas,altered,1,undefined,options);fallback.reset();paint(fallback.canvas,after,1,undefined,options);paint(oracle.canvas,after,1,undefined,options);
  assert.equal(fallback.stats.copy,1);assert.ok(fallback.stats.image>0,kind+' mismatch is repainted');
  assert.ok(fallback.pixels().every((value,index)=>value===oracle.pixels()[index]),kind+' fallback repairs the destination exactly');
 }

});

test('v9 hard copy ends validate nonwrapped blank suffixes on each update', () => {
 const version = SSH_DENSE_FRAME_VERSION;
 const rows = [{wrapped:false,cells:[{...cell,text:'A'},{...cell,text:' '}]},
               {wrapped:true,cells:[{...cell,text:'B'},{...cell,text:' '}]}];
 const raw = {...snapshot, stamp:{...stamp,version,cursor_row:0,cursor_col:0},
   cols:2,rows,hyperlinks:[],hard_copy_ends:[[0,1]]};
 const initial = accept(null,raw);
 assert.deepEqual(initial.hard_copy_ends,[1]);
 const delta = {kind:'delta',stamp:{...raw.stamp,revision:String(BigInt(raw.stamp.revision)+1n)},
   base_revision:raw.stamp.revision,rows:[],hyperlinks:[],hard_copy_ends:[[0,1]]};
 const next = accept(initial,delta);
 assert.equal(next.rows,initial.rows);
 assert.deepEqual(next.hard_copy_ends,[1]);
 for (const hard_copy_ends of [[[0,0]],[[1,1]],[[0,2]],[[0,1],[0,1]]]) {
  assert.throws(()=>accept(null,{...raw,hard_copy_ends}),/hard copy/);
 }
});

test('v9 binary animation validates timing, preserves retained bytes, and rejects ambiguous updates', () => {
  const version = SSH_DENSE_FRAME_VERSION;
  const owner9 = {...owner,frameVersion:version};
  const timeline = {durations_ms:[25,75],plays:2};
  const bytes = new Uint8Array([255,0,0,255,0,0,255,255]);
  const payload = (timing, revision='1', pixels=bytes) => {
    const frame = {...imageSnapshot,stamp:{...imageSnapshot.stamp,version,revision},
      images:[{id:imageId,width:1,height:1,columns:1,rows:2,timeline:timing}]};
    return decodeLocalChannelEvent(binaryChannelEvent({kind:'update',frame,
      frame_bytes:Buffer.byteLength(JSON.stringify(frame)),image_bytes:pixels.length},pixels));
  };
  const base = acceptChannelPayload(null,payload(timeline),owner9);
  const resource = base.images[imageId];
  assert.deepEqual(resource.timeline.ends,[25,100]);
  assert.ok(Object.isFrozen(resource.timeline.ends));
  assert.deepEqual([...channelRasterBytes(resource)],[255,0,0,255]);
  assert.deepEqual([...channelRasterBytes(resource,1)],[0,0,255,255]);
  assert.throws(()=>channelRasterBytes(resource,2),/index/);
  assert.throws(()=>acceptChannelPayload(base,payload({...timeline,plays:1},'2'),owner9),/identity/);
  assert.throws(()=>acceptChannelPayload(base,payload(timeline,'2',new Uint8Array(8)),owner9),/identity/);
  assert.throws(()=>acceptChannelPayload(null,payload(timeline,'1',bytes.slice(0,4)),owner9),/binary Channel image/);
  for (const bad of [null,{}, {plays:-1,durations_ms:[25,75]}, {plays:0,durations_ms:[0,1]},
      {plays:1,durations_ms:[1]}, {plays:1,durations_ms:Array(257).fill(1)}]) {
    assert.throws(()=>acceptChannelPayload(null,payload(bad),owner9),/animation/);
  }
  assert.throws(()=>acceptImage(null,{...imageSnapshot,images:[{...image,timeline}]}),/animation/);
});

test('a late repaint skips missed animation frames and a finite animation holds its final image', async () => {
  const {sampleTimeline} = await import('../web/frames.js');
  const timeline = {ends:[25,100],plays:2};
  assert.deepEqual(sampleTimeline(timeline,0),{index:0,next:25});
  assert.deepEqual(sampleTimeline(timeline,25),{index:1,next:75});
  assert.deepEqual(sampleTimeline(timeline,123),{index:0,next:2});
  assert.deepEqual(sampleTimeline(timeline,125),{index:1,next:Infinity});
  assert.deepEqual(sampleTimeline(timeline,1000),{index:1,next:Infinity});
  assert.deepEqual(sampleTimeline({...timeline,plays:0},1000),{index:0,next:25});
});

test('a retained clip reuses its surface, damages its row and cancels on clear', t => {
  let now = 0;
  const timers = new Map(), uploads = [], clears = [];
  t.mock.method(performance,'now',()=>now);
  t.mock.method(globalThis,'setTimeout',(fn,delay)=>{timers.set(fn,delay);return fn;});
  t.mock.method(globalThis,'clearTimeout',fn=>timers.delete(fn));
  const version = SSH_DENSE_FRAME_VERSION;
  const pixels = new Uint8Array([255,0,0,255,0,0,255,255]);
  const frame = {...snapshot, stamp:{...stamp,version}, rows:[first,imageRow(second,0)],
    images:[{id:imageId,width:1,height:1,columns:1,rows:1,timeline:{durations_ms:[25,75],plays:0}}]};
  const packet = decodeLocalChannelEvent(binaryChannelEvent({kind:'update',frame,
    frame_bytes:Buffer.byteLength(JSON.stringify(frame)),image_bytes:pixels.length},pixels));
  const base = acceptChannelPayload(null,packet,{...owner,frameVersion:version});
  const context = {setTransform(){},save(){},beginPath(){},rect(){},clip(){},restore(){},fillText(){},
    clearRect(...args){clears.push(args);},fillRect(){},drawImage(){}};
  const surface = {createImageData:()=>({data:new Uint8ClampedArray(4)}),
    putImageData(image){uploads.push([...image.data]);}};
  let allocations=0;
  const canvas = {style:{},getContext:()=>context,ownerDocument:{
    createElement(){allocations++;return {getContext:()=>surface};},
  }};
  paint(canvas,base,1);
  assert.deepEqual([...timers.values()],[25]);
  now = 10;
  paint(canvas,base,1);
  assert.deepEqual([...timers.values()],[15]);
  setTerminalPaper(canvas,0x112233);
  setTerminalPaper(canvas,undefined);
  assert.deepEqual([...timers.values()],[15], 'wallpaper toggles retain one animation deadline');
  clears.length = 0;
  now = 45;
  const [advance] = timers.keys();
  timers.delete(advance);
  advance();
  assert.deepEqual([...timers.values()],[55]);
  assert.deepEqual(clears,[[0,24,24,24]]);
  assert.equal(allocations,1);
  assert.deepEqual(uploads,[[255,0,0,255],[0,0,255,255]]);
  clearPaint(canvas);
  assert.equal(timers.size,0);
});

test('a streamed image requires a binary v9 poster and a stable unambiguous identity',()=>{
  const version=SSH_DENSE_FRAME_VERSION;
  const owner9={...owner,frameVersion:version};
  const descriptor={id:imageId,width:1,height:1,columns:1,rows:2,stream:true};
  const payload=(changes={},revision='1',v=version)=>{
    const frame={...imageSnapshot,stamp:{...imageSnapshot.stamp,version:v,revision},images:[{...descriptor,...changes}]};
    return decodeLocalChannelEvent(binaryChannelEvent({kind:'update',frame,
      frame_bytes:Buffer.byteLength(JSON.stringify(frame)),image_bytes:4},new Uint8Array(4)));
  };
  const base=acceptChannelPayload(null,payload(),owner9);
  assert.equal(base.images[imageId].stream,true);
  assert.throws(()=>acceptChannelPayload(base,payload({stream:undefined},'2'),owner9),/identity/);
  for(const changes of [{stream:false},{stream:1},{timeline:{durations_ms:[5,6],plays:1}}])
    assert.throws(()=>acceptChannelPayload(null,payload(changes),owner9),/stream/);
  assert.throws(()=>acceptChannelPayload(null,payload({},'1',5),{...owner,frameVersion:5}),/stream/);
  assert.throws(()=>acceptImage(null,{...imageSnapshot,images:[{...image,stream:true}]}),/stream/);
});

test('opaque animation replaces retained pixels and transparent frames repaint the text underneath',t=>{
  let now=0, next;
  const clears=[], draws=[];
  t.mock.method(performance,'now',()=>now);
  t.mock.method(globalThis,'setTimeout',fn=>{next=fn;return fn;});
  t.mock.method(globalThis,'clearTimeout',()=>{});
  const version=SSH_DENSE_FRAME_VERSION;
  const pixels=new Uint8Array([255,0,0,255,0,0,255,255,0,0,0,0]);
  const frame={...imageSnapshot,stamp:{...stamp,version},
    images:[{id:imageId,width:1,height:1,columns:1,rows:2,timeline:{durations_ms:[25,25,25],plays:1}}]};
  const packet=decodeLocalChannelEvent(binaryChannelEvent({kind:'update',frame,
    frame_bytes:Buffer.byteLength(JSON.stringify(frame)),image_bytes:pixels.length},pixels));
  const base=acceptChannelPayload(null,packet,{...owner,frameVersion:version});
  const context={setTransform(){},save(){},beginPath(){},rect(){},clip(){},restore(){},fillText(){},
    clearRect(...args){clears.push(args);},fillRect(){},drawImage(...args){draws.push(args);},
    globalAlpha:1,globalCompositeOperation:'source-over',lineWidth:1};
  const surface={createImageData:()=>({data:new Uint8ClampedArray(4)}),putImageData(){}};
  const canvas={style:{},getContext:()=>context,ownerDocument:{createElement:()=>({getContext:()=>surface})}};
  paint(canvas,base,1,undefined,{ownedOpaqueContext:true});
  clears.length=draws.length=0;
  now=27;
  next();
  assert.equal(clears.length,0);
  assert.equal(draws.length,1);
  now=57;
  next();
  assert.equal(clears.length,1);
  clearPaint(canvas);
});

test('dense mixed rows share only checked continuations and identical path characters within a row',()=>{
  const cols=120, text='界 /src/1️⃣ /'.repeat(12);
  // The literal spaces immediately after wide heads own their continuation cells.
  const bytes=Buffer.concat(Array.from({length:12},()=>Buffer.from([
    ...[2,0,1,1,1,1,1,2,0,1].flatMap((width,i)=>[1,2,3,4,5,6,0,width,i===7?3:1])
  ])));
  const row={wrapped:false,columns:cols,cell_bytes:bytes.toString('base64'),text};
  const parse=patch=>accept(null,{kind:'snapshot',stamp:{...stamp,version:SSH_DENSE_FRAME_VERSION,cursor_row:0},
    cols,rows:[{...row,...patch},row],hyperlinks:[]}).rows;
  const [a,b]=parse({});
  assert.equal(a[1],a[8]);
  assert.equal(a[2],a[6]);
  assert.equal(a[2],a[9]);
  assert.notEqual(a[1],b[1]);
  assert.equal(a[7].text,'1️⃣');
  assert.equal(a[7].width,2);
  assert.equal(a[8].width,0);
  assert.equal(a.textBytes,Buffer.byteLength(text));
  assert.ok(a.every(Object.isFrozen));
  for(const [offset,column] of [[0,6],[4,8],[6,9]]){
    const changed=Buffer.from(bytes);changed[column*9+offset]++;
    const [edited]=parse({cell_bytes:changed.toString('base64')});
    assert.notEqual(edited[column],edited[column===8?1:2]);
    assert.deepEqual(edited[column+10],a[column]);
  }
  const [marked]=parse({attributes:[{column:6,underline:'curly'}]});
  assert.equal(marked[6].underline,'curly');
  assert.notEqual(marked[6],marked[2]);
  assert.throws(()=>parse({text:text.replace('1️⃣ ','1️⃣x')}),/wide span/);
  const broken=Buffer.from(bytes);broken[8*9+7]=1;
  assert.throws(()=>parse({cell_bytes:broken.toString('base64')}),/wide span/);
});
