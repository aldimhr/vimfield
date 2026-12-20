import type { CaretRect, SurfaceAdapter, SurfaceCapabilities } from './types.js';
import { bridgeRequest } from './bridge.js';
import { deepActiveElement } from '../content/field-utils.js';

interface MonacoState {
  value: string;
  selectionStart: number;
  selectionEnd: number;
}

/**
 * Monaco adapter (Tier 3). Monaco is not contenteditable: the editor instance
 * lives in page JS, so every operation goes through the synchronous MAIN-world
 * bridge (`window.monaco.editor.getEditors()` looked up by editor DOM node).
 * Insert mode is native: Monaco's hidden textarea receives typed keys.
 */
export class MonacoAdapter implements SurfaceAdapter {
  readonly kind = 'monaco';
  readonly element: HTMLElement;
  readonly capabilities: SurfaceCapabilities = { supportsMultiline: true, richText: false };

  constructor(host: HTMLElement) {
    this.element = host;
  }

  private state(): MonacoState | null {
    return bridgeRequest<MonacoState>(this.element, 'monaco:state') ?? null;
  }

  getText(): string {
    return this.state()?.value ?? '';
  }

  getSelection(): { from: number; to: number } {
    const state = this.state();
    if (!state) return { from: 0, to: 0 };
    const from = Math.min(state.selectionStart, state.selectionEnd);
    const to = Math.max(state.selectionStart, state.selectionEnd);
    return { from, to };
  }

  getCaret(): number {
    return this.getSelection().to;
  }

  replace(from: number, to: number, text: string): boolean {
    return bridgeRequest<boolean>(this.element, 'monaco:replace', { from, to, text }) === true;
  }

  setCursor(offset: number): void {
    bridgeRequest(this.element, 'monaco:set-selection', { from: offset, to: offset });
  }

  setSelection(from: number, to: number): void {
    bridgeRequest(this.element, 'monaco:set-selection', { from, to });
  }

  beginInsert(offset: number): void {
    this.focus();
    this.setCursor(offset);
  }

  focus(): void {
    bridgeRequest(this.element, 'monaco:focus');
  }

  isFocused(): boolean {
    const active = deepActiveElement();
    return active === this.element || (active !== null && this.element.contains(active));
  }

  getFieldRect(): DOMRect {
    return this.element.getBoundingClientRect();
  }

  getCaretRect(offset: number): CaretRect | null {
    return bridgeRequest<CaretRect | null>(this.element, 'monaco:caret-rect', { offset }) ?? null;
  }
}
