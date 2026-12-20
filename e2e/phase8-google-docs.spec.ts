import { test, expect, chromium, type BrowserContext, type Page, type Worker } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Phase 8: in-place Google Docs canvas driver. A routed docs.google.com
 * document hosts a fake Docs hidden event-target iframe that speaks the same
 * synthetic key/copy/paste protocol; the real extension content script and
 * MAIN-world bridge run against it.
 */

const extensionPath = path.resolve(process.cwd(), '.output/chrome-mv3');
const chromePath =
  process.env.CHROME_PATH ?? (fs.existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined);
const DOCS_URL = 'https://docs.google.com/document/d/fake-doc-id/edit';
const fixtureHtml = fs.readFileSync(
  path.resolve(process.cwd(), 'e2e/fixtures/fake-docs.html'),
  'utf-8',
);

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

const DEFAULT_SETTINGS: TestSettings = {
  enabled: true,
  startMode: 'normal',
  allowedSites: ['docs.google.com'],
  clipboardSync: false,
  textWidth: 80,
  expandTab: false,
  tabWidth: 2,
  autoIndent: false,
  autoCloseBrackets: false,
};

test.describe.configure({ mode: 'serial' });
test.setTimeout(90_000);

let context: BrowserContext;
let userDataDir: string;
let serviceWorker: Worker;

test.beforeAll(async () => {
  userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vib-p8-'));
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
  await context.route('https://docs.google.com/**', (route) =>
    route.fulfill({ status: 200, contentType: 'text/html', body: fixtureHtml }),
  );
  await setSettings();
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
  const settings: TestSettings = { ...DEFAULT_SETTINGS, ...partial };
  await serviceWorker.evaluate(async (value) => {
    await chrome.storage.sync.set({ settings: value });
  }, settings);
}

async function openFakeDocs(): Promise<Page> {
  const page = await context.newPage();
  await page.goto(DOCS_URL, { waitUntil: 'load' });
  await page.waitForFunction(() => Boolean((window as unknown as { __fakeDocs?: unknown }).__fakeDocs));
  return page;
}

async function docsOverlay(page: Page): Promise<{ display: string; badge: string; status: string }> {
  return page.evaluate(() => {
    const host = document.querySelector('[data-vib-docs-overlay]') as HTMLElement | null;
    const shadow = host?.shadowRoot;
    const badge = shadow?.querySelector('.badge') as HTMLElement | undefined;
    const status = shadow?.querySelector('.status') as HTMLElement | undefined;
    return {
      display: host?.style.display ?? 'missing',
      badge: badge?.textContent ?? '',
      status: status?.textContent ?? '',
    };
  });
}

async function fakeState(page: Page): Promise<{ text: string; caret: number; anchor: number }> {
  return page.evaluate(() => {
    const fake = (window as unknown as {
      __fakeDocs: { getState: () => { text: string; caret: number; anchor: number } };
    }).__fakeDocs;
    return fake.getState();
  });
}

async function focusDocs(page: Page): Promise<void> {
  await page.locator('#fake-canvas').click();
  await expect
    .poll(async () => (await docsOverlay(page)).badge)
    .toBe('INSERT');
}

// ---------------------------------------------------------------------------

test('Docs in-place driver: Esc enters Normal, motions and x edit the canvas model', async () => {
  const page = await openFakeDocs();
  await page.evaluate(() => {
    (window as unknown as { __fakeDocs: { setState: (t: string, c: number) => void } }).__fakeDocs.setState(
      'hello world\nsecond line',
      0,
    );
  });

  // No old Tier-4 fallback toast on a supported Docs document.
  await focusDocs(page);
  expect(await overlayToastOf(page)).toBe('');

  await page.keyboard.press('Escape');
  await expect.poll(async () => (await docsOverlay(page)).badge).toBe('NORMAL');

  const caret = async (): Promise<number> => (await fakeState(page)).caret;
  await page.keyboard.type('w');
  await expect.poll(caret).toBe(6);
  await page.keyboard.type('e');
  await expect.poll(caret).toBe(10);
  await page.keyboard.type('b');
  await expect.poll(caret).toBe(6);
  await page.keyboard.type('0');
  await expect.poll(caret).toBe(0);
  await page.keyboard.type('$');
  await expect.poll(caret).toBe(10);
  await page.keyboard.type('x');
  await expect.poll(async () => (await fakeState(page)).text).toBe('hello worl\nsecond line');
  await expect.poll(caret).toBe(9);
});

test('Docs in-place driver: operators, insert mode and undo work through the bridge', async () => {
  const page = await openFakeDocs();
  await page.evaluate(() => {
    (window as unknown as { __fakeDocs: { setState: (t: string, c: number) => void } }).__fakeDocs.setState(
      'one two three',
      0,
    );
  });
  await focusDocs(page);
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await docsOverlay(page)).badge).toBe('NORMAL');

  await page.keyboard.type('dw');
  await expect.poll(async () => (await fakeState(page)).text).toBe('two three');
  await page.keyboard.type('cw');
  await expect.poll(async () => (await docsOverlay(page)).badge).toBe('INSERT');
  await page.keyboard.type('TWO');
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await docsOverlay(page)).badge).toBe('NORMAL');
  await expect.poll(async () => (await fakeState(page)).text).toBe('TWO three');

  await page.keyboard.type('dd');
  await expect.poll(async () => (await fakeState(page)).text).toBe('');
  await page.keyboard.type('u');
  await expect.poll(async () => (await fakeState(page)).text).toBe('TWO three');

  // Linewise change and native Docs undo (the fake editor records one undo
  // step per native keydown, so two undo presses restore the replaced line).
  await page.keyboard.type('cc');
  await page.keyboard.type('X');
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await fakeState(page)).text).toBe('X');
  await page.keyboard.type('u');
  await page.keyboard.type('u');
  await expect.poll(async () => (await fakeState(page)).text).toBe('TWO three');
});

test('Docs in-place driver: visual line delete, yank/paste and line insert', async () => {
  const page = await openFakeDocs();
  await page.evaluate(() => {
    (window as unknown as { __fakeDocs: { setState: (t: string, c: number) => void } }).__fakeDocs.setState(
      'first line\nsecond line\nthird line',
      0,
    );
  });
  await focusDocs(page);
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await docsOverlay(page)).badge).toBe('NORMAL');

  await page.keyboard.type('V');
  await expect.poll(async () => (await docsOverlay(page)).badge).toBe('V-LINE');
  await page.keyboard.type('d');
  await expect.poll(async () => (await docsOverlay(page)).badge).toBe('NORMAL');
  await expect.poll(async () => (await fakeState(page)).text).toBe('second line\nthird line');

  await page.keyboard.type('yy');
  await page.keyboard.type('p');
  await expect.poll(async () => (await fakeState(page)).text).toBe(
    'second line\nsecond line\nthird line',
  );

  await page.keyboard.type('gg');
  await page.keyboard.type('o');
  await expect.poll(async () => (await docsOverlay(page)).badge).toBe('INSERT');
  await page.keyboard.type('inserted');
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await fakeState(page)).text).toBe(
    'second line\ninserted\nsecond line\nthird line',
  );
});

test('Docs diagnostics report the google-docs adapter and Escape in Normal leaves the doc', async () => {
  const page = await openFakeDocs();
  await focusDocs(page);
  const diagnostics = await serviceWorker.evaluate(async (url) => {
    const tabs = await chrome.tabs.query({});
    const tab = tabs.find((candidate) => candidate.url === url);
    if (!tab?.id) return null;
    return chrome.tabs.sendMessage(tab.id, { type: 'vib:diagnostics' }, { frameId: 0 });
  }, DOCS_URL);
  expect(diagnostics?.ok).toBe(true);
  expect(diagnostics?.diagnostics?.supported).toBe(true);
  expect(diagnostics?.diagnostics?.adapter).toBe('google-docs');

  await page.keyboard.press('Escape');
  await expect.poll(async () => (await docsOverlay(page)).badge).toBe('NORMAL');
  expect(
    await page.evaluate(
      () => document.documentElement.classList.contains('vib-docs-block-cursor'),
    ),
  ).toBe(true);

  // Esc in Normal leaves Vim; next native key types into Docs in Insert.
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await docsOverlay(page)).display).toBe('none');
  expect(
    await page.evaluate(
      () => document.documentElement.classList.contains('vib-docs-block-cursor'),
    ),
  ).toBe(false);
});

test('global scratch shortcut still works while focus is in the hidden Docs iframe', async () => {
  const page = await openFakeDocs();
  await focusDocs(page);
  await page.keyboard.press('Alt+Shift+E');
  await expect
    .poll(async () =>
      page.evaluate(() => Boolean(document.querySelector('[data-vib-scratch]'))),
    )
    .toBe(true);
  await page.keyboard.type(':q!');
  await page.keyboard.press('Enter');
  await expect
    .poll(async () =>
      page.evaluate(() => Boolean(document.querySelector('[data-vib-scratch]'))),
    )
    .toBe(false);
});

async function overlayToastOf(page: Page): Promise<string> {
  return page.evaluate(() => {
    const host = document.querySelector('[data-vib-overlay]') as HTMLElement | null;
    const toast = host?.shadowRoot?.querySelector('.toast') as HTMLElement | undefined;
    return toast && toast.style.display !== 'none' ? (toast.textContent ?? '') : '';
  });
}
