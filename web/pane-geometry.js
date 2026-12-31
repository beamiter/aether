// Split names describe the arrangement, not the divider. The Rust core's
// Vertical divider maps to columns; legacy Aether's vertical maps to rows.
const half = 500;
const split = (arrangement, first, second, share = half) => ({arrangement, first, second, share});
const leaf = epoch => ({epoch});

export function retainedPaneTree(ordered, legacyAxis, three = false) {
  if (!Array.isArray(ordered) || ordered.length !== (three ? 3 : 2) ||
      new Set(ordered).size !== ordered.length ||
      ordered.some(epoch => !Number.isSafeInteger(epoch) || epoch < 1)) return null;
  const [a,b,c] = ordered.map(leaf);
  return three ? split('columns', a, split('rows', b, c)) :
    split(legacyAxis === 'vertical' ? 'rows' : 'columns', a, b);
}

// Geometry is normalized to the viewport. Shares are integer thousandths
// of the parent rectangle and are bounded at 10% from either edge.
function layoutPaneTree(tree, dividers = null, preview = null) {
  const rectangles = new Map();
  let remaining = 15; // At most eight visible leaves.
  function visit(node, x, y, width, height) {
    if (--remaining < 0 || !node || typeof node !== 'object') return false;
    if (Object.hasOwn(node,'epoch')) {
      if (!Number.isSafeInteger(node.epoch) || node.epoch < 1 || rectangles.has(node.epoch)) return false;
      rectangles.set(node.epoch, {x,y,width,height});
      return rectangles.size <= 8;
    }
    const {arrangement, first, second} = node;
    const share = preview?.branch === node ? preview.share : node.share;
    if (!Number.isInteger(share) || share < 100 || share > 900) return false;
    if (arrangement === 'columns') {
      const cut = width * share / 1000;
      dividers?.push({branch:node,x:x+cut,y,length:height,extent:width});
      return visit(first,x,y,cut,height) && visit(second,x+cut,y,width-cut,height);
    }
    if (arrangement === 'rows') {
      const cut = height * share / 1000;
      dividers?.push({branch:node,x,y:y+cut,length:width,extent:height});
      return visit(first,x,y,width,cut) && visit(second,x,y+cut,width,height-cut);
    }
    return false;
  }
  return visit(tree,0,0,1,1) ? rectangles : null;
}

export function paneRectangles(tree) {
  return layoutPaneTree(tree);
}

export function nestedPaneGeometry(tree, preview = null) {
  const dividers = [];
  const rectangles = layoutPaneTree(tree, dividers, preview);
  return rectangles ? {rectangles,dividers} : null;
}

export function directionalPaneNeighbor(tree, active, direction, available) {
  const horizontal = direction === 'left' || direction === 'right';
  if (!horizontal && direction !== 'up' && direction !== 'down') return null;
  const positive = direction === 'right' || direction === 'down';
  const rectangles = paneRectangles(tree), anchor = rectangles?.get(active);
  if (!anchor) return null;
  const axis = horizontal ? 'x' : 'y', extent = horizontal ? 'width' : 'height';
  const cross = horizontal ? 'y' : 'x', span = horizontal ? 'height' : 'width';
  const center = rect => rect[cross] + rect[span] / 2;
  const end = rect => rect[axis] + rect[extent];
  let selected = null;
  for (const [epoch,rect] of rectangles) {
    if (epoch === active || (available && !available(epoch))) continue;
    const gap = positive ? rect[axis] - end(anchor) : anchor[axis] - end(rect);
    const overlap = Math.min(anchor[cross]+anchor[span],rect[cross]+rect[span]) -
      Math.max(anchor[cross],rect[cross]);
    const tolerance = 1e-9;
    if (gap < -tolerance || overlap <= tolerance) continue;
    const offset = Math.abs(center(rect)-center(anchor));
    // Like the shared layout core: nearest edge, greatest shared edge,
    // then nearest perpendicular center. The fixed L retains its top tie.
    if (!selected || gap < selected.gap-tolerance ||
        (Math.abs(gap-selected.gap)<=tolerance && (overlap > selected.overlap+tolerance ||
         (Math.abs(overlap-selected.overlap)<=tolerance && offset < selected.offset-tolerance)))) {
      selected = {epoch,gap,overlap,offset};
    }
  }
  // Equal candidates retain first child order (top-right wins from the
  // L preview's spanning left pane); corner contact isn't a neighbor.
  return selected?.epoch ?? null;
}

export function mapPaneTree(tree, map) {
  if (!paneRectangles(tree)) return null;
  const visit = node => Object.hasOwn(node,'epoch') ? {epoch:map(node.epoch)} :
    {...node,first:visit(node.first),second:visit(node.second)};
  const result=visit(tree);
  return paneRectangles(result) ? result : null;
}

export function splitPaneTree(tree, target, added, arrangement, before = false) {
  if (!['rows','columns'].includes(arrangement) || !paneRectangles(tree)?.has(target) ||
      paneRectangles(tree).has(added)) return null;
  const visit = node => Object.hasOwn(node,'epoch') ?
    (node.epoch===target ? (before?split(arrangement,leaf(added),node):split(arrangement,node,leaf(added))) : node) :
    {...node,first:visit(node.first),second:visit(node.second)};
  const result=visit(tree);
  return paneRectangles(result) ? result : null;
}

export function removePaneTree(tree, target) {
  if (!paneRectangles(tree)?.has(target)) return tree;
  const visit = node => {
    if (Object.hasOwn(node,'epoch')) return node.epoch===target ? null : node;
    const first=visit(node.first),second=visit(node.second);
    return first&&second ? {...node,first,second} : first??second;
  };
  return visit(tree);
}

// Identity moves between fixed leaf rectangles. The selected PTY keeps its ID,
// so its focus follows it without replacing a shell or changing split shares.
export function swapPaneWithNext(tree, active) {
  const rectangles=paneRectangles(tree);
  if(!rectangles?.has(active))return null;
  const ordered=[...rectangles.keys()];
  if(ordered.length<2)return tree;
  const next=ordered[(ordered.indexOf(active)+1)%ordered.length];
  return swapPanes(tree,active,next);
}

export function swapPanes(tree, active, target) {
  const rectangles=paneRectangles(tree);
  if(!rectangles?.has(active)||!rectangles.has(target))return null;
  if(active===target)return tree;
  return mapPaneTree(tree,value=>value===active?target:value===target?active:value);
}

export function equalizePaneTree(tree) {
  if(!paneRectangles(tree))return null;
  const visit=node=>{
    if(Object.hasOwn(node,'epoch'))return node;
    const first=visit(node.first),second=visit(node.second);
    return node.share===half&&first===node.first&&second===node.second?node:
      {...node,share:half,first,second};
  };
  return visit(tree);
}

// Select the nearest ancestor with a divider on the requested side. A nested
// split on the other axis, or with no boundary on that side, is skipped. Once
// selected, a clamped divider never redirects the gesture to a farther split.
export function resizePaneTree(tree, active, direction, step = 50) {
  const horizontal=direction==='left'||direction==='right';
  if((!horizontal&&direction!=='up'&&direction!=='down')||
      !Number.isInteger(step)||step<1||step>800||!paneRectangles(tree)?.has(active))return null;
  const path=[];
  const find=node=>{
    if(Object.hasOwn(node,'epoch'))return node.epoch===active;
    for(const branch of ['first','second']){
      path.push({node,branch});
      if(find(node[branch]))return true;
      path.pop();
    }
    return false;
  };
  find(tree);
  const positive=direction==='right'||direction==='down';
  for(let index=path.length-1;index>=0;index--){
    const {node,branch}=path[index];
    if(node.arrangement!==(horizontal?'columns':'rows')||branch!==(positive?'first':'second'))continue;
    const share=Math.max(100,Math.min(900,node.share+(positive?step:-step)));
    if(share===node.share)return tree;
    let result={...node,share};
    for(let parent=index-1;parent>=0;parent--){
      const entry=path[parent];result={...entry.node,[entry.branch]:result};
    }
    return result;
  }
  return tree;
}

// Divide by leaf count instead of repeatedly halving the remaining space.
// Use the same integer thousandths as the persisted layout. Keeping the
// tree shallow also limits the rounding error on odd counts.
function balanced(nodes,arrangement){
  if(nodes.length===1)return nodes[0];
  const mid=Math.ceil(nodes.length/2);
  return split(arrangement,balanced(nodes.slice(0,mid),arrangement),
    balanced(nodes.slice(mid),arrangement),Math.round(1000*mid/nodes.length));
}

function sameLayout(a,b){
  if(Object.hasOwn(a,'epoch'))return a.epoch===b.epoch;
  return a.arrangement===b.arrangement&&a.share===b.share&&
    sameLayout(a.first,b.first)&&sameLayout(a.second,b.second);
}

// Presets only rearrange an existing roster. In particular Previous must
// never reintroduce a closed pane or pull a pane back from another tab.
export function arrangePaneTree(tree,active,preset,previous=null){
  const panes=paneRectangles(tree);
  if(!panes?.has(active)||panes.size<2)return null;
  const keys=[...panes.keys()];
  let next;
  if(preset==='previous'){
    const saved=paneRectangles(previous);
    if(saved?.size!==keys.length||keys.some(key=>!saved.has(key)))return null;
    next=previous;
  }else if(preset==='columns'||preset==='rows'){
    next=balanced(keys.map(leaf),preset);
  }else if(preset==='main_left'||preset==='main_top'){
    const left=preset==='main_left';
    const others=keys.filter(key=>key!==active).map(leaf);
    next=split(left?'columns':'rows',leaf(active),balanced(others,left?'rows':'columns'),600);
  }else if(preset==='grid'){
    const count=Math.round(Math.sqrt(keys.length)),rows=[];
    for(let i=0;i<count;i++){
      const width=Math.ceil(keys.length/(count-i));
      rows.push(balanced(keys.splice(0,width).map(leaf),'columns'));
    }
    next=balanced(rows,'rows');
  }else return null;
  return sameLayout(tree,next)?tree:next;
}
