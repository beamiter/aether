import {admittedRows, rowCell} from './channel-rows.js';
import {acceptHistoryProjection, CHANNEL_RENDITION_VERSION, CELL_CONCEALED} from './frames-v4.js';

// These are literal Codex CLI activity headings. Other bullets and prose keep
// their original order and text. Output is a view of terminal data, never input.
const activity = /^\s*[•◦●]\s+(?:Explored|Ran|Running|Edited|Added|Deleted|Created|Modified|Moved|Read|Searched|Search|Listed|Viewed|Called|Calling|Used tool|Updated plan|已浏览|已运行|正在运行|已编辑|已添加|已删除|已读取|已搜索|已调用|正在调用)\b/;
const continuation = /^(?:\s{2,}|\s*[└├│┌┊┆↳])/;
const strictInteractive = /(?:Press (?:enter|Enter|esc|Esc)|Esc to cancel|\[y\/n\]|Yes, proceed|Approve this|approval required|Allow once|按\s*Esc\s*取消|允许一次|确认执行|是否要运行)/i;
const promptInteractive = /(?:Would you like to (?:run|allow|apply|proceed|edit)|Do you want to (?:run|allow|apply|proceed)|Approve\b|需要批准|是否允许)/i;
const bulletHeading = /^\s*[•◦●]\s+/;
const MAX_TEXT = 160000;

const ALLOWED_EXTENSIONS = new Set([
  'png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'ico', 'tiff', 'svg', 'pdf',
  'rs', 'toml', 'lock', 'md', 'markdown', 'txt', 'json', 'jsonl', 'yaml', 'yml',
  'ini', 'conf', 'cfg', 'ts', 'tsx', 'js', 'mjs', 'cjs', 'jsx', 'vue', 'svelte',
  'html', 'css', 'scss', 'xml', 'csv', 'tsv', 'log', 'diff', 'patch', 'py', 'pyi',
  'sh', 'bash', 'zsh', 'fish', 'ps1', 'go', 'java', 'kt', 'kts', 'scala', 'c',
  'cc', 'cpp', 'h', 'hpp', 'lua', 'rb', 'swift', 'sql', 'nix', 'dart', 'zig',
  'cs', 'ipynb', 'r', 'tex', 'php', 'proto', 'gradle', 'razor', 'ex', 'exs',
  'properties', 'graphql', 'dockerfile', 'envrc',
]);

function isInteractiveLine(line) {
  if (strictInteractive.test(line)) return true;
  if (bulletHeading.test(line)) return false;
  return promptInteractive.test(line);
}

function hasInteractivePrompt(text) {
  const lines = String(text).split('\n').slice(-18);
  return lines.some(isInteractiveLine);
}

export function gridText(frame) {
  let text = '';
  for (const [index, row] of admittedRows(frame?.rows ?? []).entries()) {
    let line = '';
    for (let col = 0; col < row.length; col++) {
      const cell = rowCell(row, col);
      if (cell.width && !(cell.style & CELL_CONCEALED)) line += cell.text;
    }
    text += line.trimEnd() + ((frame.row_wrapped?.[index] ?? row.wrapped) ? '' : '\n');
    if (text.length > MAX_TEXT) break;
  }
  return text.slice(0, MAX_TEXT);
}

export function codexSections(text) {
  const lines = String(text).slice(-MAX_TEXT).split('\n');
  const sections = [];
  let fenced = false, group = null, body = [];
  const flushBody = () => {
    if (body.length) sections.push({kind:'text', text:body.join('\n')});
    body = [];
  };
  for (const line of lines) {
    if (/^\s*```/.test(line)) fenced = !fenced;
    const promptLine = !fenced && isInteractiveLine(line);
    const head = !fenced && !promptLine && activity.exec(line);
    if (head) {
      flushBody();
      if (!group) { group = {kind:'activity', text:'', count:0, lines:[]}; sections.push(group); }
      group.count++;
      group.lines.push(line);
    } else if (group && !fenced && !promptLine &&
               (continuation.test(line) || !line.trim())) {
      group.lines.push(line);
    } else {
      group = null;
      body.push(line);
    }
  }
  flushBody();
  return sections.map(s => s.kind === 'activity' ? {kind:s.kind, count:s.count, text:s.lines.join('\n')} : s);
}

// Reference buttons only offer the existing authorized local-file preview.
// The preview owns path authorization, confirmation, and owner checks.
export function codexReferences(text) {
  const found = [];
  const token = /(?:^|[\s`("'<>])((?:\.\/|\/)?[\w@.-]+(?:\/[\w@.+-]+)*\.[A-Za-z0-9]{1,12})(?::\d+(?::\d+)?)?/g;
  for (const match of text.matchAll(token)) {
    const path = match[1];
    if (path.includes('..') || path.startsWith('/') || /(?:^|\/)\.git(?:\/|$)/.test(path)) continue;
    const base = path.slice(path.lastIndexOf('/') + 1);
    const dot = base.lastIndexOf('.');
    const ext = dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
    if (!ALLOWED_EXTENSIONS.has(ext) || base.startsWith('.') || path === 'console.log') continue;
    if (!found.some(x => x.path === path)) found.push({path, at:match.index + match[0].indexOf(path)});
    if (found.length >= 24) break;
  }
  return found;
}

export function installCodexReader(document, {getOwner, getFrame, fetchHistory, offerReference, focus, reveal = () => {}}) {
  const root = document.querySelector('#codex-reader');
  // Unit harnesses without a DOM and older embedded pages retain the terminal.
  if (!root?.ownerDocument) return {update() {}, reset() {}};
  const pane = document.querySelector('#active-pane');
  const presentation = active => {
    if (pane?.dataset) {if (active) pane.dataset.codexReader = 'summary';else delete pane.dataset.codexReader;}
  };
  const toggle = root.querySelector('.codex-reader-toggle');
  const body = root.querySelector('.codex-reader-body');
  const note = root.querySelector('.codex-reader-note');
  const refresh = root.querySelector('.codex-reader-refresh');
  let owner = null, enabled = false, raw = false, busy = false, pending = null;
  let revision = null, snapshot = null, generation = 0, dirty = false;
  const opened = new Set();
  function reset() {
    generation++;
    if (pending !== null) clearTimeout(pending);
    pending = null; dirty = false; owner = null; enabled = false; raw = false; revision = snapshot = null;
    opened.clear();body.replaceChildren();root.hidden = true;presentation(false);
  }
  function appendText(node, text, current) {
    const pre = document.createElement('pre');
    pre.textContent = text; node.append(pre);
    for (const ref of codexReferences(text)) {
      const button = document.createElement('button');
      button.type = 'button';button.textContent = 'Preview ' + ref.path;
      button.addEventListener('click', () => {
        if (!current()) return;
        const source = {current, focus:() => {if (!current()) return false;button.focus();return true;}};
        if (!offerReference(text, ref.at, source)) note.textContent =
          'Choose the local folder in File preview first, then select this reference again.';
      });
      node.append(button);
    }
  }
  function render(text, ticket, attachment) {
    if (text === snapshot && !root.hidden) return;
    const sections = codexSections(text), groups = sections.filter(s => s.kind === 'activity');
    if (!groups.length && !codexReferences(text).length) {root.hidden = true;presentation(false);return;}
    snapshot = text;
    const current = () => enabled && generation === ticket && owner === attachment && getOwner() === attachment && snapshot === text;
    const atEnd = body.scrollHeight - body.scrollTop - body.clientHeight < 40;
    const scroll = body.scrollTop;
    body.replaceChildren();
    const retainedKeys = new Set();
    const seenHeads = new Map();
    for (const section of sections) {
      if (section.kind === 'activity') {
        const details = document.createElement('details');
        const firstLine = (section.text.split('\n')[0] || '').slice(0, 140);
        const count = seenHeads.get(firstLine) ?? 0;
        seenHeads.set(firstLine, count + 1);
        const key = `${count}:${firstLine}`;
        retainedKeys.add(key);
        details.open = opened.has(key);
        const summary = document.createElement('summary');
        summary.textContent = section.count + (section.count === 1 ? ' activity' : ' activities') + ' · commands, files and tools';
        details.append(summary);appendText(details, section.text, current);
        details.addEventListener('toggle', () => details.open ? opened.add(key) : opened.delete(key));
        body.append(details);
      } else appendText(body, section.text, current);
    }
    for (const key of opened) if (!retainedKeys.has(key)) opened.delete(key);
    root.hidden = false;body.hidden = raw;presentation(!raw);
    toggle.textContent = raw ? 'Show conversation summary' : 'Use original terminal';
    toggle.setAttribute('aria-expanded', String(!raw));
    note.textContent = 'Recent conversation · live input below. Expand activities or switch to the original terminal for the full output.';
    if (atEnd) body.scrollTop = body.scrollHeight; else body.scrollTop = scroll;
    // The user may have disabled automatic PTY fitting. Keep its actual
    // cursor/input tail visible inside the smaller live viewport as well.
    const follow = () => {if (current() && !raw) reveal();};
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(follow);
    else void Promise.resolve().then(follow);
  }
  async function load() {
    pending = null;
    if (busy || !enabled || !owner || document.hidden) return;
    const attachment = owner, ticket = generation, frame = getFrame();
    if (!frame || frame.screen === 'alternate') return;
    busy = true;dirty = false;refresh.disabled = true;
    try {
      const encoded = await fetchHistory(attachment, {frameVersion:CHANNEL_RENDITION_VERSION,compactOffsets:true,offset:0});
      if (generation !== ticket || owner !== attachment || getOwner() !== attachment || !enabled) return;
      const page = acceptHistoryProjection(encoded, attachment, false, CHANNEL_RENDITION_VERSION);
      // History holds committed rows. The current grid holds the active tail.
      const live = getFrame();
      if (!live || live.screen === 'alternate') return;
      render(page.text + '\n' + gridText(live), ticket, attachment);
    } catch {
      if (generation === ticket) {
        render(gridText(frame), ticket, attachment);
        note.textContent = 'Recent visible output only. Use the original terminal to read earlier history.';
      }
    } finally {busy = false;refresh.disabled = false;
      if (dirty && enabled && !raw && pending === null) pending = setTimeout(load, 250);
    }
  }
  document.addEventListener?.('visibilitychange', () => {
    if (!document.hidden && enabled && dirty && !raw && !busy && pending === null) pending = setTimeout(load, 250);
  });
  toggle.addEventListener('click', () => {raw = !raw;body.hidden = raw;presentation(!raw);
    if (!raw && dirty && !busy && pending === null) pending = setTimeout(load, 250);
    toggle.textContent = raw ? 'Show conversation summary' : 'Use original terminal';
    toggle.setAttribute('aria-expanded', String(!raw));if (raw) focus();});
  refresh.addEventListener('click', () => {if (pending !== null) clearTimeout(pending);pending = null;void load();});
  return {reset, update(attachment, active) {
    if (!active || !attachment || getFrame()?.screen === 'alternate' || hasInteractivePrompt(gridText(getFrame()))) {if (owner) reset();return;}
    if (owner !== attachment) {reset();owner = attachment;enabled = true;}
    const next = getFrame()?.revision;
    if (next === revision) return;
    revision = next;dirty = true;
    if (!raw && !busy && pending === null) pending = setTimeout(load, 250);
  }};
}
