#!/usr/bin/env node
/**
 * Generates Chrome Web Store screenshots (1280x800 PNG) into store/screenshots/.
 *
 * Builds the lab if needed, serves lab/dist from a local static server, loads
 * the unpacked extension in Chromium and captures the lab overlay, scratch
 * buffer and the options/help page with the key reference.
 *
 * Usage: pnpm build && pnpm store:screenshots
 */
import { chromium } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const root = process.cwd();
const extensionPath = path.resolve(root, '.output/chrome-mv3');
if (!fs.existsSync(path.join(extensionPath, 'manifest.json'))) {
  console.error('Extension build not found. Run `pnpm build` first.');
  process.exit(1);
}
const labDist = path.resolve(root, 'lab/dist');
if (!fs.existsSync(path.join(labDist, 'index.html'))) {
  console.log('Building lab…');
  execFileSync('pnpm', ['lab:build'], { stdio: 'inherit' });
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

const server = http.createServer((request, response) => {
  const requestPath = decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname);
  const relative = requestPath === '/' ? 'index.html' : requestPath.replace(/^\/+/, '');
  const filePath = path.resolve(labDist, relative);
  if (!filePath.startsWith(labDist)) {
    response.writeHead(403);
    response.end('forbidden');
    return;
  }
  fs.readFile(filePath, (error, data) => {
    if (error) {
      response.writeHead(404);
      response.end('not found');
      return;
    }
    response.writeHead(200, {
      'content-type': MIME[path.extname(filePath)] ?? 'application/octet-stream',
    });
    response.end(data);
  });
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const labUrl = `http://127.0.0.1:${port}/`;

const outDir = path.resolve(root, 'store/screenshots');
fs.mkdirSync(outDir, { recursive: true });

const chromePath =
  process.env.CHROME_PATH ?? (fs.existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined);
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vib-shots-'));
const context = await chromium.launchPersistentContext(userDataDir, {
  executablePath: chromePath,
  headless: true,
  args: [
    `--disable-extensions-except=${extensionPath}`,
    `--load-extension=${extensionPath}`,
  ],
  viewport: { width: 1280, height: 800 },
  deviceScaleFactor: 1,
});
let worker = context.serviceWorkers()[0];
if (!worker) worker = await context.waitForEvent('serviceworker', { timeout: 15_000 });
const extensionId = new URL(worker.url()).host;
await worker.evaluate(async () => {
  await chrome.storage.sync.set({
    settings: {
      enabled: true,
      startMode: 'normal',
      allowedSites: ['127.0.0.1', 'localhost'],
      clipboardSync: false,
      textWidth: 80,
      expandTab: true,
      tabWidth: 2,
      autoIndent: true,
      autoCloseBrackets: true,
    },
  });
});

async function badgeIs(page, expected) {
  const start = Date.now();
  while (Date.now() - start < 5000) {
    const badge = await page.evaluate(() => {
      const host = document.querySelector('[data-vib-overlay]');
      const shadow = host?.shadowRoot;
      const badgeEl = shadow?.querySelector('.badge');
      return badgeEl && badgeEl.style.display !== 'none' ? badgeEl.textContent : '';
    });
    if (badge === expected) return;
    await page.waitForTimeout(50);
  }
  throw new Error(`Overlay badge did not become ${expected}`);
}

async function openLab() {
  const page = await context.newPage();
  await page.goto(labUrl, { waitUntil: 'load' });
  await page.waitForFunction(
    () => {
      const lab = window.__lab;
      return Boolean(lab && lab.ready && Object.keys(lab.models).length >= 5);
    },
    null,
    { timeout: 15_000 },
  );
  return page;
}

// ---------------------------------------------------------------------------
// 01 — Normal mode on a real field (default lab view)
// ---------------------------------------------------------------------------
{
  const page = await openLab();
  const input = page.locator('[data-surface="input-text"]');
  await input.click();
  await badgeIs(page, 'NORMAL');
  await page.keyboard.type('0cw');
  await page.keyboard.type('Vim');
  await page.keyboard.press('Escape');
  await badgeIs(page, 'NORMAL');
  await page.waitForTimeout(200);
  await page.screenshot({ path: path.join(outDir, '01-normal-mode.png') });
  await page.close();
}

// ---------------------------------------------------------------------------
// 02 — ProseMirror rich editor with block cursor (scroll surface into view)
// ---------------------------------------------------------------------------
{
  const page = await openLab();
  const pm = page.locator('[data-surface="pm"] .ProseMirror');
  await pm.scrollIntoViewIfNeeded();
  await page.waitForTimeout(200);
  await pm.click();
  await badgeIs(page, 'NORMAL');
  await page.keyboard.type('gg');
  await page.keyboard.type('dw');
  await page.waitForTimeout(350);
  await page.locator('[data-surface="pm"]').evaluate((el) => {
    el.scrollIntoView({ block: 'center' });
  });
  await page.waitForTimeout(200);
  await page.screenshot({ path: path.join(outDir, '02-prosemirror.png') });
  await page.close();
}

// ---------------------------------------------------------------------------
// 03 — Scratch buffer (:e) overlay
// ---------------------------------------------------------------------------
{
  const page = await openLab();
  const area = page.locator('[data-surface="textarea-plain"]');
  await area.scrollIntoViewIfNeeded();
  await area.click();
  await badgeIs(page, 'NORMAL');
  await page.keyboard.type(':e');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => Boolean(document.querySelector('[data-vib-scratch]')));
  await page.waitForTimeout(250);
  await page.screenshot({ path: path.join(outDir, '03-scratch-buffer.png') });
  await page.close();
}

// ---------------------------------------------------------------------------
// 04 — Options page: settings + insert helpers
// ---------------------------------------------------------------------------
{
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/options.html`);
  await page.waitForSelector('#key-groups .key-group');
  await page.waitForTimeout(200);
  await page.screenshot({ path: path.join(outDir, '04-options-settings.png') });

  await page.evaluate(() => {
    const groups = document.querySelector('#key-groups');
    if (groups) groups.scrollIntoView({ block: 'start' });
    window.scrollBy(0, -70);
  });
  await page.waitForTimeout(200);
  await page.screenshot({ path: path.join(outDir, '05-options-key-reference.png') });
  await page.close();
}

await context.close();
server.close();
fs.rmSync(userDataDir, { recursive: true, force: true });

const files = fs.readdirSync(outDir).filter((name) => name.endsWith('.png')).sort();
for (const name of files) {
  console.log(`wrote store/screenshots/${name}`);
}
