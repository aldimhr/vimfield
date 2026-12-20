/** Public engine types: the contract between the pure Vim engine and surface adapters. */

export type Mode = 'normal' | 'insert' | 'visual' | 'visual-line';

export type Operator = 'd' | 'c' | 'y';

export interface KeyEvent {
  /** DOM KeyboardEvent.key value ('a', 'G', 'Escape', 'Enter', 'Backspace', 'ArrowDown', ...). */
  key: string;
  ctrlKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
}

export type EngineCommand =
  /** Replace [from, to) in the field with `text` (offsets relative to the field's current text). */
  | { type: 'replace'; from: number; to: number; text: string }
  /** Place the caret at `offset` (normal or visual mode). */
  | { type: 'setCursor'; offset: number }
  /** Select [from, to) in the field; `cursor` is the visual cursor offset. */
  | { type: 'select'; from: number; to: number; cursor: number; linewise: boolean }
  /** Move the caret to `offset` and let the browser handle typing natively from now on. */
  | { type: 'enterInsert'; offset: number }
  /** Register contents changed (yank/delete); adapters may sync the system clipboard. */
  | { type: 'yank'; text: string; linewise: boolean }
  /** `:w` / `:wq` — write the buffer out (scratch overlay writes back; page fields are already live). */
  | { type: 'write' }
  /** `:q` — stop Vim on this field until it is focused again. */
  | { type: 'leave' }
  /** `:e` — open the scratch-buffer overlay prefilled with the current field text. */
  | { type: 'scratch' }
  /** `:help` — show the keybinding help overlay. */
  | { type: 'help' }
  /** Status / error message to show (also mirrored in state.message). */
  | { type: 'status'; text: string }
  /** Invalid key or failed motion; adapters may flash or ignore. */
  | { type: 'bell' };

export interface EngineResult {
  /** False means the adapter must let the event through untouched (insert mode, unbound modifiers, browser shortcuts). */
  handled: boolean;
  commands: EngineCommand[];
}

/** Optional adapter hook for visual-line vertical motions (soft-wrapped fields). */
export interface VerticalMoveRequest {
  cursor: number;
  delta: 1 | -1;
  count: number;
  /** Opaque preferred column from the previous vertical move (adapter-defined units). */
  preferredCol: number | null;
}

export interface VerticalMoveResult {
  target: number;
  desiredCol: number | null;
  failed?: boolean;
}

export interface RegisterValue {
  text: string;
  linewise: boolean;
}

export interface CmdlineState {
  kind: ':' | '/' | '?';
  input: string;
}

export interface EngineState {
  mode: Mode;
  text: string;
  /** Normal-mode cursor offset (on a character) or visual cursor offset. */
  cursor: number;
  visualAnchor: number | null;
  cmdline: CmdlineState | null;
  message: string;
  register: RegisterValue | null;
}
