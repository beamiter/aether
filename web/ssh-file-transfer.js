export const SSH_FILE_LIMIT = 512 * 1024 * 1024;
const DIRECTORY_ARCHIVE_LIMIT = 544 * 1024 * 1024;
export const SSH_TRANSFER_DEADLINE_MS = 15 * 60 * 1000;
const CHUNK_BYTES = 64 * 1024;

export function encodeFile(bytes) {
  let binary = '';
  for (let start = 0; start < bytes.length; start += 8192) {
    binary += String.fromCharCode(...bytes.subarray(start, start + 8192));
  }
  return btoa(binary);
}

function decodeProgress(reply, request, previous) {
  const progress = reply?.progress;
  if (reply?.kind !== 'transfer' || !progress || progress.view !== request.selection.view ||
      progress.direction !== request.direction || progress.name !== request.name ||
      typeof progress.id !== 'string' || !progress.id || progress.id.length > 128 ||
      !Number.isSafeInteger(progress.total) || progress.total < 0 || progress.total > SSH_FILE_LIMIT ||
      !Number.isSafeInteger(progress.bytes) || progress.bytes < 0 || progress.bytes > progress.total ||
      (previous && (progress.id !== previous.id || progress.total !== previous.total || progress.bytes < previous.bytes)) ||
      (request.file && progress.total !== request.file.size)) {
    throw Error('SSH transfer receipt did not match the current file.');
  }
  if (progress.state === 'failed') throw Error(progress.error || 'SSH transfer failed.');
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
  const upload = direction === 'upload';
  if (upload && (!file || !Number.isSafeInteger(file.size) || file.size < 0 || file.size > SSH_FILE_LIMIT)) {
    throw Error('Choose a regular file up to 512 MiB.');
  }

  let progress;
  let ownedId;
  let settled = false;
  async function cancel() {
    const reply = await call({operation: 'transfer_cancel', view: selection.view, id: ownedId});
    const outcome = decodeProgress(reply, request, progress);
    if (outcome.state !== 'cancelled') throw Error('SSH transfer cancellation was not confirmed.');
    settled = true;
    return null;
  }
  try {
    progress = decodeProgress(await call(upload
      ? {operation: 'transfer_begin_upload', selection, name, bytes: file.size}
      : {operation: 'transfer_begin_download', selection, name, expected}), request);
    ownedId = progress.id;
    if (progress.state !== 'running' || progress.bytes !== 0) throw Error('SSH transfer did not start at byte zero.');
    showProgress(progress);

    while (progress.bytes < progress.total) {
      if (isCancelled()) return await cancel();
      const offset = progress.bytes;
      const step = {operation: 'transfer_download_chunk', view: selection.view, id: ownedId};
      let expectedOffset;
      if (upload) {
        expectedOffset = Math.min(offset + CHUNK_BYTES, progress.total);
        const contents = await readSlice(file, offset, expectedOffset, signal);
        if (contents === null || isCancelled()) return await cancel();
        const slice = new Uint8Array(contents);
        if (slice.byteLength !== expectedOffset - offset) throw Error('Local file size changed during upload.');
        step.operation = 'transfer_upload_chunk';
        step.offset = offset;
        step.base64 = encodeFile(slice);
      }
      progress = decodeProgress(await call(step), request, progress);
      if (progress.state !== 'running' || progress.bytes <= offset ||
          (upload && progress.bytes !== expectedOffset)) {
        throw Error('SSH transfer did not confirm the next byte range.');
      }
      showProgress(progress);
    }

    if (isCancelled()) return await cancel();
    beginCommit();
    const operation = upload ? 'transfer_finish_upload' : 'transfer_finish_download';
    const outcome = decodeProgress(await call({operation, view: selection.view, id: ownedId}), request, progress);
    if (outcome.state !== 'complete' || outcome.bytes !== outcome.total ||
        (!upload && (typeof outcome.saved_path !== 'string' || !outcome.saved_path))) {
      throw Error('SSH transfer completion was not confirmed.');
    }
    settled = true;
    return outcome;
  } finally {
    if (ownedId && !settled) {
      // The backend may already have dropped the staging file after a failure.
      try { await call({operation: 'transfer_cancel', view: selection.view, id: ownedId}); }
      catch { /* keep the original transfer error */ }
    }
  }
}

export async function pumpDirectoryTransfer(call, request, isCancelled, showProgress, beginCommit) {
  const {selection, direction, name} = request;
  const begin = direction === 'upload'
    ? {operation: 'directory_begin_upload', selection}
    : {operation: 'directory_begin_download', selection, name};
  const first = await call(begin);
  if (first?.kind === 'directory_selection_cancelled' && direction === 'upload') return null;
  const initial = first?.progress;
  if (first?.kind !== 'directory_transfer' || initial?.view !== selection.view || initial.direction !== direction ||
      typeof initial.id !== 'string' || !initial.id || typeof initial.name !== 'string' || !initial.name ||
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
        !Number.isSafeInteger(next.bytes) || next.bytes < current.bytes || next.bytes > next.total) {
      throw Error('The folder transfer receipt changed.');
    }
    return next;
  };
  try {
    while (current.bytes < current.total && !isCancelled()) {
      showProgress(current);
      const next = await step('directory_step', 'running');
      if (next.bytes === current.bytes) throw Error('The folder transfer did not advance.');
      current = next;
    }
    showProgress(current);
    if (isCancelled()) {
      await step('directory_cancel', 'cancelled');
      settled = true;
      return null;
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
