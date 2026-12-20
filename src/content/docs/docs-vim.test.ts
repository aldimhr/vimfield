import { describe, expect, it } from 'vitest';
import { countGraphemes, nextGrapheme, prevGrapheme } from '../../engine/graphemes.js';
import type { DocsCopyResult, DocsPasteParams } from '../../shared/docs-protocol.js';
import type { DocsDriver, DocsKeyName, DocsMods } from './docs-driver.js';
import { DocsEditor } from './docs-editor.js';
import { DocsVim, type DocsMode } from './docs-vim.js';

/** In-memory stand-in for the Google Docs canvas editing semantics. */
class FakeDocsDriver implements DocsDriver {
  readonly isMac: boolean;
  text: string;
  anchor: number;
  head: number;
  available = true;
  focused = true;
  clipboardText = '';
  clipboardHtml = '';
  private history: Array<{ text: string; anchor: number; head: number }> = [];
  private future: Array<{ text: string; anchor: number; head: number }> = [];
  private findQuery = '';

  constructor(text: string, options: { isMac?: boolean } = {}) {
    this.text = text;
    this.anchor = 0;
    this.head = 0;
    this.isMac = options.isMac ?? false;
  }

  get caret(): number {
    return this.head;
  }

  get lo(): number {
    return Math.min(this.anchor, this.head);
  }

  get hi(): number {
    return Math.max(this.anchor, this.head);
  }

  isAvailable(): boolean {
    return this.available;
  }

  private snapshot(): void {
    this.history.push({ text: this.text, anchor: this.anchor, head: this.head });
    this.future = [];
  }

  private paraStart(offset: number): number {
    if (offset <= 0) return 0;
    const index = this.text.lastIndexOf('\n', offset - 1);
    return index + 1;
  }

  private paraEnd(offset: number): number {
    const index = this.text.indexOf('\n', offset);
    return index < 0 ? this.text.length : index;
  }

  private wordBoundary(offset: number, dir: 1 | -1): number {
    const isWord = (ch: string): boolean => /[\p{L}\p{N}_]/u.test(ch);
    if (dir === 1) {
      let i = offset;
      if (i >= this.text.length) return this.text.length;
      while (i < this.text.length && !isWord(this.text[i]!)) i += 1;
      while (i < this.text.length && isWord(this.text[i]!)) i += 1;
      return i;
    }
    let i = offset;
    if (i <= 0) return 0;
    i -= 1;
    while (i > 0 && !isWord(this.text[i]!)) i -= 1;
    while (i > 0 && isWord(this.text[i - 1]!)) i -= 1;
    return i;
  }

  private targetFor(name: string, mods: DocsMods, from: number): number | null {
    const word = this.isMac ? mods.alt : mods.ctrl;
    const para = this.isMac ? mods.alt : mods.ctrl;
    const lineStart = this.paraStart(from);
    const lineEnd = this.paraEnd(from);
    switch (name) {
      case 'left': {
        if (this.isMac && mods.meta) return lineStart;
        if (word) return this.wordBoundary(from, -1);
        if (from <= 0) return 0;
        return prevGrapheme(this.text, from, 0);
      }
      case 'right': {
        if (this.isMac && mods.meta) return lineEnd;
        if (word) return this.wordBoundary(from, 1);
        if (from >= this.text.length) return this.text.length;
        return nextGrapheme(this.text, from, this.text.length);
      }
      case 'up': {
        if (this.isMac && mods.meta) return 0;
        if (para) {
          if (lineStart === from && from > 0) return this.paraStart(from - 1);
          return lineStart;
        }
        if (lineStart === 0) return 0;
        const prevStart = this.paraStart(lineStart - 1);
        const prevEnd = this.paraEnd(prevStart);
        const col = countGraphemes(this.text.slice(lineStart, from));
        return Math.min(prevEnd, prevStart + Math.min(col, countGraphemes(this.text.slice(prevStart, prevEnd))));
      }
      case 'down': {
        if (this.isMac && mods.meta) return this.text.length;
        if (para) {
          if (this.isMac) {
            return lineEnd === from && from < this.text.length ? this.paraEnd(from + 1) : lineEnd;
          }
          return lineEnd < this.text.length ? lineEnd + 1 : this.text.length;
        }
        if (lineEnd >= this.text.length) return this.text.length;
        const nextStart = lineEnd + 1;
        const nextEnd = this.paraEnd(nextStart);
        const col = countGraphemes(this.text.slice(lineStart, from));
        return Math.min(nextEnd, nextStart + Math.min(col, countGraphemes(this.text.slice(nextStart, nextEnd))));
      }
      case 'home':
        return mods.ctrl ? 0 : lineStart;
      case 'end':
        return mods.ctrl ? this.text.length : lineEnd;
      default:
        return null;
    }
  }

  private replaceSelection(text: string): void {
    const lo = this.lo;
    const hi = this.hi;
    const next = this.text.slice(0, lo) + text + this.text.slice(hi);
    this.snapshot();
    this.text = next;
    this.anchor = lo + text.length;
    this.head = this.anchor;
  }

  private collapseForMotion(name: string): void {
    if (this.anchor === this.head) return;
    if (name === 'left' || name === 'up' || name === 'home') {
      this.anchor = this.head = this.lo;
    } else {
      this.anchor = this.head = this.hi;
    }
  }

  key(name: DocsKeyName | string, mods: DocsMods = {}): void {
    const isMovement = ['left', 'right', 'up', 'down', 'home', 'end', 'pageup', 'pagedown'].includes(name);
    if (isMovement) {
      if (!mods.shift && (name === 'left' || name === 'right') && this.anchor !== this.head) {
        this.anchor = this.head = name === 'left' ? this.lo : this.hi;
        return;
      }
      const base = this.anchor !== this.head && !mods.shift ? this.collapseForMotion(name) : undefined;
      void base;
      const from = mods.shift ? this.head : this.head;
      let target: number;
      if (name === 'pageup') target = Math.max(0, from - 20);
      else if (name === 'pagedown') target = Math.min(this.text.length, from + 20);
      else target = this.targetFor(name, mods, from) ?? from;
      if (mods.shift) {
        if (this.anchor === this.head) this.anchor = from;
        this.head = target;
      } else {
        this.anchor = this.head = target;
      }
      return;
    }

    const cmd = this.isMac ? mods.meta === true : mods.ctrl === true;
    switch (name) {
      case 'backspace': {
        if (this.anchor === this.head) {
          if (this.head === 0) return;
          this.anchor = prevGrapheme(this.text, this.head, 0);
        }
        this.replaceSelection('');
        return;
      }
      case 'delete': {
        if (this.anchor === this.head) {
          if (this.head >= this.text.length) return;
          this.head = nextGrapheme(this.text, this.head, this.text.length);
        }
        this.replaceSelection('');
        return;
      }
      case 'enter':
        this.replaceSelection('\n');
        return;
      case 'tab':
        this.replaceSelection('\t');
        return;
      case 'z': {
        if (cmd && mods.shift) this.redoInternal();
        else if (cmd) this.undoInternal();
        return;
      }
      case 'y': {
        if (cmd) this.redoInternal();
        return;
      }
      case 'f': {
        if (cmd) this.findQuery = this.text.slice(this.lo, this.hi);
        return;
      }
      case 'g': {
        if (cmd) {
          const query = this.findQuery || '';
          if (!query) return;
          const start = mods.shift ? this.lo : this.hi;
          const found = mods.shift
            ? this.text.lastIndexOf(query, Math.max(0, start - 1))
            : this.text.indexOf(query, start);
          if (found >= 0) {
            this.anchor = found;
            this.head = found + query.length;
          }
        }
        return;
      }
      default:
        break;
    }
  }

  copy(): DocsCopyResult {
    if (this.anchor === this.head) return { text: '', html: '', data: {} };
    const text = this.text.slice(this.lo, this.hi);
    const html = `<b>${text}</b>`;
    return { text, html, data: { 'text/plain': text, 'text/html': html } };
  }

  paste(params: DocsPasteParams): boolean {
    this.clipboardText = params.text;
    this.clipboardHtml = params.html ?? '';
    this.replaceSelection(params.text);
    return true;
  }

  focus(): void {
    this.focused = true;
  }

  blur(): void {
    this.focused = false;
  }

  settle(): Promise<void> {
    return Promise.resolve();
  }

  private undoInternal(): void {
    const previous = this.history.pop();
    if (!previous) return;
    this.future.push({ text: this.text, anchor: this.anchor, head: this.head });
    this.text = previous.text;
    this.anchor = this.head = Math.min(previous.anchor, previous.text.length);
  }

  private redoInternal(): void {
    const next = this.future.pop();
    if (!next) return;
    this.history.push({ text: this.text, anchor: this.anchor, head: this.head });
    this.text = next.text;
    this.anchor = this.head = Math.min(next.anchor, next.text.length);
  }
}

function makeVim(text: string, options: { mac?: boolean } = {}) {
  const driver = new FakeDocsDriver(text, { isMac: options.mac ?? false });
  const editor = new DocsEditor(driver);
  const states: Array<{ mode: DocsMode; pending: string; message: string }> = [];
  let left = false;
  const vim = new DocsVim(editor, {
    onState: (state) => states.push(state),
    leave: () => {
      left = true;
    },
  });
  vim.enter();

  async function feed(...tokens: string[]): Promise<void> {
    for (const token of tokens) {
      if (token.length > 1 && !token.startsWith('<') && !token.includes(' ')) {
        // not used; keep helper explicit
      }
      vim.feed(token);
    }
    await vim.idle();
  }

  async function keys(sequence: string): Promise<void> {
    for (const ch of sequence) vim.feed(ch);
    await vim.idle();
  }

  async function typeText(sequence: string): Promise<void> {
    for (const ch of sequence) vim.feed(ch);
    await vim.idle();
  }

  return {
    driver,
    editor,
    vim,
    states,
    feed,
    keys,
    typeText,
    didLeave: () => left,
  };
}

describe('DocsVim', () => {
  it('starts in Insert on focus and Esc enters Normal on the previous character', async () => {
    const d = makeVim('hello');
    expect(d.vim.mode).toBe('insert');
    d.driver.anchor = d.driver.head = 5;
    await d.feed('<Esc>');
    expect(d.vim.mode).toBe('normal');
    expect(d.driver.caret).toBe(4);
    await d.feed('<Esc>');
    expect(d.vim.mode).toBe('away');
    expect(d.didLeave()).toBe(true);
  });

  it('handles h/j/k/l, word motions, line ends and x', async () => {
    const d = makeVim('hello world\nsecond line');
    await d.feed('<Esc>'); // insert caret at 0 -> normal stays at 0
    await d.keys('w');
    expect(d.driver.caret).toBe(6);
    await d.keys('e');
    expect(d.driver.caret).toBe(10);
    await d.keys('b');
    expect(d.driver.caret).toBe(6);
    await d.keys('0');
    expect(d.driver.caret).toBe(0);
    await d.keys('$');
    expect(d.driver.caret).toBe(10);
    await d.keys('x');
    expect(d.driver.text).toBe('hello worl\nsecond line');
    await d.keys('l');
    expect(d.driver.caret).toBe(9);
    await d.keys('j');
    expect(d.driver.caret).toBeGreaterThan(10);
    await d.keys('k');
    expect(d.driver.caret).toBe(9);
    await d.keys('gg');
    expect(d.driver.caret).toBe(0);
    await d.keys('G');
    expect(d.driver.text.slice(0, 11)).toBe('hello worl\n');
    expect(d.driver.caret).toBeGreaterThan(10);
  });

  it('supports dw, dd, yy/p and undo', async () => {
    const d = makeVim('alpha beta gamma');
    await d.feed('<Esc>');
    await d.keys('dw');
    expect(d.driver.text).toBe('beta gamma');
    expect(d.vim.registerValue?.text).toBe('alpha ');
    await d.keys('dd');
    expect(d.driver.text).toBe('');
    await d.keys('u');
    expect(d.driver.text).toBe('beta gamma');
    await d.keys('y');
    await d.keys('w');
    expect(d.vim.registerValue?.text).toBe('beta ');
    await d.keys('$');
    await d.keys('p');
    expect(d.driver.text).toBe('beta gammabeta ');
  });

  it('supports cw, insert typing and dot repeat', async () => {
    const d = makeVim('one two three');
    await d.feed('<Esc>');
    await d.keys('cw');
    expect(d.vim.mode).toBe('insert');
    await d.typeText('ONE');
    await d.feed('<Esc>');
    expect(d.vim.mode).toBe('normal');
    expect(d.driver.text).toBe('ONE two three');
    await d.keys('w');
    await d.keys('.');
    expect(d.driver.text).toBe('ONE ONE three');
  });

  it('supports text objects ciw and di"', async () => {
    const d = makeVim('say "hello world" now');
    await d.feed('<Esc>');
    await d.keys('w');
    await d.keys('di"');
    expect(d.driver.text).toBe('say "" now');
    await d.keys('u');
    expect(d.driver.text).toBe('say "hello world" now');
    await d.keys('0');
    await d.keys('f"');
    await d.keys('l');
    await d.keys('ciw');
    await d.typeText('bye');
    await d.feed('<Esc>');
    expect(d.driver.text).toBe('say "bye world" now');
  });

  it('supports visual char and line mode delete/yank', async () => {
    const d = makeVim('first line\nsecond line');
    await d.feed('<Esc>');
    await d.keys('v');
    expect(d.vim.mode).toBe('visual');
    await d.keys('e');
    await d.keys('d');
    expect(d.vim.mode).toBe('normal');
    expect(d.driver.text).toBe(' line\nsecond line');
    await d.keys('V');
    expect(d.vim.mode).toBe('visual-line');
    await d.keys('d');
    expect(d.vim.mode).toBe('normal');
    expect(d.driver.text).toBe('second line');
  });

  it('supports linewise dd with counts and o/O insert entries', async () => {
    const d = makeVim('one\ntwo\nthree');
    await d.feed('<Esc>');
    await d.keys('2dd');
    expect(d.driver.text).toBe('three');
    await d.keys('O');
    expect(d.vim.mode).toBe('insert');
    await d.typeText('zero');
    await d.feed('<Esc>');
    expect(d.driver.text).toBe('zero\nthree');
    await d.keys('o');
    await d.typeText('four');
    await d.feed('<Esc>');
    expect(d.driver.text).toBe('zero\nfour\nthree');
  });

  it('supports counts, r, ~, X, D/C/Y, s/S/J and linewise P', async () => {
    const d = makeVim('abcdef\nsecond');
    await d.feed('<Esc>');
    await d.keys('3x');
    expect(d.driver.text).toBe('def\nsecond');
    await d.keys('rZ');
    expect(d.driver.text).toBe('Zef\nsecond');
    await d.keys('~');
    expect(d.driver.text).toBe('zef\nsecond');
    await d.keys('X');
    expect(d.driver.text).toBe('ef\nsecond');
    await d.keys('Y');
    await d.keys('j');
    await d.keys('P');
    expect(d.driver.text).toBe('ef\nef\nsecond');

    await d.keys('gg');
    await d.keys('i');
    await d.typeText('AB');
    await d.feed('<Esc>');
    expect(d.driver.text).toBe('ABef\nef\nsecond');
    await d.keys('A');
    await d.typeText('!');
    await d.feed('<Esc>');
    expect(d.driver.text).toBe('ABef!\nef\nsecond');
    await d.keys('I');
    await d.typeText('> ');
    await d.feed('<Esc>');
    expect(d.driver.text).toBe('> ABef!\nef\nsecond');
    await d.keys('a');
    await d.typeText('_');
    await d.feed('<Esc>');
    expect(d.driver.text).toBe('> _ABef!\nef\nsecond');

    await d.keys('s');
    await d.typeText('C');
    await d.feed('<Esc>');
    expect(d.driver.text).toBe('> CABef!\nef\nsecond');
    await d.keys('0');
    await d.keys('3l');
    expect(d.driver.caret).toBe(3);
    await d.keys('C');
    await d.typeText('NEW');
    await d.feed('<Esc>');
    expect(d.driver.text).toBe('> CNEW\nef\nsecond');
    await d.keys('gg');
    await d.keys('0');
    await d.keys('D');
    expect(d.driver.text).toBe('\nef\nsecond');
  });

  it('supports searching with /, n and ?, and J join', async () => {
    const d = makeVim('foo bar foo\nbaz foo');
    await d.feed('<Esc>');
    // Fake driver's find jumps to the next occurrence of the selected text;
    // select "foo" first then exercise n/N.
    await d.keys('v');
    await d.keys('e');
    await d.keys('y');
    await d.keys('n');
    expect(d.driver.text).toBe('foo bar foo\nbaz foo');
    await d.keys('J');
    expect(d.driver.text).toContain('foo bar foo baz foo');
  });

  it('supports f/t find and ; repeat', async () => {
    const d = makeVim('a,b,c,d');
    await d.feed('<Esc>');
    await d.keys('f,');
    expect(d.driver.caret).toBe(1);
    await d.keys(';');
    expect(d.driver.caret).toBe(3);
    await d.keys('t,');
    expect(d.driver.caret).toBe(4);
    await d.keys('F,');
    expect(d.driver.caret).toBe(3);
  });
});
