import {admittedRows, rowCell} from './channel-rows.js';
import {rgbValue} from './cell-colors.js';
import {modifierKey} from './terminal-keys.js';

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
// GTK rounds the edges inward before placing the portrait. At fractional
// zoom a nominally 96px gap can contain only 95 whole pixels.
const pixelSpan = (start, end) => Math.floor(end) - Math.ceil(start);
const fits = box => pixelSpan(box.left, box.right) >= MIN_WIDTH &&
  pixelSpan(box.top, box.bottom) >= MIN_HEIGHT;

function occupiedColumns(row, paper) {
  // Admitted channel rows are immutable and usually shared between frames.
  const cached = rowEnds.get(row);
  if (cached?.paper === paper) return cached.end;
  let end = row.length;
  if (!row.imageSlices?.length) {
    while (end) {
      const cell = rowCell(row, end - 1);
      // Blank cells can still draw a background, decoration or the second
      // half of a wide glyph. Never let the portrait cover those pixels.
      if (cell.text !== ' ' || cell.width === 0 || cell.style || cell.underline ||
          cell.hyperlink_id !== undefined ||
          (cell.background !== undefined && rgbValue(cell.background) !== paper)) break;
      end--;
    }
  }
  if (Object.isFrozen(row)) rowEnds.set(row, {paper, end});
  return end;
}

// Choose the largest free bottom-right rectangle. This includes the space
// beside short lines when the prompt has reached the last terminal row.
export function freeGridBounds(frame, canvas, viewport, paper = 0x111820) {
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
      const used = Math.max(occupiedColumns(rows[i], paper), frame.cursor_row === i ? frame.cursor_col + 1 : 0);
      left = Math.max(left, canvas.left + used * column);
    }
    if (pixelSpan(left, right) < MIN_WIDTH) break;
    const top = Math.max(y, viewport.top);
    const size = (right - left) * (bottom - top);
    if (pixelSpan(top, bottom) >= MIN_HEIGHT && size > area) {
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
  return gaps.filter(fits)
    .sort((a, b) => size(b) - size(a))[0] ?? null;
}

export function freeTranscriptBounds(list) {
  const {left, top, right, bottom} = list.getBoundingClientRect();
  const last = [...list.children].reverse().find(node => !node.hidden);
  return {left, top: last ? Math.max(top, last.getBoundingClientRect().bottom) : top, right, bottom};
}

export function observePlayArea(document, pane, viewport, invoke, terminalFrame, terminalPaper) {
  const win = document.defaultView;
  const byId = id => document.getElementById(id);
  const list = byId('command-block-list');
  const welcome = byId('startup-welcome');
  const wallpaper = byId('workspace-wallpaper');
  const preview = byId('file-preview');
  const canvas = viewport.querySelector('canvas');
  const tools = byId('command-block-tools');
  const show = byId('eva-show-body'), expand = byId('eva-expand'), follow = byId('eva-follow-mouse');
  let previous, scheduled, idleTimer, selecting = false;
  let region, settleTimer;
  function resetRegion() {
    if (settleTimer != null) win.clearTimeout(settleTimer);
    region = settleTimer = null;
  }
  // A single column of output can alternate the largest free rectangle
  // between the side and the bottom of the terminal. Both share a corner.
  // Retreat immediately into their intersection, then reclaim space once
  // the new bounds settle. Never hold on to a previous frame or its cells.
  function stableRegion(frame, box, candidate) {
    const next = candidate && fits(candidate) ? candidate : null;
    if (!region || region.session !== frame.session || region.epoch !== frame.epoch ||
        region.right !== box.right || region.bottom !== box.bottom) {
      resetRegion();
      region = {session:frame.session, epoch:frame.epoch, right:box.right, bottom:box.bottom, next, visible:next};
    } else if (region.next?.left !== next?.left || region.next?.top !== next?.top) {
      if (settleTimer != null) win.clearTimeout(settleTimer);
      settleTimer = null;
      region.next = next;
      const old = region.visible;
      region.visible = old && next && {...next, left:Math.max(old.left, next.left), top:Math.max(old.top, next.top)};
      if (next && (next.left !== region.visible?.left || next.top !== region.visible?.top)) {
        settleTimer = win.setTimeout(() => { resetRegion(); schedule(); }, 360);
      }
    }
    return region.visible;
  }
  function bounds() {
    if (!show.checked || document.hidden || document.hasFocus?.() === false || selecting || idleTimer != null ||
        pane.closest('[inert],[hidden]') ||
        document.querySelector('dialog[open]') || !document.getSelection().isCollapsed ||
        (tools.open && tools.getClientRects().length) || pane.dataset.chatSurface === 'fullscreen') {
      resetRegion();
      return null;
    }
    const frame = terminalFrame();
    if (frame?.screen !== 'primary') {
      resetRegion();
      return null;
    }
    if (pane.dataset.chatSurface === 'prompt') {
      if (welcome.getClientRects().length) {
        resetRegion();
        return freeWelcomeBounds(welcome.getBoundingClientRect(), welcome.querySelector('.welcome-card').getBoundingClientRect());
      }
      const box = freeTranscriptBounds(list);
      return stableRegion(frame, box, box);
    }
    const box = viewport.getBoundingClientRect();
    return stableRegion(frame, box, freeGridBounds(frame, canvas.getBoundingClientRect(), box, terminalPaper?.()));
  }
  // GTK draws over the WebView. A fixed source drawer can cover a
  // terminal without changing its viewport or any of its cells.
  function clearPreview(box) {
    if (!box || preview?.hidden !== false) return box;
    const cover = preview.getBoundingClientRect();
    if (cover.left >= box.right || cover.right <= box.left || cover.top >= box.bottom || cover.bottom <= box.top) return box;
    const visible = {...box, right:cover.left};
    return fits(visible) ? visible : null;
  }
  function publish() {
    scheduled = null;
    const area = evaPlayArea(clearPreview(bounds()), win.innerWidth, win.innerHeight);
    const light = wallpaper?.dataset?.light === 'true';
    const layout = {area, enabled:show.checked, expanded:expand.checked, follow:follow.checked, light};
    const key = JSON.stringify(layout);
    if (key === previous) return;
    previous = key;
    void invoke('eva_play_area', layout).catch(() => { previous = undefined; });
  }
  function schedule() {
    scheduled ??= win.requestAnimationFrame(publish);
  }
  function retreat(event) {
    if (event?.type === 'keydown' && !event.isComposing && event.keyCode !== 229) {
      if (modifierKey(event.key)) return;
      // Plain edits only need a fresh clearance check. The next admitted
      // frame will also schedule one when the shell echoes the edit.
      if (!event.defaultPrevented && !event.ctrlKey && !event.altKey && !event.metaKey &&
          !event.getModifierState?.('AltGraph') &&
          (/^[^\p{Cc}\p{Cs}\p{Zl}\p{Zp}]$/u.test(event.key) || (event.key === 'Backspace' && !event.shiftKey))) {
        schedule();
        return;
      }
    }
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
  if (preview) {
    resize.observe(preview);
    commands.observe(preview, {attributes:true, attributeFilter:['hidden']});
  }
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
  const release = () => { selecting = false; schedule(); };
  for (const name of ['pointerup','pointercancel']) win.addEventListener(name, release, true);
  // Alt-drag moves focus from the IME field to the canvas. Only a window
  // blur ends a drag, never a descendant's blur during that focus change.
  win.addEventListener('blur', release);
  win.addEventListener('focus', schedule);
  win.addEventListener('scroll', schedule, {capture:true, passive:true});
  win.addEventListener('resize', schedule);
  schedule();
  return schedule;
}
