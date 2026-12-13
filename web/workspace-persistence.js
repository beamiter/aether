// Pure workspace split-tree serialization/deserialization helpers.

export function encodeWorkspaceTree(node, ids) {
  return Object.hasOwn(node, 'epoch')
    ? {viewId: ids.get(node.epoch)}
    : {
      arrangement: node.arrangement,
      share: node.share,
      first: encodeWorkspaceTree(node.first, ids),
      second: encodeWorkspaceTree(node.second, ids),
    };
}

export function decodeWorkspaceTree(node, runtime) {
  return Object.hasOwn(node, 'viewId')
    ? {epoch: runtime.get(node.viewId)}
    : {
      arrangement: node.arrangement,
      share: node.share,
      first: decodeWorkspaceTree(node.first, runtime),
      second: decodeWorkspaceTree(node.second, runtime),
    };
}
