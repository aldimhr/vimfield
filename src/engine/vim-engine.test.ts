import { describe, expect, it } from 'vitest';
import { VimEngine } from './vim-engine.js';
import type { EngineCommand, EngineResult, KeyEvent } from './types.js';

function make(text = '', cursor = 0): VimEngine {
  return new VimEngine({ text, cursor });
}

function send(engine: VimEngine, key: string, mods: Partial<KeyEvent> = {}): EngineResult {
  return engine.handleKey({ key, ...mods });
}

/** Feed literal characters one by one. */
function typeChars(engine: VimEngine, sequence: string): void {
  for (const ch of sequence) send(engine, ch);
}

/** Emulate native insert-mode typing followed by Escape (adapter contract). */
function typeInsert(engine: VimEngine, typed: string): EngineResult {
  expect(engine.mode).toBe('insert');
  const at = engine.cursor;
  const newText = engine.text.slice(0, at) + typed + engine.text.slice(at);
  return engine.finishInsert(newText, at + typed.length);
}

/** Miniature field adapter: applies engine commands to a virtual field. */
class Harness {
  text: string;
  caret: number;
  selection: { from: number; to: number } | null = null;
  yanks: { text: string; linewise: boolean }[] = [];
  lifecycle: string[] = [];
  bells = 0;
  engine: VimEngine;

  constructor(text: string, cursor = 0) {
    this.text = text;
    this.caret = cursor;
    this.engine = new VimEngine({ text, cursor });
  }

  press(key: string, mods: Partial<KeyEvent> = {}): void {
    if (this.engine.mode === 'insert') {
      if (key === 'Escape') {
        const result = this.engine.finishInsert(this.text, this.caret);
        this.apply(result.commands);
      } else if (key === 'Backspace') {
        if (this.caret > 0) {
          this.text = this.text.slice(0, this.caret - 1) + this.text.slice(this.caret);
          this.caret -= 1;
        }
      } else if ([...key].length === 1 && !mods.ctrlKey && !mods.metaKey && !mods.altKey) {
        this.text = this.text.slice(0, this.caret) + key + this.text.slice(this.caret);
        this.caret += key.length;
      }
      return;
    }
    const result = this.engine.handleKey({ key, ...mods });
    this.apply(result.commands);
  }

  type(sequence: string): void {
    for (const ch of sequence) this.press(ch);
  }

  private apply(commands: EngineCommand[]): void {
    for (const command of commands) {
      switch (command.type) {
        case 'replace':
          this.text =
            this.text.slice(0, command.from) + command.text + this.text.slice(command.to);
          break;
        case 'setCursor':
          this.caret = command.offset;
          this.selection = null;
          break;
        case 'select':
          this.selection = { from: command.from, to: command.to };
          this.caret = command.cursor;
          break;
        case 'enterInsert':
          this.caret = command.offset;
          this.selection = null;
          break;
        case 'yank':
          this.yanks.push({ text: command.text, linewise: command.linewise });
          break;
        case 'leave':
        case 'scratch':
        case 'help':
          this.lifecycle.push(command.type);
          break;
        case 'status':
          this.lifecycle.push(`status:${command.text}`);
          break;
        case 'bell':
          this.bells += 1;
          break;
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Motions
// ---------------------------------------------------------------------------

describe('horizontal motions', () => {
  it('h/l move by grapheme on the line', () => {
    const e = make('hello', 0);
    typeChars(e, 'l');
    expect(e.cursor).toBe(1);
    typeChars(e, '3l');
    expect(e.cursor).toBe(4);
    typeChars(e, 'h');
    expect(e.cursor).toBe(3);
    typeChars(e, '9l');
    expect(e.cursor).toBe(4);
    typeChars(e, '99h');
    expect(e.cursor).toBe(0);
  });

  it('0, ^ and $ jump within the line', () => {
    const e = make('  hello  ', 5);
    typeChars(e, '0');
    expect(e.cursor).toBe(0);
    typeChars(e, '^');
    expect(e.cursor).toBe(2);
    typeChars(e, '$');
    expect(e.cursor).toBe(8);
  });

  it('does not move past line boundaries with h/l', () => {
    const e = make('ab\ncd', 1);
    typeChars(e, 'l');
    expect(e.cursor).toBe(1);
    typeChars(e, '0');
    typeChars(e, 'h');
    expect(e.cursor).toBe(0);
  });

  it('supports arrow keys', () => {
    const e = make('abc', 1);
    send(e, 'ArrowRight');
    expect(e.cursor).toBe(2);
    send(e, 'ArrowLeft');
    expect(e.cursor).toBe(1);
  });
});

describe('vertical motions', () => {
  it('j/k preserve the desired column across shorter lines', () => {
    const e = make('long line here\nab\nthird line', 5);
    typeChars(e, 'j');
    expect(e.cursor).toBe(16); // last char of "ab"
    typeChars(e, 'j');
    expect(e.cursor).toBe(23); // column 5 of "third line" (the space)
    typeChars(e, 'k');
    expect(e.cursor).toBe(16);
    typeChars(e, 'k');
    expect(e.cursor).toBe(5);
  });

  it('j/k clamp at the first and last line', () => {
    const e = make('one\ntwo', 0);
    typeChars(e, 'k');
    expect(e.cursor).toBe(0);
    typeChars(e, 'j');
    expect(e.cursor).toBe(4);
    typeChars(e, 'j');
    expect(e.cursor).toBe(4);
  });

  it('counts: 3j and 2k', () => {
    const e = make('a\nb\nc\nd', 0);
    typeChars(e, '3j');
    expect(e.cursor).toBe(6);
    typeChars(e, '2k');
    expect(e.cursor).toBe(2);
  });

  it('empty lines keep position 0', () => {
    const e = make('abc\n\ndef', 2);
    typeChars(e, 'j');
    expect(e.cursor).toBe(4); // empty line starts at 4
    typeChars(e, 'j');
    expect(e.cursor).toBe(7); // column 2 of "def"
  });
});

describe('word motions', () => {
  it('w/b/e with punctuation', () => {
    const e = make('foo.bar baz', 0);
    typeChars(e, 'w');
    expect(e.cursor).toBe(3); // "."
    typeChars(e, 'w');
    expect(e.cursor).toBe(4); // "bar"
    typeChars(e, 'w');
    expect(e.cursor).toBe(8); // "baz"
    typeChars(e, 'w');
    expect(e.cursor).toBe(10); // last char of the final word
    typeChars(e, 'b');
    expect(e.cursor).toBe(8);
    typeChars(e, 'b');
    expect(e.cursor).toBe(4);
    typeChars(e, 'e');
    expect(e.cursor).toBe(6);
  });

  it('W/B/E treat non-whitespace as WORDs', () => {
    const e = make('foo.bar baz', 0);
    typeChars(e, 'W');
    expect(e.cursor).toBe(8);
    typeChars(e, 'B');
    expect(e.cursor).toBe(0);
    typeChars(e, 'E');
    expect(e.cursor).toBe(6);
  });

  it('w skips to next line and stops on empty lines', () => {
    const e = make('one\n\ntwo', 0);
    typeChars(e, 'w');
    expect(e.cursor).toBe(4); // empty line
    typeChars(e, 'w');
    expect(e.cursor).toBe(5); // "two"
  });

  it('b skips back to empty lines and word starts', () => {
    const e = make('one\n\ntwo', 5);
    typeChars(e, 'b');
    expect(e.cursor).toBe(4);
    typeChars(e, 'b');
    expect(e.cursor).toBe(0);
  });

  it('w/b keep going across short lines and indentation', () => {
    const e = make('foo\n  bar', 0);
    typeChars(e, 'w');
    expect(e.cursor).toBe(6); // "bar" first non-blank
    typeChars(e, 'b');
    expect(e.cursor).toBe(0);
  });

  it('e from whitespace finds end of next word', () => {
    const e = make('foo   bar', 3);
    typeChars(e, 'e');
    expect(e.cursor).toBe(8);
  });

  it('counts repeat word motions', () => {
    const e = make('one two three four', 0);
    typeChars(e, '2w');
    expect(e.cursor).toBe(8); // "three"
    typeChars(e, '2b');
    expect(e.cursor).toBe(0);
  });
});

describe('document motions', () => {
  it('gg and G go to first non-blank of first/last line', () => {
    const e = make('  one\ntwo\n  three', 4);
    typeChars(e, 'G');
    expect(e.cursor).toBe(12); // "three" starts at 12
    typeChars(e, 'gg');
    expect(e.cursor).toBe(2);
  });

  it('3G and 2gg jump to a specific line', () => {
    const e = make('a\nb\nc\nd', 0);
    typeChars(e, '3G');
    expect(e.cursor).toBe(4);
    typeChars(e, '2gg');
    expect(e.cursor).toBe(2);
  });
});

describe('find/till motions', () => {
  it('f, F, t, T and ; ,', () => {
    const e = make('a b a b a', 0);
    typeChars(e, 'fa');
    expect(e.cursor).toBe(4);
    typeChars(e, ';');
    expect(e.cursor).toBe(8);
    typeChars(e, ',');
    expect(e.cursor).toBe(4);
    typeChars(e, 'Fa');
    expect(e.cursor).toBe(0);
    typeChars(e, 'ta');
    expect(e.cursor).toBe(3);
    typeChars(e, 'Fa');
    expect(e.cursor).toBe(0);
    typeChars(e, '2fa');
    expect(e.cursor).toBe(8);
  });

  it('T lands after the character', () => {
    const e = make('a b a b a', 8);
    typeChars(e, 'Ta');
    expect(e.cursor).toBe(5);
  });

  it('failed find rings the bell and does not move', () => {
    const e = make('abc', 1);
    const result = send(e, 'f');
    expect(result.commands).toEqual([]);
    const missing = send(e, 'z');
    expect(missing.commands).toEqual([{ type: 'bell' }]);
    expect(e.cursor).toBe(1);
  });

  it('t to the adjacent character is a failed motion', () => {
    const e = make('ax', 1);
    const result = send(e, 't');
    expect(result.commands).toEqual([]);
    const adjacent = send(e, 'x');
    expect(adjacent.commands).toEqual([{ type: 'bell' }]);
    expect(e.cursor).toBe(1);
  });
});

describe('paragraph and bracket motions', () => {
  const text = 'one\ntwo\n\nfour\nfive';

  it('} moves to the next blank line and { back', () => {
    const e = make(text, 0);
    typeChars(e, '}');
    expect(e.cursor).toBe(8);
    typeChars(e, '{');
    expect(e.cursor).toBe(0);
  });

  it('} with no following blank line goes to end of file', () => {
    const e = make(text, 8);
    typeChars(e, '}');
    expect(e.cursor).toBe(text.length - 1);
  });

  it('% jumps to the matching bracket', () => {
    const e = make('foo(bar[baz]qux)end', 3);
    typeChars(e, '%');
    expect(e.cursor).toBe(15);
    typeChars(e, '%');
    expect(e.cursor).toBe(3);
  });

  it('% handles nesting and backward search', () => {
    const e = make('foo(bar[baz]qux)end', 11); // on ']'
    typeChars(e, '%');
    expect(e.cursor).toBe(7);
    typeChars(e, '8l'); // move to ')'
    typeChars(e, '%');
    expect(e.cursor).toBe(3);
  });

  it('% fails when no bracket is on the line', () => {
    const e = make('plain text', 0);
    const result = send(e, '%');
    expect(result.commands).toEqual([{ type: 'bell' }]);
    expect(e.cursor).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Operators & text objects
// ---------------------------------------------------------------------------

describe('operators', () => {
  it('dw deletes word and trailing whitespace', () => {
    const e = make('hello world', 0);
    typeChars(e, 'dw');
    expect(e.text).toBe('world');
    expect(e.cursor).toBe(0);
    expect(e.state.register).toEqual({ text: 'hello ', linewise: false });
  });

  it('de is inclusive of the word end', () => {
    const e = make('hello world', 0);
    typeChars(e, 'de');
    expect(e.text).toBe(' world');
    expect(e.cursor).toBe(0);
  });

  it('dw on the last word of a line does not join lines', () => {
    const e = make('foo bar\nbaz', 4);
    typeChars(e, 'dw');
    expect(e.text).toBe('foo \nbaz');
    expect(e.cursor).toBe(3); // on the trailing space before the line break
  });

  it('cw on a word acts like ce (trailing space kept)', () => {
    const e = make('hello world', 0);
    typeChars(e, 'cw');
    expect(e.mode).toBe('insert');
    expect(e.text).toBe(' world');
    expect(e.cursor).toBe(0);
    typeInsert(e, 'hi');
    expect(e.text).toBe('hi world');
    expect(e.cursor).toBe(1);
    expect(e.state.register).toEqual({ text: 'hello', linewise: false });
  });

  it('cw from whitespace deletes the whitespace run', () => {
    const e = make('foo   bar', 3);
    typeChars(e, 'cw');
    expect(e.text).toBe('foobar');
    expect(e.cursor).toBe(3);
    typeInsert(e, 'X');
    expect(e.text).toBe('fooXbar');
  });

  it('d$ / D delete to end of line inclusively', () => {
    const e = make('hello world', 6);
    typeChars(e, 'd$');
    expect(e.text).toBe('hello ');
    expect(e.cursor).toBe(5);
    const e2 = make('hello world', 6);
    typeChars(e2, 'D');
    expect(e2.text).toBe('hello ');
  });

  it('C changes to end of line', () => {
    const e = make('hello world', 6);
    typeChars(e, 'C');
    expect(e.text).toBe('hello ');
    expect(e.mode).toBe('insert');
    typeInsert(e, 'there');
    expect(e.text).toBe('hello there');
    expect(e.cursor).toBe(10);
  });

  it('dd deletes the current line and moves to the next line', () => {
    const e = make('one\ntwo\nthree', 5);
    typeChars(e, 'dd');
    expect(e.text).toBe('one\nthree');
    expect(e.cursor).toBe(4);
    expect(e.state.register).toEqual({ text: 'two\n', linewise: true });
  });

  it('dd on the last line removes the preceding newline', () => {
    const e = make('one\ntwo', 4);
    typeChars(e, 'dd');
    expect(e.text).toBe('one');
    expect(e.cursor).toBe(0);
    expect(e.state.register).toEqual({ text: 'two\n', linewise: true });
  });

  it('2dd deletes two lines', () => {
    const e = make('a\nb\nc\nd', 0);
    typeChars(e, '2dd');
    expect(e.text).toBe('c\nd');
    expect(e.cursor).toBe(0);
  });

  it('dj / dk are linewise', () => {
    const e = make('a\nb\nc\nd', 0);
    typeChars(e, 'dj');
    expect(e.text).toBe('c\nd');
    const e2 = make('a\nb\nc\nd', 2);
    typeChars(e2, 'dk');
    expect(e2.text).toBe('c\nd');
  });

  it('dG and dgg delete whole ranges', () => {
    const e = make('a\nb\nc', 0);
    typeChars(e, 'dG');
    expect(e.text).toBe('');
    const e2 = make('a\nb\nc', 4);
    typeChars(e2, 'dgg');
    expect(e2.text).toBe('');
  });

  it('2d3w multiplies counts', () => {
    const e = make('a b c d e f g h', 0);
    typeChars(e, '2d3w');
    expect(e.text).toBe('g h');
  });

  it('dfx is inclusive, dtx excludes the target', () => {
    const e = make('abcabc', 0);
    typeChars(e, 'dfa');
    expect(e.text).toBe('bc');
    const e2 = make('a b a', 0);
    typeChars(e2, 'dta');
    expect(e2.text).toBe('a');
  });

  it('dFx and dTx work backward', () => {
    const e = make('abcabc', 5);
    typeChars(e, 'dFa');
    expect(e.text).toBe('abc');
    const e2 = make('a b a b a', 8);
    typeChars(e2, 'dTa');
    expect(e2.text).toBe('a b a');
  });

  it('d% deletes through the matching bracket', () => {
    const e = make('foo(bar)baz', 3);
    typeChars(e, 'd%');
    expect(e.text).toBe('foobaz');
  });

  it('d0 and d^ delete backward to line start', () => {
    const e = make('hello world', 6);
    typeChars(e, 'd0');
    expect(e.text).toBe('world');
    const e2 = make('  hello', 4);
    typeChars(e2, 'd^');
    expect(e2.text).toBe('  llo');
  });

  it('d} deletes to the next blank line', () => {
    const e = make('one\ntwo\n\nfour', 0);
    typeChars(e, 'd}');
    expect(e.text).toBe('\nfour');
  });

  it('yy/Y yank linewise without moving the cursor', () => {
    const e = make('one\ntwo\nthree', 5);
    typeChars(e, 'yy');
    expect(e.state.register).toEqual({ text: 'two\n', linewise: true });
    expect(e.cursor).toBe(5);
    expect(e.text).toBe('one\ntwo\nthree');
    const e2 = make('one\ntwo', 1);
    typeChars(e2, 'Y');
    expect(e2.state.register).toEqual({ text: 'one\n', linewise: true });
    expect(e2.cursor).toBe(1);
  });

  it('yw yanks the word including trailing space', () => {
    const e = make('hello world', 0);
    typeChars(e, 'yw');
    expect(e.state.register).toEqual({ text: 'hello ', linewise: false });
    expect(e.cursor).toBe(0);
  });

  it('yb moves the cursor to the start of the range', () => {
    const e = make('hello world', 6);
    typeChars(e, 'yb');
    expect(e.state.register).toEqual({ text: 'hello ', linewise: false });
    expect(e.cursor).toBe(0);
  });
});

describe('text objects', () => {
  it('iw / aw on a word', () => {
    const e = make('hello world', 2);
    typeChars(e, 'diw');
    expect(e.text).toBe(' world');
    const e2 = make('hello world', 2);
    typeChars(e2, 'daw');
    expect(e2.text).toBe('world');
  });

  it('iw on whitespace selects whitespace', () => {
    const e = make('foo   bar', 4);
    typeChars(e, 'diw');
    expect(e.text).toBe('foobar');
  });

  it('aw on the last word includes leading whitespace', () => {
    const e = make('hello world', 8);
    typeChars(e, 'daw');
    expect(e.text).toBe('hello');
  });

  it('aW works with WORDs', () => {
    const e = make('foo.bar baz', 1);
    typeChars(e, 'daW');
    expect(e.text).toBe('baz');
  });

  it('i( and a( with nesting', () => {
    const e = make('f(a(b)c)d', 4);
    typeChars(e, 'di(');
    expect(e.text).toBe('f(a()c)d');
    const e2 = make('f(a(b)c)d', 4);
    typeChars(e2, 'da(');
    expect(e2.text).toBe('f(ac)d');
  });

  it('ib / iB / i[ / i< aliases', () => {
    const e = make('x={a:[1,2]}', 8);
    typeChars(e, 'di[');
    expect(e.text).toBe('x={a:[]}');
    const e2 = make('x={a:[1,2]}', 5);
    typeChars(e2, 'diB');
    expect(e2.text).toBe('x={}');
    const e3 = make('a<hello>b', 4);
    typeChars(e3, 'di<');
    expect(e3.text).toBe('a<>b');
  });

  it('i" / a" find the quoted string on the line', () => {
    const e = make('hello "world" end', 9);
    typeChars(e, 'di"');
    expect(e.text).toBe('hello "" end');
    const e2 = make('hello "world" end', 9);
    typeChars(e2, 'da"');
    expect(e2.text).toBe('hello  end');
  });

  it("quotes: i' and i`", () => {
    const e = make("let s = 'abc';", 11);
    typeChars(e, "di'");
    expect(e.text).toBe("let s = '';");
    const e2 = make('run `cmd` now', 6);
    typeChars(e2, 'di`');
    expect(e2.text).toBe('run `` now');
  });

  it('quotes search forward on the line when cursor is before them', () => {
    const e = make('x = "hello";', 0);
    typeChars(e, 'di"');
    expect(e.text).toBe('x = "";');
  });

  it('ip selects the paragraph lines', () => {
    const e = make('one\ntwo\n\nfour\nfive', 5);
    typeChars(e, 'dip');
    expect(e.text).toBe('\nfour\nfive');
  });

  it('ap includes trailing blank lines', () => {
    const e = make('one\ntwo\n\nfour\nfive', 5);
    typeChars(e, 'dap');
    expect(e.text).toBe('four\nfive');
  });

  it('ap includes the following paragraph when on blank lines', () => {
    const e = make('one\ntwo\n\nfour\nfive', 8);
    typeChars(e, 'dap');
    expect(e.text).toBe('one\ntwo');
  });

  it('ap on the last paragraph includes leading blank lines', () => {
    const e = make('one\n\ntwo', 5);
    typeChars(e, 'dap');
    expect(e.text).toBe('one');
  });

  it('text object with change enters insert', () => {
    const e = make('foo "bar" baz', 6);
    typeChars(e, 'ci"');
    expect(e.mode).toBe('insert');
    expect(e.text).toBe('foo "" baz');
    expect(e.cursor).toBe(5);
    typeInsert(e, 'qux');
    expect(e.text).toBe('foo "qux" baz');
    expect(e.cursor).toBe(7);
  });

  it('missing text object rings the bell', () => {
    const e = make('no quotes here', 3);
    typeChars(e, 'di"');
    expect(e.text).toBe('no quotes here');
    expect(e.mode).toBe('normal');
  });
});

// ---------------------------------------------------------------------------
// Simple edits, paste, join, insert entry
// ---------------------------------------------------------------------------

describe('simple edits', () => {
  it('x / X / counts', () => {
    const e = make('abc', 1);
    typeChars(e, 'x');
    expect(e.text).toBe('ac');
    expect(e.cursor).toBe(1);
    const e2 = make('abcdef', 1);
    typeChars(e2, '3x');
    expect(e2.text).toBe('aef');
    const e3 = make('abc', 2);
    typeChars(e3, 'X');
    expect(e3.text).toBe('ac');
    expect(e3.cursor).toBe(1);
  });

  it('x on an empty line is a no-op', () => {
    const e = make('a\n\nb', 2);
    const result = send(e, 'x');
    expect(e.text).toBe('a\n\nb');
    expect(result.commands).toEqual([{ type: 'bell' }]);
  });

  it('s substitutes characters and enters insert', () => {
    const e = make('abc', 1);
    typeChars(e, 's');
    expect(e.mode).toBe('insert');
    expect(e.text).toBe('ac');
    typeInsert(e, 'X');
    expect(e.text).toBe('aXc');
    expect(e.cursor).toBe(1);
    expect(e.state.register).toEqual({ text: 'b', linewise: false });
  });

  it('S changes whole lines', () => {
    const e = make('one\ntwo\nthree', 5);
    typeChars(e, 'S');
    expect(e.mode).toBe('insert');
    expect(e.text).toBe('one\n\nthree');
    expect(e.cursor).toBe(4);
    typeInsert(e, 'X');
    expect(e.text).toBe('one\nX\nthree');
    expect(e.cursor).toBe(4);
  });

  it('2S changes two lines into one empty line', () => {
    const e = make('one\ntwo\nthree', 1);
    typeChars(e, '2S');
    expect(e.text).toBe('\nthree');
    expect(e.mode).toBe('insert');
    typeInsert(e, 'X');
    expect(e.text).toBe('X\nthree');
  });

  it('r replaces one or several graphemes', () => {
    const e = make('abc', 1);
    typeChars(e, 'rX');
    expect(e.text).toBe('aXc');
    expect(e.cursor).toBe(1);
    expect(e.mode).toBe('normal');
    const e2 = make('abcd', 0);
    typeChars(e2, '3rx');
    expect(e2.text).toBe('xxxd');
    expect(e2.cursor).toBe(0);
  });

  it('r with too large a count rings the bell and changes nothing', () => {
    const e = make('abc', 1);
    typeChars(e, '3r');
    const result = send(e, 'X');
    expect(result.commands).toEqual([{ type: 'bell' }]);
    expect(e.text).toBe('abc');
  });
});

describe('paste and join', () => {
  it('p / P charwise', () => {
    const e = make('hello world', 0);
    typeChars(e, 'yw');
    expect(e.state.register).toEqual({ text: 'hello ', linewise: false });

    const h = new Harness('hello world', 0);
    h.type('yw');
    h.type('p');
    expect(h.text).toBe('hhello ello world');
    expect(h.caret).toBe(6);

    const h2 = new Harness('hello world', 0);
    h2.type('yw');
    h2.type('P');
    expect(h2.text).toBe('hello hello world');
    expect(h2.caret).toBe(5);
  });

  it('p / P linewise', () => {
    const h = new Harness('one\ntwo', 4);
    h.type('yyp');
    expect(h.text).toBe('one\ntwo\ntwo');
    expect(h.caret).toBe(8);

    const h2 = new Harness('one\ntwo', 5);
    h2.type('yyP');
    expect(h2.text).toBe('one\ntwo\ntwo');
    expect(h2.caret).toBe(4);

    const h3 = new Harness('one\ntwo', 1);
    h3.type('yyp');
    expect(h3.text).toBe('one\none\ntwo');
    expect(h3.caret).toBe(4);
  });

  it('3p repeats the register', () => {
    const e = make('ab', 0);
    typeChars(e, 'yl');
    expect(e.state.register).toEqual({ text: 'a', linewise: false });
    typeChars(e, '3p');
    expect(e.text).toBe('aaaa b'.replace(' ', ''));
    expect(e.text).toBe('aaaab');
  });

  it('p without a register rings the bell', () => {
    const e = make('abc', 0);
    const result = send(e, 'p');
    expect(result.commands).toEqual([{ type: 'bell' }]);
    expect(e.text).toBe('abc');
  });

  it('J joins lines with a space and moves to the join', () => {
    const h = new Harness('first\nsecond\nthird', 0);
    h.type('J');
    expect(h.text).toBe('first second\nthird');
    expect(h.caret).toBe(5);
  });

  it('J does not add a space after whitespace or before )', () => {
    const e = make('foo \nbar', 0);
    typeChars(e, 'J');
    expect(e.text).toBe('foo bar');
    const e2 = make('foo\n)bar', 0);
    typeChars(e2, 'J');
    expect(e2.text).toBe('foo)bar');
  });

  it('3J joins three lines', () => {
    const e = make('a\nb\nc\nd', 0);
    typeChars(e, '3J');
    expect(e.text).toBe('a b c\nd');
    expect(e.cursor).toBe(3);
  });

  it('J on the last line rings the bell', () => {
    const e = make('only', 0);
    const result = send(e, 'J');
    expect(result.commands).toEqual([{ type: 'bell' }]);
  });
});

describe('insert entry commands', () => {
  it('i and a enter insert at the right offsets', () => {
    const e = make('abc', 1);
    const result = send(e, 'i');
    expect(result.commands).toEqual([{ type: 'enterInsert', offset: 1 }]);
    typeInsert(e, 'X');
    expect(e.text).toBe('aXbc');
    expect(e.cursor).toBe(1);

    const e2 = make('abc', 1);
    typeChars(e2, 'a');
    expect(e2.cursor).toBe(2);
    typeInsert(e2, 'X');
    expect(e2.text).toBe('abXc');
    expect(e2.cursor).toBe(2);
  });

  it('I and A enter insert at first non-blank / end of line', () => {
    const e = make('  abc', 4);
    typeChars(e, 'I');
    expect(e.cursor).toBe(2);
    typeInsert(e, 'X');
    expect(e.text).toBe('  Xabc');

    const e2 = make('abc', 0);
    typeChars(e2, 'A');
    expect(e2.cursor).toBe(3);
    typeInsert(e2, '!');
    expect(e2.text).toBe('abc!');
    expect(e2.cursor).toBe(3);
  });

  it('o opens a line below and enters insert', () => {
    const e = make('abc\ndef', 1);
    const result = send(e, 'o');
    expect(result.commands[0]).toMatchObject({ type: 'replace', from: 4, to: 4, text: '\n' });
    expect(result.commands[1]).toEqual({ type: 'enterInsert', offset: 4 });
    expect(e.text).toBe('abc\n\ndef');
    typeInsert(e, 'new');
    expect(e.text).toBe('abc\nnew\ndef');
    expect(e.cursor).toBe(6);
  });

  it('o on the last line without trailing newline appends a line', () => {
    const e = make('abc', 0);
    typeChars(e, 'o');
    expect(e.text).toBe('abc\n');
    expect(e.cursor).toBe(4);
    typeInsert(e, 'def');
    expect(e.text).toBe('abc\ndef');
    expect(e.cursor).toBe(6);
  });

  it('O opens a line above', () => {
    const e = make('abc\ndef', 5);
    typeChars(e, 'O');
    expect(e.text).toBe('abc\n\ndef');
    expect(e.cursor).toBe(4);
    typeInsert(e, 'new');
    expect(e.text).toBe('abc\nnew\ndef');
    expect(e.cursor).toBe(6);
  });

  it('3o opens three lines', () => {
    const e = make('abc', 0);
    typeChars(e, '3o');
    expect(e.text).toBe('abc\n\n\n');
    expect(e.cursor).toBe(4);
  });
});

// ---------------------------------------------------------------------------
// Visual mode
// ---------------------------------------------------------------------------

describe('visual mode', () => {
  it('v enters visual with a one-character selection', () => {
    const e = make('hello world', 0);
    const result = send(e, 'v');
    expect(e.mode).toBe('visual');
    expect(result.commands).toEqual([
      { type: 'select', from: 0, to: 1, cursor: 0, linewise: false },
    ]);
  });

  it('motions extend the selection and d deletes it', () => {
    const e = make('hello world', 0);
    typeChars(e, 'vll');
    expect(e.selectionRange()).toEqual({ from: 0, to: 3 });
    const result = send(e, 'd');
    expect(e.text).toBe('lo world');
    expect(e.cursor).toBe(0);
    expect(e.mode).toBe('normal');
    expect(e.state.register).toEqual({ text: 'hel', linewise: false });
    expect(result.commands.some((c) => c.type === 'yank')).toBe(true);
  });

  it('vw extends to and includes the first char of the next word', () => {
    const e = make('hello world', 0);
    typeChars(e, 'vw');
    expect(e.selectionRange()).toEqual({ from: 0, to: 7 });
    typeChars(e, 'e');
    expect(e.selectionRange()).toEqual({ from: 0, to: 11 });
  });

  it('v + text object selects the object and y yanks it', () => {
    const e = make('hello world', 0);
    typeChars(e, 'viw');
    expect(e.selectionRange()).toEqual({ from: 0, to: 5 });
    typeChars(e, 'y');
    expect(e.state.register).toEqual({ text: 'hello', linewise: false });
    expect(e.cursor).toBe(0);
    expect(e.mode).toBe('normal');
  });

  it('V selects whole lines and d deletes them', () => {
    const e = make('one\ntwo\nthree', 1);
    typeChars(e, 'V');
    expect(e.mode).toBe('visual-line');
    expect(e.selectionRange()).toEqual({ from: 0, to: 4 });
    typeChars(e, 'j');
    expect(e.selectionRange()).toEqual({ from: 0, to: 8 });
    typeChars(e, 'd');
    expect(e.text).toBe('three');
    expect(e.mode).toBe('normal');
  });

  it('vip selects the paragraph in linewise visual mode', () => {
    const e = make('one\ntwo\n\nfour', 1);
    typeChars(e, 'vip');
    expect(e.mode).toBe('visual-line');
    expect(e.selectionRange()).toEqual({ from: 0, to: 8 });
  });

  it('o swaps the selection ends', () => {
    const e = make('hello', 0);
    typeChars(e, 'v3l');
    expect(e.cursor).toBe(3);
    typeChars(e, 'o');
    expect(e.cursor).toBe(0);
    expect(e.state.visualAnchor).toBe(3);
  });

  it('c changes the selection and enters insert', () => {
    const e = make('hello world', 0);
    typeChars(e, 'vll');
    typeChars(e, 'c');
    expect(e.mode).toBe('insert');
    expect(e.text).toBe('lo world');
    expect(e.cursor).toBe(0);
    typeInsert(e, 'X');
    expect(e.text).toBe('Xlo world');
  });

  it('Vc changes whole lines', () => {
    const e = make('one\ntwo\nthree', 0);
    typeChars(e, 'Vc');
    expect(e.text).toBe('\ntwo\nthree');
    typeInsert(e, 'X');
    expect(e.text).toBe('X\ntwo\nthree');
  });

  it('visual p replaces the selection and updates the register', () => {
    const h = new Harness('hello world', 0);
    h.type('yw');
    h.press('w');
    h.press('v');
    h.press('e');
    expect(h.selection).toEqual({ from: 6, to: 11 });
    h.press('p');
    expect(h.text).toBe('hello hello ');
    expect(h.engine.state.register).toEqual({ text: 'world', linewise: false });
    expect(h.caret).toBe(11);
  });

  it('Escape leaves visual mode and gv reselects', () => {
    const e = make('hello', 0);
    typeChars(e, 'vll');
    const result = send(e, 'Escape');
    expect(result.commands).toEqual([{ type: 'setCursor', offset: 2 }]);
    expect(e.mode).toBe('normal');
    expect(e.cursor).toBe(2);
    typeChars(e, 'gv');
    expect(e.mode).toBe('visual');
    expect(e.selectionRange()).toEqual({ from: 0, to: 3 });
  });

  it('v toggles off, V switches between visual modes', () => {
    const e = make('hello', 0);
    typeChars(e, 'v');
    typeChars(e, 'v');
    expect(e.mode).toBe('normal');
    typeChars(e, 'v');
    typeChars(e, 'V');
    expect(e.mode).toBe('visual-line');
    typeChars(e, 'v');
    expect(e.mode).toBe('visual');
    typeChars(e, 'V');
    typeChars(e, 'V');
    expect(e.mode).toBe('normal');
  });

  it('visual line yank then paste', () => {
    const h = new Harness('one\ntwo\nthree', 0);
    h.type('Vjy');
    expect(h.engine.state.register).toEqual({ text: 'one\ntwo\n', linewise: true });
    expect(h.caret).toBe(0);
    h.press('G');
    h.type('p');
    expect(h.text).toBe('one\ntwo\nthree\none\ntwo');
  });
});

// ---------------------------------------------------------------------------
// Undo / redo, registers, dot repeat
// ---------------------------------------------------------------------------

describe('undo and redo', () => {
  it('u restores text and cursor; Ctrl-R reapplies', () => {
    const e = make('hello', 0);
    typeChars(e, 'x');
    expect(e.text).toBe('ello');
    typeChars(e, 'u');
    expect(e.text).toBe('hello');
    expect(e.cursor).toBe(0);
    send(e, 'r', { ctrlKey: true });
    expect(e.text).toBe('ello');
    send(e, 'r', { ctrlKey: true });
    expect(e.text).toBe('ello');
    expect(e.state.message).toBe('Already at newest change');
  });

  it('multi-level undo and redo', () => {
    const e = make('abcdef', 0);
    typeChars(e, 'xx');
    expect(e.text).toBe('cdef');
    typeChars(e, 'u');
    expect(e.text).toBe('bcdef');
    typeChars(e, 'u');
    expect(e.text).toBe('abcdef');
    typeChars(e, 'u');
    expect(e.text).toBe('abcdef');
    expect(e.state.message).toBe('Already at oldest change');
    send(e, 'r', { ctrlKey: true });
    send(e, 'r', { ctrlKey: true });
    expect(e.text).toBe('cdef');
  });

  it('a new edit after undo clears redo', () => {
    const e = make('abc', 0);
    typeChars(e, 'x');
    typeChars(e, 'u');
    typeChars(e, 'l');
    typeChars(e, 'x');
    send(e, 'r', { ctrlKey: true });
    expect(e.text).toBe('ac');
  });

  it('an insert session is one undo step', () => {
    const e = make('abc', 1);
    typeChars(e, 'i');
    typeInsert(e, 'XYZ');
    expect(e.text).toBe('aXYZbc');
    typeChars(e, 'u');
    expect(e.text).toBe('abc');
    expect(e.cursor).toBe(1);
  });

  it('a change command plus its insertion is one undo step', () => {
    const e = make('hello world', 0);
    typeChars(e, 'cw');
    typeInsert(e, 'hi');
    expect(e.text).toBe('hi world');
    typeChars(e, 'u');
    expect(e.text).toBe('hello world');
    expect(e.cursor).toBe(0);
  });

  it('o plus typed text is one undo step', () => {
    const e = make('abc', 0);
    typeChars(e, 'o');
    typeInsert(e, 'new');
    expect(e.text).toBe('abc\nnew');
    typeChars(e, 'u');
    expect(e.text).toBe('abc');
    expect(e.cursor).toBe(0);
  });

  it('an empty insert session does not create an undo step', () => {
    const e = make('abc', 1);
    typeChars(e, 'x'); // "ac"
    typeChars(e, 'i');
    typeInsert(e, '');
    typeChars(e, 'u');
    expect(e.text).toBe('abc');
  });

  it('undo after dd restores the deleted line', () => {
    const e = make('one\ntwo\nthree', 4);
    typeChars(e, 'dd');
    expect(e.text).toBe('one\nthree');
    typeChars(e, 'u');
    expect(e.text).toBe('one\ntwo\nthree');
    expect(e.cursor).toBe(4);
  });

  it('undo after visual delete restores the text', () => {
    const e = make('hello', 0);
    typeChars(e, 'vll');
    typeChars(e, 'd');
    expect(e.text).toBe('lo');
    typeChars(e, 'u');
    expect(e.text).toBe('hello');
  });
});

describe('dot repeat', () => {
  it('repeats x with counts', () => {
    const e = make('abcdef', 0);
    typeChars(e, 'x');
    typeChars(e, '.');
    expect(e.text).toBe('cdef');
    typeChars(e, '2.');
    expect(e.text).toBe('ef');
  });

  it('repeats dd', () => {
    const e = make('a\nb\nc\nd', 0);
    typeChars(e, 'dd');
    typeChars(e, '.');
    expect(e.text).toBe('c\nd');
  });

  it('repeats dw', () => {
    const e = make('one two three four', 0);
    typeChars(e, 'dw');
    typeChars(e, '.');
    expect(e.text).toBe('three four');
    expect(e.cursor).toBe(0);
  });

  it('repeats r and p', () => {
    const e = make('abc', 0);
    typeChars(e, 'rxl.');
    expect(e.text).toBe('xxc');

    const h = new Harness('ab', 0);
    h.type('yl');
    h.type('p');
    expect(h.text).toBe('aab');
    h.type('.');
    expect(h.text).toBe('aaab');
  });

  it('repeats insert sessions with their typed text', () => {
    const h = new Harness('abc', 0);
    h.type('a');
    h.type('!');
    h.press('Escape');
    expect(h.text).toBe('a!bc');
    h.press('0');
    h.press('.');
    expect(h.text).toBe('a!!bc');
    expect(h.caret).toBe(1);
  });

  it('repeats cw with the change text', () => {
    const h = new Harness('one two three', 0);
    h.type('cw');
    h.type('X');
    h.press('Escape');
    expect(h.text).toBe('X two three');
    h.press('w');
    h.press('.');
    expect(h.text).toBe('X X three');
  });

  it('repeats J and operators with a count', () => {
    const e = make('a\nb\nc\nd\ne', 0);
    typeChars(e, 'J');
    expect(e.text).toBe('a b\nc\nd\ne');
    typeChars(e, '3.');
    expect(e.text).toBe('a b c d\ne');
  });

  it('dot without a previous change rings the bell', () => {
    const e = make('abc', 0);
    const result = send(e, '.');
    expect(result.commands).toEqual([{ type: 'bell' }]);
  });

  it('dot is undoable as one step', () => {
    const e = make('one two three', 0);
    typeChars(e, 'dw');
    typeChars(e, '.');
    expect(e.text).toBe('three');
    typeChars(e, 'u');
    expect(e.text).toBe('two three');
  });
});

describe('registers and yank commands', () => {
  it('emits yank commands for yank and delete', () => {
    const e = make('hello world', 0);
    const yank = send(e, 'y');
    void yank;
    const result = send(e, 'w');
    expect(result.commands.some((c) => c.type === 'yank' && c.text === 'hello ')).toBe(true);

    const del = make('abc', 0);
    const delResult = send(del, 'x');
    expect(delResult.commands).toContainEqual({ type: 'yank', text: 'a', linewise: false });
  });
});

// ---------------------------------------------------------------------------
// Search and command line
// ---------------------------------------------------------------------------

describe('search', () => {
  it('/ searches forward and n/N repeat', () => {
    const e = make('foo bar foo baz foo', 0);
    typeChars(e, '/foo');
    expect(e.state.cmdline).toEqual({ kind: '/', input: 'foo' });
    send(e, 'Enter');
    expect(e.cursor).toBe(8);
    typeChars(e, 'n');
    expect(e.cursor).toBe(16);
    typeChars(e, 'n');
    expect(e.cursor).toBe(0);
    typeChars(e, 'N');
    expect(e.cursor).toBe(16);
  });

  it('? searches backward', () => {
    const e = make('foo bar foo baz foo', 16);
    typeChars(e, '?bar');
    send(e, 'Enter');
    expect(e.cursor).toBe(4);
  });

  it('empty pattern repeats the last search', () => {
    const e = make('foo bar foo', 0);
    typeChars(e, '/foo');
    send(e, 'Enter');
    expect(e.cursor).toBe(8);
    typeChars(e, 'gg');
    typeChars(e, '/');
    send(e, 'Enter');
    expect(e.cursor).toBe(8);
  });

  it('a missing pattern reports an error', () => {
    const e = make('foo bar', 0);
    typeChars(e, '/nope');
    const result = send(e, 'Enter');
    expect(e.cursor).toBe(0);
    expect(e.state.message).toBe('Pattern not found: nope');
    expect(result.commands).toEqual([{ type: 'status', text: 'Pattern not found: nope' }]);
  });

  it('* and # search the word under the cursor', () => {
    const e = make('foo bar foo foobar foo', 0);
    typeChars(e, '*');
    expect(e.cursor).toBe(8);
    typeChars(e, 'n');
    expect(e.cursor).toBe(19);
    typeChars(e, 'n');
    expect(e.cursor).toBe(0);
    typeChars(e, '*');
    expect(e.cursor).toBe(8);
    typeChars(e, '#');
    expect(e.cursor).toBe(0);
  });

  it('d/pattern deletes up to the match', () => {
    const e = make('abc foo', 0);
    typeChars(e, 'd/foo');
    send(e, 'Enter');
    expect(e.text).toBe('foo');
    expect(e.cursor).toBe(0);
  });

  it('Escape cancels the search command line', () => {
    const e = make('foo bar', 0);
    typeChars(e, '/ba');
    send(e, 'Escape');
    expect(e.state.cmdline).toBeNull();
    expect(e.cursor).toBe(0);
    expect(e.mode).toBe('normal');
  });

  it('Backspace edits the command line', () => {
    const e = make('foo bar', 0);
    typeChars(e, '/bax');
    send(e, 'Backspace');
    expect(e.state.cmdline?.input).toBe('ba');
  });
});

describe('command line', () => {
  it.each([
    ['q', [{ type: 'leave' }]],
    ['q!', [{ type: 'leave' }]],
    ['wq', [{ type: 'write' }, { type: 'leave' }]],
    ['x', [{ type: 'write' }, { type: 'leave' }]],
    ['e', [{ type: 'scratch' }]],
    ['help', [{ type: 'help' }]],
  ] as const)(':%s emits the expected commands', (command, expected) => {
    const e = make('abc', 0);
    typeChars(e, `:${command}`);
    const result = send(e, 'Enter');
    expect(result.commands).toEqual(expected);
    expect(e.state.cmdline).toBeNull();
  });

  it(':w writes and reports written', () => {
    const e = make('abc', 0);
    typeChars(e, ':w');
    const result = send(e, 'Enter');
    expect(result.commands).toEqual([{ type: 'write' }, { type: 'status', text: 'written' }]);
  });

  it('unknown commands report E492', () => {
    const e = make('abc', 0);
    typeChars(e, ':frobnicate');
    const result = send(e, 'Enter');
    expect(result.commands).toEqual([
      { type: 'status', text: 'E492: Not an editor command: frobnicate' },
    ]);
    expect(e.state.message).toContain('E492');
  });

  it(': in visual mode exits visual and runs the command', () => {
    const e = make('abc', 0);
    typeChars(e, 'vl:q');
    const result = send(e, 'Enter');
    expect(e.mode).toBe('normal');
    expect(result.commands).toEqual([{ type: 'leave' }]);
  });
});

// ---------------------------------------------------------------------------
// Escape, unhandled keys, command shapes
// ---------------------------------------------------------------------------

describe('Escape and key pass-through', () => {
  it('Escape cancels a pending operator', () => {
    const e = make('abc', 0);
    typeChars(e, 'd');
    const cancel = send(e, 'Escape');
    expect(cancel.commands).toEqual([]);
    typeChars(e, 'x');
    expect(e.text).toBe('bc');
  });

  it('Escape cancels counts and pending commands', () => {
    const e = make('abcdef', 0);
    typeChars(e, '3d');
    send(e, 'Escape');
    typeChars(e, 'x');
    expect(e.text).toBe('bcdef');
  });

  it('Escape in normal mode is handled and emits nothing', () => {
    const e = make('abc', 0);
    const result = send(e, 'Escape');
    expect(result).toEqual({ handled: true, commands: [] });
    expect(e.cursor).toBe(0);
  });

  it('insert mode passes all keys except Escape through untouched', () => {
    const e = make('abc', 0);
    typeChars(e, 'i');
    expect(send(e, 'a')).toEqual({ handled: false, commands: [] });
    expect(send(e, 'Enter')).toEqual({ handled: false, commands: [] });
    expect(send(e, 'Tab')).toEqual({ handled: false, commands: [] });
    expect(send(e, 'Backspace')).toEqual({ handled: false, commands: [] });
    expect(send(e, 'Escape').handled).toBe(true);
    expect(e.mode).toBe('normal');
  });

  it('Ctrl and Meta combinations pass through except Ctrl-R / Ctrl-[', () => {
    const e = make('abc', 0);
    expect(send(e, 'c', { ctrlKey: true })).toEqual({ handled: false, commands: [] });
    expect(send(e, 'z', { metaKey: true })).toEqual({ handled: false, commands: [] });
    expect(send(e, 'x', { altKey: true })).toEqual({ handled: false, commands: [] });
    typeChars(e, 'v');
    expect(send(e, '[', { ctrlKey: true }).commands).toEqual([{ type: 'setCursor', offset: 0 }]);
    expect(e.mode).toBe('normal');
  });

  it('Enter and Tab pass through in normal mode', () => {
    const e = make('abc', 0);
    expect(send(e, 'Enter')).toEqual({ handled: false, commands: [] });
    expect(send(e, 'Tab')).toEqual({ handled: false, commands: [] });
  });

  it('unknown printable keys ring the bell and are swallowed', () => {
    const e = make('abc', 0);
    const result = send(e, 'Q');
    expect(result).toEqual({ handled: true, commands: [{ type: 'bell' }] });
    expect(e.text).toBe('abc');
  });
});

describe('graphemes and unicode', () => {
  it('l/h step over whole emoji clusters', () => {
    const e = make('a😀b', 0);
    typeChars(e, 'l');
    expect(e.cursor).toBe(1);
    typeChars(e, 'l');
    expect(e.cursor).toBe(3);
    typeChars(e, 'h');
    expect(e.cursor).toBe(1);
  });

  it('x and r treat a cluster as one character', () => {
    const e = make('a😀b', 1);
    typeChars(e, 'x');
    expect(e.text).toBe('ab');
    expect(e.cursor).toBe(1);

    const e2 = make('abc', 0);
    send(e2, 'r');
    send(e2, '😀');
    expect(e2.text).toBe('😀bc');
    expect(e2.cursor).toBe(0);
  });

  it('dollar lands on the last cluster start', () => {
    const e = make('ae\u0301b', 0); // e + combining acute is one grapheme
    typeChars(e, '$');
    expect(e.cursor).toBe(3);
    typeChars(e, 'x');
    expect(e.text).toBe('ae\u0301');
  });
});

describe('edge cases', () => {
  it('empty buffer basic operations', () => {
    const e = make('', 0);
    expect(send(e, 'w').commands).toEqual([{ type: 'bell' }]);
    expect(send(e, 'x').commands).toEqual([{ type: 'bell' }]);
    typeChars(e, 'i');
    expect(e.mode).toBe('insert');
    typeInsert(e, 'hi');
    expect(e.text).toBe('hi');
    expect(e.mode).toBe('normal');
    expect(e.cursor).toBe(1);
  });

  it('dd on the only line empties the buffer', () => {
    const e = make('only', 0);
    typeChars(e, 'dd');
    expect(e.text).toBe('');
    expect(e.cursor).toBe(0);
    expect(e.state.register).toEqual({ text: 'only\n', linewise: true });
  });

  it('trailing newline creates an empty last line', () => {
    const e = make('a\n', 0);
    typeChars(e, 'G');
    expect(e.cursor).toBe(2);
    typeChars(e, 'i');
    expect(e.cursor).toBe(2);
    typeInsert(e, 'b');
    expect(e.text).toBe('a\nb');
  });

  it('insert then Escape puts the cursor on the last typed character', () => {
    const h = new Harness('abc', 1);
    h.press('i');
    h.type('XY');
    h.press('Escape');
    expect(h.text).toBe('aXYbc');
    expect(h.caret).toBe(2);
    expect(h.engine.mode).toBe('normal');
  });

  it('syncFromField resets pending state and clamps the cursor', () => {
    const e = make('abcdef', 0);
    typeChars(e, 'd2');
    const result = e.syncFromField('hello', 5);
    expect(result.commands).toEqual([{ type: 'setCursor', offset: 4 }]);
    expect(e.state.text).toBe('hello');
    expect(e.cursor).toBe(4);
    expect(e.pendingLabel).toBe('');
  });

  it('status message is exposed for overlays', () => {
    const e = make('foo', 0);
    typeChars(e, '/bar');
    send(e, 'Enter');
    expect(e.state.message).toBe('Pattern not found: bar');
    typeChars(e, '/');
    expect(e.pendingLabel).toBe('/');
    typeChars(e, 'fo');
    expect(e.pendingLabel).toBe('/fo');
  });
});

// ---------------------------------------------------------------------------
// Adapter-contract scenarios using the virtual field harness
// ---------------------------------------------------------------------------

describe('virtual field adapter scenarios', () => {
  it('edit a greeting with insert, motions, undo', () => {
    const h = new Harness('hello wrld', 7);
    h.press('i');
    h.type('o');
    h.press('Escape');
    expect(h.text).toBe('hello world');
    expect(h.caret).toBe(7);
    h.type('0');
    h.type('cw');
    h.type('hi');
    h.press('Escape');
    expect(h.text).toBe('hi world');
    expect(h.caret).toBe(1);
    h.type('u');
    expect(h.text).toBe('hello world');
    expect(h.caret).toBe(0);
    h.type('u');
    expect(h.text).toBe('hello wrld');
    expect(h.caret).toBe(7);
  });

  it('open a line, type, delete the line with dd, paste it back', () => {
    const h = new Harness('one\ntwo', 0);
    h.press('o');
    h.type('three');
    h.press('Escape');
    expect(h.text).toBe('one\nthree\ntwo');
    h.type('dd');
    expect(h.text).toBe('one\ntwo');
    h.type('p');
    expect(h.text).toBe('one\ntwo\nthree');
  });

  it('select a paragraph, change it, and undo as one step', () => {
    const h = new Harness('alpha\nbeta\n\ngamma', 2);
    h.type('vip');
    h.type('c');
    h.type('new');
    h.press('Escape');
    expect(h.text).toBe('new\n\ngamma');
    h.type('u');
    expect(h.text).toBe('alpha\nbeta\n\ngamma');
  });

  it('search, jump, delete to match', () => {
    const h = new Harness('start middle end', 0);
    h.type('/middle');
    h.press('Enter');
    expect(h.caret).toBe(6);
    h.type('gg');
    h.type('d/end');
    h.press('Enter');
    expect(h.text).toBe('end');
    expect(h.caret).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Additional coverage
// ---------------------------------------------------------------------------

describe('additional operator and motion coverage', () => {
  it('2cw changes two words', () => {
    const e = make('one two three', 0);
    typeChars(e, '2cw');
    expect(e.text).toBe(' three');
    expect(e.cursor).toBe(0);
    typeInsert(e, 'X');
    expect(e.text).toBe('X three');
  });

  it('ci( works inside nested brackets and on the brackets themselves', () => {
    const inside = make('f(a(b)c)d', 6);
    typeChars(inside, 'ci(');
    expect(inside.text).toBe('f()d');
    typeInsert(inside, 'X');
    expect(inside.text).toBe('f(X)d');

    const onOpen = make('f(a(b)c)d', 1);
    typeChars(onOpen, 'di(');
    expect(onOpen.text).toBe('f()d');

    const onClose = make('f(a(b)c)d', 7);
    typeChars(onClose, 'di(');
    expect(onClose.text).toBe('f()d');
  });

  it('ci" works with the cursor on the opening quote', () => {
    const e = make('say "hi" now', 4);
    typeChars(e, 'ci"');
    expect(e.text).toBe('say "" now');
    typeInsert(e, 'X');
    expect(e.text).toBe('say "X" now');
  });

  it('daw on the only word deletes it', () => {
    const e = make('hello', 2);
    typeChars(e, 'daw');
    expect(e.text).toBe('');
  });

  it('Y with a count yanks several lines', () => {
    const e = make('one\ntwo\nthree', 5);
    typeChars(e, '2Y');
    expect(e.state.register).toEqual({ text: 'two\nthree\n', linewise: true });
    expect(e.cursor).toBe(5);
  });

  it('d2G, 2dG and d2gg delete to the right line', () => {
    for (const seq of ['d2G', '2dG', 'd2gg']) {
      const e = make('a\nb\nc\nd', 0);
      typeChars(e, seq);
      expect(e.text, seq).toBe('c\nd');
    }
  });

  it('cG changes from the cursor line to the end into one empty line', () => {
    const e = make('a\nb\nc', 2);
    typeChars(e, 'cG');
    expect(e.mode).toBe('insert');
    expect(e.text).toBe('a\n');
    expect(e.cursor).toBe(2);
    typeInsert(e, 'X');
    expect(e.text).toBe('a\nX');
  });

  it('dG with a trailing newline keeps the empty line', () => {
    const e = make('a\nb\n', 0);
    typeChars(e, 'dG');
    expect(e.text).toBe('');
  });

  it('% finds the first bracket after the cursor on the line', () => {
    const e = make('x(a)b', 0);
    typeChars(e, '%');
    expect(e.cursor).toBe(3);
  });

  it('n and ; without previous search/find ring the bell', () => {
    const e = make('abc', 0);
    expect(send(e, 'n').commands).toEqual([{ type: 'bell' }]);
    expect(send(e, ';').commands).toEqual([{ type: 'bell' }]);
  });

  it('Escape cancels a pending find', () => {
    const e = make('abc', 0);
    typeChars(e, 'f');
    send(e, 'Escape');
    typeChars(e, 'x');
    expect(e.text).toBe('bc');
  });
});

describe('additional visual / paste / insert coverage', () => {
  it('Vp replaces the selected line with the register line', () => {
    const h = new Harness('one\ntwo\nthree', 0);
    h.type('yy');
    h.press('G');
    h.press('V');
    h.press('p');
    expect(h.text).toBe('one\ntwo\none');
    expect(h.caret).toBe(8);
    expect(h.engine.state.register).toEqual({ text: 'three\n', linewise: true });
  });

  it('linewise P inserts above the current line', () => {
    const h = new Harness('one\ntwo', 4);
    h.type('yy');
    h.type('gg');
    h.type('P');
    expect(h.text).toBe('two\none\ntwo');
    expect(h.caret).toBe(0);
  });

  it('gv clamps the selection when the buffer shrank', () => {
    const e = make('hello', 0);
    typeChars(e, 'vll');
    send(e, 'Escape');
    typeChars(e, 'xx'); // delete 'l' and 'l'? cursor on index 2 ('l') -> 'heo'
    expect(e.text).toBe('heo');
    typeChars(e, 'xx');
    expect(e.text).toBe('h');
    typeChars(e, 'gv');
    expect(e.mode).toBe('visual');
    expect(e.selectionRange()).toEqual({ from: 0, to: 1 });
  });

  it('Ctrl-[ acts as Escape in visual mode', () => {
    const e = make('hello', 0);
    typeChars(e, 'vll');
    const result = send(e, '[', { ctrlKey: true });
    expect(e.mode).toBe('normal');
    expect(result.commands).toEqual([{ type: 'setCursor', offset: 2 }]);
  });

  it('Backspace during insert is reflected by finishInsert', () => {
    const h = new Harness('abc', 1);
    h.press('i');
    h.type('XY');
    h.press('Backspace');
    h.press('Escape');
    expect(h.text).toBe('aXbc');
    expect(h.caret).toBe(1);
  });

  it('an empty insert session keeps the previous dot-repeat change', () => {
    const e = make('abcd', 0);
    typeChars(e, 'x');
    typeChars(e, 'i');
    typeInsert(e, '');
    typeChars(e, '.');
    expect(e.text).toBe('cd');
  });

  it('2. repeats an insert change twice', () => {
    const h = new Harness('abc', 0);
    h.type('a');
    h.type('!');
    h.press('Escape');
    expect(h.text).toBe('a!bc');
    h.press('0');
    h.press('2');
    h.press('.');
    expect(h.text).toBe('a!!!bc');
    expect(h.caret).toBe(2);
  });

  it('empty-line dd does not corrupt neighbours', () => {
    const e = make('a\n\nb', 2);
    typeChars(e, 'dd');
    expect(e.text).toBe('a\nb');
    expect(e.cursor).toBe(2);
  });
});

describe('external insert sessions and undo bookkeeping', () => {
  it('starts in insert mode, groups typing into one undo step, and lands on the previous char', () => {
    const e = new VimEngine({ text: 'abc', cursor: 1, mode: 'insert' });
    expect(e.mode).toBe('insert');
    // native typing simulated by the adapter before Escape
    const result = e.finishInsert('aXYbc', 3);
    expect(e.mode).toBe('normal');
    expect(e.cursor).toBe(2); // on 'Y'
    expect(result.commands).toEqual([{ type: 'setCursor', offset: 2 }]);
    typeChars(e, 'u');
    expect(e.text).toBe('abc');
    expect(e.cursor).toBe(1);
  });

  it('undo clears the pending-command label and does not pollute dot repeat', () => {
    const e = make('abcd', 0);
    typeChars(e, 'x');
    expect(e.text).toBe('bcd');
    typeChars(e, 'u');
    expect(e.text).toBe('abcd');
    expect(e.pendingLabel).toBe('');
    typeChars(e, 'i');
    typeInsert(e, 'Z');
    expect(e.text).toBe('Zabcd');
    typeChars(e, '.');
    expect(e.text).toBe('ZZabcd');
  });

  it('redo clears the pending-command label', () => {
    const e = make('abc', 0);
    typeChars(e, 'x');
    typeChars(e, 'u');
    send(e, 'r', { ctrlKey: true });
    expect(e.text).toBe('bc');
    expect(e.pendingLabel).toBe('');
  });

  it('syncFromField keeps normal mode and normalizes the cursor', () => {
    const e = new VimEngine({ text: 'abc', cursor: 1, mode: 'insert' });
    const result = e.syncFromField('hello', 5);
    expect(e.mode).toBe('normal');
    expect(e.cursor).toBe(4);
    expect(result).toEqual({ handled: true, commands: [{ type: 'setCursor', offset: 4 }] });
  });
});

describe('reflow (gq), toggle case (~) and :set tw', () => {
  it('gqq wraps the current line to the configured text width', () => {
    const e = new VimEngine({
      text: 'the quick brown fox jumps over the lazy dog',
      cursor: 4,
      textWidth: 20,
    });
    typeChars(e, 'gqq');
    expect(e.text).toBe('the quick brown fox\njumps over the lazy\ndog');
    expect(e.cursor).toBe(0);
    expect(e.mode).toBe('normal');
    typeChars(e, 'u');
    expect(e.text).toBe('the quick brown fox jumps over the lazy dog');
    expect(e.cursor).toBe(4);
  });

  it('gqip reflows a paragraph and preserves blank lines and following paragraphs', () => {
    const e = new VimEngine({
      text: 'one two three four five six seven eight nine ten\n\nsecond paragraph here',
      cursor: 10,
      textWidth: 20,
    });
    typeChars(e, 'gqip');
    expect(e.text).toBe(
      'one two three four\nfive six seven eight\nnine ten\n\nsecond paragraph here',
    );
  });

  it('gqap reflows the paragraph with its trailing blank lines', () => {
    const e = new VimEngine({
      text: 'one two three four five six seven eight nine ten\n\nsecond paragraph here',
      cursor: 10,
      textWidth: 20,
    });
    typeChars(e, 'gqap');
    expect(e.text).toBe(
      'one two three four\nfive six seven eight\nnine ten\n\nsecond paragraph here',
    );
  });

  it('gq with a motion formats the touched lines and is undoable', () => {
    const e = new VimEngine({
      text: 'alpha beta gamma delta\n\nsecond line stays',
      cursor: 0,
      textWidth: 12,
    });
    typeChars(e, 'gqG');
    expect(e.text).toBe('alpha beta\ngamma delta\n\nsecond line\nstays');
    typeChars(e, 'u');
    expect(e.text).toBe('alpha beta gamma delta\n\nsecond line stays');
  });

  it('3gqq reflows three lines as one block', () => {
    const e = new VimEngine({
      text: 'aaaa bbbb\ncccc dddd\neeee ffff',
      cursor: 0,
      textWidth: 10,
    });
    typeChars(e, '3gqq');
    expect(e.text).toBe('aaaa bbbb\ncccc dddd\neeee ffff');
  });

  it(':set tw= changes the reflow width', () => {
    const e = make('one two three four five', 0);
    typeChars(e, ':set tw=10');
    const result = send(e, 'Enter');
    expect(result.commands).toEqual([{ type: 'status', text: 'textwidth=10' }]);
    typeChars(e, 'gqq');
    expect(e.text).toBe('one two\nthree four\nfive');
    expect(e.state.message).toBe('textwidth=10');
  });

  it(':set textwidth= works and unknown options report E518', () => {
    const e = make('one two three four five', 0);
    typeChars(e, ':set textwidth=12');
    send(e, 'Enter');
    typeChars(e, 'gqq');
    expect(e.text).toBe('one two\nthree four\nfive');
    const e2 = make('abc', 0);
    typeChars(e2, ':set nope=1');
    const result = send(e2, 'Enter');
    expect(result.commands).toEqual([{ type: 'status', text: 'E518: Unknown option: nope=1' }]);
    expect(e2.state.message).toContain('E518');
  });

  it('gq does not add an undo entry or change text when nothing reflows', () => {
    const e = new VimEngine({ text: 'short line', cursor: 0, textWidth: 80 });
    typeChars(e, 'gqq');
    expect(e.text).toBe('short line');
    typeChars(e, 'u');
    expect(e.state.message).toBe('Already at oldest change');
  });

  it('~ toggles case, respects counts, and is undoable', () => {
    const e = make('aBc', 0);
    typeChars(e, '~');
    expect(e.text).toBe('ABc');
    expect(e.cursor).toBe(1);
    typeChars(e, '~');
    expect(e.text).toBe('Abc');
    expect(e.cursor).toBe(2);
    const e2 = make('abc', 0);
    typeChars(e2, '3~');
    expect(e2.text).toBe('ABC');
    expect(e2.cursor).toBe(2);
    typeChars(e2, 'u');
    expect(e2.text).toBe('abc');
  });

  it('~ on punctuation rings the bell without editing', () => {
    const e = make('...', 0);
    const result = send(e, '~');
    expect(result.commands).toEqual([{ type: 'bell' }]);
    expect(e.text).toBe('...');
  });
});

describe('visual-line vertical motion hook (wrapped fields)', () => {
  const rows = [
    { start: 0, end: 3 },
    { start: 5, end: 8 },
    { start: 10, end: 11 },
  ];
  const wrapHook = ({ cursor, delta, count, preferredCol }: { cursor: number; delta: 1 | -1; count: number; preferredCol: number | null }) => {
    const rowIndex = rows.findIndex((row) => cursor >= row.start && cursor <= row.end);
    if (rowIndex === -1) return null;
    const col = preferredCol ?? cursor - rows[rowIndex]!.start;
    const targetRowIndex = Math.max(0, Math.min(rowIndex + delta * count, rows.length - 1));
    if (targetRowIndex === rowIndex) return { target: cursor, desiredCol: col, failed: true };
    const target = rows[targetRowIndex]!;
    const length = target.end - target.start + 1;
    return { target: target.start + Math.min(col, length - 1), desiredCol: col };
  };

  it('j/k and gj/gk use the hook targets and preserve the desired column', () => {
    const e = new VimEngine({ text: 'abcd\nefgh\nij', cursor: 3, verticalMove: wrapHook });
    typeChars(e, 'j');
    expect(e.cursor).toBe(8); // row 1, column 3
    typeChars(e, 'j');
    expect(e.cursor).toBe(11); // clamped to the short row
    typeChars(e, 'k');
    expect(e.cursor).toBe(8); // desired column 3 restored
    typeChars(e, 'gj');
    expect(e.cursor).toBe(11);
    typeChars(e, 'gk');
    expect(e.cursor).toBe(8);
    typeChars(e, 'g');
    typeChars(e, 'j');
    expect(e.cursor).toBe(11);
  });

  it('clamps at the first and last row and falls back when the hook returns null', () => {
    const e = new VimEngine({ text: 'abcd\nefgh\nij', cursor: 10, verticalMove: wrapHook });
    const result = send(e, 'j');
    expect(result.commands).toEqual([{ type: 'bell' }]);
    expect(e.cursor).toBe(10);
    typeChars(e, 'k');
    expect(e.cursor).toBe(5);

    const fallback = new VimEngine({
      text: 'abcd\nefgh',
      cursor: 0,
      verticalMove: () => null,
    });
    typeChars(fallback, 'j');
    expect(fallback.cursor).toBe(5);
  });

  it('operators with j remain linewise on the hooked target', () => {
    const e = new VimEngine({ text: 'abcd\nefgh\nij', cursor: 0, verticalMove: wrapHook });
    typeChars(e, 'dj');
    expect(e.text).toBe('ij');
  });
});

describe('Vim parity batch (counts, navigation, visual transforms, insert counts)', () => {
  it('supports D/C counts and linewise delete cursor placement', () => {
    const e = make('abc\ndef\nghi', 1);
    typeChars(e, '2D');
    expect(e.text).toBe('a\nghi');
    expect(e.cursor).toBe(0);

    const e2 = make('abc\ndef\nghi', 1);
    typeChars(e2, '2C');
    expect(e2.mode).toBe('insert');
    typeInsert(e2, 'X');
    expect(e2.text).toBe('aX\nghi');
    expect(e2.cursor).toBe(1);

    const e3 = make('one\n  two\nthree', 5);
    typeChars(e3, 'dd');
    expect(e3.text).toBe('one\nthree');
    expect(e3.cursor).toBe(4);

    const e4 = make('one\ntwo', 4);
    typeChars(e4, 'dd');
    expect(e4.text).toBe('one');
    expect(e4.cursor).toBe(0);
  });

  it('supports ge/gE, bare _, + and -', () => {
    const e = make('abc def ghi', 5);
    typeChars(e, 'ge');
    expect(e.cursor).toBe(2);
    const e2 = make('abc def ghi', 8);
    typeChars(e2, '2ge');
    expect(e2.cursor).toBe(2);
    const e3 = make('abc de.f ghi', 6);
    typeChars(e3, 'gE');
    expect(e3.cursor).toBe(2);

    const e4 = make('one\n  two\nthree', 1);
    typeChars(e4, '2_');
    expect(e4.cursor).toBe(6);
    const e5 = make('one\ntwo\nthree', 0);
    typeChars(e5, '2+');
    expect(e5.cursor).toBe(8);
    const e6 = make('one\ntwo\nthree', 8);
    typeChars(e6, '2-');
    expect(e6.cursor).toBe(0);
    const e7 = make('one\n  two\nthree', 1);
    typeChars(e7, 'd2_');
    expect(e7.text).toBe('three');
    expect(e7.cursor).toBe(0);
  });

  it('counts n/N and * searches', () => {
    const e = make('foo bar foo\nbaz foo', 0);
    typeChars(e, '/foo');
    send(e, 'Enter');
    expect(e.cursor).toBe(8);
    typeChars(e, '2n');
    expect(e.cursor).toBe(0);
    typeChars(e, 'N');
    expect(e.cursor).toBe(16);

    const e2 = make('foo bar foo\nbaz foo', 0);
    typeChars(e2, '2*');
    expect(e2.cursor).toBe(16);
  });

  it('supports visual r, ~, u, U, J and gJ', () => {
    const e = make('abc\ndef', 1);
    typeChars(e, 'vjrX');
    expect(e.text).toBe('aXX\nXXf');
    expect(e.cursor).toBe(1);
    expect(e.mode).toBe('normal');

    const e2 = make('abc\ndef', 1);
    typeChars(e2, 'vj~');
    expect(e2.text).toBe('aBC\nDEf');
    const e3 = make('aBc\ndEf', 1);
    typeChars(e3, 'vjU');
    expect(e3.text).toBe('aBC\nDEf');
    const e4 = make('AbC\nDeF', 1);
    typeChars(e4, 'vju');
    expect(e4.text).toBe('Abc\ndeF');

    const e5 = make('abc\ndef\nghi', 1);
    typeChars(e5, 'vjJ');
    expect(e5.text).toBe('abc def\nghi');
    const e6 = make('abc\ndef\nghi', 1);
    typeChars(e6, 'vjgJ');
    expect(e6.text).toBe('abcdef\nghi');
    const e7 = make('abc\ndef', 1);
    typeChars(e7, 'VJ');
    expect(e7.text).toBe('abc def');
  });

  it('expands insert-entry counts and interacts with dot count', () => {
    const h = new Harness('abc', 0);
    h.press('3');
    h.press('i');
    h.type('!');
    h.press('Escape');
    expect(h.text).toBe('!!!abc');
    h.press('2');
    h.press('.');
    expect(h.text).toBe('!!!!!abc');

    const h2 = new Harness('abc', 0);
    h2.press('3');
    h2.press('i');
    h2.type('!');
    h2.press('Escape');
    h2.press('.');
    expect(h2.text).toBe('!!!!!!abc');
  });

  it('supports gJ, gp/gP and Ctrl-A/Ctrl-X numbers', () => {
    const e = make('one\ntwo\nthree', 0);
    typeChars(e, 'gJ');
    expect(e.text).toBe('onetwo\nthree');

    const h = new Harness('one\ntwo', 0);
    h.type('yygp');
    expect(h.text).toBe('one\none\ntwo');
    expect(h.caret).toBe(8);

    const e2 = make('a 41 b', 2);
    send(e2, 'a', { ctrlKey: true });
    expect(e2.text).toBe('a 42 b');
    expect(e2.cursor).toBe(3);
    send(e2, 'x', { ctrlKey: true });
    expect(e2.text).toBe('a 41 b');

    const e3 = make('007', 0);
    send(e3, 'a', { ctrlKey: true });
    expect(e3.text).toBe('008');
    expect(e3.cursor).toBe(2);
  });

  it('yw/dw at the last word include to end of line', () => {
    const e = make('one two', 4);
    typeChars(e, 'yw');
    expect(e.state.register).toEqual({ text: 'two', linewise: false });
    const e2 = make('one two', 4);
    typeChars(e2, 'dw');
    expect(e2.text).toBe('one ');
    const e3 = make('one two', 4);
    typeChars(e3, 'w');
    expect(e3.cursor).toBe(6);
  });
});
