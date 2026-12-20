import type { CaretRect, SurfaceAdapter, SurfaceCapabilities } from './types.js';
import {
  computeVisualRows,
  moveAcrossVisualRows,
  type VisualRow,
} from './visual-lines.js';
import { measureCaret } from '../content/caret-locator.js';
import { isElementFocused } from '../content/field-utils.js';
import type { VerticalMoveRequest, VerticalMoveResult } from '../engine/types.js';
import {
  REACT_SET_VALUE_EVENT,
  type ReactSetValueDetail,
} from '../shared/dom-events.js';

function clampOffset(value: number, max: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(Math.trunc(value), max));
}

export class InputTextareaAdapter implements SurfaceAdapter {
  readonly kind = 'input-textarea';
  readonly element: HTMLInputElement | HTMLTextAreaElement;
  readonly capabilities: SurfaceCapabilities;
  private visualRowsCache: { text: string; width: number; rows: VisualRow[] | null } | null = null;

  constructor(element: HTMLInputElement | HTMLTextAreaElement) {
    this.element = element;
    this.capabilities = {
      supportsMultiline: element instanceof HTMLTextAreaElement,
      richText: false,
    };
  }

  /**
   * Move up/down by soft-wrapped visual rows in a textarea (mirror measured).
   * `preferredCol` is an x position in mirror content coordinates. Returns
   * null for single-line inputs or oversized text so the engine falls back to
   * logical lines.
   */
  verticalMove(request: VerticalMoveRequest): VerticalMoveResult | null {
    const el = this.element;
    if (!(el instanceof HTMLTextAreaElement)) return null;
    const text = el.value;
    const rows = this.getVisualRows(el, text);
    if (!rows) return null;
    return moveAcrossVisualRows(text, rows, request);
  }

  private getVisualRows(el: HTMLTextAreaElement, text: string): VisualRow[] | null {
    const width = el.clientWidth;
    if (
      this.visualRowsCache &&
      this.visualRowsCache.text === text &&
      this.visualRowsCache.width === width
    ) {
      return this.visualRowsCache.rows;
    }
    const rows = computeVisualRows(el, text);
    this.visualRowsCache = { text, width, rows };
    return rows;
  }

  getText(): string {
    return this.element.value;
  }

  getSelection(): { from: number; to: number } {
    const el = this.element;
    let start = el.selectionStart ?? 0;
    let end = el.selectionEnd ?? start;
    if (end < start) [start, end] = [end, start];
    return { from: start, to: end };
  }

  getCaret(): number {
    return this.getSelection().to;
  }

  replace(from: number, to: number, text: string): boolean {
    const el = this.element;
    const oldValue = el.value;
    const max = oldValue.length;
    const start = clampOffset(from, max);
    const end = Math.max(start, clampOffset(to, max));
    const expected = oldValue.slice(0, start) + text + oldValue.slice(end);

    // 1. React-controlled inputs: let the MAIN-world helper call the un-patched
    //    prototype setter and dispatch the event React's tracker listens to.
    if (this.tryMainWorldReplace(start, end, text)) {
      return true;
    }

    // 2. Native editing command: keeps the browser undo stack and fires input.
    //    Only when the field is focused (execCommand targets the focused control;
    //    an unfocused field falls through to the value-setter path below).
    if (isElementFocused(el)) {
      try {
        el.setSelectionRange(start, end);
        const ok =
          text.length > 0
            ? document.execCommand('insertText', false, text)
            : document.execCommand('delete', false);
        if (ok && el.value === expected) return true;
      } catch {
        // fall through to direct value write
      }
    }

    // 3. Fallback for fields where execCommand refuses to edit.
    try {
      const proto =
        el instanceof HTMLTextAreaElement
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) {
        setter.call(el, expected);
        el.dispatchEvent(
          new InputEvent('input', {
            bubbles: true,
            inputType: text.length > 0 ? 'insertText' : 'deleteContentBackward',
            data: text.length > 0 ? text : null,
          }),
        );
        return true;
      }
    } catch {
      // give up below
    }
    return false;
  }

  private tryMainWorldReplace(from: number, to: number, text: string): boolean {
    const detail: ReactSetValueDetail = { from, to, text };
    const event = new CustomEvent<ReactSetValueDetail>(REACT_SET_VALUE_EVENT, {
      bubbles: true,
      cancelable: true,
      composed: true,
      detail,
    });
    const notPrevented = this.element.dispatchEvent(event);
    return !notPrevented;
  }

  setCursor(offset: number): void {
    const el = this.element;
    const position = clampOffset(offset, el.value.length);
    try {
      el.setSelectionRange(position, position);
      if (isElementFocused(el)) this.scrollCursorIntoView(position);
    } catch {
      // ignore exotic inputs
    }
  }

  /** Scroll the field so the block cursor stays visible (long textareas/inputs). */
  private scrollCursorIntoView(position: number): void {
    const el = this.element;
    const rect = measureCaret(el, el.value, position);
    if (!rect) return;
    const fieldRect = el.getBoundingClientRect();
    const computed = getComputedStyle(el);
    const borderTop = Number.parseFloat(computed.borderTopWidth) || 0;
    const borderBottom = Number.parseFloat(computed.borderBottomWidth) || 0;
    const borderLeft = Number.parseFloat(computed.borderLeftWidth) || 0;
    const borderRight = Number.parseFloat(computed.borderRightWidth) || 0;
    const top = fieldRect.top + borderTop;
    const bottom = fieldRect.bottom - borderBottom;
    const left = fieldRect.left + borderLeft;
    const right = fieldRect.right - borderRight;

    if (rect.top < top) {
      el.scrollTop = Math.max(0, el.scrollTop - (top - rect.top) - 2);
    } else if (rect.top + rect.height > bottom) {
      el.scrollTop += rect.top + rect.height - bottom + 2;
    }
    if (rect.left < left) {
      el.scrollLeft = Math.max(0, el.scrollLeft - (left - rect.left) - 2);
    } else if (rect.left + rect.width > right) {
      el.scrollLeft += rect.left + rect.width - right + 2;
    }
  }

  setSelection(from: number, to: number): void {
    const el = this.element;
    const max = el.value.length;
    const start = clampOffset(from, max);
    const end = Math.max(start, clampOffset(to, max));
    try {
      el.setSelectionRange(start, end);
    } catch {
      // ignore exotic inputs
    }
  }

  focus(): void {
    if (!this.isFocused()) this.element.focus({ preventScroll: true });
  }

  isFocused(): boolean {
    return isElementFocused(this.element);
  }

  getFieldRect(): DOMRect {
    return this.element.getBoundingClientRect();
  }

  getCaretRect(offset: number): CaretRect | null {
    const el = this.element;
    if (!el.isConnected) return null;
    return measureCaret(el, el.value, clampOffset(offset, el.value.length));
  }
}
