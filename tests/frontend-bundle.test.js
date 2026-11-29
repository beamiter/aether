import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';

const bundle = fileURLToPath(new URL('../scripts/bundle-frontend.mjs', import.meta.url));
const sourceStyle = new URL('../web/style.css', import.meta.url);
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
    assert.match(html, /href="style[.]css"/);
    assert.deepEqual(await readFile(join(config.build.frontendDist, 'style.css')), await readFile(sourceStyle));
    assert.ok((await readFile(join(config.build.frontendDist, 'aether.js'))).length > 0);

    const override = { build: { frontendDist: '../web' } };
    env.TAURI_CONFIG = JSON.stringify(override);
    const explicit = await run(process.execPath, [bundle, output], { env });
    assert.deepEqual(JSON.parse(explicit.stdout), override);
    assert.deepEqual(await readdir(output), entries);
  } finally {
    await rm(output, { recursive: true, force: true });
  }
});
