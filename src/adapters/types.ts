import type { VerticalMoveRequest, VerticalMoveResult } from '../engine/types.js';

export interface CaretRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface SurfaceCapabilities {
  supportsMultiline: boolean;
  richText: boolean;
  /** Frameworks that may re-apply their own DOM selection after ours. */
  selectionDrift?: boolean;
}

/**
 * Contract between the content-script session/engine and an editing surface.
 * Tier 1 (input/textarea) in Phase 2; richer adapters add capabilities later.
 */
export interface SurfaceAdapter {
  readonly element: HTMLElement;
  /** Stable adapter identifier for diagnostics. */
  readonly kind: string;
  readonly capabilities: SurfaceCapabilities;
  getText(): string;
  /** Current caret/selection end offset. */
  getCaret(): number;
  getSelection(): { from: number; to: number };
  /** Replace [from, to) with `text`, using native editing primitives where possible. */
  replace(from: number, to: number, text: string): boolean;
  setCursor(offset: number): void;
  setSelection(from: number, to: number): void;
  /** Optional hooks around a native Insert-mode session (e.g. whitespace guards). */
  beginInsert?(offset: number): void;
  endInsert?(): void;
  /** Async adapters (framework editors): true while queued DOM edits are flushing. */
  isBusy?(): boolean;
  /** Async adapters: register a callback fired when the queue drains. */
  setOnSettled?(callback: () => void): void;
  /** Visual-line vertical motions for soft-wrapped fields (j/k, gj/gk). */
  verticalMove?(request: VerticalMoveRequest): VerticalMoveResult | null;
  focus(): void;
  isFocused(): boolean;
  getFieldRect(): DOMRect;
  getCaretRect(offset: number): CaretRect | null;
  /** Release adapter-owned listeners/resources when the session ends. */
  dispose?(): void;
}
