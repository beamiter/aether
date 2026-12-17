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
  const find = id => document.querySelector('#organism-' + id);
  const full = find('full'), compact = find('compact'), inspector = find('inspector');
  const list = document.querySelector('#command-block-list');
  const panel = document.querySelector('#command-block-panel');
  const welcome = document.querySelector('#startup-welcome');
  const transcript = document.querySelector('#terminal-chat-transcript');
  const media = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
  const reduced = () => media?.media === 'not all' ? null : media?.matches ?? null;
  const now = () => performance.now();
  let settings = null, target = null, stamp = '', version = 0, last = null;
  let timer = null, running = false, configurePending = false, pending = false, intent = null;
  let lastInput = -Infinity, retreatUntil = 0, inputPending = false, pointer = false;
  let saving = false, notice = '', enabledListeners = null;
  const active = () => settings && !document.hidden && document.hasFocus() ? getOwner() : null;
  const available = () => !!active();
  const reminders = () => available() && settings.care;
  const modal = () => document.querySelector('dialog[open]:not(#organism-inspector)');
  const text = (node, value) => {if (node.textContent !== value) node.textContent = value;};

  function hide() {
    full.hidden = compact.hidden = true;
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
    const size = parseFloat(getComputedStyle(full).fontSize);
    return freeTranscriptSpace(list, panel, size, welcome);
  }
  function protectedNow() {
    return pointer || protectedInput() || !document.getSelection().isCollapsed || now() < retreatUntil;
  }
  function updateInspector() {
    if (!inspector.open || !last) return;
    text(find('profile'), last.temperament + ' · ' + last.motion + ' motion · ' + last.life);
    text(find('disposition'), last.label);
    text(find('description'), last.explanation);
    text(find('reply'), notice || last.reply || 'Ask for a story or just say hello.');
    find('care-toggle').setAttribute('aria-pressed', String(settings.care));
    find('care-toggle').disabled = saving;
    find('snooze').hidden = !settings.care;
  }
  function paint(view, action) {
    last = view;
    if (action !== 'observe' && action !== 'hover') {
      notice = action === 'snooze' ? 'Reminders paused for 20 minutes.' : '';
      if (!inspector.open) report(notice || view.reply || view.label);
    }
    if (view.reminder && !protectedNow() && !modal() && !inspector.open) {
      notice = view.reminder;
      report(notice);
    }
    updateInspector();
    if (protectedNow() || modal()) {hide();return;}
    if (view.expanded && !room()) {hide();pending = true;return;}
    const node = view.expanded ? full : compact;
    (view.expanded ? compact : full).hidden = true;
    text(node, view.pose);
    const title = [view.label, view.explanation, notice || view.reply].filter(Boolean).join('\n');
    if (node.title !== title) node.title = title;
    node.hidden = false;
  }

  // Serialize configuration, ownership changes, and gestures. Rapid layout
  // events coalesce, and a delayed response cannot paint a different pane.
  async function drain() {
    if (running) return;
    running = true;
    try {
      while (configurePending || pending) {
        stopTimer();
        if (configurePending) {
          configurePending = false;
          await invoke('organism_event', {request:{action:'configure'}});
          continue;
        }
        pending = false;
        const owner = target, serial = version, action = intent || 'observe';
        intent = null;
        const request = owner ? {owner, action, reduced:reduced(), room:room(),
          input:inputPending, engaged:now() - lastInput < 60_000,
          quiet:!inspector.open && !modal() && !protectedNow()} : {owner:null, action:'observe'};
        inputPending = false;
        const view = await invoke('organism_event', {request});
        if (!owner || serial !== version || owner !== active()) continue;
        if (!view) {hide();schedule(1000);continue;}
        paint(view, action);
        const resume = retreatUntil - now();
        schedule(resume > 0 ? Math.min(resume + 20, view.wake_ms ?? Infinity) : view.wake_ms);
      }
    } catch {
      hide();
      if (inspector.open) text(find('reply'), 'Companion unavailable.');
      if (settings) schedule(3000);
    } finally { running = false; }
  }

  function updateOwner() {
    const next = active();
    if (next === target) return false;
    version++;
    target = next;last = intent = null;stamp = notice = '';
    inputPending = pointer = false;lastInput = -Infinity;retreatUntil = 0;
    stopTimer();hide();
    if (inspector.open) inspector.close();
    pending = true;
    void drain();
    return true;
  }
  function refresh() {
    if (updateOwner() || !target) return;
    pending = true;
    void drain();
  }
  function status(info) {
    if (!settings || updateOwner() || !target) return;
    const next = [info.chat?.surface, info.chat?.newest_completed, info.exited].join('/');
    if (next !== stamp) {stamp = next;refresh();}
  }
  function act(action) {
    updateOwner();
    if (!target || intent) return;
    if (action === 'inspect') {
      if (!inspector.open) inspector.showModal();
      updateInspector();
      find('hello').focus();
    } else if (action === 'care_toggle') {
      void changeCare();return;
    } else intent = action;
    refresh();
  }
  async function changeCare() {
    if (saving || !target) return;
    saving = true;updateInspector();
    try {
      const enabled = await toggleCare();
      notice = enabled ? 'Gentle break reminders on.' : 'Break reminders off.';
    } catch {notice = 'Could not save your reminder preference.';}
    finally {
      saving = false;
      if (!inspector.open) report(notice);
      updateInspector();
    }
  }

  function input(event) {
    if (!event.isTrusted || !target || inspector.open || modal()) return;
    lastInput = now();inputPending = true;
    if (event.type === 'pointerdown') {
      if (full.contains(event.target) || compact.contains(event.target)) return;
      pointer = true;
    }
    retreatUntil = now() + 700;
    hide();schedule(730);
  }
  function release() {
    if (!pointer) return;
    pointer = false;refresh();
  }
  function layout() {
    if (!settings) return;
    if (!full.hidden && !room()) hide();
    refresh();
  }

  function listen() {
    const controller = new AbortController();
    const options = {signal:controller.signal, capture:true};
    for (const name of ['keydown','pointerdown','compositionstart','paste']) document.addEventListener(name, input, options);
    for (const name of ['pointerup','pointercancel']) document.addEventListener(name, release, options);
    for (const name of ['visibilitychange','aether-tab-privacy-changed','aether-terminal-font','selectionchange','close'])
      document.addEventListener(name, refresh, options);
    globalThis.addEventListener('focus', refresh, {signal:controller.signal});
    globalThis.addEventListener('blur', updateOwner, {signal:controller.signal});
    media?.addEventListener('change', refresh, {signal:controller.signal});
    list.addEventListener('scroll', layout, {signal:controller.signal, passive:true});
    const resize = new ResizeObserver(layout);
    resize.observe(list);resize.observe(panel);
    resize.observe(welcome.querySelector('.welcome-card'));
    const mutation = new MutationObserver(changes => {
      if (changes.some(change => change.type === 'childList' ||
          change.target.getAttribute(change.attributeName) !== change.oldValue)) layout();
    });
    const attributes = {attributes:true, attributeOldValue:true};
    mutation.observe(list, {...attributes, subtree:true, childList:true, attributeFilter:['open','hidden']});
    for (const dialog of document.querySelectorAll('dialog')) mutation.observe(dialog, {...attributes, attributeFilter:['open']});
    for (const selector of ['#terminal-panel','#command-block-tools','#active-pane']) {
      mutation.observe(document.querySelector(selector), {...attributes, attributeFilter:['hidden','open','data-chat-surface']});
    }
    return () => {controller.abort();resize.disconnect();mutation.disconnect();};
  }
  function configure(preferences) {
    const next = preferences?.enabled && invoke ? preferences : null;
    if (JSON.stringify(settings) === JSON.stringify(next)) return;
    settings = next;version++;configurePending = true;
    if (settings && !enabledListeners) enabledListeners = listen();
    if (!settings) {enabledListeners?.();enabledListeners = null;}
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
  inspector.addEventListener('close', () => {if (target && target === active()) focusTerminal();});
  return {configure, updateOwner, status, act, available, reminders};
}
