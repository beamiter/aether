import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {installTerminalNotifications} from '../web/terminal-notifications.js';

function controls() {
  const elements = new Map();
  const document = {
    querySelector(selector) {
      if (!elements.has(selector)) elements.set(selector, {
        handlers: {},
        addEventListener(name, callback) { this.handlers[name] = callback; },
        showModal() { this.open = true; },
        close() { this.open = false; },
        focus() { document.activeElement = this; },
      });
      return elements.get(selector);
    },
  };
  return document;
}

function settings(invoke, storage) {
  const document = controls();
  installTerminalNotifications(document, invoke, storage);
  const get = name => document.querySelector('#notification-settings-' + name);
  return {
    document, enabled: get('enabled'), threshold: get('threshold'), status: get('status'), save: get('save'),
    closeButton: get('close'), input: () => get('form').handlers.input(),
    open: () => get('open').handlers.click(),
    close: () => get('close').handlers.click(),
    submit: () => get('form').handlers.submit({preventDefault() {}}),
  };
}

const tick = () => new Promise(resolve => setImmediate(resolve));

test('notification preferences restore, validate and persist only after native application', async () => {
  const document = controls();
  const calls = [];
  let saved;
  installTerminalNotifications(document, async (name, preferences) => {
    assert.equal(name, 'configure_terminal_notifications');
    calls.push(preferences);
  }, {
    getItem: () => JSON.stringify({enabled: false, threshold_ms: 20000}),
    setItem: (_, value) => { saved = JSON.parse(value); },
  });
  assert.deepEqual(calls, [{enabled: false, threshold_ms: 20000}]);
  document.querySelector('#notification-settings-open').handlers.click();
  assert.equal(document.querySelector('#notification-settings-threshold').value, '20');
  document.querySelector('#notification-settings-enabled').checked = true;
  document.querySelector('#notification-settings-threshold').value = '0';
  const submit = () => document.querySelector('#notification-settings-form').handlers.submit({preventDefault() {}});
  await submit();
  assert.equal(calls.length, 1);
  assert.equal(saved, undefined);
  document.querySelector('#notification-settings-threshold').value = '5';
  await submit();
  assert.deepEqual(saved, {enabled: true, threshold_ms: 5000});
  assert.equal(document.querySelector('#notification-settings-save').disabled, false);
});

test('a failed native preference update keeps saved preferences intact', async () => {
  const document = controls();
  let calls = 0;
  installTerminalNotifications(document, async () => {
    if (++calls > 1) throw new Error('native unavailable');
  }, {getItem: () => null, setItem: () => assert.fail('failed update must not persist')});
  document.querySelector('#notification-settings-open').handlers.click();
  document.querySelector('#notification-settings-enabled').checked = false;
  await document.querySelector('#notification-settings-form').handlers.submit({preventDefault() {}});
  assert.match(document.querySelector('#notification-settings-status').textContent, /native unavailable/);
  document.querySelector('#notification-settings-open').handlers.click();
  assert.equal(document.querySelector('#notification-settings-enabled').checked, true);
});

test('disabling alerts preserves a stored fractional second across save and reopen', async () => {
  // Native form validation runs before the submit handler.
  const markup = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
  assert.match(markup, /<input\b(?=[^>]*id="notification-settings-threshold")[^>]*step="0\.001"/);
  const calls = [], writes = [];
  const h = settings((_, value) => calls.push(value), {
    getItem: () => JSON.stringify({enabled: true, threshold_ms: 1500}),
    setItem: (_, value) => writes.push(JSON.parse(value)),
  });
  h.open();
  assert.equal(h.threshold.value, '1.5');
  h.enabled.checked = false;
  await h.submit();
  assert.deepEqual(calls, [{enabled: true, threshold_ms: 1500}, {enabled: false, threshold_ms: 1500}]);
  assert.deepEqual(writes, [calls[1]]);
  h.close();
  h.open();
  assert.equal(h.enabled.checked, false);
  assert.equal(h.threshold.value, '1.5');
});

test('thresholds round-trip exact milliseconds and reject sub-millisecond or out-of-range values', async () => {
  const calls = [], writes = [];
  const h = settings((_, value) => calls.push(value.threshold_ms), {
    getItem: () => null,
    setItem: (_, value) => writes.push(JSON.parse(value).threshold_ms),
  });
  h.open();
  for (const invalid of ['', '0.999', '1.0001', '1.0010000000000001', '10001e-4', '86400.001']) {
    h.threshold.value = invalid;
    await h.submit();
    assert.match(h.status.textContent, /0\.001/);
  }
  assert.deepEqual(calls, [10000]);
  assert.deepEqual(writes, []);
  const values = [['1', 1000], ['1.001', 1001], ['1.0230', 1023], ['15000e-4', 1500],
    ['86399.999', 86399999], ['86400', 86400000]];
  for (const [text, ms] of values) {
    h.threshold.value = text;
    await h.submit();
    assert.equal(writes.at(-1), ms);
    h.close();
    h.open();
    assert.equal(h.threshold.value, String(ms / 1000));
  }
  assert.deepEqual(calls, [10000, ...values.map(([, ms]) => ms)]);
});

test('one pending save follows startup and stays visible across closing and reopening', async () => {
  const calls = [], saved = [];
  const h = settings((_, value) => new Promise((resolve, reject) => calls.push({value, resolve, reject})), {
    getItem: () => null,
    setItem: (_, value) => saved.push(JSON.parse(value)),
  });
  h.open();
  h.enabled.checked = false;
  h.threshold.value = '60';
  const saving = h.submit();
  await h.submit();
  h.close();
  h.open();
  assert.equal(h.enabled.checked, false);
  assert.equal(h.threshold.value, '60');
  assert.match(h.status.textContent, /Saving/);
  for (const control of [h.enabled, h.threshold, h.save]) assert.equal(control.disabled, true);
  assert.equal(calls.length, 1);
  calls[0].reject(Error('Startup failed'));
  await tick();
  assert.match(h.status.textContent, /Saving/);
  assert.deepEqual(calls.map(call => call.value), [
    {enabled: true, threshold_ms: 10000},
    {enabled: false, threshold_ms: 60000},
  ]);
  await h.submit();
  assert.deepEqual(saved, []);
  calls[1].resolve();
  await saving;
  assert.deepEqual(saved, [{enabled: false, threshold_ms: 60000}]);
  for (const control of [h.enabled, h.threshold, h.save]) assert.equal(control.disabled, false);
  assert.match(h.status.textContent, /saved/);
  h.close();
  await h.submit();
  assert.equal(saved.length, 1);
});

test('saving unchanged settings and retrying storage leave running command timers alone', async () => {
  const calls = [], saved = [];
  let blocked = true;
  const h = settings((_, value) => calls.push(value), {
    getItem: () => JSON.stringify({enabled: false, threshold_ms: 1000, other: 'ignored'}),
    setItem(key, value) {
      if (blocked) throw Error('Storage full');
      saved.push([key, JSON.parse(value)]);
    },
  });
  h.open();
  await h.submit();
  assert.deepEqual(calls, [{enabled: false, threshold_ms: 1000}]);
  h.enabled.checked = true;
  h.threshold.value = '86400';
  await h.submit();
  assert.match(h.status.textContent, /Applied for this window/);
  h.close();
  h.open();
  assert.equal(h.threshold.value, '86400');
  assert.equal(h.enabled.checked, true);
  blocked = false;
  await h.submit();
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1], {enabled: true, threshold_ms: 86400000});
  assert.deepEqual(saved, [['aether.terminal-notifications.v1', calls[1]]]);
  assert.equal(h.status.textContent, 'Notification preferences saved.');
  h.threshold.value = '60';
  h.input();
  assert.equal(h.status.textContent, '');
});

test('a delayed save keeps keyboard focus in the dialog without reclaiming it from Close', async () => {
  let finish;
  const h = settings((_, value) => value.enabled ? undefined : new Promise(resolve => { finish = resolve; }),
    {getItem: () => null, setItem() {}});
  h.open();
  h.enabled.checked = false;
  h.threshold.focus();
  const saving = h.submit();
  assert.equal(h.document.activeElement, h.status);
  await tick();
  finish();
  await saving;
  assert.equal(h.document.activeElement, h.threshold);
  h.threshold.value = '30';
  h.save.focus();
  const another = h.submit();
  await tick();
  h.closeButton.focus();
  finish();
  await another;
  assert.equal(h.document.activeElement, h.closeButton);
});

test('a synchronous startup failure stays retryable and a corrupt duration cannot re-enable alerts', async () => {
  const calls = [];
  const h = settings((_, value) => {
    calls.push(value);
    if (calls.length === 1) throw Error('Unavailable at startup');
  }, {getItem: () => JSON.stringify({enabled: false, threshold_ms: -1})});
  h.open();
  await tick();
  assert.match(h.status.textContent, /Unavailable at startup/);
  assert.equal(h.enabled.checked, false);
  assert.equal(h.threshold.value, '10');
  await h.submit();
  assert.deepEqual(calls, Array(2).fill({enabled: false, threshold_ms: 10000}));
  assert.match(h.status.textContent, /could not be saved/);
});

test('without a native bridge the notification dialog explains why saving is unavailable', async () => {
  const h = settings(undefined, {getItem: () => null, setItem: () => assert.fail('unexpected write')});
  h.open();
  for (const control of [h.enabled, h.threshold, h.save]) assert.equal(control.disabled, true);
  await h.submit();
  assert.match(h.status.textContent, /desktop app/);
  h.close();
});
