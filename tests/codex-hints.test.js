import assert from 'node:assert/strict';
import test from 'node:test';
import {codexHints} from '../web/codex-hints.js';

function layout(cols, lines) {
  return codexHints(cols, lines.length, i => lines[i]);
}

test('adds whole labels only to blank columns and leaves native shortcuts in place', () => {
  const lines = [
    '文�│chat│ README.md    ×   +  ›',
    '       │  data',
    '       │    ↓',
    '       │   ',
    '       │ esc close · c copy path · p show path · ↑/↓ read · f3 find · Tab link',
    '       │ ^x [ select    ',
  ];
  const spans = layout(94, lines);
  assert.deepEqual(spans.map(({row, col}) => [row, col]), [[3, 9], [4, lines[4].length + 1], [5, 21]]);
  assert.match(spans[0].text, /^o open · h help · e edit · f folder/);
  assert.match(spans[1].text, /^· /);
  for (let cols = 80; cols <= 320; cols++) {
    for (const {row, col, text} of layout(cols, lines)) {
      assert.ok(col + text.length < cols);
      assert.equal(lines[row].slice(col).trim(), '');
      assert.equal(text, text.trim());
    }
  }
});

test('prioritizes open and help when zoomed and omits already listed actions', () => {
  const lines = [' hello.rs  ×  +  ›', '', ' esc close', ' c copy path …'];
  assert.equal(layout(20, lines)[0].text, 'o open · h help');
  assert.deepEqual(layout(19, lines), []);
  assert.deepEqual(layout(25, lines), []);
  lines[3] = ' c copy path · p show path · o open with… · f show in folder';
  const [{text}] = layout(320, lines);
  assert.doesNotMatch(text, /o open|f folder/);
  assert.match(text, /e edit.*1–8 copy one.*d diff$/);
});

test('does not paint on top of code or advertise shortcuts outside an active file reader', () => {
  const lines = [' file ×', ' data', '', ' esc close · c copy path · p show path', ' ↑/↓ read'];
  assert.ok(layout(80, lines).length);
  for (const last of [' ^x s focus sidebar', ' p/esc hide path', ' esc cancel',
    ' enter/q close', ' File changed. Reopen preview.']) {
    assert.deepEqual(layout(80, lines.with(4, last)), []);
  }
  assert.deepEqual(layout(80, lines.with(2, ' more code')), []);
  assert.deepEqual(layout(80, lines.with(0, ' chat')), []);
});
