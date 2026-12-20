export { VimEngine, type VimEngineOptions } from './vim-engine.js';
export type {
  CmdlineState,
  EngineCommand,
  EngineResult,
  EngineState,
  KeyEvent,
  Mode,
  Operator,
  RegisterValue,
} from './types.js';
export { findSearch, wordUnderCursor, type SearchState } from './search.js';
export {
  countGraphemes,
  graphemeAt,
  graphemeStarts,
  nextGrapheme,
  prevGrapheme,
} from './graphemes.js';
export {
  diffReplace,
  lineCount,
  lineEndAt,
  lineIndexAt,
  lineRange,
  lineStartAt,
  normalizeNormal,
  splitInsertion,
} from './text.js';
