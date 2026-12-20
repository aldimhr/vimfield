# Site QA checklist

This is the manual smoke matrix for real-world Chrome sites. Automated tests
cover the same patterns in the editor lab (`pnpm test:e2e`: generic inputs and
textareas, contenteditable, shadow DOM, iframes, ProseMirror, Lexical, Slate,
CodeMirror 6, Monaco, Draft.js, chat composer Enter rule, wrapped lines and
insert helpers, universal scratch `Alt+Shift+E`/popup + copy/paste-back,
whitelist-only activation, the in-place Google Docs driver against a routed
`docs.google.com` fixture, and the in-place Notion block adapter against a
routed `notion.so` fixture). Real
sites still need a quick manual pass before a store release because their DOM
structure changes independently of this project.

## How to run a QA pass

1. `pnpm install && pnpm build` and load `.output/chrome-mv3` unpacked from
   `chrome://extensions` (Developer mode).
2. Open the site, click the toolbar popup, and press **Enable on this site**
   (or add its hostname/URL glob to **Allowed sites (whitelist)** in the popup
   or options page). Vim stays off everywhere by default. Run the checks below
   in a **non-production account** if possible; do not paste secrets into a
   field you are unsure about.
3. If something fails, open the toolbar popup and click **Copy diagnostics**
   *after* focusing the failing field. The JSON contains the adapter, field
   descriptor, capabilities, mode, URL/frame and unsupported reason — no typed
   text. Attach it to the issue.
4. Record the result table below (Pass / Fail / N/A + build version + date).

### Per-field checks

For each editing surface listed:

1. Click the field → `NORMAL` badge appears; the page still behaves normally
   (no scroll jump, no focus loss).
2. `gg`, `j`/`k`, `w`, `dw`, `u` edit and undo exactly as expected; prefer
   checking a short unique string so a desync is obvious in the site's own
   state.
3. `i`/`A` enter `INSERT`; type text (including emoji/CJK if relevant), press
   `Esc` → `NORMAL`; `u` reverts the insert session as one step.
4. `v` + motion + `d`/`y`, then `p`/`P` behaves correctly.
5. `:q` releases the field (site gets native keys again); click again works.
6. `:e` opens the scratch buffer prefilled; edit, `:wq` writes back and the
   site's model updates; `:q!` discards.
7. Enter semantics: Normal mode Enter never sends/saves; Insert mode Enter does
   what the site normally does (including send on chat composers).
8. If the field is unsupported, a toast says so and native editing is untouched;
   press `Alt+Shift+E` (or popup → **Open Vim scratch**) to edit in the global
   scratch editor, `:w`/`:wq` copies to the clipboard, then paste back with
   `Ctrl+V`. From a normal field `:e` still writes directly back.

### Google Docs in-place driver manual checks

1. Open a real document at `https://docs.google.com/document/d/.../edit` while
   logged in. Click into the document; the bottom-left badge should show
   `INSERT` (native typing works as usual).
2. Press `Esc` → badge `NORMAL` and block-cursor style appears. Try `w`, `b`,
   `e`, `0`, `$`, `gg`, `G`, `j/k`, `f`+char, `;`, `/text` Enter (Docs Find box)
   and `n`/`N`; verify the caret/matches move correctly.
3. Edit: `x`, `dw`, `dd`, `ciw` + text + Esc, `yy`/`p`, `v`/`V` + `d`/`y`,
   `u`/`Ctrl-R` (Docs undo/redo), `r`+char, `~`, `J`, `o`/`O`, `.` repeat. Check
   formatting/html clipboard behavior for yanked Docs text (paste into Docs or
   another rich editor).
4. `Esc` in Normal mode leaves Vim: native Docs shortcuts/typing work; clicking
   the doc returns to Insert. `Cmd` shortcuts work in every mode.
5. Verify no Tier-4 scratch toast appears on a Docs document; diagnostics
   (popup → Copy diagnostics) reports adapter `google-docs`, mode, active flag.
6. If the hidden iframe is absent/blocked, verify the driver suspends and the
   global scratch fallback (`Alt+Shift+E`) still opens.
7. Also test Sheets/Slides: still show the T4 hint and use global scratch.

### Notion in-place adapter manual checks

1. Open a real logged-in Notion page with headings, paragraphs, bullet/list
   blocks, a code block and nested children. Click a block; the overlay badge
   should show `NORMAL`, there should be no T4 toast, and diagnostics
   (popup → Copy diagnostics) should report adapter `notion`.
2. Try motions across blocks (`j/k`, `gg/G`, `w/b/e`, `0/$`, `f`+char, `/{text}`
   Enter, `n/N`) and confirm the block cursor/overlay follows the active leaf
   (including after Notion re-renders a leaf).
3. Edit within a block: `x`, `dw`, `cw` + text + Esc (Insert stays native with
   IME/slash menu/mentions), `r`+char, `~`, `ciw`, `di"`, `u`/`Ctrl-R`, `.`.
4. Edit across blocks: `dd` / `Vd` delete only selected blocks (preserve
   following block ids/types), `yy`/`p`/`P` duplicate lines, `J` joins blocks,
   `o`/`O` create new blocks and enter Insert mode, `i/a/I/A` behave natively.
5. Verify nested bullet children survive `dd` on their parent (children are
   outdented before the parent cut) and that a cut does not overwrite unrelated
   OS clipboard content unexpectedly.
6. Check multi-line code blocks (within-line edits/line deletes/`j/k`) and note
   any Notion-version-specific limitations (newline insertion inside a
   multiline leaf / cross-block edits touching it are known rough edges).
7. Verify read-only/shared pages and sidebar/AI/comment panels show the scratch
   hint and stay native; global scratch `Alt+Shift+E` works from a Notion page
   without rewriting the page unless the user pastes back.
8. Record real-Notion results (version/date) before store submission; automated
   e2e uses the routed fake Notion fixture.

### Universal scratch manual checks (Google Sheets/Slides / Word Online)

1. Open a document on `docs.google.com` or Word Online (`word.cloud.microsoft` /
   `word.office.com` / SharePoint-hosted Word). Click the editor surface → the
   hint mentions the scratch buffer and `Alt+Shift+E`.
2. Press `Alt+Shift+E` (also check `chrome://extensions/shortcuts` lists
   "Open the Vim scratch editor on this page") and verify the scratch overlay
   opens with `:w copy · :wq copy & close · :q! discard`.
3. Select text in the document first, open scratch, verify the selection
   prefills (if the editor exposes selection; otherwise the scratch opens empty
   and native paste works).
4. Edit with Vim (`i`, typing, `Esc`, `gg`, `dw`, `u`), `:w` → footer shows
   `copied — press Ctrl+V`, clipboard contains the text, scratch stays open.
5. `:wq` → scratch closes, toast says `Copied — press Ctrl+V to paste into the
   document.`, paste into the document replaces/inserts the text correctly.
6. `:q!` discards without changing the clipboard; popup **Open Vim scratch**
   button opens the same overlay; popup on a `chrome://` page shows unavailable.
7. Supported field regression: `:e` still prefills the whole field and `:w`/`:wq`
   writes back directly without touching the OS clipboard.

## Automated live-site smoke

`pnpm build && pnpm qa:live` opens public editor demos and public search fields
on the real web with the unpacked extension, verifies adapter detection, an
Insert-mode marker + undo, a Normal-mode edit + undo, and never submits forms
or messages. Latest run: **2026-12-19 — 9/9 passed**.

| Site | Adapter / field | Result |
|---|---|---|
| ProseMirror basic example (`prosemirror.net/examples/basic/`) | `prosemirror` / `.ProseMirror` | Pass — Insert + undo, Normal `x` + undo |
| Lexical playground (`playground.lexical.dev`) | `lexical` / `.ContentEditable__root` | Pass — Insert + undo, Normal `x` + undo |
| Slate rich-text example (`slatejs.org/examples/richtext`) | `slate` / `div` (data-slate-editor) | Pass — Insert + undo, Normal `x` + undo |
| CodeMirror try (`codemirror.net/try/`) | `contenteditable` / `.cm-content` | Pass — Insert + undo, Normal `x` + undo |
| Quill demo (`quilljs.com`) | `contenteditable` / `.ql-editor` | Pass — Insert + undo, Normal `x` + undo (focused programmatically in headless; floating page banner blocks pointer clicks) |
| Monaco playground (`microsoft.github.io/monaco-editor/`) | `monaco` / `.monaco-editor` | Pass — Normal-mode edit + undo. Native Insert typing is not drivable through Monaco's Chrome EditContext in headless Playwright; lab Monaco test covers Insert via its textarea path. |
| Wikipedia search (`en.wikipedia.org`) | `input-textarea` / `input[type=search]` | Pass — Insert + undo, Normal `x` + undo |
| DuckDuckGo search (`duckduckgo.com`) | `input-textarea` / `textarea` | Pass — Insert + undo, Normal `x` + undo |
| GitHub search (`github.com`) | `input-textarea` / `input[type=text]` | Pass — Insert + undo, Normal `x` + undo (search overlay opened via the header button) |

Account-only sites (ChatGPT/Claude/Gemini, Slack/Discord/WhatsApp/Telegram,
Gmail/Outlook, Notion/Docs, Reddit/LinkedIn/X/YouTube, LeetCode/CodePen/VS Code
web logged-in editors, Google Forms) still need the manual pass below; their
generic surface patterns are covered by the lab e2e suite.

## Matrix

Legend: **T1** input/textarea, **T2** plain contenteditable, **T3** framework
adapter, **T4** unsupported in place (hint + native), **Auto** covered by lab
e2e, **Manual** needs live-site confirmation.

### Chat & messaging composers (Normal Enter must not send)

| Site | Surface / expected | Lab pattern | Status |
|---|---|---|---|
| ChatGPT | ProseMirror `#prompt-textarea` (T3); Normal Enter blocked; `o` newline does not send | Auto (chat rule, PM) | Manual |
| Claude | ProseMirror contenteditable (T3); Normal Enter blocked | Auto (chat rule) | Manual |
| Gemini | Quill `.ql-editor` (T2); Normal Enter blocked | Auto (chat host/selector) | Manual |
| DeepSeek / Qwen / Mistral / Grok / Perplexity / Copilot | contenteditable host rule (T1–T3); Normal Enter blocked | Auto (host rules) | Manual |
| Slack (web/app) | Quill/`[data-qa="message_input"]` (T2); Normal Enter blocked | Auto (selector + host) | Manual |
| Discord | Slate adapter (T3) + host rule; Normal Enter blocked | Auto (Slate + host) | Manual |
| WhatsApp Web / Telegram Web | contenteditable (T2) + host rule; Normal Enter blocked | Auto (host rule) | Manual |
| Gmail / Outlook compose | contenteditable (T2); Normal Enter must not send | Auto (T2) | Manual |

### Rich text & document editors

| Site | Surface / expected | Lab pattern | Status |
|---|---|---|---|
| GitHub issue/PR/comment | textarea (T1) and CodeMirror 6 (T3) | Auto | Manual (GitHub search input live-verified; logged-in editors still manual) |
| GitHub code editor (new) | CodeMirror 6 contenteditable (T3) | Auto | Manual |
| Reddit comment composer | Lexical/web component (T3); shadow DOM handling if needed | Auto (Lexical, shadow CE) | Manual |
| LinkedIn / X / YouTube comments | contenteditable or Lexical (T2/T3); Draft.js on X stays T4 if present | Auto (T2/T3/T4) | Manual |
| Notion | block-tree contenteditable → in-place `notion` adapter (virtual buffer over editable block leaves, line-aligned block edits, native cut/split, leaf re-render recovery); no T4 hint on editable pages; read-only/other panels show scratch hint; regular inputs still T1 | Auto (mock `notion.so` e2e + planner unit tests) | Manual (logged-in page) |
| Google Docs documents | canvas editor → in-place `google-docs` driver via hidden event-target iframe (synthetic keys/copy/paste); no T4 hint when ready; scratch fallback if iframe unavailable | Auto (mock `docs.google.com` e2e + unit `DocsVim`) | Manual (logged-in document) |
| Google Sheets / Slides | canvas editors → T4 hint + `Alt+Shift+E` global scratch, copy/paste-back; ordinary inputs on sheets home still T1 | Auto (T4 helpers + scratch) | Manual |
| Word Online (`word.cloud.microsoft`, `word.office.com`, Word iframe hosts) | canvas/custom editor → T4 hint + global scratch, copy/paste-back; ordinary inputs still T1 | Auto (host rules + scratch) | Manual (logged-in document) |

### Code editors & forms

| Site | Surface / expected | Lab pattern | Status |
|---|---|---|---|
| LeetCode / CodePen | Monaco (T3, requires `window.monaco`) or CodeMirror 6 | Auto | Manual (Monaco playground Normal-mode live-verified; logged-in editors still manual) |
| VS Code web | Monaco via `window.monaco` (T3) | Auto | Manual |
| Google Forms / survey forms | input/textarea (T1), wrapped lines in textareas | Auto | Manual |
| Search boxes / single-line inputs | T1; Enter in Normal passes through to submit where not a chat composer | Auto | Manual |
| Sites with inputs in shadow roots | T1 + shadow root | Auto (shadow input) | Manual |
| Sites with editors in same-origin iframes | per-frame session and overlay | Auto (iframe input/CE/PM) | Manual |

### Known Tier 4 / unsupported (expected)

- Draft.js editors (legacy: synthetic `beforeinput` is ignored and DOM edits
  desync) — toast + native editing; use global scratch (`Alt+Shift+E`) or `:e`
  from a regular field.
- Google Sheets/Slides — toast + native; edit in global scratch and paste back
  with `Ctrl+V`. (Google Docs documents are supported in place; if the driver
  cannot attach they fall back to the same hint/scratch path.)
- Word Online — toast + native; edit in global scratch and paste back with
  `Ctrl+V`.
- Notion non-page/read-only panels (sidebar, comments, AI prompt, shared
  read-only pages) — toast + native; editable Notion pages use the in-place
  block adapter, and global scratch works everywhere on the host.
- Custom `role="textbox"` widgets that are not contenteditable — toast + native.
- `input[type=number|email|date|...]` — native (Chrome blocks selection APIs).

## Failure triage

1. **No badge / no toast** → check the site is whitelisted in the popup
   (**Allowed sites** / **Enable on this site**) and the extension is enabled;
   also check whether the field is inside a closed shadow root or a cross-origin
   iframe (closed roots are intentionally not pierced).
2. **Badge appears but edits desync** → copy diagnostics; if the adapter is
   `contenteditable` on a framework root that was not detected, add a selector
   to `field-utils.ts` / a site rule in `site-rules.ts` and add a lab fixture.
3. **Site sends message on `o`/Enter** → add the host/selector to
   `CHAT_HOSTS`/`CHAT_SELECTORS` in `src/shared/site-rules.ts` (unit test in
   `site-rules.test.ts`).
4. **Site-specific editor too complex to drive safely** → prefer a host rule
   that shows the `:e` hint over risky DOM edits.
