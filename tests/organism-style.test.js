import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';

const css = readFileSync(new URL('../web/workbench.css', import.meta.url), 'utf8');

test('both ASCII poses override the shared button fill and press motion', () => {
  // A class selector loses to button:hover:enabled and button:active:enabled.
  const rule = css.match(/#organism-compact,\s*#organism-full\s*\{([^}]+)\}/)?.[1];
  assert.ok(rule);
  assert.match(rule, /background:\s*transparent;/);
  assert.match(rule, /border:\s*1px solid transparent;/);
  assert.match(rule, /transform:\s*none;/);
  assert.match(rule, /transition:\s*none;/);
  for (const [, state] of css.matchAll(/#organism-(?:compact|full):(?:hover|focus-visible|active)\s*\{([^}]+)\}/g)) {
    assert.doesNotMatch(state, /background|border-color|outline:\s*none|transform:/);
  }
});

test('the status glyph and expanded ASCII art use the fixed-pitch system font', () => {
  const rule = css.match(/#organism-compact,\s*#organism-full\s*\{([^}]+)\}/)?.[1];
  assert.match(rule, /font:\s*600 12px\/1 monospace;/);
});

test('the widest reaction and the narrower hover pose share a fixed click target', () => {
  const full = css.match(/^#organism-full\s*\{([^}]+)\}/m)?.[1];
  const welcome = css.match(/#startup-welcome:not\(\[hidden\]\)\s*~\s*#organism-full\s*\{([^}]+)\}/)?.[1];
  assert.ok(full && welcome);
  assert.match(full, /inline-size:\s*calc\(12ch \+ 20px\);/);
  assert.match(welcome, /inline-size:\s*8em;/);
  assert.match(welcome, /padding-inline:\s*3px;/);
});
