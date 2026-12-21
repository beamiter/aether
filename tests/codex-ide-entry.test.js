import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

test('Codex IDE is a single accessible entry in the persistent activity bar', () => {
  const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
  const nav = html.match(/<nav id="workspace-nav"[\s\S]*?<\/nav>/)[0];
  assert.equal((html.match(/id="codex-ide-open"/g) ?? []).length, 1);
  assert.ok(nav.indexOf('id="rail-search"') < nav.indexOf('id="codex-ide-open"'));
  assert.match(nav, /id="codex-ide-open"[^>]*aria-label="Codex IDE"[^>]*aria-controls="codex-ide-panel"[^>]*aria-expanded="false"/);
  assert.doesNotMatch(html.match(/<header id="app-header"[\s\S]*?<\/header>/)[0], /codex-ide-open/);
});
