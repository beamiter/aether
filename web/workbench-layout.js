// Logical CSS pixels. A temporarily constrained surface never changes the
// user's preferred width. The terminal must still have room for a useful grid.
const clamp = (n, low, high) => Math.min(high, Math.max(low, n));
export const limits = {sidebar: [180, 480], session: [260, 520], chat: [320, 720]};

export function savedWidth(value, side) {
  const [min, max] = limits[side];
  return typeof value === 'string' && /^\d{3}$/.test(value) && Number(value) >= min && Number(value) <= max ? Number(value) : null;
}

function useDrawer(width,inspector,chatOpen,alternate) {
  // A fixed sidebar can leave a fullscreen CLI with fewer than 40 columns
  // at tablet widths. Keep it available as a drawer during that screen only.
  return width < (inspector ? 920 : chatOpen ? 980 : alternate ? 960 : 700);
}

// ResizeObserver reports the initial size even when startup already measured
// it. Compare the inline value, not computed style or a cached viewport size.
export function setPixelVariable(element, name, pixels) {
  const value = pixels + 'px';
  if (element.style.getPropertyValue?.(name) !== value) element.style.setProperty(name,value);
}

function setAria(element, name, value) {
  if (element.getAttribute(name) !== value) element.setAttribute(name,value);
}

function setHidden(element, hidden) {
  if (element.hidden !== hidden) element.hidden = hidden;
}

export function workbenchWidths(width, {sidebar, session, collapsed, inspector, chat, chatOpen = false, alternate = false}) {
  const nav = !collapsed;
  const drawer = useDrawer(width,inspector,chatOpen,alternate);
  const right = inspector ? 'session' : chatOpen ? 'chat' : null;
  const [min,max] = limits[right ?? 'session'];
  const floor = nav && !drawer ? 180 : 0;
  const room = width - (drawer && right ? 420 : 480);
  const overlay = !!right && room < floor + min;
  const available = overlay ? width - 10 : room - floor;
  const target = inspector ? session ?? 360 : chat ?? Math.round(clamp(width * .32, 360, 460));
  const detail = right ? clamp(target,min,Math.min(max,available)) : 0;
  const sidebarMax = Math.min(480, drawer ? width - 12 : room - (overlay ? 0 : detail));
  const preferred = sidebar ?? clamp(Math.round(width * .24), 252, 292);
  const navigation = nav ? Math.max(0, clamp(preferred, 180, sidebarMax)) : 0;
  return {navigation, detail: Math.max(0, detail), drawer, overlay,
    sidebarMax: Math.max(180, sidebarMax), sessionMax: clamp(available,...limits.session),
    chatMax: clamp(available,...limits.chat)};
}

export function installGrip(handle, {measure, apply, reversed = false}) {
  let drag = null;
  const sign = reversed ? -1 : 1;
  function position(event) {
    if (!Number.isFinite(event.clientX)) return drag.value;
    if (event.clientX === drag.start) return drag.original;
    const {min, max} = measure();
    return clamp(Math.round(drag.width + sign * (event.clientX - drag.start)), min, max);
  }
  function finish(event, cancel = false) {
    if (!drag || event?.pointerId !== undefined && event.pointerId !== drag.id) return;
    const {id, original} = drag;
    const value = event?.type === 'pointerup' ? position(event) : drag.value;
    drag = null;
    delete handle.dataset.dragging;
    if (handle.hasPointerCapture?.(id)) handle.releasePointerCapture(id);
    apply(cancel ? original : value, !cancel);
  }
  handle.addEventListener('pointerdown', event => {
    if (event.button !== 0 || !event.isPrimary || drag || handle.hidden || !Number.isFinite(event.clientX)) return;
    const {width, preferred} = measure();
    try { handle.setPointerCapture(event.pointerId); } catch { return; }
    event.preventDefault(); // Keep keyboard ownership with the current PTY.
    drag = {id:event.pointerId, start:event.clientX, width, original:preferred, value:preferred};
    handle.dataset.dragging = 'true';
  });
  handle.addEventListener('pointermove', event => {
    if (!drag || drag.id !== event.pointerId) return;
    if (event.buttons === 0) { finish(event); return; }
    const value = position(event);
    if (value === drag.value) return;
    drag.value = value;
    apply(drag.value, false);
  });
  for (const name of ['pointerup', 'lostpointercapture']) handle.addEventListener(name, finish);
  handle.addEventListener('pointercancel', event => finish(event, true));
  const doc = handle.ownerDocument;
  doc.defaultView.addEventListener('blur', () => finish());
  doc.addEventListener('pointerout', event => {
    if (!event.relatedTarget) finish(event);
  });
  doc.addEventListener('keydown', event => {
    if (!drag || event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    finish(null, true);
  }, true);
  handle.addEventListener('dblclick', event => { event.preventDefault(); apply(null, true); });
  handle.addEventListener('keydown', event => {
    if (drag || event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey || event.isComposing || event.keyCode === 229 ||
        !['ArrowLeft','ArrowRight','Home','End','Enter'].includes(event.key)) return;
    event.preventDefault();
    const {width,min,max} = measure();
    const step = sign * (event.shiftKey ? 32 : 8);
    const value = {ArrowLeft:width-step, ArrowRight:width+step, Home:min, End:max, Enter:null}[event.key];
    apply(value === null ? null : clamp(Math.round(value), min, max), true);
  });
  return {end: () => finish()};
}

export function installWorkbenchLayout(document, {read, write, requestFit, focusTerminal, holdKey}) {
  const byId = id => document.getElementById(id);
  const win = document.defaultView;
  const root = byId('terminal-content');
  const stage = byId('terminal-stage');
  const sidebar = byId('terminal-sidebar'), inspector = byId('session-tools'), dock = byId('api-dock');
  const toggle = byId('terminal-sidebar-toggle');
  const grips = {sidebar:byId('sidebar-resize'),session:byId('session-resize'),chat:byId('chat-resize')};
  const preferred = {};
  let collapsed = read('aether.sidebar-hidden') === '1', transient = false, dimensions;
  for (const side of Object.keys(grips)) preferred[side] = savedWidth(read(`aether.${side}-width`), side);
  const inspecting = () => inspector.open && inspector.hasAttribute('data-docked');
  const chatting = () => dock.hasAttribute('data-docked') && !inspecting();
  let alternate = false;
  const sidebarInUse = () => !sidebar.hidden && (sidebar.contains(document.activeElement) ||
    document.activeElement === grips.sidebar || !!grips.sidebar.dataset.dragging);
  function setAlternateScreen(active) {
    if (active === alternate) return;
    const width = root.clientWidth, shown = inspecting(), chatOpen = chatting();
    const previous = useDrawer(width,shown,chatOpen,alternate);
    alternate = active;
    if (previous === useDrawer(width,shown,chatOpen,alternate)) return;
    // Do not hide the sidebar under an active search or resize operation.
    transient = sidebarInUse();
    applyLayout(width);
    requestFit();
  }

  function layout() {
    const width = root.clientWidth;
    if (width && dimensions && !dimensions.drawer && useDrawer(width,inspecting(),chatting(),alternate))
      transient = sidebarInUse();
    applyLayout(width);
  }

  function applyLayout(width) {
    if (!width) return;
    const shown = inspecting();
    const chatOpen = chatting();
    const narrow = useDrawer(width,shown,chatOpen,alternate);
    // Widening the window must not hide a search in progress. Keep it
    // temporary when the desktop preference is to hide the sidebar.
    if (!narrow) transient = transient && collapsed && sidebarInUse();
    const hidden = !transient && (narrow || collapsed);
    dimensions = workbenchWidths(width, {...preferred, collapsed:hidden, inspector:shown, chatOpen, alternate});
    const {navigation,detail,drawer,overlay} = dimensions;
    setHidden(sidebar,hidden);
    setHidden(grips.sidebar,hidden);
    setAria(toggle,'aria-expanded',String(!hidden));
    stage.classList.toggle('sidebar-drawer',drawer);
    inspector.classList.toggle('session-overlay',shown && overlay);
    dock.classList.toggle('chat-overlay',chatOpen && overlay);
    setHidden(dock,!chatOpen);
    setHidden(grips.chat,!chatOpen || overlay);
    setPixelVariable(root,'--sidebar-size',navigation);
    setPixelVariable(root,'--session-size',shown ? detail : 0);
    setPixelVariable(root,'--chat-size',chatOpen ? detail : 0);
    setPixelVariable(root,'--session-inset',overlay ? 0 : detail);
    for (const [side, handle] of Object.entries(grips)) {
      const now = side === 'sidebar' ? navigation : detail;
      if (!now || (side === 'session' && !shown) || (side === 'chat' && !chatOpen)) continue;
      setAria(handle,'aria-valuemin',String(Math.min(now, limits[side][0])));
      setAria(handle,'aria-valuemax',String(dimensions[side+'Max']));
      setAria(handle,'aria-valuenow',String(now));
      setAria(handle,'aria-valuetext',`${now} pixels`);
    }
  }

  const handles = {};
  for (const [side,handle] of Object.entries(grips)) {
    handles[side] = installGrip(handle, {
      reversed: side !== 'sidebar',
      measure: () => ({width: side === 'sidebar' ? dimensions.navigation : dimensions.detail,
        preferred:preferred[side], min:limits[side][0], max:dimensions[side+'Max']}),
      apply(value,save) {
        preferred[side] = value;
        if (save) write(`aether.${side}-width`, value === null ? '' : String(value));
        layout();
        if (save) requestFit();
      },
    });
  }
  function hideOverlay() {
    if (inspecting() && dimensions?.overlay) {
      inspector.open = false;
      layout();
    }
  }

  function show(visible) {
    handles.sidebar.end();
    const width = root.clientWidth;
    const restore = !visible && (sidebarInUse() || transient &&
      (document.activeElement === toggle || document.activeElement === document.body));
    if (transient || useDrawer(width,inspecting(),chatting(),alternate)) transient = visible;
    else {
      collapsed = !visible;
      write('aether.sidebar-hidden', collapsed ? '1' : '0');
    }
    applyLayout(width);
    requestFit();
    if (restore) focusTerminal();
    else if (visible && transient && !sidebarInUse()) sidebar.focus({preventScroll:true});
    return restore;
  }

  toggle.addEventListener('click', () => {
    if (byId('terminal-panel').hidden) {
      byId('terminal-tab').click();
      show(true);
    } else show(sidebar.hidden);
  });
  inspector.addEventListener('toggle', () => {
    if (!inspector.open) {
      handles.session.end();
      delete inspector.dataset.docked;
    }
    layout();
  });
  document.addEventListener('pointerdown', event => {
    if (!transient || sidebar.contains(event.target) || toggle.contains(event.target) ||
        grips.sidebar.contains(event.target) || event.target.closest('dialog')) return;
    show(false);
  }, true);
  document.addEventListener('keydown', event => {
    if (!transient || event.key !== 'Escape' || event.defaultPrevented || event.repeat ||
        event.isComposing || event.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey ||
        !(sidebar.contains(event.target) || event.target === grips.sidebar)) return;
    event.preventDefault();
    holdKey?.(event);
    show(false);
  });
  win.addEventListener('resize',layout);
  new win.ResizeObserver(layout).observe(root);
  layout();
  return {show, layout, hideOverlay, setAlternateScreen, endChatResize:handles.chat.end,
    chatOverlay:() => chatting() && !!dimensions?.overlay,
    dismissDrawer() { return transient && show(false); }};
}
