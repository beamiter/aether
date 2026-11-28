// Return only to the terminal attachment that opened the tool. A panel can
// stay open while the writer is switched, detached or recovered.
export function installToolPanelFocus({panels, getOwner, canRestore, restore}) {
  const origins = new WeakMap();
  function remember(panel) {
    if (!panel.open) origins.set(panel, getOwner());
  }
  function close(panel) {
    const hadOrigin = origins.has(panel);
    const origin = origins.get(panel);
    origins.delete(panel);
    if (!panel.open) return;
    panel.open = false;
    if (hadOrigin && getOwner() === origin && canRestore()) restore();
  }

  for (const panel of panels) {
    panel.querySelector?.('summary')?.addEventListener('click', () => remember(panel));
    panel.addEventListener('toggle', () => {
      if (!panel.open) origins.delete(panel);
    });
  }
  return {remember, close};
}
