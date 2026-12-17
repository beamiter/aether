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

test('an empty startup transcript can use the corner beside or below the welcome card', () => {
  const box = rect => ({getBoundingClientRect:()=>rect});
  const panel = box({right:1080,bottom:535});
  const list = {...box({top:521,bottom:535,width:780}),
    children:[],scrollTop:0,scrollHeight:14,clientHeight:14};
  const card = {right:955,bottom:527,width:530};
  const welcome = {...box({top:115,height:406}),hidden:false,querySelector:()=>box(card)};
  const room = () => freeTranscriptSpace(list,panel,14,welcome);
  assert.equal(room(),true);
  welcome.hidden=true;
  assert.equal(room(),false);
  welcome.hidden=false;
  card.right=990;
  assert.equal(room(),false);
  card.bottom=420;
  assert.equal(room(),true);
  list.children.push(box({bottom:530}));
  assert.equal(room(),false);
  list.children=[];
  list.scrollHeight=15;
  assert.equal(room(),false);
});
