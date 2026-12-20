import type { CaretRect, SurfaceAdapter, SurfaceCapabilities } from './types.js';
import {
  buildContentMap,
  caretRectFromContent,
  pointToOffset,
  rangeFor,
} from './contenteditable-map.js';
import { deepActiveElement, isElementFocused } from '../content/field-utils.js';
import { bridgeRequest } from './bridge.js';

type Task =
  | { kind: 'delete'; from: number; to: number; expectedAfter: string }
  | { kind: 'insert-text'; at: number; text: string; expectedAfter: string }
  | { kind: 'newline'; at: number; expectedAfter: string }
  | { kind: 'cursor'; from: number; to: number };

function clampOffset(value: number, max: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(Math.trunc(value), max));
}

export function nextFrame(): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      resolve();
    };
    requestAnimationFrame(finish);
    setTimeout(finish, 40);
  });
}

/**
 * Base for framework contenteditable adapters whose DOM/model updates happen
 * asynchronously (Slate, Lexical). The engine stays authoritative: `replace`
 * updates a logical text shadow and queues primitive DOM operations that are
 * flushed in order, one editor tick at a time. Session waits for `onSettled`
 * and buffers native keystrokes while `isBusy()`.
 */
export abstract class AsyncContentEditableAdapter implements SurfaceAdapter {
  readonly kind: string;
  readonly element: HTMLElement;
  readonly capabilities: SurfaceCapabilities;

  protected logicalText: string;
  private busy = false;
  private queue: Task[] = [];
  private onSettledCallback: (() => void) | null = null;

  constructor(root: HTMLElement, capabilities: SurfaceCapabilities, kind: string) {
    this.element = root;
    this.capabilities = capabilities;
    this.kind = kind;
    this.logicalText = buildContentMap(root).text;
  }

  protected abstract performDelete(from: number, to: number): Promise<void>;
  protected abstract performInsertText(at: number, text: string): Promise<void>;
  protected abstract performNewline(at: number): Promise<void>;
  /** One wait step used while polling for the editor's DOM to catch up. */
  protected abstract settleTick(): Promise<void>;

  /** Extra wait after an edit so the editor's own state can reconcile. */
  protected afterEdit(_expectedText: string): Promise<void> {
    return Promise.resolve();
  }

  /** Whether newlines in inserted text must be split into break operations. */
  protected splitNewlineInserts(): boolean {
    return true;
  }

  /**
   * Some editors (ProseMirror) reconcile their internal selection with the DOM
   * asynchronously. When true, selection commands go through the same queue as
   * edits so a fast follow-up edit can never race the editor's selection sync.
   */
  protected selectionNeedsSettle(): boolean {
    return false;
  }

  /**
   * Decompose a deletion into safe primitive steps executed in order. The
   * default is one step; ProseMirror splits multi-paragraph deletions because
   * deleting a range that starts in one block and ends in another makes its
   * DOMObserver merge paragraphs incorrectly.
   */
  protected deleteSteps(
    baseText: string,
    from: number,
    to: number,
  ): Array<{ from: number; to: number; expectedAfter: string }> {
    return [{ from, to, expectedAfter: baseText.slice(0, from) + baseText.slice(to) }];
  }

  private async waitForText(expected: string, maxTicks = 12): Promise<void> {
    for (let tick = 0; tick < maxTicks; tick += 1) {
      let current = '';
      try {
        current = buildContentMap(this.element).text;
      } catch {
        current = '';
      }
      if (current === expected) return;
      await this.settleTick();
    }
  }

  /** Dispatch a cancelable beforeinput in the page realm (MAIN world bridge). */
  protected dispatchBeforeInput(inputType: string, data?: string): boolean {
    const params: Record<string, unknown> = { inputType };
    if (data !== undefined) params.data = data;
    const bridged = bridgeRequest<{ canceled: boolean }>(this.element, 'dom:beforeinput', params);
    if (bridged) return bridged.canceled;
    // Fallback when the MAIN-world helper is unavailable.
    try {
      const event = new InputEvent('beforeinput', {
        inputType,
        data: data ?? null,
        bubbles: true,
        cancelable: true,
        composed: true,
      });
      return !this.element.dispatchEvent(event);
    } catch {
      return false;
    }
  }

  protected buildDomRange(from: number, to: number): Range | null {
    const map = buildContentMap(this.element);
    const max = map.text.length;
    const start = clampOffset(from, max);
    const end = Math.max(start, clampOffset(to, max));
    try {
      return rangeFor(map, start, end);
    } catch {
      return null;
    }
  }

  protected applyDomSelection(from: number, to: number): void {
    const range = this.buildDomRange(from, to);
    const native = window.getSelection();
    if (!native || !range) return;
    native.removeAllRanges();
    native.addRange(range);
  }

  isBusy(): boolean {
    return this.busy;
  }

  setOnSettled(callback: () => void): void {
    this.onSettledCallback = callback;
  }

  getText(): string {
    if (this.busy) return this.logicalText;
    const text = buildContentMap(this.element).text;
    this.logicalText = text;
    return text;
  }

  getSelection(): { from: number; to: number } {
    const native = window.getSelection();
    const range = native && native.rangeCount > 0 ? native.getRangeAt(0) : null;
    if (!range) return { from: 0, to: 0 };
    const map = buildContentMap(this.element);
    const start = pointToOffset(map, range.startContainer, range.startOffset);
    const end = pointToOffset(map, range.endContainer, range.endOffset);
    return start <= end ? { from: start, to: end } : { from: end, to: start };
  }

  getCaret(): number {
    return this.getSelection().to;
  }

  replace(from: number, to: number, text: string): boolean {
    const base = this.getText();
    const start = clampOffset(from, base.length);
    const end = Math.max(start, clampOffset(to, base.length));
    const expected = base.slice(0, start) + text + base.slice(end);
    if (expected === base) return true;

    const tasks: Task[] = [];
    let cursor = start;
    let working = base;
    if (end > start) {
      for (const step of this.deleteSteps(base, start, end)) {
        tasks.push({
          kind: 'delete',
          from: step.from,
          to: step.to,
          expectedAfter: step.expectedAfter,
        });
      }
      working = base.slice(0, start) + base.slice(end);
    }
    if (!this.splitNewlineInserts()) {
      if (text.length > 0) {
        working = working.slice(0, cursor) + text + working.slice(cursor);
        tasks.push({ kind: 'insert-text', at: cursor, text, expectedAfter: working });
        cursor += text.length;
      }
    } else {
      const segments = text.split('\n');
      for (let i = 0; i < segments.length; i += 1) {
        const segment = segments[i]!;
        if (segment.length > 0) {
          working = working.slice(0, cursor) + segment + working.slice(cursor);
          tasks.push({ kind: 'insert-text', at: cursor, text: segment, expectedAfter: working });
          cursor += segment.length;
        }
        if (i < segments.length - 1) {
          working = working.slice(0, cursor) + '\n' + working.slice(cursor);
          tasks.push({ kind: 'newline', at: cursor, expectedAfter: working });
          cursor += 1;
        }
      }
    }
    this.logicalText = expected;
    if (tasks.length > 0) {
      this.queue.push(...tasks);
      this.kick();
    }
    return true;
  }

  private enqueueSelection(from: number, to: number): void {
    if (this.busy || this.selectionNeedsSettle()) {
      const last = this.queue[this.queue.length - 1];
      if (last && last.kind === 'cursor') {
        // Rapid motion keys: keep only the latest queued cursor.
        last.from = from;
        last.to = to;
      } else {
        this.queue.push({ kind: 'cursor', from, to });
      }
      this.kick();
      return;
    }
    const map = buildContentMap(this.element);
    const max = map.text.length;
    this.applyDomSelection(clampOffset(from, max), clampOffset(to, max));
  }

  setCursor(offset: number): void {
    this.enqueueSelection(offset, offset);
  }

  setSelection(from: number, to: number): void {
    this.enqueueSelection(from, to);
  }

  beginInsert(offset: number): void {
    this.setCursor(offset);
  }

  endInsert(): void {
    // no-op
  }

  focus(): void {
    if (!this.isFocused()) this.element.focus({ preventScroll: true });
  }

  isFocused(): boolean {
    if (isElementFocused(this.element)) return true;
    const active = deepActiveElement();
    return active !== null && this.element.contains(active);
  }

  getFieldRect(): DOMRect {
    return this.element.getBoundingClientRect();
  }

  getCaretRect(offset: number): CaretRect | null {
    if (this.busy || !this.element.isConnected) return null;
    const map = buildContentMap(this.element);
    return caretRectFromContent(this.element, map, clampOffset(offset, map.text.length));
  }

  private kick(): void {
    if (this.busy) return;
    this.busy = true;
    void this.flush();
  }

  private async flush(): Promise<void> {
    try {
      while (this.queue.length > 0) {
        const task = this.queue.shift()!;
        switch (task.kind) {
          case 'cursor': {
            this.applyDomSelection(task.from, task.to);
            // Give the framework a tick to finish its render/selection effects.
            await this.settleTick();
            if (!this.selectionNeedsSettle()) {
              // Slate / Lexical: always re-assert so native Insert typing lands here.
              this.applyDomSelection(task.from, task.to);
              break;
            }
            // ProseMirror: only re-assert when the editor actually moved the
            // selection; a redundant DOM selection write would race its next
            // edit reconciliation (fast `gg`+`dw` used to merge paragraphs).
            const current = this.getSelection();
            if (current.from !== task.from || current.to !== task.to) {
              this.applyDomSelection(task.from, task.to);
              await this.settleTick();
            }
            break;
          }
          case 'delete':
            await this.performDelete(task.from, task.to);
            await this.waitForText(task.expectedAfter);
            await this.afterEdit(task.expectedAfter);
            break;
          case 'insert-text':
            await this.performInsertText(task.at, task.text);
            await this.waitForText(task.expectedAfter);
            await this.afterEdit(task.expectedAfter);
            break;
          case 'newline':
            await this.performNewline(task.at);
            await this.waitForText(task.expectedAfter);
            await this.afterEdit(task.expectedAfter);
            break;
        }
      }
      const domText = buildContentMap(this.element).text;
      if (domText !== this.logicalText) {
        // Fail-safe: if the editor rejected an edit, adopt what it really has.
        this.logicalText = domText;
      }
    } catch {
      try {
        this.logicalText = buildContentMap(this.element).text;
      } catch {
        // ignore
      }
    } finally {
      this.busy = false;
      if (this.queue.length > 0) {
        this.kick();
      } else {
        const callback = this.onSettledCallback;
        if (callback) {
          try {
            callback();
          } catch {
            // ignore callback failures
          }
        }
      }
    }
  }
}
