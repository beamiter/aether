export const SSH_FILE_LIMIT = 512 * 1024 * 1024;
const DIRECTORY_ARCHIVE_LIMIT = 544 * 1024 * 1024;
export const SSH_TRANSFER_DEADLINE_MS = 15 * 60 * 1000;
// Both transfer.rs and directory.rs move at most STREAM_CHUNK_BYTES per
// step. A folder's byte count tracks the encoded archive through finish.
const CHUNK_BYTES = 64 * 1024;

export function encodeFile(bytes) {
  // Modern webviews encode the slice directly, without a second binary string.
  if (typeof bytes.toBase64 === 'function') return bytes.toBase64();
  let binary = '';
  for (let start = 0; start < bytes.length; start += 8192) {
    binary += String.fromCharCode(...bytes.subarray(start, start + 8192));
  }
  return btoa(binary);
}

// A 544 MiB archive takes 8,704 native steps. Refresh the UI on each
// percentage point or after 100 ms, but check cancellation on every step.
// No deferred paint can outlive a transfer or interrupt publication.
function observeTransfer({direction, signal}, isCancelled, showProgress) {
  if (direction !== 'upload' && direction !== 'download') throw Error('Invalid SSH transfer direction.');
  const cancelled = () => signal?.aborted || isCancelled();
  let lastBytes = 0, lastTime = 0;
  function proceed(progress) {
    if (cancelled()) return false;
    const {bytes, total} = progress;
    const now = performance.now();
    if (bytes && bytes < total && (bytes - lastBytes) * 100 < total && now - lastTime < 100) return true;
    lastBytes = bytes;
    lastTime = now;
    showProgress({...progress});
    return !cancelled();
  }
  return {cancelled, proceed};
}

function decodeProgress(reply, target, previous) {
  const progress = reply?.progress;
  if (reply?.kind !== 'transfer' || !progress || progress.view !== target.view ||
      progress.direction !== target.direction || progress.name !== target.name ||
      typeof progress.id !== 'string' || !progress.id || progress.id.length > 128 ||
      !Number.isSafeInteger(progress.total) || progress.total < 0 || progress.total > SSH_FILE_LIMIT ||
      !Number.isSafeInteger(progress.bytes) || progress.bytes < 0 || progress.bytes > progress.total ||
      (previous && (progress.id !== previous.id || progress.total !== previous.total || progress.bytes < previous.bytes)) ||
      (target.file && progress.total !== target.file.size)) {
    throw Error('SSH transfer receipt did not match the current file.');
  }
  if (progress.state === 'failed' || (progress.error && progress.state !== 'cancelled')) {
    throw Error(progress.error || 'SSH transfer failed.');
  }
  return progress;
}

function readSlice(file, start, end, signal) {
  if (signal?.aborted) return null;
  const read = file.slice(start, end).arrayBuffer();
  if (!signal) return read;
  return new Promise((resolve, reject) => {
    const stop = () => resolve(null);
    signal.addEventListener('abort', stop, {once: true});
    read.then(bytes => {
      signal.removeEventListener('abort', stop);
      resolve(bytes);
    }, error => {
      signal.removeEventListener('abort', stop);
      reject(error);
    });
  });
}

export async function pumpSshTransfer(call, request, isCancelled, showProgress, beginCommit) {
  const {direction, file, name, selection, expected, signal} = request;
  const {cancelled, proceed} = observeTransfer(request, isCancelled, showProgress);
  if (cancelled()) return null;
  const view = selection.view;
  const target = {view, direction, name, file};
  const upload = direction === 'upload';
  if (upload && (!file || !Number.isSafeInteger(file.size) || file.size < 0 || file.size > SSH_FILE_LIMIT)) {
    throw Error('Choose a regular file up to 512 MiB.');
  }

  let progress;
  let ownedId;
  let settled = false;
  async function cancel() {
    const reply = await call({operation: 'transfer_cancel', view, id: ownedId});
    const outcome = decodeProgress(reply, target, progress);
    if (outcome.state !== 'cancelled' || outcome.bytes !== progress.bytes) {
      throw Error('SSH transfer cancellation was not confirmed.');
    }
    settled = true;
    // Rust can retire the stage by closing the relay and still return a
    // cleanup warning. Keep that diagnostic instead of reporting success.
    if (outcome.error) throw Error(outcome.error);
    return null;
  }
  try {
    progress = decodeProgress(await call(upload
      ? {operation: 'transfer_begin_upload', selection, name, bytes: file.size}
      : {operation: 'transfer_begin_download', selection, name, expected}), target);
    if (progress.state !== 'running' || progress.bytes !== 0) throw Error('SSH transfer did not start at byte zero.');
    ownedId = progress.id;
    if (!upload && expected && progress.total !== expected.bytes) {
      throw Error('SSH file changed since preview. Preview it again before downloading.');
    }
    for (;;) {
      if (!proceed(progress)) return await cancel();
      if (progress.bytes === progress.total) break;
      const offset = progress.bytes;
      const step = {operation: 'transfer_download_chunk', view, id: ownedId};
      let expectedOffset;
      if (upload) {
        expectedOffset = Math.min(offset + CHUNK_BYTES, progress.total);
        const contents = await readSlice(file, offset, expectedOffset, signal);
        if (contents === null || cancelled()) return await cancel();
        const slice = new Uint8Array(contents);
        if (slice.byteLength !== expectedOffset - offset) throw Error('Local file size changed during upload.');
        step.operation = 'transfer_upload_chunk';
        step.offset = offset;
        step.base64 = encodeFile(slice);
      }
      progress = decodeProgress(await call(step), target, progress);
      if (progress.state !== 'running' || progress.bytes <= offset || progress.bytes - offset > CHUNK_BYTES ||
          (upload && progress.bytes !== expectedOffset)) {
        throw Error('SSH transfer did not confirm the next byte range.');
      }
    }

    beginCommit();
    const operation = upload ? 'transfer_finish_upload' : 'transfer_finish_download';
    const outcome = decodeProgress(await call({operation, view, id: ownedId}), target, progress);
    if (outcome.state !== 'complete' || outcome.bytes !== outcome.total ||
        (!upload && (typeof outcome.saved_path !== 'string' || !outcome.saved_path))) {
      throw Error('SSH transfer completion was not confirmed.');
    }
    settled = true;
    return outcome;
  } finally {
    if (ownedId && !settled) {
      // The backend may already have dropped the staging file after a failure.
      try { await call({operation: 'transfer_cancel', view, id: ownedId}); }
      catch { /* keep the original transfer error */ }
    }
  }
}

export async function pumpDirectoryTransfer(call, request, isCancelled, showProgress, beginCommit) {
  const {selection, direction, name} = request;
  const {cancelled, proceed} = observeTransfer(request, isCancelled, showProgress);
  if (cancelled()) return null;
  const view = selection.view;
  const begin = direction === 'upload'
    ? {operation: 'directory_begin_upload', selection}
    : {operation: 'directory_begin_download', selection, name};
  const first = await call(begin);
  if (first?.kind === 'directory_selection_cancelled' && direction === 'upload') return null;
  const initial = first?.progress;
  if (first?.kind !== 'directory_transfer' || initial?.view !== view || initial.direction !== direction ||
      typeof initial.id !== 'string' || !initial.id || initial.id.length > 128 ||
      typeof initial.name !== 'string' || !initial.name ||
      (direction === 'download' && initial.name !== name) || initial.bytes !== 0 || initial.state !== 'running' ||
      !Number.isSafeInteger(initial.total) || initial.total <= 0 || initial.total > DIRECTORY_ARCHIVE_LIMIT) {
    throw Error('The folder transfer did not match this project.');
  }
  const id = {view: initial.view, id: initial.id};
  let current = initial;
  let settled = false;
  const step = async (operation, state) => {
    const reply = await call({operation, ...id});
    const next = reply?.progress;
    if (reply?.kind !== 'directory_transfer' || next?.id !== id.id || next.view !== id.view ||
        next.name !== initial.name || next.total !== initial.total || next.direction !== direction || next.state !== state ||
        !Number.isSafeInteger(next.bytes) || next.bytes < current.bytes || next.bytes > next.total ||
        next.bytes - current.bytes > (state === 'running' ? CHUNK_BYTES : 0)) {
      throw Error('The folder transfer receipt changed.');
    }
    return next;
  };
  try {
    for (;;) {
      if (!proceed(current)) {
        await step('directory_cancel', 'cancelled');
        settled = true;
        return null;
      }
      if (current.bytes === current.total) break;
      const next = await step('directory_step', 'running');
      if (next.bytes === current.bytes) throw Error('The folder transfer did not advance.');
      current = next;
    }
    beginCommit();
    const final = await step('directory_finish', 'complete');
    settled = true;
    if (final.bytes !== final.total || (direction === 'download' && (typeof final.saved_path !== 'string' || !final.saved_path))) {
      throw Error('The folder transfer did not confirm publication.');
    }
    return final;
  } finally {
    if (!settled) {
      try { await call({operation: 'directory_cancel', ...id}); } catch { /* native work may already be retired */ }
    }
  }
}
