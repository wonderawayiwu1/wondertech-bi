/**
 * Opens an exported offline report the way users do (file://, opaque origin) in a throwaway headless Chrome profile,
 * applies one slicer and returns the KPI before/after. Returns null when Chrome is not installed.
 * Uses the Chrome DevTools Protocol over Node's built-in WebSocket (no extra packages).
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CHROME_PATHS = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
];

export async function checkOfflineFileFilter({ htmlPath, pageTab, slicerLabel, value, kpiTitle, port = 9335 }) {
  const chromePath = CHROME_PATHS.find((p) => fs.existsSync(p));
  if (!chromePath) return null;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-chrome-'));
  const chrome = spawn(chromePath, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    let target;
    for (let i = 0; i < 75 && !target; i++) {
      await sleep(200);
      try {
        target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page');
      } catch {
        // not up yet
      }
    }
    if (!target) return { error: 'Chrome did not start' };
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((r) => (ws.onopen = r));
    let id = 0;
    const pending = new Map();
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) {
        pending.get(m.id)(m);
        pending.delete(m.id);
      }
    };
    const send = (method, params = {}) =>
      new Promise((r) => {
        const i = ++id;
        pending.set(i, r);
        ws.send(JSON.stringify({ id: i, method, params }));
      });
    await send('Page.navigate', { url: 'file:///' + htmlPath.replace(/\\/g, '/').replace(/^\/+/, '').replace(/ /g, '%20') });
    await sleep(6000);
    const script = `(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const R = document.getElementById('wt-dashboard-root')?.shadowRoot;
      if (!R) return { error: 'dashboard did not render' };
      if (${JSON.stringify(pageTab || '')}) { [...R.querySelectorAll('button')].find((b) => b.innerText.trim() === ${JSON.stringify(pageTab || '')})?.click(); await sleep(2500); }
      const kpi = () => [...R.querySelectorAll('.print-card')].find((c) => c.querySelector('h3')?.innerText.trim() === ${JSON.stringify(kpiTitle)})?.innerText.replace(/\\s+/g, ' ').match(/[A-Z]{3} [\\d.,]+[KMB]?|\\d[\\d.,]*%|\\b\\d[\\d,]*\\b(?= [A-Z]{3,}\\b)/)?.[0];
      const before = kpi();
      const s = [...R.querySelectorAll('select')].find((x) => x.options[0]?.text === ${JSON.stringify(slicerLabel)});
      if (!s) return { error: 'slicer not found' };
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, ${JSON.stringify(value)});
      s.dispatchEvent(new Event('change', { bubbles: true }));
      let after = before;
      for (let i = 0; i < 100; i++) { await sleep(250); after = kpi(); if (after !== before) break; }
      return { origin: self.origin, before, after };
    })()`;
    const res = await send('Runtime.evaluate', { expression: script, awaitPromise: true, returnByValue: true });
    ws.close();
    return res.result?.result?.value || { error: JSON.stringify(res.result).slice(0, 200) };
  } finally {
    chrome.kill();
    await sleep(500);
    try {
      fs.rmSync(profile, { recursive: true, force: true });
    } catch {
      // Chrome may still hold files briefly
    }
  }
}

/**
 * Opens an exported report via file:// and changes the chart type of the first chart card through its format panel.
 * Returns { changed, refused } (refused = the edit hit a "needs the live app" refusal), or null without Chrome.
 */
export async function checkOfflineFileEdit({ htmlPath, port = 9338 }) {
  const chromePath = CHROME_PATHS.find((p) => fs.existsSync(p));
  if (!chromePath) return null;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-chrome-'));
  const chrome = spawn(chromePath, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--window-size=1440,900', 'about:blank'], { stdio: 'ignore' });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    let target;
    for (let i = 0; i < 75 && !target; i++) {
      await sleep(200);
      try {
        target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page');
      } catch {
        // not up yet
      }
    }
    if (!target) return { error: 'Chrome did not start' };
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((r) => (ws.onopen = r));
    let id = 0;
    const pending = new Map();
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) {
        pending.get(m.id)(m);
        pending.delete(m.id);
      }
    };
    const send = (method, params = {}) =>
      new Promise((r) => {
        const i = ++id;
        pending.set(i, r);
        ws.send(JSON.stringify({ id: i, method, params }));
      });
    await send('Page.navigate', { url: 'file:///' + htmlPath.replace(/\\/g, '/').replace(/^\/+/, '').replace(/ /g, '%20') });
    await sleep(6000);
    const res = await send('Runtime.evaluate', {
      awaitPromise: true,
      returnByValue: true,
      expression: `(async () => {
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        let refused = false;
        const w = console.warn; console.warn = (...a) => { if (/needs the live/.test(a.join(' '))) refused = true; w(...a); };
        const R = document.getElementById('wt-dashboard-root')?.shadowRoot;
        if (!R) return { error: 'dashboard did not render' };
        const sig = (c) => { const cv = c?.querySelector('canvas'); if (!cv) return 'none'; const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data; let h = 0; for (let i = 0; i < d.length; i += 97) h = (h * 31 + d[i]) >>> 0; return h; };
        const card = [...R.querySelectorAll('.print-card')].find((c) => c.querySelector('canvas') && c.querySelector('[title="Format Visual (Power BI Style)"]'));
        if (!card) return { error: 'no chart card' };
        const title = card.querySelector('h3').innerText.trim();
        const before = sig(card);
        card.querySelector('[title="Format Visual (Power BI Style)"]').click(); await sleep(800);
        const sel = [...card.querySelectorAll('select')].find((s) => [...s.options].some((o) => o.value === 'line'));
        const next = sel.value === 'line' ? 'bar' : 'line';
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, next);
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        await sleep(2000);
        const after = sig([...R.querySelectorAll('.print-card')].find((c) => c.querySelector('h3')?.innerText.trim() === title));
        return { title, changed: before !== after, refused };
      })()`
    });
    ws.close();
    return res.result?.result?.value || { error: JSON.stringify(res).slice(0, 200) };
  } finally {
    chrome.kill();
    await sleep(500);
    try {
      fs.rmSync(profile, { recursive: true, force: true });
    } catch {
      // Chrome may still hold files briefly
    }
  }
}
