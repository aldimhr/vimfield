import { graphemeAt, nextGrapheme, prevGrapheme } from './graphemes.js';
import { findSearch, type SearchState } from './search.js';
import {
  clamp,
  classifyGrapheme,
  columnAt,
  firstNonBlank,
  lastCharOffset,
  lineCount,
  lineEndAt,
  lineIndexAt,
  lineRange,
  lineStartAt,
  nextPos,
  normalizeNormal,
  offsetAtColumn,
  prevPos,
} from './text.js';

export type FindCmd = 'f' | 'F' | 't' | 'T';

export interface FindState {
  cmd: FindCmd;
  char: string;
}

export interface MotionContext {
  text: string;
  cursor: number;
  /** Raw count; 0 means no count was given (effective count is 1). */
  count: number;
  preferredCol: number | null;
  find: FindState | null;
  search: SearchState | null;
  /** Adapter visual-line vertical motion hook (soft-wrapped textareas). */
  verticalMove?: (request: {
    cursor: number;
    delta: 1 | -1;
    count: number;
    preferredCol: number | null;
  }) => { target: number; desiredCol: number | null; failed?: boolean } | null;
}

export interface MotionResult {
  target: number;
  /** Motion is linewise (j, k, gg, G) when composed with an operator. */
  linewise?: boolean;
  /** Motion includes the character at `target`/at the cursor (e, $, f, F, t, T, %, g_). */
  inclusive?: boolean;
  failed?: boolean;
  /** j/k style motion: remember the desired grapheme column. */
  preserveColumn?: boolean;
  desiredCol?: number;
  /** ; and , update the stored find command. */
  newFind?: FindState;
  /** w/W exactly (for the cw -> ce special case and line-boundary clamping). */
  isWordForward?: boolean;
}

function moveHorizontally(text: string, cursor: number, count: number, dir: 1 | -1): number {
  const start = lineStartAt(text, cursor);
  const end = lineEndAt(text, cursor);
  let position = clamp(cursor, start, end);
  for (let step = 0; step < count; step += 1) {
    if (dir === 1) {
      const last = lastCharOffset(text, start, end);
      if (position >= last) return last;
      position = nextGrapheme(text, position, end);
      if (position > last) position = last;
    } else {
      if (position <= start) return start;
      position = prevGrapheme(text, position, start);
    }
  }
  return position;
}

function verticalMotion(ctx: MotionContext, delta: 1 | -1, count: number): MotionResult {
  if (ctx.verticalMove) {
    const result = ctx.verticalMove({
      cursor: ctx.cursor,
      delta,
      count,
      preferredCol: ctx.preferredCol,
    });
    if (result) {
      return {
        target: result.target,
        linewise: true,
        preserveColumn: true,
        desiredCol: result.desiredCol ?? undefined,
        failed: result.failed,
      };
    }
  }
  return moveVertical(ctx.text, ctx.cursor, delta, count, ctx.preferredCol);
}

function moveVertical(
  text: string,
  cursor: number,
  delta: number,
  count: number,
  preferredCol: number | null,
): MotionResult {
  const total = lineCount(text);
  const currentLine = lineIndexAt(text, cursor);
  const column = preferredCol ?? columnAt(text, cursor);
  const targetLine = clamp(currentLine + delta * count, 0, total - 1);
  const range = lineRange(text, targetLine);
  const raw = offsetAtColumn(text, range, column);
  const target = normalizeNormal(text, raw);
  return {
    target,
    linewise: true,
    preserveColumn: true,
    desiredCol: column,
    failed: targetLine === currentLine,
  };
}

function wordSpanAt(text: string, offset: number): { from: number; to: number } | null {
  if (offset >= text.length || text[offset] === '\n') return null;
  const start = lineStartAt(text, offset);
  const end = lineEndAt(text, offset);
  return { from: start, to: end };
}

/** One `w`/`W` step. Returns the next target offset, or null if there is none. */
function forwardWordStep(text: string, cursor: number, bigWord: boolean): number | null {
  const length = text.length;
  if (length === 0) return null;
  const startClass = classifyGrapheme(text, cursor, bigWord);

  if (startClass === 'space' || startClass === 'newline' || startClass === 'end') {
    let i: number | null = cursor;
    while (i !== null && i < length) {
      const cls = classifyGrapheme(text, i, bigWord);
      if (cls === 'space') {
        i = nextPos(text, i);
        continue;
      }
      if (cls === 'newline') {
        i += 1;
        if (i >= length) return null;
        if (text[i] === '\n') return i; // empty line is a stop
        continue;
      }
      return i;
    }
    return null;
  }

  // Skip the current run (word / punctuation / WORD).
  let i: number | null = cursor;
  while (i !== null && i < length && classifyGrapheme(text, i, bigWord) === startClass) {
    i = nextPos(text, i);
  }
  // Skip whitespace and line breaks; stop at an empty line.
  while (i !== null && i < length) {
    const cls = classifyGrapheme(text, i, bigWord);
    if (cls === 'space') {
      i = nextPos(text, i);
      continue;
    }
    if (cls === 'newline') {
      i += 1;
      if (i >= length) return null;
      if (text[i] === '\n') return i;
      continue;
    }
    return i;
  }
  return null;
}

/** One `b`/`B` step. */
function backwardWordStep(text: string, cursor: number, bigWord: boolean): number | null {
  if (cursor <= 0) return null;
  let position = prevPos(text, cursor);
  if (position === null) return null;

  const cls = classifyGrapheme(text, position, bigWord);
  if (cls === 'word' || cls === 'punct') {
    let start = position;
    for (;;) {
      const previous = prevPos(text, start);
      if (previous === null) break;
      if (classifyGrapheme(text, previous, bigWord) !== cls) break;
      start = previous;
    }
    return start;
  }

  while (position !== null) {
    const currentClass = classifyGrapheme(text, position, bigWord);
    if (currentClass === 'space') {
      position = prevPos(text, position);
      continue;
    }
    if (currentClass === 'newline') {
      // If the line this newline terminates is empty, that empty line is the stop.
      if (lineStartAt(text, position) === position) return position;
      position = prevPos(text, position);
      continue;
    }
    if (currentClass === 'end') return null;
    let start = position;
    for (;;) {
      const previous = prevPos(text, start);
      if (previous === null) break;
      if (classifyGrapheme(text, previous, bigWord) !== currentClass) break;
      start = previous;
    }
    return start;
  }
  return null;
}

/** One `e`/`E` step. */
function endWordStep(text: string, cursor: number, bigWord: boolean): number | null {
  const length = text.length;
  if (length === 0) return null;
  const cls = classifyGrapheme(text, cursor, bigWord);

  if (cls === 'word' || cls === 'punct') {
    const next = nextPos(text, cursor);
    if (next !== null && next < length && classifyGrapheme(text, next, bigWord) === cls) {
      let i = cursor;
      for (;;) {
        const following = nextPos(text, i);
        if (following === null || following >= length) break;
        if (classifyGrapheme(text, following, bigWord) !== cls) break;
        i = following;
      }
      return i;
    }
  }

  let i = nextPos(text, cursor);
  while (i !== null && i < length) {
    const currentClass = classifyGrapheme(text, i, bigWord);
    if (currentClass === 'word' || currentClass === 'punct') {
      while (true) {
        const following = nextPos(text, i);
        if (following === null || following >= length) break;
        if (classifyGrapheme(text, following, bigWord) !== currentClass) break;
        i = following;
      }
      return i;
    }
    i = nextPos(text, i);
  }
  return null;
}

function repeatWordMotion(
  text: string,
  cursor: number,
  count: number,
  step: (text: string, cursor: number) => number | null,
): number | null {
  let position = cursor;
  let moved = false;
  for (let i = 0; i < count; i += 1) {
    const next = step(text, position);
    if (next === null || next === position) break;
    position = next;
    moved = true;
  }
  return moved ? position : null;
}

function isBlankLine(text: string, line: number): boolean {
  const range = lineRange(text, line);
  return /^\s*$/.test(text.slice(range.start, range.end));
}

/** End of the word/WORD before the token containing `cursor` (used by ge/gE). */
function previousWordEndOffset(
  text: string,
  cursor: number,
  bigWord: boolean,
): number | null {
  if (cursor <= 0) return null;
  const charAtCursor = graphemeAt(text, cursor, text.length);
  let probe: number | null = cursor;
  if (
    charAtCursor &&
    charAtCursor !== '\n' &&
    classifyGrapheme(text, cursor, bigWord) !== 'space'
  ) {
    const cls = classifyGrapheme(text, cursor, bigWord);
    let tokenStart = cursor;
    for (;;) {
      const previous = prevPos(text, tokenStart);
      if (previous === null) break;
      if (classifyGrapheme(text, previous, bigWord) !== cls) break;
      tokenStart = previous;
    }
    probe = prevPos(text, tokenStart);
  }
  while (probe !== null) {
    const cls = classifyGrapheme(text, probe, bigWord);
    if (cls === 'space' || cls === 'newline') {
      probe = prevPos(text, probe);
      continue;
    }
    if (cls === 'end') return null;
    return probe;
  }
  return null;
}

function repeatPreviousWordEnd(
  text: string,
  cursor: number,
  bigWord: boolean,
  count: number,
): number | null {
  let position = cursor;
  let moved = false;
  for (let step = 0; step < count; step += 1) {
    const target = previousWordEndOffset(text, position, bigWord);
    if (target === null) break;
    position = target;
    moved = true;
  }
  return moved ? position : null;
}

function repeatSearchMotion(
  text: string,
  pattern: string,
  cursor: number,
  direction: 1 | -1,
  wholeWord: boolean,
  count: number,
): number | null {
  let position = cursor;
  let found = false;
  const steps = Math.max(1, count);
  for (let step = 0; step < steps; step += 1) {
    const target = findSearch(text, pattern, position, direction, wholeWord);
    if (target === null) return null;
    position = target;
    found = true;
  }
  return found ? position : null;
}

function paragraphForward(text: string, cursor: number, count: number): MotionResult {
  const total = lineCount(text);
  let line = lineIndexAt(text, cursor);
  let target: number | null = null;
  for (let step = 0; step < count; step += 1) {
    let found = -1;
    for (let candidate = line + 1; candidate < total; candidate += 1) {
      if (isBlankLine(text, candidate)) {
        found = candidate;
        break;
      }
    }
    if (found === -1) {
      // No further paragraph: motion ends at EOF (exclusive, so operators reach the end).
      return { target: text.length, failed: false };
    }
    line = found;
    target = lineRange(text, found).start;
  }
  return target === null ? { target: cursor, failed: true } : { target };
}

function paragraphBackward(text: string, cursor: number, count: number): MotionResult {
  let line = lineIndexAt(text, cursor);
  let target = 0;
  for (let step = 0; step < count; step += 1) {
    let found = -1;
    for (let candidate = line - 1; candidate >= 0; candidate -= 1) {
      if (isBlankLine(text, candidate)) {
        found = candidate;
        break;
      }
    }
    if (found === -1) return { target: 0 };
    line = found;
    target = lineRange(text, found).start;
  }
  return { target };
}

const OPEN_TO_CLOSE: Record<string, string> = { '(': ')', '[': ']', '{': '}' };
const CLOSE_TO_OPEN: Record<string, string> = { ')': '(', ']': '[', '}': '{' };

function matchBracket(text: string, cursor: number): number | null {
  const lineEnd = lineEndAt(text, cursor);
  let probe = cursor;
  while (probe < lineEnd) {
    const ch = text[probe] ?? '';
    if (ch === '(' || ch === ')' || ch === '[' || ch === ']' || ch === '{' || ch === '}') break;
    probe = nextGrapheme(text, probe, lineEnd);
  }
  if (probe >= lineEnd) return null;
  const bracket = text[probe]!;

  const closing = OPEN_TO_CLOSE[bracket];
  if (closing) {
    let depth = 0;
    for (let i = probe; i < text.length; i += 1) {
      const ch = text[i];
      if (ch === bracket) depth += 1;
      else if (ch === closing) {
        depth -= 1;
        if (depth === 0) return i;
      }
    }
    return null;
  }

  const opening = CLOSE_TO_OPEN[bracket];
  if (opening) {
    let depth = 0;
    for (let i = probe; i >= 0; i -= 1) {
      const ch = text[i];
      if (ch === bracket) depth += 1;
      else if (ch === opening) {
        depth -= 1;
        if (depth === 0) return i;
      }
    }
    return null;
  }
  return null;
}

/** Resolve a single-key motion (not find/till, which wait for a character argument). */
export function resolveMotionKey(ctx: MotionContext, key: string): MotionResult | null {
  const { text, cursor } = ctx;
  const count = ctx.count > 0 ? ctx.count : 1;

  switch (key) {
    case 'h':
    case 'ArrowLeft':
      return { target: moveHorizontally(text, cursor, count, -1) };
    case 'l':
    case 'ArrowRight':
    case ' ':
      return { target: moveHorizontally(text, cursor, count, 1) };
    case 'j':
    case 'ArrowDown':
      return verticalMotion(ctx, 1, count);
    case 'k':
    case 'ArrowUp':
      return verticalMotion(ctx, -1, count);
    case '0':
    case 'Home':
      return { target: lineStartAt(text, cursor) };
    case '^': {
      const start = lineStartAt(text, cursor);
      const end = lineEndAt(text, cursor);
      return { target: firstNonBlank(text, start, end) };
    }
    case '_': {
      const total = lineCount(text);
      const currentLine = lineIndexAt(text, cursor);
      const targetLine = clamp(currentLine + count - 1, 0, total - 1);
      const range = lineRange(text, targetLine);
      return {
        target: firstNonBlank(text, range.start, range.end),
        linewise: true,
      };
    }
    case '+':
    case '-': {
      const total = lineCount(text);
      const currentLine = lineIndexAt(text, cursor);
      const delta = key === '+' ? count : -count;
      const targetLine = clamp(currentLine + delta, 0, total - 1);
      if (targetLine === currentLine) {
        return { target: cursor, linewise: true, failed: true };
      }
      const range = lineRange(text, targetLine);
      return {
        target: firstNonBlank(text, range.start, range.end),
        linewise: true,
      };
    }
    case '$':
    case 'End': {
      const currentLine = lineIndexAt(text, cursor);
      const line = clamp(currentLine + count - 1, 0, lineCount(text) - 1);
      const range = lineRange(text, line);
      return {
        target: lastCharOffset(text, range.start, range.end),
        inclusive: true,
      };
    }
    case 'w':
    case 'W': {
      const bigWord = key === 'W';
      let target = repeatWordMotion(text, cursor, count, (t, c) =>
        forwardWordStep(t, c, bigWord),
      );
      if (target === null) {
        const lineEnd = lineEndAt(text, cursor);
        if (cursor < lineEnd) target = lineEnd;
        else return { target: cursor, failed: true };
      }
      return { target, isWordForward: true };
    }
    case 'b':
    case 'B': {
      const bigWord = key === 'B';
      const target = repeatWordMotion(text, cursor, count, (t, c) =>
        backwardWordStep(t, c, bigWord),
      );
      if (target === null) return { target: cursor, failed: true };
      return { target };
    }
    case 'e':
    case 'E': {
      const bigWord = key === 'E';
      const target = repeatWordMotion(text, cursor, count, (t, c) => endWordStep(t, c, bigWord));
      if (target === null) return { target: cursor, failed: true };
      return { target, inclusive: true };
    }
    case '{':
      return paragraphBackward(text, cursor, count);
    case '}':
      return paragraphForward(text, cursor, count);
    case '%': {
      const target = matchBracket(text, cursor);
      if (target === null) return { target: cursor, failed: true };
      return { target, inclusive: true };
    }
    case 'G': {
      const total = lineCount(text);
      const line = ctx.count > 0 ? ctx.count - 1 : total - 1;
      const range = lineRange(text, clamp(line, 0, total - 1));
      return {
        target: firstNonBlank(text, range.start, range.end),
        linewise: true,
      };
    }
    case ';':
    case ',': {
      if (!ctx.find) return { target: cursor, failed: true };
      const opposite: Record<FindCmd, FindCmd> = { f: 'F', F: 'f', t: 'T', T: 't' };
      const cmd = key === ';' ? ctx.find.cmd : opposite[ctx.find.cmd];
      const result = resolveFind(text, cursor, cmd, ctx.find.char, count);
      if (!result || result.failed) return { target: cursor, failed: true };
      return { ...result, newFind: { cmd, char: ctx.find.char } };
    }
    case 'n':
    case 'N': {
      if (!ctx.search) return { target: cursor, failed: true };
      const direction = key === 'n' ? ctx.search.dir : (-ctx.search.dir as 1 | -1);
      const target = repeatSearchMotion(
        text,
        ctx.search.pattern,
        cursor,
        direction,
        ctx.search.wholeWord,
        count,
      );
      if (target === null) return { target: cursor, failed: true };
      return { target: normalizeNormal(text, target), failed: false };
    }
    default:
      return null;
  }
}

/** Resolve the second key after the `g` prefix. */
export function resolveGoto(ctx: MotionContext, key: string): MotionResult | null {
  const { text, cursor } = ctx;
  const count = ctx.count > 0 ? ctx.count : 1;
  switch (key) {
    case 'g': {
      const total = lineCount(text);
      const line = ctx.count > 0 ? clamp(ctx.count - 1, 0, total - 1) : 0;
      const range = lineRange(text, line);
      return {
        target: firstNonBlank(text, range.start, range.end),
        linewise: true,
      };
    }
    case 'j':
      return verticalMotion(ctx, 1, count);
    case 'k':
      return verticalMotion(ctx, -1, count);
    case 'e':
    case 'E': {
      const target = repeatPreviousWordEnd(text, cursor, key === 'E', count);
      if (target === null) return { target: cursor, failed: true };
      return { target, inclusive: true };
    }
    case '0':
    case 'Home':
      return { target: lineStartAt(text, cursor) };
    case '^': {
      const start = lineStartAt(text, cursor);
      const end = lineEndAt(text, cursor);
      return { target: firstNonBlank(text, start, end) };
    }
    case '$': {
      const total = lineCount(text);
      const currentLine = lineIndexAt(text, cursor);
      const line = clamp(currentLine + count - 1, 0, total - 1);
      const range = lineRange(text, line);
      return { target: lastCharOffset(text, range.start, range.end), inclusive: true };
    }
    case '_': {
      const start = lineStartAt(text, cursor);
      const end = lineEndAt(text, cursor);
      let position = end;
      let candidate: number | null = null;
      while (position > start) {
        const previous = prevGrapheme(text, position, start);
        const ch = graphemeAt(text, previous, position);
        if (ch !== ' ' && ch !== '\t') {
          candidate = previous;
          break;
        }
        position = previous;
      }
      return { target: candidate ?? start, inclusive: true };
    }
    default:
      return null;
  }
}

/** Resolve f/F/t/T once the target character is known. */
export function resolveFind(
  text: string,
  cursor: number,
  cmd: FindCmd,
  char: string,
  count: number,
): MotionResult | null {
  if (!char) return null;
  const lineStart = lineStartAt(text, cursor);
  const lineEnd = lineEndAt(text, cursor);
  const forward = cmd === 'f' || cmd === 't';
  const till = cmd === 't' || cmd === 'T';
  const remaining = Math.max(1, count);

  if (forward) {
    let probe = nextGrapheme(text, cursor, lineEnd);
    let seen = 0;
    let found: number | null = null;
    while (probe < lineEnd) {
      if (graphemeAt(text, probe, lineEnd) === char) {
        seen += 1;
        if (seen === remaining) {
          found = probe;
          break;
        }
      }
      probe = nextGrapheme(text, probe, lineEnd);
    }
    if (found === null) return { target: cursor, failed: true };
    if (till) {
      const target = prevGrapheme(text, found, lineStart);
      if (target === cursor) return { target: cursor, failed: true };
      return { target, inclusive: true };
    }
    return { target: found, inclusive: true };
  }

  let probe: number | null = cursor > lineStart ? prevGrapheme(text, cursor, lineStart) : null;
  let seen = 0;
  let found: number | null = null;
  while (probe !== null && probe >= lineStart) {
    if (graphemeAt(text, probe, lineEnd) === char) {
      seen += 1;
      if (seen === remaining) {
        found = probe;
        break;
      }
    }
    if (probe === lineStart) break;
    const previous = prevGrapheme(text, probe, lineStart);
    if (previous === probe) break;
    probe = previous;
  }
  if (found === null) return { target: cursor, failed: true };
  if (till) {
    const target = nextGrapheme(text, found, lineEnd);
    if (target === cursor) return { target: cursor, failed: true };
    return { target, inclusive: true };
  }
  return { target: found, inclusive: true };
}

export { wordSpanAt };
