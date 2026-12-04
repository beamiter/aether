import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
const source = readFileSync(new URL('../scripts/install-native-ci-dependencies.sh', import.meta.url), 'utf8');
const linux = {skip: process.platform !== 'linux'};
const archiveKeyring = '/usr/share/keyrings/ubuntu-archive-keyring.gpg';
assert.ok(source.includes(`keyring=${archiveKeyring}`));
const shellQuote = value => "'" + value.replaceAll("'", "'\\''") + "'";
function run(t, {release = 'ID=ubuntu\nVERSION_CODENAME=noble\n', arch = 'amd64', budget = '390', fail = '', delayUpdate = false} = {}) {
  const root = mkdtempSync(join(tmpdir(), "aether-apt-quote'$()-`-"));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const releasePath = join(root, 'os-release'), script = join(root, 'install.sh'), log = join(root, 'calls');
  const keyring = join(root, 'archive-keyring.gpg');
  writeFileSync(keyring, 'mock keyring for argument contracts only');
  writeFileSync(releasePath, release);
  // Only fixture I/O is substituted; production exposes no alternate source hook.
  writeFileSync(script, source.replace('/etc/os-release', shellQuote(releasePath)).replace(archiveKeyring, shellQuote(keyring)));
  const executable = (name, body) => writeFileSync(join(root, name), body, {mode:0o700});
  executable('dpkg', `#!/bin/sh\nprintf '%s\\n' '${arch}'\n`);
  executable('sudo', '#!/bin/sh\n[ "$1" != -n ] || shift\nexec "$@"\n');
  executable('timeout', `#!${process.execPath}
const fs=require('node:fs'),cp=require('node:child_process'),a=process.argv.slice(2);
fs.appendFileSync(process.env.FIXTURE_LOG,JSON.stringify({timeout:a.slice(0,2)})+'\\n');
process.exit(cp.spawnSync(a[2],a.slice(3),{stdio:'inherit',env:process.env}).status??1);
`);
  executable('apt-get', `#!${process.execPath}
const fs=require('node:fs'),args=process.argv.slice(2),path=args.find(a=>a.startsWith('Dir::Etc::sourcelist=')).split('=').slice(1).join('=');
fs.appendFileSync(process.env.FIXTURE_LOG,JSON.stringify({args,path,sources:fs.readFileSync(path,'utf8')})+'\\n');
if (process.env.FIXTURE_DELAY_UPDATE === '1' && args.includes('update')) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1100);
process.exit(process.env.FIXTURE_FAIL&&args.includes(process.env.FIXTURE_FAIL)?42:0);
`);
  const result=spawnSync('bash',[script,'libwebkit2gtk-4.1-dev','vim','example=1:2+ubuntu'],{encoding:'utf8',
    env:{...process.env,PATH:root+':'+process.env.PATH,FIXTURE_LOG:log,FIXTURE_FAIL:fail,FIXTURE_DELAY_UPDATE:delayUpdate?'1':'0',AETHER_NATIVE_APT_BUDGET_SECONDS:budget}});
  return {result,keyring,calls:existsSync(log)?readFileSync(log,'utf8').trim().split('\n').map(JSON.parse):[]};
}
test('both finite apt commands use signed official sources and exact package arguments', linux, t => {
  const {result, calls, keyring} = run(t);
  assert.equal(result.status, 0, result.stderr);
  const apt = calls.filter(call => call.args);
  const timeouts = calls.filter(call => call.timeout);
  assert.equal(apt.length, 2);
  assert.equal(apt[0].path, apt[1].path);
  assert.equal(existsSync(apt[0].path), false);
  assert.equal(apt[0].sources, apt[1].sources);
  assert.match(apt[0].sources, /URIs: https:\/\/archive\.ubuntu\.com\/ubuntu\nSuites: noble noble-updates noble-backports/);
  assert.match(apt[0].sources, /URIs: https:\/\/security\.ubuntu\.com\/ubuntu\nSuites: noble-security/);
  for (const field of ['Components: main restricted universe multiverse', 'Architectures: amd64', `Signed-By: ${keyring}`]) {
    assert.equal(apt[0].sources.split(field).length - 1, 2);
  }
  assert.doesNotMatch(apt[0].sources, /azure|trusted=|http:/);
  for (const call of apt) {
    for (const option of ['Dir::Etc::sourceparts=-', 'Acquire::Retries=1', 'Acquire::http::Timeout=15',
      'Acquire::https::Timeout=15', 'Acquire::AllowInsecureRepositories=false',
      'Acquire::AllowDowngradeToInsecureRepositories=false', 'APT::Get::AllowUnauthenticated=false']) {
      assert.ok(call.args.includes(option), option);
    }
  }
  assert.ok(apt[0].args.includes('APT::Update::Error-Mode=any'));
  assert.deepEqual(apt[1].args.slice(apt[1].args.indexOf('install')), [
    'install', '--yes', '--no-install-recommends', '--',
    'libwebkit2gtk-4.1-dev', 'vim', 'example=1:2+ubuntu',
  ]);
  assert.deepEqual(timeouts[0].timeout, ['--kill-after=5s', '390s']);
  const remaining = Number.parseInt(timeouts[1].timeout[1], 10);
  assert.ok(remaining > 0 && remaining <= 390);
});

test('unsupported platform or invalid budget fails before apt; update errors stop install', linux, t => {
  for (const options of [
    {release: 'ID=debian\nVERSION_CODENAME=noble\n'},
    {release: 'ID=ubuntu\nVERSION_CODENAME=other\n'},
    {arch: 'arm64'}, {budget: '0'}, {budget: '631'}, {budget: '390;false'},
  ]) {
    const {result, calls} = run(t, options);
    assert.notEqual(result.status, 0);
    assert.deepEqual(calls, []);
  }
  const {result, calls} = run(t, {fail: 'update'});
  assert.equal(result.status, 42);
  const apt = calls.filter(call => call.args);
  assert.equal(apt.length, 1);
  assert.equal(existsSync(apt[0].path), false);
});

test('update time is deducted from the shared deadline and desktop budget stays within eleven minutes', linux, t => {
  const short = run(t, {budget: '30', delayUpdate: true});
  assert.equal(short.result.status, 0);
  assert.equal(short.calls[0].timeout[1], '30s');
  assert.ok(Number.parseInt(short.calls.at(-2).timeout[1], 10) < 30);
  const desktop = run(t, {budget: '630'});
  assert.equal(desktop.result.status, 0);
  assert.ok(Number.parseInt(desktop.calls.at(-2).timeout[1], 10) <= 630);
  const workflow = readFileSync(new URL('../.github/workflows/native-webkit.yml', import.meta.url), 'utf8');
  assert.match(workflow, /timeout-minutes: 11\n        env:\n          AETHER_NATIVE_APT_BUDGET_SECONDS: '630'/);
});
