import {bindFilterInput} from './filter-input.js';
import {pageIndex} from './list-page.js';
import {tabQuery} from './terminal-tab-picker.js';

// Only the fields exposed by setTabLabel participate in search. In
// particular, never infer a shell number from a drag target or session ID.
function publicRow(button) {
  const data = button.dataset;
  return {
    title: button.textContent, directory: data.directory, kind: data.kind,
    presentation: data.presentation, localNumber: Number(data.localNumber),
    pinned: data.pinned === 'true', marked: data.marked === 'true',
    split: data.split === 'true', current: button.getAttribute('aria-current') === 'true',
    private: data.private === 'true', paneCount: data.paneCount === undefined ? undefined : Number(data.paneCount),
    available: !button.disabled && data.unavailable !== 'true',
  };
}

export function installTerminalFilter(document, {findPanes, leave}) {
  const get = id => document.getElementById(id);
  const field = get('terminal-filter'), status = get('terminal-filter-empty');
  const announcement = get('terminal-filter-selection');
  const panes = get('terminal-filter-panes');
  const sidebar = get('terminal-sidebar'), header = document.querySelector('.sidebar-head');
  const groups = get('workspace-group-tab-list'), viewport = get('workspace-group-tabs');
  const sections = [
    [groups,get('sidebar-terminals')],
    [get('local-tab-list'),get('local-tabs')],
    [get('ssh-view-tab-list'),get('sidebar-remote')],
  ];
  let text = '', filter = null, selected = null, selectedKey, lost = false;

  function page(available, index, step) {
    // Only the group list has its own scrollbar. Account for its clipped
    // rows when measuring distances to the panes below it.
    const clipped = viewport.scrollHeight - viewport.clientHeight;
    const height = sidebar.clientHeight - header.offsetHeight;
    const inGroups = button => button.parentElement === groups;
    const size = clipped && inGroups(available[index]) ? Math.min(height, viewport.clientHeight) : height;
    return pageIndex(available, index, step, size, button =>
      ({offsetTop:button.offsetTop + (inGroups(button) ? 0 : clipped)}));
  }

  function reveal(node) {
    node.scrollIntoView({block:'nearest'});
    // The sticky workspace header covers the top of the scrollable area.
    const covered = header.getBoundingClientRect().bottom - node.getBoundingClientRect().top;
    if (covered > 0) sidebar.scrollTop -= Math.ceil(covered);
  }

  function highlight(button) {
    if (selected && selected !== button) delete selected.dataset.filterSelected;
    selected = button;
    selectedKey = button?.dataset.paneKey;
    if (button && button.dataset.filterSelected !== 'true') button.dataset.filterSelected = 'true';
    const label = button?.textContent ?? '';
    if (announcement.textContent !== label) announcement.textContent = label;
  }

  function refresh(moving = false) {
    const available = [];
    let count = 0;
    for (const [list,section] of sections) {
      const visible = !list.parentElement.hidden && section.open;
      for (const button of list.children) {
        const row = publicRow(button);
        const hidden = !!filter && (!!filter.error || !filter.matches(row));
        if (button.hidden !== hidden) button.hidden = hidden;
        if (hidden || !visible) continue;
        count++;
        if (row.available) available.push(button);
      }
    }
    // Do not silently redirect Enter when a selected row was removed,
    // disconnected or hidden by a privacy change between keystrokes.
    if (selected && (!available.includes(selected) || selected.dataset.paneKey !== selectedKey)) {
      highlight(null);
      lost = true;
    } else if (selected) highlight(selected);
    if (moving && available.length) lost = false;
    const message = filter?.error || (filter && !count ? 'No matching terminals' :
      filter && !available.length ? 'No available terminals' :
      lost ? 'The selection changed. Use ↑ or ↓ to choose again.' : '');
    if (status.textContent !== message) status.textContent = message;
    status.hidden = !message;
    return available;
  }

  function resetSelection() {
    lost = false;
    highlight(null);
  }
  function applyInput() {
    // A cancelled preedit or duplicate commit can emit another input for
    // the same query. Keep the chosen row and revalidate it before Enter.
    const changed = text !== field.value;
    if (changed) resetSelection();
    text = field.value;
    filter = text.length > 512 || text.trim() ? tabQuery(text) : null;
    field.setAttribute('aria-invalid', String(!!filter?.error));
    panes.hidden = !filter || !!filter.error;
    panes.disabled = false;
    refresh();
    if (changed && document.activeElement === field) {
      // Enter will choose the first available match after a new search.
      viewport.scrollTop = 0;
      reveal(field);
    }
  }
  const input = bindFilterInput(field, applyInput, () => {
    panes.disabled = true;
  });
  panes.addEventListener('click', () => {
    if (!input.composing && field.value === text && filter && !filter.error) findPanes(text);
  });
  field.addEventListener('blur', () => {
    const clearNotice = lost;
    resetSelection();
    if (clearNotice) refresh();
  });

  // A PTY or the pane picker can gain focus while Enter or Escape is
  // still down. WebKitGTK can restart repeats after Ctrl is released.
  let held = null;
  document.addEventListener('keydown', event => {
    if (!held || (event.code || event.key) !== held.key) return;
    if (event.repeat || held.ctrl && !event.ctrlKey) event.preventDefault();
    else held = null;
  }, true);
  document.addEventListener('keyup', event => {
    if ((event.code || event.key) === held?.key) held = null;
  }, true);
  document.defaultView.addEventListener('blur', () => { held = null; });
  field.addEventListener('keydown', event => {
    if (input.composing || event.isComposing || event.keyCode === 229 || event.defaultPrevented ||
        event.altKey || event.metaKey || event.shiftKey || field.value !== text) return;
    const key = event.key;
    if (key === 'Escape' && !event.ctrlKey) {
      event.preventDefault();
      if (event.repeat) return;
      if (text) { field.value = ''; applyInput(); }
      else { held = {key:event.code || key}; leave(); }
    } else if (key === 'Enter') {
      event.preventDefault();
      if (event.repeat || filter?.error) return;
      held = {key:event.code || key,ctrl:event.ctrlKey};
      if (event.ctrlKey) { findPanes(text); return; }
      const available = refresh();
      if (!lost) (selected ?? available[0])?.click();
    } else {
      const move = event.ctrlKey ? {n:'ArrowDown',p:'ArrowUp',home:'Home',end:'End'}[key.toLowerCase()] : key;
      const edge = event.ctrlKey && (move === 'Home' || move === 'End');
      const paging = move === 'PageDown' || move === 'PageUp';
      if (!edge && !paging && move !== 'ArrowDown' && move !== 'ArrowUp') return;
      event.preventDefault();
      const available = refresh(true);
      if (!available.length) return;
      const step = move === 'ArrowUp' || move === 'PageUp' ? -1 : 1;
      const index = selected ? available.indexOf(selected) : step < 0 ? 0 : -1;
      const next = edge ? (move === 'Home' ? 0 : available.length-1) :
        paging ? page(available, Math.max(0,index), step) :
        (index + step + available.length) % available.length;
      highlight(available[next]);
      reveal(selected);
    }
  });

  const observer = new document.defaultView.MutationObserver(() => {
    if (filter || selected) refresh();
  });
  for (const [list,section] of sections) {
    observer.observe(list, {subtree:true, childList:true, characterData:true, attributes:true,
      attributeFilter:['data-pane-key','data-directory','data-kind','data-presentation','data-local-number',
        'data-pinned','data-marked','data-split','data-private','data-pane-count','data-unavailable','disabled','aria-current']});
    observer.observe(list.parentElement, {attributes:true,attributeFilter:['hidden','open']});
    if (section !== list.parentElement) observer.observe(section, {attributes:true,attributeFilter:['open']});
  }
  return () => {
    if (input.composing) return;
    field.focus();
    field.select();
    if (document.activeElement === field) reveal(field);
  };
}
