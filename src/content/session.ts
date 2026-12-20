import {
  VimEngine,
  type EngineCommand,
  type EngineState,
  type RegisterValue,
} from '../engine/index.js';
import { diffReplace, lineEndAt, lineStartAt } from '../engine/text.js';
import type { SurfaceAdapter } from '../adapters/types.js';
import { eventElement } from './field-utils.js';

export interface SessionOverlay {
  update(
    adapter: SurfaceAdapter,
    state: EngineState,
    pendingLabel: string,
    note: string | null,
  ): void;
  flashYank(adapter: SurfaceAdapter): void;
  bell(): void;
  hide(): void;
}

export interface InsertAssistOptions {
  /** 0 disables Tab expansion; otherwise Tab inserts spaces to this tab stop. */
  expandTabWidth: number;
  autoIndent: boolean;
  autoCloseBrackets: boolean;
}

export interface SessionOptions {
  adapter: SurfaceAdapter;
  overlay: SessionOverlay;
  startMode: 'normal' | 'insert';
  register: RegisterValue | null;
  onRegister: (register: RegisterValue) => void;
  onRelease: (element: HTMLElement) => void;
  /**
   * `:w` / `:wq` write hook. Return `false` to abort the remaining command batch
   * (so a failed copy keeps the scratch buffer open), or a string to override
   * the default "written" status note.
   */
  onWrite?: () => void | boolean | string;
  /** `:e` opens the scratch buffer. */
  onScratch?: () => void;
  /** `:help` opens the help & settings page. */
  onHelp?: () => void;
  /** Chat composers: do not let Enter pass through in Normal/Visual mode. */
  blockNormalEnter?: boolean;
  /** Copy yanks/deletes to the OS clipboard. */
  clipboardSync?: boolean;
  textWidth?: number;
  /** Opt-in Insert-mode helpers (Tab expansion, auto-indent, bracket pairs). */
  insertAssist?: InsertAssistOptions;
}

/**
 * One focused editing surface: wires the Vim engine to a surface adapter and an
 * overlay view. Owns the DOM event listeners for the lifetime of that session.
 */
export class Session {
  readonly adapter: SurfaceAdapter;
  readonly engine: VimEngine;
  private readonly overlay: SessionOverlay;
  private readonly options: SessionOptions;

  private applying = false;
  private disposed = false;
  private note: string | null = null;
  private noteTimer: number | null = null;

  // IME composition guard
  private composing = false;
  private imeRevertArmed = false;
  private imeBaselineText = '';

  // Focus-steal guard (browser autocomplete / site scripts blurring the field)
  private allowBlur = false;
  private allowBlurTimer: number | null = null;

  // Typing buffer for async adapters: keys pressed while a DOM flush is pending
  // must not land at a stale DOM selection.
  private queuedInsertText = '';
  private queuedExitInsert = false;
  private pendingWriteNote: string | null = null;

  // Selection-drift guard: framework editors (ProseMirror etc.) can re-apply
  // their own pending selection shortly after our programmatic one; without
  // this, the resulting selectionchange would rewind the engine cursor.
  private programmaticSelectionAt = 0;
  private pointerInsideAt = 0;
  private reassertTimer: number | null = null;

  constructor(options: SessionOptions) {
    this.options = options;
    this.adapter = options.adapter;
    this.overlay = options.overlay;

    const text = options.adapter.getText();
    const caret = options.adapter.getCaret();
    this.engine = new VimEngine({
      text,
      cursor: caret,
      mode: options.startMode === 'insert' ? 'insert' : 'normal',
      textWidth: options.textWidth,
      verticalMove: options.adapter.verticalMove
        ? (request) => options.adapter.verticalMove!(request)
        : undefined,
    });
    if (options.register) this.engine.state.register = options.register;
    if (this.engine.mode === 'insert') this.adapter.beginInsert?.(caret);

    const element = this.adapter.element;
    element.addEventListener('input', this.onInput);
    element.addEventListener('compositionstart', this.onCompositionStart);
    element.addEventListener('compositionend', this.onCompositionEnd);
    document.addEventListener('selectionchange', this.onSelectionChange);
    window.addEventListener('pointerdown', this.onPointerDown, {
      capture: true,
      passive: true,
    });
    window.addEventListener('scroll', this.onViewportChange, {
      capture: true,
      passive: true,
    });
    window.addEventListener('resize', this.onViewportChange);
    this.adapter.setOnSettled?.(() => this.onAdapterSettled());

    this.render();
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  /** Called by the app's capture-phase keydown listener. Returns true when consumed. */
  handleKey(event: KeyboardEvent): boolean {
    if (this.disposed) return false;

    // IME composition keys: Insert mode lets the IME work; Normal/Visual modes
    // must not let a composition write into the buffer.
    if (event.isComposing || event.keyCode === 229) {
      if (this.engine.mode === 'insert') return false;
      event.preventDefault();
      event.stopImmediatePropagation();
      return true;
    }

    const engine = this.engine;

    if (engine.mode === 'insert') {
      const exitInsert =
        event.key === 'Escape' ||
        (event.ctrlKey && (event.key === '[' || event.key === '{'));

      // Async adapter still flushing: buffer printable input, defer Escape, and
      // swallow other keys so nothing lands at a stale DOM selection.
      if (this.adapter.isBusy?.() ?? false) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (exitInsert && !event.altKey && !event.metaKey) {
          this.queuedExitInsert = true;
        } else if (
          !event.ctrlKey &&
          !event.altKey &&
          !event.metaKey &&
          [...event.key].length === 1
        ) {
          this.queuedInsertText += event.key;
        }
        return true;
      }

      if (exitInsert && !event.altKey && !event.metaKey) {
        event.preventDefault();
        event.stopImmediatePropagation();
        this.finishInsertNow();
        return true;
      }
      if (this.handleInsertAssist(event)) return true;
      // Native typing/editing: let the browser and the site handle everything.
      return false;
    }

    // Normal / Visual: make sure the engine reflects any external DOM changes.
    if (!(this.adapter.isBusy?.() ?? false)) {
      const currentText = this.adapter.getText();
      if (currentText !== engine.text) {
        engine.syncFromField(currentText, this.adapter.getCaret());
      }
    }
    this.clearNote();

    const result = engine.handleKey({
      key: event.key,
      ctrlKey: event.ctrlKey,
      altKey: event.altKey,
      metaKey: event.metaKey,
      shiftKey: event.shiftKey,
    });
    if (!result.handled) {
      if (
        this.options.blockNormalEnter &&
        event.key === 'Enter' &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.metaKey
      ) {
        event.preventDefault();
        event.stopImmediatePropagation();
        return true;
      }
      return false;
    }

    event.preventDefault();
    event.stopImmediatePropagation();

    this.applying = true;
    try {
      this.applyCommands(result.commands);
    } finally {
      this.applying = false;
    }
    if (
      result.commands.some(
        (command) =>
          command.type === 'setCursor' ||
          command.type === 'select' ||
          command.type === 'enterInsert',
      )
    ) {
      this.programmaticSelectionAt = performance.now();
    }
    if (!this.disposed) this.render();
    return true;
  }

  private scheduleCursorReassert(): void {
    if (this.reassertTimer !== null) return;
    this.reassertTimer = window.setTimeout(() => {
      this.reassertTimer = null;
      if (this.disposed) return;
      if (this.engine.mode === 'insert') return;
      if (this.adapter.isBusy?.() ?? false) return;
      if (!this.adapter.isFocused()) return;
      this.applying = true;
      try {
        const selection = this.engine.selectionRange();
        if (
          selection &&
          (this.engine.mode === 'visual' || this.engine.mode === 'visual-line')
        ) {
          this.adapter.setSelection(selection.from, selection.to);
        } else {
          this.adapter.setCursor(this.engine.cursor);
        }
      } finally {
        this.applying = false;
      }
    }, 0);
  }

  private isRecentProgrammaticSelection(): boolean {
    if (this.adapter.capabilities.selectionDrift !== true) return false;
    const now = performance.now();
    return (
      now - this.programmaticSelectionAt < 150 &&
      this.programmaticSelectionAt > this.pointerInsideAt
    );
  }

  /**
   * Focus-steal guard. Called by the app on `focusout` before disposing the
   * session. If the field lost focus without a pointer gesture and without
   * focus moving to another element (native autocomplete swallowing Esc,
   * `el.blur()` from site code), treat it as an implicit Escape and refocus.
   */
  maybeGuardBlur(event: FocusEvent): boolean {
    if (this.disposed) return false;
    if (this.allowBlur) return false;
    if (!document.hasFocus()) return false;

    const related = event.relatedTarget as Element | null;
    if (related && related !== document.body && related !== document.documentElement) {
      return false;
    }
    // Focus moved into a child frame: the pointerdown happened in that other
    // document, so this frame never saw it. Not an autocomplete blur steal.
    if (related instanceof HTMLIFrameElement) return false;
    if (document.activeElement instanceof HTMLIFrameElement) return false;
    this.handleImplicitEscape();
    return true;
  }

  /** Release the field (`:q`): native editing resumes until the next focus. */
  dispose(notifyRelease = false): void {
    if (this.disposed) return;
    this.disposed = true;
    this.detach();
    this.overlay.hide();
    if (notifyRelease) this.options.onRelease(this.adapter.element);
  }

  private detach(): void {
    this.adapter.endInsert?.();
    this.adapter.dispose?.();
    this.queuedInsertText = '';
    this.queuedExitInsert = false;
    this.pendingWriteNote = null;
    const element = this.adapter.element;
    element.removeEventListener('input', this.onInput);
    element.removeEventListener('compositionstart', this.onCompositionStart);
    element.removeEventListener('compositionend', this.onCompositionEnd);
    document.removeEventListener('selectionchange', this.onSelectionChange);
    window.removeEventListener('pointerdown', this.onPointerDown, true);
    window.removeEventListener('scroll', this.onViewportChange, true);
    window.removeEventListener('resize', this.onViewportChange);
    if (this.allowBlurTimer !== null) {
      window.clearTimeout(this.allowBlurTimer);
      this.allowBlurTimer = null;
    }
    if (this.reassertTimer !== null) {
      window.clearTimeout(this.reassertTimer);
      this.reassertTimer = null;
    }
    this.clearNote();
  }

  private applyCommands(commands: EngineCommand[]): void {
    for (const command of commands) {
      if (this.disposed) return;
      switch (command.type) {
        case 'replace':
          this.adapter.replace(command.from, command.to, command.text);
          break;
        case 'setCursor':
          this.adapter.setCursor(command.offset);
          break;
        case 'select':
          this.adapter.setSelection(command.from, command.to);
          break;
        case 'enterInsert':
          if (this.adapter.beginInsert) this.adapter.beginInsert(command.offset);
          else this.adapter.setCursor(command.offset);
          break;
        case 'yank': {
          const register: RegisterValue = {
            text: command.text,
            linewise: command.linewise,
          };
          this.engine.state.register = register;
          this.options.onRegister(register);
          this.overlay.flashYank(this.adapter);
          if (this.options.clipboardSync) {
            try {
              void navigator.clipboard?.writeText(register.text).catch(() => undefined);
            } catch {
              // clipboard unavailable (permission / insecure context)
            }
          }
          break;
        }
        case 'write': {
          const writeResult = this.options.onWrite?.();
          if (writeResult === false) {
            this.setNote('Copy failed — press Ctrl+A then Ctrl+C to copy manually.');
            return;
          }
          if (typeof writeResult === 'string') {
            this.pendingWriteNote = writeResult;
          }
          break;
        }
        case 'status': {
          const override =
            command.text === 'written' ? this.pendingWriteNote : null;
          this.pendingWriteNote = null;
          this.setNote(override ?? command.text);
          break;
        }
        case 'scratch':
          this.options.onScratch?.();
          return;
        case 'help':
          if (this.options.onHelp) {
            this.options.onHelp();
            return;
          }
          this.setNote('Open the extension options page for the key reference.');
          break;
        case 'leave':
          this.dispose(true);
          return;
        case 'bell':
          this.overlay.bell();
          break;
      }
    }
  }

  /**
   * Opt-in Insert-mode helpers. Only plain surfaces (T1 inputs/textareas and
   * contenteditable/CodeMirror) are touched; async rich editors keep native
   * typing so their models are never disturbed.
   */
  private handleInsertAssist(event: KeyboardEvent): boolean {
    const assist = this.options.insertAssist;
    if (!assist) return false;
    if (event.ctrlKey || event.altKey || event.metaKey) return false;
    const kind = this.adapter.kind;
    if (kind !== 'input-textarea' && kind !== 'contenteditable') return false;

    const key = event.key;
    const text = this.adapter.getText();
    const selection = this.adapter.getSelection();
    const from = Math.min(selection.from, selection.to);
    const to = Math.max(selection.from, selection.to);

    if (key === 'Tab' && !event.shiftKey && assist.expandTabWidth > 0) {
      const width = assist.expandTabWidth;
      if (from === to) {
        const lineStart = lineStartAt(text, from);
        const column = from - lineStart;
        const spaces = width - (column % width);
        const insertion = ' '.repeat(spaces);
        if (!this.adapter.replace(from, to, insertion)) return false;
        event.preventDefault();
        event.stopImmediatePropagation();
        this.adapter.setCursor(from + insertion.length);
        return true;
      }
      const startLine = lineStartAt(text, from);
      const endLine = lineEndAt(text, to);
      const indent = ' '.repeat(width);
      const block = text
        .slice(startLine, endLine)
        .split('\n')
        .map((line) => (line.length > 0 ? indent + line : line))
        .join('\n');
      if (!this.adapter.replace(startLine, endLine, block)) return false;
      event.preventDefault();
      event.stopImmediatePropagation();
      const firstLine = text.slice(startLine, from).split('\n').length - 1;
      const lastLine = text.slice(startLine, to).split('\n').length - 1;
      const newFrom = from + width * (firstLine + 1);
      const newTo = to + width * (lastLine + 1);
      this.adapter.setSelection(newFrom, newTo);
      return true;
    }

    if (key === 'Enter' && assist.autoIndent && !this.options.blockNormalEnter) {
      const lineStart = lineStartAt(text, from);
      const lineEnd = lineEndAt(text, from);
      const lead = /^[ \t]*/.exec(text.slice(lineStart, lineEnd))?.[0] ?? '';
      const insertion = `\n${lead}`;
      if (!this.adapter.replace(from, to, insertion)) return false;
      event.preventDefault();
      event.stopImmediatePropagation();
      this.adapter.setCursor(from + insertion.length);
      return true;
    }

    if (assist.autoCloseBrackets) {
      if (
        from === to &&
        (key === ')' || key === ']' || key === '}') &&
        text[from] === key
      ) {
        event.preventDefault();
        event.stopImmediatePropagation();
        this.adapter.setCursor(from + key.length);
        return true;
      }
      const pairs: Record<string, string> = {
        '(': ')',
        '[': ']',
        '{': '}',
        '"': '"',
        "'": "'",
        '`': '`',
      };
      const close = pairs[key];
      if (!close) return false;

      if (from !== to) {
        const selected = text.slice(from, to);
        const replacement = key + selected + close;
        if (!this.adapter.replace(from, to, replacement)) return false;
        event.preventDefault();
        event.stopImmediatePropagation();
        this.adapter.setCursor(from + replacement.length);
        return true;
      }

      const isQuote = key === close;
      const before = from > 0 ? text[from - 1]! : '';
      const after = from < text.length ? text[from]! : '';
      if (isQuote) {
        if (before && !/[\s(\[{<]/.test(before)) return false;
        if (after && !/[\s)\]}>.,;:!?]/.test(after)) return false;
        if (after === key) {
          event.preventDefault();
          event.stopImmediatePropagation();
          this.adapter.setCursor(from + key.length);
          return true;
        }
      }
      const replacement = key + close;
      if (!this.adapter.replace(from, from, replacement)) return false;
      event.preventDefault();
      event.stopImmediatePropagation();
      this.adapter.setCursor(from + key.length);
      return true;
    }
    return false;
  }

  private finishInsertNow(): void {
    this.clearNote();
    this.applying = true;
    try {
      const finished = this.engine.finishInsert(this.adapter.getText(), this.adapter.getCaret());
      this.applyCommands(finished.commands);
    } finally {
      this.applying = false;
    }
    this.adapter.endInsert?.();
    if (!this.disposed) this.render();
  }

  private onAdapterSettled(): void {
    if (this.disposed) return;
    if (this.adapter.isBusy?.() ?? false) return;

    if (this.engine.mode === 'insert') {
      if (this.queuedInsertText.length > 0) {
        const text = this.adapter.getText();
        const caret = Math.max(0, Math.min(this.adapter.getCaret(), text.length));
        const chunk = this.queuedInsertText;
        this.queuedInsertText = '';
        this.applying = true;
        try {
          this.adapter.replace(caret, caret, chunk);
          this.adapter.setCursor(caret + chunk.length);
        } finally {
          this.applying = false;
        }
        if (this.adapter.isBusy?.() ?? false) return;
        if (this.queuedExitInsert || this.queuedInsertText.length > 0) {
          this.onAdapterSettled();
        } else {
          this.render();
        }
        return;
      }
      if (this.queuedExitInsert) {
        this.queuedExitInsert = false;
        this.finishInsertNow();
        return;
      }
    }
    this.render();
  }

  private handleImplicitEscape(): void {
    const engine = this.engine;
    if (this.adapter.isBusy?.() ?? false) {
      this.adapter.focus();
      return;
    }
    this.clearNote();
    this.applying = true;
    try {
      if (engine.mode === 'insert') {
        const result = engine.finishInsert(this.adapter.getText(), this.adapter.getCaret());
        this.applyCommands(result.commands);
        this.adapter.endInsert?.();
      } else if (
        engine.mode === 'visual' ||
        engine.mode === 'visual-line' ||
        engine.pendingLabel.length > 0
      ) {
        const result = engine.handleKey({ key: 'Escape' });
        this.applyCommands(result.commands);
      }
    } finally {
      this.applying = false;
    }
    if (this.disposed) return;

    this.adapter.focus();
    const selection = engine.selectionRange();
    if (selection && (engine.mode === 'visual' || engine.mode === 'visual-line')) {
      this.adapter.setSelection(selection.from, selection.to);
    } else {
      this.adapter.setCursor(engine.cursor);
    }
    this.render();
  }

  private readonly onInput = (): void => {
    if (this.disposed || this.applying || this.composing) return;
    if (this.adapter.isBusy?.() ?? false) return;
    if (this.engine.mode === 'insert') return;
    const text = this.adapter.getText();
    const caret = this.adapter.getCaret();
    if (text !== this.engine.text || caret !== this.engine.cursor) {
      this.engine.syncFromField(text, caret);
      this.render();
    }
  };

  private readonly onSelectionChange = (): void => {
    if (this.disposed || this.applying || this.composing) return;
    if (this.adapter.isBusy?.() ?? false) return;
    if (!this.adapter.isFocused()) return;
    const engine = this.engine;
    if (engine.mode === 'insert') return;

    const text = this.adapter.getText();
    const selection = this.adapter.getSelection();

    if (engine.mode === 'visual' || engine.mode === 'visual-line') {
      // A real mouse click collapses the selection: leave Visual and resync.
      // (An empty-line visual selection is legitimately collapsed; keep it.)
      const engineSelection = engine.selectionRange();
      const engineCollapsed = !engineSelection || engineSelection.from === engineSelection.to;
      if (selection.from === selection.to && !engineCollapsed) {
        if (this.isRecentProgrammaticSelection()) {
          this.scheduleCursorReassert();
          return;
        }
        engine.syncFromField(text, selection.to);
        this.render();
      }
      return;
    }

    if (text !== engine.text) {
      engine.syncFromField(text, selection.to);
      this.render();
      return;
    }
    if (selection.from === selection.to && selection.to !== engine.cursor) {
      if (this.isRecentProgrammaticSelection()) {
        this.scheduleCursorReassert();
        return;
      }
      engine.syncFromField(text, selection.to);
      this.render();
    }
  };

  private readonly onCompositionStart = (): void => {
    if (this.disposed) return;
    this.composing = true;
    if (this.engine.mode !== 'insert') {
      this.imeRevertArmed = true;
      this.imeBaselineText = this.engine.text;
    } else {
      this.imeRevertArmed = false;
    }
  };

  private readonly onCompositionEnd = (): void => {
    if (this.disposed) {
      this.composing = false;
      return;
    }
    this.composing = false;
    if (!this.imeRevertArmed || this.engine.mode === 'insert') {
      this.imeRevertArmed = false;
      return;
    }
    this.imeRevertArmed = false;

    this.applying = true;
    try {
      const current = this.adapter.getText();
      if (current !== this.imeBaselineText) {
        const diff = diffReplace(current, this.imeBaselineText);
        if (diff) this.adapter.replace(diff.from, diff.to, diff.text);
      }
      const restored = this.adapter.getText();
      if (restored !== this.engine.text) {
        this.engine.syncFromField(restored, this.engine.cursor);
      }
      this.adapter.setCursor(this.engine.cursor);
    } finally {
      this.applying = false;
    }
    this.render();
  };

  private readonly onPointerDown = (event: PointerEvent): void => {
    if (this.disposed) return;
    const target = eventElement(event);
    if (target && (target === this.adapter.element || this.adapter.element.contains(target))) {
      this.pointerInsideAt = performance.now();
      return;
    }
    this.allowBlur = true;
    if (this.allowBlurTimer !== null) window.clearTimeout(this.allowBlurTimer);
    this.allowBlurTimer = window.setTimeout(() => {
      this.allowBlurTimer = null;
      this.allowBlur = false;
    }, 700);
  };

  private readonly onViewportChange = (): void => {
    if (this.disposed) return;
    this.render();
  };

  private setNote(text: string): void {
    this.note = text;
    this.engine.state.message = text;
    if (this.noteTimer !== null) window.clearTimeout(this.noteTimer);
    this.noteTimer = window.setTimeout(() => {
      this.noteTimer = null;
      this.note = null;
      if (this.engine.state.message === text) this.engine.state.message = '';
      if (!this.disposed) this.render();
    }, 3000);
  }

  private clearNote(): void {
    if (this.noteTimer !== null) {
      window.clearTimeout(this.noteTimer);
      this.noteTimer = null;
    }
    this.note = null;
    this.engine.state.message = '';
  }

  private render(): void {
    if (this.disposed) return;
    this.overlay.update(this.adapter, this.engine.state, this.engine.pendingLabel, this.note);
  }
}
