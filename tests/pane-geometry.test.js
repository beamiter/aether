import test from 'node:test';
import assert from 'node:assert/strict';
import {arrangePaneTree,splitPaneTree,directionalPaneNeighbor as neighbor, paneRectangles, nestedPaneGeometry, retainedPaneTree,swapPanes,swapPaneWithNext,equalizePaneTree,resizePaneTree} from '../web/pane-geometry.js';

test('legacy pairs translate by arrangement and keep epoch order, even out of roster order',()=>{
  const rows=retainedPaneTree([9,3],'vertical');
  rows.share=300;
  assert.deepEqual([...paneRectangles(rows)],[
    [9,{x:0,y:0,width:1,height:.3}], [3,{x:0,y:.3,width:1,height:.7}],
  ]);
  assert.equal(neighbor(rows,3,'up'),9);
  assert.equal(neighbor(rows,9,'right'),null);
  const columns=retainedPaneTree([8,2],'horizontal');
  columns.share=800;
  const right=paneRectangles(columns).get(2);
  assert.equal(right.x,.8);assert.equal(right.y,0);assert.equal(right.height,1);
  assert.equal(neighbor(columns,8,'right'),2);
  assert.equal(neighbor(columns,2,'up'),null);
});

test('three-leaf geometry keeps L order at equal shares, selects real neighbors with asymmetric shares',()=>{
  const tree=retainedPaneTree([9,5,8],'vertical',true);
  assert.equal(neighbor(tree,9,'right'),5);
  assert.equal(neighbor(tree,8,'up'),5);
  assert.equal(neighbor(tree,5,'left'),9);
  assert.equal(neighbor(tree,4,'up'),null); // Parked epoch never enters layout.
  tree.share=300;tree.second.share=200;
  assert.deepEqual(paneRectangles(tree).get(5),{x:.3,y:0,width:.7,height:.2});
  assert.deepEqual(paneRectangles(tree).get(8),{x:.3,y:.2,width:.7,height:.8});
  assert.equal(neighbor(tree,9,'right'),8);
  assert.equal(neighbor(tree,8,'right'),null);
});

test('geometry rejects duplicates, unbounded recursion and shares outside core bounds',()=>{
  assert.equal(retainedPaneTree([2,2],'vertical'),null);
  const tree=retainedPaneTree([2,9],'horizontal');
  for(const share of [100,900]){tree.share=share;assert.equal(paneRectangles(tree).size,2);}
  for(const share of [99,901,NaN,100.5]){tree.share=share;assert.equal(paneRectangles(tree),null);}
  tree.share=500;tree.first=tree;assert.equal(paneRectangles(tree),null);
});

test('at equal forward gaps greater shared edge wins before closer centers',()=>{
  const row=(share,first,second)=>({arrangement:'rows',share,first,second});
  const leaf=epoch=>({epoch});
  const tree={arrangement:'columns',share:500,
    first:row(250,leaf(1),row(500,leaf(2),leaf(3))),
    second:row(500,leaf(4),row(200,leaf(5),leaf(6))),
  };
  const panes=paneRectangles(tree);
  assert.equal(panes.get(2).height,.375);
  assert.equal(panes.get(4).y,0);
  assert.equal(panes.get(5).y,.5);
  // 4 touches .25 of the anchor edge despite having a farther center;
  // 5 touches only .10. Both have the same forward gap.
  assert.equal(neighbor(tree,2,'right'),4);
});

test('unavailable panes can be skipped without changing neighbor order or allowing diagonals',()=>{
  const tree=retainedPaneTree([9,5,8],'vertical',true);
  assert.equal(neighbor(tree,9,'right',id=>id!==5),8);
  const next=splitPaneTree(tree,9,7,'columns');
  next.second.share=250;
  assert.equal(neighbor(next,9,'right'),7);
  assert.equal(neighbor(next,9,'right',id=>id!==7),8);
  assert.equal(neighbor(next,9,'right',id=>id===5),5);
  assert.equal(neighbor(next,9,'right',()=>false),null);
  const grid=arrangePaneTree(next,9,'grid');
  assert.equal(neighbor(grid,9,'down'),5);
  assert.equal(neighbor(grid,9,'down',id=>id!==5),null);
});

test('nested split and close preserve sibling topology up to eight physical leaves',async()=>{
 const {splitPaneTree,removePaneTree,mapPaneTree}=await import('../web/pane-geometry.js');
 let tree={epoch:1};
 for(let added=2;added<=8;added++)tree=splitPaneTree(tree,added-1,added,added%2?'rows':'columns');
 assert.equal(paneRectangles(tree).size,8);
 assert.equal(splitPaneTree(tree,8,9,'rows'),null);
 assert.equal(splitPaneTree(tree,8,1,'rows'),null);
 assert.equal(neighbor(tree,8,'left'),7);
 const collapsed=removePaneTree(tree,8);
 assert.equal(paneRectangles(collapsed).size,7);
 assert.deepEqual(collapsed.second.second.second.second.second.second,{epoch:7});
 const mapped=mapPaneTree(collapsed,epoch=>epoch+10);
 assert.deepEqual([...paneRectangles(mapped).keys()],[11,12,13,14,15,16,17]);
});

function freezeTree(node){
 if(!Object.hasOwn(node,'epoch')){freezeTree(node.first);freezeTree(node.second);}
 return Object.freeze(node);
}
const mixedFixture=()=>({arrangement:'columns',share:300,first:{epoch:1},
 second:{arrangement:'rows',share:700,first:{epoch:0x100000001},second:{epoch:2}}});

test('nested divider preview is scoped to its branch and preserves the committed geometry',()=>{
 const tree=freezeTree(mixedFixture());
 const base=nestedPaneGeometry(tree);
 assert.deepEqual(base.rectangles,paneRectangles(tree));
 assert.deepEqual(base.dividers,[
  {branch:tree,x:.3,y:0,length:1,extent:1},
  {branch:tree.second,x:.3,y:.7,length:.7,extent:1},
 ]);
 const preview=nestedPaneGeometry(tree,{branch:tree.second,share:400});
 assert.deepEqual(preview.dividers[0],base.dividers[0]);
 assert.deepEqual(preview.dividers[1],{...base.dividers[1],y:.4});
 assert.deepEqual(preview.rectangles.get(1),base.rectangles.get(1));
 assert.equal(preview.rectangles.get(2).y,.4);
 assert.deepEqual(nestedPaneGeometry(tree),base);
 assert.equal(nestedPaneGeometry(tree,{branch:tree.second,share:950}),null);
});

test('swap moves the active identity to the next fixed rectangle and wraps the last leaf',()=>{
 const tree=freezeTree(mixedFixture()),before=paneRectangles(tree);
 const next=swapPaneWithNext(tree,1),after=paneRectangles(next);
 assert.deepEqual([...after.keys()],[0x100000001,1,2]);
 assert.deepEqual(after.get(1),before.get(0x100000001));
 assert.deepEqual(after.get(0x100000001),before.get(1));
 assert.deepEqual(after.get(2),before.get(2));
 assert.equal(next.share,300);assert.equal(next.second.share,700);
 assert.deepEqual([...paneRectangles(swapPaneWithNext(tree,2)).keys()],[2,0x100000001,1]);
 assert.deepEqual(tree,mixedFixture());
});

test('equalize resets every recursive divider and preserves identities and already equal trees',()=>{
 const tree=freezeTree(mixedFixture()),next=equalizePaneTree(tree);
 assert.equal(next.share,500);assert.equal(next.second.share,500);
 assert.deepEqual([...paneRectangles(next).keys()],[1,0x100000001,2]);
 assert.equal(next.first,tree.first);assert.equal(equalizePaneTree(next),next);
 assert.equal(tree.share,300);assert.equal(tree.second.share,700);
});

test('directional resize finds the nearest eligible ancestor and preserves unrelated branches',()=>{
 const tree=freezeTree({arrangement:'columns',share:400,
  first:{arrangement:'columns',share:600,first:{epoch:1},second:{epoch:2}},
  second:{arrangement:'rows',share:300,first:{epoch:3},second:{epoch:4}}});
 const right=resizePaneTree(tree,2,'right');
 assert.equal(right.share,450);assert.equal(right.first,tree.first);assert.equal(right.second,tree.second);
 const left=resizePaneTree(tree,2,'left',80);
 assert.equal(left.share,400);assert.equal(left.first.share,520);assert.equal(left.second,tree.second);
 const acrossAxis=resizePaneTree(tree,4,'left');
 assert.equal(acrossAxis.share,350);assert.equal(acrossAxis.second,tree.second);
 const up=resizePaneTree(tree,4,'up');
 assert.equal(up.share,400);assert.equal(up.second.share,250);assert.equal(up.first,tree.first);
 assert.equal(resizePaneTree(tree,1,'left'),tree);
 assert.equal(resizePaneTree(tree,3,'up'),tree);
 assert.equal(resizePaneTree(tree,3,'down').second.share,350);
 assert.deepEqual([...paneRectangles(right).keys()],[1,2,3,4]);
});

test('resize clamps at core bounds without unexpectedly moving an outer divider',()=>{
 const tree=freezeTree({arrangement:'columns',share:500,
  first:{arrangement:'columns',share:890,first:{epoch:1},second:{epoch:2}},second:{epoch:3}});
 const capped=resizePaneTree(tree,1,'right',50);
 assert.equal(capped.share,500);assert.equal(capped.first.share,900);
 assert.equal(resizePaneTree(capped,1,'right'),capped);
 const minimum=resizePaneTree(tree,2,'left',800);
 assert.equal(minimum.first.share,100);assert.equal(minimum.share,500);
 assert.equal(resizePaneTree(minimum,2,'left'),minimum);
});

test('new transforms fail closed for malformed trees or arguments and retain single-leaf no-ops',()=>{
 const leaf=Object.freeze({epoch:0x100000001});
 assert.equal(swapPaneWithNext(leaf,leaf.epoch),leaf);
 assert.equal(equalizePaneTree(leaf),leaf);
 assert.equal(resizePaneTree(leaf,leaf.epoch,'left'),leaf);
 for(const tree of [null,{epoch:0},{arrangement:'rows',share:901,first:{epoch:1},second:{epoch:2}},
  {arrangement:'rows',share:500,first:{epoch:1},second:{epoch:1}}]){
  assert.equal(swapPaneWithNext(tree,1),null);assert.equal(equalizePaneTree(tree),null);assert.equal(resizePaneTree(tree,1,'up'),null);
 }
 const tree=mixedFixture();
 assert.equal(swapPaneWithNext(tree,99),null);assert.equal(resizePaneTree(tree,99,'left'),null);
 assert.equal(resizePaneTree(tree,1,'diagonal'),null);
 for(const step of [0,-1,801,1.5,NaN,Infinity])assert.equal(resizePaneTree(tree,1,'right',step),null);
});

test('presets tile two to eight panes without gaps, overlap, reordered peers or accumulating rounding',()=>{
  let tree=retainedPaneTree([1,2],'horizontal');
  for(let n=2;n<=8;n++){
    if(n>2)tree=splitPaneTree(tree,n-1,n,'rows');
    const keys=[...paneRectangles(tree).keys()];
    for(const active of keys){
      for(const preset of ['columns','rows','grid','main_left','main_top']){
        const next=arrangePaneTree(freezeTree(tree),active,preset);
        const rectangles=paneRectangles(next),boxes=[...rectangles.values()];
        const main=preset.startsWith('main_');
        assert.deepEqual([...rectangles.keys()],main?[active,...keys.filter(k=>k!==active)]:keys);
        assert.equal(arrangePaneTree(next,active,preset),next,'a repeated preset does no work');
        assert.deepEqual(arrangePaneTree(next,active,'previous',tree),tree);
        assert(Math.abs(boxes.reduce((area,r)=>area+r.width*r.height,0)-1)<1e-9);
        for(const [index,box] of boxes.entries()){
          assert(box.width>0&&box.height>0);
          for(const other of boxes.slice(index+1)){
            const overlap=axis=>Math.min(box[axis]+box[axis==='x'?'width':'height'],other[axis]+other[axis==='x'?'width':'height'])-Math.max(box[axis],other[axis]);
            assert(overlap('x')<1e-9||overlap('y')<1e-9);
          }
          if(preset==='columns')assert(Math.abs(box.width-1/n)<.001&&box.height===1);
          if(preset==='rows')assert(Math.abs(box.height-1/n)<.001&&box.width===1);
        }
        if(main)assert.equal(rectangles.get(active)[preset==='main_left'?'width':'height'],.6);
        if(preset==='grid'){
          const counts=Array.from(new Set(boxes.map(r=>r.y)),y=>boxes.filter(r=>r.y===y).length);
          assert.equal(counts.length,Math.round(Math.sqrt(n)));
          assert(Math.max(...counts)-Math.min(...counts)<=1);
        }
      }
    }
  }
});

test('Previous requires exactly the retained local and SSH identities and a valid layout',()=>{
  const tree=freezeTree(mixedFixture());
  const top=arrangePaneTree(tree,0x100000001,'main_top');
  assert.equal(top.first.epoch,0x100000001);
  assert.equal(arrangePaneTree(top,1,'previous',tree),tree);
  for(const other of [null,{epoch:1},retainedPaneTree([1,2],'horizontal'),retainedPaneTree([1,2,3],'horizontal',true),
      {...tree,share:90},{...tree,second:{epoch:1}}])
    assert.equal(arrangePaneTree(top,1,'previous',other),null);
  assert.equal(arrangePaneTree(tree,7,'columns'),null);
  assert.equal(arrangePaneTree(tree,1,'other'),null);
  assert.equal(arrangePaneTree({epoch:2},2,'rows'),null);
});

test('explicit swaps move only the two requested identities and keep all split boundaries',()=>{
  const source=freezeTree(mixedFixture());
  const before=paneRectangles(source);
  for(const left of before.keys())for(const right of before.keys()){
    const next=swapPanes(source,left,right);
    if(left===right)assert.equal(next,source);
    const after=paneRectangles(next);
    for(const [key,box] of before)assert.deepEqual(after.get(key===left?right:key===right?left:key),box);
    assert.deepEqual(swapPanes(next,right,left),source);
  }
  assert.equal(swapPanes(source,1,999),null);
  assert.equal(swapPanes(source,999,1),null);
  assert.equal(swapPanes(null,1,1),null);
});
