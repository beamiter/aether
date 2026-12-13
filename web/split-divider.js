// Split pane divider geometry and pointer-drag share computation.

export function dividerOffsetCss(share) {
  // The grid divides track space after subtracting the 6px gap. Center
  // the handle in that gap, rather than overlaying either terminal.
  return `calc(${share}% + ${(3 - share * 0.06).toFixed(2)}px)`;
}

export function splitShareAriaText(share, rows) {
  return rows
    ? `${share}% top, ${100 - share}% bottom`
    : `${share}% left, ${100 - share}% right`;
}

export function dividerShare(event, drag) {
  const point = drag.rows ? event.clientY : event.clientX;
  const scale = drag.branch ? 1000 : 100;
  return Number.isFinite(point)
    ? Math.min(scale * 0.9, Math.max(scale * 0.1,
      Math.round(drag.initial + (point - drag.origin) * scale / drag.span)))
    : null;
}
