import {workspaceView} from './workspace-views.js';

const preference = 'aether.chat-placement';
const lastId = 'aether.chat-last-id';

export function useChatDock(mode, width) {
  return mode === 'right' || mode === 'hidden' || (mode !== 'center' && width >= 980);
}

// Move the same native-backed editor only on an explicit layout change.
// Resizing, input composition, hiding a tool or showing the inspector must
// never create a second draft controller or acquire a second API lease.
export function installChatDock(document, {read,write,requestFit,focusWorkspace,layout,closeCenter,showCenter,refresh,newChat}) {
  const get = id => document.getElementById(id);
  const dock = get('api-dock'), content = get('terminal-content');
  const section = get('workspace-api'), marker = get('chat-already-docked');
  const title = get('chat-dock-heading'), inspector = get('session-tools');
  const body = get('chat-dock-body'), rail = get('workspace-chat-open');
  let mode = read(preference), remembered;
  const mounted = () => dock.hasAttribute('data-docked');
  const visible = () => mounted() && !dock.hidden && !get('terminal-panel').hidden;
  const preferred = () => useChatDock(mode,content.clientWidth);
  function save(value) {
    mode = value;
    write(preference,value);
  }
  function remember() {
    if (!mounted()) return;
    const id = workspaceView(document,'Api')?.current();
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
    const target = get('chat-view').hidden ? get('chat-new') : get('chat-draft');
    if (!target.disabled && !target.hidden) target.focus({preventScroll:true});
    else title.focus({preventScroll:true});
  }
  function show(restore = false) {
    if (section.hidden) return;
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
    if (!restore) title.focus({preventScroll:true});
    return title;
  }
  function unmount(expand) {
    if (!mounted()) return;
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
    if (showCenter()) focus();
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
    if (event.key !== 'Escape' || event.repeat || event.defaultPrevented || event.isComposing ||
        event.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey ||
        event.target.closest('input, select, dialog, [contenteditable]')) return;
    event.preventDefault();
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
