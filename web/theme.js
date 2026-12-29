// The terminal owns its exact ANSI palette. Chrome uses the same hues, but
// secondary labels and controls need enough contrast on every panel they span.
const rgb = value => Array.isArray(value) && value.length === 3 &&
  value.every(v => Number.isInteger(v) && v >= 0 && v <= 255);
const css = channels => 'rgb(' + channels.join(' ') + ')';
const white = [255,255,255], black = [0,0,0];
const linear = v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
function luminance(channels) {
  const [r,g,b] = channels.map(v => linear(v/255));
  return .2126*r + .7152*g + .0722*b;
}
export function contrast(a,b) {
  const x = luminance(a), y = luminance(b);
  return (Math.max(x,y) + .05) / (Math.min(x,y) + .05);
}
function ink(bg) {
  return contrast(bg,white) > contrast(bg,black) ? white : black;
}
const mix = (from,to,f) => from.map((value,i) => Math.round(value + (to[i] - value)*f));

export function readable(preferred, backgrounds, threshold = 4.5) {
  const target = ink(backgrounds[0]);
  // Bounded interpolation rather than replacing every low-contrast tone
  // with white or black. It is also stable for hand-edited theme files.
  for(let step=0; step<64; step++) {
    const candidate = mix(preferred,target,step/64);
    if(backgrounds.every(bg => contrast(candidate,bg) >= threshold)) return candidate;
  }
  return target;
}

const properties = [
  'background-color','color','color-scheme','--ui-text','--panel','--border','--muted',
  '--accent','--accent-2','--accent-ink','--active-bg','--active-text','--success','--warning','--warning-ink',
  '--failure','--terminal-bg','--terminal-canvas-bg','--code-bg','--code-type','--code-meta',
  '--terminal-fg','--terminal-selection','--terminal-accent','--terminal-success','--terminal-warning','--terminal-failure',
  ...Array.from({length:16},(_,i)=>'--terminal-ansi-'+i),
];

export function themeProperties(theme) {
  if(!theme) return {};
  const ui = theme.ui, terminal = theme.terminal;
  if(!ui || ![ui.window_bg, ui.panel_bg, ui.text, ui.text_disabled, ui.border].every(rgb)) {
    throw Error('Theme contains invalid interface colors.');
  }
  const panel = ui.panel_bg;
  const canvas = rgb(terminal?.background) ? terminal.background : ui.window_bg;
  // Some custom themes pair a light UI with a dark terminal, or vice versa.
  // Keep the terminal background exact and give chrome its own surface.
  const backing = ink(panel) === ink(ui.window_bg) ? ui.window_bg : panel;
  const paper = ink(panel) === ink(canvas) ? canvas : backing;
  const surfaces = [panel, backing, paper];
  const text = readable(ui.text, surfaces, 6);
  const accentSource = theme.tabbar?.active_border;
  const accent = readable(rgb(accentSource) ? accentSource : [80,140,246], surfaces, 5.5);
  const ansiColor = (index, fallback) => {
    const color = terminal?.ansi_colors?.[index];
    return readable(rgb(color) ? color : fallback, surfaces, 5);
  };
  const ansi = (index, fallback) => css(ansiColor(index, fallback));
  const warning = ansiColor(3,[207,146,69]);
  // Retained output sits on the PTY background, which can have the opposite
  // lightness from the UI. Only semantic labels get contrast adjustment.
  const terminalInk = rgb(terminal?.foreground) ? terminal.foreground : ink(canvas);
  const palette = {};
  for (let i=0; i<16; i++) {
    const color=terminal?.ansi_colors?.[i];
    if (rgb(color)) palette['--terminal-ansi-'+i]=css(color);
  }
  const selection=terminal?.selection;
  if(Array.isArray(selection)&&selection.length===4&&selection.every(v=>Number.isInteger(v)&&v>=0&&v<=255)){
    palette['--terminal-selection']=`rgb(${selection.slice(0,3).join(' ')} / ${selection[3]/255})`;
  }
  const label = (index,fallback) => css(readable(rgb(terminal?.ansi_colors?.[index])
    ? terminal.ansi_colors[index] : fallback,[canvas]));
  return {
    ...palette,'--terminal-fg':css(terminalInk),'--terminal-accent':css(readable(accent,[canvas])),
    '--terminal-success':label(2,[44,175,125]),'--terminal-warning':label(3,[207,146,69]),
    '--terminal-failure':label(1,[219,79,99]),
    'background-color':css(backing), color:css(text), 'color-scheme':ink(panel)===white?'dark':'light',
    '--ui-text':css(text), '--panel':css(panel), '--border':css(readable(ui.border, surfaces, 1.45)),
    '--muted':css(readable(ui.text_disabled, surfaces)), '--accent':css(accent),
    '--accent-2':css(accent), '--accent-ink':css(ink(accent)),
    '--active-bg':css(accent), '--active-text':css(ink(accent)),
    '--success':ansi(2,[44,175,125]), '--warning':css(warning), '--warning-ink':css(ink(warning)),
    '--failure':ansi(1,[219,79,99]), '--code-type':ansi(6,[68,170,237]),
    '--code-meta':ansi(5,[172,104,224]), '--terminal-bg':css(paper),
    '--terminal-canvas-bg':css(canvas), '--code-bg':css(paper),
  };
}

export function applyTheme(style, theme) {
  const values = themeProperties(theme);
  for(const key of properties) {
    if(key in values) style.setProperty(key, values[key]);
    else style.removeProperty(key);
  }
}

export function paletteColors(palette) {
  const valid = [palette?.background,palette?.foreground,palette?.cursor].every(rgb) &&
    Array.isArray(palette.ansi) && palette.ansi.length===16 && palette.ansi.every(rgb);
  return valid ? [palette.foreground,palette.background,palette.cursor,...palette.ansi] : null;
}

export function renderThemeSample(sample,{foreground,background,cursor,ansi}) {
  sample.style.color = css(foreground);
  sample.style.backgroundColor = css(background);
  sample.style.setProperty('--sample-prompt',css(ansi[6]));
  sample.style.setProperty('--sample-output',css(ansi[2]));
  sample.style.setProperty('--sample-cursor',css(cursor));
}

export function renderThemePreview(document, palette, saved, id='appearance') {
  const panel = document.querySelector('#'+id+'-preview');
  if(!panel) return;
  const valid = paletteColors(palette);
  panel.hidden = !valid;
  if(!valid) return;
  const {foreground,background,ansi} = palette;
  renderThemeSample(document.querySelector('#'+id+'-sample'),palette);
  document.querySelector('#'+id+'-swatches').replaceChildren(...ansi.map((channels,index)=>{
    const tile=document.createElement('span');
    tile.style.backgroundColor=css(channels);
    tile.title='ANSI ' + index + ' · #' + channels.map(v=>v.toString(16).padStart(2,'0')).join('');
    return tile;
  }));
  const ratio=contrast(foreground,background);
  document.querySelector('#'+id+'-contrast').textContent =
    (saved?'Applied':'Preview')+' · '+ratio.toFixed(1)+':1'+(ratio<4.5?' · Low contrast':'');
}
