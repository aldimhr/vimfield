import { graphemeAt, nextGrapheme, prevGrapheme } from './graphemes.js';
import {
  classifyGrapheme,
  lineCount,
  lineEndAt,
  lineIndexAt,
  lineRange,
  lineStartAt,
  normalizeNormal,
} from './text.js';

export interface TextObjectResult {
  from: number;
  to: number;
  linewise?: boolean;
}

function isSpaceChar(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\u00a0';
}

/** Maximal run of space/tab within [floor, ceiling) around `offset`. */
function spaceRun(
  text: string,
  offset: number,
  floor: number,
  ceiling: number,
): { from: number; to: number } | null {
  const ch = graphemeAt(text, offset, ceiling);
  if (!ch || !isSpaceChar(ch)) return null;
  let from = offset;
  while (from > floor) {
    const previous = prevGrapheme(text, from, floor);
    const pch = graphemeAt(text, previous, from);
    if (!pch || !isSpaceChar(pch)) break;
    from = previous;
  }
  let to = offset;
  while (to < ceiling) {
    const current = graphemeAt(text, to, ceiling);
    if (!current || !isSpaceChar(current)) break;
    to = nextGrapheme(text, to, ceiling);
  }
  return { from, to };
}

/** Maximal non-whitespace run within [floor, ceiling) containing `offset`. */
function wordRun(
  text: string,
  offset: number,
  floor: number,
  ceiling: number,
  bigWord: boolean,
  matchClass = true,
): { from: number; to: number } | null {
  const ch = graphemeAt(text, offset, ceiling);
  if (!ch || /\s/u.test(ch)) return null;
  const cls = classifyGrapheme(text, offset, bigWord);
  let from = offset;
  while (from > floor) {
    const previous = prevGrapheme(text, from, floor);
    const pch = graphemeAt(text, previous, from);
    if (!pch || /\s/u.test(pch)) break;
    if (matchClass && !bigWord && classifyGrapheme(text, previous, bigWord) !== cls) break;
    from = previous;
  }
  let to = offset;
  while (to < ceiling) {
    const current = graphemeAt(text, to, ceiling);
    if (!current || /\s/u.test(current)) break;
    if (matchClass && !bigWord && classifyGrapheme(text, to, bigWord) !== cls) break;
    to = nextGrapheme(text, to, ceiling);
  }
  return { from, to };
}

function resolveWordObject(
  text: string,
  cursor: number,
  prefix: 'i' | 'a',
  key: 'w' | 'W',
): TextObjectResult | null {
  const bigWord = key === 'W';
  const lineStart = lineStartAt(text, cursor);
  const lineEnd = lineEndAt(text, cursor);

  const ch = graphemeAt(text, cursor, lineEnd);
  if (!ch) return null;

  if (/\s/u.test(ch)) {
    const spaces = spaceRun(text, cursor, lineStart, lineEnd);
    if (!spaces) return null;
    if (prefix === 'i') return { from: spaces.from, to: spaces.to };
    // a + whitespace: whitespace plus following word, else preceding word.
    const afterSpace = spaces.to < lineEnd ? wordRun(text, spaces.to, lineStart, lineEnd, bigWord, true) : null;
    if (afterSpace) return { from: spaces.from, to: afterSpace.to };
    if (spaces.from > lineStart) {
      const previousPos = prevGrapheme(text, spaces.from, lineStart);
      const before = wordRun(text, previousPos, lineStart, lineEnd, bigWord, true);
      if (before) return { from: before.from, to: spaces.to };
    }
    return { from: spaces.from, to: spaces.to };
  }

  const word = wordRun(text, cursor, lineStart, lineEnd, bigWord, true);
  if (!word) return null;
  if (prefix === 'i') return { from: word.from, to: word.to };

  // a + word: include trailing whitespace on the line, else leading whitespace.
  const trailing = word.to < lineEnd ? spaceRun(text, word.to, lineStart, lineEnd) : null;
  if (trailing) return { from: word.from, to: trailing.to };
  if (word.from > lineStart) {
    const leading = spaceRun(text, prevGrapheme(text, word.from, lineStart), lineStart, lineEnd);
    if (leading) return { from: leading.from, to: word.to };
  }
  return { from: word.from, to: word.to };
}

const BRACKETS: Record<string, [string, string]> = {
  '(': ['(', ')'],
  ')': ['(', ')'],
  b: ['(', ')'],
  '{': ['{', '}'],
  '}': ['{', '}'],
  B: ['{', '}'],
  '[': ['[', ']'],
  ']': ['[', ']'],
  '<': ['<', '>'],
  '>': ['<', '>'],
};

function resolveBracketObject(
  text: string,
  cursor: number,
  prefix: 'i' | 'a',
  key: string,
): TextObjectResult | null {
  const pair = BRACKETS[key];
  if (!pair) return null;
  const [open, close] = pair;

  let opener = -1;
  const atCursor = text[cursor];

  if (atCursor === open) {
    opener = cursor;
  } else if (atCursor === close) {
    let depth = 0;
    for (let i = cursor; i >= 0; i -= 1) {
      if (text[i] === close) depth += 1;
      else if (text[i] === open) {
        depth -= 1;
        if (depth === 0) {
          opener = i;
          break;
        }
      }
    }
  } else {
    let depth = 0;
    for (let i = cursor - 1; i >= 0; i -= 1) {
      const ch = text[i];
      if (ch === close) depth += 1;
      else if (ch === open) {
        if (depth === 0) {
          opener = i;
          break;
        }
        depth -= 1;
      }
    }
  }
  if (opener === -1) return null;

  let closer = -1;
  let depth = 0;
  for (let i = opener + 1; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === open) depth += 1;
    else if (ch === close) {
      if (depth === 0) {
        closer = i;
        break;
      }
      depth -= 1;
    }
  }
  if (closer === -1) return null;

  return prefix === 'i'
    ? { from: opener + 1, to: closer }
    : { from: opener, to: closer + 1 };
}

function resolveQuoteObject(
  text: string,
  cursor: number,
  prefix: 'i' | 'a',
  quote: string,
): TextObjectResult | null {
  if (quote === '"' || quote === "'" || quote === '`') {
    const lineStart = lineStartAt(text, cursor);
    const lineEnd = lineEndAt(text, cursor);
    const positions: number[] = [];
    for (let i = lineStart; i < lineEnd; i += 1) {
      if (text[i] === quote) positions.push(i);
    }
    const pairs: [number, number][] = [];
    for (let i = 0; i + 1 < positions.length; i += 2) {
      pairs.push([positions[i]!, positions[i + 1]!]);
    }
    if (pairs.length === 0) return null;
    const inside = pairs.find(([left, right]) => cursor >= left && cursor <= right);
    const chosen = inside ?? pairs.find(([left]) => left > cursor) ?? null;
    if (!chosen) return null;
    const [left, right] = chosen;
    return prefix === 'i'
      ? { from: left + 1, to: right }
      : { from: left, to: right + 1 };
  }
  return null;
}

function lineBlock(text: string, firstLine: number, lastLine: number): TextObjectResult {
  const first = lineRange(text, firstLine);
  const last = lineRange(text, lastLine);
  const to = last.end < text.length ? last.end + 1 : last.end;
  return { from: first.start, to, linewise: true };
}

function isBlankLine(text: string, line: number): boolean {
  const range = lineRange(text, line);
  return /^\s*$/.test(text.slice(range.start, range.end));
}

function resolveParagraphObject(
  text: string,
  cursor: number,
  prefix: 'i' | 'a',
): TextObjectResult | null {
  const total = lineCount(text);
  const current = lineIndexAt(text, cursor);

  if (isBlankLine(text, current)) {
    let first = current;
    let last = current;
    while (first > 0 && isBlankLine(text, first - 1)) first -= 1;
    while (last < total - 1 && isBlankLine(text, last + 1)) last += 1;

    if (prefix === 'i') return lineBlock(text, first, last);

    if (last + 1 < total) {
      // blank run + following paragraph (+ its trailing blank lines)
      let end = last + 1;
      while (end < total - 1 && !isBlankLine(text, end + 1)) end += 1;
      return lineBlock(text, first, end);
    }
    if (first > 0) {
      let start = first - 1;
      while (start > 0 && !isBlankLine(text, start - 1)) start -= 1;
      return lineBlock(text, start, last);
    }
    return lineBlock(text, first, last);
  }

  let first = current;
  let last = current;
  while (first > 0 && !isBlankLine(text, first - 1)) first -= 1;
  while (last < total - 1 && !isBlankLine(text, last + 1)) last += 1;

  if (prefix === 'i') return lineBlock(text, first, last);

  let aroundLast = last;
  let extended = false;
  while (aroundLast < total - 1 && isBlankLine(text, aroundLast + 1)) {
    aroundLast += 1;
    extended = true;
  }
  if (!extended) {
    while (first > 0 && isBlankLine(text, first - 1)) first -= 1;
  }
  return lineBlock(text, first, aroundLast);
}

/** Resolve i/a + object key at the cursor. Returns offsets or null when not found. */
export function resolveTextObject(
  text: string,
  cursor: number,
  prefix: 'i' | 'a',
  key: string,
  _count = 1,
): TextObjectResult | null {
  const normalized = normalizeNormal(text, cursor);
  switch (key) {
    case 'w':
    case 'W':
      return resolveWordObject(text, normalized, prefix, key);
    case 'p':
      return resolveParagraphObject(text, normalized, prefix);
    case '(':
    case ')':
    case 'b':
    case '{':
    case '}':
    case 'B':
    case '[':
    case ']':
    case '<':
    case '>':
      return resolveBracketObject(text, normalized, prefix, key);
    case '"':
    case "'":
    case '`':
      return resolveQuoteObject(text, normalized, prefix, key);
    default:
      return null;
  }
}
