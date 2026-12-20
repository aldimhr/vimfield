import { graphemeAt, nextGrapheme, prevGrapheme } from './graphemes.js';
import { isKeywordChar, lineEndAt, lineStartAt } from './text.js';

export interface SearchState {
  pattern: string;
  /** 1 = forward, -1 = backward. */
  dir: 1 | -1;
  wholeWord: boolean;
}

function boundaryOk(text: string, start: number, length: number, wholeWord: boolean): boolean {
  if (!wholeWord) return true;
  if (start > 0) {
    const before = graphemeAt(text, start - 1, lineEndAt(text, start - 1));
    if (isKeywordChar(before)) return false;
  }
  const end = start + length;
  if (end < text.length) {
    const after = graphemeAt(text, end, lineEndAt(text, end));
    if (isKeywordChar(after)) return false;
  }
  return true;
}

function collectMatches(text: string, pattern: string, wholeWord: boolean): number[] {
  const positions: number[] = [];
  if (!pattern) return positions;
  let index = text.indexOf(pattern, 0);
  while (index !== -1) {
    if (boundaryOk(text, index, pattern.length, wholeWord)) positions.push(index);
    index = text.indexOf(pattern, index + Math.max(1, pattern.length));
  }
  return positions;
}

/**
 * Find the next match of `pattern` relative to `cursor`.
 * Forward searches strictly after `cursor`; backward strictly before it.
 * Wraps around the buffer. Returns the match start offset or null.
 */
export function findSearch(
  text: string,
  pattern: string,
  cursor: number,
  dir: 1 | -1,
  wholeWord: boolean,
): number | null {
  const matches = collectMatches(text, pattern, wholeWord);
  if (matches.length === 0) return null;

  if (dir === 1) {
    const next = matches.find((position) => position > cursor);
    return next ?? matches[0]!;
  }
  const previous = [...matches].reverse().find((position) => position < cursor);
  return previous ?? matches[matches.length - 1]!;
}

/** The keyword (word character) run under the cursor, or null. */
export function wordUnderCursor(text: string, cursor: number): string | null {
  const start = lineStartAt(text, cursor);
  const end = lineEndAt(text, cursor);
  const ch = graphemeAt(text, cursor, end);
  if (!ch || !isKeywordChar(ch)) return null;

  let from = cursor;
  while (from > start) {
    const previous = prevGrapheme(text, from, start);
    const previousChar = graphemeAt(text, previous, from);
    if (!previousChar || !isKeywordChar(previousChar)) break;
    from = previous;
  }

  let to = cursor;
  while (to < end) {
    const current = graphemeAt(text, to, end);
    if (!current || !isKeywordChar(current)) break;
    to = nextGrapheme(text, to, end);
  }
  return text.slice(from, to);
}
