// Use rendered positions so wrapped titles, gaps and disabled rows still
// consume space. Even a row taller than the viewport must allow progress.
export function pageIndex(items, index, step, height, nodeFor) {
  if (!items[index]) return index;
  const origin = nodeFor(items[index]).offsetTop;
  let next = index;
  while (items[next + step]) {
    const distance = Math.abs(nodeFor(items[next + step]).offsetTop - origin);
    if (next !== index && distance > height) break;
    next += step;
  }
  return next;
}
