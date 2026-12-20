import { test, expect, type Page } from '@playwright/test';

/**
 * Phase 0 write-back spike.
 *
 * Each test proves the editing strategy we intend to use for a surface, and
 * records the behaviours that constrain the adapter design. Results are
 * summarised in DOCS.md § "Phase 0 spike results".
 */

async function openLab(page: Page) {
  await page.goto('/', { waitUntil: 'load' });
  await page.waitForFunction(
    () => window.__lab?.ready === true && Object.keys(window.__lab.models).length >= 5,
    null,
    { timeout: 15_000 },
  );
}

test.describe('T1 native controls', () => {
  test('input: execCommand insertText replaces selection and fires input', async ({ page }) => {
    await openLab(page);
    const result = await page.evaluate(() => {
      const input = document.querySelector<HTMLInputElement>('[data-surface="input-text"]')!;
      const events: string[] = [];
      const record = (event: Event) =>
        events.push(`${event.type}:${(event as InputEvent).inputType ?? ''}`);
      input.addEventListener('input', record);
      input.addEventListener('beforeinput', record);
      input.focus();
      input.setSelectionRange(0, 5);
      const ok = document.execCommand('insertText', false, 'HOWDY');
      input.removeEventListener('input', record);
      input.removeEventListener('beforeinput', record);
      return { ok, value: input.value, selection: [input.selectionStart, input.selectionEnd], events };
    });

    expect(result.ok).toBe(true);
    expect(result.value).toBe('HOWDY world');
    expect(result.selection).toEqual([5, 5]);
    // Scripted execCommand fires `input` only; it does not fire `beforeinput`.
    expect(result.events).toEqual(['input:insertText']);
  });

  test('password input: selection API and execCommand work', async ({ page }) => {
    await openLab(page);
    const result = await page.evaluate(() => {
      const input = document.querySelector<HTMLInputElement>('[data-surface="input-password"]')!;
      input.focus();
      input.setSelectionRange(0, 6);
      const ok = document.execCommand('insertText', false, 'NEW');
      return { ok, value: input.value };
    });

    expect(result).toEqual({ ok: true, value: 'NEW pass' });
  });

  test('number input: selection API is blocked by Chrome (documented non-goal)', async ({ page }) => {
    await openLab(page);
    const result = await page.evaluate(() => {
      const input = document.querySelector<HTMLInputElement>('[data-surface="input-number"]')!;
      input.focus();
      let read: unknown;
      let write: unknown;
      try {
        read = input.selectionStart;
      } catch (error) {
        read = `THROW ${(error as Error).name}`;
      }
      try {
        input.setSelectionRange(0, 2);
        write = 'ok';
      } catch (error) {
        write = `THROW ${(error as Error).name}`;
      }
      return { read, write };
    });

    expect(result.read).toBeNull();
    expect(result.write).toBe('THROW InvalidStateError');
  });

  test('textarea: execCommand replaces range, keeps newlines, fires input', async ({ page }) => {
    await openLab(page);
    const result = await page.evaluate(() => {
      const ta = document.querySelector<HTMLTextAreaElement>('[data-surface="textarea-plain"]')!;
      const events: string[] = [];
      const record = (event: Event) =>
        events.push(`${event.type}:${(event as InputEvent).inputType ?? ''}`);
      ta.addEventListener('input', record);
      ta.focus();
      ta.setSelectionRange(6, 10); // "line" on the first line
      const ok = document.execCommand('insertText', false, 'LINE');
      ta.removeEventListener('input', record);
      return { ok, value: ta.value, selection: [ta.selectionStart, ta.selectionEnd], events };
    });

    expect(result.ok).toBe(true);
    expect(result.value).toBe('first LINE\nsecond line\nthird line');
    expect(result.selection).toEqual([10, 10]);
    expect(result.events).toEqual(['input:insertText']);
  });

  test('wrapped textarea: selection API exposes logical offsets only, no line geometry', async ({ page }) => {
    await openLab(page);
    const result = await page.evaluate(() => {
      const ta = document.querySelector<HTMLTextAreaElement>('[data-surface="textarea-wrapped"]')!;
      return {
        length: ta.value.length,
        firstLineBreak: ta.value.indexOf('\n'),
        logicalLines: ta.value.split('\n').length,
        scrollHeight: ta.scrollHeight,
        clientHeight: ta.clientHeight,
      };
    });

    expect(result.firstLineBreak).toBeGreaterThan(80);
    expect(result.logicalLines).toBe(2);
    // Wrapped: content is taller than the box, but there is no API mapping an
    // offset to its visual row. Phase 2 needs a mirror element for j/k.
    expect(result.scrollHeight).toBeGreaterThan(result.clientHeight);
  });
});

test.describe('T1 React controlled input', () => {
  test('naive value write is reverted by React state; prototype setter + input syncs', async ({
    page,
  }) => {
    await openLab(page);
    const result = await page.evaluate(async () => {
      const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
      const el = document.querySelector<HTMLInputElement>('[data-surface="input-react"]')!;
      const state = () => document.querySelector('[data-testid="react-state"]')!.textContent;
      el.focus();
      const before = state();

      // Naive assignment: goes through React's instance value tracker.
      el.value = 'NAIVE';
      el.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(60);
      const afterNaive = { dom: el.value, state: state() };

      // Prototype setter: bypasses the tracker, then input event is seen as a change.
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(el, 'NATIVE');
      el.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(60);
      const afterNativeSetter = { dom: el.value, state: state() };

      return { before, afterNaive, afterNativeSetter };
    });

    expect(result.before).toBe('react text');
    expect(result.afterNaive).toEqual({ dom: 'NAIVE', state: 'react text' });
    expect(result.afterNativeSetter).toEqual({ dom: 'NATIVE', state: 'NATIVE' });
  });
});

test.describe('T2 contenteditable', () => {
  for (const surface of ['ce-plain', 'ce-plaintext'] as const) {
    test(`${surface}: focus, range selection, execCommand insertText`, async ({ page }) => {
      await openLab(page);
      const result = await page.evaluate((surfaceName) => {
        const root = document.querySelector<HTMLElement>(`[data-surface="${surfaceName}"]`)!;
        root.focus();
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        const first = walker.nextNode()!;
        const range = document.createRange();
        range.setStart(first, 0);
        range.setEnd(first, 5); // "first"
        const selection = window.getSelection()!;
        selection.removeAllRanges();
        selection.addRange(range);

        const events: string[] = [];
        const record = (event: Event) =>
          events.push(`${event.type}:${(event as InputEvent).inputType ?? ''}`);
        root.addEventListener('input', record);
        const ok = document.execCommand('insertText', false, 'FIRST');
        root.removeEventListener('input', record);
        return { ok, text: root.textContent, events };
      }, surface);

      expect(result.ok).toBe(true);
      expect(result.text).toContain('FIRST paragraph');
      expect(result.text).toContain('second paragraph');
      expect(result.events).toContain('input:insertText');
    });
  }
});

test.describe('T3 framework editors', () => {
  test('ProseMirror: DOM selection + execCommand insertText updates the model', async ({ page }) => {
    await openLab(page);
    const result = await page.evaluate(async () => {
      const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
      const view = window.__lab.editors.pm as {
        focus: () => void;
        dom: HTMLElement;
      };
      const host = document.querySelector<HTMLElement>('[data-surface="pm"]')!;
      view.focus();
      const textNode = host.querySelector('p')!.firstChild!;
      const range = document.createRange();
      range.setStart(textNode, 0);
      range.setEnd(textNode, 5);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      await sleep(20);
      const ok = document.execCommand('insertText', false, 'FIRST');
      await sleep(40);
      return { ok, model: window.__lab.models.pm!.getText(), dom: host.textContent };
    });

    expect(result.ok).toBe(true);
    expect(result.model).toBe('FIRST paragraphsecond paragraph');
    expect(result.dom).toContain('FIRST paragraph');
  });

  test('Lexical: DOM selection + execCommand insertText updates the model', async ({ page }) => {
    await openLab(page);
    const result = await page.evaluate(async () => {
      const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
      const root = document.querySelector<HTMLElement>('[data-surface="lexical"]')!;
      const editable = root.isContentEditable;
      root.focus();
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      const first = walker.nextNode()!;
      const range = document.createRange();
      range.setStart(first, 0);
      range.setEnd(first, 5);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      await sleep(20);
      const ok = document.execCommand('insertText', false, 'LEX');
      await sleep(120);
      return { editable, ok, model: window.__lab.models.lexical!.getText() };
    });

    expect(result.editable).toBe(true);
    expect(result.ok).toBe(true);
    expect(result.model).toBe('LEX paragraph\n\nsecond paragraph');
  });

  test('Lexical: beforeinput followed by execCommand is the safe recipe', async ({ page }) => {
    await openLab(page);
    const result = await page.evaluate(async () => {
      const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
      const root = document.querySelector<HTMLElement>('[data-surface="lexical"]')!;
      root.focus();
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      const first = walker.nextNode()!;
      const range = document.createRange();
      range.setStart(first, 0);
      range.setEnd(first, 5);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      await sleep(20);
      const before = new InputEvent('beforeinput', {
        inputType: 'insertText',
        data: 'BOTH',
        bubbles: true,
        cancelable: true,
      });
      const notPrevented = root.dispatchEvent(before);
      const ok = notPrevented ? document.execCommand('insertText', false, 'BOTH') : null;
      await sleep(120);
      return { notPrevented, ok, model: window.__lab.models.lexical!.getText() };
    });

    expect(result.notPrevented).toBe(true);
    expect(result.ok).toBe(true);
    expect(result.model).toBe('BOTH paragraph\n\nsecond paragraph');
  });

  test('Slate: execCommand alone does not update the model', async ({ page }) => {
    await openLab(page);
    const result = await page.evaluate(async () => {
      const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
      const editable = document.querySelector<HTMLElement>(
        '[data-surface="slate"] [contenteditable="true"]',
      )!;
      editable.focus();
      const walker = document.createTreeWalker(editable, NodeFilter.SHOW_TEXT);
      const first = walker.nextNode()!;
      const range = document.createRange();
      range.setStart(first, 0);
      range.setEnd(first, 5);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      await sleep(20);
      document.execCommand('insertText', false, 'WRONG');
      await sleep(60);
      return { model: window.__lab.models.slate!.getText() };
    });

    expect(result.model).toBe('first paragraph\nsecond paragraph');
  });

  test('Slate: click settle + DOM selection + cancelable beforeinput updates the model', async ({
    page,
  }) => {
    await openLab(page);
    const result = await page.evaluate(async () => {
      const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
      const editable = document.querySelector<HTMLElement>(
        '[data-surface="slate"] [contenteditable="true"]',
      )!;
      editable.focus();
      editable.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
      editable.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
      editable.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      const walker = document.createTreeWalker(editable, NodeFilter.SHOW_TEXT);
      const first = walker.nextNode()!;
      const range = document.createRange();
      range.setStart(first, 0);
      range.setEnd(first, 5);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      await sleep(30);
      const before = new InputEvent('beforeinput', {
        inputType: 'insertText',
        data: 'SLATE',
        bubbles: true,
        cancelable: true,
      });
      const notPrevented = editable.dispatchEvent(before);
      await sleep(60);
      return { notPrevented, model: window.__lab.models.slate!.getText() };
    });

    // Slate cancels beforeinput and applies the edit to its own model.
    expect(result.notPrevented).toBe(false);
    expect(result.model).toBe('SLATE paragraph\nsecond paragraph');
  });

  test('CodeMirror 6: DOM selection + execCommand insertText updates the document', async ({
    page,
  }) => {
    await openLab(page);
    const result = await page.evaluate(async () => {
      const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
      const host = document.querySelector<HTMLElement>('[data-surface="cm6"]')!;
      const view = window.__lab.editors.cm6 as { focus: () => void };
      view.focus();
      const line = host.querySelector('.cm-line')!;
      const textNode = line.firstChild!;
      const range = document.createRange();
      range.setStart(textNode, 0);
      range.setEnd(textNode, 5);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      await sleep(20);
      const ok = document.execCommand('insertText', false, 'CM6');
      await sleep(60);
      return { ok, model: window.__lab.models.cm6!.getText() };
    });

    expect(result.ok).toBe(true);
    expect(result.model).toBe('CM6 line\nsecond line\nthird line');
  });

  test('CodeMirror 6: transaction dispatch is the precise API path', async ({ page }) => {
    await openLab(page);
    const model = await page.evaluate(() => {
      const view = window.__lab.editors.cm6 as {
        dispatch: (spec: { changes: { from: number; to?: number; insert: string } }) => void;
      };
      view.dispatch({ changes: { from: 0, to: 5, insert: 'API' } });
      return window.__lab.models.cm6!.getText();
    });

    expect(model).toBe('API line\nsecond line\nthird line');
  });

  test('Monaco: not contenteditable; editor API edits the model', async ({ page }) => {
    await openLab(page);
    const result = await page.evaluate(async () => {
      const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
      const host = document.querySelector<HTMLElement>('[data-surface="monaco"]')!;
      const editor = window.__lab.editors.monaco as {
        executeEdits: (
          source: string,
          edits: {
            range: { startLineNumber: number; startColumn: number; endLineNumber: number; endColumn: number };
            text: string;
          }[],
        ) => boolean;
      };
      const info = {
        contentEditable: host.isContentEditable,
        hasHiddenTextarea: Boolean(host.querySelector('textarea')),
      };
      editor.executeEdits('spike', [
        {
          range: { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 6 },
          text: 'MONACO',
        },
      ]);
      await sleep(40);
      return { ...info, model: window.__lab.models.monaco!.getText() };
    });

    expect(result.contentEditable).toBe(false);
    expect(result.hasHiddenTextarea).toBe(true);
    expect(result.model).toBe('MONACO line\nsecond line\nthird line');
  });
});

test.describe('extra surfaces', () => {
  test('input inside shadow DOM', async ({ page }) => {
    await openLab(page);
    const result = await page.evaluate(() => {
      const host = document.querySelector<HTMLElement>('[data-testid="shadow-host"]')!;
      const input = host.shadowRoot!.querySelector<HTMLInputElement>('[data-surface="shadow-input"]')!;
      input.focus();
      input.setSelectionRange(0, 6);
      const ok = document.execCommand('insertText', false, 'SHADOW');
      return { ok, value: input.value };
    });

    expect(result).toEqual({ ok: true, value: 'SHADOW text' });
  });

  test('input inside same-origin iframe', async ({ page }) => {
    await openLab(page);
    const frame = page.frameLocator('[data-testid="lab-iframe"]');
    const input = frame.locator('[data-surface="iframe-input"]');
    const result = await input.evaluate((el) => {
      const input = el as HTMLInputElement;
      input.focus();
      input.setSelectionRange(0, 5);
      const ok = document.execCommand('insertText', false, 'FRAME');
      return { ok, value: input.value };
    });

    expect(result).toEqual({ ok: true, value: 'FRAME text' });
  });
});
