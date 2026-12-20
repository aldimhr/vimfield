import type { CaretRect, SurfaceAdapter, SurfaceCapabilities } from './types.js';
import {
  buildContentMap,
  caretRectFromContent,
  pointToOffset,
  rangeFor,
  setPlainContent,
} from './contenteditable-map.js';
import {
  computeContentVisualRows,
  moveAcrossVisualRows,
  type VisualRow,
} from './visual-lines.js';
import { deepActiveElement, isElementFocused } from '../content/field-utils.js';
import type { VerticalMoveRequest, VerticalMoveResult } from '../engine/types.js';

function clampOffset(value: number, max: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(Math.trunc(value), max));
}

/**
 * Plain contenteditable adapter (Tier 2): text model via contenteditable-map,
 * edits via native DOM selection + execCommand so the browser keeps its own
 * undo stack and fires the normal input events.
 */
export class ContentEditableAdapter implements SurfaceAdapter {
  readonly kind = 'contenteditable';
  readonly element: HTMLElement;
  readonly capabilities: SurfaceCapabilities;
  private whitespaceGuardActive = false;
  private savedWhiteSpace = '';
  private visualRowsCache: { text: string; width: number; rows: VisualRow[] | null } | null = null;

  constructor(root: HTMLElement) {
    this.element = root;
    this.capabilities = {
      supportsMultiline: true,
      richText: (root.getAttribute('contenteditable') ?? '').toLowerCase() !== 'plaintext-only',
      selectionDrift: true,
    };
  }

  private get root(): HTMLElement {
    return this.element;
  }

  getText(): string {
    return buildContentMap(this.root).text;
  }

  /**
   * Move up/down by soft-wrapped visual rows using DOM Range geometry.
   * Returns null for oversized text so the engine falls back to logical lines.
   */
  verticalMove(request: VerticalMoveRequest): VerticalMoveResult | null {
    const root = this.root;
    const text = this.getText();
    const width = root.clientWidth;
    if (
      !this.visualRowsCache ||
      this.visualRowsCache.text !== text ||
      this.visualRowsCache.width !== width
    ) {
      this.visualRowsCache = { text, width, rows: computeContentVisualRows(root) };
    }
    const rows = this.visualRowsCache.rows;
    if (!rows) return null;
    return moveAcrossVisualRows(text, rows, request);
  }

  getSelection(): { from: number; to: number } {
    const native = window.getSelection();
    const range = native && native.rangeCount > 0 ? native.getRangeAt(0) : null;
    if (!range) return { from: 0, to: 0 };
    if (!this.contains(range.startContainer) || !this.contains(range.endContainer)) {
      return { from: 0, to: 0 };
    }
    const map = buildContentMap(this.root);
    const start = pointToOffset(map, range.startContainer, range.startOffset);
    const end = pointToOffset(map, range.endContainer, range.endOffset);
    return start <= end ? { from: start, to: end } : { from: end, to: start };
  }

  getCaret(): number {
    const native = window.getSelection();
    if (!native || native.rangeCount === 0) return 0;
    const range = native.getRangeAt(0);
    if (!this.contains(range.startContainer)) return 0;
    const map = buildContentMap(this.root);
    return pointToOffset(map, range.endContainer, range.endOffset);
  }

  private contains(node: Node): boolean {
    return node === this.root || this.root.contains(node);
  }

  replace(from: number, to: number, text: string): boolean {
    const root = this.root;
    if (!this.isFocused()) root.focus({ preventScroll: true });

    const map = buildContentMap(root);
    const oldText = map.text;
    const start = clampOffset(from, oldText.length);
    const end = Math.max(start, clampOffset(to, oldText.length));
    const expected = oldText.slice(0, start) + text + oldText.slice(end);
    if (expected === oldText) return true;

    const range = rangeFor(map, start, end);
    const native = window.getSelection();
    if (!native) return false;
    native.removeAllRanges();
    native.addRange(range);

    let ok = false;
    try {
      if (text.length === 0) {
        ok = range.collapsed ? true : document.execCommand('delete', false);
      } else {
        ok = document.execCommand('insertText', false, text);
      }
    } catch {
      ok = false;
    }

    if (ok && buildContentMap(root).text === expected) return true;

    // Last-resort fallback for plain content: rebuild simple block structure.
    setPlainContent(root, expected);
    return buildContentMap(root).text === expected;
  }

  private selectOffsets(from: number, to: number): void {
    const root = this.root;
    const map = buildContentMap(root);
    const max = map.text.length;
    const start = clampOffset(from, max);
    const end = Math.max(start, clampOffset(to, max));
    const range = rangeFor(map, start, end);
    const native = window.getSelection();
    if (!native) return;
    native.removeAllRanges();
    native.addRange(range);
  }

  setCursor(offset: number): void {
    this.selectOffsets(offset, offset);
  }

  setSelection(from: number, to: number): void {
    this.selectOffsets(from, to);
  }

  /**
   * With `white-space: normal`, Chrome collapses/drops leading spaces when
   * typing at the start of a block (e.g. `cw` on the first word leaves a
   * leading space that disappears on the next key). Preserve whitespace while
   * Insert mode is active, then restore the page's style on exit.
   */
  beginInsert(offset: number): void {
    if (!this.whitespaceGuardActive) {
      const computed = getComputedStyle(this.root).whiteSpace;
      if (computed !== 'pre-wrap' && computed !== 'break-spaces') {
        this.savedWhiteSpace = this.root.style.getPropertyValue('white-space');
        this.root.style.setProperty('white-space', 'pre-wrap');
        this.whitespaceGuardActive = true;
      }
    }
    this.setCursor(offset);
  }

  endInsert(): void {
    if (!this.whitespaceGuardActive) return;
    this.whitespaceGuardActive = false;
    if (this.savedWhiteSpace) {
      this.root.style.setProperty('white-space', this.savedWhiteSpace);
    } else {
      this.root.style.removeProperty('white-space');
    }
    this.savedWhiteSpace = '';
  }

  focus(): void {
    if (!this.isFocused()) this.root.focus({ preventScroll: true });
  }

  isFocused(): boolean {
    if (isElementFocused(this.root)) return true;
    const active = deepActiveElement();
    return active !== null && this.root.contains(active);
  }

  getFieldRect(): DOMRect {
    return this.root.getBoundingClientRect();
  }

  getCaretRect(offset: number): CaretRect | null {
    const root = this.root;
    if (!root.isConnected) return null;
    const map = buildContentMap(root);
    return caretRectFromContent(root, map, clampOffset(offset, map.text.length));
  }
}
