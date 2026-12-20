import { countGraphemes, graphemeAt, nextGrapheme, prevGrapheme } from './graphemes.js';

export interface LineRange {
  /** Offset of the first character of the line. */
  start: number;
  /** Offset of the line break (or text.length for the last line); excluded from the line. */
  end: number;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** Offset of the start of the line containing `offset`. */
export function lineStartAt(text: string, offset: number): number {
  const pos = clamp(offset, 0, text.length);
  if (pos === 0) return 0;
  const index = text.lastIndexOf('\n', pos - 1);
  return index + 1;
}

/** Offset of the line break ending the line containing `offset` (or text.length). */
export function lineEndAt(text: string, offset: number): number {
  const pos = clamp(offset, 0, text.length);
  const index = text.indexOf('\n', pos);
  return index === -1 ? text.length : index;
}

export function lineCount(text: string): number {
  let count = 1;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '\n') count += 1;
  }
  return count;
}

/** 0-based line index containing `offset`. */
export function lineIndexAt(text: string, offset: number): number {
  const pos = clamp(offset, 0, text.length);
  let line = 0;
  for (let i = 0; i < pos; i += 1) {
    if (text[i] === '\n') line += 1;
  }
  return line;
}

/** Range of the 0-based `line`. Out-of-range lines clamp to the last line. */
export function lineRange(text: string, line: number): LineRange {
  const total = lineCount(text);
  const target = clamp(line, 0, total - 1);
  let current = 0;
  let start = 0;
  for (let i = 0; i <= text.length; i += 1) {
    if (i === text.length || text[i] === '\n') {
      if (current === target) return { start, end: i };
      current += 1;
      start = i + 1;
    }
  }
  return { start: text.length, end: text.length };
}

/** Offset of the first non-blank character on the line, or `start` if the line is all blank. */
export function firstNonBlank(text: string, start: number, end: number): number {
  let i = start;
  while (i < end) {
    const ch = graphemeAt(text, i, end);
    if (ch !== ' ' && ch !== '\t' && ch !== '\u00a0') return i;
    i = nextGrapheme(text, i, end);
  }
  return start;
}

/**
 * Normalize a position for normal mode: the cursor sits *on* a character.
 * On a non-empty line, an offset at the line break snaps back to the start of
 * the last grapheme. Empty lines keep their single (empty) position.
 */
export function normalizeNormal(text: string, offset: number): number {
  const pos = clamp(offset, 0, text.length);
  const start = lineStartAt(text, pos);
  const end = lineEndAt(text, pos);
  if (start === end) return start;
  if (pos >= end) return prevGrapheme(text, end, start);
  return pos;
}

/** Like normalizeNormal but never leaves a non-empty line; used for visual/motion targets. */
export function clampToChar(text: string, offset: number): number {
  return normalizeNormal(text, offset);
}

/** Offset of the last character on a line (or line start for an empty line). */
export function lastCharOffset(text: string, start: number, end: number): number {
  if (start === end) return start;
  return prevGrapheme(text, end, start);
}

/** Grapheme column (0-based) of `offset` within its line. */
export function columnAt(text: string, offset: number): number {
  const start = lineStartAt(text, offset);
  return countGraphemes(text.slice(start, clamp(offset, start, text.length)));
}

/** Offset of the grapheme at `column` on the line, clamped to the last character (or empty line position). */
export function offsetAtColumn(text: string, line: LineRange, column: number): number {
  if (line.start === line.end) return line.start;
  let offset = line.start;
  let current = 0;
  while (offset < line.end && current < column) {
    const next = nextGrapheme(text, offset, line.end);
    if (next >= line.end) break;
    offset = next;
    current += 1;
  }
  return offset;
}

/** Offset at the line's end (for insert-mode caret placement). */
export function offsetAtColumnEnd(text: string, line: LineRange, column: number): number {
  let offset = line.start;
  let current = 0;
  while (offset < line.end && current < column) {
    const next = nextGrapheme(text, offset, line.end);
    offset = next;
    current += 1;
  }
  return offset;
}

/** First word/WORD character run helpers used by motions and text objects. */
export type CharClass = 'word' | 'punct' | 'space' | 'newline' | 'end';

const WORD_CHAR = /[\p{L}\p{N}_]/u;

export function isKeywordChar(ch: string): boolean {
  return ch.length > 0 && WORD_CHAR.test(ch);
}

export function classifyGrapheme(
  text: string,
  offset: number,
  bigWord: boolean,
): CharClass {
  if (offset >= text.length) return 'end';
  const code = text.charCodeAt(offset);
  if (code === 10) return 'newline';
  const end = lineEndAt(text, offset);
  const ch = graphemeAt(text, offset, end);
  if (ch === '' || /\s/u.test(ch)) return 'space';
  if (bigWord) return 'word';
  return isKeywordChar(ch) ? 'word' : 'punct';
}

/** Next character position, crossing line breaks (newline index is a position). */
export function nextPos(text: string, offset: number): number | null {
  if (offset >= text.length) return null;
  if (text[offset] === '\n') return offset + 1 <= text.length ? offset + 1 : null;
  const end = lineEndAt(text, offset);
  const next = nextGrapheme(text, offset, end);
  if (next < end) return next;
  return end < text.length ? end : null;
}

/** Previous character position, crossing line breaks (newline index is a position). */
export function prevPos(text: string, offset: number): number | null {
  if (offset <= 0) return null;
  const start = lineStartAt(text, offset);
  if (offset > start) return prevGrapheme(text, offset, start);
  return offset - 1;
}

export interface TextDiff {
  from: number;
  to: number;
  text: string;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

/**
 * Minimal single-range replacement turning `oldText` into `newText`, or null
 * when they are equal. Never splits a surrogate pair at the range edges.
 */
export function diffReplace(oldText: string, newText: string): TextDiff | null {
  if (oldText === newText) return null;

  const minLength = Math.min(oldText.length, newText.length);
  let prefix = 0;
  while (prefix < minLength && oldText[prefix] === newText[prefix]) prefix += 1;

  let suffix = 0;
  while (
    suffix < minLength - prefix &&
    oldText[oldText.length - 1 - suffix] === newText[newText.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  // Do not cut a surrogate pair in half at the prefix boundary.
  while (prefix > 0) {
    const oldCode = oldText.charCodeAt(prefix - 1);
    const newCode = newText.charCodeAt(prefix - 1);
    if (isHighSurrogate(oldCode) || isHighSurrogate(newCode)) {
      prefix -= 1;
    } else {
      break;
    }
  }
  while (suffix > 0) {
    const oldCode = oldText.charCodeAt(oldText.length - suffix);
    const newCode = newText.charCodeAt(newText.length - suffix);
    if (isLowSurrogate(oldCode) || isLowSurrogate(newCode)) {
      suffix -= 1;
    } else {
      break;
    }
  }

  return {
    from: prefix,
    to: oldText.length - suffix,
    text: newText.slice(prefix, newText.length - suffix),
  };
}

/** Longest common prefix/suffix split used for insert-session capture. */
export function splitInsertion(before: string, after: string): { at: number; inserted: string } {
  const diff = diffReplace(before, after);
  if (!diff) return { at: before.length, inserted: '' };
  return { at: diff.from, inserted: diff.text };
}
