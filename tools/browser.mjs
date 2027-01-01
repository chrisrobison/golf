// Shared by the tools: a static server for the repo and a headless Chrome driven over DevTools. No dependencies.
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, extname, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const CHROME = process.env.CHROME || [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/chromium',
].find(existsSync);

// ------------------------------------------------------------------ static server
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.css': 'text/css', '.png': 'image/png' };
const server = createServer(async (req, res) => {
  const path = resolve(ROOT, '.' + decodeURIComponent(new URL(req.url, 'http://x').pathname));
  const file = path === ROOT ? join(ROOT, 'index.html') : path;
  if (!file.startsWith(ROOT + sep)) return res.writeHead(403).end();
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' }).end(body);
  } catch {
    res.writeHead(404).end();
  }
});

// ------------------------------------------------------------------ DevTools protocol
class CDP {
  constructor(url) {
    this.id = 0; this.pending = new Map(); this.listeners = [];
    this.ws = new WebSocket(url);
    this.ready = new Promise((ok, no) => { this.ws.onopen = ok; this.ws.onerror = no; });
    this.ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.id) {
        const p = this.pending.get(m.id); this.pending.delete(m.id);
        m.error ? p.no(new Error(m.error.message)) : p.ok(m.result);
      } else for (const f of this.listeners) f(m);
    };
  }
  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((ok, no) => this.pending.set(id, { ok, no }));
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  }
}

// waits for the game on the page to have built a hole, and says so if it never does
export async function gameReady(cdp, ms = 60000) {
  for (const t = Date.now(); Date.now() - t < ms; await new Promise((r) => setTimeout(r, 50)))
    if (await cdp.eval('!window.__stale && !!window.game?.hole').catch(() => false)) return;
  throw new Error('the game did not start');
}

// Page.reload returns before the old page is gone, so mark it to tell the two apart
export async function reload(cdp) {
  await cdp.eval('window.__stale = true');
  await cdp.send('Page.reload');
  await gameReady(cdp);
}

// Starts the server and Chrome, loads the game and collects console errors.
// angle: 'metal', 'swiftshader' (software rendering) or 'default'
export async function launch({ width = 1440, height = 900, dpr = 1, query = '', boot = '', angle = process.platform === 'darwin' ? 'metal' : 'default' } = {}) {
  if (!CHROME) throw new Error('Chrome not found; set CHROME=/path/to/chrome');
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const profile = await mkdtemp(join(tmpdir(), 'fairway-shot-'));
  const flags = angle === 'swiftshader' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--use-angle=' + angle, '--enable-gpu'];
  const chrome = spawn(CHROME, ['--headless=new', ...flags, '--ignore-gpu-blocklist', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--hide-scrollbars', '--mute-audio', 'about:blank'], { stdio: 'ignore' });
  const errors = [];
  const close = async () => {
    chrome.kill();
    await new Promise((r) => (chrome.exitCode !== null ? r() : chrome.once('exit', r)));
    server.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
  };
  try {
    let port;
    for (let i = 0; i < 200 && !port; i++) {
      await new Promise((r) => setTimeout(r, 50));
      port = await readFile(join(profile, 'DevToolsActivePort'), 'utf8').then((s) => s.split('\n')[0], () => null);
    }
    if (!port) throw new Error('Chrome did not open a DevTools port');
    const target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === 'page');
    const cdp = new CDP(target.webSocketDebuggerUrl);
    await cdp.ready;
    cdp.listeners.push((m) => {
      if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
      if (m.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(m.params.type)) errors.push(m.params.args.map((a) => a.value ?? a.description).join(' ').slice(0, 2000));
      if (m.method === 'Log.entryAdded' && ['error', 'warning'].includes(m.params.entry.level) && !/favicon|GPU stall due to ReadPixels|AudioContext was not allowed/.test(m.params.entry.url + m.params.entry.text)) errors.push(m.params.entry.text);
    });
    for (const d of ['Page', 'Runtime', 'Log']) await cdp.send(d + '.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: dpr, mobile: false });
    if (boot) await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: boot });
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/index.html${query && '?' + query}` });
    let started = false;
    for (let i = 0; i < 400 && !started; i++) {
      await new Promise((r) => setTimeout(r, 50));
      started = await cdp.eval('!!window.game').catch(() => false);
    }
    if (!started) throw new Error(`the game did not start${errors.length ? ': ' + errors.join('\n') : ''}`);
    return { cdp, errors, close };
  } catch (e) {
    await close();
    throw e;
  }
}
