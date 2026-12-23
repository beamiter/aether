import {test} from 'node:test';
import assert from 'node:assert/strict';
import {vimInputLayers} from '../web/vim9-workbench.js';

test('Chinese preedit fits the split without moving WebKit’s insertion point or expanding the grid', ()=>{
  const input={style:{}}, preedit={style:{},hidden:true,offsetWidth:83};
  const layers=vimInputLayers(input,preedit);
  const grid={row:2,column:8,rows:6,columns:10};
  const metrics={origin_x:.5,origin_y:.25};
  layers.place({row:4,column:17},grid,metrics,-.375);
  layers.show('zhong wen');
  assert.equal(input.style.top,'87.25px');
  assert.equal(input.style.top,preedit.style.top);
  assert.equal(input.style.left,'204.5px');
  assert.equal(input.style.maxWidth,'12px');
  assert.equal(preedit.style.left,'133.5px');
  assert.equal(preedit.style.maxWidth,'120px');
  assert.equal(preedit.hidden,false);
  preedit.offsetWidth=200;
  layers.show('中文输入法预编辑文字');
  assert.equal(preedit.style.left,'96.5px');
  assert.equal(input.style.left,'204.5px');
  layers.place({row:2,column:9},grid,metrics,-1.5);
  assert.equal(preedit.style.top,'48.25px');
  layers.show('');
  assert.equal(preedit.textContent,'');
  assert.equal(preedit.hidden,true);
});
