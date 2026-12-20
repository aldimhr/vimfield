import { test, expect, chromium, type BrowserContext, type Page, type Worker } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Phase 7: universal Vim scratch editor (shortcut + popup + copy/paste-back)
 * and unsupported-editor hints for Google Docs / Word Online / canvas pages.
 */

const extensionPath = path.resolve(process.cwd(), '.output/chrome-mv3');
const chromePath =
  process.env.CHROME_PATH ?? (fs.existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined);
const LAB_URL = 'http://localhost:4173/';

interface TestSettings {
  enabled: boolean;
  startMode: 'normal' | 'insert';
  allowedSites: string[];
  clipboardSync: boolean;
  textWidth: number;
  expandTab: boolean;
  tabWidth: number;
  autoIndent: boolean;
  autoCloseBrackets: boolean;
}

const DEFAULT_TEST_SETTINGS: TestSettings = {
  enabled: true,
  startMode: 'normal',
  allowedSites: ['localhost'],
  clipboardSync: false,
  textWidth: 80,
  expandTab: false,
  tabWidth: 2,
  autoIndent: false,
  autoCloseBrackets: false,
};

interface ScratchSnapshot {
  value: string;
  hint: string;
  status: string;
  focused: boolean;
}

test.describe.configure({ mode: 'serial' });
test.setTimeout(90_000);

let context: BrowserContext;
let userDataDir: string;
let serviceWorker: Worker;
let extensionId: string;

test.beforeAll(async () => {
  userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vib-p7-'));
  context = await chromium.launchPersistentContext(userDataDir, {
    executablePath: chromePath,
    headless: true,
    args: [
      `--disable-extensions-except=${extensionPath}`,
      `--load-extension=${extensionPath}`,
    ],
    viewport: { width: 1280, height: 900 },
  });
  let [worker] = context.serviceWorkers();
  if (!worker) worker = await context.waitForEvent('serviceworker', { timeout: 15_000 });
  serviceWorker = worker;
  extensionId = new URL(worker.url()).host;
  try {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: LAB_URL });
  } catch {
    // clipboard permissions are best-effort in headless
  }
});

test.afterAll(async () => {
  await context?.close();
  if (userDataDir) fs.rmSync(userDataDir, { recursive: true, force: true });
});

test.afterEach(async () => {
  for (const page of context.pages()) {
    await page.close().catch(() => undefined);
  }
});

async function setSettings(partial: Partial<TestSettings> = {}): Promise<void> {
  const settings: TestSettings = { ...DEFAULT_TEST_SETTINGS, ...partial };
  await serviceWorker.evaluate(async (value) => {
    await chrome.storage.sync.set({ settings: value });
  }, settings);
}

async function openLab(): Promise<Page> {
  const page = await context.newPage();
  await page.goto(LAB_URL, { waitUntil: 'load' });
  await page.waitForFunction(
    () => {
      const lab = (window as unknown as { __lab?: { ready: boolean; models: Record<string, unknown> } }).__lab;
      return Boolean(lab && lab.ready && Object.keys(lab.models).length >= 5);
    },
    null,
    { timeout: 15_000 },
  );
  return page;
}

async function overlayOf(page: Page): Promise<{ display: string; toast: string; badge: string }> {
  return page.evaluate(() => {
    const host = document.querySelector('[data-vib-overlay]') as HTMLElement | null;
    const shadow = host?.shadowRoot;
    const badge = shadow?.querySelector('.badge') as HTMLElement | undefined;
    const toast = shadow?.querySelector('.toast') as HTMLElement | undefined;
    return {
      display: host?.style.display ?? 'missing',
      badge: badge && badge.style.display !== 'none' ? (badge.textContent ?? '') : '',
      toast: toast && toast.style.display !== 'none' ? (toast.textContent ?? '') : '',
    };
  });
}

async function scratchOf(page: Page): Promise<ScratchSnapshot | null> {
  return page.evaluate(() => {
    const host = document.querySelector('[data-vib-scratch]') as HTMLElement | null;
    const shadow = host?.shadowRoot;
    if (!host || !shadow) return null;
    const textarea = shadow.querySelector('textarea') as HTMLTextAreaElement | null;
    return {
      value: textarea?.value ?? '',
      hint: shadow.querySelector('.hint')?.textContent ?? '',
      status: shadow.querySelector('.status')?.textContent ?? '',
      focused: shadow.activeElement === textarea,
    };
  });
}

async function openScratchViaServiceWorker(): Promise<{ ok?: boolean; reason?: string } | null> {
  const tab = await serviceWorker.evaluate(async () => {
    const tabs = await chrome.tabs.query({});
    return tabs.find((candidate) => (candidate.url ?? '').startsWith('http://localhost:4173'));
  });
  if (!tab?.id) return null;
  return serviceWorker.evaluate(
    (tabId) => chrome.tabs.sendMessage(tabId, { type: 'vib:open-scratch' }, { frameId: 0 }),
    tab.id,
  );
}

// ---------------------------------------------------------------------------

test('manifest exposes the open-scratch command and remains minimal on permissions', async () => {
  const info = await serviceWorker.evaluate(async () => ({
    commands: await chrome.commands.getAll(),
    manifest: chrome.runtime.getManifest(),
  }));
  const command = info.commands.find((entry) => entry.name === 'open-scratch');
  expect(command).toBeTruthy();
  expect(command?.shortcut).toBe('Alt+Shift+E');
  expect(info.manifest.permissions).toEqual(['storage', 'clipboardWrite']);
  expect(info.manifest.version).toBe('1.0.0');
});

test('canvas page shows the scratch hint; shortcut opens global scratch and :wq copies for paste-back', async () => {
  await setSettings();
  const page = await openLab();

  await page.locator('[data-surface="canvas-hostile"]').click();
  await expect
    .poll(async () => (await overlayOf(page)).toast)
    .toContain('Canvas-style editors are not supported in place');
  await expect
    .poll(async () => (await overlayOf(page)).toast)
    .toContain('Alt+Shift+E');
  expect((await overlayOf(page)).badge).toBe('');
  expect(await scratchOf(page)).toBeNull();

  await page.keyboard.press('Alt+Shift+E');
  await expect.poll(async () => (await scratchOf(page))?.hint).toContain(':w copy');
  const scratch = await scratchOf(page);
  expect(scratch?.focused).toBe(true);
  expect(scratch?.value).toBe('');

  await page.keyboard.press('i');
  await page.keyboard.type('scratch text');
  await page.keyboard.press('Escape');
  await page.keyboard.type(':wq');
  await page.keyboard.press('Enter');

  await expect.poll(async () => await scratchOf(page)).toBeNull();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('scratch text');
  await expect
    .poll(async () => (await overlayOf(page)).toast)
    .toContain('Copied — press Ctrl+V to paste into the document.');

  // The canvas helper/document was never modified by the scratch session.
  const untouched = await page.evaluate(() => {
    const host = document.querySelector('[data-surface="canvas-hostile"]') as HTMLElement;
    const helper = host.querySelector('.docs-texteventtarget') as HTMLElement;
    const selectable = host.querySelector('[data-surface="canvas-selectable"]') as HTMLElement;
    return { helperText: helper.textContent, selectableText: selectable.textContent };
  });
  expect(untouched).toEqual({
    helperText: '',
    selectableText: 'Selectable text for scratch prefill.',
  });
});

test('selection prefills global scratch; :w stays open with copy status; :q! discards', async () => {
  await setSettings();
  const page = await openLab();
  const selectedText = 'Selectable text for scratch prefill.';
  await page.evaluate(() => {
    const paragraph = document.querySelector('[data-surface="canvas-selectable"]') as HTMLElement;
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  });

  const response = await openScratchViaServiceWorker();
  expect(response?.ok).toBe(true);
  await expect.poll(async () => (await scratchOf(page))?.value).toBe(selectedText);

  await page.keyboard.type('A');
  await page.keyboard.type(' edited');
  await page.keyboard.press('Escape');
  await page.keyboard.type(':w');
  await page.keyboard.press('Enter');

  // :w copies and leaves the scratch open with an explicit status.
  await expect
    .poll(async () => (await scratchOf(page))?.status)
    .toContain('copied — press Ctrl+V');
  expect(await scratchOf(page)).not.toBeNull();
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe(`${selectedText} edited`);

  // :q! discards and closes; a later scratch is not prefilled from the old one.
  await page.keyboard.type(':q!');
  await page.keyboard.press('Enter');
  await expect.poll(async () => await scratchOf(page)).toBeNull();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`${selectedText} edited`);
});

test('global shortcut on a supported field keeps field-backed :e write-back behavior', async () => {
  await setSettings();
  const page = await openLab();
  await page.evaluate(async () => {
    await navigator.clipboard.writeText('clipboard-sentinel');
  });

  await page.locator('[data-surface="input-text"]').click();
  await expect
    .poll(async () => (await overlayOf(page)).badge)
    .toBe('NORMAL');
  await page.keyboard.press('Alt+Shift+E');

  await expect.poll(async () => (await scratchOf(page))?.hint).toContain(':w write');
  expect((await scratchOf(page))?.value).toBe('hello world');

  await page.keyboard.type('ggdw');
  await page.keyboard.type(':wq');
  await page.keyboard.press('Enter');

  await expect.poll(async () => await scratchOf(page)).toBeNull();
  await expect(page.locator('[data-surface="input-text"]')).toHaveValue('world');
  // Field-backed scratch wrote directly; it did not touch the OS clipboard.
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('clipboard-sentinel');
});

test('hints are suppressed on non-whitelisted sites; disabled blocks scratch too', async () => {
  await setSettings({ allowedSites: [] });
  const page = await openLab();
  await page.locator('[data-surface="canvas-hostile"]').click();
  await page.waitForTimeout(200);
  expect((await overlayOf(page)).toast).toBe('');

  // Explicit scratch still works on a non-whitelisted site (manual action).
  await page.keyboard.press('Alt+Shift+E');
  await expect.poll(async () => Boolean(await scratchOf(page))).toBe(true);
  await page.keyboard.type(':q!');
  await page.keyboard.press('Enter');
  await expect.poll(async () => await scratchOf(page)).toBeNull();

  // On a non-whitelisted site even a supported input uses clipboard scratch:
  // it must not write back into the page directly.
  await page.locator('[data-surface="input-text"]').click();
  await page.keyboard.press('Alt+Shift+E');
  await expect.poll(async () => (await scratchOf(page))?.hint).toContain(':w copy');
  await page.keyboard.type(':q!');
  await page.keyboard.press('Enter');
  await expect.poll(async () => await scratchOf(page)).toBeNull();
  await expect(page.locator('[data-surface="input-text"]')).toHaveValue('hello world');

  await setSettings({ enabled: false });
  await page.waitForTimeout(150);
  await page.locator('[data-surface="canvas-hostile"]').click();
  await page.keyboard.press('Alt+Shift+E');
  await page.waitForTimeout(250);
  expect(await scratchOf(page)).toBeNull();
  expect((await overlayOf(page)).toast).toBe('');
});

test('popup exposes Open Vim scratch, handles unavailable pages, and opens scratch on an active web tab', async () => {
  await setSettings();
  const lab = await openLab();

  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(popup.locator('#open-scratch')).toBeVisible();
  await expect(popup.locator('#open-scratch')).toBeDisabled();
  await expect(popup.locator('#scratch-status')).toContainText("isn't available on this page");

  // Make the lab tab the active tab, reload the popup (still in its own tab),
  // then press the popup button as a user would from the toolbar.
  const tabIds = await serviceWorker.evaluate(async () => {
    const tabs = await chrome.tabs.query({});
    return {
      lab: tabs.find((candidate) => (candidate.url ?? '').startsWith('http://localhost:4173'))?.id,
      popup: tabs.find((candidate) => (candidate.url ?? '').includes('popup.html'))?.id,
    };
  });
  expect(tabIds.lab).toBeTruthy();
  await serviceWorker.evaluate(
    async (id) => {
      await chrome.tabs.update(id, { active: true });
    },
    tabIds.lab,
  );
  await popup.reload();
  await expect(popup.locator('#open-scratch')).toBeEnabled();
  await popup.evaluate(() => {
    (document.getElementById('open-scratch') as HTMLButtonElement).click();
  });
  await expect.poll(async () => Boolean(await scratchOf(lab))).toBe(true);
  const opened = await scratchOf(lab);
  expect(opened?.hint).toContain(':w copy');
  await lab.keyboard.type(':q!');
  await lab.keyboard.press('Enter');
  await expect.poll(async () => await scratchOf(lab)).toBeNull();
});
