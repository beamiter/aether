import {paneRectangles} from './pane-geometry.js';

// Local native epochs occupy u32. Remote keys are geometry identities only and
// never cross an IPC boundary or enter the local saved-layout serializer.
export function mixedPaneKeys() {
  const remotes = new Map();
  let serial = 0xffffffff;
  return {
    remote(id) {
      if (!remotes.has(id)) remotes.set(id,++serial);
      return remotes.get(id);
    },
    view(key) { return [...remotes].find(([,value]) => value === key)?.[0] ?? null; },
    remoteKey(key) { return key > 0xffffffff; },
  };
}

export function mixedTree(tree, keys) {
  return [...(paneRectangles(tree)?.keys() ?? [])].some(key => keys.remoteKey(key));
}

// An outstanding frame belongs to one exact binding. Retiring a slot clears its
// canvas immediately and prevents any late response from painting its successor.
export function passiveMixedFrames({request,paint,clear,accept,onError=()=>{}}) {
  let bindings = [], busy = false;
  const paintedRevisions = new Map();
  return {
    reconcile(next) {
      if (!Array.isArray(next) || next.length > 7 || new Set(next.map(x => x.key)).size !== next.length) throw Error('Invalid mixed pane bindings');
      const retained = next.map(binding => bindings.find(old => old.key === binding.key &&
        old.canvas === binding.canvas && old.owner.session === binding.owner.session &&
        old.owner.epoch === binding.owner.epoch && old.owner.generation === binding.owner.generation) ?? binding);
      for (const old of bindings) if (!retained.includes(old)) {
        paintedRevisions.delete(old);
        clear(old.canvas);
      }
      bindings = retained;
      return bindings;
    },
    async poll() {
      if (busy) return;
      busy = true;
      try {
        await Promise.allSettled(bindings.map(async binding => {
          try {
            const reply = await request(binding,paintedRevisions.get(binding));
            if (!bindings.includes(binding)) return;
            const frame = accept(reply,binding);
            if (frame && bindings.includes(binding)) {
              paint(binding.canvas,frame);
              paintedRevisions.set(binding,frame.revision);
            }
          } catch (error) { if (bindings.includes(binding)) onError(error,binding); }
        }));
      } finally { busy = false; }
    },
    clear() {
      for (const binding of bindings) clear(binding.canvas);
      paintedRevisions.clear();
      bindings = [];
    },
  };
}
