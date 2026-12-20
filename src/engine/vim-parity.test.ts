import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { VimEngine } from './vim-engine.js';
import type { EngineCommand, KeyEvent } from './types.js';

/**
 * Differential parity checks against real Vim / Neovim.
 *
 * The test is skipped when neither editor is installed. It deliberately keeps
 * to non-ASCII-free fixtures so byte columns and JS UTF-16 offsets coincide.
 */

interface EditorHarness {
  engine: VimEngine;
  text: string;
  caret: number;
  selection: { from: number; to: number } | null;
  press(key: string, mods?: Partial<KeyEvent>): void;
  apply(commands: EngineCommand[]): void;
}

function makeHarness(text: string, cursor: number): EditorHarness {
  const harness: EditorHarness = {
    engine: new VimEngine({ text, cursor }),
    text,
    caret: cursor,
    selection: null,
    press(key, mods = {}) {
      if (harness.engine.mode === 'insert') {
        if (key === 'Escape') {
          const result = harness.engine.finishInsert(harness.text, harness.caret);
          harness.apply(result.commands);
          return;
        }
        if (key === 'Backspace') {
          if (harness.caret > 0) {
            harness.text =
              harness.text.slice(0, harness.caret - 1) + harness.text.slice(harness.caret);
            harness.caret -= 1;
          }
          return;
        }
        if (
          [...key].length === 1 &&
          !mods.ctrlKey &&
          !mods.metaKey &&
          !mods.altKey
        ) {
          harness.text =
            harness.text.slice(0, harness.caret) + key + harness.text.slice(harness.caret);
          harness.caret += key.length;
          return;
        }
        return;
      }
      const result = harness.engine.handleKey({ key, ...mods });
      harness.apply(result.commands);
    },
    apply(commands) {
      for (const command of commands) {
        if (command.type === 'replace') {
          harness.text =
            harness.text.slice(0, command.from) + command.text + harness.text.slice(command.to);
        } else if (command.type === 'setCursor') {
          harness.caret = command.offset;
          harness.selection = null;
        } else if (command.type === 'select') {
          harness.selection = { from: command.from, to: command.to };
          harness.caret = command.cursor;
        } else if (command.type === 'enterInsert') {
          harness.caret = command.offset;
          harness.selection = null;
        }
      }
    },
  };
  return harness;
}

const SPECIAL_KEYS: Record<string, { event: KeyEvent; vim: string }> = {
  '<Esc>': { event: { key: 'Escape' }, vim: '\\<Esc>' },
  '<CR>': { event: { key: 'Enter' }, vim: '\\<CR>' },
  '<Tab>': { event: { key: 'Tab' }, vim: '\\<Tab>' },
  '<BS>': { event: { key: 'Backspace' }, vim: '\\<BS>' },
  '<Del>': { event: { key: 'Delete' }, vim: '\\<Del>' },
  '<C-r>': { event: { key: 'r', ctrlKey: true }, vim: '\\<C-R>' },
  '<C-a>': { event: { key: 'a', ctrlKey: true }, vim: '\\<C-A>' },
  '<C-x>': { event: { key: 'x', ctrlKey: true }, vim: '\\<C-X>' },
};

function parseKeys(sequence: string): Array<{ event: KeyEvent; text?: string; vim: string }> {
  const out: Array<{ event: KeyEvent; text?: string; vim: string }> = [];
  let index = 0;
  while (index < sequence.length) {
    const tagEnd = sequence.indexOf('>', index);
    const tag =
      sequence[index] === '<' && tagEnd > index
        ? sequence.slice(index, tagEnd + 1)
        : null;
    if (tag && SPECIAL_KEYS[tag]) {
      const spec = SPECIAL_KEYS[tag]!;
      out.push({ event: spec.event, vim: spec.vim });
      index = tagEnd + 1;
      continue;
    }
    const grapheme = sequence[index]!;
    const escaped =
      grapheme === '\\' ? '\\\\' : grapheme === '"' ? '\\"' : grapheme;
    out.push({
      event: { key: grapheme },
      text: grapheme,
      vim: escaped,
    });
    index += 1;
  }
  return out;
}

function vimscriptString(sequence: string): string {
  return parseKeys(sequence)
    .map((token) => token.vim)
    .join('');
}

function offsetToLineCol(text: string, offset: number): { line: number; col: number } {
  const before = text.slice(0, offset);
  const lines = before.split('\n');
  return { line: lines.length, col: (lines[lines.length - 1]?.length ?? 0) + 1 };
}

function findEditors(): string[] {
  const found: string[] = [];
  for (const candidate of ['vim', 'nvim']) {
    const result = spawnSync(candidate, ['--version'], { encoding: 'utf8', timeout: 5000 });
    if (result.status === 0) found.push(candidate);
  }
  return found;
}

interface RealResult {
  text: string;
  cursor: number;
}

function runReal(
  editor: string,
  text: string,
  cursor: number,
  sequence: string,
): RealResult {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vib-vim-parity-'));
  const out = path.join(dir, 'out.json');
  try {
    const { line, col } = offsetToLineCol(text, cursor);
    const lines = text.split('\n');
    const baseArgs =
      editor === 'nvim'
        ? ['--headless', '-u', 'NONE', '-n', '-es']
        : ['-Nu', 'NONE', '-n', '-es', '-i', 'NONE'];
    const args = [
      ...baseArgs,
      '-c',
      'set nomore',
      '-c',
      'set startofline',
      '-c',
      'set nrformats=bin,hex',
      '-c',
      `call setline(1, ${JSON.stringify(lines)})`,
      '-c',
      `call cursor(${line}, ${col})`,
      '-c',
      `execute "normal! " . "${vimscriptString(sequence)}"`,
      '-c',
      `call writefile([json_encode({'lines': getline(1, '$'), 'line': line('.'), 'col': col('.')})], ${JSON.stringify(out)})`,
      '-c',
      'qa!',
    ];
    const result = spawnSync(editor, args, { encoding: 'utf8', timeout: 5000 });
    if (result.status !== 0 || !fs.existsSync(out)) {
      throw new Error(
        `${editor} failed for ${JSON.stringify(sequence)}: ${result.stderr || result.error}`,
      );
    }
    const raw = JSON.parse(fs.readFileSync(out, 'utf8')) as {
      lines: string[];
      line: number;
      col: number;
    };
    const joined = raw.lines.join('\n');
    const linesBefore = raw.lines.slice(0, raw.line - 1);
    const cursorOffset =
      linesBefore.reduce((sum, item) => sum + item.length + 1, 0) + raw.col - 1;
    return { text: joined, cursor: cursorOffset };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

interface Case {
  name: string;
  text: string;
  cursor: number;
  keys: string;
  /** Some browser/engine behaviors intentionally differ from Vim. */
  skipCursor?: boolean;
}

const CASES: Case[] = [
  // Motions
  { name: 'l count', text: 'hello', cursor: 0, keys: '3l' },
  { name: 'h count', text: 'hello', cursor: 4, keys: '2h' },
  { name: '0', text: '  hello', cursor: 5, keys: '0' },
  { name: '^', text: '  hello', cursor: 5, keys: '^' },
  { name: '$', text: 'hello world', cursor: 0, keys: '$' },
  { name: '2$', text: 'abc\ndef\nghi', cursor: 0, keys: '2$' },
  { name: 'w', text: 'one two three', cursor: 0, keys: 'w' },
  { name: 'W', text: 'one.two three', cursor: 0, keys: 'W' },
  { name: 'b', text: 'one two three', cursor: 8, keys: 'b' },
  { name: 'e', text: 'one two three', cursor: 0, keys: 'e' },
  { name: 'ge', text: 'abc def ghi', cursor: 5, keys: 'ge' },
  { name: '2ge', text: 'abc def ghi', cursor: 8, keys: '2ge' },
  { name: 'gE', text: 'abc de.f ghi', cursor: 6, keys: 'gE' },
  { name: 'gj', text: 'abc\ndef', cursor: 0, keys: 'gj' },
  { name: 'gk', text: 'abc\ndef', cursor: 4, keys: 'gk' },
  { name: '{ }', text: 'one\n\ntwo\nthree\n\nfour', cursor: 12, keys: '}' },
  { name: 'percent', text: '(one (two) three)', cursor: 0, keys: '%' },
  { name: 'g_', text: 'one two  ', cursor: 0, keys: 'g_' },
  { name: '_', text: 'one\n  two', cursor: 1, keys: '2_' },
  { name: '+', text: 'one\ntwo\nthree', cursor: 0, keys: '2+' },
  { name: '-', text: 'one\ntwo\nthree', cursor: 8, keys: '2-' },
  { name: 'f', text: 'a,b,c', cursor: 0, keys: 'f,' },
  { name: '2f', text: 'a,b,c', cursor: 0, keys: '2f,' },
  { name: 't', text: 'a,b,c', cursor: 0, keys: 't,' },
  { name: 'F', text: 'a,b,c', cursor: 4, keys: 'F,' },
  { name: 'T', text: 'a,b,c', cursor: 4, keys: 'T,' },
  { name: ';', text: 'a,b,c', cursor: 0, keys: 'f,;' },
  { name: ',', text: 'a,b,c', cursor: 0, keys: 'f,,' },
  { name: 'gg', text: 'one\ntwo\nthree', cursor: 8, keys: 'gg' },
  { name: 'G', text: 'one\ntwo\nthree', cursor: 0, keys: 'G' },
  { name: '2G', text: 'one\ntwo\nthree', cursor: 0, keys: '2G' },
  { name: 'g0', text: '  hello', cursor: 5, keys: 'g0' },
  { name: 'g^', text: '  hello', cursor: 5, keys: 'g^' },
  { name: 'g$', text: 'abc\ndef', cursor: 0, keys: 'g$' },

  // Operators + text objects
  { name: 'dw', text: 'one two three', cursor: 0, keys: 'dw' },
  { name: '2dw', text: 'one two three', cursor: 0, keys: '2dw' },
  { name: 'd2w', text: 'one two three', cursor: 0, keys: 'd2w' },
  { name: 'd$', text: 'one two', cursor: 0, keys: 'd$' },
  { name: 'd0', text: 'one two', cursor: 4, keys: 'd0' },
  { name: 'dd', text: 'one\ntwo\nthree', cursor: 4, keys: 'dd' },
  { name: '2dd', text: 'one\ntwo\nthree', cursor: 4, keys: '2dd' },
  { name: 'dj', text: 'one\ntwo\nthree', cursor: 0, keys: 'dj' },
  { name: 'dG', text: 'one\ntwo\nthree', cursor: 4, keys: 'dG' },
  { name: 'dgg', text: 'one\ntwo\nthree', cursor: 8, keys: 'dgg' },
  { name: 'd_', text: 'one\n  two\nthree', cursor: 1, keys: 'd_' },
  { name: 'd2_', text: 'one\n  two\nthree', cursor: 1, keys: 'd2_' },
  { name: 'd+', text: 'one\n  two\nthree', cursor: 1, keys: 'd+' },
  { name: 'd-', text: 'one\n  two\nthree', cursor: 6, keys: 'd-' },
  { name: 'dge', text: 'abc def ghi', cursor: 5, keys: 'dge' },
  { name: 'cw', text: 'one two', cursor: 0, keys: 'cwX<Esc>' },
  { name: 'ciw', text: 'one two', cursor: 0, keys: 'ciwX<Esc>' },
  { name: 'di"', text: 'say "hello" now', cursor: 6, keys: 'di"' },
  { name: 'da(', text: 'f(a(b)c)d', cursor: 4, keys: 'da(' },
  { name: 'dip', text: 'one\ntwo\n\nfour', cursor: 5, keys: 'dip' },
  { name: 'dap', text: 'one\ntwo\n\nfour', cursor: 5, keys: 'dap' },
  { name: '2D', text: 'abc\ndef\nghi', cursor: 1, keys: '2D' },
  { name: '2C', text: 'abc\ndef\nghi', cursor: 1, keys: '2CX<Esc>' },

  // Edits, paste, join, counts, ctrl
  { name: 'x', text: 'abc', cursor: 1, keys: 'x' },
  { name: '3x', text: 'abcdef', cursor: 1, keys: '3x' },
  { name: 'X', text: 'abc', cursor: 2, keys: 'X' },
  { name: 's', text: 'abc', cursor: 1, keys: 'sX<Esc>' },
  { name: 'S', text: 'one\ntwo', cursor: 0, keys: 'SX<Esc>' },
  { name: 'r', text: 'abc', cursor: 1, keys: 'rX' },
  { name: '~', text: 'abc', cursor: 1, keys: '~' },
  { name: 'J', text: 'one\ntwo\nthree', cursor: 0, keys: 'J' },
  { name: '2J', text: 'one\ntwo\nthree', cursor: 0, keys: '2J' },
  { name: 'gJ', text: 'one\ntwo\nthree', cursor: 0, keys: 'gJ' },
  { name: '2gJ', text: 'one\ntwo\nthree', cursor: 0, keys: '2gJ' },
  { name: 'yy p', text: 'one\ntwo', cursor: 0, keys: 'yyp' },
  { name: 'yw last P', text: 'one two', cursor: 4, keys: 'ywP' },
  { name: 'dw last', text: 'one two', cursor: 4, keys: 'dw' },
  { name: 'w last word', text: 'one two', cursor: 4, keys: 'w' },
  { name: 'yw', text: 'one two', cursor: 0, keys: 'yww' },
  { name: 'yy gp', text: 'one\ntwo', cursor: 0, keys: 'yygp' },
  { name: 'yy gP', text: 'one\ntwo', cursor: 0, keys: 'yygP' },
  { name: 'yw gp', text: 'one two', cursor: 0, keys: 'ywgp' },
  { name: 'J dot', text: 'one\ntwo\nthree\nfour', cursor: 0, keys: 'J.' },
  { name: 'x dot', text: 'abcd', cursor: 0, keys: 'x.' },
  { name: '2. dot', text: 'abcdef', cursor: 0, keys: 'x2.' },
  { name: 'Ctrl-a', text: 'a 41 b', cursor: 2, keys: '<C-a>' },
  { name: '3 Ctrl-a', text: 'a 41 b', cursor: 2, keys: '3<C-a>' },
  { name: 'Ctrl-x', text: 'a 41 b', cursor: 2, keys: '<C-x>' },
  { name: 'Ctrl-a leading zeros', text: '007', cursor: 0, keys: '<C-a>' },

  // Visual mode
  { name: 'vl d', text: 'abcdef', cursor: 0, keys: 'vld' },
  { name: 'vj d', text: 'abc\ndef\nghi', cursor: 1, keys: 'vjd' },
  { name: 'Vj d', text: 'one\ntwo\nthree', cursor: 0, keys: 'Vjd' },
  { name: 'viw d', text: 'one two', cursor: 1, keys: 'viwd' },
  { name: 'vi" y', text: 'say "hello" now', cursor: 6, keys: 'vi"y' },
  { name: 'vj ~', text: 'abc\ndef', cursor: 1, keys: 'vj~' },
  { name: 'vj U', text: 'aBc\ndEf', cursor: 1, keys: 'vjU' },
  { name: 'vj u', text: 'AbC\nDeF', cursor: 1, keys: 'vju' },
  { name: 'vj rX', text: 'abc\ndef', cursor: 1, keys: 'vjrX' },
  { name: 'V rX', text: 'abc\ndef', cursor: 1, keys: 'VrX' },
  { name: 'V ~', text: 'abc\ndef', cursor: 1, keys: 'V~' },
  { name: 'vj J', text: 'abc\ndef\nghi', cursor: 1, keys: 'vjJ' },
  { name: 'vj gJ', text: 'abc\ndef\nghi', cursor: 1, keys: 'vjgJ' },
  { name: 'V J single line', text: 'abc\ndef', cursor: 1, keys: 'VJ' },
  { name: 'vp', text: 'abc def', cursor: 0, keys: 'ywvlp' },
  { name: 'gv d', text: 'abcdef', cursor: 0, keys: 'vl<Esc>gvd' },

  // Insert + counts + dot
  { name: 'i', text: 'abc', cursor: 1, keys: 'iXY<Esc>' },
  { name: 'a', text: 'abc', cursor: 1, keys: 'aXY<Esc>' },
  { name: 'I', text: '  abc', cursor: 4, keys: 'I> <Esc>' },
  { name: 'A', text: 'abc', cursor: 0, keys: 'A!<Esc>' },
  { name: 'o', text: 'abc\ndef', cursor: 0, keys: 'oX<Esc>' },
  { name: 'O', text: 'abc\ndef', cursor: 0, keys: 'OX<Esc>' },
  { name: '3i count', text: 'abc', cursor: 0, keys: '3i!<Esc>' },
  { name: '2a count', text: 'abc', cursor: 0, keys: '2a!<Esc>' },
  { name: '2A count', text: 'abc', cursor: 0, keys: '2A!<Esc>' },
  { name: 'insert dot', text: 'abc', cursor: 0, keys: 'a!<Esc>.' },
  { name: 'insert dot count', text: 'abc', cursor: 0, keys: 'a!<Esc>2.' },
  { name: '3i dot', text: 'abc', cursor: 0, keys: '3i!<Esc>.' },
  { name: '3i 2dot', text: 'abc', cursor: 0, keys: '3i!<Esc>2.' },

  // Search
  { name: '/ search', text: 'foo bar foo\nbaz foo', cursor: 0, keys: '/foo<CR>' },
  { name: '? search', text: 'foo bar foo\nbaz foo', cursor: 12, keys: '?foo<CR>' },
  { name: 'n', text: 'foo bar foo\nbaz foo', cursor: 0, keys: '/foo<CR>n' },
  { name: '2n', text: 'foo bar foo\nbaz foo', cursor: 0, keys: '/foo<CR>2n' },
  { name: 'N', text: 'foo bar foo\nbaz foo', cursor: 0, keys: '/foo<CR>N' },
  { name: '*', text: 'foo bar foo\nbaz foo', cursor: 0, keys: '*' },
  { name: '2*', text: 'foo bar foo\nbaz foo', cursor: 0, keys: '2*' },
  { name: '#', text: 'foo bar foo\nbaz foo', cursor: 12, keys: '#' },
];

const editors = findEditors();

describe.runIf(editors.length > 0)('Vim/Neovim differential parity', () => {
  it('matches installed Vim and Neovim for supported commands', () => {
    const mismatches: string[] = [];
    for (const editor of editors) {
      for (const testCase of CASES) {
        let real: RealResult;
        try {
          real = runReal(editor, testCase.text, testCase.cursor, testCase.keys);
        } catch (error) {
          mismatches.push(`${editor} ${testCase.name}: real editor error ${String(error)}`);
          continue;
        }
        const harness = makeHarness(testCase.text, testCase.cursor);
        for (const token of parseKeys(testCase.keys)) {
          harness.press(token.event.key, token.event);
        }
        const actual = {
          text: harness.text,
          cursor: harness.engine.mode === 'insert' ? harness.caret : harness.engine.cursor,
        };
        if (
          actual.text !== real.text ||
          (!testCase.skipCursor && actual.cursor !== real.cursor)
        ) {
          mismatches.push(
            `${editor} ${testCase.name} [${testCase.keys}]: expected ${JSON.stringify(real)} got ${JSON.stringify(actual)}`,
          );
        }
      }
    }
    expect(mismatches).toEqual([]);
  });
});
