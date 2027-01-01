import {holdReviewKey} from './shortcut-settings.js';
import {workspaceView} from './workspace-views.js';

const preference = 'aether.chat-placement';
const lastId = 'aether.chat-last-id';

export function useChatDock(mode, width) {
  return mode === 'right' || mode === 'hidden' || (mode !== 'center' && width >= 980);
}

// Move the same native-backed editor only on an explicit layout change.
// Resizing, input composition, hiding a tool or showing the inspector must
// never create a second draft controller or acquire a second API lease.
export function installChatDock(document, {read,write,requestFit,focusWorkspace,layout,closeCenter,showCenter,refresh,newChat,holdKey}) {
  const get = id => document.getElementById(id);
  const dock = get('api-dock'), content = get('terminal-content');
  const section = get('workspace-api'), marker = get('chat-already-docked');
  const title = get('chat-dock-heading'), inspector = get('session-tools');
  const body = get('chat-dock-body'), rail = get('workspace-chat-open');
  const thread = get('chat-thread'), draft = get('chat-draft');
  const history = get('chat-history'), block = get('chat-block');
  const current = () => workspaceView(document,'Api')?.current();
  const atEnd = node => node.scrollHeight - node.clientHeight - node.scrollTop < 8;
  let mode = read(preference), remembered, position, reading;
  // Toolbar clicks can move focus before the editor changes parents.
  section.addEventListener('focusin',({target}) => {
    reading = thread.contains(target) ? thread :
      get('chat-find-bar').contains(target) ? get('chat-find-query') : null;
  });

  // Closing Find moves focus to its toggle. GTK can restart the same
  // Escape after Shift comes up, in both the center and docked view.
  section.addEventListener('keydown',event => {
    if (event.key === 'Escape' && event.defaultPrevented && !event.repeat && !event.isComposing &&
        event.keyCode !== 229 && document.activeElement === get('chat-find')) holdKey?.(event);
  });

  // Moving the editor resets both native scroll offsets. Anchor to a visible
  // message across wrapping changes without retaining discarded messages.
  function capture() {
    const id = current();
    if (!id || !thread.clientHeight) return;
    const {top,bottom} = thread.getBoundingClientRect();
    const tail = atEnd(thread);
    const match = history.querySelector('.chat-match-current mark');
    let row;
    if (tail) {
      // Only anchor the bottom when Chat suspends automatic tail following.
      if (!block.hidden) row = block;
      else if (!get('chat-latest').hidden || match) row = history.lastElementChild;
    } else {
      const hit = match?.getBoundingClientRect();
      row = hit && hit.bottom > top && hit.top < bottom ? match :
        [block, ...history.children, get('chat-live'), get('chat-recovery')]
          .find(item => item.getBoundingClientRect().bottom > top);
    }
    // Keep an end caret visible after wrapping unless the writer scrolled up.
    const draftTop = draft.selectionStart === draft.textLength && atEnd(draft) ? null : draft.scrollTop;
    position = {id, tail, anchor:row && new WeakRef(row), offset:row && top - row.getBoundingClientRect().top,
      draftTop, start:draft.selectionStart, end:draft.selectionEnd};
  }
  function restorePosition() {
    const saved = position;
    position = null;
    if (!saved || saved.id !== current()) return;
    const row = saved.anchor?.deref();
    if (row && thread.contains(row)) {
      const box = row.getBoundingClientRect();
      if (saved.tail && (row === block || row === history.lastElementChild)) thread.scrollTop = thread.scrollHeight;
      else if (box.height) thread.scrollTop += Math.round(box.top - thread.getBoundingClientRect().top +
        Math.min(saved.offset, box.height - 1));
    }
    if (saved.start === draft.selectionStart && saved.end === draft.selectionEnd) {
      draft.scrollTop = saved.draftTop ?? draft.scrollHeight;
    }
  }
  const mounted = () => dock.hasAttribute('data-docked');
  const visible = () => mounted() && !dock.hidden && !get('terminal-panel').hidden;
  const preferred = () => useChatDock(mode,content.clientWidth);
  function save(value) {
    mode = value;
    write(preference,value);
  }
  function remember() {
    const id = current();
    if (!id || position && position.id !== id) reading = position = null;
    if (!mounted()) return;
    if (id === remembered) return;
    remembered = id;
    write(lastId, id ?? '');
  }
  function update() {
    layout.layout();
    requestFit();
    refresh();
  }
  function focus() {
    const target = get('chat-view').hidden ? get('chat-new') : reading?.getClientRects().length ? reading : draft;
    if (!target.disabled && !target.hidden) {
      target.focus({preventScroll:true});
      target.scrollIntoView({block:'nearest',inline:'nearest'});
    } else title.focus({preventScroll:true});
  }
  function show(restore = false) {
    if (section.hidden) return;
    if (!mounted()) capture();
    if (!restore) {
      layout.dismissDrawer();
      if (inspector.open) inspector.open = false;
      closeCenter(false);
    }
    if (!mounted()) {
      body.append(section);
      marker.hidden = false;
      dock.setAttribute('data-docked','');
      section.open = true;
      if (!restore) save('right');
    }
    remember();
    update();
    restorePosition();
    if (!restore) title.focus({preventScroll:true});
    return title;
  }
  function unmount(expand) {
    if (!mounted()) return;
    capture();
    layout.endChatResize();
    dock.removeAttribute('data-docked');
    dock.hidden = true;
    marker.hidden = true;
    marker.after(section);
    if (!expand) section.open = false;
    save(expand ? 'center' : 'hidden');
    update();
  }
  function hide(restore = true) {
    if (!mounted()) return;
    unmount(false);
    if (restore) focusWorkspace();
  }
  get('chat-pin').addEventListener('click',() => { if (show()) focus(); });
  get('chat-expand').addEventListener('click',() => {
    unmount(true);
    if (showCenter()) {
      restorePosition();
      focus();
    }
  });
  get('chat-hide').addEventListener('click',() => hide());
  get('chat-dock-new').addEventListener('click',newChat);
  marker.addEventListener('click',() => { if (show()) focus(); });
  document.addEventListener('aether-workspace-catalog-changed',remember);
  inspector.addEventListener('toggle',refresh);
  document.addEventListener('pointerdown',event => {
    if (layout.chatOverlay() && event.target.closest?.('#terminal-panes,.terminal-toolbar,#workspace-group-tabs')) hide(false);
  },true);
  dock.addEventListener('keydown',event => {
    if (event.key === 'Enter' && event.target === get('chat-hide')) holdReviewKey(event,holdKey);
    if (event.key !== 'Escape' || event.repeat || event.defaultPrevented || event.isComposing ||
        event.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey ||
        event.target.closest('input, select, dialog, [contenteditable]')) return;
    event.preventDefault();
    holdKey?.(event);
    if (layout.chatOverlay()) hide();
    else focusWorkspace();
  });
  return {visible, preferred, show, hide, focus,
    restore(allowed) {
      if (allowed && mode === 'right' && content.clientWidth >= 740) show(true);
    },
    dismissOverlay() { if (layout.chatOverlay()) hide(false); },
    refresh() {
      const shown = visible() || get('terminal-tools').dataset.center === section.id;
      rail.setAttribute('aria-pressed',String(shown));
      rail.setAttribute('aria-expanded',String(shown));
    },
  };
}
