import test from 'node:test';
import assert from 'node:assert/strict';
import {createTerminalPaneGroups} from '../web/terminal-pane-groups.js';
const leaf=epoch=>({epoch});
const split=(first,second,share=500,arrangement='columns')=>({arrangement,first,second,share});
const triple=(a,b,c)=>split(leaf(a),split(leaf(b),leaf(c),650,'rows'),350);
function invariant(registry,expected){
  const all=registry.list().flatMap(group=>group.panes);
  assert.deepEqual([...all].sort((a,b)=>a-b),[...expected].sort((a,b)=>a-b));
  assert.equal(new Set(all).size,all.length);
  for(const group of registry.list()){
    assert.ok(group.panes.includes(group.selected));
    for(const pane of group.panes)assert.equal(registry.groupOf(pane),group.id);
  }
}

test('singletons are idempotent and preserve independently focused groups across activation',()=>{
  const r=createTerminalPaneGroups();
  const a=r.ensure(7,'a'),b=r.ensure(9,'b');
  assert.equal(r.ensure(7).id,a.id);assert.equal(r.groupOf(9),b.id);
  r.adopt(split(leaf(7),leaf(8)),{id:'a',selected:8});
  assert.equal(r.activate(9).id,'b');
  assert.equal(r.snapshot('a').selected,8);
  assert.equal(r.activate(7).id,'a');assert.equal(r.snapshot('a').selected,7);
  assert.equal(r.active().id,'a');invariant(r,[7,8,9]);
});

test('snapshots project pair/triple aliases and preserve explicitly nested two/three leaf renderer modes',()=>{
  const r=createTerminalPaneGroups();
  const pair=r.adopt(split(leaf(4),leaf(2),370,'rows'),{id:'pair',selected:2,shares:{splitShares:{horizontal:61}}});
  assert.equal(pair.layout.kind,'pair');assert.equal(pair.layout.splitEnabled,true);assert.equal(pair.layout.splitAxis,'vertical');
  assert.deepEqual(pair.layout.splitEpochs,[4,2]);assert.deepEqual(pair.shares.splitShares,{horizontal:61,vertical:37});
  const tri=r.adopt(triple(10,11,12),{id:'tri',selected:11});
  assert.equal(tri.layout.kind,'triple');assert.deepEqual(tri.layout.tripleEpochs,[10,11,12]);
  assert.deepEqual(tri.layout.tripleShares,{columns:35,rows:65});
  const nested=r.adopt(split(leaf(20),leaf(21),333),{id:'nested',selected:21,shares:{mode:'nested'}});
  assert.equal(nested.layout.kind,'nested');assert.equal(nested.layout.nestedTree.share,333);
  assert.equal(nested.layout.splitEnabled,false);
  assert.equal(r.activate(20).shares.mode,'nested');
  assert.equal(r.adopt(triple(20,21,22),{id:'nested',selected:22}).layout.kind,'nested');
  assert.throws(()=>r.adopt(triple(30,31,32),{shares:{mode:'pair'}}));
});

test('adoption steals only individual source leaves and preserves both source and destination remainder trees',()=>{
  const r=createTerminalPaneGroups();
  r.restore({id:'left',tree:triple(1,2,3),selected:2});
  r.restore({id:'right',tree:split(leaf(4),leaf(5),720,'rows'),selected:5});
  const result=r.adopt(split(leaf(2),leaf(4),600),{id:'left',selected:2});
  assert.equal(result.id,'left');assert.deepEqual(result.panes,[2,4]);
  const right=r.snapshot('right');assert.deepEqual(right.tree,leaf(5));assert.equal(right.selected,5);
  const remainder=r.list().find(group=>group.id!=='left'&&group.id!=='right');
  assert.deepEqual(remainder.tree,split(leaf(1),leaf(3),350));
  assert.equal(remainder.selected,3,'nearest surviving sibling of moved selected leaf wins');
  assert.equal(r.active().id,'left');invariant(r,[1,2,3,4,5]);
});

test('promotion creates one singleton, retains source geometry/focus and accepts stable caller IDs',()=>{
  const r=createTerminalPaneGroups();
  r.restore({id:'original',tree:triple(1,2,3),selected:2});
  const promoted=r.promote(2,{id:'new-tab'});
  assert.equal(promoted.id,'new-tab');assert.equal(promoted.selected,2);assert.equal(promoted.layout.kind,'single');
  assert.deepEqual(r.snapshot('original').tree,split(leaf(1),leaf(3),350));
  assert.equal(r.snapshot('original').selected,3);
  assert.equal(r.promote(2).id,'new-tab','promoting a singleton is idempotent');
  assert.equal(r.active().id,'new-tab');invariant(r,[1,2,3]);
});

test('closing focused pane selects nearest sibling, retains unrelated focus, and falls back across exhausted groups',()=>{
  const r=createTerminalPaneGroups();
  r.restore({id:'a',tree:triple(1,2,3),selected:2});r.ensure(8,'b');r.activate(2);
  const removed=r.remove(2);assert.equal(removed.removed,true);assert.equal(removed.group.selected,3);assert.equal(removed.active.id,'a');
  r.remove(1);assert.equal(r.snapshot('a').selected,3);
  r.remove(3);assert.equal(r.snapshot('a'),null);assert.equal(r.active().id,'b');
  assert.equal(r.remove(999).removed,false);r.remove(8);assert.equal(r.active(),null);invariant(r,[]);
});

test('reconciliation drops unknown panes, preserves survivor layouts, and registers new runtime keys without transport collision',()=>{
  const remote=0x100000001,r=createTerminalPaneGroups();
  r.restore({id:'mixed',tree:split(leaf(1),split(leaf(remote),leaf(2),250,'rows'),650),selected:remote,shares:{mode:'nested'}});
  r.ensure(7,'other');r.activate(remote);
  const result=r.reconcile([remote,2,8]);
  assert.equal(r.groupOf(1),null);assert.equal(r.groupOf(7),null);assert.equal(r.snapshot('mixed').selected,remote);
  assert.deepEqual(r.snapshot('mixed').tree,split(leaf(remote),leaf(2),250,'rows'));
  assert.equal(r.snapshot('mixed').shares.mode,'nested');assert.equal(result.active.id,'mixed');
  assert.equal(r.snapshot(r.groupOf(8)).layout.kind,'single');invariant(r,[remote,2,8]);
  assert.throws(()=>r.reconcile([remote,remote]));
});

test('restoration retains stable group IDs, selection and shares without activating another existing group',()=>{
  const r=createTerminalPaneGroups();r.ensure(1,'current');
  const restored=r.restore({id:'saved-id',tree:triple(6,7,8),selected:8,shares:{mode:'nested',splitShares:{vertical:63}}});
  assert.equal(restored.id,'saved-id');assert.equal(restored.selected,8);assert.equal(restored.shares.splitShares.vertical,63);
  assert.equal(r.active().id,'current');assert.equal(r.activate(7).id,'saved-id');
  const exported=r.snapshot('saved-id');const fresh=createTerminalPaneGroups();fresh.restore(exported);
  assert.deepEqual(fresh.snapshot('saved-id'),exported);
});

test('returned snapshots and caller trees cannot mutate registry ownership or geometry',()=>{
  const r=createTerminalPaneGroups(),tree=split(leaf(1),leaf(2),700);
  const result=r.adopt(tree,{id:'a',selected:2});tree.first.epoch=9;result.tree.first.epoch=10;
  result.shares.splitShares.horizontal=11;result.panes.push(22);result.selected=55;
  const list=r.list();list[0].tree.second.epoch=15;
  assert.deepEqual(r.snapshot('a').tree,split(leaf(1),leaf(2),700));assert.equal(r.snapshot('a').selected,2);
  assert.equal(r.snapshot('a').shares.splitShares.horizontal,70);invariant(r,[1,2]);
});

test('invalid layouts, shares, pane IDs and allocator collisions fail before modifying any ownership',()=>{
  const r=createTerminalPaneGroups({createId:()=> 'collision'});r.ensure(1,'a');r.ensure(2,'collision');
  const before=r.list();
  for(const operation of [
    ()=>r.ensure(0),()=>r.ensure(Number.MAX_SAFE_INTEGER+1),()=>r.ensure(3,''),()=>r.ensure(1,'other'),
    ()=>r.adopt(split(leaf(1),leaf(1))),()=>r.adopt(split(leaf(1),leaf(2),99)),
    ()=>r.adopt(split(leaf(1),leaf(2)),{selected:3}),()=>r.adopt(split(leaf(1),leaf(2)),{shares:{splitShares:{horizontal:91}}}),
    ()=>r.restore({id:'restored',tree:leaf(-1),selected:-1}),()=>r.promote(2,{id:'a'}),
    ()=>r.reconcile([1,2,3]),
  ]){assert.throws(operation);assert.deepEqual(r.list(),before);}
  // A new explicit destination cannot accidentally be reused for its residue.
  const collision=createTerminalPaneGroups({createId:()=> 'old'});
  collision.adopt(split(leaf(1),leaf(2)),{id:'old',selected:1});
  assert.throws(()=>collision.adopt(leaf(1),{id:'old'}));
  invariant(collision,[1,2]);
});

test('reconciling one discovered pane is additive and does not replace parked group layouts',()=>{
  const r=createTerminalPaneGroups();r.restore({id:'parked',tree:triple(1,2,3),selected:3});
  const before=r.snapshot('parked');
  const discovered=r.reconcile(0x100000000);
  assert.deepEqual(r.snapshot('parked'),before);
  assert.equal(discovered.layout.kind,'single');assert.equal(r.active().id,'parked');
  invariant(r,[1,2,3,0x100000000]);
});

test('repeated transfers, focused removal, promotion and reconciliation never duplicate or orphan a retained pane',()=>{
  const r=createTerminalPaneGroups(),known=new Set();
  let seed=381;
  const random=limit=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed%limit;};
  for(let step=0;step<180;step++){
    const a=random(16)+1,b=random(16)+1;
    switch(random(5)){
      case 0:r.ensure(a);known.add(a);break;
      case 1:if(a!==b){r.adopt(split(leaf(a),leaf(b),100+random(801)),{selected:b});known.add(a);known.add(b);}break;
      case 2:r.promote(a);known.add(a);break;
      case 3:r.remove(a);known.delete(a);break;
      case 4:{const retained=[...known].filter(pane=>pane!==a);retained.push(a);r.reconcile(retained);known.add(a);break;}
    }
    invariant(r,known);
  }
});

test('group metadata is independent of focused panes and immutable across every snapshot',()=>{
 const r=createTerminalPaneGroups();r.adopt(split(leaf(1),leaf(2)),{id:'group',selected:1});
 const saved=r.setMetadata('group',{title:'Build 中文',pinned:true,marked:true});
 r.activate(2);assert.deepEqual(r.active().metadata,{title:'Build 中文',pinned:true,marked:true});
 saved.metadata.title='outside';r.list()[0].metadata.marked=false;
 assert.equal(r.snapshot('group').metadata.title,'Build 中文');assert.equal(r.snapshot('group').metadata.marked,true);
 r.setMetadata('group',{title:undefined,pinned:undefined,marked:undefined});assert.deepEqual(r.snapshot('group').metadata,{});
 const before=r.list();for(const invalid of [{title:'x'.repeat(81)},{title:'bad\u202ename'},{pinned:1},{marked:'yes'},{owner:{}}]){
  assert.throws(()=>r.setMetadata('group',invalid));assert.deepEqual(r.list(),before);
 }
});
test('pin partition is stable and group moves cannot cross pin bands or change focus',()=>{
 const r=createTerminalPaneGroups();for(let pane=1;pane<=4;pane++)r.ensure(pane,String(pane));r.activate(3);
 r.setMetadata('2',{pinned:true});r.setMetadata('4',{pinned:true});
 assert.deepEqual(r.list().map(group=>group.id),['2','4','1','3']);
 assert.equal(r.move('4',-1),true);assert.deepEqual(r.list().map(group=>group.id),['4','2','1','3']);
 assert.equal(r.move('2',1),false);assert.equal(r.move('1',-1),false);assert.equal(r.move('3',-1),true);
 assert.deepEqual(r.list().map(group=>group.id),['4','2','3','1']);assert.equal(r.active().id,'3');
 r.setMetadata('4',{pinned:false});assert.deepEqual(r.list().map(group=>group.id),['2','4','3','1']);
 assert.equal(r.move('missing',1),false);assert.throws(()=>r.move('1',2));
});
test('merges preserve destination metadata, survivors preserve source metadata and promotion is neutral',()=>{
 const r=createTerminalPaneGroups();r.adopt(split(leaf(1),leaf(2)),{id:'source',selected:2,metadata:{title:'Source',pinned:true,marked:true}});
 r.adopt(split(leaf(3),leaf(4)),{id:'destination',selected:4,metadata:{title:'Destination'}});
 r.adopt(split(leaf(3),split(leaf(4),leaf(2))),{id:'destination',selected:2});
 assert.deepEqual(r.snapshot('source').metadata,{title:'Source',pinned:true,marked:true});assert.deepEqual(r.snapshot('destination').metadata,{title:'Destination'});
 const promoted=r.promote(2,{id:'new'});assert.deepEqual(promoted.metadata,{});assert.equal(r.snapshot('destination').metadata.title,'Destination');
 const restored=r.restore({id:'saved',tree:leaf(8),selected:8,metadata:{title:'Saved',pinned:true}});assert.equal(restored.metadata.title,'Saved');
 assert.deepEqual(r.restore({id:'saved',tree:leaf(8),selected:8}).metadata,{});
});
test('a newly identified remainder does not duplicate the retained destination group metadata',()=>{
 const r=createTerminalPaneGroups();r.adopt(split(leaf(1),leaf(2)),{id:'keep',selected:1,metadata:{title:'Kept identity',marked:true}});
 r.adopt(leaf(1),{id:'keep',selected:1});
 assert.equal(r.snapshot('keep').metadata.title,'Kept identity');
 assert.deepEqual(r.snapshot(r.groupOf(2)).metadata,{});assert.notEqual(r.groupOf(2),'keep');
});
test('private title belongs to a group across focus and promotion and can be explicitly cleared',()=>{
 const r=createTerminalPaneGroups();r.adopt(split(leaf(1),leaf(2)),{id:'private',selected:1,metadata:{title:'Sensitive build',privateTitle:true}});
 r.activate(2);assert.equal(r.active().metadata.privateTitle,true);
 const exposed=r.snapshot('private');exposed.metadata.privateTitle=false;assert.equal(r.snapshot('private').metadata.privateTitle,true);
 const promoted=r.promote(2,{id:'neutral'});assert.deepEqual(promoted.metadata,{privateTitle:true});assert.equal(r.snapshot('private').metadata.privateTitle,true);
 r.setMetadata('private',{privateTitle:false});assert.equal(r.snapshot('private').metadata.privateTitle,false);
 r.setMetadata('private',{privateTitle:undefined,title:undefined});assert.deepEqual(r.snapshot('private').metadata,{});
 for(const invalid of ['true',1,null])assert.throws(()=>r.setMetadata('private',{privateTitle:invalid}));
});

test('a detached remainder inherits privacy without revealing its old title',()=>{
 const r=createTerminalPaneGroups();
 r.adopt(triple(1,2,3),{id:'p',selected:1,metadata:{privateTitle:true,title:'Internal',marked:true}});
 r.adopt(leaf(1),{id:'p',selected:1});
 assert.deepEqual(r.snapshot(r.groupOf(2)).metadata,{privateTitle:true});
 assert.equal(r.groupOf(2),r.groupOf(3));
});

test('drag reorder is atomic and keeps pinned groups separate without switching the selected pane',()=>{
 const r=createTerminalPaneGroups();
 for(const [i,id] of ['a','b','c','d'].entries())r.ensure(i+1,id);
 r.activate(3);r.setMetadata('a',{pinned:true});
 r.adopt(split(leaf(3),leaf(6)),{selected:3,id:'c'});
 const original=r.active();
 assert.equal(r.reorder('c','a',false),false);
 assert.equal(r.reorder('c','missing',true),false);
 assert.equal(r.reorder('b','c',true),false);
 assert.equal(r.reorder('d','b',true),true);
 assert.deepEqual(r.list().map(row=>row.id),['a','d','b','c']);
 assert.equal(r.reorder('d','c',false),true);
 assert.deepEqual(r.list().map(row=>row.id),['a','b','c','d']);
 assert.deepEqual(r.active(),original);
 invariant(r,[1,2,3,4,6]);
});
