import {admittedRows, rowCell} from './channel-rows.js';
import {acceptHistoryProjection, CHANNEL_RENDITION_VERSION, CELL_CONCEALED} from './frames-v4.js';
import {wrappedCopyEnd} from './terminal-selection.js';

// Only explicit tool headings start a disclosure. A JavaScript word boundary
// after a Chinese character does not match a following space or colon.
const bulletHeading = /^\s*[•◦●]\s+/;
const fileEvidence = /(?:\(\+\d+|\d{1,5}\s*(?:files?\b|个文件)|(?:^|[\s/])(?:Makefile|Dockerfile|README|LICENSE|CHANGELOG|[^\s/]+\.[a-z0-9]{1,12})(?:$|[\s,:，：]))/i;
function activityKind(text) {
  if (/^(?:Explored|已浏览|已探索)$/.test(text)) return 'exploration';
  if (/^(?:Updated plan|已更新计划)$/.test(text)) return 'plan update';
  if (/^(?:Ran|Running|已运行|正在运行)(?=$|[\s:：])/.test(text) &&
      !/^(?:Ran|Running) into\b/.test(text)) return 'command';
  if (/^(?:Called|Calling|Used tool|Spawned|Waited for|Sent input to|Closed agent|Viewed Image|已调用|正在调用)(?=$|[\s:：])/.test(text)) return 'tool call';
  if (/^(?:Search|Searched|Listed|已搜索|已列出)(?=$|[\s:：])/.test(text)) return 'search';
  if (/^(?:Read|Viewed|已读取|已查看|已浏览)[\s:：]/.test(text) && fileEvidence.test(text)) return 'read';
  if (/^(?:Edited|Added|Deleted|Created|Modified|Moved|已编辑|已添加|已删除|已创建|已修改|已移动)[\s:：]/.test(text) &&
      fileEvidence.test(text)) return 'edit';
  return null;
}
const slashChoice = /^\s*(?:[›❯]\s*)?\/[a-z][\w-]*(?:\s{2,}|…\s+)\S/i;
const mentionHelp = /^\s*enter\/tab\s+(?:insert\b|i\w*…)/i;
const mentionChoice = /^\s*(?:[›❯]\s+\S.*  (?:Skill|File|Dir|Plugin|Task)|no matches)\s*$/i;
const picker = /^\s*(?:reverse-i-search\s*[:：]|Select Model and Effort\s*$|Select Reasoning Effort\s*$)|\benter\s+(?:to\s+)?select\s*·\s*esc\s+(?:to\s+)?back\b/i;
const strictInteractive = /(?:Press (?:enter|esc)|Enter to confirm|Esc to cancel|\[y\/n\]|Yes, proceed|Approve this|approval required|Allow once|按\s*(?:Esc\s*取消|回车\s*确认)|允许一次|确认执行|是否要运行|^\s*[›❯]\s*\d+[.)、]\s*\S)/i;
const promptInteractive = /(?:(?:Would you like|Do you want) to (?:run|allow|apply|proceed|edit)|Approve\b|Select an option|需要批准|是否允许|请选择一项)/i;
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
  if (strictInteractive.test(line) || picker.test(line)) return true;
  if (bulletHeading.test(line)) return false;
  return promptInteractive.test(line);
}

function needsTerminal(text) {
  let slash = false, mention = false;
  for (const line of text.split('\n')) {
    // Esc dismisses the menu but leaves the typed query in the composer.
    // The selected row can be the only evidence on a short terminal.
    if (/^\s*[›❯]\s*\/[\w-]*\s*$/.test(line)) {
      if (slash) return true;
      continue;
    }
    if (isInteractiveLine(line) || mentionHelp.test(line)) return true;
    if (mention && /^\s*[›❯] (?:.*\s)?@\S*\s*$/.test(line)) return true;
    slash ||= slashChoice.test(line);
    mention ||= mentionChoice.test(line);
  }
  return false;
}

function recent(text) {
  if (text.length <= MAX_TEXT) return text;
  const start = text.length - MAX_TEXT;
  if (text[start - 1] === '\n') return text.slice(start);
  // Do not interpret a clipped word as a new activity or file reference.
  const skip = /[\uDC00-\uDFFF]/.test(text[start + 1]) ? 2 : 1;
  return '…' + text.slice(start + skip);
}

// An admitted Channel grid has at most 128 rows. Inspect every live row for
// approvals before applying the smaller budget used to display recent text.
function readGrid(frame) {
  let text = '';
  for (const [index, row] of admittedRows(frame?.rows ?? []).entries()) {
    const wrapped = frame.row_wrapped?.[index] ?? row.wrapped;
    const end = (wrapped ? wrappedCopyEnd(frame, index) : frame.hard_copy_ends?.[index]) ?? row.length;
    let line = '';
    for (let col = 0; col < end; col++) {
      const cell = rowCell(row, col);
      if (cell.width && !(cell.style & CELL_CONCEALED)) line += cell.text;
    }
    text += wrapped ? line : line.replace(/ +$/, '') + '\n';
  }
  return text;
}

export function gridText(frame) {
  return recent(readGrid(frame));
}

export function codexSections(text) {
  const lines = recent(String(text)).split('\n');
  const sections = [];
  let fence = '', group = null, body = [], kind = null, branch = false;
  const flushBody = () => {
    if (body.length) sections.push({kind:'text', text:body.join('\n')});
    body = [];
  };
  for (const line of lines) {
    const bullet = bulletHeading.exec(line);
    const content = (bullet ? line.slice(bullet[0].length) : line).trim();
    const marker = /^(`{3,}|~{3,})/.exec(content)?.[0];
    if (fence || marker) {
      if (!fence) fence = marker;
      else if (marker?.startsWith(fence) && marker === content) fence = '';
      group = null;
      body.push(line);
      continue;
    }
    const promptLine = isInteractiveLine(line) || /^\s*[›❯]/.test(line);
    const head = bullet && !promptLine && activityKind(content);
    if (head) {
      flushBody();
      if (!group) { group = {kind:'activity', count:0, lines:[], counts:new Map()}; sections.push(group); }
      kind = head;
      branch = false;
      group.counts.set(kind, (group.counts.get(kind) ?? 0) + 1);
      group.count++;
      group.lines.push(line);
    } else if (group && !promptLine && !bullet && (!content || /^[└├│┌┊┆↳…]/.test(content) ||
               (branch && /^ {4}/.test(line)) || (kind === 'edit' && /^\s+(?:[+@-]|\d+\s)/.test(line)))) {
      branch = !!content;
      group.lines.push(line);
    } else {
      group = null;
      body.push(line);
    }
  }
  flushBody();
  return sections.map(s => s.kind === 'activity' ? {
    kind:s.kind, count:s.count, text:s.lines.join('\n'),
    summary:[...s.counts].map(([label, n]) => n + ' ' + label + (n === 1 ? '' : label === 'search' ? 'es' : 's')).join(' · '),
  } : s);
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
  let rendered = [], inspected = null;
  function clear() {
    snapshot = null;
    rendered = [];
    body.replaceChildren();
    root.hidden = true;
    presentation(false);
  }
  function suspend() {
    generation++;
    if (pending !== null) clearTimeout(pending);
    pending = null; dirty = false; enabled = false; revision = null;
    busy = refresh.disabled = false;
    clear();
  }
  function reset() {
    suspend();
    owner = inspected = null;
    raw = false;
  }
  function schedule() {
    if (enabled && dirty && (!raw || root.hidden) && !document.hidden && !busy && pending === null)
      pending = setTimeout(load, 250);
  }
  function liveText(attachment) {
    const frame = getFrame();
    if (!frame || frame.screen !== 'primary' || attachment !== getOwner() ||
        (frame.session != null && frame.session !== attachment.session) ||
        (frame.epoch != null && frame.epoch !== attachment.epoch)) return null;
    if (inspected?.frame !== frame || inspected.revision !== frame.revision) {
      const text = readGrid(frame);
      inspected = {frame, revision:frame.revision, text:needsTerminal(text) ? null : recent(text)};
    }
    return inspected.text;
  }
  function appendText(node, text, active) {
    const pre = document.createElement('pre');
    pre.textContent = text; node.append(pre);
    for (const ref of codexReferences(text)) {
      const button = document.createElement('button');
      button.type = 'button';button.textContent = 'Preview ' + ref.path;
      button.addEventListener('click', () => {
        const offered = snapshot;
        const current = () => active() && !root.hidden && !raw && snapshot === offered;
        if (!current()) return;
        const source = {current, focus:() => {if (!current()) return false;button.focus();return true;}};
        if (!offerReference(text, ref.at, source)) note.textContent =
          'Choose the local folder in File preview first, then select this reference again.';
      });
      node.append(button);
    }
  }
  function render(text, ticket, attachment) {
    text = recent(text);
    if (text === snapshot) return;
    const sections = codexSections(text);
    if (!sections.some(s => s.kind === 'activity') && !codexReferences(text).length) {
      clear();
      return;
    }
    snapshot = text;
    const current = () => enabled && generation === ticket && owner === attachment && getOwner() === attachment;
    const atEnd = body.scrollHeight - body.scrollTop - body.clientHeight < 40;
    const scroll = body.scrollTop;
    // Read the actual disclosure state. WebKit may still have a toggle
    // event queued when the next frame arrives or the owner changes.
    const opened = new Set(rendered.filter(view => view.details?.open).map(view => view.key));
    const seenHeads = new Map();
    for (const section of sections) {
      if (section.kind !== 'activity') continue;
      const head = section.text.split('\n', 1)[0];
      const count = seenHeads.get(head) ?? 0;
      seenHeads.set(head, count + 1);
      section.key = count + ':' + head;
    }
    // Only rebuild the changed suffix so an earlier selection or focused
    // summary survives an answer streaming into the last paragraph.
    let keep = 0;
    while (keep < sections.length && rendered[keep]?.text === sections[keep].text &&
           rendered[keep].kind === sections[keep].kind) keep++;
    rendered.length = keep;
    const retained = rendered.at(-1)?.end ?? 0;
    while (body.children.length > retained) body.removeChild(body.lastElementChild);
    for (const section of sections.slice(keep)) {
      const index = rendered.length;
      const active = () => current() && rendered[index] === section;
      if (section.kind === 'activity') {
        const details = document.createElement('details');
        section.details = details;
        details.open = opened.has(section.key);
        const summary = document.createElement('summary');
        summary.textContent = section.summary;
        details.append(summary);
        appendText(details, section.text, active);
        body.append(details);
      } else appendText(body, section.text, active);
      section.end = body.children.length;
      rendered.push(section);
    }
    root.hidden = false;body.hidden = raw;presentation(!raw);
    toggle.textContent = raw ? 'Show conversation summary' : 'Use original terminal';
    toggle.setAttribute('aria-expanded', String(!raw));
    note.textContent = 'Recent conversation · live input below. Expand activities or switch to the original terminal for the full output.';
    if (atEnd) body.scrollTop = body.scrollHeight; else body.scrollTop = scroll;
    // The user may have disabled automatic PTY fitting. Keep its actual
    // cursor/input tail visible inside the smaller live viewport as well.
    const follow = () => {if (current() && !raw && snapshot === text) reveal();};
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(follow);
    else void Promise.resolve().then(follow);
  }
  async function load() {
    pending = null;
    if (busy || !enabled || !owner || document.hidden) return;
    const attachment = owner, ticket = generation;
    if (liveText(attachment) === null) {suspend();return;}
    busy = true;dirty = false;refresh.disabled = true;
    let page;
    try {
      const encoded = await fetchHistory(attachment, {frameVersion:CHANNEL_RENDITION_VERSION,compactOffsets:true,offset:0});
      if (generation !== ticket || owner !== attachment) return;
      page = acceptHistoryProjection(encoded, attachment, false, CHANNEL_RENDITION_VERSION);
    } catch {
      // If the page is unavailable, only the current live grid can be shown.
    } finally {
      if (generation === ticket) {
        busy = false;refresh.disabled = false;
        schedule();
      }
    }
    if (generation !== ticket || owner !== attachment) return;
    const live = liveText(attachment);
    if (live === null) {suspend();return;}
    if (document.hidden) {dirty = true;return;}
    // A wrapped final history row continues on the first live row.
    const prefix = page?.rows.length ? page.text + (page.rows.at(-1).wrapped ? '' : '\n') : '';
    render(prefix + live, ticket, attachment);
    if (!page) note.textContent = 'Recent visible output only. Use the original terminal to read earlier history.';
  }
  document.addEventListener?.('visibilitychange', schedule);
  toggle.addEventListener('click', () => {
    if (root.hidden || !enabled || owner !== getOwner()) return;
    raw = !raw;body.hidden = raw;presentation(!raw);
    schedule();
    toggle.textContent = raw ? 'Show conversation summary' : 'Use original terminal';
    toggle.setAttribute('aria-expanded', String(!raw));if (raw) focus();});
  refresh.addEventListener('click', () => {if (pending !== null) clearTimeout(pending);pending = null;void load();});
  return {reset, update(attachment, active) {
    if (!active || !attachment) {if (owner) reset();return;}
    if (owner !== attachment) {reset();owner = attachment;}
    if (liveText(attachment) === null) {if (enabled) suspend();return;}
    enabled = true;
    const next = inspected.revision;
    if (next === revision) return;
    revision = next;dirty = true;
    schedule();
  }};
}
