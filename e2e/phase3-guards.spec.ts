import { test, expect, chromium, type BrowserContext, type Page, type Worker } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Phase 3: contenteditable adapter, scratch buffer (`:e`), focus-steal guard,
 * IME composition guard, and framework editors staying native until Phase 4.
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
  cursorDisplay: string;
  bar: string;
}

test.describe.configure({ mode: 'serial' });
test.setTimeout(60_000);

let context: BrowserContext;
let userDataDir: string;
let serviceWorker: Worker;

test.beforeAll(async () => {
  userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vib-p3-'));
  context = await chromium.launchPersistentContext(userDataDir, {
    executablePath: chromePath,
    headless: true,
    args: [
      `--disable-extensions-except=${extensionPath}`,
      `--load-extension=${extensionPath}`,
    ],
    viewport: { width: 1280, height: 1000 },
  });
  let [worker] = context.serviceWorkers();
  if (!worker) worker = await context.waitForEvent('serviceworker', { timeout: 15_000 });
  serviceWorker = worker;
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

async function overlayOf(page: Page): Promise<OverlaySnapshot> {
  return page.evaluate(() => {
    const host = document.querySelector('[data-vib-overlay]') as HTMLElement | null;
    const shadow = host?.shadowRoot;
    const badge = shadow?.querySelector('.badge') as HTMLElement | undefined;
    const cursor = shadow?.querySelector('.cursor') as HTMLElement | undefined;
    const bar = shadow?.querySelector('.bar') as HTMLElement | undefined;
    return {
      display: host?.style.display ?? 'missing',
      badge: badge?.textContent ?? '',
      cursorDisplay: cursor?.style.display ?? 'none',
      bar: bar && bar.style.display !== 'none' ? (bar.textContent ?? '') : '',
    };
  });
}

async function expectActiveBadge(page: Page, badge: string): Promise<OverlaySnapshot> {
  await expect
    .poll(async () => {
      const overlay = await overlayOf(page);
      return `${overlay.display}:${overlay.badge}`;
    })
    .toBe(`block:${badge}`);
  return overlayOf(page);
}

async function focusField(page: Page, selector: string): Promise<void> {
  await page.locator(selector).click();
  await expectActiveBadge(page, 'NORMAL');
}

async function textOf(page: Page, selector: string): Promise<string | null> {
  return page.evaluate((sel) => {
    const lab = (window as unknown as { __lab: { textOf: (s: string) => string | null } }).__lab;
    return lab.textOf(sel);
  }, selector);
}

async function scratchInfo(
  page: Page,
): Promise<{ value: string; badge: string; status: string; active: boolean } | null> {
  return page.evaluate(() => {
    const host = document.querySelector('[data-vib-scratch]') as HTMLElement | null;
    if (!host || !host.shadowRoot) return null;
    const shadow = host.shadowRoot;
    const textarea = shadow.querySelector('textarea') as HTMLTextAreaElement;
    return {
      value: textarea.value,
      badge: shadow.querySelector('.badge')?.textContent ?? '',
      status: shadow.querySelector('.status')?.textContent ?? '',
      active: shadow.activeElement === textarea,
    };
  });
}

// ---------------------------------------------------------------------------
// Tier 2: plain contenteditable
// ---------------------------------------------------------------------------

test('contenteditable: motions, edits, undo, line ops and visual selection', async () => {
  await setSettings();
  const page = await openLab();
  const CE = '[data-surface="ce-plain"]';
  const ce = page.locator(CE);

  await focusField(page, CE);
  const overlay = await overlayOf(page);
  expect(overlay.cursorDisplay).toBe('block');
  const fieldBox = (await ce.boundingBox())!;
  await page.keyboard.type('gg');
  await page.keyboard.press('x');
  expect(await textOf(page, CE)).toBe('irst paragraph\nsecond paragraph');
  expect(await ce.evaluate((el) => el.innerHTML)).toBe(
    '<p>irst paragraph</p><p>second paragraph</p>',
  );

  await page.keyboard.press('u');
  expect(await textOf(page, CE)).toBe('first paragraph\nsecond paragraph');

  // dd + p + undo across paragraph blocks
  await page.keyboard.type('gg');
  await page.keyboard.press('d');
  await page.keyboard.press('d');
  expect(await textOf(page, CE)).toBe('second paragraph');
  await page.keyboard.press('p');
  expect(await textOf(page, CE)).toBe('second paragraph\nfirst paragraph');
  await page.keyboard.press('u');
  expect(await textOf(page, CE)).toBe('second paragraph');
  await page.keyboard.press('u');
  expect(await textOf(page, CE)).toBe('first paragraph\nsecond paragraph');

  // cw keeps the space before "paragraph"
  await page.keyboard.type('gg');
  await page.keyboard.press('0');
  await page.keyboard.type('cw');
  await expectActiveBadge(page, 'INSERT');
  await page.keyboard.type('ONE');
  await page.keyboard.press('Escape');
  expect(await textOf(page, CE)).toBe('ONE paragraph\nsecond paragraph');
  await expectActiveBadge(page, 'NORMAL');
  await page.keyboard.press('u');
  expect(await textOf(page, CE)).toBe('first paragraph\nsecond paragraph');

  // visual char selection uses the real DOM selection
  await page.keyboard.type('gg');
  await page.keyboard.press('v');
  await page.keyboard.press('e');
  await expectActiveBadge(page, 'VISUAL');
  expect(await page.evaluate(() => String(window.getSelection()))).toBe('first');
  await page.keyboard.press('d');
  expect(await textOf(page, CE)).toBe(' paragraph\nsecond paragraph');
  await page.keyboard.press('u');
  expect(await textOf(page, CE)).toBe('first paragraph\nsecond paragraph');

  // block cursor sits inside the field
  await page.keyboard.type('gg');
  const cursor = await page.evaluate(() => {
    const shadow = document.querySelector('[data-vib-overlay]')?.shadowRoot;
    const el = shadow?.querySelector('.cursor') as HTMLElement | null;
    return el ? { left: parseFloat(el.style.left), top: parseFloat(el.style.top) } : null;
  });
  expect(cursor).not.toBeNull();
  expect(cursor!.left).toBeGreaterThanOrEqual(fieldBox.x);
  expect(cursor!.left).toBeLessThan(fieldBox.x + fieldBox.width);
  expect(cursor!.top).toBeGreaterThanOrEqual(fieldBox.y - 2);
  expect(cursor!.top).toBeLessThan(fieldBox.y + fieldBox.height);
});

test('contenteditable plaintext-only: line motions and opening a new line', async () => {
  await setSettings();
  const page = await openLab();
  const CE = '[data-surface="ce-plaintext"]';

  await focusField(page, CE);
  await page.keyboard.type('gg');
  await page.keyboard.press('j');
  await page.keyboard.press('x');
  expect(await textOf(page, CE)).toBe('first paragraph\necond paragraph');
  await page.keyboard.press('u');
  expect(await textOf(page, CE)).toBe('first paragraph\nsecond paragraph');

  // o opens a line below and enters insert; typing fills it
  await page.keyboard.type('gg');
  await page.keyboard.type('o');
  await expectActiveBadge(page, 'INSERT');
  await page.keyboard.type('NEW');
  await page.keyboard.press('Escape');
  expect(await textOf(page, CE)).toBe('first paragraph\nNEW\nsecond paragraph');
  await expectActiveBadge(page, 'NORMAL');
});

// ---------------------------------------------------------------------------
// Scratch buffer (`:e`)
// ---------------------------------------------------------------------------

test('scratch buffer: :w writes back while open, :q! discards later edits, :wq writes and closes', async () => {
  await setSettings();
  const page = await openLab();
  const textarea = page.locator('[data-surface="textarea-plain"]');
  await focusField(page, '[data-surface="textarea-plain"]');

  await page.keyboard.type(':e');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await scratchInfo(page)) !== null).toBe(true);
  let scratch = (await scratchInfo(page))!;
  expect(scratch.value).toBe('first line\nsecond line\nthird line');
  expect(scratch.badge).toBe('NORMAL');
  expect(scratch.active).toBe(true);
  expect((await overlayOf(page)).display).toBe('none');

  // dd in scratch
  await page.keyboard.type('gg');
  await page.keyboard.press('d');
  await page.keyboard.press('d');
  scratch = (await scratchInfo(page))!;
  expect(scratch.value).toBe('second line\nthird line');

  // :w writes back but keeps the scratch open
  await page.keyboard.type(':w');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await scratchInfo(page))?.status).toBe('written');
  expect(await textarea.inputValue()).toBe('second line\nthird line');
  expect(await scratchInfo(page)).not.toBeNull();

  // further edits are discarded by :q!
  await page.keyboard.press('x');
  expect((await scratchInfo(page))!.value).toBe('econd line\nthird line');
  await page.keyboard.type(':q!');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await scratchInfo(page)) === null).toBe(true);
  expect(await textarea.inputValue()).toBe('second line\nthird line');
  await expectActiveBadge(page, 'NORMAL');

  // reopen, edit, :wq writes back and returns focus/overlay to the field
  await page.keyboard.type(':e');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await scratchInfo(page)) !== null).toBe(true);
  expect((await scratchInfo(page))!.value).toBe('second line\nthird line');
  await page.keyboard.type('gg');
  await page.keyboard.press('A');
  await page.keyboard.type('!');
  await page.keyboard.press('Escape');
  await page.keyboard.type(':wq');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await scratchInfo(page)) === null).toBe(true);
  expect(await textarea.inputValue()).toBe('second line!\nthird line');
  await expectActiveBadge(page, 'NORMAL');
});

test('scratch buffer works from a contenteditable field', async () => {
  await setSettings();
  const page = await openLab();
  const CE = '[data-surface="ce-plain"]';

  await focusField(page, CE);
  await page.keyboard.type(':e');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await scratchInfo(page)) !== null).toBe(true);
  expect((await scratchInfo(page))!.value).toBe('first paragraph\nsecond paragraph');

  await page.keyboard.type('gg');
  await page.keyboard.press('d');
  await page.keyboard.press('d');
  await page.keyboard.type(':wq');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await scratchInfo(page)) === null).toBe(true);
  await expect.poll(async () => textOf(page, CE)).toBe('second paragraph');
  await expectActiveBadge(page, 'NORMAL');
  expect(await page.locator(CE).evaluate((el) => el.textContent)).toBe('second paragraph');
});

// ---------------------------------------------------------------------------
// Focus-steal guard
// ---------------------------------------------------------------------------

test('focus-steal guard: programmatic blur acts as Escape and refocuses; pointer clicks blur intentionally', async () => {
  await setSettings();
  const page = await openLab();
  const input = page.locator('[data-surface="input-text"]');
  await focusField(page, '[data-surface="input-text"]');

  await page.keyboard.press('0');
  await page.keyboard.press('i');
  await page.keyboard.type('ab');
  await input.evaluate((el) => (el as HTMLInputElement).blur());
  await page.waitForTimeout(130);
  expect((await overlayOf(page)).badge).toBe('NORMAL');
  expect((await overlayOf(page)).display).toBe('block');
  expect(await input.inputValue()).toBe('abhello world');

  await page.keyboard.press('x');
  expect(await input.inputValue()).toBe('ahello world');

  // pending operator is cancelled by an implicit Escape
  await page.keyboard.press('d');
  expect((await overlayOf(page)).bar).toBe('d');
  await input.evaluate((el) => (el as HTMLInputElement).blur());
  await page.waitForTimeout(130);
  expect((await overlayOf(page)).bar).toBe('');
  await page.keyboard.press('x');
  expect(await input.inputValue()).toBe('aello world');

  // a real click elsewhere is intentional: no refocus
  await page.locator('h1').click();
  await page.waitForTimeout(100);
  expect((await overlayOf(page)).display).toBe('none');
});

// ---------------------------------------------------------------------------
// IME composition guard
// ---------------------------------------------------------------------------

test('IME guard: composition in Normal mode is reverted; composition in Insert mode is kept', async () => {
  await setSettings();
  const page = await openLab();
  const input = page.locator('[data-surface="input-text"]');
  await focusField(page, '[data-surface="input-text"]');
  await page.keyboard.press('0');

  // Normal mode: simulate an IME composition committing "に"
  await input.evaluate((el) => {
    const field = el as HTMLInputElement;
    const fire = (type: string) =>
      field.dispatchEvent(new CompositionEvent(type, { bubbles: true, data: 'に' }));
    fire('compositionstart');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setter.call(field, 'に' + field.value);
    field.setSelectionRange(1, 1);
    field.dispatchEvent(
      new InputEvent('input', {
        bubbles: true,
        isComposing: true,
        data: 'に',
        inputType: 'insertCompositionText',
      }),
    );
    fire('compositionend');
  });
  await page.waitForTimeout(110);
  expect(await input.inputValue()).toBe('hello world');
  expect((await overlayOf(page)).badge).toBe('NORMAL');
  await page.keyboard.press('x');
  expect(await input.inputValue()).toBe('ello world');
  await page.keyboard.press('u');

  // Insert mode: composition is native and kept; Escape lands on its last char
  await page.keyboard.press('0');
  await page.keyboard.press('i');
  await expectActiveBadge(page, 'INSERT');
  await input.evaluate((el) => {
    const field = el as HTMLInputElement;
    const fire = (type: string) =>
      field.dispatchEvent(new CompositionEvent(type, { bubbles: true, data: '日本' }));
    fire('compositionstart');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setter.call(field, '日本' + field.value);
    field.setSelectionRange(2, 2);
    field.dispatchEvent(
      new InputEvent('input', {
        bubbles: true,
        isComposing: true,
        data: '日本',
        inputType: 'insertCompositionText',
      }),
    );
    fire('compositionend');
  });
  expect(await input.inputValue()).toBe('日本hello world');
  await page.keyboard.press('Escape');
  await expectActiveBadge(page, 'NORMAL');
  expect(await input.inputValue()).toBe('日本hello world');
  await page.keyboard.press('x');
  expect(await input.inputValue()).toBe('日hello world');
});

test('IME keys (keyCode 229 / Process) are consumed in Normal mode and passed through in Insert mode', async () => {
  await setSettings();
  const page = await openLab();
  await focusField(page, '[data-surface="input-text"]');

  const notPreventedNormal = await page.evaluate(() => {
    const event = new KeyboardEvent('keydown', { key: 'Process', bubbles: true, cancelable: true });
    Object.defineProperty(event, 'keyCode', { value: 229 });
    return window.dispatchEvent(event);
  });
  expect(notPreventedNormal).toBe(false);
  expect((await overlayOf(page)).badge).toBe('NORMAL');

  await page.keyboard.press('i');
  await expectActiveBadge(page, 'INSERT');
  const notPreventedInsert = await page.evaluate(() => {
    const event = new KeyboardEvent('keydown', { key: 'Process', bubbles: true, cancelable: true });
    Object.defineProperty(event, 'keyCode', { value: 229 });
    return window.dispatchEvent(event);
  });
  expect(notPreventedInsert).toBe(true);
});
