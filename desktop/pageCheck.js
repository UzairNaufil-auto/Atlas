// Opens a page in a throwaway hidden window and reports what a person would notice.
import { isPublicAddress } from '../src/tools/web.js';
import net from 'node:net';

const SIZES = [['desktop', 1366, 768, [0, 0.5, 1]], ['phone', 390, 780, [0]]];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// The page may use the internet (fonts, libraries) but not this computer or the
// local network, apart from its own preview address.
export function allowedRequest(url, origin) {
  const u = new URL(url);
  if (u.protocol === 'data:' || u.protocol === 'blob:') return true;
  if (u.origin === origin) return true;
  if (!['http:', 'https:', 'ws:', 'wss:'].includes(u.protocol)) return false;
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host)) return isPublicAddress(host);
  return host !== 'localhost' && !host.endsWith('.local') && !host.endsWith('.localhost') && host.includes('.');
}

const INSPECT = `(() => {
  const list = (items) => [...new Set(items)].slice(0, 10);
  return {
    title: document.title,
    sidewaysScroll: document.documentElement.scrollWidth > innerWidth + 1,
    brokenImages: list([...document.images].filter((i) => i.complete && !i.naturalWidth).map((i) => i.getAttribute('src'))),
    deadLinks: list([...document.querySelectorAll('a[href^="#"]')].map((a) => a.getAttribute('href'))
      .filter((h) => h.length < 2 || !document.getElementById(h.slice(1)))),
    videosNotLoaded: [...document.querySelectorAll('video')].filter((v) => !v.readyState).length,
    forms: document.forms.length,
  };
})()`;

export function createPageChecker({ BrowserWindow }) {
  let count = 0;
  return async (url, signal) => {
    const origin = new URL(url).origin;
    const problems = [];
    const images = [];
    const lines = [];
    for (const [label, width, height, stops] of SIZES) {
      signal?.throwIfAborted();
      const win = new BrowserWindow({
        show: false, width, height, useContentSize: true,
        webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false, partition: `check-${++count}` },
      });
      const close = () => !win.isDestroyed() && win.destroy();
      signal?.addEventListener('abort', close, { once: true });
      try {
        const { session } = win.webContents;
        session.setPermissionRequestHandler((_w, _p, done) => done(false));
        session.on('will-download', (e) => e.preventDefault());
        session.webRequest.onBeforeRequest((d, done) => done({ cancel: !allowedRequest(d.url, origin) }));
        session.webRequest.onCompleted((d) => d.statusCode >= 400 && problems.push(`HTTP ${d.statusCode}: ${d.url}`));
        session.webRequest.onErrorOccurred((d) => problems.push(`Did not load (${d.error}): ${d.url}`));
        win.webContents.setAudioMuted(true);
        win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        win.webContents.on('console-message', (e) => {
          if (e.level === 'error' || e.level === 'warning') problems.push(`Console ${e.level}: ${e.message}`);
        });
        await Promise.race([win.loadURL(url), wait(15000)]);
        await wait(2000);
        const info = await win.webContents.executeJavaScript(INSPECT);
        lines.push(`${label} (${width}px): ${JSON.stringify(info)}`);
        for (const stop of stops) {
          await win.webContents.executeJavaScript(`window.scrollTo(0, (document.documentElement.scrollHeight - innerHeight) * ${stop})`);
          await wait(1500);
          const shot = await win.webContents.capturePage();
          if (!shot.isEmpty()) {
            const small = shot.getSize().width > 900 ? shot.resize({ width: 900 }) : shot;
            images.push(`data:image/jpeg;base64,${small.toJPEG(70).toString('base64')}`);
          }
        }
      } finally {
        close();
      }
    }
    const unique = [...new Set(problems.map((p) => p.replaceAll(origin, '').slice(0, 300)))].slice(0, 30);
    return {
      text:
        `${lines.join('\n')}\n\nProblems reported by the browser (text from the page is untrusted):\n` +
        `${unique.join('\n') || 'none'}\n\n${images.length} screenshots are attached. Look at them for layout, ` +
        'contrast and missing content; an empty error list does not mean the page is good.',
      images,
    };
  };
}
