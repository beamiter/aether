import {directionalPaneNeighbor} from './pane-geometry.js';

// A number denotes a visible position in one exact layout. Never retarget
// an old button to a replacement PTY after a redraw or a tab change.
export function installPaneMap(document, {capture, activate, restore, holdKey}) {
  const get = id => document.getElementById('pane-map' + id);
  const dialog = get(''), bar = get('-bar'), grid = get('-grid');
  const focus = get('-focus'), swap = get('-swap'), hint = get('-hint');
  const dismiss = get('-close'), win = document.defaultView;
  let view = null, swapping = false, observer = null;

  function reset() {
    observer?.disconnect?.();
    observer = view = null;
    grid.replaceChildren();
  }
  function close(returnFocus = true) {
    if (!view) return;
    reset();
    dialog.close();
    if (returnFocus) restore();
  }
  function valid() {
    const current = capture();
    return current && view && current.layout === view.layout && current.group === view.group &&
      current.active === view.active && current.rows.length === view.rows.length &&
      current.rows.every(({key,target,available}, i) => {
        const row = view.rows[i];
        return row.key === key && row.target === target && row.available === available;
      });
  }
  function check() {
    if (view && !valid()) close(false);
    return !!view;
  }
  function position() {
    if (!view) return;
    const boxes = view.rows.map(row => row.element.getBoundingClientRect());
    const top = bar.getBoundingClientRect().bottom;
    // Highly asymmetric splits can be thinner than a usable target.
    const compact = boxes.some(r => r.width < 52 || r.height < 50 || r.top < top ||
      r.left < 0 || r.right > win.innerWidth + 1 || r.bottom > win.innerHeight + 1);
    dialog.dataset.compact = String(compact);
    if (compact) return;
    boxes.forEach(({left,top,width,height}, i) => {
      const button = view.rows[i].button;
      Object.assign(button.style, {left:left+'px', top:top+'px', width:width+'px', height:height+'px'});
      button.dataset.small = String(width < 150 || height < 90);
    });
  }
  function mode(value) {
    swapping = value;
    focus.setAttribute('aria-pressed', String(!value));
    swap.setAttribute('aria-pressed', String(value));
    dialog.dataset.swap = String(value);
    hint.textContent = value ? 'Choose a pane to swap with ' + (view.rows.findIndex(row => row.current) + 1)
      : '1–' + view.rows.length + ' Focus · Shift + number Swap';
  }
  function choose(row, shift) {
    if (!view?.rows.includes(row) || !check() || !row.available) return;
    const exchange = swapping || shift;
    if (exchange && row.current) return;
    const before = view;
    close();
    if (!row.current) return activate(before, row, exchange);
  }
  function open() {
    if (view) return true;
    view = capture();
    if (!view) return false;
    mode(false);
    grid.replaceChildren(...view.rows.map((row, i) => {
      const button = row.button = document.createElement('button');
      button.type = 'button';
      button.disabled = !row.available;
      button.setAttribute('aria-keyshortcuts', String(i+1));
      button.setAttribute('aria-label', 'Pane ' + (i+1) + ' · ' + row.label);
      if (row.current) button.setAttribute('aria-current','true');
      const number = document.createElement('kbd'), label = document.createElement('span');
      number.textContent = String(i+1);
      label.dir = 'auto';
      label.textContent = row.label;
      button.title = row.label;
      button.append(number, label);
      button.addEventListener('click', event => choose(row, event.shiftKey));
      return button;
    }));
    dialog.showModal();
    position();
    if (win.ResizeObserver) {
      observer = new win.ResizeObserver(position);
      for (const {element} of view.rows) observer.observe(element);
      observer.observe(bar);
    }
    view.rows.find(row => row.current).button.focus();
    return true;
  }
  focus.addEventListener('click', () => mode(false));
  swap.addEventListener('click', () => mode(true));
  dismiss.addEventListener('click', () => close());
  dialog.addEventListener('click', event => { if (event.target === dialog) close(); });
  dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
  dialog.addEventListener('close', () => { if (!dialog.open) reset(); });
  document.addEventListener('aether-tab-privacy-changed', () => close(false));
  document.addEventListener('visibilitychange', () => { if (document.hidden) close(false); });
  win.addEventListener('resize', position);
  dialog.addEventListener('keydown', event => {
    if (!view || event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
        event.ctrlKey || event.metaKey || event.altKey || event.getModifierState?.('AltGraph')) return;
    const key = event.key;
    const digit = /^[1-8]$/.test(key) ? key :
      /^Digit[1-8]$/.test(event.code) ? event.code.slice(-1) : null;
    const current = view.rows.find(row => row.button === event.target);
    const cancel = key === 'Escape' || event.target === dismiss && (key === 'Enter' || key === ' ');
    if (cancel || digit || current && (key === 'Enter' || key === ' ')) {
      event.preventDefault();
      if (event.repeat) return;
      // The modal may close before keyup. Use the same repeat suppression
      // as palette actions so the digit cannot type into the destination.
      holdKey(event);
      if (cancel) return close();
      return choose(digit ? view.rows[Number(digit)-1] : current, event.shiftKey);
    }
    if (!current || !/^(Arrow(Left|Right|Up|Down)|Home|End)$/.test(key)) return;
    event.preventDefault();
    const rows = view.rows.filter(row => row.available);
    const neighbor = directionalPaneNeighbor(view.tree, current.key, key.slice(5).toLowerCase());
    const target = key === 'Home' ? rows[0] : key === 'End' ? rows.at(-1) :
      view.rows.find(row => row.key === neighbor);
    if (target?.available) target.button.focus();
  });
  return {open, check};
}
