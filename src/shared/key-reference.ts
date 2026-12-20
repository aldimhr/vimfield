export interface KeyGroup {
  title: string;
  caption?: string;
  items: Array<[keys: string, description: string]>;
}

export const KEY_REFERENCE: KeyGroup[] = [
  {
    title: 'Modes & leaving a field',
    items: [
      ['Esc', 'Layered: close cmdline/search → cancel pending → leave Visual/Insert → no-op in Normal'],
      ['i / a', 'Insert before / after the cursor (count repeats typed text on Esc, e.g. 3i)'],
      ['I / A', 'Insert at first non-blank / end of line (accepts a count)'],
      ['o / O', 'Open a line below / above and enter Insert'],
      ['v / V', 'Visual (character) / Visual-Line mode'],
      ['Ctrl-[', 'Alternative Escape (Insert and Normal)'],
      [':q  :q!  :wq  :x', 'Release the field until it is focused again'],
    ],
  },
  {
    title: 'Motions',
    caption: 'Most accept a count prefix (3w, 5j, 2fa, 2n).',
    items: [
      ['h j k l', 'Left / down / up / right (grapheme-aware)'],
      ['w b e  W B E', 'Word / WORD forward, back, end of word'],
      ['ge  gE', 'End of the previous word / WORD (backward)'],
      ['0  ^  _  $', 'Start of line / first non-blank / first non-blank [count-1] lines down / end of line'],
      ['+  -', 'First non-blank of next / previous line'],
      ['g0  g^  g$', 'Line start / first non-blank / end (logical-line equivalents)'],
      ['gg  G', 'First / last line (3G = line 3)'],
      ['f{char}  F{char}  t{char}  T{char}', 'Find / till a character on the line'],
      [';  ,', 'Repeat find/till forward / backward'],
      ['{  }', 'Previous / next blank line (paragraph)'],
      ['%', 'Matching bracket ( ) [ ] { }'],
      ['g_', 'Last non-blank character of the line'],
      ['gj  gk', 'Down / up one line'],
      ['Ctrl-d  Ctrl-u  Ctrl-f  Ctrl-b', 'Half/full page down/up (Google Docs driver; page-specific elsewhere)'],
      ['/pattern  ?pattern  n  N', 'Search forward / backward, next / previous match (literal, wraps)'],
      ['*  #', 'Search word under the cursor forward / backward'],
      ['gv', 'Reselect the last visual selection'],
    ],
  },
  {
    title: 'Operators & text objects',
    caption: 'Compose operator + motion/object: dw, d$, ciw, ya", 2d3w.',
    items: [
      ['d  c  y', 'Delete / change / yank'],
      ['dd  cc  yy', 'Whole line(s)'],
      ['D  C  Y', 'To end of line / change to end of line (both accept counts) / yank line(s)'],
      ['iw aw  iW aW', 'Inner / around word or WORD'],
      ['i( a(  i{ a{  i[ a[  i< a<', 'Inner / around bracket pairs (aliases: b, B)'],
      ['i" a"  i\' a\'  i` a`', 'Inner / around quoted string on the line'],
      ['ip ap', 'Inner / around paragraph (linewise)'],
    ],
  },
  {
    title: 'Edits & undo',
    items: [
      ['x  X', 'Delete character under / before the cursor'],
      ['s  S', 'Substitute character(s) / whole line(s)'],
      ['r{char}', 'Replace character(s) with {char}'],
      ['p  P  gp  gP', 'Paste register after / before (p/P: on last char/first non-blank; gp/gP: just after)'],
      ['J  gJ', 'Join lines with / without a space (3J / 3gJ join three lines)'],
      ['~', 'Toggle case of character(s) and move right'],
      ['Ctrl-A  Ctrl-X', 'Increment / decrement a decimal number on the line (preserves leading-zero width)'],
      ['u  Ctrl-R', 'Undo / redo (per field, insert session is one step)'],
      ['.', 'Repeat the last change (insert text and counts included)'],
      ['gqq  gqip  gqap  gq{motion}', 'Reflow text to the configured width'],
    ],
  },
  {
    title: 'Visual mode',
    items: [
      ['(motions)', 'Extend the selection; text objects work too (viw, va(", vip)'],
      ['o', 'Swap selection anchor and cursor'],
      ['d  x  c  s  y', 'Delete / change / yank the selection'],
      ['r{char}', 'Replace each selected non-newline character with {char}'],
      ['~  u  U', 'Toggle case / lowercase / uppercase the selected characters'],
      ['J  gJ', 'Join the selected lines with / without a space'],
      ['p  P', 'Replace the selection with the register'],
      ['v  V', 'Toggle visual mode / switch between character and line'],
    ],
  },
  {
    title: 'Command line & scratch buffer',
    items: [
      ['Alt+Shift+E', 'Open the Vim scratch editor on any page (fallback for Sheets/Slides, Word Online, …); customizable in chrome://extensions/shortcuts'],
      [':w', 'Field scratch: write back to the field. Global scratch: copy to clipboard (paste back with Ctrl+V)'],
      [':wq  :x', 'Write/copy and close the scratch buffer'],
      [':q  :q!', 'Close the scratch buffer / release the field'],
      [':set tw=N', 'Set reflow width for gq (alias: textwidth=N)'],
      [':e', 'Open the scratch buffer prefilled with the field text'],
      [':help', 'Open this help & settings page'],
    ],
  },
  {
    title: 'Surfaces, differences & not implemented',
    items: [
      [
        'Shared engine',
        'Inputs/textareas, plain contenteditable, Tier 3 adapters, Notion pages and scratch use the shared command set above; Monaco requires window.monaco.',
      ],
      [
        'Google Docs',
        'Dedicated canvas driver supports most motions in this list plus ge/gE, bare _, and Ctrl-d/u/f/b, operators/text objects (not visual text objects), visual char/line, counts, u/Ctrl-R, `.` and insert entries; / ? use Docs Find. % gv gq and text-object counts are not available there.',
      ],
      [
        'Notion',
        'Shared engine over editable block leaves; block delete/paste/split preserve blocks, but rich-text yanks are plain text and cross-block edits touching a multiline code leaf are rough. Read-only pages/panels show the scratch hint.',
      ],
      [
        'Not implemented in v1',
        'Visual block Ctrl-V, H M L, zz/zt/zb, Ctrl-e/y, sentence motions ( ), marks/jumps, macros q/@, named/numbered/system registers, regex search/offsets, Ex ranges/:s///, replace mode R, indent >/<, operators g~/gu/gU, counts on % or text objects.',
      ],
    ],
  },
];
