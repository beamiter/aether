import assert from 'node:assert/strict';
import test from 'node:test';
import {pumpDirectoryTransfer, pumpSshTransfer} from '../web/ssh-file-transfer.js';

const selection = {view: 'project-identity', page_id: 'folder-identity'};
const receipt = (direction, name, total, bytes, state = 'running', extra = {}) => ({
  kind: 'transfer', progress: {view: selection.view, id: 'native-transfer', direction, name, total, bytes, state, ...extra},
});

test('large uploads read one 64 KiB slice at a time and commit only after acknowledgements', async () => {
  const size = 2 * 1024 * 1024 + 13;
  const name = 'payload.bin';
  const calls = [], shown = [];
  const file = {
    size,
    arrayBuffer() { assert.fail('the upload must not buffer the entire file'); },
    slice(start, end) {
      assert.ok(end - start <= 64 * 1024);
      return new Blob([new Uint8Array(end - start).fill(start / (64 * 1024))]);
    },
  };
  let received = 0;
  let committing = false;
  const result = await pumpSshTransfer(async action => {
    calls.push(action.operation);
    if (action.operation === 'transfer_begin_upload') {
      assert.deepEqual(action, {operation: 'transfer_begin_upload', selection, name, bytes: size});
    } else if (action.operation === 'transfer_upload_chunk') {
      assert.equal(action.offset, received);
      const chunk = Buffer.from(action.base64, 'base64');
      assert.equal(chunk.length, Math.min(64 * 1024, size - received));
      assert.equal(chunk[0], received / (64 * 1024));
      received += chunk.length;
    } else {
      assert.equal(action.operation, 'transfer_finish_upload');
      assert.equal(received, size);
      assert.equal(committing, true);
      return receipt('upload', name, size, size, 'complete');
    }
    return receipt('upload', name, size, received);
  }, {direction: 'upload', name, file, selection}, () => false,
  progress => shown.push(progress.bytes), () => { committing = true; });
  assert.equal(calls.filter(call => call === 'transfer_upload_chunk').length, 33);
  assert.equal(shown[0], 0);
  assert.equal(shown.at(-1), size);
  assert.equal(result.bytes, size);
});

test('cancel requested while opening waits for the owned ID and does not send a chunk', async () => {
  let open;
  let cancelling = false;
  const actions = [];
  const operation = pumpSshTransfer(action => {
    actions.push(action);
    if (action.operation === 'transfer_begin_upload') return new Promise(resolve => { open = resolve; });
    return Promise.resolve(receipt('upload', 'one', 1, 0, 'cancelled'));
  }, {direction: 'upload', name: 'one', file: new Blob(['x']), selection}, () => cancelling, () => {},
  () => assert.fail('a canceled transfer must not publish'));
  cancelling = true;
  open(receipt('upload', 'one', 1, 0));
  assert.equal(await operation, null);
  assert.deepEqual(actions.map(action => action.operation), ['transfer_begin_upload', 'transfer_cancel']);
  assert.equal(actions[1].id, 'native-transfer');
});

test('cancel retires the remote upload even while a local file slice is still being read', async () => {
  const controller = new AbortController();
  const actions = [];
  let started;
  const reading = new Promise(resolve => { started = resolve; });
  const file = {size: 1, slice: () => ({arrayBuffer() {
    started();
    return new Promise(() => {});
  }})};
  const operation = pumpSshTransfer(async action => {
    actions.push(action.operation);
    if (action.operation === 'transfer_begin_upload') return receipt('upload', 'one', 1, 0);
    return receipt('upload', 'one', 1, 0, 'cancelled');
  }, {direction: 'upload', name: 'one', file, selection, signal: controller.signal},
  () => controller.signal.aborted, () => {}, () => assert.fail('must not commit'));
  await reading;
  controller.abort();
  assert.equal(await operation, null);
  assert.deepEqual(actions, ['transfer_begin_upload', 'transfer_cancel']);
});

test('a download is cancelable after all bytes arrive and before native publication', async () => {
  let cancelling = false;
  let received = 0;
  const expected = {bytes: 25, sha256: 'a'.repeat(64)};
  const actions = [];
  const result = await pumpSshTransfer(async action => {
    actions.push(action.operation);
    if (action.operation === 'transfer_begin_download') assert.deepEqual(action.expected, expected);
    else if (action.operation === 'transfer_download_chunk') received = 25;
    else if (action.operation === 'transfer_cancel') return receipt('download', 'two', 25, received, 'cancelled');
    else assert.fail('the staged file must not be published');
    return receipt('download', 'two', 25, received);
  }, {direction: 'download', name: 'two', expected, selection}, () => cancelling,
  progress => { if (progress.bytes === 25) cancelling = true; }, () => assert.fail('must not commit'));
  assert.equal(result, null);
  assert.deepEqual(actions, ['transfer_begin_download', 'transfer_download_chunk', 'transfer_cancel']);
});

test('a stale progress receipt cannot publish and an empty download still requires native commit', async () => {
  let canceled;
  await assert.rejects(pumpSshTransfer(async action => {
    if (action.operation === 'transfer_begin_download') return receipt('download', 'bad', 2, 0);
    if (action.operation === 'transfer_cancel') { canceled = action; return {}; }
    return receipt('download', 'bad', 2, 1, 'running', {id: 'foreign-transfer'});
  }, {direction: 'download', name: 'bad', selection}, () => false, () => {},
  () => assert.fail('a foreign receipt must not reach commit')), /did not match/);
  assert.deepEqual(canceled, {operation: 'transfer_cancel', view: selection.view, id: 'native-transfer'});

  const actions = [];
  const completed = await pumpSshTransfer(async action => {
    actions.push(action.operation);
    const finish = action.operation === 'transfer_finish_download';
    return receipt('download', 'empty', 0, 0, finish ? 'complete' : 'running',
      finish ? {saved_path: '/Downloads/empty'} : {});
  }, {direction: 'download', name: 'empty', selection}, () => false, () => {}, () => {});
  assert.deepEqual(actions, ['transfer_begin_download', 'transfer_finish_download']);
  assert.equal(completed.saved_path, '/Downloads/empty');
});

test('directory upload uses the native folder selection and commits only after its step', async () => {
  const actions = [];
  let commit = false;
  const completed = await pumpDirectoryTransfer(async action => {
    actions.push(action);
    const finished = action.operation === 'directory_finish';
    if (finished) assert.equal(commit, true);
    const response = receipt('upload', 'native folder', 700, actions.length < 2 ? 0 : 700,
      finished ? 'complete' : 'running');
    return {...response, kind: 'directory_transfer'};
  }, {selection, direction: 'upload'}, () => false, () => {}, () => { commit = true; });
  assert.equal(completed.name, 'native folder');
  assert.deepEqual(actions[0], {operation: 'directory_begin_upload', selection});
  assert.deepEqual(actions.map(action => action.operation), ['directory_begin_upload', 'directory_step', 'directory_finish']);

  const canceled = await pumpDirectoryTransfer(async action => {
    assert.equal(action.operation, 'directory_begin_upload');
    return {kind: 'directory_selection_cancelled'};
  }, {selection, direction: 'upload'}, () => false, () => assert.fail('no folder was selected'),
  () => assert.fail('a canceled chooser has no stage'));
  assert.equal(canceled, null);
});
