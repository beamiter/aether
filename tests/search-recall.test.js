import test from 'node:test';
import assert from 'node:assert/strict';
import {searchRecall} from '../web/search-recall.js';

test('search recall bounds retained entries, preserves literal spacing and omits ambiguous control text',()=>{
  const recall=searchRecall(),flags={regex:false};
  for(let i=0;i<55;i++)recall.remember(' '+i+' ',flags);
  for(const text of ['','\u202edirection','\u0007','\ufffd'])recall.remember(text,flags);
  flags.regex=true;
  for(let i=54;i>=5;i--){
    assert.deepEqual(recall.step(true,'',flags),{query:' '+i+' ',options:{regex:false}});
  }
  assert.equal(recall.step(true,'',flags),null);
  recall.edit();
  for(const token of 'abcde')recall.remember(token.repeat(8192),flags);
  for(const token of 'edcb')assert.equal(recall.step(true,'',flags).query,token.repeat(8192));
  assert.equal(recall.step(true,'',flags),null);
});
