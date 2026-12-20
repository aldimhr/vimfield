<p align="center">
  <img src="assets/logo.svg" alt="Vimfield logo" width="128" height="128" />
</p>

<h1 align="center">Vimfield</h1>

<p align="center">
  <strong>Vim modal editing for every text field on the web</strong><br />
  A Chrome (MV3) extension
</p>

<p align="center">
  <img alt="Version 1.0.0" src="https://img.shields.io/badge/version-1.0.0-blue?style=flat-square" />
  <img alt="Chrome MV3" src="https://img.shields.io/badge/Chrome-MV3-4285F4?style=flat-square&logo=googlechrome&logoColor=white" />
  <img alt="Tests: 250 unit, 84 e2e" src="https://img.shields.io/badge/tests-250%20unit%20%C2%B7%2084%20e2e-brightgreen?style=flat-square" />
  <img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-green?style=flat-square" />
</p>

Click into a field, press `Esc`, and edit with Vim motions, operators, text objects, visual modes, counts, undo/redo and `.` repeat — without leaving the page and without breaking the host editor. Insert mode stays native, so IME, spellcheck, paste, mentions, slash menus and site handlers keep working.

---

## Features

- **In-place modal editing** for inputs, textareas, contenteditable, major rich-text/code editors, Google Docs documents and Notion pages.
- **Native Insert mode**: typing, IME composition, paste, mentions and site-specific handlers are left to the browser/editor.
- **Full Vim core**: Normal / Insert / Visual / Visual-Line modes, text objects, counts, registers, undo/redo and dot-repeat.
- **Framework-aware adapters** for ProseMirror/TipTap, Lexical, Slate, CodeMirror 6 and Monaco.
- **Google Docs in place**: clean-room canvas driver using Docs' hidden editing iframe — no OS clipboard for selections.
- **Notion pages in place**: block-aware adapter that maps editable block leaves to a virtual multi-line buffer and edits real Notion blocks.
- **Universal scratch fallback**: `Alt+Shift+E` (or the popup button) opens a Vim scratch editor on any page when in-place editing is not available.
- **Explicit site whitelist**: Vim stays off on every website by default. Enable only the sites you want (popup **Enable on this site**, or hostname/URL-glob patterns in the allowed list); the manual global scratch shortcut still works everywhere while the extension is enabled.
- **Host-safe key rules**: chat/messaging composers never send on Normal-mode `Enter`; browser `Cmd` shortcuts on Google Docs are preserved.
- **Soft-wrapped visual-line movement** (`j`/`k`/`gj`/`gk`) on textareas and plain contenteditable.
- **Opt-in Insert helpers**: Tab expansion, auto-indent on Enter, auto-close brackets/quotes.
- **No network, no telemetry, no `chrome.debugger`**, no page-content collection.

## Works in place on

| Surface | Support |
|---|---|
| `<input>` (text/search/url/tel/password), `<textarea>` | Full Tier 1 adapter |
| Plain `contenteditable` / `contenteditable="plaintext-only"` | Tier 2 adapter with text↔DOM map |
| ProseMirror / TipTap, Lexical, Slate, CodeMirror 6, Monaco | Tier 3 adapters (Monaco requires the page's `window.monaco`) |
| Google Docs documents (`docs.google.com/document/...`) | Dedicated canvas driver |
| Notion pages (`notion.so`, `notion.site`, `notion.com`) | Dedicated block-aware adapter |
| Google Sheets/Slides, Word Online, Draft.js, custom textboxes | Stay native with the global scratch fallback |

Read-only pages and non-page Notion panels (sidebar, comments, AI prompt) stay native with a scratch hint. Ordinary `<input>`/`<textarea>` fields on unsupported hosts still use the normal adapters.

## Quick start

```bash
pnpm install
pnpm build        # → .output/chrome-mv3
```

1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. Click **Load unpacked** and select `.output/chrome-mv3`.
4. Open the website you want to edit with Vim, click the toolbar popup, and press **Enable on this site** (or add a hostname/URL glob to **Allowed sites (whitelist)** in the popup or options page).
5. Click a supported text field and start editing in Normal mode. Press `i`, `a`, `o`, etc. to enter native Insert mode; press `Esc` to return to Normal.

By default the allowed-site list is empty, so Vim does **not** attach to any website until you explicitly whitelist it. `Alt+Shift+E` / the popup **Open Vim scratch** button remain available on non-whitelisted sites as a manual clipboard scratch buffer (paste back with `Ctrl+V`/`Cmd+V`); on a non-whitelisted site even a normal input uses clipboard scratch and is not modified directly.

Want a local playground first?

```bash
pnpm lab          # http://localhost:4173
```

The lab includes inputs, textareas, contenteditable, ProseMirror, Lexical, Slate, CodeMirror 6, Monaco, soft-wrapped fields, shadow DOM and iframe examples.

## Keybindings at a glance

The options page contains the full key reference, including surface differences.

| Category | Keys |
|---|---|
| Modes | `i` `a` `I` `A` `o` `O` `v` `V`, `Esc` / `Ctrl-[` |
| Motions | `h j k l`, `w b e W B E`, `ge gE`, `0 ^ _ $`, `+ -`, `g0 g^ g$`, `gg G`, `f F t T ; ,`, `{ }`, `%`, `g_`, `gj gk`, `/ ? n N`, `* #` |
| Operators | `d c y` + motion/text object, `dd cc yy`, `[count]D`, `[count]C`, `Y` |
| Text objects | `iw aw iW aW`, `i( a( i{ a{ i[ a[ i< a<` (`b`/`B` aliases), `i" a" i' a' i\` a\``, `ip ap` |
| Edits | `x X s S r D C Y p P gp gP J gJ ~ u Ctrl-R .`, `gq` reflow (`gqq`, `gqip`, …), `Ctrl-A Ctrl-X` |
| Visual | motions, text objects, `o`, `d x c s y p P`, `r{char}`, `~ u U`, `J gJ`, `v V`, `gv` |
| Insert entries | `i a I A` accept counts; `o O`; `3i!<Esc>` repeats typed text |
| Search / Ex | `/ ? n N`, `* #`, `:q :q! :w :wq :x :e :help :set tw=N` |
| Scratch | `Alt+Shift+E` (Mac: `Command+Shift+E`) or popup → **Open Vim scratch** |

Key details:

- `Esc` is layered: close cmdline/search → cancel pending operator/count → leave Visual/Insert → no-op in Normal.
- `:q` releases a field back to native behaviour until it is focused again.
- `:e` opens the field-backed scratch buffer (`:w` writes back, `:wq`/`:x` writes and closes, `:q!` discards).
- Global scratch prefills the current selection when readable; `:w`/`:wq` copies to the clipboard (`Ctrl+V`/`Cmd+V` to paste back). The shortcut is customizable in `chrome://extensions/shortcuts`.
- Search is literal, case-sensitive and wraps.
- Visual changes are not dot-repeatable yet; `.` repeats non-visual changes including counted inserts.

### Vim/Neovim parity

The engine is checked against real Vim and Neovim:

```bash
pnpm vim:parity
```

`src/engine/vim-parity.test.ts` feeds **120 key sequences** to our engine and to installed Vim/Neovim through headless Ex `normal!`, comparing final text and cursor position. All cases match Vim 9.2 and Neovim 0.13 in the development environment; the test is skipped when neither editor is installed. See [VIM_PARITY.md](./VIM_PARITY.md) for the full audit, intentional browser deviations and remaining gaps.

## Google Docs and Notion

### Google Docs documents

- Click into a document: it starts in native **Insert** mode.
- `Esc` enters **Normal** mode; `Esc` again leaves Vim back to native Docs.
- The driver talks to Docs' hidden editing iframe using synthetic keys/copy/paste events (selection copy does not touch the system clipboard).
- Supports motions, operators, text objects, visual char/line modes, counts, undo/redo and `.`.
- `/ ?` use Docs' own Find box; `Cmd` shortcuts stay with Docs.
- If the hidden iframe cannot be driven, the extension falls back to global scratch.

### Notion pages

- Click a block: Vim starts in **Normal** mode; Insert mode is native Notion editing.
- Editable block leaves are exposed as a virtual multi-line buffer, so `j/k`, word motions, text objects, visual operations, `dd`/`yy`/`p`, `J`, `o/O` and `i/a/I/A` work across paragraphs, headings, lists, title and code leaves.
- Block edits use Notion-safe primitives (DOM selection + input events, collapsed-caret cut for block deletion, synthetic Enter for splits) with post-edit verification and cursor recovery after leaf re-renders.
- `Alt+Shift+E` opens clipboard scratch without rewriting the block tree.
- Known limits: rich-text yanks are plain text; cross-block edits touching a multiline code leaf are rough edges; nested child lifting relies on synthetic Shift+Tab; Vim undo uses engine snapshots rather than Notion's native undo stack.

## Options & diagnostics

The toolbar popup and options page let you:

- Toggle the extension and choose the start mode (`Normal` or `Insert`).
- Manage **Allowed sites (whitelist)** by hostname or URL glob (patterns also match subdomains); an empty list means Vim is off everywhere. The popup's **Enable / Disable on this site** button adds or removes the current host.
- Enable optional **Copy yanks to clipboard** (write-only; no clipboard read permission).
- Configure reflow width for `gq` / `:set tw=N`.
- Configure Insert helpers: expand Tab (width 1–8), auto-indent on Enter, auto-close brackets/quotes.
- Open the global Vim scratch editor from any page.
- **Copy diagnostics** for the last focused field: adapter, field descriptor, capabilities, mode, URL/frame and unsupported reason — never typed text.

## How it works

```text
entrypoints/         WXT entrypoints: content, MAIN-world page bridge, background,
                     popup, options/help page
src/engine/          Pure Vim engine (no DOM, no chrome.*) — see src/engine/README.md
src/adapters/        SurfaceAdapter contract + adapters (input/textarea,
                     contenteditable, ProseMirror, Lexical, Slate, CodeMirror,
                     Monaco, Notion block adapter + planner), bridge client
src/content/         Session, key routing, overlay, caret locator, scratch,
                     clipboard helper, Google Docs canvas driver/controller
src/main-world/      Page-realm helper: React value setter, Monaco API bridge,
                     page-realm beforeinput dispatch, ProseMirror text probe
src/shared/          Settings, site rules (chat Enter + T4 hosts), key reference,
                     DOM event/bridge names
assets/logo.svg      Project logo (also the source for the extension icons)
public/icon/         Extension icons (16/32/48/96/128, rendered from assets/logo.svg)
lab/                 Editor lab for local development and e2e fixtures
e2e/                 Playwright tests against the built unpacked extension
decision/            Architecture Decision Records (ADRs)
scripts/             Live-site QA and Chrome Web Store screenshot generators
store/screenshots/   Store screenshots (1280×800)
```

Key design choices:

- **Pure engine first**: the Vim state machine works on a plain string + cursor in `src/engine/`, making it deterministic and testable without browser APIs.
- **Surface adapters**: adapters own text↔DOM mapping, selection, async queues and framework-specific write-back; the engine emits `replace`, `setCursor`, `select`, `enterInsert`, `yank`, `status`, etc.
- **Isolated ↔ MAIN world bridge**: a narrow synchronous bridge reaches page-realm APIs (React setters, Monaco, ProseMirror, Docs iframe events) without exposing extension logic to the page.
- **Native Insert mode**: the browser and site own typing, IME, spellcheck and undo-group semantics; the engine only intercepts Escape and optional Insert helpers.
- **Safe fallbacks**: unsupported editors stay untouched with a hint; dedicated drivers suspend to global scratch if their host protocol is unavailable.

More detail: [SPEC.md](./SPEC.md) · [DOCS.md](./DOCS.md) · [decision/](./decision/) · [src/engine/README.md](./src/engine/README.md)

## Development

Requirements: Node 22+, `pnpm` 10 (declared in `package.json`), Chromium/Chrome.

```bash
pnpm install
pnpm dev              # WXT dev build
pnpm build            # production build → .output/chrome-mv3
pnpm typecheck        # tsc --noEmit
pnpm test             # Vitest: engine + parity + settings + site rules + Docs/Notion planner (250 tests)
pnpm vim:parity       # differential engine checks against installed vim/nvim
pnpm test:e2e         # builds, then Playwright against lab + mock Docs/Notion (84 tests)
pnpm qa:live          # public live-site smoke (needs network)
pnpm store:screenshots # regenerate store/screenshots/*.png
pnpm zip              # store-ready archive in .output/
pnpm lab              # lab dev server at http://localhost:4173
```

Playwright uses `/usr/bin/chromium` when present; override with `CHROME_PATH`. The e2e suite launches Chromium headless with `--load-extension=.output/chrome-mv3`.

CI (`.github/workflows/ci.yml`) runs typecheck, unused-locals check, unit tests, e2e and `pnpm zip`. Releases are tag-driven via `.github/workflows/release.yml`.

## Testing & QA

- **Unit tests**: `src/**/*.test.ts` — pure engine, Vim/Neovim parity, settings, site rules, Notion planner, Docs fake driver.
- **E2E tests**: `e2e/*.spec.ts` — generic inputs, contenteditable, framework adapters, guards, chat rules, scratch, Google Docs fixture, Notion fixture.
- **Live-site QA**: [SITE_QA.md](./SITE_QA.md) has the manual matrix and `pnpm qa:live` smoke notes. Logged-in Google Docs / Notion manual checks are still required before store submission.
- **Keybinding parity**: [VIM_PARITY.md](./VIM_PARITY.md) records what matches Vim/Neovim and what is intentionally different.

## Known limitations

See [VIM_PARITY.md](./VIM_PARITY.md) for the current gaps. Notably not implemented yet:

- Viewport/screen commands: `H M L`, `zz/zt/zb`, `Ctrl-e/y`, shared `Ctrl-d/u/f/b` (Google Docs has page motions).
- Visual block mode (`Ctrl-V`), marks/jumps, macros (`q`/`@`), named/numbered/system registers.
- Indent/case operators (`>` `<` `g~` `gu` `gU`), replace mode `R`, `U`, `ZZ`/`ZQ`, visual dot-repeat.
- Regex search and Ex ranges/`:s///`; text-object counts.
- Vim Insert-mode control commands (`Ctrl-w`, `Ctrl-u`, `Ctrl-r`, etc.) — Insert mode is native by design.

Surface-specific limits:

- **Google Docs** uses a dedicated `DocsVim` subset (currently no `%`, `gv`, `gq`, visual text objects, visual `r`, counts on `D/C`, new visual transforms or insert counts).
- **Notion** uses the shared engine over block leaves; rich-text yanks are plain text and multiline code leaf edge cases remain.
- **Monaco** only works when the page exposes `window.monaco`; headless automation cannot drive Monaco's native Insert path (manual/live QA uses real Chrome).

## Privacy

No analytics, no telemetry, no accounts, no network requests, no page-content collection. Settings are stored in `chrome.storage.sync`; diagnostics are generated only on demand and never include typed text. See [PRIVACY.md](./PRIVACY.md).

Permissions:

- `storage` — save settings.
- `clipboardWrite` — optional yank copying, explicit diagnostics copy, and explicit scratch `:w`/`:wq` copy.
- `<all_urls>` — content script loads on web pages to check the site whitelist, show the manual global scratch shortcut, and attach the editor layer only on sites the user explicitly allows; scripts run locally.

No `chrome.debugger`, no clipboard read, no remote code.

## Documentation

- [SPEC.md](./SPEC.md) — specification and requirements
- [DOCS.md](./DOCS.md) — research notes and implementation history
- [VIM_PARITY.md](./VIM_PARITY.md) — Vim/Neovim keybinding audit and remaining gaps
- [decision/](./decision/) — architecture decision records
- [SITE_QA.md](./SITE_QA.md) — manual site QA matrix
- [STORE_LISTING.md](./STORE_LISTING.md) — Chrome Web Store listing notes
- [PRIVACY.md](./PRIVACY.md) — privacy policy
- [CHANGELOG.md](./CHANGELOG.md) — release notes
- [RELEASE_CHECKLIST.md](./RELEASE_CHECKLIST.md) — release checklist
- [src/engine/README.md](./src/engine/README.md) — engine/adapter contract

## License

MIT — see [LICENSE](./LICENSE).
