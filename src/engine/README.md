# `src/engine` — pure Vim engine

Zero DOM, zero `chrome.*`, zero dependencies. It turns normalized key events into
commands for a surface adapter (see SPEC.md §9, ADR-0002/0003).

```
types.ts         KeyEvent, EngineCommand, EngineResult, EngineState
graphemes.ts     Intl.Segmenter helpers (next/prev/at, count, starts)
text.ts          line helpers, cursor normalization, word classes, diffReplace, splitInsertion
search.ts        literal search with wrap-around, whole-word boundary, wordUnderCursor
motions.ts       h j k l w b e W B E ge gE 0 ^ _ $ + - g0/g^/g$ gg G
                 f F t T ; , { } % n N g j/k/_ (counts on search repeats)
textobjects.ts   iw aw iW aW i( a( ... i" a" i' a' i` a` ip ap
vim-engine.ts    VimEngine: key FSM, operators, visual, edit commands, undo, dot, cmdline
vim-parity.test.ts differential harness vs installed vim/nvim (skipped otherwise)
index.ts         public exports
```

## Adapter contract

```ts
const engine = new VimEngine({ text: field.value, cursor: field.selectionStart ?? 0 });
```

In **Normal / Visual** modes:

```ts
const result = engine.handleKey({
  key: event.key,
  ctrlKey: event.ctrlKey,
  altKey: event.altKey,
  metaKey: event.metaKey,
  shiftKey: event.shiftKey,
});
if (!result.handled) return;            // let the browser/site handle it
event.preventDefault();
event.stopImmediatePropagation();
applyCommands(result.commands);
```

In **Insert** mode the engine returns `{ handled: false }` for everything except
Escape. Adapters let typing stay native and, on Escape, call
`engine.finishInsert(field.value, caretOffset)` (with the real field text and
caret) and apply the returned commands. The engine places the normal-mode cursor
on the character before the caret and groups the whole insert session as one undo
step / one dot-repeat change.

When the field changes outside the engine (mouse click, site rerender, drop),
call `engine.syncFromField(field.value, caretOffset)`.

Adapters may also implement optional `beginInsert(offset)` / `endInsert()` hooks;
the contenteditable adapter uses them to preserve whitespace while typing.
`Session` (`src/content/session.ts`) layers composition guard, focus-steal guard
and the scratch write-back flow on top of this contract.

### Visual-line vertical motions

`new VimEngine({ ..., verticalMove })` accepts an optional sync hook
`(request: { cursor, delta: 1 | -1, count, preferredCol }) => { target,
desiredCol, failed? } | null`. When present, `j`/`k` (and `gj`/`gk`) ask it
first; `null` falls back to the engine's logical-line motion. Results are
treated as linewise motions with preferred-column retention, which lets
adapters move across soft-wrapped visual rows while `dj`/`dk` still operate on
logical lines. The engine stays DOM-free; adapters measure row geometry.

### Commands

Apply commands **in order**; offsets refer to the field's text *at that moment*.

| Command | Adapter action |
|---|---|
| `replace {from,to,text}` | Replace `[from,to)` in the field. T1: select the range then `execCommand('insertText', text)` (works for textarea/input and fires `input:insertText`), or the native prototype setter + `input` event for React-controlled fields. |
| `setCursor {offset}` | Put the caret at `offset` (`setSelectionRange(offset, offset)`). |
| `select {from,to,cursor,linewise}` | Select `[from,to)` for DOM selection; draw the block cursor at `cursor`. |
| `enterInsert {offset}` | Move the caret to `offset`; stop calling `preventDefault` so typing is native from here. Mode is already `insert`. |
| `yank {text,linewise}` | Optional OS-clipboard sync. |
| `write` | `:w` / `:wq` / `:x`. Page fields are already live (no-op); the scratch overlay writes its textarea back to the source field. |
| `leave` / `scratch` / `help` | `:q*` releases the field until refocus; `:e` opens the scratch overlay; `:help` shows help. |
| `status {text}` | Show `text` (also in `engine.state.message`). |
| `bell` | Invalid key/failed motion; flash or ignore. |

`engine.state` (`mode`, `cursor`, `visualAnchor`, `cmdline`, `message`,
`register`) and `engine.pendingLabel` drive the overlay.

## Supported commands

- **Modes:** Normal, Insert, Visual (char), Visual-Line.
- **Motions:** `h j k l`, `w b e W B E`, `ge gE`, `0 ^ _ $`, `+ -`, `g0 g^ g$`,
  `gg G`, `f F t T ; ,`, `{ }`, `%`, `g_`, `gj gk`, `/ ? n N`, `* #`,
  arrows/Home/End, counts (including search repeats).
- **Operators:** `d c y` + motion/text object, doubled `dd cc yy`, counts (`2d3w`);
  `[count]D` / `[count]C`; linewise delete places the cursor on first non-blank.
- **Text objects:** `iw aw iW aW`, `i( a( i{ a{ i[ a[ i< a<` (aliases `b B`),
  `i" a" i' a' i\` a\``, `ip ap`.
- **Edits:** `x X s S r D C Y p P gp gP J gJ ~ u Ctrl-R . Ctrl-A Ctrl-X`,
  `i a I A o O` (insert-entry counts repeat typed text on Esc; dot count replaces
  the recorded change count). `Ctrl-A/X` handle decimal numbers and preserve
  leading-zero width.
- **Reflow:** `gqq`, `gq{motion}` (`gqj`, `gqG`, …), `gqip`, `gqap`. Wraps
  words to the configured `textWidth` (constructor option, default 80; changed
  per field with `:set tw=N` / `:set textwidth=N`). Blank lines separate
  paragraphs; the first line's indentation is preserved; undoable and
  dot-repeatable.
- **Visual:** motions, text objects, `o`, `d x y c s p P`, `r{char}`, `~`, `u`,
  `U`, `J`, `gJ`, `v V` toggling, `gv`.
- **Search:** `/ ?` with `n N`, `* #` on the word under the cursor (literal,
  case-sensitive, wraps; counts repeat matches).
- **Command line:** `:q` / `:q!` → `leave`; `:w` → `write` + `status "written"`;
  `:wq` / `:x` / `:xit` → `write` + `leave`; `:e` → `scratch`; `:help` → `help`;
  `:set tw=N` → `status "textwidth=N"`; unknown → `E492` / `E518`.
- **Escape:** layered (`cmdline` → pending → visual/insert → no-op); `Ctrl-[` works.

## Documented deviations / non-goals

See `VIM_PARITY.md` for the live comparison against real Vim/Neovim. Known
non-goals/gaps:

- Not implemented yet: `H M L`, shared `Ctrl-D/U`, `zz/zt/zb`, `Ctrl-e/y`,
  sentence motions, `gn`, visual block, custom keymaps, marks/macros/named
  registers, indent/case operators, replace mode, regex search, ex `:s` ranges.
- `gq` only understands `tw`/`textwidth` via `:set`; it collapses whitespace
  between words, keeps blank lines as paragraph breaks and copies the first
  line's indentation to every wrapped line.
- `Y` is linewise (`yy`), matching Vim's default mapping.
- `cw` / `cW` on a non-blank act like `ce` / `cE`; `dw`/`yw` stop at the line end
  and never join lines; at the final word they reach end of line like Vim.
- Word classes: Unicode letters/numbers/`_` are word chars, punctuation runs are
  separate words, `W`-family is whitespace-delimited. CJK runs count as one word.
- Search is literal, case-sensitive, wraps around, and excludes the cursor
  position; no regex/magic. Search counts repeat matches.
- `Ctrl-A/X` handle decimal numbers only (including leading-zero width
  padding); hex/binary prefixes are not implemented.
- Visual `$` lands on the last character (newline is not selectable; use `V` for
  lines). Visual selections are inclusive of the cursor character.
- Paragraphs are runs of non-blank lines separated by whitespace-only lines.
- Quote objects are line-local; when the cursor is before a quoted string on the
  line the next pair is used. Bracket objects require the cursor to be inside or
  on the bracket. Text-object counts are currently ignored.
- `p`/`P`: charwise leaves the cursor on the last inserted character; linewise
  leaves it on the first non-blank of the first pasted line; counts repeat the
  register text. `gp`/`gP` leave it after the inserted text.
- `J`/`gJ` insert/omit one space unless the current line is empty (or ends in
  whitespace) or the next line starts with `)`, `]` or `}`.
- `[count]i/a/I/A` repeat typed text on Escape; `o`/`O` with a count open that
  many lines.
- Undo keeps up to 500 snapshots (text + cursor). An insert session is one step;
  an unchanged insert session creates none.
- `.` repeats non-visual changes (edits, operators, text objects, finds, typed
  insert sessions). A count before `.` replaces the recorded leading count; visual
  changes are not repeatable yet.
- `:w` only reports `written` (fields are written on every edit); there is no
  separate saved copy.
