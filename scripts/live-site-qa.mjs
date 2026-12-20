#!/usr/bin/env node
/**
 * Live-site smoke QA for vi-binding-ext.
 *
 * Opens public editor demos and search fields on the real web with the unpacked
 * extension and verifies adapter detection, Normal-mode edits/undo and (where
 * native typing is automatable) Insert-mode typing/undo. It never submits forms
 * or sends messages; pages are closed after each check.
 *
 * Usage: pnpm build && pnpm qa:live
 * Exit code is non-zero when any site check fails.
 */
import { chromium } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const extensionPath = path.resolve(process.cwd(), '.output/chrome-mv3');
if (!fs.existsSync(path.join(extensionPath, 'manifest.json'))) {
  console.error('Extension build not found. Run `pnpm build` first.');
  process.exit(1);
}
const chromePath =
  process.env.CHROME_PATH ?? (fs.existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined);

const MARKER = 'VIBQA';

const sites = [
  {
    name: 'ProseMirror basic example',
    url: 'https://prosemirror.net/examples/basic/',
    selector: '.ProseMirror',
    settle: 1500,
  },
  {
    name: 'Lexical playground',
    url: 'https://playground.lexical.dev/',
    selector: '.ContentEditable__root',
    settle: 2000,
  },
  {
    name: 'Slate rich-text example',
    url: 'https://www.slatejs.org/examples/richtext',
    selector: '[data-slate-editor]',
    settle: 2000,
  },
  {
    name: 'CodeMirror try',
    url: 'https://codemirror.net/try/',
    selector: '.cm-content',
    settle: 2000,
  },
  {
    name: 'Quill demo',
    url: 'https://quilljs.com/',
    settle: 2500,
    // The marketing page has a floating container intercepting pointer events
    // over the demo editors in headless Chromium; focus the visible editor.
    focus: async (page) => {
      await page.evaluate(() => {
        const editors = Array.from(document.querySelectorAll('.ql-editor'));
        const visible =
          editors.find((el) => {
            const rect = el.getBoundingClientRect();
            return rect.left >= 0 && rect.right <= window.innerWidth && rect.width > 100;
          }) ?? editors[0];
        visible?.focus();
      });
    },
    read: async (page) =>
      page.evaluate(() => {
        const editors = Array.from(document.querySelectorAll('.ql-editor'));
        const visible =
          editors.find((el) => {
            const rect = el.getBoundingClientRect();
            return rect.left >= 0 && rect.right <= window.innerWidth && rect.width > 100;
          }) ?? editors[0];
        return visible?.innerText ?? '';
      }),
  },
  {
    name: 'Monaco playground (Normal-mode edits)',
    url: 'https://microsoft.github.io/monaco-editor/',
    selector: '.monaco-editor',
    settle: 3000,
    mode: 'normal',
    read: async (page) =>
      page.evaluate(() => {
        const doms = Array.from(document.querySelectorAll('.monaco-editor'));
        const target =
          doms.find(
            (dom) =>
              !dom.classList.contains('gutter') &&
              !dom.className.includes('in-monaco-diff-editor'),
          ) ?? doms[0];
        const editors = window.monaco?.editor?.getEditors?.() ?? [];
        const editor = editors.find((candidate) => candidate.getDomNode() === target) ?? editors[0];
        return editor?.getValue() ?? '';
      }),
    note: 'Playwright cannot drive Monaco’s Chrome EditContext native Insert typing in headless; the lab Monaco test covers Insert via its textarea path.',
  },
  {
    name: 'Wikipedia search (type=search)',
    url: 'https://en.wikipedia.org/wiki/Main_Page',
    selector: 'input.mw-searchInput',
    settle: 1500,
    readActive: true,
    focus: async (page) => {
      await page.locator('input.mw-searchInput').first().click();
      await page.waitForTimeout(200);
    },
  },
  {
    name: 'DuckDuckGo search (textarea)',
    url: 'https://duckduckgo.com/',
    selector: 'textarea',
    settle: 2000,
    readActive: true,
  },
  {
    name: 'GitHub search (input)',
    url: 'https://github.com/',
    settle: 2000,
    setup: async (page) => {
      await page.locator('button[aria-label^="Search or jump"]').first().click();
      await page.waitForTimeout(500);
    },
    selector: 'input[aria-label="Search or jump to"]',
    readActive: true,
  },
];

const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vib-live-qa-'));
const context = await chromium.launchPersistentContext(userDataDir, {
  executablePath: chromePath,
  headless: true,
  args: [
    `--disable-extensions-except=${extensionPath}`,
    `--load-extension=${extensionPath}`,
  ],
  viewport: { width: 1280, height: 900 },
});
let worker = context.serviceWorkers()[0];
if (!worker) worker = await context.waitForEvent('serviceworker', { timeout: 15_000 });

const allowedSites = [...new Set(sites.map((site) => new URL(site.url).hostname))];
await worker.evaluate(async (whitelist) => {
  await chrome.storage.sync.set({
    settings: {
      enabled: true,
      startMode: 'normal',
      allowedSites: whitelist,
      clipboardSync: false,
      textWidth: 80,
      expandTab: false,
      tabWidth: 2,
      autoIndent: false,
      autoCloseBrackets: false,
    },
  });
}, allowedSites);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(check, timeout = 5000, interval = 100) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try {
      if (await check()) return true;
    } catch {
      // retry
    }
    await sleep(interval);
  }
  return false;
}

async function overlayOf(page) {
  return page.evaluate(() => {
    const host = document.querySelector('[data-vib-overlay]');
    const shadow = host?.shadowRoot;
    const badge = shadow?.querySelector('.badge');
    const toast = shadow?.querySelector('.toast');
    return {
      display: host?.style.display ?? 'missing',
      badge: badge && badge.style.display !== 'none' ? (badge.textContent ?? '') : '',
      toast: toast && toast.style.display !== 'none' ? (toast.textContent ?? '') : '',
    };
  });
}

async function diagnosticsFor(url) {
  const host = new URL(url).hostname;
  const tab = await worker.evaluate(async (hostname) => {
    const tabs = await chrome.tabs.query({});
    return tabs.find((candidate) => {
      try {
        return new URL(candidate.url ?? '').hostname === hostname;
      } catch {
        return false;
      }
    });
  }, host);
  if (!tab?.id) return null;
  try {
    return await worker.evaluate(
      (tabId) => chrome.tabs.sendMessage(tabId, { type: 'vib:diagnostics' }),
      tab.id,
    );
  } catch {
    return null;
  }
}

const results = [];

for (const site of sites) {
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message.split('\n')[0]));
  let result = { name: site.name, url: site.url, pass: false };
  try {
    await page.goto(site.url, { waitUntil: 'domcontentloaded', timeout: 35_000 });
    await page.waitForTimeout(site.settle ?? 2000);
    if (site.setup) await site.setup(page);

    if (site.focus) {
      await site.focus(page);
    } else {
      const target = page.locator(site.selector).first();
      await target.waitFor({ state: 'visible', timeout: 15_000 });
      try {
        await target.click({ timeout: 5000 });
      } catch {
        await target.evaluate((el) => {
          el.scrollIntoView({ block: 'center' });
          el.focus();
        });
      }
    }

    const normalShown = await waitFor(async () => {
      const overlay = await overlayOf(page);
      return overlay.display === 'block' && overlay.badge === 'NORMAL';
    }, 5000);
    const diag = await diagnosticsFor(page.url());
    const adapter = diag?.diagnostics?.adapter ?? null;
    const field = diag?.diagnostics?.field ?? null;
    const supported = diag?.diagnostics?.supported === true;

    const read = async () => {
      if (site.read) return site.read(page);
      if (site.readActive) {
        return page.evaluate(() => {
          const el = document.activeElement;
          if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) return el.value;
          return el?.innerText ?? '';
        });
      }
      return page.evaluate((selector) => {
        const el = document.querySelector(selector);
        if (!el) return '';
        if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) return el.value;
        return el.innerText ?? '';
      }, site.selector);
    };

    const before = await read();
    let inserted = null;
    let insertUndo = null;
    let normalEdit = null;
    let normalUndo = null;

    if (site.mode !== 'normal') {
      await page.keyboard.press('A');
      const insertShown = await waitFor(async () => (await overlayOf(page)).badge === 'INSERT');
      await page.keyboard.type(MARKER);
      await page.keyboard.press('Escape');
      const normalAgain = await waitFor(async () => (await overlayOf(page)).badge === 'NORMAL');
      const appeared = await waitFor(async () => (await read()).includes(MARKER), 4000);
      const afterInsert = await read();
      inserted = insertShown && normalAgain && appeared && afterInsert.includes(MARKER);

      // Normal-mode edit on top of the inserted marker, then undo it, then
      // undo the Insert session.
      await page.keyboard.press('0');
      await page.keyboard.press('x');
      const changed = await waitFor(async () => (await read()) !== afterInsert, 4000);
      normalEdit = changed && (await read()) !== afterInsert;
      await page.keyboard.press('u');
      const restored = await waitFor(async () => (await read()) === afterInsert, 4000);
      normalUndo = restored && (await read()) === afterInsert;

      await page.keyboard.press('u');
      const undone = await waitFor(async () => (await read()) === before, 4000);
      insertUndo = undone && (await read()) === before;
    } else {
      const baseline = await read();
      if (baseline.length > 2) {
        await page.keyboard.type('gg');
        await page.waitForTimeout(150);
        await page.keyboard.press('x');
        const changed = await waitFor(async () => (await read()) !== baseline, 4000);
        normalEdit = changed && (await read()) !== baseline;
        await page.keyboard.press('u');
        const restored = await waitFor(async () => (await read()) === baseline, 4000);
        normalUndo = restored && (await read()) === baseline;
      }
    }

    result = {
      ...result,
      normalShown,
      supported,
      adapter,
      field,
      mode: diag?.diagnostics?.mode ?? null,
      inserted,
      insertUndo,
      normalEdit,
      normalUndo,
      note: site.note ?? null,
      pass:
        normalShown &&
        supported &&
        (site.mode === 'normal'
          ? normalEdit === true && normalUndo === true
          : inserted === true &&
            insertUndo === true &&
            normalEdit === true &&
            normalUndo === true),
      pageErrors: errors.slice(0, 3),
    };
  } catch (error) {
    result = { ...result, error: error.message.split('\n')[0], pageErrors: errors.slice(0, 3) };
  }
  results.push(result);
  await page.close();
}

await context.close();
fs.rmSync(userDataDir, { recursive: true, force: true });

for (const result of results) {
  const status = result.pass ? 'PASS' : 'FAIL';
  const details = result.error
    ? `error=${result.error}`
    : `adapter=${result.adapter} field=${JSON.stringify(result.field)} insert=${result.inserted} normal=${result.normalEdit}/${result.normalUndo}`;
  console.log(`${status}  ${result.name} — ${details}`);
  if (result.note) console.log(`      note: ${result.note}`);
}
const failed = results.filter((result) => !result.pass).length;
console.log(`\n${results.length - failed}/${results.length} live-site checks passed.`);
process.exit(failed === 0 ? 0 : 1);
