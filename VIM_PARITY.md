# Vim / Neovim keybinding parity audit

Last updated: 2026-12-20

This report compares `src/engine` (the shared modal engine used by inputs,
textareas, contenteditable, Tier 3 adapters, Notion and the scratch editor)
with real **Vim 9.2** and **Neovim 0.13**.

## Differential harness

`src/engine/vim-parity.test.ts` (also runnable with `pnpm vim:parity`) feeds
the same 120 key sequences to:

- our `VimEngine` in a small virtual-field harness (native Insert typing,
  commands applied in order), and
- installed `/usr/bin/vim` and `/usr/bin/nvim` through headless Ex `normal!`
  (in-memory buffer, `set startofline`, `set nrformats=bin,hex`).

Each case compares final buffer text and cursor offset. The suite is skipped
automatically when neither editor binary is available, so CI without Vim or
Neovim still runs the ordinary unit tests. Current result (Vim 9.2 and Neovim
0.13): **all 120 cases match both editors**.

The corpus covers horizontal/vertical/word/document/find/paragraph/bracket
motions, operators + motions/text objects, simple edits, paste/join, counts,
undo/redo, dot repeat, visual character/line transforms, insert entries,
literal search (`/ ? n N * #`), and the parity fixes listed below.

## Fixed/added in this pass

| Area | Keys | Notes |
|---|---|---|
| Linewise delete cursor | `dd dG dgg d_ d+ d-` | Cursor lands on first non-blank of the resulting line (matches Vim `startofline` on; Neovim default configured on). |
| `D` / `C` counts | `[count]D`, `[count]C` | Delete/change through end of line `count - 1` lines below. |
| Word-end backward | `ge gE`, `[count]ge/gE` | Shared engine now matches the Docs-only implementation. |
| Line motions | `_`, `[count]_`, `+`, `[count]+`, `-`, `[count]-` | `_` and `+/-` are linewise first-non-blank motions. |
| Logical-line aliases | `g0 g^ g$` | Start / first non-blank / end of logical line. |
| Search counts | `[count]n`, `[count]N`, `[count]*`, `[count]#` | Repeats the search direction count times. |
| Last-word operators | `yw`, `dw`, `w` at final word | Motion now reaches line end (so `yw`/`dw` on the last word match Vim). |
| Join without space | `gJ`, `[count]gJ` | Normal and visual mode. |
| Paste with cursor after | `gp gP` | Normal mode; `[count]` supported. |
| Number increment | `Ctrl-A`, `Ctrl-X`, counts | Decimal numbers; preserves leading-zero width (e.g. `007` → `008`). Hex/binary prefixes are not implemented. |
| Insert-entry counts | `[count]i/a/I/A` + typed text + `Esc` | Typed text repeats on exit; dot count replaces the recorded count (`3i!<Esc>2.` matches Vim). |
| Visual transforms | `r{char}`, `~`, `u`, `U` | Replaces/cases selected graphemes, leaves newlines intact, returns to Normal. |
| Visual join | `J`, `gJ` | Joins selected lines (including single visual-line selection) with/without a space. |
| Safety fix | Visual `Ctrl-R` | No longer falls through to browser defaults; Ctrl-A/Ctrl-X are claimed in Normal mode instead of browser select-all. |

## Intentional browser/extension deviations

- Insert mode is native web editing (IME, spellcheck, site handlers, paste).
  Optional Tab expansion / auto-indent / bracket helpers are extension options,
  not Vim mappings.
- `Esc` never blurs a focused field; `:q` releases it. Normal-mode `Enter` and
  `Tab` pass through unless a chat host rule suppresses `Enter`.
- Chat composers suppress Normal/Visual `Enter` so `o`/line-opening cannot send.
- Soft-wrapped `j/k/gj/gk` use adapter geometry on textareas/plain
  contenteditable; Docs uses screen lines; Notion moves over block lines.
- Search is literal, case-sensitive and wraps (no regex/magic, offsets,
  ignorecase or incremental highlight). `/ ?` on Google Docs use Docs Find.
- `:w`, `:wq`, `:e`, `:help`, `:set tw=N` map to the extension's scratch/options
  behavior rather than files/buffers; `gp/gP`, `Ctrl-A/X` are engine-only.
- Google Docs uses `DocsVim`, a separate async canvas driver: it adds
  `ge/gE/_/Ctrl-d/u/f/b`, but currently does not have `%`, `gv`, `gq`, visual
  text objects, `gJ`, `gp/gP`, visual `r`, counts on `D/C`, `Ctrl-A/X` or
  insert-entry counts. `/ ?` use Docs Find.
- Notion reuses the shared engine over editable block leaves; rich-text yanks
  are plain text and cross-block edits touching a multiline code leaf are rough
  (see `DOCS.md` §5j).

## Remaining gaps vs Vim/Neovim

Still not implemented (explicitly documented on the options page):

- **Viewport/screen commands:** `H M L`, `zz/zt/zb`, `Ctrl-e/y`, shared
  `Ctrl-d/u/f/b` (Docs only), `gj/gk` visual-screen nuances, scrolling commands.
- **Further motions:** sentence motions `(` `)`, section motions `[[ ]]`, marks
  and jump list (`m`, `'`, `` ` ``, `g;`, `g,`, `Ctrl-o/i`), `''`, `%` count/percent.
- **Operators/edits:** indent `>` `<`, auto-indent `=`, case operators `g~ gu gU`,
  filter `!`, replace mode `R`, `U`, `ZZ/ZQ`, `gi/gI`, `g?`, `Ctrl-a/x` visual
  mode, text-object counts, `gq` full operator parity.
- **Visual:** block mode `Ctrl-V`, `:` ranges, block `I/A`, `o` parity beyond
  current implementation, visual dot repeat.
- **Registers/macros:** named/numbered/system/black-hole registers, `"` prefix,
  `q/@` macros, repeat register operations.
- **Search/Ex:** regex/magic/offsets/ignorecase, incremental highlight, Ex
  ranges, `:s///`, `:g`, `:normal`, `:reg`, `:marks`, `:noh`, `:map`.
- **Insert mode:** Vim Insert commands (`Ctrl-c`, `Ctrl-w`, `Ctrl-u`, `Ctrl-r`,
  `Ctrl-o`, `Ctrl-t/d/a/v`); native browser typing remains the policy.
- **Surface parity:** bring safe shared-engine additions to `DocsVim` where
  semantics make sense, or explicitly gate them by surface in help/diagnostics.

## Suggested next steps

1. Keep `vim-parity.test.ts` as the gate for every new binding; add cases before
   changing engine code.
2. Decide whether viewport/page commands (`H M L`, `Ctrl-d/u/f/b`, `zz`) should
   get an adapter viewport hook (fall back to logical-line math only where
   meaningful).
3. Prioritize text-object counts, `g~ gu gU`, indent operators, marks/jumps and
   named registers next; Ex/regex and visual block are larger separate phases.
4. Mirror implemented shared keys into `DocsVim` where the Docs keyboard model
   supports them, and make the options key reference surface-aware.
