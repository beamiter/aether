import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';

test('both ASCII poses override the shared button fill and press motion', () => {
  const css = readFileSync(new URL('../web/workbench.css', import.meta.url), 'utf8');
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
