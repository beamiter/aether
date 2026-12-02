import test from 'node:test';
import assert from 'node:assert/strict';
import {blockNavTarget,commandBlockRange} from '../web/command-block-navigation.js';
const row=(sequence,failed=false,bookmarked=false,revision=`revision-${sequence}`)=>({sequence:String(sequence),revision,failed,bookmarked});
const choice=row=>({sequence:row.sequence,revision:row.revision});
const rows=[row(1,false,true),row(3,true),row(5,false,true),row(8,true),row(10)];

test('ordinary movement uses exact active and stops at both boundaries',()=>{
  assert.equal(blockNavTarget(rows,choice(rows[2]),-1),rows[1]);
  assert.equal(blockNavTarget(rows,choice(rows[2]),1),rows[3]);
  assert.equal(blockNavTarget(rows,choice(rows[0]),-1),null);
  assert.equal(blockNavTarget(rows,choice(rows[4]),1),null);
  assert.equal(blockNavTarget(rows,null,-1),rows[4]);
  assert.equal(blockNavTarget(rows,null,1),rows[0]);
});

test('failed movement is relative to the active row even when it fails the filter',()=>{
  assert.equal(blockNavTarget(rows,choice(rows[2]),-1,'failed'),rows[1]);
  assert.equal(blockNavTarget(rows,choice(rows[2]),1,'failed'),rows[3]);
  assert.equal(blockNavTarget(rows,choice(rows[1]),-1,'failed'),null);
  assert.equal(blockNavTarget(rows,choice(rows[3]),1,'failed'),null);
  assert.equal(blockNavTarget(rows,null,-1,'failed'),rows[3]);
  assert.equal(blockNavTarget(rows,null,1,'failed'),rows[1]);
});

test('bookmark movement wraps and starts from chronological edges without an exact active',()=>{
  assert.equal(blockNavTarget(rows,choice(rows[1]),-1,'bookmarked'),rows[0]);
  assert.equal(blockNavTarget(rows,choice(rows[1]),1,'bookmarked'),rows[2]);
  assert.equal(blockNavTarget(rows,choice(rows[0]),-1,'bookmarked'),rows[2]);
  assert.equal(blockNavTarget(rows,choice(rows[2]),1,'bookmarked'),rows[0]);
  assert.equal(blockNavTarget(rows,null,-1,'bookmarked'),rows[2]);
  assert.equal(blockNavTarget(rows,null,1,'bookmarked'),rows[0]);
  const singleton=[row(7,false,true)];
  assert.equal(blockNavTarget(singleton,choice(singleton[0]),-1,'bookmarked'),singleton[0]);
  assert.equal(blockNavTarget(singleton,choice(singleton[0]),1,'bookmarked'),singleton[0]);
});

test('expired revisions and missing records use no-active semantics instead of ordinal aliases',()=>{
  const stale={sequence:'5',revision:'old-revision'};
  assert.equal(blockNavTarget(rows,stale,-1),rows[4]);
  assert.equal(blockNavTarget(rows,stale,1,'failed'),rows[1]);
  assert.equal(blockNavTarget(rows,{sequence:'4',revision:'retired'},-1,'bookmarked'),rows[2]);
  assert.equal(blockNavTarget([],null,-1),null);
  assert.equal(blockNavTarget([row(1)],null,1,'bookmarked'),null);
  assert.equal(blockNavTarget([row(1)],null,1,'failed'),null);
});

test('large native sequence counters retain exact chronological order without Number conversion',()=>{
  const large=[row('9007199254740992'),row('9007199254740993',true,true),row('18446744073709551615')];
  assert.equal(blockNavTarget(large,choice(large[1]),1),large[2]);
  assert.equal(blockNavTarget(large,choice(large[1]),-1),large[0]);
  assert.equal(blockNavTarget(large,choice(large[2]),-1,'failed'),large[1]);
});

test('inclusive range retains original row references, works both directions, and rejects stale endpoints atomically',()=>{
  const expected=rows.slice(1,4);
  assert.deepEqual(commandBlockRange(rows,choice(rows[1]),choice(rows[3])),expected);
  assert.deepEqual(commandBlockRange(rows,choice(rows[3]),choice(rows[1])),expected);
  assert.equal(commandBlockRange(rows,choice(rows[2]),choice(rows[2]))[0],rows[2]);
  assert.equal(commandBlockRange(rows,choice(rows[1]),{sequence:'8',revision:'expired'}),null);
  assert.equal(commandBlockRange(rows,null,choice(rows[3])),null);
  assert.equal(commandBlockRange(rows,choice(rows[1]),{sequence:'7',revision:'missing'}),null);
});

test('helpers are pure and fail closed on malformed, duplicate or unsorted snapshots',()=>{
  const frozen=rows.map(item=>Object.freeze({...item}));Object.freeze(frozen);
  assert.equal(blockNavTarget(frozen,choice(frozen[2]),-1),frozen[1]);
  assert.deepEqual(commandBlockRange(frozen,choice(frozen[0]),choice(frozen[2])),frozen.slice(0,3));
  for(const invalid of [null,{},[rows[1],rows[0]],[rows[0],{...rows[0],revision:'other'}],[row(0)],[row('01')],[row('18446744073709551616')],[{...rows[0],failed:'yes'}],[{...rows[0],bookmarked:null}]]){
    assert.equal(blockNavTarget(invalid,null,-1),null);
    assert.equal(commandBlockRange(invalid,choice(rows[0]),choice(rows[1])),null);
  }
  assert.equal(blockNavTarget(rows,null,0),null);assert.equal(blockNavTarget(rows,null,1,'slow'),null);
});
