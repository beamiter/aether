#!/usr/bin/python3
"""Check Codex IDE layout, selection and focus in WebKitGTK with local snapshots.

Run xvfb-run -a /usr/bin/python3 scripts/test-codex-ide-webkit.py after npm ci.
Only the IDE module is loaded. No terminal, app-server or account is used.
"""
import json
from pathlib import Path
import re
import subprocess

import gi

gi.require_version("Gtk", "3.0")
gi.require_version("WebKit2", "4.1")
from gi.repository import GLib, Gtk, WebKit2


ROOT = Path(__file__).resolve().parents[1]
EXERCISE = r"""
(() => {
  const get = name => document.getElementById('codex-ide-' + name);
  const check = (condition, name) => { if (!condition) throw Error(name); };
  const calls = [];
  const api = codex.installCodexIde(document, async name => {
    if (name !== 'codex_ide_snapshot') calls.push(name);
    return null;
  });
  const nav = document.querySelector('#workspace-nav');
  nav.hidden = false;
  check(get('open').parentElement === nav, 'Codex IDE outside activity bar');
  check(get('open').previousElementSibling.id === 'rail-search', 'Codex IDE not below search');
  check(!document.querySelector('#app-header #codex-ide-open'), 'duplicate header entry');
  const sidebar = document.querySelector('#terminal-sidebar');
  if (sidebar) sidebar.hidden = true;
  check(get('open').getBoundingClientRect().width > 0, 'Codex IDE inaccessible with sidebar collapsed');
  get('open').click();
  check(get('open').getAttribute('aria-expanded') === 'true', 'Codex IDE active state missing');
  const entries = Array.from({length:160}, (_, i) => ({
    id:i+1, kind:i%2 ? 'assistant' : 'user', paths:['src/file'+i+'.rs'],
    text:i%2 ? '**Review**\n\n' + 'Long reply body. '.repeat(190) : 'Question '+i
  }));
  entries[1].text += '\n\nName name_v2 𠮷name name2 🧭na**me** cafe\u0301 cafe 编译器 （编译） x🙂x🙂';
  entries[5].paths.push('src/new.rs:2');
  entries[20].paths.push('src/new.rs:3:2');
  entries.push({kind:'activity', id:161, item_type:'commandExecution', text:'Check output',
    details:'before\n'.repeat(35)+'needle\n'+'after\n'.repeat(25), paths:[]});
  const code = 'let value = "'+'\x60'.repeat(3)+'";';
  const tail = {kind:'assistant', id:162, text:'Example\n~~~rust\n'+code+'\n~~~\n', paths:[]};
  entries.push(tail);
  const snapshot = {root:'/work/demo', thread_id:'example', revision:0, ready:true, running:true,
    status:'Working…', entries, threads:[], active_plan:'✓ setup\n▸ build\n○ finish'};
  const render = () => { snapshot.revision++; api.render({lease:1,snapshot:structuredClone(snapshot)}); };
  render();
  const items = get('entries'), panel = get('panel'), input = get('input');
  const first = items.querySelector('pre'), card = items.querySelector('.codex-ide-code-card');
  input.value = 'Draft';
  const checkStableControls = () => {
    const observer = new MutationObserver(() => {});
    for (const id of ['status','progress-toggle','progress','approval','approval-title','allow','deny',
         'input','send','steer','threads','permission','compose-hint']) {
      observer.observe(get(id), {attributes:true, childList:true});
    }
    render();
    const records = observer.takeRecords();
    observer.disconnect();
    check(!records.length, 'unchanged snapshot rewrote controls ' + records.map(r=>r.target.id).join(', '));
  };
  input.focus();
  input.setSelectionRange(1,4,'backward');
  checkStableControls();
  check(document.activeElement === input && input.selectionStart === 1 && input.selectionEnd === 4 &&
        input.selectionDirection === 'backward', 'repeated snapshot changed composer focus or selection');
  const selection = document.getSelection();
  selection.selectAllChildren(first);
  tail.text += ' src/new.rs:7 ';
  render();
  check(selection.toString() === first.textContent, 'earlier selection lost on stream');
  check(items.contains(card), 'unchanged highlighted code replaced');
  selection.removeAllRanges();
  card.querySelector('.codex-ide-quote-code').click();
  const fence = '\x60'.repeat(4);
  check(input.value === 'Draft\n\n'+fence+'rust\n'+code+'\n'+fence+'\n\n', 'wrong fence or code');

  get('files-toggle').click();
  const file = get('files-list').querySelector('.codex-ide-file-name');
  file.focus();
  tail.text += ' src/more.rs ';
  render();
  check(document.activeElement === file, 'file button lost focus');
  const list = get('files-list'), picker = file.parentElement.querySelector('.codex-ide-file-mentions');
  const [previous, position, next] = picker.children;
  check(position.textContent === '3 / 3' && next.disabled && !previous.disabled,
        'latest file mention not selected');
  previous.focus();
  previous.click();
  check(position.textContent === '2 / 3' && file.textContent === 'src/new.rs:3:2',
        'previous file mention lost its location');
  entries[2].paths.push('src/new.rs:1');
  tail.text += ' src/' + 'long-name'.repeat(8) + '.rs ';
  render();
  check(document.activeElement === previous && position.textContent === '3 / 4' &&
        file.textContent === 'src/new.rs:3:2', 'file choice changed during history update');
  check(list.scrollWidth <= list.clientWidth + 1 && picker.getBoundingClientRect().width > 0 &&
        file.getBoundingClientRect().right <= picker.getBoundingClientRect().left + 1,
        'file mention controls overlap or overflow');
  const original = input.value;
  file.parentElement.querySelector('.codex-ide-file-actions button[aria-pressed]').click();
  next.click();
  const pane = get('files-pane');
  check(!get('files-draft').hidden && pane.scrollWidth <= pane.clientWidth + 1 &&
        get('files-review').getBoundingClientRect().width > 0, 'batch controls clipped');
  get('files-review').click();
  check(input.value.startsWith(original) && input.value.endsWith('\n- src/new.rs:3:2') &&
        get('files-draft').hidden && document.activeElement === input, 'review changed locations or draft');
  previous.click();
  get('files-close').click();
  get('files-toggle').click();
  file.parentElement.querySelector('.codex-ide-file-actions button:last-child').click();
  check(get('files-pane').hidden && items.children[20].dataset.questionCurrent === 'true',
        'file jump missed the selected question');
  get('find-toggle').click();
  const query = get('find');
  query.value = '#3';
  query.dispatchEvent(new Event('input'));
  check(get('find-status').textContent === '1 / 2' &&
        items.children[4].dataset.findCurrent === 'true', 'wrong numbered question');
  query.value = '#3 long reply body';
  query.dispatchEvent(new Event('input'));
  check(get('find-status').textContent === '1 / 190' &&
        items.children[5].dataset.findCurrent === 'true', 'numbered reply not scoped');
  query.value = '#2..4 review';
  query.dispatchEvent(new Event('input'));
  get('find-prev').click();
  check(get('find-status').textContent === '3 / 3' &&
        items.children[7].dataset.findCurrent === 'true', 'range search did not wrap within its bounds');
  const draftAtSearch = input.value;
  query.value = '#2..4 in:reply has:Review -has:retry long reply body';
  selection.selectAllChildren(first);
  query.dispatchEvent(new Event('input'));
  check(get('find-status').textContent === '1 / 570' && selection.toString() === first.textContent,
        'message filters lost a selection or a Markdown block '+JSON.stringify([get('find-status').textContent,selection.toString(),first.textContent]));
  selection.removeAllRanges();
  const findKey = (key, options={}) => !query.dispatchEvent(
    new KeyboardEvent('keydown', {key, bubbles:true, cancelable:true, ...options}));
  const results = get('find-results'), resultList = get('find-list');
  const sensitive = get('find-case'), word = get('find-word');
  const search = (text, count) => {
    query.value = text;
    query.dispatchEvent(new Event('input'));
    check(get('find-status').textContent === (count ? '1 / '+count : 'No matches'),
          'wrong count for '+text+': '+get('find-status').textContent);
  };
  search('#1 类型：回复 has:Review name', 5);
  query.setSelectionRange(1,4,'backward');
  check(findKey('w',{altKey:true}) && word.getAttribute('aria-pressed') === 'true' &&
        get('find-status').textContent === '1 / 2' &&
        query.selectionStart === 1 && query.selectionEnd === 4 && query.selectionDirection === 'backward',
        'word shortcut changed query selection or split an identifier');
  sensitive.click();
  check(document.activeElement === query && get('find-status').textContent === '1 / 1' &&
        sensitive.getAttribute('aria-pressed') === 'true', 'case option lost focus or count');
  const recent = get('find-recent'), historyDialog = get('recent-dialog'), searches = get('recent-list');
  check(findKey('Enter'), 'could not navigate before recalling Find');
  search('临时查询', 0);
  sensitive.click(); word.click();
  query.setSelectionRange(1,3,'backward');
  const recall = () => query.value === '#1 类型：回复 has:Review name' &&
        get('find-status').textContent === '1 / 1' && sensitive.getAttribute('aria-pressed') === 'true' &&
        word.getAttribute('aria-pressed') === 'true' && document.activeElement === query &&
        query.selectionStart === 0 && query.selectionEnd === query.value.length;
  check(findKey('ArrowUp',{altKey:true}) && recall() && results.hidden, 'recent query or search modes lost');
  check(findKey('ArrowDown',{altKey:true}) && query.value === '临时查询' &&
        sensitive.getAttribute('aria-pressed') === 'false' && word.getAttribute('aria-pressed') === 'false' &&
        query.selectionStart === 1 && query.selectionEnd === 3 && query.selectionDirection === 'backward',
        'recall lost original options or selection');
  recent.focus(); recent.click();
  check(historyDialog.open && searches.children.length === 2 && document.activeElement === searches.firstElementChild &&
        searches.lastElementChild.textContent.includes('#2..4 review') &&
        historyDialog.scrollWidth <= historyDialog.clientWidth + 1 &&
        historyDialog.scrollHeight <= historyDialog.clientHeight + 1 &&
        get('recent-clear').getBoundingClientRect().bottom <= innerHeight, 'recent search menu clipped or stale');
  searches.firstElementChild.click();
  check(!historyDialog.open && !searches.childElementCount && recall() && input.value === draftAtSearch,
        'recent search click lost focus or changed the draft');
  recent.click(); get('recent-clear').click();
  check(recent.disabled && !historyDialog.open && recall() && !findKey('ArrowUp',{altKey:true}),
        'clearing history changed the active search or kept a recent query');
  const checkMark = expected => {
    check(resultList.querySelector('[aria-current=true] mark')?.textContent === expected,
          'wrong whole-word snippet for ' + expected);
    if (CSS.highlights && window.Highlight)
      check(CSS.highlights.get('codex-conversation-hit')?.values().next().value.toString() === expected,
            'wrong whole-word range for ' + expected);
  };
  get('find-results-toggle').click();
  checkMark('name');
  search('#1 cafe', 1);
  checkMark('cafe');
  search('#1 含：编译', 1);
  checkMark('编译');
  search('#1 x🙂', 2);
  check(findKey('Enter'), 'adjacent match unavailable');
  checkMark('x🙂');
  search('in:reply has:Review Long reply body', 15200);
  check(resultList.children.length === 20 && findKey('Escape'), 'dense whole-word search lost results');
  search('#1 has:review name', 0);
  check(findKey('c',{altKey:true}) && get('find-status').textContent === '1 / 2', 'case filter not restored');
  word.click();
  check(word.getAttribute('aria-pressed') === 'false' && get('find-status').textContent === '1 / 5' &&
        input.value === draftAtSearch, 'word switch did not restore default mode or changed the draft');
  query.value = 'in:reply has:Review long reply body';
  query.dispatchEvent(new Event('input'));
  selection.selectAllChildren(first);
  check(findKey('ArrowDown') && !results.hidden && resultList.children.length === 20 &&
        get('find-status').textContent === '1 / 15200', 'search results not bounded by message');
  check(selection.toString() === first.textContent, 'opening results replaced a text selection');
  selection.removeAllRanges();
  const checkResult = label => {
    const active = resultList.querySelector('[aria-current=true]');
    const bounds = resultList.getBoundingClientRect(), row = active.getBoundingClientRect();
    check(active.querySelector('small').textContent === label &&
          active.querySelector('mark').textContent === 'Long reply body', 'wrong snippet ' + active.textContent);
    check(row.top >= bounds.top - 1 && row.top < bounds.bottom - 5 && bounds.height > 35 &&
          results.scrollWidth <= results.clientWidth+1 && resultList.scrollWidth <= resultList.clientWidth+1 &&
          document.activeElement === query, 'clipped results or lost focus ' + JSON.stringify([row.top,bounds.top,bounds.height,document.activeElement.id]));
  };
  checkResult('#1 · Reply · 1/190');
  const number = get('match-number'), matchDialog = get('match-dialog'), destination = get('match-preview');
  const typeNumber = value => { number.value = value; number.dispatchEvent(new Event('input')); };
  const numberKey = (key, mods={}) => !number.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true,...mods}));
  check(findKey('g',{ctrlKey:true}) && matchDialog.open && document.activeElement === number &&
        number.value === '1' && number.selectionEnd === 1, 'Ctrl+G lost the selected match number');
  const unit = get('match-unit'), jumpHint = get('match-hint');
  const changeUnit = value => { unit.value = value; unit.dispatchEvent(new Event('change')); };
  typeNumber('3810');
  changeUnit('message');
  check(number.value === '21' && number.selectionEnd === 2 && document.activeElement === number &&
        destination.querySelector('small').textContent === '#21 · Reply · 1/190' &&
        jumpHint.textContent === 'Message 21/80 · Match 3801/15200', 'wrong match to message conversion');
  const context = get('match-context'), before = get('match-before'), after = get('match-after');
  const matchPane = get('match-pane'), shortText = destination.textContent;
  check(!before.textContent && !after.textContent && numberKey('x',{altKey:true}) &&
        context.getAttribute('aria-pressed') === 'true' && before.textContent === 'Question · Question 40' &&
        !after.textContent && destination.textContent.length > shortText.length &&
        document.activeElement === number, 'context lost focus or crossed turns');
  check(numberKey('ArrowUp') && number.value === '20' && numberKey('PageDown') && number.value === '40' &&
        get('find-status').textContent === '1 / 15200' && matchDialog.scrollWidth <= matchDialog.clientWidth + 1 &&
        matchDialog.scrollHeight <= matchDialog.clientHeight + 1, 'message stepping moved Find or clipped the picker');
  check(before.textContent === 'Question · Question 78', 'context did not follow Page Down');
  typeNumber('８０');
  const markBox = destination.querySelector('mark').getBoundingClientRect(), viewBox = matchPane.getBoundingClientRect();
  check(before.textContent === 'Question · Question 158' && after.textContent === 'Next · Command · Check output' &&
        markBox.top >= viewBox.top - 1 && markBox.top < viewBox.bottom && matchPane.scrollWidth <= matchPane.clientWidth + 1 &&
        input.value === draftAtSearch, 'wrong context or hidden destination');
  context.click();
  check(!before.textContent && !after.textContent && context.getAttribute('aria-pressed') === 'false' &&
        document.activeElement === number, 'hiding context lost the number field');
  context.click();
  check(numberKey('Enter') && !matchDialog.open && get('find-status').textContent === '15011 / 15200',
        'fullwidth message number lost its first match');
  checkResult('#80 · Reply · 1/190');
  check(findKey('g',{ctrlKey:true}) && unit.value === 'match' && number.value === '15011',
        'jump unit did not reset on open');
  check(!before.textContent && !after.textContent && context.getAttribute('aria-pressed') === 'false',
        'context leaked when reopening the jump dialog');
  typeNumber('15201');
  check(get('match-accept').disabled && numberKey('Enter') && matchDialog.open &&
        !destination.textContent && number.getAttribute('aria-invalid') === 'true', 'invalid number activated');
  typeNumber('１５１９９');
  check(destination.querySelector('small').textContent === '#80 · Reply · 189/190' &&
        destination.querySelector('mark').textContent === 'Long reply body' &&
        matchDialog.scrollWidth <= matchDialog.clientWidth + 1 && get('match-accept').getBoundingClientRect().right <= innerWidth,
        'wrong match preview or overflow');
  check(numberKey('Enter') && !matchDialog.open && get('find-status').textContent === '15199 / 15200',
        'direct match activation lost its ordinal');
  checkResult('#80 · Reply · 189/190');
  const excerpts = get('excerpts'), clipboardText = get('excerpts-preview');
  const copyExcerpts = get('excerpts-copy'), writes = [];
  Object.defineProperty(navigator, 'clipboard', {configurable:true,
    value:{async writeText(value) { writes.push(value); }}});
  const excerptKey = (key,shiftKey=false) => !document.activeElement.dispatchEvent(
    new KeyboardEvent('keydown',{key,shiftKey,bubbles:true,cancelable:true}));
  get('find-copy').click();
  check(excerpts.open && document.activeElement === get('excerpts-current') && clipboardText.readOnly &&
        clipboardText.value.startsWith('#80 · Reply · 189/190') && !writes.length, 'opening preview copied or lost current hit');
  get('excerpts-page').click();
  check(clipboardText.value.startsWith('#61 · Reply') && clipboardText.value.split('\n\n').length === 20 &&
        !writes.length, 'page preview crossed page boundaries');
  get('excerpts-all').click();
  check(clipboardText.value.split('\n\n').length === 80 && clipboardText.value.includes('#80 · Reply · 189/190') &&
        clipboardText.scrollWidth <= clipboardText.clientWidth + 1 &&
        excerpts.scrollWidth <= excerpts.clientWidth + 1 && excerpts.scrollHeight <= excerpts.clientHeight + 1 &&
        copyExcerpts.getBoundingClientRect().bottom <= innerHeight && !writes.length, 'clipped or wrong filtered preview');
  check(excerptKey('F3') && get('find-status').textContent === '15199 / 15200', 'F3 moved the underlying result');
  copyExcerpts.click();
  check(writes.length === 1 && writes[0] === clipboardText.value && !writes[0].includes('/work/demo'),
        'clipboard differed from the preview');
  get('excerpts-choose').click();
  const choices = get('excerpts-list'), boxes = () => choices.querySelectorAll('input');
  check(!clipboardText.value && copyExcerpts.disabled && boxes().length === 20 &&
        document.activeElement === boxes()[19] && choices.querySelector('mark').textContent === 'Long reply body',
        'Choose did not focus the current result with an empty selection');
  const shiftClick = node => node.dispatchEvent(new MouseEvent('click',
    {shiftKey:true,bubbles:true,cancelable:true}));
  boxes()[19].click();
  check(excerptKey('PageUp') && excerptKey('End') && excerptKey('ArrowDown',true) &&
        document.activeElement === boxes()[0] && clipboardText.value.split('\n\n').length === 20 &&
        clipboardText.value.startsWith('#61 · Reply'), 'Shift+Down did not cross the page boundary');
  check(excerptKey('ArrowUp',true) && document.activeElement === boxes()[19] &&
        clipboardText.value.split('\n\n').length === 21, 'Shift+Up lost the off-page anchor');
  shiftClick(choices.querySelectorAll('bdi')[17]);
  check(boxes()[17].checked && boxes()[18].checked && document.activeElement === boxes()[17] &&
        clipboardText.value.startsWith('#58 · Reply') && clipboardText.value.split('\n\n').length === 23,
        'Shift+click on a label did not extend the range');
  shiftClick(boxes()[19]);
  check(!boxes()[17].checked && !boxes()[18].checked && boxes()[19].checked &&
        clipboardText.value.startsWith('#60 · Reply') && clipboardText.value.includes('#80 · Reply · 189/190') &&
        clipboardText.value.split('\n\n').length === 21 && writes.length === 1,
        'Shift+click failed to shrink the range or wrote to the clipboard');
  const chooseAgain = get('excerpts-choose'), savedRange = clipboardText.value;
  const oldEndpoint = boxes()[19];
  clipboardText.scrollTop = 80;
  const excerptReadingTop = clipboardText.scrollTop;
  get('excerpts-current').click();
  check(!boxes().length && chooseAgain.textContent === 'Choose (21)' &&
        clipboardText.value.startsWith('#80 · Reply · 189/190') && !clipboardText.value.includes('#60 · Reply'),
        'switching to Current kept the wrong preview or lost the saved count');
  oldEndpoint.click();
  get('excerpts-page').click();
  check(clipboardText.value.startsWith('#61 · Reply') && chooseAgain.textContent === 'Choose (21)',
        'the search page followed the chooser or a retired input changed the selection');
  get('excerpts-all').click();
  check(clipboardText.value.startsWith('#1 · Reply') && writes.length === 1 &&
        excerpts.scrollWidth <= excerpts.clientWidth + 1 && excerpts.scrollHeight <= excerpts.clientHeight + 1 &&
        chooseAgain.getBoundingClientRect().right <= innerWidth, 'clipped or stale All results');
  chooseAgain.click();
  check(chooseAgain.textContent === 'Choose' && clipboardText.value === savedRange &&
        Math.abs(clipboardText.scrollTop - excerptReadingTop) < 1 && document.activeElement === boxes()[19] &&
        boxes()[19] !== oldEndpoint && boxes()[19].checked && excerptKey('ArrowDown',true) &&
        clipboardText.value.startsWith('#61 · Reply') && clipboardText.value.split('\n\n').length === 20 &&
        document.activeElement === boxes()[0], 'return lost the focused row, scroll position or range anchor');
  get('excerpts-clear').click();
  boxes()[19].focus();
  boxes()[19].click();
  check(excerptKey('PageUp') && document.activeElement === boxes()[0] && excerptKey('ArrowDown') &&
        document.activeElement === boxes()[1], 'selection keyboard navigation lost focus');
  boxes()[1].click();
  check(clipboardText.value.startsWith('#42 · Reply') && clipboardText.value.includes('#80 · Reply · 189/190') &&
        clipboardText.value.split('\n\n').length === 2 && writes.length === 1 &&
        get('excerpts-summary').textContent.startsWith('2 selected'), 'incorrect cross-page selection');
  check(excerptKey('PageDown') && boxes()[19].checked && excerptKey('End') &&
        document.activeElement === boxes()[19], 'returning to a page lost the selection');
  check(excerpts.scrollWidth <= excerpts.clientWidth + 1 && excerpts.scrollHeight <= excerpts.clientHeight + 1 &&
        choices.clientHeight >= 45 && choices.scrollWidth <= choices.clientWidth + 1 &&
        clipboardText.clientHeight >= 60 && copyExcerpts.getBoundingClientRect().bottom <= innerHeight,
        'clipped chooser or preview');
  copyExcerpts.click();
  check(writes.length === 2 && writes[1] === clipboardText.value, 'selection copied unreviewed text');
  const batch = get('excerpts-select'), selectedOnly = get('excerpts-only');
  check(batch.indeterminate && !selectedOnly.disabled, 'partial page did not reflect its selection');
  batch.click();
  check(batch.checked && !batch.indeterminate && clipboardText.value.split('\n\n').length === 21 &&
        clipboardText.value.startsWith('#42 · Reply'), 'page selection replaced other selections');
  selectedOnly.click();
  check(get('excerpts-batch').hidden && document.activeElement === boxes()[0] &&
        choices.querySelector('small').textContent.startsWith('#42') && boxes().length === 20 &&
        excerptKey('PageDown') && boxes().length === 1 &&
        choices.querySelector('small').textContent.startsWith('#80'), 'filtered selection paging lost a message');
  const selectedPreview = clipboardText.value;
  get('excerpts-current').click();
  chooseAgain.click();
  check(selectedOnly.getAttribute('aria-pressed') === 'true' && boxes().length === 1 &&
        document.activeElement === boxes()[0] && clipboardText.value === selectedPreview && writes.length === 2,
        'comparing with Current lost the Selected only page or copied automatically');
  boxes()[0].click();
  check(boxes().length === 20 && document.activeElement === boxes()[19] && get('excerpts-later').disabled &&
        !clipboardText.value.includes('#80 · Reply') && excerpts.scrollWidth <= excerpts.clientWidth + 1 &&
        excerpts.scrollHeight <= excerpts.clientHeight + 1, 'removal did not restore the last filtered page');
  selectedOnly.click();
  check(batch.indeterminate && !boxes()[19].checked && document.activeElement === boxes()[19],
        'filter lost the original page or focus');
  batch.click(); batch.click();
  check(!batch.indeterminate && !batch.checked && clipboardText.value === writes[1].split('\n\n')[0] &&
        writes.length === 2, 'clearing the page lost other pages or copied unexpectedly');
  get('excerpts-clear').click();
  check(!clipboardText.value && copyExcerpts.disabled && !boxes()[19].checked &&
        document.activeElement === get('excerpts-choose'), 'clear did not reset all chosen results');
  check(excerptKey('Escape') && !excerpts.open && !clipboardText.value && !results.hidden &&
        !choices.children.length && input.value === draftAtSearch,
        'closing preview lost results, retained text or changed draft');
  checkResult('#80 · Reply · 189/190');
  check(findKey('y',{altKey:true}) && excerpts.open && clipboardText.value.split('\n\n').length === 1,
        'Alt+Y did not reopen a single excerpt');
  get('excerpts-cancel').click();
  get('find-jump').click();
  check(number.value === '15199', 'counter did not reopen on current number');
  typeNumber('8');
  check(numberKey('Escape') && !matchDialog.open && !results.hidden && input.value === draftAtSearch,
        'cancel lost the list or draft');
  checkResult('#80 · Reply · 189/190');
  get('find-jump').click();
  get('match-first').click();
  checkResult('#1 · Reply · 1/190');
  check(findKey('PageDown') && findKey('Enter'), 'result paging or match navigation was ignored');
  checkResult('#21 · Reply · 2/190');
  check(findKey('ArrowUp'), 'previous matching message unavailable');
  checkResult('#20 · Reply · 1/190');
  check(findKey('Escape') && results.hidden && !get('find-bar').hidden &&
        get('find-status').textContent === '3611 / 15200', 'Esc lost the message');
  get('find-results-toggle').click();
  const resultKey = key => !document.activeElement.dispatchEvent(
    new KeyboardEvent('keydown', {key, bubbles:true, cancelable:true}));
  resultList.querySelector('[aria-current=true]').focus({preventScroll:true});
  check(resultKey('End') && document.activeElement === resultList.lastElementChild &&
        get('find-status').textContent === '15011 / 15200', 'End lost focus when changing pages');
  check(resultKey('Home') && document.activeElement === resultList.firstElementChild &&
        get('find-status').textContent === '1 / 15200', 'Home lost focus when changing pages');
  get('find-later').focus({preventScroll:true});
  get('find-later').click();
  checkResult('#21 · Reply · 1/190');
  get('find-earlier').focus({preventScroll:true});
  get('find-earlier').click();
  checkResult('#1 · Reply · 1/190');
  const star = get('find-bookmark'), saved = get('find-saved');
  const alt = key => findKey(key, {altKey:true});
  query.setSelectionRange(2,5,'backward');
  check(alt('b') && star.getAttribute('aria-pressed') === 'true' &&
        resultList.firstElementChild.querySelector('small').textContent.startsWith('★ ') &&
        query.selectionStart === 2 && query.selectionEnd === 5 && query.selectionDirection === 'backward',
        'bookmark lost the selection or failed to label the message');
  const saveChecked = get('excerpts-bookmark');
  get('find-copy').click(); chooseAgain.click();
  check(saveChecked.disabled, 'empty selection offered a batch bookmark');
  boxes()[0].click(); boxes()[2].click();
  const beforeBookmarks = clipboardText.value;
  saveChecked.focus(); saveChecked.click();
  check(saved.textContent === 'Saved 2' && get('excerpts-status').textContent.includes('Added 1') &&
        beforeBookmarks === clipboardText.value && boxes()[0].checked && boxes()[2].checked &&
        document.activeElement === saveChecked && resultList.children[2].textContent.startsWith('★ ') &&
        excerpts.scrollWidth <= excerpts.clientWidth + 1 && excerpts.scrollHeight <= excerpts.clientHeight + 1 &&
        copyExcerpts.getBoundingClientRect().bottom <= innerHeight && writes.length === 2,
        'batch bookmark lost checks, overflowed, copied or failed to refresh search');
  saveChecked.click();
  check(saved.textContent === 'Saved 2' && get('excerpts-status').textContent === 'Already saved',
        'second bookmark removed an existing star');
  get('excerpts-cancel').click();
  findKey('ArrowDown');
  findKey('ArrowDown');
  star.click();
  check(saved.textContent === 'Saved 1', 'could not remove a batch bookmark');
  star.click();
  check(alt('s') && saved.getAttribute('aria-pressed') === 'true' &&
        saved.textContent === 'Saved 2' && resultList.children.length === 2 &&
        get('find-status').textContent === '191 / 380' && document.activeElement === query,
        'saved results lost the selected message or counted occurrences as bookmarks');
  for (const control of [star, saved]) {
    const rect = control.getBoundingClientRect();
    check(rect.width > 20 && rect.right <= panel.getBoundingClientRect().right &&
          get('find-bar').scrollWidth <= get('find-bar').clientWidth + 1, 'bookmark controls clipped');
  }
  search('', 2);
  check(findKey('F3') && items.children[5].dataset.findCurrent === 'true' &&
        findKey('g',{ctrlKey:true}) && destination.textContent.startsWith('★ #3'),
        'bookmark browse or numeric preview lost the saved message');
  get('match-first').click();
  check(items.children[1].dataset.findCurrent === 'true', 'first bookmark selected the wrong reply');
  get('find-copy').click(); chooseAgain.click(); boxes()[0].click();
  const keep = get('excerpts-keep'), removeSaved = get('excerpts-unsave');
  check(saveChecked.textContent === 'Unsave…' && get('find-copy').textContent === 'Manage…',
        'Saved mode did not offer bookmark management');
  saveChecked.click();
  check(!removeSaved.hidden && document.activeElement === keep && copyExcerpts.hidden &&
        saved.textContent === 'Saved 2' && excerpts.scrollWidth <= excerpts.clientWidth + 1 &&
        excerpts.scrollHeight <= excerpts.clientHeight + 1 && removeSaved.getBoundingClientRect().bottom <= innerHeight,
        'bookmark removal skipped confirmation or put it out of reach');
  check(excerptKey('Escape') && excerpts.open && removeSaved.hidden && boxes()[0].checked &&
        saved.textContent === 'Saved 2' && document.activeElement === saveChecked,
        'cancel did not preserve checks and focus');
  saveChecked.click(); removeSaved.click();
  check(!excerpts.open && saved.textContent === 'Saved 1' && document.activeElement === query &&
        get('find-status').textContent === '1 / 1' && items.children[5].dataset.findCurrent === 'true' &&
        writes.length === 2 && input.value === draftAtSearch, 'removal lost the next result or altered draft or clipboard');
  const restore = get('find-restore');
  check(restore.textContent === 'Restore 1' && !restore.hidden && !restore.disabled &&
        restore.getBoundingClientRect().right <= panel.getBoundingClientRect().right &&
        get('find-bar').scrollWidth <= get('find-bar').clientWidth + 1, 'missing or clipped bookmark restore');
  check(alt('u') && restore.hidden && saved.textContent === 'Saved 2' &&
        get('find-status').textContent === '2 / 2' && items.children[5].dataset.findCurrent === 'true' &&
        document.activeElement === query, 'restore after batch removal lost the surviving result');
  check(findKey('F3') && alt('b') && alt('b') && get('find-status').textContent === 'No bookmarks' &&
        saved.textContent === 'Saved 0' && restore.textContent === 'Restore 1', 'removing the final bookmark lost restore');
  restore.focus(); restore.click();
  check(restore.hidden && document.activeElement === query && saved.textContent === 'Saved 1' &&
        get('find-status').textContent === '1 / 1' && items.children[5].dataset.findCurrent === 'true' &&
        writes.length === 2 && input.value === draftAtSearch, 'restore from empty results changed the clipboard or draft');
  check(alt('s') && saved.textContent === 'Saved 1' && !get('find-status').textContent,
        'turning off bookmark browsing left an active search');
  search('in:reply has:Review long reply body', 15200);
  get('find-results-toggle').click();
  resultList.children[2].click();
  check(results.hidden && items.children[5].dataset.findCurrent === 'true' &&
        document.activeElement === query && input.value === draftAtSearch, 'result click lost the query or draft');
  query.value = '#last 类型：命令 含：「Check output」 -含：before needle';
  query.dispatchEvent(new Event('input'));
  check(get('find-status').textContent === 'No matches' && get('find-go').disabled,
        'negative phrase ignored in activity output');
  query.value = '#last 类型：命令 含：「Check output」 -含：retry needle';
  query.dispatchEvent(new Event('input'));
  check(get('find-status').textContent === '1 / 1' && !get('find-go').disabled,
        'title and output in one activity did not match');
  query.dispatchEvent(new CompositionEvent('compositionstart'));
  query.value = '#last 类型：';
  query.dispatchEvent(new InputEvent('input', {isComposing:true}));
  query.dispatchEvent(new CompositionEvent('compositionend', {data:''}));
  check(get('find-go').disabled && recent.disabled && word.disabled && sensitive.disabled && star.disabled && saved.disabled && get('find-copy').disabled && get('find-status').textContent === '1 / 1' &&
        !query.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true})),
        'GTK preedit changed the active search or dismissed Find');
  query.value = '#last in:command has:needle';
  query.dispatchEvent(new Event('input'));
  query.dispatchEvent(new KeyboardEvent('keyup', {key:'Enter'}));
  check(!get('find-go').disabled && !get('find-bar').hidden && input.value === draftAtSearch,
        'commit disabled navigation or changed the draft');
  if (CSS.highlights && window.Highlight) {
    const activeHit = CSS.highlights.get('codex-conversation-hit');
    check(activeHit?.size === 1 && activeHit.values().next().value.toString() === 'needle',
          'filter-only search should highlight the required phrase');
  }
  // Leave Restore available during the compact-layout hit test below.
  check(alt('b') && alt('b') && !restore.hidden && saved.textContent === 'Saved 1',
        'removing the current star should offer Restore');
  const tool = items.querySelector('[data-find-current] pre');
  const range = document.createRange(), start = tool.textContent.indexOf('needle');
  range.setStart(tool.firstChild, start);
  range.setEnd(tool.firstChild, start+6);
  const visible = () => {
    const hit = range.getBoundingClientRect(), box = items.getBoundingClientRect();
    return hit.height > 0 && hit.top >= box.top && hit.bottom <= box.bottom;
  };
  check(visible(), 'search result hidden');
  snapshot.approval = {token:1, kind:'command', text:'x'.repeat(5400)+' END'};
  snapshot.approvals_pending = 2;
  render();
  checkStableControls();
  check(visible(), 'new approval obscured search result');
  const checkPanel = () => check(
    panel.scrollWidth <= panel.clientWidth+1 && panel.scrollHeight <= panel.clientHeight+1,
    'outer panel clipped: ' + panel.scrollWidth + '×' + panel.scrollHeight +
    ' inside ' + panel.clientWidth + '×' + panel.clientHeight);
  checkPanel();
  if (window.innerHeight <= 540) {
    // Wider system fonts used to push the shortcut hint onto its own row.
    const hint = get('compose-hint');
    hint.style.letterSpacing = '2px';
    checkPanel();
    hint.style.removeProperty('letter-spacing');
  }
  if (window.innerHeight <= 540 || window.innerWidth <= 600) {
    // Wide Linux fonts can wrap the action group even when the hint fits.
    // Reserve space for a non-overlay scrollbar on hosts with overlay scrolling.
    panel.style.fontFamily = '"DejaVu Sans", sans-serif';
    panel.style.paddingInlineEnd = (parseFloat(getComputedStyle(panel).paddingInlineEnd) + 16) + 'px';
    checkPanel();
    const bounds = panel.getBoundingClientRect();
    for (const control of panel.querySelectorAll('#codex-ide-find-bar :is(button,input,select), #codex-ide-approval button, #codex-ide-form button:not([hidden])')) {
      const rect = control.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      check(rect.left >= bounds.left && rect.right <= bounds.right && rect.top >= bounds.top &&
            rect.bottom <= bounds.bottom && control.contains(hit), 'unreachable control ' + control.id);
    }
    check(document.activeElement === query, 'wrapped Find actions moved focus');
    panel.style.removeProperty('padding-inline-end');
    panel.style.removeProperty('font-family');
  }
  items.scrollTop += 280;
  const top = items.scrollTop;
  tail.text += 'growing';
  render();
  check(items.scrollTop === top, 'stream overrode manual scroll');
  get('review-open').click();
  const review = get('review'), text = get('review-text');
  check(review.open && text.textContent.endsWith(' END') && text.clientHeight > 200,
        'expanded request clipped');
  text.scrollTop = text.scrollHeight;
  check(text.scrollTop > 0, 'request not scrollable');
  snapshot.approval = {token:2, kind:'command', text:'second'};
  render();
  check(!review.open && !text.textContent && !get('approval-text').scrollTop, 'stale approval');
  check(!calls.length && !input.disabled && get('send').disabled, 'unexpected action or editor state');
  const change = {kind:'activity', id:163, item_type:'fileChange', text:'Change',
    details:'+ new', status:'completed', paths:['src/new.rs', 'src/more.rs']};
  entries.push(change, {kind:'assistant', id:164, text:'See src/new.rs:41'});
  render();
  get('files-toggle').click();
  const scope = get('files-scope'), progress = get('files-progress');
  scope.value = 'unreviewed';
  scope.dispatchEvent(new Event('change'));
  const pair = list.querySelector('.codex-ide-file-review');
  check(progress.textContent === '0 / 2 reviewed' && pair && pair.clientWidth > 0 &&
        pane.scrollWidth <= pane.clientWidth + 1 && list.scrollWidth <= list.clientWidth + 1,
        'review controls clipped');
  pair.lastElementChild.focus();
  pair.lastElementChild.click();
  check(progress.textContent === '1 / 2 reviewed' && list.children.length === 1 &&
        document.activeElement === list.querySelector('.codex-ide-file-review button'),
        'review progress or keyboard focus lost');
  change.details = '+ revised';
  render();
  check(progress.textContent === '0 / 2 reviewed' && list.children.length === 2,
        'review mark survived changed diff');
  const copy = get('files-copy');
  let checklist = '';
  Object.defineProperty(navigator, 'clipboard', {configurable:true,
    value:{async writeText(value) { checklist = value; }}});
  check(copy.clientWidth > 0 && !copy.disabled && copy.textContent.includes('all 2') &&
        pane.scrollWidth <= pane.clientWidth + 1, 'Copy review unavailable');
  const note = get('files-note-input'), saveNote = get('files-note-save');
  const initialDraft = input.value;
  list.querySelector('.codex-ide-file-annotate').click();
  check(document.activeElement === note && note.clientHeight > 40 &&
        !list.clientHeight && pane.scrollWidth <= pane.clientWidth + 1, 'note editor clipped or unfocused');
  note.value = '确认边界条件\n补充回归测试 🚀';
  note.dispatchEvent(new Event('input'));
  note.setSelectionRange(1,3);
  tail.text += ' more context';
  render();
  check(document.activeElement === note && note.selectionStart === 1 && note.selectionEnd === 3,
        'note selection changed on stream');
  saveNote.click();
  check(document.activeElement === list.querySelector('.codex-ide-file-annotate') &&
        get('files-followup').clientWidth > 0 && list.scrollWidth <= list.clientWidth + 1 &&
        pane.scrollWidth <= pane.clientWidth + 1 && input.value === initialDraft,
        'saved note disturbed draft, focus or layout');
  scope.value = 'notes';
  scope.dispatchEvent(new Event('change'));
  const filter = get('files-filter');
  filter.value = '回归测试';
  filter.dispatchEvent(new Event('input'));
  check(list.children.length === 1 && filter.placeholder.includes('notes'), 'note filter missed body');
  copy.click();
  check(checklist.includes('src/new.rs') && checklist.includes('src/more.rs') &&
        checklist.includes('补充回归测试') && !checklist.includes('newer') &&
        !checklist.includes('/work/demo') && input.value === initialDraft, 'copy lost files outside filter');
  change.details = '+ newer';
  render();
  check(get('files-followup').disabled && list.querySelector('.codex-ide-file-annotate').textContent === 'Check note',
        'stale review note available for draft');
  copy.click();
  check(checklist.includes('Skipped notes pending review: 1') &&
        !checklist.includes('补充回归测试'), 'stale note leaked to clipboard');
  list.querySelector('.codex-ide-file-annotate').click();
  check(saveNote.textContent === 'Confirm note' && note.value.endsWith('🚀'), 'lost stale note');
  saveNote.click();
  get('files-followup').click();
  check(document.activeElement === input && input.value.startsWith(initialDraft) &&
        input.value.endsWith('- src/new.rs\n  确认边界条件\n  补充回归测试 🚀') && !calls.length &&
        !get('approval').hidden, 'note draft was not local or lost content');
  list.querySelector('.codex-ide-file-review button').click();
  check(pane.hidden && items.children[162].open && items.children[162].dataset.contextCurrent === 'true' &&
        !calls.length && !get('approval').hidden, 'change jump missed diff or handled approval');
  snapshot.steer_token = 701;
  render();
  const steer = get('steer');
  check(steer.disabled && steer.hidden, 'steer available during approval');
  snapshot.approval = null;
  snapshot.approvals_pending = 0;
  render();
  check(steer.clientWidth > 0 && !steer.disabled && get('send').disabled &&
        panel.scrollWidth <= panel.clientWidth + 1, 'steer clipped or confused with Send');
  const steeringText = input.value;
  const enter = (target, flags={}, type='keydown') => target.dispatchEvent(
    new KeyboardEvent(type,{key:'Enter',code:'Enter',bubbles:true,cancelable:true,...flags}));
  enter(input,{ctrlKey:true});
  enter(input,{},'keyup');
  check(!calls.length, 'ordinary Send shortcut steered a running turn');
  steer.focus();
  enter(steer);
  steer.click();
  check(calls.length === 1 && calls[0] === 'codex_ide_action' && steer.disabled &&
        input.value === steeringText && document.activeElement === input, 'draft lost before steer confirmation');
  snapshot.steer_token = 702;
  snapshot.steer_accepted = 701;
  render();
  check(!input.value && get('send').disabled, 'confirmed steer did not retire its own draft');
  check(!enter(input,{repeat:true}) && !enter(input,{ctrlKey:true}),
        'holding Enter on Steer crossed into the composer');
  enter(input,{},'keyup');
  check(enter(input) && enter(input,{repeat:true}), 'ordinary repeated line breaks blocked');
  enter(input,{},'keyup');
  get('files-toggle').click();
  const retired = list.querySelector('.codex-ide-file-annotate');
  retired.focus();
  change.details = '+ another revision';
  render();
  check(document.activeElement === list.children[0] && list.children[0].tabIndex === -1 &&
        !retired.isConnected, 'a revised diff did not leave focus on a neutral row');
  retired.click();
  check(get('files-editor').hidden, 'retired note button opened a new editor');
  filter.value = '';
  scope.value = 'all';
  scope.dispatchEvent(new Event('change'));
  const anchor = list.children[15].querySelector('.codex-ide-file-name');
  anchor.focus();
  const anchorTop = anchor.getBoundingClientRect().top;
  tail.text += ' src/inserted.rs ';
  render();
  check(document.activeElement === anchor && Math.abs(anchor.getBoundingClientRect().top-anchorTop) <= 1,
        'inserting a new reference shifted the focused button');
  const startReview = get('files-next'), bar = get('file-review');
  const path = get('file-review-path'), mark = get('file-review-mark'), advance = get('file-review-next');
  change.details = '--- src/new.rs [update]\n' + '+ first\n'.repeat(80) +
    '\n--- src/more.rs [update]\n' + '+ second\n'.repeat(80);
  render();
  const savedTop = list.scrollTop;
  check(!startReview.disabled && startReview.clientWidth && pane.scrollWidth <= pane.clientWidth+1,
        'Next unreviewed missing or clipped');
  startReview.click();
  check(pane.hidden && !bar.hidden && path.textContent === 'src/new.rs' &&
        items.children[162].open && items.children[162].dataset.contextCurrent === 'true' &&
        bar.scrollWidth <= bar.clientWidth+1 && path.clientWidth && mark.clientWidth && advance.clientWidth &&
        document.activeElement === items, 'review bar clipped or wrong change focused');
  advance.click();
  check(path.textContent === 'src/more.rs' && get('file-review-count').textContent === '0 / 2 reviewed',
        'navigating marked a file or skipped another path in the same diff');
  const secondHeader = document.createRange(), shared = items.children[162].querySelector('pre').firstChild;
  const secondIndex = shared.data.indexOf('--- src/more.rs');
  secondHeader.setStart(shared, secondIndex);
  secondHeader.setEnd(shared, secondIndex+3);
  check(Math.abs(secondHeader.getBoundingClientRect().top - items.getBoundingClientRect().top - 4) < 2,
        'second file in a shared change opened at the wrong header');
  const noteAction = get('file-review-note');
  check(noteAction.textContent === 'Add note' && noteAction.clientWidth > 0 &&
        mark.offsetTop === get('file-review-end').offsetTop && bar.scrollWidth <= bar.clientWidth + 1,
        'review actions wrapped or were clipped');
  items.scrollTop += 137;
  const readingTop = items.scrollTop;
  noteAction.click();
  check(document.activeElement === note && !pane.hidden && bar.hidden && note.clientHeight > 40 &&
        get('files-note-path').clientHeight < 30 &&
        get('files-note-path').textContent === 'src/more.rs', 'wrong path or hidden review note editor');
  note.value = 'Only the editor and notes list should show this sentence.';
  note.dispatchEvent(new Event('input'));
  for (const flag of ['repeat','ctrlKey','shiftKey','altKey','metaKey']) {
    note.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true,[flag]:true}));
    check(!pane.hidden && document.activeElement === note && note.value.startsWith('Only the editor'),
          flag + ' Escape discarded an active note');
  }
  saveNote.click();
  check(pane.hidden && !bar.hidden && document.activeElement === noteAction && !note.value &&
        noteAction.textContent === 'Edit note' && !bar.textContent.includes('Only the editor') &&
        Math.abs(items.scrollTop - readingTop) <= 1 && path.textContent === 'src/more.rs',
        'review note save lost the diff position, focus or path');
  noteAction.click();
  check(note.value.includes('Only the editor'), 'saved review note disappeared');
  get('files-note-cancel').click();
  check(document.activeElement === noteAction && Math.abs(items.scrollTop - readingTop) <= 1,
        'canceling a review note lost reading position or focus');
  mark.click();advance.click();
  check(path.textContent === 'src/new.rs' && get('file-review-count').textContent === '1 / 2 reviewed',
        'manual mark or review wrap failed');
  mark.focus();
  change.details = '+ revised during review';
  render();
  check(mark.disabled && !path.disabled && document.activeElement === bar,
        'revised review target still markable or keyboard focus lost');
  path.click();
  check(!mark.disabled && get('file-review-count').textContent === '0 / 2 reviewed', 'reopening a revised diff failed');
  const markNext = get('file-review-mark-next');
  check(markNext.clientWidth && !markNext.disabled && markNext.offsetTop === mark.offsetTop,
        'Mark & next missing or wrapped');
  markNext.click();
  check(path.textContent === 'src/more.rs' && get('file-review-count').textContent === '1 / 2 reviewed' &&
        markNext.hidden && !mark.disabled && document.activeElement === items, 'Mark & next lost its target');
  mark.click();
  check(advance.disabled && markNext.hidden && get('file-review-count').textContent === '2 / 2 reviewed',
        'last review did not finish in place');
  get('file-review-end').click();
  check(bar.hidden && !pane.hidden && Math.abs(list.scrollTop-savedTop) <= 1 && document.activeElement === filter &&
        !input.value && calls.length === 1, 'review navigation lost list position or invoked a native operation');
  const older = {...change, id:991, paths:['src/new.rs', 'src/' + 'long'.repeat(80) + '.rs'],
    details:'--- src/new.rs [update]\n+ old change'};
  entries.splice(158, 0, older);
  render();
  filter.value = 'src/new.rs';
  filter.dispatchEvent(new Event('input'));
  scope.value = 'questions';
  scope.dispatchEvent(new Event('change'));
  check(!filter.value && list.children.length === 4 && list.firstElementChild.textContent.includes('Question 80') &&
        get('files-review-bar').hidden && get('files-batch').hidden && get('files-notes').hidden &&
        list.scrollWidth <= list.clientWidth + 1 && pane.scrollWidth <= pane.clientWidth + 1,
        'Changes by question clipped, wrong order or allowed review of old changes');
  filter.value = 'question   156';
  filter.dispatchEvent(new Event('input'));
  const prompt = list.firstElementChild.querySelector('header button');
  prompt.click();
  check(pane.hidden && items.children[156].dataset.questionCurrent === 'true', 'wrong source question');
  get('files-toggle').click();
  check(document.activeElement === prompt, 'lost question button focus');
  const jump = list.lastElementChild.lastElementChild;
  check(list.children.length === 2 && jump.textContent === 'src/new.rs' && jump.clientWidth > 0 &&
        list.firstElementChild.textContent.includes('Question 79'), 'full question search missed older changes');
  jump.focus();
  const offset = () => jump.getBoundingClientRect().top - list.getBoundingClientRect().top;
  const timelineTop = offset();
  jump.click();
  check(pane.hidden && bar.hidden && items.children[158].open &&
        items.children[158].dataset.contextCurrent === 'true' && document.activeElement === items,
        'historical change opened the latest revision');
  entries.splice(159, 0, {...older, id:992, paths:Array.from({length:12}, (_, i)=> 'src/added'+i+'.rs')});
  render();
  items.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
  // A short list may initially leave space after its last button. Restoring
  // the same offset after a prepend then clamps at the new scroll limit.
  const atLimit = list.scrollTop + list.clientHeight >= list.scrollHeight - 1 && offset() >= timelineTop;
  check(!pane.hidden && document.activeElement === jump && (Math.abs(timelineTop - offset()) <= 1 || atLimit) &&
        filter.value === 'question   156' && !input.value && calls.length === 1, 'lost timeline context');
  const updates = new MutationObserver(()=>{});
  updates.observe(list,{subtree:true,attributes:true,childList:true});
  entries.push({id:993,kind:'assistant',text:'More context',paths:[]});
  render();
  check(!updates.takeRecords().length && document.activeElement === jump, 'unrelated stream rebuilt timeline');
  updates.disconnect();
  entries.pop();
  entries.splice(159, 1);
  render();
  filter.value = 'src/new.rs';
  filter.dispatchEvent(new Event('input'));
  const groupDraft = () => list.lastElementChild.querySelector('header button[aria-controls="codex-ide-input"]');
  const retiredDraft = groupDraft();
  retiredDraft.focus();
  older.paths[1] = 'src/hidden.rs';
  snapshot.approval = {token:3, kind:'command', text:'Pending approval'};
  render();
  retiredDraft.click();
  check(!input.value && !retiredDraft.isConnected && document.activeElement === list.lastElementChild,
        'a hidden path changed without retiring the group action');
  const draftAll = groupDraft();
  check(draftAll.textContent === 'Review all 2' && draftAll.clientWidth &&
        list.lastElementChild.textContent.includes('1 of 2 files') &&
        list.scrollWidth <= list.clientWidth + 1 && pane.scrollWidth <= pane.clientWidth + 1,
        'whole question action clipped or missing filtered scope');
  input.value = 'Keep writing';
  input.dispatchEvent(new Event('input'));
  draftAll.click();
  const groupText = input.value;
  check(groupText.startsWith('Keep writing\n\nQuestion 79 · 2 changed files\n\nReview') &&
        groupText.endsWith('- \x60src/hidden.rs\x60\n- \x60src/new.rs\x60') &&
        !groupText.includes('old change') && !groupText.includes('Question 156') &&
        document.activeElement === input && input.selectionStart === groupText.length,
        'draft lost its focus or did not include the full question group');
  draftAll.click();
  const filesStatus = get('files-status');
  check(input.value === groupText && filesStatus.getAttribute('role') === 'status' &&
        filesStatus.textContent.includes('already') && !get('draft-warning').textContent &&
        filesStatus.clientWidth && pane.scrollWidth <= pane.clientWidth + 1 &&
        !get('approval').hidden && get('send').disabled && !pane.hidden && calls.length === 1,
        'duplicate review, unexpected operation or approval change');
  input.value = '';
  input.dispatchEvent(new Event('input'));
  filter.value = '#79 src/new.rs';
  filter.dispatchEvent(new Event('input'));
  const matches = list.querySelector('header button:last-child');
  check(list.children.length === 1 && matches.textContent === 'Review 1 match' && matches.clientWidth &&
        list.scrollWidth <= list.clientWidth + 1 && pane.scrollWidth <= pane.clientWidth + 1,
        'numbered question or filtered review action clipped');
  matches.click();
  check(input.value.startsWith('Question 79 · 1 changed file\n\nReview') &&
        input.value.endsWith('- \x60src/new.rs\x60') && !input.value.includes('hidden.rs') &&
        !get('approval').hidden && document.activeElement === input && calls.length === 1,
        'filtered review added a hidden file or disturbed the pending approval');
  input.value = '';
  input.dispatchEvent(new Event('input'));
  snapshot.approval = null;
  render();
  scope.value = 'all';
  scope.dispatchEvent(new Event('change'));
  check(filter.value === 'src/new.rs' && list.children.length === 1 && progress.textContent === '2 / 3 reviewed',
        'historical navigation reset the path filter or review marks');
  entries.splice(158, 1);
  render();
  get('files-toggle').click();
  snapshot.running = snapshot.ready = false;
  const unsent = {kind:'status', id:165, item_type:'unconfirmedInput', status:'unconfirmed',
    text:' **原文**\n<img src=x>\n', details:'只供本地核对', paths:['src/attached.png']};
  entries.push(unsent);
  input.value = 'do not send';
  render();
  const notice = items.lastElementChild, copyText = notice.querySelector('.codex-ide-copy');
  check(notice.querySelector('strong').textContent === 'Send unconfirmed' &&
        notice.querySelector('pre').textContent === unsent.text && !notice.querySelector('img') &&
        !notice.textContent.includes(unsent.details) && copyText.clientWidth > 0 &&
        notice.scrollWidth <= notice.clientWidth + 1, 'unconfirmed notice unsafe, missing or clipped');
  copyText.click();
  check(checklist === unsent.text && input.value === 'do not send' && calls.length === 1,
        'Copy text changed the draft, included metadata or sent a message');
  unsent.text = ' \n\t\u3000';
  render();
  check(items.lastElementChild.querySelector('.codex-ide-copy').disabled, 'empty message can overwrite clipboard');
  entries.pop();
  render();
  // Replaying a thread can change every local entry ID. Wait for its first
  // ready page and keep saved notes separate even for identical diffs.
  const sharedChange = {...change, id:8, paths:['src/shared.rs'], details:'+ shared'};
  Object.assign(snapshot, {thread_id:'alpha', ready:true, approval:null, entries:[sharedChange],
    threads:[{id:'alpha', title:'Alpha'}, {id:'beta', title:'Beta'}]});
  render();
  get('files-toggle').click();
  list.querySelector('.codex-ide-file-review button:last-child').click();
  const edit = () => list.querySelector('.codex-ide-file-annotate');
  edit().click();
  note.value = 'Check alpha only';
  note.dispatchEvent(new Event('input'));
  saveNote.click();
  edit().click();
  note.value = 'unfinished edit';
  note.dispatchEvent(new Event('input'));
  snapshot.thread_id = 'beta';
  render();
  get('files-toggle').click();
  check(get('threads').options[1].textContent === 'Review · Alpha' && !note.value &&
        get('files-editor').hidden && progress.textContent === '0 / 1 reviewed' &&
        edit().textContent === 'Add note' && !list.textContent.includes('Check alpha only'),
        'review leaked across conversations');
  Object.assign(snapshot, {thread_id:'alpha', ready:false, entries:[]});
  render();
  get('files-toggle').click();
  Object.assign(snapshot, {ready:true, entries:[{...sharedChange, id:34}]});
  render();
  check(progress.textContent === '1 / 1 reviewed' && edit().textContent === 'Edit note' &&
        edit().clientWidth && pane.scrollWidth <= pane.clientWidth + 1 &&
        list.textContent.includes('Check alpha only') && !list.textContent.includes('unfinished edit'),
        'saved review failed to resume after paginated loading');
  snapshot.thread_id = 'beta';
  render();
  snapshot.thread_id = 'alpha';
  snapshot.entries[0].details = '+ changed';
  render();
  get('files-toggle').click();
  check(progress.textContent === '0 / 1 reviewed' && edit().textContent === 'Check note' &&
        get('files-followup').disabled && calls.length === 1,
        'revised review restored a mark or a current note');
  const history = get('threads'), threadSearch = get('thread-filter');
  const narrow = value => {
    threadSearch.value = value;
    threadSearch.dispatchEvent(new Event('input'));
    return Array.from(history.options, option => option.value).join(',');
  };
  input.value = 'confidential text';
  Object.assign(snapshot, {thread_id:'beta', threads:[{id:'alpha', title:'[Fix] @draft'}, {id:'beta', title:'@reviewed'}]});
  render();
  input.value = 'keep writing';
  check(threadSearch.title.includes('@review') && threadSearch.title.includes('@draft') &&
        narrow('  @REVIEW [fix] ') === ',alpha' && history.value === '' &&
        history.options[1].textContent === 'Draft · Review · [Fix] @draft',
        'missing thread filter help or incorrect review match');
  const parked = history.options[1];
  render();
  check(history.options[1] === parked, 'poll rebuilt unchanged thread options');
  check(narrow('@Draft   ALPHA') === ',alpha' && narrow('@@draft') === ',alpha' &&
        narrow('@reviewed') === ',beta', 'conversation filter ID or literal match failed');
  check(narrow('@review Check alpha') === '' && narrow('@draft confidential') === '',
        'conversation filters searched private text');
  check(get('new').clientWidth > 0 && input.value === 'keep writing',
        'conversation filters changed active draft or hid new conversation');
  narrow('@review');
  snapshot.thread_id = 'alpha';
  render();
  check(history.options.length === 1 && history.value === '' && input.value === 'confidential text' &&
        threadSearch.value === '@review' && calls.length === 1, 'stale conversation status after switching');
  Object.assign(snapshot, {entries:[], error:'Could not load history'});
  render();
  const retryHistory = get('retry-history');
  check(history.options.length === 1 && retryHistory.clientWidth > 0 &&
        panel.scrollWidth <= panel.clientWidth + 1 && threadSearch.value === '@review' &&
        input.value === 'confidential text', 'failed filtered history has no retry or lost its draft');
  narrow('');
  check(history.value === '' && history.options[1].value === 'alpha',
        'failed empty history cannot be selected again');
  Object.assign(snapshot, {entries:[sharedChange], error:null});
  render();
  check(retryHistory.hidden && input.value === 'confidential text', 'retry survived successful history load');

  // Native editing commands have their own undo stack. Clearing .value
  // and the JavaScript history is insufficient after several replacements.
  const editSearch = text => {
    const field = get('find');
    field.focus();
    field.select();
    check(document.execCommand('insertText', false, text) && field.value === text,
          'native search edit failed');
  };
  get('find-toggle').click();
  editSearch('路由'); editSearch('拼音'); editSearch('Cache'); editSearch('Cache log');
  const retiredField = get('find');
  snapshot.thread_id = 'beta';
  render();
  get('find-toggle').click();
  const activeField = get('find');
  for (const command of ['undo','undo','redo','redo']) {
    document.execCommand(command);
    check(!activeField.value && recent.disabled, 'native search history crossed a conversation on ' + command);
  }
  retiredField.dispatchEvent(new CompositionEvent('compositionstart'));
  retiredField.value = 'late';
  retiredField.dispatchEvent(new CompositionEvent('compositionend',{data:'late'}));
  check(!activeField.value && !get('find-status').textContent, 'retired input changed the active query');
  editSearch('fresh');
  check(get('find-status').textContent === 'No matches', 'new conversation lost its search listeners');
  return JSON.stringify([innerWidth, innerHeight, entries.length]);
})()
"""


def exercise(html, bundle, width, height):
    window = Gtk.Window()
    window.set_default_size(width, height)
    web = WebKit2.WebView.new_with_context(WebKit2.WebContext.new_ephemeral())
    window.add(web)
    window.show_all()
    result = []

    def finish(view, response):
        try:
            value = view.evaluate_javascript_finish(response)
            result.append(json.loads(value.to_string()))
        except GLib.Error as error:
            result.append(str(error))
        finally:
            Gtk.main_quit()

    def loaded(view, event):
        if event == WebKit2.LoadEvent.FINISHED:
            view.evaluate_javascript(bundle + "\n;" + EXERCISE, -1, None, None, None, finish)

    web.connect("load-changed", loaded)
    web.load_html(html, (ROOT / "web/index.html").as_uri())
    timer = GLib.timeout_add_seconds(20, Gtk.main_quit)
    Gtk.main()
    window.destroy()
    if result:
        GLib.source_remove(timer)
    if result != [[width, height, 164]]:
        raise RuntimeError(f"{width}×{height} failed, {result or 'timeout'}")
    print(f"PASS {width}×{height}")


def fixture():
    source = (ROOT / "web/index.html").read_text()
    html = re.sub(r"<script\b[^>]*></script>", "", source)
    bundle = subprocess.check_output(
        ["node_modules/.bin/esbuild", "web/codex-ide.js", "--bundle", "--global-name=codex"],
        cwd=ROOT, text=True,
    )
    return html, bundle


if __name__ == "__main__":
    html, bundle = fixture()
    for dimensions in [(1080, 720), (730, 508), (360, 750)]:
        exercise(html, bundle, *dimensions)
