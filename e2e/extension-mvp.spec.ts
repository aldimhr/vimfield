import { test, expect, chromium, type BrowserContext, type Frame, type Page, type Worker } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Phase 2 MVP: the real unpacked extension in Chromium against the editor lab.
 * Covers T1 fields, native insert mode, React MAIN-world helper, overlay,
 * settings/exclusions, shadow DOM, iframes, and the popup.
 */

const extensionPath = path.resolve(process.cwd(), '.output/chrome-mv3');
const chromePath =
  process.env.CHROME_PATH ?? (fs.existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined);
const LAB_URL = 'http://localhost:4173/';

interface TestSettings {
  enabled: boolean;
  startMode: 'normal' | 'insert';
  allowedSites: string[];
}

const DEFAULT_TEST_SETTINGS: TestSettings = {
  enabled: true,
  startMode: 'normal',
  allowedSites: ['localhost'],
};

interface OverlaySnapshot {
  display: string;
  badge: string;
  badgeDisplay: string;
  badgeMode: string | null;
  cursorDisplay: string;
  cursor: { left: number; top: number; width: number; height: number } | null;
  bar: string;
  barDisplay: string;
  barKind: string | null;
}

test.describe.configure({ mode: 'serial' });
test.setTimeout(60_000);

let context: BrowserContext;
let userDataDir: string;
let serviceWorker: Worker;
let extensionId: string;

test.beforeAll(async () => {
  userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vib-e2e-'));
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

async function overlayOf(target: Page | Frame): Promise<OverlaySnapshot> {
  return target.evaluate(() => {
    const host = document.querySelector('[data-vib-overlay]') as HTMLElement | null;
    const shadow = host?.shadowRoot;
    const badge = shadow?.querySelector('.badge') as HTMLElement | undefined;
    const cursor = shadow?.querySelector('.cursor') as HTMLElement | undefined;
    const bar = shadow?.querySelector('.bar') as HTMLElement | undefined;
    const cursorDisplay = cursor?.style.display ?? 'none';
    const barDisplay = bar?.style.display ?? 'none';
    return {
      display: host?.style.display ?? 'missing',
      badge: badge?.textContent ?? '',
      badgeDisplay: badge?.style.display ?? 'none',
      badgeMode: badge?.dataset.mode ?? null,
      cursorDisplay,
      cursor:
        cursorDisplay !== 'none' && cursor
          ? {
              left: Number.parseFloat(cursor.style.left),
              top: Number.parseFloat(cursor.style.top),
              width: Number.parseFloat(cursor.style.width),
              height: Number.parseFloat(cursor.style.height),
            }
          : null,
      bar: barDisplay !== 'none' ? (bar?.textContent ?? '') : '',
      barDisplay,
      barKind: bar?.dataset.kind ?? null,
    };
  });
}

async function expectActiveBadge(target: Page | Frame, badge: string): Promise<OverlaySnapshot> {
  await expect
    .poll(async () => {
      const overlay = await overlayOf(target);
      return `${overlay.display}:${overlay.badge}`;
    })
    .toBe(`block:${badge}`);
  return overlayOf(target);
}

async function focusField(page: Page, selector: string): Promise<void> {
  await page.locator(selector).click();
  await expectActiveBadge(page, 'NORMAL');
}

// ---------------------------------------------------------------------------
// Basic T1 editing
// ---------------------------------------------------------------------------

test('normal-mode editing, insert mode, undo and redo on a text input', async () => {
  await setSettings();
  const page = await openLab();
  const input = page.locator('[data-surface="input-text"]');

  await focusField(page, '[data-surface="input-text"]');
  const overlay = await overlayOf(page);
  expect(overlay.cursorDisplay).toBe('block');
  expect(overlay.badgeMode).toBe('normal');
  const fieldBox = (await input.boundingBox())!;
  expect(overlay.cursor!.left).toBeGreaterThanOrEqual(fieldBox.x);
  expect(overlay.cursor!.left).toBeLessThan(fieldBox.x + fieldBox.width);
  expect(overlay.cursor!.top).toBeGreaterThanOrEqual(fieldBox.y);
  expect(overlay.cursor!.top).toBeLessThan(fieldBox.y + fieldBox.height);

  await page.keyboard.press('0');
  const cursorAtStart = (await overlayOf(page)).cursor!;
  await page.keyboard.press('l');
  await page.keyboard.press('l');
  const cursorAfterLl = (await overlayOf(page)).cursor!;
  expect(cursorAfterLl.left).toBeGreaterThan(cursorAtStart.left);

  await page.keyboard.press('0');
  await page.keyboard.press('d');
  await page.keyboard.press('w');
  await expect(input).toHaveValue('world');
  expect((await overlayOf(page)).badge).toBe('NORMAL');

  await page.keyboard.press('u');
  await expect(input).toHaveValue('hello world');

  // native insert mode
  await page.keyboard.press('0');
  await page.keyboard.press('i');
  let insertOverlay = await overlayOf(page);
  expect(insertOverlay.badge).toBe('INSERT');
  expect(insertOverlay.cursorDisplay).toBe('none');
  await page.keyboard.type('HI ');
  insertOverlay = await overlayOf(page);
  expect(insertOverlay.badge).toBe('INSERT');
  await page.keyboard.press('Escape');
  await expect(input).toHaveValue('HI hello world');
  const normalOverlay = await expectActiveBadge(page, 'NORMAL');
  expect(normalOverlay.cursorDisplay).toBe('block');

  // redo with Ctrl-R (must be intercepted, not reload the page)
  await page.keyboard.press('0');
  await page.keyboard.press('x');
  await expect(input).toHaveValue('I hello world');
  await page.keyboard.press('u');
  await expect(input).toHaveValue('HI hello world');
  await page.keyboard.press('Control+r');
  await expect(input).toHaveValue('I hello world');
  expect(page.url()).toBe(LAB_URL);
  await expect(page.locator('[data-surface="input-text"]')).toHaveValue('I hello world');
});

test('password fields are supported and number fields are ignored', async () => {
  await setSettings();
  const page = await openLab();

  await focusField(page, '[data-surface="input-password"]');
  await page.keyboard.press('0');
  await page.keyboard.press('x');
  await expect(page.locator('[data-surface="input-password"]')).toHaveValue('ecret pass');

  await page.locator('[data-surface="input-number"]').click();
  await page.waitForTimeout(120);
  const overlay = await overlayOf(page);
  expect(overlay.display === 'none' || overlay.display === 'missing').toBe(true);
});

// ---------------------------------------------------------------------------
// Pending commands, command line, notes
// ---------------------------------------------------------------------------

test('pending commands and Escape layering', async () => {
  await setSettings();
  const page = await openLab();
  const input = page.locator('[data-surface="input-text"]');
  await focusField(page, '[data-surface="input-text"]');

  await page.keyboard.press('0');
  await page.keyboard.press('d');
  let overlay = await overlayOf(page);
  expect(overlay.bar).toBe('d');
  expect(overlay.barKind).toBe('pending');

  await page.keyboard.press('Escape');
  overlay = await overlayOf(page);
  expect(overlay.bar).toBe('');
  expect(overlay.barDisplay).toBe('none');
  await expect(input).toHaveValue('hello world');

  await page.keyboard.press('x');
  await expect(input).toHaveValue('ello world');
});

test('command line shows typed input and :w note clears on next key', async () => {
  await setSettings();
  const page = await openLab();
  const input = page.locator('[data-surface="input-text"]');
  await focusField(page, '[data-surface="input-text"]');
  await page.keyboard.press('0');

  await page.keyboard.press(':');
  let overlay = await overlayOf(page);
  expect(overlay.bar).toBe(':');
  expect(overlay.barKind).toBe('cmdline');

  await page.keyboard.type('w');
  overlay = await overlayOf(page);
  expect(overlay.bar).toBe(':w');

  await page.keyboard.press('Enter');
  overlay = await overlayOf(page);
  expect(overlay.bar).toBe('written');
  expect(overlay.barKind).toBe('note');
  await expect(input).toHaveValue('hello world');

  await page.keyboard.press('l');
  overlay = await overlayOf(page);
  expect(overlay.bar).toBe('');
});

test(':q releases the field until it is refocused', async () => {
  await setSettings();
  const page = await openLab();
  const input = page.locator('[data-surface="input-text"]');
  await focusField(page, '[data-surface="input-text"]');
  await page.keyboard.press('0');

  await page.keyboard.type(':q');
  await page.keyboard.press('Enter');
  let overlay = await overlayOf(page);
  expect(overlay.display).toBe('none');

  // native typing resumes at the caret left at offset 0
  await page.keyboard.type('x');
  await expect(input).toHaveValue('xhello world');

  // blur and refocus re-enables Vim
  await page.locator('[data-surface="input-password"]').click();
  await expectActiveBadge(page, 'NORMAL');
  await page.locator('[data-surface="input-text"]').click();
  await expectActiveBadge(page, 'NORMAL');
  await page.keyboard.press('0');
  await page.keyboard.press('x');
  await expect(input).toHaveValue('hello world');
});

// ---------------------------------------------------------------------------
// Textarea, visual mode, registers
// ---------------------------------------------------------------------------

test('textarea: line motions, dd/p, block cursor moves vertically, visual selection', async () => {
  await setSettings();
  const page = await openLab();
  const textarea = page.locator('[data-surface="textarea-plain"]');
  await focusField(page, '[data-surface="textarea-plain"]');

  await page.keyboard.type('gg');
  const topAtStart = (await overlayOf(page)).cursor!.top;
  await page.keyboard.press('j');
  const topAfterJ = (await overlayOf(page)).cursor!.top;
  expect(topAfterJ).toBeGreaterThan(topAtStart);

  await page.keyboard.press('d');
  await page.keyboard.press('d');
  await expect(textarea).toHaveValue('first line\nthird line');

  await page.keyboard.press('p');
  await expect(textarea).toHaveValue('first line\nthird line\nsecond line');
  await page.keyboard.press('u');
  await page.keyboard.press('u');
  await expect(textarea).toHaveValue('first line\nsecond line\nthird line');

  // visual mode selects text in the real DOM
  await page.keyboard.type('gg');
  await page.keyboard.press('v');
  await page.keyboard.press('e');
  await expectActiveBadge(page, 'VISUAL');
  const selection = await textarea.evaluate((el) => {
    const input = el as HTMLTextAreaElement;
    return [input.selectionStart, input.selectionEnd];
  });
  expect(selection).toEqual([0, 5]);
  await page.keyboard.press('y');
  await expectActiveBadge(page, 'NORMAL');
  await expect(textarea).toHaveValue('first line\nsecond line\nthird line');

  // visual delete
  await page.keyboard.press('v');
  await page.keyboard.press('e');
  await page.keyboard.press('d');
  await expect(textarea).toHaveValue(' line\nsecond line\nthird line');
  await page.keyboard.press('u');
  await expect(textarea).toHaveValue('first line\nsecond line\nthird line');
});

test('register persists across fields', async () => {
  await setSettings();
  const page = await openLab();
  const input = page.locator('[data-surface="input-text"]');
  const textarea = page.locator('[data-surface="textarea-plain"]');

  await focusField(page, '[data-surface="input-text"]');
  await page.keyboard.press('0');
  await page.keyboard.type('yw'); // yank "hello "

  await focusField(page, '[data-surface="textarea-plain"]');
  await page.keyboard.type('gg');
  await page.keyboard.press('P');
  await expect(textarea).toHaveValue('hello first line\nsecond line\nthird line');
  await expect(input).toHaveValue('hello world');
});

test('external caret movement resyncs the normal cursor', async () => {
  await setSettings();
  const page = await openLab();
  const textarea = page.locator('[data-surface="textarea-plain"]');
  await focusField(page, '[data-surface="textarea-plain"]');
  await page.keyboard.type('gg');

  await textarea.evaluate((el) => {
    const input = el as HTMLTextAreaElement;
    input.setSelectionRange(11, 11); // start of "second line"
    document.dispatchEvent(new Event('selectionchange'));
  });
  await page.waitForTimeout(80);
  await page.keyboard.press('x');
  await expect(textarea).toHaveValue('first line\necond line\nthird line');
});

// ---------------------------------------------------------------------------
// React controlled input via MAIN world
// ---------------------------------------------------------------------------

test('React controlled input stays in sync for change, delete and undo', async () => {
  await setSettings();
  const page = await openLab();
  const react = page.locator('[data-surface="input-react"]');
  const state = page.locator('[data-testid="react-state"]');

  await focusField(page, '[data-surface="input-react"]');
  await page.keyboard.press('0');
  await page.keyboard.type('cw');
  await page.keyboard.type('HI');
  await page.keyboard.press('Escape');
  await expect(react).toHaveValue('HI text');
  await expect(state).toHaveText('HI text');

  await page.keyboard.press('0');
  await page.keyboard.press('d');
  await page.keyboard.press('w');
  await expect(react).toHaveValue('text');
  await expect(state).toHaveText('text');

  await page.keyboard.press('u');
  await expect(react).toHaveValue('HI text');
  await expect(state).toHaveText('HI text');

  await page.keyboard.press('A');
  await page.keyboard.type('!');
  await page.keyboard.press('Escape');
  await expect(react).toHaveValue('HI text!');
  await expect(state).toHaveText('HI text!');
});

// ---------------------------------------------------------------------------
// Settings, exclusions, start mode
// ---------------------------------------------------------------------------

test('site not in whitelist disables interception completely', async () => {
  await setSettings({ allowedSites: [] });
  const page = await openLab();
  const input = page.locator('[data-surface="input-text"]');
  await input.click();
  await page.waitForTimeout(150);
  const overlay = await overlayOf(page);
  expect(overlay.display === 'none' || overlay.display === 'missing').toBe(true);

  await page.keyboard.type('Z');
  const value = await input.inputValue();
  expect(value.length).toBe('hello world'.length + 1);
  expect(value).toContain('Z');

  // Whitelisting the site live activates the field without a reload.
  await setSettings({ allowedSites: ['localhost'] });
  await input.click();
  await expectActiveBadge(page, 'NORMAL');
});

test('turning the extension off live hides the overlay and lets keys through', async () => {
  await setSettings();
  const page = await openLab();
  const input = page.locator('[data-surface="input-text"]');
  await focusField(page, '[data-surface="input-text"]');
  await page.keyboard.press('0');

  await setSettings({ enabled: false });
  await expect.poll(async () => (await overlayOf(page)).display).toBe('none');
  await page.keyboard.type('Q');
  await expect(input).toHaveValue('Qhello world');
});

test('start mode "insert" types natively, Escape enters normal on the last char', async () => {
  await setSettings({ startMode: 'insert' });
  const page = await openLab();
  const input = page.locator('[data-surface="input-text"]');
  await input.click();
  await expectActiveBadge(page, 'INSERT');
  const before = await input.inputValue();
  const overlay = await overlayOf(page);
  expect(overlay.cursorDisplay).toBe('none');

  await page.keyboard.type('Q');
  const typed = await input.inputValue();
  expect(typed.length).toBe(before.length + 1);
  expect(typed).toContain('Q');

  await page.keyboard.press('Escape');
  const normal = await expectActiveBadge(page, 'NORMAL');
  expect(normal.cursorDisplay).toBe('block');
  await page.keyboard.press('x');
  await expect(input).toHaveValue(before);
});

// ---------------------------------------------------------------------------
// Shadow DOM and iframes
// ---------------------------------------------------------------------------

test('input inside an open shadow root is supported', async () => {
  await setSettings();
  const page = await openLab();
  const host = page.locator('[data-testid="shadow-host"]');
  await host.click();
  await expectActiveBadge(page, 'NORMAL');
  await page.keyboard.press('0');
  await page.keyboard.press('x');
  const value = await page.evaluate(() => {
    const shadowHost = document.querySelector('[data-testid="shadow-host"]') as HTMLElement;
    return shadowHost.shadowRoot!.querySelector('input')!.value;
  });
  expect(value).toBe('hadow text');
});

test('input inside an iframe gets its own overlay in that frame', async () => {
  await setSettings();
  const page = await openLab();
  const frameLocator = page.frameLocator('[data-testid="lab-iframe"]');
  await frameLocator.locator('[data-surface="iframe-input"]').click();

  const frame = page.frames().find((candidate) => candidate.url().includes('/iframe.html'));
  expect(frame).toBeTruthy();
  await expectActiveBadge(frame!, 'NORMAL');

  await page.keyboard.press('0');
  await page.keyboard.press('x');
  await expect(frameLocator.locator('[data-surface="iframe-input"]')).toHaveValue('rame text');

  const topOverlay = await overlayOf(page);
  expect(['none', 'missing']).toContain(topOverlay.display);
});

// ---------------------------------------------------------------------------
// Popup
// ---------------------------------------------------------------------------

test('popup edits persist to storage', async () => {
  await setSettings();
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(popup.locator('h1')).toHaveText('vi-binding-ext');
  await expect(popup.locator('#enabled')).toBeChecked();
  await expect(popup.locator('#start-mode')).toHaveValue('normal');

  await popup.locator('#enabled').uncheck();
  await expect.poll(async () => (await getStoredSettings()).enabled).toBe(false);
  await expect(popup.locator('#start-mode')).toBeDisabled();

  await popup.locator('#enabled').check();
  await expect.poll(async () => (await getStoredSettings()).enabled).toBe(true);

  await popup.locator('#start-mode').selectOption('insert');
  await expect.poll(async () => (await getStoredSettings()).startMode).toBe('insert');

  await popup.locator('#add-input').fill('example.com');
  await popup.locator('#add-form button[type="submit"]').click();
  await expect.poll(async () => (await getStoredSettings()).allowedSites).toEqual([
    'localhost',
    'example.com',
  ]);
  await expect(popup.locator('#allowed-list li span')).toHaveText(['localhost', 'example.com']);

  await popup.locator('#allowed-list .remove').last().click();
  await expect.poll(async () => (await getStoredSettings()).allowedSites).toEqual(['localhost']);
  await popup.locator('#allowed-list .remove').click();
  await expect.poll(async () => (await getStoredSettings()).allowedSites).toEqual([]);
  await expect(popup.locator('#allowed-list')).toContainText('No allowed sites');
});
