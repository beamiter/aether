import test from 'node:test';
import assert from 'node:assert/strict';
import {installTerminalNotifications} from '../web/terminal-notifications.js';

function controls() {
  const elements = new Map();
  return {
    querySelector(selector) {
      if (!elements.has(selector)) elements.set(selector, {
        handlers: {},
        addEventListener(name, callback) { this.handlers[name] = callback; },
        showModal() { this.open = true; },
        close() { this.open = false; },
      });
      return elements.get(selector);
    },
  };
}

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
