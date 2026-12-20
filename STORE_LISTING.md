# Chrome Web Store listing — vi-binding-ext 1.0.0

## Short description (132 chars max)

Vim modal editing for every text field on the web: motions, operators, text objects, visual mode, undo/redo and a scratch buffer — in inputs, textareas, contenteditable, ProseMirror, Lexical, Slate, CodeMirror 6 and Monaco.

(Trim to Chrome's limit when pasting; a shorter variant:)

> Vim modal editing for web inputs, contenteditable, and rich/code editors: motions, operators, text objects, undo and a scratch buffer.

## Detailed description

Vim bindings stop at the terminal. vi-binding-ext brings them to the browser:
click any text field, press Esc, and edit with motions, operators, text objects
and counts — without leaving the field.

**Works in place on**
- `<input>` (text, search, url, tel, password) and `<textarea>`
- plain `contenteditable` and `contenteditable="plaintext-only"`
- **ProseMirror / TipTap**
- **Lexical**
- **Slate**
- **CodeMirror 6**
- **Monaco** (pages that expose `window.monaco`, e.g. VS Code web / LeetCode)

**Features**
- Normal, Insert, Visual and Visual-Line modes
- Motion system: `h j k l`, `w b e W B E`, `0 ^ $`, `gg G`, `f F t T ; ,`,
  `{ } %`, `g_`, `gj gk`, `/ ? n N * #`, counts everywhere
- Soft-wrapped visual-line `j`/`k` in textareas and plain contenteditable
- In-place Notion pages and Google Docs documents (dedicated clean-room drivers)
- Operators `d c y` composed with motions and text objects (`iw aw i" a( ip ap`, …)
- Edits: `x X s S r D C Y p P J ~ gq`, per-field undo/redo, `.` repeat
- Native Insert mode: IME, spellcheck, paste and site handlers keep working;
  optional helpers: expand Tab, auto-indent on Enter, auto-close brackets/quotes
- `:e` scratch buffer for hostile or complex editors (`:w`, `:wq`, `:q!`)
- **Google Docs documents in place**: clean-room canvas driver via Docs' hidden
  editing surface — press `Esc` in a doc for Normal mode, with motions,
  operators, text objects, visual modes, counts, `.`, native Docs undo/redo and
  Docs' Find box for `/ ?`. `Esc` in Normal returns to native Docs behaviour.
- **Notion pages in place**: block-aware adapter over editable block leaves —
  Vim motions/operators/text objects/visual modes across paragraphs, headings,
  lists and code leaves, `dd`/`yy`/`p`/`J` block edits, native Insert mode and
  leaf re-render recovery; read-only/shared pages and sidebar/comment/AI panels
  stay native with the scratch hint.
- **Explicit site whitelist**: Vim stays off on every site by default; enable
  only the sites you choose via the popup's **Enable on this site** button or
  hostname/URL-glob patterns in **Allowed sites (whitelist)**.
- **Universal Vim scratch editor** on any page — press `Alt+Shift+E` (or use
  the popup's **Open Vim scratch** button) as a fallback on Google Sheets/
  Slides, Word Online, non-whitelisted sites and other unsupported editors: it
  prefills the
  selection, `:w`/`:wq` copies to the clipboard (`copied — press Ctrl+V`) and
  `:q!` discards; paste back with `Ctrl+V`/`Cmd+V`. The shortcut is customizable
  in Chrome's extension shortcuts.
- Focus-steal and IME composition guards; chat and messaging composers don't
  send on `o`/Normal Enter
- Popup with site whitelist (Enable/Disable on this site + allowed patterns),
  start mode, Open Vim scratch, clipboard copy of yanks and copyable
  diagnostics; options page with the full key reference

**Deliberately left native**
- Draft.js (legacy), Google Sheets/Slides, Word Online, unknown custom
  textboxes and read-only/non-page Notion panels show a hint and are never
  modified in place — use the universal scratch editor and paste the result
  back. Google Docs documents and editable Notion pages use the in-place
  drivers above; if a dedicated driver is unavailable the extension falls back
  cleanly.

**Privacy**
No analytics, no network requests, no page-content collection. Settings live in
`chrome.storage.sync`. See PRIVACY.md.

## Permission justifications

- `storage` — store user settings (enabled, start mode, allowed-site whitelist,
  text width, clipboard-copy preference, insert-mode helpers).
- `clipboardWrite` — optional "Copy yanks to clipboard", the explicit
  "Copy diagnostics" button, and the global scratch editor's explicit
  `:w`/`:wq` copy for pasting back into the page. No clipboard read access.
- `<all_urls>` host permission — the editor layer must run on every page where
  the user wants to edit a text field. Scripts operate locally; no data is
  transmitted.

## Reviewer notes

1. Install and open any page with a text field (for a local test bed,
   `pnpm install && pnpm dev` serves an editor lab at http://localhost:4173).
2. Open a site, open the popup and click **Enable on this site** (Vim is
   whitelist-only and off everywhere by default). Click a field → `NORMAL` badge
   appears; try `i`, typing, `Esc`, `dw`, `dd`, `u`, `v`, `y`, `p`, `:q`, `:e`.
3. On a Google Doc: click into the document, press `Esc` and try `w`, `dw`,
   `ciw`, `dd`, `yy`, `p`, `v`, `V`, `u`, `/` (Docs Find). `Esc` in Normal leaves
   the doc. On an editable Notion page: click a block, try `j/k`, `w`, `dw`,
   `ciw`, `dd`, `yy`, `p`, `J`, `o`/`O`; diagnostics report adapter `notion`.
   On unsupported editors press `Alt+Shift+E` (or the popup button) to open the
   global scratch overlay; `:w`/`:wq` copies its text to the clipboard for
   pasting back with `Ctrl+V`.
4. The popup toggles the extension, start mode, allowed-site whitelist, Open
   Vim scratch and diagnostics. No account, network or payment is involved.

## Screenshots

Ready-to-upload 1280×800 PNGs are in `store/screenshots/` (regenerate with
`pnpm build && pnpm store:screenshots`; captions in
`store/screenshots/README.md`):

1. `01-normal-mode.png` — Normal mode on a regular input (`cw` + `Esc`)
2. `02-prosemirror.png` — ProseMirror rich editor with block cursor
3. `03-scratch-buffer.png` — `:e` scratch buffer overlay
4. `04-options-settings.png` — Settings and Insert-mode helpers
5. `05-options-key-reference.png` — Full key reference

## Category

Developer Tools / Productivity
