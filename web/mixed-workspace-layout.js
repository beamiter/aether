import {readLocalShellLayout, saveLocalShellLayout, validPaneId} from './local-layout.js';

const key = 'aether.mixed-workspace-layout.v1';
const maxBytes = 512 * 1024;
export const MAX_WORKSPACE_VIEWS = 16;
const keys = (value, names) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).every(name => names.includes(name));

// Use the existing serializer as the single authority for local v5 metadata.
function cleanLocal(local) {
  if (local === null) return null;
  if (!keys(local,['tabs','active','split','panes','tree']) || !Array.isArray(local.tabs) ||
      local.tabs.some(tab => !keys(tab,['shell','presentation','paneId','geometry','title','pinned','marked','cwd']))) {
    throw new Error('Unexpected local fields');
  }
  const values = new Map();
  const environment = {localStorage:{getItem:name => values.get(name) ?? null,
    setItem:(name,value) => values.set(name,value), removeItem:name => values.delete(name)}};
  if (!saveLocalShellLayout(local,environment)) throw new Error('Invalid local layout');
  return readLocalShellLayout(environment);
}

export function validateMixedWorkspaceLayout(value) {
  try {
    if (!keys(value,['version','local','views','order','active','tree']) || value.version !== 1 ||
        !Array.isArray(value.views) || !value.views.length || value.views.length > MAX_WORKSPACE_VIEWS) return null;
    const local = cleanLocal(value.local);
    const ids = new Set(), locals = new Set(), catalogs = new Set();
    const views = value.views.map(view => {
      if (!validPaneId(view?.id) || ids.has(view.id)) throw new Error('Invalid view identity');
      ids.add(view.id);
      if (view.kind === 'local' && keys(view,['id','kind','localIndex']) &&
          Number.isInteger(view.localIndex) && view.localIndex >= 0 &&
          view.localIndex < (local?.tabs.length ?? 0) && !locals.has(view.localIndex)) {
        locals.add(view.localIndex);
        return {id:view.id,kind:'local',localIndex:view.localIndex};
      }
      if (view.kind === 'ssh' && keys(view,['id','kind','catalogId']) &&
          validPaneId(view.catalogId) && !catalogs.has(view.catalogId)) {
        catalogs.add(view.catalogId);
        return {id:view.id,kind:'ssh',catalogId:view.catalogId};
      }
      throw new Error('Invalid view');
    });
    if (locals.size !== (local?.tabs.length ?? 0) || catalogs.size > 8 ||
        !Array.isArray(value.order) || value.order.length !== ids.size ||
        new Set(value.order).size !== ids.size || value.order.some(id => !ids.has(id)) || !ids.has(value.active)) return null;
    const leaves = new Set();
    let budget = 15;
    function tree(node) {
      if (--budget < 0) throw new Error('Tree limit');
      if (keys(node,['viewId']) && ids.has(node.viewId) && !leaves.has(node.viewId)) {
        leaves.add(node.viewId);
        return {viewId:node.viewId};
      }
      if (!keys(node,['arrangement','share','first','second']) ||
          !['rows','columns'].includes(node.arrangement) || !Number.isInteger(node.share) ||
          node.share < 100 || node.share > 900) throw new Error('Invalid tree');
      return {arrangement:node.arrangement,share:node.share,first:tree(node.first),second:tree(node.second)};
    }
    const topology = value.tree === undefined ? undefined : tree(value.tree);
    // A selected parked tab may temporarily hide a retained split tree.
    const result = {version:1,local,views,order:[...value.order],active:value.active,
      ...(topology ? {tree:topology} : {})};
    return new TextEncoder().encode(JSON.stringify(result)).length <= maxBytes ? result : null;
  } catch { return null; }
}

const localToken = environment => JSON.stringify(readLocalShellLayout(environment));

export function saveMixedWorkspaceLayout(layout, environment = globalThis) {
  try {
    const clean = layout === null ? null : validateMixedWorkspaceLayout(layout);
    if (layout !== null && !clean) return false;
    environment.localStorage.setItem(key,JSON.stringify({storageVersion:1,
      localToken:localToken(environment),layout:clean}));
    return true;
  } catch { return false; }
}

export function readMixedWorkspaceLayout(environment = globalThis) {
  try {
    const raw = environment.localStorage.getItem(key);
    if (!raw || raw.length > maxBytes * 2) return null;
    const value = JSON.parse(raw);
    if (!keys(value,['storageVersion','localToken','layout']) || value.storageVersion !== 1 ||
        value.localToken !== localToken(environment)) return null;
    return validateMixedWorkspaceLayout(value.layout);
  } catch { return null; }
}

// Resolution is data-only. Missing catalogs stay visible and disconnected.
// A caller must separately obtain native read-only restore authority.
export function resolveMixedWorkspaceLayout(layout, {localViews = [], catalogViews = []} = {}) {
  const clean = validateMixedWorkspaceLayout(layout);
  if (!clean) return null;
  return {...clean,views:clean.views.map(view => {
    const target = view.kind === 'local' ? localViews[view.localIndex] :
      catalogViews.find(entry => entry.id === view.catalogId);
    return {...view,disconnected:target === undefined,target:target ?? null};
  })};
}
