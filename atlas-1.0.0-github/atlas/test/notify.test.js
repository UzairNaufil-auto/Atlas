import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createNotifier } from '../desktop/notify.js';

function setup({ focused }) {
  const log = [];
  const win = {
    isDestroyed: () => false,
    isFocused: () => focused,
    isMinimized: () => false,
    flashFrame: (on) => log.push(`flash ${on}`),
    show: () => log.push('show'),
    focus: () => log.push('focus'),
    once: () => {},
  };
  let shown;
  class Notification {
    static isSupported = () => true;
    constructor(options) {
      shown = this;
      this.options = options;
      this.handlers = {};
    }
    on(name, fn) { this.handlers[name] = fn; }
    show() { log.push(`notify ${this.options.title}`); }
    close() {}
  }
  return { log, notifier: createNotifier({ getWindow: () => win, Notification }), shown: () => shown };
}

test('notifies only when the window is not in front; clicking only shows it', () => {
  const front = setup({ focused: true });
  assert.equal(front.notifier.notify('t', 'b'), false);
  assert.deepEqual(front.log, []);

  const away = setup({ focused: false });
  assert.equal(away.notifier.notify('Atlas needs permission', 'b'), true);
  assert.deepEqual(away.log, ['flash false', 'flash true', 'notify Atlas needs permission']);
  away.shown().handlers.click();
  assert.deepEqual(away.log.slice(3), ['show', 'focus']);
});
