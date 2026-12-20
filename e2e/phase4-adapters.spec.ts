import { test, expect, chromium, type BrowserContext, type Page, type Worker } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Phase 4: framework and code-editor adapters (ProseMirror, Lexical, Slate,
 * CodeMirror 6, Monaco), chat-composer Enter rule, Tier 4 hint, scroll-into-view.
 */

const extensionPath = path.resolve(process.cwd(), '.output/chrome-mv3');
const chromePath =
  process.env.CHROME_PATH ?? (fs.existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined);
const LAB_URL = 'http://localhost:4173/';

interface OverlaySnapshot {
  display: string;
  badge: string;
  cursorDisplay: string;
  cursor: { left: number; top: number; width: number; height: number } | null;
  bar: string;
  toast: string;
}

test.describe.configure({ mode: 'serial' });
test.setTimeout(90_000);

let context: BrowserContext;
let userDataDir: string;
let serviceWorker: Worker;

test.beforeAll(async () => {
  userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vib-p4-'));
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
  await serviceWorker.evaluate(async () => {
    await chrome.storage.sync.set({
      settings: { enabled: true, startMode: 'normal', allowedSites: ['localhost'] },
    });
  });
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
    const toast = shadow?.querySelector('.toast') as HTMLElement | undefined;
    const cursorDisplay = cursor?.style.display ?? 'none';
    return {
      display: host?.style.display ?? 'missing',
      badge: badge?.style.display === 'none' ? '' : (badge?.textContent ?? ''),
      cursorDisplay,
      cursor:
        cursorDisplay !== 'none' && cursor
          ? {
              left: parseFloat(cursor.style.left),
              top: parseFloat(cursor.style.top),
              width: parseFloat(cursor.style.width),
              height: parseFloat(cursor.style.height),
            }
          : null,
      bar: bar && bar.style.display !== 'none' ? (bar.textContent ?? '') : '',
      toast: toast && toast.style.display !== 'none' ? (toast.textContent ?? '') : '',
    };
  });
}

async function expectBadge(page: Page, badge: string): Promise<OverlaySnapshot> {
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
  await expectBadge(page, 'NORMAL');
}

async function textOf(page: Page, selector: string): Promise<string | null> {
  return page.evaluate((sel) => {
    const lab = (window as unknown as { __lab: { textOf: (s: string) => string | null } }).__lab;
    return lab.textOf(sel);
  }, selector);
}

async function modelOf(page: Page, name: string): Promise<string> {
  return page.evaluate((n) => {
    const lab = (window as unknown as { __lab: { models: Record<string, { getText(): string }> } }).__lab;
    return lab.models[n]!.getText();
  }, name);
}

/**
 * Common editing matrix for DOM-model editors (text: "first paragraph\nsecond
 * paragraph"; modelSuffix controls assertions on the lab model text getter).
 */
async function runTextMatrix(
  page: Page,
  options: {
    name: string;
    focusSelector: string;
    textSelector: string;
    expectedAfterDdPaste: string;
    expectedAfterCw: string;
    expectedAfterNewline: string;
    checkModel?: boolean;
  },
): Promise<void> {
  const { focusSelector, textSelector } = options;
  await focusField(page, focusSelector);
  const text = () => textOf(page, textSelector);

  await page.keyboard.type('gg');
  await page.keyboard.press('x');
  await expect.poll(() => text()).toBe('irst paragraph\nsecond paragraph');
  await page.keyboard.press('u');
  await expect.poll(() => text()).toBe('first paragraph\nsecond paragraph');

  await page.keyboard.type('gg');
  await page.keyboard.press('d');
  await page.keyboard.press('d');
  await expect.poll(() => text()).toBe('second paragraph');
  await page.keyboard.press('p');
  await expect.poll(() => text()).toBe(options.expectedAfterDdPaste);
  await page.keyboard.press('u');
  await expect.poll(() => text()).toBe('second paragraph');
  await page.keyboard.press('u');
  await expect.poll(() => text()).toBe('first paragraph\nsecond paragraph');

  // change word, type immediately, Escape — fast typing must not race the adapter
  await page.keyboard.type('gg');
  await page.keyboard.press('0');
  await page.keyboard.type('cw');
  await page.keyboard.type('ONE');
  await page.keyboard.press('Escape');
  await expect.poll(() => text()).toBe(options.expectedAfterCw);
  await expectBadge(page, 'NORMAL');
  await page.keyboard.press('u');
  await expect.poll(() => text()).toBe('first paragraph\nsecond paragraph');

  // open a new line and type natively
  await page.keyboard.type('gg');
  await page.keyboard.type('o');
  await page.keyboard.type('NEW');
  await page.keyboard.press('Escape');
  await expect.poll(() => text()).toBe(options.expectedAfterNewline);
  await expectBadge(page, 'NORMAL');

  if (options.checkModel) {
    expect(await modelOf(page, options.name)).toContain('NEW');
  }
}

test('ProseMirror adapter: motions, edits, undo, paste and newline', async () => {
  const page = await openLab();
  await runTextMatrix(page, {
    name: 'pm',
    focusSelector: '[data-surface="pm"] .ProseMirror',
    textSelector: '[data-surface="pm"]',
    expectedAfterDdPaste: 'second paragraph\nfirst paragraph',
    expectedAfterCw: 'ONE paragraph\nsecond paragraph',
    expectedAfterNewline: 'first paragraph\nNEW\nsecond paragraph',
  });
  // model is a real ProseMirror doc (textContent has no block separators)
  expect(await modelOf(page, 'pm')).toContain('NEW');

  // visual selection uses the DOM selection and deletes through ProseMirror
  await page.keyboard.press('u'); // back to "first paragraph\nsecond paragraph"
  await expect.poll(() => textOf(page, '[data-surface="pm"]')).toBe(
    'first paragraph\nsecond paragraph',
  );
  await page.keyboard.type('gg');
  await page.keyboard.press('v');
  await page.keyboard.press('e');
  await expectBadge(page, 'VISUAL');
  await expect.poll(() => page.evaluate(() => String(window.getSelection()))).toBe('first');
  await page.keyboard.press('d');
  await expect.poll(() => textOf(page, '[data-surface="pm"]')).toBe(
    ' paragraph\nsecond paragraph',
  );
});

test('Lexical adapter: motions, edits, undo, paste, newline and visual delete', async () => {
  const page = await openLab();
  await runTextMatrix(page, {
    name: 'lexical',
    focusSelector: '[data-surface="lexical"]',
    textSelector: '[data-surface="lexical"]',
    expectedAfterDdPaste: 'second paragraph\nfirst paragraph',
    expectedAfterCw: 'ONE paragraph\nsecond paragraph',
    expectedAfterNewline: 'first paragraph\nNEW\nsecond paragraph',
    checkModel: true,
  });
  expect(await modelOf(page, 'lexical')).toContain('NEW');

  await page.keyboard.press('u');
  await expect.poll(() => textOf(page, '[data-surface="lexical"]')).toBe(
    'first paragraph\nsecond paragraph',
  );
  await page.keyboard.type('gg');
  await page.keyboard.press('v');
  await page.keyboard.press('e');
  await expectBadge(page, 'VISUAL');
  await page.keyboard.press('d');
  await expect.poll(() => textOf(page, '[data-surface="lexical"]')).toBe(
    ' paragraph\nsecond paragraph',
  );
  await expect.poll(() => modelOf(page, 'lexical')).toContain(' paragraph');
});

test('Slate adapter: motions, edits, undo, paste, newline and visual delete', async () => {
  const page = await openLab();
  await runTextMatrix(page, {
    name: 'slate',
    focusSelector: '[data-surface="slate"] [contenteditable="true"]',
    textSelector: '[data-surface="slate"] [contenteditable="true"]',
    expectedAfterDdPaste: 'second paragraph\nfirst paragraph',
    expectedAfterCw: 'ONE paragraph\nsecond paragraph',
    expectedAfterNewline: 'first paragraph\nNEW\nsecond paragraph',
    checkModel: true,
  });
  expect(await modelOf(page, 'slate')).toContain('NEW');

  await page.keyboard.press('u');
  await expect.poll(() => textOf(page, '[data-surface="slate"] [contenteditable="true"]')).toBe(
    'first paragraph\nsecond paragraph',
  );
  await page.keyboard.type('gg');
  await page.keyboard.press('v');
  await page.keyboard.press('e');
  await expectBadge(page, 'VISUAL');
  await page.keyboard.press('d');
  await expect.poll(() => textOf(page, '[data-surface="slate"] [contenteditable="true"]')).toBe(
    ' paragraph\nsecond paragraph',
  );
  await expect.poll(() => modelOf(page, 'slate')).toBe(' paragraph\nsecond paragraph');
});

test('CodeMirror 6 adapter: motions, edits, undo, paste, newline and visual delete', async () => {
  const page = await openLab();
  await focusField(page, '[data-surface="cm6"] .cm-content');
  const text = () => textOf(page, '[data-surface="cm6"] .cm-content');
  expect(await text()).toBe('first line\nsecond line\nthird line');

  await page.keyboard.type('gg');
  await page.keyboard.press('x');
  await expect.poll(() => modelOf(page, 'cm6')).toBe('irst line\nsecond line\nthird line');
  await page.keyboard.press('u');
  await expect.poll(() => modelOf(page, 'cm6')).toBe('first line\nsecond line\nthird line');

  await page.keyboard.type('gg');
  await page.keyboard.press('d');
  await page.keyboard.press('d');
  await expect.poll(() => text()).toBe('second line\nthird line');
  await page.keyboard.press('p');
  await expect.poll(() => text()).toBe('second line\nfirst line\nthird line');
  await page.keyboard.press('u');
  await expect.poll(() => text()).toBe('second line\nthird line');
  await page.keyboard.press('u');
  await expect.poll(() => text()).toBe('first line\nsecond line\nthird line');

  await page.keyboard.type('gg');
  await page.keyboard.press('0');
  await page.keyboard.type('cw');
  await page.keyboard.type('ONE');
  await page.keyboard.press('Escape');
  await expect.poll(() => text()).toBe('ONE line\nsecond line\nthird line');
  await expect.poll(() => modelOf(page, 'cm6')).toBe('ONE line\nsecond line\nthird line');
  await page.keyboard.press('u');

  await page.keyboard.type('gg');
  await page.keyboard.type('o');
  await page.keyboard.type('NEW');
  await page.keyboard.press('Escape');
  await expect.poll(() => text()).toBe('first line\nNEW\nsecond line\nthird line');
  await expect.poll(() => modelOf(page, 'cm6')).toBe('first line\nNEW\nsecond line\nthird line');
  await page.keyboard.press('u');
  await expect.poll(() => text()).toBe('first line\nsecond line\nthird line');

  await page.keyboard.type('gg');
  await page.keyboard.press('v');
  await page.keyboard.press('e');
  await expectBadge(page, 'VISUAL');
  await page.keyboard.press('d');
  await expect.poll(() => modelOf(page, 'cm6')).toBe(' line\nsecond line\nthird line');
});

test('Monaco adapter: bridge editing, insert mode, visual selection, block cursor and scratch write-back', async () => {
  const page = await openLab();
  const focusSel = '[data-surface="monaco"] .monaco-editor';
  await page.locator('[data-surface="monaco"]').click();
  await expectBadge(page, 'NORMAL');
  const model = () => modelOf(page, 'monaco');

  // block cursor sits inside the editor
  await expect.poll(async () => (await overlayOf(page)).cursorDisplay).toBe('block');
  const cursor = (await overlayOf(page)).cursor!;
  const box = (await page.locator(focusSel).first().boundingBox())!;
  expect(cursor.left).toBeGreaterThanOrEqual(box.x - 2);
  expect(cursor.left).toBeLessThan(box.x + box.width);
  expect(cursor.top).toBeGreaterThanOrEqual(box.y - 2);
  expect(cursor.top).toBeLessThan(box.y + box.height);

  await page.keyboard.type('gg');
  await page.keyboard.press('x');
  await expect.poll(model).toBe('irst line\nsecond line\nthird line');
  await page.keyboard.press('u');
  await expect.poll(model).toBe('first line\nsecond line\nthird line');

  await page.keyboard.type('gg');
  await page.keyboard.press('d');
  await page.keyboard.press('d');
  await expect.poll(model).toBe('second line\nthird line');
  await page.keyboard.press('p');
  await expect.poll(model).toBe('second line\nfirst line\nthird line');
  await page.keyboard.press('u');
  await expect.poll(model).toBe('second line\nthird line');
  await page.keyboard.press('u');
  await expect.poll(model).toBe('first line\nsecond line\nthird line');

  await page.keyboard.type('gg');
  await page.keyboard.press('0');
  await page.keyboard.type('cw');
  await page.keyboard.type('ONE');
  await page.keyboard.press('Escape');
  await expect.poll(model).toBe('ONE line\nsecond line\nthird line');
  await expectBadge(page, 'NORMAL');
  await page.keyboard.press('u');

  await page.keyboard.type('gg');
  await page.keyboard.type('o');
  await page.keyboard.type('NEW');
  await page.keyboard.press('Escape');
  await expect.poll(model).toBe('first line\nNEW\nsecond line\nthird line');
  await page.keyboard.press('u');
  await expect.poll(model).toBe('first line\nsecond line\nthird line');

  // native insert typing through Monaco's hidden textarea + Escape + x
  await page.keyboard.type('gg');
  await page.keyboard.press('0');
  await page.keyboard.press('i');
  await expectBadge(page, 'INSERT');
  await page.keyboard.type('AB');
  await page.keyboard.press('Escape');
  await expectBadge(page, 'NORMAL');
  await expect.poll(model).toBe('ABfirst line\nsecond line\nthird line');
  await page.keyboard.press('x');
  await expect.poll(model).toBe('Afirst line\nsecond line\nthird line');
  await page.keyboard.press('u');
  await expect.poll(model).toBe('ABfirst line\nsecond line\nthird line');
  await page.keyboard.press('u');
  await expect.poll(model).toBe('first line\nsecond line\nthird line');

  // visual selection uses Monaco's selection
  await page.keyboard.type('gg');
  await page.keyboard.press('v');
  await page.keyboard.press('e');
  await expectBadge(page, 'VISUAL');
  await page.keyboard.press('d');
  await expect.poll(model).toBe(' line\nsecond line\nthird line');
  await page.keyboard.press('u');
  await expect.poll(model).toBe('first line\nsecond line\nthird line');

  // scratch buffer round-trip writes back through the Monaco bridge
  await page.keyboard.type(':e');
  await page.keyboard.press('Enter');
  await expect
    .poll(async () => page.evaluate(() => Boolean(document.querySelector('[data-vib-scratch]'))))
    .toBe(true);
  const scratchValue = await page.evaluate(() => {
    const host = document.querySelector('[data-vib-scratch]') as HTMLElement;
    return (host.shadowRoot!.querySelector('textarea') as HTMLTextAreaElement).value;
  });
  expect(scratchValue).toBe('first line\nsecond line\nthird line');
  await page.keyboard.type('gg');
  await page.keyboard.press('d');
  await page.keyboard.press('d');
  await page.keyboard.type(':wq');
  await page.keyboard.press('Enter');
  await expect.poll(model).toBe('second line\nthird line');
  await expectBadge(page, 'NORMAL');
});

test('chat composer rule: Enter is swallowed in Normal mode and passes through in Insert; o never sends', async () => {
  const page = await openLab();
  await page.evaluate(() => {
    const composer = document.createElement('div');
    composer.id = 'prompt-textarea';
    composer.contentEditable = 'true';
    composer.textContent = 'draft message';
    composer.style.cssText =
      'width: 360px; min-height: 44px; border: 1px solid #999; padding: 8px; margin: 12px;';
    document.body.appendChild(composer);
    const counter = { enter: 0 };
    (window as unknown as { __enterCount: { enter: number } }).__enterCount = counter;
    composer.addEventListener('keydown', (event) => {
      if ((event as KeyboardEvent).key === 'Enter') counter.enter += 1;
    });
  });

  await focusField(page, '#prompt-textarea');
  await page.keyboard.type('gg');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(80);
  expect(await page.evaluate(() => (window as unknown as { __enterCount: { enter: number } }).__enterCount.enter)).toBe(0);
  expect(await textOf(page, '#prompt-textarea')).toBe('draft message');

  // Insert mode Enter reaches the site natively
  await page.keyboard.press('A');
  await expectBadge(page, 'INSERT');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(80);
  expect(await page.evaluate(() => (window as unknown as { __enterCount: { enter: number } }).__enterCount.enter)).toBe(1);
  await page.keyboard.press('Escape');
  await expectBadge(page, 'NORMAL');

  // o inserts a newline at text level without synthesizing an Enter keydown
  await page.keyboard.type('gg');
  const before = await page.evaluate(() => (window as unknown as { __enterCount: { enter: number } }).__enterCount.enter);
  await page.keyboard.type('oNEW');
  await page.keyboard.press('Escape');
  await expect.poll(() => textOf(page, '#prompt-textarea')).toBe('draft message\nNEW\n');
  const after = await page.evaluate(() => (window as unknown as { __enterCount: { enter: number } }).__enterCount.enter);
  expect(after).toBe(before);
});

test('Tier 4 hint: hidden canvas helper and custom textbox show a :e guidance toast', async () => {
  const page = await openLab();
  await page.evaluate(() => {
    const helper = document.createElement('div');
    helper.className = 'docs-texteventtarget';
    helper.contentEditable = 'true';
    helper.style.cssText = 'position: fixed; left: -9999px; width: 1px; height: 1px; overflow: hidden;';
    document.body.appendChild(helper);
  });

  await page.evaluate(() => {
    const helper = document.querySelector('.docs-texteventtarget') as HTMLElement;
    helper.focus();
  });
  await expect
    .poll(async () => (await overlayOf(page)).toast)
    .toContain('Canvas-style editors are not supported in place');

  // No active Vim session badge should be shown, only the toast.
  const overlay = await overlayOf(page);
  expect(overlay.badge).toBe('');

  // Custom role=textbox (non-editable) gets its own hint.
  await page.waitForTimeout(3600);
  await page.evaluate(() => {
    const box = document.createElement('div');
    box.setAttribute('role', 'textbox');
    box.tabIndex = 0;
    box.textContent = 'custom';
    box.style.cssText = 'width: 160px; height: 30px; border: 1px solid #999;';
    document.body.appendChild(box);
    box.focus();
  });
  await expect
    .poll(async () => (await overlayOf(page)).toast)
    .toContain('Custom textbox not supported in place');
});

test('Draft.js is detected as Tier 4: hint shown and the editor stays native', async () => {
  const page = await openLab();
  const editor = page.locator('[data-surface="draft"] [contenteditable="true"]');
  await editor.click();
  await expect
    .poll(async () => (await overlayOf(page)).toast)
    .toContain('This rich editor is not supported in place yet');
  const overlay = await overlayOf(page);
  expect(overlay.badge).toBe('');

  const before = await modelOf(page, 'draft');
  await page.keyboard.type('Z');
  await expect.poll(() => modelOf(page, 'draft')).not.toBe(before);
  expect(await modelOf(page, 'draft')).toContain('Z');
});

test('scroll-into-view keeps the block cursor visible on a long textarea', async () => {
  const page = await openLab();
  await page.evaluate(() => {
    const area = document.createElement('textarea');
    area.id = 'long-textarea';
    area.style.cssText =
      'display: block; width: 260px; height: 60px; font: 14px/20px monospace; margin: 16px;';
    area.value = Array.from({ length: 30 }, (_, index) => `line ${index + 1}`).join('\n');
    document.body.appendChild(area);
  });

  await focusField(page, '#long-textarea');
  await page.keyboard.type('gg');
  await page.keyboard.type('G');
  await expect.poll(async () => page.locator('#long-textarea').evaluate((el) => (el as HTMLTextAreaElement).scrollTop)).toBeGreaterThan(0);
  const cursor = (await overlayOf(page)).cursor;
  expect(cursor).not.toBeNull();
  const box = (await page.locator('#long-textarea').boundingBox())!;
  expect(cursor!.top).toBeGreaterThanOrEqual(box.y - 2);
  expect(cursor!.top + cursor!.height).toBeLessThanOrEqual(box.y + box.height + 2);
});
