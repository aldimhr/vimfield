# ADR-0010: Universal scratch fallback for canvas/virtual editors (Docs, Word Online)

- Status: Accepted
- Date: 2026-12-19

## Context

Google Docs/Sheets/Slides and MS Word Online are canvas/virtual editors with
undocumented internals; ADR-0009 keeps them out of in-place support. The
previous `:e` scratch buffer could only be opened from an already-supported
field, so users on Docs/Word Online had no practical Vim workflow and sometimes
saw no hint at all. Adding in-place adapters would depend on fragile private
structures and risk corrupting documents.

## Decision

- Provide a **global Vim scratch editor** openable on any normal web page via:
  - manifest command `open-scratch` (`Alt+Shift+E`, mac `Command+Shift+E`,
    customizable in Chrome extension shortcuts) with an in-page capture fallback,
  - the popup **Open Vim scratch** button.
- Active field/session: keep the existing field-backed `:e` behavior (whole-field
  prefill, direct write-back, refocus).
- No supported field: global clipboard mode. Prefill from the current selection
  when the browser exposes it; otherwise start empty (native paste works).
  `:w` copies to the clipboard and shows `copied — press Ctrl+V`; `:wq`/`:x`
  copies, closes and shows a paste-back toast; `:q!`/`:q` discards. Copy uses a
  synchronous user-gesture `execCommand('copy')`; failure aborts `:wq` so the
  scratch stays open with the text intact.
- Show clear T4 hints on Google Docs/Sheets/Slides, Word Online, Notion and
  other known unsupported surfaces pointing at the shortcut/popup and paste-back
  workflow. Hints are suppressed when the extension is disabled or the site is
  excluded; explicit manual scratch still works on excluded sites while enabled.
- Do not add permissions (`clipboardWrite` already exists; no `clipboardRead`),
  do not scrape page text beyond the current selection, and never modify the
  page's editor directly.

## Consequences

- Docs/Word Online/any unsupported editor get a reliable copy-in/copy-out Vim
  workflow without depending on Google/Microsoft internals.
- Pasting back is manual (`Ctrl+V`/`Cmd+V`), clearly stated in status/toast and
  docs; selection prefill depends on what the editor exposes to the DOM.
- In-place adapters for Docs/Word remain out of scope unless a future opt-in
  experiment proves safe.
