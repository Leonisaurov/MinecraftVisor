#!/usr/bin/env node
// Arnés CDP mínimo (sin dependencias): lanza Chromium headless, navega,
// evalúa JS, recoge errores de consola y guarda una captura.
//
//   node tests/cdp_check.mjs --url http://127.0.0.1:8765/ \
//     --out /tmp/shot.png --wait 6000 \
//     --eval "__visor.setPose(0,120,0)" --wait2 3000

import { spawn } from 'node:child_process';
import fs from 'node:fs';

const argv = process.argv.slice(2);
const arg = (name, def = null) => {
  const i = argv.indexOf('--' + name);
  return i >= 0 ? argv[i + 1] : def;
};
const flags = new Set(argv.filter((a) => a.startsWith('--') && !a.includes('=')));
const url = arg('url', 'about:blank');
const out = arg('out', '/tmp/cdp-shot.png');
const wait = Number(arg('wait', '4000'));
const wait2 = Number(arg('wait2', '2000'));
const evalExpr = arg('eval', null);
const evalExpr2 = arg('eval2', null);
const width = Number(arg('width', '1280'));
const height = Number(arg('height', '800'));
const port = Number(arg('port', '9333'));
const chrome = process.env.CHROME || 'chromium-browser';

const extraArgs = (arg('chrome-args', '') || '').split(' ').filter(Boolean);
const glArgs = extraArgs.length
  ? extraArgs
  : ['--disable-gpu', '--enable-unsafe-swiftshader'];
const headed = flags.has('--headed');
const chromeArgs = [
  ...(headed ? [] : ['--headless=new']), '--no-sandbox', '--disable-dev-shm-usage', ...glArgs,
  '--window-position=-3000,-3000',
  `--remote-debugging-port=${port}`, `--window-size=${width},${height}`,
  '--hide-scrollbars', '--mute-audio', 'about:blank',
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const proc = spawn(chrome, chromeArgs, { stdio: ['ignore', 'ignore', 'ignore'] });
  const cleanup = () => { try { proc.kill('SIGKILL'); } catch { /* noop */ } };
  process.on('exit', cleanup);
  let target = null;
  for (let i = 0; i < 120 && !target; i++) {
    await sleep(250);
    try {
      const list = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json());
      target = list.find((t) => t.type === 'page');
    } catch { /* aún arrancando */ }
  }
  if (!target) throw new Error('Chromium no expuso un target CDP');

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  let nextId = 0;
  const pending = new Map();
  const consoleLines = [];
  const errors = [];
  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
      return;
    }
    if (msg.method === 'Runtime.consoleAPICalled') {
      const text = (msg.params.args || [])
        .map((a) => a.value ?? a.description ?? '').join(' ');
      consoleLines.push(`[${msg.params.type}] ${text}`);
      if (msg.params.type === 'error') errors.push(text);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params.exceptionDetails;
      errors.push(d.exception?.description || d.text);
    } else if (msg.method === 'Log.entryAdded') {
      const e = msg.params.entry;
      consoleLines.push(`[log:${e.level}] ${e.text}`);
      if (e.level === 'error') errors.push(e.text);
    }
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });

  const evaluate = async (expression) => {
    const res = await send('Runtime.evaluate', {
      expression, awaitPromise: true, returnByValue: true,
    });
    if (res.exceptionDetails) {
      const d = res.exceptionDetails;
      throw new Error(d.exception?.description || d.text);
    }
    return res.result?.value;
  };

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Log.enable');
  await send('Emulation.setDeviceMetricsOverride', {
    width, height, deviceScaleFactor: 1, mobile: false,
  });
  await send('Page.navigate', { url });
  await sleep(wait);

  const results = {};
  if (evalExpr) {
    results.eval = await evaluate(evalExpr);
    await sleep(wait2);
  }
  if (evalExpr2) {
    results.eval2 = await evaluate(evalExpr2);
    await sleep(wait2);
  }
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(out, Buffer.from(shot.data, 'base64'));

  console.log(JSON.stringify({
    url, out,
    eval: results.eval ?? null,
    eval2: results.eval2 ?? null,
    errors,
    console: consoleLines.slice(-40),
  }, null, 2));

  ws.close();
  cleanup();
  if (errors.length) process.exitCode = 3;
}

main().catch((err) => {
  console.error(String(err && err.stack || err));
  process.exitCode = 1;
});
