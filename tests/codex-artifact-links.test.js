import test from 'node:test';
import assert from 'node:assert/strict';
import {createArtifactHitTest} from '../web/codex-artifact-links.js';

function row(text) {
  return Array.from(text, text => ({text,width:1,style:0}));
}

test('artifact hints use the visible physical range after wide and combining clusters', () => {
  const prefix = [
    {text:'中',width:2,style:0},{text:'',width:0,style:0},
    {text:'👩‍💻',width:2,style:0},{text:'',width:0,style:0},
    {text:'é',width:1,style:0}, ...row(' ('),
  ];
  const uri='sandbox:/mnt/data/文档.md';
  const cells=[...prefix, ...row(uri), ...row(')。 suffix')];
  const hit=createArtifactHitTest();
  const first=prefix.length;
  for (let x=0;x<cells.length;x++) {
    const result=hit(cells,cells.length,x);
    assert.equal(result?.uri ?? null,x>=first&&x<first+Array.from(uri).length?uri:null);
  }
});

test('hint cache performs no row access on subsequent pointer motion', () => {
  let reads=0;
  const cells=row('查看 sandbox:/mnt/data/preview.jpg, next');
  const dense={cell(x){reads++;return cells[x];}};
  const hit=createArtifactHitTest();
  const first=hit(dense,cells.length,10);
  assert.ok(first);
  const count=reads;
  for(let i=0;i<1000;i++) assert.equal(hit(dense,cells.length,10),first);
  assert.equal(reads,count);
});

test('wrapped spaces, balanced parentheses and neighboring links retain separate hints', () => {
  const cells=row('(sandbox:/mnt/data/folder/image (1).jpg)。 sandbox:/mnt/data/other.csv;');
  const hit=createArtifactHitTest();
  assert.equal(hit(cells,cells.length,4).uri,'sandbox:/mnt/data/folder/image (1).jpg');
  const second=cells.findIndex((_,i)=>cells.slice(i,i+7).map(c=>c.text).join('')==='sandbox'&&i>2);
  assert.equal(hit(cells,cells.length,second).uri,'sandbox:/mnt/data/other.csv');
  assert.equal(hit(cells,cells.length,0),null);
  assert.equal(hit(cells,cells.length,cells.length-1),null);
});

test('lookalikes, empty targets, concealed cells and queries have no hand cursor', () => {
  const hit=createArtifactHitTest();
  for(const text of [
    'sandbox:/mnt/data/', 'xsandbox:/mnt/data/a.jpg',
    'https://example/sandbox:/mnt/data/a.jpg', 'sandbox:/mnt/data/a.jpg?x=1',
  ]) {
    const cells=row(text);
    assert.equal(hit(cells,cells.length,Math.floor(cells.length/2)),null,text);
  }
  const cells=row('sandbox:/mnt/data/a.jpg');
  cells[2].style=256;
  assert.equal(hit(cells,cells.length,8),null);
});

test('a wide glyph in a URI includes its continuation cell and excludes trailing punctuation', () => {
  const cells=[...row('sandbox:/mnt/data/'),{text:'中',width:2,style:0},{text:'',width:0,style:0},...row('.md)。')];
  const hit=createArtifactHitTest();
  const i='sandbox:/mnt/data/'.length;
  assert.equal(hit(cells,cells.length,i),hit(cells,cells.length,i+1));
  assert.equal(hit(cells,cells.length,cells.length-2),null);
});
