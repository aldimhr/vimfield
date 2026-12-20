import { countGraphemes, nextGrapheme, prevGrapheme } from '../../engine/graphemes.js';
import { firstNonBlank, isKeywordChar } from '../../engine/text.js';
import { resolveTextObject } from '../../engine/textobjects.js';
import type { DocsEditor, DocsSelection } from './docs-editor.js';

export type DocsMode = 'away' | 'insert' | 'normal' | 'visual' | 'visual-line';

export type OperatorKind = 'd' | 'c' | 'y';

export interface DocsVimState {
  mode: DocsMode;
  pending: string;
  message: string;
}

export interface DocsVimHooks {
  onState?: (state: DocsVimState) => void;
  startSearch?: (reverse: boolean) => void | Promise<void>;
  leave?: () => void;
}

interface Register {
  text: string;
  html: string;
  linewise: boolean;
}

interface OperatorState {
  op: OperatorKind;
  count: number;
}

type Pending =
  | { type: 'goto' }
  | { type: 'find'; kind: 'f' | 'F' | 't' | 'T' }
  | { type: 'textobj'; prefix: 'i' | 'a' }
  | { type: 'replace' };

interface FindState {
  kind: 'f' | 'F' | 't' | 'T';
  char: string;
}

interface LineMotionPlan {
  kind: 'chars';
  normalDelta: number;
  selectDelta: number;
}

interface NativeMotionPlan {
  kind: 'native';
  run: (select: boolean) => Promise<void>;
}

type MotionPlan = LineMotionPlan | NativeMotionPlan;

interface InsertRecording {
  keys: string[];
  inserted: string[];
  broken: boolean;
}

const WORD_SEPARATORS = /[\s\u00a0]/u;

function graphemes(text: string): string[] {
  const out: string[] = [];
  let offset = 0;
  while (offset < text.length) {
    const next = nextGrapheme(text, offset, text.length);
    if (next <= offset) break;
    out.push(text.slice(offset, next));
    offset = next;
  }
  return out;
}

function lastGrapheme(text: string): string {
  if (text.length === 0) return '';
  return text.slice(prevGrapheme(text, text.length, 0));
}

function firstGrapheme(text: string): string {
  if (text.length === 0) return '';
  return text.slice(0, nextGrapheme(text, 0, text.length));
}

function isSpaceGrapheme(g: string): boolean {
  return g.length > 0 && WORD_SEPARATORS.test(g);
}

function classOf(g: string, big: boolean): 'word' | 'punct' | 'space' {
  if (isSpaceGrapheme(g)) return 'space';
  if (big) return 'word';
  return isKeywordChar(g) ? 'word' : 'punct';
}

function nextWordStart(
  gs: string[],
  index: number,
  big: boolean,
  count: number,
): number {
  let i = index;
  for (let step = 0; step < count; step += 1) {
    if (i >= gs.length) return gs.length;
    const first = classOf(gs[i]!, big);
    if (first === 'space') {
      while (i < gs.length && classOf(gs[i]!, big) === 'space') i += 1;
    } else {
      while (i < gs.length && classOf(gs[i]!, big) === first) i += 1;
      while (i < gs.length && classOf(gs[i]!, big) === 'space') i += 1;
    }
  }
  return i;
}

function wordEndForward(
  gs: string[],
  index: number,
  big: boolean,
  count: number,
): number {
  if (gs.length === 0) return 0;
  let i = Math.max(0, Math.min(index, gs.length - 1));
  for (let step = 0; step < count; step += 1) {
    const first = classOf(gs[i]!, big);
    if (first === 'space') {
      while (i < gs.length && classOf(gs[i]!, big) === 'space') i += 1;
      if (i >= gs.length) return gs.length - 1;
      const cls = classOf(gs[i]!, big);
      while (i + 1 < gs.length && classOf(gs[i + 1]!, big) === cls) i += 1;
      continue;
    }
    if (i + 1 >= gs.length) return i;
    const nextClass = classOf(gs[i + 1]!, big);
    if (nextClass === first) {
      i += 1;
      while (i + 1 < gs.length && classOf(gs[i + 1]!, big) === first) i += 1;
    } else {
      i += 1;
      while (i < gs.length && classOf(gs[i]!, big) === 'space') i += 1;
      if (i >= gs.length) return gs.length - 1;
      const cls = classOf(gs[i]!, big);
      while (i + 1 < gs.length && classOf(gs[i + 1]!, big) === cls) i += 1;
    }
  }
  return i;
}

function prevWordStart(
  gs: string[],
  index: number,
  big: boolean,
  count: number,
): number {
  let i = Math.max(0, Math.min(index, gs.length));
  for (let step = 0; step < count; step += 1) {
    if (i <= 0) return 0;
    i -= 1;
    while (i > 0 && classOf(gs[i]!, big) === 'space') i -= 1;
    if (classOf(gs[i]!, big) === 'space') return 0;
    const cls = classOf(gs[i]!, big);
    while (i > 0 && classOf(gs[i - 1]!, big) === cls) i -= 1;
  }
  return i;
}

function prevWordEnd(
  gs: string[],
  index: number,
  big: boolean,
  count: number,
): number {
  let i = Math.max(0, Math.min(index, gs.length));
  for (let step = 0; step < count; step += 1) {
    if (i <= 0) return 0;
    i -= 1;
    while (i > 0 && classOf(gs[i]!, big) === 'space') i -= 1;
    if (classOf(gs[i]!, big) === 'space') return 0;
    const cls = classOf(gs[i]!, big);
    while (i > 0 && classOf(gs[i - 1]!, big) === cls) i -= 1;
    // ge lands on the end of the previous word (one grapheme before its start
    // would be the previous class boundary); walk to the end of the word that
    // starts before the cursor instead.
  }
  // `prevWordEnd` semantics: end of the word before the caret.
  let j = Math.max(0, Math.min(index, gs.length));
  if (j <= 0) return 0;
  j -= 1;
  while (j > 0 && classOf(gs[j]!, big) === 'space') j -= 1;
  return j;
}

function swapCaseText(text: string): string {
  return graphemes(text)
    .map((g) => {
      const lower = g.toLowerCase();
      const upper = g.toUpperCase();
      return g === upper && lower !== upper ? lower : upper;
    })
    .join('');
}

function isTextToken(token: string): boolean {
  return token.length > 0 && (token.length === 1 || !token.startsWith('<'));
}

function isDigitToken(token: string): boolean {
  return token.length === 1 && token >= '0' && token <= '9';
}

function isSingleCharToken(token: string): boolean {
  return isTextToken(token) && graphemes(token).length === 1;
}

const SPECIAL_MOTION_TOKENS = new Set([
  '<Left>',
  '<Right>',
  '<Up>',
  '<Down>',
  '<C-d>',
  '<C-u>',
  '<C-f>',
  '<C-b>',
  '<Del>',
]);

const CHAR_MOTIONS = new Set([
  'h',
  'l',
  '0',
  '^',
  '_',
  '$',
  'w',
  'W',
  'b',
  'B',
  'e',
  'E',
  'ge',
  'gE',
  'g_',
]);

const NATIVE_MOTIONS = new Set([
  'j',
  'k',
  'gj',
  'gk',
  '{',
  '}',
  'gg',
  'G',
  '<C-d>',
  '<C-u>',
  '<C-f>',
  '<C-b>',
]);

const FIND_MOTIONS = new Set(['f', 'F', 't', 'T']);

/**
 * Async Vim command layer for the Google Docs canvas surface. It drives Docs
 * through synthetic arrows, copy and paste events; it never keeps a DOM text
 * model.
 */
export class DocsVim {
  private modeValue: DocsMode = 'away';
  private readonly queue: string[] = [];
  private running = false;
  private replaying = false;

  private register: Register | null = null;
  private lastFind: FindState | null = null;
  private lastChange: { keys: string[]; inserted: string[] } | null = null;
  private recording: InsertRecording | null = null;

  private countStr = '';
  private op: OperatorState | null = null;
  private pending: Pending | null = null;
  private commandKeys: string[] = [];
  private messageText = '';
  private disposed = false;

  constructor(
    private readonly editor: DocsEditor,
    private readonly hooks: DocsVimHooks = {},
  ) {}

  get mode(): DocsMode {
    return this.modeValue;
  }

  get pendingLabel(): string {
    return this.commandKeys.join('');
  }

  get message(): string {
    return this.messageText;
  }

  get registerValue(): { text: string; linewise: boolean } | null {
    return this.register
      ? { text: this.register.text, linewise: this.register.linewise }
      : null;
  }

  get isReplaying(): boolean {
    return this.replaying;
  }

  isBusy(): boolean {
    return this.running || this.queue.length > 0;
  }

  idle(): Promise<void> {
    if (!this.running && this.queue.length === 0) return Promise.resolve();
    return new Promise((resolve) => {
      const check = (): void => {
        if (!this.running && this.queue.length === 0) resolve();
        else setTimeout(check, 1);
      };
      setTimeout(check, 0);
    });
  }

  dispose(): void {
    this.disposed = true;
    this.queue.length = 0;
    this.running = false;
  }

  // ------------------------------------------------------------------
  // Public state transitions
  // ------------------------------------------------------------------

  setMessage(text: string): void {
    this.messageText = text;
    this.notify();
  }

  clearMessage(): void {
    if (this.messageText.length === 0) return;
    this.messageText = '';
    this.notify();
  }

  /** Focus/click enters Insert (native Docs typing) from Away. */
  enter(): void {
    if (this.modeValue === 'away') {
      this.modeValue = 'insert';
      this.resetCommandState();
      this.notify();
    }
  }

  /** Leave Vim mode (Normal-mode Esc): stop intercepting keys. */
  leave(): void {
    this.recording = null;
    this.resetCommandState();
    this.modeValue = 'away';
    this.hooks.leave?.();
    this.notify();
  }

  /** Stop intercepting keys without invoking the user-leave hook. */
  suspend(): void {
    if (this.modeValue === 'away' && !this.running && this.queue.length === 0) return;
    this.recording = null;
    this.queue.length = 0;
    this.resetCommandState();
    this.modeValue = 'away';
    this.notify();
  }

  setNormalAfterSearch(): void {
    this.resetCommandState();
    this.modeValue = 'normal';
    this.notify();
  }

  /** Queue a token from the keydown handler (or synthetic insert replay). */
  feed(token: string): void {
    if (this.disposed) return;
    this.queue.push(token);
    void this.drain();
  }

  /**
   * Record a trusted native Insert-mode key (which passed through to Docs) for
   * `.` repeat. Navigation keys mark the insert session non-replayable.
   */
  noteInsertToken(token: string): void {
    if (!this.recording || this.replaying) return;
    if (isTextToken(token) || token === '<CR>' || token === '<BS>' || token === '<Tab>') {
      this.recording.inserted.push(token);
    } else if (token !== '<Shift>') {
      this.recording.broken = true;
    }
  }

  // ------------------------------------------------------------------
  // Queue / drain
  // ------------------------------------------------------------------

  private async drain(): Promise<void> {
    if (this.running || this.disposed) return;
    this.running = true;
    this.notify();
    try {
      while (this.queue.length > 0 && !this.disposed) {
        if (this.modeValue === 'insert') {
          const batch: string[] = [];
          while (this.queue.length > 0 && isTextToken(this.queue[0]!)) {
            batch.push(this.queue.shift()!);
          }
          if (batch.length > 0) {
            await this.typeInsertTextTokens(batch);
          } else {
            const token = this.queue.shift()!;
            await this.stepInsert(token);
          }
        } else {
          const token = this.queue.shift()!;
          if (this.modeValue === 'visual' || this.modeValue === 'visual-line') {
            await this.stepVisual(token);
          } else {
            await this.stepNormal(token);
          }
        }
      }
    } catch (error) {
      this.messageText = `Error: ${error instanceof Error ? error.message : String(error)}`;
      this.resetCommandState();
    } finally {
      this.running = false;
      if (!this.disposed) this.notify();
    }
  }

  private async stepInsert(token: string): Promise<void> {
    if (token === '<Esc>' || token === '<C-[>') {
      await this.exitInsert();
      return;
    }
    if (isTextToken(token)) {
      await this.typeInsertTextTokens([token]);
      return;
    }
    this.recordInsertToken(token);
    switch (token) {
      case '<CR>':
      case '<Enter>':
        this.editor.enter();
        await this.editor.settle();
        break;
      case '<BS>':
        this.editor.backspace();
        await this.editor.settle();
        break;
      case '<Del>':
        this.editor.deleteForward();
        await this.editor.settle();
        break;
      case '<Tab>':
        this.editor.tab();
        await this.editor.settle();
        break;
      case '<C-w>': {
        // Delete the previous word using synthetic word-left + backspace.
        await this.editor.wordLeft(true);
        this.editor.backspace();
        await this.editor.settle();
        break;
      }
      default:
        break;
    }
  }

  private async typeInsertTextTokens(tokens: string[]): Promise<void> {
    let buffer = '';
    const flush = async (): Promise<void> => {
      if (buffer.length === 0) return;
      const text = buffer;
      buffer = '';
      await this.editor.insertText(text);
    };
    for (const token of tokens) {
      if (isTextToken(token)) {
        buffer += token;
        if (this.recording && !this.replaying) this.recording.inserted.push(token);
      } else {
        await flush();
      }
    }
    await flush();
  }

  private recordInsertToken(token: string): void {
    if (!this.recording || this.replaying) return;
    if (token === '<Esc>' || token === '<C-[>') return;
    if (token === '<CR>' || token === '<BS>' || token === '<Tab>' || token === '<Del>' || token === '<C-w>') {
      this.recording.inserted.push(token);
    } else {
      this.recording.broken = true;
    }
  }

  private async exitInsert(): Promise<void> {
    if (this.recording) {
      if (!this.replaying) {
        this.lastChange = {
          keys: [...this.recording.keys],
          inserted: this.recording.broken ? [] : [...this.recording.inserted],
        };
      }
      this.recording = null;
    }
    try {
      const info = await this.editor.lineInfo();
      if (countGraphemes(info.before) > 0) {
        await this.editor.move(-1, false);
      }
    } catch {
      // If reading the line fails, still leave Insert mode.
    }
    this.resetCommandState();
    this.modeValue = 'normal';
    this.notify();
  }

  private enterInsert(keys: string[] | null, record = true): void {
    this.modeValue = 'insert';
    this.pending = null;
    this.op = null;
    this.countStr = '';
    this.commandKeys = [];
    if (record && !this.replaying && keys) {
      this.recording = { keys: [...keys], inserted: [], broken: false };
    } else {
      this.recording = null;
    }
    this.notify();
  }

  // ------------------------------------------------------------------
  // Normal-mode token dispatch
  // ------------------------------------------------------------------

  private resetCommandState(): void {
    this.countStr = '';
    this.op = null;
    this.pending = null;
    this.commandKeys = [];
  }

  private takeCount(): number {
    const value = Number.parseInt(this.countStr, 10);
    this.countStr = '';
    return Number.isFinite(value) && value > 0 ? value : 0;
  }

  private bell(text = ''): void {
    this.resetCommandState();
    if (text) this.messageText = text;
    this.notify();
  }

  private finishAction(keys: string[], changed: boolean): void {
    this.resetCommandState();
    if (changed && !this.replaying) {
      this.lastChange = { keys: [...keys], inserted: [] };
    }
    this.notify();
  }

  private notify(): void {
    this.hooks.onState?.({
      mode: this.modeValue,
      pending: this.modeValue === 'insert' ? '' : this.pendingLabel,
      message: this.messageText,
    });
  }

  private async stepNormal(token: string): Promise<void> {
    if (this.disposed) return;
    this.messageText = '';
    this.commandKeys.push(token);

    if (this.pending) {
      await this.handlePending(token);
      return;
    }
    if (this.op) {
      await this.handleOperatorToken(token);
      return;
    }

    if (isDigitToken(token)) {
      if (token !== '0' || this.countStr.length > 0) {
        this.countStr += token;
        this.notify();
        return;
      }
    }

    switch (token) {
      case '<Esc>':
      case '<C-[>': {
        this.leave();
        return;
      }
      case '<Left>': {
        const count = this.takeCount() || 1;
        await this.runStandaloneMotion('h', count);
        return;
      }
      case '<Right>': {
        const count = this.takeCount() || 1;
        await this.runStandaloneMotion('l', count);
        return;
      }
      case '<Up>': {
        const count = this.takeCount() || 1;
        await this.runStandaloneMotion('k', count);
        return;
      }
      case '<Down>': {
        const count = this.takeCount() || 1;
        await this.runStandaloneMotion('j', count);
        return;
      }
      case 'g':
        this.pending = { type: 'goto' };
        this.notify();
        return;
      case 'f':
      case 'F':
      case 't':
      case 'T':
        this.pending = { type: 'find', kind: token };
        this.notify();
        return;
      case 'r':
        this.pending = { type: 'replace' };
        this.notify();
        return;
      case 'd':
      case 'c':
      case 'y': {
        const count = this.takeCount() || 1;
        this.op = { op: token, count };
        this.notify();
        return;
      }
      case 'i':
      case 'a':
      case 'I':
      case 'A':
      case 'o':
      case 'O': {
        const count = this.takeCount() || 1;
        const keys = [...this.commandKeys];
        this.commandKeys = [];
        await this.execInsertEntry(token, count, keys);
        return;
      }
      case 'v': {
        this.takeCount();
        this.commandKeys = [];
        this.resetCommandState();
        await this.enterVisualChar();
        return;
      }
      case 'V': {
        this.takeCount();
        this.commandKeys = [];
        this.resetCommandState();
        await this.enterVisualLine();
        return;
      }
      case ';':
      case ',': {
        const count = this.takeCount() || 1;
        const keys = [...this.commandKeys];
        const ok = await this.execFindMotion(token, null, count);
        if (ok) this.finishAction(keys, false);
        return;
      }
      case '/':
      case '?': {
        const reverse = token === '?';
        this.takeCount();
        this.commandKeys = [];
        this.resetCommandState();
        this.modeValue = 'normal';
        this.notify();
        await this.hooks.startSearch?.(reverse);
        return;
      }
      case 'n':
      case 'N': {
        const count = this.takeCount() || 1;
        const keys = [...this.commandKeys];
        await this.execFindNext(token === 'N', count);
        this.finishAction(keys, false);
        return;
      }
      case 'x':
      case 'X':
      case 's':
      case 'S':
      case 'D':
      case 'C':
      case 'Y':
      case '~':
      case 'J':
      case 'p':
      case 'P':
      case 'u':
      case '<C-r>':
      case '.':
        await this.execEditCommand(token);
        return;
      default:
        await this.execMotionOrUnknown(token);
    }
  }

  private async execMotionOrUnknown(token: string): Promise<void> {
    const count = this.takeCount() || 1;
    if (CHAR_MOTIONS.has(token) || NATIVE_MOTIONS.has(token) || SPECIAL_MOTION_TOKENS.has(token)) {
      await this.runStandaloneMotion(token, count);
      return;
    }
    if (token === 'g' || token === 'G') {
      await this.runStandaloneMotion(token, count);
      return;
    }
    this.bell();
  }

  // ------------------------------------------------------------------
  // Pending prefixes (g, find, text object, replace)
  // ------------------------------------------------------------------

  private async handlePending(token: string): Promise<void> {
    const pending = this.pending;
    if (!pending) return;

    if (pending.type === 'goto') {
      if (token === 'g') {
        if (this.op) {
          this.bell();
          return;
        }
        const count = this.takeCount() || 1;
        const keys = [...this.commandKeys];
        this.pending = null;
        await this.execGoto('gg', count, false);
        this.finishAction(keys, false);
        return;
      }
      if (token === 'e' || token === 'E') {
        const motion = token === 'e' ? 'ge' : 'gE';
        this.pending = null;
        if (this.op) {
          const op = this.op;
          this.op = null;
          const count = op.count * (this.takeCount() || 1);
          await this.execOperatorMotion(op.op, motion, count);
          return;
        }
        const count = this.takeCount() || 1;
        await this.runStandaloneMotion(motion, count);
        return;
      }
      if (token === '_') {
        this.pending = null;
        if (this.op) {
          const op = this.op;
          this.op = null;
          const count = op.count * (this.takeCount() || 1);
          await this.execOperatorMotion(op.op, 'g_', count);
          return;
        }
        const count = this.takeCount() || 1;
        await this.runStandaloneMotion('g_', count);
        return;
      }
      if (token === 'j' || token === 'k') {
        this.pending = null;
        const motion = token === 'j' ? 'gj' : 'gk';
        if (this.op) {
          const op = this.op;
          this.op = null;
          const count = op.count * (this.takeCount() || 1);
          await this.execOperatorLinewiseDirection(op.op, token === 'k' ? 'k' : 'j', count);
          return;
        }
        const count = this.takeCount() || 1;
        await this.runStandaloneMotion(motion, count);
        return;
      }
      this.bell();
      return;
    }

    if (pending.type === 'find') {
      if (!isSingleCharToken(token)) {
        this.bell();
        return;
      }
      this.pending = null;
      const char = graphemes(token)[0]!;
      this.lastFind = { kind: pending.kind, char };
      if (this.op) {
        const op = this.op;
        this.op = null;
        const count = op.count * (this.takeCount() || 1);
        await this.execOperatorMotion(op.op, pending.kind, count, char);
        return;
      }
      const count = this.takeCount() || 1;
      const keys = [...this.commandKeys];
      const ok = await this.execFindMotion(pending.kind, char, count);
      if (ok) this.finishAction(keys, false);
      return;
    }

    if (pending.type === 'textobj') {
      if (!this.op || token.length !== 1) {
        this.bell();
        return;
      }
      const op = this.op;
      this.op = null;
      this.pending = null;
      const count = op.count * (this.takeCount() || 1);
      await this.execTextObject(op.op, pending.prefix, token, count);
      return;
    }

    if (pending.type === 'replace') {
      if (!isSingleCharToken(token)) {
        this.bell();
        return;
      }
      this.pending = null;
      const char = graphemes(token)[0]!;
      const count = this.takeCount() || 1;
      await this.execReplace(char, count, [...this.commandKeys]);
      return;
    }

    this.bell();
  }

  // ------------------------------------------------------------------
  // Operator pending
  // ------------------------------------------------------------------

  private async handleOperatorToken(token: string): Promise<void> {
    const op = this.op;
    if (!op) return;

    if (isDigitToken(token)) {
      if (token !== '0' || this.countStr.length > 0) {
        this.countStr += token;
        this.notify();
        return;
      }
    }

    if (token === op.op) {
      const lines = op.count * (this.takeCount() || 1);
      const keys = [...this.commandKeys];
      this.op = null;
      await this.execLinewiseOperator(op.op, lines, 0, keys);
      return;
    }

    if (token === 'i' || token === 'a') {
      this.pending = { type: 'textobj', prefix: token };
      this.notify();
      return;
    }
    if (token === 'g') {
      this.pending = { type: 'goto' };
      this.notify();
      return;
    }
    if (FIND_MOTIONS.has(token)) {
      this.pending = { type: 'find', kind: token as 'f' | 'F' | 't' | 'T' };
      this.notify();
      return;
    }
    if (token === 'j' || token === 'k') {
      const count = op.count * (this.takeCount() || 1);
      this.op = null;
      await this.execOperatorLinewiseDirection(op.op, token, count);
      return;
    }
    if (token === ';' || token === ',') {
      if (!this.lastFind) {
        this.bell();
        return;
      }
      const count = op.count * (this.takeCount() || 1);
      this.op = null;
      await this.execOperatorMotion(
        op.op,
        token,
        count,
        undefined,
      );
      return;
    }

    const count = op.count * (this.takeCount() || 1);
    const motion = CHAR_MOTIONS.has(token) ? token : null;
    if (!motion) {
      this.bell();
      return;
    }
    this.op = null;

    if (op.op === 'c' && (motion === 'w' || motion === 'W')) {
      // `cw` behaves like `ce` when the cursor is on a non-blank.
      const info = await this.editor.lineInfo();
      const gs = graphemes(info.line);
      const cursorG = graphemes(info.before).length;
      const current = gs[cursorG];
      if (current && classOf(current, motion === 'W') !== 'space') {
        await this.execOperatorMotion(op.op, motion === 'W' ? 'E' : 'e', count);
        return;
      }
    }
    await this.execOperatorMotion(op.op, motion, count);
  }

  // ------------------------------------------------------------------
  // Motions
  // ------------------------------------------------------------------

  private async planMotion(motion: string, count = 1): Promise<MotionPlan | null> {
    if (motion === 'j') return { kind: 'native', run: (select) => this.editor.down(count, select) };
    if (motion === 'k') return { kind: 'native', run: (select) => this.editor.up(count, select) };
    if (motion === 'gj') return { kind: 'native', run: (select) => this.editor.down(count, select) };
    if (motion === 'gk') return { kind: 'native', run: (select) => this.editor.up(count, select) };
    if (motion === '{') {
      return { kind: 'native', run: (select) => this.editor.paragraphUp(count, select) };
    }
    if (motion === '}') {
      return { kind: 'native', run: (select) => this.editor.paragraphDown(count, select) };
    }
    if (motion === '<C-d>' || motion === '<C-f>') {
      return { kind: 'native', run: () => this.editor.pageDown(count) };
    }
    if (motion === '<C-u>' || motion === '<C-b>') {
      return { kind: 'native', run: () => this.editor.pageUp(count) };
    }
    if (motion === 'gg') {
      return {
        kind: 'native',
        run: async () => {
          await this.editor.docStart(false);
          const info = await this.editor.lineInfo();
          const gs = graphemes(info.line);
          const lead = gs.findIndex((g) => classOf(g, false) !== 'space');
          if (lead > 0) await this.editor.move(lead, false);
        },
      };
    }
    if (motion === 'G') {
      return {
        kind: 'native',
        run: async () => {
          await this.editor.docEnd(false);
          const info = await this.editor.lineInfo();
          const beforeCount = graphemes(info.before).length;
          if (beforeCount > 0) await this.editor.move(-beforeCount, false);
          const gs = graphemes(info.line);
          const lead = gs.findIndex((g) => classOf(g, false) !== 'space');
          if (lead > 0) await this.editor.move(lead, false);
        },
      };
    }

    const info = await this.editor.lineInfo();
    const beforeG = graphemes(info.before);
    const afterG = graphemes(info.after);
    const gs = graphemes(info.line);
    const cursor = beforeG.length;

    switch (motion) {
      case 'h': {
        const delta = -Math.min(count, cursor);
        return { kind: 'chars', normalDelta: delta, selectDelta: delta };
      }
      case 'l': {
        const normalDelta = Math.min(count, Math.max(0, afterG.length - 1));
        const selectDelta = Math.min(count, afterG.length);
        return { kind: 'chars', normalDelta, selectDelta };
      }
      case '0': {
        return { kind: 'chars', normalDelta: -cursor, selectDelta: -cursor };
      }
      case '^':
      case '_': {
        const offset = firstNonBlank(info.line, 0, info.line.length);
        const target = graphemes(info.line.slice(0, offset)).length;
        const delta = target - cursor;
        return { kind: 'chars', normalDelta: delta, selectDelta: delta };
      }
      case '$': {
        const normalDelta = Math.max(0, afterG.length - 1);
        const selectDelta = afterG.length;
        return { kind: 'chars', normalDelta, selectDelta };
      }
      case 'g_': {
        let lastNonBlank = gs.length - 1;
        while (lastNonBlank > 0 && classOf(gs[lastNonBlank]!, false) === 'space') {
          lastNonBlank -= 1;
        }
        lastNonBlank = Math.max(0, lastNonBlank);
        const normalDelta = Math.max(0, lastNonBlank - cursor);
        const selectDelta = Math.max(0, lastNonBlank - cursor + 1);
        return { kind: 'chars', normalDelta, selectDelta };
      }
      case 'w':
      case 'W': {
        const big = motion === 'W';
        const target = nextWordStart(gs, cursor, big, count);
        const normalTarget = Math.min(target, Math.max(0, gs.length - 1));
        return {
          kind: 'chars',
          normalDelta: normalTarget - cursor,
          selectDelta: target - cursor,
        };
      }
      case 'b':
      case 'B': {
        const big = motion === 'B';
        const target = prevWordStart(gs, cursor, big, count);
        return {
          kind: 'chars',
          normalDelta: target - cursor,
          selectDelta: target - cursor,
        };
      }
      case 'e':
      case 'E': {
        const big = motion === 'E';
        const target = wordEndForward(gs, cursor, big, count);
        return {
          kind: 'chars',
          normalDelta: target - cursor,
          selectDelta: target - cursor + 1,
        };
      }
      case 'ge':
      case 'gE': {
        const big = motion === 'gE';
        const target = prevWordEnd(gs, cursor, big, count);
        return {
          kind: 'chars',
          normalDelta: target - cursor,
          selectDelta: target - cursor - 1,
        };
      }
      default:
        return null;
    }
  }

  private async runStandaloneMotion(motion: string, count: number): Promise<void> {
    const keys = [...this.commandKeys];
    const plan = await this.planMotion(motion, count);
    if (!plan) {
      this.bell();
      return;
    }
    if (plan.kind === 'native') {
      await plan.run(false);
    } else if (plan.normalDelta !== 0) {
      await this.editor.move(plan.normalDelta, false);
    }
    await this.editor.settle();
    this.finishAction(keys, false);
  }

  private async execGoto(motion: string, count: number, _select: boolean): Promise<void> {
    const plan = await this.planMotion(motion, count);
    if (!plan || plan.kind !== 'native') return;
    await plan.run(false);
    await this.editor.settle();
  }

  private async execFindMotion(
    kindOrRepeat: 'f' | 'F' | 't' | 'T' | ';' | ',',
    char: string | null,
    count: number,
    select = false,
  ): Promise<boolean> {
    let kind: 'f' | 'F' | 't' | 'T';
    let needle: string;
    if (kindOrRepeat === ';' || kindOrRepeat === ',') {
      if (!this.lastFind) {
        this.bell();
        return false;
      }
      const reverse = kindOrRepeat === ',';
      const original = this.lastFind.kind;
      const flipped: Record<'f' | 'F' | 't' | 'T', 'f' | 'F' | 't' | 'T'> = {
        f: 'F',
        F: 'f',
        t: 'T',
        T: 't',
      };
      kind = reverse ? flipped[original] : original;
      needle = this.lastFind.char;
    } else {
      kind = kindOrRepeat;
      needle = char ?? '';
      if (!needle) return false;
      this.lastFind = { kind, char: needle };
    }

    const info = await this.editor.lineInfo();
    const gs = graphemes(info.line);
    const cursor = graphemes(info.before).length;
    const forward = kind === 'f' || kind === 't';
    let found = -1;
    let remaining = count;
    if (forward) {
      for (let i = cursor + 1; i < gs.length; i += 1) {
        if (gs[i] === needle) {
          remaining -= 1;
          if (remaining === 0) {
            found = i;
            break;
          }
        }
      }
    } else {
      for (let i = cursor - 1; i >= 0; i -= 1) {
        if (gs[i] === needle) {
          remaining -= 1;
          if (remaining === 0) {
            found = i;
            break;
          }
        }
      }
    }
    if (found < 0) return false;

    if (select) {
      let delta: number;
      if (forward) {
        delta = kind === 'f' ? found - cursor + 1 : found - cursor;
      } else {
        delta = kind === 'F' ? found - cursor : found + 1 - cursor;
      }
      if (delta !== 0) await this.editor.move(delta, true);
      return true;
    }

    const target =
      kind === 'f' || kind === 'F'
        ? found
        : forward
          ? Math.max(cursor, found - 1)
          : Math.min(cursor, found + 1);
    const delta = target - cursor;
    if (delta !== 0) await this.editor.move(delta, false);
    return true;
  }

  private async execFindNext(backward: boolean, count: number): Promise<void> {
    for (let i = 0; i < count; i += 1) {
      if (backward) this.editor.findPrev();
      else this.editor.findNext();
    }
    await this.editor.settle();
    const selection = await this.editor.read();
    if (selection.selected) this.editor.collapseStart();
    await this.editor.settle();
  }

  // ------------------------------------------------------------------
  // Operators
  // ------------------------------------------------------------------

  private async execOperatorSelection(
    op: OperatorKind,
    keys: string[],
    options: { linewise?: boolean; changedCleanup?: boolean } = {},
  ): Promise<void> {
    const selection = await this.editor.read();
    if (!selection.selected) {
      this.bell();
      return;
    }
    this.storeRegister(selection, options.linewise === true);
    if (op === 'y') {
      this.editor.collapseStart();
      await this.editor.settle();
      this.finishAction(keys, false);
      return;
    }
    this.editor.backspace();
    await this.editor.settle();
    if (op === 'd' && options.linewise) {
      await this.removeLeftoverLine();
    }
    if (op === 'c') {
      this.enterInsert(keys, true);
      return;
    }
    if (op === 'd') await this.normalizeNormalCaret();
    this.finishAction(keys, true);
  }

  private async normalizeNormalCaret(): Promise<void> {
    const info = await this.editor.lineInfo();
    if (graphemes(info.after).length === 0 && graphemes(info.before).length > 0) {
      await this.editor.move(-1, false);
    }
  }

  private async execOperatorMotion(
    op: OperatorKind,
    motion: string,
    count: number,
    char: string | null = null,
  ): Promise<void> {
    const keys = [...this.commandKeys];
    if (motion === ';' || motion === ',') {
      const countBefore = count;
      let kind: 'f' | 'F' | 't' | 'T';
      let needle: string;
      if (!this.lastFind) {
        this.bell();
        return;
      }
      const reverse = motion === ',';
      const flipped: Record<'f' | 'F' | 't' | 'T', 'f' | 'F' | 't' | 'T'> = {
        f: 'F',
        F: 'f',
        t: 'T',
        T: 't',
      };
      kind = reverse ? flipped[this.lastFind.kind] : this.lastFind.kind;
      needle = this.lastFind.char;
      const ok = await this.execFindMotion(kind, needle, countBefore, true);
      if (!ok) {
        this.bell();
        return;
      }
      this.op = null;
      await this.execOperatorSelection(op, keys);
      return;
    }

    if (FIND_MOTIONS.has(motion)) {
      const kind = motion as 'f' | 'F' | 't' | 'T';
      const needle = char ?? this.lastFind?.char ?? '';
      if (!needle) {
        this.bell();
        return;
      }
      const ok = await this.execFindMotion(kind, needle, count, true);
      if (!ok) {
        this.bell();
        return;
      }
      await this.execOperatorSelection(op, keys);
      return;
    }

    const plan = await this.planMotion(motion, count);
    if (!plan) {
      this.bell();
      return;
    }
    if (plan.kind === 'native') {
      // Operators with linewise native motions are handled elsewhere; treat
      // remaining native motions as unsupported instead of risking wrong text.
      this.bell();
      return;
    }
    const delta = plan.selectDelta;
    if (delta === 0) {
      this.bell();
      return;
    }
    await this.editor.move(delta, true);
    await this.execOperatorSelection(op, keys);
  }

  private async selectParagraphRange(
    count: number,
    upParagraphs = 0,
  ): Promise<{ selection: DocsSelection | null; text: string }> {
    const startInfo = await this.editor.lineInfo();
    await this.editor.move(-graphemes(startInfo.before).length, false);
    if (upParagraphs > 0) {
      await this.editor.paragraphUp(upParagraphs, false);
    }
    const paragraphs = await this.editor.paragraphsFromHere(count);
    const text = paragraphs.join('\n');
    const length = graphemes(text).length;
    if (length === 0) {
      return { selection: null, text: '' };
    }
    await this.editor.move(length, true);
    await this.editor.settle();
    const selection = await this.editor.read();
    return { selection: selection.selected ? selection : null, text };
  }

  private async execLinewiseOperator(
    op: OperatorKind,
    lines: number,
    upParagraphs: number,
    keys: string[],
  ): Promise<void> {
    const startInfo = await this.editor.lineInfo();
    const originalCol = graphemes(startInfo.before).length;
    const { selection, text } = await this.selectParagraphRange(lines, upParagraphs);
    if (!selection && text.length === 0) {
      // Empty line: delete/change acts on the line break directly.
      if (op === 'y') {
        this.bell();
        return;
      }
      if (op === 'd') {
        const right = await this.editor.peekRight();
        if (right !== null) {
          this.editor.deleteForward();
        } else {
          const left = await this.editor.peekLeft();
          if (left !== null) this.editor.backspace();
        }
        await this.editor.settle();
        this.finishAction(keys, true);
        return;
      }
      this.enterInsert(keys);
      return;
    }
    if (!selection) {
      this.bell();
      return;
    }
    this.storeRegister(selection, true);
    if (op === 'y') {
      this.editor.collapseStart();
      await this.editor.settle();
      const lineInfo = await this.editor.lineInfo();
      const maxCol = Math.max(0, graphemes(lineInfo.after).length - 1);
      const targetCol = Math.min(originalCol, maxCol);
      if (targetCol > 0) await this.editor.move(targetCol, false);
      this.finishAction(keys, false);
      return;
    }
    this.editor.backspace();
    await this.editor.settle();
    if (op === 'd') {
      await this.removeLeftoverLine();
      await this.normalizeNormalCaret();
      this.finishAction(keys, true);
      return;
    }
    this.enterInsert(keys);
  }

  private async execOperatorLinewiseDirection(
    op: OperatorKind,
    direction: 'j' | 'k',
    count: number,
  ): Promise<void> {
    const lines = count + 1;
    const up = direction === 'k' ? count : 0;
    await this.execLinewiseOperator(op, lines, up, [...this.commandKeys]);
  }

  private async removeLeftoverLine(): Promise<void> {
    const info = await this.editor.lineInfo();
    if (graphemes(info.before).length > 0 || graphemes(info.after).length > 0) return;
    const right = await this.editor.peekRight();
    if (right !== null) {
      this.editor.deleteForward();
    } else {
      const left = await this.editor.peekLeft();
      if (left !== null) this.editor.backspace();
    }
    await this.editor.settle();
  }

  private async execTextObject(
    op: OperatorKind,
    prefix: 'i' | 'a',
    key: string,
    count: number,
  ): Promise<void> {
    const keys = [...this.commandKeys];
    if (key === 'p') {
      let lines = count;
      if (prefix === 'a') {
        const paragraphs = await this.editor.paragraphsFromHere(count + 1);
        if (paragraphs.length > count && paragraphs[count] === '') lines = count + 1;
      }
      await this.execLinewiseOperator(op, lines, 0, keys);
      return;
    }

    const info = await this.editor.lineInfo();
    const line = info.line;
    const caretUtf16 = info.before.length;
    const result = resolveTextObject(line, caretUtf16, prefix, key, count);
    if (!result || result.from === result.to) {
      this.bell();
      return;
    }
    const fromG = graphemes(line.slice(0, result.from)).length;
    const toG = graphemes(line.slice(0, result.to)).length;
    const cursorG = graphemes(info.before).length;
    const moveDelta = fromG - cursorG;
    if (moveDelta !== 0) await this.editor.move(moveDelta, false);
    await this.editor.move(Math.max(0, toG - fromG), true);
    await this.execOperatorSelection(op, keys);
  }

  private async execReplace(char: string, count: number, keys: string[]): Promise<void> {
    const info = await this.editor.lineInfo();
    const afterG = graphemes(info.after);
    if (afterG.length < count) {
      this.bell();
      return;
    }
    await this.editor.move(count, true);
    const selection = await this.editor.read();
    if (!selection.selected) {
      this.bell();
      return;
    }
    this.storeRegister(selection, false);
    await this.editor.paste({ text: char.repeat(count) });
    await this.editor.move(-1, false);
    this.finishAction(keys, true);
  }

  // ------------------------------------------------------------------
  // Single-key edits and actions
  // ------------------------------------------------------------------

  private async execInsertEntry(
    token: string,
    count: number,
    keys: string[],
  ): Promise<void> {
    if (token === 'i') {
      this.enterInsert(keys);
      return;
    }
    if (token === 'a') {
      const info = await this.editor.lineInfo();
      if (graphemes(info.after).length > 0) await this.editor.move(1, false);
      this.enterInsert(keys);
      return;
    }
    if (token === 'I') {
      const info = await this.editor.lineInfo();
      const offset = firstNonBlank(info.line, 0, info.line.length);
      const target = graphemes(info.line.slice(0, offset)).length;
      const cursor = graphemes(info.before).length;
      if (target !== cursor) await this.editor.move(target - cursor, false);
      this.enterInsert(keys);
      return;
    }
    if (token === 'A') {
      const info = await this.editor.lineInfo();
      const after = graphemes(info.after).length;
      if (after > 0) await this.editor.move(after, false);
      this.enterInsert(keys);
      return;
    }
    if (token === 'o' || token === 'O') {
      const info = await this.editor.lineInfo();
      if (token === 'o') {
        const after = graphemes(info.after).length;
        if (after > 0) await this.editor.move(after, false);
        for (let i = 0; i < count; i += 1) {
          this.editor.enter();
          await this.editor.settle();
        }
      } else {
        const before = graphemes(info.before).length;
        if (before > 0) await this.editor.move(-before, false);
        this.editor.enter();
        await this.editor.settle();
        await this.editor.move(-1, false);
      }
      this.enterInsert(keys);
    }
  }

  private async execEditCommand(token: string): Promise<void> {
    const keys = [...this.commandKeys];
    const count = this.takeCount() || 1;
    switch (token) {
      case 'x':
      case '<Del>': {
        const info = await this.editor.lineInfo();
        const k = Math.min(count, graphemes(info.after).length);
        if (k === 0) {
          this.bell();
          return;
        }
        await this.editor.move(k, true);
        await this.execOperatorSelection('d', keys);
        return;
      }
      case 'X': {
        const info = await this.editor.lineInfo();
        const k = Math.min(count, graphemes(info.before).length);
        if (k === 0) {
          this.bell();
          return;
        }
        await this.editor.move(-k, true);
        await this.execOperatorSelection('d', keys);
        return;
      }
      case 's': {
        const info = await this.editor.lineInfo();
        const k = Math.min(count, graphemes(info.after).length);
        if (k > 0) {
          await this.editor.move(k, true);
          const selection = await this.editor.read();
          if (selection.selected) {
            this.storeRegister(selection, false);
            this.editor.backspace();
            await this.editor.settle();
          }
        }
        this.enterInsert(keys);
        return;
      }
      case 'S': {
        const lines = count;
        await this.execLinewiseOperator('c', lines, 0, keys);
        return;
      }
      case 'D':
      case 'C': {
        const info = await this.editor.lineInfo();
        const after = graphemes(info.after).length;
        if (after === 0) {
          this.bell();
          return;
        }
        await this.editor.move(after, true);
        await this.execOperatorSelection(token === 'D' ? 'd' : 'c', keys);
        return;
      }
      case 'Y': {
        await this.execLinewiseOperator('y', count, 0, keys);
        return;
      }
      case '~': {
        const info = await this.editor.lineInfo();
        const afterG = graphemes(info.after);
        const k = Math.min(count, afterG.length);
        if (k === 0) {
          this.bell();
          return;
        }
        await this.editor.move(k, true);
        const selection = await this.editor.read();
        if (!selection.selected) {
          this.bell();
          return;
        }
        const toggled = swapCaseText(selection.text);
        await this.editor.paste({ text: toggled });
        if (k === afterG.length) await this.editor.move(-1, false);
        this.finishAction(keys, true);
        return;
      }
      case 'J': {
        const changed = await this.execJoin(Math.max(1, count - 1));
        this.finishAction(keys, changed);
        return;
      }
      case 'p':
      case 'P': {
        const changed = await this.execPut(token === 'P', count);
        this.finishAction(keys, changed);
        return;
      }
      case 'u': {
        for (let i = 0; i < count; i += 1) await this.editor.undo();
        this.finishAction(keys, false);
        return;
      }
      case '<C-r>': {
        for (let i = 0; i < count; i += 1) await this.editor.redo();
        this.finishAction(keys, false);
        return;
      }
      case '.': {
        await this.execDot(count);
        return;
      }
      default:
        this.bell();
    }
  }

  private storeRegister(selection: DocsSelection, linewise: boolean): void {
    const text = linewise ? selection.text.replace(/\n+$/, '') : selection.text;
    this.register = { text, html: selection.html, linewise };
  }

  private async execPut(before: boolean, count: number): Promise<boolean> {
    const reg = this.register;
    if (!reg || reg.text.length === 0) {
      this.bell('Register empty');
      return false;
    }
    const repeated =
      count > 1 ? Array.from({ length: count }, () => reg.text).join(reg.linewise ? '\n' : '') : reg.text;
    const html = count === 1 ? reg.html : '';
    if (reg.linewise) {
      const info = await this.editor.lineInfo();
      if (before) {
        await this.editor.move(-graphemes(info.before).length, false);
        await this.editor.paste({ text: `${repeated}\n`, html });
      } else {
        await this.editor.move(graphemes(info.after).length, false);
        await this.editor.paste({ text: `\n${repeated}`, html });
      }
      return true;
    }
    if (!before) {
      const info = await this.editor.lineInfo();
      if (graphemes(info.after).length > 0) await this.editor.move(1, false);
    }
    await this.editor.paste({ text: repeated, html });
    const insertedG = graphemes(repeated).length;
    if (insertedG > 0) await this.editor.move(-1, false);
    return true;
  }

  private async execJoin(times: number): Promise<boolean> {
    let changed = false;
    for (let i = 0; i < times; i += 1) {
      const info = await this.editor.lineInfo();
      const after = graphemes(info.after);
      await this.editor.move(after.length, false);
      const right = await this.editor.peekRight();
      if (right === null) break;
      this.editor.deleteForward();
      await this.editor.settle();
      const joined = await this.editor.lineInfo();
      const nextAfter = graphemes(joined.after);
      let lead = 0;
      while (lead < nextAfter.length && classOf(nextAfter[lead]!, false) === 'space') lead += 1;
      if (lead > 0) {
        await this.editor.move(lead, true);
        this.editor.backspace();
        await this.editor.settle();
      }
      const now = await this.editor.lineInfo();
      const prevG = lastGrapheme(now.before);
      const nextG = firstGrapheme(now.after);
      if (
        prevG.length > 0 &&
        nextG.length > 0 &&
        !isSpaceGrapheme(prevG) &&
        !isSpaceGrapheme(nextG) &&
        !/[)\]}]/.test(nextG)
      ) {
        await this.editor.insertText(' ');
      }
      changed = true;
    }
    return changed;
  }

  private async execDot(count: number): Promise<void> {
    const change = this.lastChange;
    if (!change) {
      this.bell();
      return;
    }
    this.resetCommandState();
    const savedReplaying = this.replaying;
    this.replaying = true;
    this.notify();
    try {
      for (let i = 0; i < count; i += 1) {
        for (const key of change.keys) {
          if (this.disposed) return;
          await this.stepReplayToken(key);
        }
        if (this.modeValue === 'insert') {
          await this.replayInsertTokens(change.inserted);
          await this.exitInsert();
        }
      }
    } finally {
      this.replaying = savedReplaying;
      this.resetCommandState();
      this.notify();
    }
  }

  private async replayInsertTokens(tokens: string[]): Promise<void> {
    let buffer = '';
    const flush = async (): Promise<void> => {
      if (buffer.length === 0) return;
      const text = buffer;
      buffer = '';
      await this.editor.insertText(text);
    };
    for (const token of tokens) {
      if (isTextToken(token)) {
        buffer += token;
        continue;
      }
      await flush();
      if (token === '<CR>') {
        this.editor.enter();
        await this.editor.settle();
      } else if (token === '<BS>') {
        this.editor.backspace();
        await this.editor.settle();
      } else if (token === '<Tab>') {
        this.editor.tab();
        await this.editor.settle();
      } else if (token === '<Del>') {
        this.editor.deleteForward();
        await this.editor.settle();
      }
    }
    await flush();
  }

  private async stepReplayToken(token: string): Promise<void> {
    if (this.modeValue === 'insert') {
      await this.stepInsert(token);
      return;
    }
    if (this.modeValue === 'visual' || this.modeValue === 'visual-line') {
      await this.stepVisual(token);
      return;
    }
    await this.stepNormal(token);
  }

  // ------------------------------------------------------------------
  // Visual mode
  // ------------------------------------------------------------------

  private async enterVisualChar(): Promise<void> {
    const info = await this.editor.lineInfo();
    if (graphemes(info.after).length > 0) {
      this.editor.press('right', {}, true);
      await this.editor.settle();
    }
    this.modeValue = 'visual';
    this.notify();
  }

  private async enterVisualLine(): Promise<void> {
    this.modeValue = 'visual-line';
    const startInfo = await this.editor.lineInfo();
    const beforeLen = graphemes(startInfo.before).length;
    if (beforeLen > 0) await this.editor.move(-beforeLen, false);
    const { selection, text } = await this.selectParagraphRange(1);
    if (!selection && text.length === 0) {
      // Empty line: keep visual-line with a collapsed selection at line start.
      await this.editor.settle();
    }
    this.notify();
  }

  private async stepVisual(token: string): Promise<void> {
    if (this.disposed) return;
    this.messageText = '';
    this.commandKeys.push(token);
    if (isDigitToken(token)) {
      if (token !== '0' || this.countStr.length > 0) {
        this.countStr += token;
        this.notify();
        return;
      }
    }
    if (this.pending) {
      // Visual find pending (f/F/t/T).
      if (this.pending.type === 'find') {
        if (!isSingleCharToken(token)) {
          this.bell();
          return;
        }
        const char = graphemes(token)[0]!;
        this.lastFind = { kind: this.pending.kind, char };
        this.pending = null;
        const count = this.takeCount() || 1;
        const ok = await this.execFindMotion(this.lastFind.kind, char, count, true);
        if (ok) await this.editor.settle();
        this.commandKeys = [];
        this.countStr = '';
        this.notify();
        return;
      }
      if (this.pending.type === 'goto') {
        this.pending = null;
        let motion: string | null = null;
        if (token === 'g') motion = 'gg';
        else if (token === 'e') motion = 'ge';
        else if (token === 'E') motion = 'gE';
        else if (token === '_') motion = 'g_';
        else if (token === 'j') motion = 'gj';
        else if (token === 'k') motion = 'gk';
        if (!motion) {
          this.bell();
          return;
        }
        const count = this.takeCount() || 1;
        await this.runVisualMotion(motion, count);
        this.commandKeys = [];
        this.countStr = '';
        this.notify();
        return;
      }
      this.bell();
      return;
    }

    switch (token) {
      case '<Esc>':
      case '<C-[>': {
        this.editor.collapseStart();
        this.resetCommandState();
        this.modeValue = 'normal';
        this.notify();
        return;
      }
      case 'v': {
        this.takeCount();
        this.commandKeys = [];
        if (this.modeValue === 'visual') {
          this.editor.collapseStart();
          this.modeValue = 'normal';
        } else {
          this.modeValue = 'visual';
        }
        this.notify();
        return;
      }
      case 'V': {
        this.takeCount();
        this.commandKeys = [];
        if (this.modeValue === 'visual-line') {
          this.editor.collapseStart();
          this.modeValue = 'normal';
          this.notify();
          return;
        }
        this.editor.collapseStart();
        await this.editor.settle();
        this.modeValue = 'visual-line';
        const info = await this.editor.lineInfo();
        const beforeLen = graphemes(info.before).length;
        if (beforeLen > 0) await this.editor.move(-beforeLen, false);
        await this.selectParagraphRange(1);
        this.notify();
        return;
      }
      case 'f':
      case 'F':
      case 't':
      case 'T': {
        this.pending = { type: 'find', kind: token };
        this.notify();
        return;
      }
      case 'g': {
        this.pending = { type: 'goto' };
        this.notify();
        return;
      }
      case 'y':
      case 'Y': {
        const selection = await this.editor.read();
        const linewise = this.modeValue === 'visual-line' || token === 'Y';
        if (selection.selected) {
          this.storeRegister(selection, linewise);
          this.editor.collapseStart();
          await this.editor.settle();
        }
        this.resetCommandState();
        this.modeValue = 'normal';
        this.notify();
        return;
      }
      case 'd':
      case 'x':
      case 'X':
      case 'D': {
        const linewise = this.modeValue === 'visual-line';
        const selection = await this.editor.read();
        if (selection.selected) {
          this.storeRegister(selection, linewise);
          this.editor.backspace();
          await this.editor.settle();
          if (linewise) await this.removeLeftoverLine();
          await this.normalizeNormalCaret();
        }
        this.resetCommandState();
        this.modeValue = 'normal';
        this.notify();
        return;
      }
      case 'c':
      case 's':
      case 'C':
      case 'S': {
        const linewise = this.modeValue === 'visual-line';
        const selection = await this.editor.read();
        const keys = [...this.commandKeys];
        if (selection.selected) {
          this.storeRegister(selection, linewise);
          this.editor.backspace();
          await this.editor.settle();
        }
        this.enterInsert(keys, false);
        return;
      }
      case 'p':
      case 'P': {
        const reg = this.register;
        if (reg && reg.text.length > 0) {
          await this.editor.paste({ text: reg.text, html: reg.html });
        }
        this.resetCommandState();
        this.modeValue = 'normal';
        this.notify();
        return;
      }
      case '~': {
        const selection = await this.editor.read();
        if (selection.selected) {
          await this.editor.paste({ text: swapCaseText(selection.text) });
        }
        this.resetCommandState();
        this.modeValue = 'normal';
        this.notify();
        return;
      }
      case ';':
      case ',': {
        const count = this.takeCount() || 1;
        if (this.lastFind) {
          const saved = this.lastFind;
          const reverse = token === ',';
          const flipped: Record<'f' | 'F' | 't' | 'T', 'f' | 'F' | 't' | 'T'> = {
            f: 'F',
            F: 'f',
            t: 'T',
            T: 't',
          };
          const kind = reverse ? flipped[saved.kind] : saved.kind;
          await this.execFindMotion(kind, saved.char, count, true);
          await this.editor.settle();
        }
        this.commandKeys = [];
        this.countStr = '';
        this.notify();
        return;
      }
      default:
        break;
    }

    const motion =
      token === '<Left>'
        ? 'h'
        : token === '<Right>'
          ? 'l'
          : token === '<Up>'
            ? 'k'
            : token === '<Down>'
              ? 'j'
              : token === '<C-d>'
                ? '<C-d>'
                : token === '<C-u>'
                  ? '<C-u>'
                  : token;

    if (motion === '<Del>' || motion === 'x') {
      const selection = await this.editor.read();
      if (selection.selected) {
        this.storeRegister(selection, false);
        this.editor.backspace();
        await this.editor.settle();
      }
      this.resetCommandState();
      this.modeValue = 'normal';
      this.notify();
      return;
    }

    if (CHAR_MOTIONS.has(motion) || NATIVE_MOTIONS.has(motion)) {
      const count = this.takeCount() || 1;
      await this.runVisualMotion(motion, count);
      this.commandKeys = [];
      this.countStr = '';
      this.notify();
      return;
    }
    if (token === '<C-r>') {
      this.resetCommandState();
      this.notify();
      return;
    }
    if (token === 'u' || token === 'U') {
      this.bell();
      return;
    }
    this.bell();
  }

  private async runVisualMotion(motion: string, count: number): Promise<void> {
    if (motion === 'gg') {
      await this.editor.docStart(true);
      await this.editor.settle();
      return;
    }
    if (motion === 'G') {
      await this.editor.docEnd(true);
      await this.editor.settle();
      return;
    }
    if (motion === 'ge' || motion === 'gE') {
      const plan = await this.planMotion(motion, count);
      if (plan?.kind === 'chars' && plan.selectDelta !== 0) {
        await this.editor.move(plan.selectDelta, true);
        await this.editor.settle();
      }
      return;
    }
    if (motion === 'g_') {
      const plan = await this.planMotion(motion, count);
      if (plan?.kind === 'chars' && plan.selectDelta !== 0) {
        await this.editor.move(plan.selectDelta, true);
        await this.editor.settle();
      }
      return;
    }
    if (motion === 'j' || motion === 'k' || motion === '{' || motion === '}' || motion === '<C-d>' || motion === '<C-u>') {
      const plan = await this.planMotion(motion, count);
      if (plan?.kind === 'native') await plan.run(true);
      await this.editor.settle();
      return;
    }
    if (motion === 'w' || motion === 'W') {
      if (motion === 'W') {
        // Docs doesn't expose a distinct WORD select key; word-right is the
        // closest native approximation in visual mode.
      }
      for (let i = 0; i < count; i += 1) {
        await this.editor.wordRight(true);
      }
      await this.editor.settle();
      return;
    }
    if (motion === 'b' || motion === 'B') {
      for (let i = 0; i < count; i += 1) {
        await this.editor.wordLeft(true);
      }
      await this.editor.settle();
      return;
    }
    if (motion === 'e' || motion === 'E') {
      for (let i = 0; i < count; i += 1) {
        await this.editor.wordRight(true);
      }
      await this.editor.settle();
      return;
    }
    if (motion === '0' || motion === '^' || motion === '_') {
      await this.editor.lineStart(true);
      await this.editor.settle();
      return;
    }
    if (motion === '$') {
      await this.editor.lineEnd(true);
      await this.editor.settle();
      return;
    }
    if (motion === 'h' || motion === 'l') {
      const info = await this.editor.lineInfo();
      const gs = graphemes(info.line);
      const cursor = graphemes(info.before).length;
      if (motion === 'h') {
        const k = Math.min(count, cursor);
        if (k > 0) await this.editor.move(-k, true);
      } else {
        const k = Math.min(count, gs.length - cursor);
        if (k > 0) await this.editor.move(k, true);
      }
      await this.editor.settle();
      return;
    }
    const plan = await this.planMotion(motion, count);
    if (plan?.kind === 'chars' && plan.selectDelta !== 0) {
      await this.editor.move(plan.selectDelta, true);
    } else if (plan?.kind === 'native') {
      await plan.run(true);
    }
    await this.editor.settle();
  }
}
