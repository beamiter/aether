import {createHeldKeys} from './shortcut-settings.js';

// One button is painted at a time. The larger surface is confined to
// unused transcript space, never to the live grid or the selection layer.
export function freeTranscriptSpace(list, panel, size, welcome = null) {
  if (!list || !panel || !Number.isFinite(size) || size <= 0 ||
      list.scrollTop || list.scrollHeight > list.clientHeight) return false;
  const bounds = list.getBoundingClientRect();
  const {bottom, right} = panel.getBoundingClientRect();
  if (bounds.width < 11 * size || Math.abs(bottom - bounds.bottom) > 2) return false;
  const last = [...list.children].reverse().find(child => !child.hidden);
  const occupied = last ? last.getBoundingClientRect().bottom : bounds.top;
  const height = 5 * size + 22;
  if (bottom - Math.max(occupied, bounds.top) >= height) return true;

  // The startup hero fills the empty transcript. Its centered card can
  // leave a clear corner even when the list itself is only padding.
  if (last || !welcome || welcome.hidden) return false;
  const hero = welcome.getBoundingClientRect();
  const card = welcome.querySelector('.welcome-card').getBoundingClientRect();
  return hero.height > 0 && card.width > 0 && bottom - hero.top >= height &&
    (bottom - card.bottom >= height || right - card.right >= 8 * size + 12);
}

export function installOrganism(document, {invoke, getOwner, protectedInput, report, focusTerminal, toggleCare}) {
  const win = document.defaultView;
  const find = id => document.querySelector('#organism-' + id);
  const full = find('full'), compact = find('compact'), inspector = find('inspector');
  const details = find('details'), reply = find('reply');
  const list = document.querySelector('#command-block-list');
  const panel = document.querySelector('#command-block-panel');
  const welcome = document.querySelector('#startup-welcome');
  const transcript = document.querySelector('#terminal-chat-transcript');
  const pane = document.querySelector('#active-pane');
  const blockRefresh = document.querySelector('#command-block-refresh');
  const media = win.matchMedia?.('(prefers-reduced-motion: reduce)');
  const reduced = () => media?.media === 'not all' ? null : media?.matches ?? null;
  const now = () => performance.now();
  const quietMs = 700, burstMs = 1800;
  let commandPromptAt = -Infinity;
  let settings = null, target = null, stamp = '', version = 0, last = null;
  let timer = null, running = false, configurePending = false, pending = false, intent = null;
  let lastInput = -Infinity, retreatUntil = 0, inputPending = false, pointer = null;
  let expandAt = null, settleMs = 0, firstPoseDeadline = 0;
  let saving = false, notice = '', enabledListeners = null;
  let inspection = null;
  const actionKeys = createHeldKeys();
  const active = () => settings && !document.hidden && document.hasFocus() ? getOwner() : null;
  const available = () => !!active();
  const reminders = () => available() && settings.care;
  const modal = () => document.querySelector('dialog[open]:not(#organism-inspector)');
  const text = (node, value) => {if (node.textContent !== value) node.textContent = value;};
  const attribute = (node, key, value) => {if (node.getAttribute(key) !== value) node.setAttribute(key, value);};
  const requestedReply = source => source && inspector.open && source === inspection?.request;
  const currentInteraction = source => !source || requestedReply(source);

  function hide() {
    if (!full.hidden) full.hidden = true;
    if (!compact.hidden) compact.hidden = true;
  }
  function stopTimer() {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  }
  function schedule(ms) {
    stopTimer();
    if (target && Number.isFinite(ms)) timer = setTimeout(refresh, Math.max(8, ms));
  }
  function room() {
    if (!settings?.expanded || !transcript.contains(list) || panel.hidden ||
        document.querySelector('#command-block-tools').open) return false;
    const size = parseFloat(win.getComputedStyle(full).fontSize);
    return freeTranscriptSpace(list, panel, size, welcome);
  }
  // The old cards can leave enough space until a long command's output arrives.
  // Keep a visible pose steady during a manual refresh.
  const awaitingBlocks = () => full.hidden && blockRefresh.disabled;
  function requestRoom() {
    // Withdraw as soon as a command needs this space, but keep the compact
    // pose through short gaps while blocks resize or a transcript reloads.
    if (!room()) {expandAt = null;return false;}
    if (awaitingBlocks()) return false;
    if (!settleMs && (!last || last.expanded)) return true;
    expandAt ??= now() + (settleMs || 250);
    if (now() < expandAt) return false;
    expandAt = null;
    settleMs = 0;
    return true;
  }
  function obscured() {
    const selecting = pointer && (pointer.dragging || now() >= retreatUntil);
    return selecting || protectedInput() || !document.getSelection().isCollapsed || modal();
  }
  function protectedNow() {
    return now() < retreatUntil || obscured();
  }
  function revealReply(message) {
    if (message !== undefined) text(reply, message);
    const top = Math.min(reply.offsetTop,
      Math.max(0, reply.offsetTop + reply.offsetHeight - details.clientHeight));
    if (details.scrollTop !== top) details.scrollTop = top;
    inspection.replyTop = details.scrollTop;
  }
  function beginInteraction() {
    if (!inspector.open) return null;
    // A reminder save can settle after a later gesture in the same dialog.
    inspection.request = {};
    return inspection.request;
  }
  function unavailable(source) {
    if (requestedReply(source)) revealReply('Companion unavailable.');
    else if (!source && inspector.open && inspection.replyTop === undefined) text(reply, 'Companion unavailable.');
  }
  function updateInspector(view = last, reveal = false) {
    if (!inspector.open) return;
    const care = find('care-toggle'), snooze = find('snooze');
    attribute(care, 'aria-pressed', String(settings.care));
    // Preserve keyboard focus while the preference is being saved.
    attribute(care, 'aria-disabled', String(saving));
    attribute(care, 'aria-busy', String(saving));
    if (snooze.hidden !== !settings.care) snooze.hidden = !settings.care;
    if (view) {
      text(find('profile'), view.temperament + ' · ' + view.motion + ' motion · ' + view.life);
      text(find('disposition'), view.label);
      text(find('description'), view.explanation);
    }
    // Observations echo the last reply, even after a failed or dismissed
    // action. Only opening this inspector or asking again should reveal it.
    if (reveal || inspection.replyTop === undefined) {
      if (notice || view) revealReply(notice || view.reply || 'Ask for a story or just say hello.');
      else text(reply, 'Waiting for the companion…');
    }
  }
  function paint(view, action, source) {
    if (action !== 'observe' && action !== 'hover' && currentInteraction(source)) {
      notice = action === 'snooze' ? 'Reminders paused for 20 minutes.' : '';
      if (!inspector.open) report(notice || view.reply || view.label);
    }
    if (view.reminder && !protectedNow() && !inspector.open) {
      notice = view.reminder;
      report(notice);
    }
    updateInspector(view, requestedReply(source));
    if (obscured()) {hide();return;}
    if (now() < retreatUntil) return;
    if (view.expanded && (settleMs || awaitingBlocks() || !room())) {
      if (!full.hidden) hide();
      pending = true;
      return;
    }
    // The fallback glyph can arrive after the first prompt and cards.
    // Let the queued observation paint the settled surface directly.
    if (!view.expanded && !last && pending && !settleMs && !awaitingBlocks() && room()) return;
    // An old reply can reach the inspector during a retreat. Only a pose
    // actually painted here may determine whether expansion needs to wait.
    last = view;
    const node = view.expanded ? full : compact;
    const other = view.expanded ? compact : full;
    if (!other.hidden) other.hidden = true;
    // WebKit cancels a click when a new pose replaces the text node
    // between pointerdown and pointerup. Keep the same hit target.
    const glyphs = node.firstChild;
    if (glyphs?.nodeType === 3 && !glyphs.nextSibling) {
      if (glyphs.data !== view.pose) glyphs.data = view.pose;
    } else text(node, view.pose);
    // A multiline title becomes a native GTK tooltip over the terminal.
    // Keep the explanation available to assistive technology and Inspect.
    const description = [view.label, view.explanation, notice || view.reply].filter(Boolean).join('\n');
    attribute(node, 'aria-description', description);
    if (node.hidden) node.hidden = false;
  }

  // Serialize configuration, ownership changes, and gestures. Rapid layout
  // events coalesce, and a delayed response cannot paint a different pane.
  async function drain() {
    if (running) return;
    running = true;
    let serial, configuring, source;
    try {
      while (configurePending || pending) {
        serial = version;
        source = null;
        configuring = configurePending;
        stopTimer();
        if (configuring) {
          configurePending = false;
          await invoke('organism_event', {request:{action:'configure'}});
          continue;
        }
        pending = false;
        // A newly attached tab starts in passthrough until the first status.
        // Wait briefly for it and its transcript instead of flashing a glyph.
        if (target && !last && !intent && !inspector.open && now() < firstPoseDeadline &&
            settings.expanded && transcript.contains(list) &&
            (awaitingBlocks() || !stamp && pane.getAttribute('data-chat-surface') === 'passthrough')) {
          schedule(firstPoseDeadline - now());
          break;
        }
        const owner = target, gesture = intent, action = gesture?.action || 'observe';
        source = gesture?.source;
        intent = null;
        const request = owner ? {owner, action, reduced:reduced(), room:requestRoom(),
          input:inputPending, engaged:now() - lastInput < 60_000,
          quiet:!inspector.open && !protectedNow()} : {owner:null, action:'observe'};
        inputPending = false;
        const view = await invoke('organism_event', {request});
        if (!owner || serial !== version || owner !== active()) continue;
        if (!view) {
          hide();
          unavailable(source);
          schedule(1000);
          continue;
        }
        paint(view, action, source);
        const resume = retreatUntil - now();
        schedule(Math.min(view.wake_ms ?? Infinity, resume > 0 ? resume + 20 : Infinity,
          expandAt === null || awaitingBlocks() ? Infinity : expandAt - now()));
      }
    } catch {
      // Retry configuration before observing the latest owner. An old
      // rejection must not postpone a queued pause, disable or switch.
      if (configuring) configurePending = true;
      if (serial !== version) {
        queueMicrotask(drain);
        return;
      }
      hide();
      unavailable(source);
      if (settings) schedule(3000);
    } finally { running = false; }
  }

  function updateOwner() {
    const next = active();
    if (next === target) return false;
    version++;
    commandPromptAt = -Infinity;
    firstPoseDeadline = next ? now() + quietMs : 0;
    target = next;last = intent = null;stamp = notice = '';
    inputPending = false;pointer = null;lastInput = -Infinity;retreatUntil = 0;expandAt = null;settleMs = 0;
    stopTimer();hide();
    inspection = null;
    if (inspector.open) inspector.close();
    for (const name of ['profile','disposition','description','reply']) text(find(name), '');
    pending = true;
    void drain();
    return true;
  }
  function refresh() {
    if (updateOwner() || !target) return;
    if (obscured()) hide();
    // A command can finish while input is still settling. If its former
    // body had to leave, do not flash a compact pose just before returning.
    const returning = last?.expanded && full.hidden && compact.hidden ? expandAt : null;
    const resume = Math.max(retreatUntil, returning ?? 0) - now();
    if (resume > 0 && !intent && !inspector.open) {schedule(resume + 20);return;}
    pending = true;
    void drain();
  }
  function selectionChanged() {
    // Canvas selections do not fire DOM selectionchange. Static motion has
    // no heartbeat to bring the companion back when the selection clears.
    if (!target) return;
    if (obscured()) hide();
    else if (full.hidden && compact.hidden) refresh();
  }
  function status(info) {
    if (!settings || updateOwner() || !target) return;
    const next = [info.chat?.surface, info.chat?.newest_completed, info.exited].join('/');
    if (next !== stamp) {
      // A short command can leave only a passthrough frame between
      // OSC 133 markers. Preserve the faster first appearance on startup.
      const wasPrompt = stamp.startsWith('prompt/'), surface = info.chat?.surface;
      stamp = next;
      if (settings.expanded && (surface === 'running' || wasPrompt && surface === 'passthrough' && !info.exited)) {
        // A slower series of commands can repeatedly bring the body back
        // for just a few frames. Extend only those short-lived returns.
        if (wasPrompt) {
          // Under load the shell status can trail the user's Enter.
          const at = now();
          const recentInput = lastInput > commandPromptAt && at - lastInput < burstMs;
          const gap = (recentInput ? lastInput : at) - commandPromptAt;
          const repeating = gap < burstMs && (gap >= quietMs || settleMs === burstMs);
          settleMs = repeating ? burstMs : quietMs;
        } else settleMs = Math.max(settleMs, quietMs);
        expandAt = null;
      } else if (!wasPrompt && surface === 'prompt' && settleMs >= quietMs) {
        commandPromptAt = now();
      }
      layout();
    }
  }
  function act(action) {
    updateOwner();
    if (!target) return;
    // A pointerenter can queue a hover behind a slow observation. Never
    // let that decoration take the slot needed by the following click.
    if (intent?.action === 'hover') intent = null;
    if (action === 'inspect') {
      if (!inspector.open) {
        inspection = {owner:target};
        inspector.showModal();
      }
      updateInspector(last, true);
      find('hello').focus();
    } else if (action === 'care_toggle') {
      void changeCare();return;
    } else if (!intent) intent = {action, source:beginInteraction()};
    else return;
    refresh();
  }
  async function changeCare() {
    if (saving || !target) return;
    const owner = target, source = beginInteraction();
    saving = true;updateInspector();
    let result;
    try {
      const enabled = await toggleCare();
      result = enabled ? 'Gentle break reminders on.' : 'Break reminders off.';
    } catch {result = 'Could not save your reminder preference.';}
    saving = false;
    const current = owner === target && owner === active() && currentInteraction(source);
    if (current) {
      notice = result;
      if (!inspector.open) report(notice);
    }
    updateInspector(last, current && requestedReply(source));
  }

  function actionKey(event) {
    if (actionKeys.blocks(event)) {
      event.preventDefault();event.stopPropagation();
      return true;
    }
    if (event.defaultPrevented || (!inspector.open && event.target !== full && event.target !== compact)) return false;
    if (event.isComposing || event.keyCode === 229) {
      actionKeys.holdComposition(event);
      return true;
    }
    if (['Enter',' ','Escape'].includes(event.key)) {
      actionKeys.hold(event);
      return true;
    }
    if (!inspector.open || event.ctrlKey || event.altKey || event.metaKey) return false;
    const back = event.key === 'ISOLeftTab' || event.key === 'ISO_Left_Tab';
    if (!back && event.key !== 'Tab' && event.code !== 'Tab') return false;
    const first = find('close'), last = find(settings.care ? 'snooze' : 'care-toggle');
    const reverse = back || event.shiftKey;
    if (event.target === (reverse ? first : last)) {
      event.preventDefault();event.stopPropagation();
      (reverse ? last : first).focus();
    }
    return true;
  }
  function input(event) {
    if (!event.isTrusted || !target) return;
    if (event.type === 'keydown' && actionKey(event)) return;
    if (inspector.open || modal()) return;
    lastInput = now();inputPending = true;
    if (event.type === 'pointerdown') {
      if (full.contains(event.target) || compact.contains(event.target)) return;
      pointer = {id:event.pointerId, x:event.clientX, y:event.clientY,
        dragging:event.button !== 0 || event.altKey || event.shiftKey};
    }
    retreatUntil = now() + quietMs;
    // Freeze on ordinary typing and short clicks. Taking the compact
    // glyph out of the status bar for each click makes its text jump.
    if (event.type === 'compositionstart' || event.type === 'paste' || obscured()) hide();
    schedule(quietMs + 30);
  }
  function move(event) {
    if (!pointer || pointer.dragging || event.pointerId !== pointer.id) return;
    // Match the canvas selection threshold. Native selections also notify
    // us directly, even before the pointer has crossed three pixels.
    if (Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y) < 3) return;
    pointer.dragging = true;
    hide();
  }
  function release(event) {
    if (!pointer || event.pointerId !== pointer.id) return;
    pointer = null;refresh();
  }
  function layout() {
    if (!settings) return;
    if (target && (!full.hidden || settleMs)) {
      if (!room()) {
        if (!full.hidden) hide();
        // Remember the loss even when typing suppressed a compact reply.
        settleMs = Math.max(settleMs, 250);
        expandAt = null;
      } else if (settleMs) expandAt ??= now() + settleMs;
    }
    refresh();
  }

  function listen() {
    const controller = new AbortController();
    const options = {signal:controller.signal, capture:true};
    for (const name of ['keydown','pointerdown','compositionstart','paste']) document.addEventListener(name, input, options);
    document.addEventListener('keyup', actionKeys.release, options);
    document.addEventListener('compositionend', () => {
      // Capture still sees the outgoing preedit. Choosing a candidate can
      // outlast the initial retreat, so wait between adjacent phrases too.
      if (target && protectedInput()) retreatUntil = now() + quietMs;
      refresh();
    }, options);
    document.addEventListener('pointermove', move, {...options, passive:true});
    for (const name of ['pointerup','pointercancel']) document.addEventListener(name, release, options);
    document.addEventListener('selectionchange', () => {
      // Extending a selection can fire on every frame. Its first change
      // hides the pose, and clearing it must wake even a static companion.
      if (full.hidden && compact.hidden && !document.getSelection().isCollapsed) return;
      refresh();
    }, options);
    for (const name of ['visibilitychange','aether-tab-privacy-changed','close'])
      document.addEventListener(name, refresh, options);
    // A zoom shortcut can rewrap cards while the prompt and list stay the same size.
    document.addEventListener('aether-terminal-font', layout, options);
    win.addEventListener('focus', refresh, {signal:controller.signal});
    win.addEventListener('blur', () => {actionKeys.clear();updateOwner();}, {signal:controller.signal});
    media?.addEventListener('change', refresh, {signal:controller.signal});
    list.addEventListener('scroll', () => {
      // Once scrolled, neither the glyph nor a hidden pose can expand.
      // Still cancel an outstanding expansion and recheck at the top.
      if (full.hidden && expandAt === null && list.scrollTop) return;
      layout();
    }, {signal:controller.signal, passive:true});
    const resize = new win.ResizeObserver(entries => {
      if (entries.some(entry => entry.target !== details)) layout();
      // Follow a revealed reply through rewrapping, never a reader who
      // has scrolled away, selected text, or focused the reading region.
      if (inspector.open && inspection.replyTop !== undefined &&
          entries.some(entry => entry.target === details) && document.activeElement !== details &&
          document.getSelection().isCollapsed &&
          (details.scrollTop === inspection.replyTop || details.scrollHeight === details.clientHeight)) {
        revealReply();
      }
    });
    resize.observe(details);
    resize.observe(list);resize.observe(panel);
    resize.observe(welcome.querySelector('.welcome-card'));
    const mutation = new win.MutationObserver(changes => {
      if (changes.some(change => change.target === blockRefresh ? full.hidden && !blockRefresh.disabled :
          change.type === 'childList' ||
          change.target.getAttribute(change.attributeName) !== change.oldValue)) layout();
    });
    const attributes = {attributes:true, attributeOldValue:true};
    // Actions can grow an already open card without resizing the list.
    mutation.observe(list, {...attributes, subtree:true, childList:true, attributeFilter:['open','hidden','data-inspecting']});
    // A response can also leave the list unchanged. Wake even static motion.
    mutation.observe(blockRefresh, {...attributes, attributeFilter:['disabled']});
    for (const dialog of document.querySelectorAll('dialog')) mutation.observe(dialog, {...attributes, attributeFilter:['open']});
    for (const selector of ['#terminal-panel','#command-block-tools','#active-pane','#paste-review','#block-region-controls']) {
      mutation.observe(document.querySelector(selector), {...attributes, attributeFilter:['hidden','open','data-chat-surface']});
    }
    return () => {controller.abort();resize.disconnect();mutation.disconnect();};
  }
  function configure(preferences) {
    const next = preferences?.enabled && invoke ? preferences : null;
    if (JSON.stringify(settings) === JSON.stringify(next)) return;
    settings = next;version++;configurePending = true;
    if (settings && !enabledListeners) enabledListeners = listen();
    if (!settings) {enabledListeners?.();enabledListeners = null;actionKeys.clear();}
    if (!updateOwner()) {pending = !!target;void drain();}
    updateInspector();
  }
  for (const node of [full,compact]) {
    node.addEventListener('click', () => act('inspect'));
    node.addEventListener('pointerenter', event => {
      if (event.isTrusted && last?.motion !== 'Static' && !inspector.open && !protectedNow()) act('hover');
    });
  }
  for (const name of ['hello','company','story','rest','snooze']) find(name).addEventListener('click', () => act(name));
  find('care-toggle').addEventListener('click', changeCare);
  find('close').addEventListener('click', () => inspector.close());
  inspector.addEventListener('close', () => {
    if (inspector.open) return;
    const source = inspection;
    inspection = null;
    if (source && source.owner === active() && !modal()) focusTerminal();
  });
  return {configure, updateOwner, selectionChanged, status, act, available, reminders};
}
