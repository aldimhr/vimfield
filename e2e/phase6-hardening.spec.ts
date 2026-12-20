import { test, expect, chromium, type BrowserContext, type Frame, type Page, type Worker } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Phase 6: Chrome hardening — soft-wrapped visual-line j/k (textarea and
 * contenteditable), shadow-DOM contenteditable, iframe contenteditable and
 * ProseMirror-in-iframe, diagnostics frame ownership, messaging-composer Enter
 * rule, and opt-in Insert-mode helpers (expand Tab, auto-indent, auto-close
 * brackets).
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

interface OverlaySnapshot {
  display: string;
  badge: string;
  toast: string;
}

test.describe.configure({ mode: 'serial' });
test.setTimeout(90_000);

let context: BrowserContext;
let userDataDir: string;
let serviceWorker: Worker;
let extensionId: string;

test.beforeAll(async () => {
  userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vib-p6-'));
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
    const toast = shadow?.querySelector('.toast') as HTMLElement | undefined;
    return {
      display: host?.style.display ?? 'missing',
      badge: badge?.style.display === 'none' ? '' : (badge?.textContent ?? ''),
      toast: toast && toast.style.display !== 'none' ? (toast.textContent ?? '') : '',
    };
  });
}

async function expectBadge(target: Page | Frame, badge: string): Promise<void> {
  await expect
    .poll(async () => {
      const overlay = await overlayOf(target);
      return `${overlay.display}:${overlay.badge}`;
    })
    .toBe(`block:${badge}`);
}

async function focusField(page: Page, selector: string): Promise<void> {
  await page.locator(selector).click();
  await expectBadge(page, 'NORMAL');
}

// ---------------------------------------------------------------------------
// Wrapped visual lines (6B)
// ---------------------------------------------------------------------------

test('soft-wrapped textarea: j/k and gj/gk move by visual row and keep the preferred column', async () => {
  await setSettings();
  const page = await openLab();
  await page.evaluate(() => {
    const ta = document.createElement('textarea');
    ta.id = 'wrapped-exact';
    ta.style.cssText =
      'display:block; box-sizing:content-box; width:10ch; height:120px; padding:0; border:0; margin:12px; font:16px/20px monospace; white-space:pre-wrap; overflow-wrap:anywhere; overflow:hidden; resize:none;';
    ta.value = 'abcdefghijklmnopqrstuvwxyz';
    document.body.appendChild(ta);
  });

  await focusField(page, '#wrapped-exact');

  // row 1 col 0 -> row 2 col 0 ('k'); x deletes it
  await page.keyboard.type('gg');
  await page.keyboard.press('j');
  await page.keyboard.press('x');
  await expect(page.locator('#wrapped-exact')).toHaveValue('abcdefghijlmnopqrstuvwxyz');
  await page.keyboard.press('u');
  await expect(page.locator('#wrapped-exact')).toHaveValue('abcdefghijklmnopqrstuvwxyz');

  // row 1 -> row 3 ('u'); gk goes back to row 2 ('k')
  await page.keyboard.type('gg');
  await page.keyboard.type('gj');
  await page.keyboard.press('j');
  await page.keyboard.press('x');
  await expect(page.locator('#wrapped-exact')).toHaveValue('abcdefghijklmnopqrstvwxyz');
  await page.keyboard.press('u');
  await expect(page.locator('#wrapped-exact')).toHaveValue('abcdefghijklmnopqrstuvwxyz');
  await page.keyboard.type('gg');
  await page.keyboard.type('gjgjgk');
  await page.keyboard.press('x');
  await expect(page.locator('#wrapped-exact')).toHaveValue('abcdefghijlmnopqrstuvwxyz');
  await page.keyboard.press('u');
  await expect(page.locator('#wrapped-exact')).toHaveValue('abcdefghijklmnopqrstuvwxyz');

  // moving down from the last row rings the bell and stays put
  await page.keyboard.type('gg');
  await page.keyboard.type('jjj');
  await page.keyboard.press('x');
  await expect(page.locator('#wrapped-exact')).toHaveValue('abcdefghijklmnopqrstvwxyz');
});

test('soft-wrapped contenteditable: j/k move by visual row', async () => {
  await setSettings();
  const page = await openLab();
  await page.evaluate(() => {
    const ce = document.createElement('div');
    ce.id = 'wrapped-ce';
    ce.contentEditable = 'true';
    ce.style.cssText =
      'box-sizing:content-box; width:10ch; padding:0; border:0; margin:12px; font:16px/20px monospace; white-space:pre-wrap; overflow-wrap:anywhere; outline:none;';
    ce.textContent = 'abcdefghijklmnopqrstuvwxyz';
    document.body.appendChild(ce);
  });

  await focusField(page, '#wrapped-ce');
  await page.keyboard.type('gg');
  await page.keyboard.press('j');
  await page.keyboard.press('x');
  await expect(page.locator('#wrapped-ce')).toHaveText('abcdefghijlmnopqrstuvwxyz');

  await page.keyboard.press('u');
  await expect(page.locator('#wrapped-ce')).toHaveText('abcdefghijklmnopqrstuvwxyz');

  await page.keyboard.type('gg');
  await page.keyboard.type('gjj');
  await page.keyboard.press('x');
  await expect(page.locator('#wrapped-ce')).toHaveText('abcdefghijklmnopqrstvwxyz');
});

// ---------------------------------------------------------------------------
// Shadow DOM / iframe surfaces (6A)
// ---------------------------------------------------------------------------

test('contenteditable inside an open shadow root is supported', async () => {
  await setSettings();
  const page = await openLab();
  await focusField(page, '[data-surface="shadow-ce"]');
  await page.keyboard.type('gg');
  await page.keyboard.type('dw');
  const paragraphs = await page.evaluate(() => {
    const host = document.querySelector('[data-testid="shadow-editable-host"]') as HTMLElement;
    const box = host.shadowRoot!.querySelector('[data-surface="shadow-ce"]') as HTMLElement;
    return Array.from(box.querySelectorAll('p')).map((p) => p.textContent ?? '');
  });
  expect(paragraphs).toEqual(['first', 'shadow second']);
  await page.keyboard.press('u');
  const restored = await page.evaluate(() => {
    const host = document.querySelector('[data-testid="shadow-editable-host"]') as HTMLElement;
    const box = host.shadowRoot!.querySelector('[data-surface="shadow-ce"]') as HTMLElement;
    return Array.from(box.querySelectorAll('p')).map((p) => p.textContent ?? '');
  });
  expect(restored).toEqual(['shadow first', 'shadow second']);
});

test('contenteditable inside an iframe gets its own session and overlay', async () => {
  await setSettings();
  const page = await openLab();
  const frameLocator = page.frameLocator('[data-testid="lab-iframe"]');
  await frameLocator.locator('[data-surface="iframe-ce"]').click();
  const frame = page.frames().find((candidate) => candidate.url().includes('/iframe.html'));
  expect(frame).toBeTruthy();
  await expectBadge(frame!, 'NORMAL');
  await page.keyboard.type('gg');
  await page.keyboard.press('0');
  await page.keyboard.press('x');

  const text = await frame!.evaluate(() =>
    Array.from(document.querySelectorAll('#iframe-ce p'))
      .map((p) => p.textContent ?? '')
      .join('\n'),
  );
  expect(text).toBe('rame paragraph one\nframe paragraph two');
});

test('diagnostics follow focus into an iframe instead of an idle frame answering', async () => {
  await setSettings();
  const page = await openLab();
  // Focus a top-frame field first so its stale summary exists too.
  await focusField(page, '[data-surface="input-text"]');

  const frameLocator = page.frameLocator('[data-testid="lab-iframe"]');
  await frameLocator.locator('[data-surface="iframe-input"]').click();
  const frame = page.frames().find((candidate) => candidate.url().includes('/iframe.html'));
  expect(frame).toBeTruthy();
  await expectBadge(frame!, 'NORMAL');

  const response = await serviceWorker.evaluate(async () => {
    const tabs = await chrome.tabs.query({});
    const tab = tabs.find((candidate) => (candidate.url ?? '').startsWith('http://localhost:4173'));
    if (!tab?.id) return null;
    return chrome.tabs.sendMessage(tab.id, { type: 'vib:diagnostics' });
  });
  expect(response?.ok).toBe(true);
  expect(response?.frame).toBe('subframe');
  expect(response?.url).toContain('/iframe.html');
  expect(response?.diagnostics?.supported).toBe(true);
  expect(response?.diagnostics?.adapter).toBe('input-textarea');
  expect(response?.diagnostics?.active).toBe(true);
});

test('ProseMirror inside an iframe edits through the bridge in that frame', async () => {
  await setSettings();
  const page = await openLab();
  const frameLocator = page.frameLocator('[data-testid="lab-pm-iframe"]');
  await frameLocator.locator('.ProseMirror').click();
  const frame = page.frames().find((candidate) => candidate.url().includes('/framework-frame.html'));
  expect(frame).toBeTruthy();
  await expectBadge(frame!, 'NORMAL');

  const modelText = () =>
    frame!.evaluate(() => {
      const view = (window as unknown as { __framePM?: { state: { doc: { textContent: string } } } }).__framePM;
      return view?.state.doc.textContent ?? '';
    });
  await expect.poll(modelText).toBe('first paragraphsecond paragraph');

  await page.keyboard.type('gg');
  await page.keyboard.type('dw');
  await expect.poll(modelText).toBe('paragraphsecond paragraph');
  await page.keyboard.press('u');
  await expect.poll(modelText).toBe('first paragraphsecond paragraph');
});

test('messaging composer selector swallows Normal Enter but passes Insert Enter', async () => {
  await setSettings();
  const page = await openLab();
  await page.evaluate(() => {
    const composer = document.createElement('div');
    composer.id = 'slack-like';
    composer.setAttribute('data-qa', 'message_input');
    composer.contentEditable = 'true';
    composer.textContent = 'hello team';
    composer.style.cssText =
      'width: 320px; min-height: 40px; border: 1px solid #999; padding: 6px; margin: 12px;';
    document.body.appendChild(composer);
    const counter = { enter: 0 };
    (window as unknown as { __msgEnter: { enter: number } }).__msgEnter = counter;
    composer.addEventListener('keydown', (event) => {
      if ((event as KeyboardEvent).key === 'Enter') counter.enter += 1;
    });
  });

  await focusField(page, '#slack-like');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(60);
  expect(
    await page.evaluate(() => (window as unknown as { __msgEnter: { enter: number } }).__msgEnter.enter),
  ).toBe(0);

  await page.keyboard.press('A');
  await expectBadge(page, 'INSERT');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(60);
  expect(
    await page.evaluate(() => (window as unknown as { __msgEnter: { enter: number } }).__msgEnter.enter),
  ).toBe(1);
});

// ---------------------------------------------------------------------------
// Insert-mode helpers (6C)
// ---------------------------------------------------------------------------

test('insert helpers: expand Tab, auto-indent Enter, auto-close brackets, wrap selection', async () => {
  await setSettings({
    expandTab: true,
    tabWidth: 4,
    autoIndent: true,
    autoCloseBrackets: true,
  });
  const page = await openLab();
  await page.evaluate(() => {
    const indented = document.createElement('textarea');
    indented.id = 'assist-indent';
    indented.value = '  code';
    indented.style.cssText = 'display:block; width: 260px; height: 80px; margin: 8px; font: 14px monospace;';
    document.body.appendChild(indented);

    const tabbed = document.createElement('textarea');
    tabbed.id = 'assist-tab';
    tabbed.value = 'ab';
    tabbed.style.cssText = 'display:block; width: 260px; height: 80px; margin: 8px; font: 14px monospace;';
    document.body.appendChild(tabbed);

    const wrapped = document.createElement('input');
    wrapped.id = 'assist-wrap';
    wrapped.value = 'wrap';
    wrapped.style.cssText = 'display:block; width: 260px; margin: 8px; font: 14px monospace;';
    document.body.appendChild(wrapped);
  });

  // auto-indent keeps leading whitespace on Enter
  await focusField(page, '#assist-indent');
  await page.keyboard.type('A');
  await expectBadge(page, 'INSERT');
  await page.keyboard.press('Enter');
  await page.keyboard.type('x');
  await page.keyboard.press('Escape');
  await expectBadge(page, 'NORMAL');
  await expect(page.locator('#assist-indent')).toHaveValue('  code\n  x');

  // Tab expands to the next 4-column stop (column 2 -> 2 spaces)
  await focusField(page, '#assist-tab');
  await page.keyboard.type('A');
  await expectBadge(page, 'INSERT');
  await page.keyboard.press('Tab');
  await page.keyboard.type('c');
  // bracket pairs + skip-over of the existing closer and quote
  await page.keyboard.type('(a)"b"');
  await page.keyboard.press('Escape');
  await expectBadge(page, 'NORMAL');
  await expect(page.locator('#assist-tab')).toHaveValue('ab  c(a)"b"');

  // typing an opener over a native selection wraps the selection
  await focusField(page, '#assist-wrap');
  await page.keyboard.press('A');
  await expectBadge(page, 'INSERT');
  await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.type('(');
  await page.keyboard.press('Escape');
  await expectBadge(page, 'NORMAL');
  await expect(page.locator('#assist-wrap')).toHaveValue('wr(ap)');
});

test('insert helpers stay off on rich editors and auto-indent never hijacks chat Enter', async () => {
  await setSettings({ autoIndent: true, autoCloseBrackets: true, expandTab: true, tabWidth: 4 });
  const page = await openLab();

  // ProseMirror: '(' is inserted literally, no auto-pair
  await focusField(page, '[data-surface="pm"] .ProseMirror');
  await page.keyboard.type('A');
  await expectBadge(page, 'INSERT');
  await page.keyboard.type('(');
  await page.keyboard.press('Escape');
  await expectBadge(page, 'NORMAL');
  const pmText = await page.evaluate(() =>
    (window as unknown as { __lab: { models: Record<string, { getText: () => string }> } }).__lab.models.pm!.getText(),
  );
  expect(pmText).not.toContain('()');
  expect(pmText).toContain('(');

  // Chat composer: Insert Enter still reaches the site
  await page.evaluate(() => {
    const composer = document.createElement('div');
    composer.id = 'prompt-textarea';
    composer.contentEditable = 'true';
    composer.textContent = 'draft';
    composer.style.cssText = 'width: 320px; min-height: 40px; border: 1px solid #999; padding: 6px; margin: 12px;';
    document.body.appendChild(composer);
    const counter = { enter: 0 };
    (window as unknown as { __chatEnter: { enter: number } }).__chatEnter = counter;
    composer.addEventListener('keydown', (event) => {
      if ((event as KeyboardEvent).key === 'Enter') counter.enter += 1;
    });
  });
  await focusField(page, '#prompt-textarea');
  await page.keyboard.type('A');
  await expectBadge(page, 'INSERT');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(60);
  expect(
    await page.evaluate(() => (window as unknown as { __chatEnter: { enter: number } }).__chatEnter.enter),
  ).toBe(1);
});

test('options page exposes and persists the insert-helper settings', async () => {
  await setSettings();
  const options = await context.newPage();
  await options.goto(`chrome-extension://${extensionId}/options.html`);
  await expect(options.locator('#expand-tab')).not.toBeChecked();
  await expect(options.locator('#tab-width')).toHaveValue('2');
  await expect(options.locator('#auto-indent')).not.toBeChecked();
  await expect(options.locator('#auto-close-brackets')).not.toBeChecked();

  await options.locator('#expand-tab').check();
  await options.locator('#tab-width').fill('4');
  await options.locator('#tab-width').evaluate((el) => (el as HTMLInputElement).blur());
  await options.locator('#auto-indent').check();
  await options.locator('#auto-close-brackets').check();
  await expect.poll(async () => {
    const stored = await getStoredSettings();
    return {
      expandTab: stored.expandTab,
      tabWidth: stored.tabWidth,
      autoIndent: stored.autoIndent,
      autoCloseBrackets: stored.autoCloseBrackets,
    };
  }).toEqual({ expandTab: true, tabWidth: 4, autoIndent: true, autoCloseBrackets: true });

  // tab width clamps to 1..8
  await options.locator('#tab-width').fill('0');
  await options.locator('#tab-width').evaluate((el) => (el as HTMLInputElement).blur());
  await expect.poll(async () => (await getStoredSettings()).tabWidth).toBe(1);
  await expect(options.locator('#tab-width')).toHaveValue('1');
});
