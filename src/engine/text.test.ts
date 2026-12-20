import { describe, expect, it } from 'vitest';
import {
  countGraphemes,
  graphemeAt,
  graphemeStarts,
  nextGrapheme,
  prevGrapheme,
} from './graphemes.js';
import {
  diffReplace,
  lineCount,
  lineEndAt,
  lineIndexAt,
  lineRange,
  lineStartAt,
  normalizeNormal,
  splitInsertion,
} from './text.js';
import { findSearch } from './search.js';

describe('grapheme helpers', () => {
  it('steps over surrogate pairs', () => {
    const text = 'a😀b';
    expect(nextGrapheme(text, 0)).toBe(1);
    expect(nextGrapheme(text, 1)).toBe(3);
    expect(nextGrapheme(text, 3)).toBe(4);
    expect(prevGrapheme(text, 4)).toBe(3);
    expect(prevGrapheme(text, 3)).toBe(1);
    expect(prevGrapheme(text, 1)).toBe(0);
    expect(graphemeAt(text, 1)).toBe('😀');
    expect(countGraphemes(text)).toBe(3);
    expect(graphemeStarts(text)).toEqual([0, 1, 3]);
  });

  it('treats combining sequences and ZWJ emoji as single clusters', () => {
    const text = 'e\u0301x'; // é (combining) + x
    expect(nextGrapheme(text, 0)).toBe(2);
    expect(graphemeAt(text, 0)).toBe('e\u0301');
    expect(countGraphemes(text)).toBe(2);

    const family = '👨\u200d👩\u200d👧\u200d👦!';
    expect(countGraphemes(family)).toBe(2);
    expect(nextGrapheme(family, 0)).toBe(family.length - 1);
  });

  it('respects limits and floors', () => {
    const text = 'ab\ncd';
    expect(nextGrapheme(text, 1, 2)).toBe(2);
    expect(prevGrapheme(text, 4, 3)).toBe(3);
    expect(nextGrapheme('', 0)).toBe(0);
    expect(prevGrapheme('', 0)).toBe(0);
  });
});

describe('line helpers', () => {
  const text = 'one\ntwo\n\nfour';

  it('finds line starts and ends', () => {
    expect(lineStartAt(text, 0)).toBe(0);
    expect(lineStartAt(text, 5)).toBe(4);
    expect(lineStartAt(text, 7)).toBe(4); // newline belongs to the line it ends
    expect(lineStartAt(text, 8)).toBe(8); // empty line
    expect(lineEndAt(text, 5)).toBe(7);
    expect(lineEndAt(text, 8)).toBe(8);
    expect(lineEndAt(text, 9)).toBe(text.length);
  });

  it('handles trailing newlines and empty text', () => {
    expect(lineCount('')).toBe(1);
    expect(lineCount('a\n')).toBe(2);
    expect(lineStartAt('a\n', 2)).toBe(2);
    expect(lineEndAt('a\n', 2)).toBe(2);
    expect(lineRange('a\n', 1)).toEqual({ start: 2, end: 2 });
  });

  it('line ranges and indices', () => {
    expect(lineRange(text, 0)).toEqual({ start: 0, end: 3 });
    expect(lineRange(text, 1)).toEqual({ start: 4, end: 7 });
    expect(lineRange(text, 2)).toEqual({ start: 8, end: 8 });
    expect(lineRange(text, 3)).toEqual({ start: 9, end: 13 });
    expect(lineRange(text, 99)).toEqual({ start: 9, end: 13 });
    expect(lineIndexAt(text, 0)).toBe(0);
    expect(lineIndexAt(text, 7)).toBe(1);
    expect(lineIndexAt(text, 8)).toBe(2);
    expect(lineIndexAt(text, 13)).toBe(3);
  });
});

describe('normalizeNormal', () => {
  it('snaps line-end offsets back to the last character', () => {
    expect(normalizeNormal('abc', 3)).toBe(2);
    expect(normalizeNormal('abc\ndef', 3)).toBe(2);
    expect(normalizeNormal('abc\ndef', 4)).toBe(4);
    expect(normalizeNormal('😀', 2)).toBe(0);
  });

  it('keeps empty lines and clamps out-of-range offsets', () => {
    expect(normalizeNormal('a\n\nb', 2)).toBe(2);
    expect(normalizeNormal('a\n\n', 3)).toBe(3);
    expect(normalizeNormal('abc', 99)).toBe(2);
    expect(normalizeNormal('', 5)).toBe(0);
  });
});

describe('diffReplace', () => {
  it('returns null for equal strings', () => {
    expect(diffReplace('abc', 'abc')).toBeNull();
    expect(diffReplace('', '')).toBeNull();
  });

  it('computes minimal single-range edits', () => {
    expect(diffReplace('hello world', 'hello brave world')).toEqual({
      from: 6,
      to: 6,
      text: 'brave ',
    });
    expect(diffReplace('hello world', 'hello')).toEqual({ from: 5, to: 11, text: '' });
    expect(diffReplace('abc', 'axc')).toEqual({ from: 1, to: 2, text: 'x' });
    expect(diffReplace('', 'new')).toEqual({ from: 0, to: 0, text: 'new' });
    expect(diffReplace('old', '')).toEqual({ from: 0, to: 3, text: '' });
  });

  it('never splits surrogate pairs', () => {
    // 😀 (U+1F600) -> 😃 (U+1F603) share the high surrogate; replacement must cover both units.
    expect(diffReplace('a😀b', 'a😃b')).toEqual({ from: 1, to: 3, text: '😃' });
    expect(diffReplace('a😀b', 'a😀c')).toEqual({ from: 3, to: 4, text: 'c' });
    expect(diffReplace('😀', '😀😀')).toEqual({ from: 2, to: 2, text: '😀' });
  });

  it('applying the diff reproduces the new text', () => {
    const cases: [string, string][] = [
      ['abc', 'abXc'],
      ['one\ntwo', 'one\n\n two'],
      ['', 'x'],
      ['x', ''],
      ['a😀b', 'a😃b'],
    ];
    for (const [before, after] of cases) {
      const diff = diffReplace(before, after);
      const result = diff
        ? before.slice(0, diff.from) + diff.text + before.slice(diff.to)
        : before;
      expect(result).toBe(after);
    }
  });

  it('splitInsertion reports where text was inserted', () => {
    expect(splitInsertion('hello world', 'hello brave world')).toEqual({
      at: 6,
      inserted: 'brave ',
    });
    expect(splitInsertion('abc', 'abc')).toEqual({ at: 3, inserted: '' });
    expect(splitInsertion('one two', 'one two')).toEqual({ at: 7, inserted: '' });
  });
});

describe('findSearch', () => {
  it('finds forward/backward matches, wrapping around', () => {
    const text = 'foo bar foo baz';
    expect(findSearch(text, 'foo', 0, 1, false)).toBe(8);
    expect(findSearch(text, 'foo', 8, 1, false)).toBe(0);
    expect(findSearch(text, 'foo', 8, -1, false)).toBe(0);
    expect(findSearch(text, 'foo', 0, -1, false)).toBe(8);
    expect(findSearch(text, 'nope', 0, 1, false)).toBeNull();
  });

  it('respects wholeWord boundaries', () => {
    const text = 'foo foobar foo';
    expect(findSearch(text, 'foo', 0, 1, false)).toBe(4); // foobar contains foo
    expect(findSearch(text, 'foo', 0, 1, true)).toBe(11);
  });

  it('handles special regex characters literally', () => {
    const text = 'a.b axb a.b';
    expect(findSearch(text, 'a.b', 0, 1, false)).toBe(8);
  });
});
