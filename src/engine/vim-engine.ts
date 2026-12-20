import { graphemeAt, nextGrapheme, prevGrapheme } from './graphemes.js';
import {
  resolveFind,
  resolveGoto,
  resolveMotionKey,
  type FindCmd,
  type FindState,
  type MotionContext,
  type MotionResult,
} from './motions.js';
import { findSearch, wordUnderCursor, type SearchState } from './search.js';
import { resolveTextObject } from './textobjects.js';
import {
  clamp,
  classifyGrapheme,
  diffReplace,
  firstNonBlank,
  lineCount,
  lineEndAt,
  lineIndexAt,
  lineRange,
  lineStartAt,
  normalizeNormal,
  splitInsertion,
} from './text.js';
import type {
  CmdlineState,
  EngineCommand,
  EngineResult,
  EngineState,
  KeyEvent,
  Mode,
  Operator,
  RegisterValue,
  VerticalMoveRequest,
  VerticalMoveResult,
} from './types.js';

export interface VimEngineOptions {
  text?: string;
  cursor?: number;
  mode?: 'normal' | 'insert';
  /** Target width for `gq` reflow and `:set tw=`, default 80. */
  textWidth?: number;
  /** Optional visual-line vertical motion hook (soft-wrapped textareas). */
  verticalMove?: (request: VerticalMoveRequest) => VerticalMoveResult | null;
}

type Pending =
  | { type: 'operator'; op: Operator; count: number }
  | { type: 'find'; cmd: FindCmd; count: number; op: Operator | null; opCount: number }
  | { type: 'goto'; count: number; op: Operator | null; opCount: number }
  | { type: 'replace'; count: number }
  | { type: 'reflow'; opCount: number }
  | { type: 'reflowObject'; prefix: 'i' | 'a'; opCount: number }
  | {
      type: 'textObject';
      prefix: 'i' | 'a';
      op: Operator | null;
      opCount: number;
      count: number;
    };

interface Snapshot {
  text: string;
  cursor: number;
}

interface OpRange {
  from: number;
  to: number;
  linewise: boolean;
}

interface InsertMeta {
  snapshot: Snapshot;
  /** Buffer text right after any deletion performed when entering insert mode. */
  baseText: string;
  keys: KeyEvent[];
  /** Count on i/a/I/A: repeat the typed text this many times on exit. */
  count: number;
}

interface LastChange {
  keys: KeyEvent[];
  count: number;
  insert?: { typed: string };
}

interface LastVisual {
  anchor: number;
  cursor: number;
  mode: 'visual' | 'visual-line';
}

const OPERATORS = new Set(['d', 'c', 'y']);

function isOperatorKey(key: string): key is Operator {
  return OPERATORS.has(key);
}

function repeatString(value: string, times: number): string {
  return times > 0 ? value.repeat(times) : '';
}

function inclusiveEnd(text: string, offset: number): number {
  if (offset >= text.length) return text.length;
  const end = lineEndAt(text, offset);
  if (offset >= end) return offset;
  return nextGrapheme(text, offset, end);
}

const WORD_FORWARD_RE = /^[1-9]$/;

export class VimEngine {
  readonly state: EngineState;

  private pending: Pending | null = null;
  private countStr = '';
  private desiredCol: number | null = null;
  private undoStack: Snapshot[] = [];
  private redoStack: Snapshot[] = [];
  private lastFind: FindState | null = null;
  private lastSearch: SearchState | null = null;
  private lastVisual: LastVisual | null = null;
  private lastChange: LastChange | null = null;
  private insertMeta: InsertMeta | null = null;

  private logKeys: KeyEvent[] = [];
  private logCount = 1;
  private replaying = false;
  private cmdlineOp: { op: Operator; count: number } | null = null;
  private textWidth: number;
  private readonly verticalMove?: (request: VerticalMoveRequest) => VerticalMoveResult | null;

  constructor(options: VimEngineOptions = {}) {
    this.textWidth = clamp(Math.trunc(options.textWidth ?? 80) || 80, 1, 500);
    this.verticalMove = options.verticalMove;
    const text = options.text ?? '';
    const mode = options.mode ?? 'normal';
    const normalCursor = normalizeNormal(text, options.cursor ?? 0);
    const insertCaret = clamp(options.cursor ?? 0, 0, text.length);
    this.state = {
      mode,
      text,
      cursor: mode === 'insert' ? insertCaret : normalCursor,
      visualAnchor: null,
      cmdline: null,
      message: '',
      register: null,
    };
    if (mode === 'insert') {
      // The adapter starts the field in Insert mode: native typing may happen
      // before finishInsert is called, so remember the baseline for diffing.
      this.insertMeta = {
        snapshot: { text, cursor: normalCursor },
        baseText: text,
        keys: [],
        count: 1,
      };
    }
  }

  // ---------------------------------------------------------------------
  // Public helpers for overlays / adapters
  // ---------------------------------------------------------------------

  get mode(): Mode {
    return this.state.mode;
  }

  get text(): string {
    return this.state.text;
  }

  get cursor(): number {
    return this.state.cursor;
  }

  /** Text shown in the command line or pending-command indicator. */
  get pendingLabel(): string {
    if (this.state.cmdline) return this.state.cmdline.kind + this.state.cmdline.input;
    const keys = this.logKeys.map((event) => event.key).join('');
    return keys + this.countStr;
  }

  /** Current visual selection, or null outside Visual modes. */
  selectionRange(): { from: number; to: number } | null {
    if (this.state.mode === 'visual-line' && this.state.visualAnchor !== null) {
      const first = Math.min(
        lineIndexAt(this.state.text, this.state.visualAnchor),
        lineIndexAt(this.state.text, this.state.cursor),
      );
      const last = Math.max(
        lineIndexAt(this.state.text, this.state.visualAnchor),
        lineIndexAt(this.state.text, this.state.cursor),
      );
      const range = this.linewiseRange(first, last);
      return { from: range.from, to: range.to };
    }
    if (this.state.mode === 'visual' && this.state.visualAnchor !== null) {
      const from = Math.min(this.state.visualAnchor, this.state.cursor);
      const last = Math.max(this.state.visualAnchor, this.state.cursor);
      return { from, to: inclusiveEnd(this.state.text, last) };
    }
    return null;
  }

  // ---------------------------------------------------------------------
  // Adapter entry points
  // ---------------------------------------------------------------------

  /**
   * Sync the engine with the field after external changes (mouse click, site
   * rerender, programmatic change). Ends visual/pending states.
   */
  syncFromField(text: string, caret: number): EngineResult {
    this.state.text = text;
    this.state.cursor = normalizeNormal(text, caret);
    if (this.state.mode === 'insert' || this.state.mode === 'visual' || this.state.mode === 'visual-line') {
      this.state.mode = 'normal';
      this.state.visualAnchor = null;
    }
    this.pending = null;
    this.countStr = '';
    this.logKeys = [];
    this.logCount = 1;
    this.desiredCol = null;
    this.insertMeta = null;
    return { handled: true, commands: [{ type: 'setCursor', offset: this.state.cursor }] };
  }

  /**
   * Exit insert mode. Adapters MUST call this on Escape with the field's real
   * text and caret offset after native typing; the cursor lands on the
   * character before the caret (Vim behaviour).
   */
  finishInsert(text: string, caret: number): EngineResult {
    if (this.state.mode !== 'insert' || !this.insertMeta) {
      return this.syncFromField(text, caret);
    }
    const meta = this.insertMeta;
    this.insertMeta = null;
    const clampedInputCaret = Math.max(0, Math.min(caret, text.length));
    const { at, inserted } = splitInsertion(meta.baseText, text);
    let finalText = text;
    let finalCaret = clampedInputCaret;
    if (meta.count > 1 && inserted.length > 0) {
      const repeated = inserted.repeat(meta.count);
      finalText =
        text.slice(0, at) + repeated + text.slice(at + inserted.length);
      finalCaret =
        clampedInputCaret + repeated.length - inserted.length;
    }
    finalCaret = Math.max(0, Math.min(finalCaret, finalText.length));

    this.state.text = finalText;
    this.state.mode = 'normal';
    this.state.visualAnchor = null;
    this.pending = null;
    this.countStr = '';
    this.desiredCol = null;

    const lineStart = lineStartAt(finalText, finalCaret);
    this.state.cursor =
      finalCaret > lineStart
        ? prevGrapheme(finalText, finalCaret, lineStart)
        : normalizeNormal(finalText, finalCaret);

    const changed = finalText !== meta.snapshot.text;
    if (changed) {
      this.pushUndo(meta.snapshot);
    }
    if (!this.replaying && (changed || inserted !== '')) {
      this.lastChange = {
        keys: meta.keys,
        count: meta.count,
        insert: { typed: inserted },
      };
    }
    this.logKeys = [];
    this.logCount = 1;

    const commands: EngineCommand[] = [...this.editCommands(text, finalText)];
    commands.push({ type: 'setCursor', offset: this.state.cursor });
    return { handled: true, commands };
  }

  handleKey(event: KeyEvent): EngineResult {
    const key = event.key;
    const ctrl = Boolean(event.ctrlKey);
    const meta = Boolean(event.metaKey);
    const alt = Boolean(event.altKey);

    if (this.state.cmdline) return this.handleCmdlineKey(event);

    if (this.state.mode === 'insert') {
      if (key === 'Escape' && !ctrl && !alt && !meta) {
        return this.finishInsert(this.state.text, this.state.cursor);
      }
      return { handled: false, commands: [] };
    }

    if (meta) return { handled: false, commands: [] };
    if (ctrl) return this.handleCtrlKey(event);
    if (alt) return { handled: false, commands: [] };

    if (key === 'Escape') return this.handleEscape();

    if (this.pending) return this.handlePendingKey(event);

    // Count prefix digits (but a lone '0' is the start-of-line motion).
    if (WORD_FORWARD_RE.test(key) || (key === '0' && this.countStr.length > 0)) {
      this.countStr += key;
      return this.ok();
    }

    // Tab and Enter fall through to the browser in Normal mode.
    if (this.state.mode === 'normal' && (key === 'Enter' || key === 'Tab')) {
      this.resetTransientState();
      return { handled: false, commands: [] };
    }

    // From here on the key belongs to a command; log it for dot-repeat.
    this.logKey(event);

    const mode = this.state.mode;
    const rawCount = this.countValue();

    // ------------------------------------------------------------------
    // Command line & search triggers
    // ------------------------------------------------------------------
    if (key === ':') {
      this.startCmdline(':', null);
      return this.ok();
    }
    if (key === '/' || key === '?') {
      this.startCmdline(key, null);
      return this.ok();
    }
    if (key === '*' || key === '#') {
      const count = this.takeCount() || 1;
      return this.searchWord(key === '*' ? 1 : -1, count);
    }

    // ------------------------------------------------------------------
    // Visual mode entry / commands
    // ------------------------------------------------------------------
    if (mode === 'normal' && (key === 'v' || key === 'V')) {
      this.takeCount();
      this.logKeys = [];
      this.logCount = 1;
      this.pending = null;
      this.desiredCol = null;
      this.state.mode = key === 'v' ? 'visual' : 'visual-line';
      this.state.visualAnchor = this.state.cursor;
      return this.ok([this.positionCommand()]);
    }
    if (mode === 'visual' || mode === 'visual-line') {
      const visualResult = this.handleVisualKey(event);
      if (visualResult) return visualResult;
    }

    // ------------------------------------------------------------------
    // Insert entry commands (Normal mode only)
    // ------------------------------------------------------------------
    if (mode === 'normal') {
      switch (key) {
        case 'i':
          return this.beginInsertCommand('i');
        case 'a':
          return this.beginInsertCommand('a');
        case 'I':
          return this.beginInsertCommand('I');
        case 'A':
          return this.beginInsertCommand('A');
        case 'o':
          return this.openLineCommand(true);
        case 'O':
          return this.openLineCommand(false);
        case 's':
          return this.substituteCommand();
        case 'S':
          return this.changeLinesCommand(this.takeCount() || 1);
        case 'C':
          return this.changeToEndOfLineCommand();
        case 'D':
          return this.deleteToEndOfLineCommand();
        case 'x':
        case 'Delete':
          return this.deleteCharCommand(false);
        case 'X':
          return this.deleteCharCommand(true);
        case 'r':
          this.pending = { type: 'replace', count: rawCount || 1 };
          return this.ok();
        case '~':
          return this.toggleCaseCommand();
        case 'p':
          return this.pasteCommand(true, this.takeCount() || 1);
        case 'P':
          return this.pasteCommand(false, this.takeCount() || 1);
        case 'J':
          return this.joinLinesCommand(this.takeCount() || 2);
        case 'Y': {
          const count = this.takeCount() || 1;
          return this.yankLines(count);
        }
        case 'u':
          this.takeCount();
          return this.undo();
        case '.':
          return this.dotCommand();
      }
    }

    // ------------------------------------------------------------------
    // Operators and prefixes
    // ------------------------------------------------------------------
    if (isOperatorKey(key) && mode === 'normal') {
      const count = this.takeCount() || 1;
      this.pending = { type: 'operator', op: key, count };
      return this.ok();
    }
    if (key === 'f' || key === 'F' || key === 't' || key === 'T') {
      const count = this.takeCount();
      this.pending = { type: 'find', cmd: key, count, op: null, opCount: 0 };
      return this.ok();
    }
    if (key === 'g') {
      const count = this.takeCount();
      this.pending = { type: 'goto', count, op: null, opCount: 0 };
      return this.ok();
    }
    if ((mode === 'visual' || mode === 'visual-line') && (key === 'i' || key === 'a')) {
      const count = this.takeCount();
      this.pending = { type: 'textObject', prefix: key, op: null, opCount: 0, count };
      return this.ok();
    }

    // ------------------------------------------------------------------
    // Motions
    // ------------------------------------------------------------------
    const count = this.takeCount();
    const context = this.motionContext(count);
    const motion = resolveMotionKey(context, key);
    if (motion) {
      return this.applyStandaloneMotion(motion);
    }

    // Unknown printable key in Normal/Visual: ring the bell, swallow it.
    return this.bell();
  }

  // ---------------------------------------------------------------------
  // Key handling helpers
  // ---------------------------------------------------------------------

  private ok(commands: EngineCommand[] = []): EngineResult {
    return { handled: true, commands };
  }

  private bell(): EngineResult {
    this.pending = null;
    this.countStr = '';
    this.logKeys = [];
    this.logCount = 1;
    return { handled: true, commands: [{ type: 'bell' }] };
  }

  private resetTransientState(): void {
    this.pending = null;
    this.countStr = '';
    this.logKeys = [];
    this.logCount = 1;
  }

  private countValue(): number {
    return Number.parseInt(this.countStr, 10) || 0;
  }

  private takeCount(): number {
    const value = this.countValue();
    this.countStr = '';
    return value;
  }

  private logKey(event: KeyEvent): void {
    if (this.logKeys.length === 0) {
      this.logCount = this.countValue() || 1;
    }
    this.logKeys.push({ key: event.key });
  }

  private recordChange(record: boolean): void {
    if (!record) {
      this.logKeys = [];
      this.logCount = 1;
      return;
    }
    if (this.replaying) {
      this.logKeys = [];
      this.logCount = 1;
      return;
    }
    if (this.logKeys.length > 0) {
      this.lastChange = { keys: [...this.logKeys], count: this.logCount || 1 };
    }
    this.logKeys = [];
    this.logCount = 1;
  }

  private pushUndo(snapshot: Snapshot): void {
    this.undoStack.push(snapshot);
    if (this.undoStack.length > 500) this.undoStack.shift();
    this.redoStack = [];
  }

  private motionContext(count: number): MotionContext {
    return {
      text: this.state.text,
      cursor: this.state.cursor,
      count,
      preferredCol: this.desiredCol,
      find: this.lastFind,
      search: this.lastSearch,
      verticalMove: this.verticalMove,
    };
  }

  private positionCommand(): EngineCommand {
    const selection = this.selectionRange();
    if (
      selection &&
      (this.state.mode === 'visual' || this.state.mode === 'visual-line')
    ) {
      return {
        type: 'select',
        from: selection.from,
        to: selection.to,
        cursor: this.state.cursor,
        linewise: this.state.mode === 'visual-line',
      };
    }
    return { type: 'setCursor', offset: this.state.cursor };
  }

  private handleCtrlKey(event: KeyEvent): EngineResult {
    const lower = event.key.toLowerCase();
    if (event.key === '[' || event.key === '{') {
      return this.handleEscape();
    }
    if (lower === 'r') {
      if (this.state.mode !== 'normal') return this.bell();
      this.resetTransientState();
      return this.redo();
    }
    if (lower === 'a' || lower === 'x') {
      if (this.state.mode === 'visual' || this.state.mode === 'visual-line') {
        return this.bell();
      }
      if (this.state.mode !== 'normal') return { handled: false, commands: [] };
      const count = this.takeCount() || 1;
      return this.incrementNumber(lower === 'a' ? 1 : -1, count);
    }
    return { handled: false, commands: [] };
  }

  private incrementNumber(direction: 1 | -1, count: number): EngineResult {
    const text = this.state.text;
    const cursor = this.state.cursor;
    const lineStart = lineStartAt(text, cursor);
    const lineEnd = lineEndAt(text, cursor);
    const lineText = text.slice(lineStart, lineEnd);
    const matches = Array.from(lineText.matchAll(/\d+/g)).map((match) => ({
      start: lineStart + (match.index ?? 0),
      end: lineStart + (match.index ?? 0) + match[0].length,
      digits: match[0],
    }));
    if (matches.length === 0) return this.bell();
    const number =
      matches.find((candidate) => cursor >= candidate.start && cursor < candidate.end) ??
      matches.find((candidate) => candidate.start >= cursor) ??
      matches[0]!;
    let nextValue = BigInt(number.digits) + BigInt(direction * count);
    const negative = nextValue < 0n;
    if (negative) nextValue = -nextValue;
    let digits = nextValue.toString();
    if (!negative && digits.length < number.digits.length) {
      digits = digits.padStart(number.digits.length, '0');
    }
    const replacement = (negative ? '-' : '') + digits;
    const newText =
      text.slice(0, number.start) + replacement + text.slice(number.end);
    this.resetTransientState();
    this.logKeys = [];
    this.logCount = 1;
    this.pushUndo({ text, cursor });
    this.state.text = newText;
    this.state.cursor = normalizeNormal(
      newText,
      number.start + Math.max(0, replacement.length - 1),
    );
    this.desiredCol = null;
    const commands: EngineCommand[] = [
      ...this.editCommands(text, newText),
      { type: 'setCursor', offset: this.state.cursor },
    ];
    return this.ok(commands);
  }

  private handleEscape(): EngineResult {
    const wasVisual = this.state.mode === 'visual' || this.state.mode === 'visual-line';
    if (wasVisual) this.saveLastVisual();
    this.resetTransientState();
    this.desiredCol = null;
    this.state.message = '';
    if (wasVisual) {
      this.state.mode = 'normal';
      this.state.visualAnchor = null;
      this.state.cursor = normalizeNormal(this.state.text, this.state.cursor);
      return this.ok([{ type: 'setCursor', offset: this.state.cursor }]);
    }
    return this.ok();
  }

  private saveLastVisual(): void {
    if (
      (this.state.mode === 'visual' || this.state.mode === 'visual-line') &&
      this.state.visualAnchor !== null
    ) {
      this.lastVisual = {
        anchor: this.state.visualAnchor,
        cursor: this.state.cursor,
        mode: this.state.mode,
      };
    }
  }

  private applyStandaloneMotion(motion: MotionResult): EngineResult {
    const text = this.state.text;
    this.countStr = '';
    this.pending = null;
    if (motion.newFind) this.lastFind = motion.newFind;

    if (motion.failed) {
      this.logKeys = [];
      return this.ok([{ type: 'bell' }]);
    }

    this.state.cursor = normalizeNormal(text, motion.target);
    this.desiredCol = motion.preserveColumn ? (motion.desiredCol ?? null) : null;
    this.logKeys = [];
    this.logCount = 1;
    return this.ok([this.positionCommand()]);
  }

  // ---------------------------------------------------------------------
  // Pending command handlers
  // ---------------------------------------------------------------------

  private handlePendingKey(event: KeyEvent): EngineResult {
    const key = event.key;
    if (key === 'Escape') return this.handleEscape();

    const pending = this.pending;
    if (!pending) return this.ok();

    switch (pending.type) {
      case 'operator':
        return this.handleOperatorPending(event, pending);
      case 'find':
        return this.handleFindPending(event, pending);
      case 'goto':
        return this.handleGotoPending(event, pending);
      case 'replace':
        return this.handleReplacePending(event, pending);
      case 'reflow':
        return this.handleReflowPending(event, pending);
      case 'reflowObject':
        return this.handleReflowObjectPending(event, pending);
      case 'textObject':
        return this.handleTextObjectPending(event, pending);
    }
  }

  private handleReflowPending(
    event: KeyEvent,
    pending: Extract<Pending, { type: 'reflow' }>,
  ): EngineResult {
    const key = event.key;
    this.pending = null;
    if (key === 'q') {
      this.logKey(event);
      this.takeCount();
      const count = pending.opCount > 0 ? pending.opCount : 1;
      const firstLine = lineIndexAt(this.state.text, this.state.cursor);
      const lastLine = Math.min(firstLine + count - 1, lineCount(this.state.text) - 1);
      return this.reflowRange(this.linewiseRange(firstLine, lastLine), true);
    }
    if (/^[1-9]$/.test(key) || (key === '0' && this.countStr.length > 0)) {
      this.countStr += key;
      this.logKey(event);
      this.pending = pending;
      return this.ok();
    }
    if (key === 'i' || key === 'a') {
      this.logKey(event);
      this.takeCount();
      this.pending = { type: 'reflowObject', prefix: key, opCount: pending.opCount };
      return this.ok();
    }
    this.logKey(event);
    const motionCount = this.takeCount();
    const effectiveCount =
      motionCount > 0
        ? pending.opCount * motionCount
        : pending.opCount > 1
          ? pending.opCount
          : 0;
    const context = this.motionContext(effectiveCount);
    const motion = resolveMotionKey(context, key);
    if (!motion || motion.failed) return this.bell();
    const range = this.motionRange(motion, key);
    if (!range) return this.bell();
    return this.reflowRange(range, true);
  }

  private handleReflowObjectPending(
    event: KeyEvent,
    pending: Extract<Pending, { type: 'reflowObject' }>,
  ): EngineResult {
    const key = event.key;
    this.logKey(event);
    this.pending = null;
    const text = this.state.text;
    const result = resolveTextObject(text, this.state.cursor, pending.prefix, key);
    if (!result) return this.bell();
    return this.reflowRange(
      { from: result.from, to: result.to, linewise: Boolean(result.linewise) },
      true,
    );
  }

  private reflowText(block: string): string {
    const lines = block.split('\n');
    const output: string[] = [];
    let index = 0;
    const width = this.textWidth;
    while (index < lines.length) {
      const line = lines[index]!;
      if (line.trim() === '') {
        output.push(line);
        index += 1;
        continue;
      }
      const indentMatch = line.match(/^[ \t]*/);
      const indent = indentMatch ? indentMatch[0] : '';
      const words: string[] = [];
      while (index < lines.length && lines[index]!.trim() !== '') {
        const parts = lines[index]!.trim().split(/\s+/);
        for (const word of parts) if (word.length > 0) words.push(word);
        index += 1;
      }
      let current = indent;
      let hasWord = false;
      for (const word of words) {
        if (!hasWord) {
          current += word;
          hasWord = true;
        } else if (current.length + 1 + word.length <= width) {
          current += ` ${word}`;
        } else {
          output.push(current);
          current = indent + word;
        }
      }
      if (hasWord) output.push(current);
    }
    return output.join('\n');
  }

  private reflowRange(range: OpRange, record: boolean): EngineResult {
    const text = this.state.text;
    const cursorBefore = this.state.cursor;
    const firstLine = lineIndexAt(text, range.from);
    const lastChar = range.to > range.from ? range.to - 1 : range.from;
    const lastLine = lineIndexAt(text, lastChar);
    const blockStart = lineRange(text, firstLine).start;
    const blockEnd = lineRange(text, lastLine).end;
    const original = text.slice(blockStart, blockEnd);
    const formatted = this.reflowText(original);
    if (formatted === original) {
      this.logKeys = [];
      this.logCount = 1;
      return this.ok([{ type: 'setCursor', offset: this.state.cursor }]);
    }
    const newText = text.slice(0, blockStart) + formatted + text.slice(blockEnd);
    this.pushUndo({ text, cursor: cursorBefore });
    this.state.text = newText;
    this.state.cursor = normalizeNormal(
      newText,
      firstNonBlank(newText, blockStart, lineEndAt(newText, blockStart)),
    );
    this.state.mode = 'normal';
    this.state.visualAnchor = null;
    this.desiredCol = null;
    const commands: EngineCommand[] = [
      ...this.editCommands(text, newText),
      { type: 'setCursor', offset: this.state.cursor },
    ];
    this.recordChange(record);
    return this.ok(commands);
  }

  private handleOperatorPending(
    event: KeyEvent,
    pending: Extract<Pending, { type: 'operator' }>,
  ): EngineResult {
    const key = event.key;
    const text = this.state.text;
    this.pending = null;

    // Doubled operator: dd, cc, yy.
    if (key === pending.op) {
      this.logKey(event);
      this.takeCount();
      return this.applyLinewiseOperator(pending.op, this.state.cursor, pending.count, true);
    }

    if (isOperatorKey(key)) {
      return this.bell();
    }

    // Count digits after the operator.
    if (/^[1-9]$/.test(key) || (key === '0' && this.countStr.length > 0)) {
      this.countStr += key;
      this.logKey(event);
      this.pending = pending;
      return this.ok();
    }

    if (key === 'f' || key === 'F' || key === 't' || key === 'T') {
      this.logKey(event);
      this.pending = {
        type: 'find',
        cmd: key,
        count: this.takeCount(),
        op: pending.op,
        opCount: pending.count,
      };
      return this.ok();
    }

    if (key === 'g') {
      this.logKey(event);
      this.pending = {
        type: 'goto',
        count: this.takeCount(),
        op: pending.op,
        opCount: pending.count,
      };
      return this.ok();
    }

    if (key === 'i' || key === 'a') {
      this.logKey(event);
      this.pending = {
        type: 'textObject',
        prefix: key,
        op: pending.op,
        opCount: pending.count,
        count: this.takeCount(),
      };
      return this.ok();
    }

    if (key === '/' || key === '?') {
      this.logKey(event);
      this.takeCount();
      this.startCmdline(key, { op: pending.op, count: pending.count });
      return this.ok();
    }

    this.logKey(event);
    const motionCount = this.takeCount();
    const effectiveCount =
      motionCount > 0
        ? pending.count * motionCount
        : pending.count > 1
          ? pending.count
          : 0;

    let resolveKey = key;
    if (pending.op === 'c' && (key === 'w' || key === 'W')) {
      // Vim quirk: cw on a non-blank acts like ce (does not eat trailing spaces).
      const cls = classifyGrapheme(text, this.state.cursor, key === 'W');
      if (cls === 'word' || cls === 'punct') resolveKey = key === 'w' ? 'e' : 'E';
    }

    const context = this.motionContext(effectiveCount);
    const motion = resolveMotionKey(context, resolveKey);
    if (!motion || motion.failed) {
      return this.bell();
    }
    if (motion.newFind) this.lastFind = motion.newFind;
    const range = this.motionRange(motion, key);
    if (!range) {
      return this.bell();
    }
    return this.applyOperator(pending.op, range, { record: true, visual: false });
  }

  private handleFindPending(
    event: KeyEvent,
    pending: Extract<Pending, { type: 'find' }>,
  ): EngineResult {
    const key = event.key;
    if ([...key].length !== 1) return this.bell();
    this.logKey(event);
    this.pending = null;
    this.takeCount();

    const total = pending.op
      ? pending.opCount * (pending.count > 0 ? pending.count : 1)
      : pending.count > 0
        ? pending.count
        : 1;
    const motion = resolveFind(this.state.text, this.state.cursor, pending.cmd, key, total);
    if (!motion || motion.failed) return this.bell();
    this.lastFind = { cmd: pending.cmd, char: key };

    if (pending.op) {
      const range = this.motionRange(motion, pending.cmd);
      if (!range) return this.bell();
      return this.applyOperator(pending.op, range, { record: true, visual: false });
    }
    return this.applyStandaloneMotion(motion);
  }

  private handleGotoPending(
    event: KeyEvent,
    pending: Extract<Pending, { type: 'goto' }>,
  ): EngineResult {
    const key = event.key;
    this.pending = null;

    if (key === 'v') {
      this.logKey(event);
      this.takeCount();
      if (pending.op) return this.bell();
      return this.reselectVisual();
    }

    if (key === 'q') {
      this.logKey(event);
      this.takeCount();
      if (pending.op) return this.bell();
      this.pending = { type: 'reflow', opCount: pending.count };
      return this.ok();
    }

    if (key === 'J') {
      this.logKey(event);
      this.takeCount();
      if (pending.op) return this.bell();
      if (this.state.mode === 'visual' || this.state.mode === 'visual-line') {
        return this.joinVisualSelection(false);
      }
      return this.joinLinesCommand(pending.count > 0 ? pending.count : 2, false);
    }

    if (key === 'p' || key === 'P') {
      this.logKey(event);
      this.takeCount();
      if (pending.op) return this.bell();
      if (this.state.mode === 'visual' || this.state.mode === 'visual-line') {
        return this.bell();
      }
      return this.pasteCommand(key === 'p', pending.count > 0 ? pending.count : 1, true);
    }

    this.logKey(event);
    this.takeCount();
    const effectiveCount = pending.op
      ? pending.count > 0
        ? pending.opCount * pending.count
        : pending.opCount > 1
          ? pending.opCount
          : 0
      : pending.count;

    const context = this.motionContext(effectiveCount);
    const motion = resolveGoto(context, key);
    if (!motion || motion.failed) return this.bell();

    if (pending.op) {
      const range = this.motionRange(motion, key);
      if (!range) return this.bell();
      return this.applyOperator(pending.op, range, { record: true, visual: false });
    }
    return this.applyStandaloneMotion(motion);
  }

  private handleReplacePending(
    event: KeyEvent,
    pending: Extract<Pending, { type: 'replace' }>,
  ): EngineResult {
    const key = event.key;
    if ([...key].length < 1) return this.bell();
    this.logKey(event);
    this.pending = null;
    this.takeCount();

    if (this.state.mode === 'visual' || this.state.mode === 'visual-line') {
      return this.replaceVisualSelection(key);
    }
    if (this.state.mode !== 'normal') return this.bell();

    const text = this.state.text;
    const cursor = this.state.cursor;
    const lineEnd = lineEndAt(text, cursor);

    let to = cursor;
    let seen = 0;
    while (to < lineEnd && seen < pending.count) {
      to = nextGrapheme(text, to, lineEnd);
      seen += 1;
    }
    if (seen < pending.count || to <= cursor) return this.bell();

    const replacement = key.repeat(pending.count);
    const newText = text.slice(0, cursor) + replacement + text.slice(to);
    const snapshot: Snapshot = { text, cursor };

    this.pushUndo(snapshot);
    this.state.text = newText;
    this.state.cursor = normalizeNormal(newText, cursor);
    this.desiredCol = null;
    const commands: EngineCommand[] = [
      ...this.editCommands(text, newText),
      { type: 'setCursor', offset: this.state.cursor },
    ];
    this.recordChange(true);
    return this.ok(commands);
  }

  private replaceVisualSelection(char: string): EngineResult {
    const graphemes: string[] = [];
    let cursor = 0;
    while (cursor < char.length) {
      const next = nextGrapheme(char, cursor, char.length);
      if (next <= cursor) break;
      graphemes.push(char.slice(cursor, next));
      cursor = next;
    }
    if (graphemes.length !== 1) return this.bell();
    const replacementChar = graphemes[0]!;
    const selection = this.selectionRange();
    if (!selection) return this.bell();
    const text = this.state.text;
    let replacement = '';
    let position = selection.from;
    while (position < selection.to) {
      const next = nextGrapheme(text, position, selection.to);
      if (next <= position) break;
      const grapheme = text.slice(position, next);
      replacement += grapheme === '\n' ? '\n' : replacementChar;
      position = next;
    }
    const newText =
      text.slice(0, selection.from) + replacement + text.slice(selection.to);
    const snapshot: Snapshot = {
      text,
      cursor: this.state.visualAnchor ?? selection.from,
    };
    if (newText !== text) {
      this.pushUndo(snapshot);
      this.state.text = newText;
    }
    this.state.mode = 'normal';
    this.state.visualAnchor = null;
    this.state.cursor = normalizeNormal(newText, selection.from);
    this.desiredCol = null;
    this.pending = null;
    this.countStr = '';
    this.logKeys = [];
    this.logCount = 1;
    return this.ok([
      ...this.editCommands(text, newText),
      { type: 'setCursor', offset: this.state.cursor },
    ]);
  }

  private handleTextObjectPending(
    event: KeyEvent,
    pending: Extract<Pending, { type: 'textObject' }>,
  ): EngineResult {
    const key = event.key;
    this.logKey(event);
    this.pending = null;
    this.takeCount();

    const text = this.state.text;
    const result = resolveTextObject(text, this.state.cursor, pending.prefix, key, pending.count);
    if (!result) return this.bell();

    if (pending.op) {
      const range: OpRange = { from: result.from, to: result.to, linewise: Boolean(result.linewise) };
      if (range.from === range.to && !range.linewise) return this.bell();
      return this.applyOperator(pending.op, range, { record: true, visual: false });
    }

    // Visual mode: select the object.
    if (result.linewise) {
      const firstLine = lineIndexAt(text, result.from);
      const lastLine = lineIndexAt(text, Math.max(result.from, result.to - 1));
      this.state.mode = 'visual-line';
      this.state.visualAnchor = lineRange(text, firstLine).start;
      this.state.cursor = lineRange(text, lastLine).start;
    } else {
      this.state.mode = 'visual';
      this.state.visualAnchor = result.from;
      this.state.cursor =
        result.to > result.from ? prevGrapheme(text, result.to, result.from) : result.from;
    }
    this.desiredCol = null;
    this.state.visualAnchor = normalizeNormal(text, this.state.visualAnchor);
    this.state.cursor = normalizeNormal(text, this.state.cursor);
    this.logKeys = [];
    this.logCount = 1;
    return this.ok([this.positionCommand()]);
  }

  // ---------------------------------------------------------------------
  // Range helpers
  // ---------------------------------------------------------------------

  private linewiseRange(firstLine: number, lastLine: number): OpRange {
    const text = this.state.text;
    const first = lineRange(text, firstLine);
    const last = lineRange(text, lastLine);
    const to = last.end < text.length ? last.end + 1 : last.end;
    return { from: first.start, to, linewise: true };
  }

  private motionRange(motion: MotionResult, motionKey: string): OpRange | null {
    const text = this.state.text;
    const cursor = this.state.cursor;

    if (motion.linewise) {
      const firstLine = Math.min(
        lineIndexAt(text, cursor),
        lineIndexAt(text, motion.target),
      );
      const lastLine = Math.max(
        lineIndexAt(text, cursor),
        lineIndexAt(text, motion.target),
      );
      return this.linewiseRange(firstLine, lastLine);
    }

    let target = motion.target;
    let inclusive = Boolean(motion.inclusive);

    // An operator with w/W does not join the next line: stop at the line break.
    if (
      (motionKey === 'w' || motionKey === 'W') &&
      target > cursor &&
      lineIndexAt(text, target) !== lineIndexAt(text, cursor)
    ) {
      target = lineEndAt(text, cursor);
      inclusive = false;
    }

    if (!inclusive && target === cursor) return null;

    if (target >= cursor) {
      const to = inclusive ? inclusiveEnd(text, target) : target;
      if (to <= cursor) return null;
      return { from: cursor, to, linewise: false };
    }

    const from = target;
    const to = inclusive ? inclusiveEnd(text, cursor) : cursor;
    if (to <= from) return null;
    return { from, to, linewise: false };
  }

  private extractRegister(text: string, range: OpRange): RegisterValue {
    if (range.linewise) {
      let value = text.slice(range.from, range.to);
      if (!value.endsWith('\n')) value += '\n';
      return { text: value, linewise: true };
    }
    return { text: text.slice(range.from, range.to), linewise: false };
  }

  private editCommands(oldText: string, newText: string): EngineCommand[] {
    const diff = diffReplace(oldText, newText);
    if (!diff) return [];
    return [{ type: 'replace', from: diff.from, to: diff.to, text: diff.text }];
  }

  // ---------------------------------------------------------------------
  // Operator application
  // ---------------------------------------------------------------------

  private applyLinewiseOperator(
    op: Operator,
    cursor: number,
    count: number,
    record: boolean,
  ): EngineResult {
    const text = this.state.text;
    const firstLine = lineIndexAt(text, cursor);
    const lastLine = Math.min(firstLine + Math.max(1, count) - 1, lineCount(text) - 1);
    const range = this.linewiseRange(firstLine, lastLine);
    return this.applyOperator(op, range, { record, visual: false });
  }

  private applyOperator(
    op: Operator,
    range: OpRange,
    options: { record: boolean; visual: boolean },
  ): EngineResult {
    const text = this.state.text;
    const cursorBefore = this.state.cursor;
    const oldMode = this.state.mode;

    if (op === 'y') {
      const register = this.extractRegister(text, range);
      this.state.register = register;
      this.state.mode = 'normal';
      this.state.visualAnchor = null;
      if (options.visual) {
        this.state.cursor = normalizeNormal(text, range.from);
      } else if (!range.linewise && range.from < cursorBefore && range.to <= cursorBefore) {
        this.state.cursor = normalizeNormal(text, range.from);
      }
      this.desiredCol = null;
      this.recordChange(false);
      return this.ok([
        { type: 'yank', text: register.text, linewise: register.linewise },
        { type: 'setCursor', offset: this.state.cursor },
      ]);
    }

    const register = this.extractRegister(text, range);
    this.state.register = register;
    const snapshot: Snapshot = {
      text,
      cursor: oldMode === 'visual' || oldMode === 'visual-line' ? range.from : cursorBefore,
    };

    if (op === 'd') {
      let deleteFrom = range.from;
      const deleteTo = range.to;
      if (
        range.linewise &&
        deleteTo === text.length &&
        deleteFrom > 0 &&
        text[deleteFrom - 1] === '\n'
      ) {
        deleteFrom -= 1;
      }
      const newText = text.slice(0, deleteFrom) + text.slice(deleteTo);
      this.pushUndo(snapshot);
      this.state.text = newText;
      this.state.mode = 'normal';
      this.state.visualAnchor = null;
      let cursorAfterDelete = deleteFrom;
      if (range.linewise) {
        const line = lineIndexAt(newText, Math.min(deleteFrom, newText.length));
        const lineInfo = lineRange(newText, line);
        cursorAfterDelete = firstNonBlank(newText, lineInfo.start, lineInfo.end);
      }
      this.state.cursor = normalizeNormal(newText, cursorAfterDelete);
      this.desiredCol = null;
      this.recordChange(options.record);
      const commands: EngineCommand[] = [
        ...this.editCommands(text, newText),
        { type: 'setCursor', offset: this.state.cursor },
        { type: 'yank', text: register.text, linewise: register.linewise },
      ];
      return this.ok(commands);
    }

    // op === 'c'
    let newText: string;
    let insertAt: number;
    if (range.linewise) {
      const lastIndex = Math.max(range.from, range.to - 1);
      const lastLine = lineIndexAt(text, lastIndex);
      const contentEnd = lineRange(text, lastLine).end;
      insertAt = range.from;
      newText = text.slice(0, insertAt) + text.slice(contentEnd);
    } else {
      insertAt = range.from;
      newText = text.slice(0, range.from) + text.slice(range.to);
    }

    this.state.text = newText;
    this.state.mode = 'normal';
    this.state.visualAnchor = null;
    this.state.cursor = insertAt;
    const commands: EngineCommand[] = [...this.editCommands(text, newText)];
    commands.push(...this.beginInsert(insertAt, snapshot));
    return this.ok(commands);
  }

  // ---------------------------------------------------------------------
  // Insert mode entry
  // ---------------------------------------------------------------------

  private beginInsert(
    offset: number,
    snapshot: Snapshot,
    count = 1,
  ): EngineCommand[] {
    this.insertMeta = {
      snapshot,
      baseText: this.state.text,
      keys: [...this.logKeys],
      count: Math.max(1, count),
    };
    this.logKeys = [];
    this.logCount = 1;
    this.pending = null;
    this.countStr = '';
    this.desiredCol = null;
    this.state.mode = 'insert';
    this.state.visualAnchor = null;
    this.state.cursor = offset;
    return [{ type: 'enterInsert', offset }];
  }

  private beginInsertCommand(key: 'i' | 'a' | 'I' | 'A'): EngineResult {
    const text = this.state.text;
    const cursor = this.state.cursor;
    const lineStart = lineStartAt(text, cursor);
    const lineEnd = lineEndAt(text, cursor);
    const snapshot: Snapshot = { text, cursor };

    let offset: number;
    if (key === 'i') offset = cursor;
    else if (key === 'a') offset = nextGrapheme(text, cursor, lineEnd);
    else if (key === 'I') offset = firstNonBlank(text, lineStart, lineEnd);
    else offset = lineEnd;

    const count = this.takeCount() || 1;
    this.pending = null;
    return this.ok(this.beginInsert(offset, snapshot, count));
  }

  private openLineCommand(below: boolean): EngineResult {
    const text = this.state.text;
    const cursor = this.state.cursor;
    const count = this.takeCount() || 1;
    const snapshot: Snapshot = { text, cursor };
    const newlines = '\n'.repeat(count);
    let newText: string;
    let insertAt: number;

    if (below) {
      const lineEnd = lineEndAt(text, cursor);
      if (lineEnd < text.length) {
        insertAt = lineEnd + 1;
        newText = text.slice(0, insertAt) + newlines + text.slice(insertAt);
      } else {
        insertAt = text.length + 1;
        newText = text + newlines;
      }
    } else {
      const lineStart = lineStartAt(text, cursor);
      insertAt = lineStart;
      newText = text.slice(0, lineStart) + newlines + text.slice(lineStart);
    }

    this.pending = null;
    this.state.text = newText;
    const commands: EngineCommand[] = [...this.editCommands(text, newText)];
    commands.push(...this.beginInsert(insertAt, snapshot));
    return this.ok(commands);
  }

  private substituteCommand(): EngineResult {
    const text = this.state.text;
    const cursor = this.state.cursor;
    const count = this.takeCount() || 1;
    const lineEnd = lineEndAt(text, cursor);
    const snapshot: Snapshot = { text, cursor };

    let to = cursor;
    let seen = 0;
    while (to < lineEnd && seen < count) {
      to = nextGrapheme(text, to, lineEnd);
      seen += 1;
    }
    if (to <= cursor) return this.bell();

    const register: RegisterValue = { text: text.slice(cursor, to), linewise: false };
    this.state.register = register;
    const newText = text.slice(0, cursor) + text.slice(to);
    this.state.text = newText;
    this.pending = null;
    const commands: EngineCommand[] = [
      ...this.editCommands(text, newText),
      { type: 'yank', text: register.text, linewise: false },
      ...this.beginInsert(cursor, snapshot),
    ];
    return this.ok(commands);
  }

  private changeLinesCommand(count: number): EngineResult {
    const text = this.state.text;
    const cursor = this.state.cursor;
    const firstLine = lineIndexAt(text, cursor);
    const lastLine = Math.min(firstLine + Math.max(1, count) - 1, lineCount(text) - 1);
    const range = this.linewiseRange(firstLine, lastLine);
    return this.applyOperator('c', range, { record: true, visual: false });
  }

  /** End of the line `count` lines from the cursor (used by C/D counts). */
  private endOfCountLines(text: string, cursor: number, count: number): number {
    const currentLine = lineIndexAt(text, cursor);
    const targetLine = Math.min(currentLine + Math.max(1, count) - 1, lineCount(text) - 1);
    return lineRange(text, targetLine).end;
  }

  private changeToEndOfLineCommand(): EngineResult {
    const text = this.state.text;
    const cursor = this.state.cursor;
    const count = this.takeCount() || 1;
    const to = this.endOfCountLines(text, cursor, count);
    if (to <= cursor) {
      // Empty change: just enter insert at the cursor.
      const snapshot: Snapshot = { text, cursor };
      this.pending = null;
      return this.ok(this.beginInsert(cursor, snapshot));
    }
    const range: OpRange = { from: cursor, to, linewise: false };
    return this.applyOperator('c', range, { record: true, visual: false });
  }

  private deleteToEndOfLineCommand(): EngineResult {
    const text = this.state.text;
    const cursor = this.state.cursor;
    const count = this.takeCount() || 1;
    const to = this.endOfCountLines(text, cursor, count);
    if (to <= cursor) return this.bell();
    const range: OpRange = { from: cursor, to, linewise: false };
    return this.applyOperator('d', range, { record: true, visual: false });
  }

  private toggleCaseCommand(): EngineResult {
    const text = this.state.text;
    const cursor = this.state.cursor;
    const count = this.takeCount() || 1;
    const lineEnd = lineEndAt(text, cursor);
    let index = cursor;
    let replacement = '';
    let changed = false;
    for (let step = 0; step < count && index < lineEnd; step += 1) {
      const ch = graphemeAt(text, index, lineEnd);
      if (ch.length === 0) break;
      const lower = ch.toLowerCase();
      const upper = ch.toUpperCase();
      const toggled = ch === upper && lower !== upper ? lower : upper;
      if (toggled !== ch) changed = true;
      replacement += toggled;
      index += ch.length;
    }
    if (index === cursor || !changed) return this.bell();
    const newText = text.slice(0, cursor) + replacement + text.slice(index);
    this.pushUndo({ text, cursor });
    this.state.text = newText;
    this.state.cursor = normalizeNormal(newText, index);
    this.state.mode = 'normal';
    this.state.visualAnchor = null;
    this.desiredCol = null;
    this.pending = null;
    const commands: EngineCommand[] = [
      ...this.editCommands(text, newText),
      { type: 'setCursor', offset: this.state.cursor },
    ];
    this.recordChange(true);
    return this.ok(commands);
  }

  private deleteCharCommand(backward: boolean): EngineResult {
    const text = this.state.text;
    const cursor = this.state.cursor;
    const count = this.takeCount() || 1;
    const lineStart = lineStartAt(text, cursor);
    const lineEnd = lineEndAt(text, cursor);

    let from: number;
    let to: number;
    if (backward) {
      from = cursor;
      for (let i = 0; i < count && from > lineStart; i += 1) {
        from = prevGrapheme(text, from, lineStart);
      }
      to = cursor;
      if (from === to) return this.bell();
    } else {
      from = cursor;
      to = cursor;
      for (let i = 0; i < count && to < lineEnd; i += 1) {
        to = nextGrapheme(text, to, lineEnd);
      }
      if (to <= from) return this.bell();
    }

    const register: RegisterValue = { text: text.slice(from, to), linewise: false };
    const snapshot: Snapshot = { text, cursor };
    const newText = text.slice(0, from) + text.slice(to);

    this.pushUndo(snapshot);
    this.state.register = register;
    this.state.text = newText;
    this.state.cursor = normalizeNormal(newText, from);
    this.desiredCol = null;
    this.pending = null;
    const commands: EngineCommand[] = [
      ...this.editCommands(text, newText),
      { type: 'setCursor', offset: this.state.cursor },
      { type: 'yank', text: register.text, linewise: false },
    ];
    this.recordChange(true);
    return this.ok(commands);
  }

  private yankLines(count: number): EngineResult {
    const text = this.state.text;
    const firstLine = lineIndexAt(text, this.state.cursor);
    const lastLine = Math.min(firstLine + Math.max(1, count) - 1, lineCount(text) - 1);
    const range = this.linewiseRange(firstLine, lastLine);
    const register = this.extractRegister(text, range);
    this.state.register = register;
    this.pending = null;
    this.takeCount();
    this.logKeys = [];
    this.logCount = 1;
    this.desiredCol = null;
    return this.ok([
      { type: 'yank', text: register.text, linewise: true },
      { type: 'setCursor', offset: this.state.cursor },
    ]);
  }

  // ---------------------------------------------------------------------
  // Paste / join
  // ---------------------------------------------------------------------

  private pasteCommand(after: boolean, count: number, leaveAfter = false): EngineResult {
    const register = this.state.register;
    if (!register) return this.bell();

    const text = this.state.text;
    const cursor = this.state.cursor;
    const snapshot: Snapshot = { text, cursor };

    if (register.linewise) {
      const linesText = register.text.endsWith('\n') ? register.text : register.text + '\n';
      const repeated = repeatString(linesText, Math.max(1, count));
      const lineEnd = lineEndAt(text, cursor);
      let newText: string;
      let blockStart: number;

      if (after) {
        if (lineEnd < text.length) {
          blockStart = lineEnd + 1;
          newText = text.slice(0, blockStart) + repeated + text.slice(blockStart);
        } else {
          const block = repeated.endsWith('\n') ? repeated.slice(0, -1) : repeated;
          blockStart = text.length + 1;
          newText = text + '\n' + block;
        }
      } else {
        const lineStart = lineStartAt(text, cursor);
        blockStart = lineStart;
        newText = text.slice(0, lineStart) + repeated + text.slice(lineStart);
      }

      let newCursor = firstNonBlank(
        newText,
        blockStart,
        lineEndAt(newText, blockStart),
      );
      if (leaveAfter) {
        const afterPasted = blockStart + repeated.length;
        if (afterPasted < newText.length) {
          newCursor = firstNonBlank(
            newText,
            afterPasted,
            lineEndAt(newText, afterPasted),
          );
        } else {
          newCursor = normalizeNormal(newText, newText.length);
        }
      }
      this.pushUndo(snapshot);
      this.state.text = newText;
      this.state.cursor = newCursor;
      this.state.mode = 'normal';
      this.state.visualAnchor = null;
      this.desiredCol = null;
      this.pending = null;
      const commands: EngineCommand[] = [
        ...this.editCommands(text, newText),
        { type: 'setCursor', offset: this.state.cursor },
      ];
      this.recordChange(true);
      return this.ok(commands);
    }

    const lineEnd = lineEndAt(text, cursor);
    const insertAt = after ? nextGrapheme(text, cursor, lineEnd) : cursor;
    const pasted = repeatString(register.text, Math.max(1, count));
    const newText = text.slice(0, insertAt) + pasted + text.slice(insertAt);
    const newCursor = normalizeNormal(
      newText,
      leaveAfter ? insertAt + pasted.length : insertAt + pasted.length - 1,
    );

    this.pushUndo(snapshot);
    this.state.text = newText;
    this.state.cursor = newCursor;
    this.state.mode = 'normal';
    this.state.visualAnchor = null;
    this.desiredCol = null;
    this.pending = null;
    const commands: EngineCommand[] = [
      ...this.editCommands(text, newText),
      { type: 'setCursor', offset: this.state.cursor },
    ];
    this.recordChange(true);
    return this.ok(commands);
  }

  private joinLinesCommand(count: number, addSpace = true): EngineResult {
    const oldText = this.state.text;
    const totalLines = lineCount(oldText);
    const startLine = lineIndexAt(oldText, this.state.cursor);
    if (startLine >= totalLines - 1) return this.bell();
    const lastLine = Math.min(startLine + Math.max(1, count) - 1, totalLines - 1);
    return this.joinLineRange(startLine, lastLine, addSpace, true);
  }

  private joinLineRange(
    startLine: number,
    lastLine: number,
    addSpace: boolean,
    record: boolean,
  ): EngineResult {
    const oldText = this.state.text;
    const cursorBefore = this.state.cursor;
    if (startLine >= lineCount(oldText) - 1 || lastLine <= startLine) {
      return this.bell();
    }

    let text = oldText;
    let cursorPosition = cursorBefore;
    let joined = 0;
    const joinsNeeded = lastLine - startLine;

    for (let i = 0; i < joinsNeeded && startLine < lineCount(text) - 1; i += 1) {
      const current = lineRange(text, startLine);
      const next = lineRange(text, startLine + 1);
      const a = text.slice(current.start, current.end);
      const b = text.slice(next.start, next.end);
      const bTrimmed = b.replace(/^\s+/, '');
      let separator = '';
      if (
        addSpace &&
        a.length > 0 &&
        bTrimmed.length > 0 &&
        !/\s$/.test(a) &&
        !/^[)\]}]/.test(bTrimmed)
      ) {
        separator = ' ';
      }
      const joinedPiece = a + separator + bTrimmed;
      text = text.slice(0, current.start) + joinedPiece + text.slice(next.end);
      cursorPosition = current.start + a.length;
      joined += 1;
    }

    if (joined === 0) return this.bell();

    this.pushUndo({ text: oldText, cursor: cursorBefore });
    this.state.text = text;
    this.state.cursor = normalizeNormal(text, cursorPosition);
    this.state.mode = 'normal';
    this.state.visualAnchor = null;
    this.desiredCol = null;
    this.pending = null;
    this.countStr = '';
    const commands: EngineCommand[] = [
      ...this.editCommands(oldText, text),
      { type: 'setCursor', offset: this.state.cursor },
    ];
    if (record) {
      this.recordChange(true);
    } else {
      this.logKeys = [];
      this.logCount = 1;
    }
    return this.ok(commands);
  }

  // ---------------------------------------------------------------------
  // Visual mode
  // ---------------------------------------------------------------------

  private handleVisualKey(event: KeyEvent): EngineResult | null {
    const key = event.key;
    const mode = this.state.mode;

    if (key === 'v' || key === 'V') {
      this.takeCount();
      if (key === 'v') {
        if (mode === 'visual') return this.exitVisual();
        this.state.mode = 'visual';
      } else {
        if (mode === 'visual-line') return this.exitVisual();
        this.state.mode = 'visual-line';
      }
      if (this.state.visualAnchor === null) this.state.visualAnchor = this.state.cursor;
      this.state.visualAnchor = normalizeNormal(this.state.text, this.state.visualAnchor);
      this.state.cursor = normalizeNormal(this.state.text, this.state.cursor);
      this.logKeys = [];
      this.logCount = 1;
      return this.ok([this.positionCommand()]);
    }

    if (key === 'o') {
      this.takeCount();
      const anchor = this.state.visualAnchor ?? this.state.cursor;
      this.state.visualAnchor = this.state.cursor;
      this.state.cursor = anchor;
      this.logKeys = [];
      this.logCount = 1;
      return this.ok([this.positionCommand()]);
    }

    if (key === 'd' || key === 'x' || key === 'c' || key === 's' || key === 'y') {
      this.takeCount();
      const selection = this.selectionRange();
      if (!selection) return this.bell();
      const range: OpRange = {
        from: selection.from,
        to: selection.to,
        linewise: mode === 'visual-line',
      };
      this.saveLastVisual();
      this.state.cursor = range.from;
      this.state.visualAnchor = null;
      const op: Operator = key === 'y' ? 'y' : key === 'c' || key === 's' ? 'c' : 'd';
      return this.applyOperator(op, range, { record: false, visual: true });
    }

    if (key === 'p' || key === 'P') {
      this.takeCount();
      return this.visualPaste();
    }

    if (key === 'r') {
      this.takeCount();
      this.pending = { type: 'replace', count: 1 };
      return this.ok();
    }

    if (key === '~' || key === 'u' || key === 'U') {
      this.takeCount();
      return this.transformVisualCase(key);
    }

    if (key === 'J') {
      this.takeCount();
      return this.joinVisualSelection(true);
    }

    return null;
  }

  private transformVisualCase(kind: '~' | 'u' | 'U'): EngineResult {
    const selection = this.selectionRange();
    if (!selection) return this.bell();
    const text = this.state.text;
    let transformed = '';
    let position = selection.from;
    while (position < selection.to) {
      const next = nextGrapheme(text, position, selection.to);
      if (next <= position) break;
      const grapheme = text.slice(position, next);
      if (grapheme === '\n') {
        transformed += grapheme;
      } else if (kind === 'U') {
        transformed += grapheme.toUpperCase();
      } else if (kind === 'u') {
        transformed += grapheme.toLowerCase();
      } else {
        const lower = grapheme.toLowerCase();
        const upper = grapheme.toUpperCase();
        transformed += grapheme === upper && lower !== upper ? lower : upper;
      }
      position = next;
    }
    const newText =
      text.slice(0, selection.from) + transformed + text.slice(selection.to);
    if (newText !== text) {
      this.pushUndo({ text, cursor: this.state.visualAnchor ?? selection.from });
      this.state.text = newText;
    }
    this.state.mode = 'normal';
    this.state.visualAnchor = null;
    this.state.cursor = normalizeNormal(newText, selection.from);
    this.desiredCol = null;
    this.pending = null;
    this.countStr = '';
    this.logKeys = [];
    this.logCount = 1;
    return this.ok([
      ...this.editCommands(text, newText),
      { type: 'setCursor', offset: this.state.cursor },
    ]);
  }

  private joinVisualSelection(addSpace: boolean): EngineResult {
    const anchor = this.state.visualAnchor ?? this.state.cursor;
    const totalLines = lineCount(this.state.text);
    const firstLine = Math.min(
      lineIndexAt(this.state.text, anchor),
      lineIndexAt(this.state.text, this.state.cursor),
    );
    let lastLine = Math.max(
      lineIndexAt(this.state.text, anchor),
      lineIndexAt(this.state.text, this.state.cursor),
    );
    if (firstLine === lastLine && firstLine < totalLines - 1) {
      lastLine = firstLine + 1;
    }
    return this.joinLineRange(firstLine, lastLine, addSpace, false);
  }

  private exitVisual(): EngineResult {
    this.saveLastVisual();
    this.state.mode = 'normal';
    this.state.visualAnchor = null;
    this.state.cursor = normalizeNormal(this.state.text, this.state.cursor);
    this.desiredCol = null;
    this.logKeys = [];
    this.logCount = 1;
    return this.ok([{ type: 'setCursor', offset: this.state.cursor }]);
  }

  private reselectVisual(): EngineResult {
    if (!this.lastVisual) return this.bell();
    const text = this.state.text;
    this.state.mode = this.lastVisual.mode;
    this.state.visualAnchor = normalizeNormal(text, this.lastVisual.anchor);
    this.state.cursor = normalizeNormal(text, this.lastVisual.cursor);
    this.pending = null;
    this.countStr = '';
    this.logKeys = [];
    this.logCount = 1;
    return this.ok([this.positionCommand()]);
  }

  private visualPaste(): EngineResult {
    const register = this.state.register;
    if (!register) return this.bell();
    const selection = this.selectionRange();
    if (!selection) return this.bell();

    const text = this.state.text;
    const range: OpRange = {
      from: selection.from,
      to: selection.to,
      linewise: this.state.mode === 'visual-line',
    };

    const replaced = this.extractRegister(text, range);
    const snapshot: Snapshot = { text, cursor: range.from };

    let newText: string;
    let newCursor: number;

    if (range.linewise) {
      const linesText = register.text.endsWith('\n') ? register.text : register.text + '\n';
      let replacement = linesText;
      if (range.to === text.length && replacement.endsWith('\n')) {
        replacement = replacement.slice(0, -1);
      }
      newText = text.slice(0, range.from) + replacement + text.slice(range.to);
      newCursor = firstNonBlank(newText, range.from, lineEndAt(newText, range.from));
    } else if (register.linewise) {
      const replacement = register.text.endsWith('\n')
        ? register.text.slice(0, -1)
        : register.text;
      newText = text.slice(0, range.from) + replacement + text.slice(range.to);
      newCursor = normalizeNormal(newText, range.from);
    } else {
      newText = text.slice(0, range.from) + register.text + text.slice(range.to);
      newCursor = normalizeNormal(newText, range.from + Math.max(0, register.text.length - 1));
    }

    this.pushUndo(snapshot);
    this.state.register = replaced;
    this.state.text = newText;
    this.state.mode = 'normal';
    this.state.visualAnchor = null;
    this.state.cursor = newCursor;
    this.desiredCol = null;
    this.pending = null;
    this.logKeys = [];
    this.logCount = 1;
    return this.ok([
      ...this.editCommands(text, newText),
      { type: 'setCursor', offset: this.state.cursor },
      { type: 'yank', text: replaced.text, linewise: replaced.linewise },
    ]);
  }

  // ---------------------------------------------------------------------
  // Undo / redo
  // ---------------------------------------------------------------------

  private restoreSnapshot(snapshot: Snapshot): void {
    this.state.text = snapshot.text;
    this.state.cursor = normalizeNormal(snapshot.text, snapshot.cursor);
    this.state.mode = 'normal';
    this.state.visualAnchor = null;
    this.pending = null;
    this.countStr = '';
    this.desiredCol = null;
    this.logKeys = [];
    this.logCount = 1;
    this.insertMeta = null;
  }

  private undo(): EngineResult {
    const snapshot = this.undoStack.pop();
    if (!snapshot) {
      this.logKeys = [];
      this.logCount = 1;
      this.state.message = 'Already at oldest change';
      return this.ok([{ type: 'status', text: 'Already at oldest change' }]);
    }
    const oldText = this.state.text;
    this.redoStack.push({ text: oldText, cursor: this.state.cursor });
    this.restoreSnapshot(snapshot);
    return this.ok([
      ...this.editCommands(oldText, this.state.text),
      { type: 'setCursor', offset: this.state.cursor },
    ]);
  }

  private redo(): EngineResult {
    const snapshot = this.redoStack.pop();
    if (!snapshot) {
      this.logKeys = [];
      this.logCount = 1;
      this.state.message = 'Already at newest change';
      return this.ok([{ type: 'status', text: 'Already at newest change' }]);
    }
    const oldText = this.state.text;
    this.undoStack.push({ text: oldText, cursor: this.state.cursor });
    this.restoreSnapshot(snapshot);
    return this.ok([
      ...this.editCommands(oldText, this.state.text),
      { type: 'setCursor', offset: this.state.cursor },
    ]);
  }

  // ---------------------------------------------------------------------
  // Dot repeat
  // ---------------------------------------------------------------------

  private dotCommand(): EngineResult {
    const override = this.takeCount() || 0;
    const change = this.lastChange;
    if (!change) return this.bell();

    const savedReplaying = this.replaying;
    const savedLogKeys = this.logKeys;
    const savedLogCount = this.logCount;
    this.replaying = true;
    this.logKeys = [];
    this.logCount = 1;
    this.pending = null;

    const commands: EngineCommand[] = [];
    try {
      const count = override > 0 ? override : change.count;

      if (change.insert) {
        const feed = (key: string): void => {
          const result = this.handleKey({ key });
          commands.push(...result.commands);
        };
        if (count > 1) {
          for (const digit of String(count)) feed(digit);
        }
        for (const keyEvent of change.keys) feed(keyEvent.key);

        if (this.state.mode === 'insert' && this.insertMeta) {
          // The count digits above already became the insert entry's count,
          // so finishInsert repeats the recorded text that many times.
          const typed = change.insert.typed;
          const beforeInsertText = this.state.text;
          const insertAt = this.state.cursor;
          const newText =
            beforeInsertText.slice(0, insertAt) + typed + beforeInsertText.slice(insertAt);
          const caret = insertAt + typed.length;
          const finishResult = this.finishInsert(newText, caret);
          commands.push(...this.editCommands(beforeInsertText, newText));
          commands.push(...finishResult.commands);
        }
      } else {
        if (count > 1) {
          for (const digit of String(count)) {
            const result = this.handleKey({ key: digit });
            commands.push(...result.commands);
          }
        }
        for (const keyEvent of change.keys) {
          const result = this.handleKey({ key: keyEvent.key });
          commands.push(...result.commands);
        }
      }
    } finally {
      this.replaying = savedReplaying;
      this.logKeys = savedLogKeys;
      this.logCount = savedLogCount;
    }

    this.logKeys = [];
    this.logCount = 1;
    return this.ok(commands);
  }

  // ---------------------------------------------------------------------
  // Command line & search
  // ---------------------------------------------------------------------

  private startCmdline(
    kind: ':' | '/' | '?',
    op: { op: Operator; count: number } | null,
  ): void {
    const cmdline: CmdlineState = { kind, input: '' };
    this.state.cmdline = cmdline;
    this.cmdlineOp = op;
    this.pending = null;
    this.countStr = '';
    this.desiredCol = null;
    if (!op) {
      this.logKeys = [];
      this.logCount = 1;
    }
  }

  private handleCmdlineKey(event: KeyEvent): EngineResult {
    const cmdline = this.state.cmdline;
    if (!cmdline) return this.ok();
    const key = event.key;

    if (key === 'Escape') {
      this.state.cmdline = null;
      this.cmdlineOp = null;
      this.pending = null;
      this.countStr = '';
      this.logKeys = [];
      this.logCount = 1;
      this.state.message = '';
      return this.ok();
    }
    if (key === 'Enter') {
      const input = cmdline.input;
      this.state.cmdline = null;
      return this.executeCmdline(cmdline.kind, input);
    }
    if (key === 'Backspace') {
      const chars = Array.from(cmdline.input);
      chars.pop();
      cmdline.input = chars.join('');
      return this.ok();
    }
    if (event.ctrlKey || event.metaKey || event.altKey) {
      return { handled: false, commands: [] };
    }
    if ([...key].length === 1) {
      cmdline.input += key;
      return this.ok();
    }
    // Swallow other special keys while the command line is open.
    return this.ok();
  }

  private executeCmdline(kind: ':' | '/' | '?', rawInput: string): EngineResult {
    if (kind === ':') {
      this.cmdlineOp = null;
      this.pending = null;
      this.countStr = '';
      this.logKeys = [];
      this.logCount = 1;
      if (this.state.mode === 'visual' || this.state.mode === 'visual-line') {
        this.saveLastVisual();
        this.state.mode = 'normal';
        this.state.visualAnchor = null;
        this.state.cursor = normalizeNormal(this.state.text, this.state.cursor);
      }

      const trimmed = rawInput.trim();
      const name = trimmed.split(/\s+/)[0] ?? '';
      switch (name) {
        case '':
          return this.ok();
        case 'q':
        case 'q!':
          return this.ok([{ type: 'leave' }]);
        case 'wq':
        case 'x':
        case 'xit':
          return this.ok([{ type: 'write' }, { type: 'leave' }]);
        case 'w':
          this.state.message = 'written';
          return this.ok([{ type: 'write' }, { type: 'status', text: 'written' }]);
        case 'set': {
          const argument = trimmed.slice(name.length).trim();
          const match = /^(?:tw|textwidth)\s*=\s*(\d+)$/.exec(argument);
          if (match) {
            const parsed = Number.parseInt(match[1]!, 10);
            const width = clamp(Number.isFinite(parsed) ? parsed : 80, 1, 500);
            this.textWidth = width;
            const message = `textwidth=${width}`;
            this.state.message = message;
            return this.ok([{ type: 'status', text: message }]);
          }
          const message = `E518: Unknown option: ${argument}`;
          this.state.message = message;
          return this.ok([{ type: 'status', text: message }]);
        }
        case 'e':
        case 'edit':
          return this.ok([{ type: 'scratch' }]);
        case 'help':
          return this.ok([{ type: 'help' }]);
        default: {
          const message = `E492: Not an editor command: ${trimmed}`;
          this.state.message = message;
          return this.ok([{ type: 'status', text: message }]);
        }
      }
    }

    // Search command line.
    const dir: 1 | -1 = kind === '/' ? 1 : -1;
    const opInfo = this.cmdlineOp;
    this.cmdlineOp = null;
    let pattern = rawInput;
    if (pattern === '' && this.lastSearch) pattern = this.lastSearch.pattern;

    if (!pattern) {
      this.pending = null;
      this.countStr = '';
      this.logKeys = [];
      this.logCount = 1;
      const message = 'Pattern not found';
      this.state.message = message;
      return this.ok([{ type: 'status', text: message }]);
    }

    const previousSearch = this.lastSearch;
    this.lastSearch = { pattern, dir, wholeWord: false };
    const target = findSearch(this.state.text, pattern, this.state.cursor, dir, false);

    if (target === null) {
      this.lastSearch = previousSearch;
      this.pending = null;
      this.countStr = '';
      this.logKeys = [];
      this.logCount = 1;
      const message = `Pattern not found: ${pattern}`;
      this.state.message = message;
      return this.ok([{ type: 'status', text: message }]);
    }

    const normalizedTarget = normalizeNormal(this.state.text, target);

    if (opInfo) {
      const motion: MotionResult = { target: normalizedTarget, inclusive: false };
      const range = this.motionRange(motion, '/');
      if (!range) {
        this.logKeys = [];
        this.logCount = 1;
        return this.bell();
      }
      this.state.message = '';
      return this.applyOperator(opInfo.op, range, { record: false, visual: false });
    }

    this.state.cursor = normalizedTarget;
    this.desiredCol = null;
    this.pending = null;
    this.countStr = '';
    this.logKeys = [];
    this.logCount = 1;
    this.state.message = '';
    return this.ok([this.positionCommand()]);
  }

  private searchWord(dir: 1 | -1, count = 1): EngineResult {
    const text = this.state.text;
    const word = wordUnderCursor(text, this.state.cursor);
    this.logKeys = [];
    this.logCount = 1;
    this.pending = null;
    if (!word) return this.bell();

    let target: number | null = this.state.cursor;
    for (let step = 0; step < Math.max(1, count); step += 1) {
      target = findSearch(text, word, target, dir, true);
      if (target === null) break;
    }
    if (target === null) {
      const message = `Pattern not found: ${word}`;
      this.state.message = message;
      return this.ok([{ type: 'status', text: message }]);
    }

    this.lastSearch = { pattern: word, dir, wholeWord: true };
    this.state.cursor = normalizeNormal(text, target);
    this.desiredCol = null;
    this.state.message = '';
    return this.ok([this.positionCommand()]);
  }
}
