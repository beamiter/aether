import test from 'node:test';
import assert from 'node:assert/strict';
import {freeTranscriptSpace} from '../web/organism.js';

test('expanded poses require measured, wholly unoccupied space inside the transcript', () => {
  const box = (bottom, hidden=false) => ({hidden, getBoundingClientRect:()=>({bottom})});
  const panel = box(500);
  const list = {
    children:[box(382),box(490,true)], scrollTop:0, scrollHeight:388, clientHeight:388,
    getBoundingClientRect:()=>({top:112,bottom:500,width:380}),
  };
  assert.equal(freeTranscriptSpace(list,panel,18),true);
  assert.equal(freeTranscriptSpace(list,panel,24),false);
  assert.equal(freeTranscriptSpace(list,panel,NaN),false);
  assert.equal(freeTranscriptSpace(list,box(480),18),false);
  assert.equal(freeTranscriptSpace({...list,children:[box(389)]},panel,18),false);
  assert.equal(freeTranscriptSpace({...list,children:[]},panel,18),true);
  for (const change of [{scrollTop:1},{scrollHeight:389},{getBoundingClientRect:()=>({top:112,bottom:500,width:160})}]) {
    assert.equal(freeTranscriptSpace({...list,...change},panel,18),false);
  }
});
