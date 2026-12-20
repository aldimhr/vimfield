# Changelog

All notable changes to vi-binding-ext are documented here. This project follows
[Semantic Versioning](https://semver.org/).

## [1.0.0] - 2026-12-18

Store-ready Chrome (MV3) release with Phase 6 hardening included.

### Added — Vim engine

- Pure TypeScript modal engine: Normal, Insert, Visual, Visual-Line modes.
- Motions: `h j k l`, `w b e W B E`, `0 ^ $`, `gg G`, `f F t T ; ,`, `{ }`, `%`,
  `g_`, `gj gk`, `/ ? n N * #`, arrows/Home/End, counts everywhere.
- Operators `d c y` composed with motions/text objects, doubled `dd cc yy`,
  counts (`2d3w`); text objects `iw aw iW aW`, bracket pairs, quotes, `ip ap`.
- Edits: `x X s S r D C Y p P J ~ u Ctrl-R .`, `i a I A o O`.
- `gq` reflow (`gqq`, `gq{motion}`, `gqip`, `gqap`) and `:set tw=N` /
  `:set textwidth=N`.
- Command line: `:q! :wq :w :x :e :help`, literal search with repeat.

### Added — surfaces & Chrome integration

- Tier 1 `<input>` (text/search/url/tel/password) and `<textarea>` adapters,
  including React-controlled inputs via a MAIN-world helper.
- Tier 2 plain `contenteditable` / `plaintext-only` adapter with text↔DOM map.
- Tier 3 adapters for ProseMirror/TipTap, Lexical, Slate, CodeMirror 6 and
  Monaco (through the page's `window.monaco`), with async edit queues.
- Soft-wrapped visual-line `j`/`k`/`gj`/`gk` in textareas (mirror measurement)
  and plain contenteditable (Range geometry), preserving the preferred column.
- Scratch buffer (`:e` / `:w` / `:wq` / `:q!`) for hostile or unsupported
  editors; Tier 4 hint toast for Draft.js, Docs/Sheets canvas helpers, Notion
  blocks and unknown custom textboxes.
- Focus-steal and IME composition guards; chat/messaging composer Enter rule
  (Normal/Visual Enter never sends; Insert Enter still sends natively).
- Lazy Shadow-DOM overlay with mode badge, block cursor, cmdline/status bar,
  yank flash, bell and reduced-motion support.

### Added — settings, help & packaging

- Popup: enable toggle, start mode, per-site exclusion, clipboard-copy toggle,
  diagnostics copy, link to options page.
- Options/help page (`options.html`): settings, excluded sites, full key
  reference, compatibility notes, privacy statement.
- Opt-in Insert-mode helpers: expand Tab to spaces (width 1–8), auto-indent on
  Enter, auto-close brackets/quotes (selection wrap, skip-over). Plain
  inputs/textareas and contenteditable/CodeMirror only; skipped on chat
  composers for Enter.
- Optional write-only clipboard sync for yanks/deletes (`clipboardWrite`;
  paste uses the internal register).
- Diagnostics summary (adapter, field descriptor, capabilities, mode, URL/frame,
  or unsupported reason) — never typed text.
- 16/32/48/96/128 icons, `LICENSE` (MIT), `PRIVACY.md`, `STORE_LISTING.md`,
  `SITE_QA.md`, `RELEASE_CHECKLIST.md`, CI and release GitHub Actions.
- Release prep: `pnpm qa:live` public live-site smoke script (9/9 real pages
  verified on 2026-12-19) and `pnpm store:screenshots` generator producing five
  1280×800 store screenshots in `store/screenshots/`.
- Universal Vim scratch editor (Phase 7): open on any page via manifest command
  `open-scratch` (`Alt+Shift+E`, mac `Command+Shift+E`; customizable), in-page
  shortcut fallback, or the popup's **Open Vim scratch** button. On unsupported
  canvas/custom editors (Google Docs/Sheets/Slides, Word Online, Notion, etc.)
  global scratch prefills the current selection if readable; `:w` copies the
  text to the clipboard and shows `copied — press Ctrl+V`, `:wq`/`:x` copies,
  closes and shows a paste-back toast, `:q!` discards; copy failure keeps
  scratch open with the text intact. Field-backed `:e` write-back is unchanged.
- T4 hints for Google Docs/Sheets/Slides, Notion and new Word Online host rules
  (`word.cloud.microsoft`, `word.office.com`, `word-edit.officeapps.live.com`,
  `word.officeapps.live.com`) now point at the scratch editor and paste-back
  workflow; hints respect global disable/site exclusion. No new permissions.

### Added — project logo and README polish

- Added `assets/logo.svg` (two-tone V + text-field baseline/cursor mark) and
  regenerated `public/icon/{16,32,48,96,128}.png` from it. README now opens with
  the centered logo, tagline and version/Chrome/tests/license badges.

### Changed — whitelist-only site activation

- Settings now use `allowedSites` (default `[]`) instead of `excludedSites`:
  Vim attaches in place only on whitelisted hostnames/URL globs, so it is off
  on every website until the user enables that site. Legacy `excludedSites`
  storage is ignored rather than enabling all sites.
- Popup/options UI renamed to **Allowed sites (whitelist)**; popup's site button
  is **Enable on this site** / **Disable on this site** and shows whether Vim is
  enabled on the active site. Live whitelist changes attach/detach the current
  page without reload.
- Global scratch (`Alt+Shift+E`/popup) still works on non-whitelisted sites while
  the extension is enabled, but stays clipboard-only there (never field-backed).
- Background no longer seeds defaults on install (avoids racing first settings
  write); `loadSettings`/`sanitizeSettings` provide defaults.
- Updated unit/e2e tests, live-site QA/store screenshot scripts, options/help,
  README, SPEC, DOCS, SITE_QA, STORE_LISTING and PRIVACY. Unit **250**, e2e **84**
  green; version/permissions unchanged.

### Added — Vim/Neovim keybinding parity audit (Phase 10)

- Differential harness `src/engine/vim-parity.test.ts` (`pnpm vim:parity`) feeds
  120 key sequences to the engine and installed Vim 9.2 / Neovim 0.13; all cases
  match both. Skips automatically when neither editor is installed. Report in
  `VIM_PARITY.md` (supported, intentional browser deviations, remaining gaps).
- Parity fixes/additions in the shared engine: linewise delete cursor placement
  (`dd`, `dG`, `dgg`, `d_`, `d+`, `d-`), `[count]D`/`[count]C`, `ge/gE` with
  counts, bare `_`, `+/-`, `g0/g^/g$`, counts on `n/N/*/#`, last-word `w`/`yw`/`dw`,
  `gJ` (normal + visual), `gp/gP`, decimal `Ctrl-A/Ctrl-X` with leading-zero
  width, `[count]i/a/I/A` repeating typed text on Esc (dot count replaces count),
  visual `r{char}`, `~`, `u`, `U`, `J`, `gJ`, and claiming visual `Ctrl-R` /
  normal `Ctrl-A/X` so browser shortcuts don't fire.
- Updated `KEY_REFERENCE` with the new keys plus a surface-differences group
  (shared engine vs Google Docs vs Notion vs not-implemented v1 list), engine
  README, SPEC, options help. Unit tests **249** (incl. parity), e2e **84**
  unchanged and green.

### Added — Notion in-place block adapter (Phase 9)

- In-place Vim on editable Notion pages (`notion.so`, `notion.site`,
  `notion.com`): dedicated `NotionAdapter` maps editable block leaves (page
  title, paragraphs, headings, list blocks, code leaves) to a virtual
  multi-line buffer, reuses the shared Vim engine/Session/overlay, keeps native
  Notion Insert mode, and recovers the logical cursor across leaf re-renders.
- Line-aligned block edit planner (`src/adapters/notion-model.ts`) turns old/new
  text changes into block-aware operations: same-leaf char/line edits, sibling
  block creation, whole-block range rewrite/delete and multiline-leaf edits;
  new lines become real Notion blocks via synthetic Enter splits, and block
  deletion uses collapsed-caret native cut with clipboard-default suppression
  and child outdent when needed. Every queued edit is verified against leaf DOM
  with retries.
- Notion controls: `h/j/k/l`, word/line motions, counts, find/char search,
  operators with motions and text objects (`ciw`, `di"`, etc.), visual char/line
  across blocks, `x/X/s/S/r/D/C/Y/~/J/p/P`, insert entries `i/a/I/A/o/O`,
  native Insert typing, `u`/`Ctrl-R`/`.` and global scratch (`Alt+Shift+E`)
  clipboard fallback. Read-only pages and sidebar/comment/AI panels show the
  scratch hint; diagnostics report adapter `notion`.
- Tests: `src/adapters/notion-model.test.ts` (10 planner tests) and
  `e2e/fixtures/fake-notion.html` + `e2e/phase9-notion.spec.ts` (9 routed
  Notion e2e tests modelling controlled leaves, async commits, cut/cut-block,
  synthetic Enter split, re-render and read-only mode). No new permissions;
  version remains 1.0.0. Known limits: plain-text yanks don't preserve Notion
  mentions/formatting, cross-block edits touching a multiline code leaf /
  newline insertion inside it are rough, nested child lifting relies on Notion
  accepting synthetic Shift+Tab, Vim undo uses engine snapshots, title `O` and
  database cell panels are not specially handled; logged-in manual QA pending.

### Fixed

- ProseMirror fast key sequences after a cursor motion could race the editor's
  selection reconciliation and merge paragraphs; selection commands now queue
  through the adapter and only re-assert when the editor moved the selection.
- Focusing a field inside an iframe while a top-frame session was active no
  longer trips the focus-steal guard (the top frame never sees pointerdowns in
  the child document).
- Diagnostics requests now answer only from the frame that owns focus, so an
  idle iframe's empty summary can no longer win the race over the active
  frame.

- In-place Google Docs canvas driver (Phase 8, clean-room): works directly in
  `docs.google.com/document*` through Docs' hidden
  `iframe.docs-texteventtarget-iframe` using synthetic key events plus
  synthetic copy/paste events with `DataTransfer` (no OS clipboard and no new
  permissions). Click into a doc → native Insert; `Esc` → Normal (previous
  character); `Esc` in Normal leaves to native Docs; `Cmd` shortcuts stay with
  Docs; IME/typing stays native in Insert. Supports motions (`h j k l w W b B e
  E ge gE 0 ^ _ $ gg G { } f F t T ; , Ctrl-d/u/f/b`), operators (`d c y` with
  motions/doubled, counts), `x X s S D C Y r ~ J p P u Ctrl-r .`, text objects
  (`iw aw iW aW ip ap`, quotes/brackets), Visual/Visual-Line, Docs undo/redo,
  Docs Find for `/ ?` with `n N`, `o/O/i/a/I/A`, mode/pending overlay with
  block-cursor styling, diagnostics adapter `google-docs`, and automatic
  fallback to global scratch when the hidden iframe is unavailable. Sheets/
  Slides/Word Online remain on the scratch fallback. Includes an async
  `DocsVim` engine + fake-docs unit tests and a routed `docs.google.com`
  Playwright fixture testing the real bridge/controller.

### Known limits

- Google Sheets/Slides, Word Online and other canvas/virtual editors are still
  not edited in place; use the global Vim scratch editor and paste back.
- Google Docs in-place editing relies on undocumented Docs event behavior and
  can break if Google changes it (falls back to scratch); word motions are
  line-local, visual word/line motions are native approximations, text objects
  are operator-only, and undo/redo delegates to Docs native undo.
- Draft.js remains Tier 4 by design (synthetic `beforeinput` is ignored and DOM
  edits desync).
- Monaco requires `window.monaco` on the page.
- Not yet implemented: visual block, `H M L`, `Ctrl-D/U`, `zz`, `gn`,
  incremental search highlight, configurable keymaps, marks/macros, `:s///`,
  OS clipboard paste (clipboard sync is copy-only).
