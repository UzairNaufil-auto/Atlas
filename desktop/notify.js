// Tells you Atlas is waiting when its window is not in front. A notification can
// only bring the window forward: approving always happens inside Atlas.
export function createNotifier({ getWindow, Notification }) {
  let current = null; // kept so it is not garbage-collected while on screen

  function clear() {
    current?.close();
    current = null;
    const win = getWindow();
    if (win && !win.isDestroyed()) win.flashFrame(false);
  }

  function notify(title, body) {
    const win = getWindow();
    if (!win || win.isDestroyed() || (win.isFocused() && !win.isMinimized())) return false;
    clear();
    win.removeListener?.('focus', clear);
    win.once('focus', clear);
    win.flashFrame(true); // the taskbar flashes even if Windows hides notifications
    if (Notification.isSupported()) {
      current = new Notification({ title, body });
      current.on('click', () => {
        if (win.isDestroyed()) return;
        if (win.isMinimized()) win.restore();
        win.show();
        win.focus();
      });
      current.show();
    }
    return true;
  }

  return { notify, clear };
}
