import test from 'node:test';
import assert from 'node:assert/strict';
import {patchLines} from '../web/git-review.js';
import {editedRange,markEdits,patchLayout} from '../web/git-patch-layout.js';

const build=body=>patchLines('@@ -3 +4 @@\n'+body).rows;
const tracks=rows=>{
  const layout=patchLayout(rows);
  return rows.map(row=>layout.get(row).track);
};

test('replacement alignment skips unrelated inserted and deleted lines within each run',()=>{
  const rows=build('-speed = sum(s)\n-result = speed\n+if not s:\n+  return 0\n+speed = sum(s)/len(s)\n+result = speed * 2\n context\n-# old\n-alpha=1\n-beta=2\n+alpha=2\n+beta=3\n');
  assert.deepEqual(tracks(rows),[1,4,5,2,3,4,5,6,7,8,9,8,9]);
  const layout=patchLayout(rows);
  assert.equal(layout.get(rows[1]).peer,rows[5]);
  assert.equal(layout.get(rows[5]).peer,rows[1]);
  assert.ok(!layout.get(rows[3]).peer);
});

test('context, hunks, metadata and the row limit prevent cross-boundary pairing',()=>{
  const rows=build('-old\n shared\n+old\n@@ -6 +7 @@\n-one\n\\ No newline at end of file\n+one\n');
  assert.deepEqual(tracks(rows),[1,2,3,4,5,6,7,8]);
  const clipped=patchLines('@@ -1 +1 @@\n-old\n+new\n',2);
  assert.deepEqual(tracks(clipped.rows),[1,2]);
});

test('all sizes keep strictly increasing row numbers per side, including a full 5,000-row diff',()=>{
  for(const n of [0,1,3,18,70,2500]){
    for(const m of [0,1,5,16,64,2499]){
      const rows=build('-a\n'.repeat(n)+'+b\n'.repeat(m));
      const layout=patchLayout(rows);
      assert.equal(layout.size,1+n+m);
      for(const [offset,count] of [[1,n],[n+1,m]]){
        for(let i=0;i<count;i++){
          const row=rows[offset+i],{track,peer}=layout.get(row);
          assert.equal(track,i+2);
          if(peer){
            assert.notEqual(row.kind,peer.kind);
            assert.equal(layout.get(peer).peer,row);
          }
        }
      }
    }
  }
});

test('edited text excludes diff prefixes and keeps combining marks, flags and emoji intact',()=>{
  for(const [a,b,expected] of [
    ['-abc','+aXc','b'],['-ab','+aXb',null],['-aXb','+ab','X'],
    ['-删掉这句。','+删掉那句。','这'],['-value  ','+value','  '],
    ['-a👩‍💻b','+a👩‍🔧b','👩‍💻'],['-🇨🇳!','+🇨🇦!','🇨🇳'],
    ['-\u0301x','+\u0300x','\u0301'],['-e\u0301x','+e\u0300x','e\u0301'],
    ['-same','+same',null],['-X','+Y',null],['-a'+'x'.repeat(2048),'+ac',null],
  ]){
    const range=editedRange(a,b);
    assert.equal(range&&a.slice(...range),expected);
  }
});

test('inline highlights leave search independent, cap live ranges and release original nodes',()=>{
  const found=new Map([['aether-git-hit','current']]);
  const document={defaultView:{CSS:{highlights:found},Highlight:Set},
    createRange(){return {setStart(node,offset){this.left=offset;},setEnd(node,offset){this.right=offset;}};}};
  const rows=build('-label=1\n+label=2\n'.repeat(2200));
  for(const row of rows)row.body={firstChild:{length:row.text.length}};
  const clear=markEdits(document,patchLayout(rows));
  const edits=found.get('aether-git-edit');
  assert.equal(edits.size,2048);
  assert.equal(edits.priority,-1);
  for(const range of edits)assert.deepEqual([range.left,range.right],[7,8]);
  clear();
  assert.deepEqual([...found],[['aether-git-hit','current']]);
});
