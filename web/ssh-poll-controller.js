// Adaptive burst-aware scheduler for SSH terminal polling.
// Keeps the baseline 50ms interval for steady-state liveness and compatibility
// with existing transport contracts, while chaining fast follow-up polls during
// active remote bursts, boosting echo latency right after keystrokes, and
// throttling idle ticks while the document is hidden.
export function createSshPollController({
  setTimeout: schedule = globalThis.setTimeout,
  clearTimeout: cancel = globalThis.clearTimeout,
  isHidden = () => Boolean(globalThis.document?.hidden),
  burstDelayMs = 12,
  echoDelayMs = 6,
  hiddenSkipTicks = 3,
} = {}) {
  let burstTimer = null;
  let echoTimer = null;
  let hiddenSkipped = 0;

  function reset() {
    if (burstTimer !== null) {
      cancel(burstTimer);
      burstTimer = null;
    }
    if (echoTimer !== null) {
      cancel(echoTimer);
      echoTimer = null;
    }
    hiddenSkipped = 0;
  }

  function shouldRunTick({isSshBatch, hasPendingAck}) {
    if (!isSshBatch || hasPendingAck || !isHidden()) {
      hiddenSkipped = 0;
      return true;
    }
    if (hiddenSkipped < hiddenSkipTicks) {
      hiddenSkipped++;
      return false;
    }
    hiddenSkipped = 0;
    return true;
  }

  function afterPoll({isSshBatch, hadUpdate, drained, poll}) {
    if (!isSshBatch || !hadUpdate || drained || isHidden()) return;
    if (burstTimer !== null) return;
    burstTimer = schedule(() => {
      burstTimer = null;
      if (!isHidden()) void poll();
    }, burstDelayMs);
  }

  function noteInput({isSshBatch, poll}) {
    if (!isSshBatch || isHidden() || echoTimer !== null) return;
    echoTimer = schedule(() => {
      echoTimer = null;
      if (!isHidden()) void poll();
    }, echoDelayMs);
  }

  function onVisibilityChange({isSshBatch, poll}) {
    if (isHidden()) {
      reset();
    } else if (isSshBatch) {
      hiddenSkipped = 0;
      void poll();
    }
  }

  return {reset, shouldRunTick, afterPoll, noteInput, onVisibilityChange};
}
