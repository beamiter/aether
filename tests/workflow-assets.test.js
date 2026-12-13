import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  readlinkSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const scripts = fileURLToPath(new URL('../scripts', import.meta.url));
const assets = join(scripts, 'workflows');
// The shared library resolves by name. Detect a changed command or default
// even when sibling checkouts are unavailable on the test machine.
const shared = {
  'docker-tail-logs.yaml': '84a6448bec62c3bde769d0b18029eddbf528627ae6a38cf60a4e2b86a03e7b40',
  'find-large-files.yaml': '9cf5ae0c994585bf7b8cc76f6969c6619c232ca72aa4ba4ac27aa53fed4f8330',
  'git-feature.yaml': '7f83df1d23e951950deb2c5712da93b09306ee29b224340b49f5265d423f64f0',
  'git-rebase-interactive.yaml': '8e47de56f3025bd6cabd0fabba23693d831b33296968beaae21fe0cd8c116201',
  'kill-port.yaml': '189b4dfb11413a19ab97e5ee4a810b98de5ec369ae9f71b514da15188b65d28a',
  'ssh-tunnel.yaml': '210e7c05511049aa356f37100a4a3443958a19cda1ca4ba8068e8bbbb61d50f6',
};

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'aether-install-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const home = join(root, 'home');
  const stage = join(root, 'stage');
  const prefix = join(root, 'runtime');
  const bin = join(stage, prefix, 'bin');
  const dataHome = join(root, 'custom data');
  const data = join(stage, dataHome);
  const library = join(data, 'aether/workflows');
  const source = join(root, 'tauri-terminal-lab');
  mkdirSync(home);
  writeFileSync(source, 'test desktop');
  writeFileSync(join(root, 'aether-terminal-host'), 'test helper');
  const env = {...process.env, HOME: home, DESTDIR: stage, XDG_DATA_HOME: dataHome,
    XDG_CONFIG_HOME: join(home, 'config'), AETHER_WORKFLOW_DIR: join(home, 'extra')};
  function install(...args) {
    return spawnSync('bash', [join(scripts, 'install.sh'), '--binary', source, '--prefix', prefix, ...args],
      {cwd: root, env, encoding: 'utf8', timeout: 10000});
  }
  return {root, home, stage, data, library, bin, env, install};
}

test('the six shared workflow files are byte-identical to the terminal family library', () => {
  assert.deepEqual(readdirSync(assets).sort(), Object.keys(shared));
  for (const [file, hash] of Object.entries(shared)) {
    assert.equal(createHash('sha256').update(readFileSync(join(assets, file))).digest('hex'), hash);
  }
});

test('the desktop installer stages examples in the data tier without modifying user libraries', t => {
  const {home, stage, library, install} = fixture(t);
  const preview = install('--dry-run');
  assert.equal(preview.status, 0, preview.stderr);
  assert.match(preview.stdout, /aether\/workflows\/git-feature\.yaml/);
  assert(!existsSync(stage));
  const result = install();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readdirSync(library).sort(), Object.keys(shared));
  for (const file of Object.keys(shared)) {
    const target = join(library, file);
    assert.deepEqual(readFileSync(target), readFileSync(join(assets, file)));
    assert.equal(lstatSync(target).mode & 0o777, 0o644);
  }
  assert.deepEqual(readdirSync(home), []);
  const custom = join(library, 'git-feature.yaml');
  writeFileSync(custom, 'private version');
  const link = join(library, 'ssh-tunnel.yaml');
  rmSync(link);
  symlinkSync('missing-target', link);
  const upgrade = install();
  assert.equal(upgrade.status, 0, upgrade.stderr);
  assert.equal(readFileSync(custom, 'utf8'), 'private version');
  assert.equal(readlinkSync(link), 'missing-target');
  assert(!existsSync(join(library, 'missing-target')));
});

test('binary-only installs skip workflows and staged symlinks never redirect sample writes', t => {
  const {root, data, library, bin, install} = fixture(t);
  const result = install('--no-desktop');
  assert.equal(result.status, 0, result.stderr);
  assert(existsSync(join(bin, 'aether')));
  assert(!existsSync(data));
  const unrelated = join(root, 'external');
  mkdirSync(unrelated);
  mkdirSync(join(data, 'aether'), {recursive: true});
  symlinkSync(unrelated, library);
  const unsafe = install();
  assert.notEqual(unsafe.status, 0);
  assert.match(unsafe.stderr, /symbolic link/);
  assert.deepEqual(readdirSync(unrelated), []);
});

test('desktop actions honor the selected install path and preserve the Shared Eva opt-in across upgrades', t => {
  const {root, data, install} = fixture(t);
  const bin = join(root, 'my tools & labs');
  const commands = () => readFileSync(join(data, 'applications/io.github.beamiter.aether.desktop'), 'utf8')
    .split('\n').filter(line => line.startsWith('Exec='));
  const args = ['--bin-dir', bin];
  const expected = ['', ' --no-restore', ' --no-restore --mode unified', ' --no-restore --mode chat', ' --safe-mode'];
  for (const [extra, shared] of [['--shared-eva', true], [null, true], ['--no-shared-eva', false]]) {
    const result = install(...args, ...(extra ? [extra] : []));
    assert.equal(result.status, 0, result.stderr);
    const prefix = shared ? 'Exec=env EVA_COMPANION_MODE=shared ' : 'Exec=';
    assert.deepEqual(commands(), expected.map(suffix => prefix + '"' + join(bin, 'aether') + '"' + suffix));
  }
});

test('a personal upgrade skips a linked workflow library and installs the desktop', t => {
  const {root, env, install} = fixture(t);
  delete env.DESTDIR;
  const external = join(root, 'managed');
  mkdirSync(external);
  mkdirSync(join(env.XDG_DATA_HOME, 'aether'), {recursive:true});
  const link = join(env.XDG_DATA_HOME, 'aether/workflows');
  symlinkSync(external, link);
  const result = install();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /Skipping workflow examples/);
  assert.equal(readlinkSync(link), external);
  assert.deepEqual(readdirSync(external), []);
  assert(existsSync(join(env.XDG_DATA_HOME, 'applications/io.github.beamiter.aether.desktop')));
});

test('custom data paths outside the XDG search list explain how to find the examples', t => {
  const {root, env, install} = fixture(t);
  delete env.DESTDIR;
  const other = join(root, 'other');
  const result = install('--data-dir', other);
  assert.equal(result.status, 0, result.stderr);
  assert(result.stdout.includes('AETHER_WORKFLOW_DIR=' + join(other, 'aether/workflows')));
  env.XDG_DATA_DIRS = '/usr/share:' + other;
  const upgrade = install('--data-dir', other);
  assert.equal(upgrade.status, 0, upgrade.stderr);
  assert.doesNotMatch(upgrade.stdout, /AETHER_WORKFLOW_DIR/);
});

test('a failed sample publish rolls back staged files and preserves an existing example', t => {
  const {root, env, library, bin, install} = fixture(t);
  mkdirSync(library, {recursive: true});
  writeFileSync(join(library, 'git-feature.yaml'), 'custom');
  mkdirSync(bin, {recursive: true});
  writeFileSync(join(bin, 'aether'), 'old desktop');
  writeFileSync(join(root, 'mv'), [
    '#!/bin/sh',
    'case "$4" in */workflows/git-rebase-interactive.yaml) exit 1 ;; esac',
    'exec /usr/bin/mv "$@"',
  ].join('\n'), {mode: 0o755});
  env.PATH = root + ':' + env.PATH;
  const result = install();
  assert.equal(result.status, 1, result.stderr);
  assert.deepEqual(readdirSync(library), ['git-feature.yaml']);
  assert.equal(readFileSync(join(library, 'git-feature.yaml'), 'utf8'), 'custom');
  assert.equal(readFileSync(join(bin, 'aether'), 'utf8'), 'old desktop');
  assert(!existsSync(join(bin, 'aether-terminal-host')));
});
