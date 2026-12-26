import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';

const bundle = fileURLToPath(new URL('../scripts/bundle-frontend.mjs', import.meta.url));
const run = promisify(execFile);

test('release frontend builds converge on one complete local module bundle', async () => {
  const output = await mkdtemp(join(tmpdir(), 'aether-frontend-test-'));
  const env = { ...process.env, TAURI_CONFIG: '{"app":{"withGlobalTauri":true}}' };
  try {
    const calls = await Promise.all([
      run(process.execPath, [bundle, output], { env, cwd: output }),
      run(process.execPath, [bundle, output], { env }),
    ]);
    assert.equal(calls[0].stdout, calls[1].stdout);
    const config = JSON.parse(calls[0].stdout);
    assert.equal(config.app.withGlobalTauri, true);
    const entries = await readdir(output);
    assert.equal(entries.length, 1);
    assert.match(entries[0], /^[a-f0-9]{64}$/);
    assert.equal(config.build.frontendDist, join(output, entries[0]));
    const html = await readFile(join(config.build.frontendDist, 'index.html'), 'utf8');
    assert.deepEqual(html.match(/<script\b[^>]*>/g), ['<script type="module" src="aether.js">']);
    assert.deepEqual(html.match(/<link rel="stylesheet"[^>]*>/g), ['<link rel="stylesheet" href="aether.css">']);
    assert.ok(html.indexOf('href="aether.css"') < html.indexOf('src="aether.js"'));
    assert.ok(html.indexOf('src="aether.js"') < html.indexOf('<svg'));
    const original = await readFile(new URL('../web/index.html', import.meta.url), 'utf8');
    const styles = [...original.matchAll(/<link rel="stylesheet" href="([^"]+)">/g)];
    assert.ok(styles.length > 1);
    const sheet = [];
    for (const [, style] of styles) {
      const source = new URL(`../web/${style}`, import.meta.url);
      assert.deepEqual(await readFile(join(config.build.frontendDist, style)), await readFile(source));
      sheet.push(await readFile(source, 'utf8'));
    }
    assert.equal(await readFile(join(config.build.frontendDist, 'aether.css'), 'utf8'), sheet.join('\n'));
    const markup = text => text.replace(/<script type="module" src="[^"]+"><\/script>|<link rel="stylesheet" href="[^"]+">/g, '').trim().replace(/\n+/g, '\n');
    assert.equal(markup(html), markup(original));
    const input = await readFile(join(config.build.frontendDist, 'aether.js'), 'utf8');
    // The WebView receives one ES module. Check the emitted code without
    // executing the startup claim or installing a second set of listeners.
    const check = spawnSync(process.execPath, ['--input-type=module', '--check'], {input, encoding:'utf8'});
    assert.equal(check.status, 0, check.stderr);
    for (const command of ['read_appearance','claim_startup_options','open_shell','text_strokes_shell']) {
      assert.ok(input.includes(JSON.stringify(command)), command);
    }

    const override = { build: { frontendDist: '../web' } };
    env.TAURI_CONFIG = JSON.stringify(override);
    const explicit = await run(process.execPath, [bundle, output], { env });
    assert.deepEqual(JSON.parse(explicit.stdout), override);
    assert.deepEqual(await readdir(output), entries);
  } finally {
    await rm(output, { recursive: true, force: true });
  }
});
