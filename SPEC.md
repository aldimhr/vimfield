# vi-binding-ext — Specification

Working title: **vi-binding-ext** (product name TBD).
Status: Draft v0.1 · 2026-12-17
Related: [DOCS.md](./DOCS.md) (research & platform notes) · [decision/](./decision/) (ADRs)

---

## 1. Vision

Bring Vim/Neovim modal editing to **every text input on the web**. A user with Vim
muscle memory should be able to click (or tab) into any editable field, press `Esc`,
and edit it with motions, operators, text objects and counts — without leaving the
field, and without the extension breaking the site's own behaviour.

## 2. Problem

- Vim bindings stop at the terminal. Browser inputs fall back to arrow keys, `Ctrl+←`,
  and mouse selection.
- Existing extensions solve only the easy surfaces (`<input>`, `<textarea>`, plain
  `contenteditable`). Framework editors (ProseMirror, Lexical, Slate, CodeMirror,
  Monaco), canvas editors (Google Docs), controlled block-tree editors (Notion)
  and hostile chat inputs break them, and the most complete one (Input Vim) is
  unmaintained.
- A real Vim inside the browser either needs a local Neovim (Firenvim) or a heavy
  WASM overlay (wasmavi).

## 3. Goals

| ID | Goal |
|---|---|
| G1 | In-place modal editing for `<input>` (text-like types) and `<textarea>`. |
| G2 | In-place modal editing for `contenteditable` elements, including common rich-text editors through per-framework adapters. |
| G3 | A reliable fallback editor overlay for surfaces that cannot be edited in place. |
| G4 | Native typing in Insert mode (browser/site owns typing, IME, undo grouping). |
| G5 | Never corrupt site state, lose text, or silently swallow a keystroke that the site should have received. |
| G6 | Works in Chrome (MV3) first, Firefox second; no local binary, no `debugger` permission. |
| G7 | Predictable, configurable, and easy to disable per site. |
| G8 | A universal scratch editor reachable on any page (including canvas editors such as Google Docs and Word Online) via a shortcut or popup, with copy-out/paste-back when in-place editing is impossible. |

## 4. Non-goals (v1)

- Page navigation / link hints / tab management (use Vimium, Surfingkeys).
- Google Sheets/Slides and Word Online canvas editing in place (universal
  scratch overlay + clipboard copy-out/paste-back only). Google Docs documents
  use the dedicated in-place canvas driver (Phase 8), with the scratch workflow
  as fallback when the site is whitelisted and the driver is available.
- Full Vimscript, plugins, macros, marks, folds, `:set` compatibility.
- Browser UI surfaces: address bar, `chrome://` pages, Web Store, PDF viewer.
- Mobile / touch keyboards.
- Emacs bindings.
- Real Vim WASM mode (revisit after v1, see ADR-0002).

## 5. Target users

1. Vim/Neovim users who write long text in web apps (email, issues, chat, docs, forms).
2. Users who want Vim keybindings in code-in-browser editors (LeetCode, CodePen, Monaco/CodeMirror).
3. Users with CJK or Vietnamese IMEs who need normal mode to not fight composition.

## 6. User experience

### 6.1 Core loop

1. User focuses any supported editable element.
2. Extension enters **Normal** mode (default; configurable to start in Insert).
3. Overlay shows a small mode badge and a block cursor on the caret.
4. Keys are interpreted as Vim commands in Normal/Visual modes.
5. `i a I A o O c s` enter **Insert** mode: all keys pass through natively; only
   `Esc` (and optional `Tab`/indent helpers) are intercepted.
6. `Esc` layers: close cmdline/search → cancel pending operator/count → leave Visual/Insert → no-op in Normal.
7. `:q` leaves Vim for this field and returns native behaviour until refocus.
8. `:e` opens the **scratch overlay** (plain `<textarea>` with full Vim) prefilled with
   the field's text; `:w`/`:wq` writes back, `:q!` discards.
9. From any page (including unsupported/canvas editors such as Google
   Sheets/Slides or Word Online), `Alt+Shift+E` (`Command+Shift+E` on mac,
   customizable) or the popup's **Open Vim scratch** button opens the global
   scratch overlay. It prefills the current selection if readable (else empty;
   paste works natively); `:w` copies to the clipboard with a
   `copied — press Ctrl+V` status, `:wq`/`:x` copies, closes and shows a
   paste-back toast, and `:q!` discards. Copy failure keeps the scratch open.
   The page's editor is never modified directly.
10. **Google Docs documents** (Phase 8) use an in-place canvas driver: clicking
    into a doc starts in native Insert mode; `Esc` enters Normal mode, `Esc` in
    Normal leaves the doc back to native/Docs shortcuts. The driver intercepts
    trusted keys on Docs' hidden event-target iframe and drives Docs with
    synthetic keys, copy and paste events (no OS clipboard); supports motional
    editing, operators, text objects, visual modes, counts, `.`, native Docs
    undo/redo, and Docs' Find box for `/ ?`. Falls back to global scratch if the
    hidden iframe cannot be driven.
11. **Notion pages** (Phase 9) use a block-aware adapter: editable block leaves
    are mapped to a virtual multi-line buffer; Normal/Visual keys reuse the pure
    engine, edits are serialized into Notion-safe block primitives (DOM
    selection + execCommand input, whole-block cut deletion, synthetic Enter
    block split) with post-edit verification, and Insert mode stays native.
    Unknown Notion panels and read-only pages show the scratch hint; code/multiline
    leaf edge cases and rich-text yanks remain limited.

### 6.2 Behaviour rules

- `Esc` in Normal mode never blurs the input.
- In Normal mode `Tab` and `Enter` pass through unless bound (e.g. Enter submits).
- Sites that steal `Esc` or focus (search autocomplete, GitHub) are detected and the
  field is refocused; `Ctrl+[` and a configurable alternate key are always available.
- Sites with their own send shortcuts (chat inputs) must be handled by adapter rules
  or documented workarounds (`:e`).
- IME composition is never disturbed. Normal-mode keys are guarded against IME
  capture; composition started in Insert mode runs to completion.

## 7. Functional requirements

### 7.1 Editing surfaces (tiers)

| Tier | Surfaces | Requirement |
|---|---|---|
| T1 | `<input>` text/search/url/tel/password; `<textarea>` | Full Vim engine, in place. Chrome blocks the selection API on `type=number`, `email`, `date` etc. (verified: `selectionStart` is `null`, `setSelectionRange` throws `InvalidStateError`); those types are explicitly out of scope. |
| T2 | Plain `contenteditable` and `contenteditable="plaintext-only"` editing hosts | Full engine via a text↔DOM offset map, DOM Selection ranges and `execCommand('insertText'/'delete')`, with a plain-text rebuild fallback. `role="textbox"` without contenteditable is not editable through DOM selection and stays native. |
| T3 | ProseMirror/TipTap, Lexical, Slate, CodeMirror 6, Monaco | Adapter per framework. Adapter may downgrade capabilities; must never desync the editor model. Monaco requires the page-global `window.monaco.editor.getEditors()`; otherwise it stays native. |
| T3-Canvas | Google Docs documents (canvas/Kix) | Dedicated in-place async controller + clean-room MAIN-world driver on `iframe.docs-texteventtarget-iframe`: synthetic keys/copy/paste events, Docs Find box for `/ ?`, native undo/redo; fallback to global scratch if unavailable. Sheets/Slides remain T4. |
| T3-Notion | Notion pages (`notion.so`/`notion.site`/`notion.com`) | Dedicated block-aware adapter over editable block leaves: virtual multi-line buffer, line-aligned edit planning, DOM selection/execCommand input, native cut block deletion, synthetic Enter split, async verification and leaf re-render recovery; Insert stays native; unsupported panels/read-only surfaces fall back to scratch hint. |
| T4 | Google Sheets/Slides canvas editors, Word Online, Draft.js (legacy), unknown custom `role="textbox"` widgets, exotic inputs, Notion non-page/read-only panels | Detect and show a hint pointing at global scratch (`Alt+Shift+E` / popup) and paste-back (`Ctrl+V`); never claim in-place support, never modify the editor. |

Capability discovery must be explicit: every adapter reports
`canReadText`, `canWriteText`, `canSetSelection`, `supportsMultiline`,
`visualLineMoves`, `richText`.

### 7.2 Vim feature scope

**Must (v1 MVP)**
- Modes: Normal, Insert, Visual (char), Visual-Line.
- Motions: `h j k l`, `w b e W B E`, `ge gE`, `0 ^ _ $`, `+ -`, `g0 g^ g$`,
  `gg G`, `f F t T ; ,`, `{ }`, `/ ? n N * #` (counts on search repeats).
- Operators: `d c y` composed with motions and doubled (`dd cc yy`).
- Text objects: `iw aw iW aW`, `i( a( i{ a{ i[ a[ i< a<`, `i" a" i' a' i\` a\``, `ip ap`.
- Counts on any motion/operator (`3w`, `2dd`, `ciw`).
- Edits: `x X s r D C Y p P gp gP J gJ u Ctrl-R . Ctrl-A Ctrl-X` (`D/C` and
  insert entries accept counts; `.` repeats non-visual changes including
  counted inserts).
- Registers: unnamed + yank register; optional system clipboard sync.
- Mode switch: `i a I A o O v V Esc`.
- Undo/redo: per-element stack for Normal-mode edits; Insert-mode session is one step.
- Command line: `/ ? :` with `:q :q! :wq :w :e :x :help`.
- Global scratch trigger: manifest command `open-scratch` (`Alt+Shift+E`,
  mac `Command+Shift+E`) with an in-page capture fallback for the default combo,
  plus the popup **Open Vim scratch** button; explicit scratch works on
  non-whitelisted sites while the extension is globally enabled (clipboard mode
  there; field-backed only on whitelisted sites).

**Should — shipped in 1.0**
- `.` repeat, `%`, `gv`, `~` toggle case, `gq` reflow with `:set tw=N` (explicitly
  requested by Input Vim users), `p/P` replace-from-register in Visual mode.
- `:set tw=N` / `:set textwidth=N`, `:help` opening the help & settings page.
- Soft-wrapped visual-line `j`/`k`/`gj`/`gk` in textareas and plain
  contenteditable (via the adapter `verticalMove` hook), with preferred-column
  retention and logical-line fallback.
- Opt-in Insert-mode helpers: expand Tab (width 1–8), auto-indent on Enter, and
  bracket/quote auto-close with selection wrapping (plain surfaces only).

**Roadmap (still not implemented; see `VIM_PARITY.md`)**
- Visual block mode (`Ctrl-V`), `H M L`, shared `Ctrl-D/U`, `zz/zt/zb`,
  `Ctrl-e/y`, `gn`, sentence/marks/jumps, indent/case operators, replace mode.
- Named registers, macros, marks; regex search and Ex ranges/`:s///`.
- Incremental search highlight, configurable keymaps (`map`/`unmap`).
- OS clipboard paste sync (clipboard copy is write-only).

**Won't (v1)**
- Macros (`q`), marks (`m`), registers beyond unnamed/named yank, `:s///`, `:global`, Vimscript.

### 7.3 Overlay UI (Shadow DOM)

- Mode badge (`NORMAL`, `INSERT`, `VISUAL`, `V-LINE`) anchored to the field.
- Block cursor rendered over the caret in Normal/Visual modes.
- Pending-command display (`d`, `32`, `ci`).
- Brief yank highlight.
- Optional command line.
- Styles isolated from the page; no layout shift; does not steal focus.

### 7.4 Settings & controls

- Global enable/disable; start mode (Insert/Normal); allowed-site whitelist URL
  patterns (default empty: Vim off on all sites until explicitly allowed).
- One-click "disable on this site" (popup).
- Optional "Copy yanks to clipboard" (write-only; paste uses the internal
  register).
- Reflow width for `gq` / `:set tw=` (default 80, clamped 10–500).
- Opt-in Insert-mode helpers: `expandTab` + `tabWidth` (1–8, default 2),
  `autoIndent` (Enter keeps leading whitespace; skipped on chat composers),
  `autoCloseBrackets` (pairs, selection wrap, skip-over). Applied only to plain
  inputs/textareas and contenteditable/CodeMirror surfaces.
- Global Vim scratch button in the popup and `Alt+Shift+E` command (customizable
  in Chrome's extension shortcuts). No extra setting required; respects global
  enable/disable.
- Stored in `chrome.storage.sync`; popup for quick controls, options page
  (`options.html`, opened in a tab) with the full key reference, compatibility
  notes and privacy statement.

### 7.5 Diagnostics

- Popup "Copy diagnostics" button asks the active tab's content script for the
  last focused field summary: supported flag, adapter name, field type,
  capabilities, current mode, active flag, URL/frame role, or an unsupported
  reason (never typed text). Displayed and copied to the clipboard on demand;
  nothing is sent automatically.

## 8. Non-functional requirements

| Area | Requirement |
|---|---|
| Performance | Idle cost per page < 1 ms per keystroke when disabled or outside a field. Overlay only when a field is focused. No polling loops. |
| Privacy | No network requests. No page content leaves the machine. No analytics by default. |
| Security | No remote code. MAIN-world script never holds privileged state; validate everything crossing the world boundary. No `debugger` permission. |
| Permissions | `storage`, `clipboardWrite` (optional yank copy, explicit diagnostics copy and global scratch `:w` copy), host permission for pages (`<all_urls>`), manifest command `open-scratch` (no extra permission). No `debugger`, no `tabs`, no `clipboardRead`, no network. |
| Accessibility | Respect `prefers-reduced-motion`; optional off switch for screen-reader users; don't break native focus order. |
| IME | Normal-mode keys never start composition; composition events always finish before edits. |
| i18n | Grapheme-cluster aware (`Intl.Segmenter`); word motions configurable; UI strings localizable. |
| Browser | Chrome MV3 primary; Firefox MV3 parity as a milestone. |
| Node | Current LTS for build tooling. |

## 9. Architecture (summary)

```
content (isolated)            main world bridge
├── key interceptor  ──┐      (React value tracker,
├── vim engine (pure)  │       editor instances, site
├── text buffer model  │       Escape/focus guards)
├── adapters/          │             │
│   ├── input-textarea │             │ CustomEvent bridge
│   ├── contenteditable│◄────────────┘
│   ├── framework/*    │
│   └── overlay-editor │
├── overlay (Shadow DOM)
└── focus/IME guards
popup / options  ── chrome.storage.sync
service worker   ── install defaults only
```

- The **vim engine** is a pure TypeScript package with no DOM or `chrome.*` access.
  It consumes key events (normalized) and a `TextBuffer` + `Selection` model, and
  emits commands.
- **Adapters** translate between `TextBuffer` and a real editing surface.
- The **overlay editor** is a plain `<textarea>` inside Shadow DOM used for `:e`.
- Details and platform caveats: [DOCS.md](./DOCS.md). Decisions: [decision/](./decision/).

## 10. Acceptance criteria (MVP)

1. On a test page with every T1 surface (single-line, multiline, wrapped, password,
   React-controlled), every "Must" command produces the expected text and cursor
   position, verified by automated browser tests.
2. Insert mode typing, IME composition, paste, and native undo work unchanged.
3. `Esc` never blurs the field in Normal mode; `:q` returns native editing.
4. Overlay appears only while a supported field is focused and disappears on blur.
5. Extension on a non-whitelisted site (or when disabled) does not intercept any key.
6. No console errors on 20 high-traffic sites during a manual smoke pass.
7. Packaging loads unpacked in Chrome with zero permission warnings beyond host access.

## 11. Risks

| Risk | Mitigation |
|---|---|
| Framework editors reject synthetic edits | Adapter per framework + overlay fallback + lab test page |
| Site steals Esc/focus | Focus-steal detection, `Ctrl+[`, alternate trigger, per-site rules |
| IME conflicts (CJK, Telex/VNI) | Composition guard, non-editable normal-mode strategy where needed |
| Site updates break adapters | Adapter isolation, diagnostics, quick release process |
| Wrapped-line mismatch in textarea | Mirror-element measurement; document as partial |
| Scope creep into "full Vim" | Explicit Must/Should/Won't list; `.` and macros deferred |
| Perceived privacy risk of `<all_urls>` | No network, no content collection, privacy policy, open source |

## 12. Milestones

| Milestone | Content | Phase |
|---|---|---|
| M0 | Lab page + spike proving write-back on each tier | Phase 0 |
| M1 | Pure engine package green on unit tests | Phase 1 |
| M2 | T1 in-place MVP in Chrome (usable daily) | Phase 2 |
| M3 | T2 contenteditable + world bridge + guards | Phase 3 |
| M4 | T3 adapters + overlay fallback | Phase 4 |
| M5 | Store-ready 1.0 (polish, options, packaging) | Phase 5 — complete |
| M6 | Chrome hardening: site rules/QA, wrapped lines, insert helpers, CI/release — complete (Firefox dropped) | Phase 6 |
| M7 | Universal scratch editor + Docs/Word Online hints and copy/paste-back — complete | Phase 7 |
| M8 | In-place Google Docs canvas driver (synthetic key/copy/paste protocol) — complete (Word Online next) | Phase 8 |
| M9 | In-place Notion block-aware adapter (virtual buffer, block primitives, verification, fixture tests) — complete (real logged-in QA pending) | Phase 9 |
| M10 | Vim/Neovim keybinding parity audit (120-case differential harness vs Vim 9.2 + Neovim 0.13; parity fixes/additions; report) — complete, ongoing gap list in `VIM_PARITY.md` | Phase 10 |
