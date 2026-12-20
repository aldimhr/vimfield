# Research & Platform Notes

Companion to [SPEC.md](./SPEC.md). This file records what was researched, what the
platform actually allows, and where the evidence came from. Decisions derived from
these notes live in [decision/](./decision/).

Last updated: 2026-12-20

---

## 1. Prior art

| Project | Model | Notes |
|---|---|---|
| [Input Vim](https://github.com/matheuskieling/vim-input) / [store](https://chromewebstore.google.com/detail/input-vim/ijnjccfjbjpnhbinnalgaijocmogcepa) | In-place engine over `<input>`, `<textarea>`, `contenteditable` | Closest to this project. MIT, plain JS, MV3, ~46 KB, ~140 users, last update Mar 2026, README says no active maintenance. Its own limitations list: complex inputs unsupported, `type=number` unsupported, wrapped-line `j/k` partial, ChatGPT/Gemini intercept `o`/`O` (workaround `:e`), contenteditable partial. Architecture: `key-parser` state machine, `motion-resolver`, `vim-engine`, `input-handler` + `contenteditable-handler`, `overlay` (Shadow DOM badge/block cursor), `scratch-buffer`, `cursor-controller`, `focus-manager` with focus-steal detection, `page-escape-blocker` in MAIN world, `register`, `settings-manager`. |
| [wasavi](https://github.com/akahuku/wasavi) | Press `Ctrl+Enter` in a textarea → full virtual vi editor (overlay) with ex commands | Almost all vi commands, ex ranges/`:s`/`:sort`; Chrome/Firefox/Opera; Gmail blank-line bug; visual block open issue since 2015. |
| [wasmavi](https://github.com/cfoust/wasmavi) | Fork of wasavi with real Vim (`vim.wasm`) and MV3 | Asyncify build avoids `SharedArrayBuffer`/cross-origin isolation; Monaco support via editor API; requires Emscripten 3.1.8 and a Bun build. |
| [Vi Editing Mode / vi.js](https://github.com/mjl-/vijs) | Non-intrusive: inputs behave natively until `Esc` enters command mode | MIT. Documents core constraints: textarea exposes no selection visibility; JS has no access to native undo history; vi cursor sits on a character vs textarea caret between characters; only text/search/url/tel/password allow selection APIs; app `Esc` conflicts → `Ctrl+{`; Firefox reserves `Ctrl+[`; app-specific rich inputs unsupported. |
| [Vimput](https://chromewebstore.google.com/detail/vimput-modal-editing-in-c/hejgcmaencclflkfoibmfjcfopljnohh) | Intercepts keys, dispatches replacement (arrow/edit) key events | Claims to work where pages interpret arrow keys themselves (Docs, Notion, Sheets). Starts "off", enters insert on focus, `Alt+Q`/`Ctrl+Q` to return to normal. |
| [VimMotions](https://github.com/Ronxvier/VimMotions), [bvim](https://github.com/hzionn/bvim) | Small alpha engines | Alpha feature sets; acknowledge blank-line/caret issues and limited CJK. |
| [Surfingkeys](https://github.com/brookhong/Surfingkeys) | Page nav + ACE popup editor (`I`, `Ctrl-i`) | Reliable popup editing for input/textarea/select; `:w` / `Ctrl-Enter` writes back. |
| [Vimium](https://github.com/philc/vimium), [Vimium C](https://github.com/gdh1995/vimium-c/wiki/Trigger-commands-in-an-input-box) | Page navigation | Vimium C `editText` can run text commands on focused inputs; not a modal editor. |
| [cVim](https://github.com/1995eaton/chromium-vim), [vb4c](https://github.com/ninety-one/vb4c) | Page nav + external Vim server | `cvim_server.py` HTTP bridge; MV2-era. |
| [Firenvim](https://github.com/glacambre/firenvim), GhostText | Real Neovim in browser via native messaging | Full user config, but local install required. |
| [Surfingkeys `Ctrl-e` / Ghossty-ish tools] | Shortcut layer | Not modal. |

**Gap:** nobody maintains a robust in-place engine that handles framework editors and
canvas-era web apps. The market is small (Input Vim ~140 users), so this is a
"scratch your own itch + niche" project, not a mass-market one.

---

## 2. Web editing surfaces

### T1 — native form controls

- Text-like `<input>` types and `<textarea>` expose `.value`, `selectionStart`,
  `selectionEnd`, `setSelectionRange`, `select`.
- Chrome blocks selection APIs on `type=number`, `date`, etc. → out of scope.
- `textarea` gives no information about visual line wrapping; `j`/`k` on wrapped
  lines is approximate unless measured with a mirror element.
- Vim's cursor is "on" a character; a textarea caret sits between characters and has
  an extra end-of-line position. Motions must account for this (vi.js notes).
- Native undo/redo history is not readable from JS; an extension can only keep its
  own stack and avoid corrupting the native one (use native editing commands where
  possible, and treat an insert-mode session as one step).

### React / Vue / Angular controlled inputs

- React keeps a private value tracker on the element. Assigning `el.value` directly
  is reverted on the next render. The reliable pattern is the un-patched prototype
  setter plus a bubbling `input` (and `change`) event:

```js
const proto = el instanceof HTMLTextAreaElement
  ? HTMLTextAreaElement.prototype
  : HTMLInputElement.prototype;
Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, next);
el.dispatchEvent(new Event('input', { bubbles: true }));
el.dispatchEvent(new Event('change', { bubbles: true }));
```

- Vue `v-model` and Angular read the value from the `input` event, so the same helper works.
- The tracker/expando/editor instance lives in the **page's JS world**; isolated
  content scripts cannot see it. Use a `world: "MAIN"` script when needed.

### T2 — plain contenteditable

- `document.execCommand('insertText', false, text)` still works and is the most
  reliable editing primitive in Chrome; the deprecation notice has not been followed
  by a replacement implementation.
- `beforeinput`/`input` events are the modern event path; synthetic `InputEvent`s are
  ignored by some editors unless sent from the right world/sequence.

### T3 — framework editors

| Editor | What works | Source |
|---|---|---|
| ProseMirror / TipTap | `execCommand('insertText')` from isolated world (ProseMirror reconciles DOM via MutationObserver) | Gary Wu, Mar 2026 |
| Lexical | Dispatches commands from `beforeinput`; reverts unrecognized external DOM changes; plain typing lets browser edit DOM then reads `input` | Lexical docs / `LexicalEvents.ts` |
| Slate | `execCommand` writes DOM but NOT the Slate model (lands in zero-width span); needs MAIN world + `beforeinput` + selection established via real-looking mouse events | Gary Wu, Mar 2026 |
| Draft.js | React synthetic `onChange`; modern path via `beforeinput` from MAIN world; legacy requires fiber walk | Gary Wu |
| CodeMirror 6 | `beforeinput` from MAIN world (partial); editor transactions + native undo marking (Paste Typer) | Paste Typer, Gary Wu |
| Monaco | Not contenteditable; textarea-based input with its own model; use editor API via page instance (`setValue`, `executeEdits`) | wasmavi, Paste Typer |

**Insertion strategy that works across editors** (from Reticle's `insert-text.ts`):
focus and collapse selection → dispatch cancelable `beforeinput` (editors that own
input, e.g. Lexical/Slate, cancel it and apply to model) → if not canceled, call
`execCommand('insertText')` (fires `input`, observed by ProseMirror; note scripted
`execCommand` fires `input` with `cancelable:false` and no `beforeinput`) → fall back
to caret DOM write only where no native command exists.

### T4 — canvas / virtual editors

- Google Docs moved to canvas rendering in 2021. Extensions relying on DOM broke.
  Access now goes through undocumented internal structures (`kix-appview-editor`,
  hidden contenteditable for IME/clipboard, `kix` object), or Google whitelisting via
  `_docs_force_html_by_ext`. Long-lived community workarounds exist but are fragile.
- Realistic support: exclude by default, offer `:e` overlay, never claim in-place.

---

## 3. Chrome extension platform notes (MV3)

### Worlds

- **Isolated world** (default content script): full DOM access, tiny `chrome.*` slice
  (`storage`, `i18n`, `runtime` messaging, `dom`), strict extension CSP.
- **MAIN world** (`"world": "MAIN"` in `content_scripts` or `chrome.scripting`):
  shares page JS globals and DOM wrappers are from the page's realm; no `chrome.*`;
  page CSP applies; page can see and tamper with it.
- Bridge worlds with namespaced `CustomEvent` on `document` or prefixed data
  attributes; avoid a general `window.postMessage` → worker relay. Treat everything
  from the page as untrusted.

### Keyboard and events

- Synthetic `KeyboardEvent`/`InputEvent` dispatched from JS is `isTrusted:false`.
  Listeners run, but browser default actions (typing, paste) do NOT happen.
- Workarounds for default actions: `execCommand`, direct value + native setter,
  `beforeinput`/page-specific APIs. `wasmavi`, `Surfingkeys`, `Input Vim` all do
  text-level writes rather than keystroke synthesis.
- Only `chrome.debugger` + CDP `Input.dispatchKeyEvent` produces trusted input; it
  shows the "extension started debugging this browser" banner and is a heavy
  permission. Not suitable for an everyday typing layer (ADR-0008).
- Content-script capture listeners on `document` see keys before page handlers;
  `preventDefault()` + `stopPropagation()` claims a key. Sites may also register in
  capture phase or on `window`, so registration timing/phase matters.
- `all_frames: true` is required: `keydown` is delivered only to the focused frame.
  Each frame pays the listener cost.
- `event.isComposing` / `keyCode === 229` must be ignored by modal handlers.

### APIs and permissions

- `chrome.storage.sync` for settings; content scripts can read it directly.
- Clipboard: `y`/`p` should default to internal register; OS clipboard requires
  `clipboardRead`/`clipboardWrite` (or `navigator.clipboard` with focus + user
  gesture) and should be opt-in.
- `chrome.commands` is only for extension-level shortcuts (toggle on/off), not
  in-field editing keys.
- `userScripts` API (Chrome 120+, per-extension "Allow User Scripts" toggle since
  Chrome 138) is for user-provided code; not needed for our own shipped scripts.
- Host permissions for `<all_urls>` trigger the "read and change all your data"
  install warning. Could start with `activeTab`/optional hosts, but an
  always-on editor needs broad host access. Be honest in the privacy policy.
- Restricted pages where scripts never run: `chrome://*`, Web Store, other
  extensions' pages, PDF viewer, New Tab Page. `about:blank`/`srcdoc` frames do run.

### Service worker

- Ephemeral (~30 s idle), no DOM. Keep it minimal: install defaults, maybe commands.
  Register listeners at top level. Do not keep editor state there.

### Manifest V3 constraints

- No remotely hosted code; no `eval` in extension pages/content scripts.
- MV2 is gone from stable Chrome (disabled July 2025). Target MV3 only.
- Firefox 128+ supports `world: "MAIN"` in content scripts/`scripting`; Firefox MV3
  parity is a later milestone.

---

## 4. Cross-cutting hazards

### IME / CJK / Vietnamese

- With a CJK IME active in normal mode, key presses start composition (`key: "Process"`)
  and land as syllables instead of commands. `@replit/codemirror-vim` users hit this;
  the fix in ZenNotes' `vim-ime-guard` is to make the surface non-editable and
  focusable with `tabindex` outside insert mode, then restore editability on insert.
- `ved` architecture: never disturb an active composition; let it finish, then restore
  the pre-composition document if it started in normal mode.
- Grapheme clusters (emoji, combining marks, Indic/Arabic) break naive
  `value[selectionStart]` logic — use `Intl.Segmenter`.
- Chromium has open IME bugs around composition near emoji/combining marks; don't add
  to them by mutating DOM mid-composition.

### Escape and focus

- `Esc` is overloaded by sites (close modals, dismiss autocomplete). Firefox
  intercepts `Ctrl+[` as Back; `Ctrl+{` is an alternative.
- Chrome's native autocomplete/datalist UI can swallow `Esc` and blur the input
  (Google Search, GitHub). Input Vim detects focus loss and refocuses.
- In Normal mode, `Esc` should be a no-op (not blur); leaving is `:q`.

### Undo

- Browser/site undo history is opaque. Normal-mode edits go on an extension-side
  per-element stack; Insert-mode typing uses native editing so native undo still
  works, and the extension groups the whole insert session as one step when it
  records history (vi.js approach).

### Site-hostile editors

- Chat apps (ChatGPT, Gemini) treat `Enter` (and in Input Vim's report, `o`) as send.
  Rules: never auto-insert newline via Enter in normal mode; map `o`/`O` at text
  level; offer `:e`; allow per-site pass-through overrides.

---

## 5. Phase 0 spike results

Verified in Chromium 159 against `lab/` by `e2e/writeback-spike.spec.ts`
(18 passing tests). The spike runs in the page's main world via
`page.evaluate`; isolated-world behaviour is re-verified in Phase 2 once the
extension content script exists.

| Surface | Verified write-back path | Observed constraints |
|---|---|---|
| `<input>` text/password | `focus()` → `setSelectionRange(start, end)` → `execCommand('insertText', false, text)` | Updates `.value`; selection collapses to end of inserted text. Fires `input` (`inputType: insertText`) only — **no `beforeinput`**. Native undo stack is preserved (Phase 2 will confirm). |
| `<input type=number>` | none | `selectionStart` is `null`; `setSelectionRange` throws `InvalidStateError`. Out of scope (SPEC §7.1). |
| `<textarea>` | same as input | Works across newlines; fires `input:insertText`. |
| Wrapped `<textarea>` | n/a | Selection API is logical offsets only. No API maps a logical offset to a visual row; `scrollHeight > clientHeight` confirms wrapping but Phase 2 needs a mirror element for `j`/`k`. |
| React controlled input | **naive** `el.value = x` + `input` → DOM shows x but React state unchanged (reverts on next render). **Prototype setter** (`HTMLInputElement.prototype` `value` descriptor) + bubbling `input` → state updates. | The prototype setter is mandatory. React internals live in the page world, so the isolated content script delegates to a MAIN-world helper. |
| Plain `contenteditable` / `plaintext-only` | `focus()` → DOM `Range` selection → `execCommand('insertText')` | Fires `input:insertText`; paragraph structure preserved. |
| ProseMirror | DOM selection → `execCommand('insertText')` | Updates `view.state.doc` and DOM. ProseMirror reconciles via DOM observation, so no PM API needed for text edits. |
| Lexical | Root must have `contenteditable="true"` (vanilla setup). `focus()` → DOM selection → cancelable `beforeinput` then `execCommand('insertText')` (or `execCommand` alone) | Model updates after a tick (~120 ms wait in test). `beforeinput` alone does nothing; Lexical does not cancel our `beforeinput` and accepts the execCommand result. Dispatch an `InputEvent('input')` also worked, but `beforeinput` + `execCommand` is the chosen recipe. |
| Slate | `execCommand` **alone does not update the model** (model stays `first paragraph…`, DOM desyncs). Working path: focus → synthetic `mousedown`/`mouseup`/`click` to settle selection → DOM selection → cancelable `beforeinput` with `inputType: insertText`, `data` | Slate **cancels** `beforeinput` (`dispatchEvent` returns `false`) and applies the edit to its own model. Adapter must treat a cancelled `beforeinput` as success and skip `execCommand`. |
| CodeMirror 6 | DOM selection → `execCommand('insertText')` works; `view.dispatch({ changes: { from, to, insert } })` is the precise path | CM reconciles the DOM edit. Adapter will prefer transactions for exact ranges and undo grouping. |
| Monaco | Not contenteditable (`isContentEditable === false`); has a hidden `<textarea>`; `editor.executeEdits('source', [{ range, text }])` updates the model | Needs the editor instance via a MAIN-world/Monaco hook; generic DOM write-back cannot work. |
| Input in shadow DOM | same as T1, found via `shadowRoot.querySelector` | Content script element detection must use `event.composedPath()[0]` and walk shadow roots. |
| Input in same-origin iframe | same as T1 | Requires `all_frames: true` in the manifest. |

## 5b. Phase 1 engine decisions

The pure engine lives in `src/engine/`; its adapter contract, command list,
supported keys and documented deviations are in
[`src/engine/README.md`](./src/engine/README.md). Notes worth remembering:

- Offsets are UTF-16 code units (DOM-compatible); motion/edit steps use
  `Intl.Segmenter` grapheme boundaries.
- The shell (buffer, cursor, registers, undo stack, command line) belongs to the
  engine; adapters only apply `EngineCommand`s and call `finishInsert` /
  `syncFromField` at the right moments.
- Normal-mode cursor sits on a character; after `finishInsert` the cursor lands on
  the character before the caret (Vim behaviour). Insert sessions are grouped as a
  single undo step and a single dot-repeat change; typed text for `.` is recovered
  by diffing the field text before/after the insert session.
- Keystroke logging for `.` records emitted command keys (operator + motion digits
  + find/object char) plus the leading count separately, so a count before `.`
  replaces the recorded count.

## 5c. Phase 2 implementation notes (Tier 1 MVP)

Verified end-to-end with the unpacked extension in Chromium
(`e2e/extension-mvp.spec.ts`, 15 tests) plus 198 unit tests.

- **Eligibility:** `input` types `text`, `search`, `url`, `tel`, `password` and
  `textarea`; `disabled`/`readOnly` skipped. Confirmed Chrome returns `null` /
  throws `InvalidStateError` for selection APIs on `type=email`, so email (like
  number/date) is a documented non-goal for in-place editing.
- **Replace strategy:** try the MAIN-world React path first; otherwise
  `setSelectionRange(from,to)` + `execCommand('insertText', text)` (or
  `execCommand('delete')` for deletions) and verify the value equals the expected
  string; fall back to the prototype value setter + `InputEvent('input')`.
  `execCommand` keeps the browser undo stack alive for plain/Vue/Angular fields.
- **React bridge:** isolated world dispatches `vi-binding-ext:react-set-value`
  (`CustomEvent`, cancelable, composed) on the field element. The MAIN-world
  script detects React via `__reactProps$`/`__reactFiber$` own keys on the node,
  calls the un-patched prototype value setter, dispatches a bubbling `InputEvent`,
  then calls `preventDefault()` to tell the isolated side it handled the edit.
  Verified React state stays in sync through change, delete, undo and append.
- **Caret geometry:** input/textarea expose no caret coordinates, so a hidden
  mirror `<div>` in a Shadow DOM host (off-screen, page CSS cannot reach it)
  clones the field's font/box styles, renders text with a marker `<span>` at the
  cursor offset and maps the marker rect back through field rect, border and
  scroll offsets. Powers the block cursor and vertical `j`/`k` checks.
- **Overlay:** single fixed host per frame with an open shadow root and a
  constructable stylesheet (`adoptedStyleSheets`, unaffected by page CSP
  `style-src`). Contains mode badge, block cursor, pending/cmdline/note bar,
  yank flash ring and a bell outline. Host is created lazily on the first
  supported focus so non-whitelisted/non-editable pages get no injected DOM.
- **Session lifecycle:** `focusin` (piercing open shadow roots via
  `deepActiveElement` / `composedPath`) schedules attach on the next task so the
  browser can place the caret first; `focusout` disposes. A capture-phase
  `keydown` on `window` routes keys to the active session. `:q` disposes the
  session and remembers the element in a `WeakSet` until it loses focus.
  `selectionchange` and `input` resync the engine after external caret moves or
  value changes (guarded by an `applying` flag while commands run).
- **Shared state:** register holder lives at frame scope so yank/delete in one
  field can be pasted in another. Undo stack is per focus (per element while
  focused), matching the engine design.
- **Settings:** `chrome.storage.sync` key `settings` = `{ enabled, startMode,
  allowedSites }` (originally `excludedSites`; switched to a whitelist in
  Phase 11 — see §5l); content script listens to `chrome.storage.onChanged` for
  live attach/detach. Whitelist entries accept glob URLs (`*://github.com/*`),
  bare hostnames (`github.com`), and `*.example.com`. System clipboard sync, tab
  width, indent helpers and bracket matching were deferred in Phase 2; clipboard
  copy shipped in Phase 5 and the insert helpers in Phase 6 (see §5f/§5g).
- **Popup:** enable toggle, start mode select, "This site" toggle (hostname
  pattern), allowed-list add/remove. Opened as a tab in tests the active-tab
  lookup resolves to the popup itself, so the "This site" button is exercised
  manually; whitelist behaviour itself is covered via storage + content e2e.
- **Known Phase 2 limits:** no contenteditable/framework adapters yet (Phase 3/4),
  no focus-steal guard, no IME non-editable guard, no diagnostics panel, wrapped
  `j`/`k` still logical-line based, no visual-block, no `:e` scratch overlay.

## 5d. Phase 3 implementation notes (contenteditable + guards + scratch buffer)

Verified end-to-end with the unpacked extension in Chromium
(`e2e/phase3-guards.spec.ts`, 8 tests; 41 e2e + 198 unit tests total).

- **Contenteditable text map (`src/adapters/contenteditable-map.ts`):** builds
  a plain-string model where text nodes contribute data verbatim (literal `\n`
  included), block elements (`p`, `div`, `li`, ...) separate lines, `<br>`
  contributes a line break, and a lone placeholder `<br>` inside a block is an
  empty line. Every text segment and newline records DOM points before/after so
  offsets convert to DOM Ranges (`offsetToPoint` / `rangeFor`) and DOM selection
  points convert back (`pointToOffset`, with element-boundary neighbour
  fallbacks and empty-block mappings).
- **Contenteditable edits:** native DOM Selection + `execCommand('insertText')`
  (or `delete` for empty replacements). Chrome splits `\n` into blocks, merges
  blocks when deleting across paragraphs, and keeps its own undo stack; the
  adapter verifies the resulting model text equals the expected text and falls
  back to rebuilding simple block content only on mismatch.
- **Whitespace guard:** with `white-space: normal`, Chrome drops a leading space
  when typing at the start of a block (e.g. after `cw` on the first word). The
  adapter temporarily sets `white-space: pre-wrap` on the host in Insert mode
  (`beginInsert`/`endInsert` hooks) and restores the original inline style on
  exit/dispose.
- **Caret geometry:** contenteditable uses Range geometry directly (selecting
  the grapheme at the cursor, collapsed-range fallback, computed line-height
  fallback); input/textarea keep the mirror method.
- **Framework editors stay native in Phase 3:** `resolveEditableTarget` climbs
  to the outermost contenteditable host and rejects hosts matching
  `.ProseMirror`, `.cm-content`, `.cm-editor`, `[data-lexical-editor]`,
  `[data-slate-editor]`, `.monaco-editor`. Their adapters land in Phase 4.
- **Scratch buffer (`:e`):** `VimEngine` now emits `write` before `status
  "written"` (`:w`) or `leave` (`:wq`/`:x`). `Session` calls `onWrite` for
  `write` and `onScratch` for `scratch`. `ScratchBuffer` renders a modal panel in
  its own shadow root (backdrop + header + plain textarea + footer mode/status),
  runs a normal `Session` with `InputTextareaAdapter` and shares the frame
  register. Opening disposes the source session; `:w` applies text to the source
  field through its adapter (temporary focus is restored for contenteditable),
  `:q`/`:q!`/`:wq`/close return focus to the source field, which re-attaches a
  fresh session with the updated text. Rich formatting is flattened to plain
  text on write-back (documented trade-off). Own UI hosts
  (`data-vib-overlay`, `data-vib-scratch`, `data-vib-mirror`) are ignored by
  focus routing.
- **Focus-steal guard:** `Session` tracks outside `pointerdown`s for a 700 ms
  window. On `focusout` with no `relatedTarget` (or body/html), no pointer
  gesture and document still focused, `maybeGuardBlur` treats the blur as an
  implicit Escape (finish Insert / exit Visual / cancel pending), refocuses the
  field and restores the cursor instead of disposing. Intentional clicks (any
  pointerdown outside, or focus moving to another element) still blur normally.
- **IME guard:** Normal/Visual modes consume `isComposing` / keyCode 229 keydowns
  and ignore `input`/`selectionchange` while a composition is active; if a
  composition still starts and ends, the field is reverted to the engine's
  baseline text (`diffReplace`) and cursor. Insert mode passes compositions
  through natively (Escape only exits after composition ends). Limitation:
  `Process` keys are not mapped to Vim motions via `event.code`, so users with a
  CJK IME active in Normal mode should switch input language or stay in Insert;
  nothing is corrupted.
- **MAIN-world helper hardening:** payload fields are validated (`from`/`to`
  finite numbers, `text` string <= 1 MB), offsets clamped, targets must be
  connected, enabled, writable React-controlled inputs/textareas (shadow-root
  active element supported); non-matching events are left unprevented so the
  isolated side falls back to native editing.

## 5e. Phase 4 implementation notes (framework adapters, chat rule, T4 hints)

Verified end-to-end with the unpacked extension in Chromium
(`e2e/phase4-adapters.spec.ts`, 9 tests; 49 e2e + 198 unit tests total).

- **Detection & routing:** `resolveEditableTarget` resolves inputs/textareas,
  plain contenteditable hosts, and framework roots (`.ProseMirror`,
  `[data-lexical-editor]`, `[data-slate-editor]`, `.cm-content`, `.monaco-editor`
  via the hidden `.inputarea` textarea). `createAdapter` picks:
  - ProseMirror/TipTap → `ProseMirrorAdapter` (async queue over DOM edit primitives)
  - Lexical → `LexicalAdapter` (microtask async queue)
  - Slate → `SlateAdapter` (frame-paced async queue)
  - CodeMirror 6 → `ContentEditableAdapter` on `.cm-content` (CM reconciled
    execCommand edits cleanly in testing)
  - Monaco → `MonacoAdapter` over the MAIN-world bridge
  - Draft.js (`.DraftEditor-root` / `[data-contents="true"]`) → Tier 4: no
    in-place adapter, hint toast, editor stays native.
- **Synchronous MAIN-world bridge:** isolated side dispatches
  `vi-binding-ext:bridge` (`{ id, method, params }`, cancelable, composed) on the
  target element; the MAIN-world helper validates/executes and synchronously
  dispatches `vi-binding-ext:bridge-response` (`{ id, ok, result }`) back on the
  same element before calling `preventDefault()`. Methods:
  `monaco:probe|state|replace|set-selection|focus|caret-rect`,
  `pm:text` (`pmViewDesc.node.textBetween(0, size, '\n', '\n')` — a structural
  text signature including block separators), and
  `dom:beforeinput` (page-realm `InputEvent` dispatch, returning `{canceled}`).
  Results are validated/clamped; unknown methods fail with `ok:false`.
- **Async adapter queue (`AsyncContentEditableAdapter`):** engine stays
  authoritative; `replace` updates a logical text shadow immediately and queues
  primitive tasks (`delete`, `insert-text`, `newline`, `cursor/selection`) whose
  offsets are relative to the evolving intermediate text. After every task the
  base polls the DOM map until it matches `expectedAfter`, then runs an optional
  `afterEdit(expected)` hook. The queue drains before native Insert typing is
  released: `Session` checks `adapter.isBusy()`, buffers printable keys and
  defers Escape, then applies buffered text via `adapter.replace` when
  `setOnSettled` fires. Cursor tasks re-apply the selection after one settle tick
  so framework renders/selection effects cannot steal it.
- **ProseMirror specifics:** PM's DOMObserver flushes on a ~20 ms timer; editing
  again before flush corrupts its reconciliation. Also PM mis-parses a scripted
  delete that starts inside one paragraph and ends in another (it re-inserts the
  removed block's text). Mitigations: the async queue; `afterEdit` polls
  `pm:text` until the PM document matches the expected intermediate text;
  `deleteSteps` decomposes multi-paragraph deletions into same-block text
  deletions (right to left) followed by one-at-a-time boundary deletions; text
  insertion keeps `\n` in a single `execCommand('insertText')` so Chrome splits
  paragraphs itself. Content map normalizes NBSP (`\u00a0`) to a regular space
  (same UTF-16 length) because PM serialises layout spaces as `&amp;nbsp;`.
  PM's pending selection re-application is handled by Session's
  programmatic-selection guard (`selectionDrift` capability).
- **Lexical specifics:** Lexical updates its model/DOM after a microtask. Text
  insertion uses `execCommand('insertText')` (Lexical reconciles via input);
  deletions and newlines dispatch cancelable `beforeinput`
  (`deleteContentBackward`, `insertParagraph`) through the MAIN-world bridge;
  managed linebreak `<br data-lexical-managed-linebreak>` placeholders are
  ignored by the content map. The queue settles via microtasks (no frame wait).
- **Slate specifics:** Slate ignores `execCommand` and applies edits only from
  cancelable `beforeinput` events. Selection changes need a frame to reach
  Slate's internal selection before `beforeinput` (`deleteContentBackward` for
  ranges incl. cross-paragraph, `insertText`, `insertParagraph` for newlines).
  DOM updates are React renders (~a frame), so the queue is frame-paced and polls
  `expectedAfter`. Slate's zero-width placeholder text (`\uFEFF`) and
  `[data-slate-zero-width]` `<br>` are treated as empty-line caret anchors, not
  content. Works with fast scripted typing thanks to Session's insert buffering.
- **Monaco specifics:** operations use the page-global
  `window.monaco.editor.getEditors()` (AMD-loaded pages, or ESM bundles that
  attach `window.monaco`; the lab exposes it). Bridge maps UTF-16 offsets
  through `model.getPositionAt/getOffsetAt`, edits via `editor.executeEdits`,
  selection via `editor.setSelection(new Selection(...))`, caret rect via
  `getScrolledVisiblePosition` + font info, focus via `editor.focus()`. Insert
  mode is native through Monaco's hidden textarea. If no global Monaco API /
  editor instance is found the probe fails and the field stays native.
  Scratch write-back refocus uses the source adapter (`sourceAdapter.focus()`)
  because a Monaco host element itself is not focusable.
- **Chat composer rule (`src/shared/site-rules.ts`):** known chat hosts plus
  selectors `#prompt-textarea`, `[data-testid="prompt-textarea"]`,
  `[data-testid="chat-input"]` get `blockNormalEnter`: Enter in Normal/Visual
  mode is swallowed instead of letting the site send the message. `o`/`O` only
  insert newlines at text level (no synthetic Enter key), so they never trigger
  send; Insert-mode Enter still passes through.
- **Tier 4 hints:** hidden/off-screen editable helpers (e.g. Google Docs
  `.docs-texteventtarget`, zero-size contenteditable), custom non-editable
  `role="textbox"` widgets, and Draft.js show a transient bottom-center toast
  ("not supported in place — use :e from a regular text field"); the editor
  stays native. Draft.js was tried with the generic DOM adapter and synthetic
  `beforeinput`: its model ignored synthetic events and desynced/duplicated
  text under DOM edits, so it is deliberately Tier 4 until a dedicated adapter
  exists.
- **Scroll-into-view:** focused input/textarea `setCursor` measures the caret
  mirror rect and adjusts `scrollTop`/`scrollLeft` so the block cursor stays
  visible (verified on a long textarea). Wrapped-line `j`/`k` still follow
  logical lines (unchanged; remains a documented limitation).
- **Session selection-drift guard:** for adapters with
  `capabilities.selectionDrift`, a selectionchange within 150 ms of our own
  cursor command that was not preceded by a pointerdown inside the field is
  treated as framework drift: the engine cursor wins and the selection is
  re-asserted on a timer. User clicks always win (pointerdown timestamp).

## 5f. Phase 5 implementation notes (1.0 polish, options, packaging)

Verified end-to-end with the unpacked extension in Chromium
(`e2e/phase5-polish.spec.ts`, 5 tests; 54 e2e + 209 unit tests total).

- **Settings model:** `{ enabled, startMode, allowedSites, clipboardSync,
  textWidth }` (originally `excludedSites`; see §5l), sanitized on every
  load/save (`textWidth` integer clamped 10–500, default 80; `clipboardSync`
  default false). Existing older stored objects upgrade transparently via
  defaults.
- **Options page:** `entrypoints/options/index.html` (WXT options entrypoint;
  `wxt.open_in_tab` meta makes `options_ui.open_in_tab` true). Full-width page
  with settings (enabled, start mode, clipboard copy, reflow width, allowed-site
  whitelist), compatibility notes, privacy statement and the key reference
  rendered from `src/shared/key-reference.ts` (safe DOM creation, no innerHTML).
- **Popup additions:** "Copy yanks to clipboard" toggle, "Key reference &
  settings" (`chrome.runtime.openOptionsPage()`), and "Copy diagnostics"
  (queries the active tab's content script with `{type:'vib:diagnostics'}`,
  formats JSON, copies to clipboard when possible; errors gracefully on
  restricted/extension pages).
- **Diagnostics:** content script tracks the last focused field summary
  (`supported`, `adapter` kind, `field` descriptor such as `input[type=text]` or
  `div.ProseMirror`, capabilities, current mode, active flag, URL, frame role,
  or Tier 4 `reason`). Adapter kinds are stable string properties
  (`input-textarea`, `contenteditable`, `prosemirror`, `lexical`, `slate`,
  `monaco`). No typed text is included. Mode updates on key handling; sessions
  mark entries inactive when disposed/released.
- **`:help`:** engine's existing `help` command now calls `Session.onHelp`,
  which sends `{type:'vib:open-help'}` to the service worker; the worker calls
  `chrome.runtime.openOptionsPage()`. Inside the scratch buffer `:help` opens
  the same page. Fallback note if messaging is unavailable.
- **Clipboard sync:** manifest adds `clipboardWrite` (no read permission).
  When enabled, session yank/delete events call
  `navigator.clipboard.writeText(register.text)` (best-effort, errors ignored);
  paste still uses the internal register. No install-time warning for
  `clipboardWrite`; no clipboard read access is requested.
- **Reflow (`gq`) in the engine:** pending `gq` accepts `q` (current
  line(s) with count), a motion (via the standard motion resolver + range
  computation) or a text object (`gqip`, `gqap`). `reflowText` walks consecutive
  non-blank lines as paragraphs (blank lines preserved), collapses runs of
  whitespace to single spaces between words, wraps to `textWidth`, and copies
  the first line's indentation to every wrapped line. The edit is one undo
  snapshot and one dot-repeat change; cursor lands on the first non-blank of the
  formatted block. `:set tw=N` / `:set textwidth=N` updates the per-session
  width (message `textwidth=N`); unknown options report
  `E518: Unknown option: …`.
- **Toggle case (`~`):** toggles up to count graphemes on the current line (via
  `Intl.Segmenter`), moves the cursor after the toggled run, is undoable and
  dot-repeatable; non-letter-only runs ring the bell without editing.
- **Icons & packaging:** icons 16/32/48/96/128 generated from a small SVG
  (dark rounded square, blue cursor bar, "vi") into `public/icon/`; manifest
  version 1.0.0 with `icons` and `action.default_icon`. Repository adds
  `LICENSE` (MIT), `PRIVACY.md` and `STORE_LISTING.md` (short/detailed
  description, permission justifications, reviewer steps). `pnpm zip` produces
  the Chrome Web Store archive in `.output/`.
- **Known limits at 1.0 (pre-Phase 6):** Draft.js is Tier 4; wrapped-line `j/k`
  used logical lines (fixed in Phase 6); Monaco requires `window.monaco`;
  visual block / macros / marks are roadmap; clipboard sync is write-only.

## 5g. Phase 6 implementation notes (Chrome hardening & coverage)

Verified end-to-end with the unpacked extension in Chromium
(`e2e/phase6-hardening.spec.ts`, 10 tests; 64 e2e + 217 unit tests total).
Firefox parity was explicitly dropped by the project owner; the focus is the
Chrome build.

- **Wrapped visual lines (6B):** the pure engine gained an optional
  `verticalMove` hook (`VimEngineOptions.verticalMove` / `MotionContext`);
  `j`/`k`/`gj`/`gk` ask it first and fall back to logical lines when it returns
  `null`. `InputTextareaAdapter` measures soft-wrapped rows with the existing
  off-screen caret mirror (`computeVisualRows`), caching by text + client
  width; `ContentEditableAdapter` measures rows with Range geometry per
  grapheme (`computeContentVisualRows`), caching similarly. Both use the shared
  `moveAcrossVisualRows` helper: the preferred column is an x coordinate in the
  field content box, carried across moves, so moving through short/long wrapped
  rows restores the original column. Adapter hook results mark the motion
  linewise (so `dj` still deletes the logical line, matching Vim). Oversized
  text (>20k chars) and unlaid-out fields fall back to logical lines.
- **Contenteditable caret fallback:** `caretRectFromContent` now uses the
  enclosing block's box for collapsed carets in empty blocks instead of the
  root origin, which keeps blank lines positioned during visual-row moves.
- **Shadow DOM & iframe coverage (6A):** the lab gained contenteditable inside
  an open shadow root (`lab/src/editors/ShadowEditable.tsx`), contenteditable
  inside `lab/iframe.html`, and ProseMirror inside `lab/framework-frame.html`
  (added as a Vite build input alongside `iframe.html`). Existing
  `deepActiveElement`/`composedPath` handling covers the shadow-root cases;
  each frame gets its own content script, overlay and MAIN-world bridge.
  Two iframe-specific races were found and fixed by the new e2e: (1) clicking
  from a top-frame session into an iframe did not reach the top frame's
  `pointerdown` listener, so the focus-steal guard treated the blur as an
  autocomplete steal and refocused the top field; `maybeGuardBlur` now ignores
  blur when `relatedTarget`/`document.activeElement` is an `HTMLIFrameElement`.
  (2) `tabs.sendMessage` broadcasts `vib:diagnostics` to every frame, and an
  idle frame with `lastDiagnostics = null` could answer first; each content
  script now answers only when it owns focus (not a child-frame holder and
  either `document.hasFocus()` or an active session), and diagnostics are
  published before the session render makes the badge visible.
- **ProseMirror fast-sequence race fix:** when a motion (e.g. `gg`) was followed
  immediately by an operator (`dw`), the queued edit could run while
  ProseMirror was still reconciling the DOM selection, merging paragraphs.
  `AsyncContentEditableAdapter` now has a `selectionNeedsSettle()` hook
  (enabled for ProseMirror) so selection commands go through the async queue
  and coalesce consecutive cursor tasks. The cursor task only re-asserts the
  DOM selection if the editor actually moved it; a redundant selection write
  itself caused the race. Phase 4 tests still pass with this change.
- **Site rules (6A):** `src/shared/site-rules.ts` now also flags messaging
  hosts where Enter sends (`discord.com`, `slack.com`, `whatsapp.com`,
  `telegram.org`, `teams.microsoft.com`, `messenger.com`, `linkedin.com`,
  `instagram.com`) and Slack/Quill selectors (`[data-qa="message_input"]`,
  `.ql-editor[contenteditable="true"]`). Notion (`notion.so`/`notion.site`) and
  Google Docs/Sheets/Slides contenteditable surfaces stay native with an
  explicit `:e` hint; ordinary inputs on those hosts remain T1. Unit tests
  cover host rules; e2e covers the selector rule with a Slack-like composer.
  `SITE_QA.md` records the manual real-site smoke matrix and triage steps.
- **Insert-mode helpers (6C, opt-in):** new settings `expandTab` (default
  false), `tabWidth` (1–8, default 2), `autoIndent` (default false) and
  `autoCloseBrackets` (default false), sanitized with the rest of the settings
  and editable in the options page. `Session.handleInsertAssist` only touches
  `input-textarea` and `contenteditable` adapters (so async rich editors keep
  native typing): Tab inserts spaces to the next tab stop (or indents selected
  lines); Enter inserts a newline plus the current line's leading whitespace
  unless `blockNormalEnter` marks the field as a chat composer (Insert Enter
  must still send there); bracket/quote keys insert pairs, wrap a non-empty
  native selection, skip over an existing closer/quote, and quotes only
  auto-close at word boundaries. Helpers are preserved across scratch-buffer
  sessions too.
- **Release engineering (6D):** `.github/workflows/ci.yml` runs typecheck,
  unused-locals typecheck, unit tests, e2e (installing Playwright Chromium)
  and `pnpm zip`, uploading the zip artifact. `.github/workflows/release.yml`
  runs on `v*` tags and attaches the zip to a GitHub release. Added
  `CHANGELOG.md`, `RELEASE_CHECKLIST.md`, `SITE_QA.md`; `package.json` declares
  `packageManager: pnpm@10.18.3`. Overlay already honours
  `prefers-reduced-motion`; popup/options have `:focus-visible` outlines.
- **Live-site smoke & store assets (release prep):** `scripts/live-site-qa.mjs`
  (`pnpm qa:live`) verifies real public pages with the unpacked extension —
  ProseMirror basic example, Lexical playground, Slate rich-text example,
  CodeMirror try, Quill demo, Monaco playground (Normal edits; headless cannot
  drive Monaco's Chrome EditContext native Insert typing), plus Wikipedia,
  DuckDuckGo and GitHub search fields. 9/9 passed on 2026-12-19 (results table
  in `SITE_QA.md`). `scripts/store-screenshots.mjs` (`pnpm store:screenshots`)
  serves the built lab, loads the extension at 1280×800 and writes five store
  screenshots to `store/screenshots/` (normal mode, ProseMirror, scratch buffer,
  options settings, options key reference). Account-only sites (AI chat,
  messaging, Gmail, Notion/Docs, logged-in code editors) remain manual.
- **Still roadmap at 1.0:** visual block, `H M L`, `Ctrl-D/U`, `zz`, `gn`,
  incremental search highlight, custom keymaps, marks/macros, `:s///`, OS
  clipboard paste (clipboard sync remains copy-only), Monaco without
  `window.monaco`, Draft.js in place.

## 5h. Phase 7 implementation notes (universal scratch + Docs/Word Online hints)

Verified end-to-end with the unpacked extension in Chromium
(`e2e/phase7-universal-scratch.spec.ts`, 6 tests; 70 e2e + 219 unit tests
total). Version remains 1.0.0 (pre-submission) and permissions remain
`storage` + `clipboardWrite` + `<all_urls>`.

- **Global scratch triggers:** manifest `commands['open-scratch']` with suggested
  `Alt+Shift+E` (`Command+Shift+E` on mac; customizable at
  `chrome://extensions/shortcuts`). `entrypoints/background.ts` handles
  `chrome.commands.onCommand` and sends `{type:'vib:open-scratch'}` to the active
  tab's top frame (`frameId: 0`) for http(s) pages. The content script also has a
  capture-phase keydown fallback for the default combo (Alt/Meta+Shift+E) so the
  shortcut works even when the manifest command isn't delivered/assigned; both
  paths open the same scratch and dedupe by focusing an existing scratch. The
  popup gained an **Open Vim scratch** button (`#open-scratch`) with the same
  message, closing on success and showing an unavailable status on extension/
  restricted pages. Global scratch opens when the extension is enabled and works
  on non-whitelisted sites (manual action, clipboard-only); it is blocked when
  disabled globally.
- **Field-backed vs global scratch:** `openGlobalScratch()` in
  `src/content/main.ts` first reuses the existing field-backed behavior when a
  session or resolved supported field is active (prefill whole field, `:w`/`:wq`
  direct write-back and refocus — same as `:e`). Otherwise it opens the
  clipboard-mode scratch, capturing `window.getSelection().toString()` (or an
  input/textarea selection slice) before the overlay takes focus; no page body
  scraping and no clipboard read permission. Header hint changes to
  `:w copy · :wq copy & close · :q! discard`; header aria-label is
  `Vim scratch editor`.
- **Clipboard copy/write semantics:** `src/content/clipboard.ts` copies
  synchronously from the keydown gesture using a temporary offscreen textarea +
  `execCommand('copy')` (marked `data-vib-clipboard` as own UI so focusin never
  attaches a Vim session). `ScratchBuffer` restores its textarea focus/selection
  after copy and reports `copied: true` on close when `:wq`/`:x` copied.
  `SessionOptions.onWrite` now returns `false` (abort remaining commands and show
  failure note, so `:wq` stays open with text intact), a string (override the
  engine's `'written'` status, e.g. `copied — press Ctrl+V`), or `void` (default
  field behavior). On successful global `:wq`/`:x`, main restores best-effort
  focus to the previously active element and shows the page toast
  `Copied — press Ctrl+V to paste into the document.`; `:w` stays open and shows
  the status in the footer; `:q!`/`:q` closes without copying.
- **Docs/Word/T4 hints:** `src/shared/site-rules.ts` defines
  `SCRATCH_SHORTCUT_LABEL = 'Alt+Shift+E'` and `scratchFallbackHint(subject)`:
  `"<subject> — press Alt+Shift+E (or use the popup's Open Vim scratch) to edit
  in the scratch buffer, then paste back with Ctrl+V."` Google Docs/Sheets/Slides,
  Notion and the new Word Online hosts (`word.cloud.microsoft`, `word.office.com`,
  `word-edit.officeapps.live.com`, `word.officeapps.live.com`) use it;
  `field-utils.ts` uses it for canvas helpers, Draft.js, hidden editable helpers
  and custom textboxes. Broad `office.com`/`sharepoint.com` rules are
  intentionally avoided so Outlook/SharePoint rich fields are not downgraded.
  `handleFocusIn` falls back to the host rule hint for non-interactive canvas/
  editor targets on unsupported hosts (e.g., clicking Docs/Word editor surface),
  sets `lastDiagnostics` so Copy diagnostics reports the reason, and all T4/host
  hints are gated behind `isAllowed()` (extension enabled and site whitelisted).
- **Shared scratch UI:** `ScratchBuffer` gained `mode: 'field' | 'clipboard'`,
  `focus()`, `isOpen`, and `onClose({copied})`; `Session` gained
  `pendingWriteNote` handling for write-status override and the `onWrite` failure
  abort. Options key reference and compatibility notes, popup footer, README,
  SPEC, STORE_LISTING, PRIVACY and SITE_QA were updated. No engine changes.
- **Tests/lab:** `lab/src/editors/HostileCanvas.tsx` models a Docs/Word-style
  canvas editor with a hidden `.docs-texteventtarget` helper and selectable text;
  `e2e/phase7-universal-scratch.spec.ts` covers manifest command/permissions,
  canvas hint + shortcut + global scratch `:wq` copy/toast/untouched editor,
  selection prefill + `:w` open/status + clipboard + `:q!`, field-backed write
  path via shortcut, disabled/non-whitelisted behavior, and popup button
  unavailable/active-tab happy path. `site-rules.test.ts` covers Docs/Word/Notion hints and
  negative Outlook/SharePoint cases.
- **Manual QA still required:** logged-in Google Docs and Word Online sessions
  in real Chrome to confirm the shortcut reaches the top frame, hint visibility
  in the actual document iframe/top frame, and paste-back workflow. Scripts
  `pnpm qa:live` / `store:screenshots` unchanged (rerun after release prep).

## 5i. Phase 8 implementation notes (in-place Google Docs canvas driver)

Verified end-to-end with the unpacked extension in Chromium against a mock
`docs.google.com` page (`e2e/phase8-google-docs.spec.ts`, 5 tests) plus
`src/content/docs/docs-vim.test.ts` (10 unit tests); **230 unit + 75 e2e tests**
total. Version remains 1.0.0; permissions remain `storage` + `clipboardWrite` +
`<all_urls>` (no new permissions/network/debugger). Clean-room implementation
based on the public event protocol used by Docs canvas editors; no third-party
code copied.

- **How Docs accepts input:** Docs paints pages on canvas; all typing goes
  through the hidden `iframe.docs-texteventtarget-iframe` containing a
  contenteditable/`role=textbox` target. `src/main-world/page-helper.ts` gained
  `docs:probe`, `docs:key`, `docs:copy`, `docs:paste`, `docs:focus`, `docs:blur`
  (bridge methods validated via `src/shared/docs-protocol.ts`). Synthetic
  `KeyboardEvent`s are constructed with the hidden iframe's own window
  constructor and dispatched keydown/keyup on the target; synthetic
  `ClipboardEvent('copy')` carries a `DataTransfer` so Docs fills selection
  text/plain + text/html **without touching the OS clipboard**; synthetic
  `ClipboardEvent('paste')` with DataTransfer inserts/replaces selection
  (formatting preserved when HTML came from a prior synthetic copy), with an
  `execCommand('insertText')` fallback if the paste event is not handled.
- **Content driver/editor:** `src/content/docs/docs-driver.ts` wraps the bridge
  and locates the hidden iframe/target; `src/content/docs/docs-editor.ts`
  provides async primitives (arrows/word/paragraph/Home/End/PageUp/Down,
  paragraph line reads via synthetic Shift+paragraph selection + copy event,
  paragraph range selection, insert/paste, backspace/delete/enter/tab,
  undo/redo via Docs `Ctrl/Cmd+Z` and redo, Docs Find). `isMac` picks
  `Cmd`/`Option` vs `Ctrl`/`Alt` navigation keys.
- **Async Vim controller:** `src/content/docs/docs-vim.ts` is a clean-room async
  Vim layer (`DocsVim`) designed for Docs' canvas constraints: queue/drain
  serialises commands; modes `away`/`insert`/`normal`/`visual`/`visual-line`;
  Insert starts native on focus (IME/typing pass through) and `Esc` returns to
  Normal on the previous character; Normal `Esc` leaves Vim back to native/Docs;
  Visual/Insert fast keys during a pending command are queued and replayed by
  synthetic paste/keys; `Cmd` shortcuts always go to Docs; browser/other Ctrl
  shortcuts pass through. Supported commands: motions `h j k l w W b B e E ge
  gE 0 ^ _ $ gg G { } f F t T ; , Ctrl-d/u/f/b` (j/k are screen-line moves,
  linewise commands treat Docs paragraphs as lines); operators `d c y` with
  motions and doubled `dd cc yy`, `x X s S D C Y r ~ J p P`, counts, `.` repeat
  (records native insert keys), text objects `iw aw iW aW ip ap` + quotes/
  brackets via the existing pure engine text-object resolver, Visual `v V` with
  native Docs selection, `u`/`Ctrl-r` linewise undo/redo via Docs, `/ ?` via
  Docs' Find box and `n N` via Docs find next/prev. `o`/`O`/`i/a/I/A` use
  synthetic Enter/arrow placement; linewise edits select paragraph content with
  synthetic keys, copy/paste via synthetic events and remove leftover empty
  lines. Docs Find Enter/Esc are handled by a top-document capture listener that
  closes the Find box and refocuses the hidden target.
- **Controller/overlay:** `src/content/docs/docs-controller.ts` attaches a
  capture keydown listener to the hidden iframe's window (ignores synthetic
  `isTrusted=false` events), observes iframe replacement/reload via
  MutationObserver + `load` + 1 s fallback check until ready, tracks iframe
  focus/blur and top focus to enter/suspend, gates on extension enabled/site
  whitelist, and handles the universal scratch shortcut inside the iframe.
  `src/content/docs/docs-overlay.ts` renders a bottom-left Shadow-DOM badge
  (`INSERT/NORMAL/VISUAL/V-LINE/SEARCH` + pending/message) and toggles a
  `.kix-cursor-caret` block-cursor style class via injected CSS. `main.ts`
  starts the controller only on `docs.google.com/document*` top frames; docs
  document URLs are no longer marked unsupported in `site-rules` (Sheets/Slides
  remain T4); diagnostics return adapter `google-docs`; hint suppression on
  Docs documents when the controller is ready.
- **Known limits / roadmap:** Docs internals are undocumented and can change;
  if the hidden iframe or synthetic protocol breaks, the driver suspends and
  the global scratch fallback remains. Word motions stay line-local (no
  cross-paragraph `w`/`b` deletion); `j/k` are screen-line motions while
  linewise operators treat paragraphs as lines (same convention as Docs-oriented
  Vim); visual word/line motions use Docs native word/line selection
  approximations; text objects work with operators (not visual); custom keymaps
  unsupported; Docs Find box is used for `/ ?`; undo/redo delegates to Docs
  (native undo grouping may differ from Vim's per-command grouping); no OS
  clipboard read; tables/comments/headers/multi-cursor are not specially
  handled. Real logged-in Docs manual QA is still required (automated e2e uses
  a routed `docs.google.com` fixture implementing the same synthetic
  key/copy/paste protocol).
- **Tests:** `src/content/docs/docs-vim.test.ts` uses an in-memory fake Docs
  driver (async Vim operations, motions, operators, text objects, visual,
  counts, `o/O`, find, undo, dot repeat) and `e2e/phase8-google-docs.spec.ts`
  routes `docs.google.com` to `e2e/fixtures/fake-docs.html` to exercise the real
  content script + MAIN-world bridge + overlay + diagnostics + scratch shortcut.
  `site-rules.test.ts` updated: Docs document URLs return no unsupported host
  rule; Sheets/Slides keep scratch hints.

## 5j. Phase 9 implementation notes (in-place Notion block-aware adapter)

Verified end-to-end with the unpacked extension against a routed `notion.so`
fixture (`e2e/phase9-notion.spec.ts`, 9 tests) plus pure planner unit tests
(`src/adapters/notion-model.test.ts`, 10 tests); **241 unit + 84 e2e tests**
total. Version remains 1.0.0; permissions remain `storage` + `clipboardWrite` +
`<all_urls>` (no new permissions/network/debugger). Clean-room implementation
based on public Notion editor behavior and prior-art observations; no
third-party code copied.

- **Why a dedicated adapter:** Notion is a controlled block-tree
  contenteditable: each block has its own leaf under
  `[data-content-editable-root]`, focus usually lives on the page root, React
  replaces leaves after edits, and structural actions (block split/cut) need
  Notion's own event paths. Plain contenteditable mapping would desync across
  blocks.
- **Virtual block buffer:** `src/adapters/notion.ts` (`NotionAdapter`) finds
  editable leaves in the active `.notion-frame` or `.notion-peek-renderer`
  (excluding sidebar/dialog/comment/AI panels, deduping by `data-block-id`,
  handling the page-title wrapper and generic contenteditable fallback), joins
  leaf text with newlines, tracks a logical cursor by `data-block-id`/local
  offset for recovery after leaf replacement, and exposes diagnostics adapter
  `notion`. Ordinary inputs on Notion hosts still use Tier 1; unknown panels
  and read-only pages show the scratch fallback hint.
- **Line-aligned edit planning:** `src/adapters/notion-model.ts` translates an
  old/new text change into block operations by aligning whole lines (not the
  engine's minimal char diff, which can land newlines inside repeated
  characters): same-leaf character/line edits, sibling block creation before/
  after a leaf, whole-leaf range rewrite/delete, and in-leaf edits for
  multiline code leaves. Unchanged blocks keep their id/type; new lines become
  real blocks via synthetic Enter splits.
- **Notion-safe primitives + verification:** edits run through an async
  serialized queue matching the framework adapter pattern (`Session` buffers
  native Insert keys while busy). Within-leaf edits focus/select a DOM Range,
  wait for Notion's selection sync (~40 ms), use `execCommand('insertText'/'delete')`,
  and poll leaf DOM for the expected text (retrying on mismatch/revert). Whole
  block deletion uses a collapsed caret at block start + `execCommand('cut')`
  (with a window `cut` bubble guard so internal cuts do not overwrite the OS
  clipboard); direct child blocks are outdented with synthetic Shift+Tab before
  cutting a parent when possible. Block splits dispatch a synthetic Enter key
  event marked `__vibInternal` so it passes through to Notion without being
  swallowed by our own Vim session; `insertParagraph` is a fallback. Every
  plan verifies final live text after each task.
- **Reuse of shared engine/UI:** Notion attaches a normal `Session` with
  `NotionAdapter`, so the full pure `VimEngine` (motions, operators, text
  objects, visual modes, counts, `.`, search/cmdline, undo/redo snapshots) and
  the shared overlay/badge/cursor work without a second Vim implementation.
  Insert mode stays native Notion editing (IME/slash menu/mentions); global
  scratch (`Alt+Shift+E`) and `:e` on Notion use clipboard scratch rather than
  rewriting the whole block tree. Handlers ignore only events marked
  `__vibInternal`; main.ts gained Notion host resolution (`isNotionHost`) and
  routes page focus to the adapter while keeping form controls T1.
- **Fixture/tests:** `e2e/fixtures/fake-notion.html` models per-block editable
  leaves inside a page root `.notion-frame`/`.notion-page-content`, async
  DOM/model commits, native `input` handling, synthetic Enter split
  (including start-of-block above insertion), collapsed-caret `cut` block
  deletion, leaf re-render, read-only mode and a sidebar panel.
  `e2e/phase9-notion.spec.ts` covers attach/diagnostics, motions and edits,
  `dd/yy/p/o/O/J` block identity, `V` visual-line, `ciw`, `di"`, counts,
  `r/~`, `u`/`Ctrl-r`, native Insert typing, multiline code leaf `j/x/dd`,
  leaf re-render recovery, visual-char cross-block delete, charwise put, dot
  repeat, panel/read-only hints and global scratch.
- **Known limits / roadmap:** Notion internals are undocumented and can change.
  Rich mentions/formatting are not preserved by plain-text yanks/pastes;
  cross-block edits touching a multiline code leaf or inserting newlines inside
  it are not specially normalized; nested child lifting relies on Notion
  accepting synthetic Shift+Tab; Vim undo uses engine snapshots and reverse
  edits rather than Notion's native undo stack; title `O` above the page title
  and database/cell panels are not specially handled. Real logged-in Notion
  manual QA is still required (anonymous shared pages are read-only).

## 5k. Phase 10 implementation notes (Vim/Neovim keybinding parity audit)

- **Differential harness:** `src/engine/vim-parity.test.ts` (`pnpm vim:parity`)
  feeds 120 key sequences to our `VimEngine` and to installed Vim 9.2 / Neovim
  0.13 via headless Ex `normal!`, comparing final buffer text and cursor offset.
  It configures `set startofline` and `set nrformats=bin,hex` so editor defaults
  align, and skips automatically when no editor binary exists. All 120 cases
  match both editors in this environment; remaining gaps are listed in
  `VIM_PARITY.md`.
- **Parity fixes/additions:** linewise-delete cursor placement on first
  non-blank (`dd`, `dG`, `dgg`, `d_`, `d+`, `d-`), `[count]D`/`[count]C`,
  `ge/gE` with counts, bare `_`, `+/-`, `g0/g^/g$`, counts on `n/N/*/#`,
  last-word `w`/`yw`/`dw` reaching line end, `gJ` normal/visual, `gp/gP`,
  decimal `Ctrl-A/Ctrl-X` with leading-zero width, `[count]i/a/I/A` repeating
  typed text on Esc with dot count replacing the recorded count, visual
  `r{char}`, `~`, `u`, `U`, `J`, `gJ`, and claiming visual `Ctrl-R` / normal
  `Ctrl-A/X` so browser shortcuts do not fire.
- **Help/docs:** `KEY_REFERENCE` includes the new keys plus a
  surface-differences group (shared engine vs Google Docs vs Notion vs
  not-implemented v1 list); engine README/SPEC/CHANGELOG/options notes updated.
  Unit tests **249** (including the parity case file), e2e **84** unchanged.
- **Known remaining gaps:** visual block `Ctrl-V`, `H M L`, shared
  `Ctrl-d/u/f/b` (Docs only), `zz/zt/zb`, `Ctrl-e/y`, sentence motions, marks/
  jumps, macros and named/numbered/system registers, indent/case operators,
  replace mode `R`, `U`, Ex ranges/`:s///`, regex search, text-object counts,
  hex/binary `Ctrl-A`, visual dot repeat; Docs uses a subset (no `% gv gq`,
  visual text objects or new visual transforms/counts yet).

## 5l. Phase 11 implementation notes (whitelist-only site activation)

- **Model:** `Settings.excludedSites` was replaced by `allowedSites` (default
  `[]`). `isAllowed()` is now `settings.enabled && matchesSite(url,
  settings.allowedSites)`, so Vim attaches only to sites the user explicitly
  whitelists (bare hostname/subdomain or URL glob). Legacy stored
  `excludedSites` is ignored by `sanitizeSettings` so upgrading cannot silently
  enable every site.
- **UI:** popup/options headings became **Allowed sites (whitelist)** (ids
  `#allowed-list`), empty state says Vim is off everywhere, and the popup
  "This site" button toggles **Enable on this site** / **Disable on this site**
  with an explicit on/off note. The popup list add/remove and options add/remove
  manage `allowedSites`. Whitelist changes propagate live through
  `chrome.storage.onChanged`: a focused field attaches without reload, and a
  site removed from the whitelist disposes its session immediately.
- **Scratch on non-whitelisted sites:** `openGlobalScratch()` still works while
  globally enabled, but field-backed write-back is gated on `isAllowed()`. On a
  non-whitelisted site even a normal `<input>` opens clipboard-mode scratch
  (`:w copy`), never direct field write-back.
- **Background:** removed the `onInstalled` default-seeding write; it could race
  the first settings write (tests or user) and overwrite a whitelist with the
  empty default. `loadSettings`/`sanitizeSettings` already provide defaults.
- **Tests/scripts:** all e2e defaults now whitelist the fixture host
  (`localhost`, `docs.google.com`, `notion.so`), the non-whitelist regression
  tests verify no interception and live re-enable, and phase 7 verifies
  clipboard-only scratch on a non-whitelisted input. `scripts/live-site-qa.mjs`
  derives its whitelist from the tested site hostnames;
  `scripts/store-screenshots.mjs` whitelists `127.0.0.1`/`localhost`. Unit
  **250**, e2e **84** green.

## 6. Lessons from Input Vim's module layout

Worth mirroring (adapted to TypeScript + adapter interface):

- `key-parser` — keystrokes → command objects (count/operator/motion FSM).
- `motion-resolver` — single source of truth for motion/text-object ranges.
- `vim-engine` — mode + operator dispatch.
- `input-handler` / `contenteditable-handler` — surface implementations.
- `overlay` — Shadow DOM badge, block cursor, pending command.
- `scratch-buffer` — isolated textarea overlay for `:e`.
- `cursor-controller` — block cursor positioning + scroll into view.
- `focus-manager` — focus/blur lifecycle, focus-steal detection.
- `register` — yank/paste + clipboard.
- `settings-manager`, `element-detector`.

Our changes: pure engine with explicit `TextBuffer`/`Selection` types, capability-
reporting adapters, framework adapter pack, MAIN-world bridge, IME guard, typed
test suite, overlay using the same engine.

---

## 7. Sources

- Input Vim: https://github.com/matheuskieling/vim-input · https://chromewebstore.google.com/detail/input-vim/ijnjccfjbjpnhbinnalgaijocmogcepa
- wasavi: https://github.com/akahuku/wasavi · wasmavi: https://github.com/cfoust/wasmavi
- vi.js: https://github.com/mjl-/vijs · Vi Editing Mode store listing
- Vimput: https://chromewebstore.google.com/detail/vimput-modal-editing-in-c/hejgcmaencclflkfoibmfjcfopljnohh
- VimMotions: https://github.com/Ronxvier/VimMotions · bvim: https://github.com/hzionn/bvim
- Surfingkeys: https://github.com/brookhong/Surfingkeys
- Firenvim: https://github.com/glacambre/firenvim
- Gary Wu, "Automating Slate.js Editors from a Chrome Extension" (2026): https://garywu.github.io/posts/automating-slatejs-from-chrome-extension
- Lexical docs (updates, commands, testing): https://lexical.dev/docs/
- Reticle `insert-text.ts`: https://github.com/reticlehq/reticle/blob/main/adapters/realm/browser/src/actions/insert-text.ts
- BumbleTap, "How Chrome Extensions Actually Run Your Code": https://bumbletap.com/blog/how-chrome-extensions-run-your-code
- Chrome docs: content scripts, `scripting`, `userScripts`, `debugger`, storage.
- ZenNotes `cm-vim-ime-guard.ts`: https://github.com/ZenNotes/zennotes/blob/main/packages/app-core/src/lib/cm-vim-ime-guard.ts
- `ved` architecture (IME policy): https://github.com/toyboot4e/ved/blob/main/docs/architecture.md
- Google Workspace update, canvas rendering in Docs (2021): https://workspaceupdates.googleblog.com/2021/05/Google-Docs-Canvas-Based-Rendering-Update.html
- Google Docs DOM-access issue thread: https://github.com/srgykuz/google-docs-utils/issues/10
- Chrome DevTools Protocol Input domain: https://chromedevtools.github.io/devtools-protocol/tot/Input
- React input pattern: https://react.dev/reference/react-dom/components/input · community writeups on native setter
- MDN contenteditable: https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Global_attributes/contenteditable
- Notion data model: https://www.notion.com/blog/data-model-behind-notion
- Vimtion (Notion Vim extension, public reference): https://github.com/tatsukamijo/vimtion · lukeingalls/vim-notion: https://github.com/lukeingalls/vim-notion
