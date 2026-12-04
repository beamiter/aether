import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {browserEva, openBrowserEva} from '../scripts/browser-workspace-eva.mjs';

const missionId = 'mission:12345678-1234-4567-8567-123456789abc';
const schema = 'jterm-workspace-eva/v1';

async function helper(t, mode = '') {
  const stateDir = await mkdtemp(join(tmpdir(), 'aether-eva-pipe-'));
  const binary = join(stateDir, 'helper');
  t.after(() => rm(stateDir, {recursive: true, force: true}));
  await writeFile(binary, `#!${process.execPath}
const readline = require('node:readline');
const [flag, state, mission] = process.argv.slice(2);
if (flag !== '--browser-eva-rpc' || state !== ${JSON.stringify(stateDir)} ||
    mission !== ${JSON.stringify(missionId)}) process.exit(7);
const schema = ${JSON.stringify(schema)};
const mode = process.env.EVA_FIXTURE_MODE;
const write = message => process.stdout.write(JSON.stringify(message) + '\\n');
write({schema, kind: 'attached', conversation: {
  mission_id: mode === 'wrong-mission' ? 'wrong' : mission, revision: '4'
}});
readline.createInterface({input: process.stdin, crlfDelay: Infinity}).on('line', line => {
  const {request_id, operation, before} = JSON.parse(line);
  if (operation === 'history' && before !== null) process.exit(8);
  const history = {type: 'dialogue_history', status: 'ok', next_before: null,
    entries: [{turn_id: 'turn.1', input: 'First question', reply: 'First reply',
      text: 'shown', interrupted: false, finished: true}]};
  if (mode === 'raw-context') history.context = {task_id: 'fixture'};
  const transfer = {type: 'conversation_transfer', status: operation === 'revoke_transfer' ? 'revoked' : 'exported', code: 'a'.repeat(32)};
  if (operation === 'revoke_transfer') delete transfer.code;
  if (mode === 'missing-export-code') delete transfer.code;
  if (mode === 'uppercase-export-code') transfer.code = 'A'.repeat(32);
  if (mode === 'extra-export-field') transfer.context = {};
  if (mode === 'code-on-revoked') transfer.status = 'revoked';
  write({schema, request_id: mode === 'replay' ? request_id - 1 : request_id,
    result: operation === 'detach' ? {kind: 'receipt'} : {kind: 'snapshot', events: [['export', 'revoke_transfer'].includes(operation) ? transfer : history]}});
});
`, {mode: 0o700});
  return {binary, stateDir, missionId, env: {EVA_FIXTURE_MODE: mode}};
}

test('Eva opens only the configured Mission and exchanges bounded snapshots', async t => {
  const service = browserEva(() => openBrowserEva(options));
  const options = await helper(t);
  const signal = new AbortController().signal;
  const {view, conversation} = await service.attach({}, signal);
  t.after(() => service.revoke());
  assert.deepEqual(conversation, {mission_id: missionId, revision: '4'});
  const history = await service.operate({view, sequence: 1, operation: 'history', before: null}, signal);
  assert.equal(history.events[0].entries[0].reply, 'First reply');
  assert.deepEqual(await service.operate({view, sequence: 2, operation: 'detach'}, signal), {kind: 'receipt'});
  await assert.rejects(service.operate({view, sequence: 3, operation: 'poll'}, signal), /unavailable/);
});

test('Eva pipe rejects a different Mission, replayed replies and raw context', async t => {
  const foreign = openBrowserEva(await helper(t, 'wrong-mission'));
  t.after(() => foreign.close());
  await assert.rejects(foreign.ready, /unavailable/);
  for (const mode of ['replay', 'raw-context']) {
    const relay = openBrowserEva(await helper(t, mode));
    t.after(() => relay.close());
    await relay.ready;
    await assert.rejects(relay.operate({operation: 'poll'}), /unavailable/);
  }
});

test('Eva opener accepts only explicit one-use exports and status-only revocations', async t => {
  const relay = openBrowserEva(await helper(t));
  t.after(() => relay.close());
  await relay.ready;
  assert.deepEqual(await relay.operate({operation: 'export'}), {kind: 'snapshot', events: [
    {type: 'conversation_transfer', status: 'exported', code: 'a'.repeat(32)},
  ]});
  assert.deepEqual(await relay.operate({operation: 'revoke_transfer'}), {kind: 'snapshot', events: [
    {type: 'conversation_transfer', status: 'revoked'},
  ]});
  for (const mode of ['missing-export-code', 'uppercase-export-code', 'extra-export-field', 'code-on-revoked']) {
    const invalid = openBrowserEva(await helper(t, mode));
    t.after(() => invalid.close());
    await invalid.ready;
    await assert.rejects(invalid.operate({operation: 'export'}), /unavailable/);
  }
});
