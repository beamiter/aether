import {admittedRows, rowCell} from './channel-rows.js';

// The only terminal data sent to GTK is a normalized rectangle.
export function evaPlayArea(bounds, width, height) {
  if (!bounds || !(width > 0 && height > 0)) return null;
  const x = Math.max(0, bounds.left), y = Math.max(0, bounds.top);
  const w = Math.min(width, bounds.right) - x, h = Math.min(height, bounds.bottom) - y;
  return w > 0 && h > 0 ? {x:x / width, y:y / height, width:w / width, height:h / height} : null;
}

const rowEnds = new WeakMap();
// Smallest portrait plus the native gutter, in logical pixels.
const MIN_WIDTH = 96, MIN_HEIGHT = 66;
function occupiedColumns(row) {
  // Admitted channel rows are immutable and usually shared between frames.
  if (rowEnds.has(row)) return rowEnds.get(row);
  let end = row.length;
  if (!row.imageSlices?.length) {
    while (end && rowCell(row, end - 1).text === ' ') end--;
  }
  if (Object.isFrozen(row)) rowEnds.set(row, end);
  return end;
}

// Choose the largest free bottom-right rectangle. This includes the space
// beside short lines when the prompt has reached the last terminal row.
export function freeGridBounds(frame, canvas, viewport) {
  const rows = admittedRows(frame.rows);
  const {right, bottom} = viewport;
  if (!canvas.width || !canvas.height) return null;
  const column = canvas.width / frame.cols, line = canvas.height / rows.length;
  let left = Math.max(canvas.left, viewport.left), best = null, area = 0;
  // A fixed-size grid may end well before the bottom of the pane.
  for (let i = rows.length; i >= 0; i--) {
    const y = canvas.top + i * line;
    if (y >= bottom) continue;
    if (y + line <= viewport.top) break;
    if (i < rows.length) {
      const used = Math.max(occupiedColumns(rows[i]), frame.cursor_row === i ? frame.cursor_col + 1 : 0);
      left = Math.max(left, canvas.left + used * column);
    }
    if (right - left < MIN_WIDTH) break;
    const top = Math.max(y, viewport.top);
    const size = (right - left) * (bottom - top);
    if (bottom - top >= MIN_HEIGHT && size > area) {
      best = {left, top, right, bottom};
      area = size;
    }
  }
  return best;
}

export function freeWelcomeBounds({left, top, right, bottom}, card) {
  const gaps = [
    {left:card.right, top, right, bottom},
    {left, top, right:card.left, bottom},
    {left, top:card.bottom, right, bottom},
    {left, top, right, bottom:card.top},
  ];
  const size = gap => (gap.right - gap.left) * (gap.bottom - gap.top);
  return gaps.filter(gap => gap.right - gap.left >= MIN_WIDTH && gap.bottom - gap.top >= MIN_HEIGHT)
    .sort((a, b) => size(b) - size(a))[0] ?? null;
}

export function freeTranscriptBounds(list) {
  const {left, top, right, bottom} = list.getBoundingClientRect();
  const last = [...list.children].reverse().find(node => !node.hidden);
  return {left, top: last ? Math.max(top, last.getBoundingClientRect().bottom) : top, right, bottom};
}

export function observePlayArea(document, pane, viewport, invoke, terminalFrame) {
  const win = document.defaultView;
  const byId = id => document.getElementById(id);
  const list = byId('command-block-list');
  const welcome = byId('startup-welcome');
  const canvas = viewport.querySelector('canvas');
  const tools = byId('command-block-tools');
  const show = byId('eva-show-body'), expand = byId('eva-expand'), follow = byId('eva-follow-mouse');
  let previous, scheduled, idleTimer, selecting = false;
  function bounds() {
    if (!show.checked || document.hidden || selecting || idleTimer != null || pane.closest('[inert],[hidden]') ||
        document.querySelector('dialog[open]') || !document.getSelection().isCollapsed ||
        (tools.open && tools.getClientRects().length) || pane.dataset.chatSurface === 'fullscreen') return null;
    const frame = terminalFrame();
    if (frame?.screen !== 'primary') return null;
    if (pane.dataset.chatSurface === 'prompt') {
      if (welcome.getClientRects().length) {
        return freeWelcomeBounds(welcome.getBoundingClientRect(), welcome.querySelector('.welcome-card').getBoundingClientRect());
      }
      return freeTranscriptBounds(list);
    }
    return freeGridBounds(frame, canvas.getBoundingClientRect(), viewport.getBoundingClientRect());
  }
  function publish() {
    scheduled = null;
    const area = evaPlayArea(bounds(), win.innerWidth, win.innerHeight);
    const layout = {area, enabled:show.checked, expanded:expand.checked, follow:follow.checked};
    const key = JSON.stringify(layout);
    if (key === previous) return;
    previous = key;
    void invoke('eva_play_area', layout).catch(() => { previous = undefined; });
  }
  function schedule() {
    scheduled ??= win.requestAnimationFrame(publish);
  }
  function retreat() {
    win.clearTimeout(idleTimer);
    idleTimer = win.setTimeout(() => { idleTimer = null; schedule(); }, 1100);
    schedule();
  }
  for (const node of [show, expand, follow]) node.addEventListener('change', schedule);
  const resize = new win.ResizeObserver(schedule);
  for (const node of [pane, viewport, canvas, list, welcome, document.documentElement]) resize.observe(node);
  const changes = new win.MutationObserver(schedule);
  changes.observe(document.body, {subtree:true, attributes:true, attributeFilter:['open','inert','data-chat-surface','data-presentation']});
  const commands = new win.MutationObserver(schedule);
  commands.observe(list, {childList:true, subtree:true, attributes:true, attributeFilter:['hidden','open']});
  for (const node of [welcome, byId('block-region-controls'), byId('paste-review'), byId('terminal-paste-menu')]) {
    commands.observe(node, {attributes:true, attributeFilter:['hidden']});
  }
  for (const name of ['visibilitychange', 'selectionchange', 'aether-tab-privacy-changed']) {
    document.addEventListener(name, schedule);
  }
  for (const name of ['keydown', 'compositionstart', 'compositionend', 'wheel', 'paste']) {
    pane.addEventListener(name, retreat, {capture:true, passive:true});
  }
  pane.addEventListener('pointerdown', () => { selecting = true; schedule(); }, true);
  for (const name of ['pointerup','pointercancel','blur']) {
    win.addEventListener(name, () => { selecting = false; schedule(); }, true);
  }
  win.addEventListener('scroll', schedule, {capture:true, passive:true});
  win.addEventListener('resize', schedule);
  schedule();
  return schedule;
}
