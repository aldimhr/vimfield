import { test, expect, chromium, type BrowserContext, type Page, type Worker } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Phase 5: options page, key reference, text-width & reflow in the field,
 * clipboard copy of yanks, diagnostics, :help and popup additions.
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
}

const DEFAULT_TEST_SETTINGS: TestSettings = {
  enabled: true,
  startMode: 'normal',
  allowedSites: ['localhost'],
  clipboardSync: false,
  textWidth: 80,
};

interface OverlaySnapshot {
  display: string;
  badge: string;
  toast: string;
}

test.describe.configure({ mode: 'serial' });
test.setTimeout(60_000);

let context: BrowserContext;
let userDataDir: string;
let serviceWorker: Worker;
let extensionId: string;

test.beforeAll(async () => {
  userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vib-p5-'));
  context = await chromium.launchPersistentContext(userDataDir, {
    executablePath: chromePath,
    headless: true,
    args: [
      `--disable-extensions-except=${extensionPath}`,
      `--load-extension=${extensionPath}`,
    ],
    viewport: { width: 1280, height: 1100 },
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

async function getStoredSettings(): Promise<TestSettings> {
  return serviceWorker.evaluate(async () => {
    const stored = await chrome.storage.sync.get('settings');
    return stored.settings as TestSettings;
  });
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

async function overlayOf(page: Page): Promise<OverlaySnapshot> {
  return page.evaluate(() => {
    const host = document.querySelector('[data-vib-overlay]') as HTMLElement | null;
    const shadow = host?.shadowRoot;
    const badge = shadow?.querySelector('.badge') as HTMLElement | undefined;
    const toast = shadow?.querySelector('.toast') as HTMLElement | undefined;
    return {
      display: host?.style.display ?? 'missing',
      badge: badge?.style.display === 'none' ? '' : (badge?.textContent ?? ''),
      toast: toast && toast.style.display !== 'none' ? (toast.textContent ?? '') : '',
    };
  });
}

async function expectBadge(page: Page, badge: string): Promise<void> {
  await expect
    .poll(async () => {
      const overlay = await overlayOf(page);
      return `${overlay.display}:${overlay.badge}`;
    })
    .toBe(`block:${badge}`);
}

async function focusField(page: Page, selector: string): Promise<void> {
  await page.locator(selector).click();
  await expectBadge(page, 'NORMAL');
}

async function requestDiagnostics(): Promise<{
  ok?: boolean;
  diagnostics?: {
    supported: boolean;
    adapter: string | null;
    field: string;
    mode: string | null;
    active: boolean;
    reason: string | null;
    capabilities: { supportsMultiline: boolean; richText: boolean } | null;
    url: string;
  };
}> {
  return serviceWorker.evaluate(async () => {
    const tabs = await chrome.tabs.query({});
    const tab = tabs.find((candidate) => (candidate.url ?? '').startsWith('http://localhost:4173'));
    if (!tab?.id) return { ok: false };
    return chrome.tabs.sendMessage(tab.id, { type: 'vib:diagnostics' });
  });
}

// ---------------------------------------------------------------------------

test('options page renders the key reference and persists the new settings', async () => {
  await setSettings();
  const options = await context.newPage();
  await options.goto(`chrome-extension://${extensionId}/options.html`);
  await expect(options.locator('h1')).toHaveText('vi-binding-ext');
  await expect(options.locator('#version')).toHaveText('1.0.0');

  // key reference
  await expect(options.locator('#key-groups')).toContainText('qip');
  await expect(options.locator('#key-groups')).toContainText('ciw');
  await expect(options.locator('#key-groups')).toContainText(':set tw=N');
  await expect(options.locator('#key-groups')).toContainText('gqq');
  await expect(options.locator('.notes')).toContainText('Chat & messaging composers');

  // controls reflect defaults
  await expect(options.locator('#enabled')).toBeChecked();
  await expect(options.locator('#clipboard-sync')).not.toBeChecked();
  await expect(options.locator('#text-width')).toHaveValue('80');

  await options.locator('#clipboard-sync').check();
  await expect.poll(async () => (await getStoredSettings()).clipboardSync).toBe(true);

  await options.locator('#text-width').fill('40');
  await options.locator('#text-width').evaluate((el) => (el as HTMLInputElement).blur());
  await expect.poll(async () => (await getStoredSettings()).textWidth).toBe(40);
  await expect(options.locator('#text-width')).toHaveValue('40');

  // sanitization clamps out-of-range widths
  await options.locator('#text-width').fill('2');
  await options.locator('#text-width').evaluate((el) => (el as HTMLInputElement).blur());
  await expect.poll(async () => (await getStoredSettings()).textWidth).toBe(10);
  await expect(options.locator('#text-width')).toHaveValue('10');

  // whitelist management
  await options.locator('#add-input').fill('example.com');
  await options.locator('#add-form button[type="submit"]').click();
  await expect.poll(async () => (await getStoredSettings()).allowedSites).toEqual([
    'localhost',
    'example.com',
  ]);
  await expect(options.locator('#allowed-list li span')).toHaveText(['localhost', 'example.com']);
  await options.locator('#allowed-list .remove').last().click();
  await expect.poll(async () => (await getStoredSettings()).allowedSites).toEqual(['localhost']);
  await options.locator('#allowed-list .remove').click();
  await expect.poll(async () => (await getStoredSettings()).allowedSites).toEqual([]);
  await expect(options.locator('#allowed-list')).toContainText('No allowed sites');
});

test('text width setting drives gq reflow; ~ toggles case; :set tw overrides per field', async () => {
  await setSettings({ textWidth: 20 });
  const page = await openLab();
  await page.evaluate(() => {
    const area = document.createElement('textarea');
    area.id = 'wrap-target';
    area.style.cssText = 'display:block; width: 420px; height: 140px; font: 14px monospace; margin: 12px;';
    area.value = 'the quick brown fox jumps over the lazy dog';
    document.body.appendChild(area);
  });

  await focusField(page, '#wrap-target');
  await page.keyboard.type('gqq');
  await expect(page.locator('#wrap-target')).toHaveValue('the quick brown fox\njumps over the lazy\ndog');
  await page.keyboard.press('u');
  await expect(page.locator('#wrap-target')).toHaveValue('the quick brown fox jumps over the lazy dog');

  await page.keyboard.type(':set tw=12');
  await page.keyboard.press('Enter');
  await page.keyboard.type('gqq');
  await expect(page.locator('#wrap-target')).toHaveValue(
    'the quick\nbrown fox\njumps over\nthe lazy dog',
  );
  await page.keyboard.press('u');
  await expect(page.locator('#wrap-target')).toHaveValue('the quick brown fox jumps over the lazy dog');

  // ~ in a regular input
  const input = page.locator('[data-surface="input-text"]');
  await focusField(page, '[data-surface="input-text"]');
  await page.keyboard.press('0');
  await page.keyboard.press('~');
  await expect(input).toHaveValue('Hello world');
  await page.keyboard.press('u');
  await expect(input).toHaveValue('hello world');
});

test('clipboard sync copies yanks to the OS clipboard only when enabled', async () => {
  await setSettings({ clipboardSync: false });
  const page = await openLab();
  await focusField(page, '[data-surface="input-text"]');
  await page.evaluate(async () => {
    await navigator.clipboard.writeText('sentinel');
  });
  await page.keyboard.press('0');
  await page.keyboard.type('yw');
  await page.waitForTimeout(120);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('sentinel');

  // enable and refocus so the new session picks up the setting
  await setSettings({ clipboardSync: true });
  await page.locator('[data-surface="input-password"]').click();
  await expectBadge(page, 'NORMAL');
  await focusField(page, '[data-surface="input-text"]');
  await page.keyboard.press('0');
  await page.keyboard.type('yw');
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe('hello ');
});

test('diagnostics report adapter, capabilities, mode and Tier 4 reasons', async () => {
  await setSettings();
  const page = await openLab();

  await focusField(page, '[data-surface="input-text"]');
  await expect
    .poll(async () => (await requestDiagnostics()).diagnostics?.supported)
    .toBe(true);
  let diag = await requestDiagnostics();
  expect(diag.ok).toBe(true);
  expect(diag.diagnostics?.supported).toBe(true);
  expect(diag.diagnostics?.adapter).toBe('input-textarea');
  expect(diag.diagnostics?.field).toBe('input[type=text]');
  expect(diag.diagnostics?.mode).toBe('normal');
  expect(diag.diagnostics?.active).toBe(true);
  expect(diag.diagnostics?.url).toContain('localhost:4173');
  expect(diag.diagnostics?.capabilities).toMatchObject({ supportsMultiline: false, richText: false });

  // typing in Insert updates the reported mode
  await page.keyboard.press('i');
  await expectBadge(page, 'INSERT');
  await page.waitForTimeout(30);
  diag = await requestDiagnostics();
  expect(diag.diagnostics?.mode).toBe('insert');
  await page.keyboard.press('Escape');

  // framework adapter
  await focusField(page, '[data-surface="pm"] .ProseMirror');
  diag = await requestDiagnostics();
  expect(diag.diagnostics?.adapter).toBe('prosemirror');
  expect(diag.diagnostics?.field).toContain('ProseMirror');

  // Tier 4 Draft.js
  await page.locator('[data-surface="draft"] [contenteditable="true"]').click();
  await expect.poll(async () => (await overlayOf(page)).toast).toContain('not supported in place');
  diag = await requestDiagnostics();
  expect(diag.diagnostics?.supported).toBe(false);
  expect(diag.diagnostics?.adapter).toBeNull();
  expect(diag.diagnostics?.reason).toContain('not supported in place');
});

test('popup has clipboard toggle and diagnostics; :help opens the options page', async () => {
  await setSettings();
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(popup.locator('#clipboard-sync')).not.toBeChecked();
  await popup.locator('#clipboard-sync').check();
  await expect.poll(async () => (await getStoredSettings()).clipboardSync).toBe(true);
  await expect(popup.locator('#open-options')).toBeVisible();
  await expect(popup.locator('#copy-diagnostics')).toBeVisible();

  // Diagnostics on an extension page fail gracefully.
  await popup.locator('#copy-diagnostics').click();
  await expect(popup.locator('#diag-status')).toContainText('No field diagnostics on this page');

  const page = await openLab();
  await focusField(page, '[data-surface="input-text"]');
  const optionsPromise = context.waitForEvent('page', { timeout: 8000 });
  await page.keyboard.type(':help');
  await page.keyboard.press('Enter');
  const optionsPage = await optionsPromise;
  await optionsPage.waitForLoadState('domcontentloaded');
  expect(optionsPage.url()).toContain('options.html');
  await expect(optionsPage.locator('#key-groups')).toContainText('ciw');
});
