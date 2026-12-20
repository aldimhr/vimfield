import { test, expect, chromium, type BrowserContext, type Page, type Worker } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Phase 9: in-place Notion block editor adapter. A routed notion.so page hosts
 * a controlled contenteditable block tree with per-block editable leaves,
 * async model/render commits, native cut block deletion and synthetic Enter
 * block splitting.
 */

const extensionPath = path.resolve(process.cwd(), '.output/chrome-mv3');
const chromePath =
  process.env.CHROME_PATH ?? (fs.existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined);
const NOTION_URL = 'https://www.notion.so/workspace/fake-notion-page';
const fixtureHtml = fs.readFileSync(
  path.resolve(process.cwd(), 'e2e/fixtures/fake-notion.html'),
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
  allowedSites: ['notion.so'],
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
  userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vib-p9-'));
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
  await context.route('https://www.notion.so/**', (route) =>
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

async function openFakeNotion(url = NOTION_URL): Promise<Page> {
  const page = await context.newPage();
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForFunction(() =>
    Boolean((window as unknown as { __fakeNotion?: unknown }).__fakeNotion),
  );
  return page;
}

interface FakeNotionApi {
  getBlocks: () => Array<{ id: string; type: string; text: string }>;
  getText: () => string;
  setBlocks: (specs: Array<{ id?: string; type?: string; text?: string }>) => void;
  focusBlock: (id: string, offset?: number) => boolean;
  setCaret?: (id: string, offset?: number) => boolean;
  forceRerender: () => void;
  setBlockText: (id: string, text: string) => boolean;
  getLeafCount: () => number;
}

async function setBlocks(
  page: Page,
  specs: Array<{ id?: string; type?: string; text?: string }>,
): Promise<void> {
  // External fixture resets should not race an in-flight adapter transaction.
  await page.waitForTimeout(120);
  await page.evaluate((blocks) => {
    (window as unknown as { __fakeNotion: FakeNotionApi }).__fakeNotion.setBlocks(blocks);
  }, specs);
}

async function notionText(page: Page): Promise<string> {
  return page.evaluate(() =>
    (window as unknown as { __fakeNotion: FakeNotionApi }).__fakeNotion.getText(),
  );
}

async function notionBlocks(page: Page): Promise<Array<{ id: string; type: string; text: string }>> {
  return page.evaluate(() =>
    (window as unknown as { __fakeNotion: FakeNotionApi }).__fakeNotion.getBlocks(),
  );
}

async function focusBlock(page: Page, id: string, offset = 0): Promise<void> {
  const ok = await page.evaluate(
    ([blockId, at]) => {
      const fake = (window as unknown as { __fakeNotion: FakeNotionApi }).__fakeNotion;
      return fake.focusBlock(blockId, at);
    },
    [id, offset] as const,
  );
  expect(ok).toBe(true);
  // Let the browser deliver the programmatic selectionchange (a real click
  // does this before the next keydown).
  await page.waitForTimeout(30);
}

async function overlayOf(page: Page): Promise<{ display: string; badge: string; bar: string; toast: string }> {
  return page.evaluate(() => {
    const host = document.querySelector('[data-vib-overlay]') as HTMLElement | null;
    const shadow = host?.shadowRoot;
    const badge = shadow?.querySelector('.badge') as HTMLElement | undefined;
    const bar = shadow?.querySelector('.bar') as HTMLElement | undefined;
    const toast = shadow?.querySelector('.toast') as HTMLElement | undefined;
    return {
      display: host?.style.display ?? 'missing',
      badge: badge && badge.style.display !== 'none' ? (badge.textContent ?? '') : '',
      bar: bar && bar.style.display !== 'none' ? (bar.textContent ?? '') : '',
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

async function keys(page: Page, sequence: string): Promise<void> {
  await page.keyboard.type(sequence);
}

// ---------------------------------------------------------------------------

test('Notion in-place adapter attaches, reports diagnostics and enters Normal mode', async () => {
  const page = await openFakeNotion();
  await focusBlock(page, 'block-1', 0);
  await expectBadge(page, 'NORMAL');
  expect((await overlayOf(page)).toast).toBe('');

  const diagnostics = await serviceWorker.evaluate(async (url) => {
    const tabs = await chrome.tabs.query({});
    const tab = tabs.find((candidate) => candidate.url === url);
    if (!tab?.id) return null;
    return chrome.tabs.sendMessage(tab.id, { type: 'vib:diagnostics' }, { frameId: 0 });
  }, NOTION_URL);
  expect(diagnostics?.ok).toBe(true);
  expect(diagnostics?.diagnostics?.supported).toBe(true);
  expect(diagnostics?.diagnostics?.adapter).toBe('notion');
});

test('Notion motions and within-block edits work against the block model', async () => {
  const page = await openFakeNotion();
  await setBlocks(page, [
    { id: 'block-title', type: 'page', text: 'Notion Test' },
    { id: 'block-1', type: 'text', text: 'hello world' },
    { id: 'block-2', type: 'text', text: 'second line' },
    { id: 'block-3', type: 'text', text: 'third line' },
  ]);
  await focusBlock(page, 'block-1', 0);
  await expectBadge(page, 'NORMAL');

  await keys(page, 'x');
  await expect.poll(() => notionText(page)).toBe('Notion Test\nello world\nsecond line\nthird line');
  await keys(page, 'u');
  await expect.poll(() => notionText(page)).toBe('Notion Test\nhello world\nsecond line\nthird line');
  await keys(page, 'dw');
  await expect.poll(() => notionText(page)).toBe('Notion Test\nworld\nsecond line\nthird line');
  await keys(page, 'cw');
  await expectBadge(page, 'INSERT');
  await page.keyboard.type('earth');
  await page.keyboard.press('Escape');
  await expectBadge(page, 'NORMAL');
  await expect.poll(() => notionText(page)).toBe('Notion Test\nearth\nsecond line\nthird line');
});

test('Notion linewise dd/yy/p, o/O block creation and J join preserve block structure', async () => {
  const page = await openFakeNotion();
  const initial = [
    { id: 'block-title', type: 'page', text: 'Title' },
    { id: 'block-1', type: 'text', text: 'one' },
    { id: 'block-2', type: 'text', text: 'two' },
    { id: 'block-3', type: 'text', text: 'three' },
  ];
  await setBlocks(page, initial);
  await focusBlock(page, 'block-1', 0);
  await expectBadge(page, 'NORMAL');

  await keys(page, 'dd');
  await expect.poll(() => notionText(page)).toBe('Title\ntwo\nthree');
  expect((await notionBlocks(page)).map((block) => block.id)).toEqual([
    'block-title',
    'block-2',
    'block-3',
  ]);

  await setBlocks(page, initial);
  await focusBlock(page, 'block-2', 0);
  await keys(page, 'yyp');
  await expect.poll(() => notionText(page)).toBe('Title\none\ntwo\ntwo\nthree');

  await setBlocks(page, initial);
  await focusBlock(page, 'block-1', 0);
  await keys(page, 'o');
  await expectBadge(page, 'INSERT');
  await page.keyboard.type('new');
  await page.keyboard.press('Escape');
  await expectBadge(page, 'NORMAL');
  await expect.poll(() => notionText(page)).toBe('Title\none\nnew\ntwo\nthree');
  expect((await notionBlocks(page)).filter((block) => block.text === 'three')[0]?.id).toBe(
    'block-3',
  );

  await setBlocks(page, initial);
  await focusBlock(page, 'block-2', 0);
  await keys(page, 'O');
  await expectBadge(page, 'INSERT');
  await page.keyboard.type('above');
  await page.keyboard.press('Escape');
  await expectBadge(page, 'NORMAL');
  await expect.poll(() => notionText(page)).toBe('Title\none\nabove\ntwo\nthree');
  expect((await notionBlocks(page)).filter((block) => block.text === 'two')[0]?.id).toBe(
    'block-2',
  );

  await setBlocks(page, initial);
  await focusBlock(page, 'block-1', 0);
  await keys(page, 'J');
  await expect.poll(() => notionText(page)).toBe('Title\none two\nthree');
  expect((await notionBlocks(page)).map((block) => block.id)).toEqual([
    'block-title',
    'block-1',
    'block-3',
  ]);
});

test('Notion visual line, text objects, counts and insert mode work', async () => {
  const page = await openFakeNotion();
  const initial = [
    { id: 'block-title', type: 'page', text: 'Title' },
    { id: 'block-1', type: 'text', text: 'first line' },
    { id: 'block-2', type: 'text', text: 'second line' },
    { id: 'block-3', type: 'text', text: 'third line' },
  ];
  await setBlocks(page, initial);
  await focusBlock(page, 'block-1', 0);
  await keys(page, 'Vjd');
  await expect.poll(() => notionText(page)).toBe('Title\nthird line');

  await setBlocks(page, initial);
  await focusBlock(page, 'block-1', 0);
  await keys(page, 'ciw');
  await expectBadge(page, 'INSERT');
  await page.keyboard.type('FIRST');
  await page.keyboard.press('Escape');
  await expectBadge(page, 'NORMAL');
  await expect.poll(() => notionText(page)).toBe('Title\nFIRST line\nsecond line\nthird line');

  await setBlocks(page, [
    { id: 'block-title', type: 'page', text: 'Title' },
    { id: 'block-1', type: 'text', text: 'say "hello world" now' },
  ]);
  await focusBlock(page, 'block-1', 0);
  await keys(page, 'di"');
  await expect.poll(() => notionText(page)).toBe('Title\nsay "" now');

  await setBlocks(page, [
    { id: 'block-title', type: 'page', text: 'Title' },
    { id: 'block-1', type: 'text', text: 'abcdef' },
  ]);
  await focusBlock(page, 'block-1', 0);
  await keys(page, '3x');
  await expect.poll(() => notionText(page)).toBe('Title\ndef');
  await keys(page, 'rZ');
  await expect.poll(() => notionText(page)).toBe('Title\nZef');
  await keys(page, '~');
  await expect.poll(() => notionText(page)).toBe('Title\nzef');
  await keys(page, 'u');
  await expect.poll(() => notionText(page)).toBe('Title\nZef');
  await page.keyboard.press('Control+r');
  await expect.poll(() => notionText(page)).toBe('Title\nzef');

  await setBlocks(page, [
    { id: 'block-title', type: 'page', text: 'Title' },
    { id: 'block-1', type: 'text', text: 'hello' },
  ]);
  await focusBlock(page, 'block-1', 0);
  await keys(page, 'i');
  await expectBadge(page, 'INSERT');
  await page.keyboard.type('AB');
  await page.keyboard.press('Escape');
  await expectBadge(page, 'NORMAL');
  await expect.poll(() => notionText(page)).toBe('Title\nABhello');
});

test('Notion visual-character cross-block delete, charwise put, o on last line and dot repeat', async () => {
  const page = await openFakeNotion();
  await setBlocks(page, [
    { id: 'block-title', type: 'page', text: 'Title' },
    { id: 'block-1', type: 'text', text: 'abc' },
    { id: 'block-2', type: 'text', text: 'def' },
    { id: 'block-3', type: 'text', text: 'ghi' },
  ]);
  await focusBlock(page, 'block-1', 0);
  await keys(page, 'vjd');
  await expect.poll(() => notionText(page)).toBe('Title\nef\nghi');

  await setBlocks(page, [
    { id: 'block-title', type: 'page', text: 'Title' },
    { id: 'block-1', type: 'text', text: 'abc def' },
    { id: 'block-2', type: 'text', text: 'xyz' },
  ]);
  await focusBlock(page, 'block-1', 0);
  await keys(page, 'yw');
  await keys(page, 'j');
  await keys(page, '0');
  await keys(page, 'p');
  await expect.poll(() => notionText(page)).toBe('Title\nabc def\nxabc yz');

  await setBlocks(page, [
    { id: 'block-title', type: 'page', text: 'Title' },
    { id: 'block-1', type: 'text', text: 'one' },
  ]);
  await focusBlock(page, 'block-1', 0);
  await keys(page, 'o');
  await expectBadge(page, 'INSERT');
  await page.keyboard.type('two');
  await page.keyboard.press('Escape');
  await expectBadge(page, 'NORMAL');
  await expect.poll(() => notionText(page)).toBe('Title\none\ntwo');

  // Dot repeat of a delete-word change.
  await setBlocks(page, [
    { id: 'block-title', type: 'page', text: 'Title' },
    { id: 'block-1', type: 'text', text: 'alpha beta gamma' },
  ]);
  await focusBlock(page, 'block-1', 0);
  await keys(page, 'dw');
  await expect.poll(() => notionText(page)).toBe('Title\nbeta gamma');
  await keys(page, '.');
  await expect.poll(() => notionText(page)).toBe('Title\ngamma');
});

test('Notion native Insert typing and multiline code-block leaves work', async () => {
  const page = await openFakeNotion();
  await setBlocks(page, [
    { id: 'block-title', type: 'page', text: 'Title' },
    { id: 'block-1', type: 'text', text: 'hello' },
  ]);
  await focusBlock(page, 'block-1', 0);
  await keys(page, 'i');
  await expectBadge(page, 'INSERT');
  // Let the selection setup settle so the browser inserts natively.
  await page.waitForTimeout(100);
  await page.keyboard.type('AB');
  await page.keyboard.press('Escape');
  await expectBadge(page, 'NORMAL');
  await expect.poll(() => notionText(page)).toBe('Title\nABhello');

  await keys(page, 'A');
  await expectBadge(page, 'INSERT');
  await page.waitForTimeout(100);
  await page.keyboard.type('!!');
  await page.keyboard.press('Escape');
  await expectBadge(page, 'NORMAL');
  await expect.poll(() => notionText(page)).toBe('Title\nABhello!!');

  await setBlocks(page, [
    { id: 'block-title', type: 'page', text: 'Title' },
    { id: 'block-code', type: 'text', text: 'line1\nline2\nline3' },
  ]);
  await focusBlock(page, 'block-code', 0);
  await expectBadge(page, 'NORMAL');
  await keys(page, 'j');
  await keys(page, 'x');
  await expect.poll(() => notionText(page)).toBe('Title\nline1\nine2\nline3');
  await keys(page, 'dd');
  await expect.poll(() => notionText(page)).toBe('Title\nline1\nline3');
});

test('Notion survives a leaf re-render and keeps the virtual cursor synced', async () => {
  const page = await openFakeNotion();
  await focusBlock(page, 'block-1', 0);
  await expectBadge(page, 'NORMAL');
  await keys(page, 'll');
  await page.evaluate(() => {
    (window as unknown as { __fakeNotion: FakeNotionApi }).__fakeNotion.forceRerender();
  });
  await keys(page, 'x');
  await expect.poll(() => notionText(page)).toBe('Notion Test\nhelo world\nsecond line\nthird line');
});

test('Notion panels and read-only pages show the scratch fallback hint', async () => {
  const page = await openFakeNotion();
  await page.locator('#sidebar-edit').click();
  await expect
    .poll(async () => (await overlayOf(page)).toast)
    .toContain('This Notion panel is not supported in place');
  expect((await overlayOf(page)).toast).toContain('Alt+Shift+E');

  await page.close();
  const readOnly = await openFakeNotion(`${NOTION_URL}?readonly=1`);
  await readOnly.locator('#page-root').click();
  await expect
    .poll(async () => (await overlayOf(readOnly)).toast)
    .toContain('Notion blocks are not editable in place here');
});

test('Notion global scratch shortcut opens without modifying the page', async () => {
  const page = await openFakeNotion();
  await focusBlock(page, 'block-1', 0);
  await expectBadge(page, 'NORMAL');
  const before = await notionText(page);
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
  expect(await notionText(page)).toBe(before);
});
