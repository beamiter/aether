import {createHeldKeys, keyboardChord, shortcutBindings} from './shortcut-settings.js';
import {modifierKey} from './terminal-keys.js';
import {fuzzyHistoryMatch} from './command-history.js';
import {bindEditorInput, bindFilterInput} from './filter-input.js';
import {tabQuery} from './terminal-tab-picker.js';
import {pageIndex} from './list-page.js';
import {wallpaperQuery} from './wallpaper-scenes.js';

// The Session controls form is separate from the terminal's live IME.
export function installCommandLine(document, input, send) {
  const held = createHeldKeys();
  const snapshot = () => {
    const {value:text, selectionStart:start, selectionEnd:end, selectionDirection:direction} = input;
    return text ? {text, selection:start == null ? null : [start, end, direction]} : null;
  };
  let confirmed = snapshot();
  // Save the original range before an IME replaces selected text. For an
  // input-only sequence the last ordinary edit is the rollback point.
  input.addEventListener('compositionstart', () => {
    if (!editor.composing) confirmed = snapshot();
  });
  function accept() {
    confirmed = snapshot();
    send.disabled = input.disabled;
    send.title = '';
  }
  function waitForEdit() {
    send.disabled = true;
    send.title = 'Finish composing or edit the command before sending.';
  }
  const editor = bindEditorInput(input, accept, waitForEdit, waitForEdit);
  send.addEventListener('pointerdown', event => {
    if (editor.composing) event.preventDefault();
  });
  // The write receipt can re-enable the form or return focus to the PTY
  // before keyup. A second newline could answer the next prompt.
  document.addEventListener('keyup', held.release, true);
  document.defaultView?.addEventListener('blur', held.clear);
  document.addEventListener('keydown', event => {
    if (event.defaultPrevented ||
        (event.key !== 'Enter' && event.code !== 'Enter' && event.code !== 'NumpadEnter')) return;
    const fromLine = event.target === input || event.target === send;
    if (event.isComposing || event.keyCode === 229 || event.key === 'Process') {
      if (fromLine) held.holdComposition(event);
      return;
    }
    if (held.blocks(event, true) || (fromLine && event.repeat)) return event.preventDefault();
    if (!fromLine) return;
    held.hold(event);
    if (editor.composing) event.preventDefault();
  }, true);
  return {
    get composing() { return editor.composing; },
    capture: () => editor.composing ? confirmed : snapshot(),
    restore(draft) {
      editor.reset();
      input.value = draft?.text ?? '';
      if (draft?.selection) input.setSelectionRange(...draft.selection);
      accept();
    },
  };
}

// Use the same action objects and availability checks as keyboard shortcuts.
// Only complete phrases can promote a command above a matching tab title.
const terminalAliases = new Map([
  ['edit:quick_select', '快速选择', '快速提取', '提取路径', '复制路径'],
  ['search:open', '查找文本', '查找终端', '搜索终端', '终端查找', '终端搜索'],
  ['block:search', '跨块搜索', '跨块查找', '搜索命令块', '查找命令块'],
  ['history:open', '命令历史', '历史命令', '搜索命令历史', '查找历史命令'],
  ['session:new', '新建标签', '新建标签页', '新标签页'],
  ['session:new_shell', '新建shell标签', '新建终端标签'],
  ['session:new_block', '新建block标签', '新建块标签'],
  ['session:new_unified', '新建unified标签', '新建统一标签'],
  ['session:new_chat', '新建chat标签', '新建聊天标签'],
  ['session:rename', '重命名标签', '标签重命名'],
  ['session:duplicate', '复制标签页', '复制标签'],
  ['session:pin', '切换标签置顶'],
  ['session:mark', '切换标签标记'],
  ['session:private_title', '切换标题隐私'],
  ['session:prev', '上一个标签', '上一个标签页', '上一标签页'],
  ['session:next', '下一个标签', '下一个标签页', '下一标签页'],
  ['session:recent', '最近标签', '最近标签页', '切回标签页'],
  ['session:find_tab', '查找标签', '查找标签页', '搜索标签'],
  ['ui:filter_tabs', '筛选标签', '筛选终端', '过滤标签'],
  ['session:find_pane', '查找窗格', '查找分屏', '搜索窗格'],
  ['pane:next', '下一个窗格', '下一个分屏'],
  ['pane:prev', '上一个窗格', '上一个分屏'],
  ['pane:recent', '最近窗格', '最近分屏', '切回窗格'],
  ['terminal:split_vertical', '左右分屏', '左右拆分', '左右分栏'],
  ['terminal:split_horizontal', '上下分屏', '上下拆分', '上下分栏'],
  ['pane:map', '窗格地图', '窗格编号', '选择窗格', '交换窗格'],
  ['pane:move_to_tab', '移到新标签页', '窗格移到新标签页', '拆出窗格'],
  ['pane:layout_grid', '网格布局', '平铺窗格', '网格分屏'],
  ['pane:layout_columns', '等宽列', '窗格等宽', '等宽分栏'],
  ['pane:layout_rows', '等高行', '窗格等高', '等高分屏'],
  ['pane:layout_main_left', '主窗格靠左', '主窗格在左'],
  ['pane:layout_main_top', '主窗格靠上', '主窗格在上'],
  ['pane:layout_previous', '上次布局', '上一个布局', '切回布局'],
  ['pane:zoom', '缩放窗格', '缩放分屏', '最大化窗格'],
  ['font:zoom_in', '放大字体', '增大字号', '字体放大'],
  ['font:zoom_out', '缩小字体', '减小字号', '字体缩小'],
  ['font:zoom_reset', '重置字体', '重置字号', '恢复字号'],
  ['edit:copy_directory', '复制当前目录', '复制工作目录', '复制目录'],
  ['wallpaper:toggle', '切换壁纸', '切换工作区壁纸'],
  ['wallpaper:show', '显示壁纸'],
  ['wallpaper:hide', '隐藏壁纸'],
  ['wallpaper:motion', '切换壁纸动画', '壁纸动画'],
  ['wallpaper:next', '下一张壁纸', '下一个壁纸'],
  ['wallpaper:previous', '上一张壁纸', '上一个壁纸'],
  ['ui:shortcuts', '快捷键', '键盘快捷键', '快捷键设置'],
  ['ui:toggle_sidebar', '切换侧栏', '切换侧边栏'],
  ['remote:hosts', '远程主机', '远程连接'],
  ['terminal:git_changes', 'git更改', 'git变更', 'git差异'],
  ['workflow:open', '工作流', '查找工作流'],
  ['workspace:search', '搜索会话', '查找会话'],
  ['workspace:queue', '任务队列'],
  ['block:search_workspace', '跨窗格搜索', '跨分屏搜索'],
  ['block:copy_output', '复制命令输出'],
  ['block:copy_current', '复制当前命令'],
  ['ui:settings', '设置', '打开设置', '终端设置'],
].flatMap(([id, ...names]) => names.map(name => [name, id])));

function preferredAction(value) {
  const term = value.replace(/[ 　]/g, '').replace(/^[>＞]/, '').toLowerCase();
  return terminalAliases.get(term) ?? preferredAgentAction(value);
}

const agentPhrase = /^(?:(new|open|resume|continue) )?(codex|agy|antigravity)(?: cli)?(?: (new|open|resume|continue|--continue|--last|sidebar))?$/;
const startsNewSession = verb => verb === 'new' || verb === 'open';

// Resolve complete phrases to existing actions. The query never becomes
// a command line and the normal availability checks still own activation.
function preferredAgentAction(value) {
  if (/[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(value)) return;
  // Move one Chinese action to the front. Keep the original search text
  // and require the remaining words to match the same complete command.
  let term = value.trim().replace(/^[>＞]/, '').trimStart().toLowerCase().replace(/ +/g, ' ');
  const action = /^(打开|新建|恢复|继续)|(打开|新建|恢复|继续)$/.exec(term);
  if (action) {
    const verb = {打开: 'open', 新建: 'new', 恢复: 'resume', 继续: 'resume'}[action[0]];
    const rest = action[1] ? term.slice(action[0].length) : term.slice(0, action.index);
    term = verb + ' ' + rest.replace(/^ | $/g, '');
  }
  if (term === 'codex ide' || term === 'open codex ide') return 'codex_ide:show';
  if (term === 'codex resume --last') return 'agent:resume:codex';
  const match = agentPhrase.exec(term);
  if (!match || (match[1] && match[3])) return;
  const provider = match[2] === 'antigravity' ? 'agy' : match[2];
  const verb = match[1] || match[3];
  if (provider === 'codex' && (!verb || verb === 'sidebar')) return 'workspace:codex';
  if (!verb || startsNewSession(verb)) return 'agent:launch:' + provider;
  if (verb === 'resume' || verb === 'continue' || (provider === 'codex' ? verb === '--last' : verb === '--continue')) {
    return 'agent:resume:' + provider;
  }
}

// A partial option can match a command description, and "new" also
// occurs in "Resume … in new tab". Keep these results for explicit selection.
function requiresAgentChoice(term) {
  if (/(?:^|\s)--/.test(term) && /(?:^|\s)(?:codex|agy|antigravity)(?=\s|$)/.test(term)) return true;
  const match = agentPhrase.exec(term.replace(/ +/g, ' '));
  return match?.[1] && match[3] && match[3] !== 'sidebar' && startsNewSession(match[1]) !== startsNewSession(match[3]);
}

function exactPaletteMatch(label, lowerTerm, keys) {
  return label === lowerTerm || keys.some(key => key.toLowerCase() === lowerTerm);
}

function paletteScore(label, lowerTerm, words, keys) {
  if (exactPaletteMatch(label, lowerTerm, keys)) return 0;
  if (label.startsWith(lowerTerm)) return 1;
  const labelWords = label.split(/[\s:/-]+/);
  if (words.every(word => labelWords.some(token => token.startsWith(word)))) return 2;
  if (words.every(word => label.includes(word))) return 3;
  return 4;
}

function paletteDetail(action) {
  return typeof action.paletteDetail === 'function' ? action.paletteDetail() : action.paletteDetail ?? '';
}

// Normalize only the leading scope character, never a path, draft or
// search term supplied to another tool.
function scopePrefix(raw, sources) {
  if (!raw) return '';
  const key = raw[0].replace(/[＞＃＠！＝：？／]/u, char => String.fromCharCode(char.charCodeAt(0) - 0xfee0));
  return key === '>' || Object.hasOwn(sources, key) ? key : '';
}

const paletteLimit = 4096;
function paletteQuery(value, sources) {
  const raw = value.trimStart();
  const prefix = scopePrefix(raw, sources);
  const body = raw.slice(prefix.length).trimStart();
  // A trailing space can change which command matches the history query.
  const term = prefix === '@' ? body : body.trimEnd();
  // The field admits two extra UTF-16 units so even a final surrogate
  // pair can cross the limit. Count the entire input, including its scope.
  const filter = value.length > paletteLimit ? {error:'Search is limited to 4,096 characters.'} :
    prefix === '#' ? tabQuery(term) : null;
  return {value, prefix, body, term, filter};
}

// Prefer exact words in labels and active bindings. Only fall back to a
// subsequence when a normal search produced no results.
export function paletteMatches(value, actions, keysFor, sources = {}) {
  return matchQuery(paletteQuery(value, sources), actions, keysFor, sources);
}

function matchQuery({value, prefix, term, filter}, actions, keysFor, sources) {
  if (filter?.error) return [];
  if (prefix && prefix !== '>' && prefix !== '#') return sources[prefix](term);
  const scenes = prefix === '#' ? null : wallpaperQuery(term);
  if (scenes !== null) return scenes.flatMap(id => actions.filter(action => action.id === id));
  const rows = prefix === '#' ? [] : [...actions];
  if (sources['#'] && (prefix === '#' || !prefix && term)) rows.push(...sources['#'](filter));
  if (!term || filter?.structured) return rows;
  const lowerTerm = term.toLowerCase();
  const words = lowerTerm.split(/\s+/);
  const preferred = preferredAction(value);
  const first = preferred && actions.find(action => action.id === preferred);
  // Five match grades plus exact aliases. Appending in source order keeps
  // ties stable and reads the current shortcut map only once per candidate.
  const groups = [[], [], [], [], [], []];
  let matches = 0;
  for (const action of rows) {
    if (action === first || (prefix !== '#' && action.id === lowerTerm)) {
      groups[0].push(action);
    } else {
      const keys = keysFor(action);
      const label = action.label.toLowerCase();
      const text = [label, paletteDetail(action), ...keys].join(' ').toLowerCase();
      if (!words.every(word => text.includes(word))) continue;
      groups[1 + paletteScore(label, lowerTerm, words, keys)].push(action);
    }
    matches++;
  }
  if (matches) return groups.flat();
  if (term.length < 3) return [];
  return rows.filter(action => words.every(word => fuzzyHistoryMatch(action.label, word)));
}

export function installTerminalShell(document, {actions, isComposing, keyboardScope, paletteScope = keyboardScope,
    promptInput = () => false, commandLineInput,
    sources = {}, onOpen = () => {}, beforeRun = () => {}}) {
  const dialog = document.querySelector('#command-palette');
  const query = document.querySelector('#command-palette-query');
  const list = document.querySelector('#command-palette-results');
  const empty = document.querySelector('#command-palette-empty');
  const count = document.querySelector('#command-palette-count');
  const dismiss = document.querySelector('#command-palette-close');
  const paletteButton = document.querySelector('#command-palette-open');
  const paletteAction = {id: 'ui:command_palette', label: 'Command palette',
    shortcuts: [['ctrl+shift+p', 'Ctrl+Shift+P']], run: toggle};
  const bindable = [...actions, paletteAction];
  let rows = [], defaultButton = null, resultStop = null, search = null;
  let lostTabQuery = null;
  let bindings;
  const shortcutLabels = new Map();
  const heldKeys = createHeldKeys();
  const holdKey = heldKeys.hold;
  const outsidePrompt = createHeldKeys(), outsideLine = createHeldKeys();

  function keysFor(action) {
    return shortcutLabels.get(action) ?? [];
  }

  function shortcuts({details = false} = {}) {
    const rows = new Map();
    for (const action of bindable) {
      if (!action.id) continue;
      const row = {id: action.id, label: action.label, keys: [...keysFor(action)]};
      if (details) Object.assign(row, {chords: [], defaults: [], defaultChords: [], changed: false});
      rows.set(action, row);
    }
    if (details) {
      // Compare effective owners by canonical chord. Display aliases and
      // ordering can differ even when the binding hasn't changed.
      for (const [key, {action}] of bindings) rows.get(action)?.chords.push(key);
      for (const [key, {action, display}] of shortcutBindings(bindable).bindings) {
        const row = rows.get(action);
        if (!row) continue;
        row.defaults.push(display);
        row.defaultChords.push(key);
        if (bindings.get(key)?.action !== action) row.changed = true;
      }
      for (const row of rows.values()) row.changed ||= row.chords.length !== row.defaults.length;
    }
    return [...rows.values()];
  }

  function updateHint(action, label, target) {
    const keys = keysFor(action);
    if (label) {
      label.textContent = keys.join(' / ');
      label.hidden = keys.length === 0;
    }
    if (target) {
      // A '+' key cannot appear in aria-keyshortcuts as a literal separator.
      const accessible = keys.filter(key => !key.endsWith('++') && key !== '+')
        .map(key => key.replace(/Ctrl\+/g, 'Control+').replace(/Super\+/g, 'Meta+'));
      if (accessible.length) target.setAttribute('aria-keyshortcuts', accessible.join(' '));
      else target.removeAttribute('aria-keyshortcuts');
    }
  }

  function setShortcuts(overrides) {
    const next = shortcutBindings(bindable, overrides);
    bindings = next.bindings;
    // Group once per binding change, not once per row and sort comparison.
    shortcutLabels.clear();
    for (const {action, display} of bindings.values()) {
      const keys = shortcutLabels.get(action);
      if (keys) keys.push(display);
      else shortcutLabels.set(action, [display]);
    }
    for (const action of actions) {
      for (const target of action.shortcutTargets ?? []) updateHint(action, null, target);
    }
    updateHint(paletteAction, paletteButton.querySelector?.('kbd'), paletteButton);
    if (dialog.open && !currentQuery()) {
      clearResults();
    } else if (dialog.open) {
      const matches = matchQuery(search, actions, keysFor, sources);
      if (!sameRows(matches)) {
        render({next:search, matches});
      } else {
        rows.forEach(({action, hint}) => updateHint(action, hint));
        refreshAvailability();
      }
    }
    return next.diagnostics;
  }

  function run(action, row) {
    if (action.enabled && !action.enabled()) {
      // A stale click must not select a different default or scan the
      // roster a second time. Only retire the row that failed validation.
      if (row) {
        showUnavailable(row);
        if (row.button === defaultButton) {
          defaultButton.removeAttribute('data-default-action');
          defaultButton = null;
        }
      }
      return;
    }
    if (dialog.open) closePalette();
    beforeRun(action);
    action.run();
  }

  function showUnavailable({action, button, reason}) {
    if (button.getAttribute('aria-disabled') !== 'true') button.setAttribute('aria-disabled', 'true');
    const message = action.unavailableReason?.() ?? 'Not available in this view.';
    if (reason.textContent !== message) reason.textContent = message;
    if (reason.hidden) reason.hidden = false;
  }

  function updateAvailability(row, pass) {
    const {action, button, reason} = row;
    if (action.enabled && !action.enabled(pass)) {
      showUnavailable(row);
      return false;
    }
    if (button.getAttribute('aria-disabled') !== null) button.removeAttribute('aria-disabled');
    const detail = paletteDetail(action);
    if (reason.textContent !== detail) reason.textContent = detail;
    if (reason.hidden !== !detail) reason.hidden = !detail;
    return true;
  }

  function updateResults() {
    let nextDefault = null;
    const pass = {};
    // Don't substitute another destination when an exact action is disabled.
    // Lower-ranked results remain selectable by pointer or arrow keys.
    const first = rows[0], preferred = preferredAction(query.value);
    const exactAction = preferred && first?.action.id === preferred;
    const term = search?.term.toLowerCase();
    const exact = row => exactPaletteMatch(row.title.toLowerCase(), term, keysFor(row.action));
    const exactOnly = term && first && exact(first);
    for (const row of rows) {
      if (!updateAvailability(row, pass) || nextDefault) continue;
      if (row === first || (!exactAction && !row.action.requireTopMatch && (!exactOnly || exact(row)))) {
        nextDefault = row.button;
      }
    }
    if (lostTabQuery !== null ||
        (first?.action.requireTopMatch && !exactAction && !exactOnly && requiresAgentChoice(term))) nextDefault = null;
    if (defaultButton === nextDefault && resultStop) return;
    defaultButton?.removeAttribute('data-default-action');
    nextDefault?.setAttribute('data-default-action', '');
    defaultButton = nextDefault;
    if (!resultStop || resultStop !== document.activeElement) setResultStop();
  }

  // Tab enters the list at the same command Enter would run, or at the
  // first explanation if there is no default. Browsing a different result
  // updates the Tab stop without changing Enter's target in the field.
  let followResult = true;
  function setResultStop(button = defaultButton ?? rows[0]?.button) {
    followResult = true;
    if (resultStop === button) return;
    if (resultStop) resultStop.tabIndex = -1;
    if (button) button.tabIndex = 0;
    resultStop = button;
  }

  // Keep the current query, selected result and DOM focus on state changes.
  function refreshAvailability() {
    if (!dialog.open || !currentQuery()) return;
    const previous = defaultButton;
    updateResults();
    if (previous !== defaultButton) revealDefault();
  }

  function currentQuery() {
    return !input.composing && query.value === search?.value;
  }

  function clearResults() {
    rows = [];
    resultStop = defaultButton = search = null;
    list.replaceChildren();
    count.textContent = '';
    empty.hidden = true;
  }

  function sameRows(matches) {
    return matches.length === rows.length && matches.every((action, index) => {
      const row = rows[index];
      return action === row.action && action.label === row.title && action.paletteIcon === row.icon;
    });
  }

  function revealResult(button) {
    button?.scrollIntoView?.({block:button.offsetHeight > list.clientHeight ? 'start' : 'nearest'});
  }

  // Enter from the query can skip several unavailable results. Keep that
  // destination visible without stealing focus from a browsed result.
  function revealDefault() {
    if (dialog.open && document.activeElement === query && defaultButton) {
      revealResult(defaultButton);
    }
  }

  // Reflow can push the focused row out of sight. A scroll at an unchanged
  // size, however, can mean the user is browsing away from that row.
  const Observe = document.defaultView?.ResizeObserver;
  if (Observe) {
    let width, height;
    const trackedResult = () => document.activeElement === query ? defaultButton :
      document.activeElement === resultStop ? resultStop : null;
    list.addEventListener('scroll', () => {
      const button = trackedResult();
      if (!button || list.clientWidth !== width || list.clientHeight !== height) return;
      const row = button.getBoundingClientRect(), bounds = list.getBoundingClientRect();
      followResult = row.bottom > bounds.top && row.top < bounds.bottom;
    });
    new Observe(() => {
      width = list.clientWidth;
      height = list.clientHeight;
      if (!dialog.open || !currentQuery()) return;
      revealScope();
      if (followResult) revealResult(trackedResult());
    }).observe(list);
  }

  function render({next = paletteQuery(query.value, sources),
      matches = matchQuery(next, actions, keysFor, sources), fromInput = false} = {}) {
    const scopeChanged = search?.prefix !== next.prefix;
    if (search?.value !== next.value) list.scrollTop = 0;
    // Keep Enter blocked if cancelling preedit restores the same query
    // after a privacy update cleared the previous results.
    if (lostTabQuery !== next.value) lostTabQuery = null;
    search = next;
    if (list.inert) {
      list.inert = false;
      list.removeAttribute('aria-busy');
    }
    for (const selector of scopeButtons) {
      const pressed = String(search.prefix === selector.dataset.scope);
      if (selector.getAttribute('aria-pressed') !== pressed) selector.setAttribute('aria-pressed', pressed);
    }
    if (!scopeButtons.includes(document.activeElement)) setScopeStop();
    if (dialog.open && scopeChanged) revealScope();
    // Only reuse the current list while typing. Privacy changes and opening
    // the dialog must discard old buttons even when labels happen to match.
    empty.hidden = matches.length > 0;
    if (!empty.hidden) {
      empty.textContent = search.filter?.error ?? (search.prefix === '#'
        ? 'No matching tabs. Try type:local, is:split or dir:"/work/Client A".'
        : 'No matching commands');
    }
    const invalid = String(!!search.filter?.error);
    if (query.getAttribute('aria-invalid') !== invalid) query.setAttribute('aria-invalid', invalid);
    if (fromInput && dialog.open && sameRows(matches)) {
      updateResults();
      showCount();
      revealDefault();
      return;
    }
    const focusedAction = rows.find(({button}) => button === document.activeElement)?.action;
    // Tabs are fresh actions on every refresh. Keep the exact group and
    // pane owner, never a matching title or a different tab at that index.
    const tab = focusedAction?.paletteTab;
    const restore = tab ? matches.find(({paletteTab}) =>
      paletteTab && paletteTab.id === tab.id && paletteTab.target === tab.target) : focusedAction;
    if (tab && !restore) lostTabQuery = next.value;
    resultStop = null;
    rows = matches.map(action => {
      const item = document.createElement('li');
      const button = document.createElement('button');
      const label = document.createElement('span');
      const {label: title, paletteIcon: icon} = action;
      label.textContent = title;
      button.type = 'button';
      button.tabIndex = -1;
      button.addEventListener('focus', () => {
        setResultStop(button);
        if (lostTabQuery !== null) {
          lostTabQuery = null;
          updateResults();
          showCount();
        }
      });
      if (icon?.localName === 'svg') button.append(icon.cloneNode(true));
      button.append(label);
      const reason = document.createElement('small');
      label.append(reason);
      const hint = document.createElement('kbd');
      updateHint(action, hint);
      button.append(hint);
      const row = {item, action, button, reason, hint, title, icon};
      button.addEventListener('click', () => {
        if (dialog.open && currentQuery() && rows.includes(row) &&
            button.getAttribute('aria-disabled') !== 'true') run(action, row);
      });
      item.append(button);
      return row;
    });
    updateResults();
    list.replaceChildren(...rows.map(row => row.item));
    showCount();
    if (focusedAction) (rows.find(({action}) => action === restore)?.button ?? query).focus();
    if (document.activeElement === query) list.setAttribute('data-query-focus', '');
    else list.removeAttribute('data-query-focus');
    revealDefault();
  }

  function showCount() {
    const text = !rows.length ? '' : lostTabQuery !== null ? 'Tab changed. Choose again.' :
      rows.length + (rows.length === 1 ? ' result' : ' results');
    if (count.textContent !== text) count.textContent = text;
  }

  function closePalette() {
    dialog.close();
    // With no previously focused control the browser can keep sending keys
    // to the hidden query until the next frame. Respect normal focus restore.
    if (!dialog.open && dialog.contains?.(document.activeElement)) document.activeElement.blur();
  }

  function toggle() {
    if (dialog.open) {
      closePalette();
      return;
    }
    input.reset();
    lostTabQuery = null;
    query.value = '';
    onOpen();
    render();
    dialog.showModal();
    query.focus();
  }

  const scopeButtons = [...(dialog.querySelectorAll?.('button[data-scope]') ?? [])];
  function setScopeStop(button = scopeButtons.find(b => b.dataset.scope === search?.prefix) ?? scopeButtons[0]) {
    for (const selector of scopeButtons) {
      const index = selector === button ? 0 : -1;
      if (selector.tabIndex !== index) selector.tabIndex = index;
    }
  }
  function revealScope() {
    const button = scopeButtons.find(button => button.tabIndex === 0);
    const group = button?.parentElement;
    if (group && (group.scrollHeight > group.clientHeight || group.scrollWidth > group.clientWidth))
      button.scrollIntoView({block:'nearest', inline:'nearest'});
  }
  function changeScope(key) {
    if (!dialog.open || !currentQuery()) return;
    query.value = (key === search.prefix ? '' : key+' ') + search.body;
    query.focus();
    render();
  }
  for (const selector of scopeButtons) {
    selector.addEventListener('focus', () => setScopeStop(selector));
    selector.addEventListener('click', () => changeScope(selector.dataset.scope));
  }
  document.addEventListener('aether-tab-privacy-changed', () => {
    if (!dialog.open) return;
    if (currentQuery()) render();
    else clearResults();
  });
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    input.reset();
    lostTabQuery = null;
    query.value = '';
    clearResults();
  });
  dialog.addEventListener('cancel', event => { if (input.composing) event.preventDefault(); });
  paletteButton.addEventListener('click', toggle);
  dismiss.addEventListener('click', closePalette);
  const input = bindFilterInput(query, () => {
    if (dialog.open) render({fromInput:true});
  }, () => {
    // The previous results may remain visible while the IME owns the
    // field. Never preview a partial query or activate its old default.
    list.inert = true;
    list.setAttribute('aria-busy', 'true');
  });
  query.addEventListener('focus', () => {
    list.setAttribute('data-query-focus', '');
    setResultStop();
    setScopeStop();
    revealScope();
    revealDefault();
  });
  query.addEventListener('focusout', () => list.removeAttribute('data-query-focus'));
  dialog.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229 || event.key === 'Process' || input.composing || isComposing()) {
      heldKeys.holdComposition(event);
      return;
    }
    if (event.defaultPrevented || event.getModifierState?.('AltGraph')) return;
    // Navigation and editing may repeat inside the palette. Escape or a
    // mouse click can give the PTY focus before the key is released.
    if (!event.repeat) holdKey(event, {allowRepeat:true});
    // Ctrl+Space can switch input methods and still click a focused
    // button on release. Leave the first key in the field to the IME.
    if (event.key === ' ' && event.ctrlKey) {
      if (event.target !== query) event.preventDefault();
      if (!event.repeat) holdKey(event);
      return;
    }
    // WebKit's search field can consume Escape even with an empty query.
    if (event.key === 'Escape') {
      event.preventDefault();
      if (!event.repeat) {
        holdKey(event);
        closePalette();
      }
      return;
    }
    if (event.key === 'F5' && !event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey &&
        currentQuery() && search.prefix === '#') {
      event.preventDefault();
      if (!event.repeat) {
        holdKey(event);
        if (event.target !== resultStop) query.focus();
        render();
      }
      return;
    }
    const backTab = event.key === 'ISOLeftTab' || event.key === 'ISO_Left_Tab';
    const tab = event.key === 'Tab' || event.code === 'Tab' || backTab;
    if (tab && !event.ctrlKey && !event.altKey && !event.metaKey) {
      // Browser chrome can take focus at either edge of a modal. Keep native
      // Tab order inside, wrapping only between Close and the last stop.
      const last = resultStop ?? scopeButtons.find(button => button.tabIndex === 0) ?? query;
      const reverse = event.shiftKey || backTab;
      if (event.target === (reverse ? dismiss : last)) {
        event.preventDefault();
        (reverse ? last : dismiss).focus();
      }
      return;
    }
    if (event.ctrlKey && !event.altKey && !event.metaKey && currentQuery()) {
      if (!event.shiftKey && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        holdKey(event);
        query.focus();
        // On overflow even whitespace around the scope can fill the field.
        // Preserve a leading scope character and make the rest replaceable.
        const start = query.value.length > paletteLimit ? scopePrefix(query.value, sources).length :
          search.prefix ? query.value.length - search.body.length : 0;
        query.setSelectionRange(start, query.value.length);
        return;
      }
      if (scopeButtons.length && tab) {
        event.preventDefault();
        if (event.repeat) return;
        holdKey(event);
        const index = scopeButtons.findIndex(button => button.dataset.scope === search.prefix);
        const length = scopeButtons.length;
        const next = event.shiftKey || backTab ? (index <= 0 ? length - 1 : index - 1) : (index + 1) % length;
        changeScope(scopeButtons[next].dataset.scope);
        return;
      }
    }
    const scope = scopeButtons.indexOf(event.target);
    if (scope >= 0) {
      // Move focus without committing a different source or editing the
      // query. Enter and Space retain the button's native activation.
      if (event.key === 'Enter') {
        if (event.repeat) event.preventDefault();
        else holdKey(event);
      }
      if (event.ctrlKey || event.shiftKey || event.altKey || event.metaKey || !currentQuery()) return;
      const length = scopeButtons.length;
      const next = {ArrowLeft:(scope+length-1)%length, ArrowRight:(scope+1)%length,
        Home:0, End:length-1}[event.key];
      if (next !== undefined) {
        event.preventDefault();
        scopeButtons[next].focus();
      }
      return;
    }
    const fromQuery = event.target === query;
    const index = fromQuery ? -1 : rows.findIndex(({button}) => button === event.target);
    if (event.key === 'Enter') {
      const close = event.target === dismiss;
      if (!close && !fromQuery && index < 0) return;
      event.preventDefault();
      if (!event.repeat) {
        holdKey(event);
        if (close) closePalette();
        else if (currentQuery()) (fromQuery ? defaultButton : rows[index].button)?.click();
      }
      return;
    }
    if ((!fromQuery && index < 0) || !currentQuery() ||
        event.shiftKey || event.altKey || event.metaKey) return;
    let key = event.key;
    if (event.ctrlKey) {
      if (key.toLowerCase() === 'n') key = 'ArrowDown';
      else if (key.toLowerCase() === 'p') key = 'ArrowUp';
      else if (key !== 'Home' && key !== 'End') return;
    }
    const edge = key === 'Home' || key === 'End';
    const page = key === 'PageUp' || key === 'PageDown';
    if (edge && fromQuery && !event.ctrlKey) return;
    if (!edge && !page && key !== 'ArrowDown' && key !== 'ArrowUp') return;
    event.preventDefault();
    if (event.ctrlKey) holdKey(event, {allowRepeat:true});
    if (!rows.length) return;
    if (key === 'ArrowUp' && index <= 0) return query.focus();
    const step = key === 'ArrowDown' || key === 'PageDown' ? 1 : -1;
    const next = edge ? (key === 'Home' ? 0 : rows.length - 1) :
      page ? pageIndex(rows, Math.max(0,index), step, list.clientHeight, row => row.button) :
        Math.min(index + step, rows.length - 1);
    const button = rows[next].button;
    button.focus({preventScroll:true});
    revealResult(button);
  });

  document.addEventListener('keydown', event => {
    if (heldKeys.blocks(event)) return event.preventDefault();
    if (event.defaultPrevented || event.getModifierState?.('AltGraph') || event.isComposing || dialog.open && input.composing ||
        event.keyCode === 229 || event.key === 'Dead' || event.key === 'Process' || isComposing()) return;
    // A click can redirect auto-repeat to an unrelated draft. Canvas and
    // IME share one prompt, while the Send line edits a separate command.
    if (event.target && event.key && !modifierKey(event.key)) {
      const prompt = promptInput(event.target), line = event.target === commandLineInput;
      if ((prompt && outsidePrompt.blocks(event)) || (line && outsideLine.blocks(event))) return event.preventDefault();
      if (prompt || line || event.target.closest?.('input, textarea, select, [contenteditable], #terminal-history')) {
        if (!prompt) outsidePrompt.hold(event);
        if (!line) outsideLine.hold(event);
      }
    }
    const action = bindings.get(keyboardChord(event))?.action;
    if (!action) return;
    // Unmodified editing stays with form controls and the palette query. The
    // hidden terminal textarea is the PTY's keyboard surface.
    if (!event.ctrlKey && !event.altKey && !event.metaKey && /^.{1}$/u.test(event.key) &&
        event.target?.id !== 'ime-input' && event.target?.closest?.('input, textarea, [contenteditable]')) return;
    const allowed = action === paletteAction
      ? dialog.open || paletteScope(event.target)
      : !dialog.open && keyboardScope(event.target, action, event);
    if (!allowed) return;
    if (action.shortcutEnabled && (!action.shortcutEnabled() || action.enabled?.() === false)) return;
    // Host shortcuts never become input to the attached PTY.
    event.preventDefault();
    if (!event.repeat) {
      holdKey(event);
      if (action === paletteAction) toggle();
      else run(action);
    }
  }, true);
  // Let registered shortcuts, key recording and IME input handle the
  // chord first. A remaining Ctrl+Space can activate a control on release.
  document.defaultView?.addEventListener('keydown', event => {
    if (event.defaultPrevented || !event.ctrlKey || event.key !== ' ' || event.altKey || event.metaKey ||
        !event.target?.matches?.('button, input[type=checkbox], input[type=radio]') ||
        event.isComposing || event.keyCode === 229 || event.getModifierState?.('AltGraph')) return;
    event.preventDefault();
    if (!event.repeat) holdKey(event);
  });
  document.addEventListener('keyup', event => {
    heldKeys.release(event);
    outsidePrompt.release(event);
    outsideLine.release(event);
  }, true);
  document.defaultView?.addEventListener('blur', () => {
    heldKeys.clear();
    outsidePrompt.clear();
    outsideLine.clear();
  });
  setShortcuts([]);
  return {refreshAvailability, holdKey, isOpen: () => dialog.open, setShortcuts, shortcuts,
    matchesShortcut: (id, event) => bindings.get(keyboardChord(event))?.action.id === id};
}
